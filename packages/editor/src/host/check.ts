// What can be known about a change before the creator sees it: that its files can be read, and that the project's own
// type check has no more to say than before.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, extname, join } from 'node:path'
import { transform, type Loader } from 'esbuild'
import type { Change } from '../messages.ts'

const SCRIPTS: Record<string, Loader> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.tsx': 'tsx',
  // Many a project writes JSX in these, too.
  '.js': 'jsx',
  '.mjs': 'jsx',
  '.jsx': 'jsx',
}

export async function unreadable(root: string, changes: Change[]): Promise<string[]> {
  const out: string[] = []
  for (const { path, kind } of changes) {
    // The creator may have taken it away since.
    if (kind === 'gone' || !existsSync(join(root, path))) continue
    const bytes = readFileSync(join(root, path))
    const type = extname(path).toLowerCase()
    const loader = SCRIPTS[type]
    try {
      if (loader) await transform(bytes.toString('utf8'), { loader, sourcefile: path, logLevel: 'silent' })
      else if (type === '.json' && !/^tsconfig/.test(basename(path))) JSON.parse(bytes.toString('utf8'))
      else if (type === '.glb') model(bytes)
    } catch (e) {
      const { errors } = e as { errors?: { text: string; location?: { line: number } }[] }
      const [first] = errors ?? []
      out.push(
        `${path}${first?.location ? `:${first.location.line}` : ''}: ${first?.text ?? (e as Error).message}`,
      )
    }
  }
  return out
}

/** The frame of a GLB file, after section 4.4 of the glTF 2.0 specification. */
function model(bytes: Buffer) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) throw Error('This is not a GLB file.')
  if (bytes.readUInt32LE(8) !== bytes.length) throw Error('The GLB file is cut off.')
  JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'))
}

/** The project's own type errors, or nothing if it has no type check. `notes`: where the check keeps what it knows, so
 *  that the next one is fast. Two at once would spoil them. */
export async function types(root: string, notes: string, stop: AbortSignal): Promise<string[] | undefined> {
  const tsc = compiler(root)
  if (stop.aborted || !tsc || !existsSync(join(root, 'tsconfig.json'))) return
  const run = (...args: string[]) =>
    new Promise<string | undefined>(done => {
      const child = spawn(process.execPath, [tsc, ...args], { cwd: root, signal: stop })
      let text = ''
      child.stdout.setEncoding('utf8').on('data', (d: string) => (text += d))
      const late = setTimeout(() => child.kill(), 60_000).unref()
      child.on('error', () => done(undefined))
      child.on('close', code => {
        clearTimeout(late)
        done(code === null ? undefined : text)
      })
    })
  const out = new Set<string>()
  for (const [i, part] of parts(await run('--showConfig', '-p', '.')).entries()) {
    const args = ['--noEmit', '--pretty', 'false', '--incremental', '--tsBuildInfoFile', `${notes}${i || ''}`]
    const text = await run(...args, '-p', part)
    if (text === undefined) return
    for (const l of text.split('\n')) if (/error TS\d+/.test(l)) out.add(l)
  }
  return [...out]
}

/** Some projects only name others in their configuration, as Vite's templates for React do. */
function parts(config = ''): string[] {
  try {
    const { files, include, references } = JSON.parse(config)
    if (!files?.length && !include && references?.length)
      return references.map((r: { path: string }) => r.path)
  } catch {
    // It says what is wrong with it when it is run.
  }
  return ['.']
}

/** The one that the project would use. In a workspace it lies further up. */
function compiler(root: string): string | undefined {
  try {
    return createRequire(join(root, 'package.json')).resolve('typescript/bin/tsc')
  } catch {
    // It has none.
  }
}

/** Lines move with every change. */
const plain = (e: string) => e.replace(/\(\d+,\d+\)/, '')
/** The errors that were not there before. */
export function added(before: string[], now: string[]): string[] {
  const left = before.map(plain)
  return now.filter(e => {
    const at = left.indexOf(plain(e))
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
}
