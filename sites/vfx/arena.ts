import * as T from 'three/webgpu'
import { orbitRig } from './stage/orbit.ts'

const Y = new T.Vector3(0, 1, 0)
const height = { thunder: 0, hole: 7.3, qi: 2.35, field: 0, blade: 5 }
const defaults = {
  thunder: [1.62, 'point'],
  hole: [3.25, 'center'],
  qi: [3.1, 'contact'],
  blade: [3.8, 'blade'],
  field: [4.1, 'center'],
}
export function defaultAim(h) {
  if (!defaults[h.id]) {
    const s = h.at(3.45),
      m = s.marks
    const pos =
      {
        eye: m.eye,
        blast: m.point,
        court: m.Target,
        bloom: m.Target,
        rift: m.target,
        ex: s.forward.clone().multiplyScalar(47),
        sword: new T.Vector3(0, 0, -16),
        scan: new T.Vector3(0, 0, -75),
      }[h.id] ?? s.aim
    return pos.clone().setY(0)
  }
  const [time, key] = defaults[h.id]
  const base = h.at(time).marks[key].clone()
  base.y = 0
  return base
}
function flat(v) {
  return Math.hypot(v.x, v.z)
}
export function retarget(h, target, level = height[h.id]) {
  const base = defaultAim(h)
  if (!target || (target.distanceTo(base) < 0.04 && level === height[h.id]))
    return { at: h.at, yaw: 0, custom: false }
  const yaw = Math.atan2(target.x, target.z) - Math.atan2(base.x, base.z)
  const turn = new T.Quaternion().setFromAxisAngle(Y, yaw)
  const turnPoint = p => p.clone().applyQuaternion(turn)
  const shift = target.clone().sub(turnPoint(base))
  const memo = new WeakMap()
  const origin = target.clone()
  origin.y = level
  shift.y = level - height[h.id]
  function at(t: number) {
    const sample = h.at(t)
    if (memo.has(sample)) return memo.get(sample)
    const m = { ...sample.marks }
    const bones = Object.fromEntries(Object.entries(sample.bones).map(([k, p]) => [k, turnPoint(p)]))
    for (const k of [
      'anchor',
      'holdPoint',
      'solar',
      'bladeUp',
      'axis',
      'blade',
      'center',
      'point',
      'contact',
    ])
      if (m[k]) m[k] = turnPoint(m[k])
    if (h.id === 'thunder' && m.point) m.point = origin.clone()
    if (h.id === 'field' && m.center) m.center = origin.clone()
    if (h.id === 'hole' && m.center)
      m.center.addScaledVector(shift, T.MathUtils.clamp(flat(m.center) / flat(base), 0, 1))
    if (h.id === 'blade' && m.blade)
      m.blade.addScaledVector(shift, T.MathUtils.smoothstep(sample.t, h.release, 3.35))
    if (h.id === 'qi') {
      if (m.contact) m.contact = origin.clone()
      if (m.axis)
        m.axis = origin
          .clone()
          .sub(m.anchor ?? m.solar ?? bones.RightHand)
          .normalize()
    }
    const data = {
      ...sample,
      hero: turnPoint(sample.hero),
      forward: turnPoint(sample.forward),
      bones,
      aim: origin.clone(),
      marks: m,
    }
    memo.set(sample, data)
    return data
  }
  return { at, yaw, custom: true }
}

export function playground(s) {
  const { host: h, rig } = s
  const key = h.id
  const base = h.base
  const distance = flat(base)
  const center = base.clone().multiplyScalar(0.56)
  center.y = { thunder: 4.15, field: 9.35, hole: 4.65, blade: 4.32, qi: 3.3 }[key]
  const offset = base.clone().normalize().negate()
  const radius = distance * 0.56 + 7.3
  const camera = h.camera
  const orbit = orbitRig(key, camera)
  const yawRotation = new T.Quaternion()
  const ray = new T.Raycaster()
  const floor = new T.Plane(Y, 0)
  const aim = new T.Vector3()
  const cursor = new T.Group()
  cursor.name = 'Cast reticle'
  const ink = new T.MeshBasicMaterial({
    color: 0xffba63,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    side: T.DoubleSide,
  })
  const pale = new T.MeshBasicMaterial({
    color: 0xffebc8,
    transparent: true,
    opacity: 0.87,
    depthWrite: false,
    side: T.DoubleSide,
  })
  function band(inner, outer, start, sweep, mat) {
    const obj = new T.Mesh(
      new T.RingGeometry(inner, outer, Math.max(4, Math.ceil((72 * sweep) / 6.28)), 1, start, sweep),
      mat,
    )
    obj.rotation.x = -Math.PI / 2
    cursor.add(obj)
  }
  band(0.86, 0.894, 0, Math.PI * 2, ink)
  band(0, 0.093, 0, Math.PI * 2, pale)
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2
    band(0.985, 1.035, a + 0.16, Math.PI / 2 - 0.32, ink)
    band(0.73, 1.16, a - 0.036, 0.072, pale)
  }
  cursor.visible = false
  cursor.traverse(n => n.layers.set(1))
  h.scene.add(cursor)
  const offsetDir = new T.Vector3()
  function view(opt) {
    return (cam, sample) => {
      if (h.original && !defaults[key]) {
        orbit(sample, opt)
        const boost = Math.max(1, 1.28 / cam.aspect)
        cam.fov = 2 * T.MathUtils.radToDeg(Math.atan(Math.tan(T.MathUtils.degToRad(cam.fov * 0.5)) * boost))
      } else {
        const r = radius / opt.zoom
        offsetDir.copy(offset).applyAxisAngle(Y, opt.orbit)
        cam.position.copy(center).addScaledVector(offsetDir, r * Math.cos(opt.tilt))
        cam.position.y = Math.max(0.65, center.y + r * Math.sin(opt.tilt))
        const fov = key === 'field' ? 63 : 56
        const safeWidth = key === 'qi' ? 1.43 : 1.21
        cam.fov =
          2 *
          T.MathUtils.radToDeg(
            Math.atan(Math.tan(T.MathUtils.degToRad(fov * 0.5)) * Math.max(1, safeWidth / cam.aspect)),
          )
        cam.lookAt(center)
      }
      if (h.original) {
        yawRotation.setFromAxisAngle(Y, -s.skill.aim().yaw)
        cam.position.applyQuaternion(yawRotation)
        cam.quaternion.premultiply(yawRotation)
      }
    }
  }
  function pick(x, y) {
    ray.setFromCamera(new T.Vector2(x * 2 - 1, 1 - y * 2), camera)
    if (!ray.ray.intersectPlane(floor, aim)) ray.ray.at(200, aim)
    aim.y = 0
    if (aim.lengthSq() < 0.0001) aim.copy(base)
    if (h.original) aim.applyAxisAngle(Y, s.skill.aim().yaw)
    const range = h.original
      ? distance
      : T.MathUtils.clamp(flat(aim), Math.max(7, distance * 0.38), distance * 1.42)
    const side = base.z * aim.x - base.x * aim.z
    const yaw = T.MathUtils.clamp(Math.atan2(side, base.dot(aim)), -1.03, 1.03)
    aim.copy(base).setLength(range).applyAxisAngle(Y, yaw)
    return aim.clone()
  }
  function prepare(opts) {
    cursor.visible = false
    rig.pivot.rotation.y = h.original ? 0 : s.skill.aim().yaw
    if (opts.cursor) {
      cursor.visible = true
      cursor.position.copy(opts.cursor)
      if (h.original) cursor.position.applyAxisAngle(Y, -s.skill.aim().yaw)
      cursor.position.y = 0.12
      cursor.rotation.y = opts.clock * 0.46
      cursor.scale.setScalar(0.58 + flat(opts.cursor) * 0.042 + 0.05 * Math.sin(opts.clock * 4))
    }
    return { ...opts, aimCamera: view(opts) }
  }
  return { base, pick, prepare }
}
