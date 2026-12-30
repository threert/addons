// Where things come from: the line of the game's code that put an object into the scene, and the file that a model was
// loaded from. three.js runs as it does without this. It is only watched.
import type { Mesh, Object3D, Scene } from 'three/webgpu'

/** The name that this script has in a stack. */
export const OWN = 'threert-editor.js'
/** So much of the start of a game may go into remembering lines, in milliseconds. */
const PATIENCE = 200
/** What a game waits for before it asks for a file takes another time on every run. If it asks more steps sooner than on
 *  the tape, an edit has brought that about. */
const EARLY = 30

/** Something that the game's loaders have asked for. */
export interface Load {
  url: string
  /** How many of them the game waits for. */
  asked: number
  /** How often the game has got it, as on the tape. */
  came: number
  /** How many of those on the tape have been asked for. */
  taken: number
  /** Those that are not loaded yet: which one on the tape each is, and before which step it was asked for now. `since`:
   *  the same by the steps of the tape. */
  ways: { due?: Due; more?: boolean; asked: number; since: number }[]
}
/** Before which steps of a tape a file had come and been asked for, and as which of all files. */
export interface Due {
  place: number
  step: number
  asked: number
}

export class Made {
  /** How many objects have been put into others. */
  count = 0
  /** Called just before the first one. */
  first?: () => void
  /** What is on its way. */
  readonly coming = new Set<Load>()
  arrived?: (url: string, asked: number) => void
  /** How many steps there are. */
  steps = () => 0
  /** When each file had come on a tape. What comes sooner now waits for its step. */
  due?: Map<string, Due[]>
  /** How often something had to wait for its step. */
  held = 0
  private step = 1
  /** In the order of the tape. */
  private readonly early: [due: Due, hand: () => void, turn: object][] = []
  private busy = false
  private handing?: Promise<void>
  /** Even if something that came before it is still on its way. */
  private all = false
  /** What comes in one go. */
  private turn?: object
  private readonly loads = new Map<string, Load>()
  /** What a loader that is being called has told its manager first. */
  private asks?: string
  /** Whether it has called another one, which waits for the step by itself. */
  private through = false
  private readonly stacks = new WeakMap<object, string>()
  private readonly files = new WeakMap<object, string>()
  private readonly patched = new WeakSet<object>()
  /** This script makes an object of three.js, to see where that asks for random numbers. */
  learning = false
  private spent = 0
  private readonly now: () => number

  constructor(now: () => number) {
    this.now = now
  }

  /** Every copy of three.js has classes of its own. */
  watch(scene: Scene) {
    let proto: Record<string, unknown> | null = Object.getPrototypeOf(scene)
    while (proto && !(Object.hasOwn(proto, 'add') && Object.hasOwn(proto, 'raycast')))
      proto = Object.getPrototypeOf(proto)
    if (!proto || this.patched.has(proto)) return
    this.patched.add(proto)
    const made = this
    // Its functions have lost their names.
    const Kind = proto.constructor as { new (): unknown; name: string }
    if (Kind.name !== 'Object3D') {
      this.learning = true
      new Kind()
      this.learning = false
    }
    const add = proto.add as (...objects: Object3D[]) => Object3D
    proto.add = function (this: Object3D, ...objects: Object3D[]) {
      // It adds each of them by itself.
      if (objects.length > 1) return add.apply(this, objects)
      if (!made.count && objects.length) made.first?.()
      made.count += objects.length
      if (made.spent < PATIENCE) made.note(objects)
      return add.apply(this, objects)
    }
  }

  private note(objects: Object3D[]) {
    const from = this.now()
    const { stackTraceLimit } = Error
    Error.stackTraceLimit = 16
    const { stack } = new Error()
    Error.stackTraceLimit = stackTraceLimit
    for (const o of objects) if (o && !this.stacks.has(o)) this.stacks.set(o, stack ?? '')
    this.spent += this.now() - from
  }

  /** The game gets what had come before that step, or else what came next. `all`: even if something that came before it
   *  is still on its way. */
  async hand(step?: number, all = step === undefined) {
    if (step === undefined && !this.early.length) return
    this.step = step ?? this.early[0]![0].step
    this.all ||= all
    if (!this.busy) this.handing = this.give()
    await this.handing
  }
  /** The tape is through. What waits comes now, and what is still on its way comes when it comes. */
  async over() {
    this.due = undefined
    await this.hand(Infinity, true)
  }
  private async give() {
    this.busy = true
    let last: object | undefined
    while (this.early.length) {
      const [due, hand, turn] = this.early[0]!
      if (due.step > this.step || (!this.all && this.behind(due))) break
      if (last && last !== turn) {
        // A game that awaits a file asks for the next one before the manager hears that the first is there.
        last = undefined
        await Promise.resolve().then(() => {})
        continue
      }
      last = turn
      this.early.shift()
      // What the game does with one file does not keep the others from it.
      try {
        hand()
      } catch (e) {
        reportError(e)
      }
    }
    this.busy = this.all = false
  }
  private when(due: Due | undefined, hand: () => void) {
    if (!due || !this.due || (due.step <= this.step && !this.behind(due))) return hand()
    this.held++
    if (!this.turn) queueMicrotask(() => (this.turn = undefined))
    const after = this.early.findIndex(([{ place }]) => place > due.place)
    this.early.splice(after < 0 ? this.early.length : after, 0, [due, hand, (this.turn ??= {})])
  }
  /** Whether something that came before it on the tape is on its way, or waits as well. */
  private behind({ place }: Due) {
    if ((this.early[0]?.[0].place ?? Infinity) < place) return true
    for (const { ways } of this.coming) if ((ways[0]?.due?.place ?? Infinity) < place) return true
    return false
  }
  private dueOf = (url: string) => this.loads.get(url)?.ways[0]?.due

  /** The loaders of three.js tell a manager when they begin with something and when the game has it. */
  private manager(m: Record<'itemStart' | 'itemEnd' | 'itemError', (url: string) => void>) {
    if (this.patched.has(m)) return
    this.patched.add(m)
    const { itemStart, itemEnd, itemError } = m
    m.itemError = url => this.when(this.dueOf(url), () => itemError.call(m, url))
    m.itemStart = url => {
      this.asks ??= url
      const l = this.loads.get(url) ?? { url, asked: 0, came: 0, taken: 0, ways: [] }
      this.loads.set(url, l)
      l.asked++
      const next = this.due?.get(url)?.[l.taken]
      const before = l.ways.at(-1)?.due
      // The tape asks for the next one only much later. This one comes when it comes.
      const early = !!next && next.asked > this.step + EARLY
      // Or the tape had not asked for it before the last one had come. An edit has brought this one along, and it comes
      // with that one.
      const more = early || (!!before && !(next && next.asked <= before.step))
      if (!more) l.taken++
      l.ways.push({ due: more ? before : next, more, asked: this.steps(), since: this.step })
      this.coming.add(l)
      itemStart.call(m, url)
    }
    m.itemEnd = url => {
      const due = this.dueOf(url)
      const l = this.loads.get(url)
      const way = l?.ways.shift()
      this.when(due, () => {
        if (l && !way?.more) l.came++
        if (l && --l.asked <= 0) this.coming.delete(l)
        this.arrived?.(url, way?.asked ?? 0)
        itemEnd.call(m, url)
      })
      // Others may have waited for this one.
      if (this.early.length) queueMicrotask(() => void this.hand(this.step))
    }
  }

  /** A loader of three.js. What it loads gets the address that it came from. */
  loader(l: Record<string, unknown>) {
    this.manager(l.manager as never)
    const load = l.load as
      | ((url: unknown, done?: (...results: unknown[]) => void, ...rest: unknown[]) => unknown)
      | undefined
    if (typeof load !== 'function') return
    const { files } = this
    const made = this
    l.load = function (url: unknown, done?: (...results: unknown[]) => void, ...rest: unknown[]) {
      const from = ((l.path as string | undefined) ?? '') + String(url)
      // The name that the manager knows it by can be another one.
      let name: string | undefined = from
      const wait = (hand: () => void) => made.when(name === undefined ? undefined : made.dueOf(name), hand)
      const noted = function (this: unknown, ...results: unknown[]) {
        const [result] = results
        const { scene, scenes } = (result ?? {}) as { scene?: Object3D; scenes?: Object3D[] }
        for (const root of Array.isArray(scenes) ? scenes : [scene ?? (result as Object3D)])
          root?.traverse?.((o: Object3D) => {
            const { geometry } = o as Mesh
            // Copies of a model share its geometry.
            if (geometry) files.set(geometry, from)
          })
        wait(() => done?.apply(this, results))
      }
      // What goes wrong has its step as well.
      const [, failed] = rest
      if (typeof failed === 'function') rest[1] = (...e: unknown[]) => wait(() => failed(...e))
      const { asks } = made
      made.asks = undefined
      made.through = false
      try {
        // A loader of the game's own may take something else there.
        return load.call(this, url, typeof done === 'function' ? noted : done, ...rest)
      } finally {
        name = made.asks ?? (made.through ? undefined : from)
        made.asks = asks
        made.through = true
      }
    }
  }

  fileOf(o: Object3D): string | undefined {
    const { geometry } = o as Mesh
    return geometry && this.files.get(geometry)
  }

  /** Lines of the game's own code, from the object upwards, as `address:line:column`. */
  linesOf(object: Object3D): string[] {
    const out: string[] = []
    for (let o: Object3D | null = object; o && out.length < 6; o = o.parent)
      for (const line of (this.stacks.get(o) ?? '').split('\n')) {
        const place = /((?:https?|file):\/\/[^\s)]+:\d+:\d+)/.exec(line)?.[1]
        if (!place || place.includes(OWN) || /node_modules|\/three(\.|@|\/)/.test(place)) continue
        if (!out.includes(place)) out.push(place)
        if (out.length >= 6) break
      }
    return out
  }
}
