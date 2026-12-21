import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import type { Frame, Host, Skill } from '../../stage/cast.ts'
import { applyFrame, DEG, load } from './data.ts'
import { feedback } from './feedback.ts'
import { ground } from './ground.ts'
import { gale } from './gale.ts'
import { impacts, strikes } from './impacts.ts'
import { metal } from './metal.ts'
import { motes } from './motes.ts'
import { motion } from './motion.ts'
import { depthTexture } from './viewport.ts'
import { washLayer } from './wash.ts'
import { particles } from './particles.ts'

export const parameters = [
  {
    id: 'bladeScale',
    label: 'Blade radius',
    min: 0.65,
    max: 1.45,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'tipBend',
    label: 'Extra tip bend',
    min: -40,
    max: 45,
    step: 1,
    value: 0,
    unit: '°',
    previewAt: 0.55,
  },
  {
    id: 'spinRate',
    label: 'Spin speed',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'edgeGlow',
    label: 'Edge glow',
    min: 0,
    max: 2.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'sweepLength',
    label: 'Afterimage length',
    min: 0,
    max: 1.6,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 3.05,
  },
  {
    id: 'vortexLift',
    label: 'Wind ribbon height',
    min: 0.1,
    max: 2.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'moteDensity',
    label: 'Mote density',
    min: 0,
    max: 2.5,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 2.1,
  },
  {
    id: 'slashReach',
    label: 'Final slash reach',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 5.08,
  },
  {
    id: 'pressure',
    label: 'Impact distortion',
    min: 0,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.875,
  },
  ...castControls,
]

export async function create(h: Host): Promise<Skill> {
  const bank = await load()
  const m = motion(h)
  const root = new T.Group(),
    anchor = new T.Group(),
    spin = new T.Group(),
    wave = new T.Group()
  root.name = 'SkillShuriken'
  anchor.name = 'ShurikenAnchor'
  spin.name = 'Spin'
  wave.name = 'FinalSlash'
  root.add(anchor, wave)
  anchor.add(spin)
  applyFrame(wave, m.wave.p, m.wave.q, m.wave.r)
  // The metal and its trailing sheet share the same tip angle.
  const bend = 0.125 + T.MathUtils.clamp(h.params.tipBend ?? 0, -40, 45) * DEG
  const glow = T.MathUtils.clamp(h.params.edgeGlow ?? 1, 0, 2.5)
  const sweep = T.MathUtils.clamp(h.params.sweepLength ?? 1, 0, 1.6)
  const lift = T.MathUtils.clamp(h.params.vortexLift ?? 1, 0.1, 2.5)
  const density = T.MathUtils.clamp(h.params.moteDensity ?? 1, 0, 2.5)
  const model = metal(spin, bank, bend, glow)
  const flow = gale(spin, anchor, wave, bank, bend, sweep, lift)
  const depth = depthTexture()
  const emitters = particles(root, bank, m, depth.distance)
  const dots = motes(root, bank, m, density)
  const pulses = strikes(bank, m)
  const dust = impacts(root, bank, m, pulses, depth.distance)
  const feeling = feedback(root, m, h, pulses, depth.distance)
  const dye = washLayer(root, anchor, m)
  const bed = ground(root, bank, m)
  h.root.add(root)
  return {
    draw(f: Frame) {
      const key = h.at(f.t).t
      if (key !== f.t && Math.abs(f.t - key) < 1e-6) f = { ...f, t: key }
      const t = f.t
      const state = m.sample(t)
      const age = t - m.burst
      applyFrame(anchor, state.p, state.q, state.r)
      spin.rotation.y = state.spin
      anchor.visible = t >= 0 && age < 0.2
      wave.visible = age >= 0 && age < 0.86
      model.draw(state.time, state.dissolve, state.glow)
      flow.draw(
        state.age,
        state.blur * (1 - state.dissolve),
        t - m.launch,
        t < m.burst ? Math.max(0, t - m.cut) : 0,
        age,
      )
      emitters.draw(f, state)
      dots.draw(t, state)
      dust.draw(f)
      feeling.draw(f, state)
      dye.draw(f, state)
      bed.draw(t, state.time)
    },
    dispose() {
      root.removeFromParent()
      model.dispose()
      flow.dispose()
      emitters.dispose()
      dots.dispose()
      dust.dispose()
      feeling.dispose()
      dye.dispose()
      bed.dispose()
      depth.dispose()
      bank.dispose()
      root.clear()
    },
  }
}
