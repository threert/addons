export default {
  scan: [
    { id: 'scanStrength', label: 'Scan overlay', min: 0, max: 1, step: 0.05, value: 1, unit: '×' },
    { id: 'glitchAmount', label: 'Glitch strength', min: 0, max: 1.8, step: 0.05, value: 1, unit: '×' },
    { id: 'gridIntensity', label: 'Grid brightness', min: 0, max: 3, step: 0.1, value: 1, unit: '×' },
    { id: 'sweepRate', label: 'Sweep speed', min: 0.65, max: 2, step: 0.05, value: 1, unit: '×' },
    { id: 'reticleSize', label: 'Lock ring size', min: 0.55, max: 1.45, step: 0.05, value: 1, unit: '×' },
    {
      id: 'trailLength',
      label: 'Projectile trail length',
      min: 0.4,
      max: 2,
      step: 0.05,
      value: 1,
      unit: '×',
    },
    { id: 'burstScale', label: 'Impact size', min: 0.5, max: 1.6, step: 0.05, value: 1, unit: '×' },
  ],
}
