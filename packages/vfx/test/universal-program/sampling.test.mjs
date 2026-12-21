import assert from 'node:assert/strict'
import test from 'node:test'
import { Texture } from 'three/webgpu'
import { float, normalWorldGeometry, positionWorld, texture, uv, vec3, vec4 } from 'three/tsl'
import { materialProgramSchema } from '@threert/authoring'
import { snapshotSpec } from '../../src/index.ts'
import { universalProgram } from '../../src/webgpu/materials/universal.ts'
import { universalSpec } from '../../src/webgpu/materials/spec.ts'
import { full, looks } from './fixtures.mjs'

function samples(root) {
  const seen = new Set()
  function visit(node) {
    if (!node || seen.has(node)) return
    seen.add(node)
    // An explicit mip wraps the original texture in a new sample node.
    for (const child of node.getChildren()) if (child !== node.referenceNode) visit(child)
  }
  visit(root)
  return [...seen].filter(n => n.isTextureNode)
}

test('universal inspection matches vertex, fragment and scene sample nodes for each feature set', () => {
  const map = new Texture()
  const depth = new Texture()
  const host = {
    inputs: {},
    uv: uv(),
    time: float(0),
    tint: vec4(1),
    normal: normalWorldGeometry,
    position: positionWorld,
    view: vec3(0, 0, 1),
    depth: float(1),
    sampleSceneDepth: q => texture(depth, q).r,
  }
  // Use a single resource across all five roles. The two distortion taps
  // feed main, mask and dissolve paths without being evaluated three times.
  const shared = structuredClone(full)
  shared.mask = { scale: [1, 1], offset: [0, 0], scroll: [0, 0] }
  shared.textures.mask = 'packed.png'
  for (const key of Object.keys(shared.textures)) shared.textures[key] = 'packed.png'
  shared.distort.strength = 0
  shared.vertex.amount = 0
  const spec = universalSpec(shared)
  assert.equal(spec.render.resources.length, 1)
  assert.deepEqual(spec.requirements.sampling, { vertex: 1, fragment: 5, sceneColor: 0, sceneDepth: 1 })
  try {
    for (const look of [...looks, full, shared]) {
      const images = new Map(Object.values(look.textures).map(id => [id, map]))
      const program = universalProgram(look, images)
      const material = program.create(host)
      try {
        const vertex = samples(program.vertex?.(host))
        const fragment = samples(material.fragmentNode)
        const spec = universalSpec(look)
        assert.deepEqual(program.spec, spec)
        assert(Object.isFrozen(spec.requirements.sampling))
        assert.deepEqual(spec.requirements.sampling, {
          vertex: vertex.length,
          fragment: fragment.filter(n => n.value === map).length,
          sceneColor: 0,
          sceneDepth: fragment.filter(n => n.value === depth).length,
        })
        assert(vertex.every(n => n.value === map && n.levelNode))
        assert.deepEqual(materialProgramSchema.parse(spec).requirements, snapshotSpec(spec).requirements)
      } finally {
        material.dispose()
      }
    }
  } finally {
    map.dispose()
    depth.dispose()
  }
})
