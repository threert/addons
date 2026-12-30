// Plays the same minutes again on a page that was just loaded, as fast as the computer can, so that the creator sees a
// change from where they were. What a game waits for, such as files and the graphics card, takes another time on every
// run. A tape therefore also holds signs of how far the game had come, and playing waits for them. A game may still come
// out somewhere else. That is measured and said, not hidden.
import type { Step, Tape } from '../messages.ts'

export interface Player {
  /** Does one step. */
  repeat(step: Step): void
  /** Whether what the step is done to is there. */
  ready(step: Step): boolean
  /** Whether the game's scripts have run. */
  begun(): boolean
  /** How many objects the game has put into scenes, how many random numbers it has drawn, and in how many places it
   *  listens for a hand. */
  signs(): [objects: number, chances: number, ears: number]
  /** What the game's loaders have asked for and not got yet, and how often each has come. `ways`: which one on the tape
   *  the next one is, if any, and before which step it was asked for. */
  coming(): Iterable<{ url: string; came: number; ways: { due?: unknown; since: number }[] }>
  /** Hands the game the files that had come before that step, or else the next one. They come in the same order. `all`:
   *  even if one of them is missing. */
  hand(step?: number, all?: boolean): void | Promise<void>
  /** How many looks at the clock are still to come in this step. */
  left(): number
  /** Goes up whenever something has been loaded. */
  life(): number
  /** Runs a timer that is due by then and not on the tape: `soon` tells whether one that was set for so long comes there
   *  when this one is due. `ahead`: how much later one may be due that was set at that time. Returns whether there was
   *  one. */
  stray(by: number, soon: (wait: number, due: number) => boolean, ahead?: (since: number) => number): boolean
  /** Whether every picture is drawn. */
  draw(on: boolean): void
  progress(part: number): void
  /** Lets everything else on the page have its turn. */
  turn(): Promise<void>
  sleep(ms: number): Promise<void>
  frame(): Promise<void>
  now(): number
}

/** So long without a sign of life, in milliseconds, and the game will not get there any more. */
const PATIENCE = 6000
/** The same for a sign that an edited game may not give at all, and how much of that there is for a whole tape. */
const SHORT = 1200
const VAIN = 9000
/** Nothing is waited for as if it took longer than this. */
const LONGEST = 30_000
/** No wait is longer than so many times its patience, whatever else is being loaded. */
const MOST = 10
/** A file that waits for its step is handed over if the game stands still for so long without it. */
const STUCK = 500
/** A file that is not on the tape is waited for after so many steps. A small one hardly takes longer in play. */
const NEW = 6
/** A timer that is due rings by itself if the tape has none like it that was due within so many milliseconds. It is less
 *  for one that rings often, as its next turn is not this one. */
const SOON = 50
const near = (wait: number) => Math.min(SOON, Math.max(5, wait / 2))
/** So many of them ring at once. */
const STRAYS = 10
/** What a hand does to a thing. Other events, such as leaving it, may be about something that is gone already. */
export const MEANT = /^(key|pointerdown|mousedown|click|touchstart|input|change)/
/** From one frame to the next, where the tape has none. */
const FRAME = 1000 / 60
/** So many of the last steps are drawn: trails, shadows and mirrors need more than one picture. */
const DRAWN = 40

/** The steps before which the game rested until a hand or its own clock woke it, or until the tape was over. In other
 *  rests it waited for something to be ready. A game that does not need that any more must not be ahead of the hands. */
function restsOf(steps: Step[], rests: number[]): Set<number> {
  const out = new Set<number>()
  let from = 0
  /** When the rest began, and when hands have come in it. */
  let starts: number[] = []
  for (const [i, n] of rests.entries()) {
    if (n - 1 !== rests[i - 1]) {
      from = n
      starts = [steps[n - 1]?.[1] ?? 0]
    }
    const woke = steps[n]
    // One that was set at about one of these times: a loop may ask for one more frame that does nothing. Others only
    // happen to ring then.
    const set = woke?.[0] === 1 && rests[i + 1] !== n + 1 ? woke[4] - woke[3] : Number.NaN
    const start = starts.findLast(t => t - set < SOON)
    const byHand = woke?.[0] === 2 && MEANT.test(woke[3].type)
    if (byHand) starts.push(woke[1])
    if (!woke || byHand || (start !== undefined && set - start < SOON))
      for (; from <= n; from++) out.add(from)
  }
  return out
}

/** Returns how many steps it got through, and how often a hand reached for something that was not there. */
export async function playBack(
  { steps, signs, files = [], end, rests = [] }: Tape,
  game: Player,
): Promise<{ through: number; missed: number }> {
  let time = 0
  let missed = 0
  /** When those that were set for so long, and that still ring on the tape, were due. A slow frame has held up some. */
  const rings = new Map<number, number[]>()
  for (const s of steps) if (s[0] === 1) rings.get(s[3])?.push(s[4]) ?? rings.set(s[3], [s[4]])
  const soon = (wait: number, due: number) =>
    (rings.get(wait)?.find(then => then >= due - near(wait)) ?? Infinity) <= due + near(wait)
  /** `still`: the game asks for no frame, and so long it did nothing on the tape. It may ask again and again by a timer
   *  whether something is ready, and this time that takes more turns than there are on the tape. Or it counts down first.
   *  So its timers go on at the pace of a clock. If nothing comes for much longer than then, those of the tape do so,
   *  too, and the next one rings at once: it can only be that one that is waited for. */
  const until = async (done: () => boolean, patience: number, still?: number) => {
    const life = () => game.life() + game.signs()[0]
    const from = game.now()
    let last = life()
    let [since, rang, handed] = [from, from, from]
    while (!done()) {
      const now = game.now()
      if (now - since > patience || now - from > MOST * patience) return false
      await game.sleep(2)
      if (life() !== last) {
        last = life()
        since = now
      }
      if (now - handed > STUCK && (still !== undefined || !game.begun())) {
        handed = now
        await game.hand()
      }
      if (now - from < 60 || done()) continue
      const far = (then: number) => still !== undefined && now - then > still + PATIENCE / 2
      const ahead = far(Math.max(since, rang))
        ? () => Infinity
        : (set: number) => (still === undefined ? 0 : now - Math.max(from, set))
      if (game.stray(time, far(since) ? () => false : soon, ahead)) {
        rang = now
        // What a timer makes by itself is no sign that something comes.
        last = life()
      }
    }
    return true
  }
  let vain = VAIN
  /** Waits for something that may never come. */
  const hope = async (done: () => boolean, patience: number) => {
    if (done()) return true
    const from = game.now()
    const came = await until(done, Math.min(patience, vain))
    if (!came) vain -= game.now() - from
    return came
  }
  /** The same for one kind of thing: the more often it does not come, the less it is waited for, and soon not at all. */
  const hopes = (wait = hope) => {
    let share = 1
    return async (done: () => boolean, patience = SHORT) => {
      // Even the shortest wait in every frame is a long one for a whole tape.
      if (done() || share < 0.01) return done()
      const came = await wait(done, share * patience)
      if (!came) share /= 4
      return came
    }
  }
  /** Waits for one kind of sign. What was missing once is not expected again, unless it has come after all. `gap`: how
   *  long it took the last time. A large model may take that long again without a sign of life. */
  const watch = (now: () => number) => {
    let missing = 0
    let was = 0
    // What is gone from every frame says nothing about a model that comes late.
    const [often, late] = [hopes(), hopes()]
    return async (wanted: number, gap = 0) => {
      missing = Math.max(0, Math.min(missing, was - now()))
      was = wanted
      const patience = Math.max(SHORT, Math.min(2 * gap, PATIENCE))
      const wait = gap > SHORT ? late : often
      if (!(await wait(() => now() + missing >= wanted, patience))) missing = wanted - now()
    }
  }
  const objects = watch(() => game.signs()[0])
  const chances = watch(() => game.signs()[1])
  const ears = watch(() => game.signs()[2])
  const looks = hopes()
  /** How often each file had come. */
  const had = new Map<string, number>()
  let read = 0
  // What timers have used up says nothing about files. These have bounds of their own.
  const loads = hopes(until)
  /** One that is not on the tape may never come. That says nothing about the others. */
  const news = hopes(until)
  const isNew = (step: number) => {
    for (const { ways } of game.coming())
      if (ways[0] && !ways[0].due && step - ways[0].since > NEW) return true
    return false
  }
  /** What had come before a step of the tape and is on its way again is waited for. */
  const arrive = async (step: number) => {
    await game.hand(step)
    for (; files[read] && files[read]![0] <= step; read++)
      had.set(files[read]![1], (had.get(files[read]![1]) ?? 0) + 1)
    let [from, life] = [game.now(), game.life()]
    const came = await loads(() => {
      if (game.life() !== life) [from, life] = [game.now(), game.life()]
      // An edit may have turned the order around: what waits for its turn is then what the one before it needs.
      if (game.now() - from > STUCK) void game.hand(step, true)
      for (const { url, came } of game.coming()) if (came < (had.get(url) ?? 0)) return false
      return true
    }, PATIENCE)
    if (!came) await game.hand(step, true)
    await news(() => !isNew(step), PATIENCE / 2)
  }
  /** Those that were set for so long. One that rings a single time may have been set by chance, as many others are. */
  const once = hopes()
  const timers = new Map([...rings].map(([wait, all]) => [wait, all.length > 1 ? hopes() : once]))
  /** Where a hand reached for something that did not come. */
  const gone = new Set<string>()
  const strays = async () => {
    for (let n = 0; n < STRAYS && game.stray(time, soon); n++) await game.turn()
  }
  const resting = restsOf(steps, rests)
  const last = steps.findLastIndex(s => s[0] === 2 && MEANT.test(s[3].type))
  /** The step from which on the game asks for no frame, though the tape has some. */
  let asleep: number | undefined
  /** When the game had its last frame, or asked for its first one within a step. What asks for one in between has waited
   *  for something else, and that takes another time on every run. */
  let framed: number | undefined
  const waits = () => game.ready([0, time, []])
  /** Nothing has moved yet, as on some start screens. An edit may have brought something that does. */
  const quiet = !steps.some(s => s[0] === 0)
  /** The loop goes on now where it rested then, before this step. */
  const rest = async (step: number, end: number) => {
    if (quiet && waits()) framed ??= time
    while (framed !== undefined && resting.has(step) && framed + FRAME < end && waits()) {
      framed += FRAME
      time = Math.max(time, framed)
      await strays()
      game.repeat([0, time, []])
      if (!waits()) framed = undefined
      await game.turn()
    }
  }
  /** Whether a click there wakes a game that rests. It may load something first. */
  const wakes = new Map<string, ReturnType<typeof hopes>>()
  let next = 0
  /** When the last objects came, and when the game did something last or was told to. A mere move of the hand is
   *  nothing. */
  let [seen, did] = [0, 0]
  let told = game.now()
  game.draw(false)
  // Some games do nothing at all before the first click. That is on the tape.
  await until(game.begun, PATIENCE + 2 * (steps[1]?.[1] ?? 0))
  await arrive(1)
  for (const [i, step] of steps.entries()) {
    if (step[0] === 3) continue
    await rest(i, step[1])
    time = step[1]
    await strays()
    while (signs[next] && signs[next]![0] < i) next++
    // A game that rests now does not do what it did then.
    if (signs[next]?.[0] === i && asleep === undefined) {
      const [, wanted, drawn, heard] = signs[next]!
      const gap = time - seen
      if (wanted !== signs[next - 1]?.[1]) seen = time
      await objects(wanted, gap)
      await chances(drawn)
      await ears(heard)
    }
    const then = Math.min(time - did, LONGEST)
    if (step[0] !== 2 || MEANT.test(step[3].type)) did = time
    const ready = () => game.ready(step)
    let there = true
    if (step[0] === 0) {
      // What took long then may take as long again.
      if (ready() || (asleep === undefined && (await until(ready, PATIENCE + 2 * then, then))))
        asleep = undefined
      else {
        // It rests now where it did not then. A hand that wakes it may still be on the tape.
        asleep ??= i
        if (i > last) return { through: asleep, missed }
        there = false
      }
    } else if (step[0] === 1) {
      there = asleep === undefined ? await timers.get(step[3])!(ready) : ready()
      rings.get(step[3])!.shift()
    } else if (step[0] === 2 && !ready()) {
      const meant = MEANT.test(step[3].type)
      const { on } = step[3]
      there = meant && !gone.has(on) && (await hope(ready, SHORT))
      if (meant && !there) {
        gone.add(on)
        missed++
      }
    }
    const drawn = i >= steps.length - DRAWN
    if (drawn) game.draw(true)
    const waited = waits()
    if (there) game.repeat(step)
    if (!waits()) framed = undefined
    else if (there && (step[0] === 0 || !waited)) framed = time
    if (there && drawn && step[0] === 0) await game.frame()
    else if (there) await game.turn()
    if (asleep !== undefined && there && step[0] === 2 && step[3].type === 'click') {
      const { on } = step[3]
      if (!wakes.has(on)) wakes.set(on, hopes(until))
      await wakes.get(on)!(waits)
    }
    // What came after a step that is left out comes all the same.
    await arrive(i + 1)
    await looks(() => game.left() <= 0)
    if (game.now() - told > 100) {
      told = game.now()
      game.progress(i / steps.length)
    }
  }
  const { time: over = time } = end ?? {}
  await rest(steps.length, over)
  time = over
  await strays()
  // What is to be seen is the change, and a new model may be all of it.
  await news(() => !isNew(Infinity), PATIENCE / 2)
  return { through: asleep ?? steps.length, missed }
}
