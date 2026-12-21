import { create as qiPort } from './ports/qi/index.ts'
import { create as scanPort } from './ports/scan/index.ts'
import { create as bladePort } from './ports/blade/index.ts'
import { create as holePort } from './ports/cosmic/index.ts'
import { create as riftPort } from './ports/rift/index.ts'
import { create as exPort } from './ports/ex/index.ts'
import { create as courtPort } from './ports/court/index.ts'
import { create as bloomPort } from './ports/bloom/index.ts'
import { create as blastPort } from './ports/blast/index.ts'
import { create as thunderPort } from './ports/thunder/index.ts'
import { create as eyePort } from './ports/eye/index.ts'
import { create as swordPort } from './ports/sword/index.ts'
import type { Factory } from './ports/contract.ts'
const factories: Record<string, Factory> = {
  qi: qiPort,
  scan: scanPort,
  blade: bladePort,
  hole: holePort,
  rift: riftPort,
  ex: exPort,
  court: courtPort,
  bloom: bloomPort,
  blast: blastPort,
  thunder: thunderPort,
  eye: eyePort,
  sword: swordPort,
  field: holePort,
}

export async function bindPort(h) {
  let skill: Awaited<ReturnType<Factory>> | undefined,
    signature = '',
    id = ''
  const aim = { at: h.at, yaw: 0, custom: false }
  const base = h.base
  async function dispose() {
    if (!skill) return
    const previous = skill
    skill = undefined
    previous.dispose()
    h.root.clear()
    h.root.userData = {}
  }
  async function select(a, point, _reset, values = {}) {
    aim.yaw = point ? Math.atan2(point.x, point.z) - Math.atan2(base.x, base.z) : 0
    const params = Object.fromEntries(
      a.parameters.filter(p => !p.live).map(p => [p.id, values[p.id] ?? p.value]),
    )
    const next = JSON.stringify(params)
    if (skill && signature === next) return
    await dispose()
    id = a.id
    const root = h.root
    const factory = factories[h.id]
    if (!factory) throw Error('Unregistered study ' + h.id)
    skill = await factory({ ...h, params, root })
    signature = next
  }
  return { select, draw: frame => skill.draw(frame), aim: () => aim, id: () => id, dispose }
}
