# @threert/vfx

Start with [a native Three.js effect](../../examples/pulse/pulse.ts). Use `defineEffect({ duration, create })` and return `{ object, update, dispose }`. The [composition guide](src/webgpu/composite/README.md) covers timeline cues, multiple layers, motion, anchors and optional particle simulation. The host imports `createEffectPlayer` from `@threert/vfx/webgpu`. For direct management of device pools, shared buffers and passes, import from `@threert/vfx/webgpu/runtime`.

## CPU simulation

Pass plain definition objects to the simulation compiler. Parse external data at the application boundary.

Run this JavaScript from the workspace root. The one-shot window opens at time zero. The first update produces one arc.

```js
import { compileEffect, VfxPlayer } from '@threert/vfx'

const flash = {
  id: 'Flash',
  layers: {
    bolt: { type: 'arc', inputs: { from: [0, 4, 0], to: [0, 0, 0], width: 0.08 } },
  },
  timeline: {
    flash: { kind: 'window', layer: 'bolt', duration: 0.18 },
  },
}

const program = compileEffect(flash)
const player = new VfxPlayer()
try {
  const play = player.play(program)
  player.update(1 / 60)
  console.log(play.frame.arcs.length)
} finally {
  player.dispose()
}
```

Use `compileLibrary` for effects with named children or shared materials. A play handle can receive events with `sendEvent` and live values with `setParameter`. Advance the player once per frame in seconds. Read the resulting frame before the next update. Validation errors include the JSON pointer of the offending field.

## Draw with WebGPU

Given the same `flash` definition, an initialized Three.js WebGPU renderer, a scene and a camera, create one runtime for the library.

```js
import { VfxRuntime } from '@threert/vfx/webgpu'

const runtime = new VfxRuntime(renderer)
await runtime.replace([flash], { camera })
scene.add(runtime.root)
runtime.play('Flash')

// In the host frame loop
runtime.update(deltaSeconds)
renderer.render(scene, camera)

// When the scene closes
await runtime.dispose()
```

A successful `replace` starts a fresh simulation. A failed load leaves the active library available. Resources loaded by URL belong to the runtime. If you supply a prepared resource set, dispose it after the runtime releases it.

## Connect materials and data

[Foundry](../../examples/foundry) links material programs to two effects. The host supplies a field, the simulation accumulates heat per particle and the shader reads that value through a numeric input. See the [library](../../examples/foundry/library.ts), [material setup](../../examples/foundry/host.ts) and [CPU playback](../../examples/foundry/run.mjs).

Use [the authoring tools](../authoring) to inspect a library offline.

## Simulation and drawing

- Enable `pool.batching` for compatible analytic particle draws. Color accumulation accepts one or source alpha as the source factor. All participants in the queue must agree on how alpha accumulates. Depth writes or incompatible blends block this sharing. Ordinary transparent plays in an isolated single-output, single-width stream sort by emitter center when a sort camera is available. This ordering applies to instances. Use particle sorting for depth overlap within a play.
- A behavior module of kind `stack` takes weighted `use` entries, `combine` set to `sum` or `average`, and an optional local `maxAcceleration`. All branches read the same state. The planner rejects cycles and bounds a program to six stack levels, 32 nodes and 128 inputs.
- Enable [continuous contact](src/surfaces/README.md) with `simulation.contact.continuous` to sweep between surface snapshots. Set `maxSurfaceSpeed` in metres per second to release contacts across teleports. The GPU path supports translating planes, spheres and boxes. Deforming meshes with fixed topology use host simulation.
- Enable `vorticityConfinement` to restore rotational detail in a fluid. It adds one dispatch per substep and 16 bytes per cell. Supply `combustion` and inject `fuel` with sources to produce heat, smoke and light. The fuel field shares the velocity allocation.

See [workload planning](../authoring#inspect-a-library-in-memory) to size concurrent plays against a device profile. The [fluid integration test](../../tests/integration/volume-fluid.ts) renders a volume and extracts an isosurface from the same live simulation.
