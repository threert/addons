import { PlaneGeometry } from 'three/webgpu'
import { snapshotSpec, withMaterialSpecs } from '../materials.ts'
import { check, child } from '../error.ts'
import { materialLobeLimit, type MaterialShaderBudget } from '../analysis/shaders.ts'
import type { StaticResources } from './assets.ts'
import type { MaterialProgram } from '../webgpu-contract.generated.ts'
export type { MaterialContext, MaterialProgram } from '../webgpu-contract.generated.ts'

export function capturePrograms(input: readonly MaterialProgram[]): readonly MaterialProgram[] {
  check(Array.isArray(input), '/programs', 'expected material programs')
  const seen = new Set<string>()
  return Object.freeze(
    Array.from(input, (program: MaterialProgram, i) => {
      const at = child('/programs', i)
      const create = program?.create,
        vertex = program?.vertex
      check(typeof create === 'function', at + '/create', 'expected a material factory')
      check(
        vertex === undefined || typeof vertex === 'function',
        at + '/vertex',
        'expected a vertex function',
      )
      const { lobeCount, withMaxLobes } = program
      if (lobeCount !== undefined)
        check(
          Number.isSafeInteger(lobeCount) && lobeCount > 0,
          at + '/lobeCount',
          'expected a positive integer number of reflection lobes',
        )
      if (withMaxLobes !== undefined)
        check(
          lobeCount !== undefined && typeof withMaxLobes === 'function',
          at + '/withMaxLobes',
          'expected a material specialization function and lobeCount',
        )
      const spec = snapshotSpec(program.spec, at + '/spec')
      if (spec.domain === 'screen' || spec.domain === 'decal') {
        check(!vertex, at + '/vertex', spec.domain + ' geometry is supplied by the host')
      }
      const vertexInput = spec.ports.find(key => spec.parameters[key].stage !== 'fragment')
      if (vertexInput)
        check(
          vertex,
          at + '/vertex',
          spec.id + ' requires a vertex function for material input ' + vertexInput,
        )
      const stream = spec.requirements.streams?.find(s => s.stage !== 'fragment')
      if (stream)
        check(
          vertex,
          at + '/vertex',
          spec.id + ' requires a vertex function for mesh stream ' + stream.attribute,
        )
      check(!seen.has(spec.id), at + '/spec/id', 'duplicate program id')
      seen.add(spec.id)
      return Object.freeze({
        spec,
        create: create.bind(program),
        ...(vertex && { vertex: vertex.bind(program) }),
        ...(lobeCount !== undefined && { lobeCount }),
        ...(withMaxLobes && { withMaxLobes: withMaxLobes.bind(program) }),
      })
    }),
  )
}
/** Lower the material before pipeline/texture selection. Only a material's
 * own factory knows how to combine layers. Reject missing or broken adapters. */
export function fitMaterialProgram(program: MaterialProgram, budget?: MaterialShaderBudget): MaterialProgram {
  const {
    lobeCount,
    withMaxLobes,
    spec: { id, family },
  } = program
  if (lobeCount === undefined) return program
  const cap = materialLobeLimit(budget, id)
  if (!cap || lobeCount <= cap.limit) return program
  check(
    cap.limit > 0 && withMaxLobes,
    cap.pointer,
    id + ' cannot satisfy a budget of ' + cap.limit + ' lobes',
  )
  const [selected] = capturePrograms([withMaxLobes.call(program, cap.limit)])
  check(
    selected.spec.id === id && selected.spec.family === family,
    cap.pointer,
    'a specialized program must preserve material id and family for ' + id,
  )
  check(
    selected.lobeCount !== undefined && selected.lobeCount <= cap.limit,
    cap.pointer,
    id + ' did not honor the reflection lobe limit',
  )
  return selected
}

/** A borrowed resource view. Disposing it never disposes the original set. */
export function withMaterialPrograms(
  base: StaticResources,
  sources: readonly MaterialProgram[],
): StaticResources {
  check(base && !base.disposed, '/assets', 'expected live assets')
  const list = capturePrograms(sources)
  const programs = new Map(base.programs)
  const resources = withMaterialSpecs(
    base.resources,
    list.map(p => p.spec),
  )
  for (const p of list) {
    const path = child('/programs', p.spec.id)
    check(!programs.has(p.spec.id) && !base.materials.has(p.spec.id), path, 'duplicate material id')
    programs.set(p.spec.id, p)
  }
  let disposed = false
  return {
    programs,
    resources,
    materials: base.materials,
    meshes: base.meshes,
    textures: base.textures,
    quad: base.quad,
    get disposed() {
      return disposed || base.disposed
    },
    dispose() {
      if (!disposed) {
        disposed = true
        programs.clear()
      }
    },
  }
}

/** A lightweight resource owner for procedural VFX with no file dependency.
 * Meshes supplied by the caller remain borrowed. */
export function createProgramResources(
  sources: readonly MaterialProgram[],
  meshes: StaticResources['meshes'] = new Map(),
): StaticResources {
  const geometry = new Map(meshes),
    quad = new PlaneGeometry(1, 1)
  const materials = new Map()
  try {
    const view = withMaterialPrograms(
      {
        resources: { materials, meshes: new Set(geometry.keys()) },
        materials,
        programs: new Map(),
        textures: new Map(),
        meshes: geometry,
        quad,
        disposed: false,
        dispose() {},
      },
      sources,
    )
    const detach = view.dispose
    view.dispose = () => {
      if (view.disposed) return
      detach()
      geometry.clear()
      quad.dispose()
    }
    return view
  } catch (e) {
    quad.dispose()
    throw e
  }
}
