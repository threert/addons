import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { float, normalWorldGeometry, positionWorld, uv, vec3, vec4 } from 'three/tsl'
import { MaterialTextures, type MaterialContext } from '@threert/materials'
import { blendStates, inspectMaterialProgram } from '@threert/materials/catalog'
import { createMaterialProgram } from '@threert/materials/programs'

const context: MaterialContext = {
  inputs: {},
  uv: uv(),
  normal: normalWorldGeometry,
  position: positionWorld,
  view: vec3(0, 0, 1),
  tint: vec4(1),
  depth: float(2),
  time: float(0),
}

// Walk both alpha paths. A texture's reference node owns the binding and
// is not a separate sample. A mask used by two paths has one node identity.
function fragmentReads(material: T.NodeMaterial) {
  const visited = new Set<T.Node>()
  function visit(node: T.Node | null) {
    if (!node || visited.has(node)) return
    visited.add(node)
    for (const child of node.getChildren()) {
      if (node instanceof T.TextureNode && child === node.referenceNode) continue
      visit(child)
    }
  }
  visit(material.colorNode)
  visit(material.maskNode)
  visit(material.maskShadowNode)
  return [...visited].filter(node => node instanceof T.TextureNode).length
}

test('preset read counts match the created material, including a shared alpha-to-coverage mask', () => {
  const surface = new T.DataTexture(new Uint8Array([170, 50, 20, 255]), 1, 1)
  surface.colorSpace = T.SRGBColorSpace
  const cut = new T.DataTexture(new Uint8Array([128, 0, 0, 255]), 1, 1)
  const table = new MaterialTextures({ surface, cut })
  const textures = { albedoMap: 'surface', maskMap: 'cut' }
  try {
    for (const type of [
      'RockMaterial@1',
      'LavaMaterial@1',
      'EnergyMaterial@1',
      'DissolveMaterial@1',
      'FabricMaterial@1',
    ]) {
      const source = { type, inputs: type === 'FabricMaterial@1' ? { preset: 'lace' } : {} }
      for (const options of [
        {},
        { textures: { maskMap: 'cut' } },
        { textures: { albedoMap: 'surface' } },
        { textures },
        { textures, render: { blend: blendStates.straight } },
      ]) {
        const spec = inspectMaterialProgram(source, options).spec
        const program = createMaterialProgram(source, options, table)
        const material = program.create(context)
        try {
          const reads = fragmentReads(material)
          assert.deepEqual(spec.requirements.sampling, {
            vertex: 0,
            fragment: reads,
            sceneColor: 0,
            sceneDepth: 0,
          })
          assert.deepEqual(spec, program.spec)
          assert(Object.isFrozen(spec.requirements.sampling))
          if (type === 'FabricMaterial@1' && options.textures === textures && !options.render) {
            assert.equal(spec.render.coverage, 'alpha-to-coverage')
            assert.equal(reads, 2)
            assert(material.maskNode && material.colorNode)
          }
        } finally {
          material.dispose()
        }
      }
    }
  } finally {
    table.dispose()
    surface.dispose()
    cut.dispose()
  }
})

test('lighting-dependent presets omit the total even with both optional maps', () => {
  for (const source of [
    { type: 'SkinMaterial@1', inputs: { scatterStrength: 0 } },
    { type: 'CrystalMaterial@1', inputs: { dispersionStrength: 0 } },
    { type: 'CrystalMaterial@1', inputs: { transmissionAmount: 0 } },
  ]) {
    for (const options of [{}, { textures: { albedoMap: 'paint', maskMap: 'holes' } }]) {
      const { spec } = inspectMaterialProgram(source, options)
      assert(!Object.hasOwn(spec.requirements, 'sampling'))
    }
  }
})
