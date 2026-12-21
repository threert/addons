import type { LibraryDocument } from './host.ts'

export default {
  materials: {
    plasma: { source: { type: 'EnergyMaterial@1', inputs: { gain: 0.7 } } },
    basalt: {
      source: {
        format: 'threert.material-instance/1',
        base: { type: 'LavaMaterial@1', inputs: { temperature: 0.45, seed: 13 } },
        layers: [{ id: 'forge', inputs: { crackWidth: 0.15 } }],
      },
      render: {
        blend: {
          color: { operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
          alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        },
      },
    },
  },
  effects: [
    {
      id: 'HeatedPair',
      params: {
        falloff: { type: 'float', read: 'live', unit: 'exponent', range: [0.3, 8], default: 1.2 },
      },
      layers: {
        cores: {
          type: 'emitter',
          settings: {
            space: 'world',
            lifetime: 2,
            startSize: 1.18,
            startColor: [1, 1, 1, 1],
            motion: {
              shape: { kind: 'point' },
              position: [0, 0, 0],
              rotation: [0, 0, 0, 1],
              speed: [0, 0],
              gravity: [0, 0, 0],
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
            },
            output: {
              shape: { kind: 'sprite' },
              material: 'plasma',
              bindings: {
                gain: { attribute: 'heat' },
                rimPower: { param: 'falloff' },
              },
            },
          },
        },
      },
      timeline: { ignite: { kind: 'burst', layer: 'cores', count: 2 } },
      data: {
        fields: { furnace: 'float' },
        modules: {
          exposure: {
            parameters: { rate: 'float' },
            attributes: {
              site: {
                type: 'vec3',
                init: { vec3: [{ sub: [{ mul: [1.5, { particle: 'index' }] }, 0.75] }, 0, 0] },
              },
              energy: {
                type: 'float',
                init: 0,
                update: {
                  add: [
                    { attribute: 'energy' },
                    {
                      mul: [
                        { particle: 'delta' },
                        {
                          mul: [
                            { param: 'rate' },
                            {
                              field: 'furnace',
                              at: { add: [{ particle: 'position' }, { attribute: 'site' }] },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
        emitters: {
          cores: {
            use: [{ module: 'exposure', args: { rate: 2 }, map: { energy: 'heat' } }],
            updateMode: 'fixed',
            outputs: { offset: { attribute: 'site' } },
          },
        },
      },
    },
    {
      id: 'CoolingStone',
      layers: {
        crust: {
          type: 'emitter',
          settings: {
            space: 'world',
            lifetime: 2,
            startSize: 1.25,
            startColor: [1, 1, 1, 1],
            motion: {
              shape: { kind: 'point' },
              position: [0, 0, 0],
              rotation: [0, 0, 0, 1],
              speed: [0, 0],
              gravity: [0, 0, 0],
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
            },
            output: {
              shape: { kind: 'sprite' },
              material: 'basalt',
              bindings: {
                temperature: {
                  curve: [
                    [0, 1],
                    [0.35, 0.88],
                    [1, 0.03],
                  ],
                },
              },
            },
          },
        },
      },
      timeline: { cast: { kind: 'burst', layer: 'crust', count: 1 } },
    },
  ],
} as const satisfies LibraryDocument
