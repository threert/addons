# ThreeRT Systems

Composable TypeScript packages for authoring materials, simulating effects and drawing them with Three.js on WebGPU. Each package exposes its own API. The workspace ships TypeScript source so changes to a package are visible to its consumers without a build step.

## Run the example

Use Node.js 24.12 or later and npm. From the repository root, run

```sh
npm ci
npm run example
```

[Foundry](examples/foundry) moves a heat source between two particles. Both use the same material. The first particle keeps its heat when the second begins to glow. The example prints the two gain values at 0.5 and 1 second, first `[1, 0]` and then `[1, 1]`. It runs without a browser.

## Choose an entry point

| Task | Import |
| --- | --- |
| Validate effect and material documents with Zod | [`@threert/authoring`](packages/authoring) |
| Resolve resources, bindings and device limits offline | [`@threert/authoring/link`](packages/authoring/tools/link.d.mts) |
| Create a procedural surface or material program | [`@threert/materials`](packages/materials) |
| Inspect presets or evaluate numeric functions on the CPU | `@threert/materials/catalog`, `@threert/materials/cpu` |
| Compile effects, advance time and inspect frames | [`@threert/vfx`](packages/vfx) |
| Prepare GPU resources, simulate particles and draw effects | [`@threert/vfx/webgpu`](packages/vfx/src/webgpu/index.ts) |

The VFX core can run without Three.js. Materials can be used directly on a mesh. An application combines them by passing material programs to a VFX runtime. [Foundry's host](examples/foundry/host.ts) shows how to construct those programs. Authoring validates the same ports and render states offline. Neither runtime loads Zod.

## Verify changes

| Command | Coverage |
| --- | --- |
| `npm run check` | Lint, formatting, strict types, generated contracts, declaration emit, CPU tests and cross-package integration |
| `npm test -w @threert/vfx` | A single package's CPU tests. Substitute the package name to run another suite. |
| `npm run test:webgpu` | Hardware particle simulation, material rendering and the Foundry pixel checks |
| `npm run format` | Format editable TypeScript, JavaScript and workspace configuration |
| `npm run generate` | Rebuild shared contracts and JSON Schemas after editing the authoring definitions |

The hardware suite requires an installed Chromium browser with hardware WebGPU. It uses Microsoft Edge on Windows and Google Chrome elsewhere. Set `WEBGPU_BROWSER_CHANNEL` to select a Playwright channel or `WEBGPU_BROWSER_PATH` to supply a browser executable. The suite runs offline after dependency installation.

See [the contributor guide](AGENTS.md) for package boundaries and file ownership.
