import { check } from '../../../error.ts'
import type { CacheLayout } from '../layout.ts'
import type { Storage } from '../memory.ts'
import type { Collection, SavedFrame } from '../target.ts'
import { clockOf, parseClock } from './clock.ts'
import { envelope, filePath, unpack } from './format.ts'
import { describe } from './layout.ts'
import { validatePayload } from './payload.ts'

export function portable(plan: CacheLayout, collection: Collection) {
  check(
    !plan.backupBytes,
    filePath + '/mode',
    'runtime previews cannot archive host playback. Use a native pool or native channel cache',
  )
  check(
    plan.frameBytes <= plan.maxReadbackBytes && plan.frameBytes <= collection.device.limits.maxBufferSize,
    '/cache/maxReadbackBytes',
    'archive needs a staging buffer for ' + plan.frameBytes + ' bytes',
  )
}

export function writeFile(
  plan: CacheLayout,
  collection: Collection,
  storage: Storage,
  slot: number,
  saved: SavedFrame,
) {
  const { config, regions, offsets } = describe(collection)
  const pack = envelope(config, clockOf(saved), plan.frameBytes)
  return storage.inspect(slot, plan.frameBytes, regions, bytes => {
    validatePayload(collection, saved, offsets, new Uint8Array(bytes))
    return pack(bytes)
  })
}

export function loadFile(
  plan: CacheLayout,
  collection: Collection,
  storage: Storage,
  slot: number,
  id: number,
  bytes: ArrayBuffer | Uint8Array,
) {
  const { config, regions, offsets } = describe(collection)
  const { clock, payload } = unpack(bytes, config, plan.frameBytes)
  // Rebuild restore closures against the destination pools. This checks both
  // the participants and their pending command queues without changing them.
  const saved = collection.snapshot(id, parseClock(clock, collection))
  validatePayload(collection, saved, offsets, payload)
  storage.upload(slot, payload, regions)
  return saved
}
