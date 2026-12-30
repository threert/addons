// The camera with which the creator looks around in the held game. The game's own camera only stands there while a
// picture is drawn, so its lens, its layers and the passes that ask it stay the same, and the game finds it where it
// left it.
import type { Camera, Material, Mesh, Object3D, OrthographicCamera, PerspectiveCamera } from 'three/webgpu'
import { Matrix4 } from 'three/src/math/Matrix4.js'
import { Quaternion } from 'three/src/math/Quaternion.js'
import { Vector3 } from 'three/src/math/Vector3.js'
import { isBare } from './pick.ts'
import type { Inner, View } from './stage.ts'

const ONE = new Vector3(1, 1, 1)
/** What three.js calls the way that WebGPU counts depth. */
const WEBGPU = 2001
const BACK_SIDE = 1

export class FreeCamera {
  readonly at = new Vector3()
  readonly turned = new Quaternion()
  /** For a camera without perspective, where coming closer changes nothing. */
  zoom = 1
  /** Everything closer than this is left out of the picture. */
  cut?: number
  /** A magnifying glass: everything is so many times larger, and this point of the picture stays where it is. */
  glass?: { x: number; y: number; by: number }
  readonly view: View
  private readonly world: Matrix4
  private readonly lens: Matrix4
  readonly up: Vector3
  private readonly skies: Object3D[]

  constructor(view: View) {
    const { camera, scene } = view
    this.view = view
    camera.updateWorldMatrix(true, false)
    this.world = new Matrix4().copy(camera.matrixWorld as unknown as Matrix4)
    this.lens = new Matrix4().copy(camera.projectionMatrix as unknown as Matrix4)
    this.world.decompose(this.at, this.turned, new Vector3())
    this.up = new Vector3().copy(camera.up as unknown as Vector3).normalize()
    this.skies = []
    scene.traverse(o => {
      if (this.isSky(o)) this.skies.push(o)
    })
  }

  /** A dome or box around everything that the game keeps around its camera, though maybe at one height, and maybe a frame
   *  late. A room is seldom that well in the middle. */
  private isSky(o: Object3D): boolean {
    const { material, geometry, isMesh } = o as Mesh
    const all = [material ?? []].flat() as Material[]
    if (!isMesh || !all.length || !all.every(m => m?.side === BACK_SIDE) || !geometry?.attributes?.position)
      return false
    if (!geometry.boundingSphere && !isBare(o)) geometry.computeBoundingSphere()
    const radius = (geometry.boundingSphere?.radius ?? 0) * o.matrixWorld.getMaxScaleOnAxis()
    const from = new Vector3().setFromMatrixPosition(o.matrixWorld as unknown as Matrix4).sub(this.at)
    return from.projectOnPlane(this.up).length() < radius * 0.002
  }

  get flat() {
    return !!(this.view.camera as OrthographicCamera).isOrthographicCamera
  }
  get matrix() {
    return new Matrix4().compose(this.at, this.turned, ONE)
  }
  axis(x: number, y: number, z: number) {
    return new Vector3(x, y, z).applyQuaternion(this.turned)
  }

  /** Goes around a point, by angles to the side and up. */
  turn(around: Vector3, side: number, rise: number) {
    // Straight up and straight down are as far as it goes: past them everything would be upside down.
    const angle = this.axis(0, 0, -1).angleTo(this.up)
    const tilt = Math.min(angle - 0.02, Math.max(angle - Math.PI + 0.02, -rise))
    const by = new Quaternion()
      .setFromAxisAngle(this.up, -side)
      .multiply(new Quaternion().setFromAxisAngle(this.axis(1, 0, 0), tilt))
    this.turned.premultiply(by).normalize()
    this.at.sub(around).applyQuaternion(by).add(around)
  }

  /** Goes to the right, up and ahead, in the world's units. */
  move(right: number, up: number, ahead = 0) {
    this.at.add(this.axis(right, up, -ahead))
  }

  /** Comes closer to a point, or goes away: the distance times `by`. The point stays where it is in the picture. */
  near(to: Vector3, by: number) {
    const way = this.at.clone().sub(to)
    if (this.flat) {
      way.projectOnPlane(this.axis(0, 0, 1))
      this.zoom /= by
    } else if (by < 1 && way.length() * by < (this.view.camera as PerspectiveCamera).near * 2) return
    this.at.addScaledVector(way, by - 1)
  }

  private get seen() {
    const seen = new Matrix4().makeScale(this.zoom, this.zoom, 1).multiply(this.lens)
    if (!this.glass) return seen
    const { x, y, by } = this.glass
    const [px, py] = this.sides(x, y).map(v => v * (1 - by))
    return new Matrix4().set(by, 0, 0, px!, 0, by, 0, py!, 0, 0, 1, 0, 0, 0, 0, 1).multiply(seen)
  }

  /** A point of the picture, with (0, 0) at the top left, as a lens counts it: from -1 to 1, and up. */
  private sides(x: number, y: number): [number, number] {
    const { area } = this.view
    return [((x - area.x) / area.w) * 2 - 1, 1 - ((y - area.y) / area.h) * 2]
  }

  /** The two numbers of a lens that say which depths are in the picture, for a near plane at `near`. */
  private depthsFrom(near: number): [number, number] {
    const camera = this.view.camera as PerspectiveCamera
    const own = camera.near
    camera.near = near
    camera.updateProjectionMatrix()
    camera.near = own
    const { elements } = camera.projectionMatrix
    return [elements[10]!, elements[14]!]
  }

  /** How far away a point is, along the way that the camera looks, and the point of the picture that is so far away. */
  depth(point: Vector3) {
    return point
      .clone()
      .sub(this.at)
      .dot(this.axis(0, 0, -1))
  }
  reach(x: number, y: number, depth: number): Vector3 {
    const { from, way } = this.ray(x, y)
    return from.addScaledVector(way, (depth - this.depth(from)) / way.dot(this.axis(0, 0, -1)))
  }

  /** The same for a depth as the lens gives it. Nothing for the far end. */
  behind(x: number, y: number, depth: number | undefined): Vector3 | undefined {
    if (depth === undefined) return
    const back = this.seen.invert()
    const point = new Vector3(...this.sides(x, y), depth).applyMatrix4(back)
    const { far } = this.view.camera as PerspectiveCamera
    return Number.isFinite(point.z) && -point.z < far * 0.999 ? point.applyMatrix4(this.matrix) : undefined
  }

  /** From a point of the picture to a line in the world. */
  ray(x: number, y: number): { from: Vector3; way: Vector3 } {
    const back = this.seen.invert().premultiply(this.matrix)
    const [px, py] = this.sides(x, y)
    const deep = new Vector3(px, py, 0.5).applyMatrix4(back)
    if (!this.flat) return { from: this.at.clone(), way: deep.sub(this.at).normalize() }
    // Straight lines, each from where the picture begins. Its depth goes from -1 to 1 for WebGL and from 0 to 1, or back,
    // for WebGPU.
    const ends = [this.view.camera.coordinateSystem === WEBGPU ? 0 : -1, 1].map(z =>
      new Vector3(px, py, z).applyMatrix4(back),
    )
    const way = this.axis(0, 0, -1)
    const [from] = ends.sort((a, b) => a.dot(way) - b.dot(way))
    return { from: from!, way }
  }

  /** From the world to the picture. Nothing for what is behind. */
  project(p: Vector3): [number, number] | undefined {
    const { area } = this.view
    const local = p.clone().applyMatrix4(this.matrix.invert())
    if (local.z > -1e-3 && !this.flat) return
    local.applyMatrix4(this.seen)
    return [area.x + ((local.x + 1) / 2) * area.w, area.y + ((1 - local.y) / 2) * area.h]
  }

  /** The game's camera stands here now. What is fixed to it, such as a tool in the player's hand, stays where it is in
   *  the world, and a sky goes along. Returns what takes that back. */
  put(): () => void {
    const camera = this.view.camera as Camera
    const { matrixAutoUpdate, parent, near } = camera as PerspectiveCamera
    // The window may have another size by now.
    this.lens.copy(camera.projectionMatrix as unknown as Matrix4)
    const kept = [camera.projectionMatrix, camera.projectionMatrixInverse, camera.matrix].map(m => ({
      m,
      was: m.clone(),
    }))
    const stood = [camera.position.clone(), camera.quaternion.clone(), camera.scale.clone()] as const
    // One way to look has many triples of angles, and a game that counts with them needs its own again.
    const { _x, _y, _z } = camera.rotation as Inner
    const world = this.matrix
    const way = this.at.clone().sub(new Vector3().setFromMatrixPosition(this.world))
    const others = [...new Set([...camera.children, ...this.skies])].map(o => {
      const own = o.matrixAutoUpdate
      const was = o.matrix.clone()
      const stands = new Matrix4().copy(o.matrixWorld as unknown as Matrix4)
      if (this.skies.includes(o)) stands.premultiply(new Matrix4().setPosition(way))
      o.matrixAutoUpdate = false
      const above =
        o.parent === camera ? world : ((o.parent?.matrixWorld as unknown as Matrix4) ?? new Matrix4())
      o.matrix.copy(above.clone().invert().multiply(stands) as never)
      o.matrixWorldNeedsUpdate = true
      return () => {
        o.matrixAutoUpdate = own
        o.matrix.copy(was)
        o.matrixWorldNeedsUpdate = true
      }
    })
    const local = parent
      ? new Matrix4()
          .copy(parent.matrixWorld as unknown as Matrix4)
          .invert()
          .multiply(world)
      : world
    const place = [new Vector3(), new Quaternion(), new Vector3()] as const
    local.decompose(...place)
    camera.position.copy(place[0] as never)
    camera.quaternion.copy(place[1] as never)
    camera.scale.copy(place[2] as never)
    camera.matrixAutoUpdate = true
    const { seen } = this
    if (this.cut !== undefined) {
      ;[seen.elements[10], seen.elements[14]] = this.depthsFrom(this.cut)
      // Fog and other shaders ask for it.
      ;(camera as PerspectiveCamera).near = this.cut
    }
    camera.projectionMatrix.copy(seen as never)
    camera.projectionMatrixInverse.copy(seen.invert() as never)
    camera.updateMatrixWorld(true)
    return () => {
      ;(camera as PerspectiveCamera).near = near
      camera.position.copy(stood[0])
      camera.quaternion.copy(stood[1])
      Object.assign(camera.rotation, { _x, _y, _z })
      camera.scale.copy(stood[2])
      for (const { m, was } of kept) m.copy(was)
      camera.matrixAutoUpdate = matrixAutoUpdate
      camera.matrixWorld.copy(this.world as never)
      camera.matrixWorldInverse.copy(this.world.clone().invert() as never)
      camera.matrixWorldNeedsUpdate = false
      for (const f of others) f()
      for (const c of camera.children) c.updateMatrixWorld(true)
      for (const s of this.skies) s.updateMatrixWorld(true)
    }
  }
}
