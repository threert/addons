import type {
  Curve,
  EffectDefinition,
  EmitterProfile,
  Layer,
  Motion,
  ParticleOutput,
  RGB,
  Span,
  Track,
} from '../../../../src/index.ts'

type Emitter = Extract<Layer, { type: 'emitter' }>
type RGBA = [number, number, number, number]
type Shape = ParticleOutput['shape']
type Signal = 'impact' | 'finisher' | 'contact'
type Launch = {
  life: Span
  size: EmitterProfile['startSize']
  color: EmitterProfile['startColor']
  motion?: Partial<Motion>
  outputs?: Record<string, ParticleOutput>
  source?: Emitter['inputs']
  detail?: boolean
  simulation?: Emitter['simulation']
}

const layers: Record<string, Layer> = {},
  timeline: Record<string, Track> = {}
const zero: RGB = [0, 0, 0],
  none: [number, number] = [0, 0],
  spin: [number, number] = [0, Math.PI * 2]
const identity = [0, 0, 0, 1] as const,
  s = Math.SQRT1_2
const roll = (z: [number, number]): Motion['startRotation'] => [none, none, z]
const yaw = (y: [number, number]): Motion['startRotation'] => [none, y, none]
const basis = { offset: zero, angles: zero, scale: [1, 1, 1] as RGB }
const cone = (radius: number, angle: number, thickness = 1): Motion['shape'] => ({
  kind: 'cone',
  ...basis,
  radius,
  thickness,
  arc: 2 * Math.PI,
  angle,
})
const circle = (radius: number, thickness = 1): Motion['shape'] => ({
  kind: 'circle',
  ...basis,
  radius,
  thickness,
  arc: 2 * Math.PI,
})
const brake = (drag: number) => ({ speed: 1000, dampen: 0, drag, bySize: false, bySpeed: false })
const sprite: Shape = { kind: 'sprite' }
const stretched = (length: number, speed: number): Shape => ({ kind: 'stretched', length, speed })
const trail = (lifetime: number): Shape => ({
  kind: 'trail',
  lifetime,
  minVertexDistance: 0.025,
  space: 'world',
  dieWithParticles: false,
  sizeAffectsWidth: true,
  inheritParticleColor: true,
  width: [
    [0, 0.94],
    [0.12, 1],
    [0.48, 0.66],
    [0.78, 0.32],
    [1, 0],
  ],
})
const atlas = (rows = 2) => ({ columns: 2, rows, frame: 'random' as const })
const atPoint = { position: { event: 'point' } },
  onNormal = { ...atPoint, direction: { event: 'normal' } }
const onHead = { position: { binding: 'head' } }
const mix = (from: RGB, to: RGB) => ({ from: [...from, 1] as RGBA, to: [...to, 1] as RGBA })
const amber = 'M_FX_Qigong_GlowAmber',
  hot = 'M_FX_Qigong_GlowHot',
  spark = 'M_FX_Qigong_Spark'
const fire = 'M_FX_Qigong_StreamAmber'
const flare: Curve = [
  [0, 0.8],
  [0.125, 0.98],
  [0.25, 0.83],
  [0.5, 0.28],
  [0.75, 0.07],
  [1, 0],
]
const taper: Curve = [
  [0, 1],
  [0.45, 0.97],
  [0.74, 0.59],
  [1, 0],
]
const shrink: Curve = [
  [0, 1],
  [0.23, 0.88],
  [0.72, 0.42],
  [1, 0.04],
]
const echo = 0.19

function emitter(name: string, launch: Launch, output: ParticleOutput) {
  const { life, size, color, source = atPoint, motion, outputs, simulation, detail } = launch
  layers[name] = {
    type: 'emitter',
    inputs: source,
    ...(simulation && { simulation }),
    settings: {
      importance: detail ? 'detail' : 'primary',
      lifetime: life,
      startSize: size,
      startColor: color,
      startColorSpace: 'linear',
      space: 'world',
      motion: {
        position: zero,
        rotation: identity,
        shape: { kind: 'point' },
        speed: none,
        startRotation: roll(none),
        angularVelocity: roll(none),
        gravity: zero,
        ...motion,
      },
      output,
      ...(outputs && { outputs }),
    },
  }
}
function cast(layer: string, on: Signal, count = 1, start = 0) {
  timeline[on + layer] = { kind: 'burst', layer, on, count, ...(start && { start }) }
}

layers.CopperEdge = {
  type: 'ribbon',
  inputs: {
    from: { binding: 'grip' },
    to: onHead.position,
    width: {
      linear: [
        [0, 0.064],
        [0.09, 0.108],
        [0.235, 0.179],
        [0.315, 0.147],
        [0.38, 0.076],
      ],
    },
    tint: [2.3, 0.374, 0.036],
    gain: {
      linear: [
        [0, 0.28],
        [0.065, 0.72],
        [0.235, 1.03],
        [0.292, 0.89],
        [0.365, 0.45],
      ],
    },
  },
}
layers.HammerHeat = {
  type: 'light',
  inputs: onHead,
  settings: {
    color: [1, 0.198, 0.028],
    intensity: 1.7,
    radius: 2.25,
    envelope: {
      duration: 0.375,
      duringTail: 'continue',
      curve: [
        [0, 0.12],
        [0.28, 0.47],
        [0.72, 1],
        [1, 0.22],
      ],
    },
  },
}
emitter(
  'HotWake',
  { source: onHead, life: [0.065, 0.095], size: [0.26, 0.405], color: [1, 0.44, 0.085, 0.69] },
  {
    material: amber,
    shape: sprite,
    opacity: [
      [0, 0.68],
      [0.24, 0.55],
      [1, 0],
    ],
    size: shrink,
  },
)
emitter(
  'Filings',
  {
    source: onHead,
    detail: true,
    life: [0.135, 0.295],
    size: [0.061, 0.119],
    color: mix([1, 0.19, 0.015], [1, 0.8, 0.35]),
    motion: {
      shape: { kind: 'sphere', ...basis, radius: 0.093, thickness: 1 },
      speed: [0.22, 1.14],
      gravity: [0, -5.55, 0],
    },
  },
  { material: hot, shape: sprite, opacity: taper, size: shrink },
)
// Keep the opener and closer literal so typed sendEvent('lift', ...) requires sourceEventId.
const swings = {
  sweep: { kind: 'window', layer: 'CopperEdge', on: 'swing', until: 'lift', tail: 0.105 },
  heat: { kind: 'window', layer: 'HammerHeat', on: 'swing', until: 'lift', tail: 0.045 },
  wake: { kind: 'burst', layer: 'HotWake', on: 'swing', until: 'lift', every: 0.0167, count: 1 },
  filings: {
    kind: 'burst',
    layer: 'Filings',
    on: 'swing',
    until: 'lift',
    every: 0.034,
    start: 0.025,
    count: 2,
  },
} as const satisfies Record<string, Track>

// The strike anchor is the hammer head 23 cm off the surface. Local +Z points along
// the incoming normal. Rotate the disc's +Y face onto that axis before projecting it.
function blow(
  on: Signal,
  name: string,
  start: number,
  life: number,
  width: number,
  tone: RGBA,
  gain: number,
  core: number,
  ring: number,
  waveLife: number,
  light: number,
) {
  emitter(
    name,
    {
      life,
      size: width,
      color: tone,
      source: { ...onNormal, gain },
      motion: { position: [0, 0, 0.034] },
      outputs: {
        core: {
          material: hot,
          shape: sprite,
          scale: core / width,
          gain: 1.32,
          opacity: [
            [0, 0.98],
            [0.15, 1],
            [0.4, 0.52],
            [0.72, 0.14],
            [1, 0],
          ],
          size: [
            [0, 0.54],
            [0.18, 1],
            [0.4, 0.86],
            [1, 0.17],
          ],
        },
      },
    },
    {
      material: 'M_FX_Qigong_Flare',
      shape: sprite,
      opacity: flare,
      size: [
        [0, 0.47],
        [0.13, 1],
        [0.31, 0.98],
        [0.69, 0.61],
        [1, 0.23],
      ],
    },
  )
  cast(name, on, 1, start)
  const wave = name + 'Wave'
  emitter(
    wave,
    {
      life: waveLife,
      size: ring,
      color: [1, 0.49, 0.094, 1],
      source: { ...onNormal, gain: 0.76 },
      motion: { position: [0, 0, -0.164], rotation: [s, 0, 0, s], startRotation: yaw(spin) },
    },
    {
      material: 'M_FX_Sword_Shock',
      shape: { kind: 'mesh', mesh: 'SM_FX_SwordDisc' },
      opacity: [
        [0, 0.87],
        [0.125, 1],
        [0.45, 0.76],
        [0.78, 0.29],
        [1, 0],
      ],
      size: [
        [0, 0.16],
        [0.125, 0.49],
        [0.3125, 0.75],
        [0.61, 0.93],
        [1, 1],
      ],
      bindings: {
        dissolve: {
          curve: [
            [0, 0],
            [0.29, 0.065],
            [0.64, 0.39],
            [1, 0.95],
          ],
          sample: 'stepStart',
        },
      },
    },
  )
  cast(wave, on, 1, start)
  const lamp = name + 'Light'
  layers[lamp] = {
    type: 'light',
    inputs: atPoint,
    settings: {
      color: [1, start ? 0.24 : 0.4, 0.078],
      intensity: light,
      radius: on === 'impact' ? 3.05 : 4.4,
      offset: [0, 0.42, 0],
      envelope: {
        duration: waveLife,
        duringTail: 'continue',
        curve: [
          [0, 0.86],
          [0.068, 1],
          [0.29, 0.37],
          [0.57, 0.12],
          [1, 0],
        ],
      },
    },
  }
  timeline[lamp] = { kind: 'window', layer: lamp, on, start, duration: waveLife * 0.4, tail: waveLife * 0.6 }
}
blow('impact', 'Shear', 0, 0.114, 2.55, [1, 0.82, 0.48, 1], 0.52, 0.964, 1.89, 0.22, 7.8)
blow('finisher', 'Anvil', 0, 0.118, 3.96, [1, 0.79, 0.41, 1], 0.59, 1.24, 2.285, 0.176, 15.2)
blow('finisher', 'Reheat', echo, 0.129, 4.79, [1, 0.577, 0.166, 1], 0.49, 1.11, 3.75, 0.48, 12.5)
layers.SonicRim = {
  type: 'mesh',
  settings: { shape: 'ring', surface: 'floor', offset: [0, 0.021, 0] },
  inputs: {
    ...atPoint,
    tint: [2.72, 0.64, 0.075],
    scale: {
      linear: [
        [0, 0.28],
        [0.037, 0.75],
        [0.082, 1.11],
        [0.16, 1.58],
        [0.31, 1.97],
      ],
    },
    gain: {
      linear: [
        [0, 0.6],
        [0.017, 1.08],
        [0.095, 0.58],
        [0.285, 0.1],
        [0.31, 0],
      ],
    },
  },
}
timeline.rim = {
  kind: 'window',
  layer: 'SonicRim',
  on: 'finisher',
  start: echo + 0.012,
  duration: 0.071,
  tail: 0.237,
}

function stamp(name: string, on: Signal, life: number, x: number, z: number) {
  emitter(
    name,
    {
      life,
      size: { x, y: x, z },
      color: [1, 1, 1, 1],
      source: { ...onNormal, tint: [2.4, 0.31, 0.016] },
      motion: { position: [0, 0, -0.216], rotation: [s, 0, 0, s], startRotation: yaw([-0.23, 0.23]) },
    },
    {
      material: 'M_FX_Starblade_GroundCrack',
      shape: { kind: 'mesh', mesh: 'SM_FX_StarbladeDisc' },
      opacity: [
        [0, 0.09],
        [0.061, 0.97],
        [0.18, 0.83],
        [0.37, 0.57],
        [0.68, 0.26],
        [1, 0],
      ],
      size: [
        [0, 0.64],
        [0.1, 0.96],
        [0.23, 1],
        [1, 1],
      ],
      bindings: {
        uvOffsetU: {
          curve: [
            [0, 0],
            [1, 0.018],
          ],
        },
      },
    },
  )
  cast(name, on)
}
stamp('Sear', 'impact', 0.66, 1.1, 0.77)
stamp('SplitAnvil', 'finisher', 1.49, 2.2, 1.61)

function jet(
  name: string,
  life: Span,
  size: Span,
  speed: [number, number],
  angle: number,
  drag: number,
  shape: Shape,
  color: Launch['color'],
  gain = 1,
) {
  emitter(
    name,
    {
      life,
      size,
      color,
      source: { ...onNormal, gain },
      motion: { shape: cone(0.078, angle, 0.8), speed, limit: brake(drag) },
    },
    { material: shape.kind === 'trail' ? fire : spark, shape, opacity: taper, size: shrink },
  )
}
jet(
  'GoldNeedles',
  [0.125, 0.208],
  [0.052, 0.1],
  [7.4, 11.48],
  0.61,
  2.18,
  stretched(3.1, 0.038),
  mix([1, 0.78, 0.29], [1, 1, 0.91]),
  1.28,
)
jet(
  'CopperFan',
  [0.183, 0.365],
  [0.046, 0.091],
  [4.88, 8.86],
  1.16,
  2.95,
  stretched(2.45, 0.041),
  mix([1, 0.23, 0.034], [1, 0.81, 0.29]),
)
jet(
  'LiquidGold',
  [0.203, 0.302],
  [0.15, 0.255],
  [5.77, 9.77],
  1.02,
  1.95,
  trail(0.66),
  mix([1, 0.41, 0.049], [1, 0.88, 0.36]),
  1.25,
)
jet(
  'Uprush',
  [0.173, 0.251],
  [0.057, 0.11],
  [10.85, 15.6],
  0.537,
  2.64,
  stretched(4.3, 0.062),
  mix([1, 0.66, 0.135], [1, 1, 0.91]),
)
jet(
  'FurnaceSpray',
  [0.094, 0.158],
  [0.047, 0.098],
  [19.72, 27.84],
  1.217,
  8.9,
  stretched(3.16, 0.027),
  mix([1, 0.364, 0.052], [1, 0.95, 0.54]),
  1.07,
)
jet(
  'Honey',
  [0.256, 0.436],
  [0.107, 0.193],
  [3.71, 7.1],
  1.16,
  3.2,
  trail(0.52),
  mix([1, 0.29, 0.033], [1, 0.74, 0.14]),
  1.13,
)
cast('GoldNeedles', 'impact', 12)
cast('GoldNeedles', 'finisher', 23)
cast('CopperFan', 'impact', 17, 0.013)
cast('CopperFan', 'finisher', 25, 0.013)
cast('LiquidGold', 'impact', 4)
cast('LiquidGold', 'finisher', 7, 0.008)
cast('Uprush', 'finisher', 13, 0.005)
cast('FurnaceSpray', 'finisher', 19)
cast('Honey', 'finisher', 11, echo + 0.009)

emitter(
  'SideSpit',
  {
    life: [0.13, 0.26],
    size: [0.043, 0.081],
    color: mix([1, 0.26, 0.04], [1, 0.98, 0.54]),
    source: onNormal,
    motion: { position: [0, 0, -0.102], shape: circle(0.112), speed: [5.8, 10.23], limit: brake(2.5) },
  },
  { shape: stretched(3, 0.037), material: spark, opacity: taper, size: shrink },
)
cast('SideSpit', 'impact', 9)
cast('SideSpit', 'finisher', 22, echo)
emitter(
  'Oxide',
  {
    detail: true,
    life: [0.27, 0.58],
    size: [0.049, 0.109],
    color: mix([0.008, 0.004, 0.002], [0.046, 0.014, 0.009]),
    source: onNormal,
    motion: {
      shape: cone(0.107, 0.94),
      speed: [2.53, 4.4],
      gravity: [0, 0, -12.91],
      startRotation: roll(spin),
      angularVelocity: roll([-11.2, 11.2]),
    },
  },
  {
    material: 'M_FX_Sword_Shard',
    shape: sprite,
    atlas: atlas(1),
    opacity: [
      [0, 0.36],
      [0.12, 0.97],
      [0.73, 0.93],
      [1, 0],
    ],
    size: [
      [0, 0.8],
      [0.29, 1],
      [1, 0.48],
    ],
  },
)
cast('Oxide', 'impact', 9, 0.003)
cast('Oxide', 'finisher', 14, 0.018)
emitter(
  'Charcoal',
  {
    detail: true,
    life: [0.286, 0.526],
    size: [0.32, 0.51],
    color: [0.015, 0.009, 0.007, 1],
    source: onNormal,
    motion: {
      position: [0, 0, -0.079],
      shape: circle(0.23, 0.5),
      speed: [1.4, 3.3],
      gravity: [0, 0, 1.39],
      limit: brake(4.3),
      startRotation: roll(spin),
      angularVelocity: roll([-0.84, 0.84]),
    },
  },
  {
    material: 'M_FX_Qigong_Smoke',
    shape: sprite,
    atlas: atlas(),
    opacity: [
      [0, 0],
      [0.16, 0.43],
      [0.37, 0.28],
      [1, 0],
    ],
    size: [
      [0, 0.42],
      [0.31, 0.92],
      [1, 1.53],
    ],
  },
)
cast('Charcoal', 'impact', 5, 0.018)
cast('Charcoal', 'finisher', 8, 0.026)
emitter(
  'AshBelt',
  {
    detail: true,
    life: [0.37, 0.754],
    size: [0.21, 0.52],
    color: [0.093, 0.032, 0.012, 1],
    source: onNormal,
    motion: {
      position: [0, 0, -0.092],
      shape: circle(0.61, 0.57),
      speed: [2.35, 4.64],
      limit: brake(3.8),
      startRotation: roll(spin),
      angularVelocity: roll([-1.6, 1.6]),
    },
  },
  {
    material: 'M_FX_Sword_Dust',
    shape: sprite,
    atlas: atlas(),
    opacity: [
      [0, 0],
      [0.11, 0.36],
      [0.34, 0.28],
      [1, 0],
    ],
    size: [
      [0, 0.39],
      [0.3, 1.01],
      [1, 1.48],
    ],
  },
)
cast('AshBelt', 'finisher', 15, echo + 0.023)

// A molten particle is consumed once, at the swept surface crossing. Its signal
// drives the same two finite tracks during normal playback and bounded release.
function falling(behavior: 'molten' | 'fine'): Emitter['simulation'] {
  return {
    hz: 120,
    behaviors: [behavior],
    contact: { surface: 'floor', response: 'kill', once: true, signal: 'contact' },
  }
}
emitter(
  'FallingScale',
  {
    life: 0.89,
    size: [0.058, 0.115],
    color: mix([1, 0.16, 0.014], [1, 0.71, 0.123]),
    simulation: falling('fine'),
    source: onNormal,
    motion: { shape: cone(0.17, 0.968), speed: [2.58, 4.25] },
  },
  {
    material: hot,
    shape: sprite,
    opacity: taper,
    size: [
      [0, 1],
      [0.47, 0.8],
      [1, 0.56],
    ],
  },
)
cast('FallingScale', 'impact', 12, 0.024)
cast('FallingScale', 'finisher', 21, echo + 0.012)
emitter(
  'SparkMist',
  {
    life: 1.07,
    size: [0.043, 0.115],
    color: mix([1, 0.196, 0.029], [1, 0.83, 0.248]),
    simulation: falling('fine'),
    source: onNormal,
    motion: { position: [0, 0, 0.012], shape: cone(0.168, 1.027), speed: [3.82, 6.05] },
  },
  {
    material: hot,
    shape: sprite,
    opacity: taper,
    size: [
      [0, 1],
      [0.58, 0.7],
      [1, 0.52],
    ],
  },
)
cast('SparkMist', 'finisher', 36, echo + 0.03)

// Nine bundles are specified only by launch velocity (metres per second), timing
// and spread. No landing coordinates, arrival times or floor angles are baked in.
const flights: [string, number, number, number, number, number, number, number][] = [
  // name, vx, vy, vz, delay, width, count, half angle
  ['West', -4.82, 4.76, 0.72, 0.006, 0.231, 3, 0.052],
  ['WestLow', -3.29, 6.39, -1.34, 0.034, 0.261, 2, 0.067],
  ['WestHigh', -2.23, 7.87, 1.11, 0.019, 0.309, 3, 0.048],
  ['Crown', -0.66, 9.01, -0.36, 0.011, 0.338, 3, 0.053],
  ['Spire', 1.02, 7.95, 0.94, 0.034, 0.286, 3, 0.04],
  ['EastLow', 2.09, 6.08, -1.21, 0.016, 0.213, 2, 0.071],
  ['EastHigh', 2.85, 7.8, -0.12, 0.028, 0.302, 3, 0.052],
  ['East', 4.94, 4.98, 0.52, 0, 0.234, 3, 0.056],
  ['Back', 0.51, 5.12, 2.96, 0.027, 0.189, 2, 0.075],
]
for (const [side, vx, vy, vz, dt, width, count, angle] of flights) {
  const v = Math.hypot(vx, vy, vz),
    d = Math.hypot(vy, vx, v - vz)
  // The motion authoring basis maps +Z onto world -Z without a direction input.
  const rotation = [-vy / d, vx / d, 0, (v - vz) / d] as const
  const name = 'Thread' + side
  emitter(
    name,
    {
      life: 1.24,
      size: [width * 0.565, width],
      color: mix([1, 0.482, 0.086], [1, 0.946, 0.425]),
      source: { ...atPoint, gain: 1.42 },
      simulation: falling('molten'),
      motion: { position: [0, 0.027, 0], rotation, shape: cone(0.018, angle), speed: [v * 0.977, v * 1.032] },
      outputs: {
        bead: {
          material: hot,
          shape: sprite,
          scale: 0.57,
          gain: 0.91,
          opacity: taper,
          size: [
            [0, 1],
            [0.73, 0.9],
            [1, 0.7],
          ],
        },
      },
    },
    {
      material: fire,
      shape: trail(0.364),
      opacity: [
        [0, 0.94],
        [0.23, 1],
        [0.67, 0.91],
        [0.84, 0.76],
        [1, 0.35],
      ],
      size: [
        [0, 1],
        [0.26, 0.95],
        [0.7, 0.69],
        [1, 0.4],
      ],
    },
  )
  cast(name, 'finisher', count, echo + dt)
}

emitter(
  'Ember',
  {
    life: [0.344, 0.579],
    size: [0.136, 0.235],
    color: mix([1, 0.144, 0.013], [1, 0.582, 0.087]),
    source: onNormal,
    motion: { position: [0, 0, 0.029], rotation: [s, 0, 0, s] },
    outputs: {
      hotSpot: {
        material: hot,
        shape: sprite,
        tint: [1, 0.82, 0.36],
        scale: 0.57,
        opacity: [
          [0, 1],
          [0.15, 0.72],
          [0.38, 0],
          [1, 0],
        ],
      },
      reflection: {
        material: amber,
        shape: { kind: 'mesh', mesh: 'SM_FX_StarbladeDisc' },
        offset: [0, -0.021, 0],
        tint: [1, 0.43, 0.093],
        gain: 0.48,
        scale: 2.1,
        opacity: [
          [0, 0.79],
          [0.1, 0.48],
          [0.41, 0.19],
          [1, 0],
        ],
      },
    },
  },
  {
    material: amber,
    shape: sprite,
    opacity: [
      [0, 1],
      [0.12, 0.72],
      [0.23, 0.92],
      [0.44, 0.49],
      [0.62, 0.39],
      [1, 0],
    ],
    size: [
      [0, 1.13],
      [0.36, 1],
      [0.82, 0.54],
      [1, 0.19],
    ],
  },
)
emitter(
  'Spatter',
  {
    life: [0.12, 0.195],
    size: [0.025, 0.051],
    color: mix([1, 0.29, 0.017], [1, 0.83, 0.315]),
    source: onNormal,
    detail: true,
    motion: {
      position: [0, 0, 0.012],
      shape: cone(0.016, 1.07),
      speed: [1.66, 2.52],
      gravity: [0, 0, -16.7],
    },
  },
  { material: spark, shape: stretched(2.11, 0.032), opacity: taper, size: shrink },
)
cast('Ember', 'contact')
cast('Spatter', 'contact', 3)

export const forgeCombo = {
  id: 'ForgeCombo',
  finish: 'idle',
  bindings: {
    grip: { type: 'point3', space: 'world', missing: 'drain' },
    head: { type: 'point3', space: 'world', missing: 'drain' },
  },
  surfaces: { floor: { kind: 'host' } },
  behaviors: {
    molten: [
      { kind: 'gravity', value: [0, -16.66, 0] },
      { kind: 'drag', rate: 0.038 },
    ],
    fine: [
      { kind: 'gravity', value: [0, -12.65, 0] },
      { kind: 'drag', rate: 0.23 },
    ],
  },
  signals: {
    swing: {},
    lift: {},
    impact: { point: 'point3', normal: 'direction3' },
    finisher: { point: 'point3', normal: 'direction3' },
    contact: { point: 'point3', normal: 'direction3' },
  },
  layers,
  timeline: { ...swings, ...timeline },
} satisfies EffectDefinition
