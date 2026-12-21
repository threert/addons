import { physicalControl } from '../composition/physical.ts'

/** The substrate controls transmission. Reflective mix and coat schemas never
 * accept these fields, even on layers statically removed by the planner. */
export const bsdfGlassFields = Object.freeze([
  'transmission',
  'thickness',
  'attenuationColor',
  'attenuationDistance',
  'dispersion',
] as const)

/** The physical surface and layered substrate share units and legal ranges. */
export function bsdfGlassControl(field: (typeof bsdfGlassFields)[number] | 'ior') {
  const { min, max, unit, description } = physicalControl(field)!
  return { min: min!, max: max!, unit, description }
}

/** Uniforms remain live even at a default of zero. */
export function hasTransmission(value: unknown) {
  return value !== undefined && value !== 0
}
