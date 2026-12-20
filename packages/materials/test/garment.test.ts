import assert from 'node:assert/strict'
import test from 'node:test'
import {
  Color,
  DoubleSide,
  MeshBasicMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  type Node,
} from 'three/webgpu'
import { GarmentMaterial, type GarmentLayer, type GarmentOptions } from '../src/garment.ts'

function layer(color: string, repeat: number) {
  const normalMap = new Texture()
  const roughnessMap = new Texture()
  const diffuseMap = new Texture()
  diffuseMap.colorSpace = SRGBColorSpace
  for (const map of [normalMap, roughnessMap, diffuseMap]) map.wrapS = map.wrapT = RepeatWrapping
  return { normalMap, roughnessMap, diffuseMap, repeat, color } satisfies GarmentLayer
}

function setup() {
  const source = new MeshStandardMaterial({
    map: new Texture(),
    normalMap: new Texture(),
    aoMap: new Texture(),
    aoMapIntensity: 0.7,
    metalnessMap: new Texture(),
    roughnessMap: new Texture(),
    alphaMap: new Texture(),
    emissiveMap: new Texture(),
    side: DoubleSide,
    alphaTest: 0.12,
    roughness: 0.78,
    color: 0x889977,
    metalness: 0.2,
    opacity: 0.92,
    vertexColors: true,
    userData: { tag: ['original'] },
  })
  source.normalScale.set(1.2, -0.82)
  source.map!.flipY = false
  source.map!.colorSpace = SRGBColorSpace
  const mask = new Texture()
  mask.flipY = false
  const options = { mask, upper: layer('#334466', 2), lower: layer('#BB7799', 2.5) } satisfies GarmentOptions
  return { source, options }
}

const roots = (m: GarmentMaterial) => [
  m.colorNode,
  m.normalNode,
  m.roughnessNode,
  m.clearcoatNode,
  m.clearcoatNormalNode,
  m.clearcoatRoughnessNode,
]

function uniforms(m: GarmentMaterial) {
  const result = new Map<Node, unknown>()
  for (const root of roots(m))
    root?.traverse(node => {
      if ('isUniformNode' in node && node.isUniformNode && 'value' in node) result.set(node, node.value)
    })
  return result
}

function textures(m: GarmentMaterial) {
  return new Set([...uniforms(m).values()].filter((value): value is Texture => value instanceof Texture))
}

const controls = (m: GarmentMaterial) => [
  m.upperColor,
  m.lowerColor,
  m.upperMix,
  m.lowerMix,
  m.wetness,
  m.detail,
]

test('standard maps and render properties survive with independent color, normal scale and user data', () => {
  const { source, options } = setup()
  const m = new GarmentMaterial(source, options)
  assert.ok(m instanceof MeshPhysicalNodeMaterial)
  for (const key of [
    'map',
    'normalMap',
    'aoMap',
    'roughnessMap',
    'metalnessMap',
    'alphaMap',
    'emissiveMap',
    'aoMapIntensity',
    'side',
    'alphaTest',
    'roughness',
    'metalness',
    'opacity',
    'vertexColors',
  ] as const)
    assert.equal(m[key], source[key])
  for (const key of ['color', 'normalScale', 'userData'] as const) {
    assert.deepEqual(m[key], source[key])
    assert.notEqual(m[key], source[key])
  }
  assert.deepEqual(controls(m), ['#334466', '#BB7799', 1, 1, 0, 1])
  m.normalScale.set(0, 0)
  m.userData.tag.push('garment')
  assert.deepEqual(source.normalScale.toArray(), [1.2, -0.82])
  assert.deepEqual(source.userData.tag, ['original'])
  m.dispose()
})

test('six controls write existing uniforms, convert sRGB once and leave the graph and version intact', () => {
  const { source, options } = setup()
  const m = new GarmentMaterial(source, { ...options, upperMix: 0, lowerMix: 0, wetness: 1, detail: 0 })
  assert.deepEqual(controls(m), ['#334466', '#BB7799', 0, 0, 1, 0])
  const initial = roots(m)
  const version = m.version
  const before = uniforms(m)
  m.upperColor = '#808080'
  m.lowerColor = '#Fc0367'
  m.upperMix = 0.215
  m.lowerMix = 0.662
  m.wetness = 0.541
  m.detail = 0.797
  const after = uniforms(m)
  for (const node of before.keys()) assert.ok(after.has(node))
  const values = [...after.values()]
  for (const numeric of [m.upperMix, m.lowerMix, m.wetness, m.detail]) assert.ok(values.includes(numeric))
  assert.ok(
    values.some(c => c instanceof Color && Math.abs(c.r - 0.21586) < 1e-5 && c.g === c.r && c.b === c.r),
  )
  assert.ok(values.some(c => c instanceof Color && c.getHex() === 0xfc0367))
  assert.equal(m.version, version)
  roots(m).forEach((root, i) => assert.equal(root, initial[i]))
  assert.equal(options.upper.color, '#334466')
  assert.equal(options.lower.color, '#BB7799')
  m.dispose()
})

test('invalid inputs and invalid live edits are rejected before changing state', () => {
  const { source, options } = setup()
  assert.throws(() => new GarmentMaterial(new MeshBasicMaterial() as never, options), /MeshStandardMaterial/)
  assert.throws(() => new GarmentMaterial(source, { ...options, mask: null as never }), /mask/)
  assert.throws(() => new GarmentMaterial(source, { ...options, lower: null as never }), /lower/)
  for (const key of ['normalMap', 'roughnessMap', 'diffuseMap'] as const) {
    const lower = { ...options.lower, [key]: {} }
    assert.throws(() => new GarmentMaterial(source, { ...options, lower }), new RegExp(key))
  }
  for (const repeat of [0, -1, Infinity, NaN]) {
    const upper = { ...options.upper, repeat }
    assert.throws(() => new GarmentMaterial(source, { ...options, upper }), /upper\.repeat/)
  }
  const m = new GarmentMaterial(source, options)
  const before = controls(m)
  for (const color of ['#fff', 'blue', '123456', '#abcdef80', '#xyz123', '', 0, null]) {
    assert.throws(() => {
      m.upperColor = color as never
    }, /upperColor/)
    assert.throws(() => {
      m.lowerColor = color as never
    }, /lowerColor/)
  }
  for (const key of ['upperMix', 'lowerMix', 'wetness', 'detail'] as const) {
    for (const value of [-0.01, 1.01, Infinity, NaN, null, '0']) {
      assert.throws(() => new GarmentMaterial(source, { ...options, [key]: value }), new RegExp(key))
      assert.throws(() => {
        m[key] = value as never
      }, new RegExp(key))
    }
  }
  assert.deepEqual(controls(m), before)
  m.dispose()
})

test('prepared swatches, atlas and mask are borrowed and never disposed with the material', () => {
  const { source, options } = setup()
  const m = new GarmentMaterial(source, options)
  const active = textures(m)
  const { mask, upper, lower } = options
  const external = [
    mask,
    source.map!,
    upper.diffuseMap,
    upper.normalMap,
    upper.roughnessMap,
    lower.diffuseMap,
    lower.normalMap,
    lower.roughnessMap,
  ]
  let disposals = 0
  for (const texture of external) {
    assert.ok(active.has(texture))
    texture.addEventListener('dispose', () => disposals++)
  }
  source.addEventListener('dispose', () => disposals++)
  m.dispose()
  assert.equal(disposals, 0)
})

test('sampler and color metadata get shared per-role views when needed, released exactly once', () => {
  const { source, options } = setup()
  const tile = new Texture()
  const mask = new Texture()
  mask.colorSpace = SRGBColorSpace
  const upper = { ...options.upper, normalMap: tile, roughnessMap: tile, diffuseMap: tile }
  const m = new GarmentMaterial(source, { mask, upper, lower: upper })
  const views = [...textures(m)].filter(t => t !== source.map)
  assert.equal(views.length, 3)
  const [coverage] = views.filter(t => t.source === mask.source)
  assert.equal(coverage.flipY, false)
  assert.equal(coverage.colorSpace, NoColorSpace)
  const tiled = views.filter(t => t.source === tile.source)
  assert.equal(tiled.length, 2)
  assert.ok(tiled.every(t => t.wrapS === RepeatWrapping && t.wrapT === RepeatWrapping))
  assert.deepEqual(tiled.map(t => t.colorSpace).sort(), [NoColorSpace, SRGBColorSpace].sort())
  assert.equal(mask.flipY, true)
  assert.equal(mask.colorSpace, SRGBColorSpace)
  assert.equal(tile.colorSpace, NoColorSpace)
  assert.notEqual(tile.wrapS, RepeatWrapping)
  let disposals = 0
  for (const view of views) view.addEventListener('dispose', () => disposals++)
  for (const t of [tile, mask]) t.addEventListener('dispose', () => assert.fail('disposed an input texture'))
  const clone = m.clone()
  for (const view of views) assert.ok(!textures(clone).has(view))
  clone.dispose()
  assert.equal(disposals, 0)
  m.dispose()
  m.dispose()
  assert.equal(disposals, 3)
})

test('clone and copy preserve controls, recreate independent uniforms and release replaced views', () => {
  const { source, options } = setup()
  const m = new GarmentMaterial(source, options)
  Object.assign(m, {
    upperColor: '#FFFFFF',
    lowerColor: '#123def',
    upperMix: 0.2,
    lowerMix: 0.3,
    wetness: 0.9,
    detail: 0.7,
  })
  const clone = m.clone()
  const oldTile = new Texture()
  const oldUpper = { ...options.upper, normalMap: oldTile }
  const target = new GarmentMaterial(new MeshStandardMaterial(), { ...options, upper: oldUpper })
  const oldView = [...textures(target)].find(t => t.source === oldTile.source)
  assert.ok(oldView)
  let releases = 0
  oldView.addEventListener('dispose', () => releases++)
  assert.equal(target.copy(target), target)
  assert.equal(releases, 0)
  assert.equal(target.copy(m), target)
  assert.equal(releases, 1)
  for (const other of [clone, target]) {
    assert.deepEqual(controls(other), controls(m))
    assert.equal(other.map, source.map)
    assert.notEqual(other.normalNode, m.normalNode)
    assert.notEqual(other.colorNode, m.colorNode)
    other.upperColor = '#000000'
    other.lowerMix = 1
    other.wetness = 0
    assert.deepEqual(controls(m), ['#FFFFFF', '#123def', 0.2, 0.3, 0.9, 0.7])
    other.dispose()
  }
  m.dispose()
})
