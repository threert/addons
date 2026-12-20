import type { Node } from 'three/webgpu'
import { float, vec3 } from 'three/tsl'
import { copyJSON } from '../instance-source.ts'
import type { MaterialTextures } from '../material-textures.ts'
import { choice, expect, invalid, literal, lookup, object } from './checks.ts'
import { instantiateComposition, type CompositionProgram } from './factory.ts'
import { swizzle } from './graph.ts'
import { inspectCompositionGraph, type CompositionOptions } from './plan.ts'
import { buildLayers } from './tsl.ts'
import type { compositionChannels, surfaceAttributes, Operand } from './types.ts'

interface Mapping {
  readonly channels?: (typeof compositionChannels)[number]
  /** Display the lower bound as black and the upper as white. */
  readonly range?: readonly [number, number]
}
export type CompositionPreviewTarget =
  | (Mapping & { readonly node: string; readonly stage?: 'vertex' | 'fragment' })
  | { readonly mask: string }
  | { readonly layer: string }
  | (Mapping & { readonly layer: string; readonly field: keyof typeof surfaceAttributes })

function interval(raw: unknown, signed: boolean): [number, number] {
  if (raw === undefined) return [signed ? -1 : 0, 1]
  const path = '/preview/range'
  const { value } = expect(literal(raw, path), path, 'vec2')
  const [lo, hi] = (value as readonly number[]).map(Math.fround)
  const span = Math.fround(hi - lo)
  if (span < 2 ** -126 || !Number.isFinite(span)) {
    invalid(
      path,
      raw,
      'increasing float32 range',
      'Provide an increasing range whose width is a normal float32 value.',
    )
  }
  return [lo, hi]
}

function rgb(node: Node, type: Operand['type'], [lo, hi]: readonly [number, number]) {
  // Scalar operations broadcast to all supplied lanes. Pad UV's blue lane
  // after mapping so its zero stays black even with a signed display range.
  const mapped: Node = (node as Node<'float'>)
    .clamp(lo, hi)
    .sub(lo)
    .div(hi - lo)
  if (type === 'float') return vec3(mapped as Node<'float'>)
  if (type === 'vec2') return vec3(mapped as Node<'vec2'>, 0)
  if (type === 'vec4') return (mapped as Node<'vec4'>).xyz
  return mapped as Node<'vec3'>
}

/** A separate draw of a fully validated document. Layer solos keep their
 * original shading and effective coverage. Values and masks are opaque,
 * unlit linear RGB. The caller owns the draw, never the borrowed images. */
export function createCompositionPreview(
  source: unknown,
  target: CompositionPreviewTarget,
  options: CompositionOptions = {},
  table?: MaterialTextures,
): CompositionProgram {
  const { plan, resolved, assemble } = inspectCompositionGraph(source, options)
  const at = '/preview'
  const request = object(copyJSON(target, at), at)
  if (!plan.spec.render.colorWrite) {
    invalid('/options/render/colorWrite', false, true, 'Previews require color writes.')
  }
  let { vertex } = plan
  let value: Operand,
    signed = false
  if (Object.hasOwn(request, 'node')) {
    object(request, at, ['node', 'stage', 'channels', 'range'])
    const name = lookup(plan.source.nodes ?? {}, request.node, at + '/node')
    const stage =
      request.stage === undefined
        ? resolved(name, 'fragment')
          ? 'fragment'
          : 'vertex'
        : choice(request.stage, ['vertex', 'fragment'] as const, at + '/stage')
    const result = resolved(name, stage)
    if (!result)
      invalid(
        at + '/stage',
        stage,
        stage === 'vertex' ? 'fragment' : 'vertex',
        'Node /nodes/' + name + ' is not evaluated in the selected stage.',
      )
    value = swizzle(result, request.channels, at + '/channels')
    if (stage === 'vertex') {
      // The leading underscore cannot collide with an authored identifier.
      const output = { type: value.type, value, interpolation: 'perspective' as const }
      vertex = { ...vertex, varyings: { ...vertex?.varyings, _preview: output } }
      value = { type: value.type, value: { varying: '_preview' } }
    }
  } else {
    const mask = Object.hasOwn(request, 'mask')
    const key = mask ? 'mask' : 'layer'
    const field = Object.hasOwn(request, 'field')
    object(request, at, mask || !field ? [key] : [key, 'field', 'channels', 'range'])
    const layer = plan.layers.find(item => item.id === request[key])
    if (!layer)
      invalid(
        at + '/' + key,
        request[key],
        plan.layers.map(item => item.id),
        'Use a layer ID.',
      )
    if (mask) {
      const selected = assemble([layer], vertex, { mode: 'mask' })
      return instantiateComposition(selected, table, read => {
        const { weight } = buildLayers(selected, read)[0]
        return vec3(typeof weight === 'number' ? float(weight) : weight)
      })
    }
    if (!field) return instantiateComposition(assemble([layer], vertex, { mode: 'layer' }), table)
    const name = lookup(layer.fields, request.field, at + '/field')
    value = swizzle(layer.fields[name]!, request.channels, at + '/channels')
    signed = name === 'normal' || name === 'clearcoatNormal'
  }
  const range = interval(request.range, signed)
  const selected = assemble(plan.layers, vertex, { mode: 'value', output: value, range })
  return instantiateComposition(selected, table, read => rgb(read(value), value.type, range))
}
