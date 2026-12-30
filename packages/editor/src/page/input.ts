// Stands between the creator's hands and the game. While the game is held it hears nothing. When it goes on it learns
// what was let go of meanwhile. This script's listeners are the first on the window, in the capture phase, so they see
// every event before the game does.
import type { Heard } from '../messages.ts'

const TYPES = [
  ...['keydown', 'keyup', 'keypress', 'input', 'change', 'focus', 'blur', 'focusin', 'focusout'],
  ...['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture'],
  ...['pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'pointerlockchange', 'pointerlockerror'],
  ...['mousedown', 'mousemove', 'mouseup', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave'],
  ...['click', 'dblclick', 'auxclick', 'contextmenu', 'wheel'],
  ...['touchstart', 'touchmove', 'touchend', 'touchcancel'],
  ...['compositionstart', 'compositionupdate', 'compositionend', 'visibilitychange', 'resize'],
]
const KEY = ['key', 'code', 'keyCode', 'which', 'charCode', 'location', 'repeat', 'isComposing']
const MODIFIERS = ['ctrlKey', 'shiftKey', 'altKey', 'metaKey']
const MOUSE = [
  'clientX',
  'clientY',
  'screenX',
  'screenY',
  'movementX',
  'movementY',
  'button',
  'buttons',
  'detail',
]
const POINTER = ['pointerId', 'pointerType', 'isPrimary', 'pressure', 'width', 'height', 'tiltX', 'tiltY']
const WHEEL = ['deltaX', 'deltaY', 'deltaZ', 'deltaMode']
/** The bit of each button in `buttons`. */
const BITS = [1, 4, 2, 8, 16]
/** So long after a wheel event, in milliseconds, another one belongs to the same swipe: it rolls on. */
const ROLLS = 100

export interface InputHost {
  /** The key that holds the game and lets it go on. */
  toggle(): void
  /** An event of the held game. It is the editor's. */
  look(e: Event): void
  /** The running game is about to hear this. Returns the time on its clock. */
  heard(event: Heard): number
  now(): number
}

interface Press {
  target: EventTarget
  init: PointerEventInit
}
/** What is pressed: keys, each pointer's buttons, the mouse's, and fingers. */
interface Hands {
  down: Set<string>
  holding: Map<number, number>
  buttons: number
  touches: Set<number>
}

const KEYS: Record<string, [key: string, number: number]> = {
  Space: [' ', 32],
  Enter: ['Enter', 13],
  Escape: ['Escape', 27],
  Tab: ['Tab', 9],
  Shift: ['Shift', 16],
  Control: ['Control', 17],
  Alt: ['Alt', 18],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowUp: ['ArrowUp', 38],
  ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40],
}
/** Which of the keys that change others are down. */
function changing(down: Set<string>) {
  const has = (name: string) => down.has(`${name}Left`) || down.has(`${name}Right`)
  return { shiftKey: has('Shift'), ctrlKey: has('Control'), altKey: has('Alt') }
}
/** What a keyboard says about a key, as far as games ask for it. */
function keyOf(code: string, down: Set<string>): KeyboardEventInit & { key: string } {
  const char = /^(?:Key|Digit)(\w)$/.exec(code)?.[1]
  const [key, keyCode] = char
    ? [char.toLowerCase(), char.charCodeAt(0)]
    : (KEYS[code] ?? KEYS[code.replace(/(Left|Right)$/, '')] ?? [code, 0])
  const more = changing(down)
  const init = { code, key: more.shiftKey && char ? char : key, keyCode, which: keyCode }
  return { ...init, ...more, bubbles: true, cancelable: true }
}

const isWindow = (t: EventTarget | null) => !!t && !(t as Partial<Node>).nodeType

/** The elements of its kind that lie in the same one. With a new text or bar on the page, its place among them stays. */
const twins = (el: Element) => [...el.parentElement!.children].filter(e => e.localName === el.localName)

/** What tells an element from others of its kind: that three.js draws into it, or else its name, or its text and class. */
function markOf(el: Element): string {
  const mark = el.hasAttribute('data-engine')
    ? 'three.js'
    : el.getAttribute('name') ||
      `${el.firstElementChild ? '' : el.textContent!.trim()} ${el.getAttribute('class') ?? ''}`
  // By whole letters, as half of one can't be written down.
  return encodeURIComponent([...mark.trim()].slice(0, 40).join(''))
}

/** What stands in it, without the numbers: prices and levels change. With `all` if nothing else tells it apart. */
const wordsIn = (el: Element, all = false) =>
  encodeURIComponent(
    [...el.textContent!.replace(all ? /\s+/g : /[\d\s]+/g, ' ').trim()].slice(0, 40).join(''),
  )

/** Finds an element again on the page of another run: by its id, or by its place among its siblings and its mark. */
export function placeOf(target: EventTarget | null): string {
  if (!target || isWindow(target)) return 'window'
  if (target === document) return 'document'
  const steps: string[] = []
  for (let at = target as Element | null; at; at = at.parentElement) {
    if (at.id && document.getElementById(at.id) === at) return [`#${at.id}`, ...steps].join(' ')
    if (!at.parentElement) continue
    const all = twins(at)
    const mark = markOf(at)
    // Cards of a shop differ only by what is in them.
    const alike = at.firstElementChild ? all.filter(e => e !== at && markOf(e) === mark) : []
    const words = wordsIn(
      at,
      alike.some(e => wordsIn(e) === wordsIn(at)),
    )
    steps.unshift(
      [at.localName, all.indexOf(at), mark, all.length, ...(alike.length ? [words] : [])].join(':'),
    )
  }
  return ['html', ...steps].join(' ')
}
export function at(place: string): EventTarget | undefined {
  if (place === 'window') return window
  if (place === 'document') return document
  const [root, ...steps] = place.split(' ')
  let el: Element | null | undefined =
    root === 'html' ? document.documentElement : document.getElementById(root!.slice(1))
  for (const step of steps) {
    const [name, n, mark, of, words] = step.split(':')
    const like: Element[] = [...(el?.children ?? [])].filter(e => e.localName === name)
    const there = like[Number(n)]
    // A new one may have come before it. If there are as many as before, only its text is another one. Else it is gone.
    const isIt = (e: Element) => markOf(e) === mark && [wordsIn(e), wordsIn(e, true)].includes(words!)
    const same = words ? like.filter(isIt) : []
    if (same.length) el = same.includes(there!) ? there : same[0]
    // One like it that has gone was not this one or that.
    else if (words && like.length !== Number(of)) el = undefined
    else if (!mark || (there && markOf(there) === mark)) el = there
    else el = like.find(e => markOf(e) === mark) ?? (like.length === Number(of) ? there : undefined)
  }
  return el ?? undefined
}
/** What an event of a tape is for. Keys go to whatever has the focus if the element that had it is gone. */
const targetOf = ({ on, kind }: Heard): EventTarget | undefined =>
  at(on) ?? (kind === 'KeyboardEvent' ? (document.activeElement ?? document) : undefined)
const HIT = /^(pointerdown|mousedown|click|touchstart|input|change)$/
/** Whether a hand could hit it now. */
function open(target: EventTarget): boolean {
  const el = target as Element
  if (!el.checkVisibility) return true
  return el.checkVisibility({ visibilityProperty: true }) && getComputedStyle(el).pointerEvents !== 'none'
}
/** Whether an event of a tape can happen again. Nobody but the creator can choose a file of theirs. */
export function reaches(event: Heard): boolean {
  const { value } = event
  const el = targetOf(event)
  // What an edit has hidden is as good as gone.
  if (el && HIT.test(event.type) && !event.unseen && !open(el)) return false
  return !!el && !(value !== undefined && (el as Partial<HTMLInputElement>).type === 'file')
}

const pick = (e: object, names: string[]) => {
  const out: Record<string, unknown> = {}
  for (const n of names) {
    const v = (e as Record<string, unknown>)[n]
    if (v !== undefined && v !== 0 && v !== false && v !== '') out[n] = v
  }
  return out
}

function write(e: Event): Heard {
  const kind = Object.prototype.toString.call(e).slice(8, -1)
  const names = kind === 'KeyboardEvent' ? [...KEY, ...MODIFIERS] : [...MOUSE, ...MODIFIERS]
  if (kind === 'PointerEvent') names.push(...POINTER)
  if (kind === 'WheelEvent') names.push(...WHEEL)
  const init = kind === 'Event' ? {} : pick(e, names)
  if (e.bubbles) init.bubbles = true
  if (e.cancelable) init.cancelable = true
  const { relatedTarget } = e as MouseEvent
  if (relatedTarget) init.relatedTarget = placeOf(relatedTarget)
  if (kind === 'TouchEvent')
    for (const list of ['touches', 'targetTouches', 'changedTouches'] as const)
      init[list] = Array.from((e as TouchEvent)[list], t => ({
        ...pick(t, [
          'clientX',
          'clientY',
          'pageX',
          'pageY',
          'screenX',
          'screenY',
          'force',
          'radiusX',
          'radiusY',
        ]),
        identifier: t.identifier,
        target: placeOf(t.target),
      }))
  const out: Heard = { type: e.type, kind, on: placeOf(e.target), init }
  if (e.type === 'input' || e.type === 'change') {
    const el = e.target as HTMLInputElement
    out.value = el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : el.value
  }
  if (e.target && HIT.test(e.type) && !open(e.target)) out.unseen = true
  if (e.type === 'pointerlockchange')
    out.value = document.pointerLockElement ? placeOf(document.pointerLockElement) : ''
  if (e.type === 'visibilitychange') out.value = document.visibilityState
  return out
}

export class Input {
  held = false
  private readonly host: InputHost
  private readonly hotkey: string
  /** Keys that the game believes are down, and those that are. */
  private readonly told = new Map<string, KeyboardEventInit>()
  private readonly down = new Set<string>()
  /** The same for each pointer's buttons, for the mouse's in its own events, and for fingers. */
  private readonly presses = new Map<string, Press>()
  private readonly holding = new Map<number, number>()
  private readonly clicks = new Map<number, Press>()
  private buttons = 0
  private readonly touchesTold = new Map<number, Touch>()
  private touches = new Set<number>()
  /** A press that began while the game was held and is not over yet. */
  private rest = false
  private rolled = -Infinity
  private rolling = false
  private readonly captured = new Set<{ el: Element; id: number }>()
  private locked: Element | null = null
  /** This script speaks to the game itself now. */
  private own = false
  /** On a tape: the element that the game had locked the pointer to. */
  private lockedOnTape?: Element | null
  /** What the game has heard last: whether the page is in sight, and that the keys have gone elsewhere. */
  private sight: string = document.visibilityState
  private blurred = false
  /** On a tape: whether the page was in sight. */
  private sightOnTape?: string
  /** The agent plays. There is no hand that could get the pointer from the browser. */
  private trying = false
  private view = ''
  /** The keys that the agent presses. */
  private readonly fingers = new Set<string>()
  /** One of them has let go of the pointer. The game hears nothing of that key. */
  private freed = false
  private readonly lock = Element.prototype.requestPointerLock
  /** What the browser says, whatever the game is told. */
  private locker: () => Element | null = () => null

  constructor(host: InputHost, hotkey = 'Backquote') {
    this.host = host
    this.hotkey = hotkey
    this.view = this.size()
    for (const type of TYPES)
      window.addEventListener(type, e => this.see(e), { capture: true, passive: false })
    this.watchPointers()
    this.watchPage()
  }

  private size() {
    return `${innerWidth} ${innerHeight} ${devicePixelRatio}`
  }

  private watchPointers() {
    const { captured } = this
    const input = this
    const { setPointerCapture: capture, releasePointerCapture: release } = Element.prototype
    const { lock } = this
    const { exitPointerLock: unlock } = Document.prototype
    const element = Object.getOwnPropertyDescriptor(Document.prototype, 'pointerLockElement')
    this.locker = () => element?.get?.call(document) ?? null
    // The pointers of a tape are not there. To the browser, taking hold of one is an error.
    Element.prototype.setPointerCapture = function (id) {
      if (input.own) return
      captured.add({ el: this, id })
      capture.call(this, id)
    }
    Element.prototype.releasePointerCapture = function (id) {
      if (!input.own || this.hasPointerCapture(id)) release.call(this, id)
    }
    if (!lock || !element?.get) return
    const lockTo = (el?: Element | null) => {
      // A browser says nothing if nothing changes. A game that then lets go of the pointer again would never end.
      if (el === input.lockedOnTape) return
      input.lockedOnTape = el
      queueMicrotask(() =>
        input.say(() => input.send(document, new Event('pointerlockchange', { bubbles: true }))),
      )
    }
    Element.prototype.requestPointerLock = function (...args) {
      if (input.trying) lockTo(this)
      return input.held || input.lockedOnTape !== undefined ? Promise.resolve() : lock.apply(this, args)
    }
    Document.prototype.exitPointerLock = function () {
      if (input.trying) lockTo(null)
      else if (input.lockedOnTape === undefined) unlock.call(this)
      // Of a game that is played and only believes that it has the pointer. On a tape, the answer comes from there.
      else if (!input.held && !input.own) lockTo(undefined)
    }
    Object.defineProperty(Document.prototype, 'pointerLockElement', {
      ...element,
      get() {
        return input.lockedOnTape === undefined ? element.get!.call(this) : input.lockedOnTape
      },
    })
  }

  /** A tape tells whether the page was in sight. And a browser fills the screen only for a real hand. */
  private watchPage() {
    const input = this
    const real = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')!
    const state = (page: Document): string => input.sightOnTape ?? real.get!.call(page)
    Object.defineProperties(Document.prototype, {
      visibilityState: {
        ...real,
        get() {
          return state(this)
        },
      },
      hidden: {
        configurable: true,
        enumerable: true,
        get() {
          return state(this) === 'hidden'
        },
      },
    })
    const { requestFullscreen: fill } = Element.prototype
    if (fill)
      Element.prototype.requestFullscreen = function (...args) {
        return input.held ? Promise.resolve() : fill.apply(this, args)
      }
    const { exitFullscreen: leave } = Document.prototype
    if (leave)
      Document.prototype.exitFullscreen = function () {
        return input.held && !this.fullscreenElement ? Promise.resolve() : leave.call(this)
      }
  }

  private see(e: Event) {
    // What the game sends to itself comes again by itself when the tape is played.
    if (!e.isTrusted || (this.own && this.trying)) return
    // What a browser adds to an event of a tape, such as the change of a box that is clicked, comes from there, too.
    if (this.own && this.held) {
      e.preventDefault()
      return e.stopImmediatePropagation()
    }
    const { type } = e
    const key = e as KeyboardEvent
    const pointer = e as PointerEvent
    if (type === 'resize') {
      const now = this.size()
      if (now === this.view && this.held) return e.stopImmediatePropagation()
      this.view = now
      if (!this.held) this.pass(e)
      return
    }
    const again = type === 'keydown' && this.down.has(key.code) && !key.repeat
    // A key that flew the free camera can still be down when play goes on. The rest of that press is not the game's.
    const ours = !again && this.down.has(key.code) && !this.told.has(key.code)
    if (type === 'keydown') this.down.add(key.code)
    if (type === 'keyup') this.down.delete(key.code)
    const press = /^pointer(down|move|up|cancel)$/.test(type)
    const mouse = /^mouse(down|move|up)$/.test(type)
    const { pointerId: id, button, buttons } = pointer
    if (press && buttons && type !== 'pointercancel') this.holding.set(id, buttons)
    else if (press) this.holding.delete(id)
    if (mouse) this.buttons = buttons
    if (type.startsWith('touch'))
      this.touches = new Set(Array.from((e as TouchEvent).touches, t => t.identifier))
    if (type === 'blur' && isWindow(e.target)) {
      this.down.clear()
      this.holding.clear()
      this.buttons = 0
    }
    const { isContentEditable, tagName = '', type: sort = '' } = e.target as HTMLInputElement
    // Nobody types into a slider or a box.
    const field =
      isContentEditable ||
      (/^(INPUT|TEXTAREA)$/.test(tagName) &&
        !/^(button|checkbox|color|file|image|radio|range|reset|submit)$/.test(sort))
    if ((type === 'keydown' || type === 'keyup') && key.code === this.hotkey && (this.held || !field)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (type === 'keydown' && !key.repeat && !again) this.host.toggle()
      return
    }
    if (type === 'wheel') {
      const now = e.timeStamp
      this.rolling = this.held || (this.rolling && now - this.rolled < ROLLS)
      this.rolled = now
    }
    if (this.held) {
      e.stopImmediatePropagation()
      // The keys go where the hand is.
      if (type === 'pointerdown') window.focus()
      // A link, a form or a scroll of the held game would do something to it.
      if (e.cancelable && !/^(pointerdown|touchstart)$/.test(type)) e.preventDefault()
      this.host.look(e)
      return
    }
    const known = press
      ? this.pressed(id).length > 0
      : type === 'mouseup'
        ? this.clicks.has(button)
        : type === 'mousemove' && this.clicks.size > 0
    if (ours || this.strange(e, known)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    // The game has the pointer as far as it knows, and now it really can.
    if (this.lockedOnTape && type === 'pointerdown') {
      this.locked = this.lockedOnTape
      void this.relock()
    }
    if (type.startsWith('pointerlock') && this.lockedOnTape) return e.stopImmediatePropagation()
    this.pass(e)
    this.remember(e)
  }

  /** The game hears this one. */
  private pass(e: Event) {
    this.stamp(e, this.host.heard(write(e)))
  }

  /** Games compare the time of an event with their clock. */
  private stamp<T extends Event>(e: T, time = this.host.now()): T {
    return Object.defineProperty(e, 'timeStamp', { value: time, configurable: true })
  }

  /** What the game believes is pressed after this event. */
  private remember(e: Event) {
    const { type } = e
    const key = e as KeyboardEvent
    if (type === 'keydown') {
      const { code, keyCode } = key
      this.told.set(code, {
        code,
        key: key.key,
        keyCode,
        which: keyCode,
        bubbles: true,
        cancelable: true,
      } as object)
    }
    if (type === 'keyup') this.told.delete(key.code)
    const { pointerId: id, pointerType, isPrimary = true, button, clientX, clientY } = e as PointerEvent
    const now = (): Press => ({
      target: e.target!,
      init: {
        bubbles: true,
        cancelable: true,
        button,
        pointerId: id,
        pointerType,
        isPrimary,
        clientX,
        clientY,
      },
    })
    if (type === 'pointerdown') this.presses.set(`${id} ${button}`, now())
    if (type === 'mousedown') this.clicks.set(button, now())
    const pressed = !!(e as PointerEvent).buttons && type !== 'pointercancel'
    if (/^pointer(down|move|up|cancel)$/.test(type))
      for (const [k, { init }] of this.pressed(id))
        if (pressed && (type !== 'pointerup' || init.button !== button))
          Object.assign(init, { clientX, clientY })
        else this.presses.delete(k)
    if (type === 'mouseup') this.clicks.delete(button)
    if (/^mouse(down|move|up)$/.test(type))
      for (const { init } of this.clicks.values()) Object.assign(init, { clientX, clientY })
    if (type.startsWith('touch'))
      for (const t of Array.from((e as TouchEvent).changedTouches))
        if (type === 'touchstart' || type === 'touchmove') this.touchesTold.set(t.identifier, t)
        else this.touchesTold.delete(t.identifier)
    if (type === 'visibilitychange') this.sight = document.visibilityState
    if (/^(blur|focus)$/.test(type) && isWindow(e.target)) this.blurred = type === 'blur'
    if (type === 'blur' && isWindow(e.target)) {
      this.told.clear()
      this.presses.clear()
      this.clicks.clear()
    }
  }

  private pressed(id: number) {
    return [...this.presses].filter(([, p]) => p.init.pointerId === id)
  }

  /** Whether an event of the running game is only the rest of what the creator did while it was held. */
  private strange(e: Event, known: boolean): boolean {
    const { type } = e
    if (type === 'wheel') return this.rolling
    if (/^touch(move|end|cancel)$/.test(type)) {
      const fingers = Array.from((e as TouchEvent).changedTouches)
      return fingers.length > 0 && !fingers.some(t => this.touchesTold.has(t.identifier))
    }
    if (type === 'pointerdown') this.rest = false
    if (!this.rest || known || !/^(pointer|mouse)(move|up)$|click$|^contextmenu$/.test(type)) return false
    // The click comes last. Without one, the first move with nothing down is the creator's again.
    if (/click$|^contextmenu$/.test(type)) this.rest = false
    else if (type.endsWith('move') && !this.holding.size && !this.buttons) return (this.rest = false)
    return true
  }

  hold() {
    this.held = true
    for (const { el, id } of this.captured) if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id)
    this.captured.clear()
    this.locked = document.pointerLockElement
    this.lockedOnTape = this.sightOnTape = undefined
    if (document.pointerLockElement) document.exitPointerLock()
  }

  /** Gives the pointer back to a game that had it to itself. Browsers want a click for that, and it may be the first one
   *  in the game that comes. Until then the game believes that it has it. */
  async relock() {
    const { locked } = this
    this.locked = null
    if (!locked?.isConnected || this.locker() === locked) return
    this.lockedOnTape = locked
    try {
      await this.lock.call(locked)
    } catch {
      return
    }
    this.lockedOnTape = undefined
  }

  go() {
    this.held = false
    this.rest = [...this.holding.keys()].some(id => !this.pressed(id).length)
    const { down, holding, buttons, touches } = this
    this.letGo({ down, holding, buttons, touches })
  }

  /** The game is played with other hands from here on, and with none at first. */
  try() {
    this.trying = true
    this.lockedOnTape ??= null
    this.sightOnTape = undefined
    this.letGo({ down: new Set(), holding: new Map(), buttons: 0, touches: new Set() })
  }

  /** Tells the game what is not pressed any more, and that it is looked at. */
  private letGo({ down, holding, buttons, touches: fingers }: Hands) {
    this.say(() => {
      if (this.sight !== document.visibilityState) {
        this.sight = document.visibilityState
        this.send(document, new Event('visibilitychange', { bubbles: true }))
      }
      if (this.blurred && (this.trying || document.hasFocus())) {
        this.blurred = false
        this.send(window, new FocusEvent('focus'))
      }
      const to = document.activeElement ?? document
      for (const [code, init] of [...this.told])
        if (!down.has(code)) {
          this.told.delete(code)
          this.send(to, new KeyboardEvent('keyup', init))
        }
      for (const [key, { target, init }] of [...this.presses])
        if (!((holding.get(init.pointerId!) ?? 0) & BITS[init.button!]!)) {
          this.presses.delete(key)
          this.send(target, new PointerEvent('pointerup', init))
        }
      for (const [button, { target, init }] of [...this.clicks])
        if (!(buttons & BITS[button]!)) {
          this.clicks.delete(button)
          this.send(target, new MouseEvent('mouseup', init))
        }
      for (const [id, touch] of [...this.touchesTold])
        if (!fingers.has(id)) {
          this.touchesTold.delete(id)
          const touches = [...this.touchesTold.values()]
          const init = { bubbles: true, cancelable: true, touches, changedTouches: [touch] }
          this.send(touch.target, new TouchEvent('touchend', init))
        }
    })
  }

  /** Presses a key, or the left button in the middle of the window, or lets go of it. */
  press(code: string, on: boolean, repeat = false) {
    // The browser takes this one for itself.
    if (code === 'Escape' && (this.freed || this.lockedOnTape)) {
      if (!this.freed) document.exitPointerLock()
      this.freed = on
      return
    }
    if (on) this.fingers.add(code)
    else this.fingers.delete(code)
    const [clientX, clientY] = [innerWidth / 2, innerHeight / 2]
    const place = { bubbles: true, cancelable: true, clientX, clientY, ...changing(this.fingers) }
    const mouse = { ...place, buttons: Number(on), detail: 1 }
    const hand = { pointerId: 1, pointerType: 'mouse', isPrimary: true }
    const pointer = { ...mouse, ...hand }
    this.say(() => {
      if (code !== 'Mouse') {
        const key = { ...keyOf(code, this.fingers), repeat }
        const to = document.activeElement ?? document
        this.send(to, new KeyboardEvent(on ? 'keydown' : 'keyup', key))
        if (on && (key.key.length === 1 || code === 'Enter'))
          this.send(to, new KeyboardEvent('keypress', key))
        return
      }
      const to = this.lockedOnTape ?? document.elementFromPoint(clientX, clientY) ?? document.body
      // No hand gets there without a move.
      if (on && !this.lockedOnTape) {
        this.send(to, new PointerEvent('pointermove', { ...place, ...hand }))
        this.send(to, new MouseEvent('mousemove', place))
      }
      this.send(to, new PointerEvent(on ? 'pointerdown' : 'pointerup', pointer))
      this.send(to, new MouseEvent(on ? 'mousedown' : 'mouseup', mouse))
      if (!on) this.send(to, new PointerEvent('click', pointer))
    })
  }

  private say(f: () => void) {
    this.own = true
    try {
      f()
    } finally {
      this.own = false
    }
  }

  private send(target: EventTarget, e: Event) {
    target.dispatchEvent(this.stamp(e, this.host.heard({ ...write(e), on: placeOf(target) })))
  }

  /** An event from a tape. The game can't tell it from the first one, but for `isTrusted`. */
  hear(event: Heard, time: number) {
    const { type, kind, init, value } = event
    const target = targetOf(event)
    if (!target) return
    if (type === 'pointerlockchange') this.lockedOnTape = value ? (at(value) as Element) : null
    else if (this.lockedOnTape === undefined) this.lockedOnTape = null
    if (type === 'visibilitychange') this.sightOnTape = value
    else if (value !== undefined && type !== 'pointerlockchange') {
      const el = target as HTMLInputElement
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = value === 'true'
      else el.value = value
    }
    const full: Record<string, unknown> = { ...init }
    if (init.relatedTarget) full.relatedTarget = at(String(init.relatedTarget))
    if (kind === 'TouchEvent')
      for (const list of ['touches', 'targetTouches', 'changedTouches'])
        full[list] = (init[list] as Touch[]).map(
          t => new Touch({ ...t, target: at(String(t.target)) ?? target }),
        )
    const Kind = (globalThis as unknown as Record<string, typeof Event>)[kind] ?? Event
    const e = new Kind(type, full)
    // These are what a browser does by itself. What it says about it is on the tape, too, and the game hears it once.
    const el = target as HTMLElement
    const active = el === document.activeElement
    if (/^focus(in)?$/.test(type) && !active && !isWindow(el)) el.focus?.()
    if (/^(blur|focusout)$/.test(type) && active && !init.relatedTarget) el.blur()
    this.say(() => target.dispatchEvent(this.stamp(e, time)))
    this.remember(e)
  }
}
