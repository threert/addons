import type { z } from 'zod'
import type {
  materialPresetSchema,
  materialInstanceSchema,
  MaterialPreset,
  MaterialInstance,
} from '../src/material.ts'

const lava: MaterialPreset = { type: 'LavaMaterial@1', inputs: { temperature: 0.8 } }
const fabric: MaterialPreset = { type: 'FabricMaterial@1', inputs: { preset: 'lace', tint: [0, 0.2, 1] } }
const instance: MaterialInstance = {
  format: 'threert.material-instance/1',
  base: lava,
  layers: [{ id: 'bright', inputs: { crackWidth: 0.1 } }],
}
const inputPreset: z.input<typeof materialPresetSchema> = fabric
const inputInstance: z.input<typeof materialInstanceSchema> = instance
void [inputPreset, inputInstance]

// @ts-expect-error A preset belongs to one versioned family.
const unknown: MaterialPreset = { type: 'LavaMaterial', inputs: {} }
// @ts-expect-error Energy gain is not a lava input.
const mixed: MaterialPreset = { type: 'LavaMaterial@1', inputs: { gain: 1 } }
// @ts-expect-error Fabric enum values come from the descriptor variants.
const invented: MaterialPreset = { type: 'FabricMaterial@1', inputs: { preset: 'unlisted' } }
// @ts-expect-error Linear RGB has exactly three components.
const badTint: MaterialPreset = { type: 'FabricMaterial@1', inputs: { tint: [0, 1] } }
// @ts-expect-error Layers are typed against their base family.
const badLayer: MaterialInstance = {
  format: 'threert.material-instance/1',
  base: lava,
  layers: [{ id: 'a', inputs: { gain: 1 } }],
}
void [unknown, mixed, invented, badTint, badLayer]
