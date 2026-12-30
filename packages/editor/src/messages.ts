// What the three parts say to each other: the script in the game's page, the editor's page around it, and the host.
// All of it is plain data.

export type Triple = [number, number, number]

/** One object that a click may have meant. */
export interface Thing {
  /** Names or kinds, from the scene down to the object. */
  path: string[]
  kind: string
  /** Which one of an instanced or batched mesh was hit. The number holds for this moment only. */
  instance?: number
  of?: number
  /** Its place in the world and the size of its box. */
  at?: Triple
  size?: Triple
  geometry?: string
  material?: string
  data?: string
  /** Where the game's own code put it into the scene, nearest first. */
  made: string[]
  /** The model file it came from. */
  file?: string
  /** It only adds light to what is behind it, as a flame or a beam does. */
  glow?: boolean
  /** `ray`: a line through the pixel meets it. `pixel`: the picture there changes without it. */
  by: 'ray' | 'pixel'
}

/** A place that the creator clicked in the paused game. */
export interface Pin {
  n: number
  /** The pixel, from (0, 0) at the top left to (1, 1). */
  pixel: [number, number]
  /** The point in the world and the direction that the surface faces there. */
  point?: Triple
  facing?: Triple
  /** What of the page lies over the game's picture there, such as a text. */
  element?: string
  /** The likeliest first. Empty over the sky. */
  things: Thing[]
}

/** The paused game in numbers. */
export interface Moment {
  /** Seconds of play so far. */
  seconds: number
  camera?: { at: Triple; ahead: Triple; right: Triple; angle?: number }
  /** Whether the creator looks from somewhere else than the game does. */
  roamed: boolean
  /** Where the game's own camera still is, if they have flown away from it. */
  own?: Stand
  scene: string
  /** The words on the page over the game. */
  words: string
}

/** One thing that the game did: a frame (0), a timer (1), an event (2) or its start (3), at a time, with every look that
 *  it took at the clock. A timer is known by how long it had been set for. */
export type Step =
  | [kind: 0 | 3, at: number, reads: number[]]
  | [kind: 1, at: number, reads: number[], wait: number, due: number]
  | [kind: 2, at: number, reads: number[], event: Heard]
/** An event as the game heard it. */
export interface Heard {
  type: string
  kind: string
  on: string
  init: Record<string, unknown>
  value?: string
  /** No hand could have hit it even then, such as a checkbox behind its label. */
  unseen?: true
}
/** How many objects had been put into scenes, how many random numbers drawn, and in how many places the game listened for
 *  a hand. */
export type Signs = [objects: number, chances: number, ears: number]
/** Everything that is needed to play the same minutes again. */
export interface Tape {
  /** The address that it began at, on the game's own site. */
  page: string
  seed: number
  epoch: number
  store: [local: Record<string, string>, session: Record<string, string>]
  steps: Step[]
  /** Before a step. */
  signs: [step: number, ...Signs][]
  /** The files that the game's loaders had asked for, and before which steps each had come and been asked for. */
  files?: [step: number, url: string, asked: number][]
  /** When the page's scripts had run. */
  begun?: Signs
  /** The steps before which the game had asked for no frame. */
  rests?: number[]
  /** Where the creator was when the tape ended. */
  end?: { time?: number; game?: number[]; free?: number[]; zoom?: number }
}

/** A few seconds of play that the agent has asked for: these keys are down, by their codes. `Mouse` is the left button in
 *  the middle of the window. */
export interface Part {
  keys: string[]
  seconds: number
}
/** Where a camera is and which way it looks. */
export interface Stand {
  at: Triple
  ahead: Triple
}
/** What came of a part: the game's own camera at its beginning and its end, how far that got from where it began, and what
 *  the page shows at the end. */
export interface Tried extends Part {
  from?: Stand
  to?: Stand
  far: number
  picture?: string
  words?: string
}

/** A place in the world that the creator has pointed at. The agent sees from close by what is around it. */
export interface Spot {
  n: number
  point: Triple
  /** The agent wants to look at it from here. Then it has no number. */
  from?: Triple
}
export interface Near {
  n: number
  picture: string
}

/** What the page's script is started with. `play`: what is to be tried at the end of the tape. `spots`: what the agent
 *  wants to see from close by. `store`: what is kept in the browser, for a page that gets no tape any more, as the game
 *  loads itself again on every one. */
export interface Start {
  editor: string
  tape?: Tape
  play?: Part[]
  spots?: Spot[]
  store?: Tape['store']
}

export type ToGame =
  | { do: 'hold' }
  | { do: 'go' }
  | { do: 'home' }
  /** Without a number, all of them. The next one gets the number `next`. */
  | { do: 'unpin'; n?: number; next?: number }
  /** `near`: the spots that this page was started with, too. */
  | { do: 'pack'; models?: boolean; tape?: boolean; near?: boolean }

export interface Pack {
  moment: Moment
  tape?: Tape
  picture?: string
  near?: Near[]
  /** The clicked objects that were made in code, as GLB files in base64, by the number of their pin. */
  models: Record<number, string>
}
/** What the page shows. */
export type Shown = { picture?: string; near?: Near[]; words?: string }
export type FromGame =
  | { is: 'here'; back: boolean }
  | { is: 'held' }
  | { is: 'going' }
  | { is: 'free'; roamed: boolean }
  | { is: 'pin'; pin: Pin; picture?: string }
  /** Where the marks are on the window, as far as they are in sight. */
  | { is: 'marks'; pins: { n: number; x: number; y: number }[] }
  /** `whole`: a tape was asked for. */
  | { is: 'pack'; pack: Pack; whole: boolean }
  | { is: 'returning'; part: number }
  /** The reloaded game stands at the end of its tape. `off`: how far its camera is from where it was. `missed`: how often
   *  the creator had clicked or typed on something that is not there now. `trial`: what the page showed there, and then
   *  what the agent wanted to try was played. That game is not the creator's any more. */
  | { is: 'back'; off?: number; missed: number; trial?: Shown & { tried: Tried[] } }
  | { is: 'trying' }
  | { is: 'error'; text: string }

export type Stage = 'working' | 'asking' | 'trying' | 'done' | 'stopped' | 'failed'
export interface Change {
  path: string
  kind: 'new' | 'changed' | 'gone'
}
export interface Said {
  by: 'creator' | 'agent'
  text: string
  pictures?: string[]
  /** What was found where they had clicked, in words. */
  marks?: string[]
}
/** One wish of the creator, however many questions and answers it takes. It is undone as one. */
export interface Wish {
  id: number
  said: Said[]
  stage: Stage
  /** What the agent does right now. */
  doing?: string
  /** How the agent wants its question answered. */
  wants?: 'place' | 'words'
  choices?: string[]
  changes: Change[]
  undone: boolean
  /** The highest number of a mark so far. */
  marks?: number
  /** What is still wrong with it. */
  open?: string[]
  /** Each time that it was finished and went on, with what was still wrong and the words that it went on with. Until
   *  nothing is wrong, a step back leads to the last of them. */
  finished?: { open?: string[]; words: string }[]
  /** What went wrong already when the agent looked at the game before a change. */
  old?: string[]
  /** What the agent had changed by this time could not be written down yet. */
  unkept?: number
}
export interface State {
  project: string
  game: string
  agent: string
  /** Goes up whenever the game has to be loaded again. */
  load: number
  wishes: Wish[]
  models: boolean
}

export type Action =
  /** `to`: the wish that has asked. `on`: it goes on with the last wish. */
  | {
      do: 'say'
      to?: number
      text: string
      pins: Pin[]
      pictures: string[]
      pack?: Omit<Pack, 'tape'>
      on?: boolean
    }
  | { do: 'stop' }
  | { do: 'undo'; id: number }
  | { do: 'redo'; id: number }
  /** `picture`: what the creator saw where it ends. */
  | { do: 'tape'; tape?: Tape; picture?: string }
  /** The game of this load is up. `off`, `missed`, `tried`: as in `back`. */
  | ({
      do: 'loaded'
      load: number
      errors: string[]
      off?: number
      missed?: number
      tried?: Tried[]
    } & Shown)

/** A camera that is further away than this from where it was, in the game's units, is somewhere else. */
export const NEAR = 0.5

/** The wish that is being worked on, or that waits for an answer. */
export function current({ wishes }: Pick<State, 'wishes'>): Wish | undefined {
  const last = wishes.at(-1)
  return last && ['working', 'trying', 'asking'].includes(last.stage) ? last : undefined
}
/** The last wish, if there is more to say about it: what comes of that is still undone as one. */
export function goesOn({ wishes }: Pick<State, 'wishes'>): Wish | undefined {
  const last = wishes.at(-1)
  return last && !last.undone && ['done', 'failed'].includes(last.stage) ? last : undefined
}
/** A mark keeps its number through all rounds of a wish. This is the first one that is free. */
export const freeMark = (wish: Wish | undefined) => (wish?.marks ?? 0) + 1
