import type { Frame, Host, Skill } from '../contract.ts'
import { strikes, wake } from './wake.ts'
import { floret } from './floret.ts'
import { practice } from './practice.ts'
import { moon } from './moon.ts'
import { scars } from './scars.ts'
import { lighting } from './light.ts'
import { lens } from './lens.ts'
import { form } from './form.ts'

export async function create(h: Host): Promise<Skill> {
  const arcs = strikes(h)
  // A failed asset request must not leave siblings attached after a rebuild.
  const factories = [
    () => wake(h, arcs),
    () => floret(h),
    () => practice(h),
    () => moon(h),
    () => scars(h, arcs),
    () => lighting(h),
    () => lens(h),
    () => form(h),
  ]
  const results = await Promise.allSettled(factories.map(async make => make()))
  const parts = results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []))
  function draw(f: Frame) {
    for (const p of parts) p.draw(f)
  }
  function dispose() {
    for (const p of parts.splice(0)) p.dispose()
  }
  for (const result of results)
    if (result.status === 'rejected') {
      dispose()
      throw result.reason
    }
  return { draw, dispose }
}
