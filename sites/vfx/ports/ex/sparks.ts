import * as T from 'three/webgpu'
import { attribute, cameraWorldMatrix, positionGeometry, texture, uniform, uv, vec4, wgslFn } from 'three/tsl'
import type { Cast } from './cast.ts'
import { grip, smooth } from './cast.ts'
import { up, rawMaterial } from './sheets.ts'
import { burstTime, instancedQuad, seeded, stations, type Atlas } from './geometry.ts'

const move = `fn exDrift(p:vec3f,birth:vec4f,speed:vec4f,radius:vec3f,t:f32,view:mat4x4f)->vec3f {
    let age=t-birth.w;
    if(age<0. || age>=speed.w){return birth.xyz;}
    let k=saturate(age/speed.w);
    var center=birth.xyz+speed.xyz*age;
    let right=view[0].xyz;
    let up=view[1].xyz;
    let size=radius.x;
    if(radius.y==1.){
        let span=size*(1.-.7*k);
        let axis=vec2f(dot(right,speed.xyz),dot(up,speed.xyz));
        let n=axis/max(length(axis),.0001);
        let x=right*n.x+up*n.y;
        let y=right*(-n.y)+up*n.x;
        return center+x*((p.x-.5)*(1.4*span+.04*length(speed.xyz)))+y*(p.y*span);
    }
    var scale=.5+.5*smoothstep(0.,.2,k)-smoothstep(.2,1.,k);
    if(radius.y==2.){
        scale=.6+.4*smoothstep(0.,.1,k)-smoothstep(.1,1.,k);
        let drag=(1.-exp(-.9*age))/.9;
        let noise=sin(vec3f(4.7,7.6,6.4)*age+radius.z*vec3f(.4,1.,2.));
        center=birth.xyz+speed.xyz*drag+vec3f(0.,.1962*age*age,0.)+noise*(1.2*age);
    }
    return center+(right*p.x+up*p.y)*(size*scale);
}`

const tint = `fn exSpark(tc:vec2f,birth:vec4f,speed:vec4f,radius:vec3f,color:vec3f,t:f32,
    glow:texture_2d<f32>,spark:texture_2d<f32>,rep:sampler)->vec4f {
    let k=saturate((t-birth.w)/speed.w);
    let mask=textureSample(glow,rep,tc).r;
    let streak=textureSample(spark,rep,tc).r;
    var emit=mask*mix(vec3f(.5,.75,1.),vec3f(1.),smoothstep(.25,.8,mask))*3.4;
    var fade=saturate(k/.15)-.10*saturate((k-.15)/.55)-.90*saturate((k-.7)/.3);
    if(radius.y>0.){
        fade=1.-.10*saturate(k/.60)-.90*saturate((k-.6)/.4);
        emit=select(vec3f(3.2*streak),mask*mix(vec3f(1.,.55,.16),vec3f(1.),smoothstep(.3,.8,mask))*3.6,radius.y>1.);
    }
    return vec4f(emit*color*fade,0.);
}`

// The emitter accumulates 60 Hz ticks and samples the hand on that tick.
// Store birth parameters only. The shader resolves particle age for any playback order.
export function drift(root: T.Group, c: Cast, atlas: Atlas) {
  let seed = 7493
  function rnd() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) / 16777216
  }
  const birth: number[] = [],
    speed: number[] = [],
    radius: number[] = [],
    tintRGB: number[] = []
  const chips: {
    p: T.Vector3
    v: T.Vector3
    t: number
    size: number
    life: number
    spin: T.Euler
    w: number
  }[] = []
  function emit(
    pos: T.Vector3,
    v: T.Vector3,
    t: number,
    life: number,
    size: number,
    type: number,
    g: number,
    b: number,
  ) {
    birth.push(pos.x, pos.y, pos.z, t)
    speed.push(v.x, v.y, v.z, life)
    radius.push(size, type, birth.length * 0.777)
    tintRGB.push(1, g, b)
  }
  for (let tick = 1; tick <= 443; tick++) {
    const now = tick / 60
    const small = now < 1.6,
      hot = now > 6.76
    let count = now < 0.18 ? 0 : small ? 1 : now < 3.53 ? 2 : now < 4.6 ? 3 : now < 4.88 ? 6 : hot ? 6 : 0
    if (tick === 104 || tick === 170 || tick === 232) count += 22
    if (!count) continue
    const hand = grip(c.sample(now))
    for (let j = 0; j < count; j++) {
      const streak = rnd() < (hot ? 0.64 : 0.31)
      const side = rnd() < 0.5 ? -1 : 1,
        u = rnd(),
        v = rnd()
      const r = small ? 1.12 : now < 3.85 ? 9 : 4.7
      const off = c.V(side * (0.16 + 0.84 * u), v * 0.8 - 0.16, -0.16 - 0.4 * rnd())
      const pos = hand.clone().addScaledVector(off, r)
      const velocity = off
        .clone()
        .multiplyScalar(1.32)
        .addScaledVector(up, 1.44 - 0.82 * u)
        .multiplyScalar(r * (0.62 + rnd()))
      if (small) velocity.copy(off).multiplyScalar(-2.2).addScaledVector(up, 0.26)
      else if (now > 3.56 && now < 4.63)
        velocity
          .copy(up)
          .multiplyScalar(8 + 14 * v)
          .addScaledVector(c.side, -side * 2.4)
      else if (now > 4.63) {
        pos.copy(c.B(side * (1 + 7 * u), 1.2 + 4 * v, 6 + 33 * rnd()))
        velocity.copy(c.V(side * (6 + 12 * u), 3 + 8 * v, hot ? -21 : 27))
      }
      const size = (small ? 0.036 : hot ? 0.207 : 0.148) * (0.26 + rnd())
      const b = hot ? 0.035 : 0.075 + 0.26 * rnd()
      const life = (small ? 0.19 : 0.18) + rnd() * (hot ? 0.57 : 0.29)
      emit(pos, velocity, now, life, size, streak ? 1 : 0, hot ? 0.28 : 0.019, b)
    }
  }
  const random = seeded(877),
    rotation = seeded(906)
  for (const z of stations) {
    const p = c.B(0, 0.35, z),
      t = burstTime(z),
      h = (78 + 0.42 * z) * 0.13
    for (let j = 0; j < 21; j++) {
      const sign = j % 2 === 0 ? 1 : -1
      const v = c
        .V(sign * (0.32 + 0.63 * random()), 0.45 + 1.2 * random(), -0.18 + 0.54 * random())
        .multiplyScalar(h)
      const life = 1.05 + 0.92 * random()
      if (j < 6) {
        const spin = new T.Euler(6.28 * rotation(), 6.28 * rotation(), 6.28 * rotation())
        chips.push({ p, v, t, size: h * 0.062, life, spin, w: (rotation() - 0.5) * 8.378 })
      } else if (j < 19)
        emit(p, v, t, life, h * 0.017, 2, j % 3 === 0 ? 0.012 : 0.27, j % 3 === 0 ? 0.15 : 0.065)
    }
  }
  const clock = uniform(0)
  const geo = instancedQuad(birth.length / 4)
  const data = (name: string, values: number[], stride: 3 | 4) => {
    geo.setAttribute(name, new T.InstancedBufferAttribute(new Float32Array(values), stride))
    return stride === 4 ? attribute(name, 'vec4') : attribute(name, 'vec3')
  }
  const born = data('startTime', birth, 4),
    vel = data('speedLife', speed, 4),
    size = data('size', radius, 3)
  const color = data('tint', tintRGB, 3)
  const glow = texture(atlas.Glow),
    spark = texture(atlas.Spark)
  const material = rawMaterial()
  material.name = 'EX rising sparks'
  material.positionNode = wgslFn<T.Node[]>(move)(positionGeometry, born, vel, size, clock, cameraWorldMatrix)
  material.fragmentNode = wgslFn<T.Node[]>(tint)(uv(), born, vel, size, color, clock, glow, spark, glow)
  const points = new T.Mesh(geo, material)
  points.frustumCulled = false
  const debris = rawMaterial()
  debris.name = 'EX ejected chips'
  debris.fragmentNode = vec4(0.008, 0.0033, 0.0075, 1)
  const block = new T.BoxGeometry()
  const boxes = new T.InstancedMesh(block, debris, chips.length)
  boxes.frustumCulled = false
  root.add(points, boxes)
  const matrix = new T.Matrix4(),
    p = new T.Vector3(),
    q = new T.Quaternion(),
    scale = new T.Vector3(),
    euler = new T.Euler()
  function update(t: number) {
    clock.value = t
    points.visible = t >= 0.18 && t < 9.2 && (t < 5.39 || t > 6.76)
    boxes.visible = t > chips[0].t && t < 9.2
    if (!boxes.visible) return
    let n = 0
    for (const b of chips) {
      const age = t - b.t
      if (age <= 0 || age > b.life) continue
      p.copy(b.p).addScaledVector(b.v, age)
      p.y -= 7.3575 * age * age
      euler.copy(b.spin)
      euler.z += age * b.w
      q.setFromEuler(euler)
      scale.setScalar(b.size * (1 - smooth(0.85, 1, age / b.life)))
      boxes.setMatrixAt(n++, matrix.compose(p, q, scale))
    }
    boxes.instanceMatrix.needsUpdate = true
    boxes.count = n
  }
  return {
    update,
    dispose() {
      boxes.removeFromParent()
      points.removeFromParent()
      boxes.dispose()
      geo.dispose()
      block.dispose()
      debris.dispose()
      material.dispose()
    },
  }
}
