import assert from 'node:assert/strict'
import test from 'node:test'
import * as T from 'three/webgpu'
import { float, positionGeometry, uniform, uv, vec3, vec4 } from 'three/tsl'
import WebGPUPipelineUtils from 'three/src/renderers/webgpu/utils/WebGPUPipelineUtils.js'
import {
  blendFactors,
  blendOperations,
  blendStates,
  depthComparisons,
  materialRenderState,
} from '../../src/material-contract.generated.ts'
import { validateRenderState } from '../../src/render-state.ts'
import { applyRenderState } from '../../src/webgpu/render-state.ts'
import { claimMaterial } from '../../src/webgpu/material-view.ts'
import { universalProgram } from '../../src/webgpu/materials/universal.ts'
import { looks, names } from '../universal-program/fixtures.mjs'

// Exercise Three's actual WebGPU translation on the CPU. Capture the descriptor at
// the GPUDevice boundary before Three resets and reuses it for the next draw.
function pipeline(material, { samples = 4, reversedDepthBuffer = false } = {}) {
  let descriptor
  const device = {
    createPipelineLayout() {
      return {}
    },
    pushErrorScope() {},
    async popErrorScope() {
      return null
    },
    createRenderPipeline(value) {
      descriptor = structuredClone(value)
    },
  }
  const utils = {
    getCurrentColorFormat: () => 'rgba16float',
    getCurrentDepthStencilFormat: () => 'depth24plus',
    getPrimitiveTopology: () => 'triangle-list',
    getStripIndexFormat: () => undefined,
    getSampleCountRenderContext: () => samples,
  }
  const three = new WebGPUPipelineUtils({
    device,
    parameters: { reversedDepthBuffer },
    get: () => ({ module: {} }),
    utils,
    attributeUtils: { getVertexBufferLayout: () => [] },
  })
  three.createRenderPipeline(
    {
      material,
      pipeline: {},
      object: { isMesh: true, matrixWorld: new T.Matrix4() },
      context: { textures: null, depth: true, stencil: false },
      getBindings: () => [],
    },
    null,
  )
  return descriptor
}

test('Three emits the exact independent color and alpha factors and operations', () => {
  const material = new T.MeshBasicNodeMaterial()
  try {
    for (const operation of blendOperations) {
      const names = operation === 'min' || operation === 'max' ? ['one'] : blendFactors
      for (const srcFactor of names)
        for (const dstFactor of names) {
          const color = { operation, srcFactor, dstFactor }
          const alpha = {
            operation: operation === 'add' ? 'reverse-subtract' : 'add',
            srcFactor: dstFactor,
            dstFactor: srcFactor,
          }
          for (const blend of [
            { color, alpha },
            { alpha: color, color: alpha },
          ]) {
            const state = materialRenderState({ blend, coverage: 'alpha', depthWrite: false })
            assert.equal(applyRenderState(material, state), material)
            assert.equal(material.transparent, true)
            assert.equal(material.blending, T.CustomBlending)
            assert.deepEqual(pipeline(material).fragment.targets[0].blend, blend)
          }
        }
    }
  } finally {
    material.dispose()
  }
})

test('depth test, independent writes, offset, coverage and cull mode reach WebGPU', () => {
  const material = new T.MeshBasicNodeMaterial()
  try {
    for (const depthTest of [false, ...depthComparisons]) {
      const state = materialRenderState({
        depthTest,
        depthWrite: true,
        colorWrite: false,
        depthBias: { factor: -1.25, units: 3 },
        coverage: 'alpha-to-coverage',
        side: 'double',
      })
      applyRenderState(material, state)
      const { depthStencil, fragment, multisample, primitive } = pipeline(material)
      assert.equal(material.depthTest, depthTest !== false)
      assert.equal(depthStencil.depthCompare, depthTest || 'always')
      assert.equal(depthStencil.depthWriteEnabled, true)
      assert.equal(depthStencil.depthBias, 3)
      assert.equal(depthStencil.depthBiasSlopeScale, -1.25)
      assert.equal(primitive.cullMode, 'none')
      assert.equal(fragment.targets[0].writeMask, 0)
      assert.equal(multisample.alphaToCoverageEnabled, true)
      assert.equal(pipeline(material, { samples: 1 }).multisample.alphaToCoverageEnabled, false)
    }
    const reversed = pipeline(material, { reversedDepthBuffer: true }).depthStencil
    assert.equal(reversed.depthBias, -3)
    assert.equal(reversed.depthBiasSlopeScale, 1.25)
    for (const side of ['front', 'back']) {
      applyRenderState(material, materialRenderState({ side, depthWrite: false }))
      const { depthStencil, fragment, multisample, primitive } = pipeline(material)
      assert.equal(primitive.cullMode, 'back')
      assert.equal(primitive.frontFace, side === 'front' ? 'ccw' : 'cw')
      assert.equal(material.polygonOffset, false)
      assert.equal(material.polygonOffsetUnits, 0)
      assert.equal(material.polygonOffsetFactor, 0)
      assert.equal(depthStencil.depthBias, undefined)
      assert.equal(depthStencil.depthWriteEnabled, false)
      assert.equal(fragment.targets[0].writeMask, 15)
      assert.equal(multisample.alphaToCoverageEnabled, false)
    }
  } finally {
    material.dispose()
  }
})

test('claim applies authoritative state once per owner and preserves the original RGBA graph', () => {
  const material = new T.MeshBasicNodeMaterial()
  const fragment = vec4(0.4, 0.3, 0.2, 0.75)
  material.fragmentNode = fragment
  material.blending = T.CustomBlending
  material.blendSrc = material.blendDst = T.OneFactor
  material.premultipliedAlpha = true
  const additive = materialRenderState({
    blend: blendStates.additive,
    coverage: 'alpha',
    side: 'double',
    depthWrite: false,
  })
  const opaque = materialRenderState()
  try {
    claimMaterial(material, { id: 'Glow', render: additive })
    assert.equal(material.fragmentNode, fragment)
    assert.equal(material.premultipliedAlpha, false)
    assert.equal(material.forceSinglePass, true)
    assert.throws(() => claimMaterial(material, { id: 'Other', render: opaque }), /reused an active instance/)
    assert.deepEqual(pipeline(material).fragment.targets[0].blend, blendStates.additive)
    material.dispose()
    claimMaterial(material, { id: 'Other', render: opaque })
    assert.equal(material.fragmentNode, fragment)
    assert.equal(material.transparent, false)
    assert.equal(material.blending, T.NoBlending)
    assert.equal(pipeline(material).fragment.targets[0].blend, undefined)
  } finally {
    material.dispose()
  }
})

test('reapplying a factory state does not invalidate its graph or invent a cutout threshold', () => {
  const material = new T.MeshBasicNodeMaterial()
  const cutout = materialRenderState({ coverage: 'cutout' })
  material.alphaTest = 0.27
  try {
    applyRenderState(material, cutout)
    const version = material.version
    claimMaterial(material, { id: 'Cloth', render: structuredClone(cutout) })
    assert.equal(material.version, version)
    assert.equal(material.alphaTest, 0.27)
    assert.equal(material.alphaToCoverage, false)
    assert.equal(material.transparent, false)
    material.depthFunc = T.GreaterDepth
    applyRenderState(material, cutout)
    assert.equal(material.depthFunc, T.LessEqualDepth)
    assert.equal(material.version, version + 1)
  } finally {
    material.dispose()
  }
})

test('Universal produces identical WGSL for changed uniforms, texture IDs and fixed state', async () => {
  const shell = looks.find(d => d.id === 'M_FX_Qigong_Shell')
  const maps = new Map([...names, 'alternate.png'].map(id => [id, new T.Texture()]))
  const geometry = new T.PlaneGeometry()
  const camera = new T.PerspectiveCamera(),
    scene = new T.Scene()
  // CPU-only WGSL generation with baseline features and no device bind-group cache.
  const renderer = new T.WebGPURenderer({ canvas: { width: 1, height: 1, style: {} } })
  renderer.hasFeature = () => false
  renderer._bindings = undefined
  function build(look, bound = true) {
    const program = universalProgram(look, maps)
    const inputs = bound
      ? Object.fromEntries(
          Object.entries(program.spec.parameters).map(([key, p]) => [
            key,
            uniform(p.type === 'vec3' ? new T.Vector3(...p.default) : p.default),
          ]),
        )
      : {}
    const context = {
      time: uniform(0.5),
      uv: uv(),
      tint: vec4(1),
      position: positionGeometry,
      normal: vec3(0, 0, 1),
      view: vec3(0.3, 0, 0.6),
      depth: float(2),
      sceneDepth: float(2.35),
      inputs,
    }
    const material = claimMaterial(program.create(context), program.spec)
    try {
      material.positionNode = program.vertex?.(context) ?? positionGeometry
      const mesh = new T.Mesh(geometry, material)
      const builder = new T.WGSLNodeBuilder(mesh, renderer)
      Object.assign(builder, { scene, camera, material })
      builder.context.material = material
      builder.build()
      return { variant: program.spec.variant, vertex: builder.vertexShader, fragment: builder.fragmentShader }
    } finally {
      material.dispose()
    }
  }
  try {
    const original = build(shell)
    assert.match(original.vertex, /@vertex/)
    assert.match(original.fragment, /@fragment/)
    const other = structuredClone(shell)
    other.id = 'Alternate'
    other.vertex.amount = 0.125
    other.intensity = 0.2
    other.textures.main = 'alternate.png'
    other.blend = shell.blend === 'add' ? 'over' : 'add'
    other.depthTest = shell.depthTest === 'always' ? 'lequal' : 'always'
    assert.deepEqual(build(other), original)
    other.main.polar = !shell.main.polar
    const changed = build(other)
    assert.notEqual(changed.variant, original.variant)
    assert.notEqual(changed.fragment, original.fragment)
    for (const bound of [false, true]) {
      const groups = new Map()
      for (const look of looks) {
        const shader = build(look, bound)
        const example = groups.get(shader.variant)
        if (example) assert.deepEqual(shader, example, look.id + ' diverged from variant ' + shader.variant)
        else groups.set(shader.variant, shader)
      }
      assert(groups.size < looks.length)
    }
    assert.equal(renderer.initialized, false)
  } finally {
    geometry.dispose()
    for (const map of maps.values()) map.dispose()
    await renderer.dispose()
  }
})

test('invalid render descriptors fail at the source pointer before any material mutation', () => {
  const material = new T.MeshBasicNodeMaterial()
  const original = material.version
  const { color, alpha } = blendStates.straight
  const resource = { id: 'image', kind: 'texture', owner: 'library', description: '' }
  const cases = [
    [['colorSpace'], 'srgb'],
    [['blend'], 'additive'],
    [['blend'], 'source-over'],
    [['blend', 'alpha'], undefined],
    [['blend', 'color', 'operation'], 'screen'],
    [['blend', 'alpha', 'dstFactor'], 'constant'],
    [['blend', 'color', 'srcFactor'], 'src-color'],
    [['blend', 'color', 'a/b~'], 'one'],
    [['coverage'], 'masked'],
    [['coveragePresets'], undefined],
    [['coveragePresets', 0], ''],
    [['side'], 'both'],
    [['depthTest'], true],
    [['depthTest'], 'lequal'],
    [['depthWrite'], 1],
    [['colorWrite'], undefined],
    [['localTime'], 'false'],
    [['depthBias'], undefined],
    [['depthBias', 'units'], -2147483649],
    [['depthBias', 'units'], 2147483648],
    [['depthBias', 'units'], 0.5],
    [['depthBias', 'factor'], 1e50],
    [['depthBias', 'factor'], NaN],
    [['depthBias', 'clamp'], 0],
    [['queue'], 0.5],
    [['queue'], -1],
    [['queue'], 5001],
    [['displacement'], -1],
    [['displacement'], Infinity],
    [['resources'], null],
    [['resources', 0, 'kind'], 'sampler'],
    [['resources', 0, 'owner'], 'host'],
    [['resources', 0, 'description'], []],
    [['resources', 0, 'id'], ''],
  ]
  try {
    for (const units of [-2147483648, 2147483647]) {
      validateRenderState(materialRenderState({ depthBias: { units, factor: 3.4028234663852886e38 } }))
    }
    for (const [path, value] of cases) {
      const render = structuredClone(
        materialRenderState({
          blend: { color, alpha },
          coveragePresets: ['mask'],
          depthBias: { factor: 2, units: -1 },
          resources: [resource],
        }),
      )
      const holder = path.slice(0, -1).reduce((object, key) => object[key], render)
      holder[path.at(-1)] = value
      const suffix = path.map(part => '/' + String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('')
      assert.throws(() => validateRenderState(render, '/programs/9/render'), {
        pointer: '/programs/9/render' + suffix,
      })
      assert.throws(() => applyRenderState(material, render), { pointer: '/render' + suffix })
      assert.equal(material.version, original)
      assert.equal(material.blending, T.NormalBlending)
    }
    for (const operation of ['min', 'max'])
      for (const channel of ['color', 'alpha']) {
        for (const factor of ['srcFactor', 'dstFactor']) {
          const blend = {
            ...blendStates.max,
            [channel]: { ...blendStates.max[channel], operation, [factor]: 'zero' },
          }
          assert.throws(() => validateRenderState(materialRenderState({ blend })), {
            pointer: '/render/blend/' + channel + '/' + factor,
          })
        }
      }
    for (const key of Object.keys(materialRenderState())) {
      const render = materialRenderState()
      delete render[key]
      assert.throws(() => validateRenderState(render), { pointer: '/render/' + key })
    }
  } finally {
    material.dispose()
  }
})
