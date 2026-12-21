import { families } from '../../examples/presets/index.ts'

/** All terms must match. Preserve catalog order for equally relevant results. */
export function searchPresets(query: string) {
  const terms = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))]
  return Object.entries(families)
    .flatMap(([family, group]) =>
      group.map(({ id, tags, params, duration, createBatch }) => ({
        id,
        tags,
        params,
        duration,
        batch: !!createBatch,
        source: 'examples/presets/' + family + '.ts',
        family,
      })),
    )
    .flatMap(record => {
      const id = record.id.toLowerCase()
      const words = [id, record.family, ...record.tags.map(tag => tag.toLowerCase())]
      let rank = 0
      for (const term of terms) {
        if (!words.some(word => word.includes(term))) return []
        rank += term === id ? 3 : words.includes(term) ? 2 : 1
      }
      return [{ rank, record }]
    })
    .sort((a, b) => b.rank - a.rank)
    .map(({ record }) => record)
}
