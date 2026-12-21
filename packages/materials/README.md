# @threert/materials

Pass a Three.js material directly to a mesh. Use `defineMaterial` when a shader needs shared parameters, texture leases or bindings across meshes and particle draws.

## Write a custom program

Use `defineMaterial` for a TypeScript shader. Each builder creates a TSL graph once per draw. You can call `wgslFn` inside the graph. The [hardware test](test/custom/browser.ts) shows how to combine a WGSL function with vertex deformation.

```ts
import { Mesh, SphereGeometry } from 'three/webgpu'
import { sin, vec4 } from 'three/tsl'
import { defineMaterial } from '@threert/materials'

const pulse = defineMaterial({
  id: 'Pulse',
  parameters: {
    amplitude: { default: 0.1, min: 0, max: 0.2, stage: 'vertex' },
    hue: { type: 'color', default: [0.3, 0.6, 1], stage: 'fragment' },
  },
  displacement: 0.2,
  vertex: ({ position, normal, time, inputs }) =>
    position.add(normal.mul(sin(time.mul(4)).mul(inputs.amplitude))),
  fragment: ({ inputs, uv }) => vec4(inputs.hue.mul(uv.y), 1),
})

const binding = pulse.createMeshMaterial()
const mesh = new Mesh(new SphereGeometry(), binding.material)
binding.update(0.4, { amplitude: 0.15 })
binding.update(0.5) // Keep the current amplitude and advance the clock.
binding.dispose()
mesh.geometry.dispose()
```

- For meshes and instanced meshes, vertex position and normal are local to the object after the instance transform. For effect draws, both are in world space. Return a position or `{ position, normal }`. Set `displacement` to the maximum vertex travel for culling.
- Fragments receive world-space coordinates and return linear RGB, RGBA or `{ color, opacity }`. The program multiplies the result by the host tint. Supply a blend state in `render` for transparent layers.
- Declare texture slots in `textures` and pass a `MaterialTextures` table as the second argument to `defineMaterial`. Call `sample(slot, uv, level)` with an explicit mip level for vertex reads. Declare scene dependencies and sample counts in `requirements`.
- The program implements `MaterialProgram` directly. Supply it to an effect renderer to bind the same authored inputs to sprite and mesh draws. Keep executable builders in TypeScript. Only `program.spec` is serializable.

## Build a layered surface

Wrap an existing standard or physical material to vary individual attributes. Keep the original material alive while the layer is attached.

```ts
import { MeshStandardMaterial } from 'three/webgpu'
import { uniform } from 'three/tsl'
import { LayeredMaterial, blend } from '@threert/materials'

const base = new MeshStandardMaterial({ roughness: 0.8 })
const wetness = uniform(0.5)
const wet = new LayeredMaterial(base, surface =>
  blend(surface, { roughness: 0.12, clearcoat: 0.8 }, wetness),
)
wetness.value = 0.9
// After detaching the material from the mesh, release both owned materials.
wet.dispose()
base.dispose()
```

Use `createLayerStack` for cached combinations. A stack owns its variants and borrows the source material and textures.

## Entry points

| Import | Use |
| --- | --- |
| `@threert/materials` | Custom programs, native materials, layered surfaces and model slots |
| `@threert/materials/nodes` | Reusable TSL functions |
| `@threert/materials/programs` | Material libraries, shader caching, optical media, volumes and passes |
| `@threert/materials/catalog` | Renderer-free preset inspection |
| `@threert/materials/authoring` | Offline input validation and program planning |
| `@threert/materials/cpu` | Numerical reference evaluation |

## Layered media and volume fields

A transmissive BSDF can specify up to four parallel media in `base.media`, ordered from the base toward the background. Use `thicknessMm` for physical distance, RGB `absorptionPerMm` and `scatteringPerMm` for extinction, and `ior` relative to the incident medium. `forwardFraction` defaults to 0.5. The approximation subtracts reflected energy at interfaces and samples a blurred background for forward scattering. It omits multiple internal reflections. See the [media tests](test/media.test.ts).

Use `createVolumeLayer` for density, heat and emission. `pointShadowSteps` controls attenuation toward the local light. `emissionSteps` gathers incoming radiance along six axial directions and can miss narrow off-axis sources. `volumeSampleBudget` bounds field evaluations per pixel.

Use `createIsoSurface` to draw a threshold from the same field. Call `update()` after changing the field and `dispose()` when finished. The GPU writes vertices, normals and indirect draw arguments. Separate sheets inside one cell can merge. For CPU geometry, use `extractIsoSurface` from `@threert/materials/cpu`. See the [live field example](../../tests/integration/volume-fluid.ts).

## Reuse and disposal

- `createMaterialLibrary(materials, assets, textures)` resolves named sources against one asset snapshot. Calling `replaceAssets(next)` returns a new snapshot whose `changed` list names the relinked programs.
- `MaterialProgramCache.acquire(program, context)` shares compatible node graphs. Update a uniform in place to preserve its identity. Release each lease after its last draw. Disposing the cache prevents new acquisitions and keeps existing leases alive until release.
- Keep borrowed textures and geometry alive while a material uses them. Dispose directly created materials, slot bindings and screen layers when their owners retire.

## Checks

Run from the workspace root.

```sh
npm test -w @threert/materials
npm run test:webgpu -w @threert/materials
```

The second command checks live inputs, texture sampling and resource lifetimes on a physical WebGPU adapter. Set `WEBGPU_BROWSER_PATH` to a browser executable or `WEBGPU_BROWSER_CHANNEL` to an installed browser channel. Pass `-- --high-performance` to request the high-performance adapter or `-- --verbose` for per-binding measurements.
