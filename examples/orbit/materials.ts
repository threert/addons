import { defineMaterial } from '@threert/materials'
import { blendStates } from '@threert/vfx/webgpu'
import { atan, cos, exp, sin, smoothstep, vec3, vec4 } from 'three/tsl'

// X follows the spiral. Y runs across the vane from the inner edge to the outer edge.
export const enamel = defineMaterial({
  id: 'OrbitEnamel',
  parameters: { lustre: { default: 1, min: 0, max: 2 } },
  fragment: ({ uv, time, inputs }) => {
    const travel = uv.x.mul(14).sub(time.mul(5))
    const ridge = uv.y.sub(0.48).sub(sin(travel).mul(0.12)).abs()
    const edge = uv.y.sub(0.5).abs().mul(2)
    const ink = vec3(0.008, 0.018, 0.12)
    const glaze = vec3(0.01, 0.22, 0.78).mul(exp(ridge.mul(-6)))
    const rim = vec3(0.19, 0.82, 1).mul(smoothstep(0.82, 1, edge))
    const glint = cos(travel)
      .mul(0.48)
      .add(0.52)
      .pow(6)
      .mul(exp(ridge.mul(-32)))
    const thread = vec3(0.32, 0.94, 1).mul(glint).mul(inputs.lustre)
    return vec4(ink.add(glaze).add(rim).add(thread), 1)
  },
})

// A moving specular point and a warm ring, both expressed in UV space.
export const corona = defineMaterial({
  id: 'OrbitCorona',
  render: { blend: blendStates.straight },
  fragment: ({ uv, time }) => {
    const p = uv.sub(0.5).mul(2)
    const r = p.length()
    const radius = r.mul(3.1)
    const gap = radius.sub(0.51).abs()
    const highlight = p.x
      .mul(cos(time.mul(Math.PI)))
      .add(p.y.mul(sin(time.mul(Math.PI))))
      .mul(3)
    const rim = exp(gap.mul(-18)).mul(highlight.add(0.72))
    const halo = exp(gap.mul(-5)).mul(0.38)
    const orbit = exp(radius.sub(0.79).abs().mul(-90))
    const cross = p.x.mul(p.y).abs().mul(-1530).sub(radius.mul(5))
    const gold = vec3(1, 0.39, 0.037).mul(rim.add(halo).add(orbit))
    const white = vec3(1, 0.78, 0.39).mul(exp(gap.mul(-68)).add(exp(cross).mul(2)))
    // Two counter-rotating scales and the diffuse light between the vanes.
    const angle = atan(p.y, p.x)
    const ticks = cos(angle.mul(84).add(time.mul(6 * Math.PI)))
      .mul(0.5)
      .add(0.5)
      .pow(5)
    const dots = cos(angle.mul(14).sub(time.mul(4 * Math.PI)))
      .mul(0.5)
      .add(0.5)
      .pow(32)
    const band = exp(r.sub(0.847).abs().mul(-62)).mul(ticks)
    const circles = exp(r.sub(0.787).abs().mul(-290)).add(exp(r.sub(0.61).abs().mul(-225)))
    const silk = vec3(0.035, 0.25, 0.6).mul(circles.add(band))
    const jewels = vec3(1, 0.63, 0.2)
      .mul(dots)
      .mul(exp(r.sub(0.85).abs().mul(-92)))
    const glow = vec3(0.003, 0.035, 0.17).mul(exp(r.sub(0.53).abs().mul(-6)))
    return vec4(gold.add(white).add(silk).add(jewels).add(glow), smoothstep(0.87, 1, r).oneMinus())
  },
})

export const spark = defineMaterial({
  id: 'OrbitSpark',
  render: { blend: blendStates.straight, depthTest: 'always' },
  fragment: ({ uv }) => {
    const dist = uv.sub(0.5).length().mul(2)
    return vec4(1, 0.022, 0.48, smoothstep(0.38, 1, dist).oneMinus())
  },
})
