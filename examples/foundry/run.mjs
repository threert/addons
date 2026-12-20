import { link } from '@threert/authoring/link'
import { VfxPlayer } from '@threert/vfx'
import library from './foundry.library.json' with { type: 'json' }
import { furnace } from './host.ts'

export function runFoundry() {
  const { effects } = link(library)
  const player = new VfxPlayer()
  try {
    const pair = player.play(effects.get('HeatedPair'), { data: { fields: [furnace(-0.75)] } })
    function gains() {
      const { data, bursts } = pair.frame
      return [0, 1].map(i => data.particle(bursts[0], i).materials.main.gain)
    }

    player.update(0.5)
    const left = gains()
    pair.data.setFields([furnace(0.75)])
    player.update(0.5)
    return [left, gains()]
  } finally {
    player.dispose()
  }
}

if (import.meta.main) {
  const [before, after] = runFoundry()
  console.table(
    [before, after].map(([left, right], step) => ({
      seconds: (step + 1) * 0.5,
      left: left.toFixed(3),
      right: right.toFixed(3),
    })),
  )
}
