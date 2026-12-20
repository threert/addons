import { check } from '../../error.ts'
import { record } from '../../source.ts'
import { scalar } from '../../data/values.ts'
import type { PoolPlan } from '../pool/plan.ts'
import { live } from './resource.ts'
import type { GpuParticleSdf, GpuParticleSpawn } from './types.ts'

export function readSdf(value: GpuParticleSdf | undefined) {
  const path = '/pool/sdf'
  record(value as unknown, path, ['surface', 'response', 'restitution', 'friction', 'once'])
  const sampler = value!.surface
  live(sampler, path + '/surface')
  check(sampler.kind === 'sdf', path + '/surface', 'expected a GPU distance volume')
  return { ...value! }
}
export function readSpawn(value: GpuParticleSpawn | undefined) {
  const path = '/pool/spawn'
  record(value as unknown, path, ['surface', 'normalSpeed', 'offset', 'align'])
  const source = value!
  live(source.surface, path + '/surface')
  check(source.surface.kind === 'skin', path + '/surface', 'expected a GPU skinned mesh')
  if ('align' in source) check(typeof source.align === 'boolean', path + '/align', 'expected a boolean')
  if ('offset' in source) scalar(source.offset, path + '/offset')
  if ('normalSpeed' in source) scalar(source.normalSpeed, path + '/normalSpeed')
  return { ...source }
}

export function surfaceLayouts(plan: PoolPlan) {
  const result: GPUBindGroupLayoutEntry[] = []
  function add(binding: number, viewDimension: GPUTextureViewDimension) {
    result.push({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      texture: { sampleType: 'unfilterable-float', viewDimension },
    })
  }
  if (plan.sdf) add(6, '3d')
  if (plan.spawn) add(7, '2d')
  return result
}
export function checkSurfaces(plan: PoolPlan, device: GPUDevice) {
  if (plan.sdf) live(plan.sdf.surface, '/pool/sdf/surface', device)
  if (plan.spawn) live(plan.spawn.surface, '/pool/spawn/surface', device)
}
export function surfaceEntries(plan: PoolPlan, device: GPUDevice) {
  checkSurfaces(plan, device)
  const entries: GPUBindGroupEntry[] = []
  if (plan.sdf)
    entries.push({ binding: 6, resource: plan.sdf.surface.texture.createView({ mipLevelCount: 1 }) })
  if (plan.spawn) entries.push({ binding: 7, resource: plan.spawn.surface.texture.createView() })
  return entries
}
