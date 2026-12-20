import type { MaterialStream, MaterialProgramSpec } from './ports.ts'

export function streamIssues(streams: readonly MaterialStream[] = []) {
  const issues: { index: number; field: 'attribute' | 'type'; message: string }[] = []
  const names = new Set<string>()
  for (const [index, { attribute, type }] of streams.entries()) {
    if (names.has(attribute))
      issues.push({ index, field: 'attribute', message: 'Duplicate mesh stream ' + attribute })
    if (/^fx(?:Center|Velocity|Rotation|Size|Tint|Config|Scale|RawUV|Material\d+|Vertex\d+)$/.test(attribute))
      issues.push({ index, field: 'attribute', message: 'Reserved instance attribute ' + attribute })
    if (/^uv\d+$/.test(attribute) && !/^uv[1-7]$/.test(attribute))
      issues.push({ index, field: 'attribute', message: 'Use uv for UV0, then uv1 through uv7' })
    names.add(attribute)
    const required =
      attribute === 'color' || attribute === 'tangent'
        ? 'vec4'
        : attribute === 'position' || attribute === 'normal'
          ? 'vec3'
          : undefined
    if (required && required !== type)
      issues.push({ index, field: 'type', message: attribute + ' requires ' + required })
    if (/^uv[1-7]?$/.test(attribute) && type === 'float')
      issues.push({ index, field: 'type', message: attribute + ' requires two to four components' })
  }
  return issues
}

/** Scene programs use the same portable description in every host. */
export function domainIssues(spec: MaterialProgramSpec) {
  const issues: { path: string[]; message: string }[] = []
  const { domain, requirements: r, render } = spec
  if (!domain || domain === 'surface') return issues
  function need(ok: unknown, path: string, message: string) {
    if (!ok) issues.push({ path: path.split('/'), message })
  }
  need(r.lighting === 'unlit', 'requirements/lighting', 'Scene materials require unlit shading')
  need(!render.depthWrite, 'render/depthWrite', 'Scene materials cannot write depth')
  need(render.colorWrite, 'render/colorWrite', 'Scene materials must write color')
  need(r.semantics.includes('screenUV'), 'requirements/semantics', 'Scene materials require screenUV')
  if (domain === 'distortion') {
    need(r.sceneColor, 'requirements/sceneColor', 'Distortion samples scene color')
    need(r.sceneDepth, 'requirements/sceneDepth', 'Distortion samples scene depth')
    need(r.semantics.includes('eyeDepth'), 'requirements/semantics', 'Distortion requires eyeDepth')
    return issues
  }
  need(
    r.outputs.length === 1 && r.outputs[0] === 'mesh',
    'requirements/outputs',
    'Screen and decal materials require a projection mesh',
  )
  need(!r.streams, 'requirements/streams', 'Projection geometry has no custom mesh streams')
  need(!r.customVaryings, 'requirements/customVaryings', 'Projection geometry has no custom interpolators')
  need(render.displacement === 0, 'render/displacement', 'Projection geometry does not support displacement')
  for (const [key, p] of Object.entries(spec.textures ?? {}))
    if (p.stage !== 'fragment')
      issues.push({ path: ['textures', key, 'stage'], message: 'Projection textures are fragment-only' })
  for (const [key, p] of Object.entries(spec.parameters))
    if (p.stage !== 'fragment')
      issues.push({ path: ['parameters', key, 'stage'], message: 'Projection inputs are fragment-only' })
  need(
    r.attributes.length === 1 && r.attributes[0] === 'position',
    'requirements/attributes',
    'Projection geometry only provides position',
  )
  if (domain === 'screen') {
    need(render.depthTest === 'always', 'render/depthTest', 'Screen materials must pass the depth test')
    need(render.side !== 'back', 'render/side', 'Screen triangles face the camera')
    if (r.semantics.some(s => s === 'worldPosition' || s === 'worldNormal' || s === 'eyeDepth'))
      need(r.sceneDepth, 'requirements/sceneDepth', 'Reconstructing receiver geometry requires scene depth')
  }
  if (domain === 'decal') need(r.sceneDepth, 'requirements/sceneDepth', 'Decals sample scene depth')
  return issues
}
