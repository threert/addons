export default {
  blade: [
    { id: 'bladeScale', label: 'Blade radius', min: 0.65, max: 1.45, step: 0.05, value: 1, unit: '×' },
    { id: 'tipBend', label: 'Extra tip bend', min: -40, max: 45, step: 1, value: 0, unit: '°' },
    { id: 'spinRate', label: 'Spin speed', min: 0.1, max: 1.5, step: 0.05, value: 1, unit: '×' },
    { id: 'edgeGlow', label: 'Edge glow', min: 0, max: 2.5, step: 0.05, value: 1, unit: '×' },
    { id: 'sweepLength', label: 'Afterimage length', min: 0, max: 1.6, step: 0.05, value: 1, unit: '×' },
    { id: 'vortexLift', label: 'Wind ribbon height', min: 0.1, max: 2.5, step: 0.05, value: 1, unit: '×' },
    { id: 'moteDensity', label: 'Mote density', min: 0, max: 2.5, step: 0.1, value: 1, unit: '×' },
    { id: 'slashReach', label: 'Final slash reach', min: 0.4, max: 1.6, step: 0.05, value: 1, unit: '×' },
    { id: 'pressure', label: 'Impact distortion', min: 0, max: 1.5, step: 0.05, value: 1, unit: '×' },
  ],
}
