# @threert/authoring

Validate material and effect documents, inspect writable material ports and plan a library before loading a renderer. The package uses Zod 4. The runtime packages consume generated contracts and have no dependency on this package.

## Validate a library

Run the following JavaScript from the workspace root. The [Foundry library](../../examples/foundry/foundry.library.json) combines a material preset, a layered instance and two effects.

```js
import { readFileSync } from 'node:fs'
import { librarySchema } from '@threert/authoring'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'

const input = JSON.parse(readFileSync('examples/foundry/foundry.library.json', 'utf8'))
const document = librarySchema.parse(input)
const ports = bindingSchemaFor(document, {
  bindings: 'plasma',
  effect: 'HeatedPair',
  output: 'sprite',
})
ports.parse({ rimPower: { param: 'falloff' } })

const linked = link(document)
console.log(report(linked).effects.HeatedPair.bindings)
```

Use `librarySchema.safeParse(input)` to collect validation issues in an editor. Use `link(input)` to validate and compile in one step. It resolves material assets and checks effect references, ports, units and resources. Provide host resources through `link(input, { materials: new Map(), meshes: new Set(['Blade']) })` when a document names external meshes. The linked result contains runtime objects. Save its `document` field as JSON.

## Inspect from the command line

Run these commands from the workspace root.

```sh
node packages/authoring/tools/link.mjs examples/foundry/foundry.library.json
node packages/authoring/tools/link.mjs examples/foundry/foundry.library.json --bindings plasma --effect HeatedPair --output sprite
```

The first command prints a planning report. The second prints the JSON Schema for bindings accepted by the selected output. Use `-` as the file name to read standard input. Errors go to standard error with a JSON Pointer and a nonzero exit code.

| Option | Purpose |
| --- | --- |
| `--mesh id` | Declare an available mesh. Repeat for additional meshes. |
| `--material-asset id=file.json` | Supply a named material asset. Repeat for additional assets. |
| `--bundle` | Print the validated document including attached assets. |
| `--device file.json` | Plan against an execution profile. |
| `--variant-profile file.json` | Select material and effect variants for a build. |
| `--bindings id` | Query a material. Refine the query with `--effect`, `--output`, `--domain` or `--pool-geometry`. |

## Maintain the contracts

The [schemas](schemas) directory contains JSON Schema draft 2020-12 documents for editors and validators. Start with [library](schemas/library.schema.json), [effect](schemas/effect.schema.json) or [material program](schemas/material-program.schema.json). Document-level checks such as cross-resource references still require the linker.

Edit the definitions under [src](src) and runtime templates under [tools](tools). Format source files before regenerating. Commit the updated schemas and generated runtime files together.

```sh
npm run generate -w @threert/authoring
npm run check:generated -w @threert/authoring
npm run check:declarations
npm test -w @threert/authoring
```

The two checks are read-only. They verify schema and runtime synchronization and emit public TypeScript declarations in memory.
