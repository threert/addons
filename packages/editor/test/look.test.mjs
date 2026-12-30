import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PerspectiveCamera, Scene, Vector3 } from 'three'
import { Look } from '../src/page/look.ts'
import { Picker } from '../src/page/pick.ts'

test('they fly at a pace that suits what is around them', () => {
  Object.assign(globalThis, { innerWidth: 1000, innerHeight: 600 })
  // They stand on a street whose end is 400 away.
  const camera = new PerspectiveCamera(60, 1000 / 600, 0.1, 1000)
  camera.position.set(0, 1.6, 0)
  const renderer = { domElement: { getBoundingClientRect: () => ({ height: 600 }) } }
  const main = { camera, scene: new Scene(), renderer, area: { x: 0, y: 0, w: 1, h: 1 } }
  let now = 0
  const look = new Look(
    { main: () => main },
    {
      now: () => now,
      under(_x, y) {
        const from = look.camera().at
        const ahead = Math.tan(Math.PI / 6)
        const way = new Vector3(0, ahead * (1 - (2 * y) / 600), -1)
        const far = way.y < 0 ? Math.min(from.y / -way.y, 400 + from.z) : 400 + from.z
        return far > 0 ? { point: from.clone().addScaledVector(way, far) } : undefined
      },
      moved() {},
      click() {},
    },
  )
  const fly = seconds => {
    const from = look.camera().at.z
    look.handle({ type: 'keydown', code: 'KeyW' })
    for (const to = now + seconds * 1000; now < to; ) {
      now += 20
      look.frame()
    }
    look.handle({ type: 'keyup', code: 'KeyW' })
    return from - look.camera().at.z
  }
  const first = fly(1)
  assert.ok(first > 2 && first < 12, `they flew ${first} m in a second`)
  // What they have brought close sets the pace.
  look.camera().at.z = -398
  look.handle({ type: 'wheel', clientX: 500, clientY: 300, deltaY: -120 })
  const last = fly(1)
  assert.ok(last > 0.5 && last < 3, `close to the end they flew ${last} m`)
})

test('the picture tells what is gone, also if each drawing keeps most of the one before', () => {
  for (const fresh of [1, 0.9, 0.7, 0.5, 0.3, 0.2, 0.1, 0.05]) {
    let gone = false
    let light = 200
    const picker = new Picker({}, {})
    picker.look = () => {
      light += ((gone ? 60 : 200) - light) * fresh
      return [new Uint8ClampedArray(100).fill(light)]
    }
    picker.without = ([thing], draw) => {
      gone = thing === 'wall'
      const seen = draw()
      gone = false
      return seen
    }
    const [change, least] = picker.missing([0, 0])
    for (const thing of ['wall', 'nothing', 'nothing', 'wall', 'nothing'])
      assert.equal(change([thing]) > least, thing === 'wall', `${thing}, with ${fresh} of each drawing`)
  }
})

test('who goes around a wall can still go up and down, and nobody goes below a floor', () => {
  Object.assign(globalThis, { innerWidth: 1000, innerHeight: 600 })
  const camera = new PerspectiveCamera(60, 1000 / 600, 0.1, 1000)
  camera.position.set(0, 1.5, 6)
  const box = { left: 0, top: 0, width: 1000, height: 600 }
  const renderer = { domElement: { getBoundingClientRect: () => box } }
  const main = { camera, scene: new Scene(), renderer, area: { x: 0, y: 0, w: 1, h: 1 } }
  const drag = (facing, moves, z = 0) => {
    const look = new Look(
      { main: () => main },
      {
        now: () => 0,
        under: () => ({ point: new Vector3(0, 1, z), facing }),
        moved() {},
        click() {},
      },
    )
    const hand = (type, [clientX, clientY]) => look.handle({ type, clientX, clientY, button: 0, buttons: 1 })
    hand('pointerdown', [500, 300])
    for (const m of moves) hand('pointermove', m)
    return look.camera().at
  }
  // To the back of the wall, and up there.
  const behind = drag(new Vector3(0, 0, 1), [
    [700, 300],
    [800, 300],
    [800, 350],
  ])
  assert.ok(behind.z < -3, `they are at ${behind.z}`)
  assert.ok(behind.y > 3, `they are ${behind.y} high`)
  const floor = new Vector3(0, 1, 0)
  const down = [280, 200, 100].map(y => [500, y])
  assert.ok(drag(floor, down).y > 1, 'above the floor')
  // A street that they hold far away from them, where it is nearly level with their eyes. A hand goes to the
  // side first, and then up in small steps.
  const steps = Array.from({ length: 40 }, (_, i) => [520, 300 + i])
  assert.ok(drag(floor, steps, -60).y > 10, 'up from a distant floor')
  assert.ok(drag(floor, down, -60).y > 1, 'and not below that')
})
