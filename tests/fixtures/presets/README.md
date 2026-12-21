# WebGPU regression fixtures

These twenty small effects exercise playback, shader compilation, batch resizing and cleanup. The [concurrency benchmark](../../../tools/concurrency) uses five of them as repeatable workloads. Each fixture fits a two-unit square in the XY plane with the camera on positive Z.

Run these checks from the workspace root.

```sh
node --test tests/integration/presets.test.mjs
node --test --test-name-pattern="All presets" tests/integration/webgpu.mjs
node tools/concurrency/run.mjs --only fireball --frames 12
```

Keep the input seeds, timing, framing and parameter values consistent across playback paths. When changing a workload, remeasure all paths together.
