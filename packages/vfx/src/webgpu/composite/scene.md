# Sample a scene from an effect

Create one scene pipeline per view. Share it across players that draw into that view. The application owns rendering and advances each player once per animation frame.

```ts
import { PlaneGeometry } from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { defineMaterial } from '@threert/materials'
import { createEffectPlayer, defineEffect, mesh } from '@threert/vfx/webgpu'
import { createScenePipeline } from '@threert/vfx/webgpu/runtime'

const geometry = new PlaneGeometry(1, 1)
const mist = defineMaterial({
  id: 'Mist',
  requirements: { semantics: ['screenUV'], sceneColor: true, sceneDepth: true },
  fragment({ sceneColor, screenUV, sceneDepth, depth }) {
    const backdrop = sceneColor!(screenUV!)
    const gap = sceneDepth!.sub(depth).max(0)
    return vec4(backdrop.rgb.add(gap.mul(0.15).min(0.3)), 1)
  },
})

const effect = defineEffect({
  duration: 2,
  layers: { veil: mesh({ geometry, material: mist }) },
})

await renderer.init()
const pipeline = createScenePipeline(renderer)
const player = await createEffectPlayer(effect, { renderer, scene, camera, pipeline })
player.play()

function frame(dt: number) {
  player.update(dt)
  pipeline.render({ scene, camera })
}

async function close() {
  await player.dispose()
  geometry.dispose()
  pipeline.dispose()
}
```

Place opaque geometry behind the veil and call `frame` with seconds. The pipeline captures opaque color and depth, applies an optional host `opaquePass`, then draws distortion and effects. Pass a `target` to `pipeline.render` for further postprocessing. Use a separate output target to avoid reading a writable attachment.

- Managed `mesh` and `instances` layers automatically route declared scene readers after capture. Their per-play bindings release the route on disposal. Declare `screenUV` when sharing a shader with a particle output.
- `sceneColor(uv)` returns linear RGBA. `sceneDepth` is positive eye depth at the fragment, in the same units as `depth`. Use `sampleSceneDepth(uv)` for offset reads.
- `simulation()` borrows the same samplers by default. Explicit samplers in `simulation.runtime` take precedence.
- Native factories receive the borrowed pipeline in `create({ pipeline })`. Use `pipeline.inputs` for shader nodes. If a deferred shader hides its reads, call `const detach = pipeline.route(object, 'effects')` and call `detach()` in the component's `dispose()`. Update uniforms from `update` and keep pass submission in the host.

The [hardware test](../../../../../tests/integration/scene.ts) uses one shader on an ordinary mesh, an instanced mesh and a particle. It checks that the next frame observes a resized capture, a changed scene depth and a replacement opaque color.
