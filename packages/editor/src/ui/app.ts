// The editor's page. The game runs in a frame over the whole window. While it is held, the talk with the agent lies
// over one side of it. The frame never changes its size, as a game would notice that.
import {
  type Action,
  type FromGame,
  type Pack,
  type Pin,
  type State,
  type ToGame,
  type Wish,
  NEAR,
  current,
  freeMark,
  goesOn,
} from '../messages.ts'

declare global {
  interface Window {
    __key: string
    __state: State
  }
}

type Child = Node | string | false | undefined
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props))
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener)
    else if (v === true) el.setAttribute(k, '')
    else if (v !== false && v !== undefined) el.setAttribute(k, String(v))
  el.append(...(children.filter(c => c !== false && c !== undefined) as (Node | string)[]))
  return el
}

/** So long, in milliseconds, a game that starts from its beginning is watched for errors. */
const WATCHED = 2500
/** So long the held game may take to write down what is in it, and with pictures from close by and elsewhere. */
const PACKED = 15_000
const LOOKED = 60_000

let state = window.__state
let held = false
let roamed = false
let folded = false
let returning: number | undefined
/** The game is there, and the agent gets its pictures. */
let looking = false
/** The agent plays with its change. */
let trying = false
/** What there is to say about the game, and about what the creator has asked for last. */
let notice = ''
let problem: string | undefined
/** The agent has said something while the creator plays on. */
let answered = false
const pins = new Map<number, { pin: Pin; picture?: string }>()
const opened = new Set<string>()
/** What the creator says next goes on with the last wish. */
let on = false

// ---- The page ----
const allow =
  'autoplay; fullscreen; gamepad; pointer-lock; xr-spatial-tracking; accelerometer; gyroscope; clipboard-write'
const origin = new URL(state.game).origin
/** `page`: where the tape began, if the game has gone to another address of its own by itself. */
const frameOf = (page = '') => {
  const url = new URL(page, state.game)
  const src = page && url.origin === origin ? url.href : state.game
  return h('iframe', { src, allow, allowfullscreen: true, title: 'The game' })
}
let game = frameOf()
const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
svg.id = 'marks'
// A button that takes the focus takes the keys from the game.
const pill = h('button', {
  id: 'pill',
  onmousedown: (e: Event) => e.preventDefault(),
  onclick: () => tell('hold'),
})
const talk = h('div', { id: 'talk', role: 'log', 'aria-live': 'polite' })
const chips = h('div', { id: 'chips' })
const words = h('textarea', { rows: 2, 'aria-label': 'What should be different?' })
const send = h('button', { id: 'send', onclick: () => void say() }, 'Send')
const play = h('button', { onclick: () => tell('go') }, 'Play on')
const home = h(
  'button',
  { id: 'home', class: 'quiet', title: 'Back to where the game looks from', onclick: () => tell('home') },
  'Game view',
)
const again = h(
  'button',
  { class: 'quiet', title: 'Load the game again', onclick: () => void load(false) },
  'Restart',
)
const fold = h('button', { id: 'fold', onclick: turnOver })
function turnOver() {
  folded = !folded
  // The keys fly.
  if (folded) game.focus()
  show()
}
const note = h('p', { id: 'note', role: 'status' })
const side = h(
  'aside',
  { id: 'side', 'aria-label': 'Talk with the agent' },
  h('header', {}, h('strong', {}, state.project), home, again, play),
  h(
    'p',
    { id: 'hands' },
    'Click to point · Drag to look around · W A S D to fly, after Esc if you were typing · Shift-drag to move',
  ),
  talk,
  note,
  h('footer', {}, chips, words, h('div', { class: 'row' }, h('span', { id: 'hint' }), send)),
)
const far = h('span')
const bar = h('progress', { max: 1 })
const halt = h('button', { class: 'quiet', onclick: () => void act({ do: 'stop' }) }, 'Stop the change')
const cover = h(
  'div',
  { id: 'cover', role: 'status' },
  h(
    'div',
    {},
    far,
    bar,
    h('button', { class: 'quiet', onclick: () => void load(false) }, 'Start from the beginning'),
    halt,
  ),
)
document.body.append(game, svg, side, fold, cover, pill)
// Many a game begins with a key.
game.focus()

// ---- To and from the game ----
const post = (m: ToGame) => game.contentWindow?.postMessage(m, origin)
function tell(what: 'hold' | 'go' | 'home') {
  if (what !== 'hold') game.focus()
  if (what === 'go') forget()
  post({ do: what })
}
/** What they have marked is for their next words, and of no use once the game goes on. */
function forget() {
  pins.clear()
  shapes = {}
}

let packed: ((p?: Pack, whole?: boolean) => void) | undefined
/** What is in the game now. With a tape, it is held first. */
const pack = (what: { models?: boolean; tape?: boolean; near?: boolean } = {}) =>
  new Promise<Pack | undefined>(done => {
    packed?.()
    const late = setTimeout(() => packed?.(), what.near ? LOOKED : PACKED)
    packed = (p, whole) => {
      // The answer to an earlier question.
      if (p && !whole !== !what.tape) return
      clearTimeout(late)
      clearTimeout(soon)
      packed = undefined
      done(p)
    }
    // The browser draws both pages in turn. This one shows first what is going on.
    const soon = setTimeout(() => post({ do: 'pack', ...what }), 40)
  })
/** Marks go on counting, so that no two in the talk have the same number. While the game looks at a click, it must not
 *  be told anything that it knows already. */
let counted = 0
const count = (anew = false) => {
  const next = Math.max(freeMark(state.wishes.at(-1)), ...[...pins.keys()].map(n => n + 1))
  if (anew || (!pins.size && next !== counted)) post({ do: 'unpin', next })
  counted = next
}

addEventListener('message', e => {
  if (e.origin !== origin) return
  const m = e.data as FromGame
  // The last word of a page that the agent's keys have ended may come when that page is gone, and then from nobody.
  const last = !e.source && trying && m.is === 'back'
  if (e.source !== game.contentWindow && !last) return
  // It is about to go. All that is still wanted of it is the tape.
  if (leaving && m.is !== 'pack') return
  if (m.is === 'marks') return draw(m)
  if (m.is === 'pack') return packed?.(m.pack, m.whole)
  if (m.is === 'error') return wrong(m.text)
  if (m.is === 'here') here(m.back)
  else if (m.is === 'held') {
    held = true
    answered = false
    // The keys fly. A click on something hands them to the words about it.
    if (words.value) words.focus({ preventScroll: true })
    else game.focus()
  } else if (m.is === 'going') {
    held = roamed = lost = false
    fresh = true
    forget()
    notice = ''
    problem = undefined
  } else if (m.is === 'free') {
    roamed = m.roamed
    // From a game that did not get back, nothing is worth to be kept.
    if (returning === undefined && !lost) fresh = true
  } else if (m.is === 'pin') {
    pins.set(m.pin.n, { pin: m.pin, picture: m.picture })
    folded = false
    words.focus({ preventScroll: true })
  } else if (m.is === 'returning') returning = m.part
  else if (m.is === 'trying') trying = true
  else if (m.is === 'back') void arrived(m)
  show()
})

// ---- One game after another ----
/** Counts the frames. What belongs to an earlier one is over. */
let turn = 0
let leaving = false
let started = false
/** The page in the frame has said something since it was opened. */
let spoken = false
let errors: string[] = []
let watching: ReturnType<typeof setTimeout> | undefined
const rest = () => {
  clearTimeout(watching)
  watching = undefined
}
const look = (ms: number) => {
  const more = lost ? { missed: 0 } : {}
  watching ??= setTimeout(() => {
    watching = undefined
    // Whatever they do in a game that did not get back, they do because they want to.
    if (lost) tell('hold')
    void up(more)
  }, ms)
}
/** How to get back to where the creator was, and whether there is something newer to get back to. */
let kept: Pack | undefined
/** The shapes of what the creator has marked in a game that is gone meanwhile. */
let shapes: Pack['models'] = {}
let fresh = true
/** The game did not get back the last time. */
let lost = false

/** Puts a new frame in the place of the old one: two games at once are too much for many a computer. */
async function load(back = true) {
  const mine = ++turn
  const there = !leaving
  leaving = true
  rest()
  packed?.()
  const models = there && state.models && pins.size > 0
  const now = back && (fresh || models) ? await pack({ tape: fresh, models }) : undefined
  if (now && fresh) kept = now
  Object.assign(shapes, now?.models)
  if (!back) kept = undefined
  // A game out of sight gets no frames.
  while (document.hidden)
    await new Promise(done => addEventListener('visibilitychange', done, { once: true }))
  if (mine !== turn) return
  fresh = !back
  lost = started = spoken = held = roamed = trying = false
  errors = []
  // What the creator has marked meanwhile is for their next words.
  if (!back) forget()
  svg.replaceChildren()
  notice =
    back && kept && !kept.tape
      ? 'You had played for too long to get back there. The game starts from the beginning.'
      : ''
  returning = kept?.tape ? 0 : undefined
  cover.style.backgroundImage = kept?.picture ? `url(${kept.picture})` : ''
  show()
  // One from before an earlier try is not what they have seen last.
  await act({ do: 'tape', tape: kept?.tape, picture: now?.picture })
  if (mine !== turn) return
  leaving = false
  const old = game
  game = frameOf(kept?.tape?.page)
  watch()
  old.replaceWith(game)
  if (!words.value) game.focus()
}

/** The script of a page that comes up at all has spoken before the page is complete. */
const watch = () =>
  game.addEventListener('load', () => {
    if (leaving) return
    // It may go to another page of its own by itself, more than once.
    if (spoken) return void (spoken = false)
    returning = undefined
    // Without a game there is only the talk.
    held = true
    notice = 'The page of the game did not come up. The terminal may say why.'
    wrong('The page of the game did not come up.')
    show()
  })

function here(back: boolean) {
  // The agent's keys have led to another page, and this one has said nothing.
  if (trying) return void arrived({ is: 'back', off: 0, missed: 0, trial: { tried: [] } })
  // Some games load themselves again for a new round, and Vite does it for a package that is new to it.
  if (started) {
    held = roamed = false
    errors = []
  }
  started = spoken = true
  count(true)
  if (back) {
    returning ??= 0
    // A window that was opened meanwhile does not know the way there yet.
    if (!kept) void pack({ tape: true }).then(p => p && ([kept, fresh] = [p, false]))
    return
  }
  if (returning !== undefined) {
    lost = true
    notice =
      'The game has loaded itself again on the way to where you were, and stands near its beginning. What it saves from here on is not kept.'
  }
  returning = undefined
  // The way to where they were is kept until they play on from here.
  fresh ||= !lost
  // Each new page is watched as long, but not one that loads itself again for ever.
  if (!lost) rest()
  look(WATCHED)
}

function wrong(text: string) {
  if (errors.length < 50) errors.push(text)
  // The first of many counts. Some games have one in every frame.
  if (returning === undefined) look(started ? WATCHED : 0)
}

/** The game is there, with these errors so far. */
const up = (more: Omit<Extract<Action, { do: 'loaded' }>, 'do' | 'load' | 'errors'> = {}) =>
  act({ do: 'loaded', load: state.load, errors: errors.splice(0), ...more })

async function arrived({ off, missed, trial }: Extract<FromGame, { is: 'back' }>) {
  const mine = turn
  if (trial) {
    // Whatever this page still says, or one that its keys have led to, is not the creator's game.
    leaving = true
    game.src = 'about:blank'
    if (kept && trial.picture) kept.picture = trial.picture
    await up({ off, missed, ...trial })
    // The agent looks at what came of it. The creator gets a game that nobody else has played with.
    if (mine === turn) void load()
    return
  }
  lost = off === undefined
  if (lost)
    notice =
      'The game did not get back to where you were. It stands where it stopped, and what it saves from here on is not kept.'
  else if (off! > NEAR)
    notice = `The game’s camera is ${off!.toFixed(1)} away from where it was. The change does that, or the game went another way this time.`
  else if (missed)
    notice = 'The game went another way this time. Some of what you clicked or typed is not there any more.'
  looking = current(state)?.stage === 'trying'
  show()
  const { picture, near, moment } = (await pack({ near: looking })) ?? {}
  looking = false
  if (mine !== turn) return
  returning = undefined
  if (kept && picture && !lost) kept.picture = picture
  show()
  await up({ off, missed, picture, near, words: moment?.words })
}

// ---- The host ----
async function act(action: Action) {
  const headers = { 'content-type': 'application/json', 'x-key': window.__key }
  const own = action.do !== 'tape' && action.do !== 'loaded'
  if (own) problem = undefined
  let bad: string | undefined
  try {
    const reply = await fetch('/act', { method: 'POST', headers, body: JSON.stringify(action) })
    bad = ((await reply.json()) as { problem?: string }).problem
  } catch {
    bad = 'The editor has ended. Start it again in the terminal.'
  }
  if (bad) problem = bad
  show()
  return !bad
}

const host = new EventSource(`/state?key=${window.__key}`)
/** The browser goes on trying by itself. */
let gone = false
host.onerror = () => {
  gone = true
  show()
}
host.addEventListener('over', () => {
  host.close()
  // Whatever this window still waits for is the other one's now.
  turn++
  rest()
  packed?.()
  document.body.replaceChildren(h('p', { id: 'over' }, 'The editor is open in another window now.'))
})
host.onmessage = e => {
  gone = false
  const before = state
  state = JSON.parse(e.data) as State
  if (current(before) && !current(state) && !held) answered = true
  if (!goesOn(state)) on = false
  if (current(state)?.stage === 'asking' && current(before)?.stage !== 'asking') folded = false
  if (state.load !== before.load) void load()
  else {
    count()
    show()
  }
}

let sending = false
/** The game is about to write down what is in it, or on its way. It can't do two things at once. */
const busy = () => sending || leaving || returning !== undefined
/** `choice`: an answer that the agent has offered. What the creator is writing meanwhile stays. */
async function say(choice?: string) {
  const wish = current(state)
  const written = words.value
  const text = choice ?? written
  if (busy() || (wish && wish.stage !== 'asking') || (!text.trim() && !pins.size)) return
  sending = true
  reading = false
  // Whatever they do while the game is written down belongs to what they say next.
  const all = [...pins.values()]
  const mine = { pins: all.map(a => a.pin), pictures: all.flatMap(a => a.picture ?? []).slice(0, 8), on }
  show()
  const p = await pack({ models: state.models })
  if (p) p.models = { ...shapes, ...p.models }
  if (await act({ do: 'say', to: wish?.id, text: text.trim() || 'Here.', ...mine, pack: p })) {
    if (choice === undefined && words.value.startsWith(written))
      words.value = words.value.slice(written.length).trimStart()
    on = false
    shapes = {}
    for (const { pin } of all) {
      pins.delete(pin.n)
      post({ do: 'unpin', n: pin.n })
    }
    count()
  }
  sending = false
  show()
}

words.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void say()
  }
  if (e.code === 'Backquote' && !words.value) {
    e.preventDefault()
    e.stopPropagation()
    tell('go')
  }
  if (e.key === 'Escape') game.focus()
})
addEventListener('keydown', e => {
  if (e.code !== 'Backquote' || e.target === words) return
  e.preventDefault()
  if (leaving || returning !== undefined) return
  tell(held ? 'go' : 'hold')
})

// ---- What is seen ----
function draw({ pins: placed }: Extract<FromGame, { is: 'marks' }>) {
  const parts = placed.map(({ n, x, y }) => {
    const g = document.createElementNS(svg.namespaceURI, 'g')
    g.setAttribute('transform', `translate(${Number(x)} ${Number(y)})`)
    g.innerHTML = `<circle r="5"/><path d="M4 -4 L12 -12"/><circle cx="20" cy="-20" r="13"/><text x="20" y="-20">${Number(n)}</text>`
    return g
  })
  svg.replaceChildren(...parts)
}

/** Stays open when the talk is written anew. */
function more(key: string, title: string, ...inside: Node[]) {
  const box = h('details', { open: opened.has(key) }, h('summary', {}, title), ...inside)
  box.addEventListener('toggle', () => (box.open ? opened.add(key) : opened.delete(key)))
  return box
}

function wishOf(wish: Wish) {
  const { id, changes } = wish
  const now = wish === current(state)
  const free = !current(state)
  const said = wish.said.map(s =>
    h(
      'div',
      { class: `said ${s.by}` },
      ...(s.pictures ?? []).map(src => h('img', { src, alt: 'What was clicked' })),
      h('p', {}, s.text),
    ),
  )
  const parts: Child[] = [...said]
  if (now && wish.stage !== 'asking') {
    const doing = wish.stage === 'trying' ? 'Trying it in the game' : (wish.doing ?? 'Working')
    const stop = h('button', { class: 'quiet', onclick: () => void act({ do: 'stop' }) }, 'Stop')
    parts.push(h('div', { class: 'doing' }, h('i', {}), h('span', {}, doing), stop))
  }
  if (now && wish.stage === 'asking') {
    const choices = (wish.choices ?? []).map(c => h('button', { onclick: () => void say(c) }, c))
    if (wish.wants === 'place')
      choices.unshift(h('button', { onclick: () => tell('go') }, 'Play to get there'))
    const drop = wish.finished ? 'Drop this round' : changes.length ? 'Drop the change' : 'Never mind'
    choices.push(h('button', { class: 'quiet', onclick: () => void act({ do: 'stop' }) }, drop))
    parts.push(h('div', { class: 'choices' }, ...choices))
  }
  if (wish.stage === 'stopped') {
    const left = 'Stopped before it was finished. What there is of it is in the game.'
    parts.push(
      h(
        'p',
        { class: 'aside' },
        changes.length && !wish.undone ? left : 'Stopped. Nothing of it is in the game.',
      ),
    )
  }
  if (wish.open)
    parts.push(more(`${id} open`, 'Something is still wrong', h('pre', {}, wish.open.join('\n'))))
  const buttons: Child[] = []
  if (wish === goesOn(state))
    buttons.push(
      h('button', { class: 'quiet', 'aria-pressed': String(on), onclick: goOn }, 'Go on with this'),
    )
  if ((changes.length || wish.finished || wish.unkept) && !now) {
    const step = () => busy() || void act({ do: wish.undone ? 'redo' : 'undo', id })
    // Of one that was finished before, only what has come since is taken back.
    const way = wish.undone ? 'Bring back' : wish.finished ? 'Undo this round' : 'Undo'
    buttons.push(h('button', { class: 'quiet', disabled: !free, onclick: step }, way))
  }
  const paths = changes.map(({ path, kind }) =>
    h('div', { class: 'path' }, path, kind === 'changed' ? '' : ` (${kind})`),
  )
  const files = `${changes.length} file${changes.length === 1 ? '' : 's'} changed`
  if (changes.length || buttons.length)
    parts.push(
      h(
        'div',
        { class: 'row' },
        changes.length ? more(String(id), files, ...paths) : h('span'),
        h('span', { class: 'ways' }, ...buttons),
      ),
    )
  return h(
    'section',
    { class: `wish ${wish.stage}${wish.undone ? ' undone' : ''}` },
    ...(parts.filter(Boolean) as Node[]),
  )
}

/** It isn't what they meant yet. Whatever comes of the next words belongs to the same change. */
function goOn() {
  on = !on
  if (on) words.focus()
  count()
  show()
}

let shown = ''
function show() {
  const wish = current(state)
  const asking = wish?.stage === 'asking'
  const back = returning !== undefined
  document.body.className = [held && !back && 'held', folded && 'folded', back && 'returning']
    .filter(Boolean)
    .join(' ')
  home.hidden = !roamed
  fold.textContent = folded ? 'Talk' : 'Hide'
  const works = wish && !asking
  const said = state.wishes.at(-1)?.said.at(-1)?.text
  pill.textContent = held
    ? ''
    : asking
      ? `The agent asks: ${said}`
      : works
        ? (wish.doing ?? 'Working')
        : answered
          ? `The agent says: ${said}`
          : `Pause  \`${notice && ` · ${notice}`}`
  pill.className = asking || answered ? 'asks' : works ? 'busy' : ''
  document.title = `${asking || answered ? '● ' : ''}${state.project} – editor`
  words.placeholder = asking
    ? 'Answer, or click a place in the game'
    : on
      ? 'What is not right yet?'
      : 'What should be different? Click things in the game to point at them.'
  send.textContent = sending ? 'Sending …' : asking ? 'Answer' : on ? 'Go on' : 'Send'
  send.disabled = !!works || busy()
  note.textContent = gone
    ? 'The editor has ended. Start it again in the terminal.'
    : [problem, notice].filter(Boolean).join(' ')
  document.querySelector('#hint')!.textContent = works
    ? 'You can play on meanwhile.'
    : `${state.agent} changes the game’s own files.`
  // Its buttons stay the same ones, as a click on one that is replaced meanwhile is lost.
  far.textContent = trying
    ? 'Trying it out for the agent'
    : looking
      ? 'Taking pictures for the agent'
      : returning
        ? `Playing back to where you were: ${Math.round(returning * 100)} %`
        : 'Loading the changed game'
  if (returning && !trying && !looking) bar.value = returning
  else bar.removeAttribute('value')
  halt.hidden = !works
  chips.replaceChildren(
    ...[...pins].map(([n, { pin, picture }]) =>
      h(
        'span',
        { class: 'chip' },
        picture ? h('img', { src: picture, alt: '' }) : undefined,
        h('b', {}, String(n)),
        h('span', {}, nameOf(pin)),
        h(
          'button',
          {
            'aria-label': `Remove mark ${n}`,
            onclick: () => {
              pins.delete(n)
              delete shapes[n]
              post({ do: 'unpin', n })
              count()
              show()
              // This button is gone, and the keys would be lost with it.
              if (pins.size || words.value) words.focus()
              else game.focus()
            },
          },
          '×',
        ),
      ),
    ),
  )
  const text = JSON.stringify([state.wishes, state.agent, on])
  if (text === shown) return
  shown = text
  talk.replaceChildren(...(state.wishes.length ? state.wishes.map(wishOf) : [welcome()]))
  low()
}

function nameOf(pin: Pin) {
  const [first] = pin.things
  if (pin.element) return /"(.*)"$/.exec(pin.element)?.[1] ?? pin.element
  if (!first) return 'Sky'
  const named = first.path.findLast(p => p.includes('"'))
  return named ? named.slice(named.indexOf('"') + 1, -1) : first.kind
}
const welcome = () =>
  h(
    'p',
    { class: 'aside' },
    'The game stands still. Click what you mean, say what should be different, and it comes back changed.',
  )

// The newest is in sight, however much room the talk has, until the creator scrolls up to read.
let reading = false
const low = () => {
  if (!reading) talk.scrollTop = talk.scrollHeight
}
talk.addEventListener('scroll', () => (reading = talk.scrollHeight - talk.scrollTop - talk.clientHeight > 80))
new ResizeObserver(low).observe(talk)

watch()
show()
