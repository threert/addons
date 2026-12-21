# Compose an effect in TypeScript

Return a Three.js object, an optional update callback and a cleanup function from `create`. The player calls the factory once per play, evaluates time zero immediately and detaches the object on disposal. This shorthand exposes a single layer named `main`. An omitted effect ID defaults to `effect`.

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

## Prepare once per player

A single native effect can prepare shared assets before its first play. The player awaits `prepare` once, even if the factory returns synchronously. Each `create` receives the same typed resource object. A second player prepares its own resources.

```ts
import { Mesh, MeshBasicMaterial, PlaneGeometry, TextureLoader } from 'three/webgpu'
import { defineEffect } from '@threert/vfx/webgpu'

const flash = defineEffect({
  duration: 0.6,
  async prepare() {
    const map = await new TextureLoader().loadAsync('/assets/flash.png')
    const geometry = new PlaneGeometry()
    return {
      map, geometry,
      dispose() { map.dispose(); geometry.dispose() },
    }
  },
  create({ resources }) {
    const material = new MeshBasicMaterial({ map: resources.map, transparent: true })
    return {
      object: new Mesh(resources.geometry, material),
      update({ time }) { material.opacity = Math.max(0, 1 - time / 0.6) },
      dispose() { material.dispose() },
    }
  },
})
```

The preparation context provides the scene and any supplied renderer, camera, pipeline and abort signal. Dispose partial allocations if your loader throws. After a successful return, the player owns the result and awaits its disposal after the plays stop, including during rollback if setup is cancelled. Stopping the last play keeps the resources available for reuse until `await player.dispose()`. For layered effects, pass host-owned shared resources as inputs.

To attach a play to a hand or a socket, pass a Three.js object as `parent`. The optional `origin`, unit `quaternion` in XYZW order and positive uniform `scale` apply in that parent's local space before the time-zero update.

```ts
const h = player.play({ parent: hand, origin: [0, 0.02, 0], quaternion: [0, 0, 0, 1], scale: 0.7 })
```

The play root is a child of the supplied parent until retirement. The host owns the parent and its scene membership. Without an explicit parent the root remains under `player.root`. A particle simulation snapshots the initial world pose at each launch and requires a positive uniform world scale without shear. Use anchors for emitters that should follow later motion.

## Plays with live inputs and a hold point

Supply per-play objects directly at launch. A generic type on `defineEffect` makes the inputs required by TypeScript without constructing defaults. For validation at runtime as well, declare individual keys with `requiredInput<T>()`. Plain values in the same table are defaults.

`holdAt` keeps the pose clock at the specified second until `handle.resume()`. Resuming early jumps to that point. Playback then ends at the authored duration. Repeated resumes are harmless. During `handle.stop(seconds)` a held timeline freezes its pose, keeps updating live inputs, and reports the full fade through `frame.release`, even near the end. A zero argument stops immediately.

```ts
import { Group, type Object3D } from 'three/webgpu'
import { defineEffect, requiredInput } from '@threert/vfx/webgpu'

const effect = defineEffect({
  duration: 2,
  holdAt: 0.4,
  inputs: { target: requiredInput<Object3D>() },
  create({ inputs }) {
    const object = new Group()
    return {
      object,
      update({ time, release }) {
        inputs.target.getWorldPosition(object.position)
        object.scale.setScalar((0.5 + time) * (1 - release))
      },
      dispose() {},
    }
  },
})
```

Create a [player](#host) and call `player.play({ inputs: { target } })`. For a continuous clock with no end or hold point, use `duration: 'manual'` and stop the handle when done. See [clock details](lifecycle.md).

## Combine layers

Use `layers` for several objects with separate timing or dependencies. Choose either `create` or `layers` in one definition.

```ts
import * as T from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { defineMaterial } from '@threert/materials'
import {
  anchor, defineEffect, defineGeometry, defineMotion, instances, ribbon,
} from '@threert/vfx/webgpu'

const tip = anchor('satellites', [0, 0.1, 0], 0)
const shape = defineGeometry({
  kind: 'factory', shared: true,
  create: () => new T.OctahedronGeometry(0.1),
})
const light = defineMaterial({
  id: 'Amber',
  parameters: { gain: { default: 1, min: 0, max: 8 } },
  fragment: ({ inputs }) => vec4(inputs.gain, 0.45, 0.08, 1),
})

export default defineEffect({
  id: 'Orbit',
  duration: 3.6,
  params: { speed: 2 },
  layers: {
    satellites: instances({
      count: 8, geometry: shape, material: light,
      inputs: f => ({ gain: 1 + 4 * Math.exp(-6 * f.since('flare')) }),
      motion: defineMotion({
        sample({ time, index, count, params }, target) {
          const a = time * params.speed + index / count * Math.PI * 2
          target.position.set(Math.cos(a), Math.sin(a), 0)
          target.rotation.y = a
        },
      }),
    }),
    wake: ribbon({ source: tip, color: [4, 0.6, 0.1], width: 0.1, duration: 0.25 }),
  },
  timeline: [{ signal: 'flare', at: 1.3 }, { layer: 'wake', start: 0.2 }],
})
```

## Warm up and profile

Use an idle player with an initialized WebGPU renderer and camera. Run during loading with the canvas hidden or a matching offscreen target bound. Both methods draw the scene on the current target. Pause other rendering until they finish.

```ts
await player.warmup()
const report = await player.profile({ stages: true }) // Optional development check
console.log(report.cpuMs.p95, report.gpuMs?.p95, report.draws.peak)
player.play()
```

Each call borrows prepared resources for one temporary play and releases it on exit. Pass the same seed, inputs and parameters as for play. Holds are skipped. Manual effects default to three seconds. Set `duration` to limit the interval or `render` to run your own passes.

Warmup draws six poses across the timeline. Use `player.warmup({ times: [0, 0.35, 0.8] })` for short-lived materials, in increasing seconds before the end. Unseen variants and resources recreated on each play can still incur startup work.

Profile advances at 60 Hz and resets renderer counters per sample. It reports average, P95 and peak CPU submission time, GPU timeline time, draws and triangles for the whole scene. GPU timestamps include raw WebGPU submissions and idle gaps between markers. Without the device feature `timestamp-query`, GPU time is null. Run this measurement outside the live frame loop.

Pass `stages: true` to measure update, simulation or custom compute, rendering and any explicit postprocessing separately. Each metric includes a zero-based `peakFrame`. A combined render graph stays in one stage. See the [performance guide](../../../PERFORMANCE.md) for examples and timing limits.

For a custom effect import `warmupEffect` or `profileEffect` from `@threert/vfx/webgpu`. Supply a fresh playback for each call and dispose it afterwards. Both functions advance that playback using synchronous callbacks.

```ts
const report = await profileEffect({
  renderer, duration: skill.duration,
  update: dt => skill.update(dt),
  render: () => renderer.render(scene, camera),
})
```

## Preview measurements

Run the following command from the workspace root with a WebGPU browser. Supply a TypeScript file with a default effect or a single named effect export. The command launches the effect with a seed only. If it needs live scene inputs, supply a preview definition with concrete defaults. Use `--high-performance` to request the dedicated adapter.

```sh
node tools/preview.mjs examples/orbit/orbit.ts
node tools/preview.mjs examples/orbit/orbit.ts --layers
node tools/preview.mjs examples/iris/iris.ts --side --still iris.png
node tools/preview.mjs examples/pulse/pulse.ts --profile
node tools/preview.mjs examples/pulse/pulse.ts --copies 1,8,32 --json
```

Use `--profile` for 1, 10 and 50 overlapping plays or `--copies` for specific counts. Each count uses a fresh renderer, a fixed camera and consecutive seeds at the same origin. The player starts all copies together. This stresses overdraw. For spaced workloads and explicit batches, see the [concurrency benchmark](../../../../../tools/concurrency).

The preview warms up, then measures a fresh playback at 60 steps per second, 1920 × 1080, 4× MSAA. The table shows the average, nearest-rank P95 and maximum over all frames.

- Player start includes preparation and synchronous launches. First completed frame measures wall time from the same start through GPU completion, including initial shader work. A host-only draw precedes both measurements.
- Peak extra bytes and the signed delta after disposal use the renderer's resource counter relative to a warmed host after the first playback. Drivers, shader caches and untracked allocations are outside this estimate. Extra scene roots fail the preview.
- `--side` rotates the camera about 38 degrees. Export `previewPipeline = true` from a source module to enable opaque capture and scene sampling. An optional numeric `previewExtent` sets the half-height of the orthographic frame.
- CPU update measures the playback step. CPU render covers scene and postprocessing submission. Image encoding, file writes and timestamp readback are outside the timings.
- GPU time spans the first through last timestamped Three.js pass, including postprocessing and any intervening gaps. It shows `n/a` without timestamp support. CPU and GPU workloads can overlap.
- Draw calls and triangles use scene renderer counters with the empty background subtracted. They exclude postprocessing.
- `--layers` also counts submissions by layer, groups the shared simulation under `@simulation` and times native update callbacks. Layer instrumentation adds CPU work.

## Host

```ts
import { createEffectPlayer } from '@threert/vfx/webgpu'
import effect from './orbit.effect.ts'

const player = await createEffectPlayer(effect, { scene, camera, renderer, maxPlays: 8 })
const handle = player.play({ seed: 73, origin: [0, 0, 0], params: { speed: 3 } })
handle.signal('flare')
handle.setParameter('speed', 2)
player.update(1 / 60)
renderer.render(scene, camera)
await player.dispose()
```

The player attaches its root to the scene, advances all copies once per update and retires each after its terminal update. See [playback and release](lifecycle.md) for loops, repeated triggers and graceful stops. Parameters are per-play floats. The seed is unsigned. An identity parent makes local origins coincide with world coordinates.

## Live scene inputs

Use `params` for numeric controls. Supply live objects such as textures, vectors, paths or actor roots in `inputs`. A factory can read them immediately and its update callback sees the same per-play table.

```ts
import { Group, Vector3 } from 'three/webgpu'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'

const actor = new Group()
const follow = defineEffect({
  duration: 2,
  inputs: { target: actor, offset: new Vector3(0, 1, 0) },
  create() {
    const object = new Group()
    return {
      object,
      update({ inputs }) {
        inputs.target.getWorldPosition(object.position)
        object.parent!.worldToLocal(object.position)
        object.position.add(inputs.offset)
      },
      dispose() {},
    }
  },
})
const player = await createEffectPlayer(follow, { scene })
const handle = player.play({ inputs: { offset: new Vector3(0, 2, 0) } })
handle.setInput('target', anotherActor)
```

Default keys determine which overrides are legal. Without defaults, pass each binding at launch. Replacing a binding affects one play. Mutating a shared vector affects everyone borrowing it. Values are never cloned, frozen or released by the player. Read the table again on update to observe replacements. If a shader captures a specific texture, update the shader binding yourself.

Use the [scene pipeline](scene.md) to sample color and depth across mesh, instance and particle draws. Read [GPU resource sharing](../sharing.md) for storage textures and buffers that must outlive the producer.

## Layers

- `mesh({geometry,material,motion?,inputs?,renderOrder?,frustumCulled?})` creates a single mesh. `instances` adds a required count. Pass a native BufferGeometry and Material to borrow them, or use definitions for managed ownership. A factory with shared enabled shares a static geometry among live copies. The last lease releases it. Native materials share their uniforms. For independent inputs, use [defineMaterial](../../../../materials/README.md) or a native component per play.
- A geometry factory can supply `update(geometry,frame)`, editing the geometry or returning a fresh replacement for a topology change. Geometry frames supply time, delta and seed. Shared definitions cannot update. On a dynamic factory, set updateMode to manual only if the callback manages attribute uploads, index validity and bounds for every in-place edit. This skips full index scans and static attribute uploads. Replacement meshes still receive normal checks. Use vertex deformation for dense fixed meshes.
- [Motion](../motion/README.md) supports absolute poses, fixed-step simulations and TSL vertex motion. The sample context includes time, dt, index, count, params, seed and random(stream). Set position, rotation and scale on the reusable Three.js object. GPU-only motion cannot drive CPU anchors.
- `anchor(layerId, offset?, instanceIndex?)` follows a local offset or a function of elapsed seconds. Use the same reference across frames. `ribbon({source, width, duration, color, tailColor, opacity, additive, renderOrder, maxSamples})` follows it in world space. Duration here is trail history. All options except source are optional.
- `native` lets a component own a fresh Object3D subtree. Supply create({seed,params,renderer,camera}), returning {object,update(frame),dispose()}. The player attaches and detaches the object. Release owned resources yourself. Renderer and camera are optional. There is no inferred cost or automatic cross-play batching for arbitrary component code.

```ts
const satelliteLight = native({
  dependsOn: [tip],
  create() {
    const object = new T.PointLight(0xffb248, 2, 3)
    return {
      object,
      update(frame) {
        const pose = frame.sample(tip)
        object.position.set(...pose.position)
        object.parent!.worldToLocal(object.position)
        object.intensity = 1 + pose.speed
      },
      dispose() { object.dispose() },
    }
  },
})
```

## Time, links and particles

Each unscheduled layer runs for the full duration. Use a single window per scheduled layer, for example `{layer:'wake',on:'ignite',start:0.1,duration:1}`. With on, start is the delay after the latest matching signal. Otherwise it is an absolute time. Repeat signal cues as needed. A frame exposes local time, dt, effect elapsed time, seed, params, since(name) and sample(anchor). Call frame.emit(name, data) on a transition such as an impact. Downstream layers with a declared dependency on the source see it in the same tick. Elapsed time since a signal is Infinity until its first occurrence. Initial poses are evaluated at launch. Updates are synchronous and may receive a zero delta.

List source layer names or anchor references in dependsOn on consumer layers. Dependencies determine evaluation order. Read world position, velocity, speed, direction and cut from frame.sample(ref). Ribbons declare this edge automatically. A paused or hidden source keeps its last pose.

Add `simulation: simulation({definition, programs, anchors, parameters})` for the built-in emitter runtime. Import `simulation` from `@threert/vfx/webgpu` only in effects that need particles. The definition is an EffectDefinition. Map binding names to anchors. A parameters(frame) callback can supply dynamic values. Matching signals are forwarded to the simulation. One renderer serves all active copies. See the [complete example](../../../../../examples/orbit/README.md) for material inputs, moving emitters, instance motion and replay.
