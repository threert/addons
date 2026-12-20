import { releaseDrawResources } from './release.ts'
import * as T from 'three/webgpu'
import {
  attribute,
  cameraViewMatrix,
  cameraWorldMatrix,
  positionLocal,
  positionView,
  positionWorld,
  uv,
  varying,
  vec4,
  wgslFn,
} from 'three/tsl'
import type {
  BeamSettings,
  EffectFrame,
  EffectProgram,
  ParticleOutput,
  PathSampler,
  RibbonSample,
  Vec3,
} from '../types.ts'
import { beamDistances } from '../spatial/beam.ts'
import { clip, describe, type MaterialLayout } from './bindings/layout.ts'
import { atlas, type MaterialAtlas } from './bindings/atlas.ts'
import { layout } from './curves.ts'
import { deviceCapabilities } from './compute.ts'
import { surfaceContext } from './output.ts'
import { claimMaterial, viewOf } from './material-view.ts'
import type { QualityFrame } from '../quality/index.ts'
import { layerRequest } from '../quality/protected.ts'
import type { StaticResources } from './assets.ts'
import type { DrawFrame, RenderPlay, RendererOptions } from './contracts.ts'
import { ribbonPoints as pointLimit } from '../execution/weapon-ribbons.ts'
import type { WeaponPreparation } from './weapon-ribbon/index.ts'
import type { SimulationCacheTarget } from './cache/types.ts'

// Expand a particle trail in the active camera, including secondary views.
// Swept sword geometry already supplies both actual edges and uses span.w = 0.
export const stripEdge = wgslFn<T.Node[]>(`
fn vfxStripEdge(p:vec3f,span:vec4f,view:vec3f)->vec3f {
  let d=span.xyz;
  var side=cross(d,view);
  if(dot(side,side)<1e-10){
    side=cross(d,select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(d.y)>.95));
  }
  return p+side*(span.w*inverseSqrt(max(1e-16,dot(side,side))));
}`)
export function stripPosition() {
  return stripEdge(positionLocal, attribute('span', 'vec4'), viewOf(positionLocal)) as T.Node<'vec3'>
}

const stride = 13 // position, uv, linear RGBA, tangent and signed half-width
const zero = new T.Vector3()

/** One indexed mesh per material. A new strip writes no indices back to the
 * previous strip. Only the used prefix of each buffer is uploaded. */
export class StripBatch {
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  /** Program strips only. Normalized phase, lookup row, play clock, parameter vec4s. */
  readonly inputs?: Float32Array
  private readonly width: number
  private readonly pairLimit: number
  private vertices!: T.InterleavedBuffer
  private indices!: T.BufferAttribute
  private used = 0
  private capacity = 0
  private disposed = false
  pairs = 0

  constructor(
    root: T.Group,
    material: T.NodeMaterial,
    order: number,
    components?: number,
    maxBufferSize = Infinity,
  ) {
    if (components !== undefined) this.inputs = new Float32Array(3 + 4 * Math.ceil(components / 4))
    this.width = stride + (this.inputs?.length ?? 0)
    this.pairLimit = Math.floor(maxBufferSize / (this.width * 2 * 4))
    material.positionNode ??= stripPosition()
    this.mesh = new T.Mesh(new T.BufferGeometry(), material)
    this.mesh.name = material.name
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = order
    root.add(this.mesh)
  }
  begin(required: number, trim = false) {
    this.pairs = this.used = 0
    this.mesh.visible = false
    this.mesh.geometry.setDrawRange(0, 0)
    if (required > this.pairLimit) throw RangeError('Strip vertex buffer exceeds device limits')
    if (required <= this.capacity && (!trim || this.capacity <= Math.max(16, required * 2))) return
    this.capacity = Math.min(this.pairLimit, 2 ** Math.ceil(Math.log2(Math.max(16, required))))
    const geo = new T.BufferGeometry()
    this.vertices = new T.InterleavedBuffer(
      new Float32Array(this.capacity * 2 * this.width),
      this.width,
    ).setUsage(T.DynamicDrawUsage)
    this.indices = new T.BufferAttribute(new Uint32Array(this.capacity * 6), 1).setUsage(T.DynamicDrawUsage)
    const field = (name: string, n: number, offset: number) =>
      geo.setAttribute(name, new T.InterleavedBufferAttribute(this.vertices, n, offset))
    field('position', 3, 0)
    field('uv', 2, 3)
    field('stripTint', 4, 5)
    field('span', 4, 9)
    if (this.inputs) {
      field('stripInfo', 3, stride)
      for (let i = 3; i < this.inputs.length; i += 4) field('stripInput' + (i - 3) / 4, 4, stride + i)
    }
    geo.setIndex(this.indices)
    this.mesh.geometry.dispose()
    this.mesh.geometry = geo
  }
  pair(
    a: T.Vector3,
    b: T.Vector3,
    u: number,
    r: number,
    g: number,
    blue: number,
    alpha: number,
    connect: boolean,
    tangent = zero,
    halfWidth = 0,
  ) {
    if (this.pairs >= this.capacity) throw Error('Strip capacity exceeded')
    const data = this.vertices.array
    const j = this.pairs * 2
    for (let side = 0; side < 2; side++) {
      const p = side ? b : a
      const i = (j + side) * this.width
      data[i] = p.x
      data[i + 1] = p.y
      data[i + 2] = p.z
      data[i + 3] = u
      data[i + 4] = side
      data[i + 5] = r
      data[i + 6] = g
      data[i + 7] = blue
      data[i + 8] = alpha
      data[i + 9] = tangent.x
      data[i + 10] = tangent.y
      data[i + 11] = tangent.z
      data[i + 12] = side ? halfWidth : -halfWidth
      if (this.inputs) data.set(this.inputs, i + stride)
    }
    if (connect) {
      const out = this.indices.array
      out[this.used++] = j - 2
      out[this.used++] = j - 1
      out[this.used++] = j + 1
      out[this.used++] = j - 2
      out[this.used++] = j + 1
      out[this.used++] = j
    }
    this.pairs++
  }
  flush() {
    this.mesh.visible = this.used > 0
    this.mesh.geometry.setDrawRange(0, this.used)
    if (!this.used) return
    this.vertices.clearUpdateRanges()
    this.vertices.addUpdateRange(0, this.pairs * 2 * this.width)
    this.vertices.needsUpdate = true
    this.indices.clearUpdateRanges()
    this.indices.addUpdateRange(0, this.used)
    this.indices.needsUpdate = true
  }
  get slots() {
    return this.capacity
  }
  get pairBytes() {
    return (2 * this.width + 6) * 4
  }
  get bytes() {
    return this.capacity * this.pairBytes
  }
  get uploadedBytes() {
    return this.used ? (this.pairs * 2 * this.width + this.used) * 4 : 0
  }
  get triangles() {
    return this.used / 3
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    const { geometry, material } = this.mesh
    this.mesh.visible = false
    try {
      releaseDrawResources([() => this.mesh.removeFromParent(), geometry, material])
    } finally {
      geometry.setIndex(null)
      for (const key of Object.keys(geometry.attributes)) geometry.deleteAttribute(key)
      this.capacity = this.used = this.pairs = 0
      this.vertices = new T.InterleavedBuffer(new Float32Array(0), stride)
      this.indices = new T.BufferAttribute(new Uint32Array(0), 1)
    }
  }
}

const silk = wgslFn<T.Node[]>(`
fn vfxSilk(q:vec2f,tint:vec4f)->vec3f {
  let u=q.x;
  let y=2.*q.y-1.;
  let w=clamp(.6*fwidth(y),.006,.18);
  let phase=1.-u;
  let flutter=.033*sin(19.*u+2.*phase)+.019*cos(44.*u-5.*phase);
  let ridge=y-.33+flutter;
  let rim=1.-smoothstep(.016,.042+w,abs(ridge));
  let shell=exp2(-13.*ridge*ridge);
  let wake=pow(max(0.,1.-abs(y+.07)),1.36);
  let strands=.38+.62*pow(.5+.5*sin(17.*y-12.*u+2.4*phase+flutter*19.),3.);
  let hue=mix(vec3f(.27,.044,1.2),vec3f(.063,.58,1.6),u);
  let glow=vec3f(1.7,2.62,3.1)*rim*.83+hue*(.48*shell+.54*wake*strands);
  let taper=sqrt(max(0.,sin(clamp(u,0.,1.)*3.141593)));
  return glow*(.32+u)*taper*tint.rgb*tint.a;
}`)
export function ribbonMaterial(
  coord: T.Node<'vec2'> = uv(),
  color: T.Node<'vec4'> = attribute('stripTint', 'vec4'),
) {
  const mat = new T.MeshBasicNodeMaterial()
  mat.name = 'Ribbon'
  mat.colorNode = silk(coord, color) as T.Node<'vec3'>
  mat.transparent = true
  mat.depthWrite = false
  mat.forceSinglePass = true
  mat.side = T.DoubleSide
  mat.blending = T.AdditiveBlending
  return mat
}

// Retain the entire time span even when the simulation updates faster than
// our point budget. Coarsen older segments before dropping a live endpoint.
export function compact<T>(points: T[], capacity: number) {
  if (points.length < capacity) return false
  let n = 1
  for (let i = 2; i < points.length - 1; i += 2) points[n++] = points[i]
  points[n++] = points[points.length - 1]
  points.length = n
  return true
}
export const historyKey = (play: string, id: string) => play.length + ':' + play + ':' + id
type Pose = { time: number; from: Vec3; to: Vec3 }
type History = { program: EffectProgram; start: number; now: number; path: Pose[] }
export type RibbonRequest = {
  owner: string
  key: string
  time: number
  program: EffectProgram
  sample: RibbonSample
}

// Path-facing beams already provide their two edges. Their unused span.xyz
// holds the transported normal to the strip. Camera-facing beams expand in
// the vertex program for each eye using the signed half-width and tangent.
const beamNormal = wgslFn<T.Node[]>(`
fn vfxBeamNormal(span:vec4f,basis:mat4x4f)->vec3f {
  return select(basis[2].xyz,span.xyz,span.w==0.);
}`)
export type ProgramStrip = {
  strip: StripBatch
  displacement: number
  required: number
  bindings: MaterialAtlas
}
export type StripSource = { batch: ProgramStrip; row: number; ports: MaterialLayout }
type BeamRequest = StripSource & {
  key: string
  time: number
  sample: RibbonSample
  path: PathSampler
  settings: BeamSettings
  parameters: EffectFrame['parameters']
  distances?: readonly number[]
}
const stripByteLimit = 1 << 27

function programBatch(
  root: T.Group,
  layouts: MaterialLayout[],
  options: RendererOptions,
  context: ReturnType<typeof surfaceContext>,
  kind: 'beam' | 'trail',
): ProgramStrip {
  const { program, components } = layouts[0],
    { spec } = program
  const groups = Math.ceil(components / 4),
    caps = deviceCapabilities(options.renderer)
  if (
    5 + groups > (caps.maxVertexAttributes ?? 16) ||
    (stride + 3 + 4 * groups) * 4 > (caps.maxVertexBufferArrayStride ?? 2048)
  )
    throw RangeError('Strip material inputs exceed device vertex limits')
  const bindings = atlas({ first: 0, layouts }, caps.maxTextureDimension2D ?? 8192)
  let mat: T.NodeMaterial | undefined
  try {
    const info = attribute('stripInfo', 'vec3'),
      nodes: T.Node<'float'>[] = []
    for (let i = 0; i < groups; i++) {
      const v = attribute('stripInput' + i, 'vec4')
      nodes.push(v.x, v.y, v.z, v.w)
    }
    const ports = bindings.graph(info.x, info.y, { nodes })
    const normal =
      kind === 'beam'
        ? (beamNormal(attribute('span', 'vec4'), cameraWorldMatrix) as T.Node<'vec3'>)
        : cameraWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize()
    const position = stripPosition(),
      texcoord = uv(),
      color = attribute('stripTint', 'vec4')
    const world =
      program.vertex?.({
        inputs: ports.vertex,
        time: info.z,
        uv: texcoord,
        tint: color,
        position,
        normal,
        view: viewOf(position),
        depth: cameraViewMatrix.mul(vec4(position, 1)).z.negate(),
      }) ?? position
    const instance = program.create({
      inputs: ports.fragment,
      time: varying(info.z),
      uv: varying(texcoord),
      tint: varying(color),
      position: positionWorld,
      normal: varying(normal).normalize(),
      view: viewOf(positionWorld),
      depth: positionView.z.negate(),
      ...context.inputs(spec, options),
    })
    mat = claimMaterial(instance, spec)
    mat.positionNode = world
    const strip = new StripBatch(root, mat, spec.render.queue, components, caps.maxBufferSize)
    strip.mesh.name = spec.id + ' | ' + kind
    return { strip, bindings, displacement: spec.render.displacement, required: 0 }
  } catch (error) {
    return releaseDrawResources([mat?.isNodeMaterial ? mat : undefined, bindings], error)
  }
}

/** Static bindings use the immutable atlas row. Live inputs are copied per
 * strip so sibling windows and simultaneous plays can share one material. */
export function stripParameters(source: StripSource, time: number, parameters: EffectFrame['parameters']) {
  const data = source.batch.strip.inputs!
  data[1] = source.row
  data[2] = time
  let at = 3
  for (const slot of source.ports.dynamic) {
    const value = slot.param && parameters?.[slot.param]
    if (slot.width === 1) {
      if (typeof value !== 'number') throw TypeError('Expected a scalar strip parameter for ' + slot.key)
      data[at++] = clip(value, slot)
    } else {
      if (!Array.isArray(value) || value.length !== 3)
        throw TypeError('Expected a vector strip parameter for ' + slot.key)
      for (let i = 0; i < 3; i++) data[at++] = clip(value[i], slot)
    }
  }
  return data
}

/** Beams and particle trails use the same material interface, atlas and
 * grouping rules. The source map is keyed by the immutable compiled output. */
export function stripPrograms<S extends Pick<ParticleOutput, 'material' | 'bindings'>>(
  kind: 'beam' | 'trail',
  root: T.Group,
  assets: StaticResources,
  settings: readonly S[],
  options: RendererOptions,
) {
  type Group = { id: string; settings: S[]; layouts: MaterialLayout[] }
  const last = new Map<string, Group>(),
    groups: Group[] = []
  const strips = new Map<string, ProgramStrip>()
  const meshes = new Map<string, T.Mesh>()
  const sources = new Map<S, StripSource>()
  const context = settings.length ? surfaceContext() : undefined
  function dispose() {
    const owners = [...strips.values()].flatMap(({ strip, bindings }) => [strip, bindings])
    strips.clear()
    meshes.clear()
    sources.clear()
    releaseDrawResources([...owners, context])
  }
  function reserve(pairs: number) {
    let size = 0
    for (const { strip } of strips.values()) size += strip.pairBytes
    const share = Math.min(pairs, Math.floor(stripByteLimit / Math.max(1, size)))
    for (const { strip } of strips.values()) {
      strip.begin(share)
      strip.flush()
    }
  }
  try {
    for (const s of settings) {
      const id = s.material,
        program = assets.programs.get(id)
      if (!program) throw Error('Missing ' + kind + ' material program ' + id)
      const ports = describe(program, s)
      // Distinct transparent interfaces in an A/B/A sequence must keep their order.
      let group = last.get(id)
      if (!group || group.layouts[0].signature !== ports.signature) {
        group = { id, settings: [], layouts: [] }
        last.set(id, group)
        groups.push(group)
      }
      group.settings.push(s)
      group.layouts.push(ports)
    }
    for (const { id, settings, layouts } of groups) {
      const batch = programBatch(root, layouts, options, context!, kind)
      const label = kind === 'beam' ? 'beam:' + id : id
      const key = meshes.has(label) ? label + '#' + strips.size : label
      strips.set(key, batch)
      meshes.set(key, batch.strip.mesh)
      for (const [i, s] of settings.entries())
        sources.set(s, { batch, row: i * layout.length, ports: layouts[i] })
    }
    return { strips, meshes, sources, reserve, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

export function createRibbons(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions = {},
  preparation?: WeaponPreparation,
) {
  const root = new T.Group()
  root.name = 'Ribbons'
  const capacity = options.maxRibbons ?? 128
  if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity * pointLimit > 2 ** 20)
    throw RangeError('Invalid maxRibbons')
  const settings: BeamSettings[] = []
  let enabled = false
  for (const program of programs)
    for (const layer of Object.values(program.layers)) {
      if (layer.type !== 'ribbon') continue
      if (layer.settings) settings.push(layer.settings)
      else enabled = true
    }
  const pool = stripPrograms('beam', root, assets, settings, options)
  const { strips, meshes, sources } = pool
  const device = preparation?.bank
  let batch: StripBatch | undefined
  try {
    if (enabled && !device) {
      const material = ribbonMaterial()
      try {
        batch = new StripBatch(root, material, 9)
      } catch (error) {
        return releaseDrawResources([material], error)
      }
      meshes.set('ribbon', batch.mesh)
    }
    if (device)
      for (const [i, mesh] of device.meshes.entries()) {
        root.add(mesh)
        meshes.set(i ? 'ribbon#' + i : 'ribbon', mesh)
      }
  } catch (error) {
    return releaseDrawResources([device, batch, pool], error)
  }
  const history = new Map<string, History>()
  const pending: RibbonRequest[] = [],
    beams: BeamRequest[] = []
  let actors: readonly RenderPlay[] = []
  const granted = new Set<string>(),
    keep = new Set<string>()
  const box = new T.Box3(),
    sphere = new T.Sphere()
  function bounds(request: RibbonRequest, h?: History) {
    const { sample, time } = request
    box.makeEmpty()
    box.expandByPoint(a.fromArray(sample.from))
    box.expandByPoint(b.fromArray(sample.to))
    device?.bounds(box, request)
    const cutoff = time - duration(sample)
    if (h && time >= h.now && sample.start === h.start)
      for (const pose of h.path) {
        if (pose.time <= cutoff) continue
        box.expandByPoint(a.fromArray(pose.from))
        box.expandByPoint(b.fromArray(pose.to))
      }
    box.getBoundingSphere(sphere)
    sphere.radius += Math.abs(sample.width) * 0.5
    return sphere
  }
  const a = new T.Vector3(),
    b = new T.Vector3(),
    grip = new T.Vector3(),
    tip = new T.Vector3(),
    axis = new T.Vector3()
  let quality: QualityFrame
  let mayReserve = true
  function reserve(pairs: number) {
    if (!mayReserve) throw Error('Reserve ribbon geometry once before drawing')
    if (!Number.isSafeInteger(pairs) || pairs < 0 || pairs > 2 ** 20)
      throw RangeError('Invalid ribbon pair capacity')
    mayReserve = false
    batch?.begin(pairs)
    batch?.flush()
    pool.reserve(pairs)
  }
  function prepare(
    plays: readonly RenderPlay[],
    frame: DrawFrame,
    q: QualityFrame,
    roots: readonly RenderPlay[] = plays,
  ) {
    mayReserve = false
    quality = q
    pending.length = 0
    beams.length = 0
    if (!batch && !device && !strips.size) return
    if (device) actors = roots
    for (const play of plays)
      for (const sample of play.frame.ribbons) {
        const key = 'ribbon:' + historyKey(play.id, sample.id) + (sample.segment ? '@' + sample.segment : '')
        const {
          program,
          frame: { time },
        } = play
        const layer = program.layers[sample.layer]
        let projected: ProgramStrip | undefined
        if (layer?.type === 'ribbon' && layer.settings) {
          const { settings } = layer
          const source = sources.get(settings)
          if (!sample.path || !source) throw Error('Missing path or material for beam ' + sample.layer)
          projected = source.batch
          beams.push({
            key,
            time,
            sample,
            path: sample.path,
            settings,
            ...source,
            parameters: play.frame.parameters,
          })
          if (!(sample.path.length > 0 && (sample.progress ?? 1) > 0)) continue
        } else pending.push({ owner: play.qualityGroup ?? play.id, key, time, program, sample })
        // A program can render black coverage or add emission independently of tint.
        if (sample.width <= 0 || sample.gain <= 0 || (!projected && sample.tint.every(v => v === 0))) continue
        if (frame.visible?.(play.id, sample.layer) === false) continue
        if (projected) {
          // Half the revealed arc length bounds every point from its midpoint,
          // including curves with both endpoints outside the current frustum.
          const path = sample.path!,
            half = path.length * (sample.progress ?? 1) * 0.5
          sphere.center.fromArray(path.sampleDistance(half).position)
          sphere.radius = half + sample.width * 0.5 + projected.displacement
        }
        q.request(
          layerRequest(q, play.id, sample.layer, {
            id: key,
            kind: 'ribbons',
            group: play.qualityGroup ?? play.id,
            count: 1,
            priority: play.priority,
            importance: 'primary',
            bounds: projected ? sphere : bounds(pending[pending.length - 1], history.get(key)),
          }),
        )
      }
  }
  function drawBeam(beam: BeamRequest) {
    const {
      batch: { strip },
      sample,
      settings,
      path,
      time,
      distances,
    } = beam
    if (!distances) return
    const inputs = stripParameters(beam, time, beam.parameters)
    const half = sample.width * 0.5,
      energy = Math.max(1, sample.gain),
      alpha = Math.min(1, sample.gain)
    const r = sample.tint[0] * energy,
      g = sample.tint[1] * energy,
      blue = sample.tint[2] * energy
    const tile = settings.uv?.tileLength ?? path.length
    const phase = (settings.uv?.offset ?? 0) + (time - sample.start) * (settings.uv?.scroll ?? 0)
    const end = phase + distances[distances.length - 1] / tile
    if (![phase, end, half, r, g, blue].every(v => Number.isFinite(Math.fround(v))))
      throw RangeError('Beam exceeds the float range')
    for (let i = 0; i < distances.length; i++) {
      const d = distances[i],
        f = path.sampleDistance(d),
        u = phase + d / tile
      inputs[0] = d / path.length
      const center = grip.fromArray(f.position)
      if (settings.facing === 'path') {
        // V=0 is on +Y. The common index order then faces local +Z.
        axis.fromArray(f.normal)
        a.copy(center).addScaledVector(axis, half)
        b.copy(center).addScaledVector(axis, -half)
        strip.pair(a, b, u, r, g, blue, alpha, i > 0, axis.fromArray(f.binormal))
      } else strip.pair(center, center, u, r, g, blue, alpha, i > 0, axis.fromArray(f.tangent), half)
    }
  }
  function render() {
    granted.clear()
    let clipped = 0,
      retained = 0,
      points = 0,
      submitted = 0,
      compactions = 0
    let beamPairs = 0,
      beamCount = 0,
      allocated = 0,
      requested = 0
    for (const output of strips.values()) {
      output.required = 0
      allocated += output.strip.bytes
    }
    for (const beam of beams) {
      if (!quality.grant(beam.key)) {
        clipped++
        continue
      }
      const distances = beamDistances(beam.path, beam.sample.progress ?? 1, beam.settings.segments)
      if (distances.length < 2) continue
      beamPairs += distances.length
      requested += distances.length * beam.batch.strip.pairBytes
      if (requested > stripByteLimit) throw RangeError('Beam vertex pair capacity exceeded')
      beam.batch.required += distances.length
      beam.distances = distances
      beamCount++
      if (beam.sample.phase === 'tail') retained++
    }
    for (const { strip, required } of strips.values()) strip.begin(required, allocated > stripByteLimit)
    for (const beam of beams) drawBeam(beam)
    for (const { key } of pending) if (quality.grant(key) && granted.size < capacity) granted.add(key)
    // Track hidden endpoints in available slots so a camera switch neither
    // creates a bridge across a missing interval nor erases the previous sweep.
    keep.clear()
    for (const key of granted) keep.add(key)
    for (const { key } of pending) if (keep.size < capacity) keep.add(key)
    for (const key of history.keys()) if (!keep.has(key)) history.delete(key)
    const gpu = device?.render(actors, pending, granted, keep)
    if (gpu) {
      points = gpu.points
      clipped += pending.length - granted.size
      retained += gpu.retained
      compactions = gpu.compactions
      submitted = gpu.submitted
    }
    let drawPoints = 0
    if (batch)
      for (const { key, program, time, sample } of pending) {
        if (!granted.has(key)) clipped++
        if (!keep.has(key)) continue
        let h = history.get(key)
        if (!h || h.program !== program || h.start !== sample.start || h.now > time) {
          h = { program, start: sample.start, now: time, path: [] }
          history.set(key, h)
        }
        h.now = time
        const path = h.path
        const trail = duration(sample)
        while (path.length && time - path[0].time >= trail) path.shift()
        if (sample.phase === 'live') {
          if (path.at(-1)?.time === time) path.pop()
          if (compact(path, pointLimit)) compactions++
          path.push({ time, from: sample.from, to: sample.to })
        } else retained++
        points += path.length
        if (granted.has(key)) drawPoints += path.length
      }
    batch?.begin(drawPoints + granted.size * 2)
    if (batch)
      for (const { key, time, sample } of pending) {
        if (!granted.has(key)) continue
        const path = history.get(key)?.path
        if (!path?.length || sample.width <= 0 || sample.gain <= 0) continue
        const fade = duration(sample)
        const [r, g, blue] = sample.tint
        const width = sample.width
        const begin = batch.pairs
        for (const point of path) {
          const u = Math.max(0, 1 - (time - point.time) / fade)
          grip.fromArray(point.from)
          tip.fromArray(point.to)
          axis.subVectors(tip, grip).normalize()
          a.lerpVectors(grip, tip, 1 - (0.15 + 0.56 * u) * Math.min(1, width / 0.08)).addScaledVector(
            axis,
            -width * 0.5,
          )
          b.copy(tip).addScaledVector(axis, width * 0.5)
          batch.pair(a, b, u, r, g, blue, 0.85 * u * sample.gain, batch.pairs > begin)
        }
        // Independent of the swept surface, retain a camera-facing leading edge
        // for stationary endpoints or a newly opened window.
        if (sample.phase === 'live' && axis.lengthSq() > 0) {
          batch.pair(grip, grip, 0.01, r, g, blue, 0.05 * sample.gain, false, axis, width * 0.5)
          batch.pair(tip, tip, 0.97, r, g, blue, 0.8 * sample.gain, true, axis, width * 0.5)
        }
        if (batch.pairs > begin + 1) submitted++
      }
    batch?.flush()
    actors = []
    pending.length = beams.length = 0
    let bytes = gpu?.bytes ?? batch?.bytes ?? 0,
      uploadedBytes = gpu?.uploadedBytes ?? batch?.uploadedBytes ?? 0
    let calls = gpu?.calls ?? Number(batch?.mesh.visible ?? false),
      triangles = gpu?.triangles ?? batch?.triangles ?? 0
    for (const { strip, bindings } of strips.values()) {
      strip.flush()
      bytes += strip.bytes + bindings.bytes
      uploadedBytes += strip.uploadedBytes
      calls += Number(strip.mesh.visible)
      triangles += strip.triangles
    }
    return {
      pairs: (gpu?.pairs ?? batch?.pairs ?? 0) + beamPairs,
      submitted: submitted + beamCount,
      beams: beamCount,
      beamPairs,
      calls,
      points,
      histories: gpu?.histories ?? history.size,
      capacity,
      clipped,
      retained,
      compactions,
      bytes,
      pointLimit,
      ...(gpu && { device: gpu }),
      ...(preparation && { plan: preparation.plan }),
      poolBytes: bytes,
      uploadedBytes,
      triangles,
    }
  }
  function dispose() {
    pending.length = beams.length = 0
    granted.clear()
    keep.clear()
    history.clear()
    actors = []
    releaseDrawResources([device, batch, pool, () => root.removeFromParent()])
  }
  return {
    root,
    meshes,
    reserve,
    prepare,
    render,
    dispose,
    limits: { ribbons: capacity },
    plan: preparation?.plan,
    acquire(id: string, program: EffectProgram) {
      device?.acquire(id, program)
    },
    stop(id: string) {
      device?.stop(id)
    },
    cacheTarget(id: string, target?: SimulationCacheTarget) {
      return device?.cacheTarget(id, target) ?? target
    },
  }
}

export function duration(row: RibbonSample) {
  const tail = (row.end ?? 0) - (row.release ?? 0)
  return tail > 0 ? tail : 0.12
}
