import { vector } from '../data/values.ts'
import { check } from '../error.ts'
import { id, record, type Dict } from '../source.ts'
import type { PathDefinition } from './types.ts'

function endpoint(value: unknown, p: string, bindings?: ReadonlySet<string>) {
  if (Array.isArray(value)) return vector(value, p)
  record(value, p, ['binding', 'offset'])
  id(value.binding, p + '/binding')
  if (bindings) check(bindings.has(value.binding), p + '/binding', 'expected a declared world binding')
  if ('offset' in value) vector(value.offset, p + '/offset')
}

function segment(value: Dict, p: string, bindings?: ReadonlySet<string>) {
  check(
    value.kind === 'line' || value.kind === 'bezier',
    p + '/kind',
    'expected line or bezier for a single segment',
  )
  endpoint(value.to, p + '/to', bindings)
  if (value.kind === 'bezier') {
    const controls = value.controls
    check(
      Array.isArray(controls) && controls.length === 2,
      p + '/controls',
      'expected two cubic control points',
    )
    endpoint(controls[0], p + '/controls/0', bindings)
    endpoint(controls[1], p + '/controls/1', bindings)
  } else check(!('controls' in value), p + '/controls', 'a line has no control points')
}

export function validatePath(
  value: unknown,
  p = '/path',
  bindings?: ReadonlySet<string>,
): asserts value is PathDefinition {
  record(value, p)
  if (value.kind === 'spline') {
    check(!('to' in value) || 'segments' in value, p + '/kind', 'a two-endpoint path requires line or bezier')
    record(value, p, ['kind', 'from', 'segments', 'closed', 'up', 'arcLength'])
    endpoint(value.from, p + '/from', bindings)
    const parts = value.segments,
      at = p + '/segments'
    check(
      Array.isArray(parts) && parts.length >= 1 && parts.length <= 128,
      at,
      'expected 1 to 128 connected segments',
    )
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i],
        q = at + '/' + i
      record(s, q, ['kind', 'to', 'controls'])
      segment(s, q, bindings)
    }
    if ('closed' in value) check(typeof value.closed === 'boolean', p + '/closed', 'expected a boolean')
  } else {
    record(value, p, ['kind', 'from', 'to', 'controls', 'up', 'arcLength'])
    check(value.kind === 'line' || value.kind === 'bezier', p + '/kind', 'expected line, bezier or spline')
    endpoint(value.from, p + '/from', bindings)
    segment(value, p, bindings)
  }
  if ('up' in value) {
    vector(value.up, p + '/up')
    check(Math.hypot(...value.up) > 0, p + '/up', 'expected a nonzero up vector')
  }
  if ('arcLength' in value)
    check(typeof value.arcLength === 'boolean', p + '/arcLength', 'expected a boolean')
}
