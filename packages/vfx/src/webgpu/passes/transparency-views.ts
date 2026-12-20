import * as T from 'three/webgpu'
import { output, outputStruct, positionView, vec4 } from 'three/tsl'
import { deriveMaterialPass, type MaterialPass } from '../materials/passes.ts'
import { linkedMaterialDomain } from '../material-view.ts'
import { hasTransmission } from './transmission.ts'
import { releaseDrawResources } from '../release.ts'

type Coverage = 'straight' | 'premultiplied'
export type TransparencyQueue = 'base' | Coverage | 'overlay'

/** Physical transmission needs the native viewport copy, opaque effects can
 * still write depth. Non-over blend equations keep their authored behavior. */
export function transparencyQueue(material: T.Material): TransparencyQueue {
  const p = material
  if (!p.transparent || hasTransmission(p) || !p.colorWrite || linkedMaterialDomain(p) === 'distortion')
    return 'base'
  if (!p.depthTest || p.blending === T.NoBlending) return 'overlay'
  if (p.blending === T.NormalBlending) return p.premultipliedAlpha ? 'premultiplied' : 'straight'
  if (
    p.blending === T.CustomBlending &&
    p.blendEquation === T.AddEquation &&
    p.blendDst === T.OneMinusSrcAlphaFactor &&
    (p.blendEquationAlpha ?? p.blendEquation) === T.AddEquation &&
    (p.blendDstAlpha ?? p.blendDst) === T.OneMinusSrcAlphaFactor &&
    (p.blendSrcAlpha ?? p.blendSrc) === T.OneFactor
  ) {
    if (p.blendSrc === T.OneFactor) return 'premultiplied'
    if (p.blendSrc === T.SrcAlphaFactor) return 'straight'
  }
  return 'overlay'
}

/** A single additive blend on both attachments. Summing optical thickness
 * is equivalent to multiplying (1 - alpha), independent of the color weight. */
function accumulation(shaded: T.Node, coverage: Coverage, depthScale: number) {
  const c = vec4(shaded as T.Node<'vec4'>).toVar()
  const a = c.a.clamp().toVar()
  const distance = positionView.z.negate().max(0).div(depthScale)
  const importance = a.mul(0.9).add(0.1).div(distance.add(1))
  // Leave room for HDR and high overlap in half float. The scalar cancels
  // during resolve. A small floor prevents distant color from underflowing.
  const w = importance.mul(importance).max(0.001).mul(0.125).toVar()
  const factor = coverage === 'straight' ? a.mul(w) : a.greaterThan(0).select(w, 0)
  const sum = vec4(c.rgb.mul(factor), a.mul(w))
  const thickness = a
    .oneMinus()
    .max(1 / 1048576)
    .log2()
    .negate()
  return outputStruct(sum, thickness)
}

function wrap(view: T.NodeMaterial, coverage: Coverage, depthScale: number) {
  view.name = 'VFX weighted ' + view.name
  if (view.fragmentNode) {
    // Custom fragment nodes skip NodeMaterial's regular outputNode path.
    // Keep native fog, premultiplication and shader-local discard operations.
    const finish = view.setupOutput.bind(view)
    view.setupOutput = (builder, color) => accumulation(finish(builder, color), coverage, depthScale)
  } else view.outputNode = accumulation(view.outputNode ?? output, coverage, depthScale)
  const key = view.customProgramCacheKey.bind(view)
  view.customProgramCacheKey = () => key() + '|weighted|' + coverage + '|' + depthScale
}

interface Entry {
  pass: MaterialPass
  view?: T.NodeMaterial
  coverage: Coverage
}

/** Cache the owned draw views, never mutate or dispose a host material. */
export function transparencyViews(renderer: T.WebGPURenderer, depthScale: number) {
  const entries = new Map<T.Material, Entry>()
  function select(source: T.Material, coverage: Coverage) {
    let entry = entries.get(source)
    if (!entry || entry.pass.disposed || entry.coverage !== coverage) {
      entry?.pass.dispose()
      const pass = deriveMaterialPass(source, { kind: 'color', renderer })
      entries.set(source, (entry = { pass, coverage }))
    }
    const view = entry.pass.sync()
    if (view !== entry.view) {
      wrap(view, coverage, depthScale)
      entry.view = view
    }
    view.depthWrite = false
    view.blending = T.CustomBlending
    view.blendSrc = view.blendDst = view.blendSrcAlpha = view.blendDstAlpha = T.OneFactor
    view.blendEquation = view.blendEquationAlpha = T.AddEquation
    return view
  }
  return {
    select,
    prune() {
      for (const [source, entry] of entries) if (entry.pass.disposed) entries.delete(source)
    },
    dispose() {
      const passes = Array.from(entries.values(), entry => entry.pass)
      entries.clear()
      releaseDrawResources(passes)
    },
  }
}
