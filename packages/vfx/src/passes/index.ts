import { check, child } from '../error.ts'
import { freeze, record } from '../source.ts'

/** Host rendering features. MaterialProgram remains the only shader contract. */
export interface VfxPassOptions {
  readonly depthOnly?: boolean
  readonly decals?: boolean
  readonly distortion?: boolean
  readonly motionVectors?: boolean
  /** Also reproject opted-in particle draws. Requires motionVectors. */
  readonly particleMotion?: boolean
  /** Per view. Counts logical device bytes for clip histories and row maps. */
  readonly maxParticleHistoryBytes?: number
}

export type VfxPassName =
  'scene' | 'copy' | 'depthOnly' | 'decals' | 'distortion' | 'effects' | 'motionVectors' | 'output'
export type VfxPassResource =
  | 'sceneColor'
  | 'sceneDepth'
  | 'color'
  | 'depth'
  | 'motion'
  | 'motionDepth'
  | 'previousDepth'
  | 'previousTransforms'
  | 'previousParticles'
  | 'nextParticles'
  | 'destination'

export interface VfxPassStep {
  readonly name: VfxPassName
  /** Sampled resources. Depth testing and blending use attachment loads. */
  readonly reads: readonly VfxPassResource[]
  readonly writes: readonly VfxPassResource[]
}

export interface VfxPassPlan {
  readonly options: Required<Omit<VfxPassOptions, 'particleMotion' | 'maxParticleHistoryBytes'>> &
    Pick<VfxPassOptions, 'particleMotion' | 'maxParticleHistoryBytes'>
  readonly steps: readonly VfxPassStep[]
  readonly requirements: {
    readonly sceneColor: true
    readonly sceneDepth: true
    readonly history: boolean
    readonly particleHistoryBudget: number
    readonly samples: 1
    readonly color: 'rgba16float'
    readonly depth: 'depth32float'
  }
  /** Owned single-sample color/depth target pairs, including both history slots. */
  readonly targets: number
  /** Logical texel payload. Excludes host destinations, alignment and driver allocations. */
  readonly bytesPerPixel: number
}

/** Fixed, dependency-ordered schedule for one view. Empty effects scenes cost no draw. */
export function planVfxPasses(options: VfxPassOptions = {}): VfxPassPlan {
  const keys = ['depthOnly', 'decals', 'distortion', 'motionVectors'] as const
  record(options as unknown, '/passes', [...keys, 'particleMotion', 'maxParticleHistoryBytes'])
  const proto = Object.getPrototypeOf(options)
  check(proto === Object.prototype || proto === null, '/passes', 'expected a plain object')
  const features = { depthOnly: false, decals: false, distortion: false, motionVectors: false }
  for (const key of keys) {
    if (!Object.hasOwn(options, key)) continue
    const value = options[key]
    check(typeof value === 'boolean', child('/passes', key), 'expected a boolean')
    features[key] = value
  }
  const particleMotion = options.particleMotion
  if (Object.hasOwn(options, 'particleMotion')) {
    check(typeof particleMotion === 'boolean', '/passes/particleMotion', 'expected a boolean')
    check(!particleMotion || features.motionVectors, '/passes/particleMotion', 'enable motionVectors first')
  }
  const bytes = options.maxParticleHistoryBytes
  if (Object.hasOwn(options, 'maxParticleHistoryBytes')) {
    check(
      particleMotion && typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0,
      '/passes/maxParticleHistoryBytes',
      'expected a positive integer budget with particleMotion enabled',
    )
  }
  const particleHistoryBudget = particleMotion ? (bytes ?? 128 * 1024 * 1024) : 0
  const settings = {
    ...features,
    ...(Object.hasOwn(options, 'particleMotion') && { particleMotion }),
    ...(bytes !== undefined && { maxParticleHistoryBytes: bytes }),
  }
  const steps: VfxPassStep[] = []
  const scene: VfxPassResource[] = ['sceneColor', 'sceneDepth'],
    frame: VfxPassResource[] = ['color', 'depth']
  function add(name: VfxPassName, reads: VfxPassResource[], writes: VfxPassResource[]) {
    steps.push({ name, reads, writes })
  }
  add('scene', [], scene)
  add('copy', scene, frame)
  if (features.depthOnly) add('depthOnly', scene, ['depth'])
  if (features.decals) add('decals', scene, frame)
  if (features.distortion) add('distortion', scene, frame)
  add('effects', scene, frame)
  if (features.motionVectors) {
    const reads: VfxPassResource[] = [...scene, 'previousDepth', 'previousTransforms']
    const writes: VfxPassResource[] = ['motion', 'motionDepth']
    if (particleMotion) {
      reads.push('previousParticles')
      writes.push('nextParticles')
    }
    add('motionVectors', reads, writes)
  }
  add('output', frame, ['destination'])
  const targets = features.motionVectors ? 4 : 2
  return freeze<VfxPassPlan>({
    options: settings,
    steps,
    targets,
    bytesPerPixel: 12 * targets,
    requirements: {
      sceneColor: true,
      sceneDepth: true,
      history: features.motionVectors,
      particleHistoryBudget,
      samples: 1,
      color: 'rgba16float',
      depth: 'depth32float',
    },
  })
}
