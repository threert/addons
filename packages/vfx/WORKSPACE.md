# VFX workspace guide

Start with [a native Three.js effect](../../examples/pulse/pulse.ts). Use `defineEffect({ duration, create })` and return `{ object, update, dispose }`. The [composition guide](src/webgpu/composite/README.md) covers timeline cues, multiple layers, motion, anchors and optional particle simulation. The host imports `createEffectPlayer` from `@threert/vfx/webgpu`. For direct management of device pools, shared buffers and passes, import from `@threert/vfx/webgpu/runtime`.

## Draw with WebGPU

Given the `flash` definition in the [CPU example](README.md#cpu-simulation), an initialized Three.js WebGPU renderer, a scene and a camera, create one runtime for the library.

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

## Build the npm package

Run `npm run build:vfx` from the workspace root. The workspace package stays private so local imports continue to resolve to TypeScript. Only `packages/vfx/dist` contains the publishable manifest, ES modules, declarations, README, effect guide, performance guide and MIT license.

Run `npm pack ./packages/vfx/dist --pack-destination .cache` after creating the local `.cache` directory. Test the resulting archive outside the workspace before a release.

## Release a version

1. In a pull request, raise the version in `packages/vfx/package.json` and the matching dependency in `packages/authoring/package.json`, then run `npm install` to update the lockfile. Run `npm run test:webgpu` on a machine with hardware WebGPU, because the hosted checks have no GPU.
2. After the merge, tag that commit on main as `vfx-v<version>` and push the tag. The [workflow](../../.github/workflows/publish.yml) runs the checks, publishes the archive to npm and creates the GitHub release.

npm accepts the workflow through a trusted publisher, so the repository holds no npm token. A package maintainer sets it up once in the npm package settings with organization `threert`, repository `addons`, workflow `publish.yml` and direct `npm publish` allowed. npm drops a new publisher that has no successful release within two days, so add it just before a release.
