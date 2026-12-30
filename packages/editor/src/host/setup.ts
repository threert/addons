// What the creator has set up on this computer, once and for every game. It never comes from a game's folder: whoever
// wrote the game must not choose what runs here.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'

/** A program that the agent may run, such as one that makes and changes models. */
export interface Program {
  /** Its file, with the whole path, or a name that the shell finds. */
  run: string
  /** What it is good for, in a sentence. */
  use: string
  /** A file that says how to use it. */
  guide?: string
}
export interface Setup {
  agent: 'claude' | 'codex'
  model?: string
  effort?: string
  programs: Program[]
}

export const SETUP = join(homedir(), '.config', 'threert-editor.json')

/** The model that the creator has chosen for their own work with that command, and how hard it thinks. The editor starts
 *  the command without their settings, as those can also hold hooks, permissions and servers. Then it would take a
 *  model that they have not chosen. */
export function usual(agent: Setup['agent']): Pick<Setup, 'model' | 'effort'> {
  const { CLAUDE_CONFIG_DIR, CODEX_HOME, ANTHROPIC_MODEL } = process.env
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const settings = (...path: [string, string]) => {
    try {
      return readFileSync(join(...path), 'utf8')
    } catch {
      return ''
    }
  }
  if (agent === 'claude') {
    let own: Record<string, unknown> = {}
    try {
      own = JSON.parse(settings(CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json')) ?? {}
    } catch {
      // There are none.
    }
    return { model: ANTHROPIC_MODEL || text(own.model), effort: text(own.effortLevel) }
  }
  // What stands before its first table counts for every project.
  const [top = ''] = settings(CODEX_HOME || join(homedir(), '.codex'), 'config.toml').split(/^\s*\[/m)
  const value = (key: string) => top.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)`, 'm'))?.[1]
  return { model: value('model'), effort: value('model_reasoning_effort') }
}

/** `project`: the game's folder. */
export function readSetup(project: string, file = process.env.THREERT_EDITOR_SETUP ?? SETUP): Setup {
  const out: Setup = { agent: 'claude', programs: [] }
  if (!existsSync(file)) return out
  const inside = (path: string) =>
    existsSync(path) && `${realpathSync(path)}${sep}`.startsWith(`${realpathSync(project)}${sep}`)
  if (inside(file)) throw Error(`${file} lies in the game's folder. Keep it in ${SETUP}.`)
  let read: Partial<Setup>
  try {
    read = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw Error(`${file} is not JSON: ${(e as Error).message}`)
  }
  const { agent = 'claude', model, effort, programs = [], ...others } = read
  const [extra] = Object.keys(others)
  if (extra) throw Error(`${file} has "${extra}". It can have agent, model, effort and programs.`)
  if (agent !== 'claude' && agent !== 'codex') throw Error(`${file}: agent is "claude" or "codex".`)
  if (!Array.isArray(programs)) throw Error(`${file}: programs is a list.`)
  for (const p of programs) {
    if (typeof p?.run !== 'string' || typeof p.use !== 'string')
      throw Error(`${file}: a program needs "run" and "use".`)
    if (!/^([A-Za-z]:)?[\w./+@-]+$/.test(p.run))
      throw Error(
        p.run.includes('\\')
          ? `${file}: a shell reads "\\" as its own. Write ${p.run.replaceAll('\\', '/')}.`
          : `${file}: "${p.run}" has characters that a shell would read as its own, such as a space. Make a link to it with a plain name.`,
      )
    if (/[\\/]/.test(p.run) && !isAbsolute(p.run))
      throw Error(`${file}: "${p.run}" needs its whole path, or its name alone.`)
    if (isAbsolute(p.run) && !existsSync(p.run)) throw Error(`${file}: there is no ${p.run}.`)
    // The agent stands in the game's folder.
    if (p.guide && !isAbsolute(p.guide)) throw Error(`${file}: "${p.guide}" needs its whole path.`)
    if (p.guide && !existsSync(p.guide)) throw Error(`${file}: there is no ${p.guide}.`)
    for (const path of [p.run, p.guide])
      if (path && inside(path)) throw Error(`${file}: ${path} lies in the game's folder.`)
  }
  return { agent, model, effort, programs }
}
