import type { Object3D } from 'three/webgpu'

type DrawResource = { dispose(): void } | (() => void) | undefined

/** Three removal and disposal listeners can throw. Visit every owner and
 * preserve the original setup failure as the first cause during rollback. */
export function releaseDrawResources(items: readonly DrawResource[]): void
export function releaseDrawResources(items: readonly DrawResource[], failure: unknown): never
export function releaseDrawResources(items: readonly DrawResource[], ...errors: unknown[]) {
  collectFailures(items, errors)
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, 'Failed to release VFX draw resources')
}

function collectFailures(items: readonly DrawResource[], errors: unknown[]) {
  for (const item of items) {
    try {
      if (typeof item === 'function') item()
      else item?.dispose()
    } catch (error) {
      errors.push(error)
    }
  }
}

/** Public owner teardown reports its operation even for one broken delegate. */
export function disposeDrawGroup(items: readonly DrawResource[], message: string) {
  const errors: unknown[] = []
  collectFailures(items, errors)
  if (errors.length) throw new AggregateError(errors, message, { cause: errors[0] })
}

/** Snapshot before invoking host code. A failed child listener must not
 * prevent detaching the rest of the owned group. */
export function detachGroup(root: Object3D) {
  releaseDrawResources([() => root.removeFromParent(), ...root.children.map(item => () => root.remove(item))])
}
