import { spec as surface } from '../spec.ts'
import type { EffectDefinition, EmitterProfile, Resources } from '../../src/index.ts'

export const resources: Resources = {
  materials: new Map([['pearl', surface('pearl', [])]]),
  meshes: new Set(),
}

function chip(): EmitterProfile {
  return {
    lifetime: [0.6, 0.8],
    startSize: 0.1,
    startColor: [1, 1, 1, 1],
    space: 'world',
    motion: {
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      shape: { kind: 'point' },
      speed: [1, 1],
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
    output: { shape: { kind: 'sprite' }, material: 'pearl' },
  }
}

// All tracks start automatically. Two arcs use one layer at different local times.
export function tether() {
  return {
    id: 'tether',
    bindings: {
      hand: { type: 'point3', space: 'world', missing: 'kill' },
      target: { type: 'point3', space: 'world', missing: 'freeze' },
    },
    params: {
      tone: { type: 'color', space: 'linear-srgb', default: [0.2, 0.8, 1], read: 'live' },
      branches: { type: 'float', unit: 'ratio', range: [0, 12], default: 4, read: 'live' },
      thickness: { type: 'float', unit: 'm', range: [0.01, 1], default: 0.1, read: 'once' },
    },
    layers: {
      beam: {
        type: 'arc',
        settings: { shape: 'column' },
        inputs: {
          from: { binding: 'hand' },
          to: { binding: 'target' },
          tint: { param: 'tone' },
          forks: { param: 'branches' },
          width: { param: 'thickness' },
          progress: {
            linear: [
              [0, 0],
              [0.2, 1],
            ],
          },
        },
      },
      band: {
        type: 'ribbon',
        inputs: {
          from: { binding: 'hand' },
          to: { binding: 'target' },
          tint: { param: 'tone' },
          width: { param: 'thickness' },
        },
      },
    },
    timeline: {
      lead: { kind: 'window', layer: 'beam', start: 0.1 },
      echo: { kind: 'window', layer: 'beam', start: 0.15, duration: 0.25 },
      line: { kind: 'window', layer: 'band' },
    },
  } satisfies EffectDefinition
}

// A release both closes a mesh window and triggers an arc carrying typed signal values.
export function transition() {
  return {
    id: 'transition',
    signals: {
      aim: { origin: 'point3' },
      release: { origin: 'point3', tone: 'color', branches: 'ratio', width: 'm' },
    },
    layers: {
      mark: {
        type: 'mesh',
        settings: { shape: 'ring' },
        inputs: {
          position: { event: 'origin' },
          scale: {
            linear: [
              [0, 1],
              [0.2, 3],
            ],
          },
        },
      },
      beam: {
        type: 'arc',
        settings: { shape: 'wire' },
        inputs: {
          from: [2, 1, -1],
          to: { event: 'origin' },
          tint: { event: 'tone' },
          forks: { event: 'branches' },
          width: { event: 'width' },
        },
      },
    },
    timeline: {
      target: { kind: 'window', layer: 'mark', on: 'aim', until: 'release' as const, tail: 0.05 },
      flash: { kind: 'window', layer: 'beam', on: 'release', duration: 0.125 },
    },
  } satisfies EffectDefinition
}

export function pulse() {
  return {
    id: 'pulse',
    layers: {
      glow: {
        type: 'light',
        settings: {
          color: [0.2, 0.8, 1.4],
          intensity: 8,
          radius: 5,
          offset: [0, 0.5, 0],
          envelope: {
            duration: 0.4,
            curve: [
              [0, 0],
              [0.5, 1],
              [1, 0.5],
            ],
          },
        },
        inputs: { gain: 0.5 },
      },
    },
    timeline: { light: { kind: 'window', layer: 'glow', start: 0.1, duration: 0.4, tail: 0.1 } },
  } satisfies EffectDefinition
}

// One signal can close either the automatic window or a particular occurrence of the train.
export function gate() {
  return {
    id: 'gate',
    signals: { open: {}, off: {} },
    layers: { bead: { type: 'emitter', settings: chip() }, halo: { type: 'mesh' } },
    timeline: {
      train: { kind: 'burst', layer: 'bead', on: 'open', every: 0.1, count: 2, until: 'off' as const },
      ring: { kind: 'window', layer: 'halo', until: 'off' as const, tail: 0.05 },
    },
  } satisfies EffectDefinition
}

// One automatic train and three signal-driven tracks. The two train ends use different clocks.
export function relay() {
  return {
    id: 'relay',
    duration: 0.6,
    signals: {
      begin: { origin: 'point3', normal: 'direction3' },
      end: {},
      hit: { origin: 'point3', normal: 'direction3' },
    },
    params: { tone: { type: 'color', space: 'linear-srgb', default: [1, 0.5, 0.25], read: 'live' } },
    layers: {
      seed: { type: 'emitter', settings: chip() },
      pieces: {
        type: 'emitter',
        settings: chip(),
        inputs: {
          position: { event: 'origin' },
          direction: { event: 'normal' },
          tint: { param: 'tone' },
        },
      },
    },
    timeline: {
      auto: { kind: 'burst', layer: 'seed', start: 0.1, every: 0.1, duration: 0.3, count: 2 },
      train: { kind: 'burst', layer: 'pieces', on: 'begin', count: 3, every: 0.1, until: 'end' as const },
      echo: { kind: 'burst', layer: 'pieces', on: 'begin', start: 0.05, count: 4 },
      accent: { kind: 'burst', layer: 'pieces', on: 'hit', count: 1 },
    },
  } satisfies EffectDefinition
}
