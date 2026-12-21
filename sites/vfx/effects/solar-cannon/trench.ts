import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js'
import type { Host } from '../../stage/cast.ts'
import { layer } from './mesh.ts'
import { fraction, life, saturate, smooth, V } from './state.ts'

const scored = /* wgsl */ `
fn beamGouge(uv:vec2f,parameters:vec4f,distance:f32,clock:f32,tex:texture_2d<f32>,rep:sampler) -> vec4f {
    let age=clock-parameters.x+1./60.;
    let life=4.5;
    let seed=parameters.y;
    let span=parameters.z;
    let t=max(saturate(age/life),select(0.,.87+(clock-parameters.w)/life,clock>=parameters.w));
    let q=2.*uv-vec2f(1.);
    let domain=vec2f(span*uv.x*.084,uv.y)+seed*vec2f(4.7,9.2);
    let n=textureSample(tex,rep,fract(domain)).a;
    let grit=textureSample(tex,rep,fract(domain*3.71+vec2f(.37))).a;
    let rough=(n-.5)*.14+(grit-.5)*.061;
    let s=abs(q.y+rough);
    let tip=smoothstep(0.,min(.72,span*.31),span*min(uv.x,1.-uv.x));
    let cover=1.-smoothstep(.48,.94,s+rough);
    let core=(1.-smoothstep(.026,.128,s))*(.34+.66*n);
    let edge=(1.-smoothstep(.022,.145,abs(s-.51+rough)))*smoothstep(.21,.74,grit);
    let gate=tip*smoothstep(0.,.12,age/.082-uv.x);
    let motion=.48+.34*sin(uv.x*span*1.21-age*11.+n*2.);
    let keep=(1.-smoothstep(.68,1.,t+.27*(.5-n)+.13*(.5-grit)))*(1.-smoothstep(.92,1.,t));
    let cool=1.-smoothstep(.14,.86,t+.23*(.5-grit));
    let visibility=gate*keep*saturate((1.-distance/320.)*4.);
    let opacity=saturate(cover*.86*(.82+.21*grit)+edge*.26);
    let pulse=exp2(-max(0.,age)*6.7);
    let energy=vec3f(.815,.476,.163);
    let glint=mix(energy,vec3f(1.,.95,.87),.26*pulse);
    var emission=glint*core*(.36+.58*motion+.43*pulse)*3.2+energy*edge*(.39+.61*motion);
    emission+=energy*cover*.43*(.16+.36*pulse)*n;
    let bed=vec3f(.00093,.00093,.00124)*opacity+vec3f(.061,.044,.036)*edge*(1.-cool);
    let scorch=mix(vec3f(.92,.91,.87),vec3f(1.),core);
    return vec4f((bed+emission*scorch*cool)*visibility,opacity*visibility);
}
`

interface Cut {
  start: number
  expire: number
  center: T.Vector3
  right: T.Vector3
  span: number
  seed: number
}
const halfWidth = 4.4 * 0.69
const radius = 4.4 * 0.55

interface Groove {
  cx: number
  cz: number
  dx: number
  dz: number
  half: number
}
interface Patch {
  t: number
  depth: Map<number, number>
}
const key = (x: number, z: number) => x + 768 + (z + 768) * 1536

// Match the walkable, displaced bed when the following damage tick probes
// the beam. Its endpoint controls the noise seed on the entire scorch mark.
function sample(depth: Map<number, number>, x: number, z: number) {
  const i = key(Math.floor(x), Math.floor(z))
  const u = fraction(x),
    v = fraction(z),
    du = depth.get(i + 1) ?? 0,
    dv = depth.get(i + 1536) ?? 0
  return u + v <= 1
    ? (depth.get(i) ?? 0) * (1 - u - v) + du * u + dv * v
    : (depth.get(i + 1537) ?? 0) * (u + v - 1) + du * (1 - v) + dv * (1 - u)
}

function scorer() {
  const noise = new ImprovedNoise()
  const rails: Groove[] = []
  const patches: Patch[] = []
  const depth = new Map<number, number>()
  const extent = radius * 1.09
  function rail(cx: number, cz: number, dx: number, dz: number, half: number) {
    if (Math.max(Math.abs(cx), Math.abs(cz)) > 768 + half + radius + 1) return false
    for (const r of rails) {
      if (Math.abs(r.half - half) > 0.65) continue
      const diff = (r.cx - cx) ** 2 + (r.cz - cz) ** 2 + ((r.dx - dx) ** 2 + (r.dz - dz) ** 2) * half * half
      if (diff <= radius * radius * 0.12) return false
    }
    rails.push({ cx, cz, dx, dz, half })
    const hx = Math.abs(dx) * half + extent,
      hz = Math.abs(dz) * half + extent
    for (let z = Math.ceil(cz - hz); z <= cz + hz; z++)
      for (let x = Math.ceil(cx - hx); x <= cx + hx; x++) {
        const ax = x - cx,
          az = z - cz
        const u = Math.max(0, Math.abs(ax * dx + az * dz) - half),
          v = az * dx - ax * dz
        const d = Math.hypot(u, v) / radius
        if (d > 1.09) continue
        const chip = (noise.noise((x + 768) * 0.43, (z + 768) * 0.43, 0) + 0.69) / 1.483 - 0.5
        const amount = 0.64 * smooth(0, 1, 1 - d + chip * 0.16) * (1 + chip * 0.29)
        const k = key(x, z),
          h = Math.round(amount * 255) * (-1.48 / 255)
        if (h < (depth.get(k) ?? 0)) depth.set(k, h)
      }
    return true
  }
  return {
    patches,
    height(x: number, z: number) {
      return sample(depth, x, -z)
    },
    mark(t: number, cuts: Cut[]) {
      let changed = false
      for (const { center, right, span } of cuts) {
        const dx = (2 * right.x) / span,
          dz = (-2 * right.z) / span
        for (let i = 0; i < span; i += 24) {
          const half = Math.min(24, span - i) * 0.5
          const x = center.x - right.x + (i + half) * dx,
            z = -center.z + right.z + (i + half) * dz
          if (rail(x, z, dx, dz, half)) changed = true
        }
      }
      if (changed) patches.push({ t, depth: new Map(depth) })
    },
  }
}

// Replay the .07s damage clock on the recorded update steps. The ground
// deformation follows every sweep, even when a duplicate mark is suppressed.
function paths(h: Host) {
  const all: Cut[] = []
  const ground = scorer()
  let previous = 0,
    elapsed = 0
  for (const { t, marks: m } of h.samples) {
    const shot = m.clock?.z
    if (shot == null || shot < 0 || shot > life * 0.72 || !m.axis || !m.solar) continue
    if (!previous) {
      previous = t
      elapsed = 1
      continue
    }
    elapsed += t - previous
    previous = t
    if (elapsed < 0.07) continue
    elapsed = 0
    const dir = m.axis
    const start = m.anchor?.clone() ?? m.solar.clone().addScaledVector(dir, 0.385)
    const length = 1600 * 0.85 * saturate(shot / 0.12)
    const horizontal = Math.hypot(dir.x, dir.z)
    const steps = Math.max(1, Math.ceil((horizontal * length) / radius))
    const next: Cut[] = []
    let before = start.y - ground.height(start.x, start.z),
      from = -1
    for (let j = 1; j <= steps; j++) {
      const d = (length * j) / steps
      const after = start.y + dir.y * d - ground.height(start.x + dir.x * d, start.z + dir.z * d)
      if (Math.max(before, after) >= -1.1 && Math.min(before, after) <= 4.5) {
        const delta = after - before
        if (from < 0) {
          const enter = before < -1.1 ? (-1.1 - before) / delta : before > 4.5 ? (4.5 - before) / delta : 0
          from = ((j - 1 + enter) * length) / steps
        }
        if (j === steps || after < -1.1 || after > 4.5) {
          const leave = after < -1.1 ? (-1.1 - before) / delta : after > 4.5 ? (4.5 - before) / delta : 1
          const to = ((j - 1 + leave) * length) / steps
          const center = start
            .clone()
            .addScaledVector(dir, (from + to) * 0.5)
            .setY(0)
          const span = Math.max(4.4 * 0.74, horizontal * (to - from))
          const right = new V(dir.x, 0, dir.z).normalize().multiplyScalar(span * 0.5)
          const cut = {
            start: t,
            expire: 1e5,
            center,
            right,
            span,
            seed: fraction(center.x * 0.149 - center.z * 0.733),
          }
          next.push(cut)
          let recent = 0,
            duplicate = false
          for (let i = all.length - 1; i >= 0; i--) {
            const c = all[i]
            if (c.expire <= t) continue
            if (
              c.center.distanceToSquared(center) + c.right.distanceToSquared(right) <
              halfWidth * halfWidth * 0.35
            ) {
              duplicate = true
              break
            }
            if (++recent >= 8) c.expire = t
          }
          if (!duplicate) all.push(cut)
          from = -1
        }
      }
      before = after
    }
    ground.mark(t, next)
  }
  return { cuts: all, patches: ground.patches }
}

// ImpactCrust samples the same diagonally split one-metre grid for the bed
// and the scar. Retain the host floor's material, reflection and visibility.
function bed(h: Host, cuts: Cut[], patches: Patch[]) {
  const floors: T.Mesh[] = []
  h.scene.traverse(o => {
    if (o instanceof T.Mesh && o.material.name === 'ArenaFloor' && !(o instanceof T.InstancedMesh))
      floors.push(o)
  })
  const floor = floors[0]
  if (!floor || !cuts.length) return null
  floor.updateWorldMatrix(true, false)
  if (!floor.matrixWorld.equals(new T.Matrix4())) return null
  const flat = floor.geometry
  if (!flat.boundingBox) flat.computeBoundingBox()
  const bounds = flat.boundingBox!
  if (bounds.max.y - bounds.min.y > 0.1 || bounds.min.x > -170 || bounds.max.x < 170) return null

  const region = new T.Box3()
  for (const cut of cuts) {
    region.expandByPoint(cut.center.clone().sub(cut.right))
    region.expandByPoint(cut.center.clone().add(cut.right))
  }
  const x0 = Math.max(-168, Math.floor(region.min.x) - 6)
  const x1 = Math.min(168, Math.ceil(region.max.x) + 6)
  const z0 = Math.max(-168, Math.floor(-region.max.z) - 6)
  const z1 = Math.min(168, Math.ceil(-region.min.z) + 6)
  const nx = x1 - x0 + 3,
    nz = z1 - z0 + 3
  if (nx < 5 || nz < 5 || nx * nz > 32000) return null
  const coords: number[] = [],
    uv: number[] = [],
    idx: number[] = []
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const x = i === 0 ? bounds.min.x : i === nx - 1 ? bounds.max.x : x0 + i - 1
      const z = j === 0 ? -bounds.max.z : j === nz - 1 ? -bounds.min.z : z0 + j - 1
      const k = j * nx + i
      coords.push(x, 0, -z)
      uv.push(
        (x - bounds.min.x) / (bounds.max.x - bounds.min.x),
        (z + bounds.max.z) / (bounds.max.z - bounds.min.z),
      )
      if (i < nx - 1 && j < nz - 1) idx.push(k, k + 1, k + nx, k + nx + 1, k + nx, k + 1)
    }
  const g = new T.BufferGeometry()
  const position = new T.Float32BufferAttribute(coords, 3).setUsage(T.DynamicDrawUsage)
  g.setAttribute('position', position)
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  g.computeTangents()
  const levels = [new Float32Array(nx * nz)]
  for (const { depth } of patches) {
    const heights = new Float32Array(nx * nz)
    for (let j = 1; j < nz - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        heights[j * nx + i] = depth.get(key(x0 + i - 1, z0 + j - 1)) ?? 0
      }
    levels.push(heights)
  }
  let current = 0
  // The comparison toggle disables the skill group between draws. Restore
  // the shared, undeformed floor for the duration of those renders too.
  const before = h.scene.onBeforeRender
  const prepare: typeof before = (...args) => {
    before.apply(h.scene, args)
    if (floor.geometry === flat || floor.geometry === g) floor.geometry = current && h.root.visible ? g : flat
  }
  h.scene.onBeforeRender = prepare
  return {
    height(x: number, z: number) {
      const a = x - x0 + 1,
        b = -z - z0 + 1
      if (a < 1 || a >= nx - 2 || b < 1 || b >= nz - 2) return 0
      const u = fraction(a),
        v = fraction(b),
        k = Math.floor(a) + Math.floor(b) * nx
      const heights = levels[current]
      return u + v <= 1
        ? heights[k] * (1 - u - v) + heights[k + 1] * u + heights[k + nx] * v
        : heights[k + nx + 1] * (u + v - 1) + heights[k + 1] * (1 - v) + heights[k + nx] * (1 - u)
    },
    show(n: number) {
      if (floor.geometry === flat || floor.geometry === g) floor.geometry = n ? g : flat
      if (current === n) return
      current = n
      const heights = levels[current]
      for (let i = 0; i < heights.length; i++) position.setY(i, heights[i])
      position.needsUpdate = true
    },
    dispose() {
      if (h.scene.onBeforeRender === prepare) h.scene.onBeforeRender = before
      if (floor.geometry === g) floor.geometry = flat
      g.dispose()
    },
  }
}

export function trench(h: Host, source: T.Texture) {
  const { cuts, patches } = paths(h)
  const ground = bed(h, cuts, patches)
  const params: number[] = [],
    coords: number[] = [],
    uv: number[] = [],
    idx: number[] = [],
    ends = [0]
  for (const { center, right, span, seed, start, expire } of cuts) {
    const n = Math.max(2, Math.ceil(Math.min(320, span) / 0.79))
    const m = 2 * Math.ceil(halfWidth / 0.79)
    const dx = (right.z * 2 * halfWidth) / span,
      dz = (-right.x * 2 * halfWidth) / span
    for (let j = 0; j <= m; j++)
      for (let i = 0; i <= n; i++) {
        const u = (i / n) * Math.min(1, 320 / span),
          v = j / m
        const k = coords.length / 3
        coords.push(
          center.x + right.x * (2 * u - 1) + dx * (2 * v - 1),
          0.03,
          center.z + right.z * (2 * u - 1) + dz * (2 * v - 1),
        )
        uv.push(u, v)
        params.push(start, seed, span, expire)
        if (i > 0 && j > 0) {
          const a = k - n - 2
          idx.push(a, k, a + 1, a, k - 1, k)
        }
      }
    ends.push(idx.length)
  }
  const geometry = new T.BufferGeometry()
  const pos = new T.Float32BufferAttribute(coords, 3).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', pos)
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geometry.setAttribute('cutData', new T.Float32BufferAttribute(params, 4))
  geometry.setIndex(idx)
  const time = K.uniform(0),
    texture = K.texture(source)
  const m = layer('Qigong | scored bed')
  m.polygonOffset = true
  m.polygonOffsetFactor = -1
  m.polygonOffsetUnits = -1
  m.fragmentNode = K.wgslFn<T.Node[]>(scored)(
    K.uv(),
    K.attribute('cutData', 'vec4'),
    K.positionWorld.distance(K.cameraPosition),
    time,
    texture,
    K.sampler(texture),
  )
  const mesh = new T.Mesh(geometry, m)
  mesh.frustumCulled = false
  mesh.name = 'Solar | ground scar'
  mesh.renderOrder = 2910
  mesh.visible = false
  mesh.layers.set(2)
  h.root.add(mesh)
  let previous = 0
  return {
    draw(t: number) {
      let n = 0
      while (n < cuts.length && cuts[n].start <= t + 0.00001) n++
      mesh.visible = n > 0 && t < cuts[n - 1].start + 4.5
      time.value = t
      geometry.setDrawRange(0, ends[n])
      let p = 0
      while (p < patches.length && patches[p].t <= t + 0.00001) p++
      if (previous === p) return
      previous = p
      if (ground) {
        ground.show(p)
        for (let i = 0; i < pos.count; i++) pos.setY(i, ground.height(pos.getX(i), pos.getZ(i)) + 0.037)
        pos.needsUpdate = true
      }
    },
    dispose() {
      ground?.dispose()
      mesh.removeFromParent()
      geometry.dispose()
      m.dispose()
    },
  }
}
