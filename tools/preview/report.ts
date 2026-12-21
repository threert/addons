export type Counts = { draws: number; triangles: number }
export type LayerSample = Counts & { updateMs?: number }
export type Sample = Counts & {
  updateMs: number
  renderMs: number
  gpuMs: number | null
  layers?: Record<string, LayerSample>
}

export function distribution(values: readonly number[]) {
  if (!values.length || values.some(x => !Number.isFinite(x) || x < 0)) throw Error('Invalid preview sample')
  const sorted = [...values].sort((a, b) => a - b)
  return {
    avg: values.reduce((a, b) => a + b, 0) / values.length,
    p95: sorted[Math.ceil(values.length * 0.95) - 1],
    peak: sorted[sorted.length - 1],
  }
}

export function summarize(frames: Sample[]) {
  const counts = (samples: Counts[]) => ({
    draws: distribution(samples.map(s => s.draws)),
    triangles: distribution(samples.map(s => s.triangles)),
  })
  const layers = Object.keys(frames[0]?.layers ?? {}).map(name => {
    const rows = frames.map(frame => frame.layers![name])
    return {
      name,
      ...counts(rows),
      updateMs: rows.every(s => s.updateMs !== undefined)
        ? distribution(rows.map(s => s.updateMs!))
        : undefined,
    }
  })
  return {
    frames: frames.length,
    updateMs: distribution(frames.map(s => s.updateMs)),
    renderMs: distribution(frames.map(s => s.renderMs)),
    gpuMs: frames.every(s => s.gpuMs !== null) ? distribution(frames.map(s => s.gpuMs!)) : null,
    ...counts(frames),
    layers,
  }
}

export function formatPreview(result: ReturnType<typeof summarize> & { width: number; height: number }) {
  const lines = [
    'WebGPU   ' + result.width + '×' + result.height + '   ' + result.frames + ' frames',
    'Metric'.padEnd(19) + 'Avg'.padStart(12) + 'P95'.padStart(12) + 'Peak'.padStart(12),
  ]
  const row = (label: string, stats: ReturnType<typeof distribution> | null, count = false) => {
    const cells = stats
      ? [stats.avg.toFixed(2), stats.p95.toFixed(count ? 0 : 2), stats.peak.toFixed(count ? 0 : 2)]
      : ['n/a', 'n/a', 'n/a']
    lines.push(label.padEnd(19) + cells.map(x => x.padStart(12)).join(''))
  }
  row('CPU update (ms)', result.updateMs)
  row('CPU render (ms)', result.renderMs)
  row('GPU passes (ms)', result.gpuMs)
  row('Draw calls', result.draws, true)
  row('Triangles', result.triangles, true)
  for (const layer of result.layers) {
    lines.push('[' + layer.name + ']')
    if (layer.updateMs) row('CPU update (ms)', layer.updateMs)
    row('Draw calls', layer.draws, true)
    row('Triangles', layer.triangles, true)
  }
  return lines.join('\n')
}
