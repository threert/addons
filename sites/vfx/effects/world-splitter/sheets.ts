import * as T from 'three/webgpu'
import {
  attribute,
  bool,
  cameraFar,
  cameraNear,
  cameraPosition,
  float,
  frontFacing,
  max,
  normalGeometry,
  perspectiveDepthToViewZ,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  projectionDepth,
  screenUV,
  smoothstep,
  texture,
  uniform,
  uv,
  varying,
  vec4,
  wgslFn,
} from 'three/tsl'
import { programs } from './programs.ts'
import { motion } from './motion.ts'
import * as surface from './surface.ts'
import { radiance } from './lighting.ts'
import { Air } from './pressure.ts'
import { textureNames, type Atlas } from './geometry.ts'

type StageProgram = keyof typeof programs | 'trench' | 'cameraPass'
type VertexProgram = keyof typeof motion
export type Basis = [T.Vector3, T.Vector3, T.Vector3]
export const up = new T.Vector3(0, 1, 0)

// Mirrored source LookRotation. The third column points forward and the first points right.
export function basis(forward: T.Vector3, vertical: T.Vector3 = up): Basis {
  const z = forward.clone().normalize()
  const x = new T.Vector3().crossVectors(z, vertical)
  if (x.lengthSq() < 1e-9) x.set(1, 0, 0)
  x.normalize()
  const y = new T.Vector3().crossVectors(x, z).normalize()
  return [x, y, z]
}

export function rawMaterial(opaque = false) {
  const m = new T.NodeMaterial()
  m.side = T.DoubleSide
  m.forceSinglePass = true
  m.depthWrite = opaque
  m.transparent = !opaque
  m.fog = false
  if (!opaque) {
    // Premultiplied RGB. Several of the emissive passes intentionally have zero alpha.
    m.blending = T.CustomBlending
    m.blendSrc = T.OneFactor
    m.blendDst = T.OneMinusSrcAlphaFactor
    m.blendEquation = T.AddEquation
  }
  return m
}

function native(code: string, params: T.Node[]) {
  return wgslFn<T.Node[]>(code)(...params)
}

export class Sheet {
  readonly air?: Air
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  readonly ctl = uniform(new T.Vector4())
  readonly localEye = uniform(new T.Vector3())
  readonly right = uniform(new T.Vector3(1, 0, 0))
  readonly up = uniform(new T.Vector3(0, 1, 0))
  readonly optics = uniform(new T.Vector4())
  readonly aux = uniform(new T.Vector3())
  constructor(
    name: string,
    geo: T.BufferGeometry,
    order: number,
    mode: StageProgram,
    vertex: VertexProgram | undefined,
    atlas: Atlas,
    depth: T.Node<'float'> | null,
    frame: T.ViewportTextureNode,
  ) {
    const opaque = mode === 'trench'
    const material = rawMaterial(opaque)
    material.name = 'EX ' + name
    this.mesh = new T.Mesh(geo, material)
    this.mesh.name = material.name
    this.mesh.renderOrder = order
    this.mesh.matrixAutoUpdate = false
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    let chart: T.Node<'vec3'> = positionGeometry
    if (vertex) {
      const deform = wgslFn<T.Node[]>(motion[vertex])
      const args =
        vertex === 'trench'
          ? [positionGeometry, attribute('tag', 'vec4'), attribute('pivot', 'vec4'), this.ctl]
          : [attribute('seed', 'vec3'), uv(), attribute('aux', 'vec4'), this.ctl]
      const extras = vertex === 'ash' ? [attribute('foot', 'float'), this.right, this.up] : []
      material.positionNode = deform(...args, bool(false), ...extras)
      chart = varying(deform(...args, bool(true), ...extras) as T.Node<'vec3'>)
    }
    if (mode === 'trench') this.mesh.layers.set(2)
    if (mode === 'cameraPass' || mode === 'ink') {
      this.mesh.layers.set(2)
      material.vertexNode = vec4(uv().mul(2).sub(1), 0, 1)
      material.depthTest = false
    }
    if (mode === 'cameraPass') {
      this.air = new Air(rawMaterial())
      material.fragmentNode = native(surface.cameraPass, [
        this.air.warp(depth),
        this.ctl,
        this.optics,
        frame,
        frame,
      ])
    } else if (mode === 'trench') {
      const rock = texture(atlas.Rock)
      material.fragmentNode = native(surface.trench, [
        positionLocal,
        positionWorld,
        cameraPosition.sub(positionWorld),
        chart,
        this.ctl,
        rock,
        rock,
      ])
    } else if (mode === 'sword') {
      material.fragmentNode = native(programs.sword, [
        positionGeometry,
        normalGeometry,
        attribute('inlay', 'vec4'),
        this.localEye,
        frontFacing,
        this.ctl,
      ])
    } else {
      const program = programs[mode]
      const args: T.Node[] = [uv(), mode === 'ink' ? this.aux : chart, this.ctl]
      if (mode === 'debris' || mode === 'ash') {
        const range = mode === 'ash' ? max(0.55, chart.z.mul(0.52)) : float(1.352)
        args.push(depth ? smoothstep(0, range, depth.add(positionView.z)) : float(1))
      } else if (mode === 'meridian') {
        material.depthTest = false
        // SV_Position.w in the original fragment stage is the reciprocal clip W.
        args.push(depth ?? float(1e5), float(1).div(positionView.z.negate()))
      }
      const names = textureNames.filter(k => program.includes('_' + k + ':'))
      const maps = names.map(k => texture(atlas[k]))
      if (maps.length) args.push(...maps, maps[0])
      material.fragmentNode = native(program, args)
    }
    if (mode !== 'ink' && mode !== 'cameraPass') material.fragmentNode = radiance(material.fragmentNode)
  }

  set(
    at: T.Vector3,
    axes: Basis,
    scaleX: number,
    scaleY: number,
    scaleZ: number,
    mode: number,
    t: number,
    alpha: number,
    pulse = 1,
  ) {
    const mesh = this.mesh
    mesh.visible = alpha > 0.001
    if (!mesh.visible) return
    mesh.matrix
      .makeBasis(...axes)
      .scale(new T.Vector3(scaleX, scaleY, scaleZ))
      .setPosition(at)
    mesh.matrixWorldNeedsUpdate = true
    this.ctl.value.set(mode, t, alpha, pulse)
  }
}

export function stage(root: T.Group, atlas: Atlas, useDepth: boolean) {
  const all: Sheet[] = []
  const geometries = new Set<T.BufferGeometry>()
  const frame = new T.ViewportTextureNode(screenUV)
  const depthBuffer = new T.ViewportDepthTextureNode(screenUV, null, new T.DepthTexture(1, 1))
  // The camera and its mirror each receive a distinct framebuffer texture.
  const targets = new Set<T.Texture>()
  for (const node of [frame, depthBuffer]) {
    const get = node.getTextureForReference.bind(node)
    targets.add(get())
    node.getTextureForReference = reference => {
      const buffer = get(reference)
      targets.add(buffer)
      return buffer
    }
  }
  const readDepth = useDepth
    ? perspectiveDepthToViewZ(
        projectionDepth(depthBuffer, cameraNear, cameraFar),
        cameraNear,
        cameraFar,
      ).negate()
    : null
  function add(
    name: string,
    geo: T.BufferGeometry,
    order: number,
    mode: StageProgram,
    vertex?: VertexProgram,
  ) {
    const obj = new Sheet(name, geo, order, mode, vertex, atlas, readDepth, frame)
    root.add(obj.mesh)
    if (obj.air) root.add(obj.air.mesh)
    all.push(obj)
    geometries.add(geo)
    return obj
  }
  return {
    add,
    depth: readDepth,
    hide() {
      for (const obj of all) obj.mesh.visible = false
    },
    dispose() {
      for (const obj of all) {
        obj.air?.dispose()
        obj.mesh.removeFromParent()
        obj.mesh.material.dispose()
      }
      for (const geo of geometries) geo.dispose()
      for (const buffer of targets) buffer.dispose()
      targets.clear()
    },
  }
}
