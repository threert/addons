import * as T from 'three/webgpu'
import { Fn, vec2, vec3, vec4 } from 'three/tsl'
import { blendStates, type MaterialProgram } from '@threert/vfx/webgpu'
import { materialRenderState } from '@threert/vfx'
import { distortScene } from '@threert/vfx/webgpu/runtime'
import { definition } from '../bindings/fixture.ts'

function spec(id: string) {
  return { id, family: 'PassProbe', variant: id, parameters: {}, ports: [] }
}
export const cutout: MaterialProgram = {
  spec: {
    ...spec('ScreenMask'),
    requirements: { outputs: ['sprite'], attributes: ['position'], semantics: ['spriteUV'] },
    render: materialRenderState({ coverage: 'cutout', depthWrite: false, displacement: 1, side: 'double' }),
  },
  vertex: ctx => ctx.position.add(vec3(0.25, 0, 0.75)),
  create(ctx) {
    const mat = new T.MeshBasicNodeMaterial()
    mat.fragmentNode = Fn(() => {
      ctx.uv.x.greaterThan(0.5).discard()
      return vec4(1, 1, 0, 1)
    })()
    return mat
  },
}
export const refract: MaterialProgram = {
  spec: {
    ...spec('Refract'),
    requirements: {
      outputs: ['sprite'],
      attributes: ['position'],
      semantics: ['screenUV', 'eyeDepth'],
      sceneColor: true,
      sceneDepth: true,
    },
    render: materialRenderState({
      blend: blendStates.straight,
      coverage: 'alpha',
      depthWrite: false,
      side: 'double',
      displacement: 0.5,
    }),
  },
  vertex: ctx => ctx.position.add(vec3(0, 0, 0.5)),
  create(ctx) {
    const mat = new T.MeshBasicNodeMaterial()
    mat.fragmentNode = distortScene(ctx, vec2(0.25, -0.125))
    return mat
  },
}

export const stamp: MaterialProgram = {
  spec: {
    ...spec('Stamp'),
    requirements: {
      outputs: ['mesh'],
      attributes: ['position', 'uv', 'normal'],
      semantics: ['meshUV', 'worldPosition', 'worldNormal', 'viewDirection', 'eyeDepth', 'tint'],
      lighting: 'unlit',
    },
    render: materialRenderState({ depthWrite: false }),
  },
  create(ctx) {
    const mat = new T.MeshBasicNodeMaterial()
    mat.fragmentNode = vec4(ctx.uv, ctx.normal.z.mul(0.5), 1).mul(ctx.tint)
    return mat
  },
}

export function sprite(program: MaterialProgram, size: number) {
  const effect = definition(1, { material: program.spec.id, shape: { kind: 'sprite' } })
  const unit = effect.layers!.unit
  if (unit.type !== 'emitter') throw Error('Expected sprite emitter')
  unit.settings.startSize = size
  return effect
}
