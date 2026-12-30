// Runs before the first script of the game, in the game's own page, and only when the editor has opened that page.
// It takes the clock, the input and three.js in hand. The game's files know nothing of it.
import type { Camera, PerspectiveCamera } from 'three/webgpu'
import type {
  FromGame,
  Moment,
  Near,
  Pack,
  Shown,
  Signs,
  Stand,
  Start,
  Tape,
  ToGame,
  Tried,
  Triple,
} from '../messages.ts'
import { Input, reaches } from './input.ts'
import { FreeCamera } from './camera.ts'
import { Look } from './look.ts'
import { Made, OWN } from './made.ts'
import { type Hit, Picker } from './pick.ts'
import { over, wordsOf } from './over.ts'
import { modelOf } from './shape.ts'
import { Sound } from './sound.ts'
import { Stage } from './stage.ts'
import { Stores, deafen } from './store.ts'
import { MEANT, playBack } from './tape.ts'
import { type Browser, Time, dateOf, randomFrom } from './time.ts'
import { tryOut } from './trial.ts'
import { Vector3 } from 'three/src/math/Vector3.js'
import { Matrix4 } from 'three/src/math/Matrix4.js'
import { Quaternion } from 'three/src/math/Quaternion.js'

declare global {
  interface Window {
    __threertEditor?: Start
  }
}

/** A tape of more steps than this is not kept: it would take longer to play than to get there by hand. */
const MOST_STEPS = 500_000
/** To see who asks for a random number takes a few millionths of a second. So many times in a frame, that is little.
 *  Other steps, such as the game's start, may take longer. */
const CLOSELY = 1000
const LOADING = 30_000
/** The wide side of a picture for the agent, and the side of a piece around a click. */
const WIDE = 1536
const PIECE = 480
/** So many pixels of a piece are one of the page. */
const LARGER = 2
/** Many a game makes its picture out of the last ones. After so many it is as sharp as it gets. On a slow computer, so
 *  many milliseconds have to do. */
const SHARP = 32
/** So often what a style sheet moves is brought up to date on a tape, in milliseconds of the game. */
const MOMENT = 250
const SHARPENING = 1500

const start = window.__threertEditor
delete window.__threertEditor
// A page within the game's page is the game's own affair.
if (start && window.parent !== window && window.parent === window.top) take(start)

function take({ editor, tape, play, spots = [], store: given }: Start) {
  const real = {
    now: performance.now.bind(performance),
    frame: requestAnimationFrame.bind(window),
    after: setTimeout.bind(window),
    cancel: clearTimeout.bind(window),
    random: Math.random,
    error: console.error.bind(console),
  }
  const tell = (m: FromGame) => window.parent.postMessage(m, editor)
  const page = location.pathname + location.search + location.hash

  const stage = new Stage()

  // ---- Time and chance ----
  const browser: Browser = {
    now: real.now,
    epoch: performance.timeOrigin,
    frame: f => real.frame(f),
    after: (f, ms) => real.after(f, ms) as unknown as number,
    cancel: real.cancel,
    report: e => reportError(e),
  }
  const time = new Time(browser)
  const seed = tape?.seed ?? Math.floor(real.random() * 2 ** 32)
  if (tape) time.epoch = tape.epoch
  const chance = randomFrom(seed)
  let chances = 0
  performance.now = () => time.now()
  window.Date = dateOf(Date, () => time.epoch + time.now())
  // What three.js draws and names with them are none of the game's numbers. With one object more in the game, all that is
  // placed by chance after it would stand somewhere else.
  let closely = 0
  Math.random = () => {
    const close = time.idle || closely < (time.framing ? CLOSELY : LOADING)
    if (stage.drawing || ((made.learning || close) && isOther(made.learning))) return real.random()
    closely++
    chances++
    return chance()
  }
  const own = window as unknown as Record<string, unknown>
  own.requestAnimationFrame = time.requestFrame
  own.cancelAnimationFrame = time.cancelFrame
  own.setTimeout = time.setTimer(false)
  own.setInterval = time.setTimer(true)
  own.clearTimeout = own.clearInterval = time.clearTimer
  if ('requestIdleCallback' in window) {
    const idle = time.setTimer(false)
    own.requestIdleCallback = (f: IdleRequestCallback) =>
      idle(() => f({ didTimeout: false, timeRemaining: () => 8 }), 1)
    own.cancelIdleCallback = time.clearTimer
  }

  // ---- What the page keeps between visits ----
  const stores = new Stores(tape?.store ?? given)
  // What it plays for the agent leaves nothing there, from the first step of the tape on.
  if (given || (tape && play)) deafen()
  const store = stores.kept()

  // ---- three.js ----
  const made = new Made(real.now)
  stage.onScene = s => made.watch(s)
  const tools = ((window as { __THREE_DEVTOOLS__?: EventTarget }).__THREE_DEVTOOLS__ ??= new EventTarget())
  tools.addEventListener('observe', e => {
    const { detail } = e as CustomEvent
    if (detail?.load && detail.manager) made.loader(detail)
    else stage.observe(detail)
  })
  const picker = new Picker(stage, made)
  const sound = new Sound()

  time.drawing = () => stage.drawing
  time.loading = () => document.readyState !== 'complete' && !begun?.[0]

  // ---- The tape ----
  const signs: Tape['signs'] = []
  const files: NonNullable<Tape['files']> = []
  const rests: number[] = []
  // What a model holds within itself has another address each time.
  made.arrived = (url, asked) => /^(blob|data):/.test(url) || files.push([time.steps.length, url, asked])
  made.steps = () => time.steps.length
  if (tape?.files) {
    made.due = new Map(tape.files.map(([, url]) => [url, []]))
    for (const [place, [step, url, asked]] of tape.files.entries())
      made.due.get(url)!.push({ place, step, asked })
  }
  time.before = () => {
    stage.settle()
    closely = 0
    if (!time.waiting) rests.push(time.steps.length)
    const [, objects = 0, drawn = 0, heard = 0] = signs.at(-1) ?? []
    if (made.count !== objects || chances !== drawn || ears !== heard)
      signs.push([time.steps.length, made.count, chances, ears])
    if (time.steps.length > MOST_STEPS) time.recording = false
  }
  time.after = () => stage.settle()

  // ---- Holding the game ----
  /** What was clicked, by the number of the mark. The sky has a pixel only. */
  const pins = new Map<number, { hit?: Hit; x: number; y: number }>()
  let roamed = false
  /** So many steps have led here when the tape was over. */
  let came: number | undefined
  /** The free camera stands where a tape has put it, and the creator has not touched it since. */
  let placed = false
  /** So many times the picture has to be drawn again, and whether the camera has moved. */
  let stale = 0
  let moved = false
  /** Many a game hides the pointer. */
  const pointer = new CSSStyleSheet()
  pointer.replaceSync('* { cursor: crosshair !important }')
  const aim = (on: boolean) =>
    (document.adoptedStyleSheets = [
      ...document.adoptedStyleSheets.filter(s => s !== pointer),
      ...(on ? [pointer] : []),
    ])
  let next = 1
  let going = false
  /** The agent plays, and no hand gets to the game. To be called when the window gets out of sight, or back. */
  let trying: (() => void) | undefined
  const sharpen = (times = SHARP) => {
    const late = real.now() + SHARPENING
    for (let i = 0; i < times && real.now() < late; i++) stage.repeat()
  }

  window.addEventListener('resize', () => (stale = SHARP))
  const input = new Input({
    toggle: () => (time.returning || trying ? undefined : time.held ? void go() : hold()),
    look: e => {
      if (trying) e.type === 'visibilitychange' && trying()
      else if (!time.returning) look.handle(e)
    },
    heard: event => time.heard(event),
    now: () => time.now(),
  })
  /** In how many places the game listens for a hand. A click that comes before it does would be lost. */
  let ears = 0
  /** The signs when the page's scripts had run and nothing that they fetch had come. What an edit has added until then is
   *  no sign of something loaded. */
  let begun: Signs | undefined
  const begin = () => (begun = [made.count, chances, ears])
  document.addEventListener('DOMContentLoaded', begin)
  // Many a game waits for the graphics card before it builds anything.
  made.first = () => begun && queueMicrotask(begin)
  const { addEventListener: listen } = EventTarget.prototype
  EventTarget.prototype.addEventListener = function (type: string, ...rest) {
    if (MEANT.test(type)) ears++
    return listen.call(this, type, ...rest)
  }
  const look: Look = new Look(stage, {
    now: real.now,
    under: (x, y) => {
      const camera = look.camera()
      const { point, facing } = (camera && picker.spot(camera, x, y, true)) ?? {}
      return point && { point, facing }
    },
    moved: () => {
      if (!roamed || placed) tell({ is: 'free', roamed: (roamed = true) })
      placed = false
      moved = true
    },
    click,
  })

  function hold() {
    if (time.held || time.returning) return
    // The editor could not be seen behind it.
    if (document.fullscreenElement) void document.exitFullscreen()
    stage.settle()
    time.hold()
    input.hold()
    sound.hold()
    aim(true)
    // A picture in motion comes to rest.
    stale = SHARP
    tell({ is: 'held' })
    marks()
  }

  async function go() {
    if (!time.held || time.returning || going) return
    going = true
    home()
    await input.relock()
    going = false
    // A key may have flown on meanwhile.
    home()
    pins.clear()
    marks()
    aim(false)
    sound.go()
    // The clock first: what the creator has let go of meanwhile is let go of now.
    time.go()
    input.go()
    tell({ is: 'going' })
  }

  function home() {
    look.home()
    // Passes that look back at earlier pictures find the game's own again.
    if (roamed) {
      sharpen()
      tell({ is: 'free', roamed: (roamed = false) })
    }
    marks()
  }

  time.whileHeld = () => {
    look.frame()
    if (moved) stale = SHARP
    if (!stale) return
    stale--
    stage.repeat()
    if (moved) marks()
    moved = false
  }

  function click(x: number, y: number) {
    const n = next++
    const camera = look.camera()
    // Without a picture of three.js, the pixel still says where.
    const found = camera && picker.pin(camera, x, y, n)
    const element = over(x, y, camera?.view.renderer.domElement)
    pins.set(n, { hit: element ? undefined : found?.hits[0], x, y })
    tell({
      is: 'pin',
      pin: { ...(found?.pin ?? { n, pixel: [x / innerWidth, y / innerHeight], things: [] }), element },
      picture: piece(n, x, y),
    })
    marks()
    restore()
  }

  /** Where the marks are on the window, from where the creator looks now. */
  function places(): { n: number; x: number; y: number }[] {
    const view = stage.main()
    const camera = stage.free ?? (pins.size && view ? new FreeCamera(view) : undefined)
    const box = view?.renderer.domElement.getBoundingClientRect()
    return [...pins].flatMap(([n, { hit, x, y }]) => {
      if (!hit || !camera || !box) return [{ n, x, y }]
      const p = camera.project(hit.point)
      return p ? [{ n, x: box.left + p[0] * box.width, y: box.top + p[1] * box.height }] : []
    })
  }

  const marks = () => tell({ is: 'marks', pins: places() })

  /** How many pixels the game draws for one of the page. */
  function fine(): number {
    const canvas = stage.main()?.renderer.domElement
    const { width } = canvas?.getBoundingClientRect() ?? {}
    return Math.min(Math.max(1, width ? canvas!.width / width : devicePixelRatio), LARGER)
  }

  /** What is around a place. If the game shows less there than the agent can see, it is drawn larger. */
  function piece(n: number, x: number, y: number): string | undefined {
    const camera = look.camera()
    const by = LARGER / fine()
    if (!camera || by === 1) return picture([{ n, x, y }], { x, y })
    const box = camera.view.renderer.domElement.getBoundingClientRect()
    camera.glass = { x: (x - box.left) / box.width, y: (y - box.top) / box.height, by }
    try {
      return picture([{ n, x, y }], { x, y })
    } finally {
      camera.glass = undefined
    }
  }

  /** The picture from somewhere else. */
  function from(at: Triple, to: Triple): string | undefined {
    const view = stage.main()
    if (!view) return
    const { free } = stage
    const camera = new FreeCamera(view)
    camera.at.fromArray(at)
    const goal = new Vector3(...to)
    camera.turned.setFromRotationMatrix(new Matrix4().lookAt(camera.at, goal, camera.up))
    const far = camera.at.distanceTo(goal)
    // Without perspective only the zoom comes closer: the picture is as high as the thing is far away.
    if (camera.flat) camera.zoom = 2 / (Math.abs(view.camera.projectionMatrix.elements[5]!) * far)
    // What is small and close by would be before the near plane of many a game.
    if (far / 10 < (view.camera as PerspectiveCamera).near) camera.cut = far / 10
    stage.free = camera
    try {
      return picture([])
    } finally {
      stage.free = free
    }
  }

  /** The creator's own view is there again, after pictures that are only for the agent. */
  function restore() {
    stage.repeat()
    stale = SHARP
  }

  /** What the creator had pointed at, as far as it is in sight now, and what the agent wants to look at. */
  function near(): Near[] {
    const out = spots.flatMap(({ n, point, from: at }) => {
      const other = at && from(at, point)
      if (at) return other ? [{ n, picture: other }] : []
      const camera = look.camera()
      const box = camera?.view.renderer.domElement.getBoundingClientRect()
      const [x = -1, y = -1] = camera?.project(new Vector3(...point)) ?? []
      if (!box || Math.min(x, y, 1 - x, 1 - y) < 0) return []
      const picture = piece(n, box.left + x * box.width, box.top + y * box.height)
      return picture ? [{ n, picture }] : []
    })
    if (spots.length) restore()
    return out
  }

  /** The game's picture for the agent, with the clicked places on it. `around`: only a piece of it. */
  function picture(
    marked: { n: number; x: number; y: number }[],
    around?: { x: number; y: number },
  ): string | undefined {
    if (stage.main()) sharpen(around ? SHARP / 2 : SHARP)
    const by = around ? fine() : Math.min(fine(), WIDE / innerWidth)
    const from = (at: number, whole: number) => Math.max(0, Math.min(at - PIECE / by / 2, whole - PIECE / by))
    const [left, top] = around ? [from(around.x, innerWidth), from(around.y, innerHeight)] : [0, 0]
    const sheet = document.createElement('canvas')
    sheet.width = around ? PIECE : Math.round(innerWidth * by)
    sheet.height = around ? PIECE : Math.round(innerHeight * by)
    const paper = sheet.getContext('2d')!
    paper.setTransform(by, 0, 0, by, -left * by, -top * by)
    for (const c of document.querySelectorAll('canvas')) {
      const box = c.getBoundingClientRect()
      if (box.width && box.height && c.width && c.height)
        paper.drawImage(c, box.left, box.top, box.width, box.height)
    }
    for (const { n, x, y } of marked) {
      paper.lineWidth = 3
      paper.strokeStyle = '#fff'
      paper.fillStyle = '#e6007a'
      paper.beginPath()
      paper.arc(x, y, 5, 0, 2 * Math.PI)
      paper.stroke()
      paper.fill()
      paper.beginPath()
      paper.arc(x + 20, y - 20, 13, 0, 2 * Math.PI)
      paper.stroke()
      paper.fill()
      paper.fillStyle = '#fff'
      paper.font = 'bold 16px sans-serif'
      paper.textAlign = 'center'
      paper.textBaseline = 'middle'
      paper.fillText(String(n), x + 20, y - 20)
    }
    try {
      return sheet.toDataURL('image/jpeg', 0.85)
    } catch {
      // A picture from another site is in it. The browser keeps such a canvas to itself.
      return
    }
  }

  // ---- For the agent ----
  const shown = () => wordsOf(document.body).slice(0, 400)
  const triple = (v: Vector3): [number, number, number] =>
    [v.x, v.y, v.z].map(n => Math.round(n * 1000) / 1000) as never
  function placeOf(camera: Camera | undefined): number[] | undefined {
    return camera?.matrixWorld.elements.slice(12, 15)
  }
  function standOf({ matrixWorld }: Camera): Stand {
    const ahead = new Vector3(0, 0, -1).transformDirection(matrixWorld as never)
    return { at: triple(new Vector3().setFromMatrixPosition(matrixWorld as never)), ahead: triple(ahead) }
  }

  function moment(): Moment {
    const view = stage.main()
    const camera = stage.free ?? undefined
    const at = new Vector3()
    const ahead = new Vector3(0, 0, -1)
    const right = new Vector3(1, 0, 0)
    if (camera) {
      at.copy(camera.at)
      ahead.copy(camera.axis(0, 0, -1))
      right.copy(camera.axis(1, 0, 0))
    } else if (view) {
      at.setFromMatrixPosition(view.camera.matrixWorld as never)
      for (const v of [ahead, right]) v.transformDirection(view.camera.matrixWorld as never)
    }
    const kinds = new Map<string, number>()
    view?.scene.traverse(o => void kinds.set(o.type, (kinds.get(o.type) ?? 0) + 1))
    const top = view?.scene.children.slice(0, 40).map(o => o.name || o.type) ?? []
    return {
      seconds: Math.round(time.now() / 100) / 10,
      camera: view && {
        at: triple(at),
        ahead: triple(ahead),
        right: triple(right),
        angle: Math.round((view.camera as { fov?: number }).fov ?? 0) || undefined,
      },
      roamed,
      own: roamed && view ? standOf(view.camera) : undefined,
      scene: `${[...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}. At the top: ${top.join(', ')}`,
      words: shown(),
    }
  }

  function record(): Tape | undefined {
    if (!time.recording) return
    const { free } = stage
    const own = { free: roamed && free ? [...free.at, ...free.turned] : undefined, zoom: free?.zoom }
    const end = { time: time.now(), game: placeOf(stage.main()?.camera), ...own }
    // As long as nobody plays on, the way here is the one that was given. This game may have left out some of it that
    // the next one has again.
    if (tape && time.steps.length === came) return { ...tape, end: { ...(tape.end ?? end), ...own } }
    return {
      page,
      seed,
      epoch: time.epoch,
      store,
      steps: time.steps,
      signs,
      files,
      begun,
      rests: time.waiting ? rests : [...rests, time.steps.length],
      end,
    }
  }

  /** What was clicked and is made in code, as model files. */
  async function models(): Promise<Pack['models']> {
    const out: Pack['models'] = {}
    for (const [n, { hit }] of pins) {
      if (!hit || made.fileOf(hit.object)) continue
      // Some things can't be written down. The agent does without.
      const model = await modelOf(hit.object, hit.instance).catch(() => undefined)
      if (model) out[n] = model
    }
    return out
  }

  async function pack(shapes: boolean, whole: boolean, close: boolean): Promise<Pack> {
    // On the way to that moment, and when the agent plays on from there, the way is still the one that was given.
    if (whole && (time.returning || trying)) return { moment: moment(), tape, models: {} }
    // The tape ends here. The game that is there now is about to go.
    if (whole) hold()
    const out = { moment: moment(), tape: whole ? record() : undefined, picture: picture(places()) }
    return { ...out, near: close ? near() : undefined, models: shapes ? await models() : {} }
  }

  // ---- The editor's page ----
  window.addEventListener(
    'message',
    e => {
      if (e.source !== window.parent || e.origin !== editor) return
      e.stopImmediatePropagation()
      const m = e.data as ToGame
      if (m.do === 'hold') hold()
      else if (m.do === 'go') void go()
      else if (m.do === 'home') home()
      else if (m.do === 'pack')
        void pack(!!m.models, !!m.tape, !!m.near).then(p => tell({ is: 'pack', pack: p, whole: !!m.tape }))
      else if (m.do === 'unpin') {
        if (m.n === undefined) pins.clear()
        else pins.delete(m.n)
        next = m.next ?? next
        marks()
      }
    },
    true,
  )

  // ---- What goes wrong in the game ----
  const wrong = (text: string) => tell({ is: 'error', text: text.slice(0, 600) })
  // Vite would put each file that the agent saves into the running game. That one is loaded again when the change is whole.
  const Socket = window.WebSocket
  window.WebSocket = new Proxy(Socket, {
    construct(_, [url, kinds, ...rest], target) {
      const socket = Reflect.construct(Socket, [url, kinds, ...rest], target) as WebSocket
      if (kinds === 'vite-hmr')
        socket.addEventListener('message', e => {
          const { type, path, triggeredBy, err } = JSON.parse(e.data)
          // One for all pages, without a file that has brought it about, is about a package that is new to it.
          const saved = type === 'full-reload' && (triggeredBy || path !== '*')
          if (type === 'error') wrong(err?.message ?? 'Vite could not serve a file.')
          else if (type !== 'update' && type !== 'prune' && !saved) return
          e.stopImmediatePropagation()
        })
      return socket
    },
  })
  window.addEventListener(
    'error',
    e => {
      if (e.message) wrong(`${e.message} (${e.filename}:${e.lineno}:${e.colno})`)
      else if (e.target && e.target !== window) wrong(`Could not load ${(e.target as HTMLImageElement).src}`)
    },
    true,
  )
  const pads = navigator.getGamepads?.bind(navigator)
  if (pads) navigator.getGamepads = () => (time.held || time.returning || trying ? [] : pads())
  window.addEventListener('unhandledrejection', e => wrong(`Nothing handles: ${e.reason?.stack ?? e.reason}`))
  console.error = (...args) => {
    real.error(...args)
    wrong(args.map(a => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(' '))
  }

  // ---- Back to where the creator was ----
  if (tape)
    back(tape).catch(e => {
      wrong(`The editor could not bring the game back: ${(e as Error)?.stack ?? e}`)
      time.end()
      input.hold()
      tell({ is: 'held' })
      tell({ is: 'back', missed: 0 })
    })
  else tell({ is: 'here', back: false })

  async function back(tape: Tape) {
    let life = 0
    new PerformanceObserver(list => (life += list.getEntries().length)).observe({
      type: 'resource',
      buffered: true,
    })
    const channel = new MessageChannel()
    let wake: (() => void) | undefined
    channel.port1.onmessage = () => wake?.()
    const turn = () =>
      new Promise<void>(done => {
        wake = done
        channel.port2.postMessage(0)
      })
    const frame = () => new Promise<void>(done => real.frame(() => done()))
    const show = (): Shown => ({ picture: picture([]), words: shown() })
    /** What fades and slides by a style sheet has its own clock, and on a tape it would lag behind the game's. */
    const began = new WeakMap<Animation, number>()
    let overtaken = 0
    const overtake = () => {
      overtaken = time.last
      for (const a of document.getAnimations()) {
        const from = began.get(a) ?? overtaken
        began.set(a, from)
        const { endTime = Infinity } = a.effect?.getComputedTiming() ?? {}
        const passed = (overtaken - from) * a.playbackRate
        if (a.playState !== 'running' || !(a.playbackRate > 0)) continue
        try {
          if (passed >= Number(endTime)) a.finish()
          else a.currentTime = passed
        } catch {
          // It goes by something else than time, such as how far the page is scrolled.
        }
      }
    }
    time.begin(tape.steps[0]!)
    // Only the tape speaks to the game now.
    input.held = true
    sound.hush(() => time.last)
    tell({ is: 'here', back: true })
    const { through, missed } = await playBack(tape, {
      repeat: step => {
        time.repeat(step, (event, at) => input.hear(event, at))
        if (time.last - overtaken > MOMENT) overtake()
      },
      ready: step =>
        step[0] === 1 ? time.rings(step[1], step[3]) : step[0] === 2 ? reaches(step[3]) : time.waiting,
      begun: () => document.readyState === 'complete',
      signs: () =>
        [made.count, chances, ears].map(
          (n, i) => n - Math.max(0, (begun?.[i] ?? 0) - (tape.begun ?? begun ?? [])[i]!),
        ) as Signs,
      coming: () => made.coming,
      hand: (step, all) => made.hand(step, all),
      left: () => time.left,
      stray: (by, soon, ahead) => time.stray(by, soon, ahead),
      life: () => life + document.readyState.length + made.held,
      draw: on => (stage.skip = !on),
      progress: part => tell({ is: 'returning', part }),
      turn,
      sleep: ms => new Promise(done => real.after(done, ms)),
      frame,
      now: real.now,
    }).catch(e => {
      wrong(`The editor could not play the tape: ${(e as Error)?.stack ?? e}`)
      return { through: 0, missed: 0 }
    })
    const whole = through === tape.steps.length
    await made.over()
    stage.skip = false
    overtake()
    stage.settle()
    time.end(whole ? tape.end?.time : undefined)
    came = time.steps.length
    const { game, free, zoom } = tape.end ?? {}
    const now = placeOf(stage.main()?.camera)
    // A start screen may have no camera yet.
    const off = !whole || (game && !now) ? undefined : Math.hypot(...(game ?? []).map((v, i) => v - now![i]!))
    /** Where the creator had flown to. */
    const fly = () => {
      const camera = free && look.camera()
      if (!camera) return
      camera.at.fromArray(free)
      camera.turned.copy(new Quaternion().fromArray(free, 3))
      camera.zoom = zoom ?? 1
      roamed = placed = true
      stage.repeat()
      stale = SHARP
      tell({ is: 'free', roamed })
    }
    if (whole && play) {
      const tried: Tried[] = []
      let first: Shown = {}
      const finish = () => tell({ is: 'back', off, missed, trial: { ...first, tried } })
      // Some games load themselves again when the player dies.
      listen.call(window, 'pagehide', finish)
      tell({ is: 'trying' })
      time.recording = false
      fly()
      first = { ...show(), near: near() }
      home()
      // In a window out of sight, the game would get no frames, but its timers would ring.
      const go = () => (document.hidden ? time.hold() : time.go())
      trying = go
      input.try()
      go()
      await tryOut(
        play,
        {
          press: (code, on, again) => input.press(code, on, again),
          stand() {
            const camera = stage.main()?.camera
            return camera && standOf(camera)
          },
          show() {
            time.hold()
            const seen = show()
            go()
            return seen
          },
          ...{ frame, now: () => time.clock },
        },
        tried,
      ).catch(e => wrong(`The editor could not play on: ${(e as Error)?.stack ?? e}`))
      trying = () => {}
      window.removeEventListener('pagehide', finish)
      time.hold()
      return finish()
    }
    // A game that has come to somewhere else must not write over what the player has really reached.
    if (off === undefined) deafen()
    else stores.real()
    input.hold()
    sound.unhush()
    sound.hold()
    aim(true)
    fly()
    tell({ is: 'held' })
    tell({ is: 'back', off, missed })
  }
}

/** Where a three.js without names of its own asks for random numbers. */
const others = new Set<string>()
/** Whether it is three.js that asks for a random number, to name an object with, or this script itself. */
function isOther(learning: boolean): boolean {
  const { stackTraceLimit } = Error
  Error.stackTraceLimit = 3
  const { stack } = new Error()
  Error.stackTraceLimit = stackTraceLimit
  // After the word "Error", this function and Math.random.
  const who = stack?.split('\n')[3] ?? ''
  if (learning) others.add(who)
  return who.includes('generateUUID') || who.includes(OWN) || others.has(who)
}
