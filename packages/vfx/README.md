# @threert/vfx

Create real-time effects with Three.js meshes, materials and shaders. The player handles timing, per-play state, signals and cleanup. A separate CPU simulation API can run without Three.js.

[Explore the interactive gallery](https://vfx.threert.dev/)

## Install

```sh
npm install @threert/vfx three
```

This package ships ES modules and TypeScript declarations. For WebGPU, use a browser with hardware WebGPU support and an initialized Three.js WebGPU renderer. The examples were tested with Three.js 0.188.0. TypeScript users should install `@types/three` and `@webgpu/types` as dev dependencies. Include `@webgpu/types` in the compiler's `types` list if needed.

## Play a pulse

Use the scene, camera and renderer from your app. Place the camera where it can see the origin.

```js
import { Mesh, MeshBasicMaterial, RingGeometry } from 'three/webgpu'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'

const pulse = defineEffect({
  duration: 0.8,
  create() {
    const geometry = new RingGeometry(0.92, 1, 64)
    const material = new MeshBasicMaterial({
      color: 0xffac62, transparent: true, depthWrite: false,
    })
    const object = new Mesh(geometry, material)
    return {
      object,
      update({ time }) {
        const t = time / 0.8
        object.scale.setScalar(0.3 + 2.7 * t)
        material.opacity = (1 - t) ** 2
      },
      dispose() {
        geometry.dispose()
        material.dispose()
      },
    }
  },
})

const player = await createEffectPlayer(pulse, { scene, camera, renderer })
await player.warmup() // Optional. Draws to the current target during loading.
player.play({ seed: 73 })

// Inside your frame loop, with elapsed time in seconds
player.update(deltaSeconds)
renderer.render(scene, camera)

// When leaving the scene
await player.dispose()
```

To profile an idle player during development, call `await player.profile()` before playing. It returns average, P95 and peak CPU time, GPU timeline time, draw calls and triangle counts for the whole scene. GPU timing is null when the device has no timestamp queries. Both profiling and warmup render real frames. Keep the canvas hidden or bind a suitable offscreen target and pause other rendering until they finish.

For optional stage timings use `await player.profile({ stages: true })`. Three.js r188 enables GPU measurements for separate render and compute passes. The [performance guide](PERFORMANCE.md) explains how to isolate bottlenecks, find peak frames and compare visual quality.

For concurrent effects, set `maxPlays` when creating the player. With `loop: true`, each independent play advances through its own end, restart and remaining time in that order. Avoid relying on callback order across different plays. Effects with a shared particle simulation advance together at each boundary so their anchors and emissions stay synchronized.

## Make it look right

The pulse above shows the API and is not a visual target. [Making effects](https://github.com/threert/addons/blob/main/AGENTS.md#making-effects) covers rhythm, shape, light, normals, materials, textures and distortion. It pairs common wrong likenesses, such as metal like gray plastic, with their usual cause. Coding agents should read it before writing an effect.

## CPU simulation

For a CPU-only project, install just `@threert/vfx`. A one-shot window at time zero produces one arc.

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

const player = new VfxPlayer()
try {
  const play = player.play(compileEffect(flash))
  player.update(1 / 60)
  console.log(play.frame.arcs.length)
} finally {
  player.dispose()
}
```

## Entry points

| Import | Use |
| --- | --- |
| `@threert/vfx` | CPU simulation, effect compilation and workload planning |
| `@threert/vfx/webgpu` | Native Three.js effects, playback, warmup and profiling |
| `@threert/vfx/webgpu/runtime` | GPU pools, buffers, passes and performance timers |
| `@threert/vfx/authoring` | Low-level validation and inspection helpers |

## Acknowledge

If this helped your project, please star [threert/addons](https://github.com/threert/addons) and [ThreeRT](https://github.com/meshy-dev/ThreeRT).

## License

MIT. This package contains the framework. Gallery assets and downloadable effects are distributed separately.
