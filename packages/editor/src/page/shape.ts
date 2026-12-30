// A thing that the game builds in code, as a GLB file, so that a modelling program can work on it.
import type { InstancedMesh, Mesh, Object3D } from 'three/webgpu'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { BufferAttribute } from 'three/src/core/BufferAttribute.js'
import { BufferGeometry } from 'three/src/core/BufferGeometry.js'
import { Color } from 'three/src/math/Color.js'
import { Group } from 'three/src/objects/Group.js'
import { Mesh as One } from 'three/src/objects/Mesh.js'
import { isBare, partOf } from './pick.ts'

/** A thing is taken with the groups around it, up to so many meshes. */
const PARTS = 64
/** Larger things than this, in corners, would hold the game up. */
const MOST = 400_000

const isMesh = (o: Object3D): o is Mesh =>
  !!(o as Mesh).isMesh && !!(o as Mesh).geometry?.attributes?.position?.count && !isBare(o)
const isMany = (o: Object3D) =>
  !!((o as InstancedMesh).isInstancedMesh || (o as { isBatchedMesh?: boolean }).isBatchedMesh)

function whole(o: Object3D): Object3D {
  const parts = (root: Object3D) => {
    let n = 0
    root.traverse(c => void (isMesh(c) && n++))
    return n
  }
  let root = o
  while (root.parent && !(root.parent as { isScene?: boolean }).isScene && parts(root.parent) <= PARTS)
    root = root.parent
  return root
}

/** The corners from `first` to `last` of a shape that may hold many, and the triangles between them. */
function alone(
  all: Mesh['geometry'],
  { first, last, from, count }: ReturnType<typeof partOf>,
): BufferGeometry {
  const out = new BufferGeometry()
  const size = last - first
  for (const [name, a] of Object.entries(all.attributes)) {
    if (a.count < last) continue
    const Kind = a.array.constructor as Float32ArrayConstructor
    const part = new BufferAttribute(new Kind(size * a.itemSize), a.itemSize, a.normalized)
    for (let i = 0; i < size; i++)
      for (let k = 0; k < a.itemSize; k++) part.setComponent(i, k, a.getComponent(first + i, k))
    out.setAttribute(name, part)
  }
  const { index } = all
  if (index) out.setIndex(Array.from({ length: count }, (_, i) => index.getX(from + i) - first))
  return out
}

/** In base64, or nothing if there is no shape or too much of it. One instance of many is taken alone. */
export async function modelOf(clicked: Object3D, instance?: number): Promise<string | undefined> {
  let model: Object3D
  if (isMany(clicked)) {
    if (instance === undefined || isBare(clicked)) return
    const many = clicked as InstancedMesh & { _colorsTexture?: unknown }
    const part = partOf(clicked, instance)
    const [own] = [many.material].flat()
    const material = own!.clone() as typeof own & { color?: Color }
    if (material.color && (many.instanceColor || many._colorsTexture)) {
      const color = new Color()
      many.getColorAt(instance, color as never)
      material.color.multiply(color)
    }
    model = new One(alone(many.geometry, part) as never, material as never) as never
    model.name = `${clicked.name || clicked.type} ${instance}`
    model.applyMatrix4(part.matrix as never)
  } else {
    // As it stands in the world: what it hangs on may turn it or make it larger. It stays where it is in the game's tree.
    const root = whole(clicked)
    model = new Group() as never
    model.children.push(root)
    if (root.parent) model.applyMatrix4(root.parent.matrixWorld)
  }
  let corners = 0
  model.traverse(o => void (isMesh(o) && !isMany(o) && (corners += o.geometry.attributes.position!.count)))
  if (!corners || corners > MOST) return
  const file = (await new GLTFExporter().parseAsync(model, { binary: true })) as ArrayBuffer
  const bytes = new Uint8Array(file)
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
