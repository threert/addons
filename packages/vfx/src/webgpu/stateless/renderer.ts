import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { captureMaterialBudget } from '../../analysis/shaders.ts'
import { check, fail } from '../../error.ts'
import { outputsOf } from '../../renderers/index.ts'
import { record } from '../../source.ts'
import { ParameterFrame, validateGlobals } from '../../parameters.ts'
import { captureTriggers, clock, refreshTriggers, type CapturedTrigger } from '../../stateless/clock.ts'
import { planStateless, type StatelessLayer } from '../../stateless/plan.ts'
import { captureShaderBudget, shaderMeasurements } from '../analysis/measure.ts'
import { storageBackend } from '../backend.ts'
import { assertCompiled } from '../compile-status.ts'
import { captureTargets, compileTarget, exclusivePrewarm } from '../prewarm.ts'
import { detachGroup, releaseDrawResources } from '../release.ts'
import { Visibility } from '../visibility.ts'
import { batchRadius } from './bounds.ts'
import { buildDraw } from './draw.ts'
import { createTable, type FrameCounts } from './table.ts'
import type { StatelessRendererOptions, StatelessRenderer, StatelessSeek } from './types.ts'

/** Build and compile detached draws against the final target formats. Only
 * the shared clock, live launch records and instance counts change on seek. */
export async function createStatelessRenderer(
  renderer: T.WebGPURenderer,
  input: StatelessRendererOptions,
): Promise<StatelessRenderer> {
  const {
    camera,
    scene,
    assets,
    program,
    signal,
    sceneColor,
    sampleSceneDepth,
    maxPlays,
    maxParticles,
    maxDraws,
    maxBytes,
    maxBursts,
  } = input
  const plan = planStateless(program, { maxPlays, maxParticles, maxDraws, maxBytes, maxBursts })
  const [issue] = plan.reasons
  if (issue) fail(issue.pointer, issue.message)
  const globals = input.globals === undefined ? undefined : new ParameterFrame(input.globals)
  validateGlobals(program, globals?.source)
  globals?.current()
  check(camera?.isCamera, '/prewarm/camera', 'expected a camera')
  check(!scene || scene.isScene, '/prewarm/scene', 'expected a scene')
  const targets = captureTargets(input.targets)
  const shaderBudget = captureShaderBudget(input.shaderBudget),
    materialBudget = captureMaterialBudget(input.materialBudget)
  function alive() {
    signal?.throwIfAborted()
    check(assets && !assets.disposed, '/assets', 'expected live particle resources')
  }
  alive()
  if (!renderer.initialized) await renderer.init()
  const backend = storageBackend(renderer)
  check(backend, '/renderer', 'expected a native WebGPU renderer with storage attributes')
  const { device } = backend
  const host = { assets, renderer, program, sceneColor, sampleSceneDepth }

  return exclusivePrewarm(device, async () => {
    alive()
    const root = new T.Group(),
      views = new Visibility(),
      time = uniform(0, 'uint')
    root.name = 'Stateless ' + program.definition.id
    const tables: ReturnType<typeof createTable>[] = [],
      draws: ReturnType<typeof buildDraw>[] = []
    const costs = shaderMeasurements(shaderBudget, materialBudget, assets.programs)
    let disposed = false
    function dispose() {
      if (disposed) return
      disposed = true
      releaseDrawResources([() => detachGroup(root), ...draws, ...tables])
    }
    function live() {
      check(!disposed && !assets.disposed, '/stateless', 'renderer or assets already disposed')
    }
    function group(layer: StatelessLayer) {
      const table = createTable(layer, backend!)
      tables.push(table)
      const meshes: T.Mesh<T.InstancedBufferGeometry>[] = []
      for (const [name, o] of outputsOf(layer.emitter.settings)) {
        if (o.visible === false) continue
        const draw = buildDraw(layer, name, o, table.buffer, time, host)
        draws.push(draw)
        meshes.push(draw.mesh)
        root.add(draw.mesh)
      }
      const radius = batchRadius(layer, assets)
      function display(count: number) {
        for (const mesh of meshes) {
          mesh.visible = count > 0
          mesh.geometry.instanceCount = count
        }
      }
      return { table, radius, display }
    }
    try {
      device.pushErrorScope('validation')
      let validation: GPUError | null = null,
        groups: ReturnType<typeof group>[]
      try {
        groups = plan.layers.map(group)
        const objects = new Set<T.Object3D>(root.children)
        async function compile(i: number) {
          await compileTarget(renderer, () => renderer.compileAsync(root, camera, scene))
          alive()
          const compiled = assertCompiled(renderer, objects, i)
          check(
            !compiled || new Set(compiled.compiled.map(d => d.object)).size === draws.length,
            '/prewarm/targets/' + i,
            'expected all draws to compile, check camera layers',
          )
          costs.add(compiled, draws.length)
        }
        if (!targets) await compile(0)
        else
          for (const [i, target] of targets.entries()) {
            const previous = renderer.getRenderTarget()
            const face = renderer.getActiveCubeFace(),
              level = renderer.getActiveMipmapLevel()
            try {
              if (target) renderer.initRenderTarget(target)
              renderer.setRenderTarget(target)
              await compile(i)
            } finally {
              renderer.setRenderTarget(previous, face, level)
            }
          }
        await device.queue.onSubmittedWorkDone()
      } finally {
        validation = await device.popErrorScope()
      }
      check(!validation, '/prewarm', validation?.message ?? 'stateless pipeline validation failed')
      alive()

      for (const group of groups) group.display(0)
      let prepared = groups.map(g => g.table.prepare([], g.radius))
      let triggers: CapturedTrigger[] = [],
        last: ReturnType<ParameterFrame['current']> | undefined
      function prepare(next: CapturedTrigger[], snapshot: typeof last) {
        live()
        const rows = groups.map((g, i) => g.table.prepare(next, g.radius, prepared[i]))
        triggers = next
        prepared = rows
        last = snapshot
      }
      return {
        root,
        plan,
        shaders: costs.finish(),
        get disposed() {
          return disposed
        },
        setTriggers(input) {
          live()
          const snapshot = globals?.current()
          prepare(captureTriggers(program, plan.cost.maxPlays, input, snapshot), snapshot)
          for (const group of groups) group.display(0)
        },
        seek(seconds: number, options: StatelessSeek = {}) {
          live()
          record(options as unknown, '/seek', ['views', 'budget'])
          const us = clock(seconds),
            { budget = plan.cost.particles } = options
          check(
            Number.isSafeInteger(budget) && budget >= 0,
            '/seek/budget',
            'expected a non-negative slot limit',
          )
          if (globals && plan.globals.length) {
            const snapshot = globals.current()
            if (snapshot !== last) prepare(refreshTriggers(program, triggers, snapshot), snapshot)
          }
          views.begin(options.views ?? [])
          time.value = us >>> 0
          const frame: FrameCounts = {
            bursts: 0,
            candidates: 0,
            culled: 0,
            dropped: 0,
            particles: 0,
            draws: 0,
            uploadedBytes: 0,
          }
          for (let i = 0; i < groups.length; i++) {
            const { table, display } = groups[i]
            const count = table.update(prepared[i], us, program.durationUs, budget, views, frame)
            display(count)
            if (count) frame.draws += plan.layers[i].outputs.length
          }
          return { time: us * 1e-6, ...frame, dispatches: 0, ticks: 0 }
        },
        dispose,
      }
    } catch (error) {
      return releaseDrawResources([dispose], error)
    }
  })
}
