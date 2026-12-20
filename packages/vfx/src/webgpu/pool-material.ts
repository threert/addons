import { DEFAULT_SIMULATION_HZ } from '../timing.ts'
import { deviceLimits } from './backend.ts'
import * as T from 'three/webgpu'
import {
  cameraViewMatrix,
  cameraWorldMatrix,
  float,
  instanceIndex,
  modelWorldMatrixInverse,
  positionGeometry,
  positionView,
  positionWorld,
  storage,
  uniform,
  uv,
  varying,
  vec4,
} from 'three/tsl'
import { check, child, EffectError, fail } from '../error.ts'
import { record, snapshot } from '../source.ts'
import { parameterValue, validateParameters } from '../validate.ts'
import { linkMaterialInputs } from '../materials.ts'
import { poolReads } from '../execution/outputs.ts'
import { meshSelectionOf } from '../sorting/pool.ts'
import { outputsOf, outputPath } from '../renderers/index.ts'
import type { EffectDefinition, MaterialBinding, MaterialProgramSpec, Value } from '../types.ts'
import type { EmitterProfile, Output } from '../model.ts'
import { capturePrograms, type MaterialProgram } from './program.ts'
import { claimMaterial, viewOf } from './material-view.ts'
import { preflightMaterial, surfaceContext } from './output.ts'
import { describe } from './bindings/layout.ts'
import { atlas } from './bindings/atlas.ts'
import { copyVertices, finishVaryings, meshStreams } from './bindings/streams.ts'
import { authored } from './lifecycle/launch.ts'
import { visualClock, createVisualClock } from './lifecycle/appearance.ts'
import { drawAppearance } from './lifecycle/sprite.ts'
import { createPoolTrail, trailGeometry } from './pool-trails/index.ts'
import { sortCenter } from './lifecycle/pose.ts'
import { releaseDrawResources } from './release.ts'
import { createPoolOrder, poolCenter, type PoolOrder } from './sorting/pool.ts'
import { orderedDraws, poolQuad, type DrawNodes, type PoolDraw } from './pool/output.ts'
import type { RendererOptions } from './contracts.ts'
import { createParticlePool, type GpuParticlePoolOptions, type ThreeParticlePool } from './pool/index.ts'

export const drawViews = Symbol('pool draw views')
export interface MaterialDrawSource {
  /** Reserved by a mixed runtime to preserve equal-depth transparency order. */
  readonly mesh?: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  readonly program: MaterialProgram
  readonly output: Output
  readonly geometry?: T.BufferGeometry
}
export interface MaterialPoolOptions
  extends Omit<GpuParticlePoolOptions, 'material' | 'materialInputs'>,
    Pick<RendererOptions, 'sceneColor' | 'sampleSceneDepth' | 'particleMotion'> {
  readonly program: MaterialProgram
  readonly bindings?: Record<string, MaterialBinding>
  readonly params?: EffectDefinition['params']
  /** Initial overrides. A once parameter is fixed at construction. */
  readonly parameters?: Readonly<Record<string, Value>>
  readonly [drawViews]?: Readonly<Record<string, MaterialDrawSource>>
}
export interface AuthoredMaterialPoolOptions extends MaterialPoolOptions {
  readonly [visualClock]?: 'stationary' | 'flight'
  readonly maxTrails?: number
  readonly [authored]: EmitterProfile
  readonly [drawViews]: Readonly<Record<string, MaterialDrawSource>>
}
export interface MaterialDrawView extends Pick<ThreeParticlePool, 'mesh' | 'nodes'> {
  readonly spec: MaterialProgramSpec
  /** Output-local parameter name to the shared material input column. */
  readonly inputs: Readonly<Record<string, string>>
  /** Runtime views own a private indirect command and optional draw order. */
  readonly order?: PoolOrder
}
export interface MaterialPool extends ThreeParticlePool {
  readonly spec: MaterialProgramSpec
  readonly views: Readonly<Record<string, MaterialDrawView>>
  /** Private runtime slot. Rebind captured once values only on a new play. */
  [authored]?(parameters: Readonly<Record<string, Value>>, time: number, step: number, initial: boolean): void
  setParameter(name: string, value: Value): void
}
export interface AuthoredMaterialPool extends MaterialPool {
  readonly views: Readonly<Record<string, MaterialDrawView & { readonly order: PoolOrder }>>
}
type Scalar = T.Node<'float'>

function geometryFor(source: MaterialDrawSource) {
  const { geometry, output, program } = source
  if (output.shape.kind === 'trail') return trailGeometry()
  if (output.shape.kind !== 'mesh') return poolQuad()
  check(geometry?.index, '/pool/geometry', 'expected indexed particle geometry')
  const geometryCopy = new T.BufferGeometry()
  try {
    geometryCopy.setIndex(geometry.index.clone())
    copyVertices(geometry, geometryCopy, program.spec)
    return geometryCopy
  } catch (error) {
    return releaseDrawResources([geometryCopy], error)
  }
}

function prepare(
  { program, output, geometry }: MaterialDrawSource,
  params: EffectDefinition['params'],
  at: string,
) {
  const { spec } = program
  check(spec.id === output.material, at + '/material', 'unexpected material program')
  const { bindings = {}, shape } = output
  const plan = linkMaterialInputs(spec, bindings, params, at, shape.kind !== 'trail')
  return { program, output, geometry, plan, at, layout: describe(program, output) }
}
type Prepared = ReturnType<typeof prepare>

/** The same binding syntax as an emitter. Per-particle expressions are
 * compiled to the pool's WGSL. Only play parameters need host uniforms. */
export function createMaterialPool(
  renderer: T.WebGPURenderer,
  options: AuthoredMaterialPoolOptions,
): Promise<AuthoredMaterialPool>
export function createMaterialPool(
  renderer: T.WebGPURenderer,
  options: MaterialPoolOptions,
): Promise<MaterialPool>
export async function createMaterialPool(
  renderer: T.WebGPURenderer,
  options: MaterialPoolOptions & Pick<AuthoredMaterialPoolOptions, 'maxTrails' | typeof visualClock>,
): Promise<MaterialPool> {
  record(options, '/pool')
  for (const key of ['material', 'materialInputs'])
    check(!Object.hasOwn(options, key), child('/pool', key), 'use program and bindings')
  const {
    program: source,
    sceneColor,
    sampleSceneDepth,
    particleMotion = false,
    maxTrails = 512,
    params = {},
    parameters = {},
    bindings = {},
    [drawViews]: sources,
    [visualClock]: visual,
    ...config
  } = options
  check(typeof particleMotion === 'boolean', '/pool/particleMotion', 'expected a boolean')
  const data = snapshot({ bindings, params, parameters }) as {
    bindings: Record<string, MaterialBinding>
    params: NonNullable<EffectDefinition['params']>
    parameters: Record<string, Value>
  }
  record(data.parameters, '/parameters')
  validateParameters(data)
  const profile = config[authored]
  const draws = new Map<string, Prepared>()
  const used = new Set<string>()
  function add(name: string, entry: MaterialDrawSource, at: string) {
    const draw = prepare(entry, data.params, at)
    draws.set(name, draw)
    for (const p of draw.plan.parameters) used.add(p)
  }
  if (sources) {
    // Runtime preflight already checked every mesh stream and material
    // against the actual renderer. Avoid rescanning geometry for every slot.
    check(profile, '/pool', 'expected a compiled emitter')
    for (const [name, o] of outputsOf(profile)) {
      const path = outputPath('/pool', name)
      check(sources[name]?.output === o, path, 'expected a matching compiled output')
      add(name, sources[name], path)
    }
  } else {
    for (const [key, p] of Object.entries(data.params))
      check(
        !('global' in p),
        child('/params', key) + '/global',
        'a global parameter requires runtime playback',
      )
    const [program] = capturePrograms([source])
    add(
      'main',
      { program, output: { shape: { kind: 'sprite' }, material: program.spec.id, bindings: data.bindings } },
      '/pool',
    )
    preflightMaterial(program.spec, 'sprite', undefined, options, '/pool/program', data.bindings)
  }
  const main = draws.get('main')!,
    spec = main.program.spec
  const { inputs: materialInputs, aliases } = poolReads(
    Object.fromEntries([...draws].map(([name, draw]) => [name, draw.plan.reads])),
  )
  const uniforms = new Map<string, readonly ReturnType<typeof makeUniform>[]>()
  const clock = uniform(0),
    step = uniform(1 / (config.hz ?? DEFAULT_SIMULATION_HZ))
  const presentation = visual
    ? createVisualClock(config.hz ?? DEFAULT_SIMULATION_HZ, visual === 'flight' ? profile : undefined)
    : undefined
  function makeUniform(x: number) {
    return uniform(x)
  }
  function set(name: string, raw: Value, initial = false) {
    const path = child('/parameters', name)
    check(Object.hasOwn(data.params, name), path, 'undeclared parameter')
    const p = data.params[name]
    check(initial || p.read === 'live', path, 'parameter was fixed at creation')
    const value = parameterValue(p, raw, path)
    const elements = typeof value === 'number' ? [value] : value
    const previous = uniforms.get(name)
    if (previous)
      elements.forEach((v, i) => {
        previous[i].value = v
      })
    else uniforms.set(name, elements.map(makeUniform))
  }
  for (const [name, p] of Object.entries(data.params)) set(name, p.default, true)
  for (const [name, value] of Object.entries(data.parameters)) set(name, value, true)
  function build(
    name: string,
    draw: Prepared,
    nodes: DrawNodes,
    geometry?: T.BufferGeometry,
    strip?: ReturnType<typeof drawAppearance>,
  ) {
    const { program, plan, layout, output } = draw,
      { spec } = program
    const limits = deviceLimits(renderer)
    const table = atlas({ first: 0, layouts: [layout] }, limits?.maxTextureDimension2D ?? 8192)
    const surface = surfaceContext()
    let appearance: ReturnType<typeof drawAppearance> | undefined, instance: T.NodeMaterial | undefined
    function release() {
      releaseDrawResources([table, surface, appearance])
    }
    try {
      // The shared atlas graph applies each port's declared bounds once.
      const values: Scalar[] = []
      for (const p of layout.dynamic) {
        const column = aliases[name][p.key],
          input = column ? nodes.inputs[column] : undefined
        if (p.param) {
          values.push(...uniforms.get(p.param)!)
        } else if (p.width === 4) {
          const read = plan.reads[p.key]
          if (read.type !== 'vec4') throw TypeError('Expected packed vec4 material input ' + p.key)
          const v = input as T.Node<'vec4'> | undefined
          const packed = v && [v.x, v.y, v.z, v.w]
          for (const [i, lane] of read.components.entries()) {
            values.push(
              typeof lane === 'object' && 'param' in lane
                ? uniforms.get(lane.param)![0]
                : packed
                  ? packed[i]
                  : uniform(lane as number),
            )
          }
        } else if (p.width === 3) {
          const v = input as T.Node<'vec3'>
          values.push(v.x, v.y, v.z)
        } else values.push(input as Scalar)
      }
      const center = nodes.position
      if (presentation && !strip) nodes = presentation.sample(nodes)
      const phase = nodes.cycle?.x ?? nodes.age.div(nodes.lifetime).saturate()
      const previous = nodes.cycle
        ? phase.sub(step.div(nodes.cycle.y)).max(0)
        : nodes.age.sub(step).div(nodes.lifetime).saturate()
      const ports = table.graph(phase, float(0), { nodes: values }, previous)
      const streams = !strip && geometry ? meshStreams(geometry, spec) : undefined
      if (profile) appearance = strip ?? drawAppearance(profile, output, nodes, phase, streams?.uv ?? uv())
      const p =
        appearance?.position ??
        nodes.position.add(cameraWorldMatrix.mul(vec4(positionGeometry.mul(nodes.size), 0)).xyz)
      const n = appearance?.normal ?? cameraWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize()
      const tint = appearance?.color ?? vec4(nodes.tint.mul(nodes.gain), 1)
      const localUV = appearance?.localUV ?? uv(),
        time = profile ? clock : nodes.time
      const varyings: Record<string, T.Node> = Object.create(null)
      const displaced =
        program.vertex?.({
          inputs: ports.vertex,
          streams: streams?.vertex,
          varyings,
          ...appearance?.transform,
          position: p,
          normal: n,
          view: viewOf(p),
          uv: localUV,
          time,
          tint,
          depth: cameraViewMatrix.mul(vec4(p, 1)).z.negate(),
        }) ?? p
      // Collapse expired geometry after the vertex program. The pool still
      // owns the live row and issues any terminal event at the committed tick.
      const position =
        presentation && !strip ? nodes.age.lessThan(nodes.lifetime).select(displaced, center) : displaced
      finishVaryings(
        varyings,
        table,
        output.shape.kind,
        (limits?.maxInterStageShaderVariables ?? 16) - Number(particleMotion) * (strip ? 2 : 1),
        true,
      )
      instance = claimMaterial(
        program.create({
          inputs: ports.fragment,
          streams: streams?.fragment,
          varyings,
          position: positionWorld,
          normal: appearance ? varying(n).normalize() : n,
          view: viewOf(positionWorld),
          time,
          uv: appearance ? varying(localUV) : localUV,
          tint: varying(tint),
          depth: positionView.z.negate(),
          ...surface.inputs(spec, { sceneColor, sampleSceneDepth }),
        }),
        spec,
      )
      instance.positionNode = modelWorldMatrixInverse.mul(vec4(position, 1)).xyz
      return { instance, position, release }
    } catch (error) {
      return releaseDrawResources([instance, release], error)
    }
  }

  const views: Record<string, MaterialDrawView> = Object.create(null)
  function ordered(name: string, draw: Prepared, read: (index: T.Node<'uint'>) => DrawNodes): PoolDraw {
    const geometry = geometryFor(draw)
    let order: PoolOrder | undefined,
      mesh: PoolDraw['mesh'] | undefined,
      built: ReturnType<typeof build> | undefined
    function dispose() {
      releaseDrawResources([() => mesh?.removeFromParent(), built?.instance, built?.release, geometry, order])
    }
    try {
      const {
        output,
        program: { spec },
      } = draw
      const strip =
        output.shape.kind === 'trail'
          ? createPoolTrail(renderer, profile!, output, config.capacity, maxTrails, visual === 'flight')
          : undefined
      order =
        strip?.order ??
        createPoolOrder(renderer, config.capacity, {
          indexed: !!geometry.index,
          count: geometry.index?.count ?? geometry.getAttribute('position').count,
          sort: output.sort,
          selection: meshSelectionOf(profile!, name),
          [poolCenter]: sortCenter(profile!, output),
        })
      const index =
        strip?.index ??
        (order.indices
          ? storage(order.indices, 'uint', config.capacity).toReadOnly().element(instanceIndex)
          : instanceIndex)
      const nodes = strip?.nodes ?? read(index)
      built = build(name, draw, nodes, geometry, strip?.appearance)
      geometry.setIndirect(order.indirect)
      mesh = sources?.[name].mesh ?? new T.Mesh(geometry, built.instance)
      mesh.geometry = geometry
      mesh.material = built.instance
      mesh.renderOrder = spec.render.queue
      mesh.visible = false
      mesh.frustumCulled = false
      views[name] = Object.freeze({ mesh, nodes, spec, order, inputs: Object.freeze(aliases[name]) })
      return { mesh, nodes, index, position: built.position, ...(strip && { trail: strip.trail }), dispose }
    } catch (error) {
      return releaseDrawResources([dispose], error)
    }
  }
  function createViews(read: (index: T.Node<'uint'>) => DrawNodes) {
    const built: PoolDraw[] = []
    try {
      for (const [name, draw] of draws) built.push(ordered(name, draw, read))
      return built
    } catch (error) {
      return releaseDrawResources(built, error)
    }
  }
  function standalone(nodes: DrawNodes) {
    const { instance, release } = build('main', main, nodes)
    instance.addEventListener('dispose', function cleanup() {
      instance.removeEventListener('dispose', cleanup)
      release()
    })
    return instance
  }
  const material = sources ? Object.assign(standalone, { [orderedDraws]: createViews }) : standalone
  let pool: ThreeParticlePool
  try {
    pool = await createParticlePool(renderer, { ...config, materialInputs, material })
  } catch (error) {
    if (error instanceof EffectError && error.pointer.startsWith('/pool/materialInputs/')) {
      const [column, ...rest] = error.pointer.slice('/pool/materialInputs/'.length).split('/')
      if (rest[0] === 'read') rest.shift()
      for (const [name, draw] of draws) {
        const key = Object.keys(aliases[name]).find(k => aliases[name][k] === column)
        if (key) fail([child(draw.at + '/bindings', key), ...rest].join('/'), error.expected)
      }
    }
    throw error
  }
  try {
    if (sources) {
      for (const view of Object.values(views)) await view.order!.bind(pool)
    } else {
      pool.mesh.renderOrder = spec.render.queue
      views.main = Object.freeze({
        spec,
        mesh: pool.mesh,
        nodes: pool.nodes,
        inputs: Object.freeze(aliases.main),
      })
    }
    const result: MaterialPool = Object.assign(pool, {
      spec,
      views: Object.freeze(views),
      setParameter(name: string, value: Value) {
        if (pool.disposed) throw Error('Disposed particle pool')
        set(name, value)
      },
    })
    if (profile)
      result[authored] = (values, time, dt, initial) => {
        clock.value = time
        presentation?.set(time)
        step.value = dt
        for (const name of used) {
          const parameter = data.params[name]
          if (initial || parameter.read === 'live') set(name, values[name] ?? parameter.default, initial)
        }
      }
    return result
  } catch (error) {
    return releaseDrawResources([pool], error)
  }
}
