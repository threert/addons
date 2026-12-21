import type { Host as OriginalHost, Skill } from '../stage/contract.ts'
export type { Frame, Sample, Skill } from '../stage/contract.ts'
export type Host = OriginalHost & { params: Readonly<Record<string, number>> }
export type Factory = (h: Host) => Skill | Promise<Skill>
