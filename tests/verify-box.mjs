/**
 * Headless checks for the box lamp: its layout, the closed shell with four
 * reliefs and solid corner posts, whether each photo ends up on its own side in
 * the right place and unstretched, hot/cold parity, and the end rings. Writes
 * test_box.stl for verify_stl.py.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { SIDES, addBoxRings, boxLayout, buildBoxMesh, updateBoxRelief } from '../src/box.ts';
import { MAX_TRIANGLES } from '../src/mesh-generator.ts';
import { measure, printHours } from '../src/print-time.ts';
import { meshToBinaryStl, validateBinaryStlBuffer } from '../src/stl-writer.ts';
import { applyImageParams, resample } from '../src/image-processor.ts';
import { defaultParams } from '../src/store.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

let pass = 0;
let fail = 0;

function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  OK   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

// ---------- helpers ----------

/** Index-based topology of triangles from `first` on: bad undirected edges, bad half-edges, Euler chi. */
function topology(mesh, first = 0) {
  const und = new Map(), half = new Map(), used = new Set();
  const idx = mesh.indices;
  const key = (u, v) => u * 2 ** 26 + v; // numbers: text keys take 3x as long
  for (let t = first * 3; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    for (let k = 0; k < 3; k++) {
      const u = tri[k], v = tri[(k + 1) % 3];
      used.add(u);
      const uk = u < v ? key(u, v) : key(v, u);
      und.set(uk, (und.get(uk) ?? 0) + 1);
      half.set(key(u, v), (half.get(key(u, v)) ?? 0) + 1);
    }
  }
  let badEdges = 0, badHalf = 0;
  for (const c of und.values()) if (c !== 2) badEdges++;
  for (const c of half.values()) if (c !== 1) badHalf++;
  return { badEdges, badHalf, chi: used.size - und.size + idx.length / 3 - first };
}

/** Twice the area vector of triangle t. */
function normal({ positions: p, indices: idx }, t) {
  const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
  const u = [0, 1, 2].map(i => p[b + i] - p[a + i]), v = [0, 1, 2].map(i => p[c + i] - p[a + i]);
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

/** Signed volume of triangles [from, to) via the divergence theorem. */
function signedVolume(mesh, from = 0, to = mesh.triangleCount) {
  let v = 0;
  for (let t = from; t < to; t++) {
    const a = mesh.indices[t * 3] * 3, n = normal(mesh, t);
    v += (mesh.positions[a] * n[0] + mesh.positions[a + 1] * n[1] + mesh.positions[a + 2] * n[2]) / 6;
  }
  return v;
}

function checkClosed(label, mesh, expectedChi) {
  const topo = topology(mesh);
  check(`${label}: watertight (every edge shared by 2 tris)`, topo.badEdges === 0, `${topo.badEdges} bad edges`);
  check(`${label}: consistent winding`, topo.badHalf === 0, `${topo.badHalf} bad half-edges`);
  check(`${label}: Euler chi = ${expectedChi}`, topo.chi === expectedChi, `got ${topo.chi}`);
  const vol = signedVolume(mesh);
  check(`${label}: positive signed volume (outward-wound)`, vol > 0, `got ${vol.toFixed(2)}`);
}

/**
 * Someone standing in front of each side and looking at it: which way they look,
 * and which way their right hand points (forward x up). [x, z], from above.
 */
const LOOKING = { front: [0, -1], right: [-1, 0], back: [0, 1], left: [1, 0] };
const viewOf = (side, half) => {
  const [fx, fz] = LOOKING[side];
  // (fx, 0, fz) x (0, 1, 0) = (-fz, 0, fx)
  return (x, z) => ({ right: -fz * x + fx * (z + half), near: -(fx * x + fz * (z + half)) }); // mm from the axis
};

const minZ = 0.5, maxZ = 2.0;
const base = { ...defaultParams, contrast: 0, smoothingPx: 0, widthMm: 60, heightMm: 80, pixelsPerMm: 2, minThicknessMm: minZ, maxThicknessMm: maxZ };
const plain = (aspect = 4 / 3, faces = []) => ({ aspect, faces });
const four = (photo) => SIDES.map(() => photo);
/** The same brightness function on every side: (column, row, side) -> 0..1. */
const reliefs = (L, f) => SIDES.map((_, s) =>
  Float32Array.from({ length: L.cols * L.rows }, (_, k) => f(k % L.cols, Math.floor(k / L.cols), s)));

// ---------- layout ----------
console.log('\n=== box layout ===');
{
  const L = boxLayout(base, four(plain()));
  check('the grid has the requested resolution', L.cols === 119 && L.rows === 161 && L.pixelsPerMm === 2, `${L.cols} x ${L.rows}`);
  check('the picture ends one grid step short of the posts', Math.abs(L.pictureMm - 59) < 1e-9, `got ${L.pictureMm}`);
  check('no faces: an even grid, and nothing reported', L.facePixelsPerMm === null &&
    [L.rowMap, L.sides[0].colMap].every(m => m.every((v, i) => Math.abs(v - i / (m.length - 1)) < 1e-6)));

  const face = (x, y) => [{ x, y, w: 0.2, h: 0.15 }];
  for (const [who, faces] of [['', []], [' with faces', face(0.4, 0.2)]]) {
    const huge = boxLayout({ ...base, widthMm: 150, heightMm: 250, pixelsPerMm: 20 }, four(plain(4 / 3, faces)));
    const tris = 8 * huge.cols * huge.rows;
    check(`a huge box${who} stays near the triangle limit`, huge.pixelsPerMm < 20 && Math.abs(tris / MAX_TRIANGLES - 1) < 0.01,
      `${tris} triangles at ${huge.pixelsPerMm.toFixed(2)} px/mm`);
  }

  // Faces in different places: each side's columns crowd on its own.
  const photos = [plain(80 / 59, face(0.1, 0.1)), plain(80 / 59, face(0.7, 0.2)), plain(80 / 59, face(0.4, 0.3)), plain(80 / 59, face(0.5, 0.15))];
  const F = boxLayout(base, photos);
  const stepAt = (map, u) => { const i = map.findIndex(c => c >= u); return map[i] - map[i - 1]; };
  // An eighth more lines, all on the faces: one that takes up a fifth of the width gets 1.625 times as many there.
  const colsOnFace = 1 + 0.125 / 0.2, rowsOnFaces = 1 + 0.125 / (0.45 - 0.1);
  for (const [s, side] of SIDES.entries()) {
    const { colMap } = F.sides[s], on = stepAt(colMap, photos[s].faces[0].x + 0.1);
    const off = Math.max(stepAt(colMap, 0.05), stepAt(colMap, 0.98));
    check(`${side}: columns are closer on its face`, Math.abs(off / on - colsOnFace) < 0.02, `${(off / on).toFixed(2)}x`);
  }
  const flipped = boxLayout({ ...base, mirror: true }, photos);
  check('mirrored: they are closer where the face ends up', SIDES.every((_, s) => {
    const { colMap } = flipped.sides[s], on = stepAt(colMap, 1 - photos[s].faces[0].x - 0.1);
    return Math.abs(Math.max(stepAt(colMap, 0.05), stepAt(colMap, 0.98)) / on - colsOnFace) < 0.02;
  }));
  check('rows are closer from the highest face to the lowest', Math.abs(stepAt(F.rowMap, 0.8) / stepAt(F.rowMap, 0.12) - rowsOnFaces) < 0.02 &&
    Math.abs(stepAt(F.rowMap, 0.8) / stepAt(F.rowMap, 0.43) - rowsOnFaces) < 0.02);
  // Nobody pays for that: the lines are nowhere further apart than they were asked to be.
  const furthest = (L) => Math.max(...[[L.rowMap, L.heightMm], ...L.sides.map(s => [s.colMap, L.pictureMm])]
    .flatMap(([map, mm]) => Array.from(map.slice(1), (u, i) => (u - map[i]) * mm)));
  check('the rest keeps its resolution', furthest(F) < 0.505 && furthest(flipped) < 0.505, `up to ${furthest(F).toFixed(3)} mm apart`);
  const worst = Math.min(1 / (stepAt(F.rowMap, 0.2) * 80), ...SIDES.map((_, s) => 1 / (stepAt(F.sides[s].colMap, photos[s].faces[0].x + 0.1) * F.pictureMm)));
  check('reported resolution on faces is the real one', Math.abs(F.facePixelsPerMm / worst - 1) < 0.02, `reports ${F.facePixelsPerMm}, is ${worst}`);

  const mixed = boxLayout(base, [photos[0], plain(), photos[2], photos[3]]);
  check('one photo without faces: its columns are even', mixed.sides[1].colMap.every((v, i) => Math.abs(v - i / (mixed.cols - 1)) < 1e-6));
  check('it keeps its resolution, and the others their finer faces', furthest(mixed) < 0.505 && mixed.facePixelsPerMm > 2.5,
    `up to ${furthest(mixed).toFixed(3)} mm apart, faces ${mixed.facePixelsPerMm?.toFixed(2)} px/mm`);
}

// ---------- the shell ----------
console.log('\n=== box mesh ===');
const wave = (i, j, s) => 0.5 + 0.5 * Math.sin(i * (0.3 + s * 0.1) + j * 0.2); // another relief on every side
{
  const L = boxLayout(base, four(plain()));
  const box = buildBoxMesh(L, reliefs(L, wave), minZ, maxZ);
  const around = 4 * (L.cols + 3), half = 30;
  check('vertices: relief grid round all sides + two inner rings', box.vertexCount === around * (L.rows + 2) &&
    box.gridWidth === around && box.gridHeight === L.rows, `got ${box.vertexCount}`);
  check('triangles: outside + plain inner wall + top and bottom', box.triangleCount === 2 * around * (L.rows - 1) + 6 * around, `got ${box.triangleCount}`);
  checkClosed('box', box, 0); // a square tube is a torus, too
  const size = box.bbox.max.map((v, a) => v - box.bbox.min[a]);
  check('64 x 64 mm outside, 80 tall: the walls go around the 60 mm inside', [64, 80, 64].every((v, a) => Math.abs(size[a] - v) < 1e-3), `got ${size}`);
  check('centred on the axis, front wall at z = 0', Math.abs(box.bbox.min[0] + 32) < 1e-4 && Math.abs(box.bbox.max[2] - maxZ) < 1e-4);

  // Straight from the coordinates: how far out every vertex is, and on which side.
  const P = box.positions, grid = around * L.rows;
  let shellOk = true, innerOk = true, postsOk = 0, clear = true;
  for (let k = 0; k < box.vertexCount; k++) {
    const x = Math.abs(P[k * 3]), z = Math.abs(P[k * 3 + 2] + half), out = Math.max(x, z), along = Math.min(x, z);
    if (k >= grid) { if (Math.abs(out - half) > 1e-4) innerOk = false; continue; }
    if (out < half + minZ - 1e-4 || out > half + maxZ + 1e-4) shellOk = false;
    if (Math.abs(along - (half + maxZ)) < 1e-4) postsOk++;
    // Whatever is not a post stays in front of its own inner wall, away from the next side's relief.
    if (out < half + maxZ - 1e-4 && along > L.pictureMm / 2 + 1e-4) clear = false;
  }
  check('every wall is min..max thick', shellOk);
  check('the inside is a plain 60 mm square', innerOk);
  check('four solid corner posts from top to bottom', postsOk === 4 * L.rows, `${postsOk} corner vertices`);
  check('the relief never reaches past its own wall', clear);

  // Black right next to the posts could give zero-area triangles and vertices on
  // top of each other. Index checks can't see that.
  for (const [label, f] of [['black', () => 0], ['white', () => 1], ['black next to white', (i, j, s) => s % 2], ['checkerboard', (i, j) => (i + j) % 2]]) {
    const m = buildBoxMesh(L, reliefs(L, f), minZ, maxZ);
    const seen = new Set();
    for (let k = 0; k < m.vertexCount; k++) seen.add([0, 1, 2].map(a => Math.round(m.positions[k * 3 + a] * 1e4)).join());
    let least = Infinity;
    for (let t = 0; t < m.triangleCount; t++) least = Math.min(least, Math.hypot(...normal(m, t)) / 2);
    check(`${label}: no two vertices in one place, no flat triangle`, seen.size === m.vertexCount && least > 1e-3 && signedVolume(m) > 0,
      `${m.vertexCount - seen.size} doubles, smallest triangle ${least.toExponential(1)} mm2`);
  }
}

// ---------- the photos on the box ----------
console.log('\n=== box: every photo keeps its shape and place ===');
{
  // Four bright photos of different proportions, each with one dark square, 60 x
  // 60 pixels, somewhere else. Dark is thick, so on the box the square stands out.
  const shots = [
    { w: 300, h: 400, x: 0.55, y: 0.2 },
    { w: 600, h: 400, x: 0.45, y: 0.6 },
    { w: 400, h: 400, x: 0.3, y: 0.35 },
    { w: 300, h: 600, x: 0.2, y: 0.45 },
  ].map(({ w, h, x, y }) => {
    const data = new Float32Array(w * h).fill(1);
    for (let row = Math.round(y * h); row < Math.round(y * h) + 60; row++) data.fill(0, row * w + Math.round(x * w), row * w + Math.round(x * w) + 60);
    return { w, h, data, spot: { x, y, w: 60 / w, h: 60 / h } };
  });

  /** Lay out, sample and build a box, then measure the thick spot on every side. */
  const make = (params, photos, withFaces) => {
    const L = boxLayout(params, photos.map(({ w, h, spot }) => ({ aspect: h / w, faces: withFaces ? [spot] : [] })));
    const lum = photos.map(({ w, h, data }, s) =>
      applyImageParams(resample(data, w, h, L.sides[s].sampleCols, L.sides[s].sampleRows), L.cols, L.rows, params).data);
    const mesh = buildBoxMesh(L, lum, minZ, maxZ);
    const half = params.widthMm / 2, P = mesh.positions, top = mesh.bbox.max[1];
    const spots = SIDES.map((side) => {
      const view = viewOf(side, half);
      let r0 = Infinity, r1 = -Infinity, d0 = Infinity, d1 = -Infinity;
      for (let k = 0; k < mesh.gridWidth * mesh.gridHeight; k++) {
        const { right, near } = view(P[k * 3], P[k * 3 + 2]);
        if (near - half < (minZ + maxZ) / 2 || Math.abs(right) > half - 1e-3) continue; // thin, or not this side's picture
        const down = top - P[k * 3 + 1];
        r0 = Math.min(r0, right); r1 = Math.max(r1, right); d0 = Math.min(d0, down); d1 = Math.max(d1, down);
      }
      return { right: (r0 + r1) / 2, down: (d0 + d1) / 2, w: r1 - r0, h: d1 - d0 };
    });
    return { L, mesh, lum, spots };
  };

  const step = 1.6; // measured on grid points, so up to a step short on each side
  const cases = [
    { label: 'four photos', params: base, photos: shots },
    { label: 'four photos, mirrored', params: { ...base, mirror: true }, photos: shots },
    { label: 'four photos with faces', params: base, photos: shots, faces: true },
    { label: 'four photos with faces, mirrored', params: { ...base, mirror: true }, photos: shots, faces: true },
    { label: 'one photo on all sides', params: base, photos: four(shots[0]), faces: true },
    { label: 'low box', params: { ...base, heightMm: 45 }, photos: shots, faces: true },
    { label: 'tall box', params: { ...base, heightMm: 150 }, photos: shots, faces: true },
  ];
  for (const c of cases) {
    const m = make(c.params, c.photos, c.faces);
    const { heightMm } = c.params, W = m.L.pictureMm;
    check(`${c.label}: ${heightMm} mm tall`, Math.abs(m.mesh.bbox.max[1] - m.mesh.bbox.min[1] - heightMm) < 1e-3);
    SIDES.forEach((side, s) => {
      const { w, h, spot } = c.photos[s], got = m.spots[s];
      // A photo pixel is as big in both directions as the side that needs it larger allows.
      const mmPerPx = Math.max(W / w, heightMm / h), size = 60 * mmPerPx;
      // The rest of the photo is trimmed: around the face if there is one, else from the middle.
      const from = (centre, share) => Math.min(1 - share, Math.max(0, centre - share / 2));
      const seen = { w: W / mmPerPx / w, h: heightMm / mmPerPx / h }; // share of the photo on the box
      const mid = { x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 };
      const u = (mid.x - from(c.faces ? mid.x : 0.5, seen.w)) / seen.w, v = (mid.y - from(c.faces ? mid.y : 0.5, seen.h)) / seen.h;
      const right = (c.params.mirror ? 0.5 - u : u - 0.5) * W, down = v * heightMm;
      check(`${c.label}: ${side} has its own photo, the square still a square of ${size.toFixed(0)} mm`,
        Math.abs(got.w - size) < step && Math.abs(got.h - size) < step, `got ${got.w.toFixed(1)} x ${got.h.toFixed(1)}`);
      check(`${c.label}: ${side}, in the right place`, Math.abs(got.right - right) < step && Math.abs(got.down - down) < step,
        `got ${got.right.toFixed(1)} mm right, ${got.down.toFixed(1)} down; expected ${right.toFixed(1)}, ${down.toFixed(1)}`);
    });
  }

  // Artifact for verify_stl.py: without the end rings, which are separate solids
  // that touch the walls (coordinate dedup would weld them). Coarse and small, to
  // keep the committed file small.
  const small = make({ ...base, widthMm: 40, heightMm: 50, pixelsPerMm: 1 }, shots, true);
  checkClosed('four photos', small.mesh, 0);
  const buf = meshToBinaryStl(small.mesh, 'test_box.stl');
  check('test_box.stl: STL buffer valid', validateBinaryStlBuffer(buf) === null);
  writeFileSync(resolve(__dirname, 'test_box.stl'), Buffer.from(buf));

  // As printed: upright, on the plate.
  const view = new DataView(buf);
  let lo = Infinity, hi = -Infinity;
  for (let t = 0; t < small.mesh.triangleCount; t++) for (let v = 0; v < 3; v++) {
    const z = view.getFloat32(84 + t * 50 + 12 + v * 12 + 8, true);
    lo = Math.min(lo, z); hi = Math.max(hi, z);
  }
  check('test_box.stl: stands on the plate, full height', Math.abs(lo) < 1e-4 && Math.abs(hi - 50) < 1e-4, `z ${lo}..${hi}`);
}

// ---------- hot path == cold path ----------
console.log('\n=== box hot/cold parity (updateBoxRelief vs buildBoxMesh) ===');
{
  const other = (i, j, s) => ((i * 7 + j * 3 + s) % 11) / 10;
  const face = [{ x: 0.3, y: 0.1, w: 0.3, h: 0.3 }];
  for (const [label, photos] of [['even grid', four(plain())], ['faces', four(plain(4 / 3, face))]]) {
    const L = boxLayout(base, photos);
    // main.ts updates the mesh with its end rings on. A new maximum thickness moves the posts, too.
    const mesh = addBoxRings(buildBoxMesh(L, reliefs(L, wave), minZ, maxZ), L, 2, 2);
    updateBoxRelief(mesh.positions, L, reliefs(L, other), 0.8, 3.4);
    const cold = addBoxRings(buildBoxMesh(L, reliefs(L, other), 0.8, 3.4), L, 2, 2);
    let d = 0;
    for (let k = 0; k < cold.positions.length; k++) d = Math.max(d, Math.abs(mesh.positions[k] - cold.positions[k]));
    check(`${label}: hot update matches a rebuild (all vertices, end rings included)`, d === 0, `max diff ${d.toExponential(2)} mm`);
    let corners = 0;
    for (let k = 0; k < mesh.gridWidth * mesh.gridHeight; k++) {
      if ([mesh.positions[k * 3], mesh.positions[k * 3 + 2] + 30].every(v => Math.abs(Math.abs(v) - 33.4) < 1e-4)) corners++;
    }
    check(`${label}: the posts are now 3.4 mm thick`, corners === 4 * L.rows, `${corners} corner vertices`);
  }
}

// ---------- end rings ----------
console.log('\n=== box end rings ===');
{
  const L = boxLayout(base, four(plain())), half = 30;
  const box = buildBoxMesh(L, reliefs(L, wave), minZ, maxZ);
  const h = 3, depth = 2, full = addBoxRings(box, L, h, depth);
  check('two rings of 32 triangles, after the box\'s own', full.triangleCount === box.triangleCount + 64 && full.vertexCount === box.vertexCount + 32 &&
    box.positions.every((v, k) => v === full.positions[k]) && box.indices.every((v, k) => v === full.indices[k]));
  const topo = topology(full, box.triangleCount);
  check('both are closed rings', topo.badEdges === 0 && topo.badHalf === 0 && topo.chi === 0, JSON.stringify(topo));
  // Squares of half-width r = inner + s are 8r round and h + s tall: 8 r (h + s) summed over s = 0..depth.
  const inner = half - depth;
  const want = 8 * (inner * h * depth + (inner + h) * depth ** 2 / 2 + depth ** 3 / 3);
  for (const [end, t] of [['top', box.triangleCount], ['bottom', box.triangleCount + 32]]) {
    const vol = signedVolume(full, t, t + 32);
    check(`${end} ring: outward-wound, of the right volume`, Math.abs(vol / want - 1) < 1e-3, `got ${vol.toFixed(1)}, expected ${want.toFixed(1)}`);
  }
  let inside = true, wall = [0, 0], edge = [0, 0]; // heights at the wall and at the inner edge, top and bottom ring
  for (let k = box.vertexCount; k < full.vertexCount; k++) {
    const out = Math.max(Math.abs(full.positions[k * 3]), Math.abs(full.positions[k * 3 + 2] + half)), y = full.positions[k * 3 + 1];
    const end = y > 40 ? 0 : 1, tall = end ? y : 80 - y;
    if (Math.abs(out - half) < 1e-4) wall[end] = Math.max(wall[end], tall);
    else if (Math.abs(out - (half - depth)) < 1e-4) edge[end] = Math.max(edge[end], tall);
    else inside = false;
  }
  check('they touch the inner wall and stick out 2 mm', inside);
  check('3 mm tall at the inner edge, 5 at the wall', wall.every(v => Math.abs(v - 5) < 1e-4) && edge.every(v => Math.abs(v - 3) < 1e-4), `${wall} / ${edge}`);
  let flattest = 0; // share of its area that a face looking at the middle has facing up or down
  for (let t = box.triangleCount; t < full.triangleCount; t++) {
    const n = normal(full, t), towardsMiddle = t < box.triangleCount + 32 ? -n[1] : n[1];
    flattest = Math.max(flattest, towardsMiddle / Math.hypot(...n));
  }
  check('no ledge flatter than 45 degrees, whichever end is up', flattest > 0.7 && flattest < Math.SQRT1_2 + 1e-4, `${(Math.asin(flattest) * 180 / Math.PI).toFixed(1)} degrees`);
  check('depth, height or room 0: no rings', [[h, 0], [0, depth], [h, half]].every(([a, b]) => addBoxRings(box, L, a, b) === box));
}

// ---------- print time ----------
console.log('\n=== box print time ===');
{
  const L = boxLayout(base, four(plain())), half = 30;
  const perLayer = (f) => { const m = measure(buildBoxMesh(L, reliefs(L, f), minZ, maxZ), half, true); return m.reliefMm2 / m.heightMm; };
  // Brightness 2/3 is 1 mm thick, which leaves 1 mm up to each of the posts' edges.
  const flat = perLayer(() => 2 / 3);
  check('flat pictures: 8 mm in and out per layer, at the posts', Math.abs(flat - 8) < 0.01, `got ${flat}`);
  for (const [s, side] of SIDES.entries()) {
    // Steps of 1 mm every 6 columns: 19 of them, and then only the left post is higher than the picture.
    const stepped = perLayer((i, j, at) => (at === s && Math.floor(i / 6) % 2 ? 0 : 2 / 3));
    check(`${side}: 19 steps of 1 mm on it count in full`, Math.abs(stepped - 26) < 0.01, `got ${stepped}`);
  }
  const bare = buildBoxMesh(L, reliefs(L, wave), minZ, maxZ), ringed = addBoxRings(bare, L, 2, 2);
  const a = measure(bare, half, true), b = measure(ringed, half, true);
  check('volume is that of the mesh, rings included', Math.abs(b.volumeMm3 / signedVolume(ringed) - 1) < 1e-4 && b.volumeMm3 > a.volumeMm3 + 1000);
  check('the end rings are no relief', Math.abs(a.reliefMm2 - b.reliefMm2) < 1e-6 * a.reliefMm2);

  // Hours a slicer gives for box lamps from this app: 0.16 mm layers, solid,
  // 0.4 mm nozzle, on a fast and an ordinary printer. printHours was not fitted to them.
  const slices = [ // label, height mm, volume mm3, relief mm2, hours fast, hours ordinary
    ['calm photo', 100, 43789, 2560, 2.65, 6.15],
    ['busy photo', 100, 43000, 6576, 3.75, 8.43],
    ['four photos', 100, 43733, 4869, 3.34, 7.62],
    ['four photos, with AI depth', 100, 46161, 3299, 3.06, 6.71],
    ['small', 60, 17834, 2369, 1.54, 3.41],
    ['large', 150, 99350, 6204, 5.67, 14.28],
    ['3.2 mm thick', 100, 65918, 8764, 4.93, 11.83],
  ];
  for (const [label, heightMm, volumeMm3, reliefMm2, fast, ordinary] of slices) {
    const est = printHours({ heightMm, volumeMm3, reliefMm2 });
    check(`${label}: close to the slicer`, Math.abs(est.fast / fast - 1) < 0.2 && Math.abs(est.ordinary / ordinary - 1) < 0.2,
      `${est.fast.toFixed(2)} and ${est.ordinary.toFixed(2)} h, slicer ${fast} and ${ordinary}`);
  }
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — box lamp checks (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
