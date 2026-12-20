import type { EmitterProfile } from '../../../src/model.ts'

/** A tilted cone with a nontrivial emitter rotation. Launch velocity, gravity
 * and the playback transform intentionally have different coordinate bases. */
export function plume(): EmitterProfile {
  return {
    lifetime: 4,
    startSize: [0.08, 0.2],
    startColor: [1, 0.68, 0.35, 0.83],
    space: 'local',
    motion: {
      position: [0.28, -0.42, 0.17],
      rotation: [0.1, -0.13, 0.22, 0.86],
      shape: {
        kind: 'cone',
        offset: [-0.18, 0.16, 0.3],
        angles: [-1.2, 0.3, 0.4],
        scale: [0.8, 0.2, 1.1],
        arc: 2 * Math.PI,
        angle: 0.58,
        radius: 0.85,
        thickness: 0.64,
      },
      speed: [1.4, 7.9],
      gravity: [0.4, -7.9, -0.3],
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
      limit: { speed: 4.2, dampen: 0.28, drag: 0.32, bySize: false, bySpeed: true },
    },
    output: {
      shape: { kind: 'stretched', length: 1.4, speed: 0.03 },
      material: 'ember',
      opacity: [
        [0, 0.9],
        [0.65, 0.85],
        [1, 0],
      ],
    },
  }
}

export function linearPlume() {
  const profile = plume()
  profile.motion.velocity = {
    linear: [1, -0.4, 0.7],
    multiplier: 1,
    orbital: [0, 0, 0],
    radial: 0,
    center: [1, 2, 3],
  }
  profile.motion.limit = { speed: 5.1, dampen: 1, drag: 24, bySize: true, bySpeed: false }
  profile.output.size = [[0.4, 0.75]]
  return profile
}
