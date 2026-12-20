import { Frustum, Matrix4, Vector3 } from 'three/webgpu'
import type { Object3D, PerspectiveCamera } from 'three/webgpu'
import type { Point } from '../types.ts'

/** A conservative sphere in world units, including scale, growth and any trail. */
export interface WorldSphere {
  readonly center: Point
  readonly radius: number
}

interface View {
  readonly eye: Vector3
  readonly volume: Frustum
  magnitude: number
}

export type Containment = 'inside' | 'outside' | 'intersect'

function checkSphere(x: number, y: number, z: number, radius: number) {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    !Number.isFinite(radius) ||
    radius < 0
  )
    throw new RangeError('Invalid world sphere')
}

function radialDistance(eye: Vector3, x: number, y: number, z: number) {
  const dx = x - eye.x,
    dy = y - eye.y,
    dz = z - eye.z
  const d = dx * dx + dy * dy + dz * dz
  // An overflow in a distance calculation must not classify a sphere as culled.
  return Number.isFinite(d) ? Math.sqrt(d) : Math.min(Number.MAX_VALUE, Math.hypot(dx, dy, dz))
}

// A static local matrix can still inherit a moving rig. Propagate force up
// this one branch without visiting siblings or overriding manual world matrices.
function syncWorld(node: Object3D) {
  if (node.parent) syncWorld(node.parent)
  node.updateWorldMatrix(false, false, true)
}

/** Snapshot the camera transforms once, before any pass visits its candidates. */
export class Visibility {
  private readonly views: View[] = []
  private readonly clip = new Matrix4()
  private readonly center = new Vector3()
  private count = 0
  private lower = 0
  private upper = 0
  /** Bounds on any child sphere's nearest contributing view, after classification. */
  get nearDistance() {
    return this.lower
  }
  get farDistance() {
    return this.upper
  }
  get capacity() {
    return this.views.length
  }
  get size() {
    return this.count
  }

  reserve(count: number) {
    if (!Number.isSafeInteger(count) || count < 0 || count > 0xffffffff)
      throw new RangeError('Invalid view capacity')
    while (this.views.length < count)
      this.views.push({ eye: new Vector3(), volume: new Frustum(), magnitude: 0 })
  }

  begin(cameras: readonly PerspectiveCamera[]) {
    this.count = 0
    this.lower = this.upper = 0
    if (!Array.isArray(cameras)) throw new TypeError('Expected camera array')
    let next = 0
    for (const camera of cameras) {
      if (!camera?.isCamera) throw new TypeError('Expected camera')
      if (next === this.views.length) this.reserve(next + 1)
      // Preserve the supplied projection (including lens shift, jitter and
      // custom sub-frusta). World position must include every camera parent.
      syncWorld(camera)
      this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      const view = this.views[next++]
      view.eye.setFromMatrixPosition(camera.matrixWorld)
      if (
        !this.clip.elements.every(Number.isFinite) ||
        !Number.isFinite(view.eye.x) ||
        !Number.isFinite(view.eye.y) ||
        !Number.isFinite(view.eye.z)
      ) {
        throw new RangeError('Non-finite camera transform')
      }
      view.volume.setFromProjectionMatrix(this.clip, camera.coordinateSystem, camera.reversedDepth)
      view.magnitude = Math.max(Math.abs(view.eye.x), Math.abs(view.eye.y), Math.abs(view.eye.z))
    }
    this.count = next
  }

  /** A cluster may skip fine tests only if one view contains it completely,
   * or every view rejects it. Keep the boundary band on the precise path. */
  classify(x: number, y: number, z: number, radius: number, cull: boolean): Containment {
    checkSphere(x, y, z, radius)
    this.lower = this.upper = 0
    if (!this.count) return 'inside'
    if (!cull) {
      const distance = this.distance(x, y, z, 0, false)
      this.lower = Math.max(0, distance - radius)
      this.upper = Math.min(Number.MAX_VALUE, distance + radius)
      return 'inside'
    }
    this.lower = this.upper = Infinity
    const center = this.center.set(x, y, z)
    // Any child centre may be one radius farther from the floating origin.
    // Include its maximum possible epsilon in the cluster rejection margin.
    const magnitude = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) + radius
    let result: Containment = 'outside'
    views: for (let i = 0; i < this.count; i++) {
      const view = this.views[i]
      const r = radius + 0.001 + 1e-6 * Math.max(magnitude, view.magnitude)
      let inside = true
      for (const plane of view.volume.planes) {
        const d = plane.distanceToPoint(center)
        if (d < -r) continue views
        if (!(d > r)) inside = false
      }
      const distance = radialDistance(view.eye, x, y, z)
      // A partially visible eye can see the nearest child, but cannot
      // guarantee an upper bound for a child on the far side of the hull.
      this.lower = Math.min(this.lower, Math.max(0, distance - radius))
      if (inside) {
        this.upper = Math.min(this.upper, distance + radius, Number.MAX_VALUE)
        result = 'inside'
      } else if (result === 'outside') result = 'intersect'
    }
    return result
  }

  /** Zero without views. Infinity only if no view can see the sphere. */
  distance(x: number, y: number, z: number, radius: number, cull: boolean) {
    checkSphere(x, y, z, radius)
    if (this.count === 0) return 0
    const center = this.center.set(x, y, z)
    // Tolerate both floating origin cancellation and float32 vertex rounding
    // exactly at a clip plane. A false positive only costs a candidate.
    const magnitude = cull ? Math.max(Math.abs(x), Math.abs(y), Math.abs(z), radius) : 0
    let min = Infinity
    views: for (let i = 0; i < this.count; i++) {
      const { eye, volume, magnitude: eyeMagnitude } = this.views[i]
      if (cull) {
        const r = radius + 0.001 + 1e-6 * Math.max(magnitude, eyeMagnitude)
        for (let j = 0; j < 6; j++) if (volume.planes[j].distanceToPoint(center) < -r) continue views
      }
      const distance = radialDistance(eye, x, y, z)
      if (distance <= radius) return 0
      min = Math.min(min, distance - radius)
    }
    return min
  }

  range({ center: p, radius }: WorldSphere, cull: boolean) {
    return 'x' in p
      ? this.distance(p.x, p.y, p.z, radius, cull)
      : this.distance(p[0], p[1], p[2], radius, cull)
  }

  dispose() {
    this.count = 0
    this.lower = this.upper = 0
    this.views.length = 0
  }
}
