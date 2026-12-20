/** Authoring and runtime read the same immutable descriptors, without loading generated schemas. */
import { fabricDescriptor } from './descriptors/fabric.ts'
import { skinDescriptor } from './descriptors/skin.ts'
import { lavaDescriptor } from './descriptors/lava.ts'
import { rockDescriptor } from './descriptors/rock.ts'
import { dissolveDescriptor } from './descriptors/dissolve.ts'
import { energyDescriptor } from './descriptors/energy.ts'
import { crystalDescriptor } from './descriptors/crystal.ts'

export const catalog = Object.freeze([
  lavaDescriptor,
  rockDescriptor,
  dissolveDescriptor,
  energyDescriptor,
  crystalDescriptor,
  fabricDescriptor,
  skinDescriptor,
] as const)
export const INSTANCE_FORMAT = 'threert.material-instance/1' as const
