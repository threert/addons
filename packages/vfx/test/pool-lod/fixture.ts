import * as T from 'three/webgpu'
import { createProgramResources } from '../../src/webgpu/program.ts'
import type { MeshSelection, Output as ParticleOutput } from '../../src/model.ts'
import { colors, definition, resources } from '../sorting/fixture.ts'

export const levels = ['main', 'medium', 'low']
export const indexCounts = [24, 12, 6]
export function sceneAssets() {
  const base = resources()
  const meshes = [new T.PlaneGeometry(1, 1, 2, 2), new T.PlaneGeometry(1, 1, 2, 1), new T.PlaneGeometry()]
  const assets = createProgramResources(
    [...base.programs.values()],
    new Map(meshes.map((mesh, i) => [levels[i], mesh])),
  )
  base.dispose()
  return {
    assets,
    dispose() {
      assets.dispose()
      for (const mesh of meshes) mesh.dispose()
    },
  }
}

export function group(lod: boolean, moving = false) {
  const outputs: ParticleOutput[] = levels.map((name, i) => ({
    shape: { kind: 'mesh', mesh: name },
    material: 'SortPaint',
    tint: colors[i],
    offset: [0, 0, (1 - i) * 0.125],
    ...(i === 0
      ? { sort: { by: 'depth' } }
      : i === 1
        ? { sort: { by: 'attribute', attribute: 'rank' } }
        : {}),
  }))
  const doc = definition(outputs[0], { medium: outputs[1], low: outputs[2] }, 3)
  doc.id = lod ? 'Size' : 'Choice'
  const layer = doc.layers!.unit
  if (layer.type !== 'emitter') throw Error('Expected emitter')
  layer.settings.startSize = 0.75
  const selection: MeshSelection = lod
    ? { by: 'projectedSize', outputs: [...levels], radius: 0.5, thresholds: [0.375, 0.1875] }
    : { by: 'attribute', attribute: 'pick', outputs: [...levels] }
  layer.settings.meshSelection = selection
  if (moving) {
    doc.bindings = { socket: { type: 'point3', space: 'world', missing: 'freeze' } }
    layer.inputs = { position: { binding: 'socket' } }
  }
  const id = { particle: 'index' } as const
  doc.data = {
    emitters: {
      unit: {
        attributes: {
          rank: { type: 'uint', init: id },
          pick: { type: 'float', init: { if: [{ eq: [id, 0] }, -2, { if: [{ eq: [id, 1] }, 1.75, 7] }] } },
        },
        outputs: {
          size: { if: [{ eq: [id, 0] }, 1, { if: [{ eq: [id, 1] }, 0.5, 0.25] }] },
          offset: { vec3: [{ sub: [id, 1] }, 0, 0] },
        },
      },
    },
  }
  return doc
}
