import * as T from 'three/webgpu'
import {
  attribute,
  cameraViewMatrix,
  float,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  normalLocal,
  normalWorldGeometry,
  positionGeometry,
  positionView,
  positionWorld,
  screenUV,
  transpose,
  uv,
  varying,
  vec4,
} from 'three/tsl'
import { materialCompatibility } from '../../compatibility.ts'
import { check, child, fail } from '../../error.ts'
import { record } from '../../source.ts'
import { streamTypes } from '../bindings/streams.ts'
import { claimMaterial, viewOf } from '../material-view.ts'
import { capturePrograms, type MaterialProgram, type MaterialContext } from '../program.ts'
import { releaseDrawResources } from '../release.ts'
import { checkNode, type passInputs } from './surfaces.ts'
import { transmissionSampler } from './transmission.ts'

export interface SceneSurfaceOptions {
  readonly inputs?: MaterialContext['inputs']
  readonly time?: T.Node<'float'>
  readonly tint?: T.Node<'vec4'>
}

export function checkSurface(spec: MaterialProgram['spec'], geometry?: T.BufferGeometry) {
  const issue = materialCompatibility(spec, {
    output: 'mesh',
    sceneDepth: true,
    sceneColor: true,
    attributes: geometry ? Object.keys(geometry.attributes) : undefined,
    streams: geometry ? streamTypes(geometry) : undefined,
  }).diagnostics[0]
  if (issue) fail('/surface/program/spec' + issue.pointer, issue.message)
  check(
    spec.render.coverage !== 'alpha-to-coverage',
    '/surface/program/spec/render/coverage',
    'expected single-sample coverage',
  )
  if (!geometry) return
  const pos = geometry.getAttribute('position')
  check(
    pos?.count > 0 && pos.itemSize === 3,
    '/surface/geometry/position',
    'expected three-component positions',
  )
  for (const name of spec.requirements.attributes) {
    const attribute = geometry.getAttribute(name)
    check(attribute?.count === pos.count, child('/surface/geometry', name), 'expected a value per vertex')
  }
}

/** Build the ordinary Three mesh variant of the same program used by VFX.
 * Attribute and transform nodes use the drawn object, so different meshes
 * may share a material without capturing a particular world matrix. */
export function surfaceMaterial(
  program: MaterialProgram,
  options: SceneSurfaceOptions,
  source: ReturnType<typeof passInputs>,
  geometry?: T.BufferGeometry,
) {
  const at = '/surface'
  record(options as unknown, at, ['inputs', 'time', 'tint'])
  const [factory] = capturePrograms([program]),
    { spec } = factory,
    r = spec.requirements
  checkSurface(spec, geometry)
  const { time = float(0), tint = vec4(1), inputs = {} } = options
  check(!spec.render.localTime || options.time !== undefined, at + '/time', 'provide local seconds')
  checkNode(time, 'float', at + '/time')
  checkNode(tint, 'vec4', at + '/tint')
  const vertex: Record<string, T.Node> = Object.create(null),
    fragment: Record<string, T.Node> = Object.create(null)
  record(inputs as unknown, at + '/inputs')
  for (const [name, node] of Object.entries(inputs)) {
    const port = spec.parameters[name],
      path = child(at + '/inputs', name)
    check(port && spec.ports.includes(name), path, 'expected a dynamic program port')
    checkNode(node, port.type === 'color' ? 'vec3' : port.type, path)
    if (port.stage !== 'fragment') vertex[name] = node
    if (port.stage !== 'vertex') fragment[name] = node
  }
  const raw: Record<string, T.Node> = Object.create(null),
    interpolated: Record<string, T.Node> = Object.create(null)
  for (const { attribute: name, type, stage } of r.streams ?? []) {
    const node = attribute(name, type)
    if (stage !== 'fragment') raw[name] = node
    if (stage !== 'vertex') interpolated[name] = varying(node)
  }
  const varyings: Record<string, T.Node> = Object.create(null)
  const point = (local: T.Node<'vec3'>) => modelWorldMatrix.mul(vec4(local, 1)).xyz
  const direction = (local: T.Node<'vec3'>) => modelWorldMatrix.mul(vec4(local, 0)).xyz
  const world = point(positionGeometry)
  const mapped = factory.vertex?.({
    inputs: vertex,
    streams: raw,
    varyings,
    meshPoint: point,
    meshDirection: direction,
    position: world,
    normal: transpose(modelWorldMatrixInverse).mul(vec4(normalLocal, 0)).xyz.normalize(),
    view: viewOf(world),
    depth: cameraViewMatrix.mul(vec4(world, 1)).z.negate(),
    uv: uv(),
    time,
    tint,
  })
  if (factory.vertex) checkNode(mapped, 'vec3', at + '/vertex')
  Object.freeze(varyings)
  const mat = claimMaterial(
    factory.create({
      inputs: fragment,
      streams: interpolated,
      varyings,
      time,
      tint,
      position: positionWorld,
      normal: normalWorldGeometry,
      view: viewOf(positionWorld),
      depth: positionView.z.negate(),
      uv: uv(),
      screenUV: r.semantics.includes('screenUV') ? screenUV : undefined,
      sceneColor: r.sceneColor
        ? source.sceneColor
        : r.lighting === 'transmission'
          ? transmissionSampler(source.sceneColor, source.sampleSceneDepth)
          : undefined,
      sampleSceneDepth: r.sceneDepth ? source.sampleSceneDepth : undefined,
      sceneDepth: r.sceneDepth ? source.sampleSceneDepth(screenUV) : undefined,
    }),
    spec,
  )
  try {
    if (mapped) {
      check(
        !mat.vertexNode && !mat.positionNode,
        at + '/vertex',
        'the program already controls vertex position',
      )
      mat.positionNode = modelWorldMatrixInverse.mul(vec4(mapped, 1)).xyz
    }
    return { mat, spec }
  } catch (error) {
    return releaseDrawResources([mat], error)
  }
}
