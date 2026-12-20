import { releaseDrawResources } from '../release.ts'
import * as T from 'three/webgpu'
import { uniform, texture, varying, vec3, vec4, wgslFn } from 'three/tsl'
import type { Curve } from '../../model.ts'
import { functions, layout, width } from '../curves.ts'
import { clip, type BoundInput, type MaterialRows } from './layout.ts'
import type { MaterialInputs } from './sidecar.ts'

type Scalar = T.Node<'float'>
type Source = number | Curve | 'phase'
type Read = (
  phase: Scalar,
  row: Scalar,
  host: Pick<MaterialInputs, 'nodes'> | undefined,
  previous: Scalar,
) => Scalar
type Column = { read: Read; constant: boolean }
function node(width: BoundInput['width'], at: number, value: (i: number) => Scalar) {
  if (width === 1) return value(at)
  if (width === 3) return vec3(value(at), value(at + 1), value(at + 2))
  return vec4(value(at), value(at + 1), value(at + 2), value(at + 3))
}
const sample = wgslFn<T.Node[]>(
  `
fn bindingChannel(data:texture_2d<f32>,row:f32,age:f32)->f32{
  return lifetimeValue(data,i32(row),clamp(age,0.,1.));
}`,
  [functions],
)
// Only channels mixing the two clocks need a per-row selector. It occupies
// the fourth descriptor lane, so they still share a single texture and draw.
const sampleMixed = wgslFn<T.Node[]>(
  `
fn bindingTimedChannel(data:texture_2d<f32>,row:f32,current:f32,previous:f32)->f32{
  let stepStart=textureLoad(data,vec2i(0,i32(row)),0).w;
  let age=select(current,previous,stepStart!=0.);
  return lifetimeValue(data,i32(row),clamp(age,0.,1.));
}`,
  [functions],
)

function bounds(p: BoundInput) {
  const lo = p.min === undefined ? undefined : uniform(p.min)
  const hi = p.max === undefined ? undefined : uniform(p.max)
  return (node: Scalar) => {
    if (lo) node = node.max(lo)
    if (hi) node = node.min(hi)
    return node
  }
}
function store(d: Float32Array, base: number, v: Source) {
  if (typeof v === 'number') {
    d[base + 2] = v
    return
  }
  const keys: Curve =
    v === 'phase'
      ? [
          [0, 0],
          [1, 1],
        ]
      : v
  if (keys.length >= width) throw RangeError('Material binding exceeds 16 keys')
  d[base] = keys.length
  d[base + 1] = Number(keys[0].length === 4)
  for (let i = 0; i < keys.length; i++) d.set(keys[i], base + 4 * (i + 1))
}

/** A pool's immutable keys survive geometry growth. Common constants and
 * direct phase reads cost no texture. The other static channels are indexed
 * by the output row used for lifetime curves, including resident launches. */
export function atlas(rows: MaterialRows, maxHeight: number) {
  const { layouts, first } = rows
  const { program, inputs, components } = layouts[0]
  const count = layouts.length,
    perPage = Math.floor(maxHeight / count)
  const tables: T.DataTexture[] = [],
    columns: Column[] = []
  const channelStride = uniform(count)
  const sources: { keys: Source[]; step: boolean[] }[] = []
  const ports: { p: BoundInput; at: number }[] = []
  let offset = 0,
    bytes = 0
  for (const [i, p] of inputs.entries()) {
    ports.push({ p, at: columns.length })
    const bound = bounds(p)
    for (let k = 0; k < p.width; k++) {
      if (!p.values) {
        const n = offset++
        columns.push({ constant: false, read: (_phase, _row, host) => bound(host!.nodes[n]) })
        continue
      }
      const v = p.values[k]
      if (!Array.isArray(v) && layouts.every(a => a.inputs[i].values![k] === v)) {
        if (v === 'phase') columns.push({ constant: false, read: phase => bound(phase) })
        else {
          const fixed = uniform(clip(v, p))
          columns.push({ constant: true, read: () => fixed })
        }
      } else {
        const index = sources.length
        const step = layouts.map(a => !!a.inputs[i].stepStart)
        const mixed = step.some(v => v !== step[0])
        sources.push({ keys: layouts.map(a => a.inputs[i].values![k]), step })
        columns.push({
          constant: false,
          read: (phase, row, _host, previous) => {
            const page = pages[Math.floor(index / perPage)]
            const lane = index % perPage
            const channel = lane ? row.add(channelStride.mul(lane)) : row
            const node = mixed
              ? sampleMixed(page, channel, phase, previous)
              : sample(page, channel, step[0] ? previous : phase)
            return bound(node as Scalar)
          },
        })
      }
    }
  }
  if (sources.length && (perPage < 1 || maxHeight < width))
    throw RangeError('Material curve atlas exceeds device limits')
  if (offset !== components) throw Error('Invalid material sidecar dimensions')
  for (let start = 0; start < sources.length; start += perPage) {
    const channels = Math.min(perPage, sources.length - start)
    const d = new Float32Array(width * count * channels * 4)
    for (let c = 0; c < channels; c++) {
      const source = sources[start + c]
      for (let i = 0; i < count; i++) {
        const at = (c * count + i) * width * 4
        store(d, at, source.keys[i])
        d[at + 3] = Number(source.step[i])
      }
    }
    const map = new T.DataTexture(d, width, count * channels, T.RGBAFormat, T.FloatType)
    map.name = 'VFX | ' + program.spec.id + ' binding keys'
    map.magFilter = map.minFilter = T.NearestFilter
    map.generateMipmaps = false
    map.needsUpdate = true
    tables.push(map)
    bytes += d.byteLength
  }
  const pages = tables.map(t => texture(t))
  function graph(
    phase: Scalar,
    config: Scalar,
    host: Pick<MaterialInputs, 'nodes'> | undefined,
    previous: Scalar = phase,
  ) {
    if ((host?.nodes.length ?? 0) < components) throw RangeError('Incomplete dynamic material inputs')
    const vertex: Record<string, T.Node> = Object.create(null)
    const fragment: Record<string, T.Node> = Object.create(null)
    if (!columns.length) return { vertex, fragment }
    const row = pages.length ? config.sub(uniform(first)).div(layout.length) : config
    const values = columns.map(c => c.read(phase, row, host, previous))
    const slots: Scalar[] = [],
      addresses: number[] = []
    for (const { p, at } of ports) {
      if (p.stage !== 'fragment') vertex[p.key] = node(p.width, at, i => values[i])
      if (p.stage === 'vertex') continue
      for (let k = at; k < at + p.width; k++) {
        if (columns[k].constant) continue
        addresses[k] = slots.length
        slots.push(values[k])
      }
    }
    // Pack scalar varyings, including colours crossing a vec4 boundary.
    // A common value is one uniform in either stage, with no baked literal or varying.
    for (let i = 0; i < slots.length; i += 4) {
      const node = varying(vec4(slots[i], slots[i + 1] ?? 0, slots[i + 2] ?? 0, slots[i + 3] ?? 0))
      slots[i] = node.x
      slots[i + 1] = node.y
      slots[i + 2] = node.z
      slots[i + 3] = node.w
    }
    const value = (i: number) => (columns[i].constant ? values[i] : slots[addresses[i]])
    for (const { p, at } of ports)
      if (p.stage !== 'vertex') {
        fragment[p.key] = node(p.width, at, value)
      }
    return { vertex, fragment }
  }
  const varyingComponents = ports.reduce(
    (sum, { p, at }) =>
      p.stage === 'vertex' || !p.values
        ? sum
        : sum + columns.slice(at, at + p.width).filter(c => !c.constant).length,
    0,
  )
  const fragmentComponents = layouts[0].dynamic.reduce(
    (n, p) => (p.stage === 'vertex' ? n : n + p.width),
    varyingComponents,
  )
  return {
    program,
    components,
    bytes,
    tables,
    graph,
    varyingComponents,
    fragmentComponents,
    dispose() {
      releaseDrawResources(tables)
    },
  }
}
export type MaterialAtlas = ReturnType<typeof atlas>
