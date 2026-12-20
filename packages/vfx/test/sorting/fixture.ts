import * as T from 'three/webgpu'
import { vec3, vec4 } from 'three/tsl'
import {
  blendStates,
  materialRenderState,
  type EffectDefinition,
  type ParticleOutput,
  type ParticleSort,
  type RGB,
} from '../../src/index.ts'
import { createProgramResources, type MaterialProgram } from '../../src/webgpu/program.ts'

export function resources(panel?: T.BufferGeometry) {
  const program: MaterialProgram = {
    spec: {
      id: 'SortPaint',
      family: 'SortPaint',
      variant: 'alpha',
      ports: ['paint'],
      parameters: {
        paint: {
          type: 'color',
          unit: 'linear-srgb',
          default: [1, 1, 1],
          mode: 'absolute',
          animatable: true,
          stage: 'fragment',
        },
      },
      requirements: {
        outputs: ['sprite', 'mesh', 'stretched'],
        attributes: ['position'],
        semantics: ['tint'],
      },
      render: materialRenderState({
        blend: blendStates.straight,
        coverage: 'alpha',
        depthWrite: false,
        queue: 3150,
      }),
    },
    create({ inputs, tint }) {
      const mat = new T.MeshBasicNodeMaterial()
      mat.toneMapped = false
      const color = inputs.paint as T.Node<'vec3'> | undefined
      mat.fragmentNode = vec4((color ?? vec3(1, 1, 1)).mul(tint.xyz), tint.w)
      return mat
    },
  }
  return createProgramResources([program], panel ? new Map([['Panel', panel]]) : undefined)
}
export function definition(
  output: ParticleOutput,
  outputs?: Record<string, ParticleOutput>,
  count = 1,
): EffectDefinition {
  return {
    id: 'SortTest',
    finish: 'idle',
    layers: {
      unit: {
        type: 'emitter',
        settings: {
          lifetime: 1,
          space: 'local',
          startSize: 0.8,
          startColor: [1, 1, 1, 1],
          motion: {
            position: [0, 0, 0],
            rotation: [0, 0, 0, 1],
            speed: [0, 0],
            shape: { kind: 'point' },
            startRotation: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            angularVelocity: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            gravity: [0, 0, 0],
          },
          output,
          ...(outputs && { outputs }),
        },
      },
    },
    timeline: { shot: { kind: 'burst', layer: 'unit', count } },
  }
}
export const colors: RGB[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
export const opacity = [0.75, 0.5, 0.25]
export function paint(index: number, sort?: ParticleSort): ParticleOutput {
  return {
    material: 'SortPaint',
    shape: { kind: 'sprite' },
    tint: colors[index],
    opacity: [[0, opacity[index]]],
    size: [[0, 1 + index / 8]],
    offset: [0, 0, index === 0 ? 0.5 : -0.5],
    ...(sort && { sort }),
  }
}
export function layered(sort: ParticleSort) {
  return definition(paint(0, sort), { green: paint(1, sort), blue: paint(2, sort) })
}
export function samples(
  count: number,
  type: 'uint' | 'float',
  order?: ParticleSort['order'],
  shape: ParticleOutput['shape'] = { kind: 'sprite' },
) {
  const sort: ParticleSort = { by: 'attribute', attribute: 'rank', ...(order && { order }) }
  const pick = (column: string) => ({ table: 'items', column, row: 'particle' }) as const
  const source = definition(
    { sort, material: 'SortPaint', shape, opacity: [[0, 0.5]], bindings: { paint: pick('paint') } },
    undefined,
    count,
  )
  source.data = {
    tables: { items: { rank: type, paint: 'vec3', offset: 'vec3' } },
    emitters: {
      unit: { attributes: { rank: { type, init: pick('rank') } }, outputs: { offset: pick('offset') } },
    },
  }
  const items = Array.from({ length: count }, (_, i) => {
    const rank = count === 3 ? (i === 0 ? -1 : 1) : ((i * 97) % 71) - 35
    const value = type === 'float' ? rank / 4 : 0xffff_ffff - (35 - rank)
    return { rank: value, paint: colors[i % 3], offset: [i / 8192, 0, 0] as RGB }
  })
  return { source, items, input: { data: { tables: { items } } } }
}
export function camera(z = 4) {
  const view = new T.PerspectiveCamera(45, 1, 0.1, 100)
  view.coordinateSystem = T.WebGPUCoordinateSystem
  view.position.z = z
  view.lookAt(0, 0, 0)
  view.updateProjectionMatrix()
  view.updateMatrixWorld()
  return view
}
