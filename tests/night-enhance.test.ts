import { beforeAll, describe, expect, it, vi } from 'vitest'

/** 19/12: Gate-out at night — dim / grainy frames get a second, enhanced look (lib/nightEnhance) */
beforeAll(() => {
  if (typeof (globalThis as { ImageData?: unknown }).ImageData === 'undefined') {
    class ImageDataPoly { data: Uint8ClampedArray; width: number; height: number
      constructor(a: number | Uint8ClampedArray, b: number, c?: number) {
        if (typeof a === 'number') { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4) }
        else { this.data = a; this.width = b; this.height = c ?? a.length / 4 / b }
      }
    }
    ;(globalThis as { ImageData?: unknown }).ImageData = ImageDataPoly
  }
})
const { isDimOrFlat, stripeAverage, boxAverage, readWithNight } = await import('../src/lib/nightEnhance')

/** a frame of vertical bars (1D barcode) at a light level, with grain */
function bars(w: number, h: number, light: number, noise: number, seed = 1): ImageData {
  let s = seed; const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff - 0.5 }
  const img = new ImageData(w, h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = Math.max(0, Math.min(255, ((Math.floor(x / 3) % 2 ? 230 : 25) * light) + rnd() * noise * 2))
    const i = (y * w + x) * 4
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255
  }
  return img
}
/** how far apart a bar and a gap are, against the grain left in the image (column 1 vs column 4, every row) */
function separation(img: ImageData): number {
  const g = (x: number, y: number) => img.data[(y * img.width + x) * 4 + 1]
  let dark = 0, light = 0, spread = 0
  for (let y = 8; y < img.height - 8; y++) { dark += g(4, y); light += g(1, y) }
  const n = img.height - 16, md = dark / n, ml = light / n
  for (let y = 8; y < img.height - 8; y++) spread += Math.abs(g(4, y) - md) + Math.abs(g(1, y) - ml)
  return Math.abs(ml - md) / (spread / n / 2 + 1)
}

describe('night scan enhancement', () => {
  it('a daytime frame is not given a second look; a dark or washed-out one is', () => {
    expect(isDimOrFlat(bars(60, 40, 1, 4))).toBe(false)
    expect(isDimOrFlat(bars(60, 40, 0.2, 4))).toBe(true)
    const flat = bars(60, 40, 1, 2); for (let i = 0; i < flat.data.length; i += 4) flat.data[i] = flat.data[i + 1] = flat.data[i + 2] = 120 + (flat.data[i + 1] - 120) * 0.15
    expect(isDimOrFlat(flat)).toBe(true)
  })

  it('averaging along the bars takes the grain off and keeps bar from gap apart (far better than the frame as it is)', () => {
    const night = bars(60, 60, 0.2, 18)
    const after = stripeAverage(night)
    expect(separation(after)).toBeGreaterThan(separation(night) * 2.5)
    // stretched to the full range
    let lo = 255, hi = 0; for (let i = 1; i < after.data.length; i += 4) { lo = Math.min(lo, after.data[i]); hi = Math.max(hi, after.data[i]) }
    expect(lo).toBe(0); expect(hi).toBe(255)
    expect(separation(boxAverage(night))).toBeGreaterThan(separation(night))
  })

  it('reads the frame as it is first; the enhanced passes only for a dim frame that did not read', async () => {
    const day = bars(60, 40, 1, 4), night = bars(60, 40, 0.2, 18)
    const read = vi.fn(async (img: ImageData) => (img === day ? 'DAY' : null))
    expect(await readWithNight(day, read, 1)).toBe('DAY')
    expect(read).toHaveBeenCalledTimes(1)
    read.mockClear()
    const second = vi.fn(async (img: ImageData) => (img === night ? null : 'LC0CE4CC0TG900001'))
    expect(await readWithNight(night, second, 2)).toBe('LC0CE4CC0TG900001')
    expect(second).toHaveBeenCalledTimes(2) // as it is, then one enhanced pass (live frames alternate)
    const photo = vi.fn(async () => null)
    expect(await readWithNight(night, photo)).toBeNull()
    expect(photo).toHaveBeenCalledTimes(3) // a photo gets both passes
  })
})
