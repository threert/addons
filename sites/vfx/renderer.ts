import { createStudio } from './neutral.ts'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import { createSkill as s01 } from './studies/s01.ts'
import { createSkill as s02 } from './studies/call-lightning.ts'
import { createSkill as s03 } from './studies/s03.ts'
import { createSkill as s04 } from './studies/s04.ts'
import { createSkill as s05 } from './studies/s05.ts'
import { createSkill as s06 } from './studies/s06.ts'
import { createSkill as s07 } from './studies/s07.ts'
import { createSkill as s08 } from './studies/s08.ts'
import { createSkill as s09 } from './studies/s09.ts'
import { createSkill as s10 } from './studies/s10.ts'
import { createSkill as s11 } from './studies/s11.ts'
import { createSkill as s12 } from './studies/s12.ts'
import { createSkill as s13 } from './studies/meteor-tide.ts'
import { createSkill as s14 } from './studies/s14.ts'
import { createSkill as s15 } from './studies/s15.ts'
const factories = { s01, s02, s03, s04, s05, s06, s07, s08, s09, s10, s11, s12, s13, s14, s15 }
import { bindPort } from './ports.ts'
import { retarget, playground } from './arena.ts'
async function bind(h) {
  let target = retarget(h, null)
  const host = {
    scene: h.scene,
    renderer: h.renderer,
    camera: h.camera,
    duration: h.duration,
    release: h.release,
    seed: 73,
    at: h.at,
  }
  type Player = Awaited<ReturnType<typeof createEffectPlayer>>
  let player: Player | undefined,
    handle: ReturnType<Player['play']>,
    id: string,
    previous = 0
  async function select(a, point, reset = false, settings: Record<string, number> = {}) {
    if (a.id === id && !reset && !target.custom && !a.parameters.length) return
    if (player) {
      await player.dispose()
      player = undefined
    }
    target = retarget(h, point, settings.height)
    host.seed = settings.seed ?? 73
    host.at = target.at
    const factory = factories[a.id]
    const definition = a.rt
      ? factory(host, settings)
      : defineEffect({ duration: h.duration, create: () => factory(host, settings) })
    player = await createEffectPlayer(definition, { scene: h.scene, renderer: h.renderer, camera: h.camera })
    h.root.add(player.root)
    previous = 0
    handle = player.play({ seed: host.seed })
    id = a.id
  }
  function draw({ t }) {
    if (!player) return
    if (t + 1e-7 < previous) {
      handle.stop()
      handle = player.play({ seed: host.seed })
      previous = 0
    }
    player.update(Math.max(0, t - previous))
    previous = t
  }
  async function release() {
    const old = player
    player = undefined
    if (old) await old.dispose()
  }
  return { select, draw, dispose: release, aim: () => target, id: () => id }
}
export async function mount(key) {
  if (!navigator.gpu) throw Error('WebGPU is not available')
  const original = key.startsWith('game-'),
    scene = original ? key.slice(5) : key

  const canvas = document.createElement('canvas')
  canvas.className = 'surface'
  const s = await createStudio(canvas, scene, original ? bindPort : bind, original)
  const { device, renderer } = s
  const play = playground(s)
  let released = false,
    checked = false
  let frame = 0
  const warning = msg => {
    if (!released) console.error(msg)
  }
  device.lost.then(info => {
    if (!released) warning('Renderer lost ' + info.message)
  })
  async function select(a, point, reset = false, settings: Record<string, number> = {}) {
    await s.skill.select(a, point, reset, settings)
    canvas.dataset.effect = a.id
  }
  function draw(opts) {
    if (released) return
    if (s.messages.length) throw Error(s.messages.join(' '))
    renderer.info.reset()
    s.draw(play.prepare(opts))
    canvas.dataset.frame = String(++frame)
    if (!checked) {
      checked = true
      device.popErrorScope().then(err => {
        if (err) {
          s.messages.push(err.message)
          warning(err.message)
        }
      })
    }
  }
  async function ready() {
    await device.queue.onSubmittedWorkDone()
    if (s.messages.length) throw Error(s.messages.join(' '))
  }
  async function dispose() {
    if (released) return
    released = true
    try {
      await device.queue.onSubmittedWorkDone()
      await s.skill.dispose()
      s.dispose()
    } finally {
      device.destroy()
      canvas.remove()
    }
  }
  return { key, canvas, select, draw, ready, resize: s.resize, dispose, pick: play.pick, base: play.base }
}
