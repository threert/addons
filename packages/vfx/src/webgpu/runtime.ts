import { nativeBackend } from './backend.ts'
import * as T from 'three/webgpu'
import { compileLibrary, ticks } from '../compiler.ts'
import { check, child, fail } from '../error.ts'
import { freeze, id as identifier, record, snapshot } from '../source.ts'
import { explainError, type Diagnostic } from '../diagnostics/errors.ts'
import { releaseDrawResources } from './release.ts'
import { captureGpuSurfaces } from './sampling/index.ts'
import { capturePolicy } from '../execution/pool.ts'
import { VfxPlayer } from '../player.ts'
import type { ParameterSource } from '../collection.generated.ts'
import { ParameterFrame, validateGlobals } from '../parameters.ts'
import {
  captureVariantBudget,
  compileVariantBuild,
  variantBudgets,
  type VariantProfile,
} from '../variants.ts'
import { prepareVariantLibrary } from './analysis/build.ts'
import { captureChannelBursts } from './channels/index.ts'
import { captureLibraryLoad } from './analysis/load.ts'
import {
  createRuntimeSimulationCache,
  resumeSimulationCaches,
  type SimulationCacheOptions,
} from './cache/runtime.ts'
import { DEFAULT_SIMULATION_HZ } from '../timing.ts'
import type { EffectInstance, EffectProgram, PlayOptions, Resources } from '../types.ts'
import { type MaterialProgram } from './program.ts'
import type { StaticResources } from './assets.ts'
import type { DrawFrame, RenderPlay, RendererOptions } from './contracts.ts'
import { prewarmRenderer, type WarmupOptions } from './prewarm.ts'
import { checkTransform } from './transform.ts'
import { createRuntimeRenderer, type VfxRenderer } from './renderer.ts'

export type Playback = Omit<PlayOptions, 'createOutput'> &
  Pick<RenderPlay, 'priority' | 'seed' | 'quaternion' | 'scale'>
export interface LoadOptions extends WarmupOptions {
  /** A borrowed parameter collection for this generation. */
  globals?: ParameterSource
  /** URL loads are owned by the runtime. An existing set is borrowed. */
  assets?: string | readonly string[] | StaticResources
  /** Supply material programs without importing their implementations in the player. */
  programs?: readonly MaterialProgram[]
  fields?: Resources['fields']
  /** Select entry effects and a device tier before allocating library resources. */
  variantProfile?: VariantProfile
}
type View = {
  handle: EffectInstance
  options: Pick<RenderPlay, 'priority' | 'seed' | 'quaternion' | 'scale'>
}
interface Session {
  graphics: VfxRenderer
  programs: ReadonlyMap<string, EffectProgram>
  player: VfxPlayer
  views: Map<string, View>
  owned?: { dispose(): void }
  /** Last-resort view for depth sorting only. It never enables culling. */
  sortCamera?: T.Camera
}

function retire(session?: Session) {
  if (!session) return
  releaseDrawResources([session.player, () => session.views.clear(), session.graphics, session.owned])
}

/** One group for a complete library. A successful replacement starts a fresh
 * simulation. A failed load leaves the active generation and its plays intact. */
export class VfxRuntime {
  readonly root = new T.Group()
  readonly #renderer: T.WebGPURenderer
  readonly #options: RendererOptions
  #session?: Session
  #pending?: AbortController
  #work: Promise<unknown> = Promise.resolve()
  #disposed = false
  #serial = 0
  #generation = 0
  #clock = 0

  constructor(renderer: T.WebGPURenderer, options: Omit<RendererOptions, 'renderer'> = {}) {
    this.#renderer = renderer
    const { depthSurfaces, stageKernels, diagnostics } = options
    if (diagnostics !== undefined)
      check(
        typeof diagnostics?.draw === 'function' && typeof diagnostics.captureError === 'function',
        '/diagnostics',
        'expected a VfxDiagnostics instance',
      )
    const variantBudget = captureVariantBudget(options.variantBudget)
    const pool = options.pool === undefined ? undefined : capturePolicy(options.pool)
    if (options.particleMotion !== undefined)
      check(typeof options.particleMotion === 'boolean', '/particleMotion', 'expected a boolean')
    if (options.batchSubmissions !== undefined)
      check(typeof options.batchSubmissions === 'boolean', '/batchSubmissions', 'expected a boolean')
    const channelBursts =
      options.channelBursts === undefined ? undefined : captureChannelBursts(options.channelBursts)
    if (channelBursts)
      check(options.gpuChannels, '/gpuChannels', 'channel bursts require a GPU channel registry')
    if (options.gpuChannels !== undefined) {
      check(pool, '/pool', 'GPU channels require an enabled particle pool')
      const bus = options.gpuChannels
      check(
        typeof bus?.begin === 'function' &&
          typeof bus.commit === 'function' &&
          typeof bus.abort === 'function' &&
          typeof bus.active === 'boolean',
        '/gpuChannels',
        'expected a GPU channel registry',
      )
    }
    if (options.gpuSurfaces !== undefined)
      check(pool, '/pool', 'GPU surfaces require an enabled particle pool')
    const gpuSurfaces =
      options.gpuSurfaces === undefined ? undefined : captureGpuSurfaces(options.gpuSurfaces, renderer)
    if (depthSurfaces !== undefined) {
      record(depthSurfaces, '/depthSurfaces')
      for (const [name, get] of Object.entries(depthSurfaces)) {
        const path = child('/depthSurfaces', name)
        identifier(name, path)
        check(typeof get === 'function', path, 'expected a host depth provider')
      }
    }
    if (stageKernels !== undefined) record(stageKernels, '/stageKernels')
    this.#options = {
      ...options,
      renderer,
      pool,
      variantBudget,
      channelBursts,
      gpuSurfaces,
      depthSurfaces: depthSurfaces && Object.freeze({ ...depthSurfaces }),
      stageKernels:
        stageKernels && (freeze(snapshot({ stageKernels }).stageKernels) as RendererOptions['stageKernels']),
    }
    this.root.name = 'ThreeRT VFX'
  }
  get activeCount() {
    return this.#session?.player.activeCount ?? 0
  }
  /** Physical play ceiling shared by the renderer and any host coordinator. */
  get maxPlays() {
    return this.#options.maxPlays ?? 64
  }
  get disposed() {
    return this.#disposed
  }
  get generation() {
    return this.#generation
  }
  get time() {
    return this.#clock
  }
  get loading() {
    return !!this.#pending
  }
  get graphics() {
    return this.#session?.graphics
  }
  /** Stable renderer identity for a live root. Released and foreign handles
   * have no identity in the current generation. */
  playId(handle: EffectInstance) {
    const session = this.#session
    if (session) for (const [id, view] of session.views) if (view.handle === handle) return id
    return undefined
  }
  /** Borrow the resident slot of a live top-level handle for instrumentation.
   * The slot can be reassigned immediately after stop, disposal or replacement. */
  pool(handle: EffectInstance, layer: string) {
    const session = this.#session
    if (session)
      for (const [id, view] of session.views) {
        if (view.handle === handle) return session.graphics.lifecycle?.get(id, layer)
      }
    return undefined
  }
  /** Preview a device snapshot without moving any play's timeline. */
  async simulationCache(handle: EffectInstance, options: SimulationCacheOptions = {}) {
    const session = this.#session
    if (session)
      for (const [id, view] of session.views) {
        if (view.handle === handle) return createRuntimeSimulationCache(session.graphics, id, options)
      }
    return fail('/cache/play', 'expected an active play owned by this runtime')
  }
  /** Borrow the owning stage sequence for counters and named device buffers. */
  stages(handle: EffectInstance, layer: string) {
    const session = this.#session
    if (session)
      for (const [id, view] of session.views) {
        if (view.handle === handle) return session.graphics.lifecycle?.stages(id, layer)
      }
    return undefined
  }
  program(id: string) {
    const program = this.#session?.programs.get(id)
    check(program, child('/effects', id), 'effect is not prepared')
    return program
  }

  // A replacement is staged independently from the active group.
  async replace(definitions: readonly object[], options: LoadOptions) {
    try {
      return await this.#replace(definitions, options)
    } catch (error) {
      this.#options.diagnostics?.captureError(error, 'load', this.#generation)
      throw error
    }
  }
  async #replace(definitions: readonly object[], options: LoadOptions) {
    check(!this.#disposed, '/runtime', 'runtime disposed')
    const { inputs, options: captured, profile, source, bindings } = captureLibraryLoad(definitions, options)
    options = { ...captured, fields: options.fields?.map(f => ({ ...f })) }
    if (options.globals !== undefined) {
      const parameters = new ParameterFrame(options.globals)
      parameters.current()
      options.globals = parameters.source
    }
    const controller = new AbortController()
    const cancel = () => controller.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', cancel, { once: true })
    this.#pending?.abort()
    this.#pending = controller
    const signal = controller.signal
    const prepare = async () => {
      let graphics: VfxRenderer | undefined, owned: Session['owned']
      try {
        signal.throwIfAborted()
        const prepared = await prepareVariantLibrary(
          inputs,
          source,
          bindings,
          profile,
          this.#renderer,
          signal,
          options.materialBudget,
        )
        owned = prepared.owned
        const { resources, build, materialBudget } = prepared
        signal.throwIfAborted()
        const registry = { ...resources.resources, fields: options.fields ?? resources.resources.fields }
        const programs = build ? compileVariantBuild(build, registry) : compileLibrary(inputs, registry)
        const { variantBudget, shaderBudget } = variantBudgets(
          build,
          this.#options.variantBudget,
          options.shaderBudget,
        )
        const seen = new Set<EffectProgram>()
        for (const [id, program] of programs)
          validateGlobals(program, options.globals, child('/effects', id), seen)
        if (!this.#renderer.initialized) await this.#renderer.init()
        signal.throwIfAborted()
        check(nativeBackend(this.#renderer), '/renderer', 'WebGPU is required')
        graphics = await createRuntimeRenderer(
          resources,
          [...programs.values()],
          { ...this.#options, variantBudget },
          signal,
        )
        // Standard draw streams grow with the number of concurrent plays. Use
        // the planner's expected population unless the caller chose a different warmup.
        const copies = options.copies ?? Math.min(4096, this.#options.pool?.concurrency?.expectedPlays ?? 1)
        const warmup = await prewarmRenderer(graphics, resources, this.#renderer, {
          ...options,
          copies,
          shaderBudget,
          materialBudget,
          signal,
        })
        signal.throwIfAborted()
        check(!resources.disposed, '/assets', 'resources disposed while preparing the effect library')
        const previous = this.#session
        const stopped = previous?.player.activeCount ?? 0
        const next: Session = {
          programs,
          graphics,
          owned,
          player: new VfxPlayer({ execution: graphics.lifecycle?.execution, globals: options.globals }),
          views: new Map(),
        }
        for (const group of graphics.particles.groups.values()) {
          if (group.sorting && group.sorting.sort.by !== 'attribute') {
            next.sortCamera = options.camera
            break
          }
        }
        if (graphics.lifecycle?.cameraSort) next.sortCamera = options.camera
        this.root.add(graphics.root)
        // Object3D callbacks can synchronously cancel or dispose this runtime.
        signal.throwIfAborted()
        check(
          graphics.root.parent === this.root && !graphics.disposed && !resources.disposed,
          '/runtime',
          'staged effect resources were detached or disposed during attachment',
        )
        this.#session = next
        graphics = undefined
        owned = undefined
        this.#clock = 0
        this.#generation++
        // This generation is committed. Reporting a failed load here would
        // incorrectly tell the caller that the previous library is still live.
        let retirementFailure: Diagnostic | undefined
        try {
          retire(previous)
        } catch (error) {
          retirementFailure = explainError(error)
          this.#options.diagnostics?.captureError(error, 'dispose', this.#generation - 1)
        }
        return {
          generation: this.#generation,
          effects: [...programs.keys()],
          stopped,
          warmup,
          ...(prepared.report && { build: prepared.report }),
          ...(retirementFailure && { retirementFailure }),
        }
      } catch (error) {
        return releaseDrawResources([graphics, owned], error)
      }
    }
    // Order replacement and disposal within this runtime. The prewarmer also
    // serializes device access across runtimes.
    const work = this.#work.then(prepare)
    this.#work = work.then(
      () => {},
      () => {},
    )
    try {
      return await work
    } finally {
      if (this.#pending === controller) this.#pending = undefined
      options.signal?.removeEventListener('abort', cancel)
    }
  }
  play(name: string, options: Playback = {}) {
    try {
      return this.#play(name, options)
    } catch (error) {
      this.#options.diagnostics?.captureError(error, 'play', this.#generation)
      throw error
    }
  }
  #play(name: string, options: Playback) {
    const session = this.#session
    check(session, '/runtime', 'no effect library loaded')
    check(session.player.activeCount < this.maxPlays, '/plays', 'exceeded concurrent play limit')
    const { seed, priority, scale, quaternion: rotation, ...input } = options
    checkTransform({ seed, priority, scale, quaternion: rotation })
    const quaternion =
      rotation && Object.freeze([rotation[0], rotation[1], rotation[2], rotation[3]] as const)
    const id = 'play' + ++this.#serial
    const handle = session.player.play(this.program(name), {
      ...input,
      seed,
      scale,
      quaternion,
      createOutput: () => ({
        update() {},
        dispose: () => {
          session.views.delete(id)
          releaseDrawResources([
            () => session.graphics.lifecycle?.stop(id),
            () => session.graphics.ribbons.stop(id),
            () => {
              if (this.#session === session) session.graphics.particles.stop(id)
            },
          ])
        },
      }),
    })
    try {
      session.graphics.lifecycle?.acquire(id, handle.program)
      session.graphics.ribbons.acquire(id, handle.program)
    } catch (error) {
      handle.dispose()
      throw error
    }
    session.views.set(id, { handle, options: { seed, priority, scale, quaternion } })
    return handle
  }

  update(dt: number, options: Partial<DrawFrame> = {}) {
    const session = this.#session,
      diag = this.#options.diagnostics
    let frame: DrawFrame
    try {
      check(session, '/runtime', 'no effect library loaded')
      check(
        Number.isFinite(dt) && dt >= 0 && Number.isSafeInteger(ticks(dt)),
        '/deltaSeconds',
        'invalid delta time',
      )
      // Only the timeline advances with dt. Changing the integration grid
      // on every frame would invalidate persistent motion checkpoints.
      const clock = options.clock ?? this.#clock + dt,
        step = options.step ?? 1 / (this.#options.pool?.hz ?? DEFAULT_SIMULATION_HZ)
      check(Number.isFinite(clock) && Number.isFinite(step) && step >= 0, '/frame', 'invalid clock or step')
      frame = { ...options, clock, step }
      if (session.sortCamera && frame.sortCamera === undefined)
        frame.sortCamera = frame.views?.[0] ?? session.sortCamera
    } catch (error) {
      diag?.captureError(error, 'update', this.#generation)
      throw error
    }
    const produce = () => {
      resumeSimulationCaches(session.graphics)
      session.player.update(dt)
      this.#clock += dt
      const plays: RenderPlay[] = []
      for (const [id, { handle, options }] of session.views) {
        plays.push({ ...options, id, program: handle.program, frame: handle.frame })
      }
      return plays
    }
    // A host may group multiple worlds in one epoch. An implicitly opened
    // epoch belongs to this update alone and must never leak on failure.
    const bus = this.#options.gpuChannels
    const epoch = bus && !bus.active ? bus : undefined
    try {
      epoch?.begin(dt)
      const stats = diag
        ? diag.draw(session.graphics, frame, produce, {
            generation: this.#generation,
            dt,
            root: this.root,
            views: session.views,
          })
        : session.graphics.draw(produce, frame)
      epoch?.commit()
      return stats
    } catch (error) {
      if (epoch?.active) releaseDrawResources([() => epoch.abort()], error)
      throw error
    }
  }

  async dispose() {
    if (!this.#disposed) {
      this.#disposed = true
      this.#pending?.abort()
      const active = this.#session
      this.#session = undefined
      try {
        releaseDrawResources([() => this.root.removeFromParent(), () => retire(active)])
      } catch (error) {
        this.#options.diagnostics?.captureError(error, 'dispose', this.#generation)
        throw error
      } finally {
        await this.#work
      }
    } else await this.#work
  }
}
