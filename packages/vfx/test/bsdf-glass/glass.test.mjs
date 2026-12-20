import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as T from 'three/webgpu'
import { float, vec4 } from 'three/tsl'
import { link } from '@threert/authoring/link'
import { materialBsdfSchema } from '@threert/authoring'
import { materialProgramSchema } from '@threert/authoring'
import { createCrystalShield, sectorMap, tiers } from './shield.ts'
import { smoothInterface } from './energy.ts'
import { sceneRoutes } from '../../src/webgpu/passes/scene-routing.ts'
import { transparencyQueue } from '../../src/webgpu/passes/transparency-views.ts'
import { registerTransmission, transmissionSampler } from '../../src/webgpu/passes/transmission.ts'
import { surfaceContext } from '../../src/webgpu/output.ts'

const library = JSON.parse(readFileSync(new URL('Crystal.library.json', import.meta.url), 'utf8'))
const source = library.materials.Crystal.source

test('one linked guard, all lobe budgets preserve transmission and the same bindings', () => {
  const result = link(library, { materials: new Map(), meshes: new Set(['CrystalPlate']) })
  assert.deepEqual(result.document, library)
  assert.deepEqual(materialBsdfSchema.parse(source), source)
  const host = createCrystalShield(source)
  const scene = new T.Scene()
  const routing = sceneRoutes({}, () => {})
  scene.add(host.mesh)
  try {
    const baseline = host.programs[3].spec
    assert.equal(host.table.stats.references, 3)
    for (const n of tiers) {
      host.setMaxLobes(n)
      const { spec, lobeCount, merged } = host.programs[n]
      assert.equal(lobeCount, n)
      assert.equal(merged.length, 3 - n)
      assert.deepEqual(materialProgramSchema.parse(spec), spec)
      assert.deepEqual(spec.ports, baseline.ports)
      assert.deepEqual(spec.requirements.attributes, ['position', 'normal', 'uv'])
      assert.equal(spec.requirements.lighting, 'transmission')
      assert.equal(spec.render.resources[0].kind, 'opaque-backdrop')
      const m = host.mesh.material
      assert(m.useTransmission && m.useDispersion && m.transmissionNode.isNode)
      assert.equal(m, host.materials[n])
      for (const value of [1, 0, 0.52]) {
        host.controls.transmission.value = value
        for (const transparent of [true, false]) {
          m.transparent = transparent
          assert.equal(transparencyQueue(m), 'base')
          const frame = routing.prepare(scene)
          assert.equal(frame.stages.get(host.mesh).get(m), 'effects')
          assert.deepEqual([...frame.used], ['effects'])
        }
      }
      const remove = routing.route(host.mesh, 'opaque')
      assert.throws(() => routing.prepare(scene), /opaque snapshot/)
      remove()
    }
    assert.throws(() => host.setMaxLobes(0), RangeError)
  } finally {
    routing.dispose()
    host.dispose()
    host.dispose()
  }
  assert.equal(host.table.stats.references, 0)
  assert.equal(host.mesh.parent, null)
  assert.throws(() => host.setMaxLobes(1), /disposed/)
})

test('only a paired scene input opts into protected physical transmission', () => {
  const surface = surfaceContext(),
    program = createCrystalShield(source)
  const inputs = { sceneColor: () => vec4(1), sampleSceneDepth: () => float(3) }
  const spec = program.programs[1].spec
  try {
    assert.equal(surface.inputs(spec, {}).sceneColor, undefined)
    assert.equal(surface.inputs(spec, inputs).sceneColor, undefined)
    registerTransmission(inputs, new T.DepthTexture(1, 1, T.FloatType))
    const paired = surface.inputs(spec, { ...inputs })
    assert.equal(typeof paired.sceneColor, 'function')
    assert.equal(paired.sampleSceneDepth, undefined)
    assert.equal(paired.sceneDepth, undefined)
    assert.equal(transmissionSampler(), undefined)
    assert.throws(() => surface.inputs(spec, { ...inputs, sampleSceneDepth: () => float(0) }), {
      pointer: '/scenePipeline/inputs',
    })
    const explicit = surface.inputs(
      { ...spec, requirements: { ...spec.requirements, sceneColor: true } },
      inputs,
    )
    assert.equal(explicit.sceneColor().isNode, true)
    const lit = surface.inputs({ ...spec, requirements: { ...spec.requirements, lighting: 'lit' } }, inputs)
    assert.equal(lit.sceneColor, undefined)
  } finally {
    surface.dispose()
    program.dispose()
  }
})

test('independent material masks and normal-incidence reference are non-degenerate', () => {
  const pixels = sectorMap()
  let plain = 0,
    metal = 0,
    film = 0,
    both = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const b = pixels[i + 2],
      a = pixels[i + 3]
    if (a === 0 && b === 0) plain++
    if (a === 0 && b === 255) metal++
    if (a === 255 && b === 0) film++
    if (a === 255 && b === 255) both++
  }
  assert(Math.min(plain, metal, film, both) > 250)
  assert.equal(smoothInterface(0, 1.5), 0.96)
  assert(smoothInterface(1.1, 1.5) < smoothInterface(0.48, 1.5))
})
