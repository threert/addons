import { universalProgram } from './materials/universal.ts'
import * as T from 'three/webgpu'
import type { MaterialProgram } from './program.ts'
import { check, child, fail } from '../error.ts'
import { freeze, id, record } from '../source.ts'
import type { Resources } from '../model.ts'
import { pngName, validateLook, type Look } from './materials/index.ts'

/** Interleaved little-endian P3 N3 UV2 floats followed by triangle indices (uint16). */
export type PackedMesh =
  { vertices: string; indices: string } | { file: string; vertexCount: number; indexCount: number }
export interface Library {
  materials: Record<string, Look>
  textures: Record<string, { repeat: boolean }>
  meshes: Record<string, PackedMesh>
}
export interface StaticResources {
  readonly programs: ReadonlyMap<string, MaterialProgram>
  readonly resources: Resources
  readonly materials: ReadonlyMap<string, Look>
  readonly meshes: ReadonlyMap<string, T.BufferGeometry>
  readonly textures: ReadonlyMap<string, T.Texture>
  readonly quad: T.PlaneGeometry
  readonly disposed: boolean
  dispose(): void
}

interface Buffers {
  data: Float32Array
  indices: Uint16Array
}
type MeshFile = { url: string; vertexCount: number; indexCount: number; path: string }
interface Plan {
  materials: Map<string, Look>
  textures: Map<string, { url: string; repeat: boolean; path: string }>
  meshes: Map<string, Buffers | MeshFile>
}

/** Internal projection supplied by the linked variant profile. The catalog
 * records names only, without retaining any skipped program descriptors. */
export interface ResourceSelection {
  readonly materials: ReadonlySet<string>
  readonly meshes: ReadonlySet<string>
  readonly textures: ReadonlySet<string>
  readonly catalog: Set<string>
}

function bytes(encoded: unknown, path: string): ArrayBuffer {
  check(
    typeof encoded === 'string' && encoded.length > 0 && encoded.length % 4 === 0,
    path,
    'expected base64 data',
  )
  try {
    return Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer
  } catch {
    fail(path, 'invalid base64 data')
  }
}

function buffers(data: Float32Array, indices: Uint16Array, path: string): Buffers {
  check(
    data.length > 0 && data.length % 8 === 0 && data.length / 8 <= 65536 && data.every(Number.isFinite),
    child(path, 'vertices'),
    'invalid position, normal or UV stream',
  )
  for (let i = 0; i < data.length; i += 8) {
    const squared = Math.fround(data[i + 3] ** 2 + data[i + 4] ** 2 + data[i + 5] ** 2)
    check(
      squared > 0 && Number.isFinite(squared),
      child(path, 'vertices'),
      'invalid normal at vertex ' + i / 8,
    )
  }
  check(
    indices.length > 0 && indices.length % 3 === 0 && indices.every(n => n < data.length / 8),
    child(path, 'indices'),
    'expected indexed triangles within the vertex stream',
  )
  return { data, indices }
}

function sibling(source: string, file: string): string {
  // Synthetic responses from an offline host may not have an absolute response URL.
  if (/^[A-Za-z][\w+.-]*:/.test(source)) return new URL(file, source).href
  const path = source.split(/[?#]/, 1)[0]
  return path.slice(0, path.lastIndexOf('/') + 1) + file
}

function meshPlan(input: unknown, source: string, path: string): Buffers | MeshFile {
  record(input, path)
  if ('file' in input) {
    record(input, path, ['file', 'vertexCount', 'indexCount'])
    const { file, vertexCount, indexCount } = input
    check(
      typeof file === 'string' && /^[\w-]+\.bin$/.test(file),
      child(path, 'file'),
      'expected a .bin basename',
    )
    check(
      typeof vertexCount === 'number' &&
        Number.isInteger(vertexCount) &&
        vertexCount > 0 &&
        vertexCount <= 65536,
      child(path, 'vertexCount'),
      'expected 1 to 65536 vertices',
    )
    check(
      typeof indexCount === 'number' &&
        Number.isSafeInteger(indexCount) &&
        indexCount > 0 &&
        indexCount % 3 === 0,
      child(path, 'indexCount'),
      'expected a positive multiple of three',
    )
    return { url: sibling(source, file), vertexCount, indexCount, path }
  }
  record(input, path, ['vertices', 'indices'])
  const vertices = bytes(input.vertices, child(path, 'vertices'))
  const indices = bytes(input.indices, child(path, 'indices'))
  check(vertices.byteLength % 32 === 0, child(path, 'vertices'), 'expected P3 N3 UV2 float vertices')
  check(indices.byteLength % 2 === 0, child(path, 'indices'), 'expected 16-bit indices')
  return buffers(new Float32Array(vertices), new Uint16Array(indices), path)
}

function planLibraries(
  sources: { source: string; document: unknown }[],
  selection?: ResourceSelection,
): Plan {
  const plan: Plan = { materials: new Map(), textures: new Map(), meshes: new Map() }
  const paths = new Map<string, string>()
  const seen = { materials: new Set<string>(), textures: new Set<string>(), meshes: new Set<string>() }
  for (const [index, { source, document }] of sources.entries()) {
    const base = sources.length === 1 ? '' : '/sources/' + index
    // stats is optional provenance in the shared art library and has no runtime meaning.
    record(document, base, ['materials', 'textures', 'meshes', 'stats'])
    for (const kind of ['materials', 'textures', 'meshes'] as const) {
      const items = document[kind],
        root = child(base, kind)
      record(items, root)
      for (const [key, value] of Object.entries(items)) {
        const path = child(root, key)
        check(!seen[kind].has(key), path, 'duplicate resource ' + key)
        seen[kind].add(key)
        if (kind === 'textures') {
          pngName(key, path)
          record(value, path, ['repeat'])
          check(typeof value.repeat === 'boolean', child(path, 'repeat'), 'expected a boolean')
          plan.textures.set(key, { url: sibling(source, key), repeat: value.repeat, path })
        } else {
          id(key, path)
          check(!Object.hasOwn(Object.prototype, key), path, 'reserved resource identifier')
          if (kind === 'materials') selection?.catalog.add(key)
          if (selection && !selection[kind].has(key)) continue
          if (kind === 'meshes') plan.meshes.set(key, meshPlan(value, source, path))
          else {
            validateLook(value, path)
            check(key === value.id, child(path, 'id'), 'material id must match ' + key)
            plan.materials.set(key, freeze(value))
            paths.set(key, path)
          }
        }
      }
    }
  }
  // Resolve only after all libraries have been checked. Shared textures can appear later.
  const linked = selection && new Set(selection.textures)
  for (const [key, look] of plan.materials)
    for (const [slot, name] of Object.entries(look.textures)) {
      check(plan.textures.has(name), child(paths.get(key)! + '/textures', slot), 'undeclared texture ' + name)
      linked?.add(name)
    }
  if (linked) for (const key of plan.textures.keys()) if (!linked.has(key)) plan.textures.delete(key)
  return plan
}

async function response(url: string, path: string, signal: AbortSignal) {
  let res: Response
  try {
    res = await fetch(url, { signal })
  } catch {
    signal.throwIfAborted()
    fail(path, 'failed to fetch ' + url)
  }
  check(res.ok, path, 'failed to load ' + url + ' (' + res.status + ')')
  return res
}

async function readMesh(m: MeshFile, signal: AbortSignal): Promise<Buffers> {
  const raw = await (await response(m.url, m.path, signal)).arrayBuffer()
  const offset = m.vertexCount * 32
  check(raw.byteLength === offset + m.indexCount * 2, m.path, 'unexpected mesh byte count for ' + m.url)
  return buffers(new Float32Array(raw, 0, m.vertexCount * 8), new Uint16Array(raw, offset), m.path)
}

async function readTexture(url: string, path: string, signal: AbortSignal): Promise<ImageBitmap> {
  const file = await (await response(url, path, signal)).blob()
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  check(
    [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => header[i] === n),
    path,
    'invalid PNG ' + url,
  )
  signal.throwIfAborted()
  try {
    return await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  } catch {
    signal.throwIfAborted()
    fail(path, 'could not decode ' + url)
  }
}

function geometry(mesh: T.BufferGeometry, { data, indices }: Buffers) {
  // Flip the source handedness once, preserving clockwise/anticlockwise visibility.
  for (let i = 0; i < data.length; i += 8) {
    data[i + 2] *= -1
    data[i + 5] *= -1
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]
    indices[i] = indices[i + 2]
    indices[i + 2] = a
  }
  const buffer = new T.InterleavedBuffer(data, 8)
  mesh.setAttribute('position', new T.InterleavedBufferAttribute(buffer, 3, 0))
  mesh.setAttribute('normal', new T.InterleavedBufferAttribute(buffer, 3, 3))
  mesh.setAttribute('uv', new T.InterleavedBufferAttribute(buffer, 2, 6))
  mesh.setIndex(new T.BufferAttribute(indices, 1))
}

/** Each successful load owns its quad, meshes, textures and decoded images.
 *  The caller releases them once all renderers borrowing them have stopped.
 *  Files are relative to the library declaring them. No cache spans calls. */
export function loadResources(
  sources: string | readonly string[] = 'data/library.json',
  signal?: AbortSignal,
): Promise<StaticResources> {
  return loadResourceSubset(sources, signal)
}

export async function loadResourceSubset(
  sources: string | readonly string[],
  signal?: AbortSignal,
  selection?: ResourceSelection,
): Promise<StaticResources> {
  signal?.throwIfAborted()
  const list = typeof sources === 'string' ? [sources] : sources
  check(
    Array.isArray(list) && list.length > 0 && [...list].every(url => typeof url === 'string' && url.trim()),
    '/sources',
    'expected one or more library URLs',
  )
  const cancel = new AbortController()
  const pending = cancel.signal
  const programs = new Map<string, MaterialProgram>()
  const textures = new Map<string, T.Texture>()
  const meshes = new Map<string, T.BufferGeometry>()
  const cleanup: (() => void)[] = []
  let disposed = false
  function own<T extends { dispose(): void }>(resource: T): T {
    cleanup.push(() => resource.dispose())
    return resource
  }
  function dispose() {
    if (disposed) return
    disposed = true
    const errors: unknown[] = []
    // Keep disposing after a throwing listener. Reverse order closes bitmaps last.
    for (const release of cleanup.reverse()) {
      try {
        release()
      } catch (error) {
        errors.push(error)
      }
    }
    cleanup.length = 0
    programs.clear()
    textures.clear()
    meshes.clear()
    if (errors.length) throw new AggregateError(errors, 'Resource disposal failed')
  }

  async function load(): Promise<StaticResources> {
    const plan = planLibraries(
      await Promise.all(
        list.map(async (url, i) => {
          const path = '/sources/' + i
          const res = await response(url, path, pending)
          const source = res.url || url
          let document: unknown
          try {
            document = await res.json()
          } catch {
            pending.throwIfAborted()
            fail(path, 'invalid library JSON ' + url)
          }
          return { source, document }
        }),
      ),
      selection,
    )
    pending.throwIfAborted()
    const images = new Map<string, ImageBitmap>()
    const data = new Map<string, Buffers>()
    await Promise.all([
      ...Array.from(plan.meshes, async ([name, m]) => {
        data.set(name, 'url' in m ? await readMesh(m, pending) : m)
      }),
      ...Array.from(plan.textures, async ([name, { url, path }]) => {
        const image = await readTexture(url, path, pending)
        // createImageBitmap cannot be interrupted. A late image still belongs to this load.
        if (pending.aborted) {
          image.close()
          return
        }
        cleanup.push(() => image.close())
        images.set(name, image)
      }),
    ])
    pending.throwIfAborted()

    // No Three.js objects exist until all references and binary payloads are valid.
    const quad = own(new T.PlaneGeometry(1, 1))
    for (const [name] of plan.meshes) {
      const mesh = own(new T.BufferGeometry())
      mesh.name = name
      geometry(mesh, data.get(name)!)
      meshes.set(name, mesh)
    }
    for (const [name, { repeat }] of plan.textures) {
      const texture = own(new T.Texture(images.get(name)!))
      texture.name = name
      texture.colorSpace = T.NoColorSpace
      texture.wrapS = texture.wrapT = repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping
      texture.magFilter = T.LinearFilter
      texture.minFilter = T.LinearMipmapLinearFilter
      texture.anisotropy = 8
      texture.needsUpdate = true
      textures.set(name, texture)
    }
    const materials = plan.materials
    for (const [id, look] of materials) programs.set(id, universalProgram(look, textures))
    const resources: Resources = {
      materials: new Map([...programs].map(([id, p]) => [id, p.spec])),
      meshes: new Set(meshes.keys()),
    }
    return {
      programs,
      resources,
      materials,
      meshes,
      textures,
      quad,
      get disposed() {
        return disposed
      },
      dispose,
    }
  }

  let detach: (() => void) | undefined
  try {
    if (!signal) return await load()
    const aborted = new Promise<never>((_, reject) => {
      const stop = () => {
        cancel.abort(signal.reason)
        reject(signal.reason)
      }
      signal.addEventListener('abort', stop, { once: true })
      detach = () => signal.removeEventListener('abort', stop)
    })
    return await Promise.race([load(), aborted])
  } catch (error) {
    cancel.abort(error)
    try {
      dispose()
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Resource load and cleanup failed')
    }
    throw error
  } finally {
    detach?.()
  }
}
