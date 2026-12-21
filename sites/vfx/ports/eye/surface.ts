import * as T from 'three/webgpu'
import { attribute, cameraPosition, positionWorld, texture, uniform, uv, wgslFn } from 'three/tsl'
import type { Timeline } from './constants.ts'

const scored = /* wgsl */ `
fn vesperScore(st:vec2f,age:f32,distanceToEye:f32,origin:vec3f,noise:texture_2d<f32>,s:sampler) -> vec4f {
  let t=saturate(age/6.1);
  let q=2.*st-1.;
  let seed=fract(origin.x*.149-origin.z*.733);
  let domain=q*1.73+seed*vec2f(4.7,9.2);
  let n=textureSample(noise,s,fract(domain)).a;
  let grit=textureSample(noise,s,fract(domain*3.71+.37)).a;
  let rough=(n-.5)*.14+(grit-.5)*.061;
  let r=length(q);
  let phi=atan2(q.y,q.x+1e-6);
  let arm=1.-cos(5.*phi-7.1*r+rough*3.);
  let rim=1.-smoothstep(.74,.98,r+rough*.68);
  let heart=1.-smoothstep(.04,.28,r);
  let wall=1.-smoothstep(.01,.12,abs(r-.72+rough));
  let cover=max(.86*wall,max(heart,1.-smoothstep(.27,1.24,arm))*rim);
  let core=max(heart*.32,(1.-smoothstep(.002,.054,arm))*(.45+.46*n))*rim;
  let edge=max(wall*(.34+.62*grit),(1.-smoothstep(.03,.28,abs(arm-.54)))*rim*grit);
  let motion=.54+.46*sin(23.*r+age*12.+n*2.);
  let gate=smoothstep(0.,.16,age);
  let keep=(1.-smoothstep(.68,1.,t+.27*(.5-n)+.13*(.5-grit)))*(1.-smoothstep(.92,1.,t));
  let cool=1.-smoothstep(.14,.86,t+.23*(.5-grit));
  let visibility=gate*keep*saturate((1.-distanceToEye/320.)*4.);
  let opacity=saturate(cover*.86*(.82+.21*grit)+edge*.26);
  let pulse=exp2(-age*6.7);
  let energy=vec3f(1.,.075,.015);
  let glint=mix(energy,vec3f(1.,.95,.87),.26*pulse);
  var emission=glint*core*(.36+.58*motion+.43*pulse)*3.2 + energy*edge*(.39+.61*motion);
  emission+=energy*cover*.5*(.16+.36*pulse)*n;
  let bed=vec3f(.00093,.00093,.00124)*opacity+vec3f(.061,.044,.036)*edge*(1.-cool);
  return vec4f((bed+emission*cool)*visibility,opacity*visibility);
}
`

export function createScar(
  mat: T.MeshBasicNodeMaterial,
  map: T.Texture,
  centre: T.Node<'vec3'>,
  timing: Timeline,
) {
  const noise = texture(map)
  const age = uniform(0)
  mat.side = T.DoubleSide
  mat.forceSinglePass = true
  mat.polygonOffset = true
  mat.polygonOffsetFactor = mat.polygonOffsetUnits = -1
  mat.fragmentNode = wgslFn(scored)({
    st: uv(),
    age,
    distanceToEye: positionWorld.sub(cameraPosition).length(),
    origin: centre,
    noise,
    s: noise,
  })
  const mesh = new T.Mesh(
    new T.PlaneGeometry(10.6 * timing.art.scarRadius, 10.6 * timing.art.scarRadius),
    mat,
  )
  mesh.name = 'Vesper | scored floor'
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = 0.03
  mesh.renderOrder = 2
  mesh.layers.set(2)
  return {
    mesh,
    draw(t: number) {
      age.value = t - timing.land.t + timing.land.dt
      mesh.visible = t >= timing.land.t && age.value < 6.1
    },
  }
}

const splinter = /* wgsl */ `
fn splinter(st:vec2f, brightness:f32) -> vec4f {
  let p=st*2.-1.;
  let v=saturate(1.-abs(p.x)-abs(p.y))*(.36+step(p.y,0.)*.64);
  return vec4f(vec3f(1.,.12,.02)*brightness*v,0.);
}
`
function hash(k: number) {
  const n = (Math.imul(k, 747796405) + 2891336453) >>> 0
  return (Math.imul(n ^ (n >>> 16), 2246822519) & 65535) / 65536
}
export function createFronts(mat: T.MeshBasicNodeMaterial, timing: Timeline) {
  const geometry = new T.BufferGeometry()
  const quadCount = 28
  const positions = new T.BufferAttribute(new Float32Array(12 * quadCount), 3).setUsage(T.DynamicDrawUsage)
  const power = new T.BufferAttribute(new Float32Array(4 * quadCount), 1).setUsage(T.DynamicDrawUsage)
  const coords = new Float32Array(8 * quadCount)
  const index = new Uint16Array(6 * quadCount)
  for (let j = 0; j < quadCount; j++) {
    const k = j * 4
    index.set([k, k + 1, k + 2, k, k + 2, k + 3], j * 6)
    coords.set([0, 0, 1, 0, 1, 1, 0, 1], j * 8)
  }
  geometry.setAttribute('position', positions)
  geometry.setAttribute('uv', new T.BufferAttribute(coords, 2))
  geometry.setAttribute('frontPower', power)
  geometry.setIndex(new T.BufferAttribute(index, 1))
  geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 5, 0), 9)
  mat.forceSinglePass = true
  mat.side = T.DoubleSide
  mat.fragmentNode = wgslFn(splinter)({ st: uv(), brightness: attribute('frontPower', 'float') })
  const mesh = new T.Mesh(geometry, mat)
  mesh.name = 'Vesper | pressure fronts'
  mesh.renderOrder = 7
  mesh.layers.set(2)
  const view = new T.Vector3(),
    start = new T.Vector3(),
    delta = new T.Vector3(),
    across = new T.Vector3()
  return {
    mesh,
    draw(t: number, camera: T.Camera, origin: T.Vector3) {
      let count = 0
      view.subVectors(camera.position, origin)
      mesh.visible = view.lengthSq() > 0.68 * 0.68
      view.normalize()
      for (const hit of timing.hits) {
        const u = (t - hit.t) / 0.54
        if (u < 0 || u >= 1) continue
        const seed = ((hit.i + 1) * 17) % 971
        for (let j = 0; j < 14; j++) {
          const h = hash(seed + j * 37),
            g = hash(seed + j * 37 + 1)
          const spin = j * 2.4 + g * 0.71 + u * 5 * timing.art.windSpeed
          const x = Math.cos(spin),
            z = Math.sin(spin)
          const r = (0.46 + 0.52 * h) * 0.42 * 8 * timing.art.funnelRadius
          start.set(x * r, (g + u) * 5, -z * r)
          delta.set(-z - x, 0.5, z - x).multiplyScalar(0.3 + h)
          across.crossVectors(delta, view).normalize().multiplyScalar(0.084)
          const strength = (1.1 + g * 5.3) * (1 - u) * (1 - u)
          for (let k = 0; k < 4; k++) {
            const sign = k < 2 ? -1 : 1
            const along = k === 1 || k === 2 ? 1 : 0
            positions.setXYZ(
              count,
              start.x + along * delta.x + across.x * sign,
              start.y + along * delta.y + across.y * sign,
              start.z + along * delta.z + across.z * sign,
            )
            power.setX(count++, strength)
          }
        }
      }
      geometry.setDrawRange(0, count * 1.5)
      positions.needsUpdate = power.needsUpdate = count > 0
      mesh.visible &&= count > 0
    },
  }
}
