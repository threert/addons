import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DataTexture,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
} from 'three/webgpu'
import { float, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { COMPOSITION_FORMAT } from '@threert/materials/authoring'
import {
  createCompositionProgram,
  createCompositionMeshMaterial,
  createCompositionStack,
} from '@threert/materials/programs'
import { blend, LayeredMaterial, MaterialTextures } from '@threert/materials'

const source = (fields, layer = {}) => ({
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: { finish: fields },
  layers: [{ id: 'cover', surface: 'finish', ...layer }],
})
const fields = {
  transmission: 0.8,
  thickness: 0.37,
  attenuationDistance: 2.2,
  attenuationColor: [0.7, 0.4, 0.1],
  dispersion: 0.82,
  anisotropy: 0.66,
  anisotropyRotation: -1.2,
}
const context = (inputs = {}) => ({
  inputs,
  time: float(0),
  position: vec3(0),
  normal: vec3(0, 0, 1),
  view: vec3(0, 0, 1),
  uv: vec2(0),
  depth: float(3),
  tint: vec4(1),
})
const optics = [
  'transmission',
  'thickness',
  'attenuationColor',
  'attenuationDistance',
  'dispersion',
  'anisotropy',
]
const off = m => {
  for (const name of optics) assert.equal(m[name + 'Node'], null, name)
  assert(!m.useTransmission && !m.useDispersion && !m.useAnisotropy)
}
const on = m => {
  for (const name of optics) assert(m[name + 'Node']?.isNode, name)
  assert(m.useTransmission && m.useDispersion && m.useAnisotropy)
}

test('Secondary controls stay dormant independently of the primary features and explicit zero masks', () => {
  for (const s of [
    source({ ...fields, transmission: 0, anisotropy: 0 }, { mask: 0.5 }),
    source({ thickness: 0.65, dispersion: 0.7, attenuationColor: [0, 0.4, 0.9], anisotropyRotation: 0.6 }),
    source(fields, { mask: 0 }),
    source(fields, { strength: 0 }),
  ]) {
    const m = createCompositionProgram(s).create(context())
    off(m)
    m.dispose()
  }
  const single = createCompositionProgram(source({ transmission: 1, dispersion: 0, ior: 1.46 })).create(
    context(),
  )
  assert(single.useTransmission && single.iorNode?.isNode && !single.useDispersion && !single.transparent)
  assert.equal(single.thicknessNode, null)
  single.dispose()
  const s = source(fields, { strength: { param: 'power' } })
  s.parameters = { power: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0 } }
  const power = uniform(0),
    m = createCompositionProgram(s).create(context({ power }))
  on(m)
  const version = m.version
  power.value = 0.87
  assert.equal(m.version, version)
  m.dispose()
})

test('Order and masking can enable or clear the same native path, without reconfiguring the host', () => {
  const s = source(fields)
  s.surfaces.off = { transmission: 0, anisotropy: 0 }
  s.layers.push({ id: 'off', surface: 'off' })
  const p = createCompositionProgram(s)
  const inactive = p.create(context())
  off(inactive)
  assert.equal(p.spec.requirements.lighting, 'lit')
  inactive.dispose()
  const host = new MeshStandardMaterial({ opacity: 0.5, transparent: true, depthWrite: false })
  const stack = createCompositionStack(host, s, context())
  assert.equal(stack.select(), host)
  off(stack.select('cover', 'off'))
  const reversed = stack.select('off', 'cover')
  on(reversed)
  assert.equal(reversed.opacity, 0.5)
  assert(reversed.transparent && !reversed.depthWrite)
  const clone = reversed.clone()
  on(clone)
  clone.copy(stack.select('off'))
  off(clone)
  clone.dispose()
  stack.dispose()
  assert.equal(host.transmission, undefined)
  host.dispose()
})

test('Host maps, IOR and dispersion remain native until the corresponding channel is overlaid', () => {
  const packed = new DataTexture()
  const host = new MeshPhysicalMaterial({
    transmission: 0.5,
    thickness: 0.6,
    transmissionMap: packed,
    thicknessMap: packed,
    anisotropy: 0.7,
    anisotropyMap: packed,
    anisotropyRotation: 0.45,
    ior: 1.74,
    dispersion: 0.25,
  })
  const staticOff = new LayeredMaterial(host, b =>
    blend(b, { transmission: 1, anisotropy: 0.4, ior: 1.1 }, 0),
  )
  for (const key of [...optics, 'ior']) assert.equal(staticOff[key + 'Node'], null)
  const partial = new LayeredMaterial(host, b =>
    blend(b, { thickness: 0.2, anisotropyRotation: 0.7, dispersion: 0 }, 0.4),
  )
  assert(partial.thicknessNode?.isNode && partial.anisotropyNode?.isNode && partial.dispersionNode?.isNode)
  assert.equal(partial.iorNode, null)
  assert.equal(partial.transmissionNode, null)
  for (const field of ['transmissionMap', 'thicknessMap', 'anisotropyMap'])
    assert.equal(partial[field], packed)
  assert.equal(partial.ior, 1.74)
  assert.equal(partial.attenuationDistance, Infinity)
  const over = new LayeredMaterial(partial, b =>
    blend(b, { attenuationColor: '#0088cc', attenuationDistance: 0.8 }, uniform(0)),
  )
  assert(over.attenuationDistanceNode?.isNode && over.attenuationColorNode?.isNode)
  assert.equal(host.attenuationDistance, Infinity)
  for (const m of [host, staticOff, partial, over]) m.dispose()
  packed.dispose()
})

test('Reject incompatible inputs before drawing and keep caller-owned resources on failure', () => {
  const plain = new MeshStandardMaterial()
  for (const options of [
    { ior: 0.4 },
    { thickness: -1 },
    { dispersion: 2 },
    { anisotropy: 1.1 },
    { attenuationDistance: Infinity },
    { anisotropyRotation: NaN },
    { ior: 1.2, dielectricF0: 0.08 },
    { transmission: 1, dielectricF0: 0.08 },
  ]) {
    assert.throws(() => new LayeredMaterial(plain, b => blend(b, options)))
  }
  const badMap = new DataTexture()
  badMap.colorSpace = SRGBColorSpace
  const bad = new MeshPhysicalMaterial({ transmission: 0.7, transmissionMap: badMap })
  assert.throws(() => new LayeredMaterial(bad, b => blend(b, { transmission: 1 }, 0.5)), /transmissionMap/)
  const table = new MaterialTextures({ Raw: badMap })
  const s = source({ transmission: { node: 'raw', channels: 'r' } })
  s.nodes = { raw: { sample: 'packed', uv: { input: 'uv' } } }
  s.textures = { packed: { resource: 'Raw', type: 'texture2d', stage: 'fragment', colorSpace: 'none' } }
  assert.throws(() => createCompositionProgram(s, {}, table), { path: '/textures/packed/colorSpace' })
  assert.equal(table.stats.references, 0)
  const geo = new PlaneGeometry().deleteAttribute('uv')
  const brush = createCompositionProgram(source({ anisotropy: 1 }))
  assert.throws(() => createCompositionMeshMaterial(brush, geo), { path: '/geometry/attributes/uv' })
  geo.dispose()
  table.dispose()
  bad.dispose()
  badMap.dispose()
  plain.dispose()
})
