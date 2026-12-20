import { check, child } from '../error.ts'
import type { EmitterProfile } from '../model.ts'
import { id, record } from '../source.ts'
import { maxOutputs, outputsOf } from './index.ts'

function positive(value: unknown, path: string) {
  check(
    typeof value === 'number' && value >= 2 ** -126 && value <= 3.4028234663852886e38,
    path,
    'expected a positive normal float32 value',
  )
  return Math.fround(value)
}

/** Round before comparing, since two different source values can encode the
 * same GPU boundary. A zero-width level cannot be selected on a device. */
export function validateLod(radius: unknown, thresholds: unknown, path: string, count?: number) {
  positive(radius, path + '/radius')
  const p = path + '/thresholds'
  check(
    Array.isArray(thresholds) &&
      thresholds.length >= 1 &&
      thresholds.length < maxOutputs &&
      (count === undefined || thresholds.length === count - 1),
    p,
    'expected one fewer threshold than mesh outputs',
  )
  let previous = Infinity
  for (let i = 0; i < thresholds.length; i++) {
    const at = child(p, i),
      value = positive(thresholds[i], at)
    check(value < previous, at, 'expected strictly descending float32 thresholds')
    previous = value
  }
  return thresholds.length + 1
}

export function validateMeshSelection(value: unknown, profile: EmitterProfile, path: string) {
  record(value, path)
  check(
    value.by === 'attribute' || value.by === 'projectedSize',
    path + '/by',
    'expected attribute or projectedSize',
  )
  record(
    value,
    path,
    value.by === 'attribute' ? ['by', 'attribute', 'outputs'] : ['by', 'radius', 'thresholds', 'outputs'],
  )
  const { outputs } = value,
    p = path + '/outputs'
  check(
    Array.isArray(outputs) && outputs.length >= 2 && outputs.length <= maxOutputs,
    p,
    'expected 2 to ' + maxOutputs + ' distinct mesh outputs',
  )
  const views = new Map(outputsOf(profile)),
    seen = new Set<string>()
  for (let i = 0; i < outputs.length; i++) {
    const key = outputs[i],
      at = child(p, i)
    id(key, at)
    check(!seen.has(key), at, 'duplicate mesh output ' + key)
    check(views.get(key)?.shape.kind === 'mesh', at, 'expected a named mesh output')
    seen.add(key)
  }
  if (value.by === 'attribute') id(value.attribute, path + '/attribute')
  else validateLod(value.radius, value.thresholds, path, outputs.length)
}
