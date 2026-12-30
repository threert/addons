// What a click means. The picture has the word. What is at a pixel shows when a thing is hidden: the pixel changes. Where
// it is, the graphics card says, or it shows when the camera's near plane passes. That holds for whatever a shader does
// with a shape, and for shapes that a game has given away to the graphics card. A line through the shapes is a quick
// guess, no more.
import type {
  BatchedMesh,
  BufferGeometry,
  Camera,
  InstancedMesh,
  Intersection,
  Material,
  Mesh,
  Object3D,
  PerspectiveCamera,
} from 'three/webgpu'
import { Raycaster } from 'three/src/core/Raycaster.js'
import { Box3 } from 'three/src/math/Box3.js'
import { Matrix3 } from 'three/src/math/Matrix3.js'
import { Matrix4 } from 'three/src/math/Matrix4.js'
import { Sphere } from 'three/src/math/Sphere.js'
import { Vector3 } from 'three/src/math/Vector3.js'
import type { Pin, Thing, Triple } from '../messages.ts'
import type { FreeCamera } from './camera.ts'
import { depthsAt } from './depth.ts'
import type { Made } from './made.ts'
import { type Inner, materialsOf, type Stage } from './stage.ts'

export interface Hit {
  object: Object3D
  point: Vector3
  facing?: Vector3
  instance?: number
  of?: number
  /** It only adds light to what is behind it. */
  glow?: boolean
  by: 'ray' | 'pixel'
}

type Place = [x: number, y: number]
type Look = Uint8ClampedArray[]
type Numbers = ArrayLike<number> | null

const SKY = 1
const ADDITIVE = 2
/** Around a pixel, so many to each side are looked at. */
const AROUND = 3
/** So far away, in pixels, the picture is measured too, to see how a surface lies. */
const ASIDE = 24
/** Between near and far, the near plane stops so often. Then the place is halved, for a click or for a drag. */
const STOPS = 16
const [FINE, ROUGH] = [11, 4]
/** So many triangles are tested for a guess. Those that bones move take longer. */
const MOST_TRIANGLES = 1_500_000
const BONES = 30
/** Some pictures take so many repeats to come to rest. */
const REST = 40
/** Less than this, of 255, is no difference. */
const LEAST = 1.5
/** So many corners of a shape stand for all of them. */
const SAMPLES = 600

const round = (v: number) => Math.round(v * 1000) / 1000
const triple = (v: { x: number; y: number; z: number }): Triple => [round(v.x), round(v.y), round(v.z)]

/** Around everything and seen from inside, or painted behind everything. */
const isSky = (m: Material | undefined) =>
  !!m && m.side === SKY && !/Standard|Physical|Lambert|Phong|Toon/.test(m.type)
/** A beam or a halo only adds light. What one means to click is behind it. */
const isGlow = (m: Material | undefined) => !!m && m.blending === ADDITIVE && !m.depthWrite
const isAway = (m: Material | undefined) => !m || m.visible === false || (m.transparent && m.opacity < 0.05)
/** Glass, smoke, fire and some signs leave no depth. */
const isThin = (o: Object3D) => materialsOf(o).some(m => m && !m.depthWrite && !isAway(m) && !isGlow(m))

export class Picker {
  private readonly stage: Stage
  private readonly made: Made
  private readonly spheres = new WeakMap<Object3D, InstancedMesh['boundingSphere']>()
  constructor(stage: Stage, made: Made) {
    this.stage = stage
    this.made = made
  }

  /** What a line through a point of the picture meets, the nearest first. What only glows is told apart. */
  private line(camera: FreeCamera, x: number, y: number): Hit[] {
    const caster = this.caster(camera, x, y)
    const { mask } = (camera.view.camera as Camera).layers
    const work = (o: Object3D) =>
      trianglesOf(o) * ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh ? BONES : 1)
    const things = this.stage.things(camera.view.scene).filter(o => o.layers.mask & mask && !isBare(o))
    const hits: Intersection[] = []
    let left = MOST_TRIANGLES
    for (const [o, w] of things.map(o => [o, work(o)] as const).sort((a, b) => a[1] - b[1])) {
      if ((left -= w) < 0) break
      this.ask(o, caster, hits)
    }
    return this.sorted(hits, caster.ray.direction)
  }

  private caster(camera: FreeCamera, x: number, y: number): Raycaster {
    const { from, way } = camera.ray(x, y)
    const caster = new Raycaster(from, way, 0, Infinity)
    caster.camera = camera.view.camera as never
    ;(caster.params as { Points: { threshold: number } }).Points.threshold = 0.05
    return caster
  }

  private ask(o: Object3D, caster: Raycaster, hits: Intersection[]) {
    // Some keep a sphere around them from when they were first asked. Many copies have moved on since then. The game's
    // own one, or none, is put back.
    const many = o as InstancedMesh & { isBatchedMesh?: boolean }
    const { boundingSphere } = many
    if (many.isInstancedMesh || many.isBatchedMesh) many.boundingSphere = null
    else if (boundingSphere === null) many.boundingSphere = this.spheres.get(o) ?? null
    try {
      o.raycast(caster as never, hits)
    } catch {
      // Some objects can't be asked this way. The picture finds them.
    } finally {
      if (boundingSphere !== undefined) {
        this.spheres.set(o, many.boundingSphere)
        many.boundingSphere = boundingSphere
      }
    }
  }

  private sorted(hits: Intersection[], way: Vector3): Hit[] {
    const out: Hit[] = []
    for (const h of hits.filter(h => h.distance >= 0).sort((a, b) => a.distance - b.distance)) {
      const m = materialsOf(h.object)[h.face?.materialIndex ?? 0] ?? materialsOf(h.object)[0]
      if (isAway(m) || isSky(m)) continue
      const instance = h.instanceId ?? h.batchId
      if (out.some(o => o.object === h.object && o.instance === instance)) continue
      const facing = h.face
        ? new Vector3()
            .copy(h.face.normal as never)
            .applyNormalMatrix(new Matrix3().getNormalMatrix(partOf(h.object, instance).matrix))
        : undefined
      if (facing && facing.dot(way) > 0) facing.negate()
      const of = (h.object as InstancedMesh).count
      out.push({
        object: h.object,
        point: new Vector3().copy(h.point as never),
        facing,
        instance,
        of,
        glow: isGlow(m),
        by: 'ray',
      })
    }
    return out
  }

  /** The pixels around some places of the window, as they are drawn right now. */
  private look(places: Place[]): Look {
    this.stage.repeat(true)
    const { domElement: canvas } = this.stage.main()!.renderer
    const box = canvas.getBoundingClientRect()
    const size = AROUND * 2 + 1
    const small = new OffscreenCanvas(size * places.length, size)
    const paper = small.getContext('2d', { willReadFrequently: true })!
    for (const [i, [x, y]] of places.entries()) {
      const px = Math.round(((x - box.left) / box.width) * canvas.width) - AROUND
      const py = Math.round(((y - box.top) / box.height) * canvas.height) - AROUND
      paper.drawImage(canvas, px, py, size, size, i * size, 0, size, size)
    }
    const out = places.map(() => new Uint8ClampedArray(size * size * 4))
    try {
      const { data } = paper.getImageData(0, 0, small.width, size)
      const wide = size * 4
      for (const [i, own] of out.entries())
        for (let row = 0; row < size; row++)
          own.set(
            data.subarray((row * places.length + i) * wide, (row * places.length + i + 1) * wide),
            row * wide,
          )
    } catch {
      // Nobody may read a canvas with a picture from another site in it. Everything looks the same then.
    }
    return out
  }

  /** How much the picture differs at some places while something is drawn in another way, and how much is no difference
   *  yet, as pictures with noise differ by themselves. */
  private judge(places: Place[]): [by: (draw: () => Look) => number[], least: number[], noise: number[]] {
    let last = this.look(places)
    let noise: number[] = []
    for (let i = 0; i < REST; i++) {
      const next = this.look(places)
      noise = last.map((l, k) => unlike(l, next[k]!))
      last = next
      if (Math.max(...noise) * 3 < LEAST) break
    }
    // Light that is gathered over many frames goes on changing for long. So each is told from the middle between those
    // right before and after. The one after still has most of what was different, if a frame keeps most of the last. What
    // only lies between the two is on its way back from the question before.
    const by = (draw: () => Look) => {
      const [before, now] = [last, draw()]
      last = this.look(places)
      return now.map((l, k) => unlike(l, before[k]!, last[k]!))
    }
    return [by, noise.map(n => Math.max(LEAST, n * 3)), noise]
  }

  /** The same for one place while some things are away. */
  private missing(place: Place): [change: (objects: Object3D[]) => number, least: number] {
    const [by, [least]] = this.judge([place])
    return [o => by(() => this.without(o, () => this.look([place])))[0]!, least!]
  }

  /** Where a thing's surface is at the first of some places. The others are pairs, one to each side. Of those, the one
   *  that goes on in the same surface counts. */
  private surface(
    camera: FreeCamera,
    object: Object3D,
    places: Place[],
    steps: number,
  ): (Vector3 | undefined)[] {
    // Alone, it can't be taken for what is before or behind it.
    const others = this.stage.things(camera.view.scene).filter(o => o !== object)
    return this.without(others, () => {
      const points = this.points(camera, places)
      // Glass and smoke leave no depth.
      if (!points?.[0]) return this.passed(camera, places, steps)
      const off = (i: number) => (points[i] && points[0] ? points[i].distanceTo(points[0]) : Infinity)
      return points.map((p, i) => (!i || off(i) <= off(i % 2 ? i + 1 : i - 1) ? p : undefined))
    })
  }

  /** The same without the graphics card's word: the picture changes at a place when the near plane passes. */
  private passed(camera: FreeCamera, places: Place[], steps: number): (Vector3 | undefined)[] {
    const { near, far: end } = camera.view.camera as PerspectiveCamera
    // Between two planes in one place there is no picture.
    const far = near + (end - near) * 0.9999
    const [by, least, noise] = this.judge(places)
    const cut = (d: number) => by(() => this.cut(camera, places, d))
    // The nearest pane of a faint thing is fainter still.
    const some = cut(far).map((n, i) => Math.max(noise[i]! * 3, Math.min(least[i]!, n / 10)))
    const gone = (d: number) => cut(d).map((n, i) => n > some[i]!)
    const even = camera.flat || !(near > 0)
    const stop = (k: number) =>
      even ? near + ((far - near) * k) / STOPS : near * (Math.min(far, near * 1e6) / near) ** (k / STOPS)
    const first = places.map(() => -1)
    for (let k = 0; k < STOPS && first.includes(-1); k++) {
      for (const [i, is] of gone(stop(k + 1)).entries()) if (first[i]! < 0 && is) first[i] = k
    }
    const find = (i: number) => {
      if (first[i]! < 0) return
      let [from, to] = [stop(first[i]!), stop(first[i]! + 1)]
      for (let k = even ? -4 : 0; k < steps; k++) {
        const middle = (from + to) / 2
        if (gone(middle)[i]) to = middle
        else from = middle
      }
      return camera.reach(...this.share(camera, places[i]!), (from + to) / 2)
    }
    const off = (i: number) => (first[i]! < 0 ? Infinity : Math.abs(first[i]! - first[0]!))
    return places.map((_, i) => {
      if (first[0]! < 0) return
      const other = i % 2 ? i + 1 : i - 1
      return !i || off(i) < off(other) || (off(i) === off(other) && i % 2) ? find(i) : undefined
    })
  }

  /** On no layer, a thing is not drawn, but what hangs on it is. */
  private without<T>(objects: Object3D[], f: () => T): T {
    const layers = objects.map(o => o.layers.mask)
    for (const o of objects) o.layers.mask = 0
    try {
      return f()
    } finally {
      for (const [i, o] of objects.entries()) o.layers.mask = layers[i]!
    }
  }

  private cut(camera: FreeCamera, places: Place[], near: number): Look {
    camera.cut = near
    try {
      return this.look(places)
    } finally {
      camera.cut = undefined
    }
  }

  /** Where the surfaces are that the picture shows at some places, if the graphics card can tell. */
  private points(camera: FreeCamera, places: Place[]): (Vector3 | undefined)[] | undefined {
    this.stage.repeat(true)
    const { area } = camera.view
    const shares = places.map(p => this.share(camera, p))
    const depths = depthsAt(
      camera.view,
      shares.map(([x, y]) => [(x - area.x) / area.w, (y - area.y) / area.h]),
    )
    return depths && shares.map(([x, y], i) => camera.behind(x, y, depths[i]!))
  }

  /** How far away the surface at a place is, if the graphics card can tell. The sky is nowhere. */
  private far(camera: FreeCamera, place: Place): number | undefined {
    const points = this.points(camera, [place])
    return points && (points[0] ? camera.depth(points[0]) : Infinity)
  }

  /** What the shapes say, if the picture agrees: something is there, so far away, and it is gone without this thing. */
  private agrees(camera: FreeCamera, place: Place, { object, point }: Hit): boolean {
    const d = camera.depth(point)
    // Without perspective, a thing may stand behind the camera and be seen.
    const some = Math.max(Math.abs(d), 0.01) * 0.02
    const far = () => this.far(camera, place)
    const there = isThin(object) ? undefined : far()
    if (there !== undefined) {
      if (!(Math.abs(there - d) < some)) return false
      if (Math.abs(this.without([object], far)! - there) <= Math.abs(there) * 1e-5) return false
      const thin = this.met(camera, place, this.stage.things(camera.view.scene)).filter(isThin)
      if (!thin.length) return true
      const [change, least] = this.missing(place)
      return change(thin) <= Math.max(least, change([object]))
    }
    const [by, [least]] = this.judge([place])
    const change = (draw: () => Look) => by(draw)[0]! > least!
    if (change(() => this.cut(camera, [place], d - some))) return false
    if (!change(() => this.cut(camera, [place], d + some))) return false
    return change(() => this.without([object], () => this.look([place])))
  }

  private share(camera: FreeCamera, [x, y]: Place): Place {
    const { left, top, width, height } = camera.view.renderer.domElement.getBoundingClientRect()
    return [(x - left) / width, (y - top) / height]
  }

  /** What is at a point of the window, and where in the world. `rough`: good enough to turn around it. */
  spot(
    camera: FreeCamera,
    x: number,
    y: number,
    rough = false,
  ): { object?: Object3D; point?: Vector3; facing?: Vector3; hits: Hit[] } {
    const hits = this.line(camera, ...this.share(camera, [x, y]))
    const guess = hits.find(h => !h.glow)
    if (guess && this.agrees(camera, [x, y], guess)) {
      const { object, point, facing } = guess
      return { object, point, facing, hits }
    }
    const object = this.seen(camera, [x, y])
    if (!object || materialsOf(object).every(isSky)) return { object, hits }
    const [a, b] = [ASIDE, -ASIDE]
    const places: Place[] = rough
      ? [[x, y]]
      : [
          [x, y],
          [x + a, y],
          [x + b, y],
          [x, y + a],
          [x, y + b],
        ]
    const [point, ...others] = this.surface(camera, object, places, rough ? ROUGH : FINE)
    const along = (to?: Vector3, from?: Vector3) =>
      to ? to.sub(point!) : from ? point!.clone().sub(from) : undefined
    const [right, down] = point ? [along(others[0], others[1]), along(others[2], others[3])] : []
    const facing = right && down ? down.cross(right).normalize() : undefined
    return { object, point, facing, hits }
  }

  /** What the picture shows at a place of the window: the thing without which it looks different there. */
  private seen(camera: FreeCamera, place: Place): Object3D | undefined {
    const all = this.stage.things(camera.view.scene)
    // What nobody sees can have a depth.
    const away = all.filter(o => materialsOf(o).every(isAway))
    return this.without(away, () =>
      this.search(
        camera,
        place,
        all.filter(o => !away.includes(o)),
      ),
    )
  }

  /** Those that the line to a place may meet. */
  private met(camera: FreeCamera, place: Place, all: Object3D[]): Object3D[] {
    const { from, way } = camera.ray(...this.share(camera, place))
    const sphere = new Sphere()
    return all.filter(o => !sphereOf(o, sphere) || meets(sphere, from, way))
  }

  /** What is drawn over the world from a scene of its own, such as a weapon in the hand. A scene that shows the world's
   *  picture through a shader goes somewhere else than the world. */
  private above(camera: FreeCamera, place: Place): Object3D | undefined {
    const { views } = this.stage
    const { scene, target, renderer, camera: own } = camera.view
    const over = views
      .slice(views.findLastIndex(v => v.scene === scene && v.camera === own) + 1)
      .filter(
        v => v.scene !== scene && (v.target === target || (renderer._renderScene && v.target && target)),
      )
    const things = [...new Set(over.map(v => v.scene))].flatMap(s => this.stage.things(s))
    if (!things.length) return
    const [change, least] = this.missing(place)
    return halve(things, change, Math.max(least, change(this.stage.things(scene))))
  }

  private search(camera: FreeCamera, place: Place, all: Object3D[]): Object3D | undefined {
    const met = this.met(camera, place, all)
    const find = (change: (objects: Object3D[]) => number, least: number) =>
      halve(met, change, least) ?? (met.length < all.length ? halve(all, change, least) : undefined)

    // How far away it is there changes only without the thing itself, and not without a lamp or what it mirrors.
    const far = () => this.far(camera, place) ?? Infinity
    const there = far()
    const solid = Number.isFinite(there)
      ? find(
          o => Math.min(Math.abs(this.without(o, far) - there), Number.MAX_VALUE),
          Math.max(Math.abs(there) * 1e-5, Math.abs(far() - there) * 3),
        )
      : undefined
    // What is thin counts where it matters more than what is behind it.
    const thin = met.filter(isThin)
    if (solid && !thin.length) return solid
    const [change, least] = this.missing(place)
    return solid ? (halve(thin, change, Math.max(least, change([solid]))) ?? solid) : find(change, least)
  }

  /** Everything that a click on the picture can tell. */
  pin(camera: FreeCamera, x: number, y: number, n: number): { pin: Pin; hits: Hit[] } {
    const pixel = this.share(camera, [x, y]).map(round) as Place
    const own = this.above(camera, [x, y])
    // It has no place in the world.
    if (own) return { pin: { n, pixel, things: [this.describe({ object: own, by: 'pixel' })] }, hits: [] }
    const { object, point, facing, hits: all } = this.spot(camera, x, y)
    const sky = object && materialsOf(object).every(isSky)
    const hits = sky ? [] : all.filter(h => !h.glow)
    if (object && !sky) {
      const own = hits.filter(h => h.object === object)
      const off = (h: Hit) => (point ? h.point.distanceTo(point) : 0)
      // Of many, a shader may hide some that are in front of the one in the picture.
      const [known] = (own.length ? own : this.alone(camera, object, x, y)).sort((a, b) => off(a) - off(b))
      if (own.length) hits.splice(hits.indexOf(known!), 1)
      const { count } = object as InstancedMesh
      // If nothing can say where the surface is, it is as far away as the middle of the thing.
      const box = boxOf(object)
      const middle = box.isEmpty()
        ? new Vector3().setFromMatrixPosition(object.matrixWorld as never)
        : box.getCenter(new Vector3())
      const place = point ?? known?.point ?? camera.reach(...this.share(camera, [x, y]), camera.depth(middle))
      hits.unshift({
        object,
        instance: known?.instance,
        of: count,
        point: place,
        facing: facing ?? known?.facing,
        by: 'pixel',
      })
    }
    const [first] = hits
    const glows = all.filter(h => h.glow && h.object !== first?.object).slice(0, 2)
    const pin: Pin = {
      n,
      pixel,
      point: first && triple(first.point),
      facing: first?.facing && triple(first.facing),
      things: [...hits.slice(0, 4), ...glows].map(h => this.describe(h)),
    }
    return { pin, hits: first ? hits : glows }
  }

  /** One thing's own shape on the line, for which of many it is. */
  private alone(camera: FreeCamera, object: Object3D, x: number, y: number): Hit[] {
    if (isBare(object)) return []
    const caster = this.caster(camera, ...this.share(camera, [x, y]))
    const hits: Intersection[] = []
    this.ask(object, caster, hits)
    return this.sorted(hits, caster.ray.direction)
  }

  private describe({ object, instance, of, glow, by }: Omit<Hit, 'point'>): Thing {
    const path: string[] = []
    for (let o: Object3D | null = object; o; o = o.parent)
      path.unshift(o.name ? `${o.type} "${o.name.slice(0, 60)}"` : o.type)
    const { geometry } = object as Mesh
    const box = boxOf(object, instance)
    const data = Object.keys(object.userData ?? {}).length ? safely(object.userData) : undefined
    return {
      path,
      kind: object.type,
      instance,
      of,
      at: box.isEmpty() ? undefined : triple(box.getCenter(new Vector3())),
      size: box.isEmpty() ? undefined : triple(box.getSize(new Vector3())),
      geometry:
        geometry &&
        `${geometry.type}${geometry.name ? ` "${geometry.name}"` : ''}, ${Math.round(trianglesOf(object))} triangles`,
      material: materialsOf(object).slice(0, 4).map(describeMaterial).join('; '),
      data,
      made: this.made.linesOf(object),
      file: this.made.fileOf(object),
      glow: glow || undefined,
      by,
    }
  }
}

const trianglesOf = (o: Object3D) => {
  const { geometry, count = 1 } = o as InstancedMesh
  return ((geometry?.index?.count ?? geometry?.attributes?.position?.count ?? 0) / 3) * Math.max(1, count)
}

/** Whether the game has given its shape away. Some do, once it is on the graphics card. */
export function isBare(o: Object3D): boolean {
  const { position } = (o as Mesh).geometry?.attributes ?? {}
  const { data, array = data?.array } = (position ?? {}) as { data?: { array: Numbers }; array?: Numbers }
  return !!position?.count && !array?.length
}

/** A sphere around it in the world, if one is known or can be made. */
function sphereOf(o: Object3D, into: Sphere): Sphere | undefined {
  const mesh = o as InstancedMesh
  const { geometry } = mesh as { geometry?: BufferGeometry }
  // Bones, many copies and shaders may put it anywhere.
  if (
    !geometry ||
    !(o as Mesh).isMesh ||
    !o.frustumCulled ||
    mesh.isInstancedMesh ||
    (o as { isSkinnedMesh?: boolean }).isSkinnedMesh
  )
    return
  if (!geometry.boundingSphere && !isBare(o)) geometry.computeBoundingSphere()
  if (!geometry.boundingSphere) return
  return into.copy(geometry.boundingSphere as never).applyMatrix4(o.matrixWorld as never)
}

const meets = ({ center, radius }: Sphere, from: Vector3, way: Vector3) =>
  center.clone().sub(from).cross(way).length() <= radius * 1.05

/** The one of some things that matters most, if they matter together: no single puff of smoke may. */
function halve(left: Object3D[], change: (objects: Object3D[]) => number, least: number) {
  if (!left.length || change(left) <= least) return
  while (left.length > 1) {
    const half = left.slice(0, left.length >> 1)
    const rest = left.slice(left.length >> 1)
    left = change(half) >= change(rest) ? half : rest
  }
  return left[0]
}

/** How far a picture is from another one, or from the middle of two where it is not between them. */
function unlike(a: Uint8ClampedArray, b: Uint8ClampedArray, c = b): number {
  let sum = 0
  for (let i = 0; i < a.length; i++)
    if (i % 4 !== 3 && (a[i]! - b[i]!) * (a[i]! - c[i]!) >= 0) sum += Math.abs(a[i]! - (b[i]! + c[i]!) / 2)
  return sum / (a.length * 0.75)
}

function safely(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)?.slice(0, 200)
  } catch {
    return
  }
}

function describeMaterial(material: Material): string {
  const m = material as unknown as Record<string, Inner>
  const out = [m.name ? `${m.type} "${m.name}"` : m.type]
  if (m.color?.getHexString) out.push(`color #${m.color.getHexString()}`)
  if (m.emissive?.getHexString && m.emissive.getHex()) out.push(`emissive #${m.emissive.getHexString()}`)
  for (const k of ['roughness', 'metalness']) if (typeof m[k] === 'number') out.push(`${k} ${round(m[k])}`)
  if (m.transparent) out.push(`opacity ${round(m.opacity)}`)
  const maps = Object.keys(m).filter(k => m[k]?.isTexture)
  if (maps.length) out.push(maps.join(' '))
  const shaders = Object.keys(m).filter(k => k.endsWith('Node') && m[k]?.isNode)
  if (shaders.length) out.push(`nodes: ${shaders.join(' ')}`)
  if (m.uniforms) out.push(`own shader with ${Object.keys(m.uniforms).slice(0, 12).join(' ')}`)
  return out.join(', ')
}

/** Where one of many stands in the world, and which corners of the shape are its own: `first` to `last` in the list of
 *  corners, `count` from `from` in the order in which they are drawn. */
export function partOf(object: Object3D, instance?: number) {
  const { geometry } = object as Mesh
  const matrix = new Matrix4().copy(object.matrixWorld as never)
  const all = geometry?.attributes?.position?.count ?? 0
  const out = { matrix, first: 0, last: all, from: 0, count: geometry?.index?.count ?? all }
  const many = object as BatchedMesh & InstancedMesh
  if (instance === undefined || !many.getMatrixAt) return out
  const own = new Matrix4()
  many.getMatrixAt(instance, own as never)
  matrix.multiply(own)
  if (many.isBatchedMesh) {
    const r = many.getGeometryRangeAt(many.getGeometryIdAt(instance))!
    Object.assign(out, {
      first: r.vertexStart,
      last: r.vertexStart + r.vertexCount,
      from: r.start,
      count: r.count,
    })
  }
  return out
}

/** Its box in the world, or that of one of its instances. */
export function boxOf(object: Object3D, instance?: number): Box3 {
  const box = new Box3()
  const { geometry } = object as Mesh
  const position = geometry?.attributes?.position
  if (!position) return box
  const { matrix, first, last } = partOf(object, instance)
  if ((object as BatchedMesh).isBatchedMesh && instance !== undefined && !isBare(object)) {
    const v = new Vector3()
    for (let i = first; i < last; i++) box.expandByPoint(v.fromBufferAttribute(position as never, i))
    return box.applyMatrix4(matrix)
  }
  // Its corners are where the bones have them.
  if ((object as Mesh & { isSkinnedMesh?: boolean }).isSkinnedMesh && !isBare(object)) {
    const v = new Vector3()
    const mesh = object as Inner
    for (let i = 0; i < last; i += Math.ceil(last / SAMPLES)) {
      v.fromBufferAttribute(position as never, i)
      // Older releases have other names for it.
      if (mesh.getVertexPosition) mesh.getVertexPosition(i, v)
      else (mesh.applyBoneTransform ?? mesh.boneTransform)?.call(mesh, i, v)
      box.expandByPoint(v)
    }
    return box.applyMatrix4(matrix)
  }
  if (!geometry.boundingBox) {
    if (isBare(object)) return box
    geometry.computeBoundingBox()
  }
  box.copy(geometry.boundingBox as never)
  const mesh = object as InstancedMesh
  if (!mesh.isInstancedMesh || instance !== undefined) return box.applyMatrix4(matrix)
  const all = new Box3()
  for (let i = 0; i < Math.min(mesh.count, 2000); i++)
    all.union(box.clone().applyMatrix4(partOf(object, i).matrix))
  return all
}
