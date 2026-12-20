import type {
  BlendComponent,
  MaterialRenderOptions,
  MaterialRenderState,
} from './material-contract.generated.ts'
import { copyJSON } from './instance-source.ts'
import { MaterialError, plain, pointer } from './parameters.ts'
import { checkRenderOptions } from './render-check.generated.ts'
import type { CatalogTextureBindings } from './texture-slots.ts'
export type {
  MaterialPort,
  MaterialProgramSpec,
  MaterialRenderOptions,
} from './material-contract.generated.ts'

export interface MaterialProgramOptions {
  /** Defaults to the unversioned family name. */
  readonly id?: string
  /** Fixed-function overrides on the family pass. The shader emits straight RGB. */
  readonly render?: MaterialRenderOptions
  /** Validate a particular geometry during preparation, when supplied. */
  readonly attributes?: readonly string[]
  /** Resource IDs are data. The optional third argument of createMaterialProgram
   * is the host table that resolves them when preparing a draw. */
  readonly textures?: CatalogTextureBindings
}

/** Both factories read the same strict, data-only options. Check feature flags
 * and geometry attributes in the factory that owns those fields. */
export function readProgramOptions<T extends Pick<MaterialProgramOptions, 'id' | 'render'>>(
  options: T,
  fields: readonly string[],
): T {
  const allowed = ['id', 'render', ...fields]
  const raw = copyJSON(options, '/options')
  if (!plain(raw))
    throw new MaterialError('INVALID_PROGRAM_OPTIONS', '/options', raw, allowed, 'Provide a plain object.')
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key))
      throw new MaterialError(
        'UNKNOWN_FIELD',
        '/options/' + pointer(key),
        raw[key],
        allowed,
        'Use only public program options.',
      )
  }
  const { id, render } = raw
  if (
    id !== undefined &&
    (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(id) || id in Object.prototype)
  ) {
    throw new MaterialError(
      'INVALID_PROGRAM_ID',
      '/options/id',
      id,
      'identifier',
      'Start with a letter and use at most 48 letters, digits, underscores or hyphens.',
    )
  }
  if (render !== undefined)
    checkRenderOptions(render, '/options/render', (path, message) => {
      throw new MaterialError('INVALID_RENDER_OPTIONS', path, render, 'MaterialRenderOptions', message)
    })
  return raw as T
}

// Rebuild nested objects in descriptor order. Equivalent JSON authored with
// different property order must give the material cache the same state key.
function component({ operation, srcFactor, dstFactor }: BlendComponent): BlendComponent {
  return Object.freeze({ operation, srcFactor, dstFactor }) as BlendComponent
}

export function resolveProgramRender(
  native: MaterialRenderState,
  options: MaterialRenderOptions = {},
): MaterialRenderState {
  const blend = options.blend ?? native.blend
  const opaque = blend === 'opaque'
  const changedPass = opaque !== (native.blend === 'opaque')
  const coverage =
    native.coverage === 'cutout' || native.coverage === 'alpha-to-coverage'
      ? native.coverage
      : opaque
        ? 'solid'
        : 'alpha'
  const bias = options.depthBias ?? native.depthBias
  return Object.freeze({
    ...native,
    coverage,
    blend: opaque
      ? 'opaque'
      : Object.freeze({ color: component(blend.color), alpha: component(blend.alpha) }),
    side: options.side ?? native.side,
    depthTest: options.depthTest ?? native.depthTest,
    depthWrite: options.depthWrite ?? (changedPass ? opaque : native.depthWrite),
    colorWrite: options.colorWrite ?? native.colorWrite,
    ...(bias && { depthBias: Object.freeze({ factor: bias.factor, units: bias.units }) }),
    queue: options.queue ?? (changedPass ? (opaque ? 2000 : 3000) : native.queue),
  })
}
