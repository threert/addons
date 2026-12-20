import type { MeshStandardMaterial } from 'three/webgpu'
import { LayeredMaterial, type Surface } from './layering.ts'

/** A stage may read both the incoming result and the surface below the whole stack. */
export type LayerStep = (below: Surface, original: Surface) => Surface
export type LayerSource = MeshStandardMaterial | LayeredMaterial

/**
 * The source and the returned variants are borrowed by the caller. Detach any
 * active variant from its meshes before releasing it or disposing the stack.
 */
export interface LayerStack<Name extends string> {
  /** Number of material variants created and still owned by this stack. */
  readonly size: number
  /** Bottom to top. false skips a layer. No layers returns the original by identity. */
  select(...order: readonly (Name | false)[]): LayerSource
  /** Release one inactive order. Does not affect the source or other orders. */
  release(...order: readonly (Name | false)[]): boolean
  /** Releases all owned variants. Never disposes the source, textures or uniforms. */
  dispose(): void
}

/**
 * Lazily build exactly the requested orders. Strength is a shader input, whereas
 * selection is a structural decision by the caller. No engine, scene or clock.
 */
export function createLayerStack<const Name extends string>(
  source: LayerSource,
  definitions: Readonly<Record<Name, LayerStep>>,
): LayerStack<Name> {
  if (!(source instanceof LayeredMaterial) && !(source as MeshStandardMaterial)?.isMeshStandardMaterial) {
    throw new TypeError('Expected a MeshStandardMaterial or MeshPhysicalMaterial')
  }
  if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions)) {
    throw new TypeError('Expected named layer functions')
  }
  const steps = new Map<string, LayerStep>()
  for (const [name, step] of Object.entries(definitions)) {
    if (!name.trim() || typeof step !== 'function') throw new TypeError('Invalid layer definition ' + name)
    steps.set(name, step as LayerStep)
  }
  const variants = new Map<string, LayeredMaterial>()
  let closed = false
  function resolve(order: readonly (Name | false)[]) {
    if (closed) throw new Error('Layer stack has been disposed')
    const names: string[] = []
    for (const name of order) {
      if (name === false) continue
      if (!steps.has(name)) throw new RangeError('Unknown layer ' + String(name))
      if (names.includes(name)) throw new RangeError('Duplicate layer ' + name)
      names.push(name)
    }
    // JSON preserves order and key boundaries even for names containing punctuation.
    return { names, key: JSON.stringify(names) }
  }
  return {
    get size() {
      return variants.size
    },
    select(...order) {
      const { names, key } = resolve(order)
      if (!names.length) return source
      const existing = variants.get(key)
      if (existing) return existing
      const material = new LayeredMaterial(source, original => {
        let result = original
        for (const name of names) {
          const next = steps.get(name)!(result, original)
          if (!next?.color?.isNode || !next.roughness?.isNode) {
            throw new TypeError('Layer ' + name + ' must return a surface from blend()')
          }
          result = next
        }
        return result
      })
      variants.set(key, material)
      return material
    },
    release(...order) {
      const { key } = resolve(order)
      const variant = variants.get(key)
      if (!variant) return false
      variants.delete(key)
      variant.dispose()
      return true
    },
    dispose() {
      if (closed) return
      closed = true
      for (const variant of variants.values()) variant.dispose()
      variants.clear()
    },
  }
}
