import { functionCatalog, type FunctionDescriptor } from '../functions/catalog.ts'

/** Named inputs for the expression functions. All use the same signature
 * format as the existing TSL function catalogue. */
const stages = ['vertex', 'fragment'] as const
const coord = { name: 'uv', type: 'vec2', unit: 'uv', description: 'Sampling coordinates.' } as const
const scalar = { name: 'value', type: 'float', unit: 'none', description: 'Input value.' } as const
const linear = { type: 'vec3', unit: 'linear-srgb', description: 'Linear RGB color.' } as const
const mask = { type: 'float', unit: 'ratio', description: 'Coverage from 0 to 1.' } as const
const center = { type: 'vec2', unit: 'uv', default: [0.5, 0.5], description: 'Shape center.' } as const
const radius = { type: 'float', unit: 'uv', min: 0, default: 0.4, description: 'Radius.' } as const
const feather = {
  type: 'float',
  unit: 'uv',
  min: 0,
  default: 0.02,
  description: 'Width of the inward fade from the edge.',
} as const
const ring = {
  center,
  radius,
  feather,
  width: { type: 'float', unit: 'uv', min: 0, default: 0.1, description: 'Full ring width.' },
} as const
const cells = { type: 'float', unit: 'count', min: 1, max: 64, integer: true, default: 1 } as const
const black = { ...linear, min: 0, default: [0, 0, 0], description: 'Start color.' } as const
const white = { ...linear, min: 0, default: [1, 1, 1], description: 'End color.' } as const
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const member of Object.values(value)) freeze(member)
    Object.freeze(value)
  }
  return value
}

export const compositionFunctions = freeze({
  ...functionCatalog,
  rotateUV: {
    label: 'Rotate UV',
    stages,
    description: 'Rotate counterclockwise around the specified center by an angle in turns.',
    inputs: [coord],
    parameters: {
      center,
      turns: { type: 'float', unit: 'turns', default: 0, description: 'Number of turns.' },
    },
    output: coord,
  },
  tileUV: {
    label: 'Tile and offset',
    stages,
    description:
      'Scale the coordinates, then offset them. Coordinates stay continuous so the sampler controls addressing.',
    inputs: [coord],
    parameters: {
      scale: { type: 'vec2', unit: 'factor', default: [1, 1], description: 'Scale factors along U and V.' },
      offset: { type: 'vec2', unit: 'uv', default: [0, 0], description: 'UV offset.' },
    },
    output: coord,
  },
  flipbookUV: {
    label: 'Flipbook UV',
    stages,
    description:
      'Read frames from the top left, moving right across each row as in VFX atlases. Clamp cell UVs to [0, 1] before applying the inset.',
    inputs: [
      coord,
      {
        name: 'frame',
        type: 'float',
        unit: 'frames',
        description: 'Zero-based frame number. Values round down and wrap, including negative values.',
      },
    ],
    parameters: {
      columns: { ...cells, description: 'Cells per row.' },
      rows: { ...cells, description: 'Rows in the atlas.' },
      inset: {
        type: 'vec2',
        unit: 'ratio',
        min: 0,
        max: 0.5,
        default: [0, 0],
        description:
          'Fraction to inset on each side along U and V. An inset of 0.5 samples only the center of that axis.',
      },
    },
    output: coord,
  },
  discMask: {
    label: 'Disc mask',
    stages,
    description: 'Fill a disc with optional inward feathering.',
    inputs: [coord],
    parameters: { center, radius, feather },
    output: mask,
  },
  ringMask: {
    label: 'Ring mask',
    stages,
    description: 'Draw a ring of the specified width with optional feathering on both edges.',
    inputs: [coord],
    parameters: ring,
    output: mask,
  },
  arcMask: {
    label: 'Arc mask',
    stages,
    description:
      'Sweep counterclockwise across the wrap point as needed. Feather the radial edges and endpoints separately. Zero width produces an empty mask.',
    inputs: [coord],
    parameters: {
      ...ring,
      start: {
        type: 'float',
        unit: 'turns',
        default: 0,
        description: 'Start angle in turns from the positive U axis. Wraps every turn.',
      },
      sweep: {
        type: 'float',
        unit: 'turns',
        min: 0,
        max: 1,
        default: 0.25,
        description: 'Sweep in turns. A value of 0 gives an empty mask and 1 gives a full ring.',
      },
      endFeather: {
        type: 'float',
        unit: 'turns',
        min: 0,
        max: 0.5,
        default: 0.02,
        description: 'Inward feathering at each endpoint, in turns. Use 0 for sharp edges.',
      },
    },
    output: mask,
  },
  boxMask: {
    label: 'Rounded rectangle mask',
    stages,
    description:
      'Set the half-width and half-height separately. The corner radius is limited to the smaller of the two.',
    inputs: [coord],
    parameters: {
      center,
      feather,
      extent: {
        type: 'vec2',
        unit: 'uv',
        min: 0,
        default: [0.4, 0.3],
        description: 'Half-width and half-height.',
      },
      corner: { type: 'float', unit: 'uv', min: 0, default: 0.08, description: 'Corner radius.' },
    },
    output: mask,
  },
  remap: {
    label: 'Remap range',
    stages,
    description:
      'Map linearly between ranges, allowing reversal and extrapolation. A zero-length source range maps to the start of the target range.',
    inputs: [scalar],
    parameters: {
      source: { type: 'vec2', unit: 'none', default: [0, 1], description: 'Source range.' },
      target: { type: 'vec2', unit: 'none', default: [0, 1], description: 'Target range.' },
    },
    output: scalar,
  },
  heightBlend: {
    label: 'Height blend weight',
    stages,
    description:
      'A higher top layer covers the base sooner. Heights and weights are clamped to [0, 1]. Weights of 0 and 1 pass through exactly.',
    inputs: [
      { name: 'base', type: 'float', unit: 'ratio', description: 'Base layer height.' },
      { name: 'layer', type: 'float', unit: 'ratio', description: 'Top layer height.' },
      { name: 'weight', type: 'float', unit: 'ratio', description: 'Original coverage of the top layer.' },
    ],
    parameters: {
      width: {
        type: 'float',
        unit: 'ratio',
        min: 0,
        max: 1,
        default: 0.2,
        description:
          'Linear transition width in weight space. At 0 the blend switches abruptly, with ties favoring the top layer. At 1 it uses the original coverage.',
      },
    },
    output: { ...mask, description: 'Top layer weight for a layer mask or the third input to mix.' },
  },
  colorRamp: {
    label: 'Two-color ramp',
    stages,
    description: 'Clamp the input to [0, 1] and interpolate in linear color space.',
    inputs: [scalar],
    parameters: { low: black, high: white },
    output: linear,
  },
  luminance: {
    label: 'Linear luminance',
    stages,
    description: 'Compute luminance using the weighted sum of linear sRGB channels.',
    inputs: [{ ...linear, name: 'color' }],
    parameters: {},
    output: scalar,
  },
  unpackNormal: {
    label: 'Decode two-channel normal',
    stages,
    description:
      'Decode two channels in [0, 1] into a unit vector on the positive Z hemisphere. The caller handles space transforms.',
    inputs: [{ name: 'rg', type: 'vec2', unit: 'ratio', description: 'Two encoded normal components.' }],
    parameters: {
      strength: {
        type: 'float',
        unit: 'ratio',
        min: 0,
        default: 1,
        description: 'Scale factor for the X and Y components.',
      },
    },
    output: { type: 'vec3', unit: 'direction', description: 'Decoded unit vector.' },
  },
  depthFade: {
    label: 'Depth fade',
    stages,
    description:
      'Compute coverage from the difference between two positive depths. Scene depth can supply the background value.',
    inputs: [
      { name: 'surface', type: 'float', unit: 'm', description: 'Depth of the current surface.' },
      { name: 'background', type: 'float', unit: 'm', description: 'Background depth.' },
    ],
    parameters: {
      distance: {
        type: 'float',
        unit: 'm',
        min: 0.000001,
        default: 0.25,
        description: 'Depth separation needed for full visibility.',
      },
    },
    output: mask,
  },
} as const satisfies Record<string, FunctionDescriptor>)
export type CompositionFunctionName = keyof typeof compositionFunctions

/** Ternary order follows mix(a,b,t), clamp(x,lo,hi), smoothstep(lo,hi,x).
 * Constructors concatenate scalar or vector operands without implicit padding. */
export const compositionOperators = freeze({
  unary: [
    'negate',
    'abs',
    'sign',
    'oneMinus',
    'saturate',
    'floor',
    'ceil',
    'round',
    'fract',
    'sin',
    'cos',
    'atan',
    'sqrt',
    'log2',
    'exp2',
    'length',
    'normalize',
    'dFdx',
    'dFdy',
    'fwidth',
  ],
  binary: [
    'add',
    'subtract',
    'multiply',
    'divide',
    'mod',
    'pow',
    'min',
    'max',
    'step',
    'dot',
    'cross',
    'distance',
    'reflect',
  ],
  ternary: ['mix', 'clamp', 'smoothstep'],
  construct: ['vec2', 'vec3', 'vec4'],
} as const)
type Operators = typeof compositionOperators
export type CompositionOperation<T> =
  | { readonly op: Operators['unary'][number]; readonly a: T }
  | { readonly op: Operators['binary'][number]; readonly a: T; readonly b: T }
  | { readonly op: Operators['ternary'][number]; readonly a: T; readonly b: T; readonly c: T }
  | { readonly op: Operators['construct'][number]; readonly components: readonly T[] }
