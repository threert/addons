import type { Material, Mesh, Object3D } from 'three/webgpu'

/** Snapshot of one mesh material at enumeration time. Child and material indices start at zero. */
export interface MaterialSlot {
  readonly id: string
  readonly mesh: Mesh
  readonly index: number
  readonly material: Material
  readonly skinned: boolean
  readonly attributes: readonly string[]
}

export interface MaterialBindingRule {
  readonly id: string
  readonly expect?: { readonly mesh?: string; readonly material?: string }
  /** Return a new, binding-owned material. Textures and geometry remain owned by the caller. */
  readonly create: (slot: MaterialSlot) => Material
}

export interface MaterialSlotBinding {
  enabled: boolean
  /** Return the replacement even when the original material is visible. */
  get(id: string): Material
  dispose(): void
}

export type MaterialBindingErrorCode =
  | 'INVALID_RULE'
  | 'INVALID_ENABLED'
  | 'DUPLICATE_SLOT'
  | 'MISSING_SLOT'
  | 'SLOT_MISMATCH'
  | 'SLOT_CONFLICT'
  | 'CREATE_FAILED'
  | 'INVALID_MATERIAL'
  | 'REUSED_MATERIAL'
  | 'BINDING_DISPOSED'
  | 'DISPOSE_FAILED'

export class MaterialBindingError extends Error {
  readonly code: MaterialBindingErrorCode
  readonly id: string
  constructor(code: MaterialBindingErrorCode, id: string, cause?: unknown) {
    super(code + (id ? ' at ' + id : ''), { cause })
    this.name = 'MaterialBindingError'
    this.code = code
    this.id = id
  }
}

function isMaterial(value: unknown): value is Material {
  return (
    !!value &&
    typeof value === 'object' &&
    'isMaterial' in value &&
    value.isMaterial === true &&
    'dispose' in value &&
    typeof value.dispose === 'function'
  )
}

/** Root slot .#0, first child ./0#0, second slot of that child's first child ./0/0#1.
 * IDs depend only on hierarchy order, not generated UUIDs, names, or visibility. */
export function listMaterialSlots(root: Object3D): MaterialSlot[] {
  const slots: MaterialSlot[] = []
  function visit(node: Object3D, path: string) {
    if ((node as Mesh).isMesh) {
      const mesh = node as Mesh
      const attributes = Object.freeze(Object.keys(mesh.geometry.attributes))
      const skinned = 'isSkinnedMesh' in mesh && mesh.isSkinnedMesh === true
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (let index = 0; index < materials.length; index++) {
        const material = materials[index]
        if (isMaterial(material))
          slots.push(Object.freeze({ id: path + '#' + index, mesh, index, material, skinned, attributes }))
      }
    }
    for (let i = 0; i < node.children.length; i++) visit(node.children[i], path + '/' + i)
  }
  visit(root, '.')
  return slots
}

// Disjoint bindings on a mesh share a scratch array. Never patch the caller's
// own array, which may itself be shared by multiple meshes or frozen.
interface ArrayState {
  id: string
  mesh: Mesh
  original: Material[]
  view: Material[]
  baseline: Material[]
}

interface Reservation {
  indices: Map<number, Material>
  array?: ArrayState
}
const reservations = new WeakMap<Mesh, Reservation>()
const owned = new WeakSet<Material>()

function reserve(slot: MaterialSlot): Reservation {
  const { mesh, index, id } = slot
  let state = reservations.get(mesh)
  if (!state) {
    state = { indices: new Map() }
    const original = mesh.material
    if (Array.isArray(original))
      state.array = { id, mesh, original, view: original.slice(), baseline: original.slice() }
    reservations.set(mesh, state)
  }
  if (state.indices.has(index)) throw new MaterialBindingError('DUPLICATE_SLOT', id)
  state.indices.set(index, slot.material)
  return state
}

function sourceMaterials(root: Object3D) {
  const sources = new Set<Material>()
  function add(material: unknown) {
    if (Array.isArray(material)) {
      for (const item of material) if (isMaterial(item)) sources.add(item)
    } else if (isMaterial(material)) sources.add(material)
  }
  // A scoped bind may borrow from a sibling. Protect all live scene materials,
  // including original array entries temporarily hidden by a different binding.
  let scene = root
  while (scene.parent) scene = scene.parent
  scene.traverse(node => {
    if ('material' in node) add(node.material)
    if ('overrideMaterial' in node) add(node.overrideMaterial)
    add(node.customDepthMaterial)
    add(node.customDistanceMaterial)
    const reserved = reservations.get(node as Mesh)
    if (reserved) {
      for (const material of reserved.indices.values()) sources.add(material)
      add(reserved.array?.original)
    }
  })
  return sources
}

interface Plan {
  rule: MaterialBindingRule
  slot: MaterialSlot
  reservation: Reservation
}
interface Change {
  slot: MaterialSlot
  reservation: Reservation
  replacement: Material
}

function restore(changes: Change[], arrays: ArrayState[]) {
  let conflict: MaterialBindingError | undefined
  for (let i = 0; i < changes.length; i++) {
    const { slot, replacement, reservation } = changes[i]
    const { mesh, index, material } = slot
    const array = reservation.array
    try {
      if (array) {
        if (mesh.material === array.view && array.view[index] === replacement) array.view[index] = material
      } else if (mesh.material === replacement) mesh.material = material
    } catch (cause) {
      conflict ??= new MaterialBindingError('SLOT_CONFLICT', slot.id, cause)
    }
  }
  for (let n = 0; n < arrays.length; n++) {
    const { id, mesh, original, view, baseline } = arrays[n]
    // Keep unrelated in-place edits to the active view, or a wholesale external
    // replacement. A clean view can be exchanged for the exact original array.
    if (mesh.material !== view || view.length !== baseline.length) continue
    let i = 0
    while (i < view.length && view[i] === baseline[i]) i++
    if (i !== view.length) continue
    try {
      mesh.material = original
    } catch (cause) {
      conflict ??= new MaterialBindingError('SLOT_CONFLICT', id, cause)
    }
  }
  if (conflict) throw conflict
}

function apply(changes: Change[], arrays: ArrayState[]) {
  // Check the entire batch before swapping any references. Never re-enable
  // over a slot that another owner has changed while the binding was off.
  for (let i = 0; i < changes.length; i++) {
    const { slot, reservation } = changes[i]
    const current = slot.mesh.material
    const array = reservation.array
    if (
      array
        ? (current !== array.original && current !== array.view) || current[slot.index] !== slot.material
        : current !== slot.material
    ) {
      throw new MaterialBindingError('SLOT_CONFLICT', slot.id)
    }
  }
  for (let n = 0; n < arrays.length; n++) {
    const { id, mesh, original, view, baseline } = arrays[n]
    if (mesh.material !== original) continue
    try {
      view.length = baseline.length = original.length
      for (let i = 0; i < original.length; i++) view[i] = baseline[i] = original[i]
    } catch (cause) {
      throw new MaterialBindingError('SLOT_CONFLICT', id, cause)
    }
  }
  for (let i = 0; i < changes.length; i++) {
    const { slot, reservation, replacement } = changes[i]
    try {
      const array = reservation.array
      if (array) {
        array.view[slot.index] = replacement
        if (slot.mesh.material !== array.view) slot.mesh.material = array.view
      } else slot.mesh.material = replacement
    } catch (cause) {
      restore(changes, arrays)
      throw new MaterialBindingError('SLOT_CONFLICT', slot.id, cause)
    }
  }
}

/**
 * Bind explicitly named slots as one batch. Factories must not mutate the scene.
 * Switching performs no material creation or traversal. Disabling preserves the
 * reservations until dispose(), so competing bindings cannot silently take over.
 * Replacements belong to this batch only. Do not retain them in other meshes
 * or arrays outside this binding's lifetime.
 */
export function bindMaterials(root: Object3D, rules: readonly MaterialBindingRule[]): MaterialSlotBinding {
  const slots = new Map(listMaterialSlots(root).map(slot => [slot.id, slot]))
  const sources = sourceMaterials(root)
  const plans: Plan[] = []
  const changes: Change[] = []
  const arrays: ArrayState[] = []
  const replacements = new Map<string, Material>()
  const created = new Map<Material, string>()
  let enabled = false
  let disposed = false

  function release() {
    for (const { slot, reservation } of plans.length ? plans : changes) {
      reservation.indices.delete(slot.index)
      if (!reservation.indices.size) reservations.delete(slot.mesh)
    }
    let failure: MaterialBindingError | undefined
    for (const [material, id] of created) {
      try {
        material.dispose()
      } catch (cause) {
        failure ??= new MaterialBindingError('DISPOSE_FAILED', id, cause)
      }
    }
    plans.length = changes.length = arrays.length = 0
    replacements.clear()
    created.clear()
    return failure
  }

  try {
    if (!Array.isArray(rules)) throw new MaterialBindingError('INVALID_RULE', '')
    const seen = new Set<ArrayState>()
    for (const rule of rules) {
      if (!rule || typeof rule.id !== 'string' || typeof rule.create !== 'function') {
        throw new MaterialBindingError('INVALID_RULE', typeof rule?.id === 'string' ? rule.id : '')
      }
      const slot = slots.get(rule.id)
      if (!slot) throw new MaterialBindingError('MISSING_SLOT', rule.id)
      const reservation = reserve(slot)
      plans.push({ slot, rule, reservation })
      const { expect } = rule
      if (
        expect !== undefined &&
        (!expect ||
          typeof expect !== 'object' ||
          Array.isArray(expect) ||
          Object.keys(expect).some(key => key !== 'mesh' && key !== 'material'))
      ) {
        throw new MaterialBindingError('INVALID_RULE', slot.id)
      }
      if (
        (expect?.mesh !== undefined && expect.mesh !== slot.mesh.name) ||
        (expect?.material !== undefined && expect.material !== slot.material.name)
      ) {
        throw new MaterialBindingError('SLOT_MISMATCH', slot.id)
      }
      if (reservation.array) seen.add(reservation.array)
    }
    for (const array of seen) arrays.push(array)
    for (const plan of plans) {
      const { slot } = plan
      let replacement: Material
      try {
        replacement = plan.rule.create(slot)
      } catch (cause) {
        throw new MaterialBindingError('CREATE_FAILED', slot.id, cause)
      }
      if (!isMaterial(replacement)) throw new MaterialBindingError('INVALID_MATERIAL', slot.id)
      if (sources.has(replacement) || (owned.has(replacement) && !created.has(replacement))) {
        throw new MaterialBindingError('REUSED_MATERIAL', slot.id)
      }
      // Several slots may intentionally share one new material in this batch.
      owned.add(replacement)
      created.set(replacement, slot.id)
      replacements.set(slot.id, replacement)
      changes.push({ slot, reservation: plan.reservation, replacement })
    }
    plans.length = 0
    apply(changes, arrays)
    enabled = true
  } catch (error) {
    release()
    throw error
  }

  return {
    get enabled() {
      return enabled
    },
    set enabled(value: boolean) {
      if (typeof value !== 'boolean') throw new MaterialBindingError('INVALID_ENABLED', '')
      if (value === enabled) return
      if (disposed) throw new MaterialBindingError('BINDING_DISPOSED', '')
      if (value) apply(changes, arrays)
      else restore(changes, arrays)
      enabled = value
    },
    get(id) {
      if (disposed) throw new MaterialBindingError('BINDING_DISPOSED', id)
      const material = replacements.get(id)
      if (!material) throw new MaterialBindingError('MISSING_SLOT', id)
      return material
    },
    dispose() {
      if (disposed) return
      disposed = true
      let failure: MaterialBindingError | undefined
      try {
        if (enabled) restore(changes, arrays)
      } finally {
        enabled = false
        failure = release()
      }
      if (failure) throw failure
    },
  }
}
