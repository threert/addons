import * as T from 'three/webgpu'
import type { EffectDefinition, ParticleOutput } from '../../src/types.ts'
import type { StaticResources } from '../../src/webgpu/assets.ts'
import { validateLook, type Look } from '../../src/webgpu/materials/index.ts'
import { universalProgram } from '../../src/webgpu/materials/universal.ts'

/** Real materials, deterministic geometry, no external texture or mesh downloads. */
export function resources(displacement?: number): StaticResources {
  const materials = new Map<string, Look>()
  for (const [i, id] of ['Glass', 'Shell', 'Silk'].entries()) {
    const look: Look = {
      id,
      shader: 'threert/universal',
      queue: [3200, 3100, 3000][i],
      blend: 'over',
      cull: 'none',
      depthTest: 'lequal',
      textures: { main: 'white.png' },
      ports: ['uvOffsetU', 'uvOffsetV', 'gain'],
      light: [1, 1, 1, 1],
      dark: [0, 0, 0],
      ramp: [0, 1],
      intensity: 0.88,
      alpha: 0.65,
      alphaBoost: 1,
      fadeU: [0, 0],
      fadeV: [0, 0],
      nearFade: [0, 1],
      main: { scale: [1, 1], offset: [0, 0], scroll: [0, 0], power: 1, skew: 0, polar: false },
    }
    if (id === 'Shell' && displacement !== undefined) {
      look.vertex = { scale: [1, 1], offset: [0, 0], scroll: [0, 0], amount: displacement }
      look.textures.vertex = 'white.png'
    }
    validateLook(look)
    materials.set(id, look)
  }
  const texture = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  texture.needsUpdate = true
  const textures = new Map([['white.png', texture]])
  const programs = new Map(Array.from(materials, ([id, look]) => [id, universalProgram(look, textures)]))
  const meshes = new Map([['Panel', new T.BoxGeometry(1, 1, 1)]])
  const quad = new T.PlaneGeometry(1, 1)
  let disposed = false
  return {
    materials,
    programs,
    quad,
    meshes,
    textures,
    resources: {
      materials: new Map(Array.from(programs, ([id, p]) => [id, p.spec])),
      meshes: new Set(meshes.keys()),
    },
    get disposed() {
      return disposed
    },
    dispose() {
      if (disposed) return
      disposed = true
      texture.dispose()
      quad.dispose()
      for (const value of meshes.values()) value.dispose()
    },
  }
}

function wing(sign: number): ParticleOutput {
  return {
    material: 'Shell',
    shape: { kind: 'mesh', mesh: 'Panel' },
    tint: sign > 0 ? [0.1, 0.94, 0.72] : [0.16, 0.45, 1],
    scale: [1, 0.36, 0.05],
    offset: [0.65 * sign, 0.18, 0],
    pivot: [0.15 * sign, 0.18, 0],
    rotation: [0, 0, 0],
    hinge: {
      axis: [0, -sign, 0],
      angle: [
        [0, 0],
        [0.5, Math.PI / 2],
        [1, 0],
      ],
    },
    gain: { attribute: 'pulse', base: 0.5, scale: 2 },
  }
}
function trail(sign: number): ParticleOutput {
  return {
    material: 'Silk',
    shape: {
      kind: 'trail',
      width: [
        [0, 1],
        [1, 0.25],
      ],
      lifetime: sign > 0 ? 0.6 : 0.3,
      space: 'world',
      minVertexDistance: 0,
      dieWithParticles: false,
      inheritParticleColor: true,
      sizeAffectsWidth: true,
    },
    offset: [sign * 0.78, 0.6, 0],
    tint: sign > 0 ? [0.2, 0.8, 1] : [1, 0.24, 0.37],
    scale: 0.065,
  }
}
export function definition(reverse = false): EffectDefinition {
  const red: ParticleOutput = {
    material: 'Glass',
    shape: { kind: 'sprite' },
    offset: [0, -0.53, 0.15],
    scale: 0.32,
    tint: [1, 0, 0],
  }
  const blue: ParticleOutput = { ...red, tint: [0, 0, 1] }
  return {
    id: 'Carrier',
    finish: 'idle',
    layers: {
      unit: {
        type: 'emitter',
        settings: {
          importance: 'primary',
          lifetime: 1,
          space: 'local',
          startSize: 1,
          startColor: [1, 1, 1, 1],
          motion: {
            position: [0, 0, 0],
            rotation: [0, 0, 0, 1],
            shape: { kind: 'point' },
            speed: [0, 0],
            startRotation: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            angularVelocity: [
              [0, 0],
              [0, 0],
              [0, 0],
            ],
            gravity: [0, 0, 0],
            velocity: { linear: [1, 0, 0], orbital: [0, 0, 0], center: [0, 0, 0], radial: 0, multiplier: 1 },
          },
          output: {
            material: 'Shell',
            shape: { kind: 'mesh', mesh: 'Panel' },
            scale: [0.25, 0.7, 0.1],
            tint: [1, 0.6, 0.05],
          },
          outputs: {
            left: wing(-1),
            right: wing(1),
            ...(reverse ? { blue, red } : { red, blue }),
            flash: {
              material: 'Glass',
              shape: { kind: 'stretched', length: 1, speed: 0.3 },
              offset: [-0.1, 0, -0.08],
              scale: 0.12,
              tint: [1, 0.3, 0.02],
            },
            silkL: trail(-1),
            silkR: trail(1),
          },
        },
      },
    },
    data: {
      emitters: {
        unit: {
          attributes: {
            pulse: {
              type: 'float',
              init: 0,
              update: { add: [{ attribute: 'pulse' }, { particle: 'delta' }] },
            },
          },
        },
      },
    },
    timeline: { flight: { kind: 'burst', layer: 'unit', count: 1 } },
  }
}
