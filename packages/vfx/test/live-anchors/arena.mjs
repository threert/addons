// A deterministic nonuniform swing with rotations, translations and scaled poses.
export function arena() {
  const rows = Array.from({ length: 176 }, (_, i) => {
    const t = i / 60,
      angle = 2.8 * Math.sin(t * 5),
      s = Math.sin(angle * 0.5)
    return {
      time: Math.round(t * 1e6) / 1e6,
      position: [Math.sin(2 * t), 1 + Math.cos(3 * t) * 0.2, Math.cos(t) * 0.3],
      rotation: [s * Math.sin(t), s * Math.cos(t), 0, Math.cos(angle * 0.5)],
      scale: [1, 1 + 0.1 * Math.cos(5 * t), 1 + 0.2 * Math.sin(2 * t)],
    }
  })
  return { rows, tip: [0.05, -0.07, -0.76] }
}
