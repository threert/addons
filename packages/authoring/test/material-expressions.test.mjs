import { project } from './projection.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import Ajv2020 from 'ajv/dist/2020.js'
import {
  librarySchema,
  materialBsdfSchema,
  materialCompositionSchema,
  materialProgramSchema,
} from '@threert/authoring'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const wear = () => read('../../vfx/test/bsdf-expressions/Wear.library.json')
const host = () => ({ materials: new Map(), meshes: new Set(['CrystalPlate']) })

// Port the same operations to local, imported and transitively imported
// functions. The shader still computes the original crystal.
function imported() {
  const doc = wear(),
    source = doc.materials.Crystal.source
  const format = 'threert.material-asset/1'
  doc.materialAssets = {
    Radiance: {
      format,
      kind: 'function',
      inputs: { tint: 'vec3', energy: 'float' },
      nodes: { scaled: { op: 'multiply', a: { arg: 'tint' }, b: { arg: 'energy' } } },
      output: { node: 'scaled' },
    },
    PitMask: {
      format,
      kind: 'mask',
      inputs: { noise: 'float' },
      imports: { edge: { asset: 'Edge', kind: 'function' } },
      nodes: { pit: { call: 'edge', inputs: { noise: { arg: 'noise' } } } },
      output: { node: 'pit' },
    },
    Edge: {
      format,
      kind: 'function',
      inputs: { noise: 'float' },
      nodes: { cut: { op: 'smoothstep', a: 0.28, b: 0.75, c: { arg: 'noise' } } },
      output: { node: 'cut' },
    },
  }
  source.imports = {
    glow: { asset: 'Radiance', kind: 'function' },
    etched: { asset: 'PitMask', kind: 'mask' },
  }
  source.functions = {
    metallic: {
      inputs: { pit: 'float' },
      nodes: { solid: { op: 'oneMinus', a: { arg: 'pit' } } },
      output: { node: 'solid' },
    },
  }
  Object.assign(source.nodes, {
    core: { call: 'glow', inputs: { tint: { node: 'aqua' }, energy: { node: 'energy' } } },
    pit: { call: 'etched', inputs: { noise: { node: 'wear' } } },
    solid: { call: 'metallic', inputs: { pit: { node: 'pit' } } },
  })
  return doc
}

function addAttributeGraph(doc) {
  const {
    textures,
    parameters,
    nodes,
    functions,
    imports,
    base,
    layers: [engraving, film],
  } = doc.materials.Crystal.source
  const { pigment, packed } = textures
  const { bevel, grain, ripples, ...ports } = parameters
  const { normalMap, ...substrate } = base
  const { rotation, normalMap: detail, tangentMap, ...metal } = engraving.surface
  doc.materials.Attributes = {
    source: {
      format: 'threert.material-composition/1',
      model: 'physical',
      parameters: ports,
      textures: { pigment, packed },
      nodes,
      functions,
      imports,
      surfaces: {
        crystal: substrate,
        inlay: { ...metal, anisotropyRotation: rotation },
        film: { clearcoat: 1, clearcoatRoughness: film.roughness, emissive: film.emissive },
      },
      layers: [
        { id: 'base', surface: 'crystal' },
        { id: 'engraving', surface: 'inlay', mask: engraving.coverage },
        { id: 'protectiveFilm', surface: 'film', mask: film.coverage },
      ],
    },
  }
}

const compiler = new Ajv2020({ strict: true })
const validate = compiler.compile(project(materialBsdfSchema))
const validateLibrary = compiler.compile(project(librarySchema))
const dependencies = ['Edge', 'PitMask', 'Radiance']

test('crystal shader, six textures and mesh/sprite bindings survive every lobe budget', () => {
  for (const doc of [wear(), imported()]) {
    const source = doc.materials.Crystal.source,
      snapshot = structuredClone(doc)
    assert(validate(source), JSON.stringify(validate.errors?.slice(-3)))
    assert(validateLibrary(doc), JSON.stringify(validateLibrary.errors?.slice(-3)))
    assert.deepEqual(materialBsdfSchema.parse(source), source)
    assert.deepEqual(librarySchema.parse(doc), doc)
    const linked = link(doc, host())
    const { spec, instructions } = linked.plans.get('Crystal')
    assert.deepEqual(materialProgramSchema.parse(spec), spec)
    assert.deepEqual(
      instructions
        .filter(i => i.sample)
        .map(i => i.sample)
        .sort(),
      ['packed', 'pigment'],
    )
    assert.equal(spec.render.localTime, true)
    assert.equal(Object.keys(spec.textures).length, 6)
    assert.equal(spec.ports.length, 14)
    const effect = doc.effects[0]
    for (const layer of Object.values(effect.layers)) {
      const { bindings, shape } = layer.settings.output
      const schema = bindingSchemaFor(doc, { bindings: 'Crystal', effect: effect.id, output: shape.kind })
      assert.deepEqual(schema.parse(bindings), bindings)
      assert(!schema.safeParse({ ...bindings, thickness: { param: 'roughness' } }).success)
    }
    const variants = new Set()
    for (const lobes of [3, 2, 1]) {
      const out = report(linked, { device: { materialBudget: { each: { lobes } } } })
      const material = out.materials.Crystal
      assert.deepEqual(material.ports, spec.ports)
      assert.deepEqual(material.textures, source.textures)
      assert.deepEqual(material.dependencies, source.imports ? dependencies : undefined)
      assert.equal(material.requirements.lighting, 'transmission')
      assert.equal(material.render.resources[0].kind, 'opaque-backdrop')
      assert.equal(material.scattering.lobes, lobes)
      assert.equal(material.scattering.merged.length, 3 - lobes)
      const bindings = out.effects[effect.id].bindings
      assert.equal(bindings.length, 14)
      for (const key of Object.keys(effect.params)) {
        assert.equal(bindings.filter(b => b.input === key && b.stage === 'fragment').length, 2)
      }
      variants.add(material.variant)
    }
    assert.equal(variants.size, 3)
    assert.equal(linked.plans.get('Crystal').lobeCount, 3)
    assert.deepEqual(doc, snapshot)
  }
})

test('both material models consume the same function, nested mask, samples and procedural operations', () => {
  const doc = imported()
  addAttributeGraph(doc)
  const attr = doc.materials.Attributes.source
  assert.deepEqual(materialCompositionSchema.parse(attr), attr)
  assert(validateLibrary(doc), JSON.stringify(validateLibrary.errors?.slice(-2)))
  const { plans } = link(doc, host())
  const a = plans.get('Attributes'),
    b = plans.get('Crystal')
  for (const key of ['nodes', 'functions', 'imports']) assert.deepEqual(a.source[key], b.source[key])
  assert.deepEqual(a.dependencies, dependencies)
  assert.deepEqual(b.dependencies, dependencies)
  const operations = p => p.instructions.map(i => i.sample ?? i.fn ?? i.op).sort()
  assert.deepEqual(operations(a), operations(b))
  for (const key of a.spec.ports) assert.deepEqual(a.spec.parameters[key], b.spec.parameters[key])
  // Mask assets clamp their output. Make that clamp explicit in the inline form.
  const inline = wear(),
    nodes = inline.materials.Crystal.source.nodes
  nodes.rawPit = nodes.pit
  nodes.pit = { op: 'saturate', a: { node: 'rawPit' } }
  const direct = link(inline, host()).plans.get('Crystal')
  assert.deepEqual(b.instructions, direct.instructions)
  assert.equal(b.spec.variant, direct.spec.variant)
})

test('channel selection, HDR emission, mip selection and every optical field accept the shared grammar', () => {
  const doc = wear(),
    s = doc.materials.Crystal.source
  s.parameters.tile = { type: 'vec4', unit: 'uv', min: -4, max: 4, default: [1.3, 2.1, -0.25, 0] }
  s.parameters.absorb = { type: 'vec3', unit: '1/mm', min: 0, max: 2, default: [0.4, 0.2, 0.07] }
  s.textures.pigment.stage = 'both'
  s.textures.pigment.colorSpace = 'linear-srgb'
  s.nodes.uv = {
    fn: 'tileUV',
    inputs: { uv: { input: 'uv' } },
    parameters: {
      scale: { param: 'tile', channels: 'xy' },
      offset: { param: 'tile', channels: 'zw' },
    },
  }
  s.nodes.albedo.uv = { node: 'uv' }
  s.nodes.albedo.level = 1.25
  s.nodes.film = { op: 'multiply', a: { node: 'albedo', channels: 'a' }, b: { param: 'film' } }
  s.nodes.normal = { op: 'multiply', a: { node: 'orm', channels: 'a' }, b: { param: 'bevel' } }
  s.nodes.hue = { op: 'multiply', a: [65504, 3, 4], b: { node: 'energy' } }
  s.base.normalMap.scale = { node: 'normal' }
  s.layers[0].surface.anisotropy = { node: 'albedo', channels: 'a' }
  Object.assign(s.layers[1], {
    coverage: { node: 'film' },
    ior: { param: 'ior' },
    roughness: { node: 'orm', channels: 'g' },
    absorptionPerMm: { param: 'absorb', channels: 'zyx' },
    thicknessMm: { node: 'orm', channels: 'r' },
  })
  s.nodes.chill = { op: 'multiply', a: { node: 'hue' }, b: { input: 'view', channels: 'z' } }
  assert(validate(s), JSON.stringify(validate.errors?.slice(-3)))
  assert.deepEqual(materialBsdfSchema.parse(s), s)
  const spec = link(doc, host()).plans.get('Crystal').spec
  assert.equal(spec.textures.pigment.stage, 'both')
  assert.equal(spec.parameters.absorb.unit, '1/mm')
  assert.equal(spec.parameters.tile.type, 'vec4')
  const literal = {
    format: s.format,
    layers: [],
    base: { color: [1, 1, 1], metalness: 0, roughness: 0.5, emissive: [65504, 2, 0] },
  }
  assert(validate(literal))
  assert.deepEqual(materialBsdfSchema.parse(literal), literal)
})

test('exported JSON Schema constrains standalone files even before imported functions arrive', () => {
  for (const change of [
    s => (s.imports.glow.kind = 'layer'),
    s => (s.base.roughness.channels = 'rgb'),
    s => (s.base.roughness = { input: 'uv' }),
    s => (s.base.roughness = { input: 'time', channels: 'x' }),
    s => (s.base.emissive = { input: 'time' }),
    s => (s.base.emissive = { input: 'uv', channels: 'xyz' }),
    s => (s.base.emissive = { input: 'view', channels: 'yzw' }),
    s => (s.base.color.channels = 'r'),
    s => (s.base.color.channels = 'xyzq'),
    s => (s.base.emissive = [65505, 0, 1]),
    s => (s.layers[0].surface.emissive = [1, -1, 2]),
    s => (s.layers[1].emissive = [1, 2, 3, 4]),
    s => (s.layers[0].surface.transmission = { node: 'solid' }),
    s => (s.layers[1].attenuationDistance = 2),
    s => (s.layers[1].coverage = { stream: 'coverage' }),
    s => (s.layers[0].coverage = { varying: 'edge' }),
    s => (s.layers[0].mask = { node: 'pit' }),
    s => (s.base.normal = { node: 'aqua' }),
    s => (s.base.tangent = { node: 'aqua' }),
    s => (s.base.ior = 3),
    s => (s.nodes.orm = { scene: 'color', uv: { input: 'screenUV' } }),
    s => (s.nodes.orm.uv = { input: 'sceneDepth' }),
    s => (s.nodes.orm.level = -0.1),
    s => (s.nodes.wear.parameters.unknown = 1),
    s => (s.nodes.energy.b = { node: 'pit', param: 'glow' }),
    s => (s.functions.metallic.nodes.solid = { sample: 'packed', uv: [0, 0] }),
    s => (s.functions.metallic.nodes.solid.a = { param: 'metal' }),
    s => (s.textures.pigment.stage = 'vertex'),
    s => (s.textures.pigment.colorSpace = 'rgb'),
    s => (s.parameters.metal.unit = 'pixels'),
    s => {
      for (let i = 0; i < 129; i++) s.nodes['n' + i] = { op: 'saturate', a: 0.4 }
    },
  ]) {
    const s = imported().materials.Crystal.source
    change(s)
    assert(!validate(s), String(change))
    assert(!materialBsdfSchema.safeParse(s).success, String(change))
  }
})

test('unit, color space, graph and dead-layer errors identify the offending field', () => {
  for (const [change, path] of [
    [s => (s.base.roughness = { node: 'albedo', channels: 'r' }), 'base/roughness'],
    [s => (s.base.color = { node: 'orm', channels: 'rgb' }), 'base/color'],
    [s => (s.layers[1].normalMap.texture = 'pigment'), 'textures/pigment/colorSpace'],
    [s => (s.layers[0].mask.texture = 'pigment'), 'textures/pigment/colorSpace'],
    [s => (s.base.thickness = { param: 'attenuationDistance' }), 'base/thickness/param'],
    [s => (s.base.transmission = { param: 'grain' }), 'base/transmission/param'],
    [s => (s.nodes.energy.a = { node: 'core' }), 'nodes/energy/a/node'],
    [s => (s.nodes.void = { op: 'saturate', a: 0.5 }), 'nodes/void'],
    [s => (s.nodes.albedo.sample = 'missing'), 'nodes/albedo/sample'],
    [s => (s.nodes.aqua.a = { node: 'wear', channels: 'rgb' }), 'nodes/aqua/a/channels'],
    [s => (s.layers[0].surface.emissive = { node: 'wear' }), 'layers/0/surface/emissive'],
    [
      s => {
        s.layers[0].coverage = 0
        s.layers[0].surface.emissive = { node: 'missing' }
      },
      'layers/0/surface/emissive/node',
    ],
    [
      s => {
        s.nodes.cast = { call: 'same', inputs: { x: { param: 'film' } } }
        s.functions = { same: { inputs: { x: 'float' }, nodes: {}, output: { arg: 'x' } } }
        s.layers[1].thicknessMm = { node: 'cast' }
      },
      'layers/1/thicknessMm',
    ],
  ]) {
    const doc = wear(),
      source = doc.materials.Crystal.source
    change(source)
    const parsed = materialBsdfSchema.safeParse(source)
    assert(!parsed.success, path)
    assert.equal(parsed.error.issues[0].path.join('/'), path)
    assert.throws(() => link(doc, host()), { pointer: '/materials/Crystal/source/' + path })
  }
})

test('link validates all external assets and scopes and reports the full document path', () => {
  for (const [change, path] of [
    [doc => delete doc.materialAssets.Radiance, 'materials/Crystal/source/imports/glow/asset'],
    [
      doc => (doc.materials.Crystal.source.imports.glow.kind = 'mask'),
      'materials/Crystal/source/imports/glow/kind',
    ],
    [
      doc => (doc.materials.Crystal.source.nodes.core.inputs.energy = { node: 'aqua' }),
      'materials/Crystal/source/nodes/core/inputs/energy',
    ],
    [
      doc => (doc.materialAssets.PitMask.imports.edge.asset = 'PitMask'),
      'materialAssets/PitMask/imports/edge/kind',
    ],
    [doc => (doc.materialAssets.Edge.nodes.cut.c = { arg: 'other' }), 'materialAssets/Edge/nodes/cut/c/arg'],
    [
      doc => (doc.materials.Crystal.source.functions.glow = doc.materials.Crystal.source.functions.metallic),
      'materials/Crystal/source/functions/glow',
    ],
  ]) {
    const doc = imported()
    change(doc)
    const check = librarySchema.safeParse(doc)
    assert(!check.success, path)
    assert.equal(check.error.issues[0].path.join('/'), path)
    assert.throws(() => link(doc, host()))
  }
  const s = imported().materials.Crystal.source
  Object.defineProperty(s.nodes, '__proto__', { enumerable: true, value: { op: 'abs', a: 1 } })
  const checked = materialBsdfSchema.safeParse(s)
  assert(!checked.success)
  assert.deepEqual(checked.error.issues[0].path, ['nodes', '__proto__'])
})

test('known widths, ranges and slot identity are checked before imported symbols resolve', () => {
  for (const [field, value] of [
    ['roughness', { input: 'time' }],
    ['roughness', { input: 'uv', channels: 'r' }],
    ['color', { input: 'normal' }],
    ['color', { input: 'view', channels: 'zyx' }],
    ['color', { input: 'screenUV', channels: 'yyy' }],
  ]) {
    const doc = imported(),
      s = doc.materials.Crystal.source
    s.layers[0].surface[field] = value
    assert(validate(s), JSON.stringify(value))
    assert(materialBsdfSchema.safeParse(s).success)
    assert.deepEqual(link(doc, host()).document, doc)
  }
  for (const [change, path] of [
    [s => (s.parameters.roughness.max = -0.01), 'parameters/roughness/max'],
    [s => (s.parameters.roughness.default = 2), 'parameters/roughness/default'],
    [s => (s.textures.packed.resource = 'Pigment'), 'textures/packed/colorSpace'],
  ]) {
    const s = imported().materials.Crystal.source
    change(s)
    const parsed = materialBsdfSchema.safeParse(s)
    assert(!parsed.success)
    assert.equal(parsed.error.issues[0].path.join('/'), path)
  }
})
