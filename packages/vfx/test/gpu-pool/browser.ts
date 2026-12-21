import * as T from 'three/webgpu'
import { check, monitor } from './audit.ts'
import { contacts } from './contacts.ts'
import { continuous } from './continuous.ts'
import { draw } from './draw.ts'
import { fields, invalidBirths, lifecycle, overflow } from './lifecycle.ts'
import { compare, pressure, schedules } from './motion.ts'
import { nativeDraw } from './native.ts'

export async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  check(adapter && !adapter.info.isFallbackAdapter, 'Hardware WebGPU required')
  const device = await adapter.requestDevice()
  const errors: string[] = []
  device.onuncapturederror = e => errors.push(e.error.message)
  device.pushErrorScope('validation')
  const renderer = new T.WebGPURenderer({ device, antialias: false })
  const audit = monitor()
  try {
    await renderer.init()
    renderer.setSize(256, 128, false)
    const motion = await compare(device, audit)
    const pacing = await schedules(device, audit)
    const collisions = await contacts(device, audit)
    const moving = await continuous(device, audit)
    const large = await pressure(device, audit)
    const raster = await draw(renderer, audit)
    const native = await nativeDraw(device, audit)
    const sourceUpdates = await fields(device, audit)
    const numeric = await overflow(device, audit)
    const births = await invalidBirths(device, audit)
    const recovery = await lifecycle(renderer, audit)
    await device.queue.onSubmittedWorkDone()
    const validation = await device.popErrorScope()
    if (validation) errors.push(validation.message)
    check(!errors.length, errors.join('\n'))
    check(!audit.live.size && audit.totals.created === audit.totals.destroyed, 'A GPU buffer leaked')
    return {
      hardware: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, three: T.REVISION },
      motion,
      pacing,
      collisions,
      moving,
      large,
      raster,
      native,
      sourceUpdates,
      numeric,
      births,
      recovery,
      audit: audit.totals,
      errors,
    }
  } finally {
    audit.restore()
    try {
      renderer.dispose()
    } finally {
      device.destroy()
    }
  }
}
