import * as T from 'three/webgpu'
import type { EffectProgram } from '../../types.ts'
import type { PoolPlans } from '../../execution/pool.ts'
import type { StatelessLayer } from '../../stateless/plan.ts'
import { outputsOf } from '../../renderers/index.ts'
import { releaseDrawResources } from '../release.ts'

type Shell = T.Mesh<T.InstancedBufferGeometry, T.NodeMaterial>
type Views = Map<string, Shell>

/** With equal queue and depth Three breaks ties using object id. Reserve the
 * actual meshes in authored order before asynchronous pool construction can
 * separate the two paths. The placeholders never reach the renderer. */
export function drawOrder() {
  const rows = new Map<EffectProgram, Map<StatelessLayer, Views>[]>()
  let geometry: T.InstancedBufferGeometry | undefined, material: T.NodeMaterial | undefined
  function shell() {
    return new T.Mesh((geometry ??= new T.InstancedBufferGeometry()), (material ??= new T.NodeMaterial()))
  }
  function reserve(program: EffectProgram, plans: PoolPlans) {
    const device = Object.values(plans).find(plan => plan.path === 'stateless' || plan.path === 'pool')
    if (!device) return
    const frames: Map<StatelessLayer, Views>[] = []
    rows.set(program, frames)
    return Array.from({ length: device.slots }, (_, slot) => {
      const pooled = new Map<string, Views>(),
        light = new Map<StatelessLayer, Views>()
      frames.push(light)
      for (const [key, plan] of Object.entries(plans)) {
        if (plan.path === 'stateless') {
          // A shared table has a single draw per output, placed at its first slot.
          if (slot > 0 && plan.batchSlots) continue
          // All count groups of an output must sort together, before the next output.
          const groups = plan.stateless!
          for (const group of groups) light.set(group, new Map())
          for (const name of groups[0].outputs) {
            for (const group of groups) light.get(group)!.set(name, shell())
          }
        } else if (plan.path === 'pool') {
          const layer = program.layers[key]
          if (layer.type === 'emitter')
            pooled.set(key, new Map(outputsOf(layer.settings).map(([name]) => [name, shell()])))
        }
      }
      return (layer: string, output: string) => pooled.get(layer)?.get(output)
    })
  }
  return {
    reserve,
    mesh(program: EffectProgram, slot: number, layer: StatelessLayer, output: string) {
      return rows.get(program)?.[slot]?.get(layer)?.get(output)
    },
    dispose() {
      rows.clear()
      releaseDrawResources([geometry, material])
    },
  }
}
