import { bitonic, gather } from './shader.ts'

function compile(device: GPUDevice, sidecar: boolean) {
  function layout(label: string, ...types: GPUBufferBindingType[]) {
    return device.createBindGroupLayout({
      label: 'VFX sort | ' + label,
      entries: types.map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type, hasDynamicOffset: type === 'uniform' && binding === 2 },
      })),
    })
  }
  const control = layout('order', 'storage', 'uniform', 'uniform')
  const input = layout('keys', 'read-only-storage', 'read-only-storage')
  const streams: GPUBufferBindingType[] = ['read-only-storage', 'read-only-storage', 'storage', 'storage']
  if (sidecar) streams.push('read-only-storage', 'storage')
  const draw = layout('draw', ...streams)
  const bitonicModule = device.createShaderModule({ label: 'VFX sort | bitonic', code: bitonic })
  const gatherModule = device.createShaderModule({ label: 'VFX sort | gather', code: gather(sidecar) })
  function kernel(module: GPUShaderModule, entryPoint: string, extra?: GPUBindGroupLayout) {
    const layout = device.createPipelineLayout({ bindGroupLayouts: extra ? [control, extra] : [control] })
    return device.createComputePipeline({
      label: 'VFX sort | ' + entryPoint,
      layout,
      compute: { module, entryPoint },
    })
  }
  return {
    control,
    input,
    draw,
    initialize: kernel(bitonicModule, 'initialize', input),
    cross: kernel(bitonicModule, 'crossBlock'),
    finish: kernel(bitonicModule, 'finishBlock'),
    gather: kernel(gatherModule, 'gather', draw),
  }
}
type Programs = ReturnType<typeof compile>
const cache = new WeakMap<GPUDevice, Map<boolean, Programs>>()
export function kernels(device: GPUDevice, sidecar: boolean) {
  let variants = cache.get(device)
  if (!variants) cache.set(device, (variants = new Map()))
  let programs = variants.get(sidecar)
  if (!programs) variants.set(sidecar, (programs = compile(device, sidecar)))
  return programs
}
