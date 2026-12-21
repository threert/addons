import { PlaneGeometry, MeshBasicMaterial, Object3D, Scene, Texture, Vector3 } from 'three/webgpu'
import { createEffectPlayer, defineEffect, native, mesh, requiredInput } from '@threert/vfx/webgpu'

export async function checkInputTypes() {
  const effect = defineEffect({
    duration: 1,
    inputs: { target: new Object3D(), direction: new Vector3(), map: new Texture() },
    create({ inputs }) {
      const object = new Object3D()
      const texture: Texture = inputs.map
      return {
        object,
        update({ inputs }) {
          object.position.copy(inputs.target.position).add(inputs.direction)
          texture.offset.copy(inputs.map.offset)
          // @ts-expect-error Bindings can only be changed through the handle.
          inputs.target = object
        },
        dispose() {},
      }
    },
  })
  const player = await createEffectPlayer(effect, { scene: new Scene() })
  const handle = player.play({ inputs: { direction: new Vector3(1, 2, 3) } })
  handle.setInput('map', new Texture())
  // @ts-expect-error Incorrect reference type.
  handle.setInput('direction', new Texture())
  // @ts-expect-error Undeclared key.
  handle.setInput('typo', new Texture())
  // @ts-expect-error Only declared inputs can be supplied.
  player.play({ inputs: { missing: new Object3D() } })
  await player.dispose()
}

export function checkLayerInputTypes() {
  const inputs = { target: new Object3D() }
  return defineEffect({
    duration: 1,
    inputs,
    layers: {
      tracker: native<typeof inputs>({
        create({ inputs }) {
          const object = new Object3D()
          object.position.copy(inputs.target.position)
          return { object, dispose() {} }
        },
      }),
      halo: mesh<typeof inputs>({
        geometry: new PlaneGeometry(),
        material: {
          createMeshMaterial: () => ({ material: new MeshBasicMaterial(), update() {}, dispose() {} }),
        },
        inputs: frame => ({ height: frame.inputs.target.position.y }),
      }),
    },
  })
}

export async function checkPlayBindings() {
  const scene = new Scene()
  const target = new Object3D()
  const follow = defineEffect({
    duration: 2,
    holdAt: 0.3,
    inputs: { target: requiredInput<Object3D>(), offset: new Vector3() },
    create({ inputs }) {
      const object = new Object3D()
      object.position.copy(inputs.target.position)
      return {
        object,
        update(frame) {
          object.position.copy(frame.inputs.target.position).add(frame.inputs.offset)
        },
        dispose() {},
      }
    },
  })
  const player = await createEffectPlayer(follow, { scene })
  // @ts-expect-error The target is required even if every other input has a default.
  player.play()
  // @ts-expect-error The start options must include the target.
  player.play({ seed: 1 })
  // @ts-expect-error A defaulted input cannot replace the required one.
  player.play({ inputs: { offset: new Vector3() } })
  // @ts-expect-error Incorrect input type.
  player.play({ inputs: { target: new Texture() } })
  const h = player.play({ inputs: { target } })
  h.setInput('target', target)
  // @ts-expect-error Handle updates use resolved types.
  h.setInput('target', new Vector3())
  h.resume()
  player.play({ inputs: { target, offset: new Vector3() } })
  const typed = defineEffect<{ target: Object3D }>({
    duration: 'manual',
    create({ inputs }) {
      return { object: inputs.target.clone(), dispose() {} }
    },
  })
  const dynamic = await createEffectPlayer(typed, { scene })
  // @ts-expect-error Missing per-play inputs.
  dynamic.play()
  // @ts-expect-error Missing target.
  dynamic.play({ inputs: {} })
  dynamic.play({ inputs: { target } }).setInput('target', target)
}

export async function checkPreparationTypes() {
  const effect = defineEffect({
    duration: 1,
    inputs: { target: requiredInput<Object3D>() },
    async prepare({ scene, signal }) {
      signal?.throwIfAborted()
      return { node: scene.clone(), dispose() {} }
    },
    create({ resources, inputs }) {
      const object = resources.node.clone()
      // @ts-expect-error Prepared objects keep the return type.
      resources.unknown()
      object.position.copy(inputs.target.position)
      return { object, dispose() {} }
    },
  })
  const player = await createEffectPlayer(effect, { scene: new Scene() })
  // @ts-expect-error Preparing resources does not supply required inputs.
  player.play()
  player.play({
    inputs: { target: new Object3D() },
    parent: new Object3D(),
    scale: 2,
    quaternion: [0, 0, 0, 1],
  })
  await player.dispose()
}
