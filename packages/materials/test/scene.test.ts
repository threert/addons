import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CubeTexture,
  Data3DTexture,
  DataArrayTexture,
  DepthTexture,
  LessEqualCompare,
  LinearSRGBColorSpace,
  BackSide,
  CustomBlending,
  DoubleSide,
  LessEqualDepth,
  MaxEquation,
  MeshBasicNodeMaterial,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SRGBColorSpace,
  SrcAlphaFactor,
  Texture,
} from 'three/webgpu'
import { float, screenUV, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { MaterialContext } from '../src/program-types.ts'
import { blendStates, materialOutputs } from '../src/catalog.ts'
import { createBsdfProgram } from '../src/bsdf/index.ts'
import { createMaterialProgramCache } from '../src/program-cache.ts'
import {
  displaceVertex,
  distortSceneUV,
  linearSceneDepth,
  refractScene,
  refractionOffset,
  sampleSceneColor,
  sampleSceneDepth,
  sceneInputs,
  shockwaveProgram,
  softParticleFade,
  type SceneProjection,
} from '../src/scene/index.ts'

const perspective = { projection: 'perspective', near: 0.05, far: 100 } as const
function context(): MaterialContext {
  return {
    time: uniform(0),
    position: vec3(0, 0, -2),
    normal: vec3(0, 0, 1),
    view: vec3(0, 0, 1),
    uv: vec2(0.5),
    depth: float(2),
    tint: vec4(1),
    inputs: {},
  }
}

test('scene bindings are optional, lazy and never own a host target', () => {
  const empty = sceneInputs()
  assert.deepEqual(Object.keys(empty), ['screenUV'])
  assert.equal(empty.screenUV, screenUV)
  const color = new Texture()
  color.colorSpace = LinearSRGBColorSpace
  const depth = new DepthTexture(32, 16)
  const versions = [color.version, depth.version]
  const coords = vec2(0.7, 0.25)
  const fields = sceneInputs({ screenUV: coords, color, depth: { ...perspective, texture: depth } })
  assert.ok(Object.isFrozen(fields))
  assert.equal(fields.screenUV, coords)
  assert.equal(typeof Object.getOwnPropertyDescriptor(fields, 'sceneDepth')?.get, 'function')
  assert.equal(fields.sceneDepth, fields.sceneDepth)
  assert.ok(fields.sceneDepth?.isNode)
  assert.ok(fields.sceneColor?.(coords).isNode)
  assert.ok(fields.sampleSceneDepth?.(coords).isNode)
  assert.ok(sampleSceneDepth({ texture: new Texture(), projection: 'linear' }).isNode)
  let disposed = 0
  for (const texture of [color, depth])
    texture.addEventListener('dispose', () => {
      disposed++
    })
  const material = shockwaveProgram().create({ ...context(), ...fields })
  material.dispose()
  assert.equal(disposed, 0)
  assert.equal(depth.colorSpace, NoColorSpace)
  assert.deepEqual([color.version, depth.version], versions)
  depth.dispose()
  color.dispose()
  assert.equal(disposed, 2)
})

test('scene samplers reject encoded color, comparison depth and incompatible texture dimensions', () => {
  const color = new Texture()
  color.colorSpace = SRGBColorSpace
  assert.throws(() => sampleSceneColor(color), /linear-sRGB/)
  assert.throws(() => sampleSceneDepth({ texture: color, projection: 'linear' }), /NoColorSpace/)
  const depth = new DepthTexture(8, 8)
  assert.throws(() => sampleSceneColor(depth), /Depth/)
  depth.compareFunction = LessEqualCompare
  assert.throws(() => sceneInputs({ depth: { texture: depth, ...perspective } }), /comparison/)
  for (const texture of [new CubeTexture(), new DataArrayTexture(), new Data3DTexture()]) {
    assert.throws(() => sceneInputs({ color: texture }), /2D/)
    assert.throws(() => sceneInputs({ depth: { texture, projection: 'linear' } }), /2D/)
  }
  assert.throws(() => sceneInputs({ screenUV: [0.25, 1] as never }), /vec2/)
  assert.throws(() => sampleSceneColor(new Texture(), vec3(1) as never), /vec2/)
})

test('camera and distance contracts reject invalid constants before any GPU work', () => {
  for (const camera of [
    { ...perspective, near: 0 },
    { ...perspective, far: 0.05 },
    { ...perspective, near: -1 },
    { ...perspective, near: 1e-50 },
    { ...perspective, far: Infinity },
    { ...perspective, reversed: 1 },
    { projection: 'orthographic', near: -0.01, far: 1 },
    { projection: 'logarithmic' },
  ])
    assert.throws(() => linearSceneDepth(0.4, camera as SceneProjection))
  assert.throws(() => linearSceneDepth(NaN, perspective), /finite/)
  assert.throws(() => softParticleFade(3, 2, -0.1), /nonnegative/)
  assert.throws(() => distortSceneUV(vec2(0.5), vec2(0), -1), /nonnegative/)
  assert.throws(() => displaceVertex(vec3(1), vec3(0), 1e40), /finite/)
  const p = vec3(0, 0, -1),
    n = vec3(0, 0, 1)
  assert.throws(() => refractionOffset(p, n, { thickness: -2 }), /nonnegative/)
  assert.throws(() => refractionOffset(p, n, { ior: 0.5 }), /ior/)
  assert.ok(refractionOffset(p, n, { ior: uniform(1.45) }).isNode)
  assert.ok(linearSceneDepth(0.5, { projection: 'orthographic', near: 0, far: uniform(2) }).isNode)
  assert.ok(linearSceneDepth(0.4, { ...perspective, near: uniform(0.1), reversed: true }).isNode)
})

test('scene reads are built on demand, including a destination-depth guard', () => {
  const reads = { color: 0, depth: 0 }
  const fields: MaterialContext = {
    ...context(),
    sceneColor(uv) {
      reads.color++
      return vec4(uv, 1, 1)
    },
    sampleSceneDepth(uv) {
      reads.depth++
      return uv.x.add(4)
    },
  }
  assert.throws(() => refractScene(context(), vec2(0)), /sceneColor/)
  refractScene(fields, vec2(0.1), { guardDepth: false })
  assert.deepEqual(reads, { color: 1, depth: 0 })
  refractScene(fields, vec2(0.1))
  assert.deepEqual(reads, { color: 3, depth: 1 })
  for (const refraction of [true, false])
    for (const softParticles of [true, false]) {
      const program = shockwaveProgram({ refraction, softParticles })
      reads.color = reads.depth = 0
      program.vertex?.(fields)
      assert.deepEqual(reads, { color: 0, depth: 0 })
      program.create(fields).dispose()
      assert.deepEqual(reads, {
        color: refraction ? (softParticles ? 2 : 1) : 0,
        depth: softParticles ? (refraction ? 2 : 1) : 0,
      })
    }
  const disabled = shockwaveProgram({ refraction: false, softParticles: false })
  disabled
    .create({
      ...context(),
      get sceneDepth(): never {
        throw Error('Unexpected depth sample')
      },
    })
    .dispose()
})

test('shockwave variants expose an immutable serializable interface and exact feature requirements', () => {
  const full = shockwaveProgram()
  assert.equal(full.spec.id, 'shockwave')
  assert.equal(full.spec.render.queue, 3000)
  assert.equal(full.spec.variant, shockwaveProgram({ render: { queue: 100 }, id: 'alias' }).spec.variant)
  assert.deepEqual(Object.keys(full.spec).sort(), [
    'family',
    'id',
    'parameters',
    'ports',
    'render',
    'requirements',
    'variant',
  ])
  assert.ok(Object.isFrozen(full.spec.render) && Object.isFrozen(full.spec.render.resources))
  assert.deepEqual(full.spec.render.blend, blendStates.straight)
  assert.equal(full.spec.render.coverage, 'alpha')
  assert.equal(full.spec.render.side, 'double')
  assert.equal(full.spec.render.localTime, true)
  assert.equal(full.spec.render.depthTest, 'less-equal')
  assert.equal(full.spec.render.depthWrite, false)
  assert.equal(full.spec.render.colorWrite, true)
  assert.deepEqual(full.spec.ports, Object.keys(full.spec.parameters))
  assert.deepEqual(JSON.parse(JSON.stringify(full.spec)), full.spec)
  assert.ok(Object.isFrozen(full.spec.parameters.color.default))
  assert.equal(full.spec.parameters.color.type, 'vec3')
  assert.equal(full.spec.parameters.color.max, 8)
  assert.equal(full.spec.parameters.height.max, full.spec.render.displacement)
  assert.equal(full.spec.parameters.progress.stage, 'both')
  assert.equal(full.spec.parameters.height.stage, 'vertex')
  const variants = new Set<string>()
  for (const displacement of [true, false])
    for (const refraction of [true, false])
      for (const softParticles of [true, false]) {
        const p = shockwaveProgram({ refraction, softParticles, displacement })
        const s = p.spec
        variants.add(s.variant)
        assert.equal(s.requirements.sceneColor, refraction)
        assert.equal(s.requirements.sceneDepth, softParticles)
        assert.equal(s.ports.includes('distortion'), refraction)
        assert.equal(s.ports.includes('softness'), softParticles)
        assert.equal(s.ports.includes('height'), displacement)
        assert.deepEqual(s.requirements.attributes, ['position', 'uv'])
        assert.deepEqual(s.requirements.outputs, materialOutputs)
        assert.equal(s.requirements.usesFragmentDerivatives, true)
        assert.equal(s.requirements.lighting, 'unlit')
        assert.deepEqual(s.requirements.semantics, [
          'tint',
          ...(displacement ? ['worldPosition', 'worldNormal'] : []),
          ...(refraction || softParticles ? ['screenUV'] : []),
          ...(softParticles ? ['eyeDepth'] : []),
        ])
        assert.equal(s.parameters.width.stage, displacement ? 'both' : 'fragment')
        assert.equal(!!p.vertex, displacement)
        assert.equal(s.render.displacement, displacement ? 0.2 : 0)
      }
  assert.equal(variants.size, 8)
  for (const options of [
    { id: '' },
    { id: 'bad id' },
    { id: 'constructor' },
    { render: { queue: 0.5 } },
    { render: { queue: 5001 } },
    { render: { queue: -1 } },
  ]) {
    assert.throws(() => shockwaveProgram(options))
  }
  assert.throws(() => shockwaveProgram({ displacement: 'true' as never }), /boolean/)
  assert.throws(() => shockwaveProgram({ typo: 0 } as never), { path: '/options/typo' })
  assert.throws(() => shockwaveProgram({ alpha: 'blend' } as never), { path: '/options/alpha' })
  assert.throws(() => shockwaveProgram({ queue: 3000 } as never), { path: '/options/queue' })
  assert.throws(() => shockwaveProgram({ render: { displacement: 1 } } as never), {
    path: '/options/render/displacement',
  })
})

test('shockwave applies custom pipeline state without changing its feature graph or displacement', () => {
  const flags = { refraction: false, softParticles: false }
  const base = shockwaveProgram(flags)
  const program = shockwaveProgram({
    ...flags,
    render: {
      blend: { color: blendStates.straight.color, alpha: blendStates.max.alpha },
      side: 'back',
      queue: 4200,
      depthWrite: true,
      colorWrite: false,
      depthBias: { factor: 0.5, units: -1 },
    },
  })
  assert.equal(program.spec.variant, base.spec.variant)
  assert.equal(program.spec.render.displacement, 0.2)
  assert.equal(program.spec.render.queue, 4200)
  const material = program.create(context())
  assert.equal(material.blendSrc, SrcAlphaFactor)
  assert.equal(material.blendEquationAlpha, MaxEquation)
  assert.equal(material.side, BackSide)
  assert.equal(material.colorWrite, false)
  assert.equal(material.depthWrite, true)
  assert.equal(material.polygonOffsetUnits, -1)
  material.dispose()
  const opaque = shockwaveProgram({ render: { blend: 'opaque' } })
  assert.equal(opaque.spec.render.queue, 2000)
  assert.equal(opaque.spec.render.depthWrite, true)
  assert.equal(base.spec.render.queue, 3000)
  assert.equal(base.spec.render.depthWrite, false)
})

test('shockwave requests only selected scene resources and rejects missing samplers', () => {
  const full = shockwaveProgram()
  const color = { ...context(), sceneColor: () => vec4(1) }
  assert.throws(() => full.create(context()), { code: 'MISSING_SAMPLER', path: '/context/sceneColor' })
  assert.throws(() => full.create(color), { code: 'MISSING_SAMPLER', path: '/context/sampleSceneDepth' })
  assert.throws(() => full.create({ ...color, sceneDepth: float(3) }), { path: '/context/sampleSceneDepth' })
  const soft = shockwaveProgram({ refraction: false })
  assert.throws(() => soft.create(context()), { path: '/context/sampleSceneDepth' })
  soft.create({ ...context(), sceneDepth: float(3) }).dispose()
  shockwaveProgram({ softParticles: false }).create(color).dispose()
  const disabled = shockwaveProgram({ refraction: false, softParticles: false })
  const cache = createMaterialProgramCache()
  const withoutDepth = {
    ...context(),
    get sceneDepth(): never {
      throw Error('Unexpected depth read')
    },
  }
  cache.acquire(disabled, withoutDepth).release()
  const fields = { ...color, sampleSceneDepth: () => float(3) }
  assert.throws(() => full.create({ ...fields, sceneColor: () => vec3(1) } as never), {
    code: 'INVALID_SAMPLER',
    path: '/context/sceneColor',
  })
  assert.throws(() => full.create({ ...fields, sceneDepth: vec2(3) } as never), {
    code: 'INVALID_NODE',
    path: '/context/sceneDepth',
  })
  assert.throws(() => full.create({ ...fields, sampleSceneDepth: () => vec2(3) } as never), {
    code: 'INVALID_SAMPLER',
    path: '/context/sampleSceneDepth',
  })
  const first = cache.acquire(full, fields)
  const same = cache.acquire(shockwaveProgram(), fields)
  const changed = cache.acquire(full, { ...fields, sceneColor: () => vec4(0.7) })
  assert.equal(first.material, same.material)
  assert.notEqual(first.material, changed.material)
  assert.throws(
    () => cache.acquire(full, { ...fields, inputs: Object.defineProperty({}, 'gain', { value: float(2) }) }),
    { code: 'INVALID_INPUTS', path: '/inputs/gain' },
  )
  for (const lease of [first, same, changed]) lease.release()
  assert.equal(cache.stats.entries, 0)
  cache.dispose()
})

test('cache binds scene methods to their host and reuses only matching sampler receivers', () => {
  const cache = createMaterialProgramCache()
  const shared = context()
  class Host {
    color = vec4(0.5)
    distance = float(4)
    reads = { color: 0, depth: 0 }
    sceneColor() {
      this.reads.color++
      return this.color
    }
    sampleSceneDepth() {
      this.reads.depth++
      return this.distance
    }
  }
  const a = Object.assign(new Host(), shared)
  const b = Object.assign(new Host(), shared)
  assert.equal(a.sceneColor, b.sceneColor)
  assert.equal(a.sampleSceneDepth, b.sampleSceneDepth)
  for (const flags of [
    { refraction: true, softParticles: false },
    { refraction: false, softParticles: true },
    { refraction: false, softParticles: false },
  ]) {
    const program = shockwaveProgram(flags)
    const first = cache.acquire(program, a)
    const same = cache.acquire(shockwaveProgram(flags), a)
    const other = cache.acquire(program, b)
    assert.equal(first.material, same.material)
    assert.equal(first.material !== other.material, flags.refraction || flags.softParticles)
    for (const lease of [first, same, other]) lease.release()
  }
  assert.deepEqual(a.reads, { color: 1, depth: 1 })
  assert.deepEqual(b.reads, a.reads)
  assert.equal(cache.stats.entries, 0)
  cache.dispose()
})

test('transmission cache binds the scene receiver and observes sampler replacement', () => {
  const cache = createMaterialProgramCache()
  const program = createBsdfProgram({
    format: 'threert.material-bsdf/1',
    base: {
      color: [1, 0.9, 0.8],
      roughness: 0.18,
      metalness: 0,
      ior: 1.5,
      transmission: 0.8,
      thickness: 0.25,
    },
    layers: [],
  })
  class Host {
    color = vec4(0.5)
    sceneColor() {
      return this.color
    }
  }
  const shared = context()
  const a = Object.assign(new Host(), shared),
    b = Object.assign(new Host(), shared)
  assert.equal(a.sceneColor, b.sceneColor)
  const first = cache.acquire(program, a)
  const same = cache.acquire(program, a)
  const other = cache.acquire(program, b)
  const native = cache.acquire(program, shared)
  a.sceneColor = () => vec4(0.2)
  const changed = cache.acquire(program, a)
  assert.equal(first.material, same.material)
  assert.equal(new Set([first, other, native, changed].map(x => x.material)).size, 4)
  for (const lease of [first, same, other, native, changed]) lease.release()
  assert.equal(cache.stats.entries, 0)
  cache.dispose()
})

test('shockwave accepts live scalar and vector expressions and isolates each material', () => {
  const p = shockwaveProgram({
    id: 'ripple',
    render: { queue: 3100 },
    refraction: false,
    softParticles: false,
  })
  const progress = uniform(0.2)
  const input = { ...context(), inputs: { progress, color: vec3(1, 0.4, 0.25), height: float(0.05) } }
  const a = p.create(input),
    b = p.create(context())
  assert.ok(a instanceof MeshBasicNodeMaterial)
  assert.equal(a.name, 'ripple')
  assert.equal(a.blending, CustomBlending)
  assert.equal(a.blendSrc, SrcAlphaFactor)
  assert.equal(a.blendSrcAlpha, OneFactor)
  assert.equal(a.blendDst, OneMinusSrcAlphaFactor)
  assert.equal(a.blendDstAlpha, OneMinusSrcAlphaFactor)
  assert.equal(a.side, DoubleSide)
  assert.equal(a.forceSinglePass, true)
  assert.equal(a.depthFunc, LessEqualDepth)
  assert.equal(a.transparent, true)
  assert.equal(a.depthTest, true)
  assert.equal(a.depthWrite, false)
  assert.equal(a.positionNode, null)
  assert.ok(a.maskShadowNode)
  assert.ok(p.vertex?.(input).isNode)
  assert.notEqual(a.colorNode, b.colorNode)
  const graph = a.colorNode
  progress.value = 0.9
  assert.equal(a.colorNode, graph)
  a.dispose()
  b.dispose()
  assert.throws(() => p.create({ ...context(), inputs: { color: vec2(1) } }), { path: '/inputs/color' })
  assert.throws(() => p.create({ ...context(), inputs: { gain: vec3(1) } }), { path: '/inputs/gain' })
  assert.throws(() => p.create({ ...context(), inputs: { unknown: float(0) } }), { path: '/inputs/unknown' })
  assert.throws(
    () =>
      shockwaveProgram({ refraction: false }).create({
        ...context(),
        inputs: { distortion: float(0.1) },
      }),
    { path: '/inputs/distortion' },
  )
})
