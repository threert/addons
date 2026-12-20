import * as T from 'three/webgpu'
import { attribute, cameraProjectionMatrix, cameraWorldMatrix, uv, wgslFn } from 'three/tsl'
import type { ArcSample } from '../types.ts'
import { elevation, type Ground } from './ground.ts'
import { additive, geometryBatch } from './meshes.ts'

const columnSteps = 256,
  wireSteps = 32,
  branchSteps = 16
const maxForks = 24,
  maxLinks = 4,
  filaments = 8,
  filamentSteps = 8
// A column has a core and a sheath on the same path. The allocation includes
// every secondary path, even when a frame requests the maximum fork count.
const capacityPerArc = columnSteps * 2 + (maxForks + maxLinks) * branchSteps + filaments * filamentSteps
const limit = (x: number) => Math.min(1, Math.max(0, x))
const point = () => new T.Vector3()
const line = (n: number) => Array.from({ length: n + 1 }, point)

// Expand from 3D centreline and endpoint tangents in the vertex stage. A
// single upload supports different views, including reflections and XR eyes.
const expand = wgslFn<T.Node[]>(`
fn arcVertex(q:vec2f,a:vec4f,b:vec4f,t0:vec4f,t1:vec4f,camera:mat4x4f,projection:mat4x4f)->vec3f {
  let p=mix(a,b,q.x);
  let tangent=mix(t0.xyz,t1.xyz,q.x);
  let perspective=projection[3].w==0.;
  let v=select(camera[2].xyz,camera[3].xyz-p.xyz,perspective);
  var side=cross(tangent,v);
  if(dot(side,side)<1e-10){side=camera[0].xyz;}
  let edge=side*inverseSqrt(max(dot(side,side),1e-12));
  let minWidth=select(0.,.0016*length(v),perspective);
  return p.xyz+edge*(2.*q.y-1.)*max(p.w,minWidth);
}`)

// The transverse footprint integrates the hot filament
// over the pixel, including branches whose core is thinner than a pixel.
const discharge = wgslFn<T.Node[]>(`
fn arcRadiance(q:vec2f,attr:vec4f,lit:vec4f,profile:f32,glow:f32)->vec3f {
  let x=mix(attr.x,attr.y,q.x);
  let y=q.y*2.-1.;
  let r=abs(y);
  let aa=clamp(.51*fwidth(y),.012,.65);
  let fringe=(1.-r)*(1.-r);
  let pulse=floor(attr.z*21.);
  let variation=teeth(x*3.21+pulse*3.7);
  let hot=.76+variation*.38;
  let white=vec3f(3.162,3.456,4.);
  let ice=vec3f(.1722,.6555,2.214);
  let violet=vec3f(.112,.1392,.869);
  var rgb=vec3f(0.);
  if(profile<.2) {
    let core=wire(y,.14*hot,max(.04,aa));
    let sleeve=exp2(-r*r*43.)*hot;
    let spread=exp2(-r*r*5.5)*fringe;
    rgb=white*(core*lit.w*.91)+(ice*(.58*sleeve+.42*spread)+violet*spread*.48)*glow;
  } else if(profile<.5) {
    let fibre=teeth(x*8.9+pulse);
    let core=wire(y,.14*(.45+.16*variation+.085*fibre),max(.0276,aa));
    let sheath=exp2(-r*r*77.)*(.83+.28*fibre);
    let scatter=exp2(-r*r*7.2)*(1.-r);
    rgb=white*(core*lit.w)+(ice*(.83*sheath+.22*scatter)+violet*(.78*scatter))*glow;
  } else {
    let n=teeth(x*.9+7.2*y);
    let threads=teeth((x+attr.z*60.)*.44+y*9.);
    let core=wire(y,.26*(1.+.22*(2.*n-1.)),max(.032,aa));
    let fog=exp2(-r*r*(4.1+1.6*n))*fringe;
    let body=exp2(-r*r*18.)*(1.-r);
    rgb=white*(core*lit.w*mix(1.,threads,.6))+(ice*.48*body+violet*.87*fog)*((.76+.32*threads)*glow);
  }
  return rgb*lit.rgb*mix(1.,attr.w,q.x);
}
fn arcHash(x:f32)->f32 {
  var p=fract(x*.1031);
  p*=p+33.33;
  return fract(p*(p+p));
}
fn teeth(x:f32)->f32 {
  let k=floor(x);
  return mix(arcHash(k),arcHash(k+1.),fract(x));
}
fn wire(y:f32,radius:f32,footprint:f32)->f32 {
  return saturate((min(y+footprint,radius)-max(y-footprint,-radius))/(2.*footprint));
}`)

function ionWidth(i: number, count: number) {
  const heat = 1 + 0.12 * Math.max(0, 1 - (count - i) / 9)
  return heat * (1 + 0.055 * Math.sin(i * 0.77) + 0.065 * Math.sin(i * 0.29))
}

function arcMaterial() {
  const mat = additive('VFX discharge')
  const a = attribute('arcStart', 'vec4'),
    b = attribute('arcEnd', 'vec4')
  const t0 = attribute('arcTangentA', 'vec4'),
    t1 = attribute('arcTangentB', 'vec4')
  const along = attribute('arcAlong', 'vec4'),
    lit = attribute('arcLight', 'vec4')
  mat.positionNode = expand(uv(), a, b, t0, t1, cameraWorldMatrix, cameraProjectionMatrix) as T.Node<'vec3'>
  mat.colorNode = discharge(uv(), along, lit, t0.w, t1.w) as T.Node<'vec3'>
  return mat
}

// One stream for each subdivision, branch and flicker. Neither a sibling
// window nor a reduction in the fork budget can perturb the spine.
function sequence(seed: number) {
  let x = Math.imul(seed, 2654435761) | 1
  return () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 8) / 16777216
  }
}

export interface ArcJob {
  ground?: Ground
  id: string
  group: string
  sample: ArcSample
  age: number
  width: number
  energy: number
  seed: number
  column: boolean
  links: boolean
}

export function arcBatch(root: T.Group, capacity: number) {
  const pool = geometryBatch(
    root,
    new T.PlaneGeometry(1, 1),
    arcMaterial(),
    ['arcStart', 'arcEnd', 'arcTangentA', 'arcTangentB', 'arcAlong', 'arcLight'],
    capacity * capacityPerArc,
    10,
  )
  const data = pool.data
  const path = line(columnSteps),
    twig = line(branchSteps)
  const head = point(),
    foot = point(),
    end = point()
  const forward = point(),
    across = point(),
    up = point()
  const axis = point(),
    right = point(),
    normal = point(),
    previous = point(),
    next = point()
  let segments = 0,
    pairs = 0,
    links = 0

  // Project the displacement into the plane perpendicular to the stroke.
  // A vertical stroke uses the original X/Z displacement and 256 subdivisions.
  function trace(
    points: T.Vector3[],
    n: number,
    from: T.Vector3,
    to: T.Vector3,
    seed: number,
    beat: number,
    column = false,
  ) {
    const shape = sequence(seed),
      teeth = sequence(seed + beat * 1297)
    axis.subVectors(to, from)
    const length = axis.length()
    axis.normalize()
    if (Math.abs(axis.x) < 0.95) right.set(1, 0, 0)
    else right.set(0, 0, 1)
    right.addScaledVector(axis, -right.dot(axis)).normalize()
    normal.crossVectors(axis, right)
    points[0].setScalar(0)
    points[n].setScalar(0)
    for (let span = n; span > 1; span >>= 1) {
      const half = span >> 1
      const size = column
        ? Math.min(5.6, span * 0.103) * Math.min(1, length / 84)
        : length * 0.135 * (span / n) ** 0.79
      for (let j = half; j < n; j += span) {
        const p = points[j].lerpVectors(points[j - half], points[j + half], 0.5)
        let x = shape() + shape() - 1,
          z = shape() + shape() - 1
        if (span <= 8) {
          const flicker = span === 8 ? 0.19 : 0.54
          x += (teeth() + teeth() - 1) * flicker
          z += (teeth() + teeth() - 1) * flicker
        }
        p.addScaledVector(right, x * 1.55 * size).addScaledVector(normal, z * 1.55 * size)
      }
    }
    for (let i = 1; i < n; i++) {
      const q = 1 - i / n
      const t = column ? q * (0.113 + 0.887 * q * q) : q
      points[i]
        .multiplyScalar(column ? Math.min(1, 0.14 + t * length * 0.057) : 1)
        .addScaledVector(from, t)
        .addScaledVector(to, 1 - t)
    }
    points[0].copy(from)
    points[n].copy(to)
  }

  // Project the displaced centreline. Keep the generator's input intact
  // for subsequent branches and camera views.
  const projected = line(wireSteps),
    valid = new Uint8Array(wireSteps + 1)
  function strip(
    job: ArcJob,
    points: T.Vector3[],
    count: number,
    width: number,
    tip: number,
    gain: number,
    profile = 0,
    core = 1,
    from = job.sample.from[1],
    to = job.sample.to[1],
  ) {
    if (count < 1 || width <= 0 || gain <= 0) return
    if (job.ground) {
      for (let i = 0; i <= count; i++) {
        const p = projected[i].copy(points[i])
        const height = elevation(job.ground, p.x, p.z)
        valid[i] = Number(height !== undefined)
        const fraction = points === path ? Math.min(i / wireSteps, limit(job.sample.progress)) : i / count
        p.y = (height ?? 0) + from + (to - from) * fraction
      }
      points = projected
    }
    const { tint } = job.sample
    const glow = 1 + 0.3 * limit(job.sample.heat)
    const level = gain * job.energy
    previous.subVectors(points[1], points[0]).normalize()
    if (profile > 0) previous.subVectors(points[count], points[0]).normalize()
    let run = 0
    if (!job.ground) pairs += count + 1
    for (let i = 0; i < count; i++) {
      const a = points[i],
        b = points[i + 1]
      if (job.ground) {
        if (!valid[i] || !valid[i + 1]) continue
        if (!i || !valid[i - 1]) {
          previous.subVectors(b, a).normalize()
          pairs++
        }
        pairs++
      }
      const k = 24 * segments++
      if (profile > 0) next.copy(previous)
      else if (job.ground && (i + 2 > count || !valid[i + 2])) next.subVectors(b, a).normalize()
      else next.subVectors(points[Math.min(i + 2, count)], a).normalize()
      const ta = (1 - ((1 - tip) * i) / count) * (profile === 0.35 ? ionWidth(i, count) : 1)
      const tb = (1 - ((1 - tip) * (i + 1)) / count) * (profile === 0.35 ? ionWidth(i + 1, count) : 1)
      const scale = Math.min(1, ta * 4)
      a.toArray(data, k)
      data[k + 3] = width * ta
      b.toArray(data, k + 4)
      data[k + 7] = width * tb
      previous.toArray(data, k + 8)
      data[k + 11] = profile
      next.toArray(data, k + 12)
      data[k + 15] = glow
      data[k + 16] = run
      run += a.distanceTo(b)
      data[k + 17] = run
      data[k + 18] = job.age
      data[k + 19] = Math.min(1, tb * 4) / scale
      data[k + 20] = tint[0] * level * scale
      data[k + 21] = tint[1] * level * scale
      data[k + 22] = tint[2] * level * scale
      data[k + 23] = core
      previous.copy(next)
    }
  }
  function add(job: ArcJob, jobs: readonly ArcJob[]) {
    const { sample: s, age, width, seed, column } = job
    const progress = limit(s.progress),
      heat = limit(s.heat)
    const beat = Math.floor(age * 17)
    const n = column ? columnSteps : wireSteps
    head.fromArray(s.from)
    foot.fromArray(s.to)
    const length = head.distanceTo(foot)
    trace(path, n, head, foot, seed, beat, column)
    // A growing leader reveals its final polyline, without regenerating the
    // previous segments as the endpoint advances.
    const cursor = n * progress,
      count = Math.ceil(cursor)
    if (cursor < count) path[count].lerpVectors(path[count - 1], path[count], cursor - (count - 1))
    if (column && progress === 1) {
      // The white channel already carries the core. Its wider, dimmer
      // sheath has no duplicate white stripe, even at the hottest pulse.
      strip(job, path, count, width * (3.45 - 1.2 * heat * heat), 0.55, 0.045 + 0.15 * heat, 1, 0)
    }
    strip(
      job,
      path,
      count,
      width,
      column ? (progress < 1 ? 0.46 : 1) : progress < 1 ? 0.08 : 0.37,
      1,
      column ? 0.35 : 0,
    )
    const forks = Math.min(maxForks, Math.max(0, Math.round(s.forks)))
    if (column) {
      // Secondary traces overwrite axis/right/normal, so preserve the
      // parent's basis. Project fall and reach onto the actual 3D channel.
      forward.copy(axis)
      across.copy(right)
      up.copy(normal)
      const turn = sequence(seed + 913)() * Math.PI * 2
      for (let i = 0; i < forks; i++) {
        const major = i < 4
        const h = seed + 371 * (i + 1) + Math.floor(beat / (major ? 4 : 2)) * 137
        const random = sequence(h)
        const at = major ? 148 + 17 * i + Math.trunc(14 * random() - 7) : Math.floor(106 + 130 * random())
        if (at >= count) continue
        const a = path[at],
          angle = turn + 2.4 * i + 0.96 * random() - 0.48
        const height = Math.max(Math.min(0.08, length * 0.03), end.subVectors(foot, a).dot(forward))
        const reach = Math.min(height * 1.06, major ? 9 + random() * 8 : 2.4 + random() * 6)
        const fall = Math.min(height * 0.94, reach * (0.38 + 0.88 * random()))
        end
          .copy(a)
          .addScaledVector(forward, fall)
          .addScaledVector(across, Math.cos(angle) * reach)
          .addScaledVector(up, Math.sin(angle) * reach)
        trace(twig, branchSteps, a, end, h + 901, beat)
        strip(
          job,
          twig,
          branchSteps,
          width * (major ? 0.19 : 0.062 + 0.066 * random()),
          0.065,
          major ? 0.89 : 0.45 + 0.28 * random(),
          0,
          0.93,
        )
      }
    } else
      for (let i = 0; i < forks; i++) {
        const h = seed + 7919 * (i + 1) + Math.floor(age * 5) * 71
        const random = sequence(h)
        const at = Math.floor(n * (0.14 + 0.79 * random()))
        if (at >= count) continue
        const reach = length * (0.08 + 0.22 * random())
        end.subVectors(foot, head).normalize().multiplyScalar(0.55)
        end.x += random() - 0.5
        end.y += random() - 0.5
        end.z += random() - 0.5
        end.setLength(reach).add(path[at])
        trace(twig, branchSteps, path[at], end, h + 901, beat)
        const lift = s.from[1] + ((s.to[1] - s.from[1]) * at) / n
        strip(job, twig, branchSteps, width * 0.5, 0.05, 0.37 + 0.34 * random(), 0, 1, lift, lift)
      }
    if (progress < 1) return
    if (column) {
      const strands = Math.round(heat * filaments)
      for (let i = 0; i < strands; i++) {
        const h = seed + beat + i * 441,
          random = sequence(h)
        const at = 140 + Math.floor(random() * 86),
          last = at + 9 + Math.floor(random() * 18)
        trace(twig, filamentSteps, path[at], path[last], h, beat)
        strip(job, twig, filamentSteps, width * 0.11, 0.32, 0.52 * heat, 0, 0.73)
      }
    }
    if (!job.links) return
    let remaining = maxLinks
    for (const target of jobs) {
      if (target.group !== job.group || target.sample.progress < 1 || target === job) continue
      // If both endpoints opt in, emit their connection only once.
      if (target.links && target.id < job.id) continue
      end.fromArray(target.sample.to)
      if (end.distanceToSquared(foot) < 1e-12) continue
      trace(twig, branchSteps, foot, end, seed ^ target.seed, beat)
      strip(job, twig, branchSteps, width * 0.39, 0.67, 0.88, 0, 1, s.to[1], target.sample.to[1])
      links++
      if (--remaining === 0) break
    }
  }
  function draw(jobs: readonly ArcJob[]) {
    if (jobs.length > capacity) throw RangeError('Too many granted arc windows')
    segments = pairs = links = 0
    for (const job of jobs) add(job, jobs)
    return { ...pool.flush(segments), arcPairs: pairs, arcSegments: segments, arcLinks: links }
  }
  return { draw, dispose: pool.dispose, poolBytes: pool.poolBytes }
}
