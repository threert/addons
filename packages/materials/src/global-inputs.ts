import { Vector3, type Node } from 'three/webgpu'
import { uniform } from 'three/tsl'
import type { MaterialProgramSpec } from './program-types.ts'
import {
  checkedParameterSource,
  type ParameterSource,
  type ParameterSnapshot,
} from './collection.generated.ts'
import { MaterialError, plain, pointer } from './parameters.ts'
import { copyJSON } from './instance-source.ts'

export type GlobalInputBindings = Readonly<Record<string, string>>
export interface GlobalInputs {
  /** Spread these first, then provide any explicit instance or particle inputs. */
  readonly inputs: Readonly<Record<string, Node>>
  /** Uniforms also synchronize on render. This hook is useful for manual graph evaluation. */
  sync(): ParameterSnapshot
}

/** Resolve a global collection to stable TSL uniforms. No callbacks are stored
 * on the collection, so a discarded graph cannot keep a draw alive. */
export function createGlobalInputs(
  spec: MaterialProgramSpec,
  globals: ParameterSource,
  mapping: GlobalInputBindings,
): GlobalInputs {
  const bindings = copyJSON(mapping, '/bindings')
  if (!plain(bindings) || !Object.keys(bindings).length) {
    throw new MaterialError(
      'INVALID_GLOBAL_BINDINGS',
      '/bindings',
      bindings,
      'dictionary',
      'Specify a global parameter for each dynamic input.',
    )
  }
  if (!globals || typeof globals.snapshot !== 'function' || !plain(globals.definitions)) {
    throw new MaterialError(
      'INVALID_GLOBALS',
      '/globals',
      globals,
      'ParameterSource',
      'Provide a shared parameter collection.',
    )
  }
  const checked = checkedParameterSource(globals)
  let previous: ParameterSnapshot | undefined
  const writers: ((frame: ParameterSnapshot) => void)[] = []
  const inputs: Record<string, Node> = Object.create(null)
  function sync() {
    const frame = checked.snapshot()
    if (frame !== previous) {
      for (const write of writers) write(frame)
      previous = frame
    }
    return frame
  }
  function onRender() {
    sync()
    return undefined
  }
  for (const [key, name] of Object.entries(bindings)) {
    const path = '/bindings/' + pointer(key)
    const port = Object.hasOwn(spec.parameters, key) ? spec.parameters[key] : undefined
    if (!port?.animatable || !spec.ports.includes(key)) {
      throw new MaterialError(
        'INVALID_GLOBAL_PORT',
        path,
        key,
        spec.ports,
        'Choose a material input that supports dynamic updates.',
      )
    }
    if (typeof name !== 'string' || !Object.hasOwn(checked.definitions, name)) {
      throw new MaterialError(
        'UNKNOWN_GLOBAL',
        path,
        name,
        Object.keys(checked.definitions),
        'Specify a declared global parameter.',
      )
    }
    const source = checked.definitions[name]
    const unit = source.type === 'color' ? source.space : source.unit
    const compatible = source.type === port.type || (source.type === 'color' && port.type === 'vec3')
    if (!compatible || unit !== port.unit) {
      throw new MaterialError(
        'GLOBAL_TYPE_MISMATCH',
        path,
        [source.type, unit],
        [port.type, port.unit],
        'The global parameter and material port must have the same type and unit.',
      )
    }
    const min = port.min ?? (port.type === 'color' ? 0 : -Infinity)
    const max = port.max ?? (port.type === 'color' ? 1 : Infinity)
    if (source.type !== 'color' && (source.range[0] < min || source.range[1] > max)) {
      throw new MaterialError(
        'GLOBAL_RANGE_MISMATCH',
        path,
        source.range,
        [min, max],
        'The global parameter range exceeds the material input range.',
      )
    }
    if (source.type === 'float') {
      const node = uniform(0).onRenderUpdate(onRender)
      writers.push(frame => {
        node.value = frame.values[name] as number
      })
      inputs[key] = node
    } else {
      const node = uniform(new Vector3()).onRenderUpdate(onRender)
      const clamp = (x: number) => Math.max(min, Math.min(max, x))
      writers.push(frame => {
        const [x, y, z] = frame.values[name] as readonly [number, number, number]
        node.value.set(clamp(x), clamp(y), clamp(z))
      })
      inputs[key] = node
    }
  }
  sync()
  return Object.freeze({ inputs: Object.freeze(inputs), sync })
}
