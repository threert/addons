# Orbit

This technical example tests simulation anchors, coordinate spaces and timed signals.

[Orbit](orbit.ts) spins seven copies of a shared Three.js plane reshaped into a vane around a golden disc. Each vane uses a [TSL shader](materials.ts). The first tip supplies one world position to the green ribbon and the [pink emitter](flare.ts). A flare signal fires at 0.5 and 1.5 seconds. Change `space` from `local` to `world` to leave each burst where it started.

Use an initialized WebGPU renderer and an orthographic camera looking down the Z axis with bounds of ±1. The player adds the effect to your scene.

```ts
import { createEffectPlayer } from '@threert/vfx/webgpu'
import { orbit } from './examples/orbit/orbit.ts'

const player = await createEffectPlayer(orbit, { scene, camera, renderer, maxPlays: 2 })
player.play({ origin: [0, 0, 0], seed: 73 })

// Advance in seconds before each draw.
function draw(dt: number) {
  player.update(dt)
  renderer.render(scene, camera)
}
```

Call `await player.dispose()` before releasing the renderer. From the workspace root, run the [CPU check](../../tests/integration/orbit.test.mjs) and the [hardware pixel check](../../tests/integration/orbit.ts) with

```sh
node --test tests/integration/orbit.test.mjs
node --test --test-name-pattern="Procedural motion" tests/integration/webgpu.mjs
```
