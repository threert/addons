import { check, child } from '../error.ts'
import { vector } from '../data/values.ts'
import type { Vec3 } from '../types.ts'
import type { Quat } from '../spatial/types.ts'
import type { MovingSurfacePoint, SurfaceInterval } from '../surfaces/types.ts'
import type { SimulationInputs, SimulationLayer } from './types.ts'
import { add, dot, mul, sub, zero, type Reference } from './trajectory.ts'

export interface Body extends Reference {
  base: Reference
  age: number
  touching: boolean
  resting: boolean
  attachment?: MovingSurfacePoint
}
export interface Impact {
  age: number
  position: Vec3
  normal: Vec3
  incoming: Vec3
  surfaceVelocity?: Vec3
  outgoing: Vec3
  entry: boolean
}
export interface Interval {
  start: Body
  end: Body
  impacts: Impact[]
  /** Retained until commit only for a moving face whose normal changes during preview. */
  face?: SurfaceInterval
  /** Number of contact samples already delivered to the current play. */
  delivered: number
}

export function newborn(base: Reference): Body {
  return { ...base, base, age: 0, touching: false, resting: false }
}

/** Modules execute in author order, reading the last committed world position.
 * They modify the total incoming velocity, including the authored motion. */
function update(
  plan: SimulationLayer,
  position: Vec3,
  velocity: Vec3,
  time: number,
  dt: number,
  inputs: SimulationInputs,
) {
  for (const op of plan.behaviors) {
    switch (op.kind) {
      case 'force':
      case 'gravity':
        velocity = add(velocity, op.value, dt)
        break
      case 'drag':
        velocity = mul(velocity, Math.exp(-op.rate * dt))
        break
      case 'field': {
        const field = inputs.fields?.at(time).sample(op.field, position)
        check(
          field && typeof field !== 'number',
          child('/data/fields', op.field),
          'missing simulation vector field',
        )
        velocity = add(velocity, field, dt * (op.scale ?? 1))
        break
      }
      case 'attract': {
        const destination = 'binding' in op.target ? inputs.bindings?.get(op.target.binding) : op.target
        check(destination, '/bindings', 'missing attraction target')
        const delta = sub(destination, position),
          distance = Math.hypot(...delta)
        // Do not amplify one ulp of arrival error into a full reversal.
        if (
          distance >
          8 * Number.EPSILON * Math.max(1, Math.hypot(...destination), Math.hypot(...position))
        ) {
          const weight = op.radius === undefined ? 1 : Math.max(0, 1 - distance / op.radius)
          velocity = add(velocity, delta, (op.strength * weight * dt) / distance)
        }
        break
      }
    }
  }
  vector(velocity, '/simulation/velocity')
  return velocity
}

/** A full grid interval is solved exactly once. The front of the interval is
 * rendered on short ticks. Its unobserved impacts stay private until due. */
export function integrate(
  plan: SimulationLayer,
  inputs: SimulationInputs,
  birth: number,
  start: Body,
  base: Reference,
  age: number,
): Interval {
  const dt = age - start.age,
    time = birth + start.age
  const c = plan.contact
  if (c) check(inputs.surfaces, child('/surfaces', c.surface), 'missing contact surface runtime')
  const motion = c?.continuous
    ? inputs.surfaces!.interval(c.surface, time, birth + age, c.maxSurfaceSpeed)
    : undefined
  if (start.attachment && motion) {
    const attachment = motion.follow(start.attachment)
    // A jump or a collapsed supporting face releases the particle in place.
    // The discontinuous displacement must never become a launch velocity.
    const end: Body = {
      ...base,
      base,
      age,
      attachment,
      position: attachment?.position ?? start.position,
      normal: attachment?.normal ?? start.normal,
      velocity: attachment?.surfaceVelocity ?? zero,
      touching: !!attachment,
      resting: !!attachment,
    }
    return { start, end, impacts: [], delivered: 0, face: attachment?.weights ? motion : undefined }
  }
  // Persist only the response to external forces and contact. The reference
  // motion supplies its next displacement, including any orbital/noise terms.
  const velocityIn = add(base.velocity, sub(start.velocity, start.base.velocity))
  let velocity = update(plan, start.position, velocityIn, time, dt, inputs)
  let from = start.position,
    position = add(add(from, sub(base.position, start.base.position)), sub(velocity, base.velocity), dt)
  let normal = plan.path ? base.normal : (start.normal ?? base.normal),
    resting = false,
    touching = false
  const impacts: Impact[] = []
  let attachment: MovingSurfacePoint | undefined
  if (c) {
    const view = motion ? undefined : inputs.surfaces!.at(time)
    const accelerationLoss = sub(start.velocity, velocity)
    let elapsed = 0
    for (;;) {
      // Include an endpoint rounded a few ulps short by transforms. Scale
      // the margin by elapsed grid steps, then undo it on the hit fraction.
      const margin = 32 * Number.EPSILON * Math.max(1, age * plan.hz)
      const moving = motion?.sweep(from, position, elapsed / dt)
      const hit = moving ?? view?.sweep(c.surface, from, add(position, sub(position, from), margin))
      if (!hit) break
      normal = hit.normal
      elapsed = Math.min(dt, elapsed + (dt - elapsed) * hit.fraction * (moving ? 1 : 1 + margin))
      const carrier = moving?.surfaceVelocity ?? zero
      const relative = moving ? sub(velocity, carrier) : velocity
      const speed = dot(relative, normal),
        inward = Math.min(0, speed)
      const rebound = c.response === 'bounce' ? -inward * (c.restitution ?? 0.5) : 0
      // Once the next normal acceleration would eat the entire rebound in a
      // single grid interval, keep the particle sliding on the surface. This
      // avoids an endless series of subpixel contact events under gravity.
      const support = Math.max(0, dot(accelerationLoss, normal))
      const separation = rebound > support ? rebound : 0
      const tangent = add(relative, normal, -speed)
      const stop = c.response === 'rest' || c.response === 'kill' || impacts.length === 3
      const outgoing = stop
        ? carrier
        : add(carrier, add(mul(tangent, 1 - (c.friction ?? 0)), normal, Math.max(0, speed) + separation))
      const entry = impacts.length > 0 || !start.touching
      // Reflections through a quaternion can place an exact microsecond hit a
      // few ulps beyond its tick. Preserve true sub-microsecond intersections.
      const at = start.age + elapsed,
        tick = Math.round(at * 1e6) / 1e6
      const stamp = Math.abs(at - tick) <= 16 * Number.EPSILON * Math.max(1, at) ? tick : at
      impacts.push({
        age: Math.min(age, Math.max(start.age, stamp)),
        position: hit.position,
        normal,
        incoming: velocity,
        surfaceVelocity: moving?.surfaceVelocity,
        outgoing,
        entry,
      })
      velocity = outgoing
      touching = dot(sub(outgoing, carrier), normal) <= 1e-8
      if (stop) {
        if (moving && c.response !== 'kill') attachment = motion!.follow(moving, elapsed / dt)
        position = attachment?.position ?? (moving ? add(hit.position, carrier, dt - elapsed) : hit.position)
        normal = attachment?.normal ?? normal
        resting = !moving || !!attachment
        if (!resting) velocity = zero
        break
      }
      // Displace only the next cast, never the event point. This keeps mesh
      // contacts two-sided without re-intersecting the same face at t=0.
      const epsilon = Math.max(1e-8, Math.hypot(...hit.position) * Number.EPSILON * 16)
      from = add(hit.position, normal, epsilon)
      position = add(from, velocity, Math.max(0, dt - elapsed))
      if (elapsed >= dt || velocity === zero) break
    }
  }
  vector(position, '/simulation/position')
  vector(velocity, '/simulation/velocity')
  const end: Body = { ...base, position, velocity, normal, base, age, touching, resting, attachment }
  return { start, end, impacts, delivered: 0, face: attachment?.weights ? motion : undefined }
}

function lerp(a: Vec3, b: Vec3, u: number): Vec3 {
  return add(a, sub(b, a), u)
}
function rotation(a: Quat, b: Quat, u: number): Quat {
  const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1
  const x = a[0] * (1 - u) + b[0] * sign * u,
    y = a[1] * (1 - u) + b[1] * sign * u
  const z = a[2] * (1 - u) + b[2] * sign * u,
    w = a[3] * (1 - u) + b[3] * sign * u
  const n = Math.hypot(x, y, z, w)
  return [x / n, y / n, z / n, w / n]
}

/** Never interpolate through a collision. Walk its piecewise-linear segments. */
export function preview(step: Interval, age: number): Body {
  const { start, end, impacts } = step
  if (age >= end.age) return end
  const t = (age - start.age) / (end.age - start.age)
  const result = {
    ...start,
    age,
    rotation: rotation(start.rotation, end.rotation, t),
    spin: start.spin + (end.spin - start.spin) * t,
  }
  let p = start.position,
    v = start.velocity,
    begin = start.age
  for (const hit of impacts) {
    if (age < hit.age) {
      const u = (age - begin) / (hit.age - begin)
      result.position = lerp(p, hit.position, u)
      result.velocity = lerp(v, hit.incoming, u)
      return result
    }
    p = hit.position
    v = hit.outgoing
    begin = hit.age
    result.normal = hit.normal
  }
  const u = (age - begin) / (end.age - begin)
  result.position = lerp(p, end.position, u)
  result.velocity = start.attachment || end.attachment ? end.velocity : lerp(v, end.velocity, u)
  if (step.face && end.attachment) {
    const point = step.face.follow(end.attachment, 0, t)
    if (point) result.normal = point.normal
  }
  result.resting = end.resting
  return result
}
