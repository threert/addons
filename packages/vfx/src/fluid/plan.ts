import { check, child, EffectError, fail } from '../error.ts'
import { freeze, record, snapshot } from '../source.ts'
import { planSimulationStages } from '../stages/index.ts'
import type { FluidBox, FluidCombustion, FluidInputs, FluidOptions, FluidPlan, FluidVector } from './types.ts'

const root = '/fluid',
  zero: FluidVector = [0, 0, 0]
// The diagonally scaled pressure Laplacian has spectrum in [0,2].
// Use the previous increment to accelerate slowly varying pressure modes.
export const jacobiWeight = 0.95,
  momentum = 0.7
const frameKeys = ['wind', 'sources', 'obstacles']
const fields = [
  'format',
  'min',
  'max',
  'resolution',
  'hz',
  'maxSubsteps',
  'pressureIterations',
  'maxSources',
  'maxObstacles',
  'budgetBytes',
  'velocityDissipation',
  'densityDissipation',
  'temperatureDissipation',
  'emissionDissipation',
  'buoyancy',
  'weight',
  'vorticityConfinement',
  'combustion',
  'maxVelocity',
  ...frameKeys,
]

function capture<T extends FluidInputs>(value: T, p: string, keys: readonly string[]) {
  record(value as unknown, p, keys)
  for (const key of ['sources', 'obstacles'] as const) {
    const list = value[key]
    if (list !== undefined)
      check(Array.isArray(list) && list.length <= 64, p + '/' + key, 'expected at most 64 entries')
  }
  try {
    return snapshot(value) as T
  } catch (error) {
    if (error instanceof EffectError) fail(p + error.pointer, error.expected)
    throw error
  }
}
function number(x: unknown, p: string, min: number, max: number, integer = false): asserts x is number {
  check(
    typeof x === 'number' && x >= min && x <= max && (!integer || Number.isInteger(x)),
    p,
    'expected ' + (integer ? 'an integer' : 'a number') + ' from ' + min + ' to ' + max,
  )
}
function vector(v: FluidVector, p: string, min = -1e6, max = 1e6, integer = false) {
  check(Array.isArray(v) && v.length === 3, p, 'expected three components')
  for (let i = 0; i < 3; i++) number(v[i], child(p, i), min, max, integer)
}
function box(b: FluidBox, p: string) {
  vector(b.min, p + '/min')
  vector(b.max, p + '/max')
  for (let i = 0; i < 3; i++)
    check(
      Math.fround(b.min[i]) < Math.fround(b.max[i]),
      p + '/max/' + i,
      'expected bounds increasing in float32',
    )
}

function reaction(data: FluidCombustion | undefined) {
  if (data === undefined) return
  const p = root + '/combustion'
  const defaults = {
    burnRate: 3,
    ignitionTemperature: 0.2,
    fuelDissipation: 0,
    heatYield: 1,
    smokeYield: 0.5,
    emissionYield: 2,
  }
  record(data as unknown, p, Object.keys(defaults))
  const result = { ...defaults, ...data }
  for (const [key, value] of Object.entries(result)) number(value, child(p, key), 0, 1e4)
  return result
}

function inputs(data: FluidInputs, p: string, maxSources: number, maxObstacles: number, burning: boolean) {
  const { wind = zero, sources = [], obstacles = [] } = data
  vector(wind, p + '/wind', -1e4, 1e4)
  check(sources.length <= maxSources, p + '/sources', 'source capacity exceeded')
  check(obstacles.length <= maxObstacles, p + '/obstacles', 'obstacle capacity exceeded')
  for (const [i, source] of sources.entries()) {
    const s = child(p + '/sources', i)
    record(source as unknown, s, [
      'position',
      'radius',
      'velocity',
      'density',
      'temperature',
      'emission',
      'fuel',
    ])
    check(source.fuel === undefined || burning, s + '/fuel', 'fuel requires combustion settings')
    vector(source.position, s + '/position')
    number(source.radius, s + '/radius', 1e-5, 1e6)
    if (source.velocity !== undefined) vector(source.velocity, s + '/velocity', -1e4, 1e4)
    for (const key of ['density', 'temperature', 'emission', 'fuel'] as const) {
      if (source[key] !== undefined) number(source[key], s + '/' + key, 0, 1e4)
    }
  }
  for (const [i, obstacle] of obstacles.entries()) {
    const s = child(p + '/obstacles', i)
    record(obstacle as unknown, s, ['min', 'max'])
    box(obstacle, s)
  }
  return { wind, sources, obstacles }
}

function schedule(size: FluidVector, cells: number, iterations: number, vortices: boolean) {
  return planSimulationStages(
    {
      resources: {
        mask: { kind: 'grid', size, format: 'u32' },
        state: { kind: 'buffer', length: cells * 8, format: 'f32' },
        ...(vortices ? { curl: { kind: 'buffer', length: cells * 4, format: 'f32' } as const } : {}),
        divergence: { kind: 'grid', size, format: 'f32' },
        pressure: { kind: 'grid', size, format: 'f32' },
      },
      sequence: [
        { id: 'walls', kernel: 'walls', iterate: 'mask', writes: ['mask'] },
        {
          id: 'advect',
          kernel: 'advect',
          iterate: 'mask',
          reads: ['mask', 'state'],
          writes: vortices ? ['state', 'curl'] : ['state'],
        },
        ...(vortices
          ? [
              {
                id: 'confine',
                kernel: 'confine',
                iterate: 'mask',
                reads: ['mask', 'state', 'curl'],
                writes: ['state'],
              },
            ]
          : []),
        {
          id: 'diverge',
          kernel: 'diverge',
          iterate: 'divergence',
          reads: ['state'],
          writes: ['divergence', 'pressure'],
        },
        {
          id: 'relax',
          kernel: 'relax',
          iterate: 'pressure',
          reads: ['mask', 'divergence', 'pressure'],
          writes: ['pressure'],
          iterations,
        },
        {
          id: 'project',
          kernel: 'project',
          iterate: 'mask',
          reads: ['mask', 'pressure', 'state'],
          writes: ['state'],
        },
      ],
    },
    root + '/stages',
  )
}

export function planFluid(options: FluidOptions): FluidPlan {
  const data = capture(options, root, fields)
  const {
    format = 'threert.fluid/1',
    min,
    max,
    resolution,
    hz = 60,
    maxSubsteps = 8,
    pressureIterations = 24,
    maxSources = 8,
    maxObstacles = 8,
    budgetBytes = 128 * 1024 ** 2,
    velocityDissipation = 0.15,
    densityDissipation = 0.3,
    temperatureDissipation = 0.8,
    emissionDissipation = 2,
    buoyancy = 1,
    weight = 0.05,
    vorticityConfinement = 0,
    maxVelocity = 32,
  } = data
  check(format === 'threert.fluid/1', root + '/format', 'expected threert.fluid/1')
  box(data, root)
  vector(resolution, root + '/resolution', 4, 256, true)
  const cells = resolution[0] * resolution[1] * resolution[2]
  check(cells <= 1 << 21, root + '/resolution', 'expected at most 2,097,152 cells')
  const spacing = resolution.map((n, i) => (max[i] - min[i]) / n) as [number, number, number]
  for (let i = 0; i < 3; i++)
    check(
      spacing[i] >= Math.max(1e-4, Math.abs(min[i]) * 2 ** -20, Math.abs(max[i]) * 2 ** -20),
      root + '/max/' + i,
      'cell is too small for stable float32 world coordinates',
    )
  check(
    Math.max(...spacing) <= 64 * Math.min(...spacing),
    root + '/resolution',
    'cell aspect ratio exceeds 64',
  )
  number(hz, root + '/hz', 1, 240, true)
  number(maxSubsteps, root + '/maxSubsteps', 1, 16, true)
  number(pressureIterations, root + '/pressureIterations', 1, 64, true)
  number(maxSources, root + '/maxSources', 0, 64, true)
  number(maxObstacles, root + '/maxObstacles', 0, 64, true)
  number(budgetBytes, root + '/budgetBytes', 1, 256 * 1024 ** 2, true)
  number(maxVelocity, root + '/maxVelocity', 1e-4, 1e4)
  for (const [key, value] of Object.entries({
    velocityDissipation,
    densityDissipation,
    temperatureDissipation,
    emissionDissipation,
    buoyancy,
    weight,
    vorticityConfinement,
  })) {
    number(value, root + '/' + key, 0, 1e4)
  }
  const combustion = reaction(data.combustion)
  const defaults = inputs(data, root, maxSources, maxObstacles, !!combustion)
  const stages = schedule(resolution, cells, pressureIterations, vorticityConfinement > 0)
  const controlBytes = 16 * (3 + 3 * maxSources + 2 * maxObstacles)
  const textureBytes = cells * 8,
    readbackBytes = cells * 40
  const residentBytes = stages.storageBytes + textureBytes + controlBytes + 16
  check(
    residentBytes <= budgetBytes,
    root + '/budgetBytes',
    'resident storage requires ' + residentBytes + ' bytes',
  )
  return freeze({
    format,
    min,
    max,
    resolution,
    cells,
    spacing,
    hz,
    maxSubsteps,
    pressureIterations,
    maxSources,
    maxObstacles,
    budgetBytes,
    velocityDissipation,
    densityDissipation,
    temperatureDissipation,
    emissionDissipation,
    buoyancy,
    weight,
    vorticityConfinement,
    ...(combustion && { combustion }),
    maxVelocity,
    ...defaults,
    stages,
    controlBytes,
    textureBytes,
    readbackBytes,
    residentBytes,
  })
}

export function advance(plan: FluidPlan, frame: number, dt: number, changes: FluidInputs = {}) {
  check(
    typeof dt === 'number' && dt >= 0 && dt <= plan.maxSubsteps / plan.hz,
    root + '/dt',
    'invalid duration or too many substeps',
  )
  const substeps = dt > 0 ? Math.max(1, Math.ceil(dt * plan.hz - 1e-12)) : 0
  check(!substeps || Math.fround(dt / substeps) > 0, root + '/dt', 'duration underflows float32')
  check(!substeps || frame < 0xffffffff, root + '/frame', 'reset the exhausted frame counter')
  const next = capture(changes, root + '/inputs', frameKeys)
  const { wind, sources, obstacles } = inputs(
    {
      wind: next.wind === undefined ? plan.wind : next.wind,
      sources: next.sources === undefined ? plan.sources : next.sources,
      obstacles: next.obstacles === undefined ? plan.obstacles : next.obstacles,
    },
    root + '/inputs',
    plan.maxSources,
    plan.maxObstacles,
    !!plan.combustion,
  )
  const step = substeps ? Math.fround(dt / substeps) : 0
  const decay = [
    plan.velocityDissipation,
    plan.densityDissipation,
    plan.temperatureDissipation,
    plan.emissionDissipation,
  ].map(rate => Math.fround(Math.exp(-rate * step)))
  // Resolve the half-open box once. A float32 shader and the double
  // reference must agree even if a box face goes through a cell centre.
  function boundary(p: FluidVector) {
    return p.map((v, k) =>
      Math.min(plan.resolution[k], Math.max(0, Math.ceil((v - plan.min[k]) / plan.spacing[k] - 0.5 - 1e-9))),
    )
  }
  const boxes = obstacles.map(b => ({ min: boundary(b.min), max: boundary(b.max) }))
  const fuelDecay = plan.combustion ? Math.fround(Math.exp(-plan.combustion.fuelDissipation * step)) : 1
  const burn = plan.combustion ? Math.fround(-Math.expm1(-plan.combustion.burnRate * step)) : 0
  return { substeps, step, wind, sources, obstacles: boxes, decay, fuelDecay, burn }
}
export type FluidStep = ReturnType<typeof advance>
