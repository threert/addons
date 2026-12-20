import { transformKeys, validateOutputNames, validateTransform } from './renderers/index.ts'
import { validateMeshSelection } from './renderers/selection.ts'
import { validateTrail } from './trail.ts'
import { validateMotion } from './motion.ts'
import type { Curve, EmitterProfile, Resources } from './model.ts'
import { check, child, fail } from './error.ts'
import { id, record as checkRecord, type Dict } from './source.ts'
import type { LightProfile } from './types.ts'

// Layer settings are independent of activation, scheduling and release.
function record(value: unknown, path: string, keys?: string): asserts value is Dict {
  checkRecord(value, path, keys?.split(' '))
  const proto = Object.getPrototypeOf(value)
  check(proto === Object.prototype || proto === null, path, 'expected a plain object')
  for (const key of Object.keys(value)) {
    if (value[key] === undefined) fail(child(path, key), 'expected a defined value')
  }
}

function identifier(value: unknown, path: string) {
  id(value, path)
  check(!Object.hasOwn(Object.prototype, value), path, 'reserved resource identifier')
  return value
}

function numberIn(value: unknown, path: string, min: number, max: number) {
  check(
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max,
    path,
    'expected a number in [' + min + ', ' + max + ']',
  )
  return value
}

function integer(value: unknown, path: string, min: number, max: number) {
  const n = numberIn(value, path, min, max)
  check(Number.isInteger(n), path, 'expected an integer')
  return n
}

function tuple(
  value: unknown,
  path: string,
  length: number,
  min: number,
  max: number,
): asserts value is number[] {
  check(Array.isArray(value) && value.length === length, path, 'expected ' + length + ' numbers')
  for (let i = 0; i < length; i++) numberIn(value[i], child(path, i), min, max)
}

function span(value: unknown, path: string, min: number, max: number) {
  if (Array.isArray(value)) {
    tuple(value, path, 2, min, max)
    check(value[0] <= value[1], path, 'expected [min, max]')
  } else numberIn(value, path, min, max)
}

function axes(value: unknown, path: string, validate: (v: unknown, p: string) => void) {
  if (typeof value === 'number' || Array.isArray(value)) {
    validate(value, path)
  } else {
    record(value, path, 'x y z')
    for (const key of ['x', 'y', 'z']) validate(value[key], child(path, key))
  }
}

function curve(value: unknown, path: string, min: number, max: number): asserts value is Curve {
  check(
    Array.isArray(value) && value.length >= 1 && value.length <= 16,
    path,
    'expected 1 to 16 normalized keys',
  )
  let previous = -1
  for (let i = 0; i < value.length; i++) {
    const key = value[i],
      p = child(path, i)
    check(
      Array.isArray(key) && (key.length === 2 || key.length === 4) && key.length === value[0].length,
      p,
      'use [t, value] or [t, value, inSlope, outSlope] throughout',
    )
    const time = numberIn(key[0], child(p, 0), 0, 1)
    check(
      time - previous >= 1e-6 - Number.EPSILON,
      child(p, 0),
      'key times must increase by at least 0.000001',
    )
    previous = time
    numberIn(key[1], child(p, 1), min, max)
    if (key.length === 4) {
      numberIn(key[2], child(p, 2), -1e4, 1e4)
      numberIn(key[3], child(p, 3), -1e4, 1e4)
    }
  }
}

export { curve as validateCurve }

function shape(value: unknown, path: string, resources: Resources) {
  record(value, path)
  switch (value.kind) {
    case 'trail':
      validateTrail(value, path, curve)
      break
    case 'sprite':
      record(value, path, 'kind')
      break
    case 'stretched':
      record(value, path, 'kind length speed')
      numberIn(value.length, child(path, 'length'), 0.01, 500)
      numberIn(value.speed, child(path, 'speed'), 0, 100)
      break
    case 'mesh': {
      record(value, path, 'kind mesh')
      const p = child(path, 'mesh')
      const id = identifier(value.mesh, p)
      check(typeof resources?.meshes?.has === 'function' && resources.meshes.has(id), p, 'unknown mesh ' + id)
      break
    }
    default:
      fail(child(path, 'kind'), 'expected sprite, stretched or mesh')
  }
}

function output(value: unknown, path: string, resources: Resources) {
  record(value, path, 'shape material atlas opacity size bindings sort ' + transformKeys)
  validateTransform(value, path, curve)
  const at = (key: string) => child(path, key)
  const material = identifier(value.material, at('material'))
  check(typeof resources?.materials?.get === 'function', at('material'), 'expected a material registry')
  const spec = resources.materials.get(material)
  check(spec?.id === material, at('material'), 'material ' + material + ' not found')
  check(!!spec.parameters, at('material'), 'expected material program metadata')
  if ('bindings' in value) record(value.bindings, at('bindings'))
  shape(value.shape, at('shape'), resources)
  if ('sort' in value) {
    const s = value.sort,
      p = at('sort')
    check((value.shape as { kind: string }).kind !== 'trail', p, 'a trail preserves strip order')
    record(s, p)
    record(s, p, s.by === 'attribute' ? 'by order attribute' : 'by order')
    check(
      s.by === 'depth' || s.by === 'distance' || s.by === 'attribute',
      p + '/by',
      'expected depth, distance or attribute',
    )
    if (s.by === 'attribute') id(s.attribute, p + '/attribute')
    if ('order' in s)
      check(
        s.order === 'ascending' || s.order === 'descending',
        p + '/order',
        'expected ascending or descending',
      )
  }
  if ('atlas' in value) {
    check(
      (value.shape as { kind: string }).kind !== 'trail',
      at('atlas'),
      'a trail samples its material along the strip',
    )
    const atlas = value.atlas,
      p = at('atlas')
    record(atlas, p, 'rows columns frame')
    const frames =
      integer(atlas.rows, child(p, 'rows'), 1, 64) * integer(atlas.columns, child(p, 'columns'), 1, 64)
    if (atlas.frame !== 'random') integer(atlas.frame, child(p, 'frame'), 0, frames - 1)
  }
  if ('opacity' in value) curve(value.opacity, at('opacity'), 0, 1)
  if ('size' in value) axes(value.size, at('size'), (v, p) => curve(v, p, 0, 1e3))
}

export function validateEmitter(
  value: unknown,
  path: string,
  resources: Resources,
): asserts value is EmitterProfile {
  record(
    value,
    path,
    'importance lifetime startSize startColor startColorSpace space motion output outputs meshSelection',
  )
  const at = (key: string) => child(path, key)
  if ('importance' in value) {
    check(
      value.importance === 'primary' || value.importance === 'detail',
      at('importance'),
      'expected primary or detail',
    )
  }
  span(value.lifetime, at('lifetime'), 0.0001, 120)
  axes(value.startSize, at('startSize'), (v, p) => span(v, p, 0, 1e3))
  if ('startColorSpace' in value) {
    check(
      value.startColorSpace === 'linear' || value.startColorSpace === 'srgb',
      at('startColorSpace'),
      'expected linear or srgb',
    )
  }
  const color = value.startColor,
    p = at('startColor')
  if (Array.isArray(color)) tuple(color, p, 4, 0, 32)
  else {
    record(color, p, 'from to')
    tuple(color.from, child(p, 'from'), 4, 0, 32)
    tuple(color.to, child(p, 'to'), 4, 0, 32)
  }
  check(value.space === 'local' || value.space === 'world', at('space'), 'expected local or world')
  validateMotion(value.motion, at('motion'))
  output(value.output, at('output'), resources)
  if ('outputs' in value) {
    validateOutputNames(value.outputs, at('outputs'))
    for (const [name, item] of Object.entries(value.outputs))
      output(item, child(at('outputs'), name), resources)
  }
  if ('meshSelection' in value)
    validateMeshSelection(value.meshSelection, value as unknown as EmitterProfile, at('meshSelection'))
}

export function validateLight(value: unknown, path: string): asserts value is LightProfile {
  record(value, path, 'color intensity radius offset envelope')
  const at = (key: string) => child(path, key)
  tuple(value.color, at('color'), 3, 0, 1e3)
  numberIn(value.intensity, at('intensity'), 0, 1e4)
  numberIn(value.radius, at('radius'), 0.001, 1e4)
  if ('offset' in value) tuple(value.offset, at('offset'), 3, -1e4, 1e4)
  if ('envelope' in value) {
    const envelope = value.envelope,
      p = at('envelope')
    record(envelope, p, 'duration loop duringTail curve')
    if ('duringTail' in envelope)
      check(
        envelope.duringTail === 'hold' || envelope.duringTail === 'continue',
        child(p, 'duringTail'),
        'expected hold or continue',
      )
    numberIn(envelope.duration, child(p, 'duration'), 1e-4, 120)
    if ('loop' in envelope) check(typeof envelope.loop === 'boolean', child(p, 'loop'), 'expected a boolean')
    curve(envelope.curve, child(p, 'curve'), 0, 32)
  }
}
