/**
 * Headless checks for the NameTag shape: layout, masked-mesh topology (the
 * hanging hole makes it a genus-1 solid), thickness zones, hot/cold parity,
 * peel-off foot bars, and upright STL export. Writes test_nametag*.stl for verify_stl.py.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  nameTagLayout, nameTagThickness, nameTagMask, buildNameTagMesh, updateNameTagZ, addNameTagFoot,
  FOOT_BAR_SPACING_MM,
} from '../src/nametag.ts';
import { MAX_TRIANGLES, buildMaskedMesh, cleanDiagonalPinches } from '../src/mesh-generator.ts';
import { meshToBinaryStl, validateBinaryStlBuffer } from '../src/stl-writer.ts';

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
  return { badEdges, badHalf, chi: used.size - und.size + idx.length / 3 };
}

function signedVolume(mesh) {
  const p = mesh.positions, idx = mesh.indices;
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
       - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
       + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function checkClosed(label, mesh, expectedChi) {
  const topo = topology(mesh);
  check(`${label}: watertight`, topo.badEdges === 0, `${topo.badEdges} bad edges`);
  check(`${label}: consistent winding`, topo.badHalf === 0, `${topo.badHalf} bad half-edges`);
  check(`${label}: Euler chi = ${expectedChi}`, topo.chi === expectedChi, `got ${topo.chi}`);
  const vol = signedVolume(mesh);
  check(`${label}: positive volume`, vol > 0, `got ${vol.toFixed(2)}`);
  return vol;
}

// Synthetic inputs: a radial-gradient "face" and a solid block of "letters".
function photoLum(cols, rows) {
  const d = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const u = i / (cols - 1) - 0.5, v = j / (rows - 1) - 0.5;
    d[j * cols + i] = Math.min(1, Math.hypot(u, v) * 1.6);
  }
  return d;
}
function stripeLum(cols, rows) {
  const d = new Float32Array(cols * rows);
  for (let k = 0; k < d.length; k++) d[k] = (k % 5) / 4;
  return d;
}
function blockText(cols, rows) {
  const d = new Float32Array(cols * rows);
  for (let j = Math.floor(rows * 0.2); j < Math.ceil(rows * 0.8); j++)
    for (let i = Math.floor(cols * 0.2); i < Math.ceil(cols * 0.8); i++) d[j * cols + i] = 1;
  return d;
}

const minZ = 0.6, maxZ = 2.6;
const base = { widthMm: 40, minThicknessMm: minZ, maxThicknessMm: maxZ, pixelsPerMm: 5,
  borderMm: 2, holeMm: 4, textMm: 7, hasText: true };

// ---------- layout ----------
console.log('\n=== name tag layout ===');
{
  const L = nameTagLayout(base, 4 / 3);
  const f = 2, pw = 36, ph = 48, bh = 10.5;
  const expectedH = f + 4 + f + ph + f + bh + f;
  check('width = widthMm', Math.abs(L.widthMm - 40) < 1e-9, `got ${L.widthMm}`);
  check('height = frame + hole + photo + band stack', Math.abs(L.heightMm - expectedH) < L.pitchMm,
    `got ${L.heightMm}, expected ${expectedH}`);
  check('photo inset by the frame, width = W - 2*frame', L.photo.x === f && Math.abs(L.photo.w - pw) < 1e-9);
  check('photo height follows aspect', Math.abs(L.photo.h - ph) < 1e-9, `got ${L.photo.h}`);
  check('hole centred horizontally in the top zone', L.hole && L.hole.cx === 20 && L.hole.cy === f + 2 && L.hole.r === 2);
  check('photo below hole zone', L.photo.y === f + 4 + f);
  check('band below photo, 1.5x text height', L.band && Math.abs(L.band.y - (L.photo.y + ph + f)) < 1e-9 && L.band.h === bh);
  check('luminance grid matches photo size at resolution', L.photo.cols === pw * 5 + 1 && L.photo.rows === ph * 5 + 1,
    `got ${L.photo.cols}x${L.photo.rows}`);

  const noText = nameTagLayout({ ...base, hasText: false }, 4 / 3);
  check('no text -> no band, shorter tag', noText.band === null && noText.heightMm < L.heightMm - bh);
  const noHole = nameTagLayout({ ...base, holeMm: 0 }, 4 / 3);
  check('hole 0 -> no hole, photo moves up', noHole.hole === null && noHole.photo.y === f);
  const tall = nameTagLayout(base, 10);
  check('extreme aspect clamped to 2', Math.abs(tall.photo.h - 2 * pw) < 1e-9, `got ${tall.photo.h}`);

  check('normal tags keep the requested resolution', L.pixelsPerMm === 5);
  const huge = nameTagLayout({ ...base, widthMm: 300, pixelsPerMm: 20 }, 4 / 3);
  const tris = 4 * (huge.W - 1) * (huge.H - 1);
  check('a huge tag stays near the triangle limit', huge.pixelsPerMm < 20 && Math.abs(tris / MAX_TRIANGLES - 1) < 0.02,
    `${tris} triangles at ${huge.pixelsPerMm.toFixed(2)} px/mm`);
}

// ---------- mesh topology ----------
console.log('\n=== name tag mesh ===');
const L = nameTagLayout(base, 4 / 3);
const lum = photoLum(L.photo.cols, L.photo.rows);
const text = blockText(L.band.cols, L.band.rows);
const mesh = buildNameTagMesh(L, lum, text, minZ, maxZ);
{
  // One through-hole makes the solid a torus topologically.
  checkClosed('tag with hole', mesh, 0);
  checkClosed('tag without hole', buildNameTagMesh(nameTagLayout({ ...base, holeMm: 0 }, 4 / 3),
    lum, text, minZ, maxZ), 2);
  const noTextL = nameTagLayout({ ...base, hasText: false }, 1);
  checkClosed('tag without text', buildNameTagMesh(noTextL, photoLum(noTextL.photo.cols, noTextL.photo.rows), null, minZ, maxZ), 0);

  check('front grid is the first W*H vertices', mesh.gridWidth === L.W && mesh.gridHeight === L.H &&
    mesh.vertexCount === 2 * L.W * L.H);
  check('bbox = outline x thickness',
    Math.abs(mesh.bbox.max[0] - mesh.bbox.min[0] - L.widthMm) < 1e-4 &&
    Math.abs(mesh.bbox.max[1] - mesh.bbox.min[1] - L.heightMm) < 1e-4 &&
    mesh.bbox.min[2] === 0 && Math.abs(mesh.bbox.max[2] - maxZ) < 1e-6,
    `got ${mesh.bbox.min.map(n => n.toFixed(2))} .. ${mesh.bbox.max.map(n => n.toFixed(2))}`);

  // No triangle may sit inside the hole; the hole must actually be open.
  const P = mesh.positions, idx = mesh.indices;
  const holeCxMesh = L.hole.cx, holeCyMesh = (L.H - 1) * L.pitchMm - L.hole.cy;
  let inHole = 0, cornerTris = 0;
  for (let t = 0; t < idx.length; t += 3) {
    let cx = 0, cy = 0;
    for (let k = 0; k < 3; k++) { cx += P[idx[t + k] * 3] / 3; cy += P[idx[t + k] * 3 + 1] / 3; }
    if (Math.hypot(cx - holeCxMesh, cy - holeCyMesh) < L.hole.r - L.pitchMm) inHole++;
    if (cx < 0.3 && cy < 0.3) cornerTris++;
  }
  check('hole is open (no faces inside it)', inHole === 0, `${inHole} faces`);
  check('corners are rounded (no faces at the sharp corner)', cornerTris === 0, `${cornerTris} faces`);
}

// ---------- thickness zones ----------
console.log('\n=== name tag thickness zones ===');
{
  const t = nameTagThickness(L, lum, text, minZ, maxZ);
  const at = (xMm, yMm) => t[Math.round(yMm / L.pitchMm) * L.W + Math.round(xMm / L.pitchMm)];
  check('frame at max thickness', Math.abs(at(1, 30) - maxZ) < 1e-6 && Math.abs(at(20, 1) - maxZ) < 1e-6);
  check('photo centre (lum 0, dark) at max thickness', Math.abs(at(L.photo.x + L.photo.w / 2, L.photo.y + L.photo.h / 2) - maxZ) < 1e-3);
  check('photo corner (lum 1, bright) at min thickness', Math.abs(at(L.photo.x, L.photo.y) - minZ) < 1e-3);
  check('name-band background at min thickness', Math.abs(at(L.band.x + 0.5, L.band.y + 0.5) - minZ) < 1e-6);
  check('letters at max thickness', Math.abs(at(L.band.x + L.band.w / 2, L.band.y + L.band.h / 2) - maxZ) < 1e-6);
  let inRange = true;
  for (const z of t) if (z < minZ - 1e-6 || z > maxZ + 1e-6) inRange = false;
  check('every vertex within [minZ, maxZ]', inRange);
}

// ---------- hot path == cold path ----------
console.log('\n=== name tag hot/cold parity ===');
{
  const lumB = stripeLum(L.photo.cols, L.photo.rows);
  const hot = Float32Array.from(mesh.positions);
  updateNameTagZ(hot, L, lumB, text, 0.8, 3.0);
  const cold = buildNameTagMesh(L, lumB, text, 0.8, 3.0);
  let d = 0;
  for (let k = 0; k < hot.length; k++) d = Math.max(d, Math.abs(hot[k] - cold.positions[k]));
  check('hot update matches rebuild (all vertices)', d < 1e-6, `max diff ${d}`);
  check('hot update keeps topology', cold.indices.length === mesh.indices.length);
}

// ---------- masked mesher edge cases ----------
console.log('\n=== masked mesher ===');
{
  // Checkerboard-ish diagonal contact gets cleaned to a manifold mask.
  const CW = 4, CH = 3;
  const m = new Uint8Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 1,
  ]);
  cleanDiagonalPinches(m, CW, CH);
  let pinch = 0;
  for (let j = 0; j < CH - 1; j++) for (let i = 0; i < CW - 1; i++) {
    const a = m[j * CW + i], b = m[j * CW + i + 1], c = m[(j + 1) * CW + i], dd = m[(j + 1) * CW + i + 1];
    if ((a && dd && !b && !c) || (b && c && !a && !dd)) pinch++;
  }
  check('cleanDiagonalPinches leaves no diagonal-only contacts', pinch === 0);
  const t = new Float32Array((CW + 1) * (CH + 1)).fill(1);
  checkClosed('cleaned staircase mask', buildMaskedMesh(CW + 1, CH + 1, 1, t, m), 2);

  // Two separate blocks -> two shells.
  const two = new Uint8Array([1, 0, 1, 0, 1, 0, 1, 0]);
  checkClosed('two disjoint columns', buildMaskedMesh(5, 3, 1, new Float32Array(15).fill(2), two), 4);
}

// ---------- peel-off foot bars ----------
console.log('\n=== name tag foot bars ===');
const depth = 5, barH = 1, barW = 1.2;
const footed = addNameTagFoot(mesh, L, depth, barH, barW, maxZ);
const tagVerts = 2 * L.W * L.H;
const nBars = (footed.vertexCount - tagVerts) / 8;
{
  const straight = L.widthMm - 2 * L.cornerMm;
  const expectedBars = Math.max(2, Math.round((straight - barW) / FOOT_BAR_SPACING_MM) + 1);
  check('several bars, ~8 mm apart along the straight edge', Number.isInteger(nBars) && nBars === expectedBars && nBars >= 3,
    `got ${nBars}, expected ${expectedBars}`);
  check('each bar is one box (8 verts, 12 tris)', footed.triangleCount === mesh.triangleCount + 12 * nBars);
  let prefixOk = true;
  for (let k = 0; k < mesh.positions.length; k++) if (footed.positions[k] !== mesh.positions[k]) prefixOk = false;
  check('tag geometry untouched (front grid stays first)', prefixOk);
  // Tag (genus 1, chi 0) + one closed box (chi 2) per bar.
  checkClosed('tag + bars', footed, 2 * nBars);

  // Per-bar geometry, read back from the 8 corners of each box.
  const P = footed.positions;
  const bars = [];
  for (let b = 0; b < nBars; b++) {
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < 8; v++) for (let a = 0; a < 3; a++) {
      const c = P[(tagVerts + b * 8 + v) * 3 + a];
      mn[a] = Math.min(mn[a], c); mx[a] = Math.max(mx[a], c);
    }
    bars.push({ mn, mx });
  }
  check('bars are thin (bar width) so they peel off', bars.every(b => Math.abs(b.mx[0] - b.mn[0] - barW) < 1e-4));
  check('bars stick out front and back', bars.every(b => Math.abs(b.mn[2] + depth) < 1e-4 && Math.abs(b.mx[2] - (maxZ + depth)) < 1e-4));
  check('bars sit on the plate edge, 1 mm tall', bars.every(b => Math.abs(b.mx[1] - L.heightMm) < 1e-4 && Math.abs(b.mx[1] - b.mn[1] - barH) < 1e-4));
  check('outer bars at the ends of the straight edge',
    Math.abs(bars[0].mn[0] - L.cornerMm) < 1e-4 && Math.abs(bars[nBars - 1].mx[0] - (L.widthMm - L.cornerMm)) < 1e-4);
  const gaps = bars.slice(1).map((b, k) => b.mn[0] - bars[k].mn[0]);
  check('bars evenly spaced', gaps.every(g => Math.abs(g - gaps[0]) < 1e-4) && gaps[0] > barW,
    `gaps ${gaps.map(g => g.toFixed(2)).join(', ')}`);

  // Height capped at the frame so a bar never covers the hole.
  // Mesh y runs bottom-up; the layout's hole.cy runs top-down from the same top edge.
  const tall = addNameTagFoot(mesh, L, depth, 10, barW, maxZ);
  const barLowY = tall.positions[tagVerts * 3 + 1];
  const holeTopY = L.heightMm - (L.hole.cy - L.hole.r);
  check('bar height capped at the frame (never reaches the hole)',
    Math.abs(barLowY - (L.heightMm - L.frameMm)) < 1e-4 && barLowY >= holeTopY - 1e-4, // float32 positions
    `bar bottom y ${barLowY.toFixed(3)}, hole top y ${holeTopY.toFixed(3)}`);
  check('depth, height or width 0 -> no bars',
    addNameTagFoot(mesh, L, 0, barH, barW, maxZ) === mesh && addNameTagFoot(mesh, L, depth, 0, barW, maxZ) === mesh &&
    addNameTagFoot(mesh, L, depth, barH, 0, maxZ) === mesh);

  // Hot path with bars: front grid AND every bar's front face follow the new max thickness.
  const lumB = stripeLum(L.photo.cols, L.photo.rows);
  const hot = Float32Array.from(footed.positions);
  updateNameTagZ(hot, L, lumB, text, 0.8, 3.0, depth);
  const cold = addNameTagFoot(buildNameTagMesh(L, lumB, text, 0.8, 3.0), L, depth, barH, barW, 3.0);
  let d = 0;
  for (let k = 0; k < hot.length; k++) d = Math.max(d, Math.abs(hot[k] - cold.positions[k]));
  check('hot update with bars matches rebuild (incl. bars)', d < 1e-6, `max diff ${d}`);
}

// ---------- upright STL export ----------
console.log('\n=== name tag STL (upright) ===');
{
  const buf = meshToBinaryStl(footed, 'nametag');
  check('STL buffer valid', validateBinaryStlBuffer(buf) === null);
  const view = new DataView(buf);
  let zMin = Infinity, zMax = -Infinity, barsOnPlate = 0, footY = [Infinity, -Infinity];
  for (let t = 0; t < footed.triangleCount; t++) {
    let onPlate = false;
    for (let v = 0; v < 3; v++) {
      const o = 84 + t * 50 + 12 + v * 12;
      const y = view.getFloat32(o + 4, true), z = view.getFloat32(o + 8, true);
      zMin = Math.min(zMin, z); zMax = Math.max(zMax, z);
      if (t >= mesh.triangleCount) {
        if (Math.abs(z) < 1e-4) onPlate = true;
        footY = [Math.min(footY[0], y), Math.max(footY[1], y)];
      }
    }
    if (onPlate) barsOnPlate++;
  }
  check('stands upright: height along Z, base on the plate', Math.abs(zMin) < 1e-4 && Math.abs(zMax - L.heightMm) < 1e-3,
    `z ${zMin}..${zMax}`);
  check('bars rest on the plate', barsOnPlate >= nBars);
  check('footprint depth = thickness + 2 x foot depth', Math.abs(footY[1] - footY[0] - (maxZ + 2 * depth)) < 1e-4,
    `got ${(footY[1] - footY[0]).toFixed(3)}`);

  // Artifacts for verify_stl.py: tag only (the bars are separate overlapping
  // shells, which coordinate dedup would weld). Small, coarse tags keep the
  // committed files small.
  const small = { ...base, widthMm: 24, pixelsPerMm: 3, textMm: 5 };
  for (const [name, p] of [['test_nametag.stl', small], ['test_nametag_nohole.stl', { ...small, holeMm: 0 }]]) {
    const SL = nameTagLayout(p, 4 / 3);
    const m = buildNameTagMesh(SL, photoLum(SL.photo.cols, SL.photo.rows), blockText(SL.band.cols, SL.band.rows), minZ, maxZ);
    writeFileSync(resolve(__dirname, name), Buffer.from(meshToBinaryStl(m, 'nametag')));
  }
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — name tag checks (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
