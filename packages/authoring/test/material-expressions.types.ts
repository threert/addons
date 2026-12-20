import type { z } from 'zod'
import type { MaterialBsdf, materialBsdfSchema, MaterialComposition } from '../src/index.ts'

const shared = {
  parameters: {
    tile: { type: 'vec4', unit: 'uv', min: -4, max: 4, default: [1, 1, 0.25, 0] },
  },
  textures: {
    albedo: { type: 'texture2d', colorSpace: 'srgb', stage: 'both', resource: 'Paint' },
    packed: { type: 'texture2d', colorSpace: 'none', stage: 'fragment', resource: 'Packed' },
  },
  imports: { edge: { kind: 'mask', asset: 'Edge' } },
  functions: {
    scale: {
      inputs: { tint: 'vec3', weight: 'float' },
      nodes: { scaled: { op: 'multiply', a: { arg: 'tint' }, b: { arg: 'weight' } } },
      output: { node: 'scaled' },
    },
  },
  nodes: {
    tiled: {
      fn: 'tileUV',
      inputs: { uv: { input: 'uv' } },
      parameters: {
        scale: { param: 'tile', channels: 'xy' },
        offset: { param: 'tile', channels: 'zw' },
      },
    },
    paint: { sample: 'albedo', uv: { node: 'tiled' } },
    data: { sample: 'packed', uv: { node: 'tiled' }, level: 0.25 },
    worn: { call: 'edge', inputs: { noise: { node: 'paint', channels: 'a' } } },
    hot: { call: 'scale', inputs: { tint: [6, 0.3, 0.02], weight: { node: 'worn' } } },
  },
} as const

const surface = {
  color: { node: 'paint', channels: 'rgb' },
  roughness: { node: 'data', channels: 'g' },
  metalness: { node: 'data', channels: 'b' },
  emissive: { node: 'hot' },
} as const
const layered: MaterialBsdf = {
  ...shared,
  format: 'threert.material-bsdf/1',
  base: { ...surface, transmission: 0.8, thickness: { node: 'data', channels: 'r' } },
  layers: [
    { id: 'inlay', kind: 'mix', coverage: { node: 'worn' }, surface },
    {
      id: 'film',
      kind: 'coat',
      coverage: 0.5,
      emissive: { node: 'hot' },
      roughness: 0.34,
      ior: 1.5,
      thicknessMm: { node: 'data', channels: 'a' },
      absorptionPerMm: [0.1, 0.2, 0.1],
    },
  ],
}
const graph: MaterialComposition = {
  ...shared,
  format: 'threert.material-composition/1',
  model: 'physical',
  surfaces: { substrate: surface },
  layers: [{ id: 'base', surface: 'substrate' }],
}
const input: z.input<typeof materialBsdfSchema> = layered
const output: z.output<typeof materialBsdfSchema> = input
type Node = NonNullable<MaterialBsdf['nodes']>[string]
type Texture = NonNullable<MaterialBsdf['textures']>[string]
type Imported = NonNullable<MaterialBsdf['imports']>[string]
// @ts-expect-error Sampled scene images belong to the composition host.
const screen: Node = { scene: 'depth', uv: { input: 'screenUV' } }
// @ts-expect-error A BSDF graph has no custom vertex streams.
const stream: Node = { op: 'abs', a: { stream: 'gain' } }
// @ts-expect-error Only the current fragment's depth is available here.
const depth: MaterialBsdf['base']['roughness'] = { input: 'sceneDepth' }
// @ts-expect-error A reference must name a supported swizzle.
const width: MaterialBsdf['base']['color'] = { node: 'paint', channels: 'q' }
// @ts-expect-error BSDF sampling runs in the fragment stage.
const vertex: Texture = { ...shared.textures.packed, stage: 'vertex' }
// @ts-expect-error BSDF imports value functions and masks.
const layer: Imported = { asset: 'Paint', kind: 'layer' }
void [graph, output, screen, stream, depth, width, vertex, layer]
