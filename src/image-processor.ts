/**
 * Image processor: source bitmap -> luminance buffer in [0,1].
 *
 * Pure functions; no DOM dependencies for the math. The browser-side helpers
 * (decodePhoto, greyArea, smallCopy, renderTextMask) use a canvas but are isolated
 * so the rest of the module can be tested headlessly.
 */

import type { CropRect } from './crop';
import type { Params } from './store';

/**
 * Apply the image-adjustment chain (mirror → brightness → contrast → gamma →
 * smoothing) to an already-grayscale Float32Array in [0,1].
 * Always returns a new buffer; never mutates src.
 */
export function applyImageParams(
  src: Float32Array,
  W: number,
  H: number,
  p: Params,
): Luminance {
  const out = src.slice();

  if (p.mirror) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W / 2; x++) {
        const a = row + x, b = row + (W - 1 - x);
        const t = out[a]; out[a] = out[b]; out[b] = t;
      }
    }
  }

  const bAdd = p.brightness / 100;
  if (bAdd !== 0) {
    for (let i = 0; i < out.length; i++) out[i] = clamp01(out[i] + bAdd);
  }

  const c = (p.contrast + 100) / 100;
  if (c !== 1) {
    for (let i = 0; i < out.length; i++) out[i] = clamp01((out[i] - 0.5) * c + 0.5);
  }

  const g = p.gamma;
  if (g !== 1) {
    for (let i = 0; i < out.length; i++) out[i] = Math.pow(out[i], g);
  }

  const r = Math.max(0, Math.round(p.smoothingPx));
  if (r > 0) return { width: W, height: H, data: boxBlur(out, W, H, r) };
  return { width: W, height: H, data: out };
}

export type Rgba = {
  width: number;
  height: number;
  data: Uint8ClampedArray; // length = width*height*4
};

export type Luminance = {
  width: number;
  height: number;
  data: Float32Array; // 0..1
};

function isHeic(blob: Blob): boolean {
  if (blob.type === 'image/heic' || blob.type === 'image/heif') return true;
  const name = ((blob as File).name ?? '').toLowerCase();
  return name.endsWith('.heic') || name.endsWith('.heif');
}

// Try three paths in order — each covers a different browser/version.
async function bitmapForHeic(blob: Blob): Promise<ImageBitmap> {
  // 1. Safari: createImageBitmap handles HEIC natively.
  try { return await createImageBitmap(blob); } catch { /* continue */ }

  // 2. Chrome 94+ on macOS: ImageDecoder with explicit MIME type routes through the
  //    platform codec, which supports HEIC even when createImageBitmap doesn't.
  const ImageDecoder = (window as any).ImageDecoder;
  if (typeof ImageDecoder !== 'undefined') {
    try {
      const type = blob.type || 'image/heic';
      if (await ImageDecoder.isTypeSupported(type)) {
        const dec = new ImageDecoder({ data: blob.stream(), type });
        const { image } = await dec.decode();
        const bmp = await createImageBitmap(image as ImageBitmap);
        (image as any).close?.();
        dec.close();
        return bmp;
      }
    } catch { /* continue */ }
  }

  // 3. <img> element fallback (Chrome 105+ serves HEIC via object URL on macOS).
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = rej; img.src = url; });
    return await createImageBitmap(img);
  } catch {
    throw new Error('HEIC not supported in this browser. Try Safari.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Photos above this are scaled down when opened. iOS canvases stop at 16.7 MP
 * (a bigger one reads back blank) while its cameras save 24-48 MP; 12 MP
 * photos stay as they are, for cropping.
 */
export const MAX_PHOTO_PIXELS = 12_500_000;

/**
 * What is in use of a photo is kept at no more than this. The finest print grid
 * has 2.5 million points (MAX_TRIANGLES), so more would only fill the memory: a
 * box lamp has four photos, and iPhones close a tab that takes around 1 GB.
 */
export const MAX_USED_PIXELS = 6_000_000;

/** Size to scale w x h pixels to, so that there are no more than `maxPixels`. */
export function decodeSize(w: number, h: number, maxPixels = MAX_PHOTO_PIXELS): { width: number; height: number } {
  const k = Math.min(1, Math.sqrt(maxPixels / (w * h)));
  return { width: Math.max(1, Math.floor(w * k)), height: Math.max(1, Math.floor(h * k)) };
}

/** An area of an image on a canvas of its own, scaled to width x height. What is transparent becomes white. */
function drawScaled(image: CanvasImageSource, { x, y, w, h }: CropRect, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; // or it would count as black
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, x, y, w, h, 0, 0, width, height);
  return canvas;
}

/**
 * Free a canvas's memory at once. If that is left to the garbage collector, a
 * few full-size photos in a row use up all that iOS allows for canvases.
 */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = canvas.height = 0;
}

/** Decode a photo file onto a canvas, scaled down to `maxPixels` if it has more. */
export async function decodePhoto(file: Blob, maxPixels = MAX_PHOTO_PIXELS): Promise<HTMLCanvasElement> {
  const bmp = await (isHeic(file) ? bitmapForHeic(file) : createImageBitmap(file).catch(() => {
    throw new Error("This file can't be opened as a photo.");
  }));
  const { width, height } = decodeSize(bmp.width, bmp.height, maxPixels);
  const canvas = drawScaled(bmp, { x: 0, y: 0, w: bmp.width, h: bmp.height }, width, height);
  bmp.close();
  return canvas;
}

/** The greys of an area of a photo, scaled down to MAX_USED_PIXELS if it has more. */
export function greyArea(photo: HTMLCanvasElement, area: CropRect): Luminance {
  const { width, height } = decodeSize(area.w, area.h, MAX_USED_PIXELS);
  const canvas = drawScaled(photo, area, width, height);
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
  releaseCanvas(canvas);
  return { width, height, data: rgbaToGrey({ width, height, data }) };
}

/** A copy of a photo, or of an area of it, scaled down so its longer side is at most `maxSide`. */
export function smallCopy(
  photo: HTMLCanvasElement, maxSide: number, area: CropRect = { x: 0, y: 0, w: photo.width, h: photo.height },
): HTMLCanvasElement {
  const k = Math.min(1, maxSide / Math.max(area.w, area.h));
  return drawScaled(photo, area, Math.max(1, Math.round(area.w * k)), Math.max(1, Math.round(area.h * k)));
}

/**
 * Rasterise `text` into a cols x rows coverage mask in [0,1] (1 = ink), bold
 * sans-serif. Capitals are 1/1.5 of the band height; the whole name is shrunk
 * if it is too wide, or if descenders and accents ("Peggy", "É") would run into
 * the frame, and its ink is centred both ways. Browser-only (canvas).
 * Antialiased edges give the letters a gentle slope.
 */
export function renderTextMask(text: string, cols: number, rows: number): Float32Array {
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const inkAt = (px: number) => {
    ctx.font = `bold ${px}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    const m = ctx.measureText(text);
    return {
      left: -m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight,
      top: -m.actualBoundingBoxAscent, bottom: m.actualBoundingBoxDescent,
    };
  };
  // Capitals are ~0.72 of the font size in these faces.
  const wanted = (rows / 1.5) / 0.72;
  let ink = inkAt(wanted);
  const fit = Math.min(1, (cols * 0.94) / (ink.right - ink.left), (rows * 0.88) / (ink.bottom - ink.top));
  ink = inkAt(wanted * fit);
  ctx.fillStyle = '#fff';
  ctx.fillText(text, (cols - ink.left - ink.right) / 2, (rows - ink.top - ink.bottom) / 2);
  const a = ctx.getImageData(0, 0, cols, rows).data;
  const mask = new Float32Array(cols * rows);
  for (let k = 0; k < mask.length; k++) mask[k] = a[k * 4 + 3] / 255;
  return mask;
}

/** Raw Rec.709 grayscale from RGBA, no image adjustments — used for blending. */
export function rgbaToGrey(src: Rgba): Float32Array {
  const { data } = src;
  const grey = new Float32Array(src.width * src.height);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    grey[j] = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  }
  return grey;
}

/**
 * Spread the tones of a photo over the full range, and lift the middle ones if it
 * is dark: everything thick is black when lit, whatever detail it has. A photo that
 * is fine as it is hardly changes.
 */
export function autoTone(grey: Float32Array): Float32Array {
  const counts = new Uint32Array(256);
  for (const v of grey) counts[Math.round(clamp01(v) * 255)]++;
  /** The tone that this share of the photo is no brighter than. */
  const toneAt = (share: number) => {
    let tone = 0;
    for (let n = counts[0]; n < share * grey.length; n += counts[++tone]);
    return tone / 255;
  };
  // Without the most extreme half per cent. A photo with hardly any contrast is
  // stretched 2.5 times at most: more would only bring out its noise.
  const darkest = toneAt(0.005), brightest = toneAt(0.995);
  const range = Math.max(brightest - darkest, 0.4);
  const from = Math.min(Math.max(0, (darkest + brightest - range) / 2), 1 - range);
  const middle = clamp01((toneAt(0.5) - from) / range);
  const power = middle < 0.4 ? Math.max(0.6, Math.log(0.4) / Math.log(middle)) : 1;
  return grey.map(v => clamp01((v - from) / range) ** power);
}

/**
 * Brightness the relief is built from: 1 = thin (lets light through), 0 = thick.
 *   - Photo: bright parts are thin, so the lit print shows the photo itself.
 *   - AI depth (1 = nearest), `p.depthMix` of the result: near parts are thick,
 *     so the subject stands out.
 * The two run in opposite directions, so each is flipped on its own, by
 * `p.invert` and `p.nearThin`: one switch for both turned the photo negative.
 */
export function reliefBrightness(
  grey: Float32Array, depth: Float32Array | null, p: Pick<Params, 'invert' | 'depthMix' | 'nearThin'>,
): Float32Array {
  const share = depth ? p.depthMix : 0;
  // Each part is x or 1 - x, so the mix is base + g * grey + d * depth.
  const g = (1 - share) * (p.invert ? -1 : 1);
  const d = share * (p.nearThin ? 1 : -1);
  const base = (p.invert ? 1 - share : 0) + (p.nearThin ? 0 : share);
  return depth ? grey.map((v, i) => base + g * v + d * depth[i]) : grey.map(v => base + g * v);
}

/**
 * Scale a raw depth map (higher = closer) to [0,1] by its maximum, so the
 * closest point is 1. Min-max scaling would compress the foreground when the
 * background is far away. Throws on a flat or broken (NaN) map: it would print
 * as a solid slab, so the caller is better off with the photo alone.
 */
export function normalizeDepth(raw: Float32Array, width: number, height: number): Luminance {
  let min = Infinity, max = -Infinity, sum = 0;
  for (const v of raw) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  if (!Number.isFinite(sum) || !(max > 0) || max - min < 0.1 * max) {
    throw new Error(`Depth map is unusable (${min}..${max})`);
  }
  return { width, height, data: raw.map(v => Math.max(0, v / max)) };
}

/** The part of a photo that gets printed, in 0..1 photo coordinates. */
export type PhotoWindow = { x0: number; x1: number; y0: number; y1: number };

/**
 * Largest part of a photo that fills a target shape without stretching it,
 * kept as close to (cx, cy) as the photo allows. Aspects are height / width.
 */
export function coverWindow(photoAspect: number, targetAspect: number, cx = 0.5, cy = 0.5): PhotoWindow {
  const w = Math.min(1, photoAspect / targetAspect);
  const h = Math.min(1, targetAspect / photoAspect);
  const x0 = Math.min(1 - w, Math.max(0, cx - w / 2));
  const y0 = Math.min(1 - h, Math.max(0, cy - h / 2));
  return { x0, x1: x0 + w, y0, y1: y0 + h };
}

/** n evenly spaced grid positions from `from` to `to`, for resample(). */
export function evenMap(n: number, from: number, to: number): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => from + (to - from) * (n > 1 ? i / (n - 1) : 0.5));
}

/**
 * Non-uniform grid mapping: maps each of the n grid indices [0..n-1] to a
 * source image coordinate [0..1], allocating `density` times as many cells
 * per unit source width inside [faceMin, faceMax] as outside it.
 * Falls back to uniform spacing when faceMin >= faceMax or density <= 1.
 *
 * `wrap` is for a closed cylinder: column n would be column 0 again, so the
 * map stops one step short of 1 instead of ending on it.
 */
export function computeFocusMap(
  n: number,
  faceMin: number,
  faceMax: number,
  density = 4,
  wrap = false,
): Float32Array {
  const map = new Float32Array(n);
  if (n <= 1) { if (n === 1) map[0] = 0.5; return map; }
  const steps = wrap ? n : n - 1;
  const fa = Math.max(0, Math.min(1, faceMin));
  const fb = Math.max(0, Math.min(1, faceMax));
  if (fa >= fb || density <= 1) {
    for (let i = 0; i < n; i++) map[i] = i / steps;
    return map;
  }
  const d = density;
  const totalW = 1 + (fb - fa) * (d - 1);
  const cwFaceStart = fa / totalW;
  const cwFaceEnd = (fa + (fb - fa) * d) / totalW;
  for (let i = 0; i < n; i++) {
    const g = i / steps;
    let u: number;
    if (g <= cwFaceStart) {
      u = g * totalW;
    } else if (g <= cwFaceEnd) {
      u = fa + (g - cwFaceStart) * totalW / d;
    } else {
      u = fb + (g - cwFaceEnd) * totalW;
    }
    map[i] = Math.max(0, Math.min(1, u));
  }
  return map;
}

/** Source pixels [from, to) averaged into each grid position of `map`. */
function spans(map: Float32Array, size: number): { from: Float32Array; to: Float32Array } {
  const n = map.length;
  const from = new Float32Array(n), to = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Half-way to each neighbour; the end positions reach as far out as in.
    const prev = i > 0 ? map[i - 1] : 2 * map[i] - (map[i + 1] ?? map[i]);
    const next = i < n - 1 ? map[i + 1] : 2 * map[i] - (map[i - 1] ?? map[i]);
    let a = ((prev + map[i]) / 2) * size;
    let b = ((map[i] + next) / 2) * size;
    // Grid finer than the photo: one pixel's width, which is linear interpolation.
    if (b - a < 1) { const c = (a + b) / 2; a = c - 0.5; b = c + 0.5; }
    from[i] = Math.min(size - 0.5, Math.max(0, a));
    to[i] = Math.max(0.5, Math.min(size, b));
  }
  return { from, to };
}

/**
 * Resample a one-channel image onto a print grid. `colMap` / `rowMap` give each
 * column's / row's position in the source (0..1, ascending), so the same code
 * serves uniform grids, face-focused grids and photos cropped to fit.
 *
 * Every sample is the average of the source area nearest to it. A phone photo
 * has 20+ pixels per grid step, and taking just one of them printed as speckle.
 */
export function resample(
  src: Float32Array, srcW: number, srcH: number,
  colMap: Float32Array, rowMap: Float32Array,
): Float32Array {
  const W = colMap.length, H = rowMap.length;
  const cols = spans(colMap, srcW), rows = spans(rowMap, srcH);

  // Average along x for the source rows in use, then along y.
  const firstRow = Math.floor(rows.from[0]);
  const lastRow = Math.ceil(rows.to[H - 1]);
  const tmp = new Float32Array(W * (lastRow - firstRow));
  for (let y = firstRow, k = 0; y < lastRow; y++) {
    const row = y * srcW;
    for (let i = 0; i < W; i++, k++) {
      const a = cols.from[i], b = cols.to[i];
      let sum = 0;
      for (let x = Math.floor(a); x < b; x++) sum += src[row + x] * (Math.min(b, x + 1) - Math.max(a, x));
      tmp[k] = sum / (b - a);
    }
  }

  const out = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    const a = rows.from[j], b = rows.to[j];
    for (let y = Math.floor(a); y < b; y++) {
      const weight = (Math.min(b, y + 1) - Math.max(a, y)) / (b - a);
      const row = (y - firstRow) * W;
      for (let i = 0; i < W; i++) out[j * W + i] += tmp[row + i] * weight;
    }
  }
  return out;
}

/** `n` copies of an image that is `cols` wide, side by side. */
export function repeatColumns(src: Float32Array, cols: number, n: number): Float32Array {
  if (n === 1) return src;
  const out = new Float32Array(src.length * n);
  for (let from = 0, to = 0; from < src.length; from += cols) {
    const row = src.subarray(from, from + cols);
    for (let i = 0; i < n; i++, to += cols) out.set(row, to);
  }
  return out;
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Average over the (2r+1) x (2r+1) square around each point, or as much of it as
 * is inside. Running sums: the cost doesn't depend on r.
 */
function boxBlur(src: Float32Array, W: number, H: number, r: number): Float32Array {
  const reach = (i: number, n: number) => Math.min(i + r, n - 1) - Math.max(i - r, 0) + 1;
  const rows = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) {
    let sum = 0;
    for (let x = -r; x < W; x++) {
      if (x + r < W) sum += src[y * W + x + r];
      if (x > r) sum -= src[y * W + x - r - 1];
      if (x >= 0) rows[y * W + x] = sum / reach(x, W);
    }
  }
  const sums = new Float64Array(W); // of each column, over the rows in reach
  for (let y = -r; y < H; y++) {
    const next = (y + r) * W, past = (y - r - 1) * W;
    if (y + r < H) for (let x = 0; x < W; x++) sums[x] += rows[next + x];
    if (y > r) for (let x = 0; x < W; x++) sums[x] -= rows[past + x];
    if (y >= 0) for (let x = 0, n = reach(y, H); x < W; x++) out[y * W + x] = sums[x] / n;
  }
  return out;
}
