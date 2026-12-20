import {
  compileEffect,
  VfxPlayer,
  type EffectDefinition,
  type Vec3,
  type Attribute,
  type EmitterData,
} from '../../src/index.ts'

// Exercised by tsc --noEmit, including the explicitly invalid calls.
function contracts(player: VfxPlayer) {
  const effect = {
    id: 'Typed',
    layers: { orb: { type: 'mesh' } },
    timeline: { orb: { kind: 'window', duration: 1, layer: 'orb' } },
    data: {
      fields: { wind: 'vec3', heat: 'float' },
      tables: { style: { color: 'vec3', size: 'float' } },
      channels: {
        impacts: { capacity: 4, lifetime: 1, overflow: 'error', fields: { id: 'uint', at: 'vec3' } },
      },
    },
  } satisfies EffectDefinition
  const program = compileEffect(effect)
  const tables = { style: [{ color: [0, 1, 0] as Vec3, size: 1 }] }
  const play = player.play(program, {
    data: {
      tables,
      fields: [
        { field: 'wind', id: 'a', position: [0, 1, 0], radius: 1, value: [0, 0, 1] },
        { field: 'heat', id: 'b', position: [0, 1, 0], radius: 1, value: 1 },
      ],
    },
  })
  const runtime = play.data!
  runtime.send('impacts', { id: 'touch', source: 'left', data: { id: 42, at: [1, 0, 0] } })
  const field: Vec3 = runtime.read('impacts')[0].data.at
  const scalar: number = runtime.table('style')[0].size
  runtime.setFields([{ field: 'wind', id: 'a', position: field, radius: scalar, value: field }])

  // @ts-expect-error A required external table is missing.
  player.play(program)
  // @ts-expect-error A column is missing.
  player.play(program, { data: { tables: { style: [{ color: field }] } } })
  // @ts-expect-error Wrong table name.
  player.play(program, { data: { tables: { other: [] } } })
  player.play(program, {
    // @ts-expect-error Vector field needs a vector value.
    data: { tables, fields: [{ field: 'wind', id: 'v', radius: 1, position: field, value: 1 }] },
  })
  // @ts-expect-error Scalar field needs a scalar value.
  runtime.setFields([{ field: 'heat', id: 't', radius: 1, position: field, value: field }])
  // @ts-expect-error Missing required message field.
  runtime.send('impacts', { id: 'touch', source: 'left', data: { at: [0, 0, 0] } })
  // @ts-expect-error Wrong message field type.
  runtime.send('impacts', { id: 'touch', source: 'left', data: { id: field, at: 42 } })
  // @ts-expect-error Unknown channel.
  runtime.send('other', { id: 'touch', source: 'left', data: { id: 42, at: [0, 0, 0] } })
  // @ts-expect-error Table values are immutable.
  runtime.table('style')[0].color[0] = 0
  // @ts-expect-error Channel entries are immutable.
  runtime.read('impacts')[0].data.id = 2
  // @ts-expect-error Unknown column.
  runtime.table('style')[0].position
  // @ts-expect-error Unknown channel on read.
  runtime.read('missing')
  // @ts-expect-error A field declaration cannot produce an unsigned integer.
  const bad: EffectDefinition = { id: 'Broken', data: { fields: { amount: 'uint' } } }
  // @ts-expect-error A float attribute cannot be initialized from a vector literal.
  const invalid: Attribute = { type: 'float', init: [0, 1, 0] }
  // @ts-expect-error Offsets require vectors and gain requires a scalar.
  const wrong: EmitterData = { outputs: { offset: 1, gain: { particle: 'position' } } }
  return { bad, invalid, wrong }
}
void contracts
