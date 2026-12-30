// How far away things are, as the graphics card has it. Games that draw through passes keep that in a texture, and one
// picture tells it exactly. Those that draw straight to the canvas don't.
import type { View } from './stage.ts'

/** So many places can be asked for at once. */
const MOST = 8

/** Each place becomes one pixel, with its depth in 24 bits of colour, because a canvas can be read at once. */
const shader = (kind: string) => `
@group(0) @binding(0) var depths: ${kind};
@group(0) @binding(1) var<uniform> places: array<vec4f, ${MOST}>;
@vertex fn whole(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1);
}
@fragment fn write(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let v = u32(clamp(textureLoad(depths, vec2i(places[u32(at.x)].xy), 0), 0, 1) * 16777215);
  return vec4f(vec3f(vec3u(v >> 16, (v >> 8) & 255, v & 255)) / 255, 1);
}`

interface Reader {
  canvas: OffscreenCanvas
  context: GPUCanvasContext
  paper: OffscreenCanvasRenderingContext2D
  places: GPUBuffer
  pipelines: Map<string, GPURenderPipeline>
}
const readers = new WeakMap<GPUDevice, Reader>()

function readerOf(device: GPUDevice): Reader {
  let reader = readers.get(device)
  if (reader) return reader
  const canvas = new OffscreenCanvas(MOST, 1)
  const context = canvas.getContext('webgpu') as GPUCanvasContext
  context.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' })
  const paper = new OffscreenCanvas(MOST, 1).getContext('2d', { willReadFrequently: true })!
  const places = device.createBuffer({
    size: MOST * 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  reader = { canvas, context, paper, places, pipelines: new Map() }
  readers.set(device, reader)
  return reader
}

/** The depths in the last picture of a scene at some places of it, from (0, 0) at the top left to (1, 1), just as the
 *  camera's lens gives them. Nothing for a place outside of the picture. */
export function depthsAt(view: View, places: [number, number][]): (number | undefined)[] | undefined {
  try {
    return read(view, places)
  } catch {
    // The card is gone, or this page gets no more canvases of its kind.
    return
  }
}

function read({ renderer, target }: View, places: [number, number][]): (number | undefined)[] | undefined {
  const { backend, logarithmicDepthBuffer } = renderer as unknown as {
    backend?: { device?: GPUDevice; get(o: unknown): { texture?: GPUTexture } }
    logarithmicDepthBuffer?: boolean
  }
  const kept = (target as { depthTexture?: unknown } | null)?.depthTexture
  const device = backend?.device
  if (!kept || !device || logarithmicDepthBuffer || places.length > MOST) return
  const { texture } = backend.get(kept)
  if (!texture?.format.startsWith('depth') || !(texture.usage & GPUTextureUsage.TEXTURE_BINDING)) return
  const { canvas, context, paper, places: buffer, pipelines } = readerOf(device)
  const kind = texture.sampleCount > 1 ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'
  let pipeline = pipelines.get(kind)
  if (!pipeline) {
    const module = device.createShaderModule({ code: shader(kind) })
    pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format: 'rgba8unorm' }] },
    })
    pipelines.set(kind, pipeline)
  }
  const { width, height } = texture
  const pixel = (share: number, size: number) => Math.min(size - 1, Math.max(0, Math.floor(share * size)))
  device.queue.writeBuffer(
    buffer,
    0,
    new Float32Array(places.flatMap(([x, y]) => [pixel(x, width), pixel(y, height), 0, 0])),
  )
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      {
        binding: 0,
        resource: texture.createView({
          aspect: 'depth-only',
          dimension: '2d',
          baseMipLevel: 0,
          mipLevelCount: 1,
          baseArrayLayer: 0,
          arrayLayerCount: 1,
        }),
      },
      { binding: 1, resource: { buffer } },
    ],
  })
  const work = device.createCommandEncoder()
  const pass = work.beginRenderPass({
    colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
  })
  pass.setPipeline(pipeline)
  pass.setBindGroup(0, group)
  pass.draw(3)
  pass.end()
  device.queue.submit([work.finish()])
  paper.drawImage(canvas, 0, 0)
  const { data } = paper.getImageData(0, 0, MOST, 1)
  const inside = ([x, y]: [number, number]) => x >= 0 && x < 1 && y >= 0 && y < 1
  return places.map((p, i) =>
    inside(p) ? (data[i * 4]! * 65536 + data[i * 4 + 1]! * 256 + data[i * 4 + 2]!) / 16777215 : undefined,
  )
}
