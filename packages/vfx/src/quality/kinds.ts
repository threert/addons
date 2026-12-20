export const qualityKinds = Object.freeze(['particles', 'ribbons', 'lights', 'meshes', 'arcs'] as const)
export type QualityKind = (typeof qualityKinds)[number]
export type QualityLimits = Partial<Record<QualityKind, number>>
export type QualityBudgets = Readonly<Record<QualityKind, number>>

export const adaptiveBudgets = Object.freeze({
  particles: 4096,
  ribbons: 128,
  lights: 32,
  meshes: 512,
  arcs: 128,
} satisfies QualityBudgets)

export function byKind<T>(make: (kind: QualityKind) => T): Record<QualityKind, T> {
  return {
    particles: make('particles'),
    ribbons: make('ribbons'),
    lights: make('lights'),
    meshes: make('meshes'),
    arcs: make('arcs'),
  }
}

export interface QualityCounters {
  /** Requested = culled + budgeted + drawn. Counts are output units. */
  requested: number
  culled: number
  visible: number
  drawn: number
  budgeted: number
  /** Included in budgeted. Only adaptive detail particles are thinned. */
  thinned: number
  /** Visible primary units, before and after enforcing all limits. */
  primary: number
  primaryDrawn: number
}
