import * as T from 'three/webgpu'
import {
  cameraProjectionMatrixInverse,
  positionLocal,
  screenUV,
  texture,
  uniform,
  vec4,
  wgslFn,
} from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import type { scanFilter } from './filter.ts'
import { clamp, rad, sat, V } from './motion.ts'

const warp = wgslFn(`
fn scShock(src:texture_2d<f32>,s:sampler,depthMap:texture_depth_2d,fields:texture_2d<f32>,
           uv:vec2f,inv:mat4x4f,info:vec4f,ring:vec4f,actor:vec4f)->vec4f {
    let aspect=vec2f(info.x,1.);
    let p=uv*aspect;
    let d0=textureLoad(depthMap,vec2i(uv*vec2f(textureDimensions(depthMap))),0);
    let depth=1./max(.000001,d0*inv[2][3]+inv[3][3]);
    var offset=vec2f(0.);
    for(var k=0;k<i32(info.y);k++) {
        let field=textureLoad(fields,vec2i(0,k),0);
        let v=(p-field.xy)/field.z;
        let rr=dot(v,v);
        if(rr>=1.) {continue;}
        let shape=textureLoad(fields,vec2i(1,k),0);
        let exposed=smoothstep(shape.x-.54,shape.x+.23,depth);
        let r=sqrt(max(.0000001,rr));
        let n=v/r;
        let t=shape.z;
        let swirl=sin(6.4*v.x+3.6*v.y+t*1.3)*cos(5.8*v.y-2.2*v.x+t*.87);
        let wave=r-shape.y+.082*swirl;
        let compression=exp2(-wave*wave*36.)-.72*exp2(-52.*(wave-.225)*(wave-.225));
        let heat=sin(17.*v.y+t*1.84+swirl*2.)*.38+.62*swirl;
        let gate=smoothstep(.083,shape.y*.71,r)*(1.-smoothstep(.78,1.,r));
        offset+=(n*(compression+.47*heat)+vec2f(n.y,-n.x)*(.57*heat))*gate*exposed*field.w;
    }
    var sampleUV=uv;
    if(ring.w>0.) {
        let d=p-ring.xy;
        let r=length(d)+.00001;
        let n=d/r;
        let x=(r-ring.z)/max(.0001,info.z);
        sampleUV-=n/aspect*(x*exp(-x*x)*2.33*ring.w);
        let ratio=r/max(.00001,ring.z);
        if(ring.w>.004 && ring.z>.02 && ratio<1.1 && ratio>.21) {
            let phase=17.*info.w;
            let curl=sin(n.x*12.+phase)*sin(n.y*16.-.72*phase);
            let edge=(ratio-.78+.057*curl)*6.;
            let fade=smoothstep(.004,.039,ring.w)*smoothstep(.026,.135,ring.z);
            offset+=(n*edge+vec2f(n.y,-n.x)*curl*.33)*exp2(-edge*edge)*fade*.0165;
        }
    }
    let border=min(uv,vec2f(1.)-uv)*aspect;
    var gain=smoothstep(.001,.036,min(border.x,border.y));
    if(actor.w>0.){
        let scale=vec2f(1.,.49)/max(.005,actor.z);
        let dist=(p-actor.xy)*scale;
        gain*=smoothstep(.61,1.26,min(length(dist),length(dist+offset*scale)));
    }
    sampleUV+=offset/aspect*(gain*inverseSqrt(1.+dot(offset,offset)*2150.));
    return vec4f(textureSampleLevel(src,s,saturate(sampleUV),0.).rgb,1.);
}
`)

interface Strike {
  time: number
  point: T.Vector3
  contact: T.Vector3
  kind: string
  front: number
}

export function refraction(h: Host, capture: ReturnType<typeof scanFilter>, hits: Strike[]) {
  const burstScale = h.params.burstScale ?? 1
  const data = new Float32Array(10 * 8)
  const fields = new T.DataTexture(data, 2, 10, T.RGBAFormat, T.FloatType)
  fields.magFilter = fields.minFilter = T.NearestFilter
  fields.generateMipmaps = false
  fields.name = 'Scan | AirWake'
  fields.needsUpdate = true
  const bounds = uniform(new T.Vector4())
  const info = uniform(new T.Vector4())
  const ring = uniform(new T.Vector4())
  const actor = uniform(new T.Vector4())
  const mat = new T.NodeMaterial()
  mat.name = 'Scan • compression fronts'
  mat.blending = T.NoBlending
  mat.transparent = true
  mat.fog = mat.depthWrite = mat.depthTest = false
  mat.vertexNode = vec4(positionLocal.xy.mul(bounds.zw).add(bounds.xy), 0, 1)
  mat.fragmentNode = warp(
    capture.src,
    capture.src,
    capture.depth,
    texture(fields),
    screenUV,
    cameraProjectionMatrixInverse,
    info,
    ring,
    actor,
  )
  const screen = new T.Mesh(new T.PlaneGeometry(2, 2), mat)
  screen.name = 'Scan | Air pressure'
  screen.frustumCulled = false
  screen.layers.set(2)
  screen.renderOrder = 280
  h.root.add(screen)
  const rel = new V(),
    centre = new V(),
    side = new V()
  const kills = hits.filter(e => e.kind === 'kill')
  const fronts = hits.filter(e => e.front)
  const first = hits[0]?.time ?? Infinity,
    end = (hits[hits.length - 1]?.time ?? 0) + 0.54
  return {
    draw(f: Frame) {
      const { t, camera, marks } = f
      screen.visible = false
      if (t < first - 0.000001 || t > end) return
      const aspect = camera.aspect,
        focal = 0.5 / Math.tan(camera.getEffectiveFOV() * 0.5 * rad)
      let count = 0,
        x0 = aspect,
        x1 = 0,
        y0 = 1,
        y1 = 0
      function encompass(x: number, y: number, r: number) {
        x0 = Math.min(x0, x - r)
        x1 = Math.max(x1, x + r)
        y0 = Math.min(y0, y - r)
        y1 = Math.max(y1, y + r)
      }
      function project(p: T.Vector3) {
        centre.copy(p).applyMatrix4(camera.matrixWorldInverse)
        const depth = -centre.z
        centre.set(aspect * 0.5 + (centre.x * focal) / depth, 0.5 - (centre.y * focal) / depth, depth)
        return depth
      }
      for (const e of fronts) {
        const age = t - e.time
        if (age < -0.000001 || age >= 0.54) continue
        const phase = sat((age * 1.16) / 0.54)
        const power = 7.4 * (1 - phase * phase)
        if (power < 0.08) continue
        const depth = project(e.contact)
        if (depth < 0.65) continue
        const world = (0.23 + phase * (2 - phase)) * 2.5 * 1.58 * burstScale
        const size = Math.min(0.38, (world * focal) / depth)
        const { x, y } = centre
        if (size < 0.004 || x < -size || x > aspect + size || y < -size || y > 1 + size) continue
        const strength = Math.min(0.024, (1.96 * power) / 1080, 0.29 * size) * sat((depth - 0.65) / 1.65)
        let slot = count * 8
        if (count < 10) count++
        else {
          slot = 0
          for (let j = 8; j < 80; j += 8) if (data[j + 3] < data[slot + 3]) slot = j
          if (strength <= data[slot + 3]) continue
        }
        data[slot] = x
        data[slot + 1] = y
        data[slot + 2] = size
        data[slot + 3] = strength
        data[slot + 4] = depth - world * 0.72
        data[slot + 5] = 0.48 + 0.18 * phase
        data[slot + 6] = age * 22 + e.front
        encompass(x, y, size)
      }

      // Recover the world event behind the recorded unscaled impulse.
      // Its radius is reprojected when the camera moves or turns.
      ring.value.set(0, 0, 0, 0)
      const impulse = marks.scRipple,
        strength = marks.scRipple4?.x ?? 0
      const view = marks.view,
        dir = marks.cameraForward,
        up = marks.cameraUp
      let width = 0.012
      if (impulse && strength > 0.00001 && view && dir && up) {
        const ratio = marks.scWarp?.x ?? aspect
        side.crossVectors(dir, up).normalize()
        let best = Infinity,
          origin: T.Vector3 | undefined,
          dist = 0
        for (const hit of kills) {
          if (hit.time > t + 0.01 || t - hit.time > 0.45) continue
          rel.subVectors(hit.point, view)
          const z = rel.dot(dir)
          if (z <= 0.3) continue
          const x = 0.5 + (rel.dot(side) * focal) / z / ratio,
            y = 0.5 - (rel.dot(up) * focal) / z
          const err = (x - impulse.x) ** 2 + (y - impulse.y) ** 2
          if (err < best) {
            best = err
            origin = hit.point
            dist = z
          }
        }
        if (origin && project(origin) > 0.3) {
          const k = (dist / centre.z) * burstScale,
            radius = impulse.z * k
          width = Math.max(0.012, (marks.scWarp?.y ?? 0.012) * k)
          ring.value.set(centre.x, centre.y, radius, strength)
          encompass(centre.x, centre.y, radius + width * 3)
        }
      }
      if (x0 >= x1 || y0 >= y1 || x0 >= aspect || y0 >= 1 || x1 <= 0 || y1 <= 0) return
      x0 = clamp(x0 / aspect, 0, 1)
      x1 = clamp(x1 / aspect, 0, 1)
      y0 = sat(y0)
      y1 = sat(y1)
      bounds.value.set(x0 + x1 - 1, 1 - y0 - y1, x1 - x0, y1 - y0)
      info.value.set(aspect, count, width, marks.game?.x ?? t)
      const depth = project(rel.copy(f.hero).addScaledVector(T.Object3D.DEFAULT_UP, 0.74))
      actor.value.set(
        centre.x,
        centre.y,
        Math.min(0.226, (0.57 * focal) / depth),
        count && depth > 0.25 ? depth : 0,
      )
      fields.needsUpdate = true
      screen.visible = true
    },
    dispose() {
      screen.removeFromParent()
      fields.dispose()
      mat.dispose()
      screen.geometry.dispose()
    },
  }
}
