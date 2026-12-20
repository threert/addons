import * as T from 'three/webgpu'
import { check, child } from '../../error.ts'
import { ribbonCommandBytes, ribbonHeaderBytes, ribbonPoints } from '../../execution/weapon-ribbons.ts'
import type { EffectProgram, RibbonSample } from '../../types.ts'
import { compact, duration, type RibbonRequest } from '../ribbons.ts'
import type { WeaponSlot } from './device.ts'

/** The quality allocator needs conservative swept bounds before granting
 * draws. Keep the time and unoriented bounds only. The ordered weapon poses
 * and the actual draw segments exist in device storage. */
interface Stamp {
  time: number
  box: T.Box3
}
interface Track {
  program: EffectProgram
  slot: number
  start: number
  now: number
  marks: readonly Stamp[]
}
export type Tracks = ReadonlyMap<string, Track>
const micros = (time: number) => Math.round(time * 1e6)
const lifetime = (sample: RibbonSample) => Math.max(1, micros(duration(sample)))

export function expandWeaponBounds(
  box: T.Box3,
  track: Track | undefined,
  program: EffectProgram,
  time: number,
  sample: RibbonSample,
) {
  const now = micros(time)
  if (!track || track.program !== program || track.start !== sample.start || now < track.now) return
  const cutoff = now - lifetime(sample)
  for (const mark of track.marks) if (mark.time > cutoff) box.union(mark.box)
}

function stamp(time: number, sample: RibbonSample) {
  const a = new T.Vector3(...sample.from),
    b = new T.Vector3(...sample.to)
  return { time, box: new T.Box3().expandByPoint(a).expandByPoint(b) }
}

export function queueWeapons(
  slot: WeaponSlot,
  previous: Tracks,
  requests: readonly RibbonRequest[],
  granted: Set<string>,
) {
  const { u, f } = slot
  const used = new Set<number>()
  for (const { key } of requests) {
    const row = previous.get(key)
    if (row) used.add(row.slot)
  }
  const tracks = new Map<string, Track>()
  let free = 0,
    points = 0,
    pairs = 0,
    compactions = 0,
    retained = 0,
    submitted = 0,
    triangles = 0
  for (const [i, { key, time, program, sample }] of requests.entries()) {
    const old = previous.get(key)
    const now = micros(time),
      span = lifetime(sample)
    const row =
      old && old.program === program && old.start === sample.start && now >= old.now ? old : undefined
    while (used.has(free)) free++
    const index = old?.slot ?? free
    used.add(index)
    const at = (ribbonHeaderBytes + i * ribbonCommandBytes) / 4
    const live = sample.phase === 'live',
      show = granted.has(key)
    const path = child('/layers', sample.layer)
    check(
      at + 16 <= u.length && index < (u.byteLength - ribbonHeaderBytes) / ribbonCommandBytes,
      path,
      'simultaneous weapon windows exceed the reserved history slots',
    )
    check(Number.isSafeInteger(now) && span <= 0xffffffff, path, 'weapon clock exceeds microsecond precision')
    f.set(sample.from, at)
    u[at + 3] = row ? Math.min(span, now - row.now) : 0
    f.set(sample.to, at + 4)
    f[at + 7] = sample.width
    f.set(sample.tint, at + 8)
    f[at + 11] = sample.gain
    u[at + 12] = span
    u[at + 13] = index
    u[at + 14] = Number(!row) + 2 * Number(live) + 4 * Number(show)
    for (let j = 0; j < 12; j++)
      if (j !== 3) check(Number.isFinite(f[at + j]), path, 'weapon input exceeds device precision')
    const marks = row ? row.marks.filter(m => now - m.time < span) : []
    if (live) {
      if (marks.at(-1)?.time === now) marks.pop()
      if (compact(marks, ribbonPoints)) compactions++
      marks.push(stamp(now, sample))
    } else retained++
    tracks.set(key, { slot: index, program, start: sample.start, now, marks })
    points += marks.length
    if (!show || !marks.length) continue
    const edge = live && (f[at] !== f[at + 4] || f[at + 1] !== f[at + 5] || f[at + 2] !== f[at + 6])
    const count = marks.length - 1 + Number(edge)
    pairs += marks.length + 2 * Number(edge)
    triangles += 2 * count
    submitted += Number(count > 0)
  }
  return { tracks, points, pairs, compactions, retained, submitted, triangles }
}
