import * as T from 'three/webgpu'
import * as N from 'three/tsl'
import { Layer, quads, shade, streams } from './shared.ts'
import { clamp, smooth, Stage, V } from './timeline.ts'
import type { Moment, Trace } from './timeline.ts'
import { shaftVertex, shaftFragment, cosmos, fracture } from './space.ts'
import { shape, glitter, stars, crystal, crack } from './glass.ts'

function glints(src: T.BufferGeometry) {
  const ids: number[] = []
  const piv = src.getAttribute('center'),
    rnd = src.getAttribute('spins')
  for (let i = 0; i < piv.count; i++) {
    if (piv.getW(i) > 0.5 || (i > 0 && piv.getX(i) === piv.getX(i - 1) && piv.getY(i) === piv.getY(i - 1)))
      continue
    const x = piv.getX(i),
      y = piv.getY(i),
      r = Math.hypot(x, y)
    if (r < 0.5 || r > 1.12) continue
    const w = (y < -0.25 || x > 0.48 || x < -0.43 ? 0.23 : 0.094) * (r > 0.94 ? 0.41 : 1)
    if (rnd.getZ(i) <= w) ids.push(i)
  }
  const geo = new T.BufferGeometry()
  for (const name of ['position', 'metal', 'center', 'spins']) {
    const a = src.getAttribute(name),
      n = a.itemSize
    const v = new Float32Array(ids.length * 4 * n)
    ids.forEach((id, j) => {
      for (let k = 0; k < 4; k++) v.set(a.array.subarray(id * n, id * n + n), (j * 4 + k) * n)
    })
    geo.setAttribute(name, new T.BufferAttribute(v, n))
  }
  const corners = new Float32Array(ids.length * 8)
  ids.forEach((_, i) => corners.set([-1, -1, 1, -1, -1, 1, 1, 1], i * 8))
  geo.setAttribute('corner', new T.BufferAttribute(corners, 2))
  geo.setIndex(quads(ids.length, true))
  return geo
}

function curtains() {
  const steps = 160
  const vertices = new Float32Array(18 * (steps + 1) * 6)
  const indices = new Uint16Array(18 * steps * 6)
  let k = 0,
    l = 0
  for (let s = 0; s < 18; s++)
    for (let j = 0; j <= steps; j++) {
      const x = j / steps
      vertices.set([x, 0, s, x, 1, s], k * 3)
      k += 2
      if (j) {
        indices.set([k - 4, k - 3, k - 2, k - 3, k - 1, k - 2], l)
        l += 6
      }
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.BufferAttribute(vertices, 3))
  geo.setIndex(new T.BufferAttribute(indices, 1))
  return geo
}

export function portal(
  layer: Layer,
  trace: Trace,
  assets: Awaited<ReturnType<typeof streams>>,
  sky: T.Texture,
) {
  sky.colorSpace = T.SRGBColorSpace
  sky.wrapS = sky.wrapT = T.RepeatWrapping
  const { target, right: x, top: y, outward: z, riftRadius } = trace
  const basis = N.uniform(new T.Matrix3().set(x.x, y.x, z.x, x.y, y.y, z.y, -x.z, -y.z, -z.z))
  // Transform the current camera into the fracture basis in each render pass.
  // This keeps the ring parallax, glints and reflected sky correct in the water.
  const inv = N.uniform(new T.Matrix3().set(x.x, x.y, x.z, y.x, y.y, y.z, z.x, z.y, z.z))
  const eye = inv.mul(N.cameraPosition.sub(N.uniform(target))).mul(1 / riftRadius)
  const camX = inv.mul(N.cameraWorldMatrix.mul(N.vec4(1, 0, 0, 0)).xyz)
  const camY = inv.mul(N.cameraWorldMatrix.mul(N.vec4(0, 1, 0, 0)).xyz)
  const sun = N.vec3(0, 185, 834.4)
    .sub(N.cameraPosition.mul(N.vec3(1, 1, -1)))
    .normalize()
  const clock = N.uniform(0),
    phase = N.uniform(0),
    opening = N.uniform(new V()),
    spread = N.uniform(0)
  const rainDim = N.uniform(0),
    seam = N.uniform(0),
    crackParams = N.uniform(new V())
  const pos = N.positionGeometry,
    noise = N.attribute('spins', 'vec4'),
    pivot = N.attribute('center', 'vec4')
  const metal = N.attribute('metal', 'vec4'),
    normal = N.attribute('face', 'vec3'),
    corner = N.attribute('corner', 'vec2')
  const cloud = N.texture(sky),
    smp = N.sampler(cloud)
  const plane = new T.PlaneGeometry(6.8, 6.8).translate(0, 0, 0.52)
  const split = layer.mesh(
    'Faults',
    plane,
    80,
    shade(fracture, pos, eye, basis, sun, clock, phase, cloud, smp),
    T.NormalBlending,
  )
  const space = layer.mesh(
    'Distant space',
    plane,
    80,
    shade(cosmos, pos, eye, basis, sun, clock, opening, cloud, smp),
    T.NormalBlending,
  )
  const light = layer.mesh('Fault curtains', curtains(), 108, shade(shaftFragment, pos, phase, clock))
  light.material.positionNode = shade(shaftVertex, pos, phase)

  const motion = (shade(shape, pos, normal, metal, pivot, noise, clock, spread) as T.Node<'mat4'>).toVar()
  const moved = motion.mul(N.vec4(1, 0, 0, 0))
  const plates = layer.mesh(
    'Folding glass',
    assets.shards,
    90,
    shade(
      crystal,
      N.varying(moved),
      N.varying(motion.mul(N.vec4(0, 1, 0, 0))),
      N.varying(motion.mul(N.vec4(0, 0, 1, 0))),
      N.varying(motion.mul(N.vec4(0, 0, 0, 1))),
      eye,
      basis,
      sun,
      clock,
      seam,
      cloud,
      smp,
    ),
    T.NormalBlending,
  )
  plates.material.positionNode = moved.xyz
  plates.material.depthWrite = true

  const q = N.screenUV.sub(0.5).mul(N.vec2(1.08, 1))
  const rolloff = N.float(1.037).sub(q.dot(q).mul(1.2)).max(0.72)
  const silver = N.vec3(1.278, 1.131, 1).mul(rolloff)
  for (const panel of [space, plates]) {
    const lit = (panel.material.fragmentNode as T.Node<'vec4'>).toVar()
    panel.material.fragmentNode = N.vec4(lit.rgb.mul(silver), lit.w)
  }

  const diamonds = layer.mesh(
    'Diamond light',
    glints(assets.shards),
    108,
    shade(stars, corner, noise, clock, spread, rainDim),
  )
  diamonds.material.positionNode = shade(
    glitter,
    pos,
    metal,
    pivot,
    noise,
    corner,
    clock,
    spread,
    eye,
    camX,
    camY,
  )

  const lines = layer.mesh(
    'Crystal seams',
    assets.cracks,
    110,
    shade(crack, N.attribute('ribbon', 'vec2'), N.attribute('branch', 'vec4'), clock, crackParams),
    T.CustomBlending,
  )
  Object.assign(lines.material, {
    blendEquation: T.MaxEquation,
    blendSrc: T.OneFactor,
    blendDst: T.OneFactor,
  })
  const matrix = new T.Matrix4().makeBasis(x, y, z).scale(new V().setScalar(riftRadius)).setPosition(target)
  const all = [split, space, light, plates, diamonds, lines]
  for (const mesh of all) {
    mesh.matrixAutoUpdate = false
    mesh.matrix.copy(matrix)
    mesh.matrixWorldNeedsUpdate = true
  }
  return (m: Moment) => {
    const { stage, age } = m
    if (stage < 0 || stage >= Stage.Done) {
      for (const mesh of all) mesh.visible = false
      return
    }
    clock.value = m.clock

    const pre = stage < Stage.Reveal
    split.visible = pre
    space.visible = plates.visible = !pre
    light.visible = stage === Stage.Crack
    lines.visible = true
    rainDim.value = stage === Stage.Close ? 1 : stage === Stage.Rain ? clamp(age * 2) : 0
    seam.value = 0
    if (pre) {
      const k = stage === Stage.Crack ? clamp(age / 0.85) : 1,
        grow = k ** 0.7 * 1.02
      phase.value = clamp((grow * 1.7) / 1.58)
      spread.value = 0
      if (stage === Stage.Crack) crackParams.value.set(grow, 0.026 + 0.075 * k, 0)
      else crackParams.value.set(1.05, 4.5, 0)
    } else if (stage === Stage.Close) {
      const c = clamp(age / 1.6),
        a = clamp(c / 0.7),
        b = clamp((c - 0.7) / 0.3)
      spread.value = 1 - smooth(0, 1, a)
      opening.value.set(1.12 * (1 - b * b), 1 + 0.5 * a, b * (1 - b) * 2)
      seam.value = a * a * (1 - b) * 0.8
      crackParams.value.set(1.05, (0.4 + 0.9 * a * a) * (1 - b), 0)
    } else {
      const o = stage === Stage.Rain ? 1 : clamp(age)
      spread.value = 0.12 + 0.88 * o
      opening.value.set(
        1.12,
        stage === Stage.Rain ? 1 + 0.06 * Math.sin(clock.value * 2.1) : 1.5 - 0.5 * o,
        0,
      )
      // Reveal() leaves the existing split bright until the following update.
      if (stage === Stage.Reveal && age < trace.step * 0.5) crackParams.value.set(1.05, 4.5, 0)
      else crackParams.value.set(1.05, 1.6 - 1.2 * o, 1.25)
    }
    diamonds.visible = spread.value >= 0.21
  }
}
