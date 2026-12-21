/// <reference types="@webgpu/types" />
import * as T from 'three/webgpu'
import { float, normalWorldGeometry, positionWorld, uniform, uv, vec3, vec4 } from 'three/tsl'
import { MaterialError, blendStates } from '@threert/materials/catalog'
import { MaterialProgramCache, createMaterialProgram } from '@threert/materials/programs'
import { MaterialTextures, type MaterialContext, type MaterialTextureSlot } from '@threert/materials'

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

// Count real WebGPU calls on the test device during warm-up and live changes.
function counter(device: GPUDevice) {
  const counts = { modules: 0, pipelines: 0 }
  const methods = ['createShaderModule', 'createRenderPipeline', 'createRenderPipelineAsync'] as const
  for (const key of methods) {
    check(!Object.hasOwn(device, key), 'Device already instrumented')
    const original = device[key]
    Object.defineProperty(device, key, {
      configurable: true,
      value(...args: unknown[]) {
        counts[key === 'createShaderModule' ? 'modules' : 'pipelines']++
        return Reflect.apply(original, device, args)
      },
    })
  }
  return {
    counts,
    dispose() {
      for (const key of methods) Reflect.deleteProperty(device, key)
    },
  }
}

const width = 128,
  height = 64
const plane = new T.PlaneGeometry(2, 2)
const pixels = width * height
function sum(data: Float32Array, channel: number, from = 0, to = width) {
  let total = 0
  for (let y = 0; y < height; y++)
    for (let x = from; x < to; x++) total += data[4 * (y * width + x) + channel]
  return total
}
function equal(a: Float32Array, b: Float32Array, label: string) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw new Error(label + ' differs at ' + i)
}

export async function run() {
  const renderer = new T.WebGPURenderer({ alpha: true, antialias: false })
  renderer.setSize(width, height, false)
  await renderer.init()
  check('isWebGPUBackend' in renderer.backend, 'WebGPU required')
  const device = (renderer.backend as unknown as { device: GPUDevice }).device
  const { vendor, architecture, isFallbackAdapter } = device.adapterInfo
  check(!isFallbackAdapter, 'Hardware adapter required')
  device.onuncapturederror = event => console.error(event.error.message)
  const stats = counter(device)
  const target = new T.RenderTarget(width, height, { type: T.HalfFloatType })
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10)
  camera.position.z = 2
  renderer.setClearColor(0x000000, 0)
  const images: T.DataTexture[] = []
  let hostDisposals = 0,
    frames = 0
  function image(space: T.ColorSpace, ...levels: number[]) {
    const bytes = new Uint8Array(levels.flatMap(v => [v, v, v, 255]))
    const map = new T.DataTexture(bytes, levels.length, 1)
    map.addEventListener('dispose', () => {
      hostDisposals++
    })
    map.colorSpace = space
    map.needsUpdate = true
    images.push(map)
    return map
  }
  const white = image(T.SRGBColorSpace, 255)
  const gray = image(T.SRGBColorSpace, 128)
  const black = image(T.SRGBColorSpace, 0)
  const full = image(T.NoColorSpace, 255)
  const zero = image(T.NoColorSpace, 0)
  const split = image(T.NoColorSpace, 127, 128)
  const quarter = image(T.NoColorSpace, 64)
  const low = image(T.LinearSRGBColorSpace, 64)
  const high = image(T.LinearSRGBColorSpace, 192)
  // The catalog consumes the supplied UV exactly once, even for transformed images.
  split.offset.x = 1
  const maps = new MaterialTextures({ stone: white, holes: full, a: low, b: low })
  const other = new MaterialTextures({ stone: white, holes: full })
  const config = { textures: { albedoMap: 'stone', maskMap: 'holes' } }
  const source = { type: 'RockMaterial@1', inputs: {} }
  const program = createMaterialProgram(source, config, maps)
  const cache = new MaterialProgramCache()
  const tint = uniform(new T.Vector3(0.72, 0.43, 0.32))
  const context: MaterialContext = {
    uv: uv(),
    inputs: { tint },
    normal: normalWorldGeometry,
    tint: vec4(1),
    position: positionWorld,
    view: vec3(0, 0, 1),
    time: float(0),
    depth: float(2),
  }
  const solid = cache.acquire(program, context)
  const baseline = cache.acquire(createMaterialProgram(source, config, other), context)
  const blend = cache.acquire(
    createMaterialProgram(source, { ...config, render: { blend: blendStates.straight } }, maps),
    context,
  )
  const material = solid.material
  const { colorNode, maskNode, version } = material
  check(
    material !== baseline.material && maskNode && maskNode === material.maskShadowNode,
    'Scope or cutout lost',
  )
  const mesh = new T.Mesh(plane, material)
  scene.add(mesh, new T.AmbientLight(0xffffff, Math.PI))

  const masks = new MaterialTextures({ cut: full })
  const noPorts = { ...context, inputs: {} }
  const textures = { maskMap: 'cut' }
  const lace = createMaterialProgram(
    { type: 'FabricMaterial@1', inputs: { preset: 'lace' } },
    { textures },
    masks,
  ).create(noPorts)
  const dissolve = createMaterialProgram(
    { type: 'DissolveMaterial@1', inputs: {} },
    { textures },
    masks,
  ).create(noPorts)
  const transparent = createMaterialProgram(
    { type: 'DissolveMaterial@1', inputs: { progress: 0 } },
    { textures, render: { blend: blendStates.straight } },
    masks,
  ).create(noPorts)

  // Two distinct IDs start with the same image. The builder must keep both
  // uniforms independent when either resource is replaced after compilation.
  const expression = new T.MeshBasicNodeMaterial()
  const slot = (resource: string): MaterialTextureSlot => ({
    type: 'texture2d',
    stage: 'fragment',
    resource,
    colorSpace: 'linear-srgb',
  })
  const lease = maps.acquire({ first: slot('a'), second: slot('b') })
  const p = uv()
  expression.colorNode = vec3(lease.sample('first', p).r, lease.sample('second', p).g, 0)
  lease.attach(expression)
  async function draw(current: T.NodeMaterial) {
    mesh.material = current
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    const read = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
    check(read instanceof Uint16Array && read.length === pixels * 4, 'Expected RGBA16F')
    const frame = Float32Array.from(read, v => T.DataUtils.fromHalfFloat(v))
    check(frame.every(Number.isFinite), 'Non-finite sample')
    frames++
    return frame
  }
  try {
    const original = await draw(material)
    equal(await draw(baseline.material), original, 'Initial instances')
    await draw(blend.material)
    const fabric = await draw(lace)
    check(sum(fabric, 3) > 10, 'Missing fabric before mask')
    const nativeCut = await draw(dissolve)
    check(sum(nativeCut, 3) > 10 && sum(nativeCut, 3) < pixels, 'Native cutout missing')
    await draw(transparent)
    const shared = await draw(expression)
    check(sum(original, 3) === pixels && sum(original, 0) > 500, 'Missing original surface')
    check(sum(shared, 0) === sum(shared, 1) && sum(shared, 0) > 1000, 'Initial alias mismatch')
    const warm = { ...stats.counts }
    check(warm.modules > 0 && warm.pipelines > 0, 'Warm-up was not measured')

    // r188 reflects ambient light on dielectric surfaces. Subtract its specular
    // contribution at zero albedo before comparing the diffuse transfer curve.
    maps.set('stone', black)
    const reflected = sum(await draw(material), 0)
    maps.set('stone', gray)
    const dimmed = await draw(material)
    const srgb = (sum(dimmed, 0) - reflected) / (sum(original, 0) - reflected)
    const reference = ((128 / 255 + 0.055) / 1.055) ** 2.4
    check(Math.abs(srgb - reference) < 0.002, 'sRGB decode ratio ' + srgb)
    equal(await draw(baseline.material), original, 'Independent table modified')
    const same = cache.acquire(program, context)
    check(same.material === material && maps.stats.references === 3, 'Rebind split the cache')
    same.release()
    let rejected = ''
    try {
      maps.setMany({ holes: split, stone: full })
    } catch (error) {
      if (!(error instanceof MaterialError)) throw error
      rejected = error.path
    }
    check(rejected === '/resources/stone/colorSpace', 'Missing replacement diagnostic')
    equal(await draw(material), dimmed, 'Rejected edit changed the image')

    maps.setMany({ stone: white, holes: split })
    const clipped = await draw(material)
    const hidden = sum(clipped, 3, 0, width / 2)
    const visible = sum(clipped, 3, width / 2)
    check(hidden === 0 && visible === pixels / 2, 'Cutout coverage ' + hidden + ', ' + visible)
    maps.set('holes', quarter)
    const opacity = sum(await draw(blend.material), 3) / pixels
    check(Math.abs(opacity - 64 / 255) < 0.001, 'Unexpected straight alpha ' + opacity)
    check(sum(await draw(material), 3) === 0, 'Opaque mask did not clip')
    masks.set('cut', zero)
    check(sum(await draw(lace), 0) === 0, 'Fabric retained color through a fully masked texel')
    masks.set('cut', quarter)
    const blendedCut = sum(await draw(transparent), 3) / pixels
    check(Math.abs(blendedCut - opacity) < 0.001, 'Blended dissolve lost fractional coverage')
    masks.set('cut', split)
    const combined = await draw(dissolve)
    const remaining = sum(combined, 3)
    check(
      remaining > 0 && remaining === sum(nativeCut, 3, width / 2) && sum(combined, 3, 0, width / 2) === 0,
      'Mask did not intersect the native dissolve',
    )
    maps.set('holes', full)
    equal(await draw(material), original, 'Recovery after cutout')

    tint.value.set(0.1, 0.2, 0.9)
    const changed = await draw(material)
    check(sum(changed, 2) > 1.5 * sum(original, 2), 'Live internal color ignored')
    tint.value.set(0.72, 0.43, 0.32)
    maps.set('a', high)
    const separated = await draw(expression)
    const alias = [sum(separated, 0), sum(separated, 1)].map(v => v / pixels)
    check(
      Math.abs(alias[0] - 192 / 255) < 0.001 && Math.abs(alias[1] - 64 / 255) < 0.001,
      'Independent resources merged ' + alias,
    )
    maps.set('a', low)
    equal(await draw(expression), shared, 'Alias recovery')
    maps.dispose()
    equal(await draw(material), original, 'Closed scope invalidated a live draw')
    check(
      version === material.version && colorNode === material.colorNode && maskNode === material.maskNode,
      'Material graph was rebuilt',
    )
    const live = {
      modules: stats.counts.modules - warm.modules,
      pipelines: stats.counts.pipelines - warm.pipelines,
    }
    check(!live.modules && !live.pipelines, 'Live edit recompiled ' + JSON.stringify(live))
    await device.queue.onSubmittedWorkDone()
    expression.dispose()
    for (const pass of [lace, dissolve, transparent]) pass.dispose()
    masks.dispose()
    blend.release()
    solid.release()
    baseline.release()
    other.dispose()
    check(
      !cache.stats.entries &&
        !maps.stats.references &&
        !other.stats.references &&
        !masks.stats.references &&
        !hostDisposals,
      'Texture or draw lifetime mismatch',
    )
    return {
      adapter: { vendor, architecture, isFallbackAdapter },
      frames,
      pixels,
      warm,
      live,
      srgb,
      opacity,
      hidden,
      visible,
      alias,
      rejected,
      blendedCut,
      remaining,
      cache: cache.stats,
      references: maps.stats.references,
      hostDisposals,
    }
  } finally {
    stats.dispose()
    if (!lease.released) expression.dispose()
    if (!masks.stats.disposed) for (const pass of [lace, dissolve, transparent]) pass.dispose()
    masks.dispose()
    blend.release()
    solid.release()
    baseline.release()
    maps.dispose()
    other.dispose()
    cache.dispose()
    for (const map of images) map.dispose()
    plane.dispose()
    target.dispose()
    renderer.dispose()
  }
}
