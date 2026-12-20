import { mix } from '../../src/model.ts'
import type { BurstSample, Vec3, Value, MaterialVec4 } from '../../src/types.ts'
import { createFields, type DataContext, type FieldSet, type FieldSource } from '../../src/data/index.ts'
import { planPool, type PoolPlan } from '../../src/webgpu/pool/plan.ts'
import type { GpuParticleBurst, GpuParticlePoolOptions } from '../../src/webgpu/pool/index.ts'

interface Row {
  batch: number
  index: number
  born: number
  age: number
  life: number
  position: Vec3
  velocity: Vec3
  tint: Vec3
  gain: number
  size: number
  values: Record<string, Value>
}
const zero: Vec3 = [0, 0, 0]
const add = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
const scale = (x: Vec3, k: number) => add(zero, x, k)
const round = (a: Vec3): Vec3 => [Math.fround(a[0]), Math.fround(a[1]), Math.fround(a[2])]
const f = Math.fround

/** Independent JS integration. Uses checked CPU readers and field
 * sampler, never the shader, GPU prefix scan or packed command ranges. */
export class Reference {
  readonly plan: PoolPlan
  fields: FieldSet
  tick = 0
  rows: Row[] = []
  constructor(options: GpuParticlePoolOptions) {
    this.plan = planPool(options)
    this.fields = createFields(this.plan.fieldTypes, this.plan.fields)
    if (this.plan.contact) throw Error('Contact uses independent analytic probes')
  }
  replace(fields: readonly FieldSource[]) {
    this.fields = createFields(this.plan.fieldTypes, fields)
  }
  private context(r: Row, delta: number): DataContext {
    const time = this.tick / this.plan.hz
    return {
      burst: { tint: r.tint, gain: r.gain, start: r.born / this.plan.hz, index: r.batch } as BurstSample,
      index: r.index,
      time,
      delta,
      position: r.position,
      fields: this.fields.at(time),
      pose: { life: r.life, age: r.age, velocity: r.velocity, position: r.position },
      attributes: r.values,
      channels: {},
      tables: {},
    }
  }
  emit(batch: number, b: GpuParticleBurst, skip: number[] = []) {
    const [lo, hi] = typeof b.lifetime === 'number' ? [b.lifetime, b.lifetime] : b.lifetime
    const spread = f(b.spread ?? 0)
    for (let i = 0; i < b.count && this.rows.length < this.plan.capacity; i++) {
      if (skip.includes(i)) continue
      const seed = mix(b.seed ?? batch, i)
      const random = (stream: number) => (mix(seed, stream) >>> 8) / 16777216
      const extra: Vec3 = [2 * random(1) - 1, 2 * random(2) - 1, 2 * random(3) - 1]
      const row: Row = {
        batch,
        index: i,
        born: this.tick,
        age: 0,
        life: f(f(lo) + (f(hi) - f(lo)) * random(0)),
        position: round(b.position),
        velocity: round(add(round(b.velocity), extra, spread)),
        tint: round(b.tint ?? [1, 1, 1]),
        gain: f(b.gain ?? 1),
        size: f(b.size ?? 1),
        values: {},
      }
      const context = this.context(row, 0)
      for (const a of this.plan.emitter.init) row.values[a.name] = a.read(context)
      this.rows.push(row)
    }
  }
  kill(batch: number, index?: number) {
    this.rows = this.rows.filter(r => r.batch !== batch || (index !== undefined && r.index !== index))
  }

  advance(n: number, bindings: Readonly<Record<string, Vec3>>) {
    const { hz, ops, emitter } = this.plan,
      dt = 1 / hz
    for (let k = 0; k < n; k++) {
      const sources = this.fields.at(this.tick / hz)
      this.tick++
      this.rows = this.rows.filter(r => this.tick - r.born < f(r.life * hz))
      for (const r of this.rows) {
        let v = r.velocity
        const x = r.position
        for (const op of ops) {
          switch (op.kind) {
            case 'gravity':
            case 'force':
              v = add(v, op.value, dt)
              break
            case 'drag':
              v = scale(v, Math.exp(-dt * op.rate))
              break
            case 'field':
              v = add(v, sources.sample(op.field, x) as Vec3, dt * (op.scale ?? 1))
              break
            case 'attract': {
              const target = 'binding' in op.target ? bindings[op.target.binding] : op.target
              const delta = add(target, x, -1),
                distance = Math.hypot(...delta)
              const weight = op.radius === undefined ? 1 : Math.max(0, 1 - distance / op.radius)
              if (distance > 1e-6) v = add(v, delta, (dt * weight * op.strength) / distance)
              break
            }
          }
        }
        r.velocity = round(v)
        r.position = round(add(x, r.velocity, dt))
        r.age = (this.tick - r.born) / hz
        const context = this.context(r, dt)
        const next = { ...r.values }
        for (const a of emitter.update) next[a.name] = a.read(context)
        r.values = next
      }
    }
  }

  bytes() {
    const { layout, emitter, materialReads } = this.plan
    const f = new Float32Array((this.rows.length * layout.stride) / 4)
    const u = new Uint32Array(f.buffer)
    for (const [i, row] of this.rows.entries()) {
      const at = (i * layout.stride) / 4,
        c = this.context(row, 0)
      const { outputs: o } = emitter
      const offset = (o.offset?.(c) ?? zero) as Vec3
      const tint = (o.tint?.(c) ?? [1, 1, 1]) as Vec3
      f.set(
        [...row.position, row.age, ...row.velocity, row.life, ...row.tint, row.gain, 0, 0, 0, row.size],
        at,
      )
      u.set([row.batch, row.index, row.born, 0], at + 16)
      f.set(
        [
          ...offset,
          row.size * ((o.size?.(c) ?? 1) as number),
          ...tint.map((x, j) => x * row.tint[j]),
          row.gain * ((o.gain?.(c) ?? 1) as number),
        ],
        at + 20,
      )
      function column(which: 'attributes' | 'inputs', key: string, value: Value | MaterialVec4) {
        const { offset, type } = layout[which][key],
          slot = at + offset / 4
        if (typeof value !== 'number') f.set(value, slot)
        else if (type === 'uint') u[slot] = value
        else f[slot] = value
      }
      for (const a of emitter.init) column('attributes', a.name, row.values[a.name])
      for (const m of materialReads) column('inputs', m.key, m.evaluate(c))
    }
    return f
  }
}
