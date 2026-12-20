import assert from 'node:assert/strict'
import test from 'node:test'
import {
  Bone,
  BoxGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Skeleton,
  SkinnedMesh,
  Texture,
  Uint16BufferAttribute,
  type Material,
} from 'three/webgpu'
import {
  bindMaterials,
  listMaterialSlots,
  MaterialBindingError,
  type MaterialBindingErrorCode,
  type MaterialSlot,
  type MaterialBindingRule,
} from '../src/bindings.ts'

const fault = (code: MaterialBindingErrorCode, id?: string) => (error: unknown) =>
  error instanceof MaterialBindingError && error.code === code && (id === undefined || error.id === id)
const clone = ({ material }: MaterialSlot) => material.clone()
const rule = (id: string): MaterialBindingRule => ({ id, create: clone })

function fixture() {
  const geometry = new BoxGeometry()
  const n = geometry.getAttribute('position').count
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(4 * n), 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(new Float32Array(4 * n), 4))
  const cloth = new MeshStandardMaterial({ map: new Texture(), normalMap: new Texture() })
  const skin = new MeshStandardMaterial()
  cloth.name = 'Cloth'
  skin.name = 'Skin'
  const original: Material[] = [cloth, skin, cloth]
  const body = new SkinnedMesh(geometry, original)
  const bone = new Bone()
  body.add(bone)
  body.bind(new Skeleton([bone]))
  const sibling = new Mesh(geometry, original)
  const single = new Mesh(geometry, cloth)
  single.name = body.name = sibling.name = 'Shared name'
  sibling.visible = false
  const root = new Group().add(new Group(), new Group().add(body, sibling), single)
  return { root, geometry, original, cloth, skin, body, sibling, single }
}

test('slot IDs use stable relative child paths, including non-mesh children and hidden meshes', () => {
  const { root, body, cloth, skin } = fixture()
  const slots = listMaterialSlots(root)
  const ids = ['./1/0#0', './1/0#1', './1/0#2', './1/1#0', './1/1#1', './1/1#2', './2#0']
  assert.deepEqual(
    slots.map(slot => slot.id),
    ids,
  )
  assert.deepEqual(
    listMaterialSlots(fixture().root).map(slot => slot.id),
    ids,
  )
  assert.deepEqual(
    listMaterialSlots(body).map(slot => slot.id),
    ['.#0', '.#1', '.#2'],
  )
  assert.equal(slots[0].mesh, body)
  assert.equal(slots[0].material, cloth)
  assert.equal(slots[1].material, skin)
  assert.equal(slots[2].index, 2)
  assert.equal(slots[0].skinned, true)
  assert.equal(slots[4].skinned, false)
  assert.deepEqual(slots[0].attributes, Object.keys(body.geometry.attributes))
  assert.equal(slots[6].index, 0)
  assert.deepEqual(listMaterialSlots(new Group()), [])
})

test('single-slot edits isolate shared and frozen arrays, retaining every source reference across toggles', () => {
  const { root, body, sibling, single, geometry, cloth, skin, original } = fixture()
  const { skeleton, bindMatrix } = body
  const { map, normalMap } = cloth
  Object.freeze(original)
  let creations = 0,
    disposals = 0,
    borrowedDisposals = 0
  const countBorrowed = () => {
    borrowedDisposals++
  }
  for (const item of [cloth, skin]) item.addEventListener('dispose', countBorrowed)
  for (const item of [map!, normalMap!]) item.addEventListener('dispose', countBorrowed)
  geometry.addEventListener('dispose', countBorrowed)
  skeleton.dispose = countBorrowed
  const id = './1/0#2'
  const binding = bindMaterials(root, [
    {
      id,
      expect: { mesh: 'Shared name', material: 'Cloth' },
      create(slot) {
        assert.equal(slot.material, cloth)
        assert.equal(slot.index, 2)
        assert.equal(slot.mesh, body)
        const next = cloth.clone()
        next.addEventListener('dispose', () => disposals++)
        creations++
        return next
      },
    },
  ])
  assert.equal(binding.enabled, true)
  const view = body.material
  const material = binding.get(id)
  assert(material instanceof MeshStandardMaterial)
  assert.equal(material.map, map)
  assert.equal(material.normalMap, normalMap)
  assert.notEqual(view, original)
  assert.equal(view[0], cloth)
  assert.equal(view[1], skin)
  assert.equal(view[2], material)
  for (let i = 0; i < 500; i++) {
    binding.enabled = false
    binding.enabled = false
    assert.equal(body.material, original)
    assert.equal(binding.get(id), material)
    binding.enabled = true
    binding.enabled = true
    assert.equal(body.material, view)
    assert.equal(body.material[2], material)
    assert.equal(sibling.material, original)
    assert.equal(single.material, cloth)
  }
  assert.equal(creations, 1)
  assert.equal(disposals, 0)
  assert.throws(() => binding.get('./1/0#1'), fault('MISSING_SLOT', './1/0#1'))
  binding.dispose()
  binding.dispose()
  binding.enabled = false
  assert.equal(binding.enabled, false)
  assert.throws(() => {
    binding.enabled = true
  }, fault('BINDING_DISPOSED'))
  assert.throws(() => binding.get(id), fault('BINDING_DISPOSED', id))
  assert.equal(body.material, original)
  assert.equal(body.skeleton, skeleton)
  assert.equal(body.bindMatrix, bindMatrix)
  assert.equal(body.geometry, geometry)
  assert.equal(cloth.map, map)
  assert.equal(cloth.normalMap, normalMap)
  assert.equal(disposals, 1)
  assert.equal(borrowedDisposals, 0)
})

test('the entire plan is checked before any factory runs, and failures release reservations', () => {
  const { root, body, original } = fixture()
  const id = './1/0#1'
  let calls = 0
  const first = {
    id,
    create(slot: MaterialSlot) {
      calls++
      return clone(slot)
    },
  }
  const second = rule('./2#0')
  for (const [bad, code] of [
    [first, 'DUPLICATE_SLOT'],
    [rule('./1/0#3'), 'MISSING_SLOT'],
    [{ ...second, expect: { mesh: 'wrong' } }, 'SLOT_MISMATCH'],
    [{ ...second, expect: { material: 'wrong' } }, 'SLOT_MISMATCH'],
    [{ ...second, expect: { mat: 'typo' } } as MaterialBindingRule, 'INVALID_RULE'],
  ] as const) {
    assert.throws(() => bindMaterials(root, [first, bad]), fault(code, bad.id))
    assert.equal(body.material, original)
  }
  assert.equal(calls, 0)
  const binding = bindMaterials(root, [first])
  assert.equal(calls, 1)
  assert.throws(() => bindMaterials(body, [rule('.#1')]), fault('DUPLICATE_SLOT', '.#1'))
  binding.enabled = false
  assert.throws(() => bindMaterials(root, [first]), fault('DUPLICATE_SLOT', id))
  binding.dispose()
  bindMaterials(root, [first]).dispose()
  assert.equal(calls, 2)
})

test('construction errors roll back all fresh materials while keeping borrowed materials alive', () => {
  const { root, body, original, cloth, single } = fixture()
  const cause = new Error('factory exploded')
  let disposed = 0
  const first = {
    id: './1/0#2',
    create() {
      const fresh = new MeshBasicMaterial()
      fresh.addEventListener('dispose', () => disposed++)
      return fresh
    },
  }
  const id = './2#0'
  assert.throws(
    () =>
      bindMaterials(root, [
        first,
        {
          id,
          create() {
            assert.equal(body.material, original)
            assert.equal(single.material, cloth)
            assert.throws(() => bindMaterials(single, [rule('.#0')]), fault('DUPLICATE_SLOT'))
            throw cause
          },
        },
      ]),
    e => fault('CREATE_FAILED', id)(e) && e instanceof Error && e.cause === cause,
  )
  assert.equal(disposed, 1)
  assert.throws(
    () => bindMaterials(root, [first, { id, create: () => null as never }]),
    fault('INVALID_MATERIAL', id),
  )
  assert.equal(disposed, 2)
  assert.throws(() => bindMaterials(root, [first, { id, create: () => cloth }]), fault('REUSED_MATERIAL', id))
  assert.equal(disposed, 3)
  assert.equal(body.material, original)
  assert.equal(single.material, cloth)
  bindMaterials(root, [first, rule(id)]).dispose()
  assert.equal(disposed, 4)
})

test('never adopt original, sibling, hidden, or other binding-owned materials', () => {
  const { root, body, single, cloth, skin } = fixture()
  const separate = new Mesh(new BoxGeometry(), new MeshBasicMaterial())
  root.add(separate)
  const source = separate.material
  let disposed = 0
  for (const item of [cloth, skin, source]) item.addEventListener('dispose', () => disposed++)
  const active = bindMaterials(separate, [rule('.#0')])
  const borrowed = (material: Material) => [{ id: '.#0', create: () => material }]
  for (const material of [cloth, skin, source, active.get('.#0')]) {
    assert.throws(() => bindMaterials(single, borrowed(material)), fault('REUSED_MATERIAL', '.#0'))
  }
  const owned = active.get('.#0')
  active.enabled = false
  assert.throws(() => bindMaterials(body, borrowed(owned)), fault('REUSED_MATERIAL'))
  active.dispose()
  assert.throws(() => bindMaterials(body, borrowed(owned)), fault('REUSED_MATERIAL'))
  assert.equal(disposed, 0)
})

test('one new material shared within a batch is disposed only once', () => {
  const { root, body, original, single, cloth } = fixture()
  const shared = new MeshBasicMaterial()
  let disposed = 0
  shared.addEventListener('dispose', () => disposed++)
  const ids = ['./1/0#1', './1/0#2', './2#0']
  const binding = bindMaterials(
    root,
    ids.map(id => ({ id, create: () => shared })),
  )
  assert.equal(single.material, shared)
  assert.equal(body.material[0], cloth)
  assert.equal(body.material[1], shared)
  assert.equal(body.material[2], shared)
  binding.enabled = false
  assert.equal(body.material, original)
  assert.equal(single.material, cloth)
  binding.dispose()
  binding.dispose()
  assert.equal(disposed, 1)
})

test('different bindings can be switched independently on the same array', () => {
  const { root, body, original, cloth, skin } = fixture()
  const a = bindMaterials(root, [rule('./1/0#0')])
  const view = body.material
  const b = bindMaterials(body, [rule('.#1')])
  assert.equal(body.material, view)
  a.enabled = false
  assert.equal(body.material[0], cloth)
  assert.equal(body.material[1], b.get('.#1'))
  b.enabled = false
  assert.equal(body.material, original)
  b.enabled = true
  a.enabled = true
  b.dispose()
  assert.equal(body.material[0], a.get('./1/0#0'))
  assert.equal(body.material[1], skin)
  a.dispose()
  assert.equal(body.material, original)
})

test('external writes are not lost on disable, re-enable, or disposal', () => {
  const { root, single, body, original, cloth } = fixture()
  const binding = bindMaterials(root, [rule('./2#0'), rule('./1/0#1')])
  const external = new MeshStandardMaterial()
  body.material[1] = external
  binding.enabled = false
  assert.equal(single.material, cloth)
  assert.equal(body.material[1], external)
  assert.throws(
    () => {
      binding.enabled = true
    },
    fault('SLOT_CONFLICT', './1/0#1'),
  )
  assert.equal(single.material, cloth)
  assert.equal(binding.enabled, false)
  body.material[1] = original[1]
  binding.enabled = true
  single.material = external
  const foreign = [cloth, external, cloth]
  body.material = foreign
  binding.dispose()
  assert.equal(single.material, external)
  assert.equal(body.material, foreign)
  assert.equal(body.material[1], external)
})

test('unrelated changes to a shared original or an active view survive repeated switches', () => {
  const { body, sibling, original, cloth, skin } = fixture()
  const binding = bindMaterials(body, [rule('.#1')])
  const external = new MeshBasicMaterial()
  sibling.material[2] = external
  binding.enabled = false
  assert.equal(body.material, original)
  assert.equal(body.material[2], external)
  binding.enabled = true
  assert.equal(body.material[2], external)
  const view = body.material
  body.material[0] = external
  binding.enabled = false
  assert.equal(body.material, view)
  assert.equal(body.material[0], external)
  assert.equal(body.material[1], skin)
  assert.equal(sibling.material[0], cloth)
  binding.enabled = true
  binding.dispose()
  assert.equal(body.material[0], external)
  assert.equal(body.material[1], skin)
})

test('a write conflict during construction or activation does not partially apply the plan', () => {
  const { root, body, original, single, cloth } = fixture()
  const external = new MeshStandardMaterial()
  assert.throws(
    () =>
      bindMaterials(root, [
        rule('./1/0#0'),
        {
          id: './2#0',
          create() {
            single.material = external
            return new MeshBasicMaterial()
          },
        },
      ]),
    fault('SLOT_CONFLICT', './2#0'),
  )
  assert.equal(body.material, original)
  assert.equal(single.material, external)
  single.material = cloth
  Object.freeze(single)
  assert.throws(() => bindMaterials(root, [rule('./1/0#0'), rule('./2#0')]), fault('SLOT_CONFLICT', './2#0'))
  assert.equal(body.material, original)
  assert.equal(single.material, cloth)
  bindMaterials(body, [rule('.#0')]).dispose()
})

test('a mesh locked by its owner reports a conflict but other slots and reservations are released', () => {
  const { root, body, original, single, cloth } = fixture()
  const binding = bindMaterials(root, [rule('./2#0'), rule('./1/0#0')])
  let disposed = 0
  single.material.addEventListener('dispose', () => disposed++)
  Object.defineProperty(single, 'material', { writable: false })
  assert.throws(() => binding.dispose(), fault('SLOT_CONFLICT', './2#0'))
  binding.dispose()
  assert.equal(disposed, 1)
  assert.equal(body.material, original)
  Object.defineProperty(single, 'material', { value: cloth, writable: true })
  bindMaterials(root, [rule('./2#0'), rule('./1/0#0')]).dispose()
})

test('a failing disposal listener does not leak other materials or leave a reservation behind', () => {
  const { body, original } = fixture()
  let disposed = 0
  const binding = bindMaterials(
    body,
    [0, 1].map(index => ({
      id: '.#' + index,
      create() {
        const next = new MeshBasicMaterial()
        next.addEventListener('dispose', () => {
          disposed++
          if (!index) throw new Error('listener')
        })
        return next
      },
    })),
  )
  assert.throws(() => binding.dispose(), fault('DISPOSE_FAILED', '.#0'))
  binding.dispose()
  assert.equal(disposed, 2)
  assert.equal(body.material, original)
  bindMaterials(body, [rule('.#0'), rule('.#1')]).dispose()
})
