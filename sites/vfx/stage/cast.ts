import type { Host as OriginalHost, Skill } from './contract.ts'
export type { Frame, Sample, Skill } from './contract.ts'
export type Host = OriginalHost & { params: Readonly<Record<string, number>> }
export type Factory = (h: Host) => Skill | Promise<Skill>

export const castControls = [
  {
    id: 'playRate',
    label: 'Cast speed',
    min: 0.3,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    live: true,
  },
  {
    id: 'haloGain',
    label: 'Bloom strength',
    min: 0,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    live: true,
  },
]
