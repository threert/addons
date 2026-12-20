import { outputPath, outputsOf } from '../renderers/index.ts'
import * as T from 'three/webgpu'
import { check, child } from '../error.ts'
import { seedOf } from '../model.ts'
import type { EffectProgram } from '../types.ts'
import { QualityFrame, type QualityLimits } from '../quality/index.ts'
import type { StaticResources } from './assets.ts'
import type { DrawFrame, RenderPlay, RendererOptions } from './contracts.ts'
import { planMaterialVariants } from '../variants.ts'
import { createParticles } from './particles.ts'
import { detachGroup, releaseDrawResources } from './release.ts'
import { preflightMaterial } from './output.ts'
import { createRibbons } from './ribbons.ts'
import { prepareWeaponRibbons, type WeaponPreparation } from './weapon-ribbon/index.ts'
import { createTrails } from './trails.ts'
import { createWindows } from './windows.ts'
import { sortView } from './sorting/index.ts'
import { projectedView } from './sorting/pool-view.ts'
import { createLifecycle, planLifecycle, requireStageOwner, type Lifecycle } from './lifecycle/index.ts'

type Owner = { dispose(): void }
function release(owners: Owner[]) {
  const errors: unknown[] = []
  while (owners.length) {
    try {
      owners.pop()!.dispose()
    } catch (e) {
      errors.push(e)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Failed to release VFX passes')
}
function sameSpec(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b, k) && sameSpec(Reflect.get(a, k), Reflect.get(b, k)))
  )
}
function programsOf(
  roots: readonly EffectProgram[],
  assets: StaticResources,
  options: RendererOptions,
  plans?: Lifecycle['plans'],
) {
  const programs = new Set<EffectProgram>()
  function add(program: EffectProgram) {
    if (programs.has(program)) return
    programs.add(program)
    function verifyMaterial(material: string, path: string) {
      const expected = program.materialPlan?.specs[material]
      check(expected, path, 'missing compiled program ' + material)
      const factory = assets.programs.get(material)
      check(factory && sameSpec(expected, factory.spec), path, 'missing or incompatible program ' + material)
      return expected
    }
    for (const [key, layer] of Object.entries(program.layers)) {
      if (layer.type === 'ribbon' && layer.settings) {
        const path = child('/layers', key) + '/settings/material'
        preflightMaterial(verifyMaterial(layer.settings.material, path), 'ribbon', undefined, options, path)
      }
      if (layer.type !== 'emitter') continue
      const pathType = plans?.get(program)?.[key]?.path
      const resident = pathType === 'pool' || pathType === 'stateless'
      for (const [name, { material, shape, bindings, visible }] of outputsOf(layer.settings)) {
        if (pathType === 'stateless' && visible === false) continue
        const path = outputPath(child('/layers', key) + '/settings', name)
        const expected = verifyMaterial(material, path + '/material')
        const geo =
          shape.kind === 'mesh'
            ? assets.meshes.get(shape.mesh)
            : shape.kind === 'trail'
              ? undefined
              : assets.quad
        check(shape.kind === 'trail' || geo, path + '/shape/mesh', 'render mesh not loaded')
        preflightMaterial(expected, shape.kind, geo, options, path + '/material', bindings, resident)
      }
    }
    for (const part of Object.values(program.parts)) add(part.program)
  }
  for (const p of roots) add(p)
  return [...programs]
}
export function checkTransform(play: Partial<RenderPlay>) {
  if (play.slot !== undefined)
    check(Number.isSafeInteger(play.slot) && play.slot >= 0, '/plays/slot', 'expected a nonnegative integer')
  if (play.seed !== undefined)
    check(
      Number.isInteger(play.seed) && play.seed >= 0 && play.seed <= 0xffff_ffff,
      '/plays/seed',
      'expected an unsigned 32-bit seed',
    )
  if (play.priority !== undefined)
    check(Number.isFinite(play.priority), '/plays/priority', 'expected a finite priority')
  if (play.scale !== undefined)
    check(
      Number.isFinite(play.scale) && Number.isFinite(Math.fround(play.scale)) && play.scale > 0,
      '/plays/scale',
      'expected a positive scale',
    )
  const q = play.quaternion
  if (q !== undefined)
    check(
      Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.abs(Math.hypot(...q) - 1) < 1e-5,
      '/plays/quaternion',
      'expected a unit quaternion',
    )
}
function gather(play: RenderPlay, out: RenderPlay[]) {
  if (Object.keys(play.program.layers).length) out.push(play)
  for (const part of play.frame.parts) {
    const target = play.program.parts[part.key]
    check(target, '/frame/parts', 'unrecognized part ' + part.key)
    gather(
      {
        ...play,
        qualityGroup: play.qualityGroup ?? play.id,
        id: play.id.length + '@' + play.id + '/' + part.id,
        program: target.program,
        frame: part.frame,
        seed: ((play.seed ?? 0) ^ seedOf(part.id)) >>> 0,
      },
      out,
    )
  }
}
function preflight(assets: StaticResources, programs: readonly EffectProgram[], options: RendererOptions) {
  check(!assets.disposed, '/assets', 'disposed resources')
  check(
    options.mode === undefined || ['auto', 'cpu', 'vertex', 'compute'].includes(options.mode),
    '/mode',
    'expected auto, cpu, vertex or compute',
  )
  const maxPlays = options.maxPlays ?? 64
  if (options.particleMotion !== undefined)
    check(typeof options.particleMotion === 'boolean', '/particleMotion', 'expected a boolean')
  if (options.batchSubmissions !== undefined)
    check(typeof options.batchSubmissions === 'boolean', '/batchSubmissions', 'expected a boolean')
  check(
    options.channelBursts === undefined || !!options.gpuChannels,
    '/channelBursts',
    'channel subscriptions require a GPU registry',
  )
  check(
    options.gpuChannels === undefined || !!options.pool,
    '/gpuChannels',
    'a device channel registry requires the runtime particle pool',
  )
  check(Number.isSafeInteger(maxPlays) && maxPlays > 0, '/maxPlays', 'expected a positive integer')
  const plans = options.pool && planLifecycle(programs, options)
  const sources = programsOf(programs, assets, options, plans)
  if (!options.pool) requireStageOwner(sources)
  return { sources, plans }
}
export function createRenderer(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions = {},
) {
  check(options.pool === undefined, '/pool', 'prepare device-owned simulation with VfxRuntime.replace()')
  return assemble(assets, programs, preflight(assets, programs, options).sources, options)
}
export async function createRuntimeRenderer(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  options: RendererOptions,
  signal: AbortSignal,
) {
  const { sources, plans } = preflight(assets, programs, options)
  const lifecycle =
    plans &&
    (await createLifecycle(assets, programs, options, signal, plans, () =>
      programsOf(programs, assets, options, plans),
    ))
  let weapon: WeaponPreparation | undefined
  try {
    signal.throwIfAborted()
    weapon = await prepareWeaponRibbons(programs, options, lifecycle?.plans, signal)
    signal.throwIfAborted()
    return assemble(assets, programs, sources, options, lifecycle, weapon)
  } catch (error) {
    return releaseDrawResources([weapon?.bank, lifecycle], error)
  }
}
function assemble(
  assets: StaticResources,
  programs: readonly EffectProgram[],
  sources: readonly EffectProgram[],
  options: RendererOptions,
  lifecycle?: Lifecycle,
  weapon?: WeaponPreparation,
) {
  const roots = new Set(programs),
    maxPlays = options.maxPlays ?? 64
  const variants = planMaterialVariants(sources, options.variantBudget, lifecycle?.plans)
  const projectedMeshes = sources.some(source =>
    Object.values(source.layers).some(
      layer => layer.type === 'emitter' && layer.settings.meshSelection?.by === 'projectedSize',
    ),
  )
  const root = new T.Group()
  root.name = 'VFX'
  // All batches, strip points and lights were already evaluated in world
  // space. The host parent controls visibility, not a second spatial transform.
  root.matrixWorldAutoUpdate = false
  const owners: Owner[] = []
  function own<P extends Owner>(pass: P): P {
    owners.push(pass)
    return pass
  }
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    releaseDrawResources([() => detachGroup(root), () => release(owners)])
  }
  function setup() {
    if (lifecycle) own(lifecycle)
    const quality = own(new QualityFrame())
    const trails = own(createTrails(assets, sources, options, lifecycle?.selected))
    const particles = own(createParticles(assets, sources, options, trails, lifecycle?.selected))
    const ribbons = own(createRibbons(assets, sources, options, weapon))
    const windows = own(createWindows(assets, sources, options))
    root.add(particles.root, ribbons.root, trails.root, windows.root)
    if (lifecycle) root.add(lifecycle.root)
    const limits: QualityLimits = { ...particles.limits, ...ribbons.limits, ...windows.limits }
    // Every pass competes for the same per-frame grants before committing draws.
    // The runtime supplies a frame producer so a rejected view or budget
    // cannot consume a simulation tick or a scheduled event.
    function draw(input: readonly RenderPlay[] | (() => readonly RenderPlay[]), frame: DrawFrame) {
      check(!disposed && !assets.disposed, '/renderer', 'renderer or assets disposed')
      check(
        Number.isFinite(frame.clock) && Number.isFinite(frame.step) && frame.step >= 0,
        '/frame',
        'invalid clock or step',
      )
      quality.begin(frame.views, frame, limits)
      if (projectedMeshes) projectedView(frame.sortCamera ?? frame.views?.[0])
      else if (frame.sortCamera !== undefined) sortView(frame.sortCamera)
      const plays = typeof input === 'function' ? input() : input
      check(plays.length <= maxPlays, '/plays', 'exceeded concurrent play limit')
      const active: RenderPlay[] = [],
        ids = new Set<string>()
      for (const play of plays) {
        check(roots.has(play.program), '/plays/program', 'program was not prepared')
        check(
          typeof play.id === 'string' && play.id.length > 0 && !ids.has(play.id),
          '/plays/id',
          'expected unique play IDs',
        )
        checkTransform(play)
        ids.add(play.id)
        gather(play, active)
      }
      ids.clear()
      for (const item of active) {
        check(!ids.has(item.id), '/plays/id', 'ambiguous child play ID')
        ids.add(item.id)
      }
      trails.prepare(active, frame, quality)
      try {
        particles.prepare(active, frame, quality)
        ribbons.prepare(active, frame, quality, plays)
        windows.prepare(active, frame, quality)
        const renderPools = lifecycle?.prepare(active, frame, quality)
        const renderDirect = lifecycle?.stateless?.prepare(active, frame, quality)
        const plan = quality.resolve()
        const particleStats = particles.render()
        const ribbonStats = ribbons.render()
        const trailStats = trails.render()
        const windowStats = windows.render()
        const pool = renderPools?.()
        const stateless = renderDirect?.()
        return {
          ...particleStats,
          ...(pool && { pool }),
          ...(stateless && { stateless }),
          plays: plays.length,
          outputs: active.length,
          lights: windowStats.lights,
          lightCandidates: windowStats.lightCandidates,
          particles: particleStats,
          ribbons: ribbonStats,
          trails: trailStats,
          windows: windowStats,
          quality: plan,
          totalCalls:
            particleStats.calls +
            ribbonStats.calls +
            trailStats.calls +
            windowStats.calls +
            (pool?.calls ?? 0) +
            (stateless?.calls ?? 0),
        }
      } catch (error) {
        windows.abort()
        try {
          particles.abort()
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], 'VFX frame aborted')
        }
        throw error
      }
    }
    return {
      root,
      particles,
      trails,
      ribbons,
      windows,
      quality,
      limits,
      variants,
      lifecycle,
      draw,
      dispose,
      get disposed() {
        return disposed
      },
    }
  }
  try {
    return setup()
  } catch (error) {
    try {
      dispose()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'VFX renderer setup failed')
    }
    throw error
  }
}
export type VfxRenderer = ReturnType<typeof createRenderer>
export type DrawStats = ReturnType<VfxRenderer['draw']>
