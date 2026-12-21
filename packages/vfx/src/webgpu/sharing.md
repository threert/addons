# Share GPU buffers and textures between effects

Use a plain reference when one host owns every reader for the same lifetime. When a producer can end before its readers, publish the resources once with `shareGpuResources` and take a lease per consumer. All participants use one WebGPU renderer.

```ts
import { StorageBufferAttribute, StorageTexture } from 'three/webgpu'
import { Fn, float, instanceIndex, storage, textureStore, uvec2, vec4 } from 'three/tsl'
import { shareGpuResources } from '@threert/vfx/webgpu/runtime'

// The host supplies an initialized renderer.
const energy = new StorageBufferAttribute(256, 1)
const field = new StorageTexture(256, 1)
const output = storage(energy, 'float', 256)
const produce = Fn(() => {
  const value = float(instanceIndex).div(255)
  output.element(instanceIndex).assign(value)
  textureStore(field, uvec2(instanceIndex, 0), vec4(0, value.oneMinus(), 0, 1))
})().compute(256)

const shared = shareGpuResources(renderer, { energy, field }, resources => {
  produce.dispose()
  resources.energy.dispose()
  resources.field.dispose()
})

// Submit writes once, before any consumer draws.
renderer.compute(produce)
```

Each effect can read different rows of the same storage. Capture `shared` in the effect factory or provide it at launch with `player.play({ inputs: { source: shared } })`. In the latter case, read `inputs.source` in `create`. Acquire one lease for the lifetime of each reader. Here a consumer binds a color to a node material. Call the returned cleanup function from the effect's `dispose()` after removing its mesh and releasing its material.

```ts
import type { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu'
import { textureLoad, uint } from 'three/tsl'

function bindColor(renderer: WebGPURenderer, material: MeshBasicNodeMaterial, row: number) {
  const lease = shared.acquire(renderer)
  try {
    const { energy, field } = lease.resources
    const red = storage(energy, 'float', 256).toReadOnly().element(uint(row))
    const green = textureLoad(field, uvec2(row, 0)).g
    material.fragmentNode = vec4(red, green, 0, 1)
    return () => lease.dispose()
  } catch (error) {
    lease.dispose()
    throw error
  }
}
```

- The host orders writes and reads on the GPU queue. Share stable resource identities, submit each producer before its consumers and use separate input and output resources for feedback. No CPU copies or readbacks are needed.
- `shared.dispose()` closes the producer to new readers. Existing leases can still read the last output. The synchronous release callback runs once after closure and the last `lease.dispose()`. A producer with zero readers can accept more readers until it closes.
- Omitting the callback borrows the resources. The host remains responsible for their lifetime. Keep the renderer alive until all readers finish.
- The resource table is a shallow snapshot. For a replacement texture or allocation, publish a new table and retire the old one. Native `GPUBuffer`, `GPUTexture` and `GPUTextureView` handles stay native for use in custom bind groups. Allocate them on the renderer's device and release owned allocations with `destroy()`.

[The hardware test](../../test/sharing/browser.ts) drives two independent effect players from one compute pass and verifies that the remaining reader still works after producer retirement.
