import { universalSpec } from './src/webgpu/materials/spec.ts'
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import {
  planLibraryExecution,
  explainError,
  runPlayback,
  comparePlayback,
  compileEffect,
  compileLibrary,
  EffectError,
  prepareVariantBuild,
  compileVariantBuild,
  variantBudgets,
  variantBuildReport,
  planExecution,
  planMaterialVariants,
  snapshotSpec,
  ParameterCollection,
  CollectionError,
} from './src/index.ts'
import { child } from './src/error.ts'
import { snapshot } from './src/source.ts'
import { validateGlobals } from './src/parameters.ts'
import { explainPlannedEffect, projectExecutionProfiles } from './src/authoring.ts'

const usage =
  'node check.mjs [--library resources.json] [--plan] [--copies N] [--costs] [--explain] [--device profile.json] [--variant-profile variants.json] [--playback script.json | --compare report.json] [--target id] effect.vfx.json [more.vfx.json ...]'
const read = file => {
  const bytes = fs.readFileSync(file === '-' ? 0 : file)
  // Windows PowerShell redirects native stdout to UTF-16 LE by default.
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8'
  return bytes.toString(encoding).replace(/^\uFEFF/, '')
}
const print = (value, output = process.stdout) => output.write(JSON.stringify(value, null, 2) + '\n')
const diagnostic = e =>
  e instanceof EffectError ? { pointer: e.pointer, message: e.expected } : { message: e.message }

function registry(file) {
  if (!file) return undefined
  const doc = JSON.parse(read(file))
  const validMap = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!validMap(doc) || !validMap(doc.materials) || !validMap(doc.meshes))
    throw Error('Expected material and mesh dictionaries in ' + file)
  const materials = new Map()
  for (const [key, source] of Object.entries(doc.materials)) {
    const path = child('/materials', key)
    if (source?.id !== key) throw new EffectError(path + '/id', 'expected material id ' + key)
    const spec = source.shader === 'threert/universal' ? universalSpec(source, path) : source
    materials.set(key, snapshotSpec(spec, path))
  }
  const fields = doc.fields ?? []
  if (
    !Array.isArray(fields) ||
    !fields.every(f => typeof f?.id === 'string' && f.id.length > 0 && ['float', 'vec3'].includes(f.type)) ||
    new Set(fields.map(f => f.id)).size !== fields.length
  )
    throw Error('Invalid field declarations in ' + file)
  let globals
  if (doc.globals !== undefined)
    try {
      globals = new ParameterCollection(doc.globals)
    } catch (error) {
      if (error instanceof CollectionError) throw new EffectError(error.pointer, error.expected)
      throw error
    }
  return { materials, meshes: new Set(Object.keys(doc.meshes)), fields, globals }
}

function libraryReport(programs, options, reports, failure, build, reservations) {
  const invalid = reports.find(r => !r.ok)
  if (!failure && !invalid)
    try {
      const list = [...programs.values()]
      return {
        ok: true,
        reports,
        variants: planMaterialVariants(list, options.variantBudget, reservations?.pools),
        ...(reservations?.ribbons && { ribbons: reservations.ribbons }),
        ...(build && { build }),
      }
    } catch (error) {
      failure = error
    }
  process.exitCode = 1
  const { file, ok, ...fallback } = invalid ?? {}
  const issue = failure
    ? explainError(failure)
    : (invalid.explanation?.issues.find(i => i.severity === 'error') ??
      (invalid.comparison
        ? {
            pointer: invalid.comparison.differences[0]?.pointer ?? '/expected',
            message: 'Playback differs from reference',
          }
        : fallback))
  // A failed library has no valid aggregate. Preserve file diagnostics and
  // comparison results without exposing potentially misleading partial costs.
  const entries = reports.map(({ estimate, explanation, ...entry }) =>
    explanation ? { ...entry, issues: explanation.issues } : entry,
  )
  return { ok: false, reports: entries, ...issue }
}

let detailed = false
function main() {
  const { values, positionals: files } = parseArgs({
    options: {
      library: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      plan: { type: 'boolean' },
      copies: { type: 'string' },
      costs: { type: 'boolean' },
      explain: { type: 'boolean' },
      device: { type: 'string' },
      'variant-profile': { type: 'string' },
      playback: { type: 'string' },
      compare: { type: 'string' },
      target: { type: 'string' },
    },
    allowPositionals: true,
  })
  if (values.help) {
    console.log(usage)
    return
  }
  const { target, playback, compare, device, 'variant-profile': selection } = values
  const costs = values.costs || selection !== undefined
  detailed = Boolean(values.explain || device || playback || compare || costs)
  if (
    [target, device, playback, compare, values.library, selection].includes('') ||
    (playback && compare) ||
    ((playback || compare) && files.length > 1 && !target && !selection) ||
    [...files, device, playback, compare, selection].filter(s => s === '-').length > 1
  )
    throw Error(usage)
  const profile = device ? snapshot(read(device)) : {}
  if ('maxPlays' in profile && (!Number.isSafeInteger(profile.maxPlays) || profile.maxPlays < 1))
    throw new EffectError('/execution/maxPlays', 'expected a positive integer')
  const maxPlays = values.copies === undefined ? (profile.maxPlays ?? 1) : Number(values.copies)
  if (!files.length || values.library === '-' || !Number.isSafeInteger(maxPlays) || maxPlays < 1)
    throw Error(usage)
  const effects = new Map(),
    duplicates = new Set()
  const { globals, ...resources } = {
    materials: new Map(),
    meshes: new Set(),
    ...registry(values.library),
    effects,
  }
  const entries = files.map(file => {
    try {
      const d = snapshot(read(file))
      if (typeof d.id === 'string') {
        if (effects.has(d.id)) duplicates.add(d.id)
        else effects.set(d.id, d)
      }
      return { file, d }
    } catch (error) {
      return { file, error }
    }
  })
  for (const id of duplicates) effects.delete(id)
  const build =
    selection && !entries.some(row => row.error)
      ? prepareVariantBuild(
          entries.map(row => row.d),
          JSON.parse(read(selection)),
          profile.capabilities,
          target,
        )
      : undefined
  const filesById = new Map(entries.filter(e => !e.error).map(e => [e.d.id, e]))
  const roots = build
    ? build.entries.map(id => filesById.get(id))
    : target
      ? entries.filter(({ d, error }) => error || d.id === target)
      : entries
  if ((playback || compare) && roots.length !== 1) throw Error(usage)
  if (!roots.length) throw new EffectError('/target', 'effect ' + target + ' is missing')
  const script = playback ? snapshot(read(playback)) : undefined
  const saved = compare ? JSON.parse(read(compare)) : undefined
  const reference = Array.isArray(saved?.reports) ? saved.reports : saved
  // Accept a bare playback report or the JSON emitted by this command.
  const expected = Array.isArray(reference) && reference.length === 1 ? reference[0]?.playback : reference
  const options = { ...profile, maxPlays }
  if (build) options.variantBudget = variantBudgets(build, profile.variantBudget).variantBudget
  const individual = costs ? { ...options, variantBudget: undefined } : options
  let programs, byProgram, failed, reservations
  if (costs && !roots.some(entry => entry.error))
    try {
      programs = build
        ? compileVariantBuild(build, resources)
        : compileLibrary(
            roots.map(entry => entry.d),
            resources,
          )
      byProgram = projectExecutionProfiles(programs, individual)
      if (options.pool !== undefined) reservations = planLibraryExecution([...programs.values()], options)
    } catch (error) {
      failed = error
    }
  const reports = roots.map(({ file, d, error }) => {
    try {
      if (error) throw error
      if (duplicates.has(d.id)) throw new EffectError('/id', 'duplicate effect ' + d.id)
      // An unsuccessful selection must never accidentally play the original tier.
      if (build && !programs) throw failed
      const program = programs?.get(d.id) ?? compileEffect(d, resources)
      // Scripts carry their own collection snapshot. Library declarations
      // check host compatibility but never supply or mutate script values.
      if (globals || (!playback && !compare)) validateGlobals(program, globals)
      const settings = byProgram?.get(program) ?? individual,
        planned = reservations?.roots.get(program)
      const result = {
        file,
        ok: true,
        id: d.id,
        layers: Object.fromEntries(Object.entries(d.layers ?? {}).map(([k, v]) => [k, v.type])),
        parts: Object.fromEntries(
          Object.entries(program.parts).map(([k, v]) => [k, v.program.definition.id]),
        ),
        tracks: Object.keys(program.tracks).length,
        signals: d.signals ?? {},
        duration: d.duration ?? null,
        resources: program.resources,
        perActivation: program.bounds,
      }
      if (values.explain || device) {
        result.explanation = explainPlannedEffect(program, settings, planned)
        result.ok = result.explanation.ok
      }
      if (playback) result.playback = runPlayback(program, script)
      if (compare) {
        result.comparison = comparePlayback(program, expected)
        result.ok = result.ok && result.comparison.equal
      }
      if (!result.ok) process.exitCode = 1
      if (values.plan || values.copies) {
        const explanation = result.explanation
        const emitters =
          explanation?.executionAvailable === false ? null : (planned ?? planExecution(program, settings))
        result.estimate = {
          maxPlays,
          device: profile.capabilities ? 'supplied' : 'offline',
          accesses: program.data?.accesses ?? [],
          ...(program.materialPlan && { materialBindings: program.materialPlan.bindings }),
          variants: explanation?.variants ?? planMaterialVariants([program]),
          emitters,
        }
      }
      return result
    } catch (e) {
      process.exitCode = 1
      return { file, ok: false, ...(detailed ? explainError(e) : diagnostic(e)) }
    }
  })
  print(
    costs
      ? libraryReport(
          programs,
          options,
          reports,
          failed,
          build && variantBuildReport(build, resources.materials.keys()),
          reservations,
        )
      : reports,
  )
}
try {
  main()
} catch (error) {
  print({ ok: false, ...(detailed ? explainError(error) : diagnostic(error)) }, process.stderr)
  process.exitCode = 2
}
