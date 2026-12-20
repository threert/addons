/** JSON-compatible signatures for agent discovery. This entry never loads Three. */
export type FunctionType = 'float' | 'vec2' | 'vec3'
export type Coordinate2 = readonly [number, number]
export type Triple = readonly [number, number, number]
export type Literal<T extends FunctionType> = T extends 'float'
  ? number
  : T extends 'vec2'
    ? Coordinate2
    : Triple

interface Slot {
  readonly type: FunctionType
  readonly unit: string
  readonly description: string
}
export interface FunctionParameter extends Slot {
  readonly default?: number | Coordinate2 | Triple
  readonly min?: number
  readonly max?: number
  readonly integer?: boolean
}
export interface FunctionDescriptor {
  readonly label: string
  readonly description: string
  readonly inputs: readonly (Slot & { readonly name: string })[]
  readonly parameters: Readonly<Record<string, FunctionParameter>>
  readonly output: Slot
  /** Fragment derivatives are needed only when an automatic footprint is used. */
  readonly stages: readonly ('vertex' | 'fragment' | 'compute')[]
  readonly automaticFootprint?: { readonly source: string; readonly stage: 'fragment' }
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

const uv = {
  name: 'uv',
  type: 'vec2',
  unit: 'uv',
  description: '2D sample coordinates without automatic wrapping.',
} as const
const center = { type: 'vec2', unit: 'uv', default: [0.5, 0.5], description: 'Center of rotation.' } as const
const coverage = { type: 'float', unit: 'ratio', description: 'Coverage from 0 to 1.' } as const
const stages = ['vertex', 'fragment', 'compute'] as const
const ratio = (value: number, description: string) =>
  ({
    type: 'float',
    unit: 'ratio',
    default: value,
    min: 0,
    max: 1,
    description,
  }) as const
const rgb = (color: Triple, description: string) =>
  ({
    type: 'vec3',
    unit: 'linear-srgb',
    default: color,
    min: 0,
    description,
  }) as const

/** Keys are exactly the named exports of @threert/materials/nodes.
 * Call with inputs in order, then a single optional parameters object.
 * Each argument accepts a matching TSL node or a literal number/tuple. */
export const functionCatalog = freeze({
  valueNoise2D: {
    label: '2D value noise',
    stages,
    description:
      'Deterministic noise with cubic interpolation between integer lattice points. Use it as a dissolve field or combine two samples into a warp vector.',
    inputs: [uv],
    parameters: {
      scale: {
        type: 'float',
        unit: 'cells/uv',
        default: 1,
        min: 0,
        description: 'Cells per UV unit. Zero samples the origin.',
      },
      seed: {
        type: 'float',
        unit: 'seed',
        default: 0,
        min: 0,
        max: 65535,
        integer: true,
        description: 'Integer seed for the pattern.',
      },
    },
    output: { type: 'float', unit: 'ratio', description: 'Continuous scalar from 0 to 1.' },
  },
  heatRamp: {
    label: 'Three-color heat ramp',
    stages,
    description:
      'Interpolates from cold through warm to hot in linear RGB, including HDR colors. Heat outside the range uses the nearest endpoint color.',
    inputs: [{ name: 'heat', type: 'float', unit: 'ratio', description: 'Relative heat.' }],
    parameters: {
      cold: rgb([0, 0, 0], 'Color at heat = 0.'),
      warm: rgb([1, 0.16, 0.01], 'Middle color.'),
      hot: rgb([3, 2.2, 1.1], 'Color at heat = 1.'),
      pivot: {
        type: 'float',
        unit: 'ratio',
        default: 0.5,
        min: 0.0001,
        max: 0.9999,
        description: 'Heat at the middle color.',
      },
    },
    output: { type: 'vec3', unit: 'linear-srgb', description: 'Linear HDR color without alpha.' },
  },
  polarUV: {
    label: 'Polar coordinates',
    stages,
    description:
      'Measures the angle counterclockwise from positive U, using zero at the center. Adds rotation and wraps each turn.',
    inputs: [uv],
    parameters: {
      center,
      rotation: { type: 'float', unit: 'turns', default: 0, description: 'Angular offset in turns.' },
    },
    output: {
      type: 'vec2',
      unit: 'turns,uv',
      description:
        'The x component is the angle in [0, 1) turns. The y component is the distance from the center.',
    },
  },
  swirlUV: {
    label: 'Local swirl',
    stages,
    description:
      'Rotates sample coordinates inside the radius. Rotation fades smoothly to zero at the boundary and leaves outer coordinates unchanged.',
    inputs: [uv],
    parameters: {
      center,
      radius: {
        type: 'float',
        unit: 'uv',
        default: 0.5,
        min: 0,
        description: 'Radius of influence. Zero disables the swirl.',
      },
      turns: {
        type: 'float',
        unit: 'turns',
        default: 0.25,
        description: 'Turns at the center. Positive values rotate counterclockwise.',
      },
    },
    output: { type: 'vec2', unit: 'uv', description: 'Rotated sample coordinates.' },
  },
  flowUV: {
    label: 'UV scrolling and warping',
    stages,
    description:
      'Subtracts velocity times the host-supplied time from the original UV coordinates, then adds the scaled warp.',
    inputs: [uv],
    parameters: {
      time: {
        type: 'float',
        unit: 's',
        default: 0,
        description: 'Time in seconds. Supports negative values and replay.',
      },
      velocity: { type: 'vec2', unit: 'uv/s', default: [0, 0], description: 'Pattern velocity.' },
      warp: {
        type: 'vec2',
        unit: 'uv',
        default: [0, 0],
        description: 'Signed offset from a two-channel flow field or noise.',
      },
      strength: { type: 'float', unit: 'factor', default: 1, description: 'Warp multiplier.' },
    },
    output: {
      type: 'vec2',
      unit: 'uv',
      description: 'Unwrapped coordinates preserve continuous derivatives.',
    },
  },
  dissolveEdge: {
    label: 'Dissolve with a glowing edge',
    stages,
    description:
      'Dissolves low field values first. The glow stays on the visible side. Progress 0 shows everything and 1 hides everything, with no glow at either endpoint.',
    inputs: [{ name: 'field', type: 'float', unit: 'ratio', description: 'Field value clamped to [0, 1].' }],
    parameters: {
      progress: ratio(0.5, 'Dissolve progress.'),
      width: ratio(0.08, 'Glow width in field units. Zero disables the glow.'),
      softness: ratio(0.01, 'Smoothing distance on each side of the threshold. Zero gives a sharp edge.'),
    },
    output: {
      type: 'vec2',
      unit: 'ratio,ratio',
      description:
        'The x component is the remaining coverage and y is the glow coverage, with 0 <= y <= x <= 1.',
    },
  },
  fresnelMask: {
    label: 'Two-sided Fresnel mask',
    stages,
    description:
      'Uses the absolute dot product of the normalized normal and view vectors. Brightest at grazing angles. Returns zero if either vector is zero.',
    inputs: [
      { name: 'normal', type: 'vec3', unit: 'direction', description: 'Surface normal.' },
      {
        name: 'view',
        type: 'vec3',
        unit: 'direction',
        description: 'Vector toward the camera in the same space as the normal.',
      },
    ],
    parameters: {
      power: {
        type: 'float',
        unit: 'exponent',
        default: 3,
        min: 0.001,
        description: 'Higher exponents narrow the rim.',
      },
    },
    output: coverage,
  },
  ribbonMask: {
    label: 'Ribbon mask',
    stages,
    description:
      'U runs along the ribbon and V across it. Both ends fade inward. The ribbon is centered at V = 0.5. An empty interval or zero width returns zero.',
    inputs: [uv],
    parameters: {
      start: ratio(0, 'Start along U.'),
      end: ratio(1, 'End along U.'),
      feather: ratio(0.08, 'Fade distance at each end, capped at half the interval.'),
      width: ratio(1, 'Full width. A value of 1 covers the entire V range.'),
      softness: ratio(0.12, 'Fade distance on each side, capped at half the width.'),
    },
    output: coverage,
  },
  stripeMask: {
    label: 'Antialiased stripes',
    stages,
    description:
      'Integrates rectangular stripes to preserve average coverage across multiple cycles. Omitting footprint uses fwidth and requires the fragment stage.',
    inputs: [
      {
        name: 'phase',
        type: 'float',
        unit: 'cycles',
        description: 'Unwrapped phase. Each cycle starts at an integer.',
      },
    ],
    parameters: {
      duty: ratio(0.5, 'Bright fraction of each cycle.'),
      footprint: {
        type: 'float',
        unit: 'cycles/pixel',
        min: 0,
        description:
          'Full phase span of one pixel. Supply a number or node to avoid derivatives. Zero samples a single point.',
      },
    },
    automaticFootprint: { source: 'phase', stage: 'fragment' },
    output: coverage,
  },
  detailVisibility: {
    label: 'Detail visibility',
    stages,
    description:
      'Fades fine detail as each pixel spans more of the texture. Omitting footprint uses fwidth and requires the fragment stage.',
    inputs: [
      {
        name: 'coord',
        type: 'float',
        unit: 'coordinate',
        description: 'Continuous scalar coordinate used for detail, such as V before tiling or a radius.',
      },
    ],
    parameters: {
      start: {
        type: 'float',
        unit: 'coordinate/pixel',
        min: 0,
        default: 0.008,
        description: 'Detail remains fully visible up to this span.',
      },
      end: {
        type: 'float',
        unit: 'coordinate/pixel',
        min: 0,
        default: 0.038,
        description: 'Span at which detail disappears. The minimum transition width is 0.0000001.',
      },
      footprint: {
        type: 'float',
        unit: 'coordinate/pixel',
        min: 0,
        description: 'Full coordinate span of one pixel. Supply this value to avoid derivatives.',
      },
    },
    automaticFootprint: { source: 'coord', stage: 'fragment' },
    output: coverage,
  },
} as const satisfies Readonly<Record<string, FunctionDescriptor>>)
export type FunctionName = keyof typeof functionCatalog
