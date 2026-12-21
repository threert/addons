import type { GpuParticlePool } from '../../src/webgpu/pool/index.ts'

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
export function near(x: number, y: number, epsilon = 1e-5) {
  check(Math.abs(x - y) <= epsilon, 'Expected ' + y + ', got ' + x)
}

/** Test-only mapping after a submission. Also verify the four native
 * indirect words, independently of the optional readStats helper. */
export async function read(device: GPUDevice, pool: GpuParticlePool, count: number) {
  const size = pool.layout.stride * count
  const staging = device.createBuffer({
    size: size + 16,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
  try {
    const encoder = device.createCommandEncoder()
    encoder.copyBufferToBuffer(pool.buffers.indirect, 0, staging, 0, 16)
    if (size) encoder.copyBufferToBuffer(pool.buffers.particles, 0, staging, 16, size)
    device.queue.submit([encoder.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    const bytes = staging.getMappedRange(),
      args = new Uint32Array(bytes, 0, 4)
    check(args[0] === 6 && args[1] === count && !args[2] && !args[3], 'Wrong indirect draw ' + args)
    return new Float32Array(bytes.slice(16))
  } finally {
    staging.destroy()
  }
}

export function monitor() {
  const buffer = GPUBuffer.prototype,
    queue = GPUQueue.prototype,
    device = GPUDevice.prototype,
    pass = GPURenderPassEncoder.prototype
  const create = device.createBuffer,
    destroy = buffer.destroy,
    map = buffer.mapAsync,
    write = queue.writeBuffer,
    draw = pass.drawIndirect
  const live = new Set<GPUBuffer>()
  // r188 initializes storage with one aligned zero upload instead of mappedAtCreation.
  const fresh = new WeakSet<GPUBuffer>()
  const totals = {
    initializedBytes: 0,
    created: 0,
    destroyed: 0,
    indirectDraws: 0,
    maps: 0,
    productionMaps: 0,
    uploaded: 0,
    stateBytes: 0,
    submissions: 0,
  }
  device.createBuffer = function (descriptor) {
    const b = create.call(this, descriptor)
    if (b.label.startsWith('VFX pool | ')) {
      live.add(b)
      if (b.label === 'VFX pool | particles' && !descriptor.mappedAtCreation) fresh.add(b)
      totals.created++
    }
    return b
  }
  buffer.destroy = function () {
    if (live.delete(this)) totals.destroyed++
    destroy.call(this)
  }
  buffer.mapAsync = function (...args) {
    totals.maps++
    return map.apply(this, args)
  }
  queue.writeBuffer = function (b, offset, data, start = 0, length) {
    if (live.has(b)) {
      const unit = 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1
      const bytes = length === undefined ? data.byteLength - start * unit : length * unit
      totals.uploaded += bytes
      if (
        fresh.delete(b) &&
        offset === 0 &&
        start === 0 &&
        bytes === b.size &&
        data instanceof Uint8Array &&
        data.every(x => x === 0)
      ) {
        totals.initializedBytes += bytes
      } else if (b.label !== 'VFX pool | input' && b.label !== 'VFX pool | indirect')
        totals.stateBytes += bytes
    }
    write.call(this, b, offset, data, start, length)
  }
  pass.drawIndirect = function (b, offset) {
    if (live.has(b)) totals.indirectDraws++
    draw.call(this, b, offset)
  }
  function submit(pool: GpuParticlePool, ...args: Parameters<GpuParticlePool['update']>) {
    const { maps, uploaded } = totals
    const result = pool.update(...args)
    totals.productionMaps += totals.maps - maps
    totals.submissions++
    check(!totals.productionMaps && !totals.stateBytes, 'Unexpected host particle traffic')
    check(result.uploadedBytes === totals.uploaded - uploaded, 'Upload telemetry mismatch')
    return result
  }
  function restore() {
    device.createBuffer = create
    buffer.destroy = destroy
    buffer.mapAsync = map
    queue.writeBuffer = write
    pass.drawIndirect = draw
  }
  return { live, totals, submit, restore }
}
export type Audit = ReturnType<typeof monitor>
