# Tidal Iris

This technical example tests shared geometry, per-play compute and scene sampling.

A moving refractive core sits inside three sets of curved light ribbons and 2,048 sparks. Each play submits five draws. The player shares the sphere, strip and instance geometry across copies. Each copy has independent material uniforms, a compute node and a storage attribute.

Run from the workspace root with a WebGPU browser.

```sh
node tools/preview.mjs examples/iris/iris.ts --layers
node tools/preview.mjs examples/iris/iris.ts --copies 1,4 --side --json
```

## Use in a scene

Place an opaque world behind the effect. Use one scene pipeline per view that reads a different opaque capture. For sequential camera renders, reuse the pipeline and its scratch targets.

```ts
import { createEffectPlayer } from '@threert/vfx/webgpu'
import { createScenePipeline } from '@threert/vfx/webgpu/runtime'
import iris from './iris.ts'

await renderer.init()
const pipeline = createScenePipeline(renderer)
const player = await createEffectPlayer(iris, { scene, renderer, camera, pipeline, maxPlays: 4 })
player.play({ parent: socket, seed: 73, scale: 0.7, params: { speed: 1.2 } })

function frame(dt: number) {
  player.update(dt)
  pipeline.render({ scene, camera })
}

async function close() {
  await player.dispose()
  pipeline.dispose()
}
```

The host updates the simulation once before drawing any views. The fragment program samples the captured opaque color and depth through `pipeline.inputs`. Each play detaches its effect route before releasing the materials. The pipeline and renderer belong to the host. The [hardware check](../../tests/integration/iris.ts) changes the opaque pass, wall depth, target size and camera, then stops the mounted play while its sibling continues drawing.
