import { bsdfGlassControl } from './glass.ts'
import {
  bsdfLimits,
  bsdfOperand,
  type BsdfPlan,
  type BsdfMedium,
  type BsdfRGB,
  type BsdfScalar,
  type BsdfVector,
} from './plan.ts'
import type { Operand } from '../composition/types.ts'

export interface OpticalMedium<F, V> {
  id: string
  ior: F
  thicknessMm: F
  absorption: V
  scattering?: V
  forward: F
}

type Bounds = readonly [number, number]
const unit: Bounds = [0, 1]
function optical(field: 'thickness' | 'attenuationDistance' | 'ior'): Bounds {
  const { min, max } = bsdfGlassControl(field)
  return [min, max]
}

// A single expression can feed dissimilar destinations. Clamp after the
// shared graph, once per physical field, never at the producer.
const scalarLimits = {
  ratio: unit,
  normalScale: [0, bsdfLimits.normalScale],
  rotation: [-bsdfLimits.radians, bsdfLimits.radians],
  thicknessMm: [0, bsdfLimits.thicknessMm],
  ior: [1, bsdfLimits.ior],
  mediumIor: [bsdfLimits.minMediumIor, bsdfLimits.ior],
  volumeIor: optical('ior'),
  thickness: optical('thickness'),
  attenuationDistance: optical('attenuationDistance'),
} as const
const vectorLimits = {
  color: unit,
  absorptionPerMm: [0, bsdfLimits.absorptionPerMm],
  scatteringPerMm: [0, bsdfLimits.scatteringPerMm],
  emissive: [0, bsdfLimits.emissive],
} as const
export type BsdfScalarReader<F> = (value: BsdfScalar, field?: keyof typeof scalarLimits) => F

/** Keep literals intact. The planner validates their bounds, and the GGX
 * simplifier can specialize constant conductors and dielectric interfaces. */
export function bsdfControls<F, V>(
  plan: BsdfPlan,
  binding: {
    constant(value: number): F
    constantRGB(value: BsdfRGB): V
    scalar(source: Operand, low: number, high: number): F
    vector(source: Operand, low: number, high: number): V
  },
) {
  const scalar: BsdfScalarReader<F> = (value, field = 'ratio') => {
    if (typeof value === 'number') return binding.constant(value)
    const [lo, hi] = scalarLimits[field]
    return binding.scalar(bsdfOperand(plan, value), lo, hi)
  }
  function vector(value: BsdfVector, field: keyof typeof vectorLimits = 'color') {
    if ('length' in value) return binding.constantRGB(value)
    const [lo, hi] = vectorLimits[field]
    return binding.vector(bsdfOperand(plan, value), lo, hi)
  }
  function medium(m: BsdfMedium): OpticalMedium<F, V> {
    return {
      id: m.id,
      ior: scalar(m.ior, 'mediumIor'),
      thicknessMm: scalar(m.thicknessMm, 'thicknessMm'),
      absorption: vector(m.absorptionPerMm, 'absorptionPerMm'),
      scattering: m.scatteringPerMm && vector(m.scatteringPerMm, 'scatteringPerMm'),
      forward: scalar(m.forwardFraction ?? 0.5),
    }
  }
  return { scalar, vector, medium }
}
