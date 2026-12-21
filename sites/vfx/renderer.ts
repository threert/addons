import { createStudio } from './neutral.ts'
import { createEffectPlayer, defineEffect } from '@threert/vfx/webgpu'
import type { Factory } from './stage/cast.ts'
import { retarget, playground } from './arena.ts'
function bindCast(h) {
  let skill: Awaited<ReturnType<Factory>> | undefined,
    signature = ''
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
    skill = await a.create({ ...h, params })
    signature = next
  }
  return { select, draw: frame => skill.draw(frame), aim: () => aim, dispose }
}

async function bindPlayer(h) {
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
    tint: number[] | undefined,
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
    const factory = a.create
    tint = a.tint
    const definition =
      a.playback === 'player'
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
  return { select, draw, dispose: release, aim: () => target, tint: () => tint }
}
export async function mount(key, scene, fixed) {
  if (!navigator.gpu) throw Error('WebGPU is not available')

  const canvas = document.createElement('canvas')
  canvas.className = 'surface'
  const s = await createStudio(canvas, scene, fixed ? bindCast : bindPlayer, fixed)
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
