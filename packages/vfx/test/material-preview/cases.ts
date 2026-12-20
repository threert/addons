import {
  COMPOSITION_FORMAT,
  COMPOSITION_ASSET_FORMAT,
  type CompositionAssets,
  type MaterialComposition,
} from '@threert/materials/authoring'

const format = COMPOSITION_ASSET_FORMAT
export const assets = {
  Edge: {
    format,
    kind: 'mask',
    inputs: { amount: 'float' },
    nodes: { boost: { op: 'multiply', a: { arg: 'amount' }, b: 2 } },
    output: { node: 'boost' },
  },
  Ink: {
    format,
    kind: 'layer',
    inputs: { paint: 'vec3', edge: 'float' },
    nodes: {},
    output: { color: { arg: 'paint' } },
    mask: { arg: 'edge' },
  },
  Stamp: {
    format,
    kind: 'layer',
    imports: { inner: { asset: 'Ink', kind: 'layer' } },
    inputs: { paint: 'vec3', edge: 'float' },
    nodes: {},
    mask: 0.5,
    output: { call: 'inner', inputs: { paint: { arg: 'paint' }, edge: { arg: 'edge' } } },
  },
} as const satisfies CompositionAssets

export const source = {
  format: COMPOSITION_FORMAT,
  model: 'unlit',
  imports: { badge: { asset: 'Stamp', kind: 'layer' }, border: { asset: 'Edge', kind: 'mask' } },
  parameters: { drive: { type: 'float', unit: 'ratio', default: 0.75, min: 0, max: 2 } },
  textures: { image: { type: 'texture2d', stage: 'fragment', colorSpace: 'none', resource: 'Swatch' } },
  nodes: {
    coord: {
      fn: 'tileUV',
      inputs: { uv: { input: 'uv' } },
      parameters: { scale: [1, 0], offset: [0, 0.25] },
    },
    sample: { sample: 'image', uv: { node: 'coord' } },
    ink: { op: 'multiply', a: { node: 'sample', channels: 'rgb' }, b: 2 },
    amount: { call: 'border', inputs: { amount: { node: 'sample', channels: 'a' } } },
  },
  surfaces: {
    ground: { color: [0.25, 0.5, 0.75] },
    marking: { call: 'badge', inputs: { paint: { node: 'ink' }, edge: { node: 'amount' } } },
  },
  layers: [
    { id: 'base', surface: 'ground' },
    { id: 'print', surface: 'marking', mask: { param: 'drive' }, strength: 0.8 },
  ],
} as const satisfies MaterialComposition

// U squared differs between an interpolated vertex value and fragment evaluation.
const u = { input: 'uv', channels: 'x' } as const
export const stages = {
  format: COMPOSITION_FORMAT,
  model: 'unlit',
  nodes: {
    curve: { op: 'multiply', a: u, b: u },
    lift: { op: 'subtract', a: { node: 'curve' }, b: 0.5 },
    both: { op: 'vec3', components: [{ node: 'curve' }, { varying: 'original' }, 0.25] },
  },
  vertex: {
    displacement: { space: 'normal', limit: 0.01, value: { node: 'lift' } },
    varyings: { original: { type: 'float', value: { node: 'curve' } } },
  },
  surfaces: { paint: { color: { node: 'both' } } },
  layers: [{ id: 'paint', surface: 'paint' }],
} as const satisfies MaterialComposition

export const vertexMap = {
  format: COMPOSITION_FORMAT,
  model: 'unlit',
  textures: { image: { ...source.textures.image, stage: 'vertex' } },
  nodes: { height: { sample: 'image', uv: { input: 'uv' }, level: 0 } },
  vertex: { displacement: { space: 'normal', limit: 0.01, value: { node: 'height', channels: 'r' } } },
  surfaces: { paint: { color: [0.3, 0.4, 0.9] } },
  layers: [{ id: 'paint', surface: 'paint' }],
} as const satisfies MaterialComposition

export const physical = {
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: {
    base: { color: [0.5, 0.2, 0.15], emissive: [0.5, 0.1, 0.15] },
    coat: { color: [0.1, 0.25, 0.3], emissive: [0.07, 0.3, 0.45], roughness: 0.35, normal: [-1, 0, 1] },
  },
  layers: [
    { id: 'metal', surface: 'base' },
    { id: 'film', surface: 'coat', mask: 0.6 },
  ],
} as const satisfies MaterialComposition
