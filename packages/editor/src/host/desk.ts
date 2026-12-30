// Carries a wish from the creator's words to a game that has it: the agent works, the change is checked, the game is
// loaded again and looked at, and what went wrong goes back to the agent. However many rounds that takes, it is one wish.
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type Action,
  type Part,
  type Start,
  type Spot,
  type State,
  type Tape,
  type Tried,
  type Wish,
  current,
  goesOn,
} from '../messages.ts'
import { type Agent, Stopped } from './agent.ts'
import type { Answer } from './brief.ts'
import { AGAIN, look, mark, past, told } from './brief.ts'
import { added, types, unreadable } from './check.ts'
import { Conflict, History, type Moved, save } from './history.ts'

/** So often the agent gets its own mistakes back, or another look at what it has made. */
const MENDS = 5
/** So long after its last sign of life, in milliseconds, what changes can still be the agent's work. */
const LATE = 60_000
/** So many things that go wrong are told at once. */
const TOLD = 12
/** So many pages get a tape before the game is back. */
const PAGES = 3

export interface DeskOptions {
  root: string
  /** Where the editor keeps what it has to remember about this game. */
  home: string
  work: string
  game: string
  name: string
  agentName: string
  models: boolean
  agent: Agent
  /** Where a line of a served script is in the project. */
  source(address: string): Promise<string | undefined>
  /** Something has changed that the editor's page shows. */
  changed(state: State): void
}

type Loaded = Extract<Action, { do: 'loaded' }>
/** What an undo has not touched. */
const stays = ({ left }: Moved) =>
  left.length
    ? `${left.join(', ')} changed after this and stays as it is, as the project makes it by itself.`
    : undefined
const wordsOf = ({ said }: Wish) => said.findLast(s => s.by === 'creator')?.text ?? ''
/** An error is the same one wherever the server is and in whatever line it comes up. */
const plain = (error: string) =>
  error.replace(/https?:\/\/[^/\s]+|[\da-f]{8}-[\da-f-]{27}|\?[\w.=&%-]*|:\d+|\(\d+,\d+\)/g, '')
const isPicture = (data: string | undefined): data is string =>
  /^data:image\/jpeg;base64,[\w+/=]+$/.test(data ?? '')

export class Desk {
  readonly state: State
  private readonly options: DeskOptions
  private readonly history: History
  private news: string[] = []
  /** The wishes that the agent has heard of itself. Of those from before the editor was started it knows nothing. */
  private readonly heard = new Set<number>()
  private readonly known = new Set<string>()
  /** Those that a change has mended. When it is taken back, they are there again. */
  private readonly mended = new Set<string>()
  /** A change has been taken back, and there is no newer one. */
  private back = false
  /** What the game of the load before this one has said went wrong, and what this one says. */
  private errors: [before: Set<string>, now: Set<string>] = [new Set(), new Set()]
  /** The project's type errors before the next wish, or before this one. Nothing if a wish had left some already. */
  private typesBefore?: Promise<string[] | undefined>
  /** The same, for the next time that the editor is started. */
  private typesKept?: string[]
  private checking: Promise<unknown> = Promise.resolve()
  private halt = new AbortController()
  private loaded?: (l?: Loaded) => void
  private going?: Promise<void>
  /** Played when the game is loaded next. */
  private tape?: Tape
  private pages = 0
  /** What the agent wants to see after that. */
  private play?: Part[]
  private views: Spot[] = []
  /** What the creator has pointed at for this wish last. */
  private spots: Spot[] = []
  /** Files have changed that the running game does not have yet. */
  private untried = false
  /** The running game has something of the last wish in it. */
  private tried = false
  /** What the creator saw when they said it, or before the changed game was loaded. */
  private before?: string
  /** The running game has nothing yet of what came of their last words. */
  private fresh = true
  /** They have moved on in one that has. */
  private moved = false
  /** What went wrong in the game after it was up. */
  private readonly late: string[] = []

  constructor(options: DeskOptions) {
    const { root, home, game, name, agentName, models } = options
    this.options = options
    mkdirSync(home, { recursive: true })
    const file = join(home, 'wishes.json')
    const wishes: Wish[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
    this.state = { project: name, game, agent: agentName, load: 0, wishes, models }
    const notes = join(home, 'known.json')
    const { known = [], types } = existsSync(notes) ? JSON.parse(readFileSync(notes, 'utf8')) : {}
    for (const e of known) this.known.add(e)
    this.typesKept = types
    const broken = current(this.state)
    // Only while the agent works, what changes is its work.
    const working = wishes.find(w => w.unkept) ?? (broken?.stage === 'working' ? broken : undefined)
    this.history = new History(root, home, !!working)
    if (working)
      try {
        // Whoever has worked here since the editor ended was not the agent.
        this.keep(working, working.unkept ?? statSync(file).mtimeMs + LATE)
        this.show()
      } catch (e) {
        console.error(`What the agent has changed could not be written down: ${(e as Error).message}`)
      }
    // A question can wait.
    if (broken && broken.stage !== 'asking') {
      broken.stage = 'failed'
      broken.doing = undefined
      broken.said.push({ by: 'agent', text: 'The editor ended in the middle of this.' })
      this.show()
    }
    // With a change in it that is still open, the game no longer shows what was wrong before.
    if (!current(this.state)?.changes.length && !this.leftBroken) {
      this.known.clear()
      this.typesBefore = this.types()
    } else this.typesBefore = Promise.resolve(types)
  }

  /** One after the other. */
  private types(): Promise<string[] | undefined> {
    const { signal } = this.halt
    const { root, work } = this.options
    const mine = this.checking.then(() => types(root, join(work, 'types.json'), signal))
    this.checking = mine
    return mine
  }

  private get stopping() {
    return this.halt.signal.aborted
  }

  /** `keep`: whether it is worth to be remembered. Of what the agent does right now, only the time is. */
  private show(keep = true) {
    this.options.changed(this.state)
    const file = join(this.options.home, 'wishes.json')
    const wishes = this.state.wishes.map(w => ({
      ...w,
      said: w.said.map(s => ({ ...s, pictures: undefined })),
    }))
    try {
      if (keep) {
        save(file, wishes)
        save(join(this.options.home, 'known.json'), { known: [...this.known], types: this.typesKept })
      } else utimesSync(file, new Date(), new Date())
    } catch (e) {
      // A full disk. The work itself can go on.
      console.error(`What was said could not be written down: ${(e as Error).message}`)
    }
  }

  /** What is new in the project is this wish's. Returns whether anything is. */
  private keep(wish: Wish, until?: number): boolean {
    // If the disk is full, this has to be done before anything else happens to the files. What others do until then is
    // theirs.
    wish.unkept = until ?? Date.now() + 1
    const { changes, more } = this.history.keep(wish.id, until)
    wish.unkept = undefined
    wish.changes = changes
    return more
  }

  /** The game has to be loaded again, as its files are others now. */
  private reload(play?: Part[], views: Spot[] = []) {
    this.untried = false
    this.late.length = 0
    this.play = play
    this.views = views
    this.errors = [this.errors[1], new Set()]
    this.state.load++
  }

  /** What the game's page is to play. Vite loads a page again on its way when a package is new to it, so it can take
   *  more than one. A game that loads itself again on every tape would do so forever. */
  forPage(): Omit<Start, 'editor'> {
    if (current(this.state)?.changes.length) this.tried = true
    const { tape, play } = this
    // It starts anew. Later, only the same minutes can be held against each other.
    if (!tape) this.errors[1] = new Set()
    const spots = [...this.spots, ...this.views]
    return this.pages++ < PAGES ? { tape, play, spots } : { store: tape?.store }
  }

  async act(action: Action): Promise<string | undefined> {
    const wish = current(this.state)
    const unkept = this.state.wishes.find(w => w.unkept)
    if (unkept && !wish && ['say', 'undo', 'redo'].includes(action.do))
      try {
        this.keep(unkept, unkept.unkept)
        this.show()
      } catch (e) {
        return `What the agent has changed could not be written down: ${(e as Error).message}`
      }
    if (action.do === 'loaded') {
      if (action.load !== this.state.load) return
      this.tape = this.play = undefined
      this.views = []
      const [before, now] = this.errors
      for (const e of action.errors) now.add(plain(e))
      // The same minutes without it: it is mended. If it comes again, that is something new.
      if (action.off !== undefined)
        for (const e of before) if (!now.has(e) && this.known.delete(e)) this.mended.add(e)
      if (this.back)
        for (const e of this.strange(action.errors).map(plain)) if (this.mended.delete(e)) this.known.add(e)
      if (this.loaded) {
        this.loaded(action)
        this.loaded = undefined
      }
      // The game as it was before the wish. It may fetch a file only now that the agent has changed already.
      else if (!this.tried && (wish ? !wish.changes.length && this.history.still : !this.leftBroken))
        for (const e of action.errors) this.known.add(plain(e))
      // Some things only go wrong when the creator plays on. They may say something about it next.
      else if (!wish || wish.stage === 'asking') this.hear(this.strange(action.errors))
      // While the agent looks at the result.
      else {
        const known = [...(wish.open ?? []), ...this.late].map(plain)
        this.late.push(...this.strange(action.errors, wish.id).filter(e => !known.includes(plain(e))))
        this.late.splice(TOLD)
      }
      // What comes up from now on may be an earlier wish's.
      this.tried ||= !wish && this.changed
    } else if (action.do === 'tape') {
      this.tape = action.tape
      this.pages = 0
      // The creator may have played on since they said it. What they see when the game goes is what the changed one has
      // to be held against.
      if (isPicture(action.picture)) {
        this.before = action.picture
        this.moved = !this.fresh
      }
    } else if (action.do === 'stop') await this.stop()
    else if (action.do === 'say') {
      if (action.to !== undefined && action.to !== wish?.id) return 'That question is over.'
      if (wish && wish.stage !== 'asking') return 'The agent is still at work.'
      if (!action.text.trim() && !action.pins.length) return 'Say what you want.'
      this.going = this.say(action, wish ?? (action.on ? goesOn(this.state) : undefined)).catch(e =>
        this.fail(e as Error),
      )
    } else {
      if (wish) return 'The agent is still at work.'
      return this.step(action.do, action.id)
    }
  }

  /** The agent is told with whatever it hears next. */
  private hear(errors: string[]) {
    const lines = errors.map(e => `The game said this as the creator played on: ${e}`)
    for (const l of lines) if (this.news.length < TOLD && !this.news.includes(l)) this.news.push(l)
  }

  /** The errors that the game did not always have. Those that an earlier wish has left belong to that one. `id`: of the
   *  wish that they came with. What was not there before that one comes first. */
  private strange(errors: string[], id = Infinity) {
    const earlier = this.state.wishes.filter(w => w.id < id && !w.undone).flatMap(w => w.open ?? [])
    const old = new Set([...this.known, ...earlier.map(plain)])
    const all = [...new Set(errors.map(e => String(e).slice(0, 600)))].filter(e => !old.has(plain(e)))
    const { old: before = [] } = this.state.wishes.find(w => w.id === id) ?? {}
    const isNew = (e: string) => !before.includes(plain(e))
    return all.sort((a, b) => Number(isNew(b)) - Number(isNew(a)))
  }
  /** Whether all that is still wrong with it was wrong before. */
  private fine({ id, open = [], old = [] }: Wish) {
    return this.strange(open, id).every(e => old.includes(plain(e)))
  }
  /** What a wish has left broken is not how the game always was. */
  private get leftBroken() {
    const there = this.state.wishes.filter(w => !w.undone && w.changes.length > 0)
    return there.some(w => !this.fine(w)) || there.at(-1)?.stage === 'failed'
  }

  private get changed() {
    return this.state.wishes.some(w => !w.undone && w.changes.length > 0)
  }

  private step(way: 'undo' | 'redo', id: number): string | undefined {
    const wish = this.state.wishes.find(w => w.id === id)
    if (!wish || !(wish.changes.length || wish.finished) || wish.undone === (way === 'undo')) return
    // Of a wish that was finished, went on and came to nothing, only what came last.
    const half = way === 'undo' ? wish.finished?.at(-1) : undefined
    const later = this.state.wishes.filter(w => w.id > id && !w.undone).map(w => w.id)
    this.others()
    let went: Moved
    try {
      went = half ? this.restore(wish, later) : this.history[way](id, later)
    } catch (e) {
      if (!(e instanceof Conflict)) {
        // A full disk, or a locked file. If half of it can't be taken back now, it can be later.
        try {
          if (way === 'redo') this.history.undo(id, later)
        } catch {
          wish.undone = false
        }
        this.reload()
        this.show()
        throw e
      }
      const paths = e.paths.join(', ')
      return way === 'undo'
        ? `Not possible any more: ${paths} changed after this. Undo what came later first, or ask for it to be taken out.`
        : `Not possible now: ${paths} changed meanwhile. Undo or bring back what else has changed there first.`
    }
    const left = stays(went)
    if (left && !went.moved) {
      this.show()
      return left
    }
    this.back = way === 'undo'
    const what = half ? half.words : wish.said[0]!.text
    if (!half) wish.undone = way === 'undo'
    this.news.push(
      `The creator has ${way === 'undo' ? 'taken back' : 'brought back'} what you had changed for this: "${what}"`,
    )
    this.reload()
    // What another wish has built on this can be broken now.
    this.tried = this.changed
    // What a wish has left broken stays its own.
    if (!this.leftBroken) this.typesBefore = this.types()
    this.show()
    return left
  }

  private async stop() {
    const wish = current(this.state)
    if (!wish) return
    if (wish.stage === 'asking') return this.leave(wish)
    this.halt.abort()
    await this.options.agent.stop()
    this.loaded?.()
    this.loaded = undefined
    await this.going
  }

  /** The wish is again what it was when the agent had finished it the last time. */
  private restore(wish: Wish, later?: number[]): Moved {
    const { changes, ...went } = this.history.back(wish.id, later)
    const [last, ...rest] = wish.finished!.toReversed()
    const finished = rest.length ? rest.toReversed() : undefined
    Object.assign(wish, { changes, stage: 'done', open: last!.open, finished })
    return went
  }
  /** A round that has changed nothing is none that one can step back over. The wish is as finished as it was before. */
  private skip(wish: Wish): boolean {
    if (!wish.finished || wish.unkept || this.history.since(wish.id)) return false
    const { open } = wish
    this.restore(wish)
    wish.open = open
    return true
  }

  /** What there is of a stopped change is taken back. It can still be brought back. If the wish was finished before, it
   *  is again what it was then. */
  private leave(wish: Wish) {
    wish.stage = 'stopped'
    wish.doing = undefined
    this.halt = new AbortController()
    let news = `The creator has dropped this: "${wordsOf(wish)}". Do nothing more for it.`
    let went: Moved = { moved: 0, left: [] }
    try {
      this.others()
      let text = ''
      if (wish.finished) {
        went = this.restore(wish)
        text = 'Stopped. It is as it was before you went on with it. '
      } else if (wish.changes.length) {
        went = this.history.undo(wish.id)
        wish.undone = went.moved > 0 || !went.left.length
        wish.open = undefined
        this.tried = this.changed
      }
      text += stays(went) ?? ''
      if (text) wish.said.push({ by: 'agent', text: text.trim() })
      if (went.moved) {
        this.back = true
        news += ' What you had changed for it is taken back.'
      }
    } catch (e) {
      const nothing = e instanceof Conflict
      const why = nothing
        ? `${e.paths.join(', ')} changed meanwhile, so nothing was taken back.`
        : `Not all of it could be taken back: ${(e as Error).message}`
      wish.open = [why]
      // They can still go on with one that was finished before.
      if (wish.finished) wish.stage = 'failed'
      this.untried ||= !nothing
      news += ' What you had changed is still there.'
    }
    // It may be played on for the agent just now.
    if (went.moved || this.untried || this.play) this.reload()
    this.news.push(news)
    if (this.fine(wish)) this.typesBefore = this.types()
    this.show()
  }

  /** Something broke off. What there is of the change stays, as the creator may want to go on with it. */
  private fail(e: Error) {
    const wish = this.state.wishes.at(-1)!
    wish.stage = 'failed'
    wish.doing = undefined
    wish.said.push({ by: 'agent', text: e.message })
    if (!this.skip(wish) && (wish.changes.length || this.untried)) this.reload()
    this.show()
  }

  /** `known`: the wish that this belongs to. Without one, it is a new one. */
  private async say(action: Extract<Action, { do: 'say' }>, known: Wish | undefined) {
    const { state } = this
    const { text, pins, pictures: all, pack } = action
    const pictures = all.filter(isPicture)
    this.before = isPicture(pack?.picture) ? pack.picture : undefined
    const said = { by: 'creator' as const, text, pictures: pictures.slice(0, 4) }
    const spots = pins.flatMap(({ n, point, element }) => (point && !element ? { n, point } : []))
    this.spots = [...(known ? this.spots : []), ...spots].slice(-4)
    const asked = known?.stage === 'asking'
    const over = known?.stage === 'done'
    const finished = over && this.fine(known)
    const left = !known && this.leftBroken
    const heard = !!known && this.heard.has(known.id)
    if (this.stopping) this.halt = new AbortController()
    this.fresh = true
    this.moved = this.back = false
    if (!asked) this.tried = !!known || this.changed
    // What broke off has to work in the game before it counts as finished, even if the agent has no more to do for it.
    if (!known) this.untried = false
    else if (asked ? !heard : !over) this.untried = known.changes.length > 0
    const earlier = known && !heard ? [past(known)] : []
    if (known && !this.fine(known)) earlier.push(`This is still wrong with it:\n${known.open!.join('\n')}`)
    let wish = known
    if (wish) wish.said.push(said)
    else {
      wish = {
        id: (state.wishes.at(-1)?.id ?? 0) + 1,
        said: [said],
        stage: 'working',
        changes: [],
        undone: false,
      }
      state.wishes.push(wish)
    }
    wish.stage = 'working'
    wish.doing = 'Looking at the game'
    wish.marks = Math.max(wish.marks ?? 0, ...pins.map(p => Number(p.n) || 0))
    try {
      if (over) {
        this.history.mark(wish.id)
        wish.finished = [...(wish.finished ?? []), { open: wish.open, words: text }]
      }
      this.show()
      const others = this.others()
      // What the last wish has left wrong belongs to itself, and not to a new one.
      if (left || (others && (!known || finished))) this.typesBefore = this.types()
      // From here on the files are the agent's.
      this.typesKept = await this.typesBefore
      if (this.stopping) throw new Stopped()
      await this.carry(wish, await this.message(wish, action, earlier), [
        ...(this.before ? [this.before] : []),
        ...pictures,
      ])
    } catch (e) {
      if (!(e instanceof Stopped)) throw e
      this.leave(wish)
    }
  }

  /** What the creator, or a program of theirs, has changed since the last look is no part of a wish. */
  private others(): boolean {
    const own = this.history.look()
    if (own.length) this.news.push(`The creator has changed files themselves: ${own.slice(0, 20).join(', ')}`)
    return own.length > 0
  }

  private async message(
    wish: Wish,
    { text, pins, pack }: Extract<Action, { do: 'say' }>,
    earlier: string[],
  ): Promise<string> {
    const { options } = this
    this.hear(this.late.splice(0))
    const models: string[] = []
    mkdirSync(options.work, { recursive: true })
    for (const [n, data] of Object.entries((options.models && pack?.models) || {})) {
      // The game's page has written this. A name from there must not lead anywhere else.
      if (!/^\d+$/.test(n) || !pins.some(p => String(p.n) === n)) continue
      const file = join(options.work, `wish-${wish.id}-mark-${n}.glb`)
      writeFileSync(file, Buffer.from(data, 'base64'))
      models.push(`The shape of what mark ${n} hit is here as a model: ${file}`)
    }
    const places = new Map<string, string | undefined>()
    for (const address of new Set(pins.flatMap(p => p.things.flatMap(t => t.made))))
      places.set(address, await options.source(address).catch(() => undefined))
    const lines = (made: string[]) => [...new Set(made.flatMap(a => places.get(a) ?? []))].slice(0, 4)
    const marks = pins.map(p => mark(p, lines))
    wish.said.at(-1)!.marks = marks
    this.show()
    return told(text, marks, pack?.moment, [...this.news, ...earlier], models)
  }

  private async carry(wish: Wish, message: string, pictures: string[]) {
    const { options, history } = this
    let [text, sent] = [message, pictures]
    // What the agent has not heard, as it could not be started or broke off, is told again.
    let news = this.news.length
    /** It has seen what came of its change. */
    let looked = false
    /** What an earlier round of this wish has left wrong stays its own. */
    const mine = (wish.changes.length ? (wish.open ?? []) : []).map(plain).filter(e => !wish.old?.includes(e))
    /** What the game says without any change for this wish. */
    let old: string[] = wish.old ?? []
    let say = ''
    for (let mend = 0; ; ) {
      if (this.stopping) throw new Stopped()
      let answer: Answer
      try {
        answer = await options.agent.turn(
          { text, pictures: sent.map(p => p.slice(p.indexOf(',') + 1)) },
          doing => {
            wish.doing = doing
            this.show(false)
          },
        )
      } finally {
        const more = this.keep(wish)
        this.untried ||= more
      }
      this.news.splice(0, news)
      this.heard.add(wish.id)
      if (this.stopping) throw new Stopped()
      wish.doing = undefined
      if (answer.outcome === 'ask') {
        wish.stage = 'asking'
        wish.wants = answer.wants
        wish.choices = answer.choices
        wish.said.push({ by: 'agent', text: answer.say })
        this.show()
        return
      }
      say = answer.say
      // The first look at a change is free. Each one more counts as something to mend.
      const own = this.untried
      const first = own && !looked
      const left = first || mend < MENDS
      const { play, views } = left ? answer : {}
      const late = this.late.splice(0)
      // Without a change it may want to see how the game is now, or try the same with better keys.
      const load = this.untried || !!play || !!views
      if (!load && !(late.length && history.since(wish.id))) {
        // They only asked something. What goes wrong meanwhile is news for the next time.
        this.hear(late)
        break
      }
      const {
        wrong,
        all = wrong,
        still,
        picture,
        near = [],
        tried,
        ...way
      } = load ? await this.attempt(wish, play, views) : { wrong: [...(wish.open ?? []), ...late] }
      if (this.stopping) throw new Stopped()
      this.others()
      // If it still goes wrong with a newer change, the game has said so again.
      if (!own || way.lost) this.hear(late.filter(e => !wrong.includes(e)))
      wish.open = wrong.length ? wrong : undefined
      // What an earlier round has changed is nothing that they do not know.
      const changed = wish.changes.length > 0 && history.since(wish.id)
      if (load && !changed) old = wish.old = all.map(plain).filter(e => !mine.includes(e))
      const bad = (changed || !load) && wrong.some(e => !old.includes(plain(e)))
      const both = picture && this.before ? [this.before, picture] : []
      // An error may go back to it once more than a look, so that its last change is none that nobody has tried.
      if (bad ? mend > MENDS : !(left && (play || views || way.lost || (first && both.length)))) break
      if (first && !bad) looked = true
      else mend++
      wish.doing = bad ? 'Mending what did not work' : 'Looking at the result'
      const before = [...(bad ? [] : wrong), ...(still ?? [])]
      text = [
        bad &&
          `Something went wrong after your change:\n${wrong.join('\n')}\nFind the cause. Mend it if this change or an earlier one of yours has brought it, and leave it if not.`,
        before.length &&
          `The game says this, and did so before you changed anything for their last words:\n${before.join('\n')}`,
        still
          ? look({
              ...way,
              ...{ tried, asked: play, changed, moved: this.moved, lost: way.off === undefined },
              ...{ pictures: both.length, near: near.map(s => s.n), last: mend >= MENDS },
            })
          : AGAIN,
      ]
        .filter(Boolean)
        .join('\n')
      sent = [...both, ...near.map(s => s.picture), ...(tried?.flatMap(t => t.picture ?? []) ?? [])]
      text = [...this.news, text].join('\n')
      news = this.news.length
      wish.stage = 'working'
      this.show()
    }
    wish.stage = 'done'
    wish.said.push({ by: 'agent', text: say })
    this.skip(wish)
    if (this.fine(wish)) {
      history.unmark(wish.id)
      wish.finished = undefined
      this.typesBefore = this.types()
    }
    this.show()
  }

  /** Loads the changed game. Returns what is wrong now and was not before, `all` of it if that is more than can be told,
   *  `still` what it goes on saying, and what it looks like. `play`: what is to be tried in it. `views`: what the agent
   *  wants to look at. */
  private async attempt(
    wish: Wish,
    play?: Part[],
    views?: Spot[],
  ): Promise<
    { wrong: string[]; all?: string[]; still?: string[]; lost?: boolean } & Partial<
      Omit<Loaded, 'do' | 'load' | 'errors'>
    >
  > {
    const { root } = this.options
    const broken = await unreadable(root, wish.changes)
    if (broken.length || this.stopping) return { wrong: broken }
    wish.stage = 'trying'
    this.reload(play, views)
    const up = new Promise<Loaded | undefined>(done => (this.loaded = done))
    this.show()
    // However long that takes. The creator may be somewhere else, and the game waits for them.
    const [loaded, before, types] = await Promise.all([up, this.typesBefore, this.types()])
    const now = types ?? []
    this.fresh = false
    const { errors = [], picture, near, off, missed, words } = loaded ?? {}
    // Without anything to hold them against, those in the files that it has changed are its own.
    const own = now.filter(e => wish.changes.some(({ path }) => e.startsWith(`${path}(`)))
    const strange = this.strange(errors, wish.id)
    const mistakes = (before ? added(before, now) : own).slice(0, 12)
    const wrong = [...new Set([...strange.slice(0, 6), ...mistakes])]
    // The game's page has written this.
    const shown = (p?: string) => (isPicture(p) ? p : undefined)
    const close = near?.filter(
      s => [...this.spots, ...(views ?? [])].some(p => p.n === s.n) && isPicture(s.picture),
    )
    const tried = loaded?.tried
      ?.slice(0, play?.length)
      .map((t): Tried => ({ ...t, picture: shown(t.picture) }))
    // Only a page that has played a tape says how much it has missed. Without a tape, nothing can be tried.
    const lost = off === undefined && (missed !== undefined || !!play)
    // What an earlier wish had left wrong and is gone now is mended. If it comes again, it is not that one's.
    if (loaded && !lost)
      for (const w of this.state.wishes)
        if (w !== wish && w.open) {
          const unknown = (e: string) => !types && / error TS\d/.test(e)
          const still = w.open.filter(e => unknown(e) || [...errors, ...now].some(n => plain(n) === plain(e)))
          w.open = still.length ? still : undefined
        }
    const seen = { picture: shown(picture), near: close, words }
    // New ones that are too many to be told are none that were there before.
    const said = new Set(errors.map(e => String(e).slice(0, 600)))
    const still = [...said].filter(e => !this.strange([e], wish.id).length)
    const all = [...strange, ...mistakes]
    return { wrong, all, still: still.slice(0, 6), ...seen, off, missed, lost, tried: play && (tried ?? []) }
  }

  /** What is not finished is taken back, as if the creator had stopped it. A question can wait. */
  async close() {
    if (current(this.state)?.stage !== 'asking') await this.stop()
    this.halt.abort()
    await this.options.agent.stop()
  }
}
