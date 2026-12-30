// The coding agent behind the conversation: a command that the creator has signed in to on this computer. It works in
// the game's folder with tools for files, and with the programs that the creator has allowed.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative } from 'node:path'
import type { Part, Spot, Triple } from '../messages.ts'
import { ANSWER, type Answer, PARTS, SECONDS } from './brief.ts'
import type { Setup } from './setup.ts'

export interface Turn {
  text: string
  /** JPEG pictures in base64. */
  pictures: string[]
}
export interface Agent {
  /** One turn of the talk. `doing` hears what it does on the way. */
  turn(turn: Turn, doing: (what: string) => void): Promise<Answer>
  /** Ends what it does now, and waits until nothing of it runs any more. The talk can go on afterwards. */
  stop(): Promise<void>
}
export interface Place {
  /** The game's folder, and one for files on the way. */
  root: string
  work: string
  instructions: string
}
/** It was stopped by the creator. */
export class Stopped extends Error {}

/** The command and whatever it has started. */
async function end(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const over = new Promise(done => child.once('close', done))
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (process.platform === 'win32') child.kill(signal)
      else process.kill(-child.pid!, signal)
    } catch {
      // It has ended by itself.
    }
  }
  kill('SIGTERM')
  const late = setTimeout(() => kill('SIGKILL'), 3000)
  await over
  clearTimeout(late)
}
/** A line of what the command says. Its form is the command's own affair. */
// biome-ignore lint/suspicious/noExplicitAny: each kind of line has a form of its own.
type Line = any

/** A group of its own, so that it can be ended as a whole. */
const start = (command: string, args: string[], cwd: string) =>
  spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })

/** The command's output, line by line, as JSON. */
function read(child: ChildProcess, line: (m: Line) => void): () => string {
  let rest = ''
  let errors = ''
  child.stdout!.setEncoding('utf8').on('data', (d: string) => {
    const lines = (rest + d).split('\n')
    rest = lines.pop()!
    for (const l of lines) {
      let m: unknown
      try {
        m = JSON.parse(l)
      } catch {
        continue
      }
      line(m)
    }
  })
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (errors = (errors + d).slice(-4000)))
  child.stdin!.on('error', () => {})
  return () => errors.trim().split('\n').at(-1) ?? ''
}

/** What it wants to try, as far as there is time for it. */
function partsOf(play: unknown): Part[] {
  let left = SECONDS
  return (Array.isArray(play) ? (play as Partial<Part>[]) : []).slice(0, PARTS).flatMap(p => {
    const seconds = Math.max(0, Math.min(left, Number(p?.seconds) || 0))
    left -= seconds
    const keys = Array.isArray(p?.keys) ? p.keys.map(String).slice(0, 6) : []
    return seconds > 0 ? [{ keys, seconds }] : []
  })
}

/** The places that it wants to look from. */
function viewsOf(views: unknown): Spot[] {
  const place = (v: unknown) =>
    Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? (v as Triple) : undefined
  return (Array.isArray(views) ? views : []).slice(0, PARTS).flatMap(v => {
    const [from, point] = [place(v?.from), place(v?.to)]
    return from && point && from.join() !== point.join() ? [{ n: 0, from, point }] : []
  })
}

/** The answer in the agreed form, however the agent has wrapped it. */
export function answerOf(value: unknown): Answer {
  const a = (typeof value === 'string' ? JSON.parse(value) : value) as Partial<Answer>
  if (typeof a?.say !== 'string' || !['done', 'ask'].includes(a.outcome!))
    throw Error('The agent gave no usable answer.')
  const { outcome, say, wants, choices } = a as Answer
  if (outcome === 'ask') return { outcome, say, wants, choices }
  const [play, views] = [partsOf(a.play), viewsOf(a.views)]
  return { outcome, say, ...(play.length && { play }), ...(views.length && { views }) }
}

/** Claude Code, `claude`. It stays between turns, so that what it has read is still there. */
/** A file by its place in the project. Of one elsewhere, such as a picture that the agent has made for itself, the name
 *  is enough. */
function called(root: string, path: string) {
  const own = relative(root, path)
  return own.startsWith('..') || isAbsolute(own) ? basename(path) : own
}

export class Claude implements Agent {
  private readonly setup: Setup
  private readonly place: Place
  private child?: ChildProcess
  private session?: string
  private waiting?: { done(a: Answer): void; fail(e: Error): void; doing(what: string): void }

  constructor(setup: Setup, place: Place) {
    this.setup = setup
    this.place = place
  }

  private start(): ChildProcess {
    const { root, work, instructions } = this.place
    const { model, effort, programs } = this.setup
    const guides = programs.flatMap(p => (p.guide ? [`Read(/${p.guide})`] : []))
    const runs = programs.map(p => `Bash(${p.run}:*)`)
    const args = ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json']
    args.push('--system-prompt', instructions, '--json-schema', JSON.stringify(ANSWER))
    // Nothing that lies in a game's folder decides what the agent may do or which servers it talks to.
    args.push('--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands')
    args.push(
      '--tools',
      ['Read', 'Edit', 'Write', 'Glob', 'Grep', ...(runs.length ? ['Bash'] : [])].join(','),
    )
    args.push('--permission-mode', 'acceptEdits')
    // Files that decide what runs on this computer when the game is served or built.
    args.push(
      '--disallowedTools',
      'Edit(**/package.json)',
      'Edit(**/*.config.*)',
      'Edit(**/node_modules/**)',
      'Edit(**/.*)',
      'Edit(**/.*/**)',
    )
    if (runs.length) args.push('--allowedTools', ...runs, ...guides, '--add-dir', work)
    if (model) args.push('--model', model)
    if (effort) args.push('--effort', effort)
    if (this.session) args.push('--resume', this.session)
    const child = start('claude', args, root)
    const why = read(child, m => child === this.child && this.hear(m))
    const over = (text: string) => {
      if (this.child !== child) return
      this.child = undefined
      this.waiting?.fail(Error(text))
      this.waiting = undefined
    }
    child.on('error', () =>
      over('The "claude" command was not found. Install Claude Code and sign in, then try again.'),
    )
    child.on('close', () => over(why() || 'The agent ended without an answer.'))
    return child
  }

  private hear(m: Line) {
    if (m.session_id) this.session = m.session_id
    if (m.type === 'assistant')
      for (const c of m.message?.content ?? [])
        if (c.type === 'tool_use') this.waiting?.doing(this.name(c.name, c.input))
    if (m.type !== 'result' || !this.waiting) return
    const { done, fail } = this.waiting
    this.waiting = undefined
    if (m.is_error || m.structured_output === undefined) {
      fail(Error(String(m.result ?? m.errors?.[0] ?? m.subtype ?? 'The agent gave no answer.').slice(0, 400)))
      return
    }
    try {
      done(answerOf(m.structured_output))
    } catch (e) {
      fail(e as Error)
    }
  }

  private name(tool: string, input: Record<string, string> = {}): string {
    const file = input.file_path && called(this.place.root, input.file_path)
    if (tool === 'Read') return `Reading ${file}`
    if (tool === 'Edit' || tool === 'Write') return `Changing ${file}`
    if (tool === 'Bash') return `Running ${String(input.command ?? '').slice(0, 80)}`
    if (tool === 'StructuredOutput') return 'Finishing'
    return `Looking for ${String(input.pattern ?? 'files').slice(0, 60)}`
  }

  turn({ text, pictures }: Turn, doing: (what: string) => void): Promise<Answer> {
    this.child ??= this.start()
    const content = [
      ...pictures.map(data => ({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data },
      })),
      { type: 'text', text },
    ]
    return new Promise((done, fail) => {
      this.waiting = { done, fail, doing }
      this.child!.stdin!.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`)
    })
  }

  async stop() {
    const { child, waiting } = this
    this.child = this.waiting = undefined
    await end(child)
    waiting?.fail(new Stopped())
  }
}

/** Codex, `codex exec`. Each turn is a run of its own that takes up the same thread. */
export class Codex implements Agent {
  private readonly setup: Setup
  private readonly place: Place
  private child?: ChildProcess
  private thread?: string
  private stopped = false
  private turns = 0

  constructor(setup: Setup, place: Place) {
    this.setup = setup
    this.place = place
  }

  async turn({ text, pictures }: Turn, doing: (what: string) => void): Promise<Answer> {
    const { root, work, instructions } = this.place
    const { model, effort } = this.setup
    mkdirSync(work, { recursive: true })
    const schema = join(work, 'answer.json')
    writeFileSync(schema, JSON.stringify(ANSWER))
    const files = pictures.map((data, i) => {
      const file = join(work, `picture-${++this.turns}-${i}.jpg`)
      writeFileSync(file, Buffer.from(data, 'base64'))
      return file
    })
    // The command takes whatever follows a picture for another one, up to the next option.
    const args = [
      'exec',
      ...files.flatMap(f => ['-i', f]),
      '--json',
      '--ignore-user-config',
      '--skip-git-repo-check',
    ]
    args.push('--output-schema', schema)
    args.push('--sandbox', 'workspace-write', '-C', root, '--add-dir', work)
    if (model) args.push('-m', model)
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`)
    if (this.thread) args.push('resume', this.thread)
    args.push('-')
    this.stopped = false
    const child = start('codex', args, root)
    this.child = child
    let last: string | undefined
    let fault: string | undefined
    const why = read(child, m => {
      if (m.type === 'thread.started') this.thread = m.thread_id
      if (m.type === 'turn.failed') fault = m.error?.message
      const { item } = m
      if (item?.type === 'agent_message') last = item.text
      if (item?.type === 'command_execution') doing(`Running ${String(item.command).slice(0, 80)}`)
      if (item?.type === 'file_change')
        doing(`Changing ${item.changes?.map((c: { path: string }) => called(root, c.path)).join(', ')}`)
    })
    child.stdin!.end(this.thread ? text : `${instructions}\n\n${text}`)
    await new Promise<void>((done, fail) => {
      child.on('error', () =>
        fail(Error('The "codex" command was not found. Install Codex and sign in, then try again.')),
      )
      child.on('close', () => done())
    })
    if (this.stopped) throw new Stopped()
    if (fault) throw Error(fault)
    if (last === undefined) throw Error(why() || 'The agent ended without an answer.')
    return answerOf(last)
  }

  async stop() {
    this.stopped = true
    await end(this.child)
  }
}
