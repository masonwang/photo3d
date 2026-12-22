/**
 * Mesh generator: luminance buffer -> closed (watertight) triangle mesh.
 *
 * Layout convention:
 *   - The lithophane lies in the X/Y plane, image rows along Y, columns along X.
 *   - +Z points "out the front" (where the image relief lives).
 *   - The back plate is at z = 0; the front surface is at minZ <= z <= maxZ.
 *   - Brightness 1.0 (white) -> minZ; Brightness 0 (black) -> maxZ.
 *
 * Triangle winding: counter-clockwise when viewed from outside the solid
 * (right-hand rule), so the cross product points OUT of the print.
 *
 * Output: a flat positions array (xyz, xyz, ...) and an indices array — the
 * format BufferGeometry expects, and easy to feed straight into the STL writer.
 */

export type MeshParams = {
  widthMm: number;        // physical width (X span of the heightmap)
  minThicknessMm: number; // brightest pixels (z floor for the relief)
  maxThicknessMm: number; // darkest pixels (z ceiling for the relief)
  borderMm: number;       // flat border around the heightmap at z=maxZ
};

export type CurvedMeshParams = {
  widthMm: number;        // arc length of the curved panel
  arcDeg: number;         // arc angle in degrees (e.g. 90 = quarter circle)
  minThicknessMm: number;
  maxThicknessMm: number;
  borderMm: number;       // pixel-level clamping border width (no physical frame)
};

export type Heightmap = {
  width: number;          // grid columns
  height: number;         // grid rows
  data: Float32Array;     // luminance 0..1, row-major
};

export type Mesh = {
  positions: Float32Array; // length = vertexCount * 3
  indices: Uint32Array;    // length = triangleCount * 3
  vertexCount: number;
  triangleCount: number;
  bbox: { min: [number, number, number]; max: [number, number, number] };
  gridWidth: number;       // columns of the front heightmap grid
  gridHeight: number;      // rows of the front heightmap grid
  // Non-uniform col/row → source-image-coord mappings, set when face focus is active.
  // colMap is also needed by updateFrontCurved for correct hot-path X positions.
  colMap?: Float32Array;
  rowMap?: Float32Array;
};

/**
 * Map a luminance sample to its relief thickness (Z for flat, radial for curved).
 *
 * Brightness 1.0 -> minZ; brightness 0.0 -> maxZ.
 *
 * When there is a border, the OUTERMOST ring of heightmap vertices is clamped
 * to minZ. Reason: the bordered mesh places an "inner ring" of vertices at maxZ
 * directly above each heightmap-edge vertex. If a dark edge pixel pushed its
 * relief all the way to maxZ, those two vertices would become coincident —
 * producing zero-area inner-wall triangles and welded-but-separate vertices
 * that break manifoldness in slicers. Clamping the 1-pixel border ring to minZ
 * guarantees every inner wall has height (maxZ - minZ) > 0. Visually this is a
 * clean frame transition; without a border the clamp is not applied.
 */
export function reliefZ(
  lum: number, i: number, j: number, W: number, H: number,
  borderMm: number, minZ: number, maxZ: number,
): number {
  if (borderMm > 0 && (i === 0 || i === W - 1 || j === 0 || j === H - 1)) {
    return minZ;
  }
  return minZ + (1 - lum) * (maxZ - minZ);
}

/**
 * Most triangles the relief surface may use. 5 M is a 250 MB STL, already heavy
 * for a slicer; the Resolution slider alone could ask for twenty times that,
 * which runs the browser out of memory.
 */
export const MAX_TRIANGLES = 5_000_000;

/** `pixelsPerMm`, lowered if a surface of `areaMm2` would exceed MAX_TRIANGLES. */
export function capResolution(pixelsPerMm: number, areaMm2: number, trianglesPerCell: number): number {
  return Math.min(pixelsPerMm, Math.sqrt(MAX_TRIANGLES / (trianglesPerCell * areaMm2)));
}

/**
 * Build a closed prism: front follows the heightmap, back is a flat plate,
 * side walls connect them. With borderMm > 0, the heightmap is inset into a
 * flat border at maxZ.
 */
export function buildMesh(h: Heightmap, p: MeshParams): Mesh {
  const W = h.width;
  const H = h.height;
  if (W < 2 || H < 2) throw new Error('Heightmap must be at least 2x2');

  // Pixel spacing so that widthMm IS the heightmap extent (not the cell-pitch sum).
  const pixelMm = p.widthMm / (W - 1);
  const innerWMm = (W - 1) * pixelMm; // = widthMm
  const innerHMm = (H - 1) * pixelMm;
  const borderMm = Math.max(0, p.borderMm);
  const totalWMm = innerWMm + 2 * borderMm;
  const totalHMm = innerHMm + 2 * borderMm;
  const minZ = p.minThicknessMm;
  const maxZ = p.maxThicknessMm;

  const positions: number[] = [];
  const indices: number[] = [];

  // ---------- 1) Front grid (heightmap) ----------
  // Image row 0 sits at the TOP of the print (high Y). i,j layout:
  //   x = borderMm + i * pixelMm
  //   y = borderMm + (H-1-j) * pixelMm
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = borderMm + i * pixelMm;
      const y = borderMm + (H - 1 - j) * pixelMm;
      const z = reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
      positions.push(x, y, z);
    }
  }
  const gridIdx = (i: number, j: number) => j * W + i;

  // Front-face triangulation. With y = (H-1-j)*pixelMm, increasing j -> smaller y.
  // For quad (i, j) -> (i+1, j+1):
  //   v00 = (i, j)     upper-left  (high y)
  //   v10 = (i+1, j)   upper-right
  //   v01 = (i, j+1)   lower-left
  //   v11 = (i+1, j+1) lower-right
  // CCW from +Z (looking AT the print front): LL -> LR -> UR -> UL.
  // Triangles producing +Z normal:
  //   (v00, v01, v11)  and  (v00, v11, v10)
  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const v00 = gridIdx(i, j);
      const v10 = gridIdx(i + 1, j);
      const v01 = gridIdx(i, j + 1);
      const v11 = gridIdx(i + 1, j + 1);
      indices.push(v00, v01, v11);
      indices.push(v00, v11, v10);
    }
  }

  // ---------- 2) Heightmap perimeter walk ----------
  // CW order from +Z view (top-left -> top-right -> bottom-right -> bottom-left).
  // We build a single array of grid-perimeter vertex indices, walked once.
  // This is reused for both the side walls and the no-border back plate.
  type Edge = { i: number; j: number };
  const perim: Edge[] = [];
  for (let i = 0; i < W; i++)     perim.push({ i, j: 0 });        // top edge L->R
  for (let j = 1; j < H; j++)     perim.push({ i: W - 1, j });    // right edge T->B
  for (let i = W - 2; i >= 0; i--) perim.push({ i, j: H - 1 });    // bottom R->L
  for (let j = H - 2; j >= 1; j--) perim.push({ i: 0, j });        // left B->T
  const PN = perim.length; // = 2*(W + H) - 4

  if (borderMm === 0) {
    // ============ NO BORDER: perimeter ring at z=0 IS the back plate boundary ============

    // 2a) Perimeter ring at z=0 (one vertex per perim entry, same x/y, z=0)
    const ringStart = positions.length / 3;
    for (const e of perim) {
      const x = e.i * pixelMm;
      const y = (H - 1 - e.j) * pixelMm;
      positions.push(x, y, 0);
    }
    const ring = (k: number) => ringStart + ((k % PN) + PN) % PN;

    // 2b) Center vertex for back-plate fan
    const centerIdx = positions.length / 3;
    positions.push(innerWMm / 2, innerHMm / 2, 0);

    // 2c) Back plate fan (normal -Z).
    // perim is CW from +Z view => CCW from -Z view. Fanning (center, ring[k], ring[k+1])
    // gives -Z normal (verified analytically).
    for (let k = 0; k < PN; k++) {
      indices.push(centerIdx, ring(k), ring(k + 1));
    }

    // 2d) Side walls (outward-facing).
    // For each perim segment k:
    //   a_top = grid(perim[k]),    b_top = grid(perim[k+1])
    //   a_bot = ring(k),           b_bot = ring(k+1)
    // CCW from outside (e.g. for +Y wall viewed from +Y, with +X right, +Z up):
    //   a_bot, b_bot, b_top, a_top
    // Triangles:
    //   (a_bot, b_bot, b_top) and (a_bot, b_top, a_top)
    // To get outward normal at every wall, equivalent expression:
    //   (a_top, b_top, b_bot) and (a_top, b_bot, a_bot)  <-- same orientation
    for (let k = 0; k < PN; k++) {
      const a_top = gridIdx(perim[k].i, perim[k].j);
      const b_top = gridIdx(perim[(k + 1) % PN].i, perim[(k + 1) % PN].j);
      const a_bot = ring(k);
      const b_bot = ring(k + 1);
      indices.push(a_top, b_top, b_bot);
      indices.push(a_top, b_bot, a_bot);
    }
  } else {
    // ============ WITH BORDER ============

    // 2a) Inner top ring (z=maxZ) along the heightmap perimeter
    const innerRingStart = positions.length / 3;
    for (const e of perim) {
      const x = borderMm + e.i * pixelMm;
      const y = borderMm + (H - 1 - e.j) * pixelMm;
      positions.push(x, y, maxZ);
    }
    const innerRing = (k: number) => innerRingStart + ((k % PN) + PN) % PN;

    // 2b) Outer box: 4 back-plate corners (z=0) and 4 top corners (z=maxZ)
    const BL = positions.length / 3; positions.push(0, 0, 0);
    const BR = positions.length / 3; positions.push(totalWMm, 0, 0);
    const TR = positions.length / 3; positions.push(totalWMm, totalHMm, 0);
    const TL = positions.length / 3; positions.push(0, totalHMm, 0);
    const BL_T = positions.length / 3; positions.push(0, 0, maxZ);
    const BR_T = positions.length / 3; positions.push(totalWMm, 0, maxZ);
    const TR_T = positions.length / 3; positions.push(totalWMm, totalHMm, maxZ);
    const TL_T = positions.length / 3; positions.push(0, totalHMm, maxZ);

    // 2c) Back plate (normal -Z): BL, TL, TR  and  BL, TR, BR
    indices.push(BL, TL, TR);
    indices.push(BL, TR, BR);

    // 2d) Outer side walls (each face outward-normal).
    // Winding chosen so the cross product points OUT of the print, AND so each
    // wall's boundary edges traverse opposite to the back plate and border top.
    // -Y wall (y=0). Normal -Y.
    indices.push(BL, BR, BR_T);
    indices.push(BL, BR_T, BL_T);
    // +X wall (x=totalW). Normal +X.
    indices.push(BR, TR, TR_T);
    indices.push(BR, TR_T, BR_T);
    // +Y wall (y=totalH). Normal +Y.
    indices.push(TR, TL, TL_T);
    indices.push(TR, TL_T, TR_T);
    // -X wall (x=0). Normal -X.
    indices.push(TL, BL, BL_T);
    indices.push(TL, BL_T, TL_T);

    // 2e) Border top surface (z=maxZ): a flat ring connecting outer corners
    //     (BL_T, BR_T, TR_T, TL_T) to the inner ring (innerRing[0..PN-1]).
    //
    // perim layout reminder (CW from +Z):
    //   k=0           => grid(0, 0)        = inner top-LEFT corner
    //   k=W-1         => grid(W-1, 0)      = inner top-RIGHT corner
    //   k=W+H-2       => grid(W-1, H-1)    = inner bottom-RIGHT corner
    //   k=2W+H-3      => grid(0, H-1)      = inner bottom-LEFT corner
    //
    // For the TOP strip (between TL_T and TR_T, over inner ring k=0..W-1):
    //   Need normal +Z. Fan from TL_T over consecutive inner-ring pairs.
    //   Verified: (TL_T, innerRing(k), innerRing(k+1)) has +Z normal because the
    //   inner ring is CW from +Z, so traversing it with TL_T to the "north" gives
    //   triangles wound CCW from +Z.
    //
    // For each side we fan from the outer corner at its START to the outer corner at
    // its END; the corner triangle closes the gap.

    const innerCount = PN;

    // top side: k = 0..W-2 fan from TL_T; then close to TR_T
    for (let k = 0; k < W - 1; k++) {
      indices.push(TL_T, innerRing(k), innerRing(k + 1));
    }
    indices.push(TL_T, innerRing(W - 1), TR_T);

    // right side: k = W-1..W+H-3 fan from TR_T; then close to BR_T
    const rightEnd = W - 1 + (H - 1);
    for (let k = W - 1; k < rightEnd; k++) {
      indices.push(TR_T, innerRing(k), innerRing(k + 1));
    }
    indices.push(TR_T, innerRing(rightEnd), BR_T);

    // bottom side: k = rightEnd..rightEnd+W-2 fan from BR_T; close to BL_T
    const bottomEnd = rightEnd + (W - 1);
    for (let k = rightEnd; k < bottomEnd; k++) {
      indices.push(BR_T, innerRing(k), innerRing(k + 1));
    }
    indices.push(BR_T, innerRing(bottomEnd), BL_T);

    // left side: k = bottomEnd..innerCount-1 then wraps to 0
    for (let k = bottomEnd; k < innerCount; k++) {
      indices.push(BL_T, innerRing(k), innerRing(k + 1));
    }
    indices.push(BL_T, innerRing(innerCount), TL_T); // innerRing(innerCount)==innerRing(0)

    // 2f) Inner side walls (heightmap edge -> inner top ring), outward-facing.
    // Same orientation as the no-border side walls but with a_bot at z=maxZ (inner ring)
    // rather than z=0 (back plate). Inner walls FACE OUTWARD toward the border (i.e.
    // +Y for the top edge, +X for the right edge, etc.).
    for (let k = 0; k < PN; k++) {
      const a_top = gridIdx(perim[k].i, perim[k].j);
      const b_top = gridIdx(perim[(k + 1) % PN].i, perim[(k + 1) % PN].j);
      const a_bot = innerRing(k);
      const b_bot = innerRing(k + 1);
      indices.push(a_top, b_top, b_bot);
      indices.push(a_top, b_bot, a_bot);
    }
  }

  // ---------- Bounding box ----------
  let minX = Infinity, minY = Infinity, minZ_ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ_ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ_) minZ_ = z; if (z > maxZ_) maxZ_ = z;
  }

  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    bbox: { min: [minX, minY, minZ_], max: [maxX, maxY, maxZ_] },
    gridWidth: W,
    gridHeight: H,
  };
}

/**
 * Sine and cosine of every grid column's angle around the cylinder; angle 0
 * faces the viewer. On a closed cylinder column W would be column 0 again, so
 * the step is 1/W, not 1/(W-1). Shared by the cold build and the hot update so
 * they cannot disagree.
 */
function columnAngles(W: number, arcRad: number, isCylinder: boolean, colMap?: Float32Array) {
  const sin = new Float64Array(W), cos = new Float64Array(W);
  for (let i = 0; i < W; i++) {
    const u = colMap ? colMap[i] : isCylinder ? i / W : i / (W - 1);
    sin[i] = Math.sin((u - 0.5) * arcRad);
    cos[i] = Math.cos((u - 0.5) * arcRad);
  }
  return { sin, cos };
}

/**
 * Triangles of a wall, wound outwards. Its vertices are the front grid, W x H,
 * and then the back, W x `backRows`. A tube (`closed`: the last column joins the
 * first) is straight inside from top to bottom, so two back rows are enough for
 * it; a panel needs all H, for its ends.
 */
export function wallTriangles(W: number, H: number, backRows: number, closed: boolean): Uint32Array {
  const nCols = closed ? W : W - 1;                       // segments per row
  const nextI = closed ? (i: number) => (i + 1) % W : (i: number) => i + 1;
  // Exact size up front: a lamp has millions of triangles, far too many to
  // collect in plain arrays first.
  const indices = new Uint32Array(
    3 * (2 * nCols * (H - 1) + 2 * nCols * (backRows - 1) + 4 * nCols + (closed ? 0 : 4 * (H - 1))),
  );
  let t = 0;
  const triangle = (a: number, b: number, c: number) => {
    indices[t++] = a; indices[t++] = b; indices[t++] = c;
  };
  const frontIdx = (i: number, j: number) => j * W + i;
  const backIdx = (i: number, j: number) => (H + j) * W + i;

  // ---------- 1) Front (the relief) ----------
  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < nCols; i++) {
      const v00 = frontIdx(i, j),       v10 = frontIdx(nextI(i), j);
      const v01 = frontIdx(i, j + 1),   v11 = frontIdx(nextI(i), j + 1);
      triangle(v00, v01, v11);
      triangle(v00, v11, v10);
    }
  }

  // ---------- 2) Back (smooth) ----------
  for (let j = 0; j < backRows - 1; j++) {
    for (let i = 0; i < nCols; i++) {
      const v00 = backIdx(i, j),       v10 = backIdx(nextI(i), j);
      const v01 = backIdx(i, j + 1),   v11 = backIdx(nextI(i), j + 1);
      triangle(v00, v11, v01);
      triangle(v00, v10, v11);
    }
  }

  // ---------- 3) Top edge (j=0, +Y outward normal) ----------
  for (let i = 0; i < nCols; i++) {
    triangle(frontIdx(i, 0), frontIdx(nextI(i), 0), backIdx(nextI(i), 0));
    triangle(frontIdx(i, 0), backIdx(nextI(i), 0), backIdx(i, 0));
  }

  // ---------- 4) Bottom edge (j=H-1, -Y outward normal) ----------
  for (let i = 0; i < nCols; i++) {
    triangle(frontIdx(i, H - 1), backIdx(i, backRows - 1), backIdx(nextI(i), backRows - 1));
    triangle(frontIdx(i, H - 1), backIdx(nextI(i), backRows - 1), frontIdx(nextI(i), H - 1));
  }

  // A panel's two ends; a tube closes without them.
  if (!closed) {
    // ---------- 5) Left end (i=0) ----------
    for (let j = 0; j < H - 1; j++) {
      triangle(frontIdx(0, j), backIdx(0, j), backIdx(0, j + 1));
      triangle(frontIdx(0, j), backIdx(0, j + 1), frontIdx(0, j + 1));
    }

    // ---------- 6) Right end (i=W-1) ----------
    for (let j = 0; j < H - 1; j++) {
      triangle(backIdx(W - 1, j), frontIdx(W - 1, j), frontIdx(W - 1, j + 1));
      triangle(backIdx(W - 1, j), frontIdx(W - 1, j + 1), backIdx(W - 1, j + 1));
    }
  }
  return indices;
}

/** Bounding box of a flat xyz array, on top of the box `from` if given. */
export function bounds(positions: ArrayLike<number>, from?: Mesh['bbox']): Mesh['bbox'] {
  const min: Mesh['bbox']['min'] = from ? [...from.min] : [Infinity, Infinity, Infinity];
  const max: Mesh['bbox']['max'] = from ? [...from.max] : [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const c = positions[i + a];
      if (c < min[a]) min[a] = c;
      if (c > max[a]) max[a] = c;
    }
  }
  return { min, max };
}

/**
 * Build a curved (cylindrical arc) lithophane panel.
 *
 * The panel wraps around a cylinder whose axis runs along Y (height direction).
 * The inner (back, smooth) surface is at radius R; the outer (front, relief)
 * surface is at radius R + relief(pixel). The cylinder center is behind the
 * panel so the center of the front face is the closest point to the viewer.
 *
 * Coordinate system (same convention as buildMesh):
 *   x = chord direction (left-right)
 *   y = height direction (bottom to top of print)
 *   z = depth (positive toward viewer; front center at z = minThickness)
 *
 * Vertex layout:
 *   [0 .. W*H-1]   front grid (outer surface, with relief)
 *   [W*H .. ]      back surface (inner, smooth): W*H vertices for an arc. A
 *                  lamp's inner wall is straight from top to bottom, so it gets
 *                  just its two end rings (2*W), which halves the STL.
 *   The front grid is the first W*H vertices — updateFrontCurved relies on this.
 *
 * `colMap` / `rowMap` place columns and rows at the photo positions they were
 * sampled from. Pass the maps that sampled `h`, or the picture is distorted.
 */
export function buildCurvedMesh(
  h: Heightmap,
  p: CurvedMeshParams,
  colMap?: Float32Array,
  rowMap?: Float32Array,
): Mesh {
  const W = h.width, H = h.height;
  if (W < 2 || H < 2) throw new Error('Heightmap must be at least 2x2');

  const arcRad = p.arcDeg * Math.PI / 180;
  // Full cylinder (arcDeg >= 360): W columns cover the circle with no duplicate
  // endpoints — column W-1 is adjacent to column 0, not a repeated position.
  const isCylinder = p.arcDeg >= 360;
  const R = p.widthMm / arcRad;
  const mmPerPxH = (p.widthMm * H / W) / (H - 1);
  const totalH = (H - 1) * mmPerPxH;
  const minZ = p.minThicknessMm, maxZ = p.maxThicknessMm;
  const borderMm = Math.max(0, p.borderMm);
  const useColMap = colMap && colMap.length === W ? colMap : undefined;
  const useRowMap = rowMap && rowMap.length === H ? rowMap : undefined;
  if (isCylinder && useColMap && useColMap[W - 1] >= 1) {
    throw new Error('A lamp needs a wrapping column map: one ending at 1 puts two columns on the seam');
  }

  const { sin, cos } = columnAngles(W, arcRad, isCylinder, useColMap);
  const rowY = (j: number) => (useRowMap ? (1 - useRowMap[j]) * totalH : (H - 1 - j) * mmPerPxH);
  const backRows = isCylinder ? 2 : H;

  const positions = new Float32Array(W * (H + backRows) * 3);
  let v = 0;
  const vertex = (x: number, y: number, z: number) => {
    positions[v++] = x; positions[v++] = y; positions[v++] = z;
  };

  // Front grid: outer cylindrical surface with relief.
  for (let j = 0; j < H; j++) {
    const y = rowY(j);
    for (let i = 0; i < W; i++) {
      const r = R + reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
      vertex(r * sin[i], y, r * cos[i] - R);
    }
  }
  // Back: inner cylinder, smooth.
  for (let j = 0; j < backRows; j++) {
    const y = rowY(isCylinder ? j * (H - 1) : j);
    for (let i = 0; i < W; i++) vertex(R * sin[i], y, R * cos[i] - R);
  }

  const indices = wallTriangles(W, H, backRows, isCylinder);
  return {
    positions,
    indices,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    bbox: bounds(positions),
    gridWidth: W,
    gridHeight: H,
    colMap: useColMap,
    rowMap: useRowMap,
  };
}

// Append one watertight hexahedron (8 verts, 12 tris) into number[] arrays.
// Corners are supplied in slot order; the local frame (slot 0->2, 0->4, 0->1)
// must be right-handed for outward winding:
//   0:(a,lo,in) 1:(a,lo,out) 2:(b,lo,in) 3:(b,lo,out)
//   4:(a,hi,in) 5:(a,hi,out) 6:(b,hi,in) 7:(b,hi,out)
function appendHex(
  pos: number[], idx: number[], base: number,
  corners: Array<[number, number, number]>,
): void {
  for (const c of corners) pos.push(c[0], c[1], c[2]);
  const tris = [
    4, 5, 6, 6, 5, 7,  // +hi face
    0, 2, 1, 2, 3, 1,  // -lo face
    0, 4, 2, 2, 4, 6,  // -in face
    1, 3, 5, 3, 7, 5,  // +out face
    0, 1, 4, 1, 5, 4,  // -a face
    2, 6, 3, 6, 7, 3,  // +b face
  ];
  for (const t of tris) idx.push(base + t);
}

/**
 * A mesh with more closed solids added to it: `pos` and `idx` hold them, with
 * indices counted from their own first vertex. They come after the mesh's own
 * vertices, so the front grid stays where the hot path expects it.
 */
export function appendSolids(mesh: Mesh, pos: number[], idx: number[]): Mesh {
  const positions = new Float32Array(mesh.positions.length + pos.length);
  positions.set(mesh.positions);
  positions.set(pos, mesh.positions.length);
  const indices = new Uint32Array(mesh.indices.length + idx.length);
  indices.set(mesh.indices);
  for (let i = 0; i < idx.length; i++) indices[mesh.indices.length + i] = idx[i] + mesh.vertexCount;
  return {
    ...mesh, // also the focus maps: main.ts hot-updates the result via its colMap
    positions,
    indices,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
    bbox: bounds(pos, mesh.bbox),
  };
}

/**
 * Append one axis-aligned box (a separate closed shell, 8 verts / 12 tris) to
 * a mesh. Slot order follows appendHex with a = x, lo/hi = y, in/out = z, so
 * the box's last 8 vertices are [x0|x1] x [y0|y1] x [z0|z1] with the odd slots
 * at z = max[2] (callers may rewrite those in place).
 */
export function appendBoxMesh(
  mesh: Mesh, min: [number, number, number], max: [number, number, number],
): Mesh {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const pos: number[] = [], idx: number[] = [];
  appendHex(pos, idx, 0, [
    [x0, y0, z0], [x0, y0, z1], [x1, y0, z0], [x1, y0, z1],
    [x0, y1, z0], [x0, y1, z1], [x1, y1, z0], [x1, y1, z1],
  ]);
  return appendSolids(mesh, pos, idx);
}

/** Four corners, [distance from the axis, y] each: inner low, outer low, outer high, inner high. */
export type Profile = Array<[number, number]>;

/**
 * Sweep a profile round an axis, or part of the way, through `stations` places;
 * at(i, r) is the [x, z] of a point at distance r from the axis in place i.
 * Appends one closed solid to `pos` and `idx`: a ring if `closed`, otherwise
 * capped at both ends.
 */
export function sweep(
  pos: number[], idx: number[], profile: Profile, stations: number, closed: boolean,
  at: (i: number, r: number) => [number, number],
): void {
  const first = pos.length / 3;
  for (let i = 0; i < stations; i++) {
    for (const [r, y] of profile) {
      const [x, z] = at(i, r);
      pos.push(x, y, z);
    }
  }
  const v = (i: number, corner: number) => first + (i % stations) * 4 + corner % 4;
  const segments = closed ? stations : stations - 1;
  for (let i = 0; i < segments; i++) {
    for (let c = 0; c < 4; c++) {
      idx.push(v(i, c), v(i + 1, c + 1), v(i, c + 1));
      idx.push(v(i, c), v(i + 1, c), v(i + 1, c + 1));
    }
  }
  if (closed) return;
  idx.push(v(0, 0), v(0, 1), v(0, 2), v(0, 0), v(0, 2), v(0, 3));
  idx.push(v(segments, 0), v(segments, 2), v(segments, 1), v(segments, 0), v(segments, 3), v(segments, 2));
}

/**
 * Profiles of the rings that stiffen a tube inside both ends, from its bbox and
 * the distance of its inner wall from the axis. Each is `heightMm` tall where it
 * sticks out furthest. From there it slopes to the wall at 45 degrees: a flat
 * ledge at the upper end would be printed in mid-air. Both ends are the same, so
 * the tube can be printed and used either way up.
 */
export function endRings({ min, max }: Mesh['bbox'], wallMm: number, heightMm: number, depthMm: number): Profile[] {
  const y0 = min[1], y1 = max[1];
  // Low walls get smaller rings, so that the slope always fits.
  const h = Math.min(heightMm, (y1 - y0) / 2);
  const d = Math.min(depthMm, y1 - y0 - h);
  const inner = wallMm - d;
  return [
    [[inner, y1 - h], [wallMm, y1 - h - d], [wallMm, y1], [inner, y1]],
    [[inner, y0], [wallMm, y0], [wallMm, y0 + h + d], [inner, y0 + h]],
  ];
}

/**
 * Append a stability base to a curved wall. It hugs the curve: every part is a
 * slab swept along it, inwards from the back surface at radius R by baseDepthMm.
 *
 *   - Cylinder: a ring inside both ends, see endRings().
 *   - Panel: a foot along the bottom edge, baseHeightMm tall. It sticks out
 *     by baseDepthMm in front as well, or the panel would tip over forwards.
 *     Plus vertical ribs, ribWidthMm wide, evenly spread at least
 *     ribMinSpacingMm apart (0 = none: they show as dark lines when lit).
 *
 * Every part is its own closed solid that touches or overlaps the wall, not
 * part of the same surface; slicers join them.
 */
export function addBaseMesh(
  panel: Mesh,
  curve: { R: number; arcRad: number },
  baseHeightMm = 2,
  baseDepthMm = 2,
  ribWidthMm = 2,
  ribMinSpacingMm = 30,
): Mesh {
  const { R, arcRad } = curve;
  const rIn = R - baseDepthMm;    // inner radius = behind the panel, whose back is at R
  if (baseDepthMm <= 0 || rIn <= 0) return panel;

  const y0 = panel.bbox.min[1];
  const yt = panel.bbox.max[1];
  const halfArc = arcRad / 2;
  const arcLen = R * arcRad;
  const pos: number[] = [];
  const idx: number[] = [];

  // Sweep a profile from phiA to phiB in `seg` steps, or all the way round.
  const slab = (phiA: number, phiB: number, profile: Profile, seg: number, closed = false) =>
    sweep(pos, idx, profile, closed ? seg : seg + 1, closed, (i, r) => {
      const phi = phiA + (phiB - phiA) * (i / seg);
      return [r * Math.sin(phi), r * Math.cos(phi) - R]; // same convention as the panel
    });
  const upright = (rOut: number, yhi: number): Profile => [[rIn, y0], [rOut, y0], [rOut, yhi], [rIn, yhi]];

  if (arcRad >= 2 * Math.PI - 0.01) {
    if (baseHeightMm > 0) {
      const N = Math.max(8, Math.ceil(arcLen / 2));
      for (const ring of endRings(panel.bbox, R, baseHeightMm, baseDepthMm)) slab(-Math.PI, Math.PI, ring, N, true);
    }
  } else {
    if (baseHeightMm > 0) {
      const seg = Math.max(2, Math.ceil(arcLen / 2));
      slab(-halfArc, halfArc, upright(R + baseDepthMm, Math.min(yt, y0 + baseHeightMm)), seg);
    }
    if (ribWidthMm > 0) {
      const gaps = Math.max(1, Math.floor(arcLen / ribMinSpacingMm));
      const dphi = (ribWidthMm / 2) / R;
      for (let k = 0; k <= gaps; k++) {
        const phiC = -halfArc + (arcRad * k) / gaps;
        const a = Math.max(-halfArc, phiC - dphi);
        const b = Math.min(halfArc, phiC + dphi);
        if (b > a) slab(a, b, upright(R, yt), 1);
      }
    }
  }
  return pos.length === 0 ? panel : appendSolids(panel, pos, idx);
}

/**
 * Hot-path Z update for FLAT mesh: rewrites only the front-grid Z coordinates.
 */
export function updateFrontZ(
  positions: Float32Array,
  h: Heightmap,
  borderMm: number,
  _pixelMm: number,
  minZ: number,
  maxZ: number,
): void {
  const W = h.width, H = h.height;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const idx = (j * W + i) * 3;
      positions[idx + 2] = reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
    }
  }
}

/**
 * Hot-path update for CURVED mesh: rewrites both X and Z of front-grid vertices.
 * The front grid occupies the first W*H vertices (same layout as buildCurvedMesh).
 */
export function updateFrontCurved(
  positions: Float32Array,
  h: Heightmap,
  p: CurvedMeshParams,
  colMap?: Float32Array,
): void {
  const W = h.width, H = h.height;
  const arcRad = p.arcDeg * Math.PI / 180;
  const R = p.widthMm / arcRad;
  const minZ = p.minThicknessMm, maxZ = p.maxThicknessMm;
  const borderMm = p.borderMm;
  const isCylinder = p.arcDeg >= 360;
  const useColMap = colMap && colMap.length === W ? colMap : undefined;

  const { sin, cos } = columnAngles(W, arcRad, isCylinder, useColMap);

  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const r = R + reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
      const idx = (j * W + i) * 3;
      positions[idx + 0] = r * sin[i];
      // y (idx+1) unchanged — rowMap only affects the cold build, not hot updates
      positions[idx + 2] = r * cos[i] - R;
    }
  }
}

/**
 * Build a closed solid from a heightmap restricted to a cell mask — used for
 * outlines a full rectangular grid can't express (rounded corners, holes).
 *
 *   - Vertex grid W x H at `pitchMm`; image row 0 at the top (high Y), same
 *     convention as buildMesh. Front vertex (i, j) sits at z = thickness[j*W+i].
 *   - cellMask[(j)*(W-1)+i] = 1 includes the quad between vertices
 *     (i..i+1, j..j+1). Every included cell gets a front quad and a back quad
 *     (z = 0); every cell side facing an excluded cell or the grid edge gets a
 *     vertical wall, so the result is watertight for any mask.
 *   - The mask must not contain diagonal-only contacts (two included cells
 *     sharing just a corner) — those make a non-manifold vertex. See
 *     cleanDiagonalPinches().
 *
 * Vertex layout: [0 .. W*H-1] front grid, [W*H .. 2*W*H-1] back grid. Vertices
 * outside the mask stay in the buffer unreferenced, so the front grid keeps
 * its fixed W*H layout for hot-path Z updates.
 */
export function buildMaskedMesh(
  W: number, H: number, pitchMm: number,
  thickness: Float32Array, cellMask: Uint8Array,
): Mesh {
  if (W < 2 || H < 2) throw new Error('Heightmap must be at least 2x2');
  const CW = W - 1, CH = H - 1;
  const positions = new Float32Array(2 * W * H * 3);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i, f = k * 3, b = (W * H + k) * 3;
      positions[f] = positions[b] = i * pitchMm;
      positions[f + 1] = positions[b + 1] = (H - 1 - j) * pitchMm;
      positions[f + 2] = thickness[k]; // the back stays at z = 0
    }
  }

  const back = W * H;
  const inside = (i: number, j: number) =>
    i >= 0 && j >= 0 && i < CW && j < CH && cellMask[j * CW + i] === 1;
  // Count first, so the index buffer is allocated once at its final size.
  let count = 0;
  for (let j = 0; j < CH; j++) {
    for (let i = 0; i < CW; i++) {
      if (!inside(i, j)) continue;
      count += 4;
      if (!inside(i - 1, j)) count += 2;
      if (!inside(i, j + 1)) count += 2;
      if (!inside(i + 1, j)) count += 2;
      if (!inside(i, j - 1)) count += 2;
    }
  }
  const indices = new Uint32Array(count * 3);
  let t = 0;
  const triangle = (a: number, b: number, c: number) => {
    indices[t++] = a; indices[t++] = b; indices[t++] = c;
  };
  // Wall under the front half-edge a->b: traverse b->a on the wall, matching
  // back-face edge a'->b' (the back face runs b'->a').
  const wall = (a: number, b: number) => {
    triangle(b, a, a + back);
    triangle(b, a + back, b + back);
  };

  for (let j = 0; j < CH; j++) {
    for (let i = 0; i < CW; i++) {
      if (!inside(i, j)) continue;
      const v00 = j * W + i, v10 = v00 + 1;
      const v01 = v00 + W, v11 = v01 + 1;
      // Front (+Z), same split as buildMesh; back (-Z) is the mirror winding.
      triangle(v00, v01, v11);
      triangle(v00, v11, v10);
      triangle(v00 + back, v11 + back, v01 + back);
      triangle(v00 + back, v10 + back, v11 + back);
      // Front half-edges on each side: left v00->v01, bottom v01->v11,
      // right v11->v10, top v10->v00.
      if (!inside(i - 1, j)) wall(v00, v01);
      if (!inside(i, j + 1)) wall(v01, v11);
      if (!inside(i + 1, j)) wall(v11, v10);
      if (!inside(i, j - 1)) wall(v10, v00);
    }
  }

  // Bounding box over referenced vertices only.
  const used = new Uint8Array(2 * W * H);
  for (const v of indices) used[v] = 1;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < used.length; v++) {
    if (!used[v]) continue;
    for (let a = 0; a < 3; a++) {
      const c = positions[v * 3 + a];
      if (c < min[a]) min[a] = c;
      if (c > max[a]) max[a] = c;
    }
  }

  return {
    positions,
    indices,
    vertexCount: 2 * W * H,
    triangleCount: indices.length / 3,
    bbox: { min, max },
    gridWidth: W,
    gridHeight: H,
  };
}

/**
 * Remove diagonal-only contacts from a cell mask in place: wherever a 2x2
 * block has exactly one diagonal included, include the other diagonal too.
 * Repeats until stable (each pass only ever adds cells, so it terminates).
 */
export function cleanDiagonalPinches(mask: Uint8Array, CW: number, CH: number): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (let j = 0; j < CH - 1; j++) {
      for (let i = 0; i < CW - 1; i++) {
        const a = j * CW + i, b = a + 1, c = a + CW, d = c + 1;
        if (mask[a] && mask[d] && !mask[b] && !mask[c]) { mask[b] = mask[c] = 1; changed = true; }
        else if (mask[b] && mask[c] && !mask[a] && !mask[d]) { mask[a] = mask[d] = 1; changed = true; }
      }
    }
  }
}
