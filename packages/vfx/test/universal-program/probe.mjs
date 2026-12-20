import { customPorts } from '../../src/webgpu/materials/index.ts'

// Every dynamic control can change a pixel in this probe. Imported defaults
// and texture transforms are also checked against every unmodified appearance.
export function allFeatures(shell) {
  const full = structuredClone(shell)
  full.id = 'AllFeatures'
  full.ports = customPorts(true)
  full.textures.dissolve = full.textures.distort
  full.dissolve = {
    scale: [1, 1],
    offset: [0, 0],
    scroll: [0, 0],
    amount: 0.28,
    softness: 0.12,
    direction: 0.38,
    byAlpha: false,
    edgeColor: [2, 0.5, 0.15],
    edgeWidth: 0.08,
  }
  full.softDistance = 1
  full.blend = 'over'
  return full
}
