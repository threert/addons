import type * as T from 'three/webgpu'
import { large, type Curve } from '../../model.ts'
import { motionHull } from '../../quality/bounds.ts'
import { outputsOf } from '../../renderers/index.ts'
import type { StatelessLayer } from '../../stateless/plan.ts'
import type { StaticResources } from '../assets.ts'
import { offsetRadius } from '../multi/transform.ts'

// The convex hull of a Hermite segment's equivalent Bezier controls bounds
// overshoot between authored keys without sampling or guessing a margin.
function extent(curve: Curve) {
  let max = 0
  for (let i = 0; i < curve.length; i++) {
    const a = curve[i],
      b = curve[i + 1]
    max = Math.max(max, a[1])
    if (a.length === 4 && b) {
      const h = (b[0] - a[0]) / 3
      max = Math.max(max, a[1] + h * a[3], b[1] - h * (b[2] ?? 0))
    }
  }
  return max
}
function geometryRadius(mesh: T.BufferGeometry) {
  const p = mesh.getAttribute('position')
  let radius = 0
  for (let i = 0; i < p.count; i++) radius = Math.max(radius, Math.hypot(p.getX(i), p.getY(i), p.getZ(i)))
  return radius
}

/** Bound all seeds and ages once per group. Include offset hinge, maximum
 * streak velocity, scale animation and the material's world displacement. */
export function batchRadius(layer: StatelessLayer, assets: StaticResources) {
  const e = layer.emitter.settings
  const hull = motionHull(e)(layer.emitter.maxLife, 1 / layer.hz)
  if (!hull) throw RangeError('Cannot bound particle motion for ' + layer.key)
  const s = e.startSize
  const max =
    typeof s === 'number' || Array.isArray(s) ? large(s) : Math.max(large(s.x), large(s.y), large(s.z))
  let local = 0,
    displacement = 0
  for (const [, o] of outputsOf(e)) {
    if (o.visible === false) continue
    const { size, shape } = o
    const growth = !size
      ? 1
      : Array.isArray(size)
        ? extent(size)
        : Math.max(extent(size.x), extent(size.y), extent(size.z))
    const width = max * growth * (Array.isArray(o.scale) ? Math.max(...o.scale) : (o.scale ?? 1))
    const radius =
      shape.kind === 'stretched'
        ? width * (1 + shape.length) + hull.speed * shape.speed
        : width * (shape.kind === 'mesh' ? geometryRadius(assets.meshes.get(shape.mesh)!) : 1)
    local = Math.max(local, offsetRadius(o) + radius)
    displacement = Math.max(displacement, assets.programs.get(o.material)!.spec.render.displacement)
  }
  return (scale: number) => ((hull.radius + local) * scale + displacement) * 1.0001 + 0.001
}
