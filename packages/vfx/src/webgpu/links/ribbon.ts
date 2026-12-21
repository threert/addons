import * as T from 'three/webgpu'
import { attribute, uv, vec4 } from 'three/tsl'
import { check } from '../../error.ts'
import { record } from '../../source.ts'
import type { Vec3 } from '../../types.ts'
import { StripBatch, compact } from '../ribbons.ts'
import type { AnchorSample, LayerAnchor } from './anchor.ts'

type Tint = T.ColorRepresentation | Vec3

export interface AnchorRibbonOptions {
  /** Full width at the moving head in world metres. Default 0.08. */
  readonly width?: number
  /** Seconds of history. Default 0.25. */
  readonly duration?: number
  /** Linear RGB tuple, or a Three.js color. */
  readonly color?: Tint
  readonly tailColor?: Tint
  readonly opacity?: number
  readonly additive?: boolean
  /** Maximum retained centreline samples, 2 to 1024. Default 64. */
  readonly maxSamples?: number
  readonly renderOrder?: number
}

export interface AnchorRibbon {
  readonly anchor: LayerAnchor
  /** Attach to any scene group. World-space vertices already include the source transform. */
  readonly mesh: T.Mesh<T.BufferGeometry, T.NodeMaterial>
  readonly size: number
  readonly disposed: boolean
  update(sample: AnchorSample): void
  reset(): void
  dispose(): void
}

function tint(value: Tint, path: string) {
  if (typeof value === 'number')
    check(Number.isInteger(value) && value >= 0 && value <= 0xffffff, path, 'expected a hexadecimal color')
  const rgb = Array.isArray(value)
    ? value
    : new T.Color(NaN, NaN, NaN).set(value as T.ColorRepresentation).toArray()
  check(rgb.length === 3, path, 'expected an RGB color')
  for (let i = 0; i < 3; i++)
    check(
      Number.isFinite(rgb[i]) && rgb[i] >= 0 && rgb[i] <= 65504,
      path,
      'expected finite nonnegative linear RGB',
    )
  return new T.Color(rgb[0], rgb[1], rgb[2])
}

type Knot = { time: number; position: T.Vector3 }

/** A camera-facing trail of a sampled local offset. Update with
 * runtime.sample(ribbon.anchor) after the source layer has advanced. */
export function createAnchorRibbon(anchor: LayerAnchor, options: AnchorRibbonOptions = {}): AnchorRibbon {
  check(anchor?.kind === 'anchor', '/ribbon/anchor', 'expected a layer anchor')
  record(options as unknown, '/ribbon', [
    'width',
    'duration',
    'color',
    'tailColor',
    'opacity',
    'additive',
    'maxSamples',
    'renderOrder',
  ])
  const {
    width = 0.08,
    duration = 0.25,
    opacity = 1,
    additive = true,
    maxSamples = 64,
    renderOrder = 0,
  } = options
  check(
    Number.isFinite(width) && width > 0 && Number.isFinite(Math.fround(width)),
    '/ribbon/width',
    'expected a positive finite width',
  )
  check(Number.isFinite(duration) && duration > 0, '/ribbon/duration', 'expected positive seconds')
  check(
    Number.isFinite(opacity) && opacity >= 0 && opacity <= 1,
    '/ribbon/opacity',
    'expected opacity from zero to one',
  )
  check(typeof additive === 'boolean', '/ribbon/additive', 'expected a boolean')
  check(
    Number.isSafeInteger(maxSamples) && maxSamples >= 2 && maxSamples <= 1024,
    '/ribbon/maxSamples',
    'expected 2 to 1024 samples',
  )
  check(Number.isFinite(renderOrder), '/ribbon/renderOrder', 'expected a finite render order')
  const head = tint(options.color ?? 0xffffff, '/ribbon/color')
  const tail = tint(options.tailColor ?? head, '/ribbon/tailColor')
  const material = new T.NodeMaterial()
  material.name = 'Anchor ribbon'
  material.transparent = true
  material.depthWrite = false
  material.side = T.DoubleSide
  material.forceSinglePass = true
  material.blending = additive ? T.AdditiveBlending : T.NormalBlending
  const rgba = attribute('stripTint', 'vec4')
  const feather = uv().y.mul(2).sub(1).abs().smoothstep(0.55, 1).oneMinus()
  material.fragmentNode = vec4(rgba.rgb, rgba.a.mul(feather))
  const strip = new StripBatch(new T.Group(), material, renderOrder)
  const { mesh } = strip
  mesh.removeFromParent()
  // Camera-facing expansion runs in world coordinates for each view.
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false
  strip.begin(maxSamples)

  const points: Knot[] = []
  const tangent = new T.Vector3(),
    shade = new T.Color()
  let clock = -Infinity,
    disposed = false
  function active() {
    check(!disposed, '/ribbon', 'anchor ribbon disposed')
  }
  function reset() {
    active()
    points.length = 0
    clock = -Infinity
    strip.begin(0)
  }

  function update(sample: AnchorSample) {
    active()
    const { time, position, cut } = sample
    check(Number.isFinite(time), '/ribbon/time', 'expected finite seconds')
    for (let i = 0; i < 3; i++)
      check(
        Number.isFinite(position[i]) && Number.isFinite(Math.fround(position[i])),
        '/ribbon/position',
        'expected finite world coordinates',
      )
    if (cut || time < clock || time - clock > duration) points.length = 0
    clock = time
    if (points.at(-1)?.time === time) points.pop()

    // Keep one sample before the cutoff to clip the oldest edge smoothly.
    const cutoff = time - duration
    while (points.length > 1 && points[1].time <= cutoff) points.shift()
    const last = points.at(-1)
    const p = new T.Vector3(...position)
    if (last?.position.equals(p)) {
      if (points.length === 1) last.time = time
    } else {
      if (maxSamples === 2 && points.length === 2) points.shift()
      else compact(points, maxSamples)
      points.push({ time, position: p })
    }
    if (points.length > 1 && points[0].time < cutoff) {
      const [a, b] = points
      a.position.lerp(b.position, (cutoff - a.time) / (b.time - a.time))
      a.time = cutoff
    }

    strip.begin(points.length)
    for (let i = 0; i < points.length; i++) {
      const q = points[i]
      const before = points[i - 1]?.position ?? q.position
      const after = points[i + 1]?.position ?? q.position
      tangent.subVectors(after, before)
      if (tangent.lengthSq() === 0) tangent.subVectors(q.position, before)
      tangent.normalize()
      const u = Math.max(0, Math.min(1, (q.time - cutoff) / duration))
      const fade = u * u * (3 - 2 * u)
      shade.lerpColors(tail, head, fade)
      strip.pair(
        q.position,
        q.position,
        u,
        shade.r,
        shade.g,
        shade.b,
        opacity * fade,
        i > 0,
        tangent,
        0.5 * width * fade,
      )
    }
    strip.flush()
  }

  return {
    mesh,
    anchor,
    update,
    reset,
    get size() {
      return points.length
    },
    get disposed() {
      return disposed
    },
    dispose() {
      if (disposed) return
      disposed = true
      points.length = 0
      strip.dispose()
    },
  }
}
