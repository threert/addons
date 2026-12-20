import { check, child } from '../error.ts'
import { id, record } from '../source.ts'
import { dict, typed, typeOf } from './values.ts'
import type { DataType } from './types.ts'

type Parameter = { type: DataType; path: string; default?: unknown }
type Module = {
  path: string
  entries: [string, unknown][]
  parameters: Record<string, Parameter>
  used: boolean
}
export type Modules = Record<string, Module>
export type ModuleInstance = {
  names: Record<string, string>
  args: Record<string, { value: unknown; type: DataType; path: string; declared: string; used: boolean }>
}
type Entry = [name: string, source: unknown, pointer: string, local?: ModuleInstance]

export function list(value: unknown, path: string) {
  record(value, path)
  const entries = Object.entries(value)
  for (const [key] of entries) id(key, child(path, key))
  return entries
}

export function declareModules(raw: unknown, base: string): Modules {
  const modules = dict<Module>()
  for (const [name, item] of list(raw, base)) {
    const p = child(base, name)
    record(item, p, ['attributes', 'parameters'])
    const path = p + '/attributes',
      entries = list(item.attributes, path)
    check(entries.length, path, 'expected attributes for the module')
    const parameters = dict<Parameter>()
    for (const [key, value] of list('parameters' in item ? item.parameters : {}, p + '/parameters')) {
      const path = child(p + '/parameters', key)
      if (typeof value === 'string') {
        typeOf(value, path)
        parameters[key] = { type: value, path }
      } else {
        record(value, path, ['type', 'default'])
        typeOf(value.type, path + '/type')
        parameters[key] = {
          path,
          type: value.type,
          default: typed(value.default, value.type, path + '/default'),
        }
      }
    }
    modules[name] = { path, entries, parameters, used: false }
  }
  return modules
}

// One symbol table per use. Local names resolve before external references.
// An argument expression always belongs to the caller and never sees this table.
function instantiate(use: unknown, path: string, modules: Modules) {
  record(use, path, ['module', 'args', 'prefix', 'map'])
  const p = path + '/module'
  id(use.module, p)
  const module = modules[use.module]
  check(module, p, 'unknown attribute module')
  module.used = true
  const { args = {}, prefix = '', map = {} } = use
  record(args, path + '/args', Object.keys(module.parameters))
  record(
    map,
    path + '/map',
    module.entries.map(([key]) => key),
  )
  if ('prefix' in use) id(prefix, path + '/prefix')
  const instance: ModuleInstance = { names: dict(), args: dict() }
  for (const [key, param] of Object.entries(module.parameters)) {
    const supplied = Object.hasOwn(args, key)
    const arg = child(path + '/args', key)
    check(supplied || 'default' in param, arg, 'missing module argument')
    instance.args[key] = {
      type: param.type,
      value: supplied ? args[key] : param.default,
      path: supplied ? arg : param.path + '/default',
      declared: param.path,
      used: false,
    }
  }
  for (const [key] of module.entries) {
    const mapped = Object.hasOwn(map, key)
    const name = mapped ? map[key] : prefix + key
    id(name, mapped ? child(path + '/map', key) : path + '/prefix')
    instance.names[key] = name
  }
  return { instance, module, map }
}

export function expand(raw: unknown, path: string, use: unknown, modules: Modules) {
  const entries: Entry[] = [],
    instances: ModuleInstance[] = []
  const names = new Set<string>()
  function include(key: string, value: unknown, p: string, pointer: string, instance?: ModuleInstance) {
    check(!names.has(key), pointer, 'duplicate particle attribute ' + key)
    names.add(key)
    entries.push([key, value, p, instance])
  }
  check(Array.isArray(use), path + '/use', 'expected a list of attribute modules')
  for (const [i, source] of use.entries()) {
    const p = child(path + '/use', i)
    const { instance, module, map } = instantiate(source, p, modules)
    instances.push(instance)
    for (const [key, value] of module.entries) {
      const pointer = Object.hasOwn(map, key) ? child(p + '/map', key) : p
      include(instance.names[key], value, child(module.path, key), pointer, instance)
    }
  }
  for (const [key, value] of list(raw, path + '/attributes')) {
    const p = child(path + '/attributes', key)
    include(key, value, p, p)
  }
  return { entries, instances }
}
