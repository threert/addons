import * as T from 'three/webgpu'
import type { BeamSettings, EffectDefinition, PathDefinition } from '../../src/types.ts'
import type { Look } from '../../src/webgpu/materials/index.ts'
import { universalProgram } from '../../src/webgpu/materials/universal.ts'
import { createProgramResources } from '../../src/webgpu/program.ts'

export function look(id = 'Glass'): Look {
  const stripe = id === 'Silk'
  return {
    id,
    shader: 'threert/universal',
    queue: stripe ? 3000 : 3200,
    blend: 'over',
    cull: 'none',
    depthTest: 'lequal',
    textures: { main: stripe ? 'stripe.png' : 'white.png' },
    ports: ['uvOffsetU', 'uvOffsetV', 'gain'],
    light: [1, 1, 1, 1],
    dark: [0, 0, 0],
    ramp: [0, 1],
    intensity: stripe ? 1 : 0.88,
    alpha: stripe ? 1 : 0.65,
    alphaBoost: 1,
    fadeU: [0, 0],
    fadeV: [0, 0],
    nearFade: [0, 1],
    main: { scale: [1, 1], offset: [0, 0], scroll: [0, 0], power: 1, skew: 0, polar: false },
  }
}
export function assets() {
  const white = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  white.needsUpdate = true
  const texels = new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255])
  const stripe = new T.DataTexture(texels, 4, 1)
  stripe.wrapS = T.RepeatWrapping
  stripe.magFilter = stripe.minFilter = T.NearestFilter
  stripe.generateMipmaps = false
  stripe.needsUpdate = true
  const textures = new Map([
    ['stripe.png', stripe],
    ['white.png', white],
  ])
  const base = createProgramResources(['Glass', 'Silk'].map(id => universalProgram(look(id), textures)))
  return {
    ...base,
    textures,
    get disposed() {
      return base.disposed
    },
    dispose() {
      if (base.disposed) return
      for (const texture of textures.values()) texture.dispose()
      base.dispose()
    },
  }
}

export const straight: PathDefinition = {
  kind: 'spline',
  from: [-2, 0, 0],
  segments: [
    { kind: 'line', to: [-0.77, 0, 0] },
    {
      kind: 'bezier',
      controls: [
        [0.11, 0, 0],
        [0.83, 0, 0],
      ],
      to: [1, 0, 0],
    },
    { kind: 'line', to: [2, 0, 0] },
  ],
}
export const arch: PathDefinition = {
  kind: 'spline',
  from: [-2, 0, 0],
  arcLength: true,
  segments: [
    {
      kind: 'bezier',
      controls: [
        [-1.5, 0.8, 0.1],
        [-0.5, 0.8, 0.1],
      ],
      to: [0, 0, 0],
    },
    {
      kind: 'bezier',
      controls: [
        [0.5, -0.8, -0.1],
        [1.5, -0.8, -0.1],
      ],
      to: [2, 0, 0],
    },
  ],
}
export const circle: PathDefinition = {
  kind: 'spline',
  from: [1, 0, 0],
  up: [-1, 0, 0],
  closed: true,
  segments: [
    {
      kind: 'bezier',
      controls: [
        [1, 0.552285, 0],
        [0.552285, 1, 0],
      ],
      to: [0, 1, 0],
    },
    {
      kind: 'bezier',
      controls: [
        [-0.552285, 1, 0],
        [-1, 0.552285, 0],
      ],
      to: [-1, 0, 0],
    },
    {
      kind: 'bezier',
      controls: [
        [-1, -0.552285, 0],
        [-0.552285, -1, 0],
      ],
      to: [0, -1, 0],
    },
    {
      kind: 'bezier',
      controls: [
        [0.552285, -1, 0],
        [1, -0.552285, 0],
      ],
      to: [1, 0, 0],
    },
  ],
}
export function definition(
  route: PathDefinition = straight,
  settings: Partial<BeamSettings> = {},
): EffectDefinition {
  return {
    id: 'Spline',
    paths: { route },
    layers: {
      beam: {
        type: 'ribbon',
        settings: { path: 'route', material: 'Glass', segments: 48, ...settings },
        inputs: { width: 0.16 },
      },
    },
    timeline: { show: { kind: 'window', layer: 'beam', duration: 1, tail: 0.5 } },
  }
}
