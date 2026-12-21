import type { MaterialStream } from '../material-contract.generated.ts'
import { streamIssues } from '../stream-check.generated.ts'
import { choice, expect, id, invalid, names, object, valueTypes } from './checks.ts'
import type { CompositionValue, CompositionValueType, Operand } from './types.ts'

export const interpolationModes = Object.freeze(['perspective', 'linear', 'flat'] as const)
export const displacementSpaces = Object.freeze(['world', 'object', 'normal'] as const)
type Interpolation = (typeof interpolationModes)[number]
type Space = (typeof displacementSpaces)[number]
type Outputs<T> = Readonly<Record<string, T>>

interface Displacement<T> {
  /** Object space is transformed by meshDirection before applying the world-metre limit. */
  readonly space: Space
  readonly value: T
  readonly limit: number
}
export interface CompositionVertex {
  readonly displacement?: Displacement<CompositionValue>
  readonly varyings?: Outputs<{
    /** Omit to infer the type from the vertex expression, or assert its expected width. */
    readonly type?: CompositionValueType
    readonly interpolation?: Interpolation
    readonly value: CompositionValue
  }>
}

export interface VertexPlan {
  readonly displacement?: Displacement<Operand>
  readonly varyings: Outputs<{
    readonly type: CompositionValueType
    readonly interpolation: Interpolation
    readonly value: Operand
  }>
}
type ReadValue = (value: unknown, path: string, stage: 'vertex') => Operand

function readStreams(raw: unknown): MaterialStream[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || !raw.length)
    return invalid('/streams', raw, 'MaterialStream[]', 'Declare mesh attributes as a nonempty array.')
  const streams = raw.map((value, i) => {
    const path = '/streams/' + i
    const entry = object(value, path, ['attribute', 'type', 'stage'])
    return {
      attribute: id(entry.attribute, path + '/attribute'),
      type: choice(entry.type, valueTypes, path + '/type'),
      stage: choice(entry.stage, ['vertex', 'fragment', 'both'] as const, path + '/stage'),
    }
  })
  const issue = streamIssues(streams)[0]
  if (issue)
    invalid(
      '/streams/' + issue.index + '/' + issue.field,
      streams[issue.index],
      'supported mesh attribute',
      issue.message,
    )
  return streams
}

function readDisplacement(raw: unknown, read: ReadValue): Displacement<Operand> | undefined {
  if (raw === undefined) return
  const path = '/vertex/displacement'
  const entry = object(raw, path, ['space', 'limit', 'value'])
  const space = choice(entry.space, displacementSpaces, path + '/space')
  const limit = entry.limit
  if (typeof limit !== 'number' || !(limit >= 2 ** -149) || limit > 3.4028234663852886e38) {
    return invalid(
      path + '/limit',
      limit,
      'positive float32',
      'Set a positive world-space displacement limit in meters.',
    )
  }
  const at = path + '/value'
  const value = expect(read(entry.value, at, 'vertex'), at, space === 'normal' ? 'float' : 'vec3')
  return { space, limit, value }
}

/** Resolve varying signatures from the vertex graph before reading any
 * fragment roots. A vertex expression cannot refer to another varying. */
export function vertexDeclarations(raw: Record<string, unknown>) {
  const streams = readStreams(raw.streams)
  const vertex =
    raw.vertex === undefined ? undefined : object(raw.vertex, '/vertex', ['displacement', 'varyings'])
  if (vertex && vertex.displacement === undefined && vertex.varyings === undefined) {
    invalid('/vertex', vertex, 'displacement or varyings', 'The vertex stage requires at least one output.')
  }
  const fields = vertex?.varyings === undefined ? {} : names(vertex.varyings, '/vertex/varyings')
  if (vertex?.varyings !== undefined && !Object.keys(fields).length) {
    invalid(
      '/vertex/varyings',
      fields,
      'non-empty dictionary',
      'Declare at least one varying or omit varyings.',
    )
  }
  const declarations = Object.keys(fields)
    .sort()
    .map(name => {
      const path = '/vertex/varyings/' + name
      const entry = object(fields[name], path, ['type', 'interpolation', 'value'])
      const type = entry.type === undefined ? undefined : choice(entry.type, valueTypes, path + '/type')
      const interpolation =
        entry.interpolation === undefined
          ? ('perspective' as const)
          : choice(entry.interpolation, interpolationModes, path + '/interpolation')
      return { name, type, interpolation, input: entry.value, at: path + '/value' }
    })
  const varyings: Record<string, CompositionValueType> = {}
  return {
    streams,
    varyings,
    read(read: ReadValue): VertexPlan | undefined {
      if (!vertex) return
      const displacement = readDisplacement(vertex.displacement, read)
      const outputs = Object.fromEntries(
        declarations.map(({ name, type, interpolation, input, at }) => {
          const value = read(input, at, 'vertex')
          if (type) expect(value, at, type)
          varyings[name] = value.type
          return [name, { type: value.type, interpolation, value }]
        }),
      )
      return { ...(displacement && { displacement }), varyings: outputs }
    },
  }
}
