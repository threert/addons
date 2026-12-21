import type * as T from 'three/webgpu'
import { selectionBytes } from '../../stateless/batch.ts'
import { outputsOf } from '../../renderers/index.ts'
import type { StatelessLayer } from '../../stateless/plan.ts'
import type { EffectProgram } from '../../types.ts'
import type { StaticResources } from '../assets.ts'
import type { storageBackend } from '../backend.ts'
import type { RendererOptions } from '../contracts.ts'
import { releaseDrawResources } from '../release.ts'
import { batchRadius } from './bounds.ts'
import { buildDraw } from './draw.ts'
import type { StatelessPassControls } from './runtime.ts'
import { sharedSelection } from './selection.ts'
import { createRows } from './table.ts'

type Backend = NonNullable<ReturnType<typeof storageBackend>>
type Options = RendererOptions & { renderer: T.WebGPURenderer }
interface Output {
  name: string
  draw: ReturnType<typeof buildDraw>
  selection: ReturnType<typeof sharedSelection>
}

/** One launch table per layer. A slot owns the same row interval for its
 * whole lifetime; changing a neighbour's visibility never moves its data.
 * Outputs share rows but compact instance ranges independently. */
export function createSharedDraw(
  root: T.Group,
  program: EffectProgram,
  layer: StatelessLayer,
  slots: number,
  widths: number,
  assets: StaticResources,
  backend: Backend,
  options: Options,
  controls?: StatelessPassControls,
) {
  const radius = batchRadius(layer, assets)
  const rows = createRows(layer, backend, slots)
  const outputs: Output[] = []
  function dispose() {
    for (const {
      draw: { mesh },
    } of outputs)
      mesh.visible = false
    releaseDrawResources([...outputs.map(o => o.draw), rows])
  }
  try {
    for (const [name, output] of outputsOf(layer.emitter.settings)) {
      if (output.visible === false) continue
      const selection = sharedSelection(slots, layer.particles, widths > 1)
      const reserved = controls?.mesh(program, 0, layer, name)
      const draw = buildDraw(
        layer,
        name,
        output,
        rows.buffer,
        selection.clock,
        { ...options, assets, program },
        selection.node,
        reserved,
      )
      outputs.push({ name, draw, selection })
      draw.mesh.visible = false
      draw.mesh.userData.vfx.batched = true
      root.add(draw.mesh)
    }

    let dirty = false,
      calls = 0
    function present() {
      if (!dirty) return calls
      calls = 0
      for (const {
        draw: { mesh },
        selection,
      } of outputs) {
        const count = selection.compact()
        mesh.geometry.instanceCount = count
        mesh.visible = count > 0
        if (count) calls++
      }
      dirty = false
      return calls
    }
    function assign(index: number, change?: Change) {
      for (const { name, selection } of outputs) {
        const row = selection.ranges[index]
        const count = change?.enabled?.has(name) ? change.instances : 0
        if (row.y !== count) dirty = true
        row.y = count
        row.z = change?.total ?? 0
        row.w = (change?.now ?? 0) >>> 0
        if (change) selection.cuts?.[index].set(change.total, change.grant, change.rank, change.base)
      }
    }
    // Only adjacent dirty rows are merged. Disjoint changes never force a
    // rewrite of untouched plays. A failed submission invalidates the host
    // mirror of pending rows, leaving subsequent retries deterministic.
    interface Change {
      first: number
      end: number
      total: number
      grant: number
      instances: number
      rank: number
      base: number
      now: number
      enabled?: ReadonlySet<string>
    }
    const changes: Change[] = Array.from({ length: slots }, () => ({
      first: 0,
      end: 0,
      total: 0,
      grant: 0,
      instances: 0,
      rank: 0,
      base: 0,
      now: 0,
    }))
    let left = slots,
      right = 0
    function lease(index: number) {
      const change = changes[index]
      function upload(first: number, end: number) {
        change.first = first
        change.end = end
        return (end - first) * layer.stride * 16
      }
      function update(
        total: number,
        grant: number,
        rank: number,
        base: number,
        instances: number,
        now: number,
        enabled: ReadonlySet<string>,
      ) {
        left = Math.min(left, index)
        right = Math.max(right, index + 1)
        change.total = total
        change.grant = grant
        change.rank = rank
        change.base = base
        change.instances = instances
        change.now = now
        change.enabled = enabled
      }
      function hide() {
        assign(index)
      }
      return { rows, radius, offset: index * layer.bursts, upload, update, hide }
    }

    function finish(commit: boolean) {
      for (let i = left; i < right; i++) {
        const row = changes[i]
        if (commit && row.enabled) assign(i, row)
        if (!commit && row.end) rows.data.fill(NaN, row.first * layer.stride * 4, row.end * layer.stride * 4)
        row.first = row.end = 0
        row.enabled = undefined
      }
      left = slots
      right = 0
    }
    function flush() {
      let first = 0,
        end = 0
      for (let i = left; i < right; i++) {
        const row = changes[i]
        if (!row.end) continue
        if (end !== row.first) {
          if (end) rows.upload(first, end)
          first = row.first
        }
        end = row.end
      }
      if (end) rows.upload(first, end)
    }
    return { lease, present, flush, finish, dispose, uniformBytes: selectionBytes(widths) * slots }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
export type SharedDraw = ReturnType<typeof createSharedDraw>
export type SharedLease = ReturnType<SharedDraw['lease']>
