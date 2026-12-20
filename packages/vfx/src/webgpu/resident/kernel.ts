import * as T from 'three/webgpu'
import { Fn, If, float, instanceIndex, storage, uint, uniform, vec3, vec4, wgslFn } from 'three/tsl'
import type { BurstSample, EmitterProfile } from '../../types.ts'
import { large } from '../../model.ts'
import { workgroupSize } from '../../execution/index.ts'
import { createTransform } from '../multi/transform.ts'
import type { ResidentState } from './state/index.ts'
import type { Wake } from './wake.ts'
import { gravityWeight } from './birth.ts'
import { sweepShader } from './sweep.ts'
import { rotation as pair } from './rotation.ts'
import { launchStride } from '../../execution/resident.ts'
import type { ResidentPose, ResidentTarget } from './index.ts'
import type { DeviceOrder } from './order.ts'
import type { Selection } from './lifetime.ts'

const turn = wgslFn<T.Node[]>(`
fn residentTurn(v:vec3f,q:vec4f)->vec3f{
  return v+2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);
}`)
const compose = wgslFn<T.Node[]>(`
fn residentCompose(a:vec4f,b:vec4f)->vec4f{
  return vec4f(a.w*b.xyz+b.w*a.xyz+cross(a.xyz,b.xyz),a.w*b.w-dot(a.xyz,b.xyz));
}`)
const euler = wgslFn<T.Node[]>(
  `
fn residentEuler(a:vec3f)->vec4f{
  let x=residentPair(a.x*.5);
  let y=residentPair(a.y*.5);
  let z=residentPair(a.z*.5);
  let s=vec3f(x.y,y.y,z.y);
  let c=vec3f(x.x,y.x,z.x);
  return vec4f(s.x*c.y*c.z+c.x*s.y*s.z,c.x*s.y*c.z-s.x*c.y*s.z,
               c.x*c.y*s.z-s.x*s.y*c.z,c.x*c.y*c.z+s.x*s.y*s.z);
}`,
  [pair],
)
const sprite = wgslFn<T.Node[]>(
  `
fn residentRoll(a:f32)->vec4f{return vec4f(residentPair(a),0.,1.);}`,
  [pair],
)

const joint = wgslFn<T.Node[]>(
  `
fn residentHinge(axis:vec3f,angle:f32)->vec4f{
  let halfAngle=residentPair(.5*angle);
  return vec4f(axis*halfAngle.y,halfAngle.x);
}`,
  [pair],
)
const twist = wgslFn<T.Node[]>(
  `
fn residentTwist(q:vec4f,spin:f32)->vec4f{
  let a=residentPair(spin);
  let n=dot(q.zw,q.zw);
  let t=select(vec2f(1.,0.),vec2f(q.w*q.w-q.z*q.z,2.*q.z*q.w)/max(n,1.e-24),n>1.e-24);
  return vec4f(dot(t,a),t.y*a.x-t.x*a.y,0.,1.);
}`,
  [pair],
)

function destination(target: ResidentTarget, variable: boolean) {
  const { output: o } = target
  const dynamic = variable && o.hinge
  const pivot = new T.Vector3(...(o.pivot ?? [0, 0, 0]))
  const hinge = dynamic
    ? {
        axis: uniform(new T.Vector3(...dynamic.axis).normalize()),
        pivot: uniform(pivot),
        arm: uniform(new T.Vector3(...(o.offset ?? [0, 0, 0])).sub(pivot)),
      }
    : undefined
  const base = variable
    ? {
        ...o,
        hinge: undefined,
        pivot: dynamic ? undefined : o.pivot,
        gain: Array.isArray(o.gain) ? 1 : o.gain,
      }
    : o
  const config = uniform(new T.Vector4()),
    part = uniform(new T.Vector4()),
    extent = uniform(new T.Vector4())
  const tint = uniform(new T.Vector3()),
    orientation = uniform(new T.Vector4())
  const transform = createTransform()
  function update(
    first: number,
    row: number,
    pose: ResidentPose,
    age: number,
    life: number,
    step: number,
    s: Pick<BurstSample, 'tint' | 'gain'>,
  ) {
    const local = transform(base, Math.fround(age / life))
    const k = pose.affine ? 1 : pose.scale,
      axes = pose.affine ? undefined : pose.axes
    const x = k * (axes?.x ?? 1),
      y = k * (axes?.y ?? 1),
      z = k * (axes?.z ?? 1)
    const { rotation: q, offset: p, scale: d } = local
    config.value.set(first, row, o.atlas?.columns ?? 1, o.atlas?.rows ?? 1)
    part.value.set(p.x * x, p.y * y, p.z * z, local.roll)
    extent.value.set(
      d.x * Math.abs(x),
      d.y * Math.abs(y),
      d.z * Math.abs(z),
      Math.max(0, (age - step) / life),
    )
    orientation.value.set(q.x, q.y, q.z, q.w)
    tint.value
      .fromArray(s.tint)
      .multiplyScalar(s.gain * local.gain)
      .multiply(local.tint)
  }
  return {
    output: o,
    attribute: target.batch.writable!,
    config,
    part,
    extent,
    tint,
    orientation,
    hinge,
    update,
  }
}

/** One motion invocation writes each granted renderer slot. Slots stay in
 * authored order, including distinct outputs in the same material batch. */
export function createKernel(
  profile: EmitterProfile,
  count: number,
  birth: T.StorageBufferAttribute,
  targets: readonly ResidentTarget[],
  state?: ResidentState,
  wake?: Wake,
  affine = false,
  order?: DeviceOrder,
) {
  const { motion } = profile,
    life = large(profile.lifetime)
  const sweep = motion.sweep && sweepShader(motion.sweep)
  const displacement = uniform(new T.Vector3(...motion.position))
  const dt = uniform(0),
    ageUs = uniform(0, 'uint'),
    playTime = uniform(0)
  const origin = uniform(new T.Vector3()),
    rotation = uniform(new T.Vector4()),
    time = uniform(new T.Vector4())
  const gravity = uniform(new T.Vector3(...motion.gravity).multiplyScalar(motion.velocity?.multiplier ?? 1))
  const localRotation = uniform(new T.Vector4(...motion.rotation).normalize())
  const scale = uniform(new T.Vector3()),
    basis = uniform(new T.Matrix3())
  const records = storage(birth, 'vec4', birth.count).toReadOnly()
  const parts = targets.map(t => destination(t, !!order))
  // Reuse the same write binding for multiple outputs in one material pool.
  const streams = Array.from(new Set(parts.map(p => p.attribute)))
  const sinks = streams.map(stream => storage(stream, 'vec4', stream.count * 6))
  const outputs = parts.map(p => ({ ...p, sink: sinks[streams.indexOf(p.attribute)] }))
  const pass = Fn(() => {
    const selected = order?.sample()
    const ordinal = selected ? uint(selected.x) : instanceIndex
    const base = ordinal.mul(uint(launchStride(profile) / 4))
    const from = records.element(base).toVar()
    const initial = records.element(base.add(uint(1))).toVar()
    const spin = records.element(base.add(uint(2))).toVar()
    const size = records.element(base.add(uint(3))).toVar()
    const color = records.element(base.add(uint(4))).toVar()
    const angles = vec3(from.w, initial.w, spin.w).add(spin.xyz.mul(time.x)).toVar()
    const sample = state?.sample(from.xyz, initial.xyz, size.x, ordinal, selected?.y)
    let center: T.Node<'vec3'> = sample?.p ?? from.xyz.add(initial.xyz.mul(time.y).add(gravity.mul(time.z)))
    let velocity: T.Node<'vec3'> = sample?.v ?? initial.xyz.add(gravity.mul(time.y))
    let phase: T.Node<'float'> = time.w,
      previous: T.Node<'float'> = time.w
    if (selected && !sweep) {
      phase = time.x.div(selected.y).clamp(0, 1).toVar()
      previous = time.w.div(selected.y).clamp(0, 1).toVar()
    }
    let anchor: T.Node<'vec3'> = origin
    if (sweep) {
      const path = sweep(from.xyz, initial.xyz, records.element(base.add(uint(5))), ageUs)
      const point = path(uint(0)),
        speed = path(uint(1))
      phase = point.w
      previous = phase.sub(dt.div(speed.w)).max(0)
      const t = phase.mul(speed.w)
      if (wake) anchor = wake.sample(t, origin)
      center = (turn(point.xyz, localRotation) as T.Node<'vec3'>)
        .add(displacement)
        .add(gravity.mul(t.mul(t).mul(0.5)))
      velocity = (turn(speed.xyz, localRotation) as T.Node<'vec3'>)
        .add(gravity.mul(t))
        .mul(float(phase.lessThan(1)))
    }
    // Every survivor advances its own checkpoint. A partial budget only
    // suppresses writes to the draw stream, never simulation ticks.
    const write = () => {
      const toWorld = (v: T.Node<'vec3'>) =>
        affine ? basis.mul(v.mul(vec3(1, 1, -1))) : (turn(v.mul(scale), rotation) as T.Node<'vec3'>)
      const p = toWorld(center).add(anchor).toVar()
      const v = toWorld(velocity).toVar()
      const q = (compose(localRotation, euler(angles)) as T.Node<'vec4'>).mul(vec4(-1, -1, 1, 1))
      const parent = (compose(rotation, q) as T.Node<'vec4'>).toVar()
      // The columns of A*R give the world lengths of the three particle axes.
      const axisLength = (u: T.Node<'vec3'>) => basis.mul(turn(u, q) as T.Node<'vec3'>).length()
      const diameter = affine
        ? size.xyz
            .mul(vec3(axisLength(vec3(1, 0, 0)), axisLength(vec3(0, 1, 0)), axisLength(vec3(0, 0, 1))))
            .toVar()
        : size.xyz
      for (const d of outputs) {
        const o = d.output,
          kind = o.shape.kind
        const local = order?.local(o, phase)
        let offset: T.Node<'vec3'> = d.part.xyz,
          rotation: T.Node<'vec4'> = d.orientation
        if (d.hinge && local) {
          const h = joint(d.hinge.axis, local.x) as T.Node<'vec4'>
          offset = (turn(d.hinge.arm, h) as T.Node<'vec3'>)
            .add(d.hinge.pivot)
            .mul(scale)
            .mul(vec3(1, 1, -1))
          rotation = (compose(h, rotation) as T.Node<'vec4'>).toVar()
        }
        const outputP = o.offset || o.pivot ? p.add(turn(offset, parent) as T.Node<'vec3'>) : p
        const orient = compose(parent, rotation) as T.Node<'vec4'>
        let outputV: T.Node<'vec3'> = v
        if (kind === 'stretched' && (o.rotation || o.hinge)) {
          const inverse = parent.mul(vec4(-1, -1, -1, 1))
          outputV = turn(v, compose(orient, inverse)) as T.Node<'vec3'>
        }
        const axis =
          kind === 'mesh'
            ? orient
            : d.hinge
              ? (twist(rotation, angles.z) as T.Node<'vec4'>)
              : (sprite(d.part.w.sub(angles.z)) as T.Node<'vec4'>)
        const frame = o.atlas?.frame === 'random' ? size.w : float(o.atlas?.frame ?? 0)
        const slot = selected ? uint(selected.z) : instanceIndex
        const i = slot.add(uint(d.config.x)).mul(uint(6))
        d.sink.element(i).assign(vec4(outputP, phase))
        d.sink.element(i.add(uint(1))).assign(vec4(outputV, sweep || selected ? previous : d.extent.w))
        d.sink.element(i.add(uint(2))).assign(axis)
        d.sink.element(i.add(uint(3))).assign(vec4(diameter.mul(d.extent.xyz), frame))
        const tint = local && Array.isArray(o.gain) ? d.tint.mul(local.y.max(0)) : d.tint
        d.sink.element(i.add(uint(4))).assign(vec4(color.xyz.mul(tint), color.w))
        d.sink.element(i.add(uint(5))).assign(vec4(d.config.yzw, playTime))
      }
    }
    if (selected) If(selected.z.greaterThanEqual(0), write)
    else write()
  })().compute(count, [workgroupSize])
  pass.name = state ? 'VFX | persistent particle simulation' : 'VFX | analytic particle motion'
  function matches(next: readonly ResidentTarget[], usesBasis: boolean) {
    return (
      usesBasis === affine &&
      next.length === parts.length &&
      parts.every((d, i) => d.output === next[i].output && d.attribute === next[i].batch.writable)
    )
  }
  function run(
    renderer: T.WebGPURenderer,
    next: readonly ResidentTarget[],
    age: number,
    step: number,
    s: Pick<BurstSample, 'start' | 'tint' | 'gain'>,
    pose: ResidentPose,
    selection?: Selection,
  ) {
    const { rotation: r, scale: k } = pose
    rotation.value.set(r.x, r.y, r.z, r.w)
    scale.value.set(k, k, -k)
    if (pose.axes) scale.value.multiply(pose.axes)
    if (pose.affine) basis.value.copy(pose.affine.basis)
    origin.value.copy(pose.origin)
    const travel = motion.velocity && age < 1e-6 ? 0 : age
    playTime.value = age + s.start
    pass.count = selection?.alive ?? count
    order?.update(selection)
    dt.value = step
    ageUs.value = Math.round(age * 1e6)
    time.value.set(
      age,
      travel,
      state || sweep ? 0 : gravityWeight(travel, s.start, step),
      order ? Math.max(0, age - step) : age / life,
    )
    for (let i = 0; i < next.length; i++)
      parts[i].update(next[i].first, next[i].row, pose, age, life, step, s)
    const advanced = state?.update(age, s.start, step)
    renderer.compute(pass)
    return advanced
  }
  return {
    matches,
    run,
    dispose() {
      pass.dispose()
    },
  }
}
