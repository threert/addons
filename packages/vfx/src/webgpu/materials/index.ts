import { child, fail as reject } from '../../error.ts'
import { id } from '../../source.ts'

// Each active port has a matching entry in MaterialProgramSpec.
type Port = 'dissolve' | 'uvOffsetU' | 'uvOffsetV' | 'gain'
type Pair = [number, number]
type RGB = [number, number, number]
export interface UVTransform {
  scale: Pair
  offset: Pair
  scroll: Pair
}

export interface Look {
  id: string
  shader: 'threert/universal'
  queue: number
  blend: 'add' | 'over'
  cull: 'none' | 'front' | 'back'
  depthTest: 'lequal' | 'always'
  textures: Record<string, string>
  ports: Port[]
  light: [number, number, number, number]
  dark: RGB
  ramp: Pair
  intensity: number
  alpha: number
  alphaBoost: number
  main: UVTransform & { power: number; skew: number; polar: boolean }
  mask?: UVTransform
  fadeU: Pair
  fadeV: Pair
  vertex?: UVTransform & { amount: number }
  distort?: UVTransform & { strength: number }
  dissolve?: UVTransform & {
    amount: number
    softness: number
    direction: number
    byAlpha: boolean
    edgeColor: RGB
    edgeWidth: number
  }
  fresnel?: { power: number; invert: boolean; alpha: number; color: RGB }
  softDistance?: number
  nearFade: Pair
}

// UV and gain controls are enabled together. Dissolve is optional.
export function customPorts(hasDissolve: boolean): Port[] {
  const ports: Port[] = ['uvOffsetU', 'uvOffsetV', 'gain']
  if (hasDissolve) ports.unshift('dissolve')
  return ports
}

// The description and the TSL builder must agree on these compile-time branches.
export const usesEdgeFade = (d: Look) => d.fadeU.some(x => x > 0.0001) || d.fadeV.some(x => x > 0.0001)
export const usesNearFade = (d: Look) => Math.fround(d.nearFade[1]) > Math.fround(d.nearFade[0])

type Check = (value: unknown, path: string) => void
type Rules<T> = { [K in keyof T]-?: Check }
function record(value: unknown, path: string): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    reject(path, 'expected a plain object')
  return value as Record<string, unknown>
}
function shape<T>(rules: Rules<T>): Check {
  const checks: Record<string, Check> = rules
  return (value, path) => {
    const obj = record(value, path)
    for (const key of Object.keys(obj)) {
      if (!Object.hasOwn(checks, key)) reject(child(path, key), 'unsupported appearance property')
      if (obj[key] === undefined) reject(child(path, key), 'omit undefined properties')
    }
    for (const [key, check] of Object.entries(checks)) {
      check(Object.hasOwn(obj, key) ? obj[key] : undefined, child(path, key))
    }
  }
}
const optional =
  (check: Check): Check =>
  (v, p) => {
    if (v !== undefined) check(v, p)
  }
const choice =
  (...options: unknown[]): Check =>
  (v, p) => {
    if (!options.includes(v)) reject(p, `expected one of ${options.join(', ')}`)
  }
function finite(v: unknown, p: string): asserts v is number {
  if (typeof v !== 'number' || !Number.isFinite(Math.fround(v))) reject(p, 'expected a finite float')
}
const range =
  (min: number, max: number): Check =>
  (v, p) => {
    finite(v, p)
    if (v < min || v > max) reject(p, `expected [${min}, ${max}]`)
  }
const vector =
  (size: number, check: Check = finite): Check =>
  (v, p) => {
    if (!Array.isArray(v) || v.length !== size) reject(p, `expected ${size} components`)
    for (let i = 0; i < size; i++) check(v[i], `${p}/${i}`)
  }
const flag = choice(true, false)
const unit = range(0, 1)
const pair = vector(2)
const hdr = range(0, 32)
const rgb = vector(3, hdr)
const transform = { scale: pair, offset: pair, scroll: pair } satisfies Rules<UVTransform>
const checkLook = shape<Look>({
  id,
  shader: choice('threert/universal'),
  queue(v, p) {
    range(0, 5000)(v, p)
    if (!Number.isInteger(v)) reject(p, 'expected an integer render queue')
  },
  blend: choice('add', 'over'),
  cull: choice('none', 'front', 'back'),
  depthTest: choice('lequal', 'always'),
  textures(v, p) {
    const textures = record(v, p)
    for (const key of Object.keys(textures)) {
      const file = textures[key]
      pngName(file, child(p, key))
    }
  },
  ports(v, p) {
    if (!Array.isArray(v)) reject(p, 'expected an array of scalar inputs')
    const allowed = customPorts(true)
    for (const [index, port] of v.entries()) {
      if (!allowed.includes(port)) reject(child(p, index), 'unknown scalar input')
      if (v.indexOf(port) !== index) reject(child(p, index), 'duplicate scalar input')
    }
  },
  light: vector(4, hdr),
  dark: rgb,
  ramp: vector(2, unit),
  intensity: range(0, 64),
  alpha: unit,
  alphaBoost: range(0.2, 8),
  main: shape<Look['main']>({ ...transform, power: range(0.2, 6), skew: finite, polar: flag }),
  mask: optional(shape<UVTransform>(transform)),
  fadeU: pair,
  fadeV: pair,
  vertex: optional(shape<NonNullable<Look['vertex']>>({ ...transform, amount: finite })),
  distort: optional(shape<NonNullable<Look['distort']>>({ ...transform, strength: unit })),
  dissolve: optional(
    shape<NonNullable<Look['dissolve']>>({
      ...transform,
      amount: unit,
      softness: range(0.005, 0.5),
      direction: range(-1, 1),
      byAlpha: flag,
      edgeColor: rgb,
      edgeWidth: range(0, 0.4),
    }),
  ),
  fresnel: optional(
    shape<NonNullable<Look['fresnel']>>({
      power: range(0.3, 8),
      invert: flag,
      alpha: unit,
      color: rgb,
    }),
  ),
  softDistance: optional(range(0.01, 5)),
  nearFade: pair,
})

export function pngName(value: unknown, path: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.png$/i.test(value) ||
    value.includes('..')
  ) {
    reject(path, 'expected a PNG basename')
  }
}

/** Check serialized input before resolving files, constructing nodes or binding ports. */
export function validateLook(value: unknown, path = '/look'): asserts value is Look {
  checkLook(value, path)
  const def = value as Look
  const maps = ['main']
  for (const key of ['mask', 'distort', 'dissolve', 'vertex'] as const) if (def[key]) maps.push(key)
  for (const key of maps) {
    if (!Object.hasOwn(def.textures, key)) reject(`${path}/textures/${key}`, 'missing texture')
  }
  for (const key of Object.keys(def.textures)) {
    if (!maps.includes(key)) reject(child(path + '/textures', key), 'unused or unsupported texture')
  }
  if (def.ports.length) {
    const ports = customPorts(!!def.dissolve)
    if (def.ports.length !== ports.length || !ports.every(p => def.ports.includes(p))) {
      reject(`${path}/ports`, `expected [] or [${ports.join(', ')}]`)
    }
  }
}
