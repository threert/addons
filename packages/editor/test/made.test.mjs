import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Loader, LoadingManager, Object3D } from 'three'
import { Made } from '../src/page/made.ts'

/** What a tape says: before which steps each file had come. */
const tapeOf = (...files) => {
  const due = new Map()
  for (const [place, [step, url, asked = 1]] of files.entries())
    due.set(url, [...(due.get(url) ?? []), { place, step, asked }])
  return due
}

/** Loaders as three.js has them: one for bytes, and one for models that uses it. Nothing comes before `come`. */
function loaders(made) {
  const manager = new LoadingManager()
  const waiting = []
  class Bytes extends Loader {
    load(url, done) {
      const whole = this.manager.resolveURL(this.path + url)
      this.manager.itemStart(whole)
      waiting.push(() => {
        done('bytes')
        this.manager.itemEnd(whole)
      })
    }
  }
  class Models extends Loader {
    load(url, done) {
      this.manager.itemStart(url)
      const bytes = new Bytes(this.manager).setPath(this.path)
      made.loader(bytes)
      bytes.load(url, () =>
        waiting.push(() => {
          done({ scene: new Object3D() })
          this.manager.itemEnd(url)
        }),
      )
    }
  }
  const models = new Models(manager).setPath('models/')
  made.loader(models)
  return { manager, models, come: () => waiting.splice(0).forEach(f => f()) }
}

test('a model that comes sooner than on the tape waits for its step, by the name that its loader gives it', () => {
  const made = new Made(() => 0)
  const { manager, models, come } = loaders(made)
  manager.setURLModifier(url => `/v2/${url}`)
  made.due = tapeOf(
    ...[3, 3].map(step => [step, '/v2/models/tree.glb']),
    ...[5, 7].map(step => [step, 'tree.glb']),
  )
  const got = []
  for (const n of [1, 2]) models.load('tree.glb', () => got.push(n))
  come()
  made.hand(3)
  come()
  for (const [step, there] of [
    [4, []],
    [5, [1]],
    [6, [1]],
    [7, [1, 2]],
  ]) {
    made.hand(step)
    assert.deepEqual(got, there, `before step ${step}`)
  }
  assert.equal(made.coming.size, 0)
})

test('a game that stands still gets the next file, and only that', () => {
  const made = new Made(() => 0)
  const { models, come } = loaders(made)
  made.due = tapeOf([2, 'models/a.glb'], [9, 'a.glb'])
  let got = 0
  models.load('a.glb', () => got++)
  made.hand(2)
  // Nothing has come yet that could be handed over.
  made.hand()
  come()
  come()
  assert.equal(got, 0)
  made.hand()
  assert.equal(got, 1)
})

test('what goes wrong with one file does not keep the others from the game', t => {
  const said = []
  const { reportError } = globalThis
  globalThis.reportError = e => said.push(e.message)
  t.after(() => (globalThis.reportError = reportError))
  const made = new Made(() => 0)
  const { models, come } = loaders(made)
  made.due = tapeOf([2, 'models/a'], [2, 'models/b'], [4, 'a'], [4, 'b'])
  const got = []
  models.load('a', () => {
    throw Error('no such bone')
  })
  models.load('b', () => got.push('b'))
  come()
  made.hand(2)
  come()
  made.hand(4)
  assert.deepEqual([got, said], [['b'], ['no such bone']])
})

/** A loader that leaves all to another one, as TextureLoader does, and says nothing to the manager itself. */
function pictures(made, manager = new LoadingManager()) {
  const waiting = []
  class Bytes extends Loader {
    load(url, done, _, failed) {
      this.manager.itemStart(url)
      waiting.push([
        url,
        () => {
          if (url.startsWith('no ')) {
            failed?.(Error(url))
            this.manager.itemError(url)
          } else done?.(url)
          queueMicrotask(() => this.manager.itemEnd(url))
        },
      ])
    }
  }
  class Pictures extends Loader {
    load(url, done, _, failed) {
      const bytes = new Bytes(this.manager)
      made.loader(bytes)
      bytes.load(url, b => done?.(`picture of ${b}`), undefined, failed)
    }
  }
  const loader = new Pictures(manager)
  made.loader(loader)
  const come = async (...names) => {
    for (const name of names)
      waiting.splice(
        waiting.findIndex(([url]) => url === name),
        1,
      )[0][1]()
    await new Promise(done => setTimeout(done))
  }
  return { loader, come }
}

test('a file that is loaded again later is not held for that time', async () => {
  const made = new Made(() => 0)
  const { loader, come } = pictures(made)
  made.due = tapeOf([5, 'a'], [50, 'a'])
  const got = []
  loader.load('a', p => got.push(p))
  await come('a')
  await made.hand(4)
  assert.deepEqual(got, [])
  await made.hand(5)
  assert.deepEqual(got, ['picture of a'])
})

test('a file that is asked for much sooner than on the tape comes when it comes, and again at its step', async () => {
  const made = new Made(() => 0)
  const { loader, come } = pictures(made)
  made.due = tapeOf([5, 'a', 1], [400, 'boss', 390])
  const got = []
  loader.load('boss', () => got.push('sooner'))
  await come('boss')
  assert.deepEqual(got, ['sooner'])
  await made.hand(385)
  loader.load('boss', () => got.push('then'))
  await come('boss')
  assert.deepEqual(got, ['sooner'], 'a few steps sooner is by chance')
  await made.hand(400)
  assert.deepEqual(got, ['sooner', 'then'])
})

test('a file may hold anything under the name of a model’s scenes', async () => {
  class Story extends Loader {
    load(_, done) {
      done({ scenes: { harbour: 1 } })
    }
  }
  const story = new Story(new LoadingManager())
  new Made(() => 0).loader(story)
  assert.deepEqual(await story.loadAsync('story.json'), { scenes: { harbour: 1 } })
})

test('files come in the order of the tape, and what fails has its place, too', async () => {
  const made = new Made(() => 0)
  const { loader, come } = pictures(made)
  made.due = tapeOf([5, 'a'], [5, 'no b'], [5, 'c'])
  const got = []
  for (const url of ['a', 'no b', 'c'])
    loader.load(
      url,
      () => got.push(url),
      undefined,
      e => got.push(e.message),
    )
  await come('c', 'no b')
  await made.hand(5)
  assert.deepEqual(got, [], 'they wait for the first one')
  await come('a')
  assert.deepEqual(got, ['a', 'no b', 'c'])
})

test('one that comes while others are being handed over waits for its turn', async () => {
  const made = new Made(() => 0)
  const { loader, come } = pictures(made)
  made.due = tapeOf([5, 'a'], [5, 'b'], [5, 'c'])
  const got = []
  for (const url of ['a', 'b', 'c']) loader.load(url, () => got.push(url))
  await come('a')
  await come('b')
  const handed = made.hand(5)
  // Between a and b, c is there.
  void come('c')
  await handed
  await new Promise(done => setTimeout(done))
  assert.deepEqual(got, ['a', 'b', 'c'])
})

test('nothing waits any more for one that never comes, once all are asked for or the tape is through', async () => {
  const made = new Made(() => 0)
  const { loader, come } = pictures(made)
  made.due = tapeOf([5, 'never'], [5, 'b'], [5, 'c'], [8, 'd'])
  const got = []
  for (const url of ['never', 'b', 'c', 'd']) loader.load(url, () => got.push(url))
  await come('b')
  await come('c')
  // The second one asks for all while the first is at it.
  void made.hand(5)
  await made.hand(5, true)
  assert.deepEqual(got, ['b', 'c'])
  await made.over()
  await come('d')
  assert.deepEqual(got, ['b', 'c', 'd'])
})

test('a manager is not done while the game asks for the next file', async () => {
  const made = new Made(() => 0)
  let loaded = 0
  const manager = new LoadingManager(() => loaded++)
  const { loader, come } = pictures(made, manager)
  made.due = tapeOf([5, 'list'], [9, 'model'])
  const game = loader.loadAsync('list').then(() => loader.loadAsync('model'))
  await come('list')
  await made.hand(5)
  assert.equal(loaded, 0)
  await come('model')
  await made.hand(9)
  await game
  await new Promise(done => setTimeout(done))
  assert.equal(loaded, 1)
})

test('a loader of the game’s own keeps what it takes', () => {
  class Props extends Loader {
    load(url, options) {
      return [url, options]
    }
  }
  const props = new Props(new LoadingManager())
  new Made(() => 0).loader(props)
  assert.deepEqual(props.load('a', { size: 3 }), ['a', { size: 3 }])
})
