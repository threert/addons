# WebGPU effects

Use these source examples in a Three.js scene or pass one to the effect player. Each preset fits a two-unit square in the XY plane with the camera on positive Z. Times are in seconds. Use a fresh instance per play.

| Source | Effects |
| --- | --- |
| [Projectiles](projectiles.ts) | `fireball`, `frostLance`, `stormNeedle`, `mothSwarm` |
| [Dynamic ribbons](trails.ts) | `swordArc`, `plasmaFork`, `solarWeave`, `jadeBloom` |
| [Impacts](impacts.ts) | `impact`, `rimeBreak`, `thunderSeal`, `petalBurst` |
| [Elements](elements.ts) | `burning`, `frostCrown`, `stormTether`, `tidalCrest` |
| [Vortices](vortices.ts) | `blackHole`, `binaryPulsar`, `prismRift`, `astralGate` |

## Find an effect

Run from the repository root. The list command matches all search terms across names, families and tags, ignoring case. Exact matches rank first. Each result includes the source path, the family name to import, numeric controls, duration and batch support. The preview command reports measured timings, draws and triangles. `--still` writes a PNG at 40% of the duration to a new file.

```sh
node tools/preview.mjs --list
node tools/preview.mjs --list lightning
node tools/preview.mjs --list lightning beam
node tools/preview.mjs --preset fireball --layers --still fireball.png
```

## Play in Three.js

Choose a family module directly to import fewer presets. The shader families share [quad.ts](quad.ts). The type definitions in [types.ts](types.ts) have no runtime dependency.

```ts
import { projectiles } from './examples/presets/projectiles.ts'

const preset = projectiles.find(item => item.id === 'fireball')!
const params = { ...preset.params, heat: 1.2 }
const fx = preset.create({ seed: 73, params })
scene.add(fx.object)
fx.update({ time: 0, dt: 0 })

// Advance from the host clock until preset.duration.
function update(time: number, dt: number) {
  fx.update({ time, dt })
}

function close() {
  fx.object.removeFromParent()
  fx.dispose()
}
```

## Play with ThreeRT

```ts
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import { projectiles } from './examples/presets/projectiles.ts'

const preset = projectiles.find(item => item.id === 'fireball')!
const player = await createEffectPlayer(defineEffect(preset), { scene, maxPlays: 32 })
const handle = player.play({ seed: 73, origin: [0, 0, 0] })
handle.setParameter('heat', 1.2)
player.update(1 / 60)
// Call player.dispose() when the scene closes.
```

## Draw many copies

Each batch uses one set of controls. Update the active prefix of rows with each object's position, time, delta and unsigned seed. The caller chooses their order and owns the clock. Keep transparent objects in the required draw order. Use independent plays when other objects must draw between copies.

```ts
const batch = preset.createBatch!(32, params)
scene.add(batch.object)
batch.update([
  { x: -1, y: 0, time: 0.2, dt: 1 / 60, seed: 31 },
  { x: 1, y: 0, time: 0.7, dt: 1 / 60, seed: 14 },
])
// Detach batch.object and call batch.dispose() when finished.
```

Batching is an explicit example implementation. The player preserves arbitrary native object hierarchies. The standalone flame and sky are procedural. Run the [concurrency test](../../tools/concurrency) with `--stress` for a shared heat simulation and a live background capture.
