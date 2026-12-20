import * as T from 'three/webgpu'
import {
  cameraViewMatrix,
  float,
  modelWorldMatrixInverse,
  positionView,
  positionWorld,
  uv,
  varying,
  vec4,
} from 'three/tsl'
import { check, child } from '../../error.ts'
import { outputPath } from '../../renderers/index.ts'
import type { StatelessLayer } from '../../stateless/plan.ts'
import type { EffectProgram, ParticleOutput } from '../../types.ts'
import type { StaticResources } from '../assets.ts'
import { deviceLimits } from '../backend.ts'
import { atlas } from '../bindings/atlas.ts'
import { describe } from '../bindings/layout.ts'
import { copyVertices, finishVaryings, meshStreams } from '../bindings/streams.ts'
import type { RendererOptions } from '../contracts.ts'
import { drawAppearance } from '../lifecycle/sprite.ts'
import { claimMaterial, viewOf } from '../material-view.ts'
import { preflightMaterial, surfaceContext } from '../output.ts'
import { releaseDrawResources } from '../release.ts'
import { drawNodes } from './nodes.ts'

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b, k) && same(Reflect.get(a, k), Reflect.get(b, k)))
  )
}

type Options = Pick<RendererOptions, 'sceneColor' | 'sampleSceneDepth'> & {
  program: EffectProgram
  assets: StaticResources
  renderer: T.WebGPURenderer
}

export function buildDraw(
  layer: StatelessLayer,
  name: string,
  output: ParticleOutput,
  buffer: T.StorageBufferAttribute,
  clock: T.Node<'uint'>,
  options: Options,
  selected?: T.Node<'uint'>,
  reserved?: T.Mesh<T.InstancedBufferGeometry, T.NodeMaterial>,
) {
  const { assets, renderer, program: effect } = options
  const path = outputPath(child('/layers', layer.key) + '/settings', name)
  const program = assets.programs.get(output.material)
  check(
    program && same(program.spec, effect.materialPlan?.specs[output.material]),
    path + '/material',
    'missing or incompatible program ' + output.material,
  )
  const { spec } = program
  const source = output.shape.kind === 'mesh' ? assets.meshes.get(output.shape.mesh) : assets.quad
  check(source, path + '/shape/mesh', 'missing particle geometry')
  preflightMaterial(spec, output.shape.kind, source, options, path + '/material', output.bindings, true)
  const limits = deviceLimits(renderer)!
  const layout = describe(program, output)
  const table = atlas({ first: 0, layouts: [layout] }, limits.maxTextureDimension2D)
  const geometry = new T.InstancedBufferGeometry(),
    surface = surfaceContext()
  let appearance: ReturnType<typeof drawAppearance> | undefined, material: T.NodeMaterial | undefined
  function dispose() {
    releaseDrawResources([geometry, material, table, surface, appearance])
  }
  try {
    geometry.setIndex(source.index!.clone())
    copyVertices(source, geometry, spec)
    geometry.instanceCount = 1
    const { nodes, parameters } = drawNodes(layer, output, buffer, clock, selected)
    const values: T.Node<'float'>[] = []
    for (const slot of layout.dynamic) {
      if (slot.param) {
        const v = parameters.get(slot.param)!
        values.push(v.x)
        if (slot.width === 3) values.push(v.y, v.z)
      } else {
        const source = output.bindings![slot.key]
        check(
          typeof source === 'object' && 'components' in source,
          path + '/bindings',
          'expected packed material components',
        )
        for (const lane of source.components) {
          if (typeof lane === 'number') values.push(float(lane))
          else {
            check('param' in lane, path + '/bindings', 'expected a parameter')
            values.push(parameters.get(lane.param)!.x)
          }
        }
      }
    }
    const phase = nodes.cycle?.x ?? nodes.age.div(nodes.lifetime).saturate()
    const step = float(1 / layer.hz)
    const previous = nodes.cycle
      ? phase.sub(step.div(nodes.cycle.y)).max(0)
      : nodes.age.sub(step).div(nodes.lifetime).saturate()
    const ports = table.graph(phase, float(0), { nodes: values }, previous)
    const streams = meshStreams(geometry, spec)
    appearance = drawAppearance(layer.emitter.settings, output, nodes, phase, streams?.uv ?? uv())
    const { position: p, normal: n, localUV, color: tint, transform } = appearance
    const varyings: Record<string, T.Node> = Object.create(null)
    const displaced =
      program.vertex?.({
        inputs: ports.vertex,
        streams: streams?.vertex,
        varyings,
        ...transform,
        position: p,
        normal: n,
        view: viewOf(p),
        uv: localUV,
        time: nodes.time,
        tint,
        depth: cameraViewMatrix.mul(vec4(p, 1)).z.negate(),
      }) ?? p
    // Shorter random lifetimes stay in the batch but all their corners
    // coincide, including after an authored vertex displacement.
    const position = nodes.age.lessThan(nodes.lifetime).select(displaced, nodes.position)
    finishVaryings(varyings, table, output.shape.kind, limits.maxInterStageShaderVariables - 1, true)
    material = claimMaterial(
      program.create({
        inputs: ports.fragment,
        streams: streams?.fragment,
        varyings,
        position: positionWorld,
        normal: varying(n).normalize(),
        view: viewOf(positionWorld),
        time: varying(nodes.time),
        uv: varying(localUV),
        tint: varying(tint),
        depth: positionView.z.negate(),
        ...surface.inputs(spec, options),
      }),
      spec,
    )
    material.positionNode = modelWorldMatrixInverse.mul(vec4(position, 1)).xyz
    const mesh = reserved ?? new T.Mesh(geometry, material)
    if (reserved) {
      mesh.geometry = geometry
      mesh.material = material
    }
    mesh.name = 'Stateless ' + layer.key + ' / ' + name
    mesh.userData.vfx = {
      effect: effect.definition.id,
      layer: layer.key,
      output: name,
      material: output.material,
    }
    mesh.frustumCulled = false
    mesh.renderOrder = spec.render.queue
    return { mesh, dispose }
  } catch (error) {
    return releaseDrawResources([dispose], error)
  }
}
