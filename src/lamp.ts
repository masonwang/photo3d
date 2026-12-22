/**
 * Curved walls, printed upright: a cylinder with the photo all the way round
 * (Lamp, Tealight cover) or a bent panel (Night light).
 *
 * Works out the print grid and which part of the photo every grid point shows.
 * Pure, like nametag.ts, so the tests can check that the picture ends up where
 * it should; buildCurvedMesh turns the result into geometry.
 */

// Explicit .ts: the headless tests import this module directly (build.mjs
// rewrites it to .js).
import { computeFocusMap, coverWindow, type PhotoWindow } from './image-processor.ts';
import { capResolution } from './mesh-generator.ts';

export type LampParams = {
  widthMm: number;      // along the wall; all the way round for a cylinder
  arcDeg: number;       // 360 = cylinder
  heightMm: number;     // 0 = as tall as the photo's proportions make it
  copies: number;       // how often the photo is repeated around; 0 = auto
  fitHeightMm: number;  // auto repeats it until the lamp is no taller than this
  pixelsPerMm: number;
  mirror: boolean;
};

/** An area of the photo, 0..1 from its top left corner. */
export type Region = { x: number; y: number; w: number; h: number };

export type LampLayout = {
  copies: number; // how often the photo is repeated around
  // Where each grid column (0..1 around the lamp) and row (0..1 from the top)
  // sits: closer together on faces. For buildCurvedMesh.
  colMap: Float32Array;
  rowMap: Float32Array;
  // Where in the photo (0..1) the columns of one copy, and the rows, are
  // sampled. For resample(); then repeatColumns() fills the other copies.
  sampleCols: Float32Array;
  sampleRows: Float32Array;
  pixelsPerMm: number;            // everywhere, at least; below the requested value if the lamp is huge
  facePixelsPerMm: number | null; // on the faces, or null if there are none
};

/**
 * Faces get finer detail, but not at the expense of the rest: a photo with faces
 * gets this many times the grid lines in both directions (a quarter more
 * triangles), and the faces get all that are added.
 */
export const FACE_LINES = 1.125;

/** Grid lines are at most this many times closer on a face: printers show no finer detail. */
const MAX_FACE_DENSITY = 2;

/** How many times closer the grid lines are on faces that take up from..to of the grid's 0..1. */
const faceDensity = (from: number, to: number) =>
  to > from ? Math.min(MAX_FACE_DENSITY, 1 + (FACE_LINES - 1) / (to - from)) : 1;

/** Places n grid lines (0..1), closer together on faces at from..to. */
export const faceMap = (n: number, from: number, to: number, wrap = false) =>
  computeFocusMap(n, from, to, faceDensity(from, to), wrap);

/** Grid lines per mm on faces at from..to, where there would be `pixelsPerMm` without any. */
export const facePixels = (pixelsPerMm: number, from: number, to: number) => {
  const density = faceDensity(from, to);
  return pixelsPerMm * FACE_LINES * density / (1 + (to - from) * (density - 1));
};

/** The part of a photo that gets printed, and one box around its faces as they are printed. */
export type Placed = {
  win: PhotoWindow;
  face: { x0: number; x1: number; y0: number; y1: number }; // 0..1 of the print; no size = no faces
};

/**
 * Fit a photo to a print of the given proportions (height / width). It is never
 * stretched: whatever doesn't fit is trimmed, away from the faces.
 */
export function placePhoto(photoAspect: number, printAspect: number, faces: Region[], mirror: boolean): Placed {
  // An empty box in the middle means an even grid.
  const face = faces.length === 0 ? { x0: 0.5, x1: 0.5, y0: 0.5, y1: 0.5 } : {
    x0: Math.min(...faces.map(f => f.x)), x1: Math.max(...faces.map(f => f.x + f.w)),
    y0: Math.min(...faces.map(f => f.y)), y1: Math.max(...faces.map(f => f.y + f.h)),
  };
  const win = coverWindow(photoAspect, printAspect, (face.x0 + face.x1) / 2, (face.y0 + face.y1) / 2);
  const within = (v: number, from: number, to: number) => Math.min(1, Math.max(0, (v - from) / (to - from)));
  let x0 = within(face.x0, win.x0, win.x1), x1 = within(face.x1, win.x0, win.x1);
  if (mirror) [x0, x1] = [1 - x1, 1 - x0];
  return { win, face: { x0, x1, y0: within(face.y0, win.y0, win.y1), y1: within(face.y1, win.y0, win.y1) } };
}

/**
 * Where in the photo (0..1) the columns and rows of a print are sampled, for
 * resample(); the maps say where on the print (0..1) they sit. Mirroring swaps
 * the sampled columns end for end afterwards (applyImageParams), so they are
 * laid out for that.
 */
export function samplePositions({ win }: Placed, colMap: Float32Array, rowMap: Float32Array, mirror: boolean) {
  const last = colMap.length - 1;
  return {
    sampleCols: colMap.map((u, i) => win.x0 + (win.x1 - win.x0) * (mirror ? 1 - colMap[last - i] : u)),
    sampleRows: rowMap.map(v => win.y0 + (win.y1 - win.y0) * v),
  };
}

/**
 * How often the photo goes round. Once is not always a good idea: a portrait
 * photo makes a 100 mm lamp 420 mm tall. That fits hardly any printer and takes
 * days, and you never see the whole photo at once.
 */
function copiesAround(p: LampParams, photoAspect: number): number {
  if (p.arcDeg < 360) return 1;
  if (p.copies > 0) return p.copies;
  const tall = p.widthMm * photoAspect; // one photo around, untrimmed
  if (p.heightMm <= 0) return Math.max(1, Math.ceil(tall / p.fitHeightMm - 0.01));
  // The height is given, so the photo gets trimmed: use what trims it least.
  const kept = (n: number) => Math.min(n * p.heightMm / tall, tall / (n * p.heightMm));
  let n = 1;
  while (kept(n + 1) > kept(n)) n++;
  return n;
}

export function lampLayout(p: LampParams, photoAspect: number, faces: Region[]): LampLayout {
  const closed = p.arcDeg >= 360;
  const copies = copiesAround(p, photoAspect);
  const widthMm = p.widthMm / copies; // of one photo
  const heightMm = p.heightMm > 0 ? p.heightMm : widthMm * photoAspect;
  const lines = faces.length > 0 ? FACE_LINES : 1;
  // A cylinder's inner wall takes hardly any triangles, a panel's back as many as its front.
  const pixelsPerMm = capResolution(p.pixelsPerMm, p.widthMm * heightMm * lines ** 2, closed ? 2 : 4);
  const W = Math.max(8, Math.round(widthMm * pixelsPerMm * lines)); // columns of one photo
  const H = Math.max(8, Math.round(heightMm * pixelsPerMm * lines));

  // A height that doesn't match the photo trims it, keeping the faces.
  const placed = placePhoto(photoAspect, H / W, faces, p.mirror);
  const { x0, x1, y0, y1 } = placed.face;
  const oneMap = faceMap(W, x0, x1, closed);
  const rowMap = faceMap(H, y0, y1);
  // 0.5 faces the viewer. That should be the middle of a photo, not the seam
  // between two, so an even number of copies is turned by half of one.
  const turn = copies % 2 === 0 ? 0.5 / copies : 0;
  const colMap = Float32Array.from({ length: W * copies }, (_, i) => (Math.floor(i / W) + oneMap[i % W]) / copies - turn);
  return {
    copies,
    colMap,
    rowMap,
    ...samplePositions(placed, oneMap, rowMap, p.mirror),
    pixelsPerMm,
    facePixelsPerMm: x1 > x0 && y1 > y0
      ? Math.min(facePixels(pixelsPerMm, x0, x1), facePixels(pixelsPerMm, y0, y1)) : null,
  };
}
