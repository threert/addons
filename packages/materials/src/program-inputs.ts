import { InputNode, NodeUtils, type Node } from 'three/webgpu'
import { float } from 'three/tsl'
import { MaterialError, plain, pointer, type Parameters } from './parameters.ts'
import type { MaterialContext, MaterialProgramSpec } from './program-types.ts'

/** Leaves builder-dependent types unresolved, while checking literals and uniforms. */
export function declaredType(node: Node | undefined) {
  return node?.nodeType ?? (node instanceof InputNode ? NodeUtils.getValueType(node.value) : undefined)
}

/**
 * Read an absolute scalar port. The caller supplies the default in the same units.
 * TSL can defer type inference until a graph is built, so avoid getNodeType(builder).
 */
export function floatInput(
  context: MaterialContext,
  name: string,
  fallback: Node<'float'> | number,
): Node<'float'> {
  if (!Object.hasOwn(context.inputs, name)) return typeof fallback === 'number' ? float(fallback) : fallback
  const node = context.inputs[name]
  const type = declaredType(node)
  if (!node?.isNode || (type && type !== 'float')) {
    throw new MaterialError(
      'INVALID_NODE',
      '/inputs/' + pointer(name),
      type ?? typeof node,
      'float',
      'Provide a TSL float expression. For a vector, select a single component explicitly.',
    )
  }
  return node as Node<'float'>
}

function vectorInput(context: MaterialContext, name: string) {
  const node = context.inputs[name]
  const type = declaredType(node)
  if (!node?.isNode || (type && type !== 'vec3' && type !== 'color')) {
    throw new MaterialError(
      'INVALID_NODE',
      '/inputs/' + pointer(name),
      type ?? typeof node,
      'vec3',
      'Provide a three-component TSL node.',
    )
  }
  return node as Node<'vec3'>
}

const hostInputs = {
  uv: 'vec2',
  position: 'vec3',
  normal: 'vec3',
  view: 'vec3',
  time: 'float',
  tint: 'vec4',
  depth: 'float',
} as const

/** Cache acquisition runs the fragment factory. Vertex-only streams stay
 * with the caller's vertex graph. The GPU builder resolves deferred types. */
export function validateFragmentStreams(spec: MaterialProgramSpec, context: MaterialContext) {
  validateStreams(spec, context, 'fragment')
}

function validateStreams(spec: MaterialProgramSpec, context: MaterialContext, pass: 'vertex' | 'fragment') {
  for (const { attribute, type, stage } of spec.requirements.streams ?? []) {
    if (stage !== pass && stage !== 'both') continue
    const streams = context?.streams
    const node = streams && Object.hasOwn(streams, attribute) ? streams[attribute] : undefined
    const actual = declaredType(node)
    if (!node?.isNode || (actual && actual !== type)) {
      throw new MaterialError(
        'INVALID_NODE',
        '/context/streams/' + pointer(attribute),
        actual ?? typeof node,
        type,
        'Provide mesh vertex attributes that match the material declaration.',
      )
    }
  }
}

export function validateContext(
  spec: MaterialProgramSpec,
  context: MaterialContext,
  stage: 'vertex' | 'fragment' = 'fragment',
) {
  if (spec.requirements.streams) validateStreams(spec, context, stage)
  for (const [name, type] of Object.entries(hostInputs)) {
    const node = context?.[name as keyof typeof hostInputs]
    const actual = declaredType(node)
    if (!node?.isNode || (actual && actual !== type)) {
      throw new MaterialError(
        'INVALID_NODE',
        '/context/' + name,
        actual ?? typeof node,
        type,
        'Provide a TSL node of the declared type for the host context.',
      )
    }
  }
  for (const name of ['screenUV', 'sceneDepth'] as const) {
    if (name === 'sceneDepth' && !spec.requirements.sceneDepth) continue
    const node = context[name]
    const type = name === 'screenUV' ? 'vec2' : 'float'
    const actual = declaredType(node)
    if (node !== undefined && (!node?.isNode || (actual && actual !== type))) {
      throw new MaterialError(
        'INVALID_NODE',
        '/context/' + name,
        actual ?? typeof node,
        type,
        'Optional scene inputs must be TSL nodes.',
      )
    }
  }
  for (const name of ['sceneColor', 'sampleSceneDepth'] as const) {
    if (context[name] !== undefined && typeof context[name] !== 'function') {
      throw new MaterialError(
        'INVALID_SAMPLER',
        '/context/' + name,
        typeof context[name],
        'function',
        'Provide a scene sampling function.',
      )
    }
  }
  const supplied = context.inputs
  if (!plain(supplied)) {
    throw new MaterialError(
      'INVALID_INPUTS',
      '/inputs',
      supplied,
      'object',
      'The inputs object must contain nodes keyed by port name.',
    )
  }
  for (const name of Reflect.ownKeys(supplied)) {
    const slot = Object.getOwnPropertyDescriptor(supplied, name)
    if (typeof name !== 'string' || !slot?.enumerable || !('value' in slot)) {
      throw new MaterialError(
        'INVALID_INPUTS',
        '/inputs/' + pointer(String(name)),
        typeof name,
        'node property',
        'Use enumerable data properties so the binding and cache read the same node.',
      )
    }
    const path = '/inputs/' + pointer(name)
    if (!Object.hasOwn(spec.parameters, name)) {
      throw new MaterialError(
        'UNKNOWN_PARAMETER',
        path,
        name,
        spec.ports,
        'Use a parameter name from the catalog.',
      )
    }
    if (!spec.parameters[name].animatable) {
      throw new MaterialError(
        'PARAM_NOT_ANIMATABLE',
        path,
        name,
        spec.ports,
        'Set this parameter in the preset.',
      )
    }
    const expected = spec.parameters[name].type
    if (expected === 'vec4') {
      const node = supplied[name]
      const type = declaredType(node)
      if (!node?.isNode || (type && type !== 'vec4')) {
        throw new MaterialError('INVALID_NODE', path, type ?? typeof node, 'vec4', 'Provide a vec4 node.')
      }
    } else if (expected === 'vec3' || expected === 'color') {
      vectorInput(context, name)
    } else floatInput(context, name, 0)
  }
}

type Animated<S extends Parameters, Type extends string> = {
  [K in keyof S]: S[K] extends { readonly animatable: true; readonly type: Type } ? K : never
}[keyof S] &
  string

/** A single surface graph serves native uniforms and host expressions. */
export function parameter<S extends Parameters>(
  spec: S,
  key: Animated<S, 'float'>,
  fallback: Node<'float'>,
  context?: MaterialContext,
): Node<'float'> {
  if (!context || !Object.hasOwn(context.inputs, key)) return fallback
  const p = spec[key]
  if (p.type !== 'float') throw new TypeError('Missing scalar bounds for ' + key)
  return floatInput(context, key, fallback).clamp(p.min, p.max)
}

/** Absolute replacements happen before nonlinear material operations such as
 * mineral mixing, crystal absorption and emission. Clamp before sqrt or log. */
export function vectorParameter<S extends Parameters>(
  spec: S,
  key: Animated<S, 'color' | 'vec3'>,
  fallback: Node<'vec3'>,
  context?: MaterialContext,
): Node<'vec3'> {
  if (!context || !Object.hasOwn(context.inputs, key)) return fallback
  const p = spec[key]
  if (p.type !== 'color' && p.type !== 'vec3') throw new TypeError('Missing vector bounds for ' + key)
  return vectorInput(context, key).clamp(p.min, p.max)
}
