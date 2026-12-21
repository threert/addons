# Playback and release

A play evaluates time zero immediately. For a natural finish, the player runs the last update at exactly `duration` seconds before cleanup, even when a long host frame crosses the endpoint. That update sees all cues through the endpoint. The host can use it to emit a signal or finish an action. To keep an image visible, leave time for it before the end of the effect.

Use `loop: true` to repeat a timeline. Each cycle has a terminal update followed by another time-zero update. The player retains native objects, the seed and current parameter values. Use `frame.time` for layer-local animation and `frame.elapsed` for motion that should continue across cycles. Initialize any persistent state in `create`. A host frame may cross multiple boundaries, so use `frame.dt` for integration. A single update can advance up to 4,096 loop periods.

```ts
import { Mesh, MeshBasicMaterial, RingGeometry } from 'three/webgpu'
import { defineEffect } from '@threert/vfx/webgpu'

export const shield = defineEffect({
  duration: 2,
  loop: true,
  create() {
    const geometry = new RingGeometry(0.94, 1, 64)
    const material = new MeshBasicMaterial({ transparent: true, depthWrite: false })
    const object = new Mesh(geometry, material)
    return {
      object,
      update({ elapsed, release, since, signalData }) {
        const power = signalData('hit')?.power
        const flash = typeof power === 'number' ? power * Math.exp(-8 * since('hit')) : 0
        object.scale.setScalar(1 + 0.05 * Math.sin(Math.PI * elapsed) + 0.08 * flash)
        material.opacity = (1 - release) * Math.min(1, 0.4 + flash)
      },
      dispose() {
        geometry.dispose()
        material.dispose()
      },
    }
  },
})
```

With a [player](README.md#host), call `handle.signal('hit', { power: 0.7 })` on each impact. Later hits replace the previous value. Call `handle.stop(0.25)` to drain the shield over a quarter second. Keep advancing the player during the fade.

## Waiting and continuation

Choose one of these clock behaviors per effect.

| Definition | Clock and end condition |
| --- | --- |
| `duration: 2` | Play once for two seconds. |
| `duration: 2, loop: true` | Repeat the two-second timeline until stopped. |
| `duration: 'manual'` | Advance continuously without looping until stopped. |
| `duration: 2, holdAt: 0.4` | Hold at 0.4 seconds. Call `handle.resume()` once to play the remaining 1.6 seconds. |

Pass the frame delta in seconds directly to `player.update(dt)`, including after a long frame. The player limits each pose to its own hold point or endpoint. Capping the shared delta at the effect duration would also slow down signal ages and the elapsed clock.

The hold point must be within the finite timeline, before its end. An early resume skips the remaining lead-in. Cues crossed by the jump arrive on the next update, dated at the transition. Repeated resumes and resumes after stopping have no effect.

While held, `frame.time` stays fixed and its timeline delta becomes zero. The callback still runs. Inputs, wall-clock elapsed time, signal ages and the attached particle simulation remain live. Layers timed from a signal also keep advancing their local time and delta. A positive stop on this timeline freezes the current pose and uses the full requested fade. For a continuous manual play the clock advances during the fade. Preview samples manual effects for three seconds and plays straight through a hold point.

## Occurrences and windows

- `frame.since(name)` measures seconds from the last occurrence, including occurrences from a previous cycle. It returns `Infinity` before the first occurrence.
- `frame.signalData(name)` reads the latest payload. Numbers and 3D points are copied when sent. Sending the signal without data clears its prior payload. Each play keeps its own history.
- `{ layer: 'flash', on: 'hit', start: 0.1, duration: 0.2 }` starts a 0.2-second window after a 0.1-second delay. Every matching signal restarts that delay. One window controls one existing layer. Use separate plays for overlapping copies.
- When multiple occurrences arrive within a single update, a native callback reads the latest one. The particle simulation receives each matching signal while playing. For signals emitted during an update, use `dependsOn` to run the consumer after the source.

## Stop and dispose

`handle.stop(seconds)` stops future timeline cues and requests a drain from the particle simulation. During the tail, `frame.release` advances from zero to one. Use it to control opacity or other properties of owned objects. A finite play without a hold point retires by its original deadline. A play with a hold point gets the full fade even when it has already resumed. A looping play finishes the requested tail without restarting, so its local time can extend past the period. Additional positive stop requests leave the deadline unchanged. Both `handle.stop()` and `handle.dispose()` cancel immediately.

A looping effect restarts its attached simulation at each cycle boundary. To let particles survive the boundary, set the simulation definition's `finish` to `'manual'` and omit its `duration`. The simulation then retains an absolute clock. Trigger repeated bursts through signals in the repeating composite timeline.
