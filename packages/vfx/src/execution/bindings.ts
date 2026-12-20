import type { MaterialBinding, MaterialProgramSpec } from '../material-types.ts'
import type { Output } from '../model.ts'

/** Only constants, explicit curves and the normalized particle phase are
 * directly available to the shader. All other reads use a host-produced row. */
export function hostSource(value: MaterialBinding) {
  return (
    typeof value !== 'number' &&
    !Array.isArray(value) &&
    !('curve' in value) &&
    !('particle' in value && value.particle === 'phase')
  )
}

/** The same material ports cross the vertex/fragment interface whether
 * dynamic inputs originate in an instance stream or a resident table. */
export function bindingInterface(
  spec: MaterialProgramSpec,
  bindings?: Readonly<Record<string, MaterialBinding>>,
) {
  const inputs: Record<string, MaterialProgramSpec['parameters'][string]['type']> = Object.create(null)
  let varyingComponents = 0
  for (const [name, source] of Object.entries(bindings ?? {})) {
    const port = spec.parameters[name]
    if (hostSource(source)) inputs[name] = port.type
    else if (port.stage !== 'vertex' && typeof source === 'object' && !Array.isArray(source))
      varyingComponents++
  }
  return { inputs, varyingComponents }
}

export function bindingCost(output: Output, material?: MaterialProgramSpec) {
  let hosts = 0,
    components = 0,
    keys = 0,
    curves = 0,
    device = 0
  for (const [name, source] of Object.entries(output.bindings ?? {})) {
    if (hostSource(source)) {
      const type = material?.parameters[name]?.type
      hosts++
      components += type === 'vec4' ? 4 : type === 'color' || type === 'vec3' ? 3 : 1
      continue
    }
    device++
    if (typeof source === 'object' && 'curve' in source) {
      if (source.curve.length > 16) throw RangeError('More than 16 material keys in one channel')
      curves++
      keys += 1 + source.curve.length
    }
  }
  const stage = hosts ? (device ? 'mixed' : 'cpu') : device ? 'vertex' : 'none'
  return { stage, components, keys, curves } as const
}
