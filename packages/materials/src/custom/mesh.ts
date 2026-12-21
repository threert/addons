import { Vector3, Vector4, type Node } from 'three/webgpu'
import {
  attribute,
  cameraWorldMatrix,
  Fn,
  normalLocal,
  normalWorldGeometry,
  positionLocal,
  positionView,
  positionViewDirection,
  positionWorld,
  screenUV,
  uniform,
  uv,
  vec4,
} from 'three/tsl'
import { expect, literal, object } from '../composition/checks.ts'
import type { MaterialContext } from '../program-types.ts'
import { invalid } from './spec.ts'
import type {
  CustomParameters,
  CustomMaterialProgram,
  MeshMaterialOptions,
  MeshMaterialBinding,
  ShaderVertex,
} from './types.ts'

type Deform = (ctx: MaterialContext) => Exclude<ShaderVertex, Node<'vec3'>>

function control(value: number | readonly number[] | string) {
  if (typeof value === 'number') {
    const node = uniform(value)
    return {
      node,
      write(x: unknown) {
        node.value = x as number
      },
    }
  }
  if (typeof value === 'string') invalid('/parameters', value, 'a number or a numeric vector')
  const node =
    value.length === 4 ? uniform(new Vector4().fromArray(value)) : uniform(new Vector3().fromArray(value))
  return {
    node,
    write(x: unknown) {
      node.value.fromArray(x as readonly number[])
    },
  }
}

export function meshBinding<P extends CustomParameters>(
  program: CustomMaterialProgram<P>,
  options: MeshMaterialOptions<P> = {},
  deform?: Deform,
): MeshMaterialBinding<P> {
  const { spec } = program
  if (!spec.requirements.outputs.includes('mesh'))
    invalid('/requirements/outputs', spec.requirements.outputs, 'mesh')
  const { time = 0, inputs = {}, tint = vec4(1), ...scene } = options
  const clock = uniform(0)
  const controls = Object.fromEntries(spec.ports.map(k => [k, control(spec.parameters[k].default)]))
  const nodes = Object.fromEntries(spec.ports.map(k => [k, controls[k].node]))
  let disposed = false
  function update(seconds: number, values?: unknown) {
    if (disposed) throw Error('Mesh material binding has been disposed')
    if (typeof seconds !== 'number' || !Number.isFinite(Math.fround(seconds)))
      invalid('/time', seconds, 'finite seconds')
    if (values === undefined) {
      clock.value = seconds
      return
    }
    const data = object(values, '/inputs', spec.ports)
    // Validate the entire change before mutating any shared uniform.
    const edits = Object.entries(data)
    for (const [key, value] of edits) {
      const port = spec.parameters[key]
      const type = port.type === 'float' ? 'float' : port.type === 'vec4' ? 'vec4' : 'vec3'
      const path = '/inputs/' + key
      expect(literal(Array.isArray(value) ? Array.from(value) : value, path), path, type, port)
    }
    clock.value = seconds
    for (const [k, v] of edits) controls[k].write(v)
  }
  update(time, inputs)
  const streams: Record<string, Node> = {}
  for (const s of spec.requirements.streams ?? []) streams[s.attribute] = attribute(s.attribute, s.type)
  const context: MaterialContext = {
    ...scene,
    sceneDepth:
      scene.sceneDepth ??
      (spec.requirements.sceneDepth && typeof scene.sampleSceneDepth === 'function'
        ? scene.sampleSceneDepth(screenUV)
        : undefined),
    streams,
    inputs: nodes,
    time: clock,
    tint,
    uv: uv(),
    position: positionWorld,
    normal: normalWorldGeometry,
    view: positionViewDirection.transformDirection(cameraWorldMatrix),
    depth: positionView.z.negate(),
    screenUV,
  }
  const vertex = deform?.({ ...context, position: positionLocal, normal: normalLocal })
  const material = program.create(context)
  if (vertex) {
    const { position, normal } = vertex
    // Three has already applied the instance transform to both local variables.
    material.positionNode = normal
      ? Fn(() => {
          const result = position.toVar()
          normalLocal.assign(normal.normalize())
          return result
        })()
      : position
  }
  material.addEventListener('dispose', () => {
    disposed = true
  })
  return Object.freeze({
    material,
    update,
    dispose() {
      if (!disposed) material.dispose()
    },
  })
}
