// Plays the changed game on for a few seconds, with keys that the agent has chosen, so that it learns what comes of its
// change. The game runs as it does for a player: in real time, with every picture, and with whatever it loads on the
// way. This happens at the end of a tape, and the page is thrown away afterwards.
import type { Part, Shown, Stand, Tried } from '../messages.ts'

export interface Trial {
  /** `again`: the key is still down, and the keyboard says so once more. */
  press(code: string, on: boolean, again?: boolean): void
  /** Where the game's own camera is now. */
  stand(): Stand | undefined
  show(): Shown
  /** The next frame of the screen, after the game's own. */
  frame(): Promise<void>
  /** The game's clock. */
  now(): number
}

/** The camera is looked at in every so many frames. */
const LOOKS = 6
/** What a keyboard does with a key that stays down, in milliseconds. */
const FIRST = 500
const THEN = 33
const SILENT = /^(Mouse$|Shift|Control|Alt|Meta)/

/** Writes into `out` as it goes: the game may end the page in the middle. */
export async function tryOut(parts: Part[], game: Trial, out: Tried[]): Promise<void> {
  let down: string[] = []
  let typed: { code: string; next: number } | undefined
  let at = game.now()
  for (const { keys, seconds } of parts) {
    const from = game.stand()
    const part: Tried = { keys, seconds: 0, from, to: from, far: 0 }
    out.push(part)
    // A key that the next part holds, too, stays down.
    for (const k of down) if (!keys.includes(k)) game.press(k, false)
    for (const k of keys)
      if (!down.includes(k)) {
        game.press(k, true)
        if (!SILENT.test(k)) typed = { code: k, next: at + FIRST }
      }
    down = keys
    if (typed && !keys.includes(typed.code)) typed = undefined
    for (let n = 0; part.seconds < seconds; n++) {
      await game.frame()
      const now = game.now()
      part.seconds += (now - at) / 1000
      at = now
      if (typed && now >= typed.next) {
        game.press(typed.code, true, true)
        typed.next = now + THEN
      }
      if (n % LOOKS && part.seconds < seconds) continue
      part.to = game.stand()
      if (from && part.to)
        part.far = Math.max(part.far, Math.hypot(...part.to.at.map((v, k) => v - from.at[k]!)))
    }
    Object.assign(part, game.show())
    at = game.now()
  }
}
