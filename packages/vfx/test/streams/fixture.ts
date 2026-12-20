import * as T from 'three/webgpu'
import { vec3, vec4 } from 'three/tsl'
import {
  materialRenderState,
  type MaterialPort,
  type MaterialStream,
  type ParticleOutput,
} from '../../src/index.ts'
import type { MaterialContext, MaterialProgram } from '../../src/webgpu/program.ts'
import { definition } from '../bindings/fixture.ts'

export const inst: MaterialPort = {
  type: 'vec4',
  default: [0.25, 0.125, 0.375, 0.5],
  unit: 'ratio',
  min: 0,
  max: 1,
  mode: 'absolute',
  animatable: true,
  stage: 'both',
}
export const streams: MaterialStream[] = [
  { attribute: 'position', type: 'vec3', stage: 'vertex' },
  { attribute: 'color', type: 'vec4', stage: 'both' },
  { attribute: 'uv', type: 'vec4', stage: 'both' },
  { attribute: 'uv1', type: 'vec3', stage: 'fragment' },
  { attribute: 'uv2', type: 'vec4', stage: 'vertex' },
  { attribute: 'tangent', type: 'vec4', stage: 'both' },
  { attribute: 'weight-mask', type: 'float', stage: 'fragment' },
]
export function geometry() {
  const plane = new T.PlaneGeometry(1, 1)
  const color: number[] = [],
    uv: number[] = [],
    second: number[] = [],
    third: number[] = [],
    tangent: number[] = []
  const old = plane.getAttribute('uv')
  for (let i = 0; i < 4; i++) {
    const x = old.getX(i),
      y = old.getY(i)
    color.push(51 + 102 * x, 128, 51, 255)
    uv.push(x, y, 0.25, 0.625)
    second.push(x, y, 0.125, 0.875)
    third.push(x, y, 0.5, 0.25)
    tangent.push(1, 0, 0, -1)
  }
  const extra = new T.InterleavedBuffer(new Float32Array(second), 4)
  plane.setAttribute('color', new T.Uint8BufferAttribute(color, 4, true))
  plane.setAttribute('uv', new T.Float32BufferAttribute(uv, 4))
  plane.setAttribute('uv1', new T.InterleavedBufferAttribute(extra, 3, 0))
  plane.setAttribute('weight-mask', new T.InterleavedBufferAttribute(extra, 1, 3))
  plane.setAttribute('uv2', new T.Float32BufferAttribute(third, 4))
  plane.setAttribute('tangent', new T.Float32BufferAttribute(tangent, 4))
  return plane
}
export function program(
  capture?: (stage: 'vertex' | 'fragment', ctx: MaterialContext) => void,
): MaterialProgram {
  return {
    spec: {
      id: 'DataMesh',
      family: 'Probe',
      variant: 'streams',
      parameters: { inst },
      ports: ['inst'],
      requirements: {
        outputs: ['mesh'],
        semantics: ['meshUV', 'tint'],
        attributes: ['position', 'uv'],
        streams,
      },
      render: materialRenderState({ side: 'double', displacement: 2 }),
    },
    vertex(ctx) {
      capture?.('vertex', ctx)
      const s = ctx.streams!,
        raw = s.uv as T.Node<'vec4'>,
        uv2 = s.uv2 as T.Node<'vec4'>
      const position = s.position as T.Node<'vec3'>,
        color = s.color as T.Node<'vec4'>,
        tangent = s.tangent as T.Node<'vec4'>
      const value = (ctx.inputs.inst as T.Node<'vec4'> | undefined) ?? vec4(0.25, 0.125, 0.375, 0.5)
      const shift = value.x.add(raw.z).add(uv2.w).add(tangent.w).add(color.w).add(position.x.mul(0.25))
      return ctx.position.add(vec3(shift, 0, 0))
    },
    create(ctx) {
      capture?.('fragment', ctx)
      const s = ctx.streams!,
        raw = s.uv as T.Node<'vec4'>,
        uv1 = s.uv1 as T.Node<'vec3'>
      const color = s.color as T.Node<'vec4'>,
        tangent = s.tangent as T.Node<'vec4'>,
        mask = s['weight-mask'] as T.Node<'float'>
      const value = (ctx.inputs.inst as T.Node<'vec4'> | undefined) ?? vec4(0.25, 0.125, 0.375, 0.5)
      const m = new T.MeshBasicNodeMaterial()
      m.toneMapped = false
      m.fragmentNode = vec4(
        raw.x.add(ctx.uv.x).add(color.r).add(value.x).mul(0.25),
        raw.w.add(uv1.z).add(mask).add(value.y).mul(0.25),
        tangent.x.add(color.b).add(ctx.tint.b).add(value.z).add(value.w).mul(0.2),
        1,
      )
      return m
    },
  }
}
export function meshOutput(): ParticleOutput {
  return {
    shape: { kind: 'mesh', mesh: 'Panel' },
    material: 'DataMesh',
    atlas: { columns: 2, rows: 1, frame: 1 },
    bindings: {
      inst: {
        components: [
          { param: 'progress' },
          { particle: 'age' },
          { attribute: 'seed' },
          { component: [{ particle: 'tint' }, 2] },
        ],
      },
    },
  }
}
export function effect(count = 1, output = meshOutput()) {
  const d = definition(count, output)
  const e = d.layers!.unit
  if (e.type !== 'emitter') throw Error('Missing emitter')
  e.settings.startColor = [1, 0.75, 0.5, 1]
  e.settings.startColorSpace = 'linear'
  e.settings.startSize = 1
  delete e.settings.motion.velocity
  d.params = { progress: { type: 'float', unit: 'ratio', range: [0, 1], default: 0.25, read: 'live' } }
  d.data = {
    emitters: {
      unit: {
        attributes: {
          seed: { type: 'float', init: { add: [0.375, { mul: [0.125, { particle: 'index' }] }] } },
        },
      },
    },
  }
  return d
}
