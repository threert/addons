import { check, child } from '../../error.ts'
import { checkedDefinitions } from '../../channels/index.ts'
import { micros } from '../../data/values.ts'
import { checked } from '../pool/device.ts'
import { checkedLayout } from '../../channels/layout.ts'
import { alive, header, states, type Ring } from './state.ts'
import { receive } from './snapshot.ts'
import { ChannelOwners } from './owners.ts'
import type { GpuChannels, GpuChannelDefinitions } from './types.ts'

function purge(rings: readonly Ring[]) {
  const code = rings.map(
    ({ base, stride, spec, seconds, micros }, i) =>
      'case ' +
      i +
      'u:{trim(' +
      [base, stride, spec.capacity, seconds, micros].map(n => n + 'u').join(',') +
      ');}',
  )
  return `
@group(0) @binding(0) var<storage,read_write> bank:array<u32>;
@group(0) @binding(1) var<uniform> clock:vec4u;
${alive}
fn trim(at:u32,stride:u32,cap:u32,sec:u32,us:u32){
  let head=bank[at];
  let count=bank[at+1u];
  // Publication epochs are monotonic in a ring. Binary search for the
  // first surviving timestamp instead of visiting the whole retained set.
  var lo=0u;
  var hi=count;
  while(lo<hi){
    let mid=(lo+hi)/2u;
    let row=at+${header}u+((head+mid)%cap)*stride;
    if(expired(bank[row+1u],bank[row+2u],sec,us)){lo=mid+1u;}else{hi=mid;}
  }
  bank[at]=(head+lo)%cap;
  bank[at+1u]=count-lo;
  for(var i=2u;i<${header}u;i++){bank[at+i]=0u;}
  bank[at+4u]=lo;
}
@compute @workgroup_size(64)
fn expire(@builtin(global_invocation_id) id:vec3u){
  switch(id.x){${code.join('\n')}default:{}}
}`
}

/** One registry can be borrowed by several runtimes and native pools.
 * A single owner advances the shared clock, publishes, then commits. */
export async function createGpuChannels<const D extends GpuChannelDefinitions>(
  device: GPUDevice,
  description: D,
): Promise<GpuChannels<D>> {
  const definitions = checkedDefinitions(description) as D
  const path = '/gpuChannels',
    limits = device?.limits
  check(limits && typeof device.createBuffer === 'function', path, 'expected a GPUDevice')
  const { rings, bytes } = checkedLayout(definitions, limits)
  const module = await checked(device, () =>
    device.createShaderModule({ label: 'VFX channels | expiry', code: purge([...rings.values()]) }),
  )
  const expire = await checked(device, () =>
    device.createComputePipelineAsync({
      label: 'VFX channels | expiry',
      layout: 'auto',
      compute: { module, entryPoint: 'expire' },
    }),
  )
  const owned = new Set<GPUBuffer>()
  const owners = new ChannelOwners()
  let disposed = false,
    active = false,
    current: 0 | 1 = 0
  let time = 0,
    elapsed = 0,
    next = 0,
    epoch = 0,
    issued = 0,
    generation = 0
  let remainder = 0,
    nextRemainder = 0
  const controls = new Uint32Array(4),
    names = new Map<string, number>(),
    sources = ['']
  function live() {
    check(!disposed, path, 'channel registry disposed')
  }
  function buffer(size: number, label: string, usage: GPUBufferUsageFlags) {
    const b = device.createBuffer({ label: 'VFX channels | ' + label, size, usage })
    owned.add(b)
    return b
  }
  function dispose() {
    if (disposed) return
    owners.dispose()
    disposed = true
    active = false
    for (const b of owned) b.destroy()
    owned.clear()
    names.clear()
  }
  try {
    const { banks, control, bindings } = await checked(device, () => {
      const usage = GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE
      const banks = [buffer(bytes, 'A', usage), buffer(bytes, 'B', usage)] as const
      const control = buffer(
        16,
        'clock',
        GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
      )
      const bindings = banks.map(bank =>
        device.createBindGroup({
          label: 'VFX channels | expiry',
          layout: expire.getBindGroupLayout(0),
          entries: [bank, control].map((buffer, binding) => ({ binding, resource: { buffer } })),
        }),
      )
      return { banks, control, bindings }
    })
    function begin(dt: number) {
      live()
      check(!active, path + '/begin', 'an epoch is already active')
      check(Number.isFinite(dt) && dt >= 0, path + '/dt', 'expected a nonnegative delta')
      owners.resume()
      const delta = dt ? dt - remainder : 0,
        at = elapsed + delta
      const now = micros(at, path + '/time')
      check(
        now < 0x100000000 * 1e6 && epoch < 0xffffffff,
        path + '/time',
        'registry clock or epoch exhausted',
      )
      const dest = 1 - current
      const encoder = device.createCommandEncoder({ label: 'VFX channels | begin' })
      encoder.copyBufferToBuffer(banks[current], 0, banks[dest], 0, bytes)
      const pass = encoder.beginComputePass()
      pass.setPipeline(expire)
      pass.setBindGroup(0, bindings[dest])
      pass.dispatchWorkgroups(Math.ceil(rings.size / 64))
      pass.end()
      const commands = encoder.finish()
      controls.set([Math.floor(now / 1e6), now % 1e6, epoch + 1, 0])
      device.queue.writeBuffer(control, 0, controls)
      device.queue.submit([commands])
      next = at
      nextRemainder = dt ? at - elapsed - delta : remainder
      active = true
    }
    function commit() {
      live()
      check(active, path + '/commit', 'no active epoch')
      current = current === 0 ? 1 : 0
      elapsed = next
      remainder = nextRemainder
      time = Math.round(next * 1e6) / 1e6
      epoch++
      active = false
    }
    function abort() {
      live()
      active = false
    }
    function reset() {
      live()
      check(!active, path + '/reset', 'cannot reset during an active epoch')
      owners.resume()
      const encoder = device.createCommandEncoder({ label: 'VFX channels | reset' })
      for (const bank of banks) encoder.clearBuffer(bank)
      device.queue.submit([encoder.finish()])
      time = elapsed = epoch = next = current = 0
      remainder = nextRemainder = 0
      generation++
    }
    const registry: GpuChannels<D> = Object.freeze({
      device,
      definitions,
      storageBytes: bytes * 2 + 16,
      begin,
      commit,
      abort,
      reset,
      dispose,
      get active() {
        return active
      },
      get disposed() {
        return disposed
      },
      get epoch() {
        return epoch
      },
      get time() {
        return time
      },
      async read<K extends keyof D & string>(key: K) {
        live()
        check(!active, path + '/read', 'read diagnostics between epochs')
        const ring = rings.get(key)
        check(ring, child(path, key), 'undeclared GPU channel')
        const stage = buffer(ring.words * 4, 'snapshot', GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST)
        try {
          return await receive<D[K]['fields']>(device, banks[current], ring, stage, sources, epoch, time)
        } finally {
          if (owned.delete(stage)) stage.destroy()
        }
      },
    })
    states.set(registry, {
      banks,
      control,
      rings,
      registry,
      sources,
      live,
      owners,
      get current() {
        return current
      },
      get generation() {
        return generation
      },
      get publishers() {
        return issued
      },
      checkpoint(from) {
        live()
        check(!active, '/cache/channels/epoch', 'capture and restore only between channel epochs')
        const state = from ?? { epoch, time, current, generation, elapsed, remainder }
        return {
          state,
          restore() {
            live()
            check(!active, '/cache/channels/epoch', 'cannot restore an open channel epoch')
            current = state.current
            epoch = state.epoch
            generation = state.generation
            time = state.time
            next = elapsed = state.elapsed
            nextRemainder = remainder = state.remainder
          },
        }
      },
      source(name) {
        if (!names.has(name)) {
          check(sources.length <= 0xffffffff, path + '/source', 'source identifier space exhausted')
          names.set(name, sources.push(name) - 1)
        }
        return names.get(name)!
      },
      publisher() {
        check(issued < 0xffffffff, path + '/source', 'publisher identifier space exhausted')
        return ++issued
      },
    })
    const ref = new WeakRef(registry)
    void device.lost.then(() => ref.deref()?.dispose())
    return registry
  } catch (error) {
    dispose()
    throw error
  }
}
