import { check, child } from '../error.ts'
import { id, record, type Dict } from '../source.ts'

export function checkLayerNames(value: unknown, at: string) {
  record(value, at)
  check(Object.keys(value).length > 0, at, 'expected a nonempty effect table')
  for (const [key, names] of Object.entries(value)) {
    const root = child(at, key)
    id(key, root)
    check(!Object.hasOwn(Object.prototype, key), root, 'reserved identifier')
    check(Array.isArray(names) && names.length > 0, root, 'expected at least one layer')
    const seen = new Set<string>()
    for (const [index, name] of names.entries()) {
      const p = child(root, index)
      id(name, p)
      check(!Object.hasOwn(Object.prototype, name), p, 'reserved identifier')
      check(!seen.has(name), p, 'duplicate layer ' + name)
      seen.add(name)
    }
  }
}

export function checkLayerReferences(
  documents: Map<string, Dict>,
  selection: Readonly<Record<string, readonly string[]>>,
  at: string,
) {
  for (const [key, names] of Object.entries(selection)) {
    const p = child(at, key),
      doc = documents.get(key)
    check(doc, p, 'unknown effect ' + key)
    const layers = doc.layers
    record(layers, p)
    for (const [index, name] of names.entries())
      check(Object.hasOwn(layers, name), child(p, index), 'unknown layer ' + name)
  }
}

/** Rewrite a private snapshot before collecting materials and meshes.
 * Follow signals backwards, including every producer of a shared signal.
 * Channel publishers may also feed consumers in other runtimes. */
export function retainLayers(doc: Dict, base: string, selected: readonly string[]) {
  const { layers, timeline } = doc
  record(layers, base + '/layers')
  record(timeline, base + '/timeline')
  const keep = new Set(selected)
  const producers = new Map<string, string[]>(),
    inputs = new Map<string, string[]>()
  const required: string[] = [],
    removed: string[] = []
  const requireLayer = (name: string) => {
    if (!keep.has(name)) {
      keep.add(name)
      required.push(name)
    }
  }
  const link = (table: Map<string, string[]>, key: unknown, name: unknown) => {
    if (typeof key !== 'string' || typeof name !== 'string') return
    const rows = table.get(key)
    if (rows) rows.push(name)
    else table.set(key, [name])
  }
  for (const [name, value] of Object.entries(layers)) {
    const p = child(base + '/layers', name)
    record(value, p)
    if (value.simulation === undefined) continue
    const sim = value.simulation
    record(sim, p + '/simulation')
    link(producers, sim.onBirth, name)
    link(producers, sim.onDeath, name)
    if (sim.contact !== undefined) {
      record(sim.contact, p + '/simulation/contact')
      link(producers, sim.contact.signal, name)
    }
  }
  // Track ids are independent of layer ids.
  const tracks = new Map<string, string>()
  for (const [token, rule] of Object.entries(timeline)) {
    const p = child(base + '/timeline', token)
    record(rule, p)
    id(rule.layer, p + '/layer')
    check(Object.hasOwn(layers, rule.layer), p + '/layer', 'unknown layer')
    tracks.set(token, rule.layer)
    link(inputs, rule.layer, rule.on)
    link(inputs, rule.layer, rule.until)
  }
  const needed = new Set<string>()
  if (doc.parts !== undefined) {
    record(doc.parts, base + '/parts')
    for (const [part, rule] of Object.entries(doc.parts)) {
      const p = child(base + '/parts', part)
      record(rule, p)
      if (typeof rule.on === 'string') needed.add(rule.on)
      if (typeof rule.until === 'string') needed.add(rule.until)
      else if (Array.isArray(rule.until))
        for (const name of rule.until) if (typeof name === 'string') needed.add(name)
      if (rule.signals !== undefined) {
        record(rule.signals, p + '/signals')
        for (const name of Object.keys(rule.signals)) needed.add(name)
      }
    }
  }
  let emitters: Dict | undefined
  if (doc.data !== undefined) {
    record(doc.data, base + '/data')
    if (doc.data.emitters !== undefined) {
      record(doc.data.emitters, base + '/data/emitters')
      emitters = doc.data.emitters
      for (const [name, value] of Object.entries(emitters)) {
        record(value, child(base + '/data/emitters', name))
        if (value.publish !== undefined) requireLayer(name)
      }
    }
  }
  const follow = (name: string) => {
    for (const source of producers.get(name) ?? []) requireLayer(source)
    producers.delete(name)
  }
  for (const signal of needed) follow(signal)
  // Set iteration also visits insertions. Follow transitive dependencies
  // without recursion or duplicates. The compiler still rejects cycles.
  for (const layer of keep) for (const signal of inputs.get(layer) ?? []) follow(signal)
  for (const name of Object.keys(layers))
    if (!keep.has(name)) {
      removed.push(name)
      delete layers[name]
      if (emitters) delete emitters[name]
    }
  for (const [token, layer] of tracks) if (!keep.has(layer)) delete timeline[token]
  return { removed, required }
}
