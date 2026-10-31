/**
 * Headless checks for the geometry the app actually ships: curved arc panels,
 * the full-cylinder lamp, face-focus (non-uniform) grids, and the stability
 * base. Writes test_curved*.stl / test_lamp.stl for verify_stl.py.
 *
 * verify.mjs covers the flat buildMesh path; this file covers
 * buildCurvedMesh / updateFrontCurved / addBaseMesh.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { buildCurvedMesh, updateFrontCurved, addBaseMesh } from '../src/mesh-generator.ts';
import { meshToBinaryStl, validateBinaryStlBuffer } from '../src/stl-writer.ts';
import { computeFocusMap } from '../src/image-processor.ts';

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
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    for (let k = 0; k < 3; k++) {
      const u = tri[k], v = tri[(k + 1) % 3];
      used.add(u);
      const uk = u < v ? `${u},${v}` : `${v},${u}`;
      und.set(uk, (und.get(uk) ?? 0) + 1);
      half.set(`${u},${v}`, (half.get(`${u},${v}`) ?? 0) + 1);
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

  const expectedTris = 2 * 2 * W * (H - 1) + 2 * 2 * W;
  check('lamp: triangle count = surfaces + top/bottom (no side walls)', mesh.triangleCount === expectedTris,
    `got ${mesh.triangleCount}, expected ${expectedTris}`);
  // A closed tube is a torus: chi = 0.
  checkClosed('lamp', mesh, 0);
  check('lamp: diameter ≈ 2R', Math.abs(mesh.bbox.max[0] - mesh.bbox.min[0] - 2 * R) < 2 * maxZ + 1e-3,
    `got ${(mesh.bbox.max[0] - mesh.bbox.min[0]).toFixed(2)}, R=${R.toFixed(2)}`);

  writeStl(mesh, 'test_lamp.stl');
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

  const barSeg = Math.max(2, Math.ceil(arcLen / 2));
  const ribs = Math.max(1, Math.floor(arcLen / 30)) + 1;
  const hexes = barSeg + ribs;
  check('base: appends 12 tris per hexahedron (bar segments + ribs)',
    mesh.triangleCount - panel.triangleCount === 12 * hexes,
    `got ${mesh.triangleCount - panel.triangleCount}, expected ${12 * hexes} (${barSeg} bar + ${ribs} ribs)`);

  let prefixOk = true;
  for (let k = 0; k < panel.positions.length; k++) if (mesh.positions[k] !== panel.positions[k]) prefixOk = false;
  for (let k = 0; k < panel.indices.length; k++) if (mesh.indices[k] !== panel.indices[k]) prefixOk = false;
  check('base: panel vertices/indices untouched (front grid stays first)', prefixOk);

  // Every shell is separately closed; disjoint shells keep the index checks valid.
  const topo = topology(mesh);
  check('base: every shell watertight', topo.badEdges === 0, `${topo.badEdges} bad edges`);
  check('base: every shell consistently wound', topo.badHalf === 0, `${topo.badHalf} bad half-edges`);
  check('base: chi = 2 per shell (panel + hexes)', topo.chi === 2 * (1 + hexes), `got ${topo.chi}`);
  let hexVolOk = true;
  for (let h = 0; h < hexes; h++) {
    const t0 = panel.triangleCount + h * 12;
    if (signedVolume(mesh, t0, t0 + 12) <= 0) hexVolOk = false;
  }
  check('base: every hexahedron has positive volume', hexVolOk);

  const y0 = panel.bbox.min[1], yt = panel.bbox.max[1];
  let radOk = true, yOk = true, barVerts = 0;
  for (let k = panel.vertexCount; k < mesh.vertexCount; k++) {
    const r = radius(mesh, k, R);
    if (r < R - depth - 1e-3 || r > R + 1e-3) radOk = false;
    const y = mesh.positions[k * 3 + 1];
    if (y < y0 - 1e-3 || y > yt + 1e-3) yOk = false;
    if (k < panel.vertexCount + barSeg * 8 && y < yt - baseH - 1e-3) barVerts++;
  }
  check('base: sits behind the panel, between R-depth and R', radOk);
  check('base: within panel height', yOk);
  check('base: bar confined to the top baseHeightMm strip (build-plate side)', barVerts === 0);

  // In the exported (vertical) STL the bar must rest on the build plate at z = 0.
  const buf = meshToBinaryStl(mesh, 'base');
  const view = new DataView(buf);
  let zMin = Infinity, barOnPlate = false;
  for (let t = 0; t < mesh.triangleCount; t++) {
    for (let v = 0; v < 3; v++) {
      const z = view.getFloat32(84 + t * 50 + 12 + v * 12 + 8, true);
      zMin = Math.min(zMin, z);
      if (t >= panel.triangleCount && Math.abs(z) < 1e-4) barOnPlate = true;
    }
  }
  check('base: STL min Z = 0 and base touches the plate', Math.abs(zMin) < 1e-4 && barOnPlate, `zMin ${zMin}`);

  // Parameter edge cases.
  check('base: depth 0 returns panel unchanged', addBaseMesh(panel, { R, arcRad }, baseH, 0, ribW) === panel);
  check('base: depth >= R returns panel unchanged', addBaseMesh(panel, { R, arcRad }, baseH, R + 1, ribW) === panel);
  const noRibs = addBaseMesh(panel, { R, arcRad }, baseH, depth, 0);
  check('base: rib width 0 -> bar only', noRibs.triangleCount - panel.triangleCount === 12 * barSeg);
  const noBar = addBaseMesh(panel, { R, arcRad }, 0, depth, ribW);
  check('base: base height 0 -> ribs only', noBar.triangleCount - panel.triangleCount === 12 * ribs);

  // Lamp: rings at both ends, no ribs.
  const lp = { widthMm: 100 * Math.PI, arcDeg: 360, minThicknessMm: minZ, maxThicknessMm: maxZ, borderMm: 0 };
  const lampPanel = buildCurvedMesh(bumpHeightmap(120, 40), lp);
  const LR = lp.widthMm / (2 * Math.PI);
  const lamp = addBaseMesh(lampPanel, { R: LR, arcRad: 2 * Math.PI }, baseH, depth, ribW);
  const N = Math.max(8, Math.ceil(LR * 2 * Math.PI / 2));
  check('base: lamp gets two full rings and no ribs', lamp.triangleCount - lampPanel.triangleCount === 12 * 2 * N,
    `got ${lamp.triangleCount - lampPanel.triangleCount}, expected ${12 * 2 * N}`);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — curved/lamp/base checks (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
