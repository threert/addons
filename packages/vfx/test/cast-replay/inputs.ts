import { live, type Recording } from '../replay/host.ts'

export interface Cast extends Recording {
  release: string
  drain: number[]
}

export function cast(): Cast {
  return {
    seeds: { swords: 113, charge: 734 },
    ticks: [...live()],
    release: 'end-both',
    drain: Array.from({ length: 100 }, (_, i) => [16667, 16666, 16667][i % 3] / 1e6),
  }
}
