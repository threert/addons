import { BoxGeometry, PlaneGeometry } from 'three/webgpu'
import {
  defineGeometry,
  resolveGeometry,
  createGeometryCache,
  type GeometrySource,
} from '../../src/webgpu/geometry/index.ts'

const factory = defineGeometry({
  kind: 'factory',
  create: ({ seed }) => new BoxGeometry(1 + (seed ?? 0) / 100),
  update: (mesh, { delta }) => {
    mesh.translate(delta ?? 0, 0, 0)
  },
})

function mount(example: GeometrySource) {
  const scope = createGeometryCache()
  const handle = resolveGeometry(example, { time: 0, seed: 2 }, scope)
  handle.update({ time: 1, delta: 1 })
  handle.dispose()
  scope.dispose()
}
mount(factory)
mount(defineGeometry(new PlaneGeometry()))

// @ts-expect-error Geometry shared across plays must be static.
defineGeometry({ kind: 'factory', create: () => new PlaneGeometry(), shared: true, update: () => {} })
// @ts-expect-error A private updater must return a geometry or mutate the input.
defineGeometry({ kind: 'factory', create: () => new BoxGeometry(), update: () => 42 })
