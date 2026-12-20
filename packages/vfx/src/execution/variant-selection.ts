import { visitVariantSites, planMaterialVariants } from '../analysis/material-plan.ts'
import { resourceLayout, variantBudgetKeys, type MaterialVariantBudget } from '../analysis/variants.ts'
import type { EffectError } from '../error.ts'
import type { EffectProgram } from '../types.ts'
import type { PoolExecutionPlan, PoolPlans } from './pool.ts'

export interface VariantChoice {
  program: EffectProgram
  key: string
  /** In preference order. Every candidate is already legal on this device. */
  ranked: readonly PoolExecutionPlan[]
}

type Limit = keyof MaterialVariantBudget | 'bytes'
type Meter = { id: number; name: Limit; limit: number; family?: string }
type Token = { id: number; meters: Meter[]; last: number; users: number }
type Charge = { meter: Meter; amount: number }
type Demand = { tokens: Set<Token>; charges: Charge[]; invalid?: Charge; keys: string[] }
type State = {
  paid: Set<Token>
  counts: number[]
  score: number
  changes: number
  bytes: number
  order: string
}
const demand = (): Demand => ({ tokens: new Set(), charges: [], keys: [] })
const storage = (plan: PoolExecutionPlan) => (plan.path === 'standard' ? 0 : plan.storageBytes)

/** Without a workload profile, value the resident workgroups avoided per tick.
 * Slots include repeated placements of the same child. */
function score(plan: PoolExecutionPlan) {
  if (plan.concurrency) return plan.concurrency.score
  return plan.path === 'pool'
    ? plan.slots *
        (2 * plan.workgroups +
          2 +
          plan.routeWorkgroups +
          plan.stageWorkgroups +
          plan.channelWorkgroups +
          plan.outputWorkgroups)
    : 0
}
const lexical = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1)
const prefer = (a: State, b: State) =>
  a.score - b.score || a.changes - b.changes || a.bytes - b.bytes || lexical(a.order, b.order)

/** Reached only when the preferred library exceeds a hard variant limit.
 * All outputs and burst widths of one emitter change together. Precompute
 * the exact report keys in at most three visits to the whole library. */
export function selectVariants(
  programs: readonly EffectProgram[],
  plans: Map<EffectProgram, PoolPlans>,
  choices: VariantChoice[],
  budget: MaterialVariantBudget,
  maxBytes: number,
  initial: EffectError,
) {
  const fixed = demand()
  const rows = choices.map(row => ({ ...row, demands: row.ranked.map(demand), sort: '' }))
  const byProgram = new Map<EffectProgram, Map<string, (typeof rows)[number]>>()
  let width = 0
  for (const row of rows) {
    let layers = byProgram.get(row.program)
    if (!layers) byProgram.set(row.program, (layers = new Map()))
    layers.set(row.key, row)
    width = Math.max(width, row.ranked.length)
  }
  function project(pick: (row: (typeof rows)[number], i: number) => PoolExecutionPlan) {
    const result = new Map(plans)
    const updates = new Map<EffectProgram, Record<string, PoolExecutionPlan>>()
    for (const [i, row] of rows.entries()) {
      const p = row.program
      let layers = updates.get(p)
      if (!layers) {
        layers = Object.assign(Object.create(null), plans.get(p)) as Record<string, PoolExecutionPlan>
        updates.set(p, layers)
      }
      layers[row.key] = pick(row, i)
    }
    for (const [p, layers] of updates) result.set(p, Object.freeze(layers))
    return result
  }

  const meters = new Map<string, Meter>(),
    tokens = new Map<string, Token>()
  function meter(name: Limit, family?: string) {
    const limit = name === 'bytes' ? maxBytes : budget[name]
    if (limit === undefined) return
    const id = JSON.stringify([name, family])
    let found = meters.get(id)
    if (!found) meters.set(id, (found = { id: meters.size, name, limit, family }))
    return found
  }
  function shared(d: Demand, name: 'shaders' | 'pipelines' | 'materials', key: string, family?: string) {
    const global = meter(name)
    const local =
      name !== 'materials'
        ? meter(name === 'shaders' ? 'shadersPerFamily' : 'pipelinesPerFamily', family)
        : undefined
    if (!global && !local) return
    const id = name + ':' + key
    let token = tokens.get(id)
    if (!token) {
      const counters = [global, local].filter((m): m is Meter => !!m)
      tokens.set(id, (token = { id: tokens.size, meters: counters, last: 0, users: 0 }))
    }
    d.tokens.add(token)
  }
  function charge(d: Demand, name: Limit, amount: number) {
    const m = meter(name)
    if (!m || !amount) return
    if (amount > m.limit) d.invalid ??= { meter: m, amount }
    else if (name !== 'texturesPerShader' && name !== 'sceneInputsPerShader')
      d.charges.push({ meter: m, amount })
  }
  for (let i = 0; i < width; i++) {
    const table = i === 0 ? plans : project(row => row.ranked[i] ?? row.ranked[0])
    visitVariantSites(programs, table, (p, site, spec, shader, state) => {
      const row = byProgram.get(p)?.get(site.layer)
      const d = row ? row.demands[i] : i === 0 ? fixed : undefined
      if (!d) return
      const key = JSON.stringify([shader, state])
      if (row) d.keys.push(key)
      shared(d, 'pipelines', key, spec.family)
      shared(d, 'shaders', shader, spec.family)
      shared(d, 'materials', spec.id)
      if (budget.texturesPerShader !== undefined)
        charge(d, 'texturesPerShader', resourceLayout(spec).textures)
      const r = spec.requirements
      charge(d, 'sceneInputsPerShader', Number(!!r.sceneColor) + Number(!!r.sceneDepth))
      if (spec.render.blend !== 'opaque') {
        charge(d, 'transparentUses', 1)
        charge(d, 'transparentInstances', site.instances)
      }
      if (site.sorted) charge(d, 'sortedUses', 1)
    })
  }
  // Omit the byte dimension when even the most expensive combination fits.
  let reserved = 0
  for (const [p, layers] of plans)
    for (const [key, plan] of Object.entries(layers))
      if (!byProgram.get(p)?.has(key)) reserved += storage(plan)
  const worst = rows.reduce((sum, row) => sum + Math.max(...row.ranked.map(storage)), reserved)
  if (worst > maxBytes) {
    charge(fixed, 'bytes', reserved)
    for (const { ranked, demands } of rows)
      ranked.forEach((plan, i) => charge(demands[i], 'bytes', storage(plan)))
  }
  // Visit neighbors sharing resident programs together, then those sharing
  // analytic programs. All ordering is independent of layer/root insertion.
  for (const row of rows) {
    const base = row.ranked.findIndex(plan => plan.path === 'pool')
    const keys = row.demands.map(d => d.keys.sort())
    row.sort = JSON.stringify([keys[base], keys, row.program.definition.id, row.key])
  }
  rows.sort((a, b) => lexical(a.sort, b.sort))
  rows.forEach(({ demands }, i) => {
    for (const d of demands) for (const token of d.tokens) token.last = i
  })

  const counters = [...meters.values()]
  const winner = choose(rows, fixed, counters)
  if (!winner) {
    // A fully resident alternative can still be feasible after the bounded
    // search pruned a low-benefit state. Never pay for it with a host fallback.
    const resident = rows.map(row =>
      Math.max(
        0,
        row.ranked.findIndex(plan => plan.path === 'pool'),
      ),
    )
    const bytes = rows.reduce((n, row, i) => n + storage(row.ranked[resident[i]]), reserved)
    if (bytes > maxBytes) throw initial
    const fallback = project((row, i) => row.ranked[resident[i]])
    planMaterialVariants(programs, budget, fallback)
    return project((row, i) => label(row, resident[i], initial.pointer, initial.expected))
  }

  // Explain the first limit the preferred alternative would actually break
  // in the winning library. Only refund a key when its last user departs.
  for (const token of fixed.tokens) token.users++
  rows.forEach((row, i) => {
    for (const token of row.demands[+winner.order[i]].tokens) token.users++
  })
  const keys: readonly Limit[] = [...variantBudgetKeys, 'bytes']
  counters.sort(
    (a, b) => keys.indexOf(a.name) - keys.indexOf(b.name) || lexical(a.family ?? '', b.family ?? ''),
  )
  return project((row, i) => {
    const rank = +winner.order[i]
    if (!rank) return row.ranked[0]
    const remove = row.demands[rank],
      add = row.demands[0]
    const trial = winner.counts.slice()
    for (const c of remove.charges) trial[c.meter.id] -= c.amount
    for (const c of add.charges) trial[c.meter.id] += c.amount
    for (const t of remove.tokens)
      if (t.users === 1 && !add.tokens.has(t)) for (const m of t.meters) trial[m.id]--
    for (const t of add.tokens) if (!t.users) for (const m of t.meters) trial[m.id]++
    const m = add.invalid?.meter ?? counters.find(m => trial[m.id] > m.limit)
    if (!m) return label(row, rank, initial.pointer, initial.expected)
    const pointer = m.name === 'bytes' ? '/pool/maxBytes' : '/variantBudget/' + m.name
    const cause =
      'requested ' +
      (add.invalid?.amount ?? trial[m.id]) +
      ' ' +
      m.name +
      (m.family ? ' in ' + m.family : '') +
      ', budget is ' +
      m.limit
    return label(row, rank, pointer, cause)
  })
}

function label(row: VariantChoice, rank: number, pointer: string, cause: string) {
  const first = row.ranked[0],
    plan = row.ranked[rank]
  if (!rank) return first
  const reason = first.path + ' would exceed the library budget (' + cause + '). Selected ' + plan.path
  return Object.freeze({
    ...plan,
    pointer,
    reason,
    ...(first.path === 'stateless' && { statelessIssue: Object.freeze({ pointer, reason }) }),
  })
}

function advance(state: State, d: Demand, i: number) {
  if (d.invalid) return
  const counts = state.counts.slice()
  for (const { meter: m, amount } of d.charges) if ((counts[m.id] += amount) > m.limit) return
  for (const t of d.tokens)
    if (!state.paid.has(t)) {
      for (const m of t.meters) if (++counts[m.id] > m.limit) return
    }
  const paid = new Set<Token>()
  for (const t of state.paid) if (t.last > i) paid.add(t)
  for (const t of d.tokens) if (t.last > i) paid.add(t)
  return { ...state, paid, counts }
}

/** Dynamic programming over distinct live keys, not permutations of layers.
 * Once a logical pipeline can no longer be shared with a later emitter, only
 * its counter matters. Equal states admit exactly the same future choices. */
function choose(rows: readonly (VariantChoice & { demands: Demand[] })[], fixed: Demand, meters: Meter[]) {
  const start = advance(
    { paid: new Set(), counts: meters.map(() => 0), score: 0, bytes: 0, changes: 0, order: '' },
    fixed,
    -1,
  )
  if (!start) return
  let states = [start]
  for (const [i, row] of rows.entries()) {
    const next = new Map<string, State>()
    for (const state of states)
      for (const [rank, plan] of row.ranked.entries()) {
        const candidate = advance(state, row.demands[rank], i)
        if (!candidate) continue
        candidate.score += score(plan)
        candidate.changes += Number(rank !== 0)
        candidate.bytes += storage(plan)
        candidate.order += rank
        const live = [...candidate.paid].map(t => t.id).sort((a, b) => a - b)
        const key = candidate.counts.join(',') + '|' + live.join(',')
        const previous = next.get(key)
        if (!previous || prefer(candidate, previous) < 0) next.set(key, candidate)
      }
    if (!next.size) return
    states = [...next.values()]
    // Pathological combinations of independent limits can grow exponentially.
    // Keep both low-cost allocations and allocations leaving the most room.
    const limit = 2048
    if (states.length > limit) {
      const best = states.sort(prefer).slice(0, limit / 2)
      const load = (s: State) => meters.reduce((n, m) => n + s.counts[m.id] / Math.max(1, m.limit), 0)
      states.sort((a, b) => load(a) - load(b) || prefer(a, b))
      states = [...new Set([...best, ...states.slice(0, limit / 2)])]
    }
  }
  return states.sort(prefer)[0]
}
