import * as T from 'three/webgpu'
import { autoId } from '../../compiler.ts'
import { seedOf } from '../../model.ts'
import type { BurstSample, CompiledEmitter, CompiledTrack, Vec3 } from '../../types.ts'
import type { DeviceFrame } from '../../execution/host.ts'
import { rotationBasis, scaleBasis } from '../multi/pose.ts'
import type { RenderPlay } from '../contracts.ts'
import type { GpuParticleBurst, GpuParticleInputs } from '../pool/types.ts'
import { authored } from './launch.ts'
import { check } from '../../error.ts'
import type { PoolAttachment } from '../../execution/space.ts'
import type { SpacePose } from './space.ts'

const zero: Vec3 = [0, 0, 0],
  white: Vec3 = [1, 1, 1]
const forward = new T.Vector3(0, 0, -1)
type Pose = Pick<BurstSample, 'transform' | 'direction'>
function align(v: Vec3) {
  return new T.Quaternion().setFromUnitVectors(forward, new T.Vector3(...v).normalize())
}

/** One matrix per burst. Emitters, oriented sockets and playback transforms
 * compose in the same order as the standard particle and simulation passes. */
export function basis(play: RenderPlay, { transform: t, direction }: Pose) {
  const basis = new T.Matrix3()
  if (t?.basis) basis.fromArray(t.basis.flat())
  else if (t) scaleBasis(rotationBasis(basis, new T.Quaternion(...t.rotation)), ...t.scale)
  else if (direction) rotationBasis(basis, align(direction))
  if (play.quaternion)
    basis.premultiply(rotationBasis(new T.Matrix3(), new T.Quaternion(...play.quaternion).normalize()))
  const s = play.scale ?? 1
  return scaleBasis(basis, s, s, -s).elements
}
/** One pose per host tick, including paused playback. Rows can outlive the
 * last host burst when fixed ticks, routed signals or trail tails remain. */
export function activePose(
  play: RenderPlay,
  frame: DeviceFrame,
  b: BurstSample | undefined,
  mode: PoolAttachment | undefined,
  previous: SpacePose | undefined,
): SpacePose {
  if (previous && !b && mode !== 'origin') return previous
  const useDirection = mode === 'oriented' && !b?.transform
  const a = basis(play, useDirection ? {} : (b ?? {}))
  // Trail sampling uses the Three matrix. writeSpace applies emitter handedness.
  for (let i = 6; i < 9; i++) a[i] = -a[i]
  const p = mode === 'origin' ? frame.origin : (b?.position ?? frame.origin)
  const position: Vec3 = [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])]
  const axes = a.map(Math.fround)
  check(
    axes.every(Number.isFinite) && position.every(Number.isFinite),
    '/pool/attachment',
    'attachment exceeds device precision',
  )
  if (
    previous &&
    !!previous.useDirection === useDirection &&
    position.every((x, i) => x === previous.position[i]) &&
    axes.every((x, i) => x === previous.basis[i])
  )
    return previous
  return { position, basis: axes, ...(useDirection && { useDirection }) }
}
export function birth(play: RenderPlay, layer: CompiledEmitter, b: BurstSample): GpuParticleBurst {
  const seed = ((play.seed ?? 0) ^ layer.salt ^ (b.eventId === autoId ? 0 : seedOf(b.eventId))) >>> 0
  const source = layer.inputs?.direction
  const q = b.direction && source && 'event' in source ? align(b.direction) : undefined
  return {
    count: b.count,
    position: b.position,
    velocity: zero,
    lifetime: layer.settings.lifetime,
    seed,
    tint: b.tint,
    gain: b.gain,
    [authored]: {
      ordinal: Math.imul(b.index, b.count) >>> 0,
      batch: b.index,
      basis: basis(play, b),
      ...(q && { orientation: [-q.x, -q.y, q.z, q.w] }),
      source: { id: b.id, startUs: Math.round(b.start * 1e6) },
    },
  }
}

export function eventTemplate(
  play: RenderPlay,
  frame: DeviceFrame,
  layer: CompiledEmitter,
  track: CompiledTrack,
): GpuParticleBurst {
  const { direction, position, tint, gain } = layer.inputs ?? {}
  const event = direction && 'event' in direction
  const value =
    typeof gain === 'number' ? gain : gain && 'param' in gain ? (frame.parameters[gain.param] as number) : 1
  const color =
    tint && 'param' in tint
      ? (frame.parameters[tint.param] as Vec3)
      : Array.isArray(tint)
        ? (tint as Vec3)
        : white
  const point =
    position && 'event' in position ? zero : Array.isArray(position) ? (position as Vec3) : frame.origin
  const vector = Array.isArray(direction) ? (direction as Vec3) : undefined
  return {
    count: track.rule.kind === 'burst' ? track.rule.count : 1,
    position: point,
    velocity: zero,
    lifetime: layer.settings.lifetime,
    seed: ((play.seed ?? 0) ^ layer.salt) >>> 0,
    tint: color,
    gain: value,
    [authored]: {
      ordinal: 0,
      basis: basis(play, { direction: vector }),
      alignNormal: !!event,
      track: track.key,
    },
  }
}

export function liveInputs(layer: CompiledEmitter, frame: DeviceFrame): GpuParticleInputs[typeof authored] {
  const { gain, tint } = layer.inputs ?? {}
  const dynamicTint = tint && 'param' in tint ? (frame.parameters[tint.param] as Vec3) : undefined
  const dynamicGain =
    typeof gain === 'object' && 'param' in gain ? (frame.parameters[gain.param] as number) : undefined
  return dynamicTint || dynamicGain !== undefined ? { tint: dynamicTint, gain: dynamicGain } : undefined
}
