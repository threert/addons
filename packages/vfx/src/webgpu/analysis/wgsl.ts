import { check } from '../../error.ts'
import type { ShaderStageCost } from '../../analysis/shaders.ts'

// WGSL permits nested block comments. Leave a separator at every comment
// boundary so identifiers on either side cannot form a new function name.
function uncomment(source: string) {
  const parts: string[] = []
  let depth = 0,
    start = 0
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '/' && source[i + 1] === '*') {
      if (depth++ === 0) parts.push(source.slice(start, i))
      i++
    } else if (depth > 0 && source[i] === '*' && source[i + 1] === '/') {
      i++
      if (--depth === 0) start = i + 1
    } else if (depth === 0 && source[i] === '/' && source[i + 1] === '/') {
      parts.push(source.slice(start, i))
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++
      start = i
    }
  }
  check(depth === 0, '/wgsl', 'unterminated comment')
  parts.push(source.slice(start))
  return parts.join(' ')
}

const utf8 = new TextEncoder()
/** Inspect submitted WGSL, excluding comments from the lexical counters.
 * No driver disassembly, invocation counts or generated source are retained. */
export function inspectWgsl(stage: ShaderStageCost['stage'], source: string): ShaderStageCost {
  check(stage === 'vertex' || stage === 'fragment', '/wgsl/stage', 'expected vertex or fragment')
  check(typeof source === 'string' && source.length > 0, '/wgsl', 'expected WGSL source')
  const code = uncomment(source)
  const count = (pattern: RegExp) => code.match(pattern)?.length ?? 0
  const textureSamples = count(/\btextureSample(?:Bias|Level|Grad|Compare(?:Level)?|BaseClampToEdge)?\s*\(/g)
  const textureGathers = count(/\btextureGather(?:Compare)?\s*\(/g)
  const textureLoads = count(/\btextureLoad\s*\(/g)
  return Object.freeze({
    stage,
    bytes: utf8.encode(source).byteLength,
    bindings: count(/@binding\s*\(/g),
    textures: count(/\bvar\s+\p{XID_Continue}+\s*:\s*texture_/gu),
    samplers: count(/\bvar\s+\p{XID_Continue}+\s*:\s*sampler(?:_comparison)?\b/gu),
    uniforms: count(/\bvar\s*<\s*uniform\b/g),
    storageBuffers: count(/\bvar\s*<\s*storage\b/g),
    textureSamples,
    textureGathers,
    textureLoads,
    textureReads: textureSamples + textureGathers + textureLoads,
    derivatives: count(/\b(?:dpdx|dpdy|fwidth)(?:Fine|Coarse)?\s*\(/g),
    discards: count(/\bdiscard\b/g),
    loops: count(/\b(?:for|loop|while)\b/g),
    branches: count(/\b(?:if|switch)\b/g),
  })
}
