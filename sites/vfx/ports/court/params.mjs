export default {
  court: [
    { id: 'guardCount', label: 'Orbiting guards', min: 4, max: 15, step: 1, value: 9 },
    { id: 'rainCount', label: 'Falling swords', min: 120, max: 456, step: 8, value: 456 },
    { id: 'rankRadius', label: 'Sky formation radius', min: 0.55, max: 1.4, step: 0.05, value: 1, unit: '×' },
    { id: 'rankSpin', label: 'Formation spin', min: -1.5, max: 1.5, step: 0.1, value: 1, unit: '×' },
    { id: 'trailLength', label: 'Sword trail length', min: 0, max: 2, step: 0.05, value: 1, unit: '×' },
    { id: 'rimeScale', label: 'Greatsword size', min: 0.65, max: 1.35, step: 0.05, value: 1, unit: '×' },
    { id: 'surgeRadius', label: 'Ice surge radius', min: 0.55, max: 1.5, step: 0.05, value: 1, unit: '×' },
  ],
}
