import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import {
  AddEquation,
  AlwaysDepth,
  BackSide,
  CustomBlending,
  DoubleSide,
  DstColorFactor,
  FrontSide,
  GreaterEqualDepth,
  LessEqualDepth,
  MaxEquation,
  MeshBasicNodeMaterial,
  NoBlending,
  OneFactor,
  OneMinusDstAlphaFactor,
  OneMinusSrcAlphaFactor,
  ReverseSubtractEquation,
  SrcAlphaFactor,
  Vector4,
  ZeroFactor,
  type Node,
} from 'three/webgpu'
import { attribute, float, normalWorldGeometry, positionWorld, uniform, uv, vec3, vec4 } from 'three/tsl'
import {
  INSTANCE_FORMAT,
  blendStates,
  catalog,
  validatePreset,
  materialOutputs,
  describe,
  inspectMaterialProgram,
  materialContextPorts,
  resolveInstance,
} from '@threert/materials/catalog'
import { MaterialProgramCache, createMaterialProgram } from '@threert/materials/programs'
import { floatInput } from '../src/program-inputs.ts'
import { type MaterialContext, type MaterialProgram, type MaterialRenderOptions } from '@threert/materials'
import { instantiate } from '../src/factory.ts'
import { acquireSkinDiffusion } from '../src/skin-diffusion.ts'

const host = (inputs: Record<string, Node> = {}): MaterialContext => ({
  inputs,
  uv: uv(),
  time: uniform(1),
  tint: uniform(new Vector4(1, 1, 1, 1)),
  normal: normalWorldGeometry,
  position: positionWorld,
  view: vec3(0, 0, 1),
  depth: float(1),
})
const lava = { type: 'LavaMaterial@1', inputs: {} }
const skin = { type: 'SkinMaterial@1', inputs: {} }

test('data entry points prepare all families without loading the renderer or schema tools', () => {
  const script = `
    import { registerHooks } from 'node:module'
    registerHooks({ resolve(id, context, next) {
      if (id === 'three' || id.startsWith('three/') || id === 'zod' || id.startsWith('zod/')) throw Error('Unexpected dependency: ' + id)
      return next(id, context)
    } })
    await import('@threert/materials/authoring')
    await import('@threert/materials/cpu')
    const { catalog, inspectMaterialProgram } = await import('@threert/materials/catalog')
    console.log(JSON.stringify(catalog.map(({id:type}) => inspectMaterialProgram({type,inputs:{}}).spec)))
  `
  const specs = JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('../', import.meta.url),
      encoding: 'utf8',
    }),
  )
  assert.deepEqual(
    specs,
    catalog.map(({ id: type }) => inspectMaterialProgram({ type, inputs: {} }).spec),
  )
  assert.equal(specs.length, 7)
  assert.equal(specs.flatMap((s: MaterialProgram['spec']) => s.ports).length, 34)
  assert.equal(materialContextPorts.tint.mode, 'multiply')
  assert.equal(materialContextPorts.time.unit, 's')
  assert.equal(catalog.length, 7)
})

for (const { id: type } of catalog) {
  test(type + ' exposes compiled defaults, geometry, pass, resources and all dynamic bounds', () => {
    const descriptor = describe(type)
    const source = { type, inputs: {} }
    const parent = instantiate[type]({})
    const program = createMaterialProgram(source)
    const { spec } = program
    assert.equal(spec.family, type)
    assert.equal(spec.id, type.split('@')[0])
    assert.deepEqual(Object.keys(spec).sort(), [
      'family',
      'id',
      'parameters',
      'ports',
      'render',
      'requirements',
      'variant',
    ])
    assert.equal(spec.render.displacement, 0)
    assert.equal(spec.render.queue, parent.transparent ? 3000 : 2000)
    assert.deepEqual(spec.render, descriptor.render)
    assert.equal(spec.requirements.lighting, descriptor.requirements.lighting)
    assert.equal(spec.requirements.usesFragmentDerivatives, true)
    const energy = type === 'EnergyMaterial@1'
    assert.deepEqual(spec.requirements.outputs, energy ? materialOutputs : ['sprite', 'stretched', 'mesh'])
    assert.deepEqual(
      spec.requirements.semantics,
      energy ? ['worldNormal', 'viewDirection', 'tint'] : ['worldNormal', 'tint'],
    )
    assert.deepEqual(spec.requirements.attributes, energy ? ['position'] : descriptor.requirements.attributes)
    assert.equal(spec.render.colorSpace, 'linear-srgb')
    assert.equal(spec.render.depthWrite, parent.depthWrite)
    assert.equal(spec.render.depthTest, 'less-equal')
    assert.equal(spec.render.colorWrite, true)
    assert.deepEqual(spec.render.blend, parent.transparent ? blendStates.straight : 'opaque')
    assert.equal(spec.render.resources.length, ['CrystalMaterial@1', 'SkinMaterial@1'].includes(type) ? 1 : 0)
    assert.deepEqual(
      spec.ports,
      Object.keys(descriptor.parameters).filter(k => descriptor.parameters[k].animatable),
    )
    assert.deepEqual(program.preset, validatePreset(source))
    assert(Object.isFrozen(program) && Object.isFrozen(spec) && Object.isFrozen(spec.parameters))
    const inputs: Record<string, Node> = {}
    for (const [name, description] of Object.entries(descriptor.parameters)) {
      const port = spec.parameters[name]
      assert(Object.isFrozen(port))
      assert.equal(port.stage, 'fragment')
      assert.equal(port.mode, 'absolute')
      assert.equal(port.type, description.type)
      assert.equal(port.unit, description.unit)
      assert.equal(port.animatable, description.animatable)
      assert.deepEqual(port.default, Reflect.get(parent, name))
      assert.equal(program.origins[name], 'default')
      if (description.type === 'enum') assert.deepEqual(port.choices, Object.keys(description.variants))
      else {
        assert.equal(port.min, description.type === 'color' ? 0 : description.min)
        assert.equal(port.max, description.type === 'color' ? 1 : description.max)
      }
      if (port.animatable)
        inputs[name] = Array.isArray(port.default)
          ? vec3(port.default[0], port.default[1], port.default[2])
          : uniform(Number(port.default))
      else
        assert.throws(() => program.create(host({ [name]: uniform(1) })), {
          code: 'PARAM_NOT_ANIMATABLE',
          path: '/inputs/' + name,
        })
    }
    const a = program.create(host(inputs))
    const b = program.create(host(inputs))
    assert.notEqual(a, b)
    assert.notEqual(a.colorNode, b.colorNode)
    for (const [key, value] of Object.entries(program.preset.inputs))
      assert.deepEqual(Reflect.get(a, key), value)
    assert.equal(a.blending, energy ? CustomBlending : NoBlending)
    assert.equal(a.blendSrc, energy ? SrcAlphaFactor : OneFactor)
    assert.equal(a.blendSrcAlpha, OneFactor)
    assert.equal(a.blendDst, energy ? OneMinusSrcAlphaFactor : ZeroFactor)
    assert.equal(a.blendDstAlpha, energy ? OneMinusSrcAlphaFactor : ZeroFactor)
    assert.equal(a.transparent, energy)
    assert.equal(a.depthTest, true)
    assert.equal(a.depthFunc, LessEqualDepth)
    assert.equal(a.depthWrite, spec.render.depthWrite)
    assert.equal(a.colorWrite, spec.render.colorWrite)
    assert.equal(a.side, spec.render.side === 'double' ? DoubleSide : FrontSide)
    assert.equal(a.forceSinglePass, true)
    assert.equal(a.polygonOffset, false)
    const particles = createMaterialProgram(source, { render: { blend: blendStates.straight } })
    assert.equal(particles.spec.render.queue, 3000)
    assert.equal(particles.spec.render.coverage, type === 'DissolveMaterial@1' ? 'cutout' : 'alpha')
    assert.equal(particles.spec.variant, spec.variant)
    const blended = particles.create(host())
    assert.equal(blended.blending, CustomBlending)
    assert.equal(blended.premultipliedAlpha, false)
    assert.equal(blended.blendEquation, AddEquation)
    assert.equal(blended.blendEquationAlpha, AddEquation)
    assert.equal(blended.blendSrc, SrcAlphaFactor)
    assert.equal(blended.blendSrcAlpha, OneFactor)
    assert.equal(blended.blendDst, OneMinusSrcAlphaFactor)
    assert.equal(blended.blendDstAlpha, OneMinusSrcAlphaFactor)
    assert.equal(blended.transparent, true)
    assert.equal(blended.depthWrite, false)
    for (const m of [a, b, parent, blended]) m.dispose()
  })
}

test('render overrides snapshot independent color and alpha equations, depth bias and write masks', () => {
  const render = {
    side: 'back',
    queue: 0,
    depthTest: 'greater-equal',
    depthWrite: true,
    colorWrite: false,
    depthBias: { factor: -0.75, units: -3 },
    blend: {
      color: { operation: 'reverse-subtract', srcFactor: 'dst', dstFactor: 'one-minus-dst-alpha' },
      alpha: { operation: 'max', srcFactor: 'one', dstFactor: 'one' },
    },
  } satisfies MaterialRenderOptions
  const reference = structuredClone(render)
  const program = createMaterialProgram(lava, { render })
  const resolved = program.spec.render
  assert.deepEqual(resolved, { ...describe(lava.type).render, coverage: 'alpha', ...reference })
  assert(resolved.blend !== 'opaque')
  assert(Object.isFrozen(resolved) && Object.isFrozen(resolved.depthBias) && Object.isFrozen(resolved.blend))
  assert(Object.isFrozen(resolved.blend.color) && Object.isFrozen(resolved.blend.alpha))
  assert.notEqual(resolved.blend.alpha, render.blend.alpha)
  assert.notEqual(resolved.depthBias, render.depthBias)
  render.depthBias.factor = 2
  render.queue = 4000
  Reflect.set(render.blend.color, 'dstFactor', 'zero')
  Reflect.set(render.blend.alpha, 'operation', 'min')
  assert.deepEqual(resolved.blend, reference.blend)
  assert.deepEqual(resolved.depthBias, reference.depthBias)
  assert.equal(resolved.queue, 0)
  const material = program.create(host())
  assert.equal(material.side, BackSide)
  assert.equal(material.depthTest, true)
  assert.equal(material.depthFunc, GreaterEqualDepth)
  assert.equal(material.depthWrite, true)
  assert.equal(material.colorWrite, false)
  assert.equal(material.polygonOffset, true)
  assert.equal(material.polygonOffsetFactor, -0.75)
  assert.equal(material.polygonOffsetUnits, -3)
  assert.equal(material.blending, CustomBlending)
  assert.equal(material.premultipliedAlpha, false)
  assert.equal(material.blendEquation, ReverseSubtractEquation)
  assert.equal(material.blendSrc, DstColorFactor)
  assert.equal(material.blendDst, OneMinusDstAlphaFactor)
  assert.equal(material.blendEquationAlpha, MaxEquation)
  assert.equal(material.blendSrcAlpha, OneFactor)
  assert.equal(material.blendDstAlpha, OneFactor)
  material.dispose()
  assert.deepEqual(inspectMaterialProgram(lava).spec.render, describe(lava.type).render)
})

test('switching passes derives only the unspecified defaults and preserves shader masks', () => {
  const energy = { type: 'EnergyMaterial@1', inputs: {} }
  const opaque = createMaterialProgram(energy, { render: { blend: 'opaque', depthTest: false } })
  assert.equal(opaque.spec.render.depthWrite, true)
  assert.equal(opaque.spec.render.queue, 2000)
  assert.equal(opaque.spec.render.coverage, 'solid')
  const shell = opaque.create(host())
  assert.equal(shell.blending, NoBlending)
  assert.equal(shell.transparent, false)
  assert.equal(shell.depthTest, false)
  assert.equal(shell.depthFunc, AlwaysDepth)
  shell.dispose()
  const explicit = inspectMaterialProgram(energy, {
    render: { blend: 'opaque', depthWrite: false, queue: 4001 },
  })
  assert.equal(explicit.spec.render.queue, 4001)
  assert.equal(explicit.spec.render.depthWrite, false)
  for (const preset of ['lace', 'hosiery']) {
    const p = createMaterialProgram(
      { type: 'FabricMaterial@1', inputs: { preset } },
      { render: { blend: blendStates.max } },
    )
    assert.equal(p.spec.render.coverage, 'alpha-to-coverage')
    const material = p.create(host())
    assert(material.maskNode && material.alphaToCoverage)
    assert.equal(material.blendEquation, MaxEquation)
    assert.equal(material.blendEquationAlpha, MaxEquation)
    material.dispose()
  }
})

test('render overrides reject shader-owned fields and malformed equations at the exact source path', () => {
  for (const name of [
    'resources',
    'coverage',
    'coveragePresets',
    'localTime',
    'displacement',
    'colorSpace',
    'alpha',
  ]) {
    assert.throws(() => createMaterialProgram(lava, { render: { [name]: 0 } }), {
      path: '/options/render/' + name,
    })
  }
  for (const [render, suffix] of [
    [null, ''],
    [{ blend: 'source-over' }, '/blend'],
    [{ side: 'both' }, '/side'],
    [{ blend: { color: blendStates.straight.color } }, '/blend/alpha'],
    [
      { blend: { ...blendStates.max, alpha: { ...blendStates.max.alpha, srcFactor: 'zero' } } },
      '/blend/alpha/srcFactor',
    ],
    [{ depthTest: true }, '/depthTest'],
    [{ depthWrite: 1 }, '/depthWrite'],
    [{ colorWrite: null }, '/colorWrite'],
    [{ depthBias: { factor: 1e40, units: 1 } }, '/depthBias/factor'],
    [{ depthBias: { factor: 0, units: 2 ** 31 } }, '/depthBias/units'],
    [{ depthBias: { factor: 0, units: -0.25 } }, '/depthBias/units'],
    [{ 'bad~/': 2 }, '/bad~0~1'],
  ] as const) {
    assert.throws(() => inspectMaterialProgram(lava, { render } as never), {
      path: '/options/render' + suffix,
    })
  }
  let read = false
  const render = {
    get blend() {
      read = true
      return blendStates.max
    },
  }
  assert.throws(() => createMaterialProgram(lava, { render }), {
    code: 'INVALID_JSON',
    path: '/options/render/blend',
  })
  assert.equal(read, false)
})

test('catalog variants follow shader branches, including preset-dependent views and coverage', () => {
  const fabric = (preset: string, weaveScale = 1) =>
    createMaterialProgram({
      type: 'FabricMaterial@1',
      inputs: { preset, weaveScale },
    })
  const selector = describe('FabricMaterial@1').parameters.preset
  assert(selector.type === 'enum')
  const ids = Object.keys(selector.variants)
  const variants = new Set<string>()
  for (const id of ids) {
    const { spec } = fabric(id)
    variants.add(spec.variant)
    assert.equal(spec.variant, fabric(id, 2).spec.variant)
    assert.equal(spec.requirements.semantics.includes('viewDirection'), id === 'velvet')
    assert.equal(spec.render.coverage, id === 'lace' || id === 'hosiery' ? 'alpha-to-coverage' : 'solid')
  }
  assert.equal(variants.size, ids.length)
  const crystal = (dispersionStrength: number, transmissionAmount = 0.7) =>
    inspectMaterialProgram({ type: 'CrystalMaterial@1', inputs: { dispersionStrength, transmissionAmount } })
      .spec
  assert.notEqual(crystal(0).variant, crystal(0.1).variant)
  assert.equal(crystal(0.1).variant, crystal(1, 0).variant)
  assert.equal(crystal(0).variant, crystal(0, 0).variant)
})

test('context-provided world normals allow energy strips, native energy still needs geometry normals', () => {
  const source = { type: 'EnergyMaterial@1', inputs: {} }
  const options = { attributes: ['position', 'uv'] }
  assert.throws(() => validatePreset(source, options.attributes), { code: 'MISSING_ATTRIBUTE' })
  for (const input of [source, { format: INSTANCE_FORMAT, base: source, layers: [] }]) {
    const { spec } = inspectMaterialProgram(input, options)
    assert.deepEqual(spec.requirements.outputs, materialOutputs)
    assert.deepEqual(spec.requirements.attributes, ['position'])
    assert.throws(() => inspectMaterialProgram(input, { attributes: [] }), { code: 'MISSING_ATTRIBUTE' })
  }
})

test('sparse instances resolve before program construction and retain origin labels', () => {
  const document = {
    format: INSTANCE_FORMAT,
    base: { type: 'FabricMaterial@1', inputs: { preset: 'denim', weaveAngle: -20 } },
    layers: [
      { id: 'detail', inputs: { preset: 'satin', fiberSheen: 0.19 } },
      { id: 'outer', inputs: { weaveAngle: 11, preset: 'lace' } },
    ],
  }
  const expected = resolveInstance(document)
  const p = createMaterialProgram(document, { id: 'dress-1', attributes: ['position', 'normal', 'uv'] })
  assert.deepEqual(p.preset, expected.preset)
  assert.deepEqual(p.origins, expected.origins)
  assert.equal(p.spec.id, 'dress-1')
  assert.equal(p.origins.fiberSheen, 'detail')
  assert.equal(p.origins.weaveAngle, 'outer')
  assert.equal(p.origins.tint, 'default')
  assert.equal(p.spec.parameters.weaveAngle.default, 11)
  assert.equal(p.spec.render.coverage, 'alpha-to-coverage')
  assert.notDeepEqual(p.spec.parameters.tint.default, describe(p.spec.family).parameters.tint.default)
  assert.equal(p.spec.variant, createMaterialProgram(p.preset).spec.variant)
  document.base.inputs.weaveAngle = 330
  document.layers[0].inputs.fiberSheen = 0.6
  assert.equal(p.preset.inputs.weaveAngle, 11)
  assert.equal(p.spec.parameters.fiberSheen.default, 0.19)
  assert.throws(() => createMaterialProgram(document), {
    code: 'PARAM_RANGE',
    path: '/base/inputs/weaveAngle',
  })
  const material = p.create(host({ fiberSheen: uniform(0.8) }))
  for (const [key, value] of Object.entries(expected.preset.inputs))
    assert.deepEqual(Reflect.get(material, key), value)
  assert(material.alphaToCoverage)
  material.dispose()
})

test('validation rejects unknown options, invalid input ports and untyped host values at their source', () => {
  for (const id of ['', '_shell', 'constructor', 'toString', 'bad/path', 'g'.repeat(49)]) {
    assert.throws(() => createMaterialProgram(lava, { id }), {
      code: 'INVALID_PROGRAM_ID',
      path: '/options/id',
    })
  }
  for (const queue of [-1, 5001, 2.5, NaN, Infinity]) {
    assert.throws(() => inspectMaterialProgram(lava, { render: { queue } }), {
      path: '/options/render/queue',
    })
  }
  assert.throws(() => inspectMaterialProgram(lava, { attributes: ['position'] }), {
    code: 'MISSING_ATTRIBUTE',
  })
  assert.throws(() => createMaterialProgram(lava, { alpha: 'native' } as never), {
    code: 'UNKNOWN_FIELD',
    path: '/options/alpha',
  })
  assert.throws(() => createMaterialProgram(lava, { queue: 3100 } as never), {
    code: 'UNKNOWN_FIELD',
    path: '/options/queue',
  })
  assert.throws(() => createMaterialProgram(lava, { custom: true } as never), { path: '/options/custom' })
  const p = createMaterialProgram(lava)
  assert.throws(() => p.create(host({ 'bad/path~': float(1) })), { path: '/inputs/bad~1path~0' })
  assert.throws(() => p.create(host({ temperature: vec4(1) })), {
    code: 'INVALID_NODE',
    path: '/inputs/temperature',
  })
  assert.throws(() => p.create(host({ temperature: 0.3 } as never)), { path: '/inputs/temperature' })
  assert.throws(() => p.create({ ...host(), normal: float(1) } as never), { path: '/context/normal' })
  assert.throws(() => p.create({ ...host(), inputs: [] } as never), { path: '/inputs' })
  assert.throws(() => p.create(undefined as never), { path: '/context/uv' })
  assert.throws(() => p.create({ ...host(), screenUV: float(0) } as never), { path: '/context/screenUV' })
  assert.throws(() => p.create({ ...host(), sceneColor: 1 } as never), { path: '/context/sceneColor' })
  const hidden = Object.defineProperty({}, 'temperature', { value: uniform(1) })
  assert.throws(() => p.create(host(hidden)), { code: 'INVALID_INPUTS', path: '/inputs/temperature' })
  const value = attribute('temperature', 'float')
  assert.equal(floatInput(host({ temperature: value }), 'temperature', 0.8), value)
  assert.equal(floatInput(host(), 'temperature', value), value)
  let read = false
  const source = {
    type: 'LavaMaterial@1',
    get inputs() {
      read = true
      return {}
    },
  }
  assert.throws(() => createMaterialProgram(source), { code: 'INVALID_JSON', path: '/inputs' })
  assert.equal(read, false)
})

test('leases isolate resolved defaults and render state even for the same shader variant', () => {
  const cache = new MaterialProgramCache()
  const dynamic = uniform(0.25)
  const ctx = host({ temperature: dynamic, crackWidth: attribute('vWidth', 'float') })
  const p = createMaterialProgram(lava)
  const explicit = createMaterialProgram({ ...lava, inputs: { seed: 42, temperature: 0.8 } })
  assert.equal(p.spec.variant, explicit.spec.variant)
  assert.equal(
    p.spec.variant,
    createMaterialProgram(lava, { render: { blend: blendStates.straight } }).spec.variant,
  )
  assert.equal(p.spec.variant, createMaterialProgram(lava, { render: { queue: 5000 } }).spec.variant)
  assert.equal(
    p.spec.variant,
    createMaterialProgram({ ...lava, inputs: { seed: 41, temperature: 0.1 } }).spec.variant,
  )
  const a = cache.acquire(p, ctx)
  dynamic.value = 0.7
  const b = cache.acquire(explicit, {
    ...ctx,
    inputs: { crackWidth: ctx.inputs.crackWidth, temperature: dynamic },
  })
  assert.equal(a.material, b.material)
  const others = [
    cache.acquire(p, { ...ctx, tint: vec4(1) }),
    cache.acquire(p, { ...ctx, inputs: { ...ctx.inputs, temperature: uniform(0.7) } }),
    cache.acquire(p, { ...ctx, time: uniform(1) }),
    cache.acquire(createMaterialProgram({ ...lava, inputs: { seed: 41 } }), ctx),
    cache.acquire(createMaterialProgram({ ...lava, inputs: { temperature: 0.1 } }), ctx),
    cache.acquire(createMaterialProgram(lava, { id: 'Lava2' }), ctx),
    cache.acquire(createMaterialProgram(lava, { render: { queue: 5000 } }), ctx),
    cache.acquire(createMaterialProgram(lava, { render: { blend: blendStates.straight } }), ctx),
    cache.acquire({ spec: p.spec, create: p.create }, ctx),
  ]
  assert.equal(new Set([a, ...others].map(l => l.material)).size, others.length + 1)
  assert.equal(cache.stats.references, others.length + 2)
  assert.equal(cache.stats.hits, 1)
  let disposed = 0
  a.material.addEventListener('dispose', () => disposed++)
  for (const other of others) other.release()
  a.release()
  a.release()
  assert(a.released && !b.released)
  assert.equal(disposed, 0)
  cache.dispose()
  assert.throws(() => cache.acquire(p, ctx), { code: 'CACHE_DISPOSED' })
  assert.equal(disposed, 0)
  b.release()
  assert.equal(disposed, 1)
  assert.equal(cache.stats.references, 0)
  assert.equal(cache.stats.entries, 0)
})

test('leases canonicalize property order and distinguish independent alpha, depth and side state', () => {
  const cache = new MaterialProgramCache()
  const context = host()
  const render = { blend: blendStates.straight, depthBias: { factor: 0.5, units: 1 } }
  const get = (options: MaterialRenderOptions) =>
    cache.acquire(createMaterialProgram(lava, { render: options }), context)
  const first = get(render)
  const equivalent = get({
    depthBias: { units: 1, factor: 0.5 },
    queue: 3000,
    depthWrite: false,
    blend: {
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'src-alpha' },
    },
  })
  assert.equal(equivalent.material, first.material)
  const others = [
    get({ ...render, blend: { ...render.blend, alpha: blendStates.max.alpha } }),
    get({ ...render, depthBias: { ...render.depthBias, units: 2 } }),
    get({ ...render, depthTest: false }),
    get({ ...render, depthWrite: true }),
    get({ ...render, colorWrite: false }),
    get({ ...render, side: 'back' }),
  ]
  assert.equal(new Set([first, ...others].map(lease => lease.material)).size, others.length + 1)
  for (const lease of [first, equivalent, ...others]) lease.release()
  assert.equal(cache.stats.entries, 0)
  cache.dispose()
})

test('changing an unbound default cannot reuse a material with stale uniforms', () => {
  const cache = new MaterialProgramCache()
  const context = host()
  const programs = [0.2, 0.9, 0.2].map(temperature =>
    createMaterialProgram({ ...lava, inputs: { temperature } }),
  )
  assert.equal(new Set(programs.map(p => p.spec.variant)).size, 1)
  const leases = programs.map(p => cache.acquire(p, context))
  assert.deepEqual(
    leases.map(lease => Reflect.get(lease.material, 'temperature')),
    [0.2, 0.9, 0.2],
  )
  assert.equal(leases[0].material, leases[2].material)
  assert.notEqual(leases[0].material, leases[1].material)
  for (const lease of leases) lease.release()
  assert.equal(cache.stats.entries, 0)
  cache.dispose()
})

test('a host getter supplies exactly one node to the cache key and the shader graph', () => {
  const cache = new MaterialProgramCache()
  const program = createMaterialProgram(lava)
  const context = host()
  let reads = 0
  const first = cache.acquire(program, {
    ...context,
    get tint() {
      return ++reads === 1 ? context.tint : vec4(0)
    },
  })
  const next = cache.acquire(program, context)
  assert.equal(reads, 1)
  assert.equal(first.material, next.material)
  first.release()
  next.release()
  cache.dispose()
})

test('foreign factory and input getters supply the same nodes to the cache and the material', () => {
  const cache = new MaterialProgramCache()
  const temperature = uniform(0.4)
  const context = host({ temperature })
  const reads = { create: 0, tint: 0, inputs: 0, temperature: 0 }
  const source = {
    ...context,
    get tint() {
      return ++reads.tint === 1 ? context.tint : vec4(0)
    },
    get inputs() {
      reads.inputs++
      return {
        get temperature() {
          return ++reads.temperature === 1 ? temperature : uniform(0.9)
        },
      }
    },
  }
  function create(this: MaterialProgram, ctx: MaterialContext) {
    assert.equal(this, program)
    const material = new MeshBasicNodeMaterial()
    material.colorNode = ctx.tint
    material.opacityNode = ctx.inputs.temperature
    return material
  }
  const program: MaterialProgram = {
    spec: createMaterialProgram(lava).spec,
    get create() {
      reads.create++
      return create
    },
  }
  const first = cache.acquire(program, source)
  assert.deepEqual(reads, { create: 1, tint: 1, inputs: 1, temperature: 1 })
  const same = cache.acquire(program, context)
  assert.equal(first.material, same.material)
  assert.equal(same.material.colorNode, context.tint)
  assert.equal(same.material.opacityNode, temperature)
  first.release()
  same.release()
  cache.dispose()
})

test('last release frees skin diffusion, stale and failed acquisitions never poison the next one', () => {
  const cache = new MaterialProgramCache()
  const p = createMaterialProgram(skin)
  const ctx = host()
  assert.throws(() => cache.acquire(p, host({ unknown: uniform(1) })), { code: 'UNKNOWN_PARAMETER' })
  assert.equal(cache.stats.misses, 0)
  const stale = cache.acquire(p, ctx)
  stale.material.dispose()
  const a = cache.acquire(p, ctx)
  const b = cache.acquire(p, ctx)
  assert.notEqual(a.material, stale.material)
  stale.release()
  assert.equal(cache.stats.entries, 1)
  const lut = acquireSkinDiffusion()
  let released = 0
  lut.texture.addEventListener('dispose', () => released++)
  Reflect.apply(a.material.setupLightingModel, a.material, [])
  lut.release()
  a.release()
  assert.equal(released, 0)
  b.release()
  assert.equal(released, 1)
  assert.equal(cache.stats.entries, 0)
  assert.equal(cache.stats.references, 0)
  cache.dispose()
})
