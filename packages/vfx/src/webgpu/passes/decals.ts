import * as T from 'three/webgpu'
import {
  Fn,
  cameraWorldMatrix,
  dFdx,
  dFdy,
  float,
  positionGeometry,
  screenUV,
  texture,
  uniform,
  vec4,
} from 'three/tsl'
import { materialCompatibility } from '../../compatibility.ts'
import { check, child, fail } from '../../error.ts'
import { record } from '../../source.ts'
import { capturePrograms, type MaterialContext, type MaterialProgram } from '../program.ts'
import { claimMaterial, viewOf } from '../material-view.ts'
import { releaseDrawResources } from '../release.ts'
import { checkNode, eyePosition, type passInputs } from './surfaces.ts'
import { receiver } from './receiver.ts'

export interface VfxDecalOptions {
  /** Local [-.5,.5] box. +Z points away from the receiver, X/Y define UV. */
  readonly projector?: T.Object3D
  readonly inputs?: MaterialContext['inputs']
  readonly time?: T.Node<'float'>
  readonly tint?: T.Node<'vec4'>
  /** Cosine threshold for projected faces. Supplying a threshold enables
   * discontinuity-aware receiver normals even when the threshold is zero. */
  readonly minimumFacing?: number
  readonly order?: number
}

export interface VfxDecal {
  readonly projector: T.Object3D
  readonly disposed: boolean
  dispose(): void
}

/** Project through the *visible* receiver position, never the volume's back face.
 * A fullscreen triangle also works from inside the box and across the near plane. */
export function decalLayer(
  source: T.RenderTarget,
  samplers: ReturnType<typeof passInputs>,
  idle: () => void,
) {
  const scene = new T.Scene(),
    geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  const active = new Set<{ prepare(at: string): void; dispose(): void }>()
  let closed = false
  function create(program: MaterialProgram, options: VfxDecalOptions = {}): VfxDecal {
    idle()
    check(!closed, '/passes', 'pass stack disposed')
    const at = '/decal'
    record(options as unknown, at, ['projector', 'inputs', 'time', 'tint', 'minimumFacing', 'order'])
    const minimum = options.minimumFacing
    check(
      minimum === undefined || (Number.isFinite(minimum) && minimum >= 0 && minimum <= 1),
      at + '/minimumFacing',
      'expected a cosine in [0,1]',
    )
    check(
      options.order === undefined || Number.isFinite(options.order),
      at + '/order',
      'expected a finite draw order',
    )
    const [factory] = capturePrograms([program]),
      { spec } = factory
    const path = '/programs/0/spec'
    const diag = materialCompatibility(spec, {
      domain: 'decal',
      output: 'mesh',
      attributes: ['position', 'normal', 'uv'],
      streams: {},
      sceneColor: true,
      sceneDepth: true,
    }).diagnostics[0]
    if (diag) fail(path + diag.pointer, diag.message)
    check(!factory.vertex, '/programs/0/vertex', 'a projected surface cannot displace receiver vertices')
    check(!spec.render.displacement, path + '/render/displacement', 'expected zero receiver displacement')
    check(
      spec.render.coverage !== 'alpha-to-coverage',
      path + '/render/coverage',
      'single-sample decals require explicit coverage',
    )
    check(
      !spec.requirements.lighting || spec.requirements.lighting === 'unlit',
      path + '/requirements/lighting',
      'expected an unlit receiver program',
    )
    const { projector = new T.Object3D(), inputs = {}, time = float(0), tint = vec4(1) } = options
    check(projector instanceof T.Object3D, at + '/projector', 'expected an Object3D')
    check(!spec.render.localTime || options.time !== undefined, at + '/time', 'provide local time in seconds')
    checkNode(time, 'float', at + '/time')
    checkNode(tint, 'vec4', at + '/tint')
    record(inputs as unknown, at + '/inputs')
    for (const [key, v] of Object.entries(inputs)) {
      const p = child(at + '/inputs', key),
        port = spec.parameters[key]
      check(spec.ports.includes(key) && port.stage !== 'vertex', p, 'expected a dynamic fragment port')
      checkNode(v, port.type === 'color' ? 'vec3' : port.type, p)
    }

    const inverse = uniform(new T.Matrix4()),
      axis = uniform(new T.Vector3())
    const surface = minimum === undefined ? undefined : receiver(source)
    const raw = surface?.raw ?? texture(source.depthTexture!, screenUV).r
    const eye = surface?.eye ?? eyePosition(screenUV, raw),
      world = surface?.position ?? cameraWorldMatrix.mul(vec4(eye, 1)).xyz
    const local = inverse.mul(vec4(world, 1)).xyz
    const view = surface?.view ?? viewOf(world)
    const tangent = dFdy(world).cross(dFdx(world))
    const unit = tangent.div(tangent.length().max(1e-20))
    const normal = surface?.normal ?? unit.dot(view).lessThan(0).select(unit.negate(), unit)
    const { requirements: r } = spec
    const mat = claimMaterial(
      factory.create({
        inputs,
        time,
        tint,
        position: world,
        normal,
        view,
        depth: eye.z.negate(),
        uv: local.xy.add(0.5),
        screenUV: r.semantics.includes('screenUV') ? screenUV : undefined,
        sceneColor: r.sceneColor ? samplers.sceneColor : undefined,
        sampleSceneDepth: r.sceneDepth ? samplers.sampleSceneDepth : undefined,
        sceneDepth: r.sceneDepth ? eye.z.negate() : undefined,
      }),
      spec,
    )
    let detach: (() => void) | undefined
    try {
      check(!closed, '/passes', 'pass stack disposed during decal creation')
      check(
        !mat.vertexNode &&
          !mat.positionNode &&
          !mat.depthNode &&
          !mat.mrtNode &&
          !mat.stencilWrite &&
          !(mat.fragmentNode && 'isOutputStructNode' in mat.fragmentNode),
        '/programs/0/create',
        'projected decals require default vertex and depth outputs',
      )
      const extent = local.abs()
      const inside = extent.x.max(extent.y).max(extent.z).lessThanEqual(0.5).and(raw.lessThan(1))
      const side = spec.render.side,
        angle = normal.dot(axis)
      const facing = side === 'double' ? angle.abs() : side === 'front' ? angle : angle.negate()
      const keep =
        minimum === undefined && side === 'double'
          ? inside
          : inside.and(minimum ? facing.greaterThanEqual(minimum) : facing.greaterThan(0))
      const fragment = mat.fragmentNode
      if (fragment) {
        mat.fragmentNode = Fn(() => {
          const value = (fragment as T.Node<'vec4'>).toVar()
          keep.not().discard()
          return value
        })()
      } else mat.maskNode = mat.maskNode ? keep.and(mat.maskNode as T.Node<'bool'>) : keep
      mat.vertexNode = vec4(positionGeometry.xy, 0, 1)
      mat.depthNode = raw
      // Receiver orientation was tested above, independently of triangle winding.
      mat.side = T.FrontSide
      const mesh = new T.Mesh(geometry, mat)
      mesh.frustumCulled = false
      mesh.renderOrder = options.order ?? spec.render.queue
      mesh.name = 'VFX decal ' + spec.id
      detach = () => mesh.removeFromParent()
      scene.add(mesh)
      check(!closed, '/passes', 'pass stack disposed during decal creation')
      let disposed = false
      const entry = {
        prepare(at: string) {
          mesh.layers.mask = projector.layers.mask
          mesh.visible = true
          for (let p: T.Object3D | null = projector; p; p = p.parent)
            if (!p.visible) {
              mesh.visible = false
              return
            }
          projector.updateWorldMatrix(true, false)
          const matrix = projector.matrixWorld
          const e = matrix.elements
          check(
            matrix.determinant() !== 0 && e[3] === 0 && e[7] === 0 && e[11] === 0 && e[15] === 1,
            at + '/projector',
            'expected a nonsingular affine projector transform',
          )
          inverse.value.copy(matrix).invert()
          axis.value.setFromMatrixColumn(matrix, 2).normalize()
          check(
            inverse.value.elements.every(v => Number.isFinite(Math.fround(v))) && axis.value.lengthSq() > 0,
            at + '/projector',
            'expected a finite invertible transform',
          )
        },
        dispose() {
          if (disposed) return
          disposed = true
          active.delete(entry)
          releaseDrawResources([detach, mat])
        },
      }
      active.add(entry)
      return {
        projector,
        get disposed() {
          return disposed
        },
        dispose() {
          if (!disposed && !closed) {
            idle()
            entry.dispose()
          }
        },
      }
    } catch (error) {
      return releaseDrawResources([detach, mat], error)
    }
  }
  return {
    scene,
    create,
    prepare() {
      let i = 0
      for (const entry of active) entry.prepare(child('/decals', i++))
    },
    dispose() {
      if (closed) return
      closed = true
      releaseDrawResources([...active, geometry])
    },
  }
}
