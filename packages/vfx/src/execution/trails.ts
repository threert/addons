/** Match the bounded, endpoint-preserving trail history used by the standard
 * renderer. Offsets below count vec4s except where bytes are explicit. */
export const trailPoints = 96
export const trailFrame = 8
// Two control vec4s and a complete anchor (translation, width, three axes).
export const trailHeader = 6
export const trailPoint = 3
export const trailStride = trailHeader + trailPoint * trailPoints

/** A reservation belongs to a named output of one play slot. Geometry is an
 * immutable indexed strip. The device selects the instance prefix and the
 * longest live strip every frame. No particle data is uploaded per sample. */
export function poolTrailCost(capacity: number, maxTrails: number) {
  const trails = Math.min(capacity, Math.max(1, maxTrails))
  const buffers = [
    20, // drawIndexedIndirect
    16 * (trailFrame + trails * trailStride), // pose and tracks
    4 * trails, // display order
    32 + 8 * trails, // active list and free slots
    2 * trailPoints * 12,
    6 * (trailPoints - 1) * 4, // static positions and indices
  ]
  return Object.freeze({
    trails,
    buffers: Object.freeze(buffers),
    deviceBytes: buffers.reduce((a, b) => a + b, 0),
    uploadedBytes: 16 * trailFrame + 4,
    dispatches: 4,
    workgroups: 2 * Math.ceil(trails / 64) + 2,
    storageBuffers: 6,
    workgroupStorage: 0,
  })
}
