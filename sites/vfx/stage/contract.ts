import type * as T from 'three/webgpu'
export interface Host {
  id: string
  state: ReturnType<typeof import('./materials.ts')['timeUniforms']>
  scene: T.Scene
  renderer: T.WebGPURenderer
  root: T.Group
  camera: T.PerspectiveCamera
  duration: number
  release: number
  // recording with world-space points in Three.js coordinates. Samples also accessible without seeking
  samples: Sample[]
  at: (t: number) => Sample
}
export interface Sample {
  t: number
  hero: T.Vector3
  forward: T.Vector3
  aim: T.Vector3
  bones: Record<string, T.Vector3>
  marks: Record<string, T.Vector3>
}
export interface Frame extends Sample {
  camera: T.PerspectiveCamera
  // true when matching original camera. Always base effects on world coordinates.
  source: boolean
}
export interface Skill {
  draw(f: Frame): void
  dispose(): void
}
export type Factory = (h: Host) => Skill | Promise<Skill>
