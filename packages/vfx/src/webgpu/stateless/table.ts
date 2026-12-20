import * as T from 'three/webgpu'
import { check } from '../../error.ts'
import { fixedColumns, type StatelessLayer } from '../../stateless/plan.ts'
import { visitBursts, type CapturedTrigger } from '../../stateless/clock.ts'
import type { Input, Value, Vec3 } from '../../types.ts'
import { rotationBasis, scaleBasis } from '../multi/pose.ts'
import type { Visibility } from '../visibility.ts'
import type { storageBackend } from '../backend.ts'
import { releaseDrawResources } from '../release.ts'

const forward = new T.Vector3(0, 0, -1)

const rotation = new T.Quaternion(),
  playback = new T.Quaternion(),
  direction = new T.Vector3()
const basis = new T.Matrix3(),
  local = new T.Matrix3(),
  base = new T.Vector3(),
  gravity = new T.Vector3()

/** Write a single launch, whether it was supplied by VfxPlayer or by an
 * explicit random-access trigger. Scratch transforms are never retained. */
export function writeLaunch(
  layer: StatelessLayer,
  packed: Float32Array,
  seed: number,
  scale: number,
  quaternion: readonly number[] | undefined,
  center: Vec3,
  aim: Vec3 | undefined,
  tint: Vec3,
  gain: number,
  values: Readonly<Record<string, Value>>,
) {
  const {
    settings: { motion: m },
    salt,
  } = layer.emitter
  rotation.identity()
  if (aim) rotation.setFromUnitVectors(forward, direction.fromArray(aim).normalize())
  if (quaternion) rotation.premultiply(playback.fromArray(quaternion).normalize())
  scaleBasis(rotationBasis(basis, rotation), scale, scale, -scale)
  base.fromArray(m.position).applyMatrix3(basis).add(direction.fromArray(center))
  gravity.fromArray(m.gravity).applyMatrix3(basis)
  const axes = scaleBasis(
    basis.multiply(rotationBasis(local, rotation.fromArray(m.rotation).normalize())),
    1,
    1,
    -1,
  )
  base.toArray(packed, 0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) packed[4 + i * 4 + j] = axes.elements[i * 3 + j]
  packed.set(tint, 16)
  packed[19] = gain
  packed[20] = (seed ^ salt) & 65535
  packed[21] = (seed ^ salt) >>> 16
  gravity.toArray(packed, 24)
  packed[27] = scale
  for (const [i, name] of layer.parameters.entries()) {
    const n = (fixedColumns + i) * 4,
      value = values[name]
    check(value !== undefined, '/frame/parameters/' + name, 'missing linked material parameter')
    if (typeof value === 'number') packed[n] = value
    else packed.set(value, n)
  }
}

export function writeTiming(
  packed: Float32Array,
  at: number,
  hz: number,
  birthUs: number,
  stamp: number,
  ordinal: number,
) {
  packed[at + 3] = birthUs * 1e-6
  packed[at + 7] = (1 - (((birthUs % 1000000) * hz) % 1000000) * 1e-6) / hz
  packed[at + 11] = stamp & 65535
  packed[at + 15] = stamp >>> 16
  packed[at + 22] = ordinal & 65535
  packed[at + 23] = ordinal >>> 16
}

function pack(layer: StatelessLayer, trigger: CapturedTrigger, radiusOf: (scale: number) => number) {
  const { seed, scale, quaternion, origin, values, startUs } = trigger
  const { inputs } = layer.emitter
  const vector = (v: Input | undefined, base: Vec3): Vec3 =>
    v && typeof v === 'object' && 'param' in v
      ? (values[v.param] as Vec3)
      : Array.isArray(v)
        ? (v as unknown as Vec3)
        : base
  const center = vector(inputs?.position, origin)
  const packed = new Float32Array(layer.stride * 4)
  const gain = inputs?.gain
  writeLaunch(
    layer,
    packed,
    seed,
    scale,
    quaternion,
    center,
    inputs?.direction && vector(inputs.direction, [0, 0, -1]),
    vector(inputs?.tint, [1, 1, 1]),
    typeof gain === 'number' ? gain : gain && 'param' in gain ? (values[gain.param] as number) : 1,
    values,
  )
  const radius = radiusOf(scale)
  check(
    packed.every(Number.isFinite) && Number.isFinite(Math.fround(radius + Math.hypot(...center))),
    '/triggers',
    'launch exceeds device precision for ' + layer.key,
  )
  return { center, startUs, packed, radius }
}

type Source = ReturnType<typeof pack>
type Backend = NonNullable<ReturnType<typeof storageBackend>>
export interface FrameCounts {
  bursts: number
  candidates: number
  culled: number
  dropped: number
  particles: number
  draws: number
  uploadedBytes: number
}

/** Group storage is indexed by instance/count, never by particle. Consecutive
 * seeks in the same live interval update only the shared clock uniform. */
export function createRows(layer: StatelessLayer, backend: Backend, slots = 1) {
  const { stride } = layer,
    bursts = layer.bursts * slots
  const bytes = stride * 16 * bursts
  const { limits, queue } = backend.device
  check(
    bytes <= Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize),
    '/stateless/maxBytes',
    'trigger table exceeds the device limit',
  )
  const buffer = new T.StorageBufferAttribute(bursts * stride, 4)
  buffer.name = 'VFX stateless | ' + layer.key + ' | bursts'
  const data = buffer.array as Float32Array<ArrayBuffer>
  function dispose() {
    releaseDrawResources([
      () => buffer.dispose(),
      () => {
        if (backend.has(buffer) && backend.get(buffer).buffer) backend.destroyAttribute(buffer)
      },
    ])
  }
  try {
    backend.createStorageAttribute(buffer)
    const gpu = backend.get(buffer).buffer
    check(gpu, '/stateless', 'cannot allocate the trigger table')
    function upload(first: number, end: number) {
      const bytes = (end - first) * stride * 16
      queue.writeBuffer(gpu!, first * stride * 16, data, first * stride * 4, bytes / 4)
      return bytes
    }
    return { buffer, data, upload, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}

export function createTable(layer: StatelessLayer, backend: Backend) {
  const { stride, bursts, count, hz, tracks } = layer
  const owners: Array<Source | undefined> = new Array(bursts)
  const births = new Float64Array(bursts)
  const { buffer, data, upload, dispose } = createRows(layer, backend)
  try {
    function prepare(
      triggers: readonly CapturedTrigger[],
      radius: (scale: number) => number,
      previous?: readonly Source[],
    ) {
      // Replacing a batch to append one play should not rewrite unchanged
      // leading rows. Compare the delivered values, never caller identity.
      return triggers.map((trigger, i) => {
        const row = pack(layer, trigger, radius),
          old = previous?.[i]
        if (
          old &&
          old.startUs === row.startUs &&
          old.radius === row.radius &&
          row.center.every((x, j) => x === old.center[j]) &&
          row.packed.every((x, j) => x === old.packed[j])
        )
          return old
        return row
      })
    }
    function update(
      sources: readonly Source[],
      nowUs: number,
      durationUs: number,
      budget: number,
      views: Visibility,
      frame: FrameCounts,
    ) {
      let first = bursts,
        end = 0,
        used = 0,
        submitted = 0
      for (const source of sources) {
        const { startUs, packed, center, radius } = source
        let outside: boolean | undefined
        visitBursts(tracks, nowUs - startUs, durationUs, (birthUs, index) => {
          frame.candidates += count
          outside ??= views.size > 0 && views.classify(...center, radius, true) === 'outside'
          if (outside) {
            frame.culled += count
            return
          }
          const admitted = Math.min(count, budget - frame.particles)
          frame.dropped += count - admitted
          if (!admitted) return
          frame.particles += admitted
          frame.bursts++
          submitted += admitted
          const row = used++,
            at = row * stride * 4
          const ordinal = Math.imul(index, count)
          if (
            owners[row] === source &&
            births[row] === birthUs &&
            data[at + 22] === (ordinal & 65535) &&
            data[at + 23] === ordinal >>> 16
          )
            return
          const stamp = startUs + birthUs
          data.set(packed, at)
          writeTiming(data, at, hz, birthUs, stamp, ordinal)
          first = Math.min(first, row)
          end = row + 1
          owners[row] = source
          births[row] = birthUs
        })
      }
      if (first < end) {
        try {
          frame.uploadedBytes += upload(first, end)
        } catch (error) {
          // Retry all unsubmitted records even when their owners did not change.
          owners.fill(undefined, first, end)
          throw error
        }
      }
      return submitted
    }
    return { buffer, prepare, update, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
