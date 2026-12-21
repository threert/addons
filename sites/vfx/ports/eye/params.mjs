export default {
  eye: [
    { id: 'funnelRadius', label: 'Funnel radius', min: 0.7, max: 1.3, step: 0.05, value: 1, unit: '×' },
    { id: 'windSpeed', label: 'Wind rotation', min: 0.6, max: 1.5, step: 0.05, value: 1, unit: '×' },
    {
      id: 'cloudDensity',
      label: 'Storm cloud density',
      min: 0.25,
      max: 1.75,
      step: 0.05,
      value: 1,
      unit: '×',
    },
    { id: 'coreHeat', label: 'Flame intensity', min: 0.2, max: 1.8, step: 0.05, value: 1, unit: '×' },
    { id: 'cinderSize', label: 'Cinder size', min: 0, max: 2, step: 0.1, value: 1, unit: '×' },
    { id: 'scarRadius', label: 'Scorch radius', min: 0.5, max: 2, step: 0.05, value: 1, unit: '×' },
    { id: 'airDistortion', label: 'Air refraction', min: 0, max: 1.5, step: 0.05, value: 1, unit: '×' },
  ],
}
