import { COMPOSITION_FORMAT, type MaterialComposition } from '../../src/composition/plan.ts'

/** Share one texture instruction within each stage, then combine the interpolated
 * value with screen color, center depth and a mirrored depth tap. */
export const graph = {
  format: COMPOSITION_FORMAT,
  model: 'unlit',
  textures: { height: { type: 'texture2d', resource: 'Height', stage: 'both', colorSpace: 'none' } },
  streams: [{ attribute: 'gradient', type: 'float', stage: 'vertex' }],
  vertex: {
    varyings: {
      slope: { value: { stream: 'gradient' }, interpolation: 'linear' },
      height: { value: { node: 'texel', channels: 'r' }, interpolation: 'flat' },
      mirror: { value: { node: 'reverse' } },
    },
  },
  nodes: {
    texel: { sample: 'height', uv: { input: 'uv' }, level: 0 },
    reverse: { op: 'oneMinus', a: { input: 'uv' } },
    backdrop: { scene: 'color' },
    here: { scene: 'depth' },
    there: { scene: 'depth', uv: { varying: 'mirror' } },
    ramp: { op: 'multiply', a: { varying: 'slope' }, b: 0.5 },
    red: { op: 'add', a: { node: 'ramp' }, b: { node: 'texel', channels: 'r' } },
    green: { op: 'add', a: { varying: 'height' }, b: { node: 'backdrop', channels: 'g' } },
    blue: { op: 'mix', a: { node: 'here' }, b: { node: 'there' }, c: 0.25 },
    rgb: { op: 'vec3', components: [{ node: 'red' }, { node: 'green' }, { node: 'blue' }] },
  },
  surfaces: { result: { color: { node: 'rgb' }, opacity: { node: 'texel', channels: 'a' } } },
  layers: [{ id: 'main', surface: 'result' }],
} as const satisfies MaterialComposition
