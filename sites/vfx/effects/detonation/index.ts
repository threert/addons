import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Host, Skill } from '../../stage/cast.ts'
import { timeline, loadMaps, type Draw } from './core.ts'
import { pressure } from './pressure.ts'
import { runes } from './runes.ts'
import { coals } from './coals.ts'
import { particles } from './particles.ts'
import { impact } from './impact.ts'
import { optics } from './optics.ts'
import { lighting } from './lighting.ts'
import { terrain } from './terrain.ts'
import { crust } from './crust.ts'
import { gashes } from './gashes.ts'
import { drones } from './drone.ts'

export const parameters = [
  {
    id: 'sealSpan',
    label: 'Sky seal diameter',
    min: 0.6,
    max: 1.35,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'sealSpin',
    label: 'Rune rotation',
    min: -1.5,
    max: 2,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'fireball',
    label: 'Fireball radius',
    min: 0.6,
    max: 1.45,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.5,
  },
  {
    id: 'plumeWidth',
    label: 'Plume width',
    min: 0.5,
    max: 1.75,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.7,
  },
  {
    id: 'debrisSize',
    label: 'Rock size',
    min: 0,
    max: 1.75,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.7,
  },
  {
    id: 'smokeOpacity',
    label: 'Smoke opacity',
    min: 0,
    max: 1.25,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 5.1,
  },
  {
    id: 'ventHeight',
    label: 'Crater flame height',
    min: 0.35,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 7.05,
  },
  ...castControls,
]

export async function create(h: Host): Promise<Skill> {
  const maps = await loadMaps()
  const timing = timeline(h)
  const ground = terrain(h.scene, timing.target)
  const scope = new T.Object3D()
  const focus = new T.Object3D()
  scope.name = 'SkillExplosion'
  focus.name = 'Explosion / Target'
  focus.position.copy(timing.target)
  scope.add(focus)
  h.root.add(scope)
  const layers: Draw[] = [
    crust(scope, h, ground.bed, maps),
    gashes(focus, timing, maps, ground.bed),
    runes(focus, scope, maps, timing, ground),
    pressure(focus, maps, timing),
    coals(focus, maps, timing, ground),
    particles(focus, maps, timing),
    impact(focus, timing, ground.bed),
    drones(focus, maps, timing),
    optics(scope, timing),
    lighting(scope, h, timing, ground.pit),
  ]
  return {
    draw(f) {
      const time = timing.clock(f)
      for (const draw of layers) draw(f, time)
    },
    dispose() {
      scope.removeFromParent()
      const resources = new Set<{ dispose(): void }>(Object.values(maps))
      scope.traverse(obj => {
        if (obj instanceof T.InstancedMesh) resources.add(obj)
        if (obj instanceof T.Mesh) {
          resources.add(obj.geometry)
          if (Array.isArray(obj.material)) obj.material.forEach(mat => resources.add(mat))
          else resources.add(obj.material)
        }
        if (obj instanceof T.Light) resources.add(obj)
      })
      for (const resource of resources) resource.dispose()
      scope.clear()
    },
  }
}
