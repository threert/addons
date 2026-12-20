# @threert/vfx

Compile a definition once and play it many times. Each play owns its clock, parameter values and event history. The compiler and player work in a Node process. The WebGPU entry point adds resource preparation, simulation and rendering.

## Play an effect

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

[Foundry](../../examples/foundry) links material programs to two effects. The host supplies a field, the simulation accumulates heat per particle and the shader reads that value through a numeric input. See the [library](../../examples/foundry/foundry.library.json), [material setup](../../examples/foundry/host.ts) and [CPU playback](../../examples/foundry/run.mjs).

Use [the authoring tools](../authoring) to check a library offline. For a single effect with no external resources, run `node packages/vfx/check.mjs --plan --explain effect.vfx.json` from the workspace root. The [core](src/index.ts), [WebGPU](src/webgpu/index.ts) and [authoring helpers](src/authoring.ts) have separate public entry points.
