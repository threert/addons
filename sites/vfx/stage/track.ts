import * as T from 'three/webgpu'
import type { Sample } from './contract.ts'
export type Row = {
  t: number
  real: number
  forward: number[]
  hero: number[]
  aim: number[]
  image: number
  marks: Record<string, number[]>
}
export type Meta = {
  id: string
  release: number
  duration: number
  bones: string[]
  count: number
  refs: [number, number][]
  span: number
}
export const fetchFile = async (path: string) => {
  const res = await fetch(path)
  if (!res.ok) throw Error(path + ' ' + res.status)
  return res
}
export async function gunzip(path: string) {
  const body = await (await fetchFile(path)).arrayBuffer()
  if (new Uint8Array(body)[0] !== 31) return body
  return await new Response(
    new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer()
}
const from = (p: number[]) => new T.Vector3().fromArray(p)
export const loadTrack = async (id: string) => {
  const path = 'motion/' + id
  const [meta, buf, markBuf] = await Promise.all([
    fetchFile(path + '.json').then(r => r.json() as Promise<Meta>),
    gunzip(path + '.bin.gz'),
    gunzip(path + '.marks.gz'),
  ])
  const frames = new Float32Array(buf)
  const rows = JSON.parse(new TextDecoder().decode(markBuf)) as Row[]
  const { span, count } = meta
  const samples: Sample[] = rows.map(({ t, hero, forward, aim, marks }, i) => ({
    t,
    hero: from(hero),
    forward: from(forward),
    aim: from(aim),
    bones: Object.fromEntries(
      meta.bones.map((name, j) => [name, new T.Vector3().fromArray(frames, i * span + 12 + j * 10)]),
    ),
    marks: Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, from(v)])),
  }))
  function index(t: number) {
    let a = 0,
      b = count - 1
    if (t >= samples[b].t) return b
    while (b - a > 1) {
      const m = (a + b) >>> 1
      if (samples[m].t <= t) a = m
      else b = m
    }
    return Math.abs(samples[b].t - t) < Math.abs(samples[a].t - t) ? b : a
  }
  const p = new T.Vector3(),
    q = new T.Quaternion()
  function sample(t: number, cam: T.PerspectiveCamera, bones: T.Bone[]) {
    const nearest = index(t)
    const lo = Math.max(0, samples[nearest].t <= t ? nearest : nearest - 1)
    const a = lo * span,
      b = Math.min(count - 1, lo + 1) * span
    const u = T.MathUtils.clamp((t - frames[a]) / Math.max(0.000001, frames[b] - frames[a]), 0, 1)
    cam.fov = frames[a + 1] * (1 - u) + frames[b + 1] * u
    for (let i = -1; i < bones.length; i++) {
      const node = i < 0 ? cam : bones[i],
        j = 2 + (i + 1) * 10
      node.position.fromArray(frames, a + j).lerp(p.fromArray(frames, b + j), u)
      node.quaternion.fromArray(frames, a + j + 3).slerp(q.fromArray(frames, b + j + 3), u)
      node.scale.fromArray(frames, a + j + 7).lerp(p.fromArray(frames, b + j + 7), u)
    }
    return samples[nearest]
  }
  return { meta, index, samples, at: (t: number) => samples[index(t)], sample, rows }
}
export type Track = Awaited<ReturnType<typeof loadTrack>>
