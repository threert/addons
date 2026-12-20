// CPU compilation uses the same program descriptions as the renderer.
import library from './resources.json' with { type: 'json' }

export const resources = {
  materials: new Map(Object.entries(library.materials)),
  meshes: new Set(Object.keys(library.meshes)),
  fields: library.fields,
}
