# @threert/materials

Create a surface from a preset, layer named attributes, or model separate optical lobes. A program describes the geometry, textures and inputs a host must supply. The same program can drive a mesh or a compatible effect renderer.

## Entry points

| Import | Use |
| --- | --- |
| `@threert/materials` | Create materials and programs, bind model slots, host passes and manage GPU resources. |
| `@threert/materials/catalog` | Search descriptors, inspect presets and resolve instance overrides. |
| `@threert/materials/authoring` | Inspect compositions and BSDFs, check asset graphs and read the input vocabulary. |
| `@threert/materials/nodes` | Compose shader graphs with typed TSL functions. |
| `@threert/materials/cpu` | Evaluate numeric functions, expressions and BSDF simplification. |

The catalog, authoring and CPU entry points work in Node without loading a renderer. Use `@threert/authoring` for document schemas and validation across materials and effects.

## Start with a preset

```ts
import { BoxGeometry } from 'three/webgpu'
import { createMaterial } from '@threert/materials'
import { inspectMaterialProgram } from '@threert/materials/catalog'

const geometry = new BoxGeometry()
const attributes = Object.keys(geometry.attributes)
const rock = { type: 'RockMaterial@1', inputs: { surfaceRoughness: 0.6 } }
const { spec } = inspectMaterialProgram(rock, { attributes })
console.log(spec.ports) // ['tint', 'surfaceRoughness', 'crackWidth']

const surface = createMaterial(rock, attributes)
// Assign the surface to a mesh. Release both resources when the mesh is retired.
surface.dispose()
geometry.dispose()
```

Use `search(query, attributes)` to find compatible families. `describe(id)` lists the parameters, bounds, units and required vertex attributes. `validatePreset` fills defaults. For editable assets, `resolveInstance` applies sparse overrides in order and returns the origin of each value. Removing a property restores the inherited value. A `MaterialError` carries a code, a JSON Pointer path and the expected input.

## Build a layered surface

```ts
import { BoxGeometry } from 'three/webgpu'
import {
  COMPOSITION_FORMAT, createCompositionProgram, createCompositionMeshMaterial,
  type MaterialComposition,
} from '@threert/materials'

const source = {
  format: COMPOSITION_FORMAT,
  model: 'physical',
  surfaces: {
    paint: { color: [0.1, 0.3, 0.5], roughness: 0.7 },
    polish: { roughness: 0.1 },
  },
  layers: [
    { id: 'base', surface: 'paint' },
    { id: 'coat', surface: 'polish', strength: 0.5 },
  ],
} satisfies MaterialComposition

const geometry = new BoxGeometry()
const program = createCompositionProgram(source)
const material = createCompositionMeshMaterial(program, geometry)
// Polish changes roughness alone. The paint color remains visible.
material.dispose()
geometry.dispose()
```

- Layers run from bottom to top. Each layer blends only its supplied fields. Its weight is `clamp(mask, 0, 1) * clamp(strength, 0, 1)`, with both inputs defaulting to one.
- Bind live values through `parameters` and refer to them with `{ param: 'name' }`. Supply colors as linear RGB. Give texture slots a resource ID, stage and color space. Use `none` for masks and other numeric data.
- A named node can read an input, sample a texture or call a function. Functions receive explicit arguments and resolve nodes in their own scope. Inspect `compositionFunctions`, `compositionOperators` and `compositionLimits` before generating a graph.
- Use `createBsdfProgram` for a substrate with distinct mixing or coating layers. `maxLobes` includes the substrate. `inspectBsdfProgram` reports which layers the budget merges.
- For a loaded model, `listMaterialSlots` enumerates mesh and material indices. `bindMaterials` takes a rule per slot and returns a binding that owns each replacement. Dispose it to restore the originals.

## Coordinate inputs and domains

`functionCatalog` describes the arguments of functions such as `flowUV`, `valueNoise2D` and `dissolveEdge`. Feed a time input in seconds and UV velocity in units per second. `stripeMask` and `detailVisibility` can infer the pixel footprint from fragment derivatives. Provide an explicit footprint for vertex, compute and CPU evaluation.

| Domain | Host contract |
| --- | --- |
| `surface` | Use the program on compatible meshes or particles. Check `spec.requirements` for attributes and scene inputs. |
| `screen` | Supply scene inputs to `createScreenLayer` or `createScreenMaterial`. The host provides a full-screen triangle. |
| `distortion` | Provide a two-component screen UV offset and the captured scene color and depth. |
| `decal` | The host projects local UVs onto receiving geometry using scene depth. |

The three overlay domains use `model: 'unlit'`. Screen UVs start at the upper left. `sceneInputs` accepts a linear scene color texture and depth with camera information. Capture from the same camera and draw to a separate target. The host retains ownership of captured textures.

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
