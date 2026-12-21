import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  positionGeometry,
  positionWorld,
  sampler,
  texture,
  uniform,
  vec3,
} from 'three/tsl'
import type { Path } from '../../stage/frontier/paths.ts'
import { assets, type Cast, clamp, code, dice, mapUV, type RGB } from '../../shared/cosmic/common.ts'
import { slab, scorch } from './basalt.ts'

const crown = code(`
fn craterLip(p:vec3f,q:vec4f,age:f32,t:f32)->vec3f{
  let rise=smoothstep(0.,.085+.11*q.y,age);
  let keep=1.-smoothstep(.66+q.y*.12,.91+.08*q.y,t);
  let outer=smoothstep(.59,.77,q.w)*(1.-smoothstep(.94,1.08,q.w));
  let lift=1.+outer*(.51+.36*q.y);
  let h=min(q.x,0.)+max(q.x,0.)*lift*rise*keep-(1.-rise*keep)*.14;
  return p+vec3f(0.,h,0.);
}
`)
const pair = (x: number, y: number) => new T.Vector2(x, y)
const dir = (a: number, r = 1) => pair(Math.cos(a) * r, Math.sin(a) * r)

// Two channels per tree preserve both the forked core and the heat underneath.
function veinMap() {
  const n = 320,
    bytes = new Uint8Array(n * n * 4)
  for (let tree = 0; tree < 2; tree++) {
    const rand = dice(133 + 797 * tree)
    function segment(a: T.Vector2, b: T.Vector2, w: number) {
      const v = b.clone().sub(a)
      const inv = 1 / Math.max(0.01, v.lengthSq()),
        glow = 2.5 + 3.2 * w
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - glow)),
        x1 = Math.min(n - 1, Math.ceil(Math.max(a.x, b.x) + glow))
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - glow)),
        y1 = Math.min(n - 1, Math.ceil(Math.max(a.y, b.y) + glow))
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const u = x - a.x,
            z = y - a.y,
            s = clamp((u * v.x + z * v.y) * inv)
          const d = Math.hypot(u - v.x * s, z - v.y * s),
            index = (y * n + x) * 4 + 2 * tree
          const hot = clamp(0.5 + (w - d) / 1.45),
            haze = clamp(1 - d / glow)
          bytes[index] = Math.max(bytes[index], Math.floor(hot * 255))
          bytes[index + 1] = Math.max(bytes[index + 1], Math.floor(haze * haze * 255))
        }
    }
    function fork(p: T.Vector2, a: number, len: number, width: number, level: number) {
      const count = level === 2 ? 11 : level === 1 ? 5 : 3
      let drift = 0
      for (let i = 0; i < count; i++) {
        drift = drift * 0.37 + rand(-0.65, 0.65)
        const next = p.clone().add(dir(a + drift, (len / count) * rand(0.67, 1.44)))
        const w = width * (1 - (0.71 * i) / count) * rand(0.73, 1.21)
        segment(p, next, w)
        if (level > 0 && (i === 2 || (i === 6 && rand() > 0.18))) {
          const branch = a + (rand() < 0.5 ? -1 : 1) * rand(0.61, 1.38)
          fork(next, branch, len * rand(0.27, 0.51), w * 0.65, level - 1)
        }
        p = next
      }
    }
    for (let i = 0; i < 8; i++)
      fork(pair(166, 156), (i + rand(-0.34, 0.34)) * 0.785398, rand(106, 155), rand(1.55, 3.35), 2)
  }
  const tex = new T.DataTexture(bytes, n, n, T.RGBAFormat)
  tex.name = 'Starfall | fracture beds'
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

export async function basins(cast: Cast, paths: Path[]) {
  const craterSize = cast.host.params.craterSize ?? 1
  const raw = cast.hold(await new T.TextureLoader().loadAsync(assets + 'RawStone.jpg'))
  raw.wrapS = raw.wrapT = T.RepeatWrapping
  raw.colorSpace = T.SRGBColorSpace
  const veins = texture(cast.hold(veinMap())),
    mineral = texture(raw)
  const positions: number[] = [],
    shape: number[] = [],
    stamps: number[] = [],
    rocks: number[] = [],
    bed: number[] = []
  const stops: Array<{ at: number; rock: number; floor: number }> = []
  const ground = paths.filter(p => p.hit!.surface === 'ground').sort((a, b) => a.hit!.at - b.hit!.at)
  for (const [i, p] of ground.entries()) {
    const key = i + 1,
      last = p.number === 15,
      rand = dice(key)
    const seed = rand(),
      r = p.radius * (last ? 1.84 : rand(1.72, 1.83)) * craterSize,
      life = last ? 6.8 : rand(4.75, 5.65)
    const { point, at } = p.hit!
    const center = pair(point.x, -point.z),
      spin = dir(seed * 17.63)
    const reach = r * 1.13,
      x0 = Math.floor(center.x - reach),
      z0 = Math.floor(center.y - reach)
    const nx = Math.ceil(center.x + reach - x0) + 1,
      nz = Math.ceil(center.y + reach - z0) + 1
    for (let j = 0; j < nz; j++)
      for (let k = 0; k < nx; k++) {
        const d = positions.length / 3,
          b = d - nx
        const x = x0 + k,
          z = z0 + j
        const q = pair(x, z).sub(center).divideScalar(r)
        positions.push(x, 0.035, -z)
        shape.push(q.dot(spin), q.y * spin.x - q.x * spin.y, 0, 0)
        stamps.push(at, life, seed, r)
        if (j && k) bed.push(b - 1, b, d - 1, b, d, d - 1)
      }
    const rnd = dice(key + 921)
    function corner(q: T.Vector2, height: number, grain: number, bevel: number) {
      const p = center.clone().addScaledVector(q, r)
      positions.push(p.x, 0, -p.y)
      shape.push(height * r, grain, bevel, q.length())
      stamps.push(at, life, seed, r)
    }
    function tooth(c: T.Vector2, a: number, rx: number, rz: number, height: number) {
      const first = positions.length / 3,
        x = dir(a),
        z = pair(-x.y, x.x)
      const grain = rnd(),
        lean = rnd(-0.25, 0.25)
      for (let j = 0; j < 6; j++) {
        const d = dir(j * 1.047198 + rnd(-0.23, 0.23), rnd(0.78, 1.14))
        const edge = x
          .clone()
          .multiplyScalar(rx * d.x)
          .addScaledVector(z, rz * d.y)
        const h = height * (0.77 - 0.36 * d.x + lean * d.y + rnd(-0.13, 0.13))
        corner(c.clone().addScaledVector(edge, 1.08), -height * 0.55 - 0.046, grain, 0)
        corner(c.clone().add(edge), h * rnd(0.45, 0.83), grain, 0.55)
        corner(c.clone().addScaledVector(edge, rnd(0.63, 0.88)), h, grain, 1)
      }
      const peak = positions.length / 3
      corner(c.clone().addScaledVector(x, -rx * 0.25), height * rnd(0.94, 1.16), grain, 1)
      for (let j = 0; j < 6; j++) {
        const m = first + 3 * j,
          n = first + 3 * ((j + 1) % 6)
        rocks.push(m, n, m + 1, n, n + 1, m + 1, m + 1, n + 1, m + 2, n + 1, n + 2, m + 2, peak, m + 2, n + 2)
      }
    }
    const az = rnd(0, 6.28)
    let span = 0
    while (span < 6.22) {
      const arc = rnd(0.16, 0.42),
        t = az + span + arc * 0.5
      span += arc
      if (rnd() < 0.14) continue
      const crest = 0.82 + 0.058 * Math.sin(t * 3 + az) + rnd(-0.047, 0.047)
      let h = rnd(0.063, 0.176)
      if (rnd() < 0.23) h *= 0.46
      tooth(dir(t, crest), t + rnd(-0.36, 0.36), rnd(0.086, 0.166), arc * rnd(0.32, 0.52), h)
    }
    for (let j = 0; j < 34; j++) {
      const t = rnd(0, 6.283),
        s = rnd(0.017, 0.066),
        radial = j < 11 ? rnd(0.44, 0.75) : rnd(0.84, 1.11)
      tooth(dir(t, radial), t + rnd(-1.52, 1.52), s * 1.22, s * rnd(0.49, 1.11), s * rnd(0.55, 1.4))
    }
    stops.push({ at, rock: rocks.length, floor: bed.length })
  }
  const coords = mapUV(positions, 3),
    q = mapUV(shape, 4),
    data = mapUV(stamps, 4)
  function patch(indices: number[]) {
    const g = new T.BufferGeometry()
    g.setAttribute('position', coords)
    g.setAttribute('bedShape', q)
    g.setAttribute('bedEvent', data)
    g.setIndex(indices)
    g.computeBoundingSphere()
    return g
  }
  const time = uniform(0),
    state = attribute('bedEvent', 'vec4'),
    form = attribute('bedShape', 'vec4')
  const age = time.sub(state.x).max(0),
    u = age.div(state.y).saturate()
  const world = positionWorld.mul(vec3(1, 1, -1))
  const lip = cast.material(
    'Starfall | broken basalt',
    slab(world, cameraPosition.mul(vec3(1, 1, -1)), form, u, mineral, sampler(mineral)) as T.Node<'vec4'>,
  )
  lip.transparent = false
  lip.depthWrite = true
  lip.side = T.FrontSide
  lip.blending = T.NoBlending
  lip.positionNode = crown(positionGeometry, form, age, u) as RGB
  const heat = cast.material(
    'Starfall | bed fissures',
    scorch(world, form, u, state.z, age, mineral, sampler(mineral), veins, sampler(veins)),
  )
  heat.side = T.FrontSide
  const wall = cast.mesh(patch(rocks), lip),
    floor = cast.mesh(patch(bed), heat, -160)
  cast.layers.push(({ t }) => {
    time.value = t
    let count = 0,
      tiles = 0
    for (const row of stops) {
      if (row.at > t) break
      count = row.rock
      tiles = row.floor
    }
    wall.visible = floor.visible = !!count
    wall.geometry.setDrawRange(0, count)
    floor.geometry.setDrawRange(0, tiles)
  })
}
