// A small game of the kind that the editor is for. It knows nothing of an editor.
import * as THREE from 'three'

const PLAYER_SIZE = 1
const scene = new THREE.Scene()
scene.background = new THREE.Color(0x87b5d9)
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 200)
const renderer = THREE.WebGPURenderer ? new THREE.WebGPURenderer() : new THREE.WebGLRenderer()
renderer.setSize(innerWidth, innerHeight)
renderer.shadowMap.enabled = true
document.body.append(renderer.domElement)

const sun = new THREE.DirectionalLight(0xffffff, 3)
sun.position.set(5, 12, 4)
sun.castShadow = true
scene.add(sun, new THREE.AmbientLight(0xffffff, 0.6))

const ground = new THREE.Mesh(new THREE.BoxGeometry(60, 1, 60), new THREE.MeshStandardMaterial({ color: 0x4a7a3a }))
ground.name = 'ground'
ground.position.y = -0.5
ground.receiveShadow = true
scene.add(ground)

function makePlayer() {
  const group = new THREE.Group()
  group.name = 'player'
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(PLAYER_SIZE, PLAYER_SIZE, PLAYER_SIZE),
    new THREE.MeshStandardMaterial({ color: 0xcc3322 }),
  )
  body.position.y = PLAYER_SIZE / 2
  body.castShadow = true
  group.add(body)
  scene.add(group)
  return group
}
const player = makePlayer()

// None of the puffs is much to see alone, and they leave no depth.
const puffs = Array.from({ length: 20 }, (_, i) => {
  const look = { color: 0xdddddd, transparent: true, opacity: 0.15, depthWrite: false }
  const puff = new THREE.Sprite(new THREE.SpriteMaterial(look))
  puff.name = 'smoke'
  puff.scale.setScalar(2)
  puff.position.set(-1 + Math.sin(i * 7) * 0.3, 2 + Math.cos(i * 5) * 0.3, -2 + i * 0.01)
  scene.add(puff)
  return puff
})

let draw = () => renderer.render(scene, camera)
// Larger games draw into textures first, for their effects. There is another ground under this one that looks the same,
// and the shapes of both are only on the graphics card.
if (THREE.TSL) {
  const effects = new THREE.RenderPipeline(renderer)
  effects.outputNode = THREE.TSL.pass(scene, camera)
  draw = () => {
    effects.render()
    ground.geometry.attributes.position.array = new Float32Array(0)
  }
  ground.geometry.computeBoundingSphere()
  ground.geometry.computeBoundingBox()
  const cellar = new THREE.Mesh(ground.geometry, ground.material)
  cellar.position.y = -0.8
  cellar.receiveShadow = true
  scene.add(cellar)
}

const crates = []
const wood = new THREE.MeshStandardMaterial({ color: 0xa9743a })
const box = new THREE.BoxGeometry(0.8, 0.8, 0.8)
function drop() {
  const mesh = new THREE.Mesh(box, wood)
  mesh.position.set((Math.random() - 0.5) * 16, 9, -4 - Math.random() * 10)
  mesh.castShadow = true
  scene.add(mesh)
  crates.push({ mesh, fall: 0, spin: Math.random() * 3 })
}
setInterval(drop, 220)

// It blows from when its file is there.
let wind = 0
let blown = 0
new THREE.FileLoader().load('wind.json', text => (wind = JSON.parse(text).speed))

const keys = {}
addEventListener('keydown', e => {
  keys[e.code] = true
  if (e.code === 'KeyR') lose()
})
addEventListener('keyup', e => (keys[e.code] = false))
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

// It sleeps while the player is elsewhere, and the button for the start is gone after it.
const menu = { awake: true, fog: 0, bought: [], starts: 0 }
addEventListener('blur', () => (menu.awake = false))
addEventListener('focus', () => (menu.awake = true))
document.querySelector('#menu input').addEventListener('change', () => menu.fog++)
for (const card of document.querySelectorAll('#menu div button'))
  card.addEventListener('click', () => menu.bought.push(card.lastChild.textContent))
const start = document.querySelector('#start')
start.addEventListener('click', () => {
  menu.starts++
  start.hidden = true
  document.cookie = `starts=${Number(document.cookie.split('starts=')[1] ?? 0) + 1}`
})

/** Every lost round is written down, and the game starts again. */
const open = indexedDB.open('crates')
open.onupgradeneeded = () => open.result.createObjectStore('rounds', { autoIncrement: true })
const rounds = how => open.result.transaction('rounds', how).objectStore('rounds')
function lose() {
  rounds('readwrite').add({ score }).onsuccess = () => location.reload()
}

let score = 0
let longest = 0
window.frames = 0
let last = performance.now()
const began = Date.now()
function loop(now) {
  requestAnimationFrame(loop)
  const dt = (now - last) / 1000
  longest = Math.max(longest, dt)
  window.frames++
  last = now
  player.position.x += ((keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0)) * 5 * dt
  player.position.z += ((keys.KeyS ? 1 : 0) - (keys.KeyW ? 1 : 0)) * 5 * dt
  blown += wind * dt
  for (const c of crates) {
    c.fall -= 20 * dt
    c.mesh.position.y += c.fall * dt
    c.mesh.rotation.y += c.spin * dt
    if (c.mesh.position.y < 0.4) {
      c.mesh.position.y = 0.4
      c.fall *= -0.5
      if (c.fall > 1) score++
    }
  }
  localStorage.farthest = Math.max(localStorage.hasOwnProperty('farthest') ? localStorage.farthest : 0, player.position.x)
  camera.position.set(player.position.x, 5, player.position.z + 8)
  camera.lookAt(player.position.x, 0.5, player.position.z)
  document.querySelector('#score').textContent = `${score} after ${Math.floor((Date.now() - began) / 1000)} s`
  draw()
}
if (renderer.init) await renderer.init()
requestAnimationFrame(loop)

// For the test, which asks the game itself how it is doing.
window.lost = () => new Promise(done => (rounds('readonly').count().onsuccess = e => done(e.target.result)))
window.smoke = () => {
  const { x, y } = puffs[0].position.clone().project(camera)
  return [((x + 1) / 2) * innerWidth, ((1 - y) / 2) * innerHeight]
}
window.game = () => ({
  player: player.position.toArray(),
  size: player.children[0].geometry.parameters.width,
  crates: crates.map(c => c.mesh.position.toArray()),
  words: document.querySelector('#score').textContent,
  blown,
  menu: { ...menu, bought: menu.bought.join() },
  longest,
  farthest: Number(localStorage.farthest),
})
