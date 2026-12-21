import flight from './Flight.behaviors.json' with { type: 'json' }

export function stacks() {
  const cruise = { kind: 'stack', combine: 'average', use: ['shoal', { module: 'roost', weight: 2 }] }
  const climb = { kind: 'stack', combine: 'sum', use: ['cruise', 'updraft', 'avoidStem'], maxAcceleration: 4 }
  const skim = { kind: 'stack', combine: 'average', use: ['cruise', 'glide', 'shoal'] }
  return {
    ...flight,
    modules: { ...flight.modules, cruise, climb, skim },
    programs: {
      run: {
        capacity: 128,
        maxSpeed: 4,
        maxAcceleration: 10,
        use: ['climb', { module: 'skim', weight: 1.75 }],
      },
      glide: { capacity: 128, maxSpeed: 3, maxAcceleration: 6, use: ['skim'] },
    },
  }
}

// A saturated branch with repeated links has a large but finite f32 result.
// A naive length() on its unscaled vector would overflow.
export function amplified() {
  const modules = {
    push: {
      kind: 'surface',
      point: [0, 0, 0],
      normal: [1, 0, 0],
      height: 10000,
      stiffness: 10000,
      damping: 0,
    },
  }
  const boost = module => Array.from({ length: 16 }, () => ({ module, weight: 16 }))
  let last = 'push'
  for (let n = 0; n < 6; n++) {
    modules['boost' + n] = { kind: 'stack', combine: 'sum', use: boost(last) }
    last = 'boost' + n
  }
  return {
    format: 'threert.behaviors/1',
    id: 'Thrust',
    modules,
    programs: { run: { capacity: 128, maxSpeed: 8, maxAcceleration: 6, use: boost(last) } },
  }
}
