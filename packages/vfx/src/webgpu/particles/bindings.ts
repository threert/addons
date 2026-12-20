import type * as T from 'three/webgpu'
import { maxCandidates } from '../../execution/limits.ts'
import { createMotion } from '../../motion.ts'
import { motionHull } from '../../quality/bounds.ts'
import { evaluate, large, xSize, type Curve, type Output } from '../../model.ts'
import { outputsOf } from '../../renderers/index.ts'
import type { CompiledEmitter, EffectProgram, EmitterProfile } from '../../types.ts'
import { deviceLimits } from '../backend.ts'
import type { StaticResources } from '../assets.ts'
import type { RendererOptions } from '../contracts.ts'
import { layout } from '../curves.ts'
import { stride, type Batch } from '../output.ts'
import {
  describe,
  particleRuns,
  resolveDefaults,
  type MaterialLayout,
  type MaterialRows,
} from '../bindings/layout.ts'
import type { createResident, ResidentTarget } from '../resident/index.ts'
import { offsetRadius } from '../multi/transform.ts'
import type { BatchSort } from '../sorting/index.ts'

export interface Group {
  batch: Batch
  sorting?: BatchSort
  count: number
  requested: number
  dirty: boolean
}
export interface Binding {
  layer: CompiledEmitter
  outputs: Part[]
  attributes: boolean
  sampler: ReturnType<typeof createMotion>
  complex: boolean
  hull: ReturnType<typeof motionHull>
  maxSize: number
}
export interface Part {
  name: string
  key: string
  uintSort: boolean
  material: MaterialLayout
  hasHostBinding: boolean
  order: number
  output: Output
  row: number
  local: boolean
  offsetBound: number
  radius: number
  sizeBound: number
  displacement: number
  group?: Group
}

function particleKeys() {
  const policies = new Map<number, { value: string; sequence: number }>()
  return (o: Output, run: number, uint: boolean) => {
    const { shape: s, sort } = o
    const value = sort
      ? JSON.stringify([
          sort.by,
          sort.order ?? 'descending',
          sort.by === 'attribute' ? sort.attribute : null,
          uint,
        ])
      : ''
    const previous = policies.get(run)
    // A/B/A ordering of transparent policies must produce three draws.
    const sequence = previous ? previous.sequence + Number(previous.value !== value) : 0
    policies.set(run, { value, sequence })
    return JSON.stringify([
      o.material,
      run,
      s.kind,
      ...(s.kind === 'mesh' ? [s.mesh] : s.kind === 'stretched' ? [s.length, s.speed] : []),
      ...(sort || sequence ? [value, sequence] : []),
    ])
  }
}
export function bound(keys: Curve) {
  // A Hermite segment lies inside the hull of its equivalent Bezier controls.
  let r = 0
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i],
      next = keys[i + 1]
    r = Math.max(r, k[1])
    if (k.length === 4 && next) {
      const h = (next[0] - k[0]) / 3
      r = Math.max(r, k[1] + h * k[3], next[1] - h * (next[2] ?? 0))
    }
  }
  return r
}
function sizeRange(o: Output) {
  const s = o.size
  const scale = Array.isArray(o.scale) ? Math.max(...o.scale) : (o.scale ?? 1)
  return scale * (!s ? 1 : Array.isArray(s) ? bound(s) : Math.max(bound(s.x), bound(s.y), bound(s.z)))
}
export function radiusOfPart(part: Part, size: number, speed: number, scale: number) {
  const shape = part.output.shape,
    extent = size * part.sizeBound
  const width =
    shape.kind === 'trail' && !shape.sizeAffectsWidth ? (shape.space === 'local' ? scale : 1) : extent
  const r =
    shape.kind === 'stretched' ? extent * (shape.length + 1) + speed * shape.speed : width * part.radius
  return part.displacement + r + 0.001
}
export function radiusOfParts(parts: readonly Part[], size: number, speed: number, scale: number) {
  let r = 0
  for (const part of parts) {
    r = Math.max(r, part.offsetBound * scale + radiusOfPart(part, size, speed, scale))
  }
  return r
}
export function radiusOf(geometry: T.BufferGeometry) {
  const attr = geometry.getAttribute('position')
  let radius = 0
  for (let i = 0; i < attr.count; i++)
    radius = Math.max(radius, Math.hypot(attr.getX(i), attr.getY(i), attr.getZ(i)))
  return radius
}
function maxSize(e: EmitterProfile) {
  const s = e.startSize
  return typeof s === 'number' || Array.isArray(s) ? large(s) : Math.max(large(s.x), large(s.y), large(s.z))
}

export type ProgramBindings = Map<EffectProgram, Map<string, Binding>>

/** Lay out material rows and draw groups once, before allocating device resources. */
export function planBindings(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions,
  skip?: (program: EffectProgram, key: string) => boolean,
) {
  const byProgram: ProgramBindings = new Map()
  const profiles: Output[] = []
  const programsByKey = new Map<string, Part[]>()
  const rowsByKey = new Map<string, MaterialRows>()
  const maxVariables = deviceLimits(options.renderer)?.maxInterStageShaderVariables ?? 16
  const run = particleRuns(maxVariables - Number(!!options.particleMotion))
  const keyOf = particleKeys()
  let width = 1
  for (const p of programs) {
    if (byProgram.has(p)) continue
    const layers = new Map<string, Binding>()
    byProgram.set(p, layers)
    for (const [key, layer] of Object.entries(p.layers)) {
      if (layer.type !== 'emitter' || skip?.(p, key)) continue
      const e = layer.settings
      const data = p.data?.emitters[key]
      const size = xSize(e)
      const outputs: Part[] = outputsOf(e).map(([name, o], order) => {
        const program = assets.programs.get(o.material)
        if (!program) throw Error('Unknown particle material ' + o.material)
        const material = describe(program, o)
        const sort = o.sort
        const uintSort =
          sort?.by === 'attribute' && data?.init.find(item => item.name === sort.attribute)?.type === 'uint'
        const key = keyOf(o, o.shape.kind === 'trail' ? -1 : run(material), uintSort)
        const part: Part = {
          name,
          key,
          uintSort,
          material,
          hasHostBinding: material.components !== 0,
          order,
          output: o,
          row: 0,
          offsetBound: offsetRadius(o),
          local: !!(
            o.offset ||
            o.hinge ||
            o.rotation ||
            o.tint ||
            o.gain !== undefined ||
            o.scale !== undefined
          ),
          sizeBound: sizeRange(o),
          radius: 0,
          displacement: program.spec.render.displacement,
        }
        let parts = programsByKey.get(key)
        if (!parts) programsByKey.set(key, (parts = []))
        parts.push(part)
        return part
      })
      width = Math.max(width, outputs.length)
      const attributes = outputs.some(
        ({ output: { gain: g, sort }, material }) =>
          sort?.by === 'attribute' ||
          (typeof g === 'object' && !Array.isArray(g)) ||
          material.dynamic.some(input => input.param === undefined),
      )
      layers.set(key, {
        layer,
        outputs,
        attributes,
        sampler: createMotion(e.motion, size ? t => evaluate(size, t) : undefined),
        complex: !!(e.motion.velocity || e.motion.limit || e.motion.noise),
        hull: motionHull(e),
        maxSize: maxSize(e),
      })
    }
  }
  // Each compatible program pool occupies consecutive lookup rows. Both GPU
  // and CPU draws can reuse fxConfig.x to choose its authored static bindings.
  for (const [key, parts] of programsByKey) {
    const first = profiles.length * layout.length
    const layouts = parts.map(part => {
      part.row = profiles.length * layout.length
      profiles.push(part.output)
      return part.material
    })
    if (parts[0].output.shape.kind !== 'trail')
      rowsByKey.set(key, { first, layouts: resolveDefaults(layouts) })
  }
  return { byProgram, profiles, rowsByKey, width }
}

/** Each output receives a contiguous region even when a material occurs twice. */
export function residentTargets(parts: Part[], count: number, mainRow: number): ResidentTarget[] {
  const targets: ResidentTarget[] = []
  for (const part of parts) {
    const g = part.group!
    let first = g.count
    for (const previous of targets) if (previous.batch === g.batch) first += count
    targets.push({ row: part.row, mainRow, batch: g.batch, first, output: part.output })
  }
  return targets
}

/** Allocate against the compiled concurrent bounds. Every group keeps at least one
 * slot. The optional warm-up reserves at most 12 MiB of host staging storage. */
export function prewarmBatches(
  byProgram: ProgramBindings,
  groups: Map<string, Group>,
  instanceLimit: number,
  resident: ReturnType<typeof createResident>,
  reserve: (count: number) => void,
  copies: number,
) {
  const target = new Map<Group, number>(),
    firstRow = new Map<Group, number>()
  const maxReserve = Math.min(instanceLimit, 1 << 17)
  const bursts = new Map<Binding, number>()
  let total = 0
  for (const [program, layers] of byProgram) {
    for (const [key, bound] of Object.entries(program.bounds)) {
      const rule = program.tracks[key].rule
      const binding = layers.get(rule.layer)
      if (!binding) continue
      if (rule.kind === 'burst' && !program.data?.emitters[rule.layer]) {
        bursts.set(binding, Math.max(bursts.get(binding) ?? 0, rule.count))
      }
      const count = Math.min(maxCandidates, bound.particles * copies)
      total += count
      for (const part of binding.outputs) {
        const g = part.group
        if (!g) continue
        target.set(g, Math.min(maxCandidates, (target.get(g) ?? 0) + count))
        if (!firstRow.has(g)) firstRow.set(g, part.row)
      }
    }
  }
  // Staging holds visible candidates before the shared budget has been resolved.
  reserve(Math.min(total, 1 << 17))
  let demand = 0,
    capacity = 0,
    compute = 0
  for (const count of target.values()) demand += Math.max(0, count - 1)
  const extra = Math.min(demand, Math.max(0, maxReserve - groups.size))
  let cumulative = 0,
    assigned = 0
  for (const g of groups.values()) {
    const batch = g.batch
    cumulative += Math.max(0, (target.get(g) ?? 0) - 1)
    const share = demand ? Math.floor((extra * cumulative) / demand) : 0
    batch.resize(1 + share - assigned)
    g.sorting?.resize()
    assigned = share
    capacity += batch.capacity
    if (batch.plan.path !== 'compute') continue
    const d = batch.data
    d[11] = 1
    d[12] = d[13] = d[14] = 1
    d[20] = firstRow.get(g) ?? 0
    d[21] = d[22] = 1
    try {
      batch.commit(1, true, 'prewarm')
      compute++
    } finally {
      d.fill(0, 0, stride)
      batch.commit(0, false)
    }
  }
  let motion = 0
  for (const [bind, burstCount] of bursts) {
    const parts = bind.outputs.filter(p => p.output.visible !== false)
    if (!parts.length || parts.some(p => !p.group || p.hasHostBinding)) continue
    let count = burstCount
    for (const part of parts) {
      const width = parts.filter(other => other.group === part.group).length
      count = Math.min(count, Math.floor(part.group!.batch.capacity / width))
    }
    if (count && resident.prewarm(bind.layer, residentTargets(parts, count, bind.outputs[0].row), count))
      motion++
  }
  return { capacity, compute, motion, groups: groups.size }
}
