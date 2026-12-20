import { EffectError } from '../error.ts'
import { freeze } from '../source.ts'

export type DiagnosticCode =
  | 'invalid-binding'
  | 'cache-budget'
  | 'cache-history'
  | 'cache-target'
  | 'cache-state'
  | 'invalid-definition'
  | 'invalid-setting'
  | 'invalid-playback'
  | 'material-link'
  | 'geometry-link'
  | 'stage-link'
  | 'stage-fault'
  | 'variant-limit'
  | 'device-limit'
  | 'pipeline-failed'
  | 'runtime-error'
  | 'multiple-failures'
  | 'host-work'
  | 'pool-fallback'
  | 'hidden-output'
  | 'zero-opacity'
  | 'zero-gain'
  | 'zero-size'
  | 'no-color-write'
  | 'depth-never'
  | 'no-track'
  | 'waiting-signal'
  | 'before-start'
  | 'no-sample'
  | 'no-play'
  | 'no-live-particles'
  | 'hidden-root'
  | 'layer-mask'
  | 'output-mask'
  | 'culled'
  | 'budget'
  | 'thinned'
  | 'no-geometry'
  | 'trail-capacity'
  | 'event-overflow'
  | 'pool-overflow'
  | 'pool-fault'
  | 'data-overflow'
  | 'missing-input'

export interface Diagnostic {
  readonly code: DiagnosticCode
  readonly severity: 'error' | 'warning' | 'info'
  /** JSON Pointer relative to the indicated document. Child effects carry their own id. */
  readonly scope: 'effect' | 'material' | 'renderer' | 'frame' | 'runtime' | 'playback'
  readonly pointer: string
  readonly message: string
  readonly fix: string
  readonly effect?: string
  readonly layer?: string
  readonly output?: string
  readonly track?: string
  readonly part?: string
  readonly parameter?: string
  readonly global?: string
  readonly channel?: string
  readonly material?: string
  readonly play?: string
  readonly count?: number
  readonly causes?: readonly Diagnostic[]
}

type Hint = readonly [DiagnosticCode, Diagnostic['scope'], string]

function cacheHint(pointer: string): Hint {
  if (pointer === '/cache/file/mode')
    return [
      'cache-target',
      'runtime',
      'Use a native particle pool or native channel cache. Runtime previews retain live host timeline ownership.',
    ]
  if (pointer === '/cache/file/configuration')
    return [
      'cache-target',
      'renderer',
      'Match named pools, simulation settings, stage kernels, fixed routes, channel definitions and publisher order.',
    ]
  if (pointer === '/cache/file/metadata')
    return [
      'cache-state',
      'runtime',
      'Use original VFXC metadata and keep the combined configuration and clocks within 1 MiB.',
    ]
  if (pointer.startsWith('/cache/file/'))
    return [
      'cache-state',
      'runtime',
      'Load a complete VFXC v1 frame from a matching cache. Export it again if its bytes or saved state are invalid.',
    ]
  if (pointer === '/cache/maxReadbackBytes')
    return [
      'cache-budget',
      'renderer',
      'Reduce sample limits or wait for pending inspections. Channel reads need room for a ring and file transfers need one full frame.',
    ]
  if (pointer === '/cache/maxBytes' || pointer === '/cache/capacity')
    return [
      'cache-budget',
      'renderer',
      'Check frame and backup sizes. Reduce the retained frame count, clear a full cache or increase the storage budget.',
    ]
  if (/^\/cache\/(?:id|time|seek|count)$/.test(pointer))
    return [
      'cache-history',
      'runtime',
      'Inspect retained ids and timestamps. Choose a retained frame or use previous or nearest time lookup.',
    ]
  if (pointer === '/cache/commands')
    return [
      'cache-state',
      'runtime',
      'Submit pending births and kills on every connected pool before capturing or restoring state.',
    ]
  if (pointer === '/cache/preview')
    return ['cache-state', 'runtime', 'Call resume() before capturing another live frame.']
  if (pointer === '/cache/channels/epoch')
    return [
      'cache-state',
      'runtime',
      'Finish or abort the open channel epoch before capturing, seeking or restoring.',
    ]
  if (pointer.startsWith('/cache/channels/read'))
    return [
      'cache-target',
      'runtime',
      'Use readChannel with a retained capture id and a channel declared in this registry.',
    ]
  if (pointer === '/cache/channels')
    return [
      'cache-target',
      'runtime',
      'Pass a live GPU registry and release its previous coordinated cache before reserving another.',
    ]
  if (pointer.startsWith('/cache/channels/') || /^\/cache\/layers\/[^/]+\/channels$/.test(pointer))
    return [
      'cache-target',
      'runtime',
      'Use createChannelCache with every active runtime and native pool on the same registry, including event graph peers.',
    ]
  if (/^\/cache\/(?:layers|play)\b/.test(pointer))
    return [
      'cache-target',
      'runtime',
      'Use one active runtime play or supply every connected native event pool from the same device.',
    ]
  return [
    'cache-state',
    'runtime',
    'Check the cache settings and source lifetime. Recreate the cache after replacing a play, device or stage sequence.',
  ]
}

function hint(pointer: string): Hint {
  if (/^\/effects\/[^/]+\//.test(pointer)) return hint(pointer.replace(/^\/effects\/[^/]+/, ''))
  if (/^\/params\/[^/]+\/global(?:\/|$)/.test(pointer))
    return [
      'invalid-binding',
      'effect',
      'Match the parameter reference, type, range and units to the global collection before loading this effect.',
    ]
  if (/^\/globals(?:\/|$)/.test(pointer))
    return [
      'invalid-binding',
      'runtime',
      'Supply a parameter collection with compatible definitions and a versioned snapshot of valid values.',
    ]
  if (/^\/gpuChannels(?:\/|$)/.test(pointer))
    return [
      'invalid-binding',
      'renderer',
      'Check the device channel registry, field types, capacity, retention and overflow policy.',
    ]
  if (/^\/data\/channels(?:\/|$)/.test(pointer))
    return [
      'invalid-binding',
      'effect',
      'Match the declared channel fields, capacity, retention and overflow to the registered channel.',
    ]
  if (/^\/channelBursts(?:\/|$)/.test(pointer))
    return [
      'invalid-binding',
      'renderer',
      'Match the target emitter, immediate burst track and declared channel columns to the device registry.',
    ]
  if (/^\/cache(?:\/|$)/.test(pointer)) return cacheHint(pointer)
  if (
    /^\/(?:variantBudget|shaderBudget|workloadBudget|variantProfile|variantGrowthBudget)(?:\/|$)/.test(
      pointer,
    )
  )
    return [
      'variant-limit',
      'renderer',
      'Inspect the shader and pipeline groups. Reuse a compatible program or raise this limit.',
    ]
  if (/^\/prewarm\b/.test(pointer))
    return [
      'pipeline-failed',
      'renderer',
      'Check the material shader, pass attachments and sample count for this target.',
    ]
  if (/^\/(?:script|frames|play|commands|samples|eventLimit|expected|actual|compare)\b/.test(pointer))
    return [
      'invalid-playback',
      'playback',
      'Correct this field in the replay input and repeat the same frame sequence.',
    ]
  if (
    /^\/(?:execution\/.+|pool\/(?!device\b).+|diagnostics|performance|frame|budgets|quality|timing)\b/.test(
      pointer,
    )
  )
    return [
      'invalid-setting',
      pointer.startsWith('/frame') ? 'frame' : 'renderer',
      'Correct this option before the next draw.',
    ]
  if (/^\/(?:renderer|device|execution|capabilities|pool)\b/.test(pointer))
    return [
      'device-limit',
      'renderer',
      'Check the initialized device capabilities and reduce the requested buffer or dispatch size.',
    ]
  if (/^\/(?:runtime|plays|player|state|deltaSeconds)\b/.test(pointer))
    return ['runtime-error', 'runtime', 'Check the active generation, play state and update arguments.']
  if (/\/stages(?:\/|$)/.test(pointer))
    return [
      'stage-link',
      'effect',
      'Check the kernel registration, resource names, iteration domain and read/write signatures.',
    ]
  if (/\/shape\/mesh(?:\/|$)/.test(pointer))
    return [
      'geometry-link',
      'effect',
      'Load a mesh with this id and the attributes required by its material.',
    ]
  if (/^\/materials(?:\/|$)/.test(pointer))
    return [
      'material-link',
      'material',
      'Check the program id, exposed ports, semantics and render state in the resource library.',
    ]
  if (/\/settings\/(?:output\/|outputs\/[^/]+\/)?(?:material|bindings)(?:\/|$)/.test(pointer))
    return [
      'material-link',
      'effect',
      'Link the material id and check the output type, required inputs and animatable port types.',
    ]
  if (/^\/(?:bindings|parameters|events|surfaces|data\/tables)\b/.test(pointer))
    return ['missing-input', 'effect', 'Match the input name, type and shape to the effect declarations.']
  return [
    'invalid-definition',
    'effect',
    'Correct the indicated value using the expected type or constraint.',
  ]
}

function identify(pointer: string) {
  const parts = pointer
    .split('/')
    .slice(1)
    .map(p => p.replaceAll('~1', '/').replaceAll('~0', '~'))
  const named: {
    effect?: string
    layer?: string
    output?: string
    track?: string
    material?: string
    part?: string
    parameter?: string
    global?: string
    channel?: string
  } = {}
  if (parts[0] === 'effects' && parts[1]) {
    if (!/^\d+$/.test(parts[1])) named.effect = parts[1]
    parts.splice(0, 2)
  }
  const [kind, key, scope, output, name] = parts
  if (kind === 'layers' && key) {
    named.layer = key
    if (scope === 'settings' && output === 'output') named.output = 'main'
    if (scope === 'settings' && output === 'outputs' && name) named.output = name
  }
  if (kind === 'timeline' && key) named.track = key
  if (kind === 'parts' && key) named.part = key
  if (kind === 'params' && key) named.parameter = key
  if (kind === 'globals' && key) named.global = key
  if (kind === 'gpuChannels' && key) named.channel = key
  if (kind === 'channelBursts' && key) {
    named.effect = key
    if (scope) named.layer = scope
  }
  if (kind === 'cache' && key === 'layers' && scope) named.layer = scope
  if (kind === 'cache' && key === 'channels' && scope === 'read' && output) named.channel = output
  if (kind === 'data' && key === 'emitters' && scope) named.layer = scope
  if (kind === 'data' && key === 'channels' && scope) named.channel = scope
  if (kind === 'materials' && key) named.material = key
  return named
}

// A host can throw any JS value. Avoid invoking accessors, coercions or
// caller-provided array methods while recording the original failure.
function ownValue(object: object, key: PropertyKey): unknown {
  try {
    const field = Object.getOwnPropertyDescriptor(object, key)
    if (field && Object.hasOwn(field, 'value')) return field.value
  } catch {
    /* A proxy can deny inspection of an individual property. */
  }
}

function errorPrototype(value: object) {
  // A proxy can even return itself as its prototype. Bound the walk.
  let parent: object | null = value
  for (let i = 0; parent && i < 32; i++) {
    parent = Object.getPrototypeOf(parent)
    if (parent === EffectError.prototype || parent === AggregateError.prototype || parent === Error.prototype)
      return parent
  }
}

function runtimeFailure(message = 'Unknown runtime failure'): Diagnostic {
  return {
    code: 'runtime-error',
    scope: 'runtime',
    severity: 'error',
    pointer: '',
    message,
    fix: 'Check the operation inputs and resource lifetime.',
  }
}

/** Preserve source pointers and aggregate causes. Only detached records and
 * primitive strings reach freeze(). Bound both nesting and repeated branches. */
export function explainError(error: unknown): Diagnostic {
  const active = new Set<object>()
  let remaining = 4096
  function explain(e: unknown): Diagnostic {
    if (typeof e === 'string') return runtimeFailure(e)
    if (!e || typeof e !== 'object') return runtimeFailure()
    try {
      const prototype = errorPrototype(e)
      if (!prototype) return runtimeFailure()
      if (prototype === EffectError.prototype) {
        const pointer = ownValue(e, 'pointer'),
          expected = ownValue(e, 'expected')
        if (typeof pointer === 'string' && typeof expected === 'string') {
          const [code, scope, fix] = hint(pointer)
          return { code, scope, severity: 'error', pointer, message: expected, fix, ...identify(pointer) }
        }
      }
      const raw = ownValue(e, 'message'),
        message = typeof raw === 'string' ? raw : 'Unknown runtime failure'
      if (prototype !== AggregateError.prototype || active.has(e)) return runtimeFailure(message)
      const errors = ownValue(e, 'errors')
      if (!Array.isArray(errors)) return runtimeFailure(message)
      const length = ownValue(errors, 'length')
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0)
        return runtimeFailure(message)
      const causes: Diagnostic[] = []
      active.add(e)
      try {
        for (let i = 0; i < length; i++) {
          if (!remaining || active.size > 32) {
            causes.push({ ...runtimeFailure('Additional aggregate causes omitted.'), count: length - i })
            break
          }
          remaining--
          causes.push(explain(ownValue(errors, i)))
        }
      } finally {
        active.delete(e)
      }
      return {
        code: 'multiple-failures',
        scope: 'runtime',
        severity: 'error',
        pointer: '',
        message,
        causes,
        fix: 'Inspect each cause, including failures during cleanup.',
      }
    } catch {
      // Revoked proxies can throw even in getPrototypeOf or Array.isArray.
      return runtimeFailure()
    }
  }
  return freeze(explain(error))
}

/** Preserve the planner's full reason alongside a next step for the author. */
export function hostHint(reason: string) {
  if (/requested|explicit/i.test(reason))
    return 'Review the requested execution mode if the host work is unintentional.'
  if (/small|stationary/i.test(reason))
    return 'This route avoids dispatch overhead. Measure frame timings before changing the burst.'
  if (/device|storage|buffer|workgroup|texture/i.test(reason))
    return 'Compare the reservation with initialized device limits and the available execution paths.'
  if (/partial|selection|adaptive|budget/i.test(reason))
    return 'Inspect the quality grant and view selection for this burst.'
  if (/host|history|trail|binding|attribute|simulation/i.test(reason))
    return 'Inspect the referenced operations and output bindings. Keep the host path for required CPU semantics.'
  return 'Inspect the rejected paths and the per-stage execution plan.'
}
