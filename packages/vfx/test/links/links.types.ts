import { Object3D, Vector3 } from 'three/webgpu'
import { anchor, type AnchorSample, type LayerAnchor } from '@threert/vfx/webgpu'
import { createAnchorRuntime, createAnchorRibbon } from '@threert/vfx/webgpu/runtime'
import { orderLinkedLayers } from '../../src/webgpu/links/order.ts'

// Consumers can keep the literal layer name and use immutable world samples.
function typedLinks() {
  const blade: LayerAnchor<'blade'> = anchor('blade', (time, index) => [time, index ?? 0, 0], 1)
  const root = anchor('blade', new Vector3())
  const runtime = createAnchorRuntime()
  runtime.register('blade', new Object3D())
  const sample: AnchorSample = runtime.sample(root)
  const ribbon = createAnchorRibbon(blade, { width: 0.2, color: [4, 1, 0], tailColor: 0x0077ff })
  const speed: number = sample.speed
  const normal: readonly [number, number, number] = sample.direction
  orderLinkedLayers([{ id: 'blade' }, { id: 'trail', dependsOn: [blade] }])
  // @ts-expect-error The layer identifier is retained by anchor().
  const mismatch: LayerAnchor<'other'> = blade
  // @ts-expect-error World positions are immutable.
  sample.position[0] = 0
  // @ts-expect-error Offsets must return a complete point.
  anchor('blade', () => [1, 2])
  // @ts-expect-error Instance indices are numeric.
  anchor('blade', [1, 2, 3], 'first')
  // @ts-expect-error Numeric speed cannot drive a position directly.
  ribbon.update(sample.speed)
  // @ts-expect-error Dependencies are references or layer names.
  orderLinkedLayers([{ id: 'blade', dependsOn: [sample] }])
  return { mismatch, normal, speed }
}
void typedLinks
