import { EffectError, planSimulationStages, type SimulationStages } from '../../../../src/index.ts'

/** Metres and seconds. Grid cells have the perception radius as their side.
 * The simulation is periodic in X and Y, centred on the world origin. */
export const defaultFlock = Object.freeze({
  radius: 0.5,
  spacing: 0.13,
  separation: 5,
  alignment: 4,
  cohesion: 1.25,
  cruiseSpeed: 1.1,
  drive: 1,
  maxSpeed: 1.8,
  maxAcceleration: 5,
})
export type FlockSettings = { readonly [K in keyof typeof defaultFlock]: number }

/** The general planner validates port references and memory budgets. These
 * extra checks express the relationships between the two index levels. */
export function checkFlock(stages: SimulationStages, capacity: number, options: Partial<FlockSettings> = {}) {
  const { resources, sequence } = planSimulationStages(stages)
  function require(ok: unknown, path: string, message: string): asserts ok {
    if (!ok) throw new EffectError(path, message)
  }
  require(Number.isInteger(capacity) &&
    capacity >= 1 &&
    capacity <= 65535, '/capacity', 'expected 1 to 65535 particles')
  require(options !== null &&
    typeof options === 'object' &&
    !Array.isArray(options), '/flock', 'expected a flock configuration')
  const config = { ...defaultFlock, ...options }
  for (const [key, value] of Object.entries(config)) {
    const path = '/flock/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
    require(Object.hasOwn(defaultFlock, key), path, 'unknown flock coefficient')
    require(typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 1000, path, 'expected a coefficient in [0,1000]')
  }
  require(config.radius >= 0.001, '/flock/radius', 'expected at least one millimetre')
  require(config.spacing >= 0.001 &&
    config.spacing <= config.radius, '/flock/spacing', 'spacing must fit within the neighborhood')
  require(config.maxSpeed > 0 &&
    config.cruiseSpeed <=
      config.maxSpeed, '/flock/maxSpeed', 'expected a positive bound at least as large as cruiseSpeed')
  require(config.maxAcceleration > 0, '/flock/maxAcceleration', 'expected a positive acceleration bound')
  const pipeline = ['flockHeading', 'flockBin', 'flockPages', 'flockSteer', 'flockCommit']
  require(sequence.length === pipeline.length, '/stages/sequence', 'expected the five flock stages')
  for (const [i, stage] of sequence.entries()) {
    require(stage.kernel === pipeline[i], stage.pointer + '/kernel', 'expected ' + pipeline[i])
    require(stage.iterations === 1, stage.pointer + '/iterations', 'each flock stage runs once per step')
  }
  const [, bin, page, steer, commit] = sequence
  const words = bin.writes[0],
    pages = page.writes[0]
  for (const stage of [bin, page]) {
    require(stage.clear.includes(stage.writes[0]), stage.pointer +
      '/clear', 'rebuild occupancy on every submission')
  }
  const mask = resources[words],
    upper = resources[pages]
  require(mask?.domain === 'grid3d' && mask.format === 'u32', '/stages/resources/' +
    words, 'expected a u32 membership grid')
  require(upper?.domain === 'grid3d' && upper.format === 'u32', '/stages/resources/' +
    pages, 'expected a u32 page grid')
  const [width, height, blocks] = mask.size
  require(width >= 3 && height >= 3 && blocks * 32 >= capacity, '/stages/resources/' +
    words +
    '/size', 'expected at least 3 × 3 cells with one membership bit per slot')
  require(upper.size[0] === width &&
    upper.size[1] === height &&
    upper.size[2] === Math.ceil(blocks / 32), '/stages/resources/' +
    pages +
    '/size', 'expected one page bit per membership word at matching XY resolution')
  require(page.iterate === words &&
    page.reads[0] === words, page.pointer, 'pages must enumerate the membership grid')
  require(steer.reads[1] === words && steer.reads[2] === pages, steer.pointer +
    '/reads', 'expected matching membership and page grids')
  for (const [i, key] of steer.writes.entries()) {
    const r = resources[key]
    require(r?.domain === 'buffer' &&
      r.format === (i === 2 ? 'u32' : 'f32') &&
      r.length >= capacity, '/stages/resources/' + key, 'expected one steering result per slot')
  }
  const [fx, fy, stats] = steer.writes
  require(commit.reads[1] === fx &&
    commit.reads[2] === fy &&
    commit.reads[3] === words &&
    commit.reads[4] === stats, commit.pointer +
    '/reads', 'expected paired force buffers, membership dimensions and counts')
  return Object.freeze(config)
}
