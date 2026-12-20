import { defineMaterial, type Description } from '../parameters.ts'
import { lavaDescriptor } from './lava.ts'

export const rockDescriptor = defineMaterial({
  id: 'RockMaterial@1',
  label: 'Rock',
  description:
    'Layers of stone with pale mineral veins and dark cracks. The pattern uses object-space coordinates and requires no UVs.',
  tags: ['rock', 'stone', 'strata', 'mineral', 'veins', 'cracks'],
  base: 'MeshStandardNodeMaterial',
  requirements: {
    outputs: ['sprite', 'stretched', 'mesh'],
    semantics: ['worldNormal', 'tint'],
    attributes: ['position', 'normal'],
    usesFragmentDerivatives: true,
    lighting: 'lit',
  },
  render: {
    colorSpace: 'linear-srgb',
    blend: 'opaque',
    coverage: 'solid',
    side: 'front',
    depthTest: 'less-equal',
    depthWrite: true,
    colorWrite: true,
    queue: 2000,
    displacement: 0,
    localTime: false,
    resources: [],
  },
  parameters: {
    tint: {
      type: 'color',
      unit: 'linear-srgb',
      min: 0,
      max: 1,
      default: [0.34, 0.27, 0.21],
      animatable: true,
      mode: 'absolute',
      stage: 'fragment',
      description: 'Base color as a linear sRGB triplet with components from 0 to 1.',
    },
    rockScale: lavaDescriptor.parameters.rockScale,
    surfaceRoughness: {
      type: 'float',
      unit: 'ratio',
      min: 0,
      max: 1,
      default: 0.82,
      animatable: true,
      mode: 'absolute',
      stage: 'fragment',
      description: 'Base surface roughness, from 0 (polished) to 1 (a rough fracture).',
    },
    crackWidth: { ...lavaDescriptor.parameters.crackWidth, default: 0.065 },
    seed: lavaDescriptor.parameters.seed,
  },
} as const satisfies Description)
