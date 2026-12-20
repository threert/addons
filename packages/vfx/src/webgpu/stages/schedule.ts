import type { GpuParticlePool } from '../pool/types.ts'
import type { StageProgram } from './program.ts'

export type StageBanks = Record<string, GPUBuffer[]>
interface Dispatch {
  program: StageProgram
  bind: GPUBindGroup
  offset: number
  clear: GPUBuffer[]
  copies: [GPUBuffer, GPUBuffer][]
}

/** A resource flips either zero or one times modulo two per update. Compile
 * both possible frame parities once, including every iteration's bind group.
 * Copy the old bank before sparse writes so untouched cells retain their value. */
export function schedules(
  device: GPUDevice,
  pool: GpuParticlePool,
  programs: StageProgram[],
  banks: StageBanks,
  clock: GPUBuffer,
  iterations: GPUBuffer,
  stride: number,
  faults: GPUBuffer,
) {
  const bank: Record<string, number> = Object.create(null)
  for (const key in banks) bank[key] = 0
  const groups = programs.map(() => new Map<number, GPUBindGroup>())
  function schedule() {
    const front: Record<string, GPUBuffer> = Object.create(null)
    for (const key in banks) front[key] = banks[key][bank[key]]
    const jobs: Dispatch[] = []
    let copiedBytes = 0,
      clearedBytes = 0
    for (const [i, program] of programs.entries()) {
      const { stage } = program
      for (let iteration = 0; iteration < stage.iterations; iteration++) {
        const clear = iteration ? [] : stage.clear.map(key => banks[key][bank[key]])
        for (const b of clear) clearedBytes += b.size
        const copies: [GPUBuffer, GPUBuffer][] = []
        for (const key of stage.pingPong) {
          const a = banks[key][bank[key]],
            b = banks[key][1 - bank[key]]
          copies.push([a, b])
          copiedBytes += a.size
        }
        let mask = 0
        const buffers = program.bindings.map(({ key, write }, binding) => {
          if (key === '$faults') return faults
          if (key === '$draw') return pool.buffers.indirect
          if (key === 'particles') return pool.buffers.particles
          const use = bank[key] ^ Number(write && stage.pingPong.includes(key))
          mask |= use << binding
          return banks[key][use]
        })
        let bind = groups[i].get(mask)
        if (!bind) {
          bind = device.createBindGroup({
            label: 'VFX stage | ' + stage.id,
            layout: program.group,
            entries: [
              { binding: 0, resource: { buffer: clock } },
              { binding: 1, resource: { buffer: iterations, size: 16 } },
              ...buffers.map((buffer, j) => ({ binding: j + 2, resource: { buffer } })),
            ],
          })
          groups[i].set(mask, bind)
        }
        jobs.push({ program, bind, offset: iteration * stride, clear, copies })
        for (const key of stage.pingPong) bank[key] ^= 1
      }
    }
    function encode(encoder: GPUCommandEncoder) {
      let pass: GPUComputePassEncoder | undefined
      for (const { program, bind, offset, clear, copies } of jobs) {
        if (clear.length || copies.length) {
          pass?.end()
          pass = undefined
          for (const buffer of clear) encoder.clearBuffer(buffer)
          for (const [a, b] of copies) encoder.copyBufferToBuffer(a, 0, b, 0, a.size)
        }
        pass ??= encoder.beginComputePass({ label: 'VFX stage | ' + program.stage.id })
        pass.setPipeline(program.pipeline)
        pass.setBindGroup(0, bind, [offset])
        pass.dispatchWorkgroups(program.x, program.y)
      }
      pass?.end()
    }
    return { front, copiedBytes, clearedBytes, encode }
  }
  const even = schedule()
  return [even, Object.values(bank).some(i => i === 1) ? schedule() : even] as const
}
