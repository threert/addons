import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerformanceTimer } from '../../src/webgpu/performance/index.ts'

function manualDevice() {
  const waits = []
  const queue = {
    onSubmittedWorkDone() {
      const barrier = Promise.withResolvers()
      waits.push(barrier)
      return barrier.promise
    },
  }
  return { queue, waits, features: new Set() }
}
function reject(fn, key) {
  assert.throws(fn, { pointer: '/performance/timer' + key })
}

test('queue mode is labeled separately and a full ring never waits or overwrites unread samples', async () => {
  const device = manualDevice()
  const timer = new PerformanceTimer(device, { capacity: 2 })
  assert.equal(timer.mode, 'queue')
  for (const frame of [1, 2]) {
    assert.ok(timer.begin(frame))
    assert.ok(timer.end())
  }
  for (let i = 3; i <= 100; i++) {
    assert.equal(timer.begin(i), false)
    assert.equal(timer.end(), false)
  }
  assert.equal(device.waits.length, 2)
  assert.equal(timer.stats.saturated, 98)
  assert.equal(timer.stats.pending, 2)
  assert.equal(timer.stats.bufferBytes, 0)
  device.waits[1].resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(timer.stats.ready, 1)
  assert.equal(timer.poll(), undefined)
  device.waits[0].resolve()
  await timer.settled()
  assert.equal(timer.stats.ready, 2)
  assert.equal(timer.begin(101), false)
  timer.end()
  for (const frame of [1, 2]) {
    const sample = timer.poll()
    assert.ok(Object.isFrozen(sample))
    assert.equal(sample.frame, frame)
    assert.ok(sample.cpuMs >= 0 && sample.queueMs >= 0)
    assert.equal(Object.hasOwn(sample, 'gpuMs'), false)
  }
  assert.equal(timer.poll(), undefined)
  assert.ok(timer.begin(102))
  timer.cancel()
  assert.equal(timer.stats.cancelled, 1)
  timer.dispose()
  timer.dispose()
  assert.equal(timer.stats.capacity, 0)
  reject(() => timer.begin(103), '')
})

test('sparse sampling, cancellation, asynchronous rejection and disposal during an outstanding fence', async () => {
  const device = manualDevice()
  const timer = new PerformanceTimer(device, { capacity: 1, sampleEvery: 2 })
  for (const i of [1, 2]) {
    assert.equal(timer.begin(i), i === 1)
    timer.end()
  }
  device.waits[0].reject(new Error('device reset'))
  await timer.settled()
  assert.equal(timer.stats.failed, 1)
  assert.match(timer.stats.lastError, /device reset/)
  assert.equal(timer.stats.skipped, 1)
  assert.equal(timer.poll(), undefined)
  assert.ok(timer.begin(3))
  timer.end()
  const done = timer.settled()
  timer.dispose()
  device.waits[1].resolve()
  await done
  assert.equal(timer.stats.pending, 0)
  assert.equal(timer.stats.completed, 0)
  assert.equal(timer.poll(), undefined)
})

test('invalid timer options, missing timestamp support and mismatched brackets fail at the offending path', () => {
  const device = manualDevice()
  for (const [options, key] of [
    [null, ''],
    [{ duration: 1 }, '/duration'],
    [{ mode: 'timestamp' }, '/mode'],
    [{ mode: 'forced' }, '/mode'],
    [{ capacity: 0 }, '/capacity'],
    [{ capacity: 33 }, '/capacity'],
    [{ sampleEvery: 1.25 }, '/sampleEvery'],
  ])
    reject(() => new PerformanceTimer(device, options), key)
  reject(() => new PerformanceTimer({}), '/device')
  const timer = new PerformanceTimer(device)
  reject(() => timer.end(), '')
  reject(() => timer.begin(0), '/frame')
  timer.begin(1)
  reject(() => timer.begin(2), '')
  timer.cancel()
  reject(() => timer.begin(1), '/frame')
  timer.dispose()
})
