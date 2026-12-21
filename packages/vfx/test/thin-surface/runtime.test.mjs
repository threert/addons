import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DataTexture,
  DoubleSide,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PhysicalLightingModel,
  PlaneGeometry,
} from 'three/webgpu'
import { uniform, float, vec2, vec3, vec4 } from 'three/tsl'
import { COMPOSITION_FORMAT } from '@threert/materials/authoring'
import {
  createCompositionProgram,
  createCompositionMeshMaterial,
  createCompositionStack,
} from '@threert/materials/programs'
import { blend, maskTexture, LayeredMaterial } from '@threert/materials'

const source = (fields, layer = {}) => ({
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: { film: fields },
  layers: [{ id: 'sheet', surface: 'film', ...layer }],
})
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
const channels = { thinTransmission: 0.64, thinMask: 0.75, thinThickness: 0.33, thinColor: [0.8, 0.5, 0.3] }
function verify(m, active) {
  assert.equal(m.setupLightingModel().constructor === PhysicalLightingModel, !active)
  for (const name of ['thinTransmission', 'thinThickness', 'thinColor'])
    assert.equal(!!m[name + 'Node']?.isNode, active, name)
}

test('Static zeros, missing primaries and fully covered resets bypass the thin lighting path', () => {
  const cleared = source(channels)
  cleared.surfaces.reset = { thinMask: 0 }
  cleared.layers.push({ id: 'reset', surface: 'reset' })
  for (const s of [
    source({ thinColor: [1, 0, 1], thinThickness: 0.25 }),
    source({ ...channels, thinTransmission: 0 }),
    source({ ...channels, thinMask: 0 }),
    source(channels, { mask: 0 }),
    source(channels, { strength: 0 }),
    cleared,
  ]) {
    const m = createCompositionProgram(s).create(context())
    verify(m, false)
    assert(!m.useTransmission && !m.transparent)
    m.dispose()
  }
  const host = new MeshStandardMaterial()
  const stack = createCompositionStack(host, cleared, context())
  assert.equal(stack.select(), host)
  verify(stack.select('sheet', 'reset'), false)
  verify(stack.select('reset', 'sheet'), true)
  const clone = stack.select('sheet').clone()
  verify(clone, true)
  clone.copy(stack.select('reset'))
  verify(clone, false)
  clone.dispose()
  stack.dispose()
  host.dispose()
})

test('A live zero on a regular mesh remains bindable, and anisotropy and refraction can coexist', () => {
  const s = source({ ...channels, thinTransmission: { param: 'live' }, thinMask: { param: 'coverage' } })
  s.parameters = {
    live: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0 },
    coverage: { type: 'float', unit: 'ratio', min: 0, max: 1, default: 0 },
  }
  const live = uniform(0),
    coverage = uniform(0),
    geo = new PlaneGeometry()
  const p = createCompositionProgram(s, { render: { side: 'double' } })
  const m = createCompositionMeshMaterial(p, geo, { inputs: { live, coverage } })
  const other = createCompositionMeshMaterial(p, geo, {
    inputs: { live: uniform(0.9), coverage: uniform(0.2) },
  })
  assert.notEqual(m.thinTransmissionNode, other.thinTransmissionNode)
  for (const mat of [m, other]) {
    verify(mat, true)
    assert(!mat.useTransmission && !mat.transparent && mat.depthWrite)
    assert.equal(mat.side, DoubleSide)
  }
  const version = m.version
  live.value = 0.88
  coverage.value = 0.5
  assert.equal(m.version, version)
  assert.throws(() => createCompositionMeshMaterial(p, geo, { inputs: { live: vec3(1) } }), {
    path: '/inputs/live',
  })
  const both = createCompositionProgram(
    source({ ...channels, transmission: 0.42, thickness: 0.5, anisotropy: 0.3 }),
  ).create(context())
  verify(both, true)
  assert(both.useTransmission && both.useAnisotropy && both.thicknessNode?.isNode)
  for (const item of [m, other, both, geo]) item.dispose()
})

test('Native layers retain host maps, alpha, and shading features and borrow user resources', () => {
  const map = new DataTexture()
  let disposed = 0
  map.addEventListener('dispose', () => disposed++)
  const host = new MeshPhysicalMaterial({
    opacity: 0.8,
    transparent: true,
    depthWrite: false,
    map,
    ior: 1.46,
    clearcoat: 0.4,
    sheen: 0.25,
    anisotropy: 0.32,
    side: DoubleSide,
  })
  const source = new LayeredMaterial(host, b =>
    blend(b, {
      thinTransmission: 0.8,
      thinMask: maskTexture(map, 'a'),
      thinColor: '#ff7f48',
      thinThickness: uniform(0.5),
    }),
  )
  const clone = source.clone()
  const disabled = new LayeredMaterial(clone, b => blend(b, { thinTransmission: 0 }))
  for (const mat of [source, clone, disabled]) {
    verify(mat, mat !== disabled)
    assert.equal(mat.map, map)
    assert(mat.transparent && !mat.depthWrite && mat.useClearcoat && mat.useSheen && mat.useAnisotropy)
    assert.equal(mat.opacity, 0.8)
    assert.equal(mat.side, DoubleSide)
    assert.equal(mat.ior, 1.46)
    assert(!mat.useTransmission)
    mat.dispose()
  }
  assert.equal(disposed, 0)
  assert(!('thinTransmissionNode' in host))
  host.dispose()
  map.dispose()
  assert.equal(disposed, 1)
})

test('Native controls reject invalid literal ranges, non-finite inputs and known wrong node widths', () => {
  const host = new MeshStandardMaterial()
  for (const [field, value] of [
    ['thinTransmission', -0.01],
    ['thinTransmission', float(1.1)],
    ['thinMask', Infinity],
    ['thinMask', vec3(0.3)],
    ['thinThickness', -1],
    ['thinThickness', 1_000_001],
    ['thinThickness', float(NaN)],
    ['thinColor', vec3(0.3, 1.5, 0)],
    ['thinColor', uniform(0.5)],
  ]) {
    assert.throws(() => new LayeredMaterial(host, b => blend(b, { [field]: value })), new RegExp(field))
  }
  assert.throws(() => new LayeredMaterial(host, b => ({ ...b, thinMask: vec3(1) })), /thinMask/)
  host.dispose()
})
