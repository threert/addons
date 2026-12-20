import { test } from 'node:test'
import assert from 'node:assert/strict'
import { submitSlots } from '../../src/webgpu/pool/submissions.ts'
import { PoolCommands } from '../../src/webgpu/pool/commands.ts'
import { planPool } from '../../src/webgpu/pool/plan.ts'
import { VfxRuntime } from '../../src/webgpu/runtime.ts'
import { burst } from '../gpu-pool/fixture.ts'

function fixture(fail) {
  const log = []
  function record(event) {
    log.push(event)
    if (fail === event) throw Error(event)
  }
  const device = {
    createCommandEncoder() {
      return {
        finish() {
          record('finish')
          return 'buffer'
        },
      }
    },
    queue: {
      submit(commands) {
        assert.deepEqual(commands, ['buffer'])
        record('submit')
      },
    },
  }
  function step(id, width = 2) {
    return {
      width,
      run(batch) {
        if (batch) {
          batch.onCancel(() => record('cancel' + id))
          batch.onCommit(() => record('commit' + id))
          const encoder = batch.command(device, {})
          assert.equal(batch.command(device, {}), encoder)
          record('write' + id)
        } else record('direct' + id)
        return [id]
      },
    }
  }
  return { device, log, step }
}

test('independent commands keep order and stop at a dependent slot', () => {
  const { device, log, step } = fixture()
  const work = [step(1), step(2), step(3, 0), step(4)]
  const result = submitSlots(device, work, true)
  assert.deepEqual(log, [
    'write1',
    'write2',
    'finish',
    'submit',
    'commit1',
    'commit2',
    'direct3',
    'write4',
    'finish',
    'submit',
    'commit4',
  ])
  assert.deepEqual(result, {
    entries: [1, 2, 3, 4],
    batching: { slots: 3, separate: 1, commands: 6, submissions: 2 },
  })
  log.length = 0
  assert.deepEqual(submitSlots(device, work, false).batching, {
    slots: 0,
    separate: 4,
    commands: 0,
    submissions: 0,
  })
  assert.deepEqual(log, ['direct1', 'direct2', 'direct3', 'direct4'])
  for (const value of [0, 1, null, 'false', {}])
    assert.throws(() => new VfxRuntime({}, { batchSubmissions: value }), { pointer: '/batchSubmissions' })
})

test('bounded batches split without dividing a slot or replacing idle work with new submissions', () => {
  const { device, log, step } = fixture()
  const work = Array.from({ length: 257 }, (_, i) => step(i))
  work.push(step(257, 513))
  const { entries, batching } = submitSlots(device, work, true)
  assert.deepEqual(batching, { slots: 257, separate: 1, commands: 514, submissions: 2 })
  assert.deepEqual(
    entries,
    Array.from({ length: 258 }, (_, i) => i),
  )
  assert.equal(log.filter(v => v === 'submit').length, 2)
  log.length = 0
  const idle = {
    width: 2,
    run(batch) {
      batch.onPause(device, {}, encoder => log.push(encoder ? 'stage' : 'idle'))
      batch.onCommit(() => log.push('published'))
      return []
    },
  }
  assert.equal(submitSlots(device, [idle], true).batching.submissions, 0)
  assert.deepEqual(log, ['idle', 'published'])
  log.length = 0
  submitSlots(device, [idle, step(1)], true)
  assert.deepEqual(log, ['write1', 'stage', 'finish', 'submit', 'published', 'commit1'])
})

test('a fresh play at nonzero delta cannot overwrite its initial birth controls', () => {
  const { device, log, step } = fixture()
  function fresh(id) {
    const resource = {}
    return {
      width: 2,
      launch(batch) {
        batch.command(device, resource)
        log.push('birth' + id)
        batch.onCommit(() => log.push('launched' + id))
      },
      run(batch) {
        batch.command(device, resource)
        log.push('advance' + id)
        return [id]
      },
    }
  }
  const result = submitSlots(device, [fresh(1), step(2), fresh(3)], true)
  assert.deepEqual(result, {
    entries: [1, 2, 3],
    batching: { slots: 3, separate: 0, commands: 6, submissions: 2 },
  })
  assert.deepEqual(log, [
    'birth1',
    'birth3',
    'finish',
    'submit',
    'launched1',
    'launched3',
    'advance1',
    'write2',
    'advance3',
    'finish',
    'submit',
    'commit2',
  ])
})

test('cross-device encoders and repeated resource writes fail before submission', () => {
  for (const other of [false, true]) {
    const { device, log } = fixture(),
      resource = {}
    const job = {
      width: 2,
      run(batch) {
        batch.onCancel(() => log.push('cancel'))
        batch.onPause(device, resource, () => log.push('paused'))
        batch.command(other ? fixture().device : device, resource)
        return []
      },
    }
    assert.throws(() => submitSlots(device, [job], true), { pointer: '/pool/batch' })
    assert.deepEqual(log, ['cancel'])
  }
})

test('write, encoding and submission failures roll back the pending group alone', () => {
  for (const phase of ['write2', 'finish', 'submit']) {
    const { device, log, step } = fixture(phase)
    assert.throws(() => submitSlots(device, [step(0, 0), step(1), step(2)], true), new RegExp(phase))
    assert.equal(log[0], 'direct0')
    assert.deepEqual(log.slice(-2), ['cancel2', 'cancel1'])
    assert(!log.some(x => x.startsWith('commit')))
  }
  const { device, log, step } = fixture('write3')
  assert.throws(() => submitSlots(device, [step(1), step(2, 0), step(3)], true), /write3/)
  assert.deepEqual(log, ['write1', 'finish', 'submit', 'commit1', 'direct2', 'write3', 'cancel3'])
})

test('a rejected runtime birth does not lose pending native kills or advance ticks and ids', () => {
  const commands = new PoolCommands(planPool({ capacity: 16, commandCapacity: 4, hz: 120 }))
  const live = commands.emit(burst(3))
  commands.prepare(0, {}).commit()
  commands.kill(live, 1)
  const pending = commands.emit(burst(4))
  commands.kill(pending, 2)
  const cancel = commands.mark()
  const scheduled = commands.emit(burst(5))
  const before = commands.prepare(0.025, {}).data.slice()
  assert.deepEqual([...before.slice(0, 5)], [3, 3, 8, 3, 1])
  cancel()
  assert.equal(commands.time, 0)
  assert.equal(commands.emit(burst(5)), scheduled)
  const retry = commands.prepare(0.025, {})
  assert.deepEqual(retry.data, before)
  retry.commit()
  assert.equal(commands.time, 0.025)
  assert.equal(commands.checkpoint().issued, scheduled)
  const cancelIdle = commands.mark()
  commands.prepare(0, {})
  cancelIdle()
  assert.equal(commands.checkpoint().frame, 2)
})
