import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  positionGeometry,
  positionWorld,
  sampler,
  texture,
  uniform,
  wgslFn,
} from 'three/tsl'
import { washShader } from './wash.ts'
import { crustShade, crustVertex } from './crust.ts'
import { scarShader } from './scar.ts'
import { petalShader } from './petal.ts'
import { flowShader } from './flow.ts'
import { glowShader } from './glow.ts'

const value = `
fn bloomValue(t: vec4f) -> f32 {
  return sqrt(max(t.r, max(t.g, t.b))) * t.a;
}
`
const hair = `
fn bloomTrace(d: f32, w: f32, width: f32) -> f32 {
  let px = max(width, .0001);
  return saturate((w + .57 * px - abs(d)) / px) * saturate(2. * w / px);
}
`
const noise = `
fn bloomHash(p: vec2f) -> f32 {
  var q = fract(p.xyx * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn bloomNoise(uv: vec2f) -> f32 {
  let p = floor(uv);
  var f = fract(uv);
  f = f * f * (3. - 2. * f);
  return mix(mix(bloomHash(p), bloomHash(p + vec2f(1., 0.)), f.x),
             mix(bloomHash(p + vec2f(0., 1.)), bloomHash(p + vec2f(1., 1.)), f.x), f.y);
}
`

const veil = `
fn bloomVeil(uv: vec4f, col: vec4f) -> vec4f {
  return vec4f(0., 0., 0., sqrt(saturate(1. - length(uv.xy))) * col.a);
}
`

const names = [
  'StreakTex',
  'VeinTex',
  'TipTex',
  'F1',
  'F2',
  'F3',
  'F4',
  'T0',
  'T1',
  'T2',
  'T3',
  'T4',
  'T5',
  'T6',
  'T7',
  'Scar',
  'Stone',
]

export async function textures() {
  const loader = new T.TextureLoader()
  const result: Record<string, T.Texture> = {}
  const loaded = await Promise.allSettled(
    names.map(async name => {
      const tex = await loader.loadAsync('fx/bloom/tex/' + name + (name === 'Stone' ? '.jpg' : '.png'))
      tex.name = 'Bloom ' + name
      tex.colorSpace = name === 'Scar' ? T.NoColorSpace : T.SRGBColorSpace
      const clamp = ['T1', 'T2', 'T6', 'F4'].includes(name)
      tex.wrapS = clamp ? T.ClampToEdgeWrapping : T.RepeatWrapping
      tex.wrapT = clamp || name === 'TipTex' ? T.ClampToEdgeWrapping : T.RepeatWrapping
      tex.generateMipmaps = name === 'Scar'
      tex.minFilter = name === 'Scar' ? T.LinearMipMapLinearFilter : T.LinearFilter
      if (name === 'Scar') tex.anisotropy = 4
      tex.magFilter = T.LinearFilter
      result[name] = tex
    }),
  )
  const failed = loaded.find(x => x.status === 'rejected')
  if (failed?.status === 'rejected') {
    for (const tex of Object.values(result)) tex.dispose()
    throw failed.reason
  }
  return result
}

function material(fragment: T.Node, depth = true) {
  const mat = new T.NodeMaterial()
  mat.fragmentNode = fragment
  mat.transparent = true
  mat.fog = false
  mat.depthTest = depth
  mat.depthWrite = false
  mat.side = T.DoubleSide
  mat.forceSinglePass = true
  mat.blending = T.CustomBlending
  mat.blendSrc = T.OneFactor
  mat.blendDst = T.OneMinusSrcAlphaFactor
  mat.blendSrcAlpha = T.ZeroFactor
  mat.blendDstAlpha = T.OneFactor
  return mat
}

export class Heart {
  readonly centre = uniform(new T.Vector4(0, 0, 0, 2))
  readonly power = uniform(new T.Vector2(1, 0))
  set(origin: T.Vector3, radius: number, energy: number, time: number) {
    this.centre.value.set(origin.x, origin.y, origin.z, radius)
    this.power.value.set(energy, time)
  }
}

export function materials(tex: Record<string, T.Texture>) {
  const uv = attribute('bData', 'vec4'),
    prm = attribute('bParams', 'vec4'),
    col = attribute('bColor', 'vec4')
  const common = { uv, prm, col }
  const petalFn = wgslFn<Record<string, T.Node>>(petalShader + value + hair)
  const flowFn = wgslFn<Record<string, T.Node>>(flowShader + value + noise + hair.replace('.0001', '.0003'))
  const glowFn = wgslFn<Record<string, T.Node>>(glowShader + value + noise)
  const veilFn = wgslFn<Record<string, T.Node>>(veil)
  function petals(heart: Heart) {
    return material(
      petalFn({
        ...common,
        worldPos: positionWorld,
        worldN: attribute('bNormal', 'vec3'),
        eye: cameraPosition,
        centre: heart.centre,
        powerTime: heart.power,
        streak: texture(tex.StreakTex),
        vein: texture(tex.VeinTex),
        tipTex: texture(tex.TipTex),
        rep: sampler(tex.StreakTex),
        lipSampler: sampler(tex.TipTex),
      }),
    )
  }
  const glow = glowFn({
    ...common,
    worldPos: positionWorld,
    t0: texture(tex.T0),
    t1: texture(tex.T1),
    t2: texture(tex.T2),
    t3: texture(tex.T3),
    t4: texture(tex.T4),
    t5: texture(tex.T5),
    t6: texture(tex.T6),
    t7: texture(tex.T7),
    rep: sampler(tex.T0),
    edgeSampler: sampler(tex.T1),
  })
  const flow = flowFn({
    ...common,
    f1: texture(tex.F1),
    f2: texture(tex.F2),
    f3: texture(tex.F3),
    f4: texture(tex.F4),
    rep: sampler(tex.F1),
    edgeSampler: sampler(tex.F4),
  })
  const scars = material(
    wgslFn<Record<string, T.Node>>(scarShader + crustShade)({
      data: uv,
      prm,
      col,
      atlas: texture(tex.Scar),
      stone: texture(tex.Stone),
      rep: sampler(tex.Scar),
    }),
  )
  scars.vertexNode = wgslFn<Record<string, T.Node>>(crustVertex)({
    p: positionGeometry,
    eye: cameraPosition,
    view: cameraViewMatrix,
    proj: cameraProjectionMatrix,
  })
  const wash = material(wgslFn<Record<string, T.Node>>(washShader)({ data: uv }))
  return {
    petals,
    wash,
    scars,
    veil: material(veilFn({ uv, col }), false),
    back: material(glow),
    glow: material(glow),
    flow: material(flow),
  }
}
