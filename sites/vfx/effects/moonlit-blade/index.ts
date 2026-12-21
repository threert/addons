import { castControls } from '../../stage/cast.ts'
import type { Frame, Host, Skill } from '../../stage/cast.ts'
import { strikes, wake } from './wake.ts'
import { floret } from './floret.ts'
import { practice } from './practice.ts'
import { moon } from './moon.ts'
import { scars } from './scars.ts'
import { lighting } from './light.ts'
import { lens } from './lens.ts'
import { form } from './form.ts'

export const parameters = [
  {
    id: 'cutReach',
    label: 'Cut radius',
    min: 0.8,
    max: 1.3,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.16,
  },
  {
    id: 'sweepAngle',
    label: 'Sweep angle',
    min: 0.55,
    max: 1.1,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.16,
  },
  {
    id: 'cutWidth',
    label: 'Blade width',
    min: 0.55,
    max: 1.55,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.16,
  },
  {
    id: 'trailLife',
    label: 'Trail lifetime',
    min: 0.5,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.28,
  },
  {
    id: 'silkWidth',
    label: 'Ribbon width',
    min: 0,
    max: 2.5,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 1.15,
  },
  {
    id: 'sparkSize',
    label: 'Spark size',
    min: 0.4,
    max: 1.7,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.1,
  },
  {
    id: 'scarWidth',
    label: 'Ground cut width',
    min: 0.25,
    max: 2.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.5,
  },
  {
    id: 'petalSize',
    label: 'Petal size',
    min: 0.4,
    max: 2.2,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 1.34,
  },
  {
    id: 'moonSize',
    label: 'Moon diameter',
    min: 0.65,
    max: 1.4,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 10.45,
  },
  ...castControls,
]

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
