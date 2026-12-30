# ThreeRT VFX

[![npm](https://img.shields.io/npm/v/%40threert%2Fvfx?label=%40threert%2Fvfx)](https://www.npmjs.com/package/@threert/vfx)

ThreeRT VFX brings the shadcn approach to visual effects, giving coding agents ready-to-use effects they can freely rewrite in Three.js.

Inspired by shadcn, ThreeRT VFX makes source code the creative interface for AI agents.

Add the VFX player to your project.

```sh
npm install @threert/vfx three
```

See the [package guide](packages/vfx/README.md) for a first effect, or browse the [live gallery](https://vfx.threert.dev/). The materials, authoring and editor packages are available only in this workspace.

Use Three.js objects, materials and TSL directly. The effect player manages time, signals, per-play state and cleanup. Opt into particle simulation or shared material programs when the effect needs them.

For effects that wait for input, see [required play inputs, hold points and manual playback](packages/vfx/src/webgpu/composite/README.md#plays-with-live-inputs-and-a-hold-point).

## Start with one effect

Install the workspace with Node.js 24.12 or later and `npm ci`. The [pulse](examples/pulse/pulse.ts) creates one Three.js mesh per play.

```ts
import { Mesh, MeshBasicMaterial, RingGeometry } from 'three/webgpu'
import { defineEffect } from '@threert/vfx/webgpu'

const duration = 0.8
export default defineEffect({
  duration,
  create() {
    const geometry = new RingGeometry(0.92, 1, 96)
    const material = new MeshBasicMaterial({ color: 0xffac62, transparent: true, depthWrite: false })
    const object = new Mesh(geometry, material)
    return {
      object,
      update({ time }) {
        const u = time / duration
        object.scale.setScalar(0.3 + 2.7 * (1 - (1 - u) ** 3))
        material.opacity = (1 - u) ** 2
      },
      dispose() {
        geometry.dispose()
        material.dispose()
      },
    }
  },
})
```

Use your existing scene and render loop.

```ts
import { createEffectPlayer } from '@threert/vfx/webgpu'
import pulse from './examples/pulse/pulse.ts'

const player = await createEffectPlayer(pulse, { scene, maxPlays: 4 })
player.play({ seed: 73 })
// Call player.update(dt) before each draw, with dt in seconds.
// Call await player.dispose() when the scene closes.
```

Run `node tools/preview.mjs examples/pulse/pulse.ts` for frame timings, draw counts and triangles. Add `--layers` for per-layer measurements or `--profile` to compare 1, 10 and 50 overlapping plays.

## Effect library

The [effect library](library/vfx) contains only effects reviewed in a game scene. Technical examples and benchmark fixtures stay separate. Run `node tools/gallery.mjs` to build the [offline viewer](tools/gallery).

To create or improve an effect, read [Making effects](packages/vfx/AGENTS.md). It covers rhythm, shape, light, normals, materials, textures and distortion, and names the usual cause when something looks wrong.

## Playback and measurement

See [shared setup and mounting](packages/vfx/src/webgpu/composite/README.md#prepare-once-per-player) for ownership and transforms. The [concurrency benchmark](tools/concurrency) compares direct rendering, separate plays and a shared draw.

The player supports [loops and graceful stops](packages/vfx/src/webgpu/composite/lifecycle.md), [live references](packages/vfx/src/webgpu/composite/README.md#live-scene-inputs), [scene color and depth](packages/vfx/src/webgpu/composite/scene.md) and [shared GPU resources](packages/vfx/src/webgpu/sharing.md).

## Choose an entry point

| Task | Entry point |
| --- | --- |
| [Play a native effect or compose layers](packages/vfx/src/webgpu/composite/README.md) | `@threert/vfx/webgpu` |
| [Write a shader or layer an existing surface](packages/materials) | `@threert/materials` |
| Attach a particle simulation to moving geometry | `simulation()` from `@threert/vfx/webgpu` |
| Manage device pools, buffers and rendering passes directly | `@threert/vfx/webgpu/runtime` |
| Build optical media, material libraries and rendering passes | `@threert/materials/programs` |
| [Compile and sample particles without a renderer](examples/foundry) | `@threert/vfx` |
| [Validate shared inputs and inspect a library offline](packages/authoring) | `@threert/authoring` and `@threert/authoring/link` |
| [Play a game, point at things and have an agent change its code](packages/editor) | `node packages/editor/src/cli.ts <game>` |

## Verify changes

| Command | Coverage |
| --- | --- |
| `npm run check` | Lint, formatting, strict types, generated contracts, declaration emit, CPU tests and cross-package integration |
| `npm test -w @threert/vfx` | A single package's CPU tests. Substitute the package name to run another suite. |
| `npm run test:browser -w @threert/editor` | The editor around a small game in a browser, with both Three.js renderers |
| `npm run test:webgpu` | Hardware particle simulation, material rendering and the Foundry pixel checks |
| `npm run format` | Format editable TypeScript, JavaScript and workspace configuration |
| `npm run generate` | Rebuild shared contracts after editing the authoring definitions |

The hardware suite requires an installed Chromium browser with hardware WebGPU. It uses Microsoft Edge on Windows and Google Chrome elsewhere. Set `WEBGPU_BROWSER_CHANNEL` to select a Playwright channel or `WEBGPU_BROWSER_PATH` to supply a browser executable. The suite runs offline after dependency installation.

See [the contributor guide](AGENTS.md) for package boundaries and file ownership.

See the [VFX workspace guide](packages/vfx/WORKSPACE.md) for integration examples and npm packaging.

## Acknowledge

If this helped your project, please star [threert/addons](https://github.com/threert/addons) and [ThreeRT](https://github.com/meshy-dev/ThreeRT).

## License

[MIT](LICENSE). It covers the source in this repository. Gallery assets and downloadable effects are distributed separately.
