import { z } from 'zod'
import { simulationStages } from './stages.ts'
import { id, names } from './core.ts'

const scalar = z.float32()
const vec3 = z.tuple([scalar, scalar, scalar])
const ratio = z.number().min(0).max(1)
// Start each range on its own primitive so a reused JSON $ref keeps its type.
const positive = z.float32().positive()
const nonnegative = z.float32().nonnegative()
const flag = z.boolean().optional()
const absent = z.never().optional()
const nonzero = { not: { const: [0, 0, 0] } }
const up = vec3.refine(v => Math.hypot(...v) > 0, 'expected a nonzero up vector').meta(nonzero)
const normal = vec3
  .refine(v => Math.fround(Math.hypot(...v)) > 0, 'expected a nonzero surface normal')
  .meta(nonzero)

const point = z.union([vec3, z.strictObject({ binding: id, offset: vec3.optional() })])
const line = z.strictObject({ kind: z.literal('line'), to: point, controls: absent })
const bezier = z.strictObject({ kind: z.literal('bezier'), to: point, controls: z.tuple([point, point]) })
const segment = z.discriminatedUnion('kind', [line, bezier])
const start = {
  from: point,
  up: up.optional(),
  arcLength: flag.describe('Measure progress by distance along the path.'),
}

export const pathSchema = z.discriminatedUnion('kind', [
  line.extend(start),
  bezier.extend(start),
  z.strictObject({
    kind: z.literal('spline'),
    ...start,
    segments: z.array(segment).min(1).max(128),
    closed: flag,
  }),
])

// A positive dimension must survive conversion to Float32. Exactly half
// the smallest subnormal rounds to zero.
const extent = z.float32().gt(2 ** -150)
const size = z.tuple([extent, extent, extent])
const maxSamples = 16_777_216
const gridAxis = z.uint32().min(2)
const voxelAxis = z
  .int()
  .min(2)
  .max(maxSamples / 4)
const imageAxis = z
  .int()
  .min(2)
  .max(maxSamples / 2)

// Dependent lengths and index bounds are checked locally in Zod. JSON
// Schema has no portable multiplication or array-index reference keyword.
const heightfield = z
  .strictObject({
    kind: z.literal('heightfield'),
    origin: vec3,
    spacing: z.tuple([extent, extent]),
    width: gridAxis,
    depth: gridAxis,
    heights: z.array(scalar).min(4).describe('Y offsets from the origin in metres, X fastest, then Z.'),
  })
  .refine(v => v.heights.length === v.width * v.depth, {
    path: ['heights'],
    message: 'expected width × depth heights',
  })

const mesh = z
  .strictObject({
    kind: z.literal('mesh'),
    positions: z.array(vec3).min(3),
    indices: z.array(z.uint32()).min(3).optional(),
    normals: z.array(normal).min(3).optional(),
  })
  .superRefine(({ positions, indices, normals }, ctx) => {
    if ((indices ?? positions).length % 3)
      ctx.addIssue({
        code: 'custom',
        path: [indices ? 'indices' : 'positions'],
        message: 'expected complete triangle triples',
      })
    if (normals && normals.length !== positions.length)
      ctx.addIssue({
        code: 'custom',
        path: ['normals'],
        message: 'expected one normal per vertex',
      })
    if (indices) {
      const i = indices.findIndex(index => index >= positions.length)
      if (i >= 0)
        ctx.addIssue({ code: 'custom', path: ['indices', i], message: 'vertex index is out of bounds' })
    }
  })

const volume = z
  .strictObject({
    kind: z.literal('sdf'),
    shape: z.literal('volume'),
    origin: vec3,
    spacing: size,
    dimensions: z.tuple([voxelAxis, voxelAxis, voxelAxis]),
    distances: z
      .array(scalar)
      .min(8)
      .max(maxSamples)
      .describe('Signed metres, negative inside. X varies fastest, then Y, then Z.'),
  })
  .superRefine(({ dimensions: [x, y, z], distances }, ctx) => {
    const count = x * y * z
    if (count > maxSamples)
      ctx.addIssue({
        code: 'custom',
        path: ['dimensions'],
        message: 'distance volume exceeds 16,777,216 samples',
      })
    else if (distances.length !== count)
      ctx.addIssue({
        code: 'custom',
        path: ['distances'],
        message: 'expected one distance per voxel',
      })
  })

const sdf = z.discriminatedUnion('shape', [
  z.strictObject({ kind: z.literal('sdf'), shape: z.literal('sphere'), center: vec3, radius: extent }),
  z.strictObject({ kind: z.literal('sdf'), shape: z.literal('box'), center: vec3, halfSize: size }),
  volume,
])

const depth = z
  .strictObject({
    kind: z.literal('depth'),
    width: imageAxis,
    height: imageAxis,
    depth: z.array(ratio).min(4).max(maxSamples).describe('Device depth at pixel centres.'),
    inverseViewProjection: z
      .array(scalar)
      .length(16)
      .describe('Column-major clip-to-world matrix for the same frame.'),
    clipSpace: z.enum(['webgpu', 'webgl']).optional(),
    rowOrigin: z.enum(['top-left', 'bottom-left']).optional(),
    reversed: flag,
    clearDepth: ratio.nullable().optional().describe('Skip this depth, or use null to retain every pixel.'),
    stride: z.int().positive().optional().describe('Pixel step. Limit reconstruction to 262,144 vertices.'),
    maxEdge: positive.optional().describe('Maximum reconstructed edge length in metres.'),
  })
  .superRefine(({ width, height, depth, stride = 1 }, ctx) => {
    const count = width * height
    const cols = Math.ceil((width - 1) / stride) + 1,
      rows = Math.ceil((height - 1) / stride) + 1
    if (count > maxSamples)
      ctx.addIssue({
        code: 'custom',
        path: ['width'],
        message: 'depth frame exceeds 16,777,216 pixels',
      })
    else if (cols * rows > 262_144)
      ctx.addIssue({
        code: 'custom',
        path: ['stride'],
        message: 'increase stride to reconstruct at most 262,144 vertices',
      })
    else if (depth.length !== count)
      ctx.addIssue({
        code: 'custom',
        path: ['depth'],
        message: 'expected one depth per pixel',
      })
  })

export const surfacesSchema = names(
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('plane'), origin: vec3.optional(), normal: normal.optional() }),
    heightfield,
    mesh,
    sdf,
    depth,
    z.strictObject({
      kind: z.literal('host'),
      dynamic: flag.describe('Sample the host at simulation times. Defaults to one snapshot at play start.'),
    }),
  ]),
)

// Field names follow the data registry, which also permits qualified names.
const behavior = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['gravity', 'force']), value: vec3 }),
  z.strictObject({
    kind: z.literal('attract'),
    target: z.union([vec3, z.strictObject({ binding: id })]),
    strength: scalar,
    radius: positive.optional(),
  }),
  z.strictObject({ kind: z.literal('drag'), rate: nonnegative }),
  z.strictObject({
    kind: z.literal('field'),
    field: z.string().regex(/^\S(?:[\s\S]*\S)?$/),
    scale: scalar.optional(),
  }),
])
export const behaviorsSchema = names(z.union([behavior, z.array(behavior).min(1).max(64)]))

const path = z.strictObject({
  id,
  mode: z.enum(['travel', 'fixed', 'distribute']).optional(),
  from: ratio.optional(),
  to: ratio.optional(),
  spread: ratio.optional(),
  stretchX: nonnegative.optional(),
  offset: vec3.optional(),
  align: flag,
})
const spawn = z.strictObject({
  surface: id,
  normalSpeed: scalar.optional(),
  offset: scalar.optional(),
  align: flag,
})
const receiver = {
  surface: id,
  response: z.enum(['bounce', 'slide', 'kill', 'rest']),
  restitution: ratio.optional(),
  friction: ratio.optional(),
  once: flag,
  signal: id.optional(),
}
const contact = z.union([
  z.strictObject({ ...receiver, continuous: z.literal(false).optional(), maxSurfaceSpeed: absent }),
  z.strictObject({
    ...receiver,
    continuous: z.literal(true).describe('Sweep both fixed-step snapshots of a dynamic host surface.'),
    maxSurfaceSpeed: positive.optional().describe('Release contacts above this speed in metres per second.'),
  }),
])
const common = {
  hz: z.int().min(1).max(1000).optional().describe('Fixed simulation frequency in Hz. Defaults to 120.'),
  behaviors: z
    .array(z.union([id, behavior]))
    .max(64)
    .optional()
    .describe('At most 64 operations after expanding references.'),
  stages: simulationStages.exactOptional(),
  contact: contact.optional(),
  onBirth: id.optional(),
  onDeath: id.optional(),
}

// Exclusive branches keep the path/spawn constraint in exported JSON Schema.
export const simulationSchema = z.union([
  z.strictObject({ ...common, path: path.optional(), spawn: absent }),
  z.strictObject({ ...common, path: absent, spawn }),
])
