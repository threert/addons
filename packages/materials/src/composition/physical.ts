import type { MaterialPort, MaterialTextureSlot } from '../material-contract.generated.ts'
import { invalid } from './checks.ts'
import type { Instruction, LayerInstruction, Operand, surfaceAttributes } from './types.ts'

type Unit = 'ratio' | 'linear-srgb' | 'localUnits' | 'worldUnits' | 'radians' | 'mm'
type Control = {
  readonly unit: Unit
  readonly description: string
  readonly min?: number
  readonly max?: number
}
const ratio = { min: 0, max: 1, unit: 'ratio' } as const
const distance = { min: 0, max: 1_000_000 } as const

// The JSON syntax, static checks and TSL clamping use the same field ranges.
const controls = {
  transmission: { ...ratio, description: 'Fraction of light transmitted, independent of coverage alpha.' },
  thickness: {
    ...distance,
    unit: 'localUnits',
    description: 'Thickness in local model units. Zero represents a thin sheet.',
  },
  attenuationColor: {
    ...ratio,
    unit: 'linear-srgb',
    description: 'Linear RGB remaining after white light travels one attenuation distance.',
  },
  attenuationDistance: {
    ...distance,
    unit: 'worldUnits',
    description:
      'World-space distance at which white light reaches the specified transmission color. Zero disables absorption.',
  },
  ior: {
    ...ratio,
    min: 1,
    max: 2.5,
    description: 'Index of refraction relative to air. Also affects dielectric reflection.',
  },
  dispersion: {
    ...ratio,
    description:
      'Dispersion strength for transmitted light. A constant zero uses a single refraction sample.',
  },
  anisotropy: { ...ratio, description: 'Anisotropy strength. Stretches highlights along the tangent.' },
  anisotropyRotation: {
    unit: 'radians',
    description: 'Angle in radians from the tangent toward the bitangent.',
  },
  thinTransmission: {
    ...ratio,
    description:
      'Fraction of diffuse light used for thin-sheet backlighting. Defaults to 0 and requires no scene color sample.',
  },
  thinMask: { ...ratio, description: 'Local mask for thin-sheet transmission only. Defaults to 1.' },
  thinColor: {
    ...ratio,
    unit: 'linear-srgb',
    description: 'Linear RGB transmittance through a 1 mm sheet. Defaults to white.',
  },
  thinThickness: {
    ...distance,
    unit: 'mm',
    description: 'Thickness along the sheet normal in millimeters. Defaults to 1. Zero disables absorption.',
  },
} as const satisfies Partial<Record<keyof typeof surfaceAttributes, Control>>
for (const field of Object.values(controls)) Object.freeze(field)

export function physicalControl(field: string): Control | undefined {
  return Object.hasOwn(controls, field) ? controls[field as keyof typeof controls] : undefined
}

/** Direct connections retain their declared units, including through layer
 * arguments. Explicit expressions can perform conversions before the output. */
export function checkPhysicalInput(
  control: Control,
  value: Operand,
  path: string,
  ports: Record<string, MaterialPort>,
  instructions: readonly Instruction[],
  textures: Readonly<Record<string, MaterialTextureSlot>>,
) {
  const source = value.value
  if (typeof source === 'number') return
  if ('param' in source) {
    const port = ports[source.param]
    // A standalone lexical argument has a width but no bound port yet.
    if (port && port.unit !== control.unit) {
      invalid(
        path,
        port.unit,
        control.unit,
        'Convert the parameter units explicitly to match the physical surface property.',
      )
    }
  } else
    checkTextureInput(value, path, instructions, textures, control.unit === 'linear-srgb' ? 'color' : 'data')
}

/** A direct sample, including lexical aliases, keeps the transfer function
 * of its declared slot. Alpha is always data, even on color textures. */
export function checkTextureInput(
  value: Operand,
  path: string,
  instructions: readonly Instruction[],
  textures: Readonly<Record<string, MaterialTextureSlot>>,
  kind: 'color' | 'data',
) {
  const source = value.value
  if (typeof source === 'number' || !('index' in source)) return
  const input = instructions[source.index]
  if (!('sample' in input)) return
  const space = textures[input.sample].colorSpace
  if (kind === 'color' ? space === 'none' : space !== 'none' && value.channels !== 'w') {
    invalid(
      path,
      space,
      kind === 'color' ? ['srgb', 'linear-srgb'] : 'none',
      'Use a declared color space for color textures. For data, set colorSpace to none or use the alpha channel of a color texture.',
    )
  }
}

/** A zero literal can clear a lower layer at full coverage. A live zero is
 * still a potential activation and must keep the shader variant available. */
export function physicalFeature(
  layers: readonly LayerInstruction[],
  field: 'transmission' | 'anisotropy' | 'thinTransmission' | 'thinMask',
) {
  let enabled = field === 'thinMask'
  for (const { fields, mask, strength } of layers) {
    if (!fields[field] || mask.value === 0 || strength.value === 0) continue
    if (fields[field].value !== 0) enabled = true
    else if (mask.value === 1 && strength.value === 1) enabled = false
  }
  return enabled
}
