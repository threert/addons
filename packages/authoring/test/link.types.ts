import type { Library } from '@threert/authoring'
import { bindingSchemaFor, link, report } from '@threert/authoring/link'

declare const source: unknown
const linked = link(source, { materials: new Map(), meshes: new Set(['Blade']) })
const document: Library = linked.document
const { effects, materials } = report(linked, { variantProfile: { entries: ['HeatedPair'] } })
bindingSchemaFor(document, { bindings: 'plasma', output: 'sprite' }).parse({ gain: 1 })
const input: string = effects.HeatedPair.bindings[0].input
const family: string = materials.plasma.family

// @ts-expect-error A binding query must specify a material.
bindingSchemaFor(document, { output: 'sprite' })
// @ts-expect-error The reporting step needs a linked library.
report(document)
// @ts-expect-error The requested output must be supported by the binding grammar.
bindingSchemaFor(document, { bindings: 'plasma', output: 'unknown' })
void [input, family]
