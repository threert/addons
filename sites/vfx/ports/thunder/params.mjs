export default {
  thunder: [
    { id: 'indicatorRadius', label: 'Target ring radius', min: 2, max: 7, step: 0.1, value: 4.5, unit: 'm' },
    { id: 'boltWidth', label: 'Bolt width', min: 0.4, max: 2.4, step: 0.05, value: 1, unit: '×' },
    { id: 'branchIntensity', label: 'Branch brightness', min: 0, max: 2.5, step: 0.05, value: 1, unit: '×' },
    { id: 'coronaIntensity', label: 'Blue corona', min: 0, max: 2.5, step: 0.05, value: 1, unit: '×' },
    { id: 'sparkIntensity', label: 'Spark brightness', min: 0, max: 3, step: 0.1, value: 1, unit: '×' },
    { id: 'dustDensity', label: 'Dust density', min: 0, max: 2, step: 0.05, value: 1, unit: '×' },
    { id: 'scarLife', label: 'Crater cooling time', min: 1, max: 10, step: 0.1, value: 5.6, unit: 's' },
  ],
}
