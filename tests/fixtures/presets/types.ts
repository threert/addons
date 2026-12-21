import type { Object3D } from 'three/webgpu'

export type Params = Readonly<Record<string, number>>
export interface Frame {
  readonly time: number
  readonly dt: number
}
export interface BatchRow extends Frame {
  readonly seed: number
  readonly x: number
  readonly y: number
}
export interface Instance<F = Frame> {
  readonly object: Object3D
  update(frame: F): void
  dispose(): void
}

/** Test fixture metadata. Factories themselves use only Three.js and plain inputs. */
export interface Preset {
  readonly id: string
  readonly tags: readonly string[]
  readonly duration: number
  readonly params: Params
  create(options: { seed: number; params: Params }): Instance
  createBatch?(count: number, params: Params): Instance<readonly BatchRow[]>
}
