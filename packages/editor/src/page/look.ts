// The creator's hands on the held game: a drag goes around what is under the pointer, the wheel comes closer to it,
// the right button or Shift moves to the side, and keys fly. A press that does not move is a click.
import { Vector3 } from 'three/src/math/Vector3.js'
import { FreeCamera } from './camera.ts'
import type { Stage } from './stage.ts'

/** A point of a surface, and the direction that it faces. */
export interface Spot {
  point: Vector3
  facing?: Vector3
}
export interface LookHost {
  /** What is under a point of the window, in the world. */
  under(x: number, y: number): Spot | undefined
  click(x: number, y: number): void
  moved(): void
  now(): number
}

/** So many pixels a hand moves in a click. */
const STILL = 4
/** With nothing to go by, things are this far away. */
const REACH = 8
const FLY: Record<string, [right: number, up: number, ahead: number]> = {
  KeyW: [0, 0, 1],
  KeyS: [0, 0, -1],
  KeyD: [1, 0, 0],
  KeyA: [-1, 0, 0],
  KeyE: [0, 1, 0],
  KeyQ: [0, -1, 0],
}

interface Drag {
  x: number
  y: number
  from: { x: number; y: number }
  side: boolean
  button: number
  going?: { camera: FreeCamera; around?: Spot }
}

export class Look {
  private readonly stage: Stage
  private readonly host: LookHost
  private drag?: Drag
  private readonly keys = new Set<string>()
  private fast = false
  private flown = 0
  private reach?: number
  /** What was found last, and whether the camera has moved since. */
  private last?: { x: number; y: number; at: [number, number]; spot?: Spot }
  private moved = false

  constructor(stage: Stage, host: LookHost) {
    this.stage = stage
    this.host = host
  }

  /** Back to where the game looks from. */
  home() {
    this.drag = undefined
    this.keys.clear()
    this.reach = this.last = undefined
    this.stage.free = undefined
  }

  handle(e: Event) {
    const p = e as PointerEvent
    const { type } = e
    if (type === 'pointermove') this.pull(p)
    else if (type === 'pointerdown' && !this.drag) {
      const { clientX: x, clientY: y, button } = p
      this.drag = { x, y, from: { x, y }, side: button !== 0 || p.shiftKey, button }
    } else if (type === 'pointercancel' || (type === 'pointerup' && this.drag?.button === p.button)) {
      const { drag } = this
      this.drag = undefined
      if (type === 'pointerup' && drag && !drag.going && !drag.side) this.host.click(drag.from.x, drag.from.y)
    } else if (type === 'wheel') this.wheel(e as WheelEvent)
    else if (type === 'keydown' || type === 'keyup') this.key(e as KeyboardEvent)
    else if (type === 'blur') this.keys.clear()
  }

  /** The wheel leaves in place what is under the pointer, and a hand that comes back to it means the same. */
  private under(x: number, y: number): Spot | undefined {
    const camera = this.camera()
    const { last } = this
    const at = last?.spot && camera?.project(last.spot.point)
    if (
      last &&
      camera &&
      (last.spot
        ? at && Math.hypot((at[0] - last.at[0]) * innerWidth, (at[1] - last.at[1]) * innerHeight) < 2
        : !this.moved)
    )
      if (Math.hypot(x - last.x, y - last.y) < 12) return last.spot
    const spot = this.host.under(x, y)
    this.moved = false
    this.last = { x, y, spot, at: (spot && camera?.project(spot.point)) ?? [0, 0] }
    return spot
  }

  private pull(p: PointerEvent) {
    const d = this.drag
    if (!d) return
    const { clientX: x, clientY: y } = p
    if (!p.buttons) {
      this.drag = undefined
      return
    }
    if (!d.going) {
      if (Math.hypot(x - d.from.x, y - d.from.y) <= STILL) return
      const around = this.under(d.from.x, d.from.y)
      const camera = this.camera()
      if (!camera) {
        this.drag = undefined
        return
      }
      if (around) this.reach = this.depth(camera, around.point)
      d.going = { camera, around }
    }
    const { camera, around } = d.going
    const { height, pixel } = this.lens(camera, around ? this.depth(camera, around.point) : this.far(camera))
    const dx = x - d.x
    const dy = y - d.y
    d.x = x
    d.y = y
    if (d.side) camera.move(-dx * pixel, dy * pixel)
    else if (around) this.orbit(camera, around, (2 * Math.PI * dx) / height, (2 * Math.PI * dy) / height)
    // The sky is taken by the hand and turned.
    else camera.turn(camera.at.clone(), (-dx * 2) / height, (-dy * 2) / height)
    this.went()
  }

  private orbit(camera: FreeCamera, { point, facing }: Spot, side: number, rise: number) {
    const stood = [camera.at.clone(), camera.turned.clone()] as const
    const out = (way: Vector3) => camera.at.clone().sub(point).normalize().dot(way)
    // A hand that holds on to the floor does not go below it. Without knowing what it holds, it stays above. A wall is
    // no floor: who goes around it to its back can still go up and down there.
    const level = facing && Math.abs(facing.dot(camera.up)) > 0.5
    const floor = facing ? (level ? facing : undefined) : out(camera.up) > 0 ? camera.up : undefined
    // Seen from far away it is nearly level with the eye. The way up is free from there, too.
    const least = floor ? Math.min(0.03, out(floor)) : 0
    camera.turn(point, side, rise)
    if (!floor || out(floor) > least) return
    camera.at.copy(stood[0])
    camera.turned.copy(stood[1])
    camera.turn(point, side, 0)
  }

  private wheel(e: WheelEvent) {
    const lines = e.deltaMode ? 16 : 1
    const by = Math.exp(Math.min(120, Math.max(-120, e.deltaY * lines)) * 0.002)
    const under = this.under(e.clientX, e.clientY)
    const camera = this.camera()
    if (!camera) return
    if (under) {
      camera.near(under.point, by)
      this.reach = this.depth(camera, under.point)
    } else camera.move(0, 0, (1 - by) * this.far(camera))
    this.went()
  }

  private key(e: KeyboardEvent) {
    this.fast = e.shiftKey
    if (e.type === 'keyup') this.keys.delete(e.code)
    else if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && FLY[e.code] && this.camera()) {
      if (!this.keys.size) this.flown = this.host.now()
      this.keys.add(e.code)
    }
  }

  private went() {
    this.moved = true
    this.host.moved()
  }

  /** Runs on each of the screen's frames while the game is held. */
  frame() {
    const now = this.host.now()
    const camera = this.keys.size ? this.camera() : undefined
    const passed = Math.min(0.1, (now - this.flown) / 1000)
    this.flown = now
    if (!camera) return
    const step = passed * this.far(camera) * (this.fast ? 3 : 1)
    for (const k of this.keys) {
      const [right, up, ahead] = FLY[k]!
      camera.move(right * step, up * step, ahead * step)
    }
    this.went()
  }

  /** The free camera. It starts where the game's own one stands. */
  camera(): FreeCamera | undefined {
    const view = this.stage.free ? undefined : this.stage.main()
    if (view) this.stage.free = new FreeCamera(view)
    return this.stage.free
  }

  private depth(camera: FreeCamera, point: Vector3) {
    return Math.max(0.01, camera.depth(point))
  }

  /** How far away things are. The end of a long street in the middle is no reason to rush past what stands in it, so it
   *  is measured further down. */
  private far(camera: FreeCamera) {
    if (this.reach === undefined) {
      const under = this.under(innerWidth / 2, innerHeight * 0.75)
      this.reach = under ? this.depth(camera, under.point) : REACH
    }
    return this.reach
  }

  /** The height of the picture on the window, and how large one of its pixels is in the world, so far away. */
  private lens(camera: FreeCamera, depth: number) {
    const { view } = camera
    const height = (view.renderer.domElement.getBoundingClientRect().height || innerHeight) * view.area.h
    const tall = 2 / Math.abs(view.camera.projectionMatrix.elements[5] || 1)
    return { height, pixel: (tall * (camera.flat ? 1 / camera.zoom : depth)) / height }
  }
}
