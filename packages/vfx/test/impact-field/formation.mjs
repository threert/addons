import { BoxGeometry, Matrix4, Vector3 } from 'three/webgpu'

// Sweep a blade through two rows of targets and shift the front pair by a
// cell for the last sweep. The cooldown lasts less than the sweep interval.
export function formation() {
  return Array.from({ length: 7 }, (_, id) => ({
    id,
    poses: Array.from({ length: 176 }, (_, i) => {
      const x = id < 2 && i >= 48 ? 1.25 : 0.25
      const y = id >= 5 && i >= 48 ? 3 : 1
      return new Matrix4().makeTranslation(x, y, 0.2 + id * 0.1).toArray()
    }),
  }))
}

export function recorded() {
  const geo = new BoxGeometry(0.1, 0.3, 0.12)
  const left = new Set([29, 106, 132, 175]),
    right = new Set([29, 108, 132])
  const frames = Array.from({ length: 176 }, (_, i) => {
    const x = i < 10 || (i >= 35 && i < 60) ? -1 : 2
    return {
      guard: new Vector3(x, 1, 0),
      tip: new Vector3(x, 1, 1),
      left: new Vector3(-0.1, left.has(i + 1) ? 0.13 : 0, 0),
      right: new Vector3(0.1, right.has(i + 1) ? 0.14 : 0, 0),
    }
  })
  return { geo, frames }
}
