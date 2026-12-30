// What the game draws. three.js tells every page's developer tools about its renderers and scenes, whichever copy of it
// a game brings, so nothing of the game has to change. The last picture can be drawn again from another place while the
// game is held.
import type { Camera, Light, Material, Mesh, Object3D, Scene } from 'three/webgpu'
import { Color } from 'three/src/math/Color.js'
import { Vector2 } from 'three/src/math/Vector2.js'
import { Vector4 } from 'three/src/math/Vector4.js'
import type { FreeCamera } from './camera.ts'

/** What three.js keeps to itself, in whatever form it has in the game's release. */
// biome-ignore lint/suspicious/noExplicitAny: there are no types for it, and they would hold for one release only.
export type Inner = any

/** Either renderer of three.js. What only one of them has is optional. */
export interface Renderer {
  isWebGPURenderer?: boolean
  domElement: HTMLCanvasElement
  render(scene: Object3D, camera: Camera): void
  renderAsync?(scene: Object3D, camera: Camera): Promise<void>
  init?(): Promise<unknown>
  _initialized?: boolean
  _renderScene?(scene: Object3D, camera: Camera, ...rest: unknown[]): unknown
  _nodes?: { nodeFrame?: { update?(): void; time: number; deltaTime: number; lastTime?: number } }
  getRenderTarget(): Target | null
  setRenderTarget(target: Target | null, face?: number, level?: number): void
  getActiveCubeFace?(): number
  getActiveMipmapLevel?(): number
  /** In the units of the viewport. Its element may be larger or smaller on the page. */
  getSize(v: Vector2): Vector2
  getViewport(v: Vector4): Vector4
  setViewport(v: Vector4): void
  getScissor(v: Vector4): Vector4
  setScissor(v: Vector4): void
  getScissorTest(): boolean
  setScissorTest(on: boolean): void
  getClearColor(c: Color): Color
  getClearAlpha(): number
  setClearColor(c: Color, alpha: number): void
  getMRT?(): unknown
  setMRT?(mrt: unknown): void
}
export interface Target {
  width: number
  height: number
  texture: unknown
  isCubeRenderTarget?: boolean
}
/** One call of the game to a renderer, with the settings that it had. `put` sets them and returns what takes them back. */
interface Call {
  renderer: Renderer
  /** Whether it shows on the canvas. */
  shown: boolean
  run(): void
  put(): (() => void) | undefined
}
/** A scene as one camera saw it. */
export interface View {
  renderer: Renderer
  scene: Object3D
  camera: Camera
  target: Target | null
  /** The share of the canvas, from 0 to 1, from the top left. */
  area: { x: number; y: number; w: number; h: number }
  /** Drawn while the same scene was being drawn, as what a mirror in it shows. */
  mirrored: boolean
}

const CLEARS = ['clear', 'clearColor', 'clearDepth', 'clearStencil'] as const

function settingsOf(r: Renderer): () => void {
  const target = r.getRenderTarget()
  const face = r.getActiveCubeFace?.()
  const level = r.getActiveMipmapLevel?.()
  const size = r.getSize(new Vector2())
  const viewport = r.getViewport(new Vector4())
  const scissor = r.getScissor(new Vector4())
  const test = r.getScissorTest()
  const color = r.getClearColor(new Color())
  const alpha = r.getClearAlpha()
  const mrt = r.getMRT?.()
  const own = r as unknown as Record<string, unknown>
  // Switches such as autoClear and toneMapping. What starts with a line is the renderer's own business.
  const names = Object.keys(own).filter(k => !k.startsWith('_') && typeof own[k] !== 'function')
  if (!names.includes('outputColorSpace')) names.push('outputColorSpace')
  const values = names.map(k => [k, own[k]] as const)
  return () => {
    for (const [k, v] of values) if (own[k] !== v) own[k] = v
    r.setMRT?.(mrt ?? null)
    // The window may have another size by now.
    const { x, y } = r.getSize(new Vector2()).divide(size)
    const by = new Vector4(x || 1, y || 1, x || 1, y || 1)
    r.setViewport(viewport.clone().multiply(by))
    r.setScissor(scissor.clone().multiply(by))
    r.setScissorTest(test)
    r.setClearColor(color, alpha)
    // Last, as it brings its own viewport with it, and what is set above is the canvas's.
    r.setRenderTarget(target, face, level)
  }
}

/** Steps over the whole picture often share one mesh and give it another material each time, or one material and give it
 *  other values. Others draw the world in one material for all. Returns what puts that there again. */
function valuesOf(scene: Object3D): () => () => void {
  const mesh = ((scene as Mesh).isMesh ? scene : scene.children[0]) as Mesh & Record<string, Inner>
  const alone = mesh?.isMesh && (mesh === scene || scene.children.length === 1)
  const kept: [on: Record<string, Inner>, key: string, value: Inner][] = []
  if ((scene as Scene).isScene)
    kept.push([scene as Inner, 'overrideMaterial', (scene as Scene).overrideMaterial])
  if (alone) kept.push([mesh, 'material', mesh.material])
  for (const u of Object.values((alone && (mesh.material as Inner)?.uniforms) || {}) as { value: Inner }[])
    if (u) kept.push([u, 'value', u.value?.isTexture ? u.value : (u.value?.clone?.() ?? u.value)])
  return () => {
    const now = kept.map(([on, key]) => on[key])
    for (const [on, key, value] of kept) on[key] = value
    return () => {
      for (const [i, [on, key]] of kept.entries()) on[key] = now[i]
    }
  }
}

/** What three.js does just before and after it draws a pipeline of passes. Those that mix pictures over time move the
 *  camera by less than a pixel there, to another place each time. Where it keeps that has changed over its releases. */
function movesOf(quad: Object3D, when: 'onBefore' | 'onAfter'): (() => void)[] {
  const { contextNode, fragmentNode } = ((quad as Mesh).material ?? {}) as Record<string, Inner>
  const kept = [contextNode, fragmentNode, fragmentNode?.colorNode].flatMap(n =>
    n?.isContextNode ? [n.value] : [],
  )
  const all = kept.flatMap(v =>
    Object.keys(v)
      .filter(k => k.startsWith(when) && /Pipeline|PostProcessing/.test(k))
      .flatMap(k => v[k]),
  )
  return all.filter(f => typeof f === 'function')
}

export class Stage {
  readonly renderers: Renderer[] = []
  /** Stands in for the game's own camera while the creator looks around. */
  free?: FreeCamera
  /** On a tape, pictures would only cost time. The first ones show what is in them. */
  skip = false
  /** The scenes of the last picture. */
  views: View[] = []
  onScene?: (scene: Scene) => void

  private calls: Call[] = []
  private next: Call[] = []
  private nextViews: View[] = []
  private readonly times = new WeakMap<Object3D, Map<Target | null, { step: number; count: number }>>()
  private step = 0
  /** What is being drawn, the outermost first, with its scene if that is known. */
  private readonly open: (Object3D | undefined)[] = []
  private quiet = false
  private steady = false

  get drawing() {
    return this.open.length > 0
  }

  /** Something that three.js has made, straight from its constructor. */
  observe(o: unknown) {
    const thing = o as Partial<Scene & Renderer & { isWebGLRenderer: boolean }>
    if (thing.isScene) this.onScene?.(o as Scene)
    else if (thing.isWebGPURenderer || thing.isWebGLRenderer) this.watch(o as Renderer)
  }

  private watch(r: Renderer) {
    this.renderers.push(r)
    const stage = this
    const own = r as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of ['render', ...CLEARS]) {
      const real = own[name]
      if (!real) continue
      own[name] = (...args) => stage.call(r, name, args, () => real.apply(r, args))
    }
    // Older releases of three.js have a way around the first one.
    if (r.renderAsync)
      r.renderAsync = async (scene, camera) => {
        if (!r._initialized) await r.init?.()
        r.render(scene, camera)
      }
    // Passes of a pipeline draw their scenes from within.
    const inner = r._renderScene
    if (inner)
      r._renderScene = function (scene, camera, ...rest) {
        stage.see(r, scene, camera)
        return stage.within(() => inner.call(this, scene, camera, ...rest), scene)
      }
  }

  private call(r: Renderer, name: string, args: unknown[], run: () => unknown): unknown {
    const [scene, camera] = args as [Object3D, Camera]
    const own = name === 'render' && !r._renderScene ? scene : undefined
    if (this.drawing || this.quiet) {
      if (own) this.see(r, own, camera)
      return this.within(run, own)
    }
    if (name === 'render') {
      const values = valuesOf(scene)
      const again = () => {
        const { steady } = this
        try {
          if (!steady) for (const f of movesOf(scene, 'onBefore')) f()
          run()
        } finally {
          if (!steady) for (const f of movesOf(scene, 'onAfter')) f()
        }
      }
      const settings = settingsOf(r)
      const put = () => {
        settings()
        return values()
      }
      if (this.skip && this.usual(scene, r.getRenderTarget())) {
        // Games ask their objects where they are, and drawing is what brings that up to date.
        for (const v of this.views) this.place(v)
        this.place({ scene, camera })
        return
      }
      this.next.push({ renderer: r, shown: !r.getRenderTarget(), run: again, put })
      if (own) this.see(r, own, camera)
    } else if (!this.skip) {
      const settings = settingsOf(r)
      this.next.push({ renderer: r, shown: false, run: () => void run(), put: () => settings() as undefined })
    }
    return this.within(run, own)
  }

  /** Whether this is drawn again and again. A picture that a game makes once, such as that of its sky for reflections, is
   *  part of the game, however many calls it takes. */
  private usual(scene: Object3D, target: Target | null): boolean {
    let times = this.times.get(scene)
    if (!times) this.times.set(scene, (times = new Map()))
    const seen = times.get(target) ?? { step: -1, count: 0 }
    times.set(target, seen)
    if (seen.step !== this.step) seen.count++
    seen.step = this.step
    return seen.count > 3
  }

  private place({ scene, camera }: { scene: Object3D; camera: Camera }) {
    // Before r144 the switch had another name, and cameras had none.
    if (scene.matrixWorldAutoUpdate ?? (scene as Inner).autoUpdate ?? true) scene.updateMatrixWorld()
    if (!camera.parent && camera.matrixWorldAutoUpdate !== false) camera.updateMatrixWorld()
  }

  private within(run: () => unknown, scene?: Object3D): unknown {
    this.open.push(scene)
    try {
      return run()
    } finally {
      this.open.pop()
    }
  }

  private see(renderer: Renderer, scene: Object3D, camera: Camera) {
    if (this.quiet || !(scene as Scene).isScene || !scene.children.length) return
    const target = renderer.getRenderTarget()
    let area = { x: 0, y: 0, w: 1, h: 1 }
    if (!target) {
      const { x, y, z, w } = renderer.getViewport(new Vector4())
      const { x: wide, y: high } = renderer.getSize(new Vector2())
      const top = renderer.isWebGPURenderer ? y : high - y - w
      if (wide && high) area = { x: x / wide, y: top / high, w: z / wide, h: w / high }
    }
    this.nextViews.push({ renderer, scene, camera, target, area, mirrored: this.open.includes(scene) })
  }

  /** A step of the game is over. What it has shown on a canvas is the picture there now. Drawing of other kinds, such as
   *  that of a texture in between, is not a picture. */
  settle() {
    this.step++
    for (const r of new Set(this.next.map(c => c.renderer))) {
      const of = (list: Call[]) => list.filter(c => c.renderer === r)
      if (!of(this.next).some(c => c.shown) && of(this.calls).some(c => c.shown)) continue
      const other = <T extends { renderer: Renderer }>(list: T[]) => list.filter(c => c.renderer !== r)
      this.calls = [...other(this.calls), ...of(this.next)]
      this.views = [...other(this.views), ...this.nextViews.filter(v => v.renderer === r)]
    }
    this.next = []
    this.nextViews = []
    // A game that has built itself anew has left its old canvas behind.
    const there = ({ renderer }: { renderer: Renderer }) => renderer.domElement.isConnected
    if (this.renderers.length > 1 && this.views.some(there)) {
      this.calls = this.calls.filter(there)
      this.views = this.views.filter(there)
    }
  }

  /** The view that shows the world: not a lamp's, not a mirror's and not a small map's. */
  main(): View | undefined {
    const lamps = new Set<Camera>()
    const sizes = new Map<Object3D, number>()
    for (const { scene } of this.views) {
      if (sizes.has(scene)) continue
      let n = 0
      scene.traverse(o => {
        n++
        const { shadow } = o as Light & { shadow?: { camera: Camera } }
        if (shadow?.camera) lamps.add(shadow.camera)
      })
      sizes.set(scene, n)
    }
    const score = (v: View) => {
      const { isPerspectiveCamera } = v.camera as { isPerspectiveCamera?: boolean }
      const wide = v.renderer.domElement.width * v.renderer.domElement.height || 1
      const share = v.target ? (v.target.width * v.target.height) / wide : v.area.w * v.area.h
      return (isPerspectiveCamera ? 4 : 1) * Math.min(1, share * 2) * Math.log2(2 + sizes.get(v.scene)!)
    }
    let best: View | undefined
    for (const v of this.views) {
      if (v.mirrored || lamps.has(v.camera)) continue
      if (v.target?.isCubeRenderTarget || v.camera.parent?.type === 'CubeCamera') continue
      // Of equals the last one: what a portal shows is drawn before.
      if (!best || score(v) >= score(best)) best = v
    }
    return best
  }

  /** Draws the last picture again, from the free camera if there is one. Nothing of the game runs. `steady`: from the very
   *  same place each time, to compare pictures. */
  repeat(steady = false) {
    if (!this.calls.length) return
    this.steady = steady
    const back = [...new Set(this.calls.map(c => c.renderer))].map(settingsOf)
    // Passes draw once in a frame. They are told that this is another one, at the same time.
    for (const { _nodes } of this.renderers) {
      const frame = _nodes?.nodeFrame
      if (!frame?.update) continue
      const { time, deltaTime, lastTime } = frame
      frame.update()
      Object.assign(frame, { time, deltaTime, lastTime })
    }
    const home = this.free?.put()
    this.quiet = true
    try {
      for (const c of this.calls) {
        const untold = c.put()
        try {
          this.within(c.run)
        } catch {
          // What can't be drawn has said so in the game's own frame.
        } finally {
          untold?.()
        }
      }
    } finally {
      this.quiet = false
      home?.()
      for (const f of back) f()
    }
  }

  /** Everything that a scene draws. */
  things(scene: Object3D): Object3D[] {
    const out: Object3D[] = []
    const walk = (o: Object3D) => {
      if (!o.visible) return
      const { isMesh, isSprite, isPoints, isLine } = o as Mesh & {
        isSprite?: boolean
        isPoints?: boolean
        isLine?: boolean
      }
      if (isMesh || isSprite || isPoints || isLine) out.push(o)
      for (const c of o.children) walk(c)
    }
    walk(scene)
    return out
  }
}

export const materialsOf = (o: Object3D) => [(o as Mesh).material ?? []].flat() as Material[]
