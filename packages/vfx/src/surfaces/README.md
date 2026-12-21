# Continuous surface contact

A moving receiver can strike a stationary particle between samples. Declare a dynamic host surface on the effect and enable `continuous` in an emitter's contact settings.

```js
const surfaces = { gate: { kind: 'host', dynamic: true } }
const simulation = {
  hz: 120,
  contact: {
    surface: 'gate',
    continuous: true,
    response: 'bounce',
    restitution: 0.6,
    friction: 0.25,
    maxSurfaceSpeed: 15,
  },
}
const providers = {
  gate: seconds => ({
    kind: 'sdf',
    shape: 'box',
    center: [0, -1 + 4 * seconds, 0],
    halfSize: [2, 0.05, 1],
  }),
}
```

Use `surfaces` on the effect and `simulation` on its emitter. Pass `{ surfaces: providers }` to `player.play(program, options)` or `runtime.play(name, options)`. Each play can bind different geometry.

Providers receive local play time in seconds rounded to the nearest microsecond. Return deterministic world coordinates in metres for the requested time. A short update can request the end of the next fixed interval before displaying its first fraction. Replays and child effects can request earlier times. Keep both bracketing poses available when sampling a live animation.

## Cast and response

The solver interpolates receiver geometry and particle displacement linearly within a step. Use a higher simulation frequency for curved motion. A plane keeps its unit normal, a sphere its radius, and an axis-aligned box its half-extents. Translate the plane origin along the plane to convey tangential motion. Planes accept entry from the normal side. Closed shapes accept outside-to-inside crossings, including a segment that exits again within the same tick.

The CPU also accepts meshes with stable vertex order, count and triangle indices. Vertices may move independently. Swept bounds prune triangles. The solver finds coplanarity times within a step and tests each candidate against the triangle at that instant. Contacts use two-sided geometric normals and the lowest face index on a shared edge. A collapsed face cannot support a particle. Coplanar traces and tangent touches produce no crossing.

- `bounce` and `slide` operate on velocity relative to the impacted material point. Friction removes a fraction of the relative tangential speed. The outgoing velocity includes receiver motion.
- `rest` follows the contact through later updates. Mesh attachments use barycentric weights on the original face.
- `kill` ends the head at the impact time. CPU contact events report `velocity` in world space and `surfaceVelocity` at the hit. A GPU event keeps the incoming world velocity in its standard record.
- `maxSurfaceSpeed` is an optional positive speed in metres per second. If a primitive origin or any mesh vertex exceeds it, contact skips the entire interval. Resting particles detach in place with zero velocity.

Omitting `continuous` keeps ordinary snapshot behavior.

## Direct queries

```js
import { compileSurfaces, createSurfaces } from '@threert/vfx'

const world = createSurfaces(compileSurfaces(surfaces), providers)
try {
  const interval = world.interval('gate', 0, 0.5, 15)
  const hit = interval.sweep([0, 0, 0], [0, 0, 0])
  if (hit) {
    console.log(hit.fraction, hit.surfaceVelocity)
    const attachment = interval.follow(hit, hit.fraction)
    console.log(attachment?.position)
  }
} finally {
  world.dispose()
}
```

Start a cast partway through an interval with `sweep(from, to, start)`. Its hit fraction is relative to the remaining segment. Convert it to normalized interval time with `start + (1 - start) * hit.fraction`. The next interval can carry an existing attachment with `follow(attachment)`. Optional normalized start and end times transport through a partial interval. A discontinuity leaves `interval.discontinuous` true and both queries return `undefined`.

## WebGPU

Configure `VfxRuntime` with `{ pool: { mode: 'auto' }, gpuSurfaces: { gate: 'box' } }`. Choose `'plane'`, `'sphere'` or `'box'` to match the provider. Each completed tick uploads 48 bytes in the pool's control buffer, shared by all particles in the layer. The planner reserves 512 ticks per runtime slot. Native pools can set `maxStepsPerUpdate`. Paused submissions require no receiver rows.

```js
import { createParticlePool } from '@threert/vfx/webgpu/runtime'

const pool = await createParticlePool(device, {
  capacity: 512,
  hz: 120,
  movingSurface: { kind: 'box', surface: 'gate', response: 'rest', maxSurfaceSpeed: 15 },
})
const receivers = createSurfaces(compileSurfaces(surfaces), providers)
try {
  pool.emit({ count: 16, lifetime: 1, position: [0, 0, 0], velocity: [0, 0, 0] })
  pool.update(0)
  pool.update(0.3, { surfaces: receivers })
} finally {
  pool.dispose()
  receivers.dispose()
}
```

Each GPU pool interpolates the same pair of receiver samples for every particle in a global tick. A launch between ticks starts partway through that interval. CPU playback uses a launch-relative grid and previews partial steps. Compare at completed ticks and allow for sampling differences when receiver speed changes within a step.

Deforming mesh receivers and connected particle event listeners use standard simulation in automatic mode. Required pool execution reports the unsupported contact. A declared GPU primitive that receives a different shape fails before that submission advances the pool clock. Changing topology, varying extents, rotating planes, depth images and sampled distance volumes are outside continuous mode. Use a fixed-topology mesh for a rotating or deforming CPU receiver.
