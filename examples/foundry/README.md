# Foundry

Two particles share one material. Each particle samples the `furnace` field at its own position and accumulates `heat`. The `plasma` material reads that value through its `gain` input.

From the workspace root after `npm ci`, run the CPU example.

```sh
npm run example
```

[The example](run.mjs) links the [library](foundry.library.json) and plays `HeatedPair` for one second. The heat source moves from left to right halfway through. The first particle keeps its stored heat.

| Time in seconds | Left gain | Right gain |
| --- | --- | --- |
| 0.5 | 1 | 0 |
| 1.0 | 1 | 1 |

To change the heating speed, edit `rate` in the `exposure` module call under `effects[0].data.emitters.cores.use[0].args`. The same library includes `CoolingStone`, which drives the temperature of a layered material with a curve.

## WebGPU

Run `npm run test:webgpu` for a headless render on a hardware adapter. The test uses the installed Edge browser on Windows and Chrome on other platforms. Set `WEBGPU_BROWSER_CHANNEL` to choose a Playwright channel or `WEBGPU_BROWSER_PATH` to provide an executable. The path takes precedence.

[The browser test](../../tests/integration/render.ts) uses [the host adapter](host.ts) to prepare the linked document, attach the runtime to a scene and advance it in seconds. The test checks pixel coverage on both sides of the image as the heat source moves. The authoring tools run in Node and pass the validated document to the browser.
