/**
 * Box lamp: four upright walls with a photo on the outside of each, open at the
 * top and bottom like a lamp.
 *
 * Seen from above:
 *
 *            back
 *         ██~~~~~~~██        ~  relief, minZ..maxZ outside the inner wall
 *         ~         ~        ██ solid corner post, maxZ x maxZ
 *   left  ~  light  ~  right
 *         ~         ~
 *         ██~~~~~~~██
 *            front
 *
 * A post fills the square outside both of the inner walls that meet there, so
 * the relief of one side stays clear of the next one's however thick it gets.
 *
 * The outside is a single grid that runs round all four sides, each of them from
 * left to right as seen from outside. That makes the box one closed tube, with
 * the same triangles as a lamp (wallTriangles).
 *
 * Pure, like nametag.ts and lamp.ts.
 */

// Explicit .ts: the headless tests import this module directly (build.mjs
// rewrites it to .js).
import { FACE_LINES, faceMap, facePixels, placePhoto, samplePositions, type Region } from './lamp.ts';
import {
  appendSolids, bounds, capResolution, endRings, reliefZ, sweep, wallTriangles, type Mesh,
} from './mesh-generator.ts';

/** The sides in the order they come in: going round, as the grid does. */
export const SIDES = ['front', 'right', 'back', 'left'] as const;

export type BoxParams = {
  widthMm: number;  // of the inside; the walls come on top of it
  heightMm: number;
  pixelsPerMm: number;
  mirror: boolean;
};

export type BoxLayout = {
  widthMm: number;   // of the inside
  heightMm: number;
  pictureMm: number; // width of each side's picture, which ends one grid step short of the posts
  cols: number;      // size of its grid
  rows: number;
  sides: Array<{
    colMap: Float32Array;     // where on the picture (0..1) its columns sit: closer together on faces
    sampleCols: Float32Array; // where in its photo (0..1) the columns and rows are sampled
    sampleRows: Float32Array;
  }>;
  rowMap: Float32Array; // 0..1 from the top; rows go right round, so all sides share them
  pixelsPerMm: number;            // everywhere, at least; below the requested value if the box is huge
  facePixelsPerMm: number | null; // on the faces, or null if there are none
};

/** Lay out one photo per side, given by its proportions (height / width) and the faces in it. */
export function boxLayout(p: BoxParams, photos: Array<{ aspect: number; faces: Region[] }>): BoxLayout {
  const { widthMm, heightMm } = p;
  const lines = photos.some(({ faces }) => faces.length > 0) ? FACE_LINES : 1;
  const pixelsPerMm = capResolution(p.pixelsPerMm, 4 * widthMm * heightMm * lines ** 2, 2);
  const pictureMm = widthMm - 2 / pixelsPerMm;
  const cols = Math.max(8, Math.round(pictureMm * pixelsPerMm * lines) + 1);
  const rows = Math.max(8, Math.round(heightMm * pixelsPerMm * lines) + 1);

  const placed = photos.map(({ aspect, faces }) => placePhoto(aspect, heightMm / pictureMm, faces, p.mirror));
  const faces = placed.map(({ face }) => face).filter(f => f.x1 > f.x0 && f.y1 > f.y0);
  // The sides share the rows, so from the highest face on any side to the lowest.
  const y0 = Math.min(...faces.map(f => f.y0)), y1 = Math.max(...faces.map(f => f.y1));
  const rowMap = faceMap(rows, y0, y1);

  return {
    widthMm, heightMm, pictureMm, cols, rows,
    sides: placed.map((one) => {
      const colMap = faceMap(cols, one.face.x0, one.face.x1);
      return { colMap, ...samplePositions(one, colMap, rowMap, p.mirror) };
    }),
    rowMap,
    pixelsPerMm,
    facePixelsPerMm: faces.length > 0
      ? Math.min(facePixels(pixelsPerMm, y0, y1), ...faces.map(f => facePixels(pixelsPerMm, f.x0, f.x1))) : null,
  };
}

// Cosine and sine of the quarter turns that take the front to each side.
const TURNS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/**
 * Puts vertex k on a side: `along` it from its middle, to the right as seen from
 * outside, and `out` from the axis of the box. That axis is at x = 0, z = -half,
 * which leaves the front's inner wall at z = 0, like the back of a panel.
 */
function onSide(positions: Float32Array, side: number, half: number) {
  const [cos, sin] = TURNS[side];
  return (k: number, along: number, out: number): void => {
    positions[k * 3] = cos * along + sin * out;
    positions[k * 3 + 2] = cos * out - sin * along - half;
  };
}

// Columns of one side: its left corner, the edge of the post there, the picture,
// and the edge of the next post. The next side starts with that post's corner.
const sideColumns = (L: BoxLayout) => L.cols + 3;

/**
 * Hot path: put the relief on the outside of an existing box, and the posts that
 * go with `maxZ`. `reliefs` holds cols x rows brightnesses for every side.
 *
 * The posts' edges are a grid step away from the picture, so the relief slopes
 * up to them. Straight above it, a dark pixel at the picture's edge would land
 * on the same spot and leave triangles without an area.
 */
export function updateBoxRelief(
  positions: Float32Array, L: BoxLayout, reliefs: Float32Array[], minZ: number, maxZ: number,
): void {
  const { cols, rows, pictureMm } = L, half = L.widthMm / 2, outside = half + maxZ;
  const columns = sideColumns(L);
  L.sides.forEach(({ colMap }, side) => {
    const put = onSide(positions, side, half), relief = reliefs[side];
    for (let j = 0; j < rows; j++) {
      let k = (j * 4 + side) * columns;
      put(k++, -outside, outside);
      put(k++, -half, outside);
      for (let i = 0; i < cols; i++) {
        put(k++, (colMap[i] - 0.5) * pictureMm, half + reliefZ(relief[j * cols + i], i, j, cols, rows, 0, minZ, maxZ));
      }
      put(k, half, outside);
    }
  });
}

/** Cold path: the whole box, without its end rings. */
export function buildBoxMesh(L: BoxLayout, reliefs: Float32Array[], minZ: number, maxZ: number): Mesh {
  const { cols, rows, pictureMm } = L, half = L.widthMm / 2;
  const columns = sideColumns(L), around = 4 * columns;

  // The outside, row by row, and then the two ends of the inner wall.
  const positions = new Float32Array(around * (rows + 2) * 3);
  for (let j = 0; j < rows + 2; j++) {
    const down = j < rows ? L.rowMap[j] : j - rows; // 0 = top, 1 = bottom
    for (let i = 0; i < around; i++) positions[(j * around + i) * 3 + 1] = (1 - down) * L.heightMm;
  }
  updateBoxRelief(positions, L, reliefs, minZ, maxZ);

  // The inner wall has one vertex behind each of the outside's. Those of a
  // post's two edges would be in the corner, too: they go halfway to the picture.
  const edge = (half + pictureMm / 2) / 2;
  L.sides.forEach(({ colMap }, side) => {
    const put = onSide(positions, side, half);
    for (const end of [rows, rows + 1]) {
      let k = (end * 4 + side) * columns;
      put(k++, -half, half);
      put(k++, -edge, half);
      for (let i = 0; i < cols; i++) put(k++, (colMap[i] - 0.5) * pictureMm, half);
      put(k, edge, half);
    }
  });

  const indices = wallTriangles(around, rows, 2, true);
  return {
    positions,
    indices,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    bbox: bounds(positions),
    gridWidth: around,
    gridHeight: rows,
  };
}

/** A ring inside both ends, as in a lamp: separate closed solids that touch the inner wall. */
export function addBoxRings(box: Mesh, L: BoxLayout, heightMm: number, depthMm: number): Mesh {
  const half = L.widthMm / 2;
  if (heightMm <= 0 || depthMm <= 0 || depthMm >= half) return box;
  const pos: number[] = [], idx: number[] = [];
  for (const profile of endRings(box.bbox, half, heightMm, depthMm)) {
    // From each side's left corner to the next: along = -r, out = r.
    sweep(pos, idx, profile, 4, true, (side, r) => {
      const [cos, sin] = TURNS[side];
      return [(sin - cos) * r, (sin + cos) * r - half];
    });
  }
  return appendSolids(box, pos, idx);
}
