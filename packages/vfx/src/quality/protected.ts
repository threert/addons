import type { QualityFrame, QualityRequest } from './index.ts'
import type { QualityKind } from './kinds.ts'

// A borrowed renderer can be used normally before or after an adaptive
// update. Scope the overrides to this one synchronous gather/resolve.
type Guard = ReadonlyMap<string, ReadonlySet<string>>
export const protectionPriority = 8
type Reporter = (
  group: string | number,
  kind: QualityKind,
  count: number,
  primary: boolean,
  priority: number,
) => void
const active = new WeakMap<QualityFrame, { layers: Guard; report: Reporter }>()

export function withAdaptiveRequests<T>(
  quality: QualityFrame,
  layers: Guard,
  report: Reporter,
  draw: () => T,
): T {
  const previous = active.get(quality)
  active.set(quality, { layers, report })
  try {
    return draw()
  } finally {
    if (previous) active.set(quality, previous)
    else active.delete(quality)
  }
}

// Account for candidates while the allocator already has their exact
// visibility. No diagnostic trace, request copies or extra culling pass.
export function reportRequest(
  frame: QualityFrame,
  group: string | number,
  kind: QualityKind,
  count: number,
  primary: boolean,
  priority: number,
) {
  active.get(frame)?.report(group, kind, count, primary, priority)
}

export function layerRequest(frame: QualityFrame, play: string, layer: string, input: QualityRequest) {
  if (active.get(frame)?.layers.get(play)?.has(layer)) {
    input.importance = 'primary'
    // All adaptive play priorities are between -1 and 5. Service protected
    // requests before other primaries, preserving their own order.
    input.priority = (input.priority ?? 0) + protectionPriority
  }
  return input
}
