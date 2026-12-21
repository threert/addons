/// <reference types="@webgpu/types" />
import { instantiate } from '../src/factory.ts'
import * as T from 'three/webgpu'
import {
  Fn,
  attribute,
  instanceIndex,
  normalWorldGeometry,
  positionView,
  positionWorld,
  storage,
  uint,
  uniform,
  uv,
  varying,
  vec3,
} from 'three/tsl'
import { blendStates, catalog, type MaterialId } from '@threert/materials/catalog'
import { createMaterialProgram, MaterialProgramCache } from '@threert/materials/programs'
import { type MaterialContext } from '@threert/materials'

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const width = 256,
  height = 128
const lut = Float32Array.from({ length: 65536 }, (_, value) => T.DataUtils.fromHalfFloat(value))
const display = Uint8Array.from(lut, v => {
  const t = Math.max(0, Math.min(v, 1))
  return Math.round(255 * (t <= 0.0031308 ? 12.92 * t : 1.055 * t ** (1 / 2.4) - 0.055))
})
function compare(actual: Uint16Array, left: Uint16Array, right = left) {
  let changed = 0,
    above = 0,
    maximum = 0,
    squared = 0,
    srgb = 0,
    displayed = 0
  for (let i = 0; i < actual.length; i += 4) {
    const expected = (i / 4) % width < width / 2 ? left : right
    let pixel = 0,
      levels = 0
    for (let j = i; j < i + 3; j++) {
      const error = Math.abs(lut[actual[j]] - lut[expected[j]])
      levels = Math.max(levels, Math.abs(display[actual[j]] - display[expected[j]]))
      pixel = Math.max(pixel, error)
      squared += error * error
    }
    srgb = Math.max(srgb, levels)
    if (levels) displayed++
    if (pixel > 0) changed++
    if (pixel >= 1 / 1024) above++
    maximum = Math.max(maximum, pixel)
  }
  return { changed, above, maximum, srgb, displayed, rms: Math.sqrt(squared / (width * height * 3)) }
}

export async function run() {
  const renderer = new T.WebGPURenderer({ antialias: false })
  await renderer.init()
  const device = (renderer.backend as unknown as { device: GPUDevice }).device
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  check('isWebGPUBackend' in renderer.backend && !isFallbackAdapter, 'Physical WebGPU adapter required')
  device.onuncapturederror = event => console.error(event.error.message)
  renderer.setSize(width, height, false)
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const scene = new T.Scene()
  scene.background = new T.Color(0x182b42)
  const camera = new T.OrthographicCamera(-2, 2, 1, -1, 0.1, 20)
  camera.position.z = 5
  const lamp = new T.DirectionalLight(0xffeed7, 3)
  lamp.position.set(-2, 1, 4)
  const fill = new T.DirectionalLight(0x679cff, 1.7)
  fill.position.set(1, 1, 1)
  scene.add(lamp, fill, new T.HemisphereLight(0xffffff, 0x756474, 0.5))
  // A colored, opaque background makes refractive index and optical thickness observable.
  const panel = new T.Mesh(new T.PlaneGeometry(6, 4), new T.MeshBasicNodeMaterial())
  panel.material.colorNode = vec3(uv().x.mul(58).sin().add(1).mul(0.3), uv().y.mul(0.45), 0.18)
  panel.position.z = -1.7
  scene.add(panel)
  const cache = new MaterialProgramCache()
  const table: Record<string, unknown> = {}
  let frames = 0,
    bindings = 0,
    maxError = 0,
    maxRms = 0,
    maxSrgb = 0
  let computePasses = 0,
    comparisons = 0,
    rawDifferent = 0,
    srgbDifferent = 0
  async function capture() {
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    const raw = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    check(raw instanceof Uint16Array && raw.length === width * height * 4, 'Expected RGBA16F')
    for (const value of raw) check(Number.isFinite(lut[value]), 'Non-finite color')
    frames++
    return raw
  }
  async function probe(type: MaterialId) {
    // At 128 pixels, the default physical scale correctly filters subpixel pores.
    const inputs: Record<string, number> =
      type === 'SkinMaterial@1' ? { millimetersPerUnit: 30, poreSize: 1.8 } : {}
    const source = { type, inputs }
    const native = instantiate[source.type](source.inputs)
    // Compare shading with the same pass policy. The standalone energy shell
    // otherwise draws back and front separately, while programs draw once.
    native.forceSinglePass = true
    const geometry = new T.SphereGeometry(0.83, 60, 48)
    const mesh = new T.InstancedMesh(geometry, native as T.NodeMaterial, 2)
    mesh.setMatrixAt(0, new T.Matrix4().makeTranslation(-1, 0, 0))
    mesh.setMatrixAt(1, new T.Matrix4().makeTranslation(1, 0, 0))
    scene.add(mesh)
    const program = createMaterialProgram(source)
    const { ports, parameters } = program.spec
    const time = uniform(0.73)
    native.time = time.value
    const tint = uniform(new T.Vector4(1, 1, 1, 1))
    const common = {
      time,
      tint,
      position: positionWorld,
      normal: normalWorldGeometry,
      view: vec3(0, 0, 1),
      uv: uv(),
      depth: positionView.z.negate(),
    }
    let stride = 0
    const layout = ports.map(name => {
      const { default: value } = parameters[name]
      const defaults = Array.isArray(value) ? ([...value] as number[]) : [Number(value)]
      const offset = stride
      stride += defaults.length
      return { name, offset, defaults }
    })
    const controls = layout.flatMap(({ defaults }) => defaults.map(value => uniform(value)))
    // Pack into at most three buffers. WebGPU guarantees eight vertex buffers
    // total, shared by the mesh, instance transforms and all custom attributes.
    const attrs = Array.from({ length: Math.ceil(stride / 4) }, (_, i) => {
      const a = new T.InstancedBufferAttribute(new Float32Array(8), 4)
      geometry.setAttribute('ports' + i, a)
      return a
    })
    const data = new T.StorageBufferAttribute(new Float32Array(2 * stride), 1)
    const count = 2 * stride
    const computed = new T.StorageBufferAttribute(count, 1)
    const sourceRows = storage(data, 'float', count).toReadOnly()
    const outputRows = storage(computed, 'float', count)
    const values = storage(computed, 'float', count).toReadOnly()
    // Swap the two rows on GPU. No intervening CPU read or material update.
    const swap = Fn(() => {
      const opposite = instanceIndex.add(uint(stride)).mod(uint(count))
      outputRows.element(instanceIndex).assign(sourceRows.element(opposite))
    })().compute(count)
    function bind(i: number, a: number, b: number) {
      const row = attrs[i >> 2]
      row.setComponent(0, i % 4, a)
      row.setComponent(1, i % 4, b)
      row.needsUpdate = true
      data.setX(i, a).setX(stride + i, b)
      data.needsUpdate = true
    }
    controls.forEach((n, i) => bind(i, n.value, n.value))
    const packed = attrs.map((_, i) => varying(attribute('ports' + i, 'vec4')).setInterpolation('flat'))
    const attributes = controls.map((_, i) => packed[i >> 2][(['x', 'y', 'z', 'w'] as const)[i % 4]])
    const stored = controls.map((_, i) =>
      varying(values.element(instanceIndex.mul(uint(stride)).add(uint(i)))).setInterpolation('flat'),
    )
    function context(nodes: readonly T.Node<'float'>[]): MaterialContext {
      return {
        ...common,
        inputs: Object.fromEntries(
          layout.map(({ name, offset: i, defaults }) => [
            name,
            defaults.length === 3 ? vec3(nodes[i], nodes[i + 1], nodes[i + 2]) : nodes[i],
          ]),
        ),
      }
    }
    const fromUniform = cache.acquire(program, context(controls))
    const fromAttribute = cache.acquire(program, context(attributes))
    const gpuContext = context(stored)
    const fromStorage = cache.acquire(program, gpuContext)
    const same = cache.acquire(createMaterialProgram(source), gpuContext)
    check(same.material === fromStorage.material, 'Failed to reuse equivalent graph')
    same.release()
    const bend = uniform(new T.Vector3())
    const shift = uniform(new T.Vector2())
    const particle = createMaterialProgram(source, { render: { blend: blendStates.straight } }).create({
      ...common,
      inputs: {},
      normal: normalWorldGeometry.add(bend).normalize(),
      uv: uv().add(shift),
    })
    const readings: Record<string, unknown> = {}
    async function draw(material: T.NodeMaterial) {
      mesh.material = material
      return capture()
    }
    try {
      for (const { name, offset, defaults } of layout) {
        const { min: floor, default: fallback } = parameters[name]
        // -180 and 180 degrees are the same textile orientation.
        const ceiling = name === 'weaveAngle' ? 37 : parameters[name].max
        check(floor !== undefined && ceiling !== undefined, 'Expected bounded port')
        // Distinct channels exercise packing across vec4 boundaries and detect swizzle errors.
        const lowerRow = defaults.length === 3 ? [floor, 0.18, ceiling] : [floor]
        const upperRow = defaults.length === 3 ? [ceiling, 0.84, floor] : [ceiling]
        const min = defaults.length === 3 ? lowerRow : floor
        const max = defaults.length === 3 ? upperRow : ceiling
        const update = (row: number[]) =>
          row.forEach((value, j) => {
            controls[offset + j].value = value
          })
        Reflect.set(native, name, min)
        const low = await draw(native)
        Reflect.set(native, name, max)
        const high = await draw(native)
        Reflect.set(native, name, fallback)
        const response = compare(high, low)
        update(lowerRow)
        const lower = compare(await draw(fromUniform.material), low)
        update(upperRow)
        const higher = compare(await draw(fromUniform.material), high)
        update(defaults)
        defaults.forEach((_, j) => bind(offset + j, lowerRow[j], upperRow[j]))
        const attr = compare(await draw(fromAttribute.material), low, high)
        renderer.compute(swap)
        computePasses++
        const fromGpu = compare(await draw(fromStorage.material), high, low)
        defaults.forEach((value, j) => bind(offset + j, value, value))
        bindings++
        const errors = [lower, higher, attr, fromGpu]
        check(response.above > 500, type + '/' + name + ' not observable')
        for (const error of errors) {
          comparisons++
          rawDifferent += error.changed
          srgbDifferent += error.displayed
          check(
            error.srgb <= 1 && error.rms < 0.001,
            type + '/' + name + ' native mismatch ' + JSON.stringify(error),
          )
        }
        const worst = Math.max(...errors.map(e => e.maximum))
        const rms = Math.max(...errors.map(e => e.rms))
        const srgb = Math.max(...errors.map(e => e.srgb))
        maxSrgb = Math.max(maxSrgb, srgb)
        maxError = Math.max(maxError, worst)
        maxRms = Math.max(maxRms, rms)
        readings[name] = {
          min,
          max,
          response: response.above,
          worst,
          rms,
          srgb,
          different: {
            uniform: lower.changed + higher.changed,
            attribute: attr.changed,
            storage: fromGpu.changed,
          },
        }
      }
      mesh.visible = false
      const empty = await capture()
      mesh.visible = true
      const white = await draw(particle)
      tint.value.set(0.35, 0.92, 0.61, 1)
      const color = compare(await draw(particle), white)
      tint.value.set(1, 1, 1, 0)
      const hidden = compare(await draw(particle), empty)
      tint.value.w = 1
      time.value += 0.47
      const clock = compare(await draw(particle), white)
      time.value = native.time
      bend.value.x = 0.75
      const normal = compare(await draw(particle), white)
      bend.value.x = 0
      shift.value.y = 0.225
      const texcoord = compare(await draw(particle), white)
      const visible = compare(white, empty)
      check(visible.above > 5000 && color.above > 5000 && hidden.maximum === 0, type + ' tint or alpha')
      check(normal.above > 5000, type + ' normal')
      check(texcoord.above > 500 === program.spec.requirements.attributes.includes('uv'), type + ' UV')
      check(clock.above > 500 === program.spec.render.localTime, type + ' clock')
      table[type] = {
        readings,
        tint: color.above,
        hidden: hidden.maximum,
        clock: clock.above,
        normal: normal.above,
        uv: texcoord.above,
        visible: visible.above,
      }
    } finally {
      scene.remove(mesh)
      fromUniform.release()
      fromAttribute.release()
      fromStorage.release()
      swap.dispose()
      native.dispose()
      particle.dispose()
      geometry.dispose()
      mesh.dispose()
    }
  }
  try {
    for (const entry of catalog) await probe(entry.id)
    await device.queue.onSubmittedWorkDone()
    check(cache.stats.references === 0 && cache.stats.entries === 0, 'Leaked graph')
    return {
      adapter: { vendor, architecture, isFallbackAdapter },
      target: 'RGBA16F',
      width,
      height,
      frames,
      bindings,
      computePasses,
      comparisons,
      pixelSamples: comparisons * width * height,
      rawDifferent,
      srgbDifferent,
      maxError,
      maxRms,
      maxSrgb,
      cache: cache.stats,
      table,
    }
  } finally {
    cache.dispose()
    panel.geometry.dispose()
    panel.material.dispose()
    target.dispose()
    renderer.dispose()
  }
}
