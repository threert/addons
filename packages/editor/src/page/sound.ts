// The game's sound: it stops while the game is held, and goes on with it. While a tape is played nothing is heard, but
// the game must not notice: many a game decides by the state of its sound what it does next.

/** Everything that takes a time on the sound's clock, and which of its arguments that is. */
const TIMED: [object: string, method: string, argument: number][] = [
  ['AudioParam', 'setValueAtTime', 1],
  ['AudioParam', 'linearRampToValueAtTime', 1],
  ['AudioParam', 'exponentialRampToValueAtTime', 1],
  ['AudioParam', 'setTargetAtTime', 1],
  ['AudioParam', 'setValueCurveAtTime', 1],
  ['AudioParam', 'cancelScheduledValues', 0],
  ['AudioParam', 'cancelAndHoldAtTime', 0],
  ['AudioScheduledSourceNode', 'start', 0],
  ['AudioScheduledSourceNode', 'stop', 0],
  ['AudioBufferSourceNode', 'start', 0],
]

type Fn = (this: unknown, ...args: unknown[]) => unknown
const wrap = (object: object | undefined, method: string, make: (real: Fn) => Fn) => {
  const own = object as Record<string, Fn> | undefined
  if (own && Object.hasOwn(own, method)) own[method] = make(own[method]!)
}

export class Sound {
  private readonly contexts = new Set<AudioContext>()
  private readonly media = new Set<HTMLMediaElement>()
  private stopped: AudioContext[] = []
  private paused: HTMLMediaElement[] = []
  private animations: Animation[] = []
  /** On a tape. */
  private quiet = false
  private readonly started = new Map<AudioScheduledSourceNode, 'on' | 'stopped'>()
  /** How far the clock that the game sees is ahead of the real one since the tape, in seconds. */
  private ahead = 0
  private now = () => 0
  private readonly rest = window.AudioContext?.prototype.suspend
  /** The game puts sounds together ahead of time. Nobody hears that, and they have clocks of their own. */
  private readonly offline = new Set<BaseAudioContext>()

  constructor() {
    const sound = this
    const { AudioContext: Real } = window
    if (Real) {
      window.AudioContext = new Proxy(Real, {
        construct(_, args, target) {
          const context = Reflect.construct(Real, args, target) as AudioContext
          sound.contexts.add(context)
          if (sound.quiet) sound.silence(context)
          return context
        },
      })
      const own = window as { webkitAudioContext?: typeof AudioContext }
      if (own.webkitAudioContext) own.webkitAudioContext = window.AudioContext
    }
    const { OfflineAudioContext: Offline } = window
    if (Offline) {
      window.OfflineAudioContext = new Proxy(Offline, {
        construct(_, args, target) {
          const context = Reflect.construct(Offline, args, target) as OfflineAudioContext
          sound.offline.add(context)
          return context
        },
      })
      wrap(
        Offline.prototype,
        'startRendering',
        real =>
          function (...args) {
            sound.offline.delete(this as OfflineAudioContext)
            return real.apply(this, args)
          },
      )
    }
    wrap(
      HTMLMediaElement.prototype,
      'play',
      real =>
        function (...args) {
          sound.media.add(this as HTMLMediaElement)
          if (!sound.quiet) return real.apply(this, args)
          sound.paused.push(this as HTMLMediaElement)
          return Promise.resolve()
        },
    )
    wrap(
      HTMLMediaElement.prototype,
      'pause',
      real =>
        function (...args) {
          if (sound.quiet) sound.paused = sound.paused.filter(m => m !== this)
          return real.apply(this, args)
        },
    )
  }

  hold() {
    const running = [...this.contexts].filter(c => c.state === 'running')
    for (const c of running) void c.suspend()
    this.stopped = [...new Set([...this.stopped, ...running])]
    for (const m of new Set([...this.media, ...document.querySelectorAll<HTMLMediaElement>('audio, video')]))
      if (!m.paused) {
        m.pause()
        this.paused.push(m)
      }
    // Style sheets have a clock of their own.
    for (const a of document.getAnimations())
      if (a.playState === 'running') {
        a.pause()
        this.animations.push(a)
      }
  }

  go() {
    for (const c of this.stopped) if (c.state !== 'closed') void c.resume()
    for (const m of new Set(this.paused)) void m.play().catch(() => {})
    for (const a of this.animations) if (a.playState === 'paused') a.play()
    this.stopped = []
    this.paused = []
    this.animations = []
  }

  private silence(context: AudioContext) {
    this.stopped.push(context)
    void this.rest.call(context)
  }

  /** Minutes of a game go by in seconds. Nothing is heard, and the sound's clock goes with the game's. */
  hush(now: () => number) {
    this.quiet = true
    this.now = now
    const sound = this
    const base = BaseAudioContext.prototype
    for (const name of ['state', 'currentTime'] as const) {
      const real = Object.getOwnPropertyDescriptor(base, name)!
      Object.defineProperty(base, name, {
        ...real,
        get() {
          const own = real.get!.call(this)
          if (!(this instanceof AudioContext)) return own
          if (name === 'state')
            return sound.quiet && own !== 'closed'
              ? sound.stopped.includes(this)
                ? 'running'
                : 'suspended'
              : own
          return sound.quiet ? sound.now() / 1000 : own + sound.ahead
        },
      })
    }
    for (const name of ['resume', 'suspend'])
      wrap(
        AudioContext.prototype,
        name,
        real =>
          function (...args) {
            if (!sound.quiet) return real.apply(this, args)
            sound.stopped = sound.stopped.filter(c => c !== this)
            if (name === 'resume') sound.stopped.push(this as AudioContext)
            return Promise.resolve()
          },
      )
    for (const [object, method, n] of TIMED)
      wrap(
        (window as unknown as Record<string, { prototype: object }>)[object]?.prototype,
        method,
        real =>
          function (...args) {
            // A parameter does not say whose it is.
            const { context } = this as Partial<AudioNode>
            if (context ? !(context instanceof AudioContext) : sound.offline.size)
              return real.apply(this, args)
            // At one moment there can be no curve. What it ends with is what counts.
            if (sound.quiet && method === 'setValueCurveAtTime')
              return (this as AudioParam).setValueAtTime(Array.from(args[0] as number[]).at(-1) ?? 0, 0)
            const source = this as AudioScheduledSourceNode
            if (sound.quiet && method === 'start') sound.started.set(source, 'on')
            if (sound.quiet && method === 'stop' && sound.started.has(source))
              sound.started.set(source, 'stopped')
            if (typeof args[n] === 'number') args[n] = sound.quiet ? 0 : Math.max(0, args[n] - sound.ahead)
            return real.apply(this, args)
          },
      )
  }

  /** Whatever was a short sound on the way is over. What goes round and round, such as music, starts with the game. */
  unhush() {
    const [first] = this.contexts
    const seen = this.now() / 1000
    this.quiet = false
    this.ahead = 0
    if (first) this.ahead = seen - first.currentTime
    for (const [node, state] of this.started)
      if (state === 'stopped' || ('buffer' in node && !(node as AudioBufferSourceNode).loop))
        try {
          node.disconnect()
        } catch {
          // It was never connected.
        }
    this.started.clear()
    this.paused = this.paused.filter(m => m.loop)
  }
}
