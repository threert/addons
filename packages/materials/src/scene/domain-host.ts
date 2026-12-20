import { BufferGeometry, Float32BufferAttribute, Mesh, NodeMaterial, Scene, type Node } from 'three/webgpu'
import {
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  dFdx,
  dFdy,
  float,
  positionGeometry,
  screenUV,
  vec3,
  vec4,
} from 'three/tsl'
import { MaterialError, plain, pointer } from '../parameters.ts'
import { declaredType, validateContext } from '../program-inputs.ts'
import type { MaterialContext, MaterialProgram, MaterialProgramSpec } from '../program-types.ts'
import { domainIssues } from '../stream-check.generated.ts'
import { writeRenderState } from '../webgpu-state.generated.ts'
import { validateDomainContext } from './domain-tsl.ts'
import { checkedSample, type SceneInputs } from './inputs.ts'

type UV = Node<'vec2'>
export interface ScreenMaterialOptions {
  /** Immutable inputs of a previous pass. May be sceneInputs() or a VFX pass stack's inputs. */
  readonly scene?: SceneInputs
  readonly time?: Node<'float'>
  readonly tint?: Node<'vec4'>
  readonly inputs?: MaterialContext['inputs']
}
export interface ScreenLayer {
  readonly scene: Scene
  readonly material: NodeMaterial
  readonly disposed: boolean
  dispose(): void
}

function invalid(path: string, value: unknown, expected: unknown, message: string): never {
  throw new MaterialError('INVALID_SCREEN_MATERIAL', path, value, expected, message)
}

function screenSpec(program: MaterialProgram) {
  const spec = program?.spec
  if (spec?.domain !== 'screen')
    invalid('/program/spec/domain', spec?.domain, 'screen', 'Provide a full-screen material program.')
  if (typeof program.create !== 'function')
    invalid(
      '/program/create',
      program.create,
      'function',
      'The material program must define a create function.',
    )
  if (program.vertex)
    invalid('/program/vertex', program.vertex, 'absent', 'The host supplies the full-screen triangle.')
  const r = spec.requirements
  if (!r || !Array.isArray(r.outputs) || !Array.isArray(r.semantics) || !Array.isArray(r.attributes)) {
    invalid(
      '/program/spec/requirements',
      r,
      'requirements',
      'Full-screen materials require complete geometry and scene input declarations.',
    )
  }
  if (!spec.render || !spec.parameters)
    invalid(
      '/program/spec',
      spec,
      'MaterialProgramSpec',
      'Provide a complete material program specification.',
    )
  const issue = domainIssues(spec)[0]
  if (issue) invalid('/program/spec/' + issue.path.map(pointer).join('/'), spec, 'screen', issue.message)
  return spec
}

// At a fixed UV, two inverse-projected points define the camera ray. Use
// interior device depths so the far point remains finite with an infinite far
// plane. Intersect with the plane at positive axial eye distance. This also
// works with a shifted frustum and with orthographic projection.
function receiver(q: UV, depth: Node<'float'>) {
  const clip = q.mul(2).sub(1)
  function eye(z: number) {
    const p = cameraProjectionMatrixInverse.mul(vec4(clip.x, clip.y.negate(), z, 1))
    return p.xyz.div(p.w)
  }
  const a = eye(0.25),
    b = eye(0.75)
  const ray = b.sub(a).div(a.z.sub(b.z))
  const at = a.add(ray.mul(depth.add(a.z)))
  const position = cameraWorldMatrix.mul(vec4(at, 1)).xyz
  const view = cameraWorldMatrix.mul(vec4(ray.negate(), 0)).xyz.normalize()
  const area = dFdy(position).cross(dFdx(position))
  const unit = area.div(area.length().max(1e-20))
  const face = unit.dot(view).lessThan(0).select(unit.negate(), unit)
  const normal = area.length().greaterThan(1e-20).select(face, view)
  return { position, normal, view }
}

function checkOptions(options: unknown): asserts options is ScreenMaterialOptions {
  if (!plain(options)) invalid('/options', options, 'object', 'Provide a full-screen pass options object.')
  for (const name of Reflect.ownKeys(options)) {
    const field = Object.getOwnPropertyDescriptor(options, name)
    if (
      typeof name !== 'string' ||
      !field?.enumerable ||
      !('value' in field) ||
      !['time', 'inputs', 'tint', 'scene'].includes(name)
    ) {
      invalid(
        '/options/' + pointer(String(name)),
        String(name),
        'screen option',
        'Use only declared, enumerable data properties.',
      )
    }
  }
}

function screenContext(spec: MaterialProgramSpec, options: ScreenMaterialOptions): MaterialContext {
  checkOptions(options)
  const { scene = {}, time = float(0), inputs = {}, tint = vec4(1) } = options
  if (!scene || typeof scene !== 'object' || Array.isArray(scene))
    invalid('/options/scene', scene, 'SceneInputs', 'Scene inputs are required.')
  if (spec.render.localTime && options.time === undefined) {
    invalid('/options/time', undefined, 'float', 'This program requires a local time node in seconds.')
  }
  const r = spec.requirements
  const { screenUV: q = screenUV } = scene
  const type = declaredType(q)
  if (!q?.isNode || (type && type !== 'vec2'))
    invalid('/options/scene/screenUV', type, 'vec2', 'Screen coordinates require a vec2 node.')
  const sampleSceneDepth = r.sceneDepth ? scene.sampleSceneDepth : undefined
  const sceneDepth = r.sceneDepth ? scene.sceneDepth : undefined
  const sceneColor = r.sceneColor ? scene.sceneColor : undefined
  // Validate host callbacks before invoking them or allocating a material.
  const fields = { time, inputs, tint, uv: q, screenUV: q, sampleSceneDepth, sceneDepth, sceneColor }
  const provisional: MaterialContext = {
    ...fields,
    position: vec3(0),
    normal: vec3(0, 0, 1),
    view: vec3(0, 0, 1),
    depth: float(0),
  }
  validateContext(spec, provisional)
  validateDomainContext(spec, provisional)
  // A host sampler may be an instance method shared by several scene views.
  fields.sceneColor = sceneColor?.bind(scene)
  fields.sampleSceneDepth = sampleSceneDepth?.bind(scene)
  const required = r.semantics.some(
    name => name === 'eyeDepth' || name === 'worldPosition' || name === 'worldNormal',
  )
  const depth = sceneDepth ?? (required ? checkedSample(fields.sampleSceneDepth!(q), 'float') : float(0))
  const values = required || r.semantics.includes('viewDirection') ? receiver(q, depth) : provisional
  return {
    ...fields,
    position: values.position,
    normal: values.normal,
    view: values.view,
    depth,
    ...(required && { sceneDepth: depth }),
  }
}

const active = new WeakSet<NodeMaterial>()

/** Create a fresh fullscreen material for a clip-space triangle. Render with the
 * camera that captured the supplied scene inputs when reading world attributes.
 * The caller owns this material. No input texture is allocated or disposed. */
export function createScreenMaterial(
  program: MaterialProgram,
  options: ScreenMaterialOptions = {},
): NodeMaterial {
  const spec = screenSpec(program)
  const material = program.create(screenContext(spec, options))
  if (!(material instanceof NodeMaterial) || active.has(material)) {
    invalid(
      '/program/create',
      material?.name,
      'fresh NodeMaterial',
      'Each full-screen pass requires a new NodeMaterial instance.',
    )
  }
  try {
    if (
      material.positionNode ||
      material.vertexNode ||
      material.depthNode ||
      material.mrtNode ||
      material.stencilWrite ||
      (material.fragmentNode && 'isOutputStructNode' in material.fragmentNode)
    ) {
      invalid(
        '/program/create',
        material.name,
        'one RGBA output',
        'Full-screen materials must have exactly one color output.',
      )
    }
    writeRenderState(material, spec.render)
    material.vertexNode = vec4(positionGeometry.xy, 0, 1)
    material.toneMapped = material.fog = false
    active.add(material)
    function released() {
      active.delete(material)
      material.removeEventListener('dispose', released)
    }
    material.addEventListener('dispose', released)
    return material
  } catch (error) {
    material.dispose()
    throw error
  }
}

/** A scene suitable for the effects input of a VFX pass stack. Bind scene
 * textures from its immutable capture and draw into a different attachment. */
export function createScreenLayer(
  program: MaterialProgram,
  options: ScreenMaterialOptions = {},
): ScreenLayer {
  const material = createScreenMaterial(program, options)
  const geometry = new BufferGeometry()
  const scene = new Scene()
  let closed = false
  let mesh: Mesh | undefined
  function release() {
    closed = true
    material.removeEventListener('dispose', release)
    try {
      mesh?.removeFromParent()
    } finally {
      geometry.dispose()
    }
  }
  function dispose() {
    if (closed) return
    try {
      release()
    } finally {
      material.dispose()
    }
  }
  try {
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    mesh = new Mesh(geometry, material)
    mesh.name = 'Screen ' + program.spec.id
    mesh.frustumCulled = false
    mesh.renderOrder = program.spec.render.queue
    scene.add(mesh)
    material.addEventListener('dispose', release)
    return {
      scene,
      material,
      get disposed() {
        return closed
      },
      dispose,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
