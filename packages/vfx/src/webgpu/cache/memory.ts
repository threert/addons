import { check, EffectError, fail } from '../../error.ts'
import { checked } from '../pool/device.ts'
import type { CacheLayout } from './layout.ts'
import type { BufferSource } from './location.ts'
import { prepareComparison } from './compare.ts'

export interface ReadRegion {
  readonly source: number
  readonly sourceOffset?: number
  readonly size: number
  readonly offset: number
}

export async function createStorage(device: GPUDevice, plan: CacheLayout, sources: readonly BufferSource[]) {
  const owned: GPUBuffer[] = [],
    pending = new Set<GPUBuffer>()
  let copiedBytes = 0,
    readbackBytes = 0,
    pendingBytes = 0,
    disposed = false
  function allocate(label: string, size: number, usage: GPUBufferUsageFlags, mappedAtCreation = false) {
    const buffer = device.createBuffer({ label: 'VFX cache | ' + label, size, usage, mappedAtCreation })
    owned.push(buffer)
    return buffer
  }
  function dispose() {
    if (disposed) return
    disposed = true
    for (const b of pending) b.destroy()
    pending.clear()
    pendingBytes = 0
    for (const b of owned) b.destroy()
    owned.length = 0
  }
  try {
    const { slots, diff } = await checked(device, async () => {
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
      const slots = Array.from({ length: plan.capacity + Number(plan.backupBytes > 0) }, (_, slot) =>
        plan.pages.map((size, index) => allocate('slot ' + slot + ' page ' + index, size, usage)),
      )
      const diff = await prepareComparison(device, plan, sources, allocate)
      return { slots, diff }
    })

    /** A preview first saves the current live state in a private slot. Submit
     * both directions together to establish one unambiguous queue boundary. */
    function transfer(save?: number, restore?: number) {
      try {
        const encoder = device.createCommandEncoder({ label: 'VFX cache | checkpoint' })
        for (const [i, r] of plan.regions.entries()) {
          const { buffer, pointer } = sources[i]
          check(buffer.mapState === 'unmapped', pointer, 'cannot capture or restore a mapped source buffer')
          if (save !== undefined) encoder.copyBufferToBuffer(buffer, 0, slots[save][r.page], r.offset, r.size)
          if (restore !== undefined)
            encoder.copyBufferToBuffer(slots[restore][r.page], r.offset, buffer, 0, r.size)
        }
        device.queue.submit([encoder.finish()])
      } catch (error) {
        if (error instanceof EffectError) throw error
        fail('/cache/device', 'could not submit simulation cache copies: ' + String(error))
      }
      copiedBytes += (Number(save !== undefined) + Number(restore !== undefined)) * plan.frameBytes
    }

    async function read<T>(
      size: number,
      encode: (encoder: GPUCommandEncoder, buffer: GPUBuffer) => void,
      decode: (bytes: ArrayBuffer) => T,
    ) {
      const path = '/cache/maxReadbackBytes'
      check(
        Number.isSafeInteger(size) && size > 0 && size <= device.limits.maxBufferSize,
        path,
        'snapshot exceeds device buffer limits',
      )
      check(
        size + pendingBytes <= plan.maxReadbackBytes,
        path,
        'read needs ' + size + ' bytes, ' + pendingBytes + ' already in flight',
      )
      let staging: GPUBuffer | undefined
      try {
        await checked(device, () => {
          staging = device.createBuffer({
            label: 'VFX cache | inspection',
            size,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          })
          pending.add(staging)
          pendingBytes += size
          const encoder = device.createCommandEncoder({ label: 'VFX cache | inspection' })
          encode(encoder, staging)
          device.queue.submit([encoder.finish()])
          readbackBytes += size
          return staging.mapAsync(GPUMapMode.READ)
        })
        check(staging && !disposed, '/cache', 'cache disposed during inspection')
        return decode(staging.getMappedRange())
      } catch (error) {
        if (error instanceof EffectError) throw error
        fail(
          disposed ? '/cache' : '/cache/read',
          disposed ? 'cache disposed during inspection' : 'inspection failed: ' + String(error),
        )
      } finally {
        if (staging && pending.delete(staging)) {
          pendingBytes -= size
          staging.destroy()
        }
      }
    }
    function inspect<T>(
      slot: number,
      bytes: number,
      regions: readonly ReadRegion[],
      decode: (bytes: ArrayBuffer) => T,
    ) {
      return read(
        bytes,
        (encoder, staging) => {
          for (const { source, sourceOffset = 0, size, offset } of regions) {
            const r = plan.regions[source]
            check(
              sourceOffset >= 0 && size > 0 && sourceOffset + size <= r.size,
              '/cache/read',
              'invalid source range',
            )
            encoder.copyBufferToBuffer(slots[slot][r.page], r.offset + sourceOffset, staging, offset, size)
          }
        },
        decode,
      )
    }
    function compare(left: number, right: number) {
      return read(
        plan.resultBytes,
        (encoder, staging) => diff.compare(encoder, staging, slots[left], slots[right]),
        diff.decode,
      )
    }
    /** Stage the entire validated archive before submitting one copy command.
     * Even an eviction target stays untouched if allocation or encoding fails. */
    function upload(slot: number, data: Uint8Array, regions: readonly ReadRegion[]) {
      let staging: GPUBuffer | undefined
      try {
        check(!disposed, '/cache', 'disposed simulation cache')
        check(
          data.byteLength === plan.frameBytes &&
            data.byteLength <= device.limits.maxBufferSize &&
            data.byteLength + pendingBytes <= plan.maxReadbackBytes,
          '/cache/maxReadbackBytes',
          'archive exceeds staging limits',
        )
        staging = device.createBuffer({
          label: 'VFX cache | import',
          size: data.byteLength,
          usage: GPUBufferUsage.COPY_SRC,
          mappedAtCreation: true,
        })
        new Uint8Array(staging.getMappedRange()).set(data)
        staging.unmap()
        const encoder = device.createCommandEncoder({ label: 'VFX cache | import' })
        for (const { source, offset, size } of regions) {
          const r = plan.regions[source]
          encoder.copyBufferToBuffer(staging, offset, slots[slot][r.page], r.offset, size)
        }
        device.queue.submit([encoder.finish()])
      } catch (error) {
        if (error instanceof EffectError) throw error
        fail('/cache/file/device', 'could not submit cache import: ' + String(error))
      } finally {
        staging?.destroy()
      }
    }
    return {
      transfer,
      inspect,
      compare,
      upload,
      dispose,
      stats: () => ({
        copiedBytes,
        readbackBytes,
        pendingBytes,
        allocatedBytes: disposed ? 0 : plan.allocatedBytes,
      }),
    }
  } catch (error) {
    dispose()
    if (error instanceof EffectError) throw error
    fail('/cache/device', 'could not reserve simulation cache: ' + String(error))
  }
}
export type Storage = Awaited<ReturnType<typeof createStorage>>
