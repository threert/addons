import * as T from 'three/webgpu'
import { texture, uv, uniform, wgslFn } from 'three/tsl'
import { hermite, mesh, sat, smooth, surface, TAU, type Clock, type Maps } from './core.ts'

const linkProgram = wgslFn(`
fn explosionLink(coord:vec2f, art:texture_2d<f32>, sam:sampler, shade:vec4f, lit:vec4f,
                 size:vec4f, fade:vec4f) -> vec4f {
  let p=coord*vec2f(1.,size.x)+vec2f(0.,size.y);
  let v=textureSample(art,sam,p).r;
  let value=smoothstep(size.z,.9,v);
  let mask=saturate(coord.x/max(fade.x,.00001))*saturate((1.-coord.x)/max(fade.x,.00001))
          *saturate(coord.y/max(fade.y,.00001))*saturate((1.-coord.y)/max(fade.z,.00001));
  let alpha=saturate(v*mask*fade.w);
  return vec4f(mix(shade.rgb,lit.rgb,value)*lit.w*alpha,0.);
}`)

function crossPlane() {
  const g = new T.BufferGeometry()
  g.setAttribute(
    'position',
    new T.Float32BufferAttribute(
      [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0, 0, 0, 0.5, 0, 0, -0.5, 0, 1, -0.5, 0, 1, 0.5],
      3,
    ),
  )
  g.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1], 2))
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7])
  return g
}
function cylinder(lower: number, upper: number, n: number) {
  const p: number[] = [],
    uvList: number[] = [],
    indices: number[] = []
  for (let j = 0; j < 2; j++)
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU,
        r = j === 0 ? lower : upper
      p.push(Math.cos(a) * r, j, -Math.sin(a) * r)
      uvList.push(j, i / n)
      if (i < n && j === 0) indices.push(i, i + 1, i + n + 1, i + n + 1, i + 1, i + n + 2)
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvList, 2))
  geo.setIndex(indices)
  return geo
}

const colours = {
  // dark, bright, gain, U fade, V repeat, V scroll
  line: [1.2, 0.36, 0.048, 1.6, 1.44, 1.12, 2.2, 0, 1, 0],
  guide: [1.5, 0.45, 0.06, 2, 1.8, 1.4, 3, 0, 1, 0],
  tail: [1.4, 0.42, 0.056, 1.6, 1.44, 1.12, 2.6, 0, 1, 0],
  wall: [1, 0.3, 0.04, 1.2, 0.72, 0.144, 0.8, 0.2, 4, 0.04],
  cage: [1, 0.3, 0.04, 1.2, 0.72, 0.144, 0.5, 0.12, 1, 0.05],
} as const

function part(parent: T.Object3D, geo: T.BufferGeometry, tex: Maps, kind: keyof typeof colours) {
  const c = colours[kind]
  const fixed = kind === 'wall' || kind === 'cage'
  const mask = texture(fixed ? tex.ExplosionBars : tex.ExplosionLine)
  const fade = uniform(new T.Vector4(c[7], 0, 0, 1))
  const size = uniform(new T.Vector4(c[8], 0, fixed ? 0.2 : 0.3, 0))
  const shade = uniform(new T.Vector4(c[0], c[1], c[2], 1))
  const lit = uniform(new T.Vector4(c[3], c[4], c[5], c[6]))
  const material = surface(linkProgram(uv(), mask, mask, shade, lit, size, fade))
  const obj = mesh(parent, kind, 3100, geo, material)
  function update(alpha: number, t: number, from: number, to: number) {
    fade.value.set(c[7], from, to, alpha)
    size.value.y = t * c[9]
  }
  return { obj, update, fixed }
}

export function links(
  tower: T.Object3D,
  orbit: T.Object3D,
  tex: Maps,
  levels: number[],
  radii: number[],
  delays: number[],
) {
  const cross = crossPlane()
  const round = cylinder(1, 1, 32)
  const rows: {
    link: ReturnType<typeof part>
    spine: boolean
    radius: number
    height: number
    delay: number
    grow: number
  }[] = []
  function row(
    parent: T.Object3D,
    geo: T.BufferGeometry,
    kind: keyof typeof colours,
    radius: number,
    height: number,
    delay: number,
    grow: number,
    spine = false,
  ) {
    const link = part(parent, geo, tex, kind)
    rows.push({ link, spine, radius, height, delay, grow })
    return link.obj
  }
  const axis = row(tower, cross, 'line', 6, 56, 0.6, 0.7, true)
  axis.position.y = 80
  axis.rotation.x = Math.PI
  row(tower, round, 'wall', 24.48, 10, 0.5, 0.3).position.y = 57
  const order = [2, 1, 0, 3, 4, 5, 6]
  for (let i = 0; i < 6; i++) {
    const a = order[i + 1],
      b = order[i]
    const geo = cylinder(radii[a] * 0.93, radii[b] * 0.93, 24)
    row(
      tower,
      geo,
      'cage',
      1,
      levels[b] - levels[a],
      Math.max(delays[a], delays[b]) + 0.12,
      0.22,
    ).position.y = levels[a]
  }
  const direction = (i: number) => new T.Vector3(Math.sin((i * TAU) / 5), 0, -Math.cos((i * TAU) / 5))
  const up = new T.Vector3(0, 1, 0)
  for (let i = 0; i < 5; i++) {
    const dir = direction(i),
      delay = 0.5 + 0.07 * i
    const wall = row(orbit, round, 'wall', 12.24, 6, delay + 0.3, 0.2)
    wall.position.copy(dir).multiplyScalar(41).y = -3
    const spoke = row(orbit, cross, 'line', 3, 29, delay + 0.1, 0.2)
    spoke.quaternion.setFromUnitVectors(up, dir)
    const chord = direction(i + 1)
      .sub(dir)
      .multiplyScalar(41)
    const tie = row(orbit, cross, 'line', 2.6, chord.length() - 24, delay + 0.4, 0.18)
    chord.normalize()
    tie.position.copy(dir).multiplyScalar(41).addScaledVector(chord, 12)
    tie.quaternion.setFromUnitVectors(up, chord)
  }
  return (cast: number, t: number, elapsed: number, fall: number, engage: number) => {
    const handoff = smooth(0.06, 0.2, elapsed)
    const fade = 1 - sat(fall / 0.26)
    for (const { link, spine, radius, height, delay, grow } of rows) {
      const { obj, fixed } = link
      const k = 1 - (1 - sat((cast - delay) / grow)) ** 2
      obj.visible = k > 0.001 && fade > 0.01
      if (!obj.visible) continue
      const w = spine ? 1 - 0.42 * handoff : 1 + 0.25 * engage
      const extent = radius * (fixed ? 1 : fade * w)
      obj.scale.set(extent, height * k, extent)
      const power = (fixed ? 0.54 : 0.68) * (spine ? 1 - 0.86 * handoff : 1)
      link.update(
        power * fade * smooth(0, 1, k * 3),
        t,
        fixed ? 0 : spine ? 0.13 : 0.08,
        fixed ? 0 : spine ? 0.31 : 0.14,
      )
    }
  }
}

export function guideBeam(root: T.Object3D, tex: Maps) {
  const cross = crossPlane()
  const guide = part(root, cross, tex, 'guide')
  const tail = part(root, cross, tex, 'tail')
  guide.obj.position.y = 84
  guide.obj.rotation.x = Math.PI
  return ({ guide: age, fall, land }: Clock) => {
    const k = sat(fall / 0.26)
    guide.obj.visible = age >= 0 && land < 0
    tail.obj.visible = fall >= 0 && land < 0
    if (guide.obj.visible) {
      const u = sat(age / 0.3)
      const strike = sat(u / 0.3)
      const length = hermite(0.05, 1, 0.3 * 3.17, 0, strike)
      const radius =
        u < 0.3
          ? hermite(0.48, 0.34, 0, -0.32 * 0.3, strike)
          : hermite(0.34, 0.21, -0.32 * 0.7, 0, (u - 0.3) / 0.7)
      guide.obj.scale.set(radius * 14, 84 * length, radius * 14)
      const alpha = 0.76 * smooth(0, 0.075, age) - 0.5 * smooth(0, 1, k)
      guide.update(alpha, age, 0.12, 0.22 - 0.212 * smooth(0, 0.096, age))
    }
    if (tail.obj.visible) {
      const height = Math.min(30 * 1.6, 78 * k * k)
      const radius = (3.8 + 3.1 * k) * 1.6
      tail.obj.position.y = 78 * (1 - k * k)
      tail.obj.scale.set(radius, Math.max(0.001, height), radius)
      tail.update(0.71 * smooth(0, 0.32, k), age, 0.043, 0.94)
    }
  }
}
