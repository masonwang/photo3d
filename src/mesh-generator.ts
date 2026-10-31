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
function reliefZ(
  lum: number, i: number, j: number, W: number, H: number,
  borderMm: number, minZ: number, maxZ: number,
): number {
  if (borderMm > 0 && (i === 0 || i === W - 1 || j === 0 || j === H - 1)) {
    return minZ;
  }
  return minZ + (1 - lum) * (maxZ - minZ);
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
 *   [0 .. W*H-1]        front grid (outer surface, with relief)
 *   [W*H .. 2*W*H-1]    back grid  (inner surface, smooth)
 *   The front grid is the first W*H vertices — updateFrontCurved relies on this.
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
  // Focus maps only apply to arc panels (not full cylinders) where both maps are provided.
  const useColMap = colMap && !isCylinder && colMap.length === W;
  const useRowMap = rowMap && rowMap.length === H;

  const positions: number[] = [];
  const indices: number[] = [];

  const colPhi = useColMap
    ? (i: number) => (colMap![i] - 0.5) * arcRad
    : isCylinder
      ? (i: number) => (i / W) * arcRad - arcRad / 2
      : (i: number) => (i / (W - 1) - 0.5) * arcRad;
  const rowY = useRowMap
    ? (j: number) => (1 - rowMap![j]) * totalH
    : (j: number) => (H - 1 - j) * mmPerPxH;
  const nCols = isCylinder ? W : W - 1;                   // segments per row
  const nextI = isCylinder ? (i: number) => (i + 1) % W : (i: number) => i + 1;

  // ---------- 1) Front grid (outer cylindrical surface with relief) ----------
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const phi = colPhi(i);
      const t = reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
      const r = R + t;
      positions.push(r * Math.sin(phi), rowY(j), r * Math.cos(phi) - R);
    }
  }
  const frontIdx = (i: number, j: number) => j * W + i;

  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < nCols; i++) {
      const v00 = frontIdx(i, j),       v10 = frontIdx(nextI(i), j);
      const v01 = frontIdx(i, j + 1),   v11 = frontIdx(nextI(i), j + 1);
      indices.push(v00, v01, v11);
      indices.push(v00, v11, v10);
    }
  }

  // ---------- 2) Back grid (inner cylindrical surface, smooth) ----------
  const backBase = W * H;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const phi = colPhi(i);
      positions.push(R * Math.sin(phi), rowY(j), R * Math.cos(phi) - R);
    }
  }
  const backIdx = (i: number, j: number) => backBase + j * W + i;

  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < nCols; i++) {
      const v00 = backIdx(i, j),       v10 = backIdx(nextI(i), j);
      const v01 = backIdx(i, j + 1),   v11 = backIdx(nextI(i), j + 1);
      indices.push(v00, v11, v01);
      indices.push(v00, v10, v11);
    }
  }

  // ---------- 3) Top wall (j=0, +Y outward normal) ----------
  for (let i = 0; i < nCols; i++) {
    indices.push(frontIdx(i, 0), frontIdx(nextI(i), 0), backIdx(nextI(i), 0));
    indices.push(frontIdx(i, 0), backIdx(nextI(i), 0), backIdx(i, 0));
  }

  // ---------- 4) Bottom wall (j=H-1, -Y outward normal) ----------
  for (let i = 0; i < nCols; i++) {
    indices.push(frontIdx(i, H - 1), backIdx(i, H - 1), backIdx(nextI(i), H - 1));
    indices.push(frontIdx(i, H - 1), backIdx(nextI(i), H - 1), frontIdx(nextI(i), H - 1));
  }

  // Side walls only for arc panels; a full cylinder closes without them.
  if (!isCylinder) {
    // ---------- 5) Left wall (i=0, outward tangential in -phi direction) ----------
    for (let j = 0; j < H - 1; j++) {
      indices.push(frontIdx(0, j), backIdx(0, j), backIdx(0, j + 1));
      indices.push(frontIdx(0, j), backIdx(0, j + 1), frontIdx(0, j + 1));
    }

    // ---------- 6) Right wall (i=W-1, outward tangential in +phi direction) ----------
    for (let j = 0; j < H - 1; j++) {
      indices.push(backIdx(W - 1, j), frontIdx(W - 1, j), frontIdx(W - 1, j + 1));
      indices.push(backIdx(W - 1, j), frontIdx(W - 1, j + 1), backIdx(W - 1, j + 1));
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
    colMap: useColMap ? colMap : undefined,
    rowMap: useRowMap ? rowMap : undefined,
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
  appendHex(pos, idx, mesh.vertexCount, [
    [x0, y0, z0], [x0, y0, z1], [x1, y0, z0], [x1, y0, z1],
    [x0, y1, z0], [x0, y1, z1], [x1, y1, z0], [x1, y1, z1],
  ]);
  const positions = new Float32Array(mesh.positions.length + 24);
  positions.set(mesh.positions);
  positions.set(pos, mesh.positions.length);
  const indices = new Uint32Array(mesh.indices.length + 36);
  indices.set(mesh.indices);
  indices.set(idx, mesh.indices.length);
  const bmin = mesh.bbox.min.map((v, a) => Math.min(v, min[a])) as [number, number, number];
  const bmax = mesh.bbox.max.map((v, a) => Math.max(v, max[a])) as [number, number, number];
  return {
    ...mesh,
    positions,
    indices,
    vertexCount: mesh.vertexCount + 8,
    triangleCount: mesh.triangleCount + 12,
    bbox: { min: bmin, max: bmax },
  };
}

/**
 * Append a stability base to a curved panel mesh. All geometry follows the
 * cylindrical back surface (outer radius R) and protrudes radially inward to
 * radius R - baseDepthMm, so the print face stays clean and the base hugs the
 * curve instead of chording flat across it.
 *
 * Structure (radial slabs swept along the arc):
 *   - One horizontal base bar spanning the full arc at the bottom strip
 *     (baseHeightMm tall), tessellated along the curve.
 *   - Vertical ribs running the full panel height, evenly spread along the arc
 *     with spacing never below ribMinSpacingMm (count = floor(arcLen / min)).
 *
 * Each element is a union of separate watertight hexahedra (the base is not a
 * single manifold with the panel — slicers union the overlapping solids).
 * Appended after the front-grid block so updateFrontCurved is unaffected.
 */
export function addBaseMesh(
  panel: Mesh,
  curve: { R: number; arcRad: number },
  baseHeightMm = 2,
  baseDepthMm = 2,
  ribWidthMm = 2,
  ribMinSpacingMm = 30,
): Mesh {
  if (baseDepthMm <= 0) return panel;

  const { R, arcRad } = curve;
  const rOut = R;                 // outer radius = panel back surface
  const rIn = R - baseDepthMm;    // inner radius = behind the panel
  if (rIn <= 0) return panel;

  const y0 = panel.bbox.min[1];
  const yt = panel.bbox.max[1];
  const halfArc = arcRad / 2;
  const arcLen = R * arcRad;

  // Point on the cylinder at radius r, angle phi (same convention as the panel).
  const pt = (r: number, phi: number, y: number): [number, number, number] =>
    [r * Math.sin(phi), y, r * Math.cos(phi) - R];

  const pos: number[] = [];
  const idx: number[] = [];
  let vc = 0; // appended vertex count (local, offset to global at merge time)

  // Sweep a radial slab over [phiA, phiB] x [ylo, yhi], tessellated into `seg`
  // angular segments so it follows the curve.
  const slab = (phiA: number, phiB: number, ylo: number, yhi: number, seg: number) => {
    for (let s = 0; s < seg; s++) {
      const pa = phiA + (phiB - phiA) * (s / seg);
      const pb = phiA + (phiB - phiA) * ((s + 1) / seg);
      appendHex(pos, idx, vc, [
        pt(rIn, pa, ylo), pt(rOut, pa, ylo),
        pt(rIn, pb, ylo), pt(rOut, pb, ylo),
        pt(rIn, pa, yhi), pt(rOut, pa, yhi),
        pt(rIn, pb, yhi), pt(rOut, pb, yhi),
      ]);
      vc += 8;
    }
  };

  if (arcRad >= 2 * Math.PI - 0.01) {
    // Lamp (full cylinder): annular rings at physical bottom AND top, no ribs.
    if (baseHeightMm > 0) {
      const N = Math.max(8, Math.ceil(arcLen / 2));
      slab(-Math.PI, Math.PI, Math.max(y0, yt - baseHeightMm), yt, N);
      slab(-Math.PI, Math.PI, y0, Math.min(yt, y0 + baseHeightMm), N);
    }
  } else {
    // Curved arc panel: base bar at bottom + vertical ribs.
    if (baseHeightMm > 0) {
      const baseYlo = Math.max(y0, yt - baseHeightMm);
      const seg = Math.max(2, Math.ceil(arcLen / 2));
      slab(-halfArc, halfArc, baseYlo, yt, seg);
    }
    if (ribWidthMm > 0) {
      const gaps = Math.max(1, Math.floor(arcLen / ribMinSpacingMm));
      const dphi = (ribWidthMm / 2) / R;
      for (let k = 0; k <= gaps; k++) {
        const phiC = -halfArc + (arcRad * k) / gaps;
        const a = Math.max(-halfArc, phiC - dphi);
        const b = Math.min(halfArc, phiC + dphi);
        if (b > a) slab(a, b, y0, yt, 1);
      }
    }
  }

  if (vc === 0) return panel;

  const newVC = panel.vertexCount + vc;
  const newTC = panel.triangleCount + idx.length / 3;
  const newPos = new Float32Array(newVC * 3);
  const newIdx = new Uint32Array(newTC * 3);
  newPos.set(panel.positions);
  newIdx.set(panel.indices);
  newPos.set(pos, panel.vertexCount * 3);
  const iOff = panel.triangleCount * 3;
  for (let i = 0; i < idx.length; i++) newIdx[iOff + i] = idx[i] + panel.vertexCount;

  // Expand the panel bbox by the appended base vertices.
  let mnx = panel.bbox.min[0], mny = panel.bbox.min[1], mnz = panel.bbox.min[2];
  let mxx = panel.bbox.max[0], mxy = panel.bbox.max[1], mxz = panel.bbox.max[2];
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < mnx) mnx = x; if (x > mxx) mxx = x;
    if (y < mny) mny = y; if (y > mxy) mxy = y;
    if (z < mnz) mnz = z; if (z > mxz) mxz = z;
  }

  return {
    positions: newPos,
    indices: newIdx,
    vertexCount: newVC,
    triangleCount: newTC,
    bbox: { min: [mnx, mny, mnz], max: [mxx, mxy, mxz] },
    gridWidth: panel.gridWidth,
    gridHeight: panel.gridHeight,
    // Carry the focus maps through: main.ts hot-updates this mesh via its colMap.
    colMap: panel.colMap,
    rowMap: panel.rowMap,
  };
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
  const useColMap = colMap && !isCylinder && colMap.length === W;

  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const phi = useColMap
        ? (colMap![i] - 0.5) * arcRad
        : isCylinder
          ? (i / W) * arcRad - arcRad / 2
          : (i / (W - 1) - 0.5) * arcRad;
      const t = reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
      const r = R + t;
      const idx = (j * W + i) * 3;
      positions[idx + 0] = r * Math.sin(phi);
      // y (idx+1) unchanged — rowMap only affects the cold build, not hot updates
      positions[idx + 2] = r * Math.cos(phi) - R;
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
      const k = j * W + i;
      const x = i * pitchMm, y = (H - 1 - j) * pitchMm;
      positions.set([x, y, thickness[k]], k * 3);
      positions.set([x, y, 0], (W * H + k) * 3);
    }
  }

  const back = W * H;
  const inside = (i: number, j: number) =>
    i >= 0 && j >= 0 && i < CW && j < CH && cellMask[j * CW + i] === 1;
  const indices: number[] = [];
  // Wall under the front half-edge a->b: traverse b->a on the wall, matching
  // back-face edge a'->b' (the back face runs b'->a').
  const wall = (a: number, b: number) => {
    indices.push(b, a, a + back);
    indices.push(b, a + back, b + back);
  };

  for (let j = 0; j < CH; j++) {
    for (let i = 0; i < CW; i++) {
      if (!inside(i, j)) continue;
      const v00 = j * W + i, v10 = v00 + 1;
      const v01 = v00 + W, v11 = v01 + 1;
      // Front (+Z), same split as buildMesh; back (-Z) is the mirror winding.
      indices.push(v00, v01, v11, v00, v11, v10);
      indices.push(v00 + back, v11 + back, v01 + back, v00 + back, v10 + back, v11 + back);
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
    indices: new Uint32Array(indices),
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
