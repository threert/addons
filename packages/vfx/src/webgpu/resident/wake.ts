import * as T from 'three/webgpu'
import { mix, select, storage, uint, uniform } from 'three/tsl'
import type { AnchorHistory } from '../../types.ts'
import { wakeHistoryLength } from '../../execution/resident.ts'

/** A short path in world space. Every invocation indexes the same storage
 * buffer. Neither the number of particles nor the number of views changes it. */
export function createWake() {
  const length = wakeHistoryLength
  const buffer = new T.StorageBufferAttribute(length, 4)
  buffer.name = 'VFX | wake anchors'
  const points = storage(buffer, 'vec4', length).toReadOnly()
  const rate = uniform(0)
  let initialized = false
  function update(history?: AnchorHistory) {
    if (!history) {
      rate.value = 0
      return 0
    }
    if (history.points.length !== length || !Number.isFinite(history.step) || history.step <= 0)
      throw RangeError('Invalid wake anchor history')
    rate.value = 1 / history.step
    const data = buffer.array
    let changed = !initialized
    for (let i = 0; i < length; i++) {
      const p = history.points[i]
      for (let k = 0; k < 3; k++) {
        const x = Math.fround(p[k]),
          at = i * 4 + k
        if (x === data[at]) continue
        data[at] = x
        changed = true
      }
    }
    if (!changed) return 0
    initialized = true
    buffer.needsUpdate = true
    return data.byteLength
  }
  function sample(seconds: T.Node<'float'>, origin: T.Node<'vec3'>) {
    const f = seconds
      .mul(rate)
      .clamp(0, length - 1)
      .toVar()
    const i = uint(f.floor()),
      j = uint(
        f
          .floor()
          .add(1)
          .min(length - 1),
      )
    const anchor = mix(points.element(i).xyz, points.element(j).xyz, f.fract())
    return select(rate.greaterThan(0), anchor, origin)
  }
  return {
    sample,
    update,
    dispose() {
      buffer.dispose()
    },
  }
}
export type Wake = ReturnType<typeof createWake>
