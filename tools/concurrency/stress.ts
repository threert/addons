import * as T from 'three/webgpu'
import {
  Fn,
  float,
  instanceIndex,
  screenUV,
  sin,
  texture,
  textureLoad,
  textureStore,
  uint,
  uniform,
  uv,
  uvec2,
  vec4,
} from 'three/tsl'

// Add the same host workload to every playback path, once per view.
export function stress(id: string, scene: T.Scene, renderer: T.WebGPURenderer, target: T.RenderTarget) {
  if (id === 'burning') return convection(scene, renderer)
  if (id === 'blackHole') return lens(scene, renderer, target)
}

function shade(scene: T.Scene, apply: (node: T.Node<'vec4'>) => T.Node<'vec4'>) {
  let count = 0
  scene.traverse(object => {
    if (
      object instanceof T.Mesh &&
      object.material instanceof T.MeshBasicNodeMaterial &&
      object.material.fragmentNode
    ) {
      object.material.fragmentNode = apply(object.material.fragmentNode as T.Node<'vec4'>)
      count++
    }
  })
  if (!count) throw Error('Missing effect surfaces')
}

// A shared 64x64 scalar field. Each step advects heat one row upward,
// diffuses horizontally and adds a pulsing source along the bottom.
function convection(scene: T.Scene, renderer: T.WebGPURenderer) {
  const a = new T.StorageTexture(64, 64),
    b = new T.StorageTexture(64, 64)
  const clock = uniform(0)
  function step(source: T.StorageTexture, dest: T.StorageTexture) {
    return Fn(() => {
      const x = instanceIndex.mod(64),
        y = instanceIndex.div(64)
      const prev = uint(float(y).sub(1).max(0))
      const read = (dx: number) => textureLoad(source, uvec2(x.add(dx).mod(64), prev)).r
      const heat = read(0)
        .mul(0.56)
        .add(read(63).add(read(1)).mul(0.21))
      const fuel = sin(float(x).mul(0.7).add(clock.mul(11)))
        .mul(0.43)
        .add(0.55)
      textureStore(dest, uvec2(x, y), vec4(y.equal(0).select(fuel, heat), 0, 0, 1))
    })().compute(4096)
  }
  const up = step(a, b),
    down = step(b, a)
  shade(scene, color => {
    const energy = textureLoad(a, uvec2(uv().mul(63))).r
    return vec4(color.rgb.mul(energy.mul(1.4).add(0.75)), color.a)
  })
  return {
    update(time: number) {
      clock.value = time
      renderer.compute(up)
      renderer.compute(down)
    },
    dispose() {
      up.dispose()
      down.dispose()
      a.dispose()
      b.dispose()
    },
  }
}

// Capture a moving grid in a separate pass. Each disk bends the captured
// image locally without ever sampling a writable color attachment.
function lens(scene: T.Scene, renderer: T.WebGPURenderer, target: T.RenderTarget) {
  const background = new T.RenderTarget(target.width, target.height)
  const sheet = new T.MeshBasicNodeMaterial()
  const clock = uniform(0)
  const lines = uv().mul(32).add(clock.mul(0.18)).fract().sub(0.5).abs()
  const ink = lines.x.min(lines.y).smoothstep(0.01, 0.055).oneMinus()
  sheet.fragmentNode = vec4(ink.mul(0.08), ink.mul(0.25), ink.mul(0.5), 1)
  const quad = new T.QuadMesh(sheet)
  shade(scene, color => {
    const p = uv().sub(0.5)
    const offset = p.mul(float(-0.003).div(p.dot(p).add(0.004)))
    const sample = texture(background.texture, screenUV.add(offset))
    return vec4(color.rgb.add(sample.rgb.mul(color.a.oneMinus())), 1)
  })
  return {
    update(time: number) {
      clock.value = time
      renderer.setRenderTarget(background)
      try {
        quad.render(renderer)
      } finally {
        renderer.setRenderTarget(target)
      }
    },
    dispose() {
      sheet.dispose()
      background.dispose()
    },
  }
}
