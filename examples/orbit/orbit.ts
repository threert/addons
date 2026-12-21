import { PlaneGeometry } from 'three/webgpu'
import {
  simulation,
  anchor,
  defineEffect,
  defineGeometry,
  defineMotion,
  instances,
  mesh,
  ribbon,
} from '@threert/vfx/webgpu'
import { flare } from './flare.ts'
import { corona, enamel, spark } from './materials.ts'

const radius = 0.78

// The local origin sits at the leading tip. Both attachments can use the same point.
const vane = defineGeometry({
  kind: 'factory',
  shared: true,
  create() {
    const geometry = new PlaneGeometry(1, 1, 56, 8)
    const { position, uv } = geometry.attributes
    for (let i = 0; i < position.count; i++) {
      const u = uv.getX(i),
        v = uv.getY(i)
      const angle = -1.82 * u,
        width = 0.009 + 0.17 * Math.sin(Math.PI * u)
      const r = radius - 0.52 * u + (v - 0.5) * width
      position.setXYZ(i, r * Math.cos(angle) - radius, r * Math.sin(angle), 0.03 * Math.sin(v * Math.PI))
    }
    geometry.computeVertexNormals()
    return geometry
  },
})

const orbitMotion = defineMotion({
  sample({ time, index, count, params }, target) {
    const angle = 2 * Math.PI * (index / count + time * params.turnsPerSecond)
    target.rotation.z = angle
    target.position.set(radius * Math.cos(angle), radius * Math.sin(angle), 0)
  },
})

const disc = defineGeometry({
  kind: 'factory',
  shared: true,
  create: () => new PlaneGeometry(2, 2).translate(0, 0, -0.04),
})

const tip = anchor('vanes', [0, 0, 0.055], 0)

export const orbit = defineEffect({
  id: 'Orbit',
  duration: 2,
  params: { turnsPerSecond: 0.5 },
  layers: {
    sun: mesh({ geometry: disc, material: corona }),
    vanes: instances({
      count: 7,
      geometry: vane,
      material: enamel,
      motion: orbitMotion,
      inputs: frame => ({ lustre: 0.65 + 1.3 * Math.exp(-7 * frame.since('flare')) }),
    }),
    wake: ribbon({
      source: tip,
      duration: 0.39,
      width: 0.036,
      color: [0.06, 1, 0.34],
      tailColor: [0.01, 0.2, 0.52],
    }),
  },
  timeline: [
    { signal: 'flare', at: 0.5 },
    { signal: 'flare', at: 1.5 },
  ],
  simulation: simulation({
    definition: flare,
    anchors: { tip },
    programs: [spark],
  }),
})
