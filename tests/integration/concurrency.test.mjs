import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Scene, Vector3 } from 'three/webgpu'
import { grid, launch, modes } from '../../tools/concurrency/play.ts'

test('concurrent paths sample the same clocks, per-copy seeds, origins and settings', async () => {
  const scene = new Scene()
  const data = []
  let disposed = 0
  const preset = {
    duration: 1,
    params: { gain: 2 },
    id: 'Probe',
    create({ seed, params }) {
      const object = new Group()
      return {
        object,
        update({ time, dt }) {
          const { x, y } = object.getWorldPosition(new Vector3())
          data.push([x, y, seed, params.gain, time, dt])
        },
        dispose() {
          disposed++
        },
      }
    },
    createBatch(count, params) {
      assert.equal(count, 7)
      return {
        object: new Group(),
        update(rows) {
          for (const { x, y, seed, time, dt } of rows) data.push([x, y, seed, params.gain, time, dt])
        },
        dispose() {
          disposed++
        },
      }
    },
  }
  let reference
  for (const mode of modes) {
    data.length = 0
    const { rows } = grid(7, 16 / 9)
    const play = await launch(mode, scene, preset, rows)
    play.update(0.25, 0.25)
    play.update(0.375, 0.125)
    await play.dispose()
    assert.equal(scene.children.length, 0)
    assert.equal(data.length, 21)
    reference ??= data.slice()
    assert.deepEqual(data, reference)
  }
  assert.equal(disposed, 15)
})

test('failed benchmark setup releases earlier copies and detaches the scene root', async () => {
  for (const mode of modes) {
    let released = 0
    const scene = new Scene()
    const preset = {
      duration: 1,
      params: {},
      id: 'Missing',
      create({ seed }) {
        if (seed === 74) throw Error('seed 74')
        return {
          object: new Group(),
          update() {},
          dispose() {
            released++
          },
        }
      },
    }
    await assert.rejects(
      launch(mode, scene, preset, grid(3, 1).rows),
      mode === 'batch' ? /Missing batch/ : /seed 74/,
    )
    assert.equal(scene.children.length, 0)
    assert.equal(released, mode === 'batch' ? 0 : 1)
  }
})
