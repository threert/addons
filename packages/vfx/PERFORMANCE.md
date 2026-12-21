# Authoring and profiling VFX

Start with a repeatable shot and a frame-time target for the host game. At 60 Hz the whole frame has about 16.7 ms, including gameplay, other effects and presentation. Ask how many copies can overlap. Choose quality for that shot and device. Leave the host canvas size, pixel ratio and global renderer settings alone.

## Measure a baseline

1. Record the GPU, browser, Three.js revision, target size, MSAA, seed, camera, scene, active copies and settings. Compare an empty host, one effect, and the expected worst overlap. Include a close-up if the effect can fill the screen.
2. Record load, first visible frame and first impact separately. Warm representative poses with the intended render target and shader variants. For stateful simulations, advance through valid steps. An idle player can reuse prepared resources.
3. Pause normal rendering and run one playback. Keep the canvas offscreen or hidden. Repeat under the same conditions. Compare P95 and the worst frames as well as averages. Check interactive playback separately for dropped frames.

```ts
const shot = { seed: 73 }
await player.warmup(shot)
const report = await player.profile({ ...shot, stages: true })
console.table(Object.entries(report.stages ?? {}).map(([stage, row]) => ({
  stage,
  cpuP95: row.cpuMs.p95,
  gpuP95: row.gpuMs?.p95 ?? 'n/a',
  peakDraws: row.draws.peak,
  peakTriangles: row.triangles.peak,
})))
console.log('Slowest CPU frame in seconds', report.cpuMs.peakFrame / 60)
```

Use the same required inputs as `player.play`. The probe starts at time zero and advances at 60 Hz. Each metric includes `avg`, nearest-rank `p95`, `peak` and the first zero-based `peakFrame`. Profiling waits for readback between frames. Its wall time does not predict FPS.

Warmup and profiling share a queue per renderer. Different players can request probes together. Each temporary play is released before the next starts, even on failure. Keep the host loop paused until all requests finish. A single player still requires an idle state.

Three.js r188 caches some scene and postprocessing passes per frame. With the default automatic clock, the probe advances the renderer for each pose and restores automatic updates on exit. If the host sets `frameAutoUpdate = false`, call `renderer.updateFrame()` once per sample in the host update callback, before any passes.

## Read the measurements

- `player.profile()` measures whole-frame CPU submission, GPU timeline, draws and triangles. The GPU range includes raw WebGPU submissions and idle gaps between queue markers. CPU and GPU work can overlap.
- `stages: true` adds a row for each synchronous boundary. The player runs `update`, its prepared simulation and optional `compute(dt)`, `render()`, then optional `postprocess()`. A single render graph that includes bloom stays together. Split only at existing pass boundaries. Preserve the same callbacks during warmup.
- Stage GPU timing uses Three.js r188 [GPUTimer](https://threejs.org/docs/pages/GPUTimer.html) from the first to the last Three.js pass in the callback. Raw `device.queue.submit()` calls have no separate Three.js timing. Inspect them with the whole-frame metric and a controlled comparison. Never sum stage P95 values.
- A WebGPU device needs `timestamp-query` enabled at creation. Missing support or incomplete samples produce `null`. CPU-only stages still report their CPU cost. Zero is a valid measured duration. A host on r187 keeps whole-frame measurements and CPU stage data.
- Counters cover the submitted scene. Compare an identical shot with the effect disabled to understand shared costs. Keep GPU readback and counters out of production frame loops.

For a custom renderer, pass the existing callbacks to `profileEffect` from `@threert/vfx/webgpu`. Create a fresh playback for each probe. A host that already runs postprocessing inside `render` should omit the separate callback.

```ts
const report = await profileEffect({
  renderer,
  duration: effect.duration,
  update: dt => effect.update(dt),
  compute: () => renderer.compute(particles),
  render: () => renderer.render(scene, camera),
  postprocess: () => composite(),
}, { stages: true })
```

## Change one variable

| Symptom | Controlled comparison | Candidate change |
| --- | --- | --- |
| CPU update spikes | Freeze simulation at the same pose, inspect allocations | Reuse scratch vectors, arrays, geometry and materials. Update dirty ranges only. |
| High CPU submission or draw count | Keep visible particles constant and batch compatible draws | Instance repeated geometry or merge static geometry. Preserve culling, blend order and material variants. |
| Cost grows with screen coverage | Reduce only the local target resolution, then remove one transparent layer | Tighten sprite bounds, cull hidden layers, reduce overdraw or choose a smaller effect buffer. |
| Expensive fragment shading | Replace a costly shader with a simple one at matched coverage | Reject empty regions early, reduce ray steps, cache noise or reuse samples. |
| GPU simulation spikes | Hold particle count fixed and vary grid size or update frequency separately | Adjust local resolution, active bounds or substeps. Keep simulation state on the GPU. |
| Expensive postprocessing | Disable one pass and compare the same image | Limit bloom coverage, reuse targets, or downsample a pass with a visual check. |
| First-use hitch or growing memory | Compare first play, warm replay and repeated disposal | Prepare costly variants, pool recurring resources, release owned buffers and textures. |

For geometry shared across views, mark changed buffers with `needsUpdate` and limit uploads to dirty ranges. Three.js r188 treats `DynamicDrawUsage` as a request to upload on every draw pass. With explicit version updates, prefer `StreamDrawUsage` and check that rendering the same pose twice adds no vertex or index writes.

Resolution is an experiment and an artistic choice. Keep silhouettes, timing, trails, highlights and gameplay cues readable. A lower-resolution experiment alone cannot identify the specific slow shader.

## Verify and report

Replay anticipation, impact, sustain and fade at normal speed and inspect the peak frames. Repeat with multiple instances, a moving camera, restarts and cleanup. Check dropped frames, visual artifacts, validation errors and resource growth. Test representative hardware where available.

Report the device, shot, one change, before/after P95 and peak frame, draw and triangle counts, visual trade-offs and any missing measurements. Keep raw captures outside Git. If the benefit disappears in repeated runs, keep the simpler implementation.
