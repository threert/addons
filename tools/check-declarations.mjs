import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// Declaration emit catches inferred types that pass noEmit but cannot be
// represented in a public .d.ts, including recursive schema definitions.
const root = fileURLToPath(new URL('../', import.meta.url))
const config = ts.readConfigFile(resolve(root, 'tsconfig.base.json'), ts.sys.readFile)
if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, {
  declaration: true,
  emitDeclarationOnly: true,
  noEmit: false,
  noEmitOnError: true,
})
const entries = []
for (const workspace of ['materials', 'vfx', 'authoring']) {
  const dir = resolve(root, 'packages', workspace)
  const manifest = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  for (const entry of Object.values(manifest.exports)) {
    if (entry.endsWith('.ts')) entries.push(resolve(dir, entry))
    if (entry.endsWith('.mjs')) entries.push(resolve(dir, entry.replace(/\.mjs$/, '.d.mts')))
  }
}
const program = ts.createProgram(entries, parsed.options)
const files = new Set()
const emitted = program.emit(undefined, (file, source) => {
  const name = relative(root, file)
  assert(!isAbsolute(name) && !name.startsWith('..'), 'Declaration outside the workspace: ' + name)
  assert(
    !source.replaceAll('\\', '/').includes(root.replaceAll('\\', '/')),
    'Nonportable declaration: ' + name,
  )
  files.add(resolve(file))
})
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics]
if (diagnostics.length)
  throw Error(
    ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: file => file,
      getNewLine: () => '\n',
      getCurrentDirectory: () => root,
    }),
  )
assert(!emitted.emitSkipped)
for (const file of entries) {
  if (file.endsWith('.ts'))
    assert(files.has(file.replace(/\.ts$/, '.d.ts')), 'Missing declaration for ' + file)
}
console.log(
  'Verified ' +
    entries.length +
    ' package entry points and emitted ' +
    files.size +
    ' declarations in memory.',
)
