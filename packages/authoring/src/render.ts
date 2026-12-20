import type { BlendComponent, MaterialRenderState } from './ports.ts'

const straight = Object.freeze({ operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' })
const premultiplied = Object.freeze({ operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' })
const additive = Object.freeze({ operation: 'add', srcFactor: 'one', dstFactor: 'one' })
const max = Object.freeze({ operation: 'max', srcFactor: 'one', dstFactor: 'one' })

/** RGB and alpha equations are explicit even when their factors coincide. */
export const blendStates = Object.freeze({
  straight: Object.freeze({ color: straight, alpha: premultiplied }),
  premultiplied: Object.freeze({ color: premultiplied, alpha: premultiplied }),
  additive: Object.freeze({ color: additive, alpha: additive }),
  max: Object.freeze({ color: max, alpha: max }),
} satisfies Record<string, { color: BlendComponent; alpha: BlendComponent }>)

/** Construct a complete descriptor. Consumers validate every field as supplied. */
export function materialRenderState(overrides: Partial<MaterialRenderState> = {}): MaterialRenderState {
  return {
    colorSpace: 'linear-srgb',
    blend: 'opaque',
    coverage: 'solid',
    side: 'front',
    depthTest: 'less-equal',
    depthWrite: true,
    colorWrite: true,
    queue: 2000,
    displacement: 0,
    localTime: false,
    resources: [],
    ...overrides,
  }
}
