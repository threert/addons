import { createParticlePool } from '../../src/webgpu/pool/index.ts'
import { type Audit, check } from './audit.ts'

/** A native render pass can consume the live stream directly.
 * The first four counter words feed drawIndirect. */
export async function nativeDraw(device: GPUDevice, audit: Audit) {
  const pool = await createParticlePool(device, {
    capacity: 8,
    attributes: { color: { type: 'vec3', init: { particle: 'tint' } } },
    outputs: { offset: [0.5, 0, 0] },
  })
  const target = device.createTexture({
    format: 'rgba8unorm',
    size: [64, 32],
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  })
  const pixels = device.createBuffer({
    size: 256 * 32,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
  try {
    const layout = pool.layout
    const module = device.createShaderModule({
      code: `
      @group(0) @binding(0) var<storage,read> rows:array<vec4f>;
      struct V { @builtin(position) p:vec4f, @location(0) color:vec3f, }
      @vertex fn corners(@builtin(vertex_index) j:u32,@builtin(instance_index) i:u32)->V {
        let corner=array<vec2f,6>(vec2f(-1.,-1.),vec2f(1.,-1.),vec2f(-1.,1.),
                                  vec2f(1.,-1.),vec2f(1.,1.),vec2f(-1.,1.));
        let at=i*${layout.stride / 16}u;
        let center=rows[at].xy;
        let extra=rows[at+${layout.offsetSize / 16}u];
        let pos=center+extra.xy+corner[j]*extra.w;
        return V(vec4f(pos,0.,1.),rows[at+${layout.attributes.color.offset / 16}u].xyz);
      }
      @fragment fn shade(v:V)->@location(0) vec4f { return vec4f(v.color,1.); }
    `,
    })
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'corners' },
      fragment: { module, entryPoint: 'shade', targets: [{ format: 'rgba8unorm' }] },
    })
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: pool.buffers.particles } }],
    })
    pool.emit({
      count: 1,
      position: [-1, 0, 0],
      velocity: [0, 0, 0],
      lifetime: 1,
      tint: [0.5, 0.1, 0.2],
      size: 0.18,
    })
    pool.emit({
      count: 1,
      position: [0, 0, 0],
      velocity: [0, 0, 0],
      lifetime: 1,
      tint: [0.1, 0.9, 0.7],
      size: 0.18,
    })
    audit.submit(pool, 0)
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: target.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
      ],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bind)
    pass.drawIndirect(pool.buffers.indirect, 0)
    pass.end()
    encoder.copyTextureToBuffer({ texture: target }, { buffer: pixels, bytesPerRow: 256 }, [64, 32])
    device.queue.submit([encoder.finish()])
    await pixels.mapAsync(GPUMapMode.READ)
    const data = new Uint8Array(pixels.getMappedRange())
    const sample = (x: number) => Array.from(data.slice(16 * 256 + x * 4, 16 * 256 + x * 4 + 4))
    const left = sample(16),
      right = sample(48)
    check(
      left[0] >= 127 && left[1] <= 26 && right[1] >= 229 && right[2] >= 178 && sample(32)[3] === 0,
      'Native draw did not use the live particle stream',
    )
    return { left, right }
  } finally {
    target.destroy()
    pixels.destroy()
    pool.dispose()
  }
}
