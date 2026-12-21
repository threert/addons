import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { incision } from './seam.ts'
import { layer } from './mesh.ts'
import type { Host } from '../../stage/cast.ts'

const inlay = /* wgsl */ `
fn inlayFragment(st:vec3f,stamp:vec2f,clock:f32,grain:texture_2d<f32>,rep:sampler) -> vec4f {
    let age=max(0.,clock-stamp.x);
    let life=age/4.8;
    let lensP=st*vec3f(1.,.51,.92);
    let lens=dot(lensP,lensP);
    let uv=vec2f(st.x+.14*st.z,st.y*.26-.15*st.z);
    let a=textureSample(grain,rep,uv*.48);
    let b=textureSample(grain,rep,uv*vec2f(2.07,1.18));
    let grit=textureSample(grain,rep,uv*5.36);
    if(lens>1.08){discard;}
    let seam=st.y+.29*(a.a-.49)+.14*(b.a-.48)+.052*(grit.r-.5)+.11*sin(st.x*6.3);
    let taper=saturate(1.-lens+.21*(a.r-.5));
    let v=abs(seam)/max(.15,taper+.17);
    let energy=(1.-smoothstep(.2,1.,life))*smoothstep(0.,.47,taper)*(.31+.69*saturate(.66*b.a+.98*a.a));
    let hot=exp2(-13.*v)*(2.6+1.4*b.r)+.78*exp2(-4.1*v);
    let skin=abs(seam-.39*(a.r-.43)-.11-.17*sin(9.*st.x));
    let vein=exp2(-46.*skin)*saturate(1.9*b.a-.45)+exp2(-27.*abs(v-.46))*grit.a;
    let coals=smoothstep(.58,.84,grit.a+.22*b.r)*exp2(-1.86*v);
    var gold=vec3f(1.,.286,.028)*(hot+.94*vein+1.61*coals)+vec3f(1.,.72,.33)*exp2(-33.*v)*(1.+1.17*exp2(-age*4.));
    gold+=vec3f(.57,.055,.006)*exp2(-2.4*v);
    gold*=mix(vec3f(1.),vec3f(.85,.17,.055),smoothstep(.04,.86,life));
    let coverage=.66*smoothstep(0.,.6,taper)*exp2(-.83*v)*(1.-smoothstep(.48,.997,life));
    return vec4f(gold*energy*vec3f(.80,.81,1.),coverage)*stamp.y;
}
`

const gash = /* wgsl */ `
fn surfaceGash(st:vec3f,stamp:vec2f,clock:f32,grain:texture_2d<f32>,rep:sampler,dist:f32) -> vec4f {
    let params=vec4f(max(0.,clock-stamp.x)+1./60.,stamp.y,fract(stamp.x*9.23-stamp.y),clock);
    return incision(st,params,dist,grain,rep);
}
${incision}
`

export async function loadInlay(h: Host, grain: T.Texture, scar: T.Texture) {
  const src = await fetch('fx/qi/Inlay.bin')
  if (!src.ok) throw Error('Missing inlay receivers')
  const data = new Float32Array(await src.arrayBuffer())
  let at = 0
  function take(count: number) {
    at += count
    return data.subarray(at - count, at)
  }
  const steps = data[at++],
    pieces = data[at++]
  const times = take(steps)
  const contacts = Array.from({ length: pieces }, () => {
    const n = data[at++],
      ni = data[at++],
      frames = data[at++],
      stamps = data[at++]
    const local = take(n * 3),
      ix = take(ni),
      poses = take(13 * frames)
    const patches = Array.from({ length: stamps }, () => {
      const end = data[at++],
        weight = data[at++],
        touches = take(data[at++]),
        st = take(n * 3)
      return { end, weight, touches, st }
    })
    return { n, ni, local, ix, poses, patches }
  })
  const sites = Array.from({ length: data[at++] }, (_, i) => {
    const birth = data[at++],
      point = new T.Vector3().fromArray(take(3)),
      normal = new T.Vector3().fromArray(take(3))
    const size = data[at++]
    return { birth, point, normal, size, seed: (i + 1) * 0.1745 }
  })
  if (at !== data.length) throw Error('Invalid inlay layout')
  const clock = K.uniform(0)
  function batch(wrapped: boolean) {
    let verts = 0,
      indices = 0
    const groups = contacts
      .map(c => {
        const patches = c.patches.filter(p => p.weight < 0 === wrapped)
        verts += c.n * patches.length
        indices += c.ni * patches.length
        return { ...c, patches }
      })
      .filter(c => c.patches.length > 0)
    const geo = new T.BufferGeometry()
    const pos = new T.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(T.DynamicDrawUsage)
    const coords = new T.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(T.DynamicDrawUsage)
    const age = new T.BufferAttribute(new Float32Array(verts * 2), 2).setUsage(T.DynamicDrawUsage)
    const index = new T.BufferAttribute(
      verts > 65535 ? new Uint32Array(indices) : new Uint16Array(indices),
      1,
    ).setUsage(T.DynamicDrawUsage)
    geo.setAttribute('position', pos)
    geo.setAttribute('inlaySt', coords)
    geo.setAttribute('inlayBirth', age)
    geo.setIndex(index)
    const mat = layer(wrapped ? 'Qigong | folded cuts' : 'Qigong | incandescent incision')
    const map = K.texture(wrapped ? scar : grain)
    const params = [
      K.attribute('inlaySt', 'vec3'),
      K.attribute('inlayBirth', 'vec2'),
      clock,
      map,
      K.sampler(map),
    ]
    if (wrapped) {
      mat.fragmentNode = K.wgslFn<T.Node[]>(gash)(...params, K.positionWorld.distance(K.cameraPosition))
      mat.polygonOffset = true
      mat.polygonOffsetFactor = -1
      mat.polygonOffsetUnits = -1
    } else {
      mat.fragmentNode = K.wgslFn<T.Node[]>(inlay)(...params)
      mat.depthFunc = T.EqualDepth
    }
    const mesh = new T.Mesh(geo, mat)
    mesh.name = wrapped ? 'Solar | cleaved debris' : 'Solar | incandescent incisions'
    mesh.renderOrder = wrapped ? 2910 : 2898
    mesh.frustumCulled = false
    mesh.visible = false
    h.root.add(mesh)
    function upload(attr: T.BufferAttribute, n: number) {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, n * attr.itemSize)
      attr.needsUpdate = true
    }
    return {
      draw(t: number, frame: number) {
        let v = 0,
          i = 0
        for (const { n, ni, local, ix, poses, patches } of groups) {
          if (poses[0] > times[frame]) continue
          let m = 0
          while (m + 13 < poses.length && poses[m + 13] <= times[frame]) m += 13
          for (const { end, weight, touches, st } of patches) {
            if (t + 0.000001 < touches[0] || t >= end) continue
            let birth = touches[0]
            for (let j = 1; j < touches.length && touches[j] <= t + 0.000001; j++) birth = touches[j]
            if (t >= birth + 4.8) continue
            for (let j = 0; j < n; j++) {
              const x = local[3 * j],
                y = local[3 * j + 1],
                z = -local[3 * j + 2]
              pos.setXYZ(
                v + j,
                poses[m + 1] * x + poses[m + 4] * y + poses[m + 7] * z + poses[m + 10],
                poses[m + 2] * x + poses[m + 5] * y + poses[m + 8] * z + poses[m + 11],
                poses[m + 3] * x + poses[m + 6] * y + poses[m + 9] * z + poses[m + 12],
              )
            }
            coords.array.set(st, v * 3)
            for (let j = v; j < v + n; j++) age.setXY(j, birth, weight)
            for (let j = 0; j < ni; j += 3) {
              index.array[i++] = v + ix[j]
              index.array[i++] = v + ix[j + 2]
              index.array[i++] = v + ix[j + 1]
            }
            v += n
          }
        }
        mesh.visible = i > 0
        if (!i) return
        geo.setDrawRange(0, i)
        upload(index, i)
        upload(pos, v)
        upload(coords, v)
        upload(age, v)
      },
      dispose() {
        mesh.removeFromParent()
        geo.dispose()
        mat.dispose()
      },
    }
  }

  const film = batch(false),
    cuts = batch(true)
  let last = -1
  return {
    sites,
    draw(t: number) {
      clock.value = t
      let lo = 0,
        hi = steps - 1
      while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1
        if (times[mid] <= t) lo = mid
        else hi = mid
      }
      // Keep transform and heat clocks separate. Matrices snap exactly like
      // the arena's tracked pieces, while hot lines flicker between poses.
      const frame = t - times[lo] < times[hi] - t ? lo : hi
      const tick = Math.floor(t * 60 + 0.00006) * steps + frame
      if (tick === last) return
      last = tick
      const eventTime = Math.floor(t * 60 + 0.00006) / 60
      film.draw(eventTime, frame)
      cuts.draw(eventTime, frame)
    },
    dispose() {
      film.dispose()
      cuts.dispose()
    },
  }
}
