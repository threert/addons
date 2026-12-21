import type * as T from 'three/webgpu'
export type Sample = {
  t: number
  hero: T.Vector3
  aim: T.Vector3
  forward: T.Vector3
  bones: Record<string, T.Vector3>
  marks: Record<string, T.Vector3 | undefined>
}
export type Host = {
  scene: T.Scene
  camera: T.PerspectiveCamera
  renderer: T.WebGPURenderer
  duration: number
  release: number
  seed: number
  at: (seconds: number) => Sample
}
export type Frame = { time: number; dt: number }
