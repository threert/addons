import * as T from 'three/webgpu'
import { compileEffect, VfxPlayer } from '../../src/index.ts'
import { universalProgram } from '../../src/webgpu/materials/universal.ts'
import { validateLook } from '../../src/webgpu/materials/index.ts'
import { createRenderer } from '../../src/webgpu/renderer.ts'

// Minimal in-memory resources. The normal material, geometry, motion and pass
// implementations run without an asset server or a browser.
function makeResources() {
  const look = {
    id: 'plain',
    shader: 'threert/universal',
    queue: 3000,
    blend: 'add',
    cull: 'none',
    depthTest: 'lequal',
    textures: { main: 'pixel.png' },
    ports: [],
    light: [1, 1, 1, 1],
    dark: [0, 0, 0],
    ramp: [0, 1],
    intensity: 1,
    alpha: 1,
    alphaBoost: 1,
    fadeU: [0, 0],
    fadeV: [0, 0],
    nearFade: [0, 1],
    main: { scale: [1, 1], offset: [0, 0], scroll: [0, 0], power: 1, skew: 0, polar: false },
  }
  validateLook(look)
  const texture = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
  const quad = new T.PlaneGeometry(1, 1)
  const materials = new Map([[look.id, look]])
  const textures = new Map([['pixel.png', texture]])
  const program = universalProgram(look, textures)
  const assets = {
    programs: new Map([[look.id, program]]),
    resources: { materials: new Map([[look.id, program.spec]]), meshes: new Set(), effects: new Map() },
    materials,
    meshes: new Map(),
    textures,
    quad,
    disposed: false,
    dispose() {
      texture.dispose()
      quad.dispose()
      this.disposed = true
    },
  }
  return assets
}

export function emitter(importance = 'primary') {
  return {
    type: 'emitter',
    settings: {
      space: 'local',
      importance,
      lifetime: 30,
      startSize: 0.2,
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
      },
      output: { material: 'plain', shape: { kind: 'sprite' } },
    },
  }
}

export function makeDefinition(count = 32, windows = true) {
  const layers = { burst: emitter() }
  const timeline = { start: { kind: 'burst', layer: 'burst', count } }
  const source = { id: 'synthetic', layers, timeline }
  if (windows) {
    const binding = { type: 'point3', space: 'world', missing: 'freeze' }
    source.bindings = { from: { ...binding }, to: { ...binding } }
    const path = { from: { binding: 'from' }, to: { binding: 'to' }, width: 0.1 }
    layers.arc = { type: 'arc', inputs: { ...path, forks: 1 } }
    layers.ribbon = { type: 'ribbon', inputs: { ...path } }
    layers.light = { type: 'light', settings: { color: [1, 1, 1], radius: 1, intensity: 1 } }
    layers.mesh = { type: 'mesh', inputs: { scale: 0.5 } }
    for (const layer of ['arc', 'ribbon', 'light', 'mesh']) {
      timeline[layer] = { kind: 'window', layer, duration: 30 }
    }
  }
  return source
}

export function camera() {
  const view = new T.PerspectiveCamera(90, 1, 0.1, 200)
  view.coordinateSystem = T.WebGPUCoordinateSystem
  view.updateProjectionMatrix()
  return view
}

export function fixture(source = makeDefinition(), options = {}, children = []) {
  const assets = makeResources()
  for (const child of children) assets.resources.effects.set(child.id, child)
  const program = compileEffect(source, assets.resources)
  const renderer = createRenderer(assets, [program], options)
  const player = new VfxPlayer()
  const entries = []
  const view = camera()
  function play(id, x, y, z, priority = 0, scale = 1) {
    const origin = [x, y, z]
    const bindings = source.bindings ? { from: origin, to: [x + 1, y, z] } : undefined
    const h = player.play(program, { origin, ...(bindings && { bindings }) })
    entries.push({
      id,
      program,
      priority,
      scale,
      get frame() {
        return h.frame
      },
    })
    return h
  }
  function dispose() {
    player.dispose()
    renderer.dispose()
    assets.dispose()
  }
  return { assets, program, player, renderer, entries, view, play, dispose }
}
