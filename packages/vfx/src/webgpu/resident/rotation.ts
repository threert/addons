import { wgsl } from 'three/tsl'
import { pairKernel } from '../pool/analytic.ts'

export const rotation = wgsl(pairKernel)
