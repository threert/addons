// In-memory renderer fixture. Compute calls record routing only.
// Run gpu.mjs separately for physical WebGPU coverage.
import * as T from 'three/webgpu'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'
import { definition, resources } from '../multi/fixture.ts'

export const caps = {
  webgpu: true,
  compute: true,
  maxBufferSize: 268435456,
  maxStorageBufferBindingSize: 134217728,
  maxStorageBuffersPerShaderStage: 8,
  maxComputeWorkgroupsPerDimension: 65535,
  maxComputeWorkgroupSizeX: 256,
  maxComputeInvocationsPerWorkgroup: 256,
  maxSampledTexturesPerShaderStage: 16,
  maxTextureDimension2D: 8192,
  maxVertexAttributes: 16,
  maxVertexBuffers: 8,
  maxVertexBufferArrayStride: 2048,
}
const device = {
  limits: caps,
  pushErrorScope() {},
  async popErrorScope() {
    return null
  },
  queue: { async onSubmittedWorkDone() {} },
}
export const mock = {
  initialized: true,
  backend: { isWebGPUBackend: true, device },
  initTexture() {},
  async compileAsync() {},
  compute(node) {
    this.jobs.push(node.name)
  },
  jobs: [],
}
export const compute = { mode: 'compute', renderer: mock }
export const limit = { speed: 5, dampen: 0.1, drag: 0.8, bySize: false, bySpeed: false }
export function basic(count = 256) {
  const d = definition(),
    e = d.layers.unit.settings
  delete d.data
  delete e.outputs
  delete e.importance
  e.output = { material: 'Glass', shape: { kind: 'sprite' } }
  d.timeline.flight.count = count
  return d
}
export function measure(d, opts, play, fn) {
  const assets = resources(),
    player = new VfxPlayer()
  let fx
  try {
    const p = compileEffect(d, assets.resources),
      h = player.play(p, play)
    fx = createRenderer(assets, [p], { mode: 'cpu', ...opts })
    const input = {
      id: 'case',
      program: p,
      get frame() {
        return h.frame
      },
    }
    const draw = (frame = {}, request = [input]) => fx.draw(request, { clock: h.time, step: 0.01, ...frame })
    const view = new T.PerspectiveCamera(60, 1, 0.1, 100)
    const batches = () => Array.from(fx.particles.groups.values(), g => g.batch)
    return fn({ p, player, h, input, draw, view, batches })
  } finally {
    fx?.dispose()
    player.dispose()
    assets.dispose()
  }
}
export function persistent() {
  const d = basic()
  d.layers.unit.settings.motion.limit = { ...limit }
  return d
}
export function ground() {
  return {
    id: 'Ground',
    surfaces: {
      floor: {
        kind: 'heightfield',
        origin: [-1, 0, -6],
        spacing: [2, 2],
        width: 2,
        depth: 2,
        heights: [0, 0, 0, 0],
      },
    },
    layers: {
      lost: {
        type: 'mesh',
        inputs: { position: [100, 0, -5], scale: 0.2 },
        settings: { shape: 'ring', surface: 'floor' },
      },
    },
    timeline: { lost: { kind: 'window', layer: 'lost' } },
  }
}
