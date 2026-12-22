/**
 * Headless checks for curved geometry: arc panels, the full-cylinder lamp,
 * face-focus (non-uniform) grids, where the photo ends up on a lamp, the
 * stability base, which way up it prints, and the print-time estimate.
 * Writes test_curved*.stl / test_lamp*.stl for verify_stl.py.
 *
 * verify.mjs covers the flat buildMesh path; this file covers lampLayout /
 * buildCurvedMesh / updateFrontCurved / addBaseMesh / printHours.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  MAX_TRIANGLES, addBaseMesh, appendBoxMesh, buildCurvedMesh, capResolution, updateFrontCurved,
} from '../src/mesh-generator.ts';
import { formatHours, measure, printHours } from '../src/print-time.ts';
import { lampLayout } from '../src/lamp.ts';
import { meshToBinaryStl, validateBinaryStlBuffer } from '../src/stl-writer.ts';
import { applyImageParams, computeFocusMap, repeatColumns, resample } from '../src/image-processor.ts';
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

function bumpHeightmap(W, H) {
  const data = new Float32Array(W * H);
  const cx = (W - 1) / 2, cy = (H - 1) / 2, s = Math.min(W, H) / 4;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const dx = i - cx, dy = j - cy;
      data[j * W + i] = Math.exp(-(dx * dx + dy * dy) / (2 * s * s));
    }
  }
  return { width: W, height: H, data };
}

// Different content from the bump, including pure black at the edges, so a
// hot update genuinely moves vertices.
function stripeHeightmap(W, H) {
  const data = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) data[j * W + i] = (i % 7) / 6 * (j / (H - 1));
  }
  return { width: W, height: H, data };
}

/** Index-based topology: bad undirected edges, bad half-edges, Euler chi. */
function topology(mesh) {
  const und = new Map(), half = new Map(), used = new Set();
  const idx = mesh.indices;
  const key = (u, v) => u * 2 ** 26 + v; // numbers: text keys take 3x as long
  for (let t = 0; t < idx.length; t += 3) {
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
  const chi = used.size - und.size + idx.length / 3;
  return { badEdges, badHalf, chi };
}

/** Signed volume of triangles [triStart, triEnd) via the divergence theorem. */
function signedVolume(mesh, triStart = 0, triEnd = mesh.triangleCount) {
  const p = mesh.positions, idx = mesh.indices;
  let v = 0;
  for (let t = triStart; t < triEnd; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
       - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
       + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** Radial distance of vertex k from the cylinder axis (x=0, z=-R, along Y). */
function radius(mesh, k, R) {
  const p = mesh.positions;
  return Math.hypot(p[k * 3], p[k * 3 + 2] + R);
}

function checkClosed(label, mesh, expectedChi) {
  const topo = topology(mesh);
  check(`${label}: watertight (every edge shared by 2 tris)`, topo.badEdges === 0, `${topo.badEdges} bad edges`);
  check(`${label}: consistent winding`, topo.badHalf === 0, `${topo.badHalf} bad half-edges`);
  check(`${label}: Euler chi = ${expectedChi}`, topo.chi === expectedChi, `got ${topo.chi}`);
  const vol = signedVolume(mesh);
  check(`${label}: positive signed volume (outward-wound)`, vol > 0, `got ${vol.toFixed(2)}`);
  return vol;
}

function writeStl(mesh, name) {
  const buf = meshToBinaryStl(mesh, name);
  const err = validateBinaryStlBuffer(buf);
  check(`${name}: STL buffer valid`, err === null, err ?? '');
  writeFileSync(resolve(__dirname, name), Buffer.from(buf));
  return buf;
}

function maxFrontDiff(a, b, W, H) {
  let d = 0;
  for (let k = 0; k < W * H * 3; k++) d = Math.max(d, Math.abs(a[k] - b[k]));
  return d;
}

const minZ = 0.8, maxZ = 3.0;

// ---------- curved arc panel ----------
console.log('\n=== curved arc panel (90°) ===');
{
  const W = 60, H = 40;
  const p = { widthMm: 60, arcDeg: 90, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const arcRad = p.arcDeg * Math.PI / 180;
  const R = p.widthMm / arcRad;
  const totalH = p.widthMm * H / W;
  const mesh = buildCurvedMesh(bumpHeightmap(W, H), p);

  check('vertex count = 2*W*H (front + back grid)', mesh.vertexCount === 2 * W * H, `got ${mesh.vertexCount}`);
  const expectedTris = 2 * 2 * (W - 1) * (H - 1) + 2 * 2 * (W - 1) + 2 * 2 * (H - 1);
  check('triangle count = surfaces + 4 walls', mesh.triangleCount === expectedTris, `got ${mesh.triangleCount}, expected ${expectedTris}`);

  const vol = checkClosed('arc', mesh, 2);
  // Shell volume bounds: thinnest possible vs thickest possible panel.
  const vLo = 0.5 * arcRad * ((R + minZ) ** 2 - R * R) * totalH * 0.98;
  const vHi = 0.5 * arcRad * ((R + maxZ) ** 2 - R * R) * totalH;
  check('arc: volume between min/max-thickness shells', vol > vLo && vol < vHi,
    `got ${vol.toFixed(1)}, bounds ${vLo.toFixed(1)}..${vHi.toFixed(1)}`);

  let frontOk = true, backOk = true;
  for (let k = 0; k < W * H; k++) {
    const r = radius(mesh, k, R);
    if (r < R + minZ - 1e-3 || r > R + maxZ + 1e-3) frontOk = false;
  }
  for (let k = W * H; k < 2 * W * H; k++) {
    if (Math.abs(radius(mesh, k, R) - R) > 1e-3) backOk = false;
  }
  check('arc: front grid radius within [R+min, R+max]', frontOk);
  check('arc: back grid lies on radius R', backOk);

  check('arc: height = widthMm * H / W', Math.abs(mesh.bbox.max[1] - mesh.bbox.min[1] - totalH) < 1e-3,
    `got ${(mesh.bbox.max[1] - mesh.bbox.min[1]).toFixed(3)}, expected ${totalH.toFixed(3)}`);
  const chordLo = (R + minZ) * Math.sin(arcRad / 2), chordHi = (R + maxZ) * Math.sin(arcRad / 2);
  check('arc: half-chord X extent matches arc angle',
    mesh.bbox.max[0] >= chordLo - 1e-3 && mesh.bbox.max[0] <= chordHi + 1e-3 &&
    Math.abs(mesh.bbox.max[0] + mesh.bbox.min[0]) < 1e-3,
    `got ${mesh.bbox.min[0].toFixed(3)}..${mesh.bbox.max[0].toFixed(3)}`);

  writeStl(mesh, 'test_curved.stl');
}

// ---------- curved arc panel with border clamp ----------
console.log('\n=== curved arc panel with border ===');
{
  const W = 50, H = 30;
  const p = { widthMm: 50, arcDeg: 120, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 2 };
  const R = p.widthMm / (p.arcDeg * Math.PI / 180);
  // All-black heightmap: without the clamp every front vertex would sit at maxZ.
  const black = { width: W, height: H, data: new Float32Array(W * H) };
  const mesh = buildCurvedMesh(black, p);
  checkClosed('arc+border', mesh, 2);

  let ringOk = true, innerOk = true;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const r = radius(mesh, j * W + i, R);
      const edge = i === 0 || i === W - 1 || j === 0 || j === H - 1;
      if (edge && Math.abs(r - (R + minZ)) > 1e-3) ringOk = false;
      if (!edge && Math.abs(r - (R + maxZ)) > 1e-3) innerOk = false;
    }
  }
  check('arc+border: outermost ring clamped to minZ', ringOk);
  check('arc+border: interior black pixels at maxZ', innerOk);

  writeStl(mesh, 'test_curved_border.stl');
}

// ---------- full-cylinder lamp ----------
console.log('\n=== lamp (360°) ===');
{
  const W = 120, H = 40;
  const p = { widthMm: 100 * Math.PI, arcDeg: 360, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const R = p.widthMm / (2 * Math.PI);
  const mesh = buildCurvedMesh(bumpHeightmap(W, H), p);

  // The inner wall is straight, so two rings of vertices are enough for it.
  const expectedTris = 2 * W * (H - 1) + 2 * W + 2 * 2 * W;
  check('lamp: triangle count = relief + plain inner wall + top/bottom', mesh.triangleCount === expectedTris,
    `got ${mesh.triangleCount}, expected ${expectedTris}`);
  check('lamp: vertex count = relief grid + two inner rings', mesh.vertexCount === W * H + 2 * W, `got ${mesh.vertexCount}`);
  let ringsOk = true;
  for (let i = 0; i < 2 * W; i++) {
    const k = W * H + i;
    if (Math.abs(radius(mesh, k, R) - R) > 1e-3) ringsOk = false;
    if (Math.abs(mesh.positions[k * 3 + 1] - (i < W ? mesh.bbox.max[1] : mesh.bbox.min[1])) > 1e-4) ringsOk = false;
  }
  check('lamp: inner rings on radius R, at the top and bottom', ringsOk);
  // A closed tube is a torus: chi = 0.
  checkClosed('lamp', mesh, 0);
  check('lamp: diameter ≈ 2R', Math.abs(mesh.bbox.max[0] - mesh.bbox.min[0] - 2 * R) < 2 * maxZ + 1e-3,
    `got ${(mesh.bbox.max[0] - mesh.bbox.min[0]).toFixed(2)}, R=${R.toFixed(2)}`);

  writeStl(mesh, 'test_lamp.stl');

  let refused = false;
  try { buildCurvedMesh(bumpHeightmap(W, H), p, computeFocusMap(W, 0.3, 0.6, 5)); } catch { refused = true; }
  check('lamp: a column map that does not wrap is refused', refused);
}

// ---------- the photo on the lamp ----------
console.log('\n=== lamp: the photo keeps its shape and place ===');
{
  // A dark 3:4 portrait with one bright square on it. Bright is thin, so on the
  // lamp the square is where the wall is thin; it must still be a square, in the
  // same place, whatever the grid does. (The app used to space the grid for the
  // face but sample it evenly, which stretched faces almost threefold.)
  const PW = 300, PH = 400;
  const spot = { x: 0.55, y: 0.2, w: 0.2, h: 0.15 }; // 60 x 60 pixels
  const photo = new Float32Array(PW * PH);
  for (let y = spot.y * PH; y < (spot.y + spot.h) * PH - 1e-6; y++) {
    photo.fill(1, y * PW + spot.x * PW, y * PW + (spot.x + spot.w) * PW);
  }
  const p = { ...defaultParams, contrast: 0, smoothingPx: 0, widthMm: 100 * Math.PI, arcDeg: 360,
    heightMm: 0, pixelsPerMm: 1, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const autoH = p.widthMm * PH / PW;

  /** Lay out, sample and build a lamp, then measure the thin spot on it. */
  const make = (params, faces) => {
    const L = lampLayout(params, PH / PW, faces);
    const W = L.colMap.length, H = L.rowMap.length;
    const one = resample(photo, PW, PH, L.sampleCols, L.sampleRows);
    const lum = applyImageParams(repeatColumns(one, W / L.copies, L.copies), W, H, params);
    const mesh = buildCurvedMesh(lum, params, L.colMap, L.rowMap);
    const R = params.widthMm / (params.arcDeg * Math.PI / 180), P = mesh.positions, top = mesh.bbox.max[1];
    const half = params.widthMm / L.copies / 2; // the copy that faces front
    let a0 = Infinity, a1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < W * H; k++) {
      if (radius(mesh, k, R) - R > (minZ + maxZ) / 2) continue;
      const arc = Math.atan2(P[k * 3], P[k * 3 + 2] + R) * R; // mm from the front centre
      const down = top - P[k * 3 + 1];
      if (Math.abs(arc) > half) continue;
      a0 = Math.min(a0, arc); a1 = Math.max(a1, arc); y0 = Math.min(y0, down); y1 = Math.max(y1, down);
    }
    return { L, mesh, lum, R, heightMm: top - mesh.bbox.min[1], arc: (a0 + a1) / 2, down: (y0 + y1) / 2, w: a1 - a0, h: y1 - y0 };
  };

  const face = [spot];
  const cases = [
    { label: 'even grid', params: p, faces: [], height: autoH },
    { label: 'face', params: p, faces: face, height: autoH },
    { label: 'face, mirrored', params: { ...p, mirror: true }, faces: face, height: autoH },
    { label: 'face, height 200', params: { ...p, heightMm: 200 }, faces: face, height: 200 },
    { label: 'face, height 600', params: { ...p, heightMm: 600 }, faces: face, height: 600 },
    { label: 'face, height 600, mirrored', params: { ...p, heightMm: 600, mirror: true }, faces: face, height: 600 },
    { label: '2 around', params: { ...p, copies: 2, pixelsPerMm: 2 }, faces: face, height: autoH / 2 },
    { label: '3 around, mirrored', params: { ...p, copies: 3, pixelsPerMm: 2, mirror: true }, faces: face, height: autoH / 3 },
    { label: 'panel', params: { ...p, widthMm: 100, arcDeg: 90, pixelsPerMm: 3 }, faces: face, height: 400 / 3 },
    { label: 'panel, mirrored', params: { ...p, widthMm: 100, arcDeg: 90, pixelsPerMm: 3, mirror: true }, faces: face, height: 400 / 3 },
  ];
  for (const c of cases) {
    const m = make(c.params, c.faces);
    const p = { ...c.params, widthMm: c.params.widthMm / m.L.copies }; // of one photo
    // A photo pixel is as big in both directions as the taller side allows.
    const mmPerPx = Math.max(p.widthMm / PW, c.height / PH);
    const side = 60 * mmPerPx, step = 2.5; // measured on grid points, so up to a step short on each side
    check(`${c.label}: lamp is ${c.height.toFixed(0)} mm tall`, Math.abs(m.heightMm - c.height) < 1.5, `got ${m.heightMm.toFixed(1)}`);
    check(`${c.label}: the square is still a square, ${side.toFixed(0)} mm`,
      Math.abs(m.w - side) < step && Math.abs(m.h - side) < step, `got ${m.w.toFixed(1)} x ${m.h.toFixed(1)}`);

    // Where it should be. A height that doesn't fit the photo trims it around the face.
    const seen = { w: p.widthMm / mmPerPx / PW, h: c.height / mmPerPx / PH }; // share of the photo on the lamp
    const from = (centre, share) => Math.min(1 - share, Math.max(0, centre - share / 2));
    const u = (spot.x + spot.w / 2 - from(spot.x + spot.w / 2, seen.w)) / seen.w;
    const v = (spot.y + spot.h / 2 - from(spot.y + spot.h / 2, seen.h)) / seen.h;
    const arc = (c.params.mirror ? 0.5 - u : u - 0.5) * p.widthMm;
    check(`${c.label}: and in the right place`, Math.abs(m.arc - arc) < step && Math.abs(m.down - v * c.height) < step,
      `got ${m.arc.toFixed(1)} mm round, ${m.down.toFixed(1)} down; expected ${arc.toFixed(1)}, ${(v * c.height).toFixed(1)}`);
  }

  // The grid is finer on faces, and nowhere coarser than it was asked to be. (The
  // app used to take the faces' lines from the rest of the photo, which then
  // printed as a blur: with people all over it, at a quarter of the resolution.)
  const even = lampLayout(p, PH / PW, []);
  check('no faces: nothing reported', even.facePixelsPerMm === null);
  for (const [label, faces] of [
    ['one face', face],
    ['a face far away', [{ x: 0.6, y: 0.4, w: 0.05, h: 0.06 }]],
    ['people all over it', [{ x: 0.02, y: 0.1, w: 0.3, h: 0.2 }, { x: 0.6, y: 0.3, w: 0.35, h: 0.3 }]],
  ]) for (const [how, o] of [['', {}], [', mirrored', { mirror: true }], [', mirrored panel', { arcDeg: 90, mirror: true }], [', 2 around', { copies: 2 }]]) {
    const L = lampLayout({ ...p, ...o }, PH / PW, faces), copies = o.copies ?? 1, name = label + how;
    const span = (from, size) => Math.max(...faces.map(f => f[from] + f[size])) - Math.min(...faces.map(f => f[from]));
    const finer = (share) => Math.min(2, 1 + 0.125 / share); // an eighth more lines, all on the faces
    const steps = (map, mm) => Array.from(map.slice(1), (u, i) => (u - map[i]) * mm).sort((a, b) => a - b);
    const cols = steps(L.colMap, p.widthMm), rows = steps(L.rowMap, autoH / copies);
    check(`${name}: the rest keeps its resolution`, Math.max(cols.at(-1), rows.at(-1)) < 1.01 / p.pixelsPerMm,
      `up to ${cols.at(-1).toFixed(2)} mm between columns, ${rows.at(-1).toFixed(2)} between rows`);
    check(`${name}: finer on the faces`, Math.abs(cols.at(-1) / cols[0] / finer(span('x', 'w')) - 1) < 0.02 &&
      Math.abs(rows.at(-1) / rows[0] / finer(span('y', 'h')) - 1) < 0.02,
      `columns ${(cols.at(-1) / cols[0]).toFixed(2)}x, rows ${(rows.at(-1) / rows[0]).toFixed(2)}x`);
    const real = Math.min(1 / cols[0], 1 / rows[0]);
    check(`${name}: reported resolution is the real one`, Math.abs(L.facePixelsPerMm / real - 1) < 0.02,
      `reports ${L.facePixelsPerMm.toFixed(2)}, is ${real.toFixed(2)} px/mm`);
    const more = L.colMap.length * L.rowMap.length * copies / (even.colMap.length * even.rowMap.length);
    check(`${name}: a quarter more triangles`, Math.abs(more - 1.27) < 0.03, `${more.toFixed(2)}x`);
  }

  // How often the photo goes round when that is left to the app.
  const auto = { ...p, copies: 0, fitHeightMm: 256 };
  const around = (o, aspect) => lampLayout({ ...auto, ...o }, aspect, []).copies;
  check('auto: a wide photo goes round once', around({}, 2 / 3) === 1 && around({}, 3 / 4) === 1);
  check('auto: a square or portrait photo twice', around({}, 1) === 2 && around({}, 4 / 3) === 2);
  check('auto: a phone screenshot three times', around({}, 19.5 / 9) === 3);
  check('auto: a thin lamp fits with one portrait photo', around({ widthMm: 60 * Math.PI }, 4 / 3) === 1);
  let fits = true;
  for (const d of [20, 60, 100, 300]) for (const aspect of [0.3, 0.75, 1, 4 / 3, 2.2]) {
    const L = lampLayout({ ...auto, widthMm: d * Math.PI }, aspect, []);
    if (L.copies > 1 && d * Math.PI / (L.copies - 1) * aspect <= 256) fits = false; // one less would do
    if (d * Math.PI / L.copies * aspect > 256 * 1.02) fits = false;
  }
  check('auto: never too tall, never more photos than that takes', fits);
  // A given height trims the photo; 3 around keeps 93 % of it here, 2 only 72 %.
  check('auto: with a height, whatever trims the photo least', around({ heightMm: 150 }, 4 / 3) === 3 && around({ heightMm: 400 }, 4 / 3) === 1);
  check('a panel shows the photo once', around({ arcDeg: 90, copies: 3 }, 4 / 3) === 1);
  for (const copies of [1, 2, 3, 4]) {
    const { colMap } = lampLayout({ ...p, copies }, 4 / 3, face);
    const W = colMap.length / copies;
    let ok = colMap.every((u, i) => i === 0 || u > colMap[i - 1]) && colMap.at(-1) - colMap[0] < 1;
    // Some copy starts half its width to one side of the front (0.5).
    ok &&= Array.from({ length: copies }, (_, k) => colMap[k * W]).some(u => Math.abs(u - (0.5 - 0.5 / copies)) < 1e-6);
    check(`${copies} around: a photo faces front, not a seam`, ok);
  }

  // Artifact for verify_stl.py, coarse to keep the committed file small.
  const small = make({ ...p, heightMm: 100, pixelsPerMm: 0.25 }, face);
  checkClosed('focused lamp', small.mesh, 0);
  writeStl(small.mesh, 'test_lamp_focus.stl');
}

// ---------- resolution cap ----------
console.log('\n=== resolution cap ===');
{
  check('normal sizes keep the requested resolution', capResolution(4, 100 * Math.PI * 300, 2) === 4);
  for (const [label, o, perCell] of [['lamp', { widthMm: 300 * Math.PI, arcDeg: 360 }, 2], ['panel', { widthMm: 200, arcDeg: 90 }, 4]]) {
    for (const [who, faces] of [['', []], [' with a face', [{ x: 0.4, y: 0.2, w: 0.2, h: 0.2 }]]]) {
      const huge = lampLayout({ ...defaultParams, ...o, pixelsPerMm: 20 }, 4 / 3, faces);
      const tris = perCell * huge.colMap.length * huge.rowMap.length;
      check(`a huge ${label}${who} stays near the triangle limit`, huge.pixelsPerMm < 20 && Math.abs(tris / MAX_TRIANGLES - 1) < 0.01,
        `${tris} triangles at ${huge.pixelsPerMm.toFixed(2)} px/mm`);
    }
  }
}

// ---------- face-focus (non-uniform) grid ----------
console.log('\n=== face-focus grid ===');
{
  const W = 60, H = 40;
  const p = { widthMm: 60, arcDeg: 90, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const colMap = computeFocusMap(W, 0.3, 0.6, 5);
  const rowMap = computeFocusMap(H, 0.2, 0.5, 5);
  const mesh = buildCurvedMesh(bumpHeightmap(W, H), p, colMap, rowMap);

  checkClosed('focus', mesh, 2);
  check('focus: mesh keeps colMap/rowMap', mesh.colMap === colMap && mesh.rowMap === rowMap);

  // Back grid row 0: x must strictly increase (no folded columns); column 0: y must strictly decrease.
  const P = mesh.positions, back = W * H;
  let xMono = true, yMono = true;
  for (let i = 1; i < W; i++) if (P[(back + i) * 3] <= P[(back + i - 1) * 3]) xMono = false;
  for (let j = 1; j < H; j++) if (P[(back + j * W) * 3 + 1] >= P[(back + (j - 1) * W) * 3 + 1]) yMono = false;
  check('focus: columns strictly ordered along the arc', xMono);
  check('focus: rows strictly ordered top to bottom', yMono);

  // Cells inside the focus band should be ~density times narrower than outside.
  const xAt = (i) => P[(back + i) * 3];
  const inside = xAt(Math.round(W * 0.5)) - xAt(Math.round(W * 0.5) - 1);
  const outside = xAt(2) - xAt(1);
  check('focus: face-region columns ~5x denser', outside / inside > 3.5 && outside / inside < 6.5,
    `ratio ${(outside / inside).toFixed(2)}`);

  // Grid ends still span the full arc, so the outline matches the uniform panel.
  const uniform = buildCurvedMesh(bumpHeightmap(W, H), p);
  check('focus: same overall extents as the uniform grid',
    Math.abs(mesh.bbox.min[1] - uniform.bbox.min[1]) < 1e-3 && Math.abs(mesh.bbox.max[1] - uniform.bbox.max[1]) < 1e-3 &&
    Math.abs(xAt(0) - uniform.positions[back * 3]) < 1e-3 && Math.abs(xAt(W - 1) - uniform.positions[(back + W - 1) * 3]) < 1e-3);

  writeStl(mesh, 'test_curved_focus.stl');
}

// ---------- hot path == cold path ----------
console.log('\n=== hot/cold parity (updateFrontCurved vs buildCurvedMesh) ===');
{
  const W = 48, H = 32;
  const A = bumpHeightmap(W, H), B = stripeHeightmap(W, H);
  const arc = { widthMm: 60, arcDeg: 90, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const colMap = computeFocusMap(W, 0.3, 0.6, 5);
  const rowMap = computeFocusMap(H, 0.2, 0.5, 5);
  const cases = [
    { label: 'arc', p: arc },
    { label: 'arc+border', p: { ...arc, borderMm: 2 } },
    { label: 'lamp', p: { ...arc, widthMm: 100 * Math.PI, arcDeg: 360 } },
    { label: 'focus', p: arc, colMap, rowMap },
    { label: 'lamp+focus', p: { ...arc, widthMm: 100 * Math.PI, arcDeg: 360 }, colMap: computeFocusMap(W, 0.3, 0.6, 5, true), rowMap },
  ];
  for (const c of cases) {
    const built = buildCurvedMesh(A, c.p, c.colMap, c.rowMap);
    const hot = Float32Array.from(built.positions);
    updateFrontCurved(hot, B, c.p, built.colMap);
    const cold = buildCurvedMesh(B, c.p, c.colMap, c.rowMap);
    const d = maxFrontDiff(hot, cold.positions, W, H);
    check(`${c.label}: hot update matches rebuild`, d < 1e-4, `max diff ${d.toExponential(2)} mm`);
  }

  // main.ts hot-updates the mesh AFTER addBaseMesh, using lastMesh.colMap.
  const panel = buildCurvedMesh(A, arc, colMap, rowMap);
  const R = arc.widthMm / (arc.arcDeg * Math.PI / 180);
  const withBase = addBaseMesh(panel, { R, arcRad: arc.arcDeg * Math.PI / 180 }, 2, 2, 2);
  check('focus+base: addBaseMesh keeps colMap/rowMap', withBase.colMap === colMap && withBase.rowMap === rowMap);
  const hot = Float32Array.from(withBase.positions);
  updateFrontCurved(hot, B, arc, withBase.colMap);
  const cold = buildCurvedMesh(B, arc, colMap, rowMap);
  const d = maxFrontDiff(hot, cold.positions, W, H);
  check('focus+base: hot update matches rebuild', d < 1e-4, `max diff ${d.toExponential(2)} mm`);
}

// ---------- stability base ----------
console.log('\n=== stability base (addBaseMesh) ===');
{
  const W = 60, H = 40;
  const p = { widthMm: 60, arcDeg: 90, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const arcRad = p.arcDeg * Math.PI / 180;
  const R = p.widthMm / arcRad;
  const arcLen = R * arcRad;
  const panel = buildCurvedMesh(bumpHeightmap(W, H), p);
  const baseH = 2, depth = 2, ribW = 2;
  const mesh = addBaseMesh(panel, { R, arcRad }, baseH, depth, ribW);

  const steps = Math.ceil(arcLen / 2);             // of the foot, along the curve
  const footTris = 8 * steps + 4, footVerts = 4 * (steps + 1);
  const ribs = Math.floor(arcLen / 30) + 1;
  check('base: one solid for the foot, one box per rib', mesh.triangleCount - panel.triangleCount === footTris + 12 * ribs &&
    mesh.vertexCount - panel.vertexCount === footVerts + 8 * ribs,
    `got ${mesh.triangleCount - panel.triangleCount} triangles, expected ${footTris} + ${12 * ribs}`);

  let prefixOk = true;
  for (let k = 0; k < panel.positions.length; k++) if (mesh.positions[k] !== panel.positions[k]) prefixOk = false;
  for (let k = 0; k < panel.indices.length; k++) if (mesh.indices[k] !== panel.indices[k]) prefixOk = false;
  check('base: panel vertices/indices untouched (front grid stays first)', prefixOk);

  // Every solid is closed by itself; disjoint solids keep the index checks valid.
  const topo = topology(mesh);
  check('base: every solid watertight', topo.badEdges === 0, `${topo.badEdges} bad edges`);
  check('base: every solid consistently wound', topo.badHalf === 0, `${topo.badHalf} bad half-edges`);
  check('base: chi = 2 per solid (panel + foot + ribs)', topo.chi === 2 * (2 + ribs), `got ${topo.chi}`);
  const footEnd = panel.triangleCount + footTris;
  let volumesOk = signedVolume(mesh, panel.triangleCount, footEnd) > 0;
  for (let r = 0; r < ribs; r++) if (signedVolume(mesh, footEnd + r * 12, footEnd + r * 12 + 12) <= 0) volumesOk = false;
  check('base: every solid is outward-wound', volumesOk);

  const y0 = panel.bbox.min[1], yt = panel.bbox.max[1];
  let footOk = true, ribOk = true, rMin = Infinity, rMax = -Infinity, footTop = -Infinity;
  for (let k = panel.vertexCount; k < mesh.vertexCount; k++) {
    const r = radius(mesh, k, R), y = mesh.positions[k * 3 + 1];
    if (k < panel.vertexCount + footVerts) {
      rMin = Math.min(rMin, r); rMax = Math.max(rMax, r); footTop = Math.max(footTop, y);
      if (y < y0 - 1e-3 || y > y0 + baseH + 1e-3) footOk = false;
    } else if (r < R - depth - 1e-3 || r > R + 1e-3 || y < y0 - 1e-3 || y > yt + 1e-3) ribOk = false;
  }
  check('base: the foot runs along the bottom edge, baseHeightMm tall', footOk && Math.abs(footTop - y0 - baseH) < 1e-3);
  check('base: the foot sticks out as far in front as behind', Math.abs(rMin - (R - depth)) < 1e-3 && Math.abs(rMax - (R + depth)) < 1e-3,
    `radius ${rMin.toFixed(2)}..${rMax.toFixed(2)}, wall back at ${R.toFixed(2)}`);
  check('base: ribs stay behind the panel', ribOk);

  // Parameter edge cases.
  check('base: depth 0 returns panel unchanged', addBaseMesh(panel, { R, arcRad }, baseH, 0, ribW) === panel);
  check('base: depth >= R returns panel unchanged', addBaseMesh(panel, { R, arcRad }, baseH, R + 1, ribW) === panel);
  const noRibs = addBaseMesh(panel, { R, arcRad }, baseH, depth, 0);
  check('base: rib width 0 -> foot only', noRibs.triangleCount - panel.triangleCount === footTris);
  const noFoot = addBaseMesh(panel, { R, arcRad }, 0, depth, ribW);
  check('base: base height 0 -> ribs only', noFoot.triangleCount - panel.triangleCount === 12 * ribs);

  // Lamp: rings at both ends, no ribs.
  const lp = { widthMm: 100 * Math.PI, arcDeg: 360, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const lampPanel = buildCurvedMesh(bumpHeightmap(120, 40), lp);
  const LR = lp.widthMm / (2 * Math.PI);
  const lamp = addBaseMesh(lampPanel, { R: LR, arcRad: 2 * Math.PI }, baseH, depth, ribW);
  const N = Math.ceil(LR * 2 * Math.PI / 2);
  check('base: lamp gets two full rings and no ribs', lamp.triangleCount - lampPanel.triangleCount === 2 * 8 * N,
    `got ${lamp.triangleCount - lampPanel.triangleCount}, expected ${2 * 8 * N}`);
  const lampTopo = topology(lamp);
  check('base: rings are closed (chi = 0 like the lamp itself)', lampTopo.badEdges === 0 && lampTopo.badHalf === 0 && lampTopo.chi === 0,
    `${lampTopo.badEdges} bad edges, chi ${lampTopo.chi}`);
  check('base: rings are outward-wound', signedVolume(lamp, lampPanel.triangleCount, lampPanel.triangleCount + 8 * N) > 0 &&
    signedVolume(lamp, lampPanel.triangleCount + 8 * N) > 0);

  // The upper ring has nothing under it. A flat ledge there was printed in mid-air.
  /** Heights of the rings at the wall and at their inner edge, and the flattest slope that faces the middle, in degrees. */
  const ringsOf = (mesh, panel, R) => {
    const P = mesh.positions, lo = panel.bbox.min[1], hi = panel.bbox.max[1], out = { wall: [0, 0], edge: [0, 0], innerR: Infinity, flattest: 0 };
    for (let k = panel.vertexCount; k < mesh.vertexCount; k++) out.innerR = Math.min(out.innerR, radius(mesh, k, R));
    const firstBottom = panel.triangleCount + (mesh.triangleCount - panel.triangleCount) / 2;
    for (let t = panel.triangleCount; t < mesh.triangleCount; t++) {
      const [a, b, c] = [0, 1, 2].map(i => mesh.indices[t * 3 + i]), end = t < firstBottom ? 0 : 1;
      for (const k of [a, b, c]) {
        const tall = end ? P[k * 3 + 1] - lo : hi - P[k * 3 + 1], at = Math.abs(radius(mesh, k, R) - R) < 1e-3 ? 'wall' : 'edge';
        out[at][end] = Math.max(out[at][end], tall);
      }
      const u = [0, 1, 2].map(i => P[b * 3 + i] - P[a * 3 + i]), v = [0, 1, 2].map(i => P[c * 3 + i] - P[a * 3 + i]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      out.flattest = Math.max(out.flattest, (end ? n[1] : -n[1]) / Math.hypot(...n)); // 0 = upright, 1 = flat
    }
    out.flattest = Math.asin(out.flattest) * 180 / Math.PI;
    return out;
  };
  const near = (list, want) => list.every(v => Math.abs(v - want) < 1e-3);
  const rings = ringsOf(lamp, lampPanel, LR);
  check('base: rings are baseHeightMm tall at the inner edge, baseDepthMm more at the wall', near(rings.edge, baseH) && near(rings.wall, baseH + depth) &&
    Math.abs(rings.innerR - (LR - depth)) < 1e-3, JSON.stringify(rings));
  check('base: no ring has a ledge flatter than 45 degrees, whichever end is up', rings.flattest > 44 && rings.flattest < 45.01, `${rings.flattest.toFixed(1)} degrees`);
  // 30 mm deep and tall don't fit in a 40 mm tall wall: smaller, but still sloped and inside.
  const low = { ...lp, widthMm: 100 * Math.PI };
  const lowPanel = buildCurvedMesh(bumpHeightmap(314, 40), low), tall = lowPanel.bbox.max[1] - lowPanel.bbox.min[1];
  const lowLamp = addBaseMesh(lowPanel, { R: LR, arcRad: 2 * Math.PI }, 30, 30, 0), lowRings = ringsOf(lowLamp, lowPanel, LR);
  check('base: big rings in a low lamp stay inside it, sloped as well', near(lowRings.edge, tall / 2) && near(lowRings.wall, tall) && lowRings.flattest < 45.01 &&
    Math.abs(lowLamp.bbox.max[1] - lowPanel.bbox.max[1]) < 1e-6 && Math.abs(lowLamp.bbox.min[1] - lowPanel.bbox.min[1]) < 1e-6, JSON.stringify({ tall, ...lowRings }));
}

// ---------- which way up it prints ----------
console.log('\n=== night light: stands and prints on its foot ===');
{
  // The app's defaults for this shape, with a photo that is dark at the top.
  const p = { ...defaultParams, contrast: 0, smoothingPx: 0, widthMm: 100, arcDeg: 90, pixelsPerMm: 2, minThicknessMm: 0.5, maxThicknessMm: 2 };
  const L = lampLayout(p, 4 / 3, []);
  const W = L.colMap.length, H = L.rowMap.length;
  const lum = { width: W, height: H, data: Float32Array.from({ length: W * H }, (_, k) => (k < W * H / 2 ? 0 : 1)) };
  const arcRad = Math.PI / 2, R = p.widthMm / arcRad, depth = 5, footH = 3;
  const panel = buildCurvedMesh(lum, p, L.colMap, L.rowMap);
  const mesh = addBaseMesh(panel, { R, arcRad }, footH, depth, 0);

  /** Triangle corners of the STL, as printed. */
  const corners = (buf) => {
    const view = new DataView(buf), out = [];
    for (let t = 0; t < view.getUint32(80, true); t++) {
      out.push([0, 1, 2].map(v => [0, 4, 8].map(a => view.getFloat32(84 + t * 50 + 12 + v * 12 + a, true))));
    }
    return out;
  };
  const volumeOf = (tris) => tris.reduce((v, [a, b, c]) => v + (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6, 0);

  for (const plate of ['bottom', 'top']) {
    const buf = meshToBinaryStl(mesh, 'night light', plate);
    const tris = corners(buf);
    let zMin = Infinity, zMax = -Infinity, footZ = [Infinity, -Infinity], thickAt = { low: 0, high: 0 };
    tris.forEach((tri, t) => tri.forEach(([x, y, z], v) => {
      zMin = Math.min(zMin, z); zMax = Math.max(zMax, z);
      if (t >= panel.triangleCount) footZ = [Math.min(footZ[0], z), Math.max(footZ[1], z)];
      else if (mesh.indices[t * 3 + v] < W * H) {
        // Thickness of the wall in its lower and its upper quarter.
        const thick = Math.hypot(x, (plate === 'bottom' ? -y : y) + R) - R;
        if (z < 33 && z > 5) thickAt.low = Math.max(thickAt.low, thick);
        if (z > 100 && z < 128) thickAt.high = Math.max(thickAt.high, thick);
      }
    }));
    const height = mesh.bbox.max[1] - mesh.bbox.min[1];
    check(`${plate} edge down: valid, on the plate, full height`, validateBinaryStlBuffer(buf) === null && Math.abs(zMin) < 1e-3 && Math.abs(zMax - height) < 1e-3,
      `z ${zMin}..${zMax}`);
    check(`${plate} edge down: still outward-wound (turned, not mirrored)`, Math.abs(volumeOf(tris) / signedVolume(mesh) - 1) < 1e-3);
    const footOnPlate = Math.abs(footZ[0]) < 1e-3 && Math.abs(footZ[1] - footH) < 1e-3;
    check(`${plate} edge down: foot ${plate === 'bottom' ? 'on the plate' : 'up in the air'}`, footOnPlate === (plate === 'bottom'), `foot z ${footZ}`);
    // The dark, thick half of this photo is its top.
    const darkUp = thickAt.high > 1.9 && thickAt.low < 0.6;
    check(`${plate} edge down: photo ${plate === 'bottom' ? 'upright' : 'upside down'}`, darkUp === (plate === 'bottom'), JSON.stringify(thickAt));
  }

  // It has to survive a nudge. Where the centre of mass is, by volume.
  const P = mesh.positions, I = mesh.indices;
  let vol = 0, cy = 0, cz = 0;
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
    const v = (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    vol += v; cy += v * (P[a + 1] + P[b + 1] + P[c + 1]) / 4; cz += v * (P[a + 2] + P[b + 2] + P[c + 2]) / 4;
  }
  cy = cy / vol - mesh.bbox.min[1]; cz /= vol;
  const tilt = (reach) => Math.atan2(reach, cy) * 180 / Math.PI;
  const forwards = tilt(depth - cz), backwards = tilt(cz - (R - depth) * Math.cos(arcRad / 2) + R);
  check('tips over only when tilted more than 8 degrees', forwards > 8 && backwards > 8,
    `forwards ${forwards.toFixed(1)}, backwards ${backwards.toFixed(1)} degrees`);
}

// ---------- print time ----------
console.log('\n=== print time against a slicer ===');
{
  // This app's models as measure() sees them (height mm, volume mm3, relief mm2)
  // and the hours Flash Studio 1.7.8 gives them in 0.16 mm layers: with the stock
  // Adventurer 5M profile, and with the generic Marlin printer profile.
  const slices = [
    ['tag', 46.0, 3764, 900, 0.58, 0.81],
    ['tag with name', 70.6, 5358, 1223, 0.89, 1.17],
    ['tag, 80 mm wide', 111.4, 16665, 1800, 1.54, 2.45],
    ['flat panel', 131.3, 24187, 2181, 1.88, 3.22],
    ['bent panel', 133.3, 19106, 1110, 1.65, 2.24],
    ['night light', 133.3, 20752, 1603, 1.82, 3.02],
    ['tealight cover', 80.0, 22917, 852, 1.26, 2.63],
    ['tealight cover, 3 photos', 83.9, 22759, 2014, 1.73, 3.91],
    ['lamp, 140 mm tall', 140.0, 64135, 1609, 2.47, 6.40],
    ['lamp, 210 mm tall', 209.9, 92106, 2402, 3.72, 9.20],
    ['lamp, 210 mm, 2 photos', 209.6, 90435, 4560, 4.74, 11.36],
    ['40 mm ring, stripes', 40.1, 11610, 3258, 1.40, 2.80],
    ['40 mm ring, feathers', 40.1, 12178, 1726, 1.19, 2.44],
    ['40 mm ring, feathers smoothed', 40.1, 12174, 1090, 0.86, 1.81],
    ['40 mm ring, bird', 40.0, 10438, 744, 0.72, 1.58],
    ['40 mm ring, 4 people', 40.1, 11799, 974, 0.92, 2.05],
  ];
  const off = [];
  for (const [label, heightMm, volumeMm3, reliefMm2, fast, ordinary] of slices) {
    const est = printHours({ heightMm, volumeMm3, reliefMm2 });
    off.push(est.fast / fast - 1, est.ordinary / ordinary - 1);
    check(`${label}: close to the slicer`, Math.abs(est.fast / fast - 1) < 0.2 && Math.abs(est.ordinary / ordinary - 1) < 0.2,
      `${est.fast.toFixed(2)}-${est.ordinary.toFixed(2)} h, slicer ${fast}-${ordinary} h`);
  }
  const typical = Math.sqrt(off.reduce((q, e) => q + e * e, 0) / off.length);
  check('typically within 10 %', typical < 0.1, `${(typical * 100).toFixed(1)} %`);

  const text = (fast, ordinary) => formatHours({ fast, ordinary });
  check('minutes to the nearest 5', text(0.58, 0.81) === '35–50 min', text(0.58, 0.81));
  check('hours to the nearest half', text(1.26, 2.63) === '1.5–2.5 h', text(1.26, 2.63));
  check('whole hours from 10 up', text(7.4, 18.3) === '7.5–18 h', text(7.4, 18.3));
  check('minutes to hours', text(0.8, 1.2) === '50 min – 1 h', text(0.8, 1.2));
  check('one number if both round to it', text(1.0, 1.1) === '1 h', text(1.0, 1.1));

  const box = appendBoxMesh({ positions: new Float32Array(0), indices: new Uint32Array(0), vertexCount: 0, triangleCount: 0,
    bbox: { min: [0, 0, 0], max: [0, 0, 0] }, gridWidth: 0, gridHeight: 0 }, [1, 2, 3], [3, 5, 7]);
  const m = measure(box);
  check('a 2 x 3 x 4 box: 24 mm3, and its two sides face sideways', Math.abs(m.volumeMm3 - 24) < 1e-6 && Math.abs(m.reliefMm2 - 24) < 1e-6,
    JSON.stringify(m));

  // Ridges of 1 mm, `n` of them, on a panel and round a lamp. The grid is as fine
  // as the app's: each flat facet of a round wall counts for a little, too.
  const ridges = (o, n) => {
    const W = 1000, H = 20;
    const lum = { width: W, height: H, data: Float32Array.from({ length: W * H }, (_, k) => 0.5 + 0.5 * Math.cos((k % W) / W * n * 2 * Math.PI)) };
    const p = { widthMm: 200, minThicknessMm: 1, maxThicknessMm: 2, borderMm: 0, ...o };
    const mesh = buildCurvedMesh(lum, p);
    return measure(mesh, p.widthMm / (p.arcDeg * Math.PI / 180));
  };
  const lampSmooth = ridges({ arcDeg: 360 }, 0), lampRidged = ridges({ arcDeg: 360 }, 10);
  check('a smooth lamp has next to no relief', lampSmooth.reliefMm2 / lampSmooth.heightMm < 0.5, `${lampSmooth.reliefMm2 / lampSmooth.heightMm} mm per layer`);
  check('10 ridges of 1 mm: 20 mm in and out per layer', Math.abs(lampRidged.reliefMm2 / lampRidged.heightMm - 20) < 0.5,
    `got ${lampRidged.reliefMm2 / lampRidged.heightMm}`);
  const bent = ridges({ arcDeg: 90 }, 10), plain = ridges({ arcDeg: 90 }, 0);
  check('the same on a bent panel, besides its two ends', Math.abs((bent.reliefMm2 - plain.reliefMm2) / bent.heightMm - 20) < 0.3 &&
    Math.abs(plain.reliefMm2 / plain.heightMm - 2) < 0.2, `got ${(bent.reliefMm2 - plain.reliefMm2) / bent.heightMm}, ends ${plain.reliefMm2 / plain.heightMm}`);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — curved/lamp/base checks (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
