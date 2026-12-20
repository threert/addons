import type { GpuParticleBurst, GpuParticlePoolOptions } from '../../src/webgpu/pool/index.ts'

export function settings(capacity = 517): GpuParticlePoolOptions {
  return {
    capacity,
    hz: 120,
    eventCapacity: 1024,
    events: ['contact'],
    behaviors: [
      { kind: 'gravity', value: [0, -6, 0] },
      { kind: 'force', value: [0.3, 0.1, -0.08] },
      { kind: 'field', field: 'wind', scale: 1.5 },
      { kind: 'drag', rate: 0.52 },
      { kind: 'attract', target: { binding: 'core' }, strength: 0.7, radius: 4 },
    ],
    fieldTypes: { wind: 'vec3', heat: 'float' },
    fields: [
      {
        field: 'wind',
        id: 'A',
        position: [0.6, 1, 0],
        velocity: [-0.1, 0.2, 0],
        value: [0.55, 0.25, 0],
        radius: 4,
      },
      {
        field: 'wind',
        id: 'B',
        position: [-0.6, 0, 0],
        value: [0.3, -0.1, 0.2],
        radius: 3,
        start: 0.15,
        end: 0.4,
      },
      { field: 'heat', id: 'spark', position: [0, 0.5, 0], value: 1.3, radius: 2, velocity: [0.3, 0, 0] },
    ],
    modules: {
      integrate: {
        parameters: { multiplier: 'float' },
        attributes: {
          energy: {
            type: 'float',
            init: 0.1,
            update: {
              add: [
                { attribute: 'energy' },
                { mul: [{ param: 'multiplier' }, { mul: [{ field: 'heat' }, { particle: 'delta' }] }] },
              ],
            },
          },
        },
      },
    },
    use: [{ module: 'integrate', prefix: 'trail', args: { multiplier: 0.8 } }],
    attributes: {
      last: { type: 'float', init: { attribute: 'trailenergy' }, update: { attribute: 'trailenergy' } },
      pair: { type: 'uint', init: { particle: 'index' }, update: { add: [{ attribute: 'pair' }, 1] } },
      probe: {
        type: 'float',
        init: { field: 'heat', at: { add: [{ particle: 'position' }, { field: 'wind' }] } },
        update: {
          field: 'heat',
          at: { add: [{ particle: 'position' }, { field: 'wind', at: { attribute: 'carried' } }] },
        },
      },
      carried: {
        type: 'vec3',
        init: { particle: 'position' },
        update: { mix: [{ attribute: 'carried' }, { particle: 'position' }, 0.4] },
      },
      axis: { type: 'vec3', init: { normalize: [0, 0, 0] }, update: { normalize: { particle: 'velocity' } } },
    },
    outputs: {
      size: { max: [0.08, { sub: [1, { div: [{ particle: 'age' }, { particle: 'lifetime' }] }] }] },
      tint: { mix: [[0.1, 0.3, 0.8], [1, 0.6, 0.3], { clamp: [{ attribute: 'trailenergy' }, 0, 1] }] },
      offset: { mul: [{ attribute: 'axis' }, 0.01] },
      gain: { add: [0.4, { attribute: 'last' }] },
    },
    materialInputs: {
      speed: { type: 'float', read: { length: { particle: 'velocity' } } },
      origin: { type: 'vec3', read: { attribute: 'carried' } },
      sequence: { type: 'uint', read: { attribute: 'pair' } },
      tag: {
        type: 'float',
        read: {
          if: [
            { and: [{ gte: [{ particle: 'index' }, 1] }, { not: { eq: [{ particle: 'gain' }, 0] } }] },
            { dot: [{ particle: 'tint' }, [0.1, 0.15, 0.5]] },
            { component: [{ particle: 'position' }, 2] },
          ],
        },
      },
      bands: {
        type: 'vec3',
        read: {
          smoothstep: [
            [0.6, 0.1, 0.4],
            [0.1, 0.1, 0.9],
            { vec3: [{ field: 'heat' }, { attribute: 'last' }, { particle: 'time' }] },
          ],
        },
      },
      safe: {
        type: 'vec3',
        read: {
          div: [
            [1, 2, 3],
            [0, 2, 0],
          ],
        },
      },
      converted: { type: 'float', read: { particle: 'index' } },
      movedHeat: {
        type: 'float',
        read: { field: 'heat', at: { add: [{ particle: 'position' }, { field: 'wind' }] } },
      },
      localWind: { type: 'vec3', read: { field: 'wind', at: { attribute: 'carried' } } },
    },
  }
}

export function burst(count: number, seed = 42): GpuParticleBurst {
  return {
    count,
    seed,
    position: [-0.25, 0.32, 0.01],
    velocity: [0.4, 1, -0.02],
    spread: 0.6,
    lifetime: [0.23, 0.66],
    size: 0.14,
    gain: 0.75,
    tint: [0.3, 0.8, 1],
  }
}
export const bindings = { core: [0.92, 0.64, -0.55] as const }
