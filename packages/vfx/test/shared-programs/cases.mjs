import { readFileSync } from 'node:fs'
import { blendStates } from '../../src/index.ts'
const read = f => JSON.parse(readFileSync(new URL('../material-library/' + f, import.meta.url), 'utf8'))

// One nested function and mask are shared by an unlit mark and the emissive inlay of a lit plate.
export function fixture() {
  const materialAssets = Object.fromEntries(
    ['Phase', 'Orbit'].map(id => [id, read('assets/' + id + '.material-asset.json')]),
  )
  const render = { blend: blendStates.additive, depthWrite: false, queue: 3100 }
  const graph = {
    imports: { orbit: { kind: 'mask', asset: 'Orbit' } },
    parameters: {
      ink: { type: 'color', default: [0.28, 0.58, 0.85] },
      rate: { type: 'float', unit: 'cyclesPerSecond', min: -2, max: 2, default: 0.15 },
    },
    nodes: {
      mask: {
        call: 'orbit',
        inputs: { uv: { input: 'uv' }, clock: { input: 'time' }, rate: { param: 'rate' } },
      },
      lit: { op: 'multiply', a: { node: 'mask' }, b: { param: 'ink' } },
    },
  }
  const materials = {
    Mark: {
      render,
      source: {
        format: 'threert.material-composition/1',
        model: 'unlit',
        ...graph,
        surfaces: { field: { color: { node: 'lit' } } },
        layers: [{ id: 'mark', surface: 'field' }],
      },
    },
    Inlay: {
      render,
      source: {
        format: 'threert.material-bsdf/1',
        ...graph,
        base: { color: [0.13, 0.1, 0.04], roughness: 0.36, metalness: 0.6, emissive: { node: 'lit' } },
        layers: [
          {
            id: 'brass',
            kind: 'mix',
            coverage: { node: 'mask' },
            surface: { color: [0.89, 0.63, 0.31], roughness: 0.22, metalness: 1, emissive: { node: 'lit' } },
          },
        ],
      },
    },
    Plain: {
      source: {
        format: 'threert.material-bsdf/1',
        base: { color: [0.1, 0.25, 0.07], roughness: 0.46, metalness: 0 },
        layers: [],
      },
    },
  }
  const effects = ['Mark', 'Inlay'].map(material => {
    const doc = read('Shared.library.json').effects[1]
    doc.id = material + 'Cast'
    const s = doc.layers.plate.settings
    delete s.motion.velocity
    s.startSize = 0.92
    s.output.material = material
    return doc
  })
  return JSON.parse(JSON.stringify({ materialAssets, materials, effects }))
}
export const tier = {
  entries: ['InlayCast', 'MarkCast'],
  tiers: [{ id: 'Game', materialBudget: { each: { lobes: 1 } } }],
}
export const profile = {
  capabilities: { webgpu: true, compute: true },
  maxPlays: 8,
  maxParticles: 256,
  pool: { mode: 'auto', batching: true, concurrency: { expectedPlays: 8 } },
  batchSubmissions: true,
}
