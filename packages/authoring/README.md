# @threert/authoring

This package provides shared input validation and generates the contracts consumed by VFX and Materials. Keep it out of browser playback. Start with [a TypeScript effect](../../examples/pulse/pulse.ts) for custom visuals.

## Inspect a library in memory

The [Foundry example](../../examples/foundry) uses a typed library and shared material inputs. Run this example from the workspace root with Node.js.

```ts
import library from './examples/foundry/library.ts'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'

const ports = bindingSchemaFor(library, {
  bindings: 'plasma',
  effect: 'HeatedPair',
  output: 'sprite',
})
ports.parse({ rimPower: { param: 'falloff' } })
const linked = link(library)
console.log(report(linked).effects.HeatedPair.bindings)
```

Use `link(library, { materials: new Map(), meshes: new Set(['Blade']) })` to supply resources owned by the host. Use `report(linked, { device, workload, variantProfile })` for optional offline estimates. The runtime core and browser player do not require the linker.

## Maintain the contracts

Edit the definitions under [src](src) and templates under [tools](tools). Generate the runtime files after formatting.

```sh
npm run generate
npm run check:contracts
```
