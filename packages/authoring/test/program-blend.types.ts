import {
  blendStates,
  materialRenderState,
  type BlendComponent,
  type MaterialProgramSpec,
} from '../src/ports.ts'
import type { MaterialRenderOptions, Library } from '../src/index.ts'
import { materialCompatibility } from '../src/bindings.ts'
import type * as catalog from '@threert/materials/catalog'
import type * as vfx from '@threert/vfx'

const color: BlendComponent = {
  operation: 'reverse-subtract',
  srcFactor: 'dst',
  dstFactor: 'one-minus-src-alpha',
}
const alpha: vfx.BlendComponent = { ...blendStates.premultiplied.alpha, dstFactor: 'one' }
const render: catalog.MaterialRenderState = materialRenderState({
  depthTest: 'less-equal',
  depthBias: { factor: 0.5, units: -1 },
  blend: { color, alpha },
})
const authored: MaterialProgramSpec = {
  id: 'smoke',
  family: 'Smoke',
  variant: 'soft',
  ports: [],
  parameters: {},
  render,
  requirements: { outputs: ['sprite'], semantics: ['spriteUV', 'tint'], attributes: ['uv'] },
}
const material: catalog.MaterialProgramSpec = authored
const program: vfx.MaterialProgramSpec = material
materialCompatibility(program, { output: 'sprite' })

// @ts-expect-error Descriptors cannot be modified in place.
program.render.depthWrite = false
// @ts-expect-error An enabled depth test names a comparison.
materialRenderState({ depthTest: true })
// @ts-expect-error Blending always supplies both equations.
materialRenderState({ blend: { color } })
// @ts-expect-error Both min factors are fixed to one.
const badMin: BlendComponent = { operation: 'min', srcFactor: 'one', dstFactor: 'dst' }
// @ts-expect-error Generated interfaces preserve the same factor restriction.
const badMax: vfx.BlendComponent = { operation: 'max', srcFactor: 'src-alpha', dstFactor: 'one' }
// @ts-expect-error The render queue belongs to the render state.
const misplaced: vfx.MaterialProgramSpec = { ...program, queue: 3000 }
// @ts-expect-error Geometry attributes cannot stand in for semantic streams.
const incomplete: catalog.MaterialProgramSpec['requirements'] = { outputs: ['mesh'], attributes: ['uv'] }
// @ts-expect-error A resident pool produces sprites.
const unsupported: catalog.MaterialOutput = 'pool'
void [badMin, badMax, misplaced, incomplete, unsupported]

const options: MaterialRenderOptions = { depthBias: { factor: 1, units: -2 }, depthTest: false }
const catalogOptions: catalog.MaterialRenderOptions = options
const runtimeOptions: vfx.MaterialRenderOptions = catalogOptions
type Reference = Library['materials'][string]
const source = { type: 'EnergyMaterial@1', inputs: {} } as const
const reference: Reference = { source, render: runtimeOptions }
const emptyOptions: MaterialRenderOptions = {}
// @ts-expect-error Shader coverage cannot be changed by a material reference.
const coverageOverride: MaterialRenderOptions = { coverage: 'alpha' }
// @ts-expect-error Bias is optional, both components are required when present.
const partialBias: catalog.MaterialRenderOptions = { depthBias: { units: 1 } }
// @ts-expect-error A material reference only supplies render options.
const alphaOverride: Reference = { source, alpha: 'native' }
// @ts-expect-error Queue belongs in the render options.
const queueOverride: Reference = { source, queue: 3000 }
void [reference, emptyOptions, coverageOverride, partialBias, alphaOverride, queueOverride]
