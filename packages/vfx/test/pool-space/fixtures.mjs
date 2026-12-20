import { readFileSync } from 'node:fs'
import { compileLibrary, planExecution } from '../../src/index.ts'
import { resources } from '../fixtures/samples/resources.mjs'
export const cases = [
  {
    id: 'FX_Qigong',
    min: 20,
    total: 20,
    files: ['charge/full-core', 'charge/streams', 'charge/muzzle', 'charge/qigong'],
  },
  { id: 'FX_Starblade_SlashPhase', min: 8, total: 8, files: ['starblade/slash', 'starblade/slash-phase'] },
  { id: 'TwinGate', min: 121, total: 121, files: ['gate/TwinGate', 'gate/gateOrrery', 'gate/gateFold'] },
  { id: 'StormLoom_Weave', min: 7, total: 7, files: ['storm/StormLoom_Weave'] },
].map(({ files, ...spec }) => ({
  ...spec,
  docs: files.map(name =>
    JSON.parse(readFileSync(new URL('../fixtures/samples/' + name + '.vfx.json', import.meta.url), 'utf8')),
  ),
}))
export function plans({ docs, id }, stateless = false) {
  const effect = compileLibrary(docs, resources).get(id)
  return Object.values(
    planExecution(effect, {
      maxPlays: 1,
      pool: { mode: 'auto', stateless },
      capabilities: { compute: true },
    }),
  )
}
