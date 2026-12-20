import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// Follow erased type imports and re-exports too. A successful core build can
// otherwise silently acquire WebGPU/DOM declarations via installed packages.
const root = new URL('../../', import.meta.url)
const definitions = [
  ['effect compiler', 'src/index.ts', []],
  ['material catalog', import.meta.resolve('@threert/materials/catalog'), []],
  ['authoring schemas', import.meta.resolve('@threert/authoring'), ['zod']],
]
function imports(entry, allowed = []) {
  const visited = new Set(),
    modules = new Set()
  function visit(url) {
    if (visited.has(url.href)) return
    visited.add(url.href)
    const source = readFileSync(url, 'utf8')
    const { importedFiles, typeReferenceDirectives, libReferenceDirectives, referencedFiles } =
      ts.preProcessFile(source, true, true)
    for (const directive of [...typeReferenceDirectives, ...libReferenceDirectives])
      assert.fail(url.pathname + ' imports an ambient type library ' + directive.fileName)
    for (const { fileName } of [...importedFiles, ...referencedFiles]) {
      if (fileName.startsWith('@threert/')) visit(new URL(import.meta.resolve(fileName)))
      else if (fileName.startsWith('.')) visit(new URL(fileName, url))
      else {
        if (allowed) assert(allowed.includes(fileName), url.pathname + ' imports ' + fileName)
        modules.add(fileName)
      }
    }
  }
  visit(new URL(entry, root))
  assert(visited.size > 1, 'Expected a reachable dependency graph')
  return modules
}
for (const [name, entry, allowed] of definitions)
  test(name + ' is independent of Three, DOM and WebGPU declarations', () => {
    imports(entry, allowed)
  })
test('the WebGPU adapter uses the installed Three and TSL interfaces', () => {
  const deps = imports('src/webgpu/index.ts', null)
  assert(deps.has('three/webgpu'))
  assert(deps.has('three/tsl'))
})
