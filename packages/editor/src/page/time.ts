// The game's time. Its frames, timers and clocks run through here, so that they can stand still, go on as if nothing
// had happened, and run again from a tape.
import type { Heard, Step } from '../messages.ts'

/** What the browser itself offers, kept before the game's first script runs. */
export interface Browser {
  now(): number
  /** Milliseconds since 1970 when `now()` was 0. */
  epoch: number
  frame(f: (at: number) => void): unknown
  after(f: () => void, ms: number): number
  cancel(id: number): void
  /** Tells the page about an error the way an error in a callback does. */
  report(e: unknown): void
}

interface Timer {
  at: number
  wait: number
  /** When it was set or rang last, by the browser's clock. */
  since: number
  every: boolean
  run(): void
}

/** Tenths of a millisecond are what browsers give, and they take little room on a tape. */
const tidy = (ms: number) => Math.round(ms * 10) / 10
/** So many looks at the clock are kept for one step. A loop that waits for time to pass takes far more. */
const MOST_READS = 4096

/** In milliseconds. */
const LOOK = 0.01
/** A game that has not looked at its clock for so long waits for something else, such as a timer. */
const LONG = 250

export class Time {
  held = false
  readonly steps: Step[] = []
  epoch: number
  /** Something that runs on each of the screen's frames while the game is held. */
  whileHeld?: () => void
  /** Runs around every step, whether it is played or comes from a tape. */
  before?: () => void
  after?: () => void
  recording = true
  /** Whether a picture is being drawn. What three.js asks the clock for then is not on the tape, as a tape leaves most
   *  pictures out. */
  drawing = () => false
  /** Whether the page is still loading. */
  loading = () => false

  private readonly browser: Browser
  private readonly frames = new Map<number, FrameRequestCallback>()
  private readonly timers = new Map<number, Timer>()
  private ids = 0
  private armed?: number
  private away = 0
  private latest = 0
  private lastFrame = 0
  /** What the game does now, or did last: what it goes on with by itself belongs to that. */
  private step?: Step
  private given?: { step: Step; next: number }

  constructor(browser: Browser) {
    this.browser = browser
    this.epoch = Math.round(browser.epoch)
    this.open([3, 0, []])
    browser.frame(this.tick)
  }

  /** What the game's clock would say, without a trace of the question. */
  get clock() {
    return this.given || this.held ? this.latest : Math.max(this.latest, tidy(this.browser.now() - this.away))
  }

  /** The game asks for the time. */
  now(): number {
    if (this.drawing()) return (this.latest = this.clock)
    if (this.given) {
      const { step, next } = this.given
      this.given.next++
      // A game that looks more often than it did sees time go on, so that no loop waits forever. It never goes back.
      this.latest = next < step[2].length ? Math.max(this.latest, step[2][next]!) : this.latest + LOOK
      return this.latest
    }
    this.latest = this.clock
    if (this.step && this.step[2].length < MOST_READS) this.step[2].push(this.latest)
    return this.latest
  }

  /** Whether the game is held and does nothing. */
  get idle() {
    return this.held && !this.step && !this.given
  }

  /** Whether what the game does now belongs to a frame. */
  get framing() {
    return (this.given?.step ?? this.step)?.[0] === 0
  }

  /** What the clock showed when it was looked at last. */
  get last() {
    return this.latest
  }

  /** Time stands still from here on, at the game's last look at it. Call it between two steps. */
  hold() {
    if (this.held) return
    const now = tidy(this.browser.now() - this.away)
    if (!this.given && now - this.latest > LONG) this.latest = now
    this.step = undefined
    this.held = true
    this.disarm()
  }

  go() {
    if (!this.held) return
    this.away = this.browser.now() - this.latest
    this.held = false
    this.arm()
  }

  // ---- What the game calls ----

  requestFrame = (f: FrameRequestCallback): number => {
    this.frames.set(++this.ids, f)
    return this.ids
  }
  cancelFrame = (id: number) => void this.frames.delete(id)

  setTimer =
    (every: boolean) =>
    (f: unknown, ms?: unknown, ...args: unknown[]): number => {
      // As browsers count it.
      const wait = Math.max(every ? 1 : 0, Number(ms) | 0)
      const run = () => {
        if (typeof f === 'function') f.apply(globalThis, args)
        // biome-ignore lint/security/noGlobalEval: this is what a browser does with a timer that is a text.
        else globalThis.eval(String(f))
      }
      this.timers.set(++this.ids, { at: this.now() + wait, wait, since: this.browser.now(), every, run })
      this.arm()
      return this.ids
    }
  clearTimer = (id: unknown) => void this.timers.delete(Number(id))

  // ---- Steps ----

  private tick = (at: number) => {
    this.browser.frame(this.tick)
    if (this.given) return
    if (this.held) return this.whileHeld?.()
    if (!this.frames.size) return
    this.lastFrame = Math.max(this.lastFrame, tidy(at - this.away))
    const { step } = this
    this.open([0, this.lastFrame, []])
    this.runFrames(this.lastFrame)
    this.close(step)
  }

  /** The scripts of a page that is still loading are part of its start, whatever comes between them. */
  private resume(before: Step | undefined) {
    if (before?.[0] === 3 && this.loading()) this.step = before
  }
  private close(before: Step | undefined) {
    this.resume(before)
    this.after?.()
  }

  private open(step: Step) {
    this.before?.()
    this.step = step
    // Many a game only goes by what it is told here, and never looks at a clock.
    this.latest = Math.max(this.latest, step[1])
    if (this.recording) this.steps.push(step)
  }

  private runFrames(at: number) {
    // One callback can cancel another one of the same frame. Those that they ask for belong to the next.
    for (const [id, f] of [...this.frames]) if (this.frames.delete(id)) this.safely(() => f(at))
  }

  private safely(f: () => void) {
    try {
      f()
    } catch (e) {
      this.browser.report(e)
    }
  }

  /** An event is about to reach the game. Returns the time that it happened at. */
  heard(event: Heard): number {
    if (this.held) return this.latest
    const at = tidy(this.browser.now() - this.away)
    const { step } = this
    this.open([2, at, [], event])
    this.resume(step)
    return at
  }

  /** The timer that is due first, of those that were set for `wait` if that is given. */
  private first(wait?: number): [number, Timer] | undefined {
    let found: [number, Timer] | undefined
    for (const t of this.timers)
      if ((wait === undefined || t[1].wait === wait) && (!found || t[1].at < found[1].at)) found = t
    return found
  }

  private disarm() {
    if (this.armed !== undefined) this.browser.cancel(this.armed)
    this.armed = undefined
  }

  private arm() {
    if (this.held || this.given) return
    this.disarm()
    const next = this.first()
    if (!next) return
    this.armed = this.browser.after(
      () => {
        this.armed = undefined
        const at = tidy(this.browser.now() - this.away)
        const due = this.first()
        // Browsers may ring a little early. Each one is a task of its own, as in a browser.
        if (!this.held && !this.given && due && this.rings(at)) {
          const { step } = this
          this.open([1, at, [], due[1].wait, due[1].at])
          this.ring(due, at)
          this.close(step)
        }
        this.arm()
      },
      Math.max(0, next[1].at - tidy(this.browser.now() - this.away)),
    )
  }

  private ring([id, timer]: [number, Timer], at: number) {
    if (!timer.every) this.timers.delete(id)
    // Rings that nobody had time for are left out.
    else timer.at += timer.wait * Math.max(1, Math.ceil((at - timer.at) / timer.wait))
    timer.since = this.browser.now()
    this.safely(timer.run)
  }

  // ---- From a tape ----

  /** Whether the game waits for a frame. */
  get waiting() {
    return this.frames.size > 0
  }

  /** Whether a timer rings by then, one that was set for `wait` if that is given. */
  rings(at = Infinity, wait?: number) {
    const next = this.first(wait)
    return !!next && next[1].at <= at + 0.5
  }

  /** How many looks at the clock are still to come in this step of the tape. */
  get left() {
    return this.given ? this.given.step[2].length - this.given.next : 0
  }

  get returning() {
    return !!this.given
  }

  /** A tape follows. This is its first step, the game's start, which comes by itself. */
  begin(start: Step) {
    this.disarm()
    this.steps[0] = start
    this.given = { step: start, next: 0 }
  }

  /** Does one step of a tape again. `hear`: how an event reaches the game. */
  repeat(step: Step, hear: (event: Heard, at: number) => void) {
    this.before?.()
    this.given = { step, next: 0 }
    this.latest = Math.max(this.latest, step[1])
    if (this.recording) this.steps.push(step)
    if (step[0] === 0) this.runFrames((this.lastFrame = step[1]))
    else if (step[0] === 2) hear(step[3], step[1])
    else if (step[0] === 1 && this.rings(step[1], step[3])) this.ring(this.first(step[3])!, step[1])
    this.after?.()
  }

  /** Runs a timer that is due by then and that the tape does not have, as the edited game has brought it along. `soon`:
   *  whether the tape has one that was set for so long when this one is due. `ahead`: how much later one may be due that was set
   *  then. Returns whether there was one. */
  stray(by: number, soon: (wait: number, due: number) => boolean, ahead = (_since: number) => 0.5): boolean {
    const due = [...this.timers].filter(([, t]) => t.at <= by + ahead(t.since) && !soon(t.wait, t.at))
    const [next] = due.sort((a, b) => a[1].at - b[1].at)
    if (!next) return false
    // One that comes before its time goes on from here.
    next[1].at = Math.min(next[1].at, by)
    this.extra(next, by)
    return true
  }

  private extra(next: [number, Timer], by: number) {
    const at = Math.max(this.latest, Math.min(by, next[1].at))
    const { given } = this
    this.before?.()
    this.given = { step: [1, at, [], next[1].wait, next[1].at], next: 0 }
    this.latest = at
    if (this.recording) this.steps.push(this.given.step)
    this.ring(next, at)
    this.after?.()
    // The step before it may not be over yet.
    this.given = given
  }

  /** The tape is over. The game is held where it ended. `at`: what its clock showed then. */
  end(at = this.latest) {
    this.latest = Math.max(this.latest, at)
    this.given = undefined
    this.step = undefined
    this.held = true
  }
}

/** Random numbers that come in the same order again: sfc32 by Chris Doty-Humphrey, from PractRand (public domain). */
export function randomFrom(seed: number): () => number {
  let a = seed | 0
  let b = 0x9e3779b9 | 0
  let c = 0x243f6a88 | 0
  let d = 1
  const next = () => {
    const t = (((a + b) | 0) + d) | 0
    d = (d + 1) | 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) | 0
    c = ((c << 21) | (c >>> 11)) + t
    c |= 0
    return t >>> 0
  }
  for (let i = 0; i < 12; i++) next()
  // As many bits as Math.random gives.
  return () => ((next() >>> 5) * 67108864 + (next() >>> 6)) / 9007199254740992
}

/** A Date that goes by the game's clock. */
export function dateOf(Real: DateConstructor, now: () => number): DateConstructor {
  return new Proxy(Real, {
    construct: (_, args, target) =>
      Reflect.construct(Real, args.length ? args : [now()], target === undefined ? Real : target),
    apply: () => new Real(now()).toString(),
    get: (_, key) => (key === 'now' ? () => Math.floor(now()) : Reflect.get(Real, key)),
  })
}
