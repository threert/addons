import * as T from 'three/webgpu'
import { attribute, sampler, texture, uniform, uv, wgslFn } from 'three/tsl'
import {
  tileCount,
  unpackRibbons,
  type Frame,
  type GeometryData,
  type Span,
  type Take,
} from '../../stage/arena/format.ts'
type Assets = {
  take: Take
  data: ArrayBuffer
  geometry: (g: GeometryData) => T.BufferGeometry
  floats: (span: Span) => Float32Array
  maps: { particles: T.Texture }
}
import type { Uniforms } from '../../stage/materials.ts'

import { boltMaterial, glyph, scar, layer } from '../../stage/vfx/bolt-materials.ts'

const atlas = wgslFn<T.Node[]>(`
fn particleColor(q:vec2f, low:vec4f, high:vec4f, settings:vec4f,
  masks:vec3f, scroll:vec4f, clock:f32, image:texture_2d<f32>, rep:sampler) -> vec4f {
  let size = ${tileCount}.;
  // Tile IDs are integers at each vertex, but perspective interpolation
  // can yield e.g. 7.9999995. Wrap and row selection must see the same cell.
  let index = round(settings.z);
  let tile = vec2f(index%size,floor(index/size));
  let base = clamp(q,vec2f(.003),vec2f(.997));
  let coords = (tile+fract(base+scroll.xy*clock))/size;
  let v = select(pow(max(textureSampleLevel(image,rep,coords,0.).r,0.),settings.w),1.,index<0.);
  let t = smoothstep(settings.x,max(settings.x+.001,settings.y),v);
  var alpha = saturate(v*low.a);
  if(masks.x>=0.) {
    let maskTile = vec2f(round(masks.x)%size,floor(round(masks.x)/size));
    alpha *= textureSampleLevel(image,rep,(maskTile+base)/size,0.).r;
  }
  if(masks.y>=0.) {
    let dissolveTile = vec2f(round(masks.y)%size,floor(round(masks.y)/size));
    let d = textureSampleLevel(image,rep,(dissolveTile+fract(base+scroll.zw*clock))/size,0.).r;
    let cutoff = mix(-masks.z,1.+masks.z,1.-high.a);
    alpha *= smoothstep(cutoff-masks.z,cutoff+masks.z,d);
  } else { alpha *= high.a; }
  return vec4f(mix(low.rgb,high.rgb,t),alpha);
}`)

function dynamic(geo: T.BufferGeometry, name: string, n: number, dim: number) {
  const a = new T.BufferAttribute(new Float32Array(n * dim), dim)
  a.setUsage(T.DynamicDrawUsage)
  geo.setAttribute(name, a)
  return a.array as Float32Array
}
function indices(geo: T.BufferGeometry, n: number) {
  const a = new T.BufferAttribute(new Uint32Array(n), 1)
  a.setUsage(T.DynamicDrawUsage)
  geo.setIndex(a)
  return a.array as Uint32Array
}
function updateGeometry(geo: T.BufferGeometry, count: number) {
  for (const a of Object.values(geo.attributes)) a.needsUpdate = true
  geo.index!.needsUpdate = true
  geo.setDrawRange(0, count)
}

export function lightning(assets: Assets, state: Uniforms, params: Readonly<Record<string, number>>) {
  const guideScale = (params.indicatorRadius ?? 4.5) / 4.5
  const width = params.boltWidth ?? 1
  const branches = params.branchIntensity ?? 1
  const halo = params.coronaIntensity ?? 1
  const sparks = params.sparkIntensity ?? 1
  const dust = params.dustDensity ?? 1
  const cooling = (5.6 - 0.25) / ((params.scarLife ?? 5.6) - 0.25)
  const { take, data, geometry, floats } = assets
  const group = new T.Group()
  group.name = 'Thunder'
  const materials = new Set<T.Material>()
  const buffers = new Set<T.BufferGeometry>()
  const clock = uniform(0),
    gain = uniform(0),
    focus = uniform(0),
    age = uniform(0),
    alpha = uniform(1)
  function add(g: T.BufferGeometry, m: T.Material, order: number) {
    materials.add(m)
    const mesh = new T.Mesh(g, m)
    mesh.name = m.name
    mesh.renderOrder = order
    mesh.frustumCulled = false
    group.add(mesh)
    return mesh
  }
  const ribbons = new T.BufferGeometry()
  buffers.add(ribbons)
  const n = Math.max(...take.frames.map(f => f.bolt?.[1] ?? 0)) * 2
  const pos = dynamic(ribbons, 'position', n, 3),
    uvs = dynamic(ribbons, 'uv', n, 2)
  const strength = dynamic(ribbons, 'energy', n, 3),
    index = indices(ribbons, n * 3)
  const material = boltMaterial(clock, gain, state.lightColor)
  const bolts = add(ribbons, material, 10)
  const decals = take.decals.map(geometry)
  const guide = add(
    decals[0],
    layer('Indicator', glyph(uv(), state.time, focus, alpha, state.lightColor), true, 0x7799ff),
    1,
  )
  guide.userData.threeRTComposite = true
  guide.scale.set(guideScale, 1, guideScale)
  const char = layer(
    'Scar',
    scar(uv(), attribute('scarData', 'vec2'), age, state.time, state.lightColor),
    false,
    0xff6d20,
  )
  char.blending = T.CustomBlending
  char.blendSrc = T.OneFactor
  char.blendDst = T.OneMinusSrcAlphaFactor
  char.polygonOffset = true
  char.polygonOffsetFactor = -1
  char.polygonOffsetUnits = -1
  const print = add(decals[1], char, 5)
  print.userData.threeRTComposite = true

  // The recording includes the camera-facing, stretched and mesh particles, including
  // their rotation and color. Batch the atlas by depth and blend state.
  // Keep captured particle positions, atlas tiles and dissolve masks intact.
  // The style table is sparse in the exported take.
  const styles = take.styles.map(style => {
    if (!style) return style
    if (style.name.includes('Spark')) return { ...style, intensity: style.intensity * sparks }
    if (/_(Dust|Smoke)$/.test(style.name)) return { ...style, boost: style.boost * dust }
    return style
  })
  function batch(additive: boolean, depth: boolean) {
    const rows = take.frames.map(frame =>
      frame.sprites.filter(p => {
        const style = take.styles[p.material]
        return (style.blend === 1) === additive && (style.depth !== 8) === depth
      }),
    )
    const capacity = Math.max(...rows.map(row => row.reduce((sum, p) => sum + p.attributes[1] / 9, 0)))
    const count = Math.max(...rows.map(row => row.reduce((sum, p) => sum + p.index[1], 0)))
    const geo = new T.BufferGeometry()
    buffers.add(geo)
    const positions = dynamic(geo, 'position', capacity, 3)
    const uv0 = dynamic(geo, 'uv', capacity, 2)
    const hi = dynamic(geo, 'high', capacity, 4),
      lo = dynamic(geo, 'low', capacity, 4)
    const prop = dynamic(geo, 'parameters', capacity, 4)
    const channels = dynamic(geo, 'masks', capacity, 3),
      scroll = dynamic(geo, 'scroll', capacity, 4)
    const id = indices(geo, count)
    const map = texture(assets.maps.particles)
    const m = layer(
      'ParticleAtlas',
      atlas(
        uv(),
        attribute('low', 'vec4'),
        attribute('high', 'vec4'),
        attribute('parameters', 'vec4'),
        attribute('masks', 'vec3'),
        attribute('scroll', 'vec4'),
        state.time,
        map,
        sampler(map),
      ),
      additive,
      0xffbe8b,
    )
    m.depthTest = depth
    const mesh = add(geo, m, depth ? (additive ? 6 : 4) : 12)
    if (!(depth && additive)) mesh.userData.threeRTComposite = true
    return (frame: number, black: boolean) => {
      let vertex = 0,
        triangles = 0
      for (const p of rows[frame]) {
        const style = styles[p.material]
        if (black && !style.name.startsWith('Thunder_')) continue
        const a = floats(p.attributes),
          idx = new Uint16Array(data, ...p.index)
        for (let j = 0; j < idx.length; j++) id[triangles++] = vertex + idx[j]
        for (let i = 0; i < a.length; i += 9, vertex++) {
          const v = vertex * 4
          positions[vertex * 3] = a[i]
          positions[vertex * 3 + 1] = a[i + 1]
          positions[vertex * 3 + 2] = a[i + 2]
          uv0[vertex * 2] = a[i + 3]
          uv0[vertex * 2 + 1] = a[i + 4]
          for (let ch = 0; ch < 3; ch++) {
            hi[v + ch] = style.bright[ch] * style.intensity * a[i + 5 + ch]
            lo[v + ch] = style.dark[ch] * style.intensity * a[i + 5 + ch]
          }
          hi[v + 3] = a[i + 8] * style.alpha
          lo[v + 3] = style.boost
          channels[vertex * 3] = style.mask
          channels[vertex * 3 + 1] = style.dissolve
          channels[vertex * 3 + 2] = style.softness
          scroll[v] = style.scroll[0]
          scroll[v + 1] = style.scroll[1]
          scroll[v + 2] = style.drift[0]
          scroll[v + 3] = style.drift[1]
          prop[v] = style.low
          prop[v + 1] = style.high
          prop[v + 2] = style.tile
          prop[v + 3] = style.power
        }
      }
      mesh.visible = triangles > 0
      if (mesh.visible) updateGeometry(geo, triangles)
    }
  }
  const batches = [batch(false, true), batch(true, true), batch(true, false)]
  return {
    group,
    update(f: Frame, i: number) {
      guide.visible = f.indicator >= 0 && f.fade > 0 && !f.black
      if (guide.visible) {
        guide.geometry = decals[f.indicator]
        // World-space decal vertices need the recorded moving pivot.
        guide.position.set(f.point[0] * (1 - guideScale), 0, f.point[2] * (1 - guideScale))
      }
      print.visible = f.scar >= 0 && !f.black
      if (print.visible) print.geometry = decals[f.scar]
      focus.value = f.tight
      alpha.value = f.fade
      // Preserve the crack's initial propagation and white-hot flash.
      age.value = f.age <= 0.25 || cooling === 1 ? f.age : 0.25 + (f.age - 0.25) * cooling
      clock.value = f.clock
      gain.value = f.glow * halo
      bolts.visible = !!f.bolt
      if (f.bolt) {
        const count = unpackRibbons(data, f.bolt, pos, uvs, strength, index, T.DataUtils.fromHalfFloat)
        // Scale the paired edges about the captured centerline. Never
        // translate an endpoint or connect separate strips across a gap.
        if (width !== 1 || branches !== 1)
          for (let j = 0; j < f.bolt[1] * 6; j += 6) {
            if (width !== 1)
              for (let axis = 0; axis < 3; axis++) {
                const a = j + axis,
                  b = a + 3
                const delta = (pos[b] - pos[a]) * ((width - 1) * 0.5)
                pos[a] -= delta
                pos[b] += delta
              }
            if (strength[j + 1] > 0.5) {
              strength[j + 2] *= branches
              strength[j + 5] *= branches
            }
          }
        updateGeometry(ribbons, count)
      }
      for (const draw of batches) draw(i, f.black)
    },
    dispose() {
      group.removeFromParent()
      for (const geometry of buffers) geometry.dispose()
      for (const material of materials) material.dispose()
    },
  }
}
