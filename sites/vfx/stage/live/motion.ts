import type { Clip } from './assets.ts'

export type Cut = { step: number; index: number; time: number }
export function frameAt(clip: Clip, times: number[], t: number) {
  if (t <= 0) return { a: clip.start, b: clip.start, ratio: 0 }
  if (t >= times[clip.end]) return { a: clip.end, b: clip.end, ratio: 0 }
  let a = clip.start,
    b = clip.end
  while (b - a > 1) {
    const mid = (a + b) >> 1
    if (times[mid] < t) a = mid
    else b = mid
  }
  return { a, b, ratio: (t - times[a]) / (times[b] - times[a]) }
}

// The sample owns the action queue. A visual effect consumes the resulting
// socket positions and individual contacts, never a list of gameplay rules.
export class Combo {
  step = 0
  next = 1
  birth = 0
  completed = -Infinity
  held = false
  buffered = false
  index = 0
  yaw = 0
  desired = 0
  private lengths: number[]
  private clips: Clip[]
  constructor(clips: Clip[], times: number[]) {
    this.clips = clips
    this.lengths = clips.map(c => times[c.end] + 1 / 60)
  }
  private begin(t: number, yaw: number) {
    this.step = this.next
    this.birth = t
    this.index = 0
    this.yaw = yaw
    this.buffered = false
  }
  press(t: number, yaw: number) {
    this.desired = yaw
    this.held = true
    if (this.step) this.buffered = true
    else {
      if (t - this.completed > 0.68) this.next = 1
      this.begin(t, yaw)
    }
  }
  release() {
    this.held = false
  }
  stop() {
    this.step = 0
    this.next = 1
    this.held = this.buffered = false
    this.index = 0
    this.completed = -Infinity
  }
  advance(t: number, fire: (cut: Cut) => void) {
    while (this.step) {
      const clip = this.clips[this.step],
        duration = this.lengths[this.step]
      const local = t - this.birth
      while (this.index < clip.strikes.length && local + 1e-7 >= clip.strikes[this.index]) {
        fire({ step: this.step, index: this.index, time: this.birth + clip.strikes[this.index++] })
      }
      if (local + 1e-7 < duration) break
      this.next = (this.step % 5) + 1
      this.completed = this.birth + duration
      this.step = 0
      if (this.held || this.buffered) this.begin(this.completed, this.desired)
    }
  }
}
