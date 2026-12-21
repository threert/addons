export const clamp = (v: number) => Math.min(1, Math.max(0, v))
export const ease = (t: number) => {
  const a = clamp(t)
  return a * a * (3 - 2 * a)
}
