import type { inspectBsdfProgram, inspectCompositionProgram } from '@threert/materials/authoring'
import type { MaterialProgramPlan } from '@threert/materials/catalog'
import type {
  Diagnostic,
  EffectProgram,
  ExplainOptions,
  LibraryExecution,
  ParticleWorkload,
  WorkloadProjection,
  MaterialPlan,
  MaterialShaderBudget,
  Resources,
  StatelessPlan,
  VariantProfile,
  planMaterialVariants,
  variantBuildReport,
} from '@threert/vfx'
import type { BindingOptions, Library, MaterialProgramSpec, bindingsFor } from '../src/index.ts'

export type MaterialInspection =
  MaterialProgramPlan | ReturnType<typeof inspectBsdfProgram> | ReturnType<typeof inspectCompositionProgram>

export interface LinkedLibrary {
  readonly document: Library
  readonly plans: ReadonlyMap<string, MaterialInspection>
  readonly effects: ReadonlyMap<string, EffectProgram>
  readonly resources: Resources
}

export type BindingQuery = Omit<BindingOptions, 'params'> & { bindings: string; effect?: string }
export function bindingSchemaFor(source: unknown, options: BindingQuery): ReturnType<typeof bindingsFor>
export function link(source: unknown, resources?: Resources): LinkedLibrary

export interface ReportOptions {
  device?: ExplainOptions & { materialBudget?: MaterialShaderBudget }
  variantProfile?: VariantProfile
  workload?: ParticleWorkload
}

type ProgramReport = Pick<
  MaterialProgramSpec,
  'family' | 'variant' | 'dependencies' | 'requirements' | 'render' | 'ports' | 'textures'
> & {
  domain: NonNullable<MaterialProgramSpec['domain']>
  origins: MaterialInspection['origins']
  scattering?: { lobes: number; base: string; merged: string[]; layers: string[] }
}

interface EffectReport {
  params?: EffectProgram['definition']['params']
  resources: EffectProgram['resources']
  bindings: MaterialPlan['bindings']
  execution: ReturnType<LibraryExecution['roots']['get']>
  stateless: Pick<StatelessPlan, 'globals'> &
    (
      | ({ ok: true } & Pick<StatelessPlan, 'cost'>)
      | ({ ok: false } & Pick<StatelessPlan, 'reasons' | 'partition'>)
    )
}

export interface LibraryReport {
  ok: true
  workload?: WorkloadProjection & {
    attempts: readonly { tier: string | null; violations: WorkloadProjection['violations'] }[]
  }
  executionProfile?: ReportOptions['device']
  ribbons?: LibraryExecution['ribbons']
  build?: ReturnType<typeof variantBuildReport>
  diagnostics?: Record<string, readonly Diagnostic[]>
  globals?: Library['globals']
  variants: ReturnType<typeof planMaterialVariants>
  materials: Record<string, ProgramReport>
  effects: Record<string, EffectReport>
}

export function report(linked: LinkedLibrary, options?: ReportOptions): LibraryReport
