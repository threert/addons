#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { edit } from './host/edit.ts'
import { SETUP, readSetup, usual } from './host/setup.ts'

const HELP = `threert-editor [game]     play a three.js game and change it by talking to an agent

  game             its folder, or its page. This folder if there is none. It is served by its own
                   "npm run dev" if it has that, and as plain files if not.
  --command <name> another command of its package.json than "dev"
  --agent <name>   claude or codex: the command that you have signed in to
  --model <name>   the model that it should use. Without it, the one that you have chosen for that command.
  --port <number>  where the editor opens. The game gets the next one. Without it, each game has its own.
  --no-open        do not open the browser

Programs that the agent may run, such as one that makes models, are set up once in
${SETUP}`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    command: { type: 'string' },
    agent: { type: 'string' },
    model: { type: 'string' },
    port: { type: 'string' },
    'no-open': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})

let running: Awaited<ReturnType<typeof edit>> | undefined
let ending = false
/** The second time, or while the game is still being started, at once. */
const end = () => {
  if (ending || !running) process.exit(1)
  ending = true
  void running.close().finally(() => process.exit(0))
}

if (values.help) console.log(HELP)
else
  try {
    const target = positionals[0] ?? '.'
    if (!existsSync(target)) throw Error(`There is no ${resolve(target)}.`)
    const setup = readSetup(/\.html?$/i.test(target) ? dirname(resolve(target)) : target)
    const { agent = setup.agent } = values
    if (agent !== 'claude' && agent !== 'codex') throw Error('--agent is claude or codex.')
    // A model that is set up for the one is none of the other's.
    const set = agent === setup.agent ? setup : undefined
    const own = usual(agent)
    const model = values.model ?? set?.model ?? own.model
    const port = values.port === undefined ? undefined : Number(values.port)
    if (port !== undefined && !(port > 0 && port < 65535)) throw Error('--port is a number below 65535.')
    const log = (line: string) => console.log(`  ${line.trimEnd()}`)
    // The last one comes when the terminal is closed.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, end)
    running = await edit({
      target,
      command: values.command,
      log,
      port,
      setup: { ...setup, agent, model, effort: set?.effort ?? own.effort },
    })
    console.log(
      `\n  The editor is at ${running.url}\n  Open that address in Chrome or Edge if another browser comes up.\n  Pause the game with the \` key or the button. Ctrl+C ends the editor.\n`,
    )
    if (!values['no-open']) open(running.url)
  } catch (e) {
    console.error((e as Error).message)
    process.exitCode = 1
  }

function open(url: string) {
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['open']
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '']
        : ['xdg-open']
  spawn(command!, [...args, url], { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref()
}
