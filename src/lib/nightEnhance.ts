/**
 * Night scan (19/12, admin: "gate out สแกนที่ตัวรถติดยากมากเนื่องจากเป็นกลางคืน").
 *
 * At night the phone's camera turns the gain up and the frame comes out dark, washed out and grainy. Brightening
 * the frame does not help the decoder: the grain is brightened with it (measured on ZXing with VIN barcodes made
 * dark / faint / noisy like a night frame — a plain stretch read no more, sometimes fewer). What does help:
 *  - a 1D barcode's bars are long vertical stripes → average every pixel with the rows above and below it: the
 *    grain falls by about √(rows) while the bars stay sharp (night frames that read 0 of 20 read 20 of 20)
 *  - a QR / DataMatrix has no long stripes → a small 3×3 average, which takes the grain off without eating cells
 * Each is then stretched to the full black–white range. The decoder always tries the frame as it is FIRST, and
 * these only on a frame that is dim or flat, so daytime scans cost nothing more.
 */

/** luma of RGBA (green channel — the closest to brightness, like sampleFrame) */
const lumaOf = (img: ImageData): Float32Array => {
  const n = img.width * img.height, a = img.data, L = new Float32Array(n)
  for (let i = 0; i < n; i++) L[i] = a[i * 4 + 1]
  return L
}

/** a frame worth a second look: dark (mean under 100) or flat (the middle 90 % of pixels within 90 levels) */
export function isDimOrFlat(img: ImageData): boolean {
  const a = img.data, px = a.length >> 2
  if (!px) return false
  const step = Math.max(1, Math.floor(px / 800))
  const vals: number[] = []
  let sum = 0
  for (let p = 0; p < px; p += step) { const g = a[(p << 2) + 1]; vals.push(g); sum += g }
  vals.sort((x, y) => x - y)
  const mean = sum / vals.length
  const p5 = vals[Math.floor(vals.length * 0.05)], p95 = vals[Math.floor(vals.length * 0.95)]
  return mean < 100 || p95 - p5 < 90
}

/** stretch to 0–255 and write back as an opaque grey image */
function toImage(L: Float32Array, w: number, h: number): ImageData {
  let lo = 255, hi = 0
  for (let i = 0; i < L.length; i++) { if (L[i] < lo) lo = L[i]; if (L[i] > hi) hi = L[i] }
  const span = Math.max(1, hi - lo), o = new ImageData(w, h), b = o.data
  for (let i = 0; i < L.length; i++) {
    const v = ((L[i] - lo) / span) * 255
    b[i * 4] = b[i * 4 + 1] = b[i * 4 + 2] = v
    b[i * 4 + 3] = 255
  }
  return o
}

/** 1D barcodes: each pixel averaged with R rows above and below (a running sum per column) */
export function stripeAverage(img: ImageData, R = 6): ImageData {
  const { width: w, height: h } = img
  const L = lumaOf(img), S = new Float32Array(w * h)
  for (let x = 0; x < w; x++) {
    let acc = 0, n = 0
    for (let y = 0; y < Math.min(h, R); y++) { acc += L[y * w + x]; n++ }
    for (let y = 0; y < h; y++) {
      const add = y + R, sub = y - R - 1
      if (add < h) { acc += L[add * w + x]; n++ }
      if (sub >= 0) { acc -= L[sub * w + x]; n-- }
      S[y * w + x] = acc / n
    }
  }
  return toImage(S, w, h)
}

/** QR / DataMatrix: a 3×3 average */
export function boxAverage(img: ImageData): ImageData {
  const { width: w, height: h } = img
  const L = lumaOf(img), S = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0, n = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          acc += L[yy * w + xx]; n++
        }
      }
      S[y * w + x] = acc / n
    }
  }
  return toImage(S, w, h)
}

/**
 * Read a frame the night way: as it is, then — only when it is dim or flat — the enhanced versions.
 * `turn` alternates which enhancement a live frame gets (a slow phone then decodes at most twice per frame);
 * a photo (no turn) gets both.
 */
export async function readWithNight(img: ImageData, read: (img: ImageData) => Promise<string | null>, turn?: number): Promise<string | null> {
  const first = await read(img)
  if (first || !isDimOrFlat(img)) return first
  const passes = turn == null ? [stripeAverage, boxAverage] : [turn % 2 === 0 ? stripeAverage : boxAverage]
  for (const pass of passes) {
    const text = await read(pass(img))
    if (text) return text
  }
  return null
}
