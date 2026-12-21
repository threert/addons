# Procedural motion

Import `defineMotion` from `@threert/vfx/webgpu` and bind a mesh with `definition.bind(mesh, {seed, params})`. Binding writes the initial pose at time zero.

## CPU sampling

Set local transforms in `sample(ctx, target)` using the Three.js position, rotation, quaternion and scale properties. The target is a reused Object3D reset to identity for each sample. Mutate the target synchronously and return no value. Use a parent group for persistent placement. Instances require nonnegative scales.

Contexts are reused during evaluation. Read `time`, `dt`, `index`, `count`, `seed`, and `params` inside the callback. Retain individual values if needed. The parameter map is borrowed and observed on each update. `random(stream)` returns a reproducible value in [0, 1) for a seed, instance index and unsigned stream number. CPU and GPU use the same 24-bit sequence.

For simulation, add `simulate: {create(ctx), step(state, ctx), hz, maxSteps}` and use `sample(ctx, target, state)` to read the resulting pose. Return independent state from each synchronous create call. Mutate it only inside step. At 120 Hz, step sees a constant delta of 1/120 seconds and the absolute time at the end of its tick. Sample sees the frame delta, completed tick number `step`, and fractional remainder `alpha`. Fixed stepping defaults to 120 Hz with a limit of 4096 ticks per seek. A seek over budget fails before integration. Reset after a simulation callback fails.

## Clock and ownership

`update(dt)` advances by a nonnegative duration. `seek(time)` uses absolute seconds. Forward seeks process only missing ticks. Backward seeks rebuild from time zero with current parameters. Deterministic replay of changing inputs requires the host to replay those edits at the same times. `reset()` reconstructs the initial state.

`player.anchor(index, offset)` returns a reader of the last committed CPU pose in world space, including the parent hierarchy and optional local offset. A rewind or reset starts a new motion segment. Bind again after changing the active instance count or replacing its matrix attribute. Disposal releases the binding and leaves the last CPU pose in place.

## Vertex motion

`gpu(ctx)` builds a TSL graph once. It receives float time and parameter nodes, unsigned index, count and seed nodes, and the current object-space vertex and normal. The existing material vertex program and instance matrices run first. Return optional replacement `vertex` and `normal` nodes for deformation, then optional `scale`, `rotation` and `position` nodes. The affine transform applies inverse-transpose scale and rotation to normals. Include the deformed normal for nonrigid changes.

Use one cloneable node material with its standard vertex pipeline. Keep the source material and its resources alive until disposal. Each binding installs a private clone, keeps parameter names fixed, and suspends CPU frustum culling. Disposal restores the original material and culling flag. GPU motion leaves CPU transforms unchanged. Picking and physics see the undeformed geometry. The anchor API rejects GPU bindings because vertex motion can vary within one instance.
