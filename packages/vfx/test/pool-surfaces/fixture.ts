import * as T from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { materialRenderState, type EffectDefinition, type DistanceVolume } from '../../src/index.ts'
import type { MaterialProgram } from '../../src/webgpu/program.ts'
import { particle } from '../execution/fixture.ts'

export function rig() {
  const geometry = new T.BufferGeometry()
  const pos = [-2, 0, 0, -2, 0, 1, -1, 0, 0, 1, 0, 0, 1, 0, 1, 2, 0, 0]
  const weights: number[] = [],
    joints: number[] = []
  for (let i = 0; i < 6; i++) {
    weights.push(i === 5 ? 0.25 : 1, i === 5 ? 0.75 : 0, 0, 0)
    joints.push(0, 1, 0, 0)
  }
  geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(joints, 4))
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4))
  geometry.setIndex([2, 1, 0, 0, 1, 2, 3, 4, 5, 0, 0, 0])
  geometry.setDrawRange(3, 9)
  const mesh = new T.SkinnedMesh(geometry, new T.MeshBasicMaterial()),
    root = new T.Bone(),
    tip = new T.Bone()
  root.add(tip)
  mesh.add(root)
  mesh.bind(new T.Skeleton([root, tip]))
  return {
    mesh,
    tip,
    geometry,
    dispose() {
      mesh.skeleton.dispose()
      mesh.material.dispose()
      geometry.dispose()
    },
  }
}

export function floor(y = 0): DistanceVolume {
  const distances: number[] = []
  for (let z = 0; z < 3; z++)
    for (let j = 0; j < 2; j++) for (let x = 0; x < 3; x++) distances.push(2 * j - 1 - y)
  return {
    kind: 'sdf',
    shape: 'volume',
    origin: [-3, -1, -1],
    spacing: [3, 2, 2],
    dimensions: [3, 2, 3],
    distances,
  }
}
export function saddle(): DistanceVolume {
  const distances: number[] = []
  for (let z = 0; z < 2; z++)
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) distances.push((x - 0.2) * (y - 0.8))
  return {
    kind: 'sdf',
    shape: 'volume',
    origin: [0, 0, 0],
    spacing: [1, 2, 1],
    dimensions: [2, 2, 2],
    distances,
  }
}
export function ink(): MaterialProgram {
  return {
    spec: {
      id: 'frost',
      family: 'Probe',
      variant: 'surface',
      parameters: {},
      ports: [],
      render: materialRenderState({ side: 'double' }),
      requirements: { outputs: ['sprite'], attributes: ['position'], semantics: ['tint'] },
    },
    create(ctx) {
      const material = new T.MeshBasicNodeMaterial()
      material.fragmentNode = vec4(ctx.tint.xyz, 1)
      return material
    },
  }
}
export function effect(dynamic = false): EffectDefinition {
  const settings = particle()
  settings.motion.position = [0, 0.125, 0]
  settings.startSize = 0.08
  return {
    id: 'Skin',
    surfaces: {
      hero: { kind: 'host', dynamic: true },
      floor: dynamic ? { kind: 'host', dynamic: true } : floor(),
    },
    layers: {
      unit: {
        type: 'emitter',
        settings,
        simulation: {
          hz: 120,
          spawn: { surface: 'hero', offset: 0.25, normalSpeed: -2 },
          contact: { surface: 'floor', response: 'rest' },
        },
      },
    },
    timeline: { launch: { kind: 'burst', layer: 'unit', count: 256 } },
  }
}
