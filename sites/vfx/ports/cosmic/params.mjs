// Individual multipliers leave the recorded timing and world anchors intact.
const ratio = (id, label, min, max) => ({ id, label, min, max, step: 0.05, value: 1, unit: '×' })

export default {
  hole: [
    ratio('horizonSize', 'Event horizon radius', 0.75, 1.15),
    ratio('diskGlow', 'Accretion disk glow', 0.2, 1.8),
    ratio('diskSpeed', 'Accretion disk spin', 0.15, 2),
    ratio('rockScale', 'Orbiting rock size', 0.25, 1.8),
    ratio('deflection', 'Gravitational lensing', 0, 1.4),
    ratio('novaSize', 'Collapse cloud radius', 0.65, 1.4),
    ratio('scarGlow', 'Spiral scar glow', 0, 1.8),
  ],
  field: [
    ratio('meteorHeat', 'Meteor heat', 0.25, 1.8),
    ratio('wakeLength', 'Plasma tail length', 0.5, 1.5),
    ratio('wakeGlow', 'Plasma glow', 0.2, 1.9),
    ratio('plumeSize', 'Impact plume radius', 0.65, 1.45),
    ratio('ejectaSpeed', 'Debris launch speed', 0.5, 1.5),
    ratio('craterSize', 'Crater radius', 0.75, 1.35),
    ratio('ashDensity', 'Suspended ash density', 0, 1.65),
  ],
}
