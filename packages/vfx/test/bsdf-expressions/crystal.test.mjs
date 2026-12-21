import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as T from 'three/webgpu'
import { vec2 } from 'three/tsl'
import { link } from '@threert/authoring/link'
import { materialBsdfSchema } from '@threert/authoring'
import { materialProgramSchema } from '@threert/authoring'
import { inspectBsdfProgram, prepareBsdfEmission, prepareBsdfTransmission } from '@threert/materials/programs'
import { tiers } from '../bsdf-glass/shield.ts'
import { side } from '../bsdf-glass/studio.ts'
import { weatheredCrystal, enamel } from './crystal.ts'
import { expected } from './cpu-model.ts'

const library = JSON.parse(readFileSync(new URL('Wear.library.json', import.meta.url), 'utf8'))
const source = library.materials.Crystal.source

test('one expression graph links a mesh and sprite, preserving the full host contract at each tier', () => {
  const { document } = link(library, { materials: new Map(), meshes: new Set(['CrystalPlate']) })
  assert.deepEqual(document, library)
  assert.deepEqual(materialBsdfSchema.parse(source), source)
  const { shield, shards } = document.effects[0].layers
  assert.deepEqual(shield.settings.output.bindings, shards.settings.output.bindings)
  assert.equal(shield.settings.output.material, shards.settings.output.material)
  const host = weatheredCrystal(source)
  try {
    const full = host.programs[3]
    assert.equal(full.spec.ports.length, 14)
    assert.equal(full.instructions.length, Object.keys(source.nodes).length)
    assert.equal(full.spec.render.localTime, true)
    assert.deepEqual(host.table.stats, { resources: 6, references: 3, disposed: false })
    for (const tier of tiers) {
      const p = host.programs[tier]
      assert.equal(p.lobeCount, tier)
      assert.equal(p.merged.length, 3 - tier)
      assert.deepEqual(materialProgramSchema.parse(p.spec), p.spec)
      assert.deepEqual(p.spec.render, full.spec.render)
      assert.deepEqual(p.spec.ports, full.spec.ports)
      assert.deepEqual(p.spec.textures, full.spec.textures)
      assert.equal(p.spec.requirements.lighting, 'transmission')
      assert.equal(host.materials[tier].transmission, 1)
    }
  } finally {
    host.dispose()
    host.dispose()
  }
  assert.deepEqual(host.table.stats, { resources: 0, references: 0, disposed: true })
})

test('a missing node, cycle, vector mismatch or invalid texture role points to the exact field', () => {
  for (const [at, edit] of [
    ['/base/color', s => (s.base.color = { node: 'orm', channels: 'rgb' })],
    ['/base/metalness', s => (s.base.metalness = { node: 'albedo', channels: 'r' })],
    ['/nodes/wear/inputs/uv/node', s => (s.nodes.wear.inputs.uv = { node: 'core' })],
    ['/layers/0/coverage/node', s => (s.layers[0].coverage = { node: 'missing' })],
    ['/layers/1/emissive', s => (s.layers[1].emissive = { node: 'edge' })],
  ]) {
    const copy = structuredClone(source)
    edit(copy)
    assert.throws(
      () => inspectBsdfProgram(copy, { id: 'Crystal' }),
      e => e.path === at,
    )
  }
})

test('sRGB is explicit and an incompatible batch cannot leak a partial replacement', () => {
  const host = weatheredCrystal(source),
    next = enamel(true)
  const binding = host.table.acquire(source.textures)
  try {
    const uv = vec2(0.45, 0.55)
    const gauge = binding.sample('packed', uv)
    const pigment = binding.sample('pigment', uv)
    assert.equal(host.maps.Pigment.colorSpace, T.SRGBColorSpace)
    assert.equal(host.maps.Packed.colorSpace, T.NoColorSpace)
    assert.throws(
      () => host.table.setMany({ Packed: next.Packed, Pigment: next.Packed }),
      e => e.code === 'INVALID_TEXTURE_SPACE' && e.path === '/resources/Pigment/colorSpace',
    )
    assert.deepEqual(host.table.stats, { resources: 6, references: 4, disposed: false })
    assert.equal(gauge.value, host.maps.Packed)
    assert.equal(pigment.value, host.maps.Pigment)
    host.table.setMany(next)
    assert.equal(gauge.value, next.Packed)
    assert.equal(pigment.value, next.Pigment)
    assert.equal(host.table.stats.references, 4)
  } finally {
    binding.release()
    host.dispose()
    next.Pigment.dispose()
    next.Packed.dispose()
  }
})

function reader(host) {
  return (slot, uv) => {
    const map = host.maps[source.textures[slot].resource]
    const { width, height, data } = map.image
    const coord = (v, n) => Math.floor((v - Math.floor(v)) * n)
    const i = 4 * (coord(uv[1], height) * width + coord(uv[0], width))
    return Array.from(data.slice(i, i + 4), (byte, index) => {
      const raw = byte / 255
      if (index === 3 || map.colorSpace === T.NoColorSpace) return raw
      return raw <= 0.04045 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4
    })
  }
}

test('numeric point evaluator agrees with independent glass, emission and roughness equations', () => {
  const host = weatheredCrystal(source)
  const read = reader(host),
    axis = [0, 0, 1]
  const inputs = {
    bevel: 0,
    grain: 0,
    ripples: 0,
    dispersion: 0,
    ior: 1.5,
    thickness: 1,
    transmission: 1,
    attenuationColor: [0.5, 0.25, 0.875],
    attenuationDistance: 1,
    film: 1,
    metal: 1,
    glow: 1,
  }
  const near = (v, reference) => assert(Math.abs(v - reference) < 1e-6, `${v} vs ${reference}`)
  try {
    for (const time of [0.25, 1.25]) {
      const fields = expected(host.maps, time)
      assert(fields.hdr > 5000 && fields.peak > 1.5)
      for (const tier of tiers)
        for (let y = 11; y < side; y += 33)
          for (let x = 6; x < side; x += 27) {
            const i = 4 * (y * side + x),
              uv = [(x + 0.5) / side, 1 - (y + 0.5) / side]
            const p = host.programs[tier],
              sample = { inputs, uv, time }
            const emitted = prepareBsdfEmission(p, sample, read)(axis)
            const glass = prepareBsdfTransmission(
              p,
              { ...sample, inputs: { ...inputs, film: 0, metal: 0 } },
              read,
            )(axis)
            const [thickness, roughness] = read('packed', uv)
            for (const ray of glass.rays) {
              near(ray.lodFactor, roughness * 0.48)
              near(ray.length, thickness)
            }
            for (let c = 0; c < 3; c++) {
              near(emitted[c], fields.coat[i + c])
              near(glass.transmittance[c], fields.glass[i + c])
            }
          }
    }
  } finally {
    host.dispose()
  }
})
