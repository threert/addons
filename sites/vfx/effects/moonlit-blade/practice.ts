import * as T from 'three/webgpu'
import {
  cameraPosition,
  cameraWorldMatrix,
  normalMap,
  normalWorld,
  positionWorld,
  texture,
  uniform,
  wgslFn,
} from 'three/tsl'
import type { Frame, Host } from '../../stage/cast.ts'
import { V3, ease, map, rotation } from './stream.ts'
import type { V } from './stream.ts'

// Direct reader for the author's little-endian Post37/Post.bytes. Chunks 1..10
// keep the bark UVs. Their second submeshes carry freshly split wood.
async function models() {
  const res = await fetch('fx/sword/Post.bin')
  if (!res.ok) throw Error('Failed to load Post37')
  const data = new DataView(await res.arrayBuffer())
  let offset = 0
  const i32 = () => {
    offset += 4
    return data.getInt32(offset - 4, true)
  }
  const f32 = () => {
    offset += 4
    return data.getFloat32(offset - 4, true)
  }
  const u16 = () => {
    offset += 2
    return data.getUint16(offset - 2, true)
  }
  const count = i32()
  return Array.from({ length: count }, () => {
    const n = i32(),
      bark = i32(),
      fresh = i32()
    const p = new Float32Array(3 * n),
      normals = new Float32Array(3 * n),
      uv = new Float32Array(2 * n)
    const indices = new Uint16Array(bark + fresh)
    for (let i = 0; i < n; i++) {
      p[i * 3] = f32()
      p[i * 3 + 1] = f32()
      p[i * 3 + 2] = -f32()
      normals[i * 3] = f32()
      normals[i * 3 + 1] = f32()
      normals[i * 3 + 2] = -f32()
      uv[i * 2] = f32()
      uv[i * 2 + 1] = f32()
    }
    for (let i = 0; i < indices.length; i += 3) {
      indices[i] = u16()
      indices[i + 2] = u16()
      indices[i + 1] = u16()
    }
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.BufferAttribute(p, 3))
    geo.setAttribute('normal', new T.BufferAttribute(normals, 3))
    geo.setAttribute('uv', new T.BufferAttribute(uv, 2))
    geo.setIndex(new T.BufferAttribute(indices, 1))
    geo.addGroup(0, bark, 0)
    if (fresh) geo.addGroup(bark, fresh, 1)
    geo.computeBoundingBox()
    geo.computeTangents()
    return { geo, center: geo.boundingBox!.getCenter(new V3()), fresh }
  })
}

const lit = wgslFn(/* wgsl */ `
fn swordWood(n:vec3f,pos:vec3f,eye:vec3f,bark:vec3f,finish:vec4f,tint:vec3f)->vec4f{
  let base=bark*tint*tint;
  let sun=vec3f(1.88,2.38,2.80);
  let light=vec3f(.089136,.235573,-.96776);
  let view=normalize(eye-pos);
  let sky=vec3f(.235,.273,.365)*(.96+.32*n.y);
  let key=saturate(dot(light,n));
  let edge=pow(1.-saturate(dot(view,n)),4.);
  let r=1.-finish.a;
  let shine=pow(saturate(dot(n,normalize(view+light))),mix(130.,8.,r*r));
  let spec=mix(vec3f(.04),base,finish.r)*shine*key*(1.5-.93*r);
  let reflected=sky*(.41*edge+.029)*(.84+.32*finish.a);
  return vec4f(base*(sky+1.23*sun*key)+spec*sun+reflected*tint+vec3f(.008,.008,.016)*tint*tint*tint,1.);
}
`)

interface Splinter {
  mesh: number
  pos: V
  size: V
  velocity: V
  spin: V
  rot: T.Quaternion
  age: number
  life: number
  bottom: number
}

// Integrate once at the captured physics cadence. No mutable simulation runs
// during seek. Re-evaluate only the close-lens fade as the camera moves.
function debris(h: Host) {
  const pool: Splinter[] = []
  const frames = new Map<V, { mesh: number; position: V; rotation: T.Quaternion; scale: V }[]>()
  const spin = new T.Quaternion(),
    basis = new T.Matrix4()
  for (const { marks: m } of h.samples) {
    const dt = m.clock.x
    if (m.form.x === 0) {
      pool.length = 0
      continue
    }
    const state = []
    for (let i = pool.length - 1; i >= 0; i--) {
      const c = pool[i]
      c.age += dt
      if (c.age >= c.life) {
        pool.splice(i, 1)
        continue
      }
      c.velocity.y -= 16 * dt
      c.pos.addScaledVector(c.velocity, dt)
      c.rot.premultiply(rotation(spin, c.spin.x * dt, c.spin.y * dt, c.spin.z * dt))
      const fade = ease((1 - c.age / c.life) * 2.9)
      if (c.bottom > 0) {
        const floor = c.bottom * fade
        if (c.pos.y < floor) {
          c.pos.y = floor
          c.velocity.multiplyScalar(0.54)
          c.velocity.y *= -0.5
          c.spin.multiplyScalar(0.6)
        }
      }
      state.push({
        mesh: c.mesh,
        position: c.pos.clone(),
        rotation: c.rot.clone(),
        scale: c.size.clone().multiplyScalar(fade),
      })
    }
    if (state.length) frames.set(m.clock, state)
    for (let i = 0; m['chip' + i]; i++) {
      const k = 'chip' + i,
        info = m[k + 'K']
      const z = m[k + 'F'].clone().negate(),
        y = m[k + 'U'],
        x = new V3().crossVectors(y, z)
      pool.push({
        mesh: info.x,
        life: info.y,
        bottom: info.z,
        pos: m[k].clone(),
        size: m[k + 'S'],
        spin: m[k + 'W'].clone(),
        velocity: m[k + 'V'].clone(),
        age: 0,
        rot: new T.Quaternion().setFromRotationMatrix(basis.makeBasis(x, y, z)),
      })
    }
  }
  return frames
}

export async function practice(h: Host) {
  const [parts, bark, grain, finish] = await Promise.all([
    models(),
    map('Bark.jpg'),
    map('Grain.png', false),
    map('Finish.png', false),
  ])
  const states = debris(h)
  function wood(fresh = false) {
    const tint = uniform(new V3(1, 1, 1))
    const material = new T.MeshBasicNodeMaterial()
    material.name = fresh ? 'Sword | End grain' : 'Sword | Practice post'
    material.fog = false
    material.toneMapped = false
    const n = fresh ? normalWorld : normalMap(texture(grain)).transformDirection(cameraWorldMatrix)
    const albedo = fresh ? uniform(new V3(0.89, 0.61, 0.35)) : texture(bark).rgb
    const mr = fresh ? uniform(new T.Vector4(0, 0, 0, 0.19)) : texture(finish)
    material.fragmentNode = lit(n, positionWorld, cameraPosition, albedo, mr, tint)
    return { material, tint }
  }
  const shell = wood(),
    split = wood(true)
  const posts = Array.from({ length: 3 }, () => {
    const { material, tint } = wood()
    const mesh = new T.Mesh(parts[0].geo, material)
    mesh.name = material.name
    mesh.matrixAutoUpdate = false
    h.root.add(mesh)
    return { mesh, tint }
  })
  const shards = parts.slice(1).map((part, index) => {
    const fine = index + 2 === parts.length
    const mat = fine ? split.material : part.fresh ? [shell.material, split.material] : shell.material
    const mesh = new T.InstancedMesh(part.geo, mat, fine ? 112 : 3)
    mesh.frustumCulled = false
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.name = 'Sword | Splinter ' + (index + 1)
    h.root.add(mesh)
    return mesh
  })
  const z = new V3(),
    scale = new V3(),
    origin = new V3(),
    view = new V3(),
    basis = new T.Matrix4()
  function draw(f: Frame) {
    const m = f.marks
    for (let i = 0; i < 3; i++) {
      const { mesh, tint } = posts[i]
      const k = 'post' + i
      mesh.visible = !!m[k]
      if (!m[k]) continue
      mesh.matrix
        .makeBasis(m[k + 'R'], m[k + 'U'], z.copy(m[k + 'F']).negate())
        .scale(m[k + 'S'])
        .setPosition(m[k])
      mesh.matrixWorldNeedsUpdate = true
      tint.value.copy(m[k + 'K'])
      if (tint.value.x === 0) tint.value.setScalar(1)
      if (m.shade.y) tint.value.multiplyScalar(0.61)
    }
    for (const mesh of shards) mesh.count = 0
    view.set(0, 0, -1).applyQuaternion(f.camera.quaternion)
    const debris = states.get(m.clock)
    if (debris)
      for (const s of debris) {
        scale.copy(s.scale)
        if (m.form.x === 5) {
          const fade = ease((view.dot(s.position) - view.dot(f.camera.position) - 0.8) / 1.05)
          if (fade < 0.01) continue
          scale.multiplyScalar(fade)
        }
        const mesh = shards[s.mesh - 1]
        origin.copy(parts[s.mesh].center).multiply(scale).applyQuaternion(s.rotation).negate().add(s.position)
        mesh.setMatrixAt(mesh.count++, basis.compose(origin, s.rotation, scale))
      }
    for (const mesh of shards) {
      mesh.visible = mesh.count > 0
      if (mesh.visible) mesh.instanceMatrix.needsUpdate = true
    }
  }
  function dispose() {
    for (const { mesh } of posts) {
      mesh.removeFromParent()
      mesh.material.dispose()
    }
    for (const mesh of shards) {
      mesh.removeFromParent()
      mesh.dispose()
    }
    for (const p of parts) p.geo.dispose()
    states.clear()
    shell.material.dispose()
    split.material.dispose()
    bark.dispose()
    grain.dispose()
    finish.dispose()
  }
  return { draw, dispose }
}
