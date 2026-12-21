import * as T from 'three/webgpu'
import {
  cameraPosition,
  normalWorld,
  pass,
  positionWorld,
  sampler,
  screenUV,
  texture,
  uniform,
  vec4,
  wgslFn,
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { fxaa } from 'three/addons/tsl/display/FXAANode.js'
import { loadPack, type Cast } from './stage/live/assets.ts'
import { actor, loadHeroMask } from './stage/actor.ts'
import { timeUniforms } from './stage/materials.ts'
import { forge } from './stage/forge.ts'
import { defaultAim } from './arena.ts'
import { loadTrack } from './stage/track.ts'

// The distant floor and the backdrop converge on the same horizon luminance.
const backdrop = wgslFn<T.Node[]>(`
fn backdrop(dir:vec3f)->vec3f{
 let h=max(0.,normalize(dir).y);
 let band=exp(-h*6.);
 return mix(vec3f(.008,.011,.018),vec3f(.018,.024,.036),band);
}`)

const slate = wgslFn<T.Node[]>(`
fn slate(p:vec3f, eye:vec3f, uv:vec2f, src:texture_2d<f32>, samp:sampler, gain:f32, actor:vec3f, lamps:mat4x4f, rgb:mat4x4f)->vec3f{
 let d=distance(eye,p);
 let v=normalize(eye-p);
 let g=p.xz;
 let aa=max(.001,length(fwidth(g)));
 let fine=stone(g*16.4)*exp(-aa*4.);
 let medium=stone(g*3.5)*exp(-aa*1.25);
 let broad=stone(g*.39);
 let patches=stone(g*.129+vec2f(3.,-2.))+.54*broad+.18*medium;
 let gloss=smoothstep(-.33,.41,patches);
 let grain=fine*.089+medium*.047+broad*.032;
 let spot=exp(-dot(g,g)*.022);
 let bounce=exp(-dot(g,g)*.00168);
 let towards=1.-smoothstep(26.,89.,d);
 let near=vec3f(.019,.027,.042)+vec3f(.025,.041,.073)*bounce+vec3f(.022,.029,.035)*spot;
 let delta=actor.xz-g;
 let projected=delta+vec2f(1.1,-.18)*actor.y*.69;
 let shadowAxis=vec2f(projected.x*.57,projected.y+projected.x*.15);
 let shadow=1.-.36*exp(-dot(delta,delta)*.51)-.44*exp(-dot(shadowAxis,shadowAxis)*1.6);
 let strip=pow(saturate(dot(normalize(vec3f(-.71,.16,.69)),v)),14.);
 let pool=smoothstep(7.,34.,d)*(1.-smoothstep(38.,66.,d));
 let sheen=strip*(.34+.56*gloss+grain*2.5+pool*(.63+.7*patches))*vec3f(.039,.055,.091);
 let base=mix(vec3f(.018,.024,.036),(near*(1.+grain)+sheen)*shadow,towards);
 // A grazing view spreads reflected highlights predominantly along the vertical.
 let dim=vec2f(textureDimensions(src,0));
 let ripple=(medium*.79+fine*.85+broad*.31);
 let q=vec2f(1.-uv.x,uv.y)+vec2f((fine-.41*medium)*.003,ripple*.012)*(1.14-.53*gloss);
 let lod=clamp(log2(dim.y*.0025)+.73*(1.-gloss)+.44*smoothstep(7.,37.,d),.08,3.);
 let span=vec2f(0.,(.002+.008*(1.-v.y))*(1.55-1.2*gloss));
 let r0=textureSampleLevel(src,samp,q,lod).rgb;
 let r1=textureSampleLevel(src,samp,q+span*.47,lod+.42).rgb;
 let r2=textureSampleLevel(src,samp,q-span*.47,lod+.42).rgb;
 let r3=textureSampleLevel(src,samp,q+span*1.33,lod+1.1).rgb;
 let r4=textureSampleLevel(src,samp,q-span*1.33,lod+1.1).rgb;
 let wash=textureSampleLevel(src,samp,q,lod+4.35).rgb;
 let light=max(vec3f(0.),r0*.51+(r1+r2)*.17+(r3+r4)*.075+wash*.28);
 let peak=max(light.r,max(light.g,light.b));
 let rim=1.-smoothstep(.45,.5,max(abs(uv.x-.5),abs(uv.y-.5)));
 let response= (.13+.25*pow(1.-v.y,2.))*(.82+.42*gloss+grain*2.6)*towards*rim;
 // Local spill stays at the emitting joint or at the impact, even off screen.
 var irradiance=vec3f(0.);
 for(var i=0u;i<2u;i++){
  if(lamps[i].w<=0.){continue;}
  let toLamp=lamps[i].xyz-p;
  let sq=max(.2,dot(toLamp,toLamp));
  let reach=1.-saturate(sq*lamps[i].w);
  let cosine=max(0.,toLamp.y)*inverseSqrt(sq);
  irradiance+=rgb[i].xyz*(reach*reach*cosine/(4.+sq));
 }
 return base+.29*irradiance*shadow*(1.+grain)+light*(response*gain/(1.+peak*.28));
}
fn grainAt(g:vec2f)->f32{
 var p=fract(g.xyx*vec3f(.1031,.1030,.0973));
 p+=dot(p,p.yzx+33.33);
 return fract((p.x+p.y)*p.z)-.5;
}
fn stone(st:vec2f)->f32{
 let g=floor(st);
 let t=fract(st);
 let a=t*t*(3.-2.*t);
 return mix(mix(grainAt(g),grainAt(g+vec2f(1.,0.)),a.x),mix(grainAt(g+vec2f(0.,1.)),grainAt(g+vec2f(1.)),a.x),a.y);
}`)

const keyLight = wgslFn<T.Node[]>(`
fn keyLight(n:vec3f,v:vec3f)->vec3f{
 let normal=normalize(n);
 let edge=pow(1.-saturate(dot(normal,normalize(v))),2.);
 let key=saturate(dot(normal,normalize(vec3f(-.7,.85,.18))));
 let rim=saturate(dot(normal,normalize(vec3f(.85,.36,-.64))));
 return vec3f(.029,.032,.039)*key+edge*(vec3f(.44,.35,.28)*key+vec3f(.39,.52,.71)*rim+vec3f(.055,.061,.07));
}`)
const finish = wgslFn<T.Node[]>(`
fn neutralGrade(input:vec3f, uv:vec2f)->vec3f{
 let xy=uv-.5;
 let shade=1.-.89*dot(xy,xy);
 let x=max(input*shade,vec3f(0.));
 return (x*(2.78*x+.116))/(x*(2.92*x+.89)+.807);
}`)

function neutralStage(scene: T.Scene, state: ReturnType<typeof timeUniforms>) {
  const skyMat = new T.MeshBasicNodeMaterial({ side: T.BackSide, depthWrite: false })
  skyMat.colorNode = backdrop(positionWorld.sub(cameraPosition))
  const sky = new T.Mesh(new T.SphereGeometry(500, 32, 16), skyMat)
  sky.renderOrder = -1000
  const mirror = new T.RenderTarget(384, 216, {
    type: T.HalfFloatType,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  })
  const reflected = texture(mirror.texture)
  const gain = uniform(1)
  const shadow = uniform(new T.Vector3())
  const surface = new T.MeshBasicNodeMaterial()
  surface.colorNode = slate(
    positionWorld,
    cameraPosition,
    screenUV,
    reflected,
    sampler(reflected),
    gain,
    shadow,
    state.lamps,
    state.colors,
  )
  const ground = new T.Mesh(new T.PlaneGeometry(1600, 1600), surface)
  ground.geometry.rotateX(-Math.PI / 2)
  surface.name = 'ArenaFloor'
  ground.position.y = 0
  ground.name = 'Wet graphite'
  // The rig and effects alone appear in the planar pass.
  sky.layers.set(1)
  ground.layers.set(1)
  scene.add(ground, sky)
  const reverse = new T.PerspectiveCamera()
  reverse.matrixAutoUpdate = false
  reverse.coordinateSystem = T.WebGPUCoordinateSystem

  const flip = new T.Vector3(-1, 1, 1)
  function draw(renderer: T.WebGPURenderer, camera: T.PerspectiveCamera, body: T.Bone, enabled: boolean) {
    sky.position.copy(camera.position)
    shadow.value.setFromMatrixPosition(body.matrixWorld)
    gain.value = enabled ? 1 : 0
    if (!enabled) return
    reverse.matrix.makeScale(1, -1, 1)
    reverse.matrix.elements[13] = ground.position.y * 2
    reverse.matrix.multiply(camera.matrixWorld).scale(flip)
    reverse.matrixWorldNeedsUpdate = true
    reverse.aspect = camera.aspect
    reverse.near = camera.near
    reverse.far = camera.far
    reverse.fov = camera.fov
    reverse.updateProjectionMatrix()
    reverse.updateMatrixWorld(true)
    renderer.setRenderTarget(mirror)
    try {
      renderer.render(scene, reverse)
    } finally {
      renderer.setRenderTarget(null)
    }
  }
  function resize(w: number, h: number) {
    mirror.setSize(Math.ceil(w * 0.5), Math.ceil(h * 0.5))
  }
  return { draw, resize, dispose: () => mirror.dispose() }
}

// Tint the existing character and floor materials from the same two local emitters.
// Intensities are authored against the release and hit beats of the preview motion.
const lightColors: Record<string, number[]> = {
  s01: [0.16, 0.49, 1],
  s02: [0.55, 0.27, 1],
  s03: [0.22, 0.63, 1],
  s04: [1, 0.28, 0.067],
  s05: [0.65, 0.14, 1],
  s06: [1, 0.49, 0.105],
  s07: [1, 0.52, 0.14],
  s08: [1, 0.18, 0.077],
  s09: [1, 0.35, 0.081],
  s10: [0.12, 0.57, 1],
  s11: [1, 0.18, 0.035],
  s12: [0.075, 0.86, 1],
  s13: [0.23, 0.55, 1],
  s14: [0.65, 0.21, 1],
  s15: [0.14, 0.76, 1],
}
function studioLights(state: ReturnType<typeof timeUniforms>, key: string, release: number) {
  const smooth = T.MathUtils.smoothstep
  const pos = state.lamps.value.elements
  const color = state.colors.value.elements
  function lamp(i: number, p: T.Vector3, tint: number[], power: number, radius: number, above = 0) {
    if (!p || power <= 0.0001) return
    const j = i * 4
    pos[j] = p.x
    pos[j + 1] = p.y + above
    pos[j + 2] = p.z
    pos[j + 3] = 1 / (radius * radius)
    color[j] = tint[0] * power
    color[j + 1] = tint[1] * power
    color[j + 2] = tint[2] * power
    state.charge.value = 1
  }
  return (skill, t: number, off: boolean) => {
    state.charge.value = 0
    pos.fill(0)
    if (off) return
    const tint = lightColors[skill.id()]
    if (!tint) return
    const motion = skill.aim()
    const sample = motion.at(t)
    const m = sample.marks
    const charging = smooth(t, 0, release) * (1 - smooth(t, release, release + 0.3))
    switch (key) {
      case 'qi': {
        const strength = smooth(t, 0, release) * (1 - smooth(t, 4.3, 4.77))
        const anchor = m.anchor ?? m.solar ?? motion.at(4.3).marks.anchor
        lamp(0, anchor, tint, 0.94 * strength, 7)
        lamp(1, m.contact ?? motion.at(4.3).marks.contact, tint, 10 * smooth(t, 2.74, 2.92) * strength, 10)
        break
      }
      case 'blade':
        lamp(0, m.blade, tint, 1.05 * charging, 6)
        lamp(
          1,
          m.blade ?? motion.at(3.8).marks.blade,
          tint,
          18 * smooth(t, release, 3.42) * (1 - smooth(t, 5.88, 7.57)),
          14,
        )
        break
      case 'hole':
        lamp(0, m.holdPoint, tint, 0.75 * charging, 6)
        lamp(
          1,
          m.center ?? motion.at(3.25).marks.center,
          tint,
          46 * smooth(t, release, 1.7) * (1 - smooth(t, 4.55, 5.6)),
          18,
        )
        break
      case 'thunder': {
        const hit = smooth(t, 1.23, 1.51) * (1 - smooth(t, 2.34, 3.45))
        lamp(0, sample.bones.RightHand, tint, 1.1 * charging, 6, 0.18)
        lamp(1, m.point, tint, hit * (23 + 5 * Math.cos((t - 1.5) * 22)), 13, 3.8)
        break
      }
      case 'field':
        lamp(0, sample.bones.RightHand, tint, 0.7 * smooth(t, 0, 0.55) * (1 - smooth(t, 2.67, 4.17)), 6, 0.17)
        lamp(1, m.center, tint, 65 * smooth(t, 3.28, 4.1) * (1 - smooth(t, 4.1, 5.62)), 22, 5)
    }
  }
}

// The preview owns the environment. Effects only receive the normal scene and motion bindings.
export async function createStudio(canvas: HTMLCanvasElement, id: string, make, original = false) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const messages: string[] = []
  device.addEventListener('uncapturederror', e => messages.push(e.error.message))
  device.pushErrorScope('validation')
  const renderer = new T.WebGPURenderer({ device, canvas, antialias: false })
  renderer.info.autoReset = false
  try {
    const [cast, track, mask] = await Promise.all([
      loadPack<Cast>('live/', 'actors', false),
      loadTrack(id),
      loadHeroMask(),
      renderer.init(),
    ])
    if (!('isWebGPUBackend' in renderer.backend)) throw Error('Hardware WebGPU required')
    if (cast.meta.bones.join('/') !== track.meta.bones.join('/')) throw Error('Character poses do not match')
    cast.maps.T_Hero_Mask = mask
    const scene = new T.Scene()
    scene.background = new T.Color(0)
    const camera = new T.PerspectiveCamera(56, 16 / 9, 0.08, 2000)
    camera.coordinateSystem = T.WebGPUCoordinateSystem
    camera.layers.enable(1)
    camera.layers.enable(2)
    const state = timeUniforms()
    const stage = neutralStage(scene, state)
    const rig = actor(scene, cast, state)
    const armor = rig.body.material
    armor.colorNode = armor.colorNode.mul(1.35).add(keyLight(normalWorld, cameraPosition.sub(positionWorld)))
    rig.pose(0, false, 0, 0, new T.Vector3(), 0, 0)
    rig.pivot.quaternion.identity()
    const view = pass(scene, camera),
      image = view.getTextureNode()
    view.renderTarget.samples = 0
    const soft = bloom(image, 0.113, 0.145, 0.91)
    const aa = fxaa(image)
    const post = new T.RenderPipeline(renderer, vec4(finish(aa.rgb.add(soft.rgb), screenUV), 1))
    const root = new T.Group()
    root.name = 'ThreeRT / ' + id
    scene.add(root)
    const { duration, release } = track.meta
    const info = {
      id,
      root,
      camera,
      scene,
      renderer,
      release,
      duration,
      at: track.at,
      state,
      samples: track.samples,
      original,
    }
    const host = { ...info, base: defaultAim(info) }
    const weapon = id === 'sword' ? await forge(rig.pivot, state) : null
    const skill = await make(host)
    const light = studioLights(state, id, release)
    const bones = rig.body.skeleton.bones
    const hip = bones[cast.meta.bones.indexOf('Hips')]
    let width = 0,
      height = 0
    function resize(w: number, h: number) {
      w = Math.max(32, Math.round(w))
      h = Math.max(18, Math.round(h))
      if (width === w && height === h) return
      width = w
      height = h
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      stage.resize(w, h)
    }
    function draw({ t, off = false, aimCamera, noMirror = false, clock = t, settings = {} }) {
      const sample = track.sample(t, camera, bones)
      weapon?.draw(sample)
      rig.pivot.updateMatrixWorld(true)
      aimCamera(camera, sample)
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld(true)
      state.time.value = original ? (sample.marks.game?.x ?? t) : clock + 4.18
      if (original) {
        state.charge.value = 0
        state.target.value.copy(sample.aim)
        state.lightColor.value.set(1, 1, 1)
        state.lamps.value.elements.fill(0)
        state.colors.value.elements.fill(0)
      } else light(skill, t, off)
      root.userData.bloom = undefined
      if (!off) skill.draw({ ...sample, t, camera, source: false })
      else root.userData.off?.()
      soft.strength.value = (root.userData.bloom ?? 0.113) * (settings.haloGain ?? 1)
      const previous = root.visible
      root.visible = previous && !off
      const black = root.userData.black && !off
      const layers = camera.layers.mask
      if (black) camera.layers.set(6)
      else stage.draw(renderer, camera, hip, !noMirror)
      post.render()
      camera.layers.mask = layers
      root.visible = previous
    }
    function dispose() {
      weapon?.dispose()
      stage.dispose()
      const materials = new Set<T.Material>(),
        geos = new Set<T.BufferGeometry>()
      scene.traverse(n => {
        if (n instanceof T.Mesh) {
          geos.add(n.geometry)
          for (const mat of Array.isArray(n.material) ? n.material : [n.material]) materials.add(mat)
          if (n instanceof T.InstancedMesh) n.dispose()
        }
      })
      rig.body.skeleton.dispose()
      for (const mat of materials) mat.dispose()
      for (const geo of geos) geo.dispose()
      for (const map of Object.values(cast.maps)) map.dispose()
      soft.dispose()
      view.dispose()
      post.dispose()
      renderer.dispose()
    }
    return { draw, resize, dispose, renderer, device, host, rig, skill, messages }
  } catch (error) {
    renderer.dispose()
    device.destroy()
    throw error
  }
}
