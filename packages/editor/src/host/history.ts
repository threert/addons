// One wish, one step back. A copy of the project's files as they were last seen lies outside the project. What an agent
// has changed in a round is what differs from it at the end of that round. Nothing here needs git, or touches it.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Change } from '../messages.ts'

/** What a package makes of itself lies beside its manifest under these names. Elsewhere they are names like any other. */
const MADE = new Set(['dist', 'build', 'out', 'coverage'])

/** Where a disk can't share the room of a file, one that is larger than this is not copied. */
const LARGE = 64 * 2 ** 20
const SMALL = 2 ** 20

interface Seen {
  size: number
  time: number
  /** Goes on even when somebody sets the time back. */
  touched: number
  /** There is no copy of it. */
  bare?: boolean
}
/** A file before and after a round, by the names of the copies. Nothing where there was no file. */
interface Step {
  path: string
  before?: string
  after?: string
  /** There was a file before, but no copy of it. */
  bare?: boolean
}
interface Work {
  steps: Step[]
  /** Each time that the wish was finished and went on, with so many steps. */
  finished?: number[]
}
/** What several rounds have made of a file. `mixed`: it can't be taken back, as somebody else has worked on it between
 *  two of them or there is no copy. */
interface Whole extends Step {
  mixed?: boolean
}

/** How many files are others now, and which ones were left as they are, as the project makes them by itself. */
export interface Moved {
  moved: number
  left: string[]
}

/** Changed by somebody else since. */
export class Conflict extends Error {
  readonly paths: string[]
  constructor(paths: string[]) {
    super(`Changed since: ${paths.join(', ')}`)
    this.paths = paths
  }
}

export class History {
  private readonly root: string
  private readonly home: string
  private readonly seen: Map<string, Seen>

  /** `home`: where the copies go. `goOn`: the agent was at work when the editor ended, so what is different from the
   *  copies now is still to be kept. */
  constructor(root: string, home: string, goOn = false) {
    this.root = root
    this.home = home
    const list = join(home, 'now.json')
    mkdirSync(join(home, 'kept'), { recursive: true })
    this.seen = new Map(goOn && existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : [])
    if (this.seen.size) return
    unlock([join(home, 'now')])
    rmSync(join(home, 'now'), { recursive: true, force: true })
    this.look()
  }

  /** The project's files. Others may write there at the same time, so any of them can be gone a moment later. */
  private list(): Map<string, Seen> {
    const out = new Map<string, Seen>()
    const walk = (folder: string) => {
      const all = unlessGone(() => readdirSync(join(this.root, folder), { withFileTypes: true })) ?? []
      // One whose files were there before the manifest is still the project's own.
      const own = (path: string) => [...(this.seen?.keys() ?? [])].some(p => p.startsWith(`${path}/`))
      const made = (name: string) =>
        name === 'node_modules' ||
        (MADE.has(name) &&
          all.some(e => e.name === 'package.json') &&
          !own(folder ? `${folder}/${name}` : name))
      for (const e of all) {
        if (e.name.startsWith('.') || (e.isDirectory() ? made(e.name) : e.name.endsWith('.log'))) continue
        const path = folder ? `${folder}/${e.name}` : e.name
        // A link leads somewhere that is not this project's.
        if (e.isDirectory()) walk(path)
        else if (e.isFile()) {
          const s = unlessGone(() => {
            accessSync(join(this.root, path), constants.R_OK)
            return statSync(join(this.root, path))
          })
          if (s) out.set(path, { size: s.size, time: s.mtimeMs, touched: s.ctimeMs })
        }
      }
    }
    walk('')
    return out
  }

  /** Whether nothing is new since the last look. */
  get still(): boolean {
    const now = this.list()
    return [...this.seen.keys()].every(p => now.has(p)) && ![...now].some(([p, s]) => this.differs(p, s))
  }

  /** What is there now is how things are: the creator's own work between two rounds is part of no wish. Returns what is
   *  new since the last look. */
  look(): string[] {
    const now = this.list()
    const out = [...now].filter(([path, s]) => this.differs(path, s)).map(([path]) => path)
    // First, as a name that is only written differently now may be the same file.
    const gone = [...this.seen.keys()].filter(path => !now.has(path))
    for (const path of gone) {
      rmSync(this.copyOf(path), { recursive: true, force: true })
      this.seen.delete(path)
    }
    const bare = copy(
      out.map(path => [join(this.root, path), this.copyOf(path)]),
      LARGE,
    )
    for (const path of out)
      if (bare.has(join(this.root, path))) this.seen.set(path, { ...now.get(path)!, bare: true })
      else if (existsSync(this.copyOf(path))) this.seen.set(path, now.get(path)!)
      // It has gone meanwhile.
      else this.seen.delete(path)
    out.push(...gone)
    if (out.length) save(join(this.home, 'now.json'), [...this.seen])
    return out
  }

  private copyOf(path: string) {
    return join(this.home, 'now', path)
  }

  private differs(path: string, s: Seen): boolean {
    const old = this.seen.get(path)
    if (!old) return true
    if (old.size === s.size && old.time === s.time && (old.bare || old.touched === s.touched)) return false
    return !!old.bare || !same(join(this.root, path), this.copyOf(path))
  }

  private file(id: number) {
    return join(this.home, 'kept', `${id}.json`)
  }
  private read(id: number): Work {
    return existsSync(this.file(id)) ? JSON.parse(readFileSync(this.file(id), 'utf8')) : { steps: [] }
  }

  /** Everything that is new since the last look belongs to this wish. Returns all that the wish has changed so far, and
   *  whether any of it is new. `until`: what was touched later than this is somebody else's. */
  keep(id: number, until = Infinity): { changes: Change[]; more: boolean } {
    const work = this.read(id)
    const now = this.list()
    const paths = [...now]
      .filter(([path, s]) => s.touched <= until && this.differs(path, s))
      .map(([path]) => path)
    for (const path of this.seen.keys()) if (!now.has(path) && this.emptied(path) <= until) paths.push(path)
    for (const path of paths.sort()) {
      const old = this.seen.get(path)
      const before = old && !old.bare ? this.store(this.copyOf(path)) : undefined
      const after = now.has(path) ? this.store(join(this.root, path)) : undefined
      // The editor may have ended, or the disk been full, when this was written down and not yet looked at. The copy from
      // before it can be gone then.
      const last = work.steps.slice(work.finished?.at(-1)).findLast(s => s.path === path)
      const lost = !before && !!old && !old.bare
      if (last && last.after === after && (last.before === before || lost)) continue
      work.steps.push({ path, before, after, bare: old?.bare || lost || undefined })
    }
    save(this.file(id), work)
    this.look()
    return { changes: changesOf(work.steps), more: paths.length > 0 }
  }

  /** When something was last put into the file's folder or taken out of it. If that is gone, too, the one above it. */
  private emptied(path: string): number {
    const up = dirname(path)
    const time = statSync(join(this.root, up), { throwIfNoEntry: false })?.mtimeMs
    return time ?? (up === '.' ? Infinity : this.emptied(up))
  }

  private store(file: string): string | undefined {
    const name = hash(file)
    if (!name) return
    const to = join(this.home, 'kept', name)
    if (!existsSync(to)) copy([[file, to]])
    return existsSync(to) ? name : undefined
  }

  /** `later`: the wishes after it that are in the game. What they have changed as well is not this one's any more. */
  undo(id: number, later: number[] = []): Moved {
    return this.move(whole(this.read(id).steps).map(turned), later)
  }
  redo(id: number, later: number[] = []): Moved {
    return this.move(whole(this.read(id).steps), later, true)
  }

  /** The wish was finished and goes on. If that comes to nothing, `back` leads here. */
  mark(id: number) {
    const { steps, finished = [] } = this.read(id)
    save(this.file(id), { steps, finished: [...finished, steps.length] })
  }
  /** Whether there is anything after the last mark. */
  since(id: number): boolean {
    const { steps, finished } = this.read(id)
    return steps.length > (finished?.at(-1) ?? 0)
  }
  unmark(id: number) {
    save(this.file(id), { steps: this.read(id).steps })
  }
  /** Only what came after the mark is taken back. Returns what the wish has changed then, too. */
  back(id: number, later: number[] = []): Moved & { changes: Change[] } {
    const { steps, finished = [] } = this.read(id)
    const end = finished.at(-1) ?? steps.length
    const moved = this.move(whole(steps.slice(end)).map(turned), later)
    const work = { steps: steps.slice(0, end), finished: finished.slice(0, -1) }
    save(this.file(id), work)
    return { changes: changesOf(work.steps), ...moved }
  }

  /** Makes of each file what it is after the step. `again`: each has to be what it was before the step, even if it is
   *  already what it should become. Another wish that is taken back may have led there. */
  private move(steps: Whole[], later: number[] = [], again = false): Moved {
    const file = (path: string) => join(this.root, path)
    // By their names as they are written.
    const there = this.list()
    const low = blurs(this.root) ? (path: string) => path.toLowerCase() : (path: string) => path
    const taken = new Set(later.flatMap(id => whole(this.read(id).steps)).map(k => low(k.path)))
    const goes = new Map(steps.filter(k => !k.after).map(k => [low(k.path), k.before]))
    /** Whether nothing else is in a folder that the wish has made. */
    const ours = (folder: string): boolean =>
      readdirSync(file(folder), { withFileTypes: true }).every(e => {
        const path = `${folder}/${e.name}`
        return e.isDirectory() ? ours(path) : goes.has(low(path))
      })
    const now = (path: string) => {
      if (there.has(path)) return hash(file(path))
      const other = unlessGone(() => lstatSync(file(path)))
      if (!other) return
      // The wish may have made a folder of it. That goes with its files.
      const own = other.isDirectory()
        ? ours(path)
        : goes.has(low(path)) && goes.get(low(path)) === hash(file(path))
      return own ? undefined : 'something else'
    }
    /** Whether a file is where the folder of this one has to be. */
    const blocked = (path: string): boolean => {
      const up = dirname(path)
      const it = unlessGone(() => lstatSync(file(up)))
      return it ? !it.isDirectory() && !goes.has(low(up)) : blocked(up)
    }
    // What is so already is in nobody's way.
    const all = steps.filter(k => again || now(k.path) !== k.after || k.bare || taken.has(low(k.path)))
    const other = all.filter(
      k => k.mixed || taken.has(low(k.path)) || now(k.path) !== k.before || (k.after && blocked(k.path)),
    )
    // Nobody's later work is written over. What the project makes by itself, and git knows as such, is nobody's.
    const made = other.length ? this.ignored(other.map(k => k.path)) : new Set()
    const mine = all.filter(k => !made.has(k.path))
    // But where a file or its folder has to be again, nothing can stay.
    const near = (a: string, b: string) => a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
    const theirs = other.filter(k => !made.has(k.path) || mine.some(m => m.after && near(m.path, k.path)))
    if (theirs.length) throw new Conflict(theirs.map(k => k.path))
    try {
      for (const { path } of mine.filter(k => !k.after)) {
        rmSync(file(path), { force: true })
        this.prune(dirname(path))
      }
      for (const { path, after } of mine) if (after) replace(join(this.home, 'kept', after), file(path))
    } finally {
      this.look()
    }
    return { moved: mine.length, left: other.map(k => k.path) }
  }

  /** A folder that has lost its last file goes with it. */
  private prune(folder: string) {
    if (folder === '.') return
    try {
      rmdirSync(join(this.root, folder))
    } catch {
      // Something else is in it.
      return
    }
    this.prune(dirname(folder))
  }

  private ignored(paths: string[]): Set<string> {
    const args = ['check-ignore', '-z', '--stdin']
    // It says no by ending with 1, and that it is no repository with 128.
    const input = ['.', ...paths].join('\0')
    const { stdout } = spawnSync('git', args, { cwd: this.root, input, encoding: 'utf8' })
    const out = new Set((stdout ?? '').split('\0'))
    // A repository around the project that ignores all of it says nothing about its files.
    return out.has('.') ? new Set() : out
  }
}

/** Whether the disk takes `Car.js` and `car.js` for the same file. */
function blurs(root: string) {
  const [up, name] = [dirname(root), basename(root)]
  const other = name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase()
  return other !== name && statSync(join(up, other), { throwIfNoEntry: false })?.ino === statSync(root).ino
}

/** Without the files that came and went meanwhile, or are again what they were. */
function whole(steps: Step[]): Whole[] {
  const out = new Map<string, Whole>()
  for (const s of steps) {
    const all = out.get(s.path)
    if (!all) out.set(s.path, { ...s, mixed: s.bare })
    else {
      all.mixed ||= s.bare || (s.before !== all.after && s.before !== all.before)
      all.after = s.after
    }
  }
  return [...out.values()].filter(k => k.before !== k.after || k.mixed)
}
const turned = (k: Whole): Whole => ({ ...k, before: k.after, after: k.before })

const changesOf = (steps: Step[]): Change[] =>
  whole(steps).map(({ path, before, after, bare }) => ({
    path,
    kind: after === undefined ? 'gone' : before === undefined && !bare ? 'new' : 'changed',
  }))

/** An end in the middle leaves the old file. */
export function save(file: string, data: unknown) {
  writeFileSync(`${file}.new`, JSON.stringify(data))
  renameSync(`${file}.new`, file)
}

/** What others may do to a file at any time: it is gone, a folder is in its place, or nobody may read it. */
const GONE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM'])
/** Nothing if the file is gone. To look first whether it is there would leave time for it to go. */
function unlessGone<T>(f: () => T): T | undefined {
  try {
    return f()
  } catch (e) {
    if (!GONE.has((e as NodeJS.ErrnoException).code ?? '')) throw e
  }
}
const read = (file: string) => unlessGone(() => readFileSync(file))
const hash = (file: string) => {
  const bytes = read(file)
  return bytes && createHash('sha256').update(bytes).digest('hex')
}
function same(a: string, b: string) {
  const [one, other] = [read(a), read(b)]
  return !!one && !!other && one.equals(other)
}

/** Copies that share their room with the original until one of the two changes, where the disk can do that. Where it
 *  can't, files larger than `most` are left out and returned. */
function copy(files: [from: string, to: string][], most = Infinity): Set<string> {
  const out = new Set<string>()
  /** By folder, for the files that keep their names. */
  const folders = new Map<string, string[]>()
  for (const [from, to] of files) {
    mkdirSync(dirname(to), { recursive: true })
    const { dev, size } = unlessGone(() => statSync(from)) ?? {}
    if (size === undefined) continue
    // One that nobody may write to would be in the way.
    rmSync(to, { recursive: true, force: true })
    // Node never shares room on macOS. The system's own command does, on the same disk. For a small file alone, it takes
    // longer to start than to copy.
    if (process.platform === 'darwin' && dev === statSync(dirname(to)).dev) {
      if (basename(from) === basename(to))
        folders.set(dirname(to), [...(folders.get(dirname(to)) ?? []), from])
      else if (size < SMALL || spawnSync('/bin/cp', ['-c', from, to]).status) copyOne(from, to)
      else unlock([to])
    } else if (size <= most) copyOne(from, to)
    else
      try {
        copyFileSync(from, to, constants.COPYFILE_FICLONE_FORCE)
      } catch {
        out.add(from)
      }
  }
  for (const [to, names] of folders)
    for (let i = 0; i < names.length; i += 200) {
      const some = names.slice(i, i + 200)
      if (spawnSync('/bin/cp', ['-c', ...some, `${to}/`]).status)
        for (const f of some) if (!existsSync(join(to, basename(f)))) copyOne(f, join(to, basename(f)))
    }
  unlock([...folders.keys()])
  return out
}

/** On macOS a copy of a locked file is locked as well, and could never be replaced. */
function unlock(paths: string[]) {
  if (process.platform === 'darwin' && paths.length)
    spawnSync('/usr/bin/chflags', ['-R', 'nouchg', ...paths.filter(p => existsSync(p))])
}

const copyOne = (from: string, to: string) =>
  unlessGone(() => copyFileSync(from, to, constants.COPYFILE_FICLONE))

/** Nobody ever reads half a file. */
function replace(from: string, to: string) {
  const beside = join(dirname(to), `.${randomUUID()}`)
  try {
    copy([[from, beside]])
    // With its old time, a server might tell the browser that nothing has changed.
    utimesSync(beside, new Date(), new Date())
    // The wish had made a folder of it, and nobody else has put anything there.
    if (statSync(to, { throwIfNoEntry: false })?.isDirectory()) rmSync(to, { recursive: true })
    renameSync(beside, to)
  } finally {
    rmSync(beside, { force: true })
  }
}
