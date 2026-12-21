# Concurrent playback benchmark

Run from the workspace root with an installed WebGPU browser.

```sh
node tools/concurrency/run.mjs
node tools/concurrency/run.mjs --only fireball --frames 12 --json
```

The default run measures 60 frames for each workload in [the benchmark fixtures](../../tests/fixtures/presets/index.ts). Use `--frames` for 6 to 600 samples and `--high-performance` to request the dedicated adapter.

Each workload uses the same seeded grid, preset parameters, clock and orthographic view for all three paths.

- `raw` calls the preset factories and updates them directly.
- `native` plays one independent copy per grid cell through the effect player.
- `batch` plays one effect whose explicit `createBatch` factory consumes every row.

Each path gets a fresh renderer and a 1024 by 576 RGBA8 target. The first six warmup frames span 5% of the duration. The measured samples advance through the remaining lifetime, stopping before retirement. Compare timings within a workload at the same frame count.

The table reports P95 update and render submission times, timestamped GPU passes when available, draw calls and triangles. JSON includes averages and peaks. Readback and device waits are outside CPU timings. Peak bytes track the increase in renderer-reported resource sizes over an empty scene, excluding shader programs and readback buffers. Driver overhead and untracked resources are outside this estimate.

The probe reads three frames at 20%, 50% and 80% of the measured sequence. It reports the largest channel difference from raw playback and counts pixels with differences greater than one byte level across these frames. An entirely empty sequence fails. Inspect differences before using the timing results to select an implementation.

Add `--stress` to include an overlapping flame grid with a shared 64 by 64 heat field and a two-pass black hole workload. Two compute dispatches per frame advect and diffuse heat in storage textures. A moving background pass supplies screen color for the five lenses. These costs are included in the measurements. The other three workloads keep their original layout. The heat integration uses a fixed number of steps per frame, so compare the same sample count across runs.
