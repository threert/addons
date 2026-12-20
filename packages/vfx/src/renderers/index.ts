import type { Curve, EmitterProfile, Output, RGB } from '../model.ts'
import type { EffectDefinition, DataPlan } from '../types.ts'
import { check, child } from '../error.ts'
import { id, record, type Dict } from '../source.ts'

/** Read a shared particle attribute, without allocating another simulation row. */
export interface GainBinding {
  attribute: string
  base: number
  scale: number
}
export interface OutputTransform {
  /** Part centre and hinge pivot in metres in the particle's local frame. */
  offset?: RGB
  pivot?: RGB
  /** XYZ radians, followed by a parent-local animated hinge. */
  rotation?: RGB
  hinge?: { axis: RGB; angle: Curve }
  /** Multiplier on the sampled particle dimensions. */
  scale?: number | RGB
  /** Linear multipliers on the shared particle colour. */
  tint?: RGB
  gain?: number | Curve | GainBinding
  visible?: boolean
}

export const transformKeys = 'offset pivot rotation hinge scale tint gain visible'
export const maxOutputs = 64
export const mainOutput = 'main'

/** Ordered, stable names. The primary output always comes first. */
export function outputsOf(profile: EmitterProfile): [string, Output][] {
  return [[mainOutput, profile.output], ...Object.entries(profile.outputs ?? {})]
}
export function outputPath(settingsPath: string, name: string) {
  return name === mainOutput ? settingsPath + '/output' : child(settingsPath + '/outputs', name)
}

export function validateOutputNames(value: unknown, path: string): asserts value is Dict {
  record(value, path)
  const names = Object.keys(value)
  check(
    names.length < maxOutputs,
    path,
    'expected at most ' + (maxOutputs - 1) + ' additional particle outputs',
  )
  for (const name of names) {
    const p = child(path, name)
    id(name, p)
    check(name !== mainOutput && !Object.hasOwn(Object.prototype, name), p, 'reserved particle output name')
  }
}

function scalar(value: unknown, path: string, min: number, max: number) {
  check(
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max,
    path,
    'expected a number in [' + min + ', ' + max + ']',
  )
}
function vector(value: unknown, path: string, min: number, max: number): asserts value is RGB {
  check(Array.isArray(value) && value.length === 3, path, 'expected three numbers')
  for (let i = 0; i < 3; i++) scalar(value[i], child(path, i), min, max)
}
type CurveValidator = (value: unknown, path: string, min: number, max: number) => void

/** Use the same curve syntax and diagnostics as the other lifetime channels. */
export function validateTransform(o: Dict, path: string, curve: CurveValidator) {
  const at = (key: string) => child(path, key)
  for (const key of ['offset', 'pivot', 'rotation']) if (key in o) vector(o[key], at(key), -1e4, 1e4)
  if ('hinge' in o) {
    const h = o.hinge,
      p = at('hinge')
    record(h, p, ['axis', 'angle'])
    vector(h.axis, p + '/axis', -1e4, 1e4)
    check(Math.hypot(...h.axis) > 1e-8, p + '/axis', 'expected a nonzero rotation axis')
    curve(h.angle, p + '/angle', -1e4, 1e4)
  }
  if ('pivot' in o)
    check('hinge' in o || 'rotation' in o, at('pivot'), 'a pivot requires rotation or a hinge')
  if ('scale' in o) {
    if (Array.isArray(o.scale)) vector(o.scale, at('scale'), 0, 1e3)
    else scalar(o.scale, at('scale'), 0, 1e3)
  }
  if ('tint' in o) vector(o.tint, at('tint'), 0, 32)
  if ('gain' in o) {
    const g = o.gain,
      p = at('gain')
    if (typeof g === 'number') scalar(g, p, 0, 1e3)
    else if (Array.isArray(g)) curve(g, p, 0, 1e3)
    else {
      record(g, p, ['attribute', 'base', 'scale'])
      id(g.attribute, p + '/attribute')
      scalar(g.base, p + '/base', -1e3, 1e3)
      scalar(g.scale, p + '/scale', -1e3, 1e3)
    }
  }
  if ('visible' in o) check(typeof o.visible === 'boolean', at('visible'), 'expected a boolean')
}

export function validateOutputBindings(definition: EffectDefinition, data?: DataPlan) {
  for (const [key, layer] of Object.entries(definition.layers ?? {})) {
    if (layer.type !== 'emitter') continue
    const attributes = data?.emitters[key]?.init
    const selection = layer.settings.meshSelection
    if (selection?.by === 'attribute') {
      check(
        attributes?.some(a => a.name === selection.attribute && (a.type === 'float' || a.type === 'uint')),
        child('/layers', key) + '/settings/meshSelection/attribute',
        'expected a declared float or uint attribute on emitter ' + key,
      )
    }
    for (const [name, { gain, sort }] of outputsOf(layer.settings)) {
      if (sort?.by === 'attribute') {
        const p = outputPath(child('/layers', key) + '/settings', name) + '/sort/attribute'
        check(
          attributes?.some(a => a.name === sort.attribute && (a.type === 'float' || a.type === 'uint')),
          p,
          'expected a declared float or uint attribute on emitter ' + key,
        )
      }
      if (!gain || typeof gain === 'number' || Array.isArray(gain)) continue
      const p = outputPath(child('/layers', key) + '/settings', name) + '/gain/attribute'
      check(
        attributes?.some(a => a.name === gain.attribute && a.type === 'float'),
        p,
        'expected a declared float attribute on emitter ' + key,
      )
    }
  }
}
