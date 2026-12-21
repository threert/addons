import * as T from 'three/webgpu'
import { attribute, positionGeometry, uv, vec3, uniform, wgslFn } from 'three/tsl'
import type { BatchRow, Instance, Params, Preset } from './types.ts'

type Quad = Pick<Preset, 'id' | 'duration' | 'params' | 'tags'> & { shader: string }

// One XY sprite per row. Only placement, age and seed vary per instance.
// The shader returns premultiplied linear RGBA, allowing emissive edges at zero alpha.
export function quad({ shader, ...preset }: Quad): Preset {
  const keys = Object.keys(preset.params)
  if (keys.length > 4) throw Error('Expected at most four controls')
  const paint = wgslFn<T.Node[]>(shader)
  function createBatch(count: number, params: Params): Instance<readonly BatchRow[]> {
    const quad = new T.PlaneGeometry(2, 2)
    const geometry = new T.InstancedBufferGeometry()
    geometry.setIndex(quad.index)
    geometry.setAttribute('position', quad.attributes.position)
    geometry.setAttribute('uv', quad.attributes.uv)
    const buffer = new T.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(T.DynamicDrawUsage)
    geometry.setAttribute('placement', buffer)
    geometry.instanceCount = 0
    const row = attribute('placement', 'vec4')
    const material = new T.MeshBasicNodeMaterial()
    material.transparent = true
    material.depthWrite = false
    material.blending = T.CustomBlending
    material.blendSrc = T.OneFactor
    material.blendDst = T.OneMinusSrcAlphaFactor
    const controls = uniform(new T.Vector4(0, 0, 0, 0))
    material.positionNode = positionGeometry.add(vec3(row.xy, 0))
    material.fragmentNode = paint(uv(), row.z, row.w, controls) as T.Node<'vec4'>
    const object = new T.Mesh(geometry, material)
    object.frustumCulled = false
    return {
      object,
      update(rows) {
        if (rows.length > count) throw RangeError('Too many sprites')
        for (let i = 0; i < keys.length; i++)
          controls.value.setComponent(i, params[keys[i]] ?? preset.params[keys[i]])
        for (let i = 0; i < rows.length; i++) {
          const { x, y, time, seed } = rows[i]
          const phase = (Math.imul(seed, 2654435761) >>> 0) / 4294967296
          buffer.setXYZW(i, x, y, time, phase)
        }
        buffer.needsUpdate = true
        geometry.instanceCount = rows.length
        object.visible = rows.length > 0
      },
      dispose() {
        geometry.dispose()
        material.dispose()
      },
    }
  }
  return {
    ...preset,
    createBatch,
    create({ seed, params }) {
      const batch = createBatch(1, params)
      const row = { x: 0, y: 0, time: 0, dt: 0, seed }
      const rows = [row]
      return {
        object: batch.object,
        update({ time, dt }) {
          row.time = time
          row.dt = dt
          batch.update(rows)
        },
        dispose: batch.dispose,
      }
    },
  }
}
