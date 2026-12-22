/**
 * Name tag: a lithophane keychain/bag tag, printed upright on peel-off foot
 * bars (addNameTagFoot).
 *
 * Layout (top to bottom, all inside a rounded-rectangle outline with a frame
 * of `borderMm` on every side):
 *
 *   frame | hanging hole (holeMm) | frame | photo | frame | name band | frame
 *
 *   - Photo: lithophane relief, minZ (bright) .. maxZ (dark), same mapping as
 *     the panels.
 *   - Name band (only when there is text): background at minZ so it glows when
 *     backlit; letters at maxZ, so they read as dark text when backlit and as
 *     raised text when front-lit.
 *   - Frame and the area around the hole: solid maxZ.
 *
 * Pure: the photo luminance and the rasterised text mask are passed in, so
 * the whole thing is testable headless. The browser renders the text mask
 * (renderTextMask in image-processor.ts).
 */

// Explicit .ts: the headless tests import this module directly (build.mjs
// rewrites it to .js).
import { buildMaskedMesh, cleanDiagonalPinches, appendBoxMesh, capResolution, type Mesh } from './mesh-generator.ts';

export type NameTagParams = {
  widthMm: number;
  minThicknessMm: number;
  maxThicknessMm: number;
  pixelsPerMm: number;
  borderMm: number;  // frame width
  holeMm: number;    // hanging-hole diameter; 0 = no hole
  textMm: number;    // letter height; the band is 1.5x this
  hasText: boolean;
};

type Rect = { x: number; y: number; w: number; h: number }; // mm, y down from top

export type NameTagLayout = {
  W: number;            // vertex grid columns
  H: number;            // vertex grid rows
  pixelsPerMm: number;  // resolution used; below the requested value for a huge tag
  pitchMm: number;
  widthMm: number;      // actual (grid-snapped) outline size
  heightMm: number;
  cornerMm: number;
  frameMm: number;
  hole: { cx: number; cy: number; r: number } | null;
  photo: Rect & { cols: number; rows: number }; // cols/rows: luminance grid to sample
  band: (Rect & { cols: number; rows: number }) | null; // cols/rows: text mask grid
};

/** Clamp photo aspect (height/width) so extreme crops still give a usable tag. */
export const MIN_PHOTO_ASPECT = 0.5;
export const MAX_PHOTO_ASPECT = 2;

export function nameTagLayout(p: NameTagParams, photoAspect: number): NameTagLayout {
  const f = Math.max(1, p.borderMm);
  const d = Math.max(0, p.holeMm);
  const width = p.widthMm;
  const pw = width - 2 * f;
  const ph = pw * Math.min(MAX_PHOTO_ASPECT, Math.max(MIN_PHOTO_ASPECT, photoAspect));
  const bh = p.hasText ? p.textMm * 1.5 : 0;

  let y = f;
  const hole = d > 0 ? { cx: width / 2, cy: y + d / 2, r: d / 2 } : null;
  if (d > 0) y += d + f;
  const photoRect = { x: f, y, w: pw, h: ph };
  y += ph;
  let bandRect: Rect | null = null;
  if (bh > 0) {
    y += f;
    bandRect = { x: f, y, w: pw, h: bh };
    y += bh;
  }
  const height = y + f;

  const pixelsPerMm = capResolution(p.pixelsPerMm, width * height, 4);
  const pitch = 1 / pixelsPerMm;
  const W = Math.round(width * pixelsPerMm) + 1;
  const H = Math.round(height * pixelsPerMm) + 1;
  const grid = (r: Rect) => ({
    ...r,
    cols: Math.max(2, Math.round(r.w * pixelsPerMm) + 1),
    rows: Math.max(2, Math.round(r.h * pixelsPerMm) + 1),
  });
  return {
    W, H, pixelsPerMm, pitchMm: pitch,
    widthMm: (W - 1) * pitch,
    heightMm: (H - 1) * pitch,
    cornerMm: Math.min(3, width / 4),
    frameMm: f,
    hole,
    photo: grid(photoRect),
    band: bandRect ? grid(bandRect) : null,
  };
}

/** Bilinear sample of a cols x rows grid at normalised (u, v) in [0, 1]. */
function sample(buf: Float32Array, cols: number, rows: number, u: number, v: number): number {
  const fx = Math.min(1, Math.max(0, u)) * (cols - 1);
  const fy = Math.min(1, Math.max(0, v)) * (rows - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1);
  const dx = fx - x0, dy = fy - y0;
  return buf[y0 * cols + x0] * (1 - dx) * (1 - dy) + buf[y0 * cols + x1] * dx * (1 - dy)
       + buf[y1 * cols + x0] * (1 - dx) * dy       + buf[y1 * cols + x1] * dx * dy;
}

const within = (r: Rect, x: number, y: number) =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/**
 * Front-surface thickness for every vertex of the layout grid (row-major,
 * row 0 = top). `lum` is photo.cols x photo.rows in [0,1]; `textMask` is
 * band.cols x band.rows in [0,1] (1 = letter), or null for no text.
 * Shared by the cold build and the hot update so they cannot disagree.
 */
export function nameTagThickness(
  L: NameTagLayout, lum: Float32Array, textMask: Float32Array | null,
  minZ: number, maxZ: number,
): Float32Array {
  const t = new Float32Array(L.W * L.H);
  const { photo, band } = L;
  for (let j = 0; j < L.H; j++) {
    const y = j * L.pitchMm;
    for (let i = 0; i < L.W; i++) {
      const x = i * L.pitchMm;
      let z = maxZ;
      if (within(photo, x, y)) {
        const g = sample(lum, photo.cols, photo.rows, (x - photo.x) / photo.w, (y - photo.y) / photo.h);
        z = minZ + (1 - g) * (maxZ - minZ);
      } else if (band && textMask && within(band, x, y)) {
        const a = sample(textMask, band.cols, band.rows, (x - band.x) / band.w, (y - band.y) / band.h);
        z = minZ + a * (maxZ - minZ);
      }
      t[j * L.W + i] = z;
    }
  }
  return t;
}

/** Cell mask: inside the rounded-rectangle outline and outside the hole. */
export function nameTagMask(L: NameTagLayout): Uint8Array {
  const CW = L.W - 1, CH = L.H - 1;
  const mask = new Uint8Array(CW * CH);
  const r = L.cornerMm;
  for (let j = 0; j < CH; j++) {
    const y = (j + 0.5) * L.pitchMm;
    for (let i = 0; i < CW; i++) {
      const x = (i + 0.5) * L.pitchMm;
      // Rounded rect: distance from the inset rectangle must be <= r.
      const dx = x - Math.min(L.widthMm - r, Math.max(r, x));
      const dy = y - Math.min(L.heightMm - r, Math.max(r, y));
      let ok = dx * dx + dy * dy <= r * r;
      if (ok && L.hole) {
        const hx = x - L.hole.cx, hy = y - L.hole.cy;
        ok = hx * hx + hy * hy > L.hole.r * L.hole.r;
      }
      mask[j * CW + i] = ok ? 1 : 0;
    }
  }
  cleanDiagonalPinches(mask, CW, CH);
  return mask;
}

/** Cold path: full name-tag mesh. */
export function buildNameTagMesh(
  L: NameTagLayout, lum: Float32Array, textMask: Float32Array | null,
  minZ: number, maxZ: number,
): Mesh {
  return buildMaskedMesh(L.W, L.H, L.pitchMm, nameTagThickness(L, lum, textMask, minZ, maxZ), nameTagMask(L));
}

/** Target centre-to-centre spacing of the peel-off foot bars. */
export const FOOT_BAR_SPACING_MM = 8;

/**
 * Peel-off foot for printing upright. The STL writer's vertical transform
 * puts the tag's top edge (mesh y = heightMm, the hole end) on the build
 * plate. Along the straight part of that edge sit a few thin bars running
 * front-to-back, each sticking out `depthMm` behind the back and in front of
 * the thickest point, so the 2-3 mm tag can't tip. Each bar touches the tag
 * only on a barWidth x thickness patch, so it snaps off by hand afterwards.
 * Height is capped at the frame width so a bar never covers the hole.
 * Bars are separate overlapping shells (slicers union them), appended after
 * the tag's 2*W*H vertices.
 */
export function addNameTagFoot(
  mesh: Mesh, L: NameTagLayout, depthMm: number, heightMm: number, barWidthMm: number, maxZ: number,
): Mesh {
  const h = Math.min(heightMm, L.frameMm);
  const x0 = L.cornerMm, x1 = L.widthMm - L.cornerMm;
  const w = Math.min(barWidthMm, x1 - x0);
  if (depthMm <= 0 || h <= 0 || w <= 0) return mesh;
  const bars = Math.max(2, Math.round((x1 - x0 - w) / FOOT_BAR_SPACING_MM) + 1);
  for (let b = 0; b < bars; b++) {
    const left = x0 + (x1 - x0 - w) * (b / (bars - 1));
    mesh = appendBoxMesh(mesh,
      [left, L.heightMm - h, -depthMm],
      [left + w, L.heightMm, maxZ + depthMm]);
  }
  return mesh;
}

/**
 * Hot path: rewrite the front-grid Z of an existing name-tag mesh in place.
 * With `footDepthMm` (the mesh carries foot bars after its 2*W*H tag
 * vertices), also moves every bar's front face to track the new maximum
 * thickness.
 */
export function updateNameTagZ(
  positions: Float32Array, L: NameTagLayout, lum: Float32Array, textMask: Float32Array | null,
  minZ: number, maxZ: number, footDepthMm?: number,
): void {
  const t = nameTagThickness(L, lum, textMask, minZ, maxZ);
  for (let k = 0; k < t.length; k++) positions[k * 3 + 2] = t[k];
  if (footDepthMm !== undefined) {
    // Each bar is 8 vertices; odd slots are its front (max-z) face (appendBoxMesh).
    for (let v = 2 * L.W * L.H + 1; v < positions.length / 3; v += 2) {
      positions[v * 3 + 2] = maxZ + footDepthMm;
    }
  }
}
