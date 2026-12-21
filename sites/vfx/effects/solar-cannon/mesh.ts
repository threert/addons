import * as T from 'three/webgpu'
import * as K from 'three/tsl'
import { surface } from './surface.ts'
import { silk, velvet } from './silk.ts'
import type { Host } from '../../stage/cast.ts'

function gridRandom() {
  const m = 2147483647,
    pool = new Int32Array(56)
  let a = 161803398 - 1548,
    b = 1
  pool[55] = a
  for (let i = 1; i < 55; i++) {
    const j = (21 * i) % 55
    pool[j] = b
    b = (a - b + m) % m
    a = pool[j]
  }
  for (let k = 0; k < 4; k++) {
    for (let i = 1; i <= 55; i++) pool[i] = (pool[i] - pool[1 + ((i + 30) % 55)] + m) % m
  }
  let x = 0,
    y = 21
  return () => {
    x = (x % 55) + 1
    y = (y % 55) + 1
    pool[x] = (pool[x] - pool[y] + m) % m
    return pool[x] / m
  }
}

function grid(fire: boolean, under: boolean) {
  const positions: number[] = [],
    ids: number[] = [],
    indices: number[] = []
  const random = gridRandom()
  function sheet(kind: number, count: number, nx: number, ny: number, first = 0) {
    for (let j = 0; j < count; j++) {
      const seed = random()
      for (let x = 0; x <= nx; x++)
        for (let y = 0; y <= ny; y++) {
          const k = positions.length / 3
          positions.push(x / nx, y / ny, kind)
          ids.push(first + j, seed)
          if (x > 0 && y > 0) indices.push(k - ny - 2, k - 1, k, k - ny - 2, k, k - ny - 1)
        }
    }
  }
  if (under) {
    if (!fire) {
      sheet(8, 2, 144, 6)
      sheet(0, 3, 160, 10)
    } else {
      sheet(5, 1, 172, 8)
      sheet(4, 1, 170, 4)
    }
    sheet(1, 1, 1, 1)
  } else if (!fire) {
    sheet(8, 2, 208, 10)
    sheet(0, 3, 160, 10)
    sheet(1, 1, 1, 1)
    sheet(7, 1, 1, 1)
    sheet(3, 177, 18, 1)
    sheet(2, 177, 1, 1)
    sheet(9, 32, 28, 1)
    sheet(10, 9, 48, 4)
    sheet(3, 78, 18, 1, 177)
    sheet(2, 78, 1, 1, 177)
  } else {
    sheet(5, 1, 320, 28)
    sheet(4, 9, 192, 3)
    sheet(11, 23, 16, 2)
    sheet(1, 1, 1, 1)
    sheet(6, 428, 1, 1)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('solarId', new T.Float32BufferAttribute(ids, 2))
  g.setIndex(indices)
  return g
}

async function atlas(file: string, width: number) {
  const r = await fetch('fx/qi/' + file + '.bin')
  if (!r.ok) throw new Error('Missing SolarWeave atlas ' + file)
  const bytes = new Uint8Array(await r.arrayBuffer())
  if (bytes.length !== width * 512 * 4) throw new Error('Bad SolarWeave atlas ' + file)
  return bytes
}
function texture(bytes: Uint8Array<ArrayBuffer>, width: number) {
  const tex = new T.DataTexture(bytes, width, 512, T.RGBAFormat, T.UnsignedByteType)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.generateMipmaps = true
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

export function layer(name: string) {
  const m = new T.NodeMaterial()
  m.name = name
  m.transparent = true
  m.depthWrite = false
  m.side = T.DoubleSide
  m.forceSinglePass = true
  m.fog = false
  m.blending = T.CustomBlending
  m.blendSrc = T.OneFactor
  m.blendDst = T.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = T.ZeroFactor
  m.blendDstAlpha = T.OneFactor
  return m
}

export async function solarMesh(h: Host) {
  const [a, b] = await Promise.all([atlas('SolarFold', 512), atlas('SolarSilk', 2048)])
  const folds = texture(a, 512),
    weave = texture(b, 2048)
  const A = K.texture(folds),
    B = K.texture(weave)
  const clock = K.uniform(new T.Vector4()),
    span = K.uniform(new T.Vector4())
  const basis = K.uniform(new T.Matrix3()),
    origin = K.uniform(new T.Vector3())
  // Use identical dimensions for the woven surface and its darker underlay.
  const intake = K.uniform(
    new T.Vector3(h.params.chargeSize ?? 1, h.params.intakeReach ?? 1, h.params.ribbonWidth ?? 1),
  )
  const dischargeShape = K.uniform(
    new T.Vector4(
      h.params.beamWidth ?? 1,
      h.params.coilSpread ?? 1,
      h.params.coilTwist ?? 1,
      h.params.blastRadius ?? 1,
    ),
  )
  const visibility = K.cameraPosition.y
    .lessThan(-0.01)
    .and(K.cameraPosition.y.lessThan(origin.y.sub(1)))
    .select(0.22, 1)
  const color = K.viewportTexture()
  color.value.magFilter = color.value.minFilter = T.LinearFilter
  const attached = new Set<T.Texture>()
  // WebGPU cannot copy multisampled depth to an unmultisampled depth texture.
  const depth = h.renderer.samples > 1 ? null : K.viewportDepthTexture()
  const eyeDepth = depth ? K.perspectiveDepthToViewZ(depth, K.cameraNear, K.cameraFar).negate() : K.float(1e5)
  const vertex = K.wgslFn<T.Node[]>(surface)

  function material(under: boolean) {
    const m = layer(under ? 'Qigong | copper penumbra' : 'Qigong | solar silk')
    const id = K.attribute('solarId', 'vec2')
    const param = K.attribute('position', 'vec3')
    const result = (
      vertex(
        param,
        id,
        clock,
        span,
        origin,
        basis,
        K.cameraWorldMatrix,
        K.float(under ? 1 : 0),
        intake,
        dischargeShape,
      ) as T.Node<'mat4'>
    ).toVar()
    const world = result.mul(K.vec4(1, 0, 0, 0))
    const coords = K.varying(result.mul(K.vec4(0, 1, 0, 0)))
    const aux = K.varying(result.mul(K.vec4(0, 0, 1, 0)))
    const tag = K.varying(result.mul(K.vec4(0, 0, 0, 1)).xy).setInterpolation('flat')
    m.vertexNode = K.cameraProjectionMatrix.mul(K.cameraViewMatrix.mul(world))
    const params = [tag, coords, aux, clock, span, K.cameraNear, visibility, A, K.sampler(A)]
    m.fragmentNode = under
      ? K.wgslFn<T.Node[]>(velvet)(...params)
      : K.wgslFn<T.Node[]>(silk)(...params, B, K.sampler(B), color, K.sampler(color), K.screenUV, eyeDepth)
    return m
  }
  const copper = material(true),
    main = material(false)
  function make(fire: boolean, under: boolean) {
    const mesh = new T.Mesh(grid(fire, under), under ? copper : main)
    mesh.name = under
      ? fire
        ? 'Solar | backlight out'
        : 'Solar | backlight in'
      : fire
        ? 'Solar | pressure front'
        : 'Solar | inflow'
    mesh.frustumCulled = false
    mesh.renderOrder = under ? 3050 : 3052
    mesh.visible = false
    // The forward and mirror cameras each get a distinct texture copy.
    if (!under)
      mesh.onAfterRender = () => {
        attached.add(color.value)
        if (depth) attached.add(depth.value)
      }
    h.root.add(mesh)
    return mesh
  }
  const charge = [make(false, true), make(false, false)]
  const discharge = [make(true, true), make(true, false)]
  return {
    clock: clock.value,
    span: span.value,
    basis: basis.value,
    origin: origin.value,
    eyeDepth,
    show(active: boolean, fire: boolean) {
      for (const m of charge) m.visible = active && !fire
      for (const m of discharge) m.visible = active && fire
    },
    dispose() {
      for (const m of [...charge, ...discharge]) {
        m.removeFromParent()
        m.geometry.dispose()
      }
      copper.dispose()
      main.dispose()
      folds.dispose()
      weave.dispose()
      for (const texture of attached) texture.dispose()
      attached.clear()
    },
  }
}
