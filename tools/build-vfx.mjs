import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// Keep the workspace private and publish only the compiled, self-contained folder.
const root = fileURLToPath(new URL('../packages/vfx/', import.meta.url))
const out = join(root, 'dist')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const config = ts.getParsedCommandLineOfConfigFile(
  join(root, 'tsconfig.json'),
  {
    noEmit: false,
    noEmitOnError: true,
    declaration: true,
    rewriteRelativeImportExtensions: true,
    rootDir: join(root, 'src'),
    outDir: out,
    newLine: ts.NewLineKind.LineFeed,
  },
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(d) {
      throw Error(String(d.messageText))
    },
  },
)
const entries = Object.values(pkg.exports).map(file => resolve(root, file))
const program = ts.createProgram(entries, config.options)
rmSync(out, { recursive: true, force: true })
const result = program.emit(undefined, (file, source) => {
  if (file.endsWith('.d.ts')) {
    // TypeScript rewrites relative imports in JavaScript only.
    source = source.replace(/(['"])(\.{1,2}\/[^'"\n]+)\.ts\1/g, '$1$2.js$1')
  }
  ts.sys.writeFile(file, source)
})
if (result.emitSkipped || config.errors.length) {
  throw Error(
    ts.formatDiagnostics([...config.errors, ...result.diagnostics], {
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      getCanonicalFileName: n => n,
      getNewLine: () => '\n',
    }),
  )
}
const exports = Object.fromEntries(
  Object.entries(pkg.exports).map(([key, source]) => {
    const path = source.replace(/^\.\/src\//, './').replace(/\.ts$/, '')
    return [key, { types: path + '.d.ts', default: path + '.js' }]
  }),
)
const { name, version, license, description, type, sideEffects, peerDependencies, peerDependenciesMeta } = pkg
const manifest = {
  name,
  version,
  license,
  description,
  type,
  sideEffects,
  homepage: 'https://vfx.threert.dev/',
  repository: {
    type: 'git',
    url: 'git+https://github.com/threert/addons.git',
    directory: 'packages/vfx',
  },
  bugs: 'https://github.com/threert/addons/issues',
  keywords: ['three', 'threejs', 'webgpu', 'vfx', 'particles'],
  main: exports['.'].default,
  types: exports['.'].types,
  exports,
  peerDependencies,
  peerDependenciesMeta,
  publishConfig: { access: 'public' },
}
mkdirSync(out, { recursive: true })
for (const file of ['LICENSE', 'README.md', 'AGENTS.md', 'PERFORMANCE.md'])
  copyFileSync(join(root, file), join(out, file))
writeFileSync(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log('Built ' + name + '@' + version + ' in packages/vfx/dist')
