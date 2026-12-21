import type { BsdfTextureReader } from '@threert/materials/programs'

/** Four small bottom-up, nearest-filtered maps with unrelated gradients.
 * B in MetalNormal and FilmNormal is deliberately unrelated to Z. */
export const tiles: Record<string, number[]> = {
  MetalNormal: [150, 136, 0, 255, 114, 143, 73, 255, 122, 117, 22, 255, 145, 112, 1, 255],
  InkRelief: [122, 86, 248, 255, 164, 121, 250, 255, 94, 128, 251, 255, 127, 156, 252, 255],
  FilmNormal: [127, 143, 24, 255, 111, 128, 72, 255, 150, 114, 16, 255, 126, 96, 8, 255],
  Anisotropy: [255, 128, 255, 0, 216, 218, 205, 255, 230, 65, 229, 0, 128, 255, 178, 184],
}
const repeat = (x: number) => Math.floor((x - Math.floor(x)) * 2)
export const sample: BsdfTextureReader = (slot, [x, y]) => {
  const key = (
    { detail: 'MetalNormal', ink: 'InkRelief', waves: 'FilmNormal', brush: 'Anisotropy' } as Record<
      string,
      string
    >
  )[slot]
  const data = tiles[key],
    i = (repeat(x) + 2 * repeat(y)) * 4
  return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, data[i + 3] / 255]
}
