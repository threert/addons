import assert from 'node:assert/strict'
import { checkVector } from './texture-slots/check-vector.ts'
import test from 'node:test'
import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { positionLocal, uniform, vec3 } from 'three/tsl'
import { lavaDescriptor } from '../src/descriptors/lava.ts'
import { rockDescriptor } from '../src/descriptors/rock.ts'
import { crackMask, geologicalField } from '../src/geology.ts'
import { LavaMaterial } from '../src/lava.ts'
import { RockMaterial } from '../src/rock.ts'

function graph(...roots: (Node | null)[]) {
  const nodes = new Set<Node>()
  for (const root of roots) root?.traverse(node => nodes.add(node))
  return nodes
}

function uniforms(m: MeshStandardNodeMaterial) {
  const nodes = graph(m.colorNode, m.normalNode, m.emissiveNode, m.metalnessNode, m.roughnessNode)
  const values = new Map<Node, unknown>()
  for (const node of nodes) {
    if ('isUniformNode' in node && node.isUniformNode && 'value' in node) values.set(node, node.value)
  }
  return values
}

test('lava retains the five version 1 inputs and the replayable cooling curve', () => {
  const lava = new LavaMaterial()
  assert.equal(LavaMaterial.id, 'LavaMaterial@1')
  assert.equal(LavaMaterial.parameters, lavaDescriptor.parameters)
  const state = () => [
    lava.temperature,
    lava.crackWidth,
    lava.rockScale,
    lava.flowSpeed,
    lava.seed,
    lava.time,
  ]
  assert.deepEqual(state(), [0.8, 0.12, 2.7, 0.3, 42, 0])
  const { version, emissiveNode, normalNode } = lava
  for (const t of [0, 0.88, 2, 0.88, 0]) {
    lava.time = t
    lava.temperature = 1 - 0.85 * Math.min(t / 2, 1)
    lava.crackWidth = t === 0 ? 0.02 : 0.28
    const values = [...uniforms(lava).values()]
    assert.ok(values.includes(t))
    assert.ok(values.includes(lava.temperature))
    assert.ok(values.includes(lava.crackWidth))
    assert.equal(lava.emissiveNode, emissiveNode)
    assert.equal(lava.normalNode, normalNode)
    assert.equal(lava.version, version)
  }
  assert.deepEqual(state(), [1, 0.02, 2.7, 0.3, 42, 0])
  lava.dispose()
})

test('geological materials enforce constructor and setter bounds without partially changing state', () => {
  for (const Material of [LavaMaterial, RockMaterial]) {
    const m = new Material()
    assert.ok(m instanceof MeshStandardNodeMaterial)
    for (const [key, parameter] of Object.entries(Material.parameters)) {
      assert.deepEqual(Reflect.get(m, key), parameter.default)
      assert.equal(Reflect.set(m, key, parameter.default), parameter.animatable)
      if (parameter.type === 'color') {
        checkVector(m, key, parameter)
        continue
      }
      for (const value of [parameter.min, parameter.max]) {
        const variant = new Material({ [key]: value })
        assert.equal(Reflect.get(variant, key), value)
        variant.dispose()
      }
      for (const value of [parameter.min - 0.01, parameter.max + 0.01, NaN, Infinity, null, undefined]) {
        const path = '/inputs/' + key
        assert.throws(() => new Material({ [key]: value }), { path })
        if (parameter.animatable) assert.throws(() => Reflect.set(m, key, value), { path })
        assert.equal(Reflect.get(m, key), parameter.default)
      }
    }
    assert.throws(() => new Material({ seed: 0.5 }), { code: 'PARAM_TYPE', path: '/inputs/seed' })
    assert.throws(() => new Material({ time: 5 } as never), {
      code: 'UNKNOWN_PARAMETER',
      path: '/inputs/time',
    })
    m.time = 0.5
    for (const invalid of [-1, NaN, Infinity]) {
      assert.throws(
        () => {
          m.time = invalid
        },
        { code: 'INVALID_TIME' },
      )
      assert.equal(m.time, 0.5)
    }
    m.dispose()
  }
})

test('rock tint returns a frozen snapshot and the clock leaves static surface uniforms untouched', () => {
  const tint: [number, number, number] = [0, 0.5, 1]
  const rock = new RockMaterial({ tint })
  tint[0] = 1
  assert.equal(RockMaterial.id, 'RockMaterial@1')
  assert.equal(RockMaterial.parameters, rockDescriptor.parameters)
  assert.deepEqual(rock.tint, [0, 0.5, 1])
  assert.ok(Object.isFrozen(rock.tint))
  assert.throws(() => new RockMaterial({ tint: [0, 1.02, 0] }), { path: '/inputs/tint' })
  const before = uniforms(rock)
  const version = rock.version
  rock.time = 11
  rock.time = 0.25
  assert.deepEqual(uniforms(rock), before)
  rock.surfaceRoughness = 0.39
  assert.ok([...uniforms(rock).values()].includes(0.39))
  assert.equal(rock.version, version)
  rock.dispose()
})

test('clone and copy retain all sampled inputs and isolate the actual shader uniforms', () => {
  const lava = new LavaMaterial({ seed: 619, temperature: 0.76, crackWidth: 0.1, flowSpeed: 0, rockScale: 6 })
  const rock = new RockMaterial({ seed: 50, tint: [0.21, 0.5, 0.87], rockScale: 4, surfaceRoughness: 0.46 })
  for (const source of [lava, rock]) {
    source.time = 7.8
    source.name = 'basalt'
    const clone = source.clone()
    const copy =
      source instanceof LavaMaterial ? new LavaMaterial().copy(source) : new RockMaterial().copy(source)
    const keys = Object.keys(
      source instanceof LavaMaterial ? LavaMaterial.parameters : RockMaterial.parameters,
    )
    const seen = new Set<Node>()
    for (const m of [source, clone, copy]) {
      for (const key of [...keys, 'time', 'name'])
        assert.deepEqual(Reflect.get(m, key), Reflect.get(source, key), key)
      const bound = uniforms(m)
      assert.ok(bound.size >= keys.length)
      for (const node of bound.keys()) {
        assert.ok(!seen.has(node), 'a mutable uniform must belong to only one instance')
        seen.add(node)
      }
    }
    const before = uniforms(source)
    clone.time = 3.07
    clone.crackWidth = 0.21
    copy.crackWidth = 0.22
    assert.deepEqual(uniforms(source), before)
    assert.equal(source.time, 7.8)
    assert.equal(copy.time, 7.8)
    assert.ok([...uniforms(clone).values()].includes(0.21))
    assert.ok([...uniforms(copy).values()].includes(0.22))
    for (const m of [source, clone, copy]) m.dispose()
  }
})

test('crackMask composes with both material graphs and accepts live TSL input nodes', () => {
  const rock = new RockMaterial()
  const lava = new LavaMaterial()
  const plain = new MeshStandardNodeMaterial()
  const opts = { scale: 2.7, width: 0.12, seed: 42 }
  const mask = crackMask(positionLocal, opts)
  plain.emissiveNode = vec3(4, 0.35, 0.03).mul(mask).mul(uniform(0.8))
  for (const root of [rock.colorNode, lava.emissiveNode, plain.emissiveNode]) {
    const nodes = graph(root)
    assert.ok(nodes.has(positionLocal))
    assert.ok(nodes.has(geologicalField))
  }
  const width = uniform(0.11)
  const live = crackMask(positionLocal, { ...opts, width })
  width.value = 0.2
  assert.ok(graph(live).has(width))
  assert.throws(() => crackMask(positionLocal, { ...opts, scale: 0 }), {
    code: 'PARAM_RANGE',
    path: '/options/scale',
  })
  assert.throws(() => crackMask(positionLocal, { ...opts, width: Infinity }), {
    code: 'PARAM_TYPE',
    path: '/options/width',
  })
  assert.throws(() => crackMask(positionLocal, { ...opts, seed: 0.1 }), {
    code: 'PARAM_TYPE',
    path: '/options/seed',
  })
  for (const m of [rock, lava, plain]) m.dispose()
})
