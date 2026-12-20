import test from 'node:test'
import assert from 'node:assert/strict'
import { compileEffect, explainEffect, planExecution } from '../../src/index.ts'
import { deviceCapabilities } from '../../src/webgpu/index.ts'
import { indirectBackend, nativeBackend, storageBackend, textureBackend } from '../../src/webgpu/backend.ts'
import { executionLimitKeys } from '../../src/execution/index.ts'
import { caps } from '../audit-render/probe.mjs'
import { definition, resources } from '../simulation/fixture.mjs'

test('a device snapshot captures inherited limit getters and survives a JSON round trip', () => {
  const { webgpu, compute, ...numbers } = caps
  const more = {
    maxInterStageShaderVariables: 4,
    maxBindGroups: 4,
    maxBindingsPerBindGroup: 24,
    maxTextureDimension3D: 1024,
    maxComputeWorkgroupStorageSize: 4096,
    maxUniformBufferBindingSize: 65536,
    maxUniformBuffersPerShaderStage: 12,
    maxDynamicUniformBuffersPerPipelineLayout: 8,
  }
  const fields = { ...numbers, ...more }
  assert.deepEqual(Object.keys(fields).sort(), [...executionLimitKeys].sort())
  const getters = Object.fromEntries(Object.keys(fields).map(key => [key, { get: () => fields[key] }]))
  const limits = Object.create(Object.defineProperties({}, getters))
  assert.deepEqual({ ...limits }, {})
  const backend = { device: { limits }, isWebGPUBackend: true }
  const capabilities = deviceCapabilities({ initialized: true, backend })
  fields.maxInterStageShaderVariables = 16
  assert.deepEqual(capabilities, { ...caps, ...more })
  const profile = JSON.parse(JSON.stringify({ capabilities }))
  const p = compileEffect(definition(), resources)
  const limited = explainEffect(p, profile)
  assert.equal(limited.ok, false)
  assert(
    limited.issues.some(i => i.code === 'device-limit' && i.message.includes('maxInterStageShaderVariables')),
  )
  const full = deviceCapabilities({ initialized: true, backend })
  assert(explainEffect(p, { capabilities: full }).ok)
  assert(planExecution(p, { capabilities: full }).spark)
})

test('native access checks the methods used by each feature before allocating anything', () => {
  assert.deepEqual(deviceCapabilities(), { compute: false })
  const backend = { device: { limits: {} }, isWebGPUBackend: false }
  const renderer = { initialized: true, backend }
  assert.deepEqual(deviceCapabilities(renderer), { webgpu: false, compute: false })
  assert.equal(nativeBackend(renderer), undefined)
  backend.isWebGPUBackend = true
  assert.equal(nativeBackend(renderer), backend)
  assert.equal(textureBackend(renderer), undefined)
  assert.equal(storageBackend(renderer), undefined)
  backend.get = () => ({})
  assert.equal(textureBackend(renderer), backend)
  backend.has = () => true
  backend.createStorageAttribute = () => {}
  assert.equal(storageBackend(renderer), undefined)
  backend.destroyAttribute = () => {}
  assert.equal(storageBackend(renderer), backend)
  assert.equal(indirectBackend(renderer), undefined)
  backend.createIndirectStorageAttribute = () => {}
  assert.equal(indirectBackend(renderer), backend)
  delete backend.device
  assert.equal(indirectBackend(renderer), undefined)
})
