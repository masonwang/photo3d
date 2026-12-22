/**
 * Headless unit checks for the non-DOM engine modules: the parameter store
 * and the pure image-processing functions. (Mesh + STL are covered by
 * verify.mjs; the DOM/three.js modules are exercised in the browser.)
 */
import { ParamStore, HOT_KEYS, COLD_KEYS, defaultParams } from '../src/store.ts';
import {
  MAX_PHOTO_PIXELS, MAX_USED_PIXELS, applyImageParams, autoTone, computeFocusMap, coverWindow, decodeSize, evenMap,
  normalizeDepth, reliefBrightness, repeatColumns, resample, rgbaToGrey,
} from '../src/image-processor.ts';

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

function approx(a, b, eps = 1e-4) {
  return Math.abs(a - b) <= eps;
}

function throws(fn) {
  try { fn(); return false; } catch { return true; }
}

/** A photo through greyscale and the Image settings. */
const toned = (src, p) => applyImageParams(rgbaToGrey(src), src.width, src.height, p);

// ---------- store ----------
console.log('\n=== parameter store ===');
{
  const store = new ParamStore();
  check('defaults applied', store.get().widthMm === defaultParams.widthMm);

  let hotHits = 0;
  let coldHits = 0;
  store.subscribe(HOT_KEYS, () => hotHits++);
  store.subscribe(COLD_KEYS, () => coldHits++);

  store.set('gamma', 2.0); // hot key
  check('hot subscriber fired on hot key', hotHits === 1);
  check('cold subscriber not fired on hot key', coldHits === 0);

  store.set('pixelsPerMm', 8); // cold key
  check('cold subscriber fired on cold key', coldHits === 1);
  check('hot subscriber not fired on cold key', hotHits === 1);

  store.set('gamma', 2.0); // unchanged value
  check('no notification when value unchanged', hotHits === 1);

  store.setMany({ gamma: 1.5, brightness: 10 });
  check('setMany batches into a single notification', hotHits === 2);

  const unsub = store.subscribe(HOT_KEYS, () => hotHits++);
  unsub();
  store.set('gamma', 1.1);
  check('unsubscribe stops notifications', hotHits === 3); // only the original hot sub
}

// ---------- store: every setting reaches a rebuild or an update ----------
{
  const all = Object.keys(defaultParams);
  const unrouted = all.filter(k => !HOT_KEYS.has(k) && !COLD_KEYS.has(k));
  check('every parameter is hot or cold', unrouted.length === 0, `neither: ${unrouted}`);
  const both = all.filter(k => HOT_KEYS.has(k) && COLD_KEYS.has(k));
  check('no parameter is both', both.length === 0, `both: ${both}`);
  // It moves a lamp's face-focused columns, which the hot path cannot do.
  check('mirror rebuilds the mesh', COLD_KEYS.has('mirror'));
}

// ---------- image processor: greyscale + Image settings ----------
console.log('\n=== image processor ===');
{
  // Helper to build a 1x1 RGBA image.
  const px = (r, g, b, a = 255) => ({
    width: 1, height: 1, data: new Uint8ClampedArray([r, g, b, a]),
  });
  const base = { ...defaultParams, mirror: false, gamma: 1,
    brightness: 0, contrast: 0, smoothingPx: 0 };

  // Pure white -> luminance 1.0
  let lum = toned(px(255, 255, 255), base);
  check('white -> 1.0', approx(lum.data[0], 1.0), `got ${lum.data[0]}`);

  // Pure black -> 0.0
  lum = toned(px(0, 0, 0), base);
  check('black -> 0.0', approx(lum.data[0], 0.0), `got ${lum.data[0]}`);

  // Rec.709 luminance of pure green = 0.7152
  lum = toned(px(0, 255, 0), base);
  check('green -> 0.7152', approx(lum.data[0], 0.7152), `got ${lum.data[0]}`);

  // Gamma: mid-gray (0.5) with gamma 2.0 -> 0.25
  // Build a pixel whose luminance is exactly 0.5: r=g=b=127.5 ~ use 128 -> ~0.50196
  lum = toned(px(128, 128, 128), { ...base, gamma: 2.0 });
  const g = 128 / 255;
  check('gamma 2.0 squares the value', approx(lum.data[0], g * g, 1e-3),
    `got ${lum.data[0]}, expected ${(g * g).toFixed(4)}`);

  // Brightness: +50 adds 0.5, clamped at 1.0
  lum = toned(px(128, 128, 128), { ...base, brightness: 50 });
  check('brightness +50 shifts up', lum.data[0] > g && lum.data[0] <= 1.0,
    `got ${lum.data[0]}`);

  // Mirror: a 2x1 image [black, white] mirrored -> [white, black]
  const img2 = { width: 2, height: 1, data: new Uint8ClampedArray([
    0, 0, 0, 255,       // x=0 black
    255, 255, 255, 255, // x=1 white
  ]) };
  lum = toned(img2, { ...base, mirror: true });
  check('mirror swaps columns',
    approx(lum.data[0], 1.0) && approx(lum.data[1], 0.0),
    `got [${lum.data[0]}, ${lum.data[1]}]`);

  // Contrast: +50 should push values away from 0.5
  const lo = toned(px(96, 96, 96), { ...base, contrast: 50 });
  const baseLo = toned(px(96, 96, 96), base);
  check('contrast +50 pushes dark values darker', lo.data[0] < baseLo.data[0],
    `got ${lo.data[0]} vs base ${baseLo.data[0]}`);
}

// ---------- image processor (extended) ----------
console.log('\n=== image processor (extended) ===');
{
  const px = (r, g, b, a = 255) => ({
    width: 1, height: 1, data: new Uint8ClampedArray([r, g, b, a]),
  });
  const base = { ...defaultParams, mirror: false, gamma: 1,
    brightness: 0, contrast: 0, smoothingPx: 0 };

  // Rec.709 red weight = 0.2126
  let lum = toned(px(255, 0, 0), base);
  check('red -> 0.2126 (Rec.709)', approx(lum.data[0], 0.2126), `got ${lum.data[0]}`);

  // Rec.709 blue weight = 0.0722
  lum = toned(px(0, 0, 255), base);
  check('blue -> 0.0722 (Rec.709)', approx(lum.data[0], 0.0722), `got ${lum.data[0]}`);

  // Negative brightness: white shifted to 0.5; black stays at 0 (clamped)
  lum = toned(px(255, 255, 255), { ...base, brightness: -50 });
  check('brightness -50 shifts white to 0.5', approx(lum.data[0], 0.5), `got ${lum.data[0]}`);
  lum = toned(px(0, 0, 0), { ...base, brightness: -50 });
  check('brightness -50 clamps black at 0', approx(lum.data[0], 0.0), `got ${lum.data[0]}`);

  // Contrast -100: c=(−100+100)/100=0, so every value maps to (v−0.5)*0+0.5=0.5
  lum = toned(px(0, 0, 0), { ...base, contrast: -100 });
  check('contrast -100 maps black to 0.5', approx(lum.data[0], 0.5), `got ${lum.data[0]}`);
  lum = toned(px(255, 255, 255), { ...base, contrast: -100 });
  check('contrast -100 maps white to 0.5', approx(lum.data[0], 0.5), `got ${lum.data[0]}`);

  // Smoothing: 3x3 image with only center pixel lit.
  // After separable box blur r=1, center → 1/9; corners → 0.25.
  const img3 = {
    width: 3, height: 3,
    data: new Uint8ClampedArray([
      0,0,0,255,  0,0,0,255,  0,0,0,255,
      0,0,0,255,  255,255,255,255,  0,0,0,255,
      0,0,0,255,  0,0,0,255,  0,0,0,255,
    ]),
  };
  lum = toned(img3, { ...base, smoothingPx: 1 });
  check('smoothing reduces center value (1.0 -> ~1/9)', approx(lum.data[4], 1 / 9, 1e-4),
    `got ${lum.data[4].toFixed(5)}, expected ${(1/9).toFixed(5)}`);
  check('smoothing diffuses to corner neighbors (0 -> ~0.25)', approx(lum.data[0], 0.25, 1e-4),
    `got ${lum.data[0].toFixed(5)}, expected 0.25`);

  // Output dimensions preserved through every transform
  const imgWH = { width: 7, height: 5, data: new Uint8ClampedArray(7 * 5 * 4).fill(128) };
  imgWH.data.forEach((_, i, a) => { if (i % 4 === 3) a[i] = 255; });
  lum = toned(imgWH, { ...base, mirror: true, gamma: 1.5,
    brightness: 10, contrast: 20, smoothingPx: 2 });
  check('output width preserved after all transforms', lum.width === 7);
  check('output height preserved after all transforms', lum.height === 5);
  check('output data length matches W*H', lum.data.length === 35);

  // The samples are kept and toned again on every slider move.
  const grey = new Float32Array([0.1, 0.9]);
  applyImageParams(grey, 2, 1, { ...base, mirror: true, brightness: 20 });
  check('the input buffer is left alone', approx(grey[0], 0.1) && approx(grey[1], 0.9), `got [${Array.from(grey)}]`);
}

// ---------- automatic tones ----------
console.log('\n=== auto brightness ===');
{
  const N = 1001, ramp = (from, to, bend = 1) => Float32Array.from({ length: N }, (_, i) => from + (to - from) * (i / (N - 1)) ** bend);
  const middle = (tones) => tones.slice().sort()[(N - 1) / 2];
  const largest = (a, b) => a.reduce((d, v, i) => Math.max(d, Math.abs(v - b[i])), 0);

  const fine = ramp(0, 1);
  check('a photo that uses the full range hardly changes', largest(autoTone(fine), fine) < 0.01, `by ${largest(autoTone(fine), fine)}`);
  const soft = autoTone(ramp(0.3, 0.8));
  check('a soft photo is spread over the full range', soft[0] < 0.01 && soft[N - 1] > 0.99 && approx(middle(soft), 0.5, 0.01), `${soft[0]}..${soft[N - 1]}`);
  const dark = ramp(0, 1, 3), lifted = autoTone(dark); // half of it below 0.125
  check('a dark photo is lifted: its middle from 0.13 to 0.29', approx(middle(dark), 0.125, 0.01) && approx(middle(lifted), 0.29, 0.01), `got ${middle(lifted)}`);
  check('black stays black, white stays white, and the order of tones is kept', lifted[0] < 0.01 && lifted[N - 1] > 0.99 && lifted.every((v, i) => i === 0 || v >= lifted[i - 1]));
  const bright = autoTone(ramp(0, 1, 0.3)); // its darkest half per cent ends at 0.2
  check('a bright photo stays bright: its middle is only spread', approx(middle(bright), (0.5 ** 0.3 - 0.2) / 0.8, 0.01), `got ${middle(bright)}`);
  const fog = autoTone(ramp(0.5, 0.6));
  check('a photo with hardly any contrast is stretched 2.5 times, not ten', approx(fog[N - 1] - fog[0], 0.25, 0.01) && approx(middle(fog), 0.5, 0.01), `${fog[0]}..${fog[N - 1]}`);
  for (const tone of [0, 0.02, 0.5, 1]) {
    const flat = autoTone(new Float32Array(50).fill(tone));
    check(`all of it ${tone}: still a tone from 0 to 1`, flat.every(v => v >= 0 && v <= 1) && (tone % 1 !== 0 || flat[0] === tone), `got ${flat[0]}`);
  }
  check('the input is left alone', dark[N - 1] === 1 && approx(middle(dark), 0.125, 0.01));
}

// ---------- photo + AI depth -> relief ----------
console.log('\n=== relief brightness (1 = thin, lets light through) ===');
{
  const plain = { invert: false, nearThin: false, depthMix: 0.4 };
  const mix = (grey, depth, p) => reliefBrightness(
    new Float32Array([grey]), depth === null ? null : new Float32Array([depth]), { ...plain, ...p },
  )[0];

  check('photo: white is thin, black is thick', approx(mix(1, null), 1) && approx(mix(0, null), 0));
  check('photo: Invert flips it', approx(mix(1, null, { invert: true }), 0) && approx(mix(0, null, { invert: true }), 1));
  check('Depth mix does nothing without a depth map', approx(mix(0.3, null, { depthMix: 1 }), 0.3));

  check('depth: near is thick, far is thin', approx(mix(0.5, 1, { depthMix: 1 }), 0) && approx(mix(0.5, 0, { depthMix: 1 }), 1));
  check('depth: Swap near and far flips it',
    approx(mix(0.5, 1, { depthMix: 1, nearThin: true }), 1) && approx(mix(0.5, 0, { depthMix: 1, nearThin: true }), 0));

  // 60 % photo + 40 % depth. The old code flipped both parts together, which
  // printed every photo as a negative.
  check('mixed: weighted by Depth mix', approx(mix(0.75, 0.25), 0.6 * 0.75 + 0.4 * 0.75));
  check('mixed: a brighter photo is thinner at any depth', mix(0.9, 0.5) > mix(0.1, 0.5));
  check('mixed: Invert leaves the depth alone', approx(mix(0.75, 0.25, { invert: true }), 0.6 * 0.25 + 0.4 * 0.75));
  check('mixed: Swap leaves the photo alone', approx(mix(0.75, 0.25, { nearThin: true }), 0.6 * 0.75 + 0.4 * 0.25));
  let inRange = true;
  for (const invert of [false, true]) for (const nearThin of [false, true]) for (const depthMix of [0, 0.35, 1])
    for (const g of [0, 1]) for (const d of [0, 1]) {
      const v = mix(g, d, { invert, nearThin, depthMix });
      if (v < -1e-6 || v > 1 + 1e-6) inRange = false;
    }
  check('always within 0..1', inRange);
}

console.log('\n=== depth map scaling ===');
{
  const d = normalizeDepth(new Float32Array([-1, 0, 2, 8]), 2, 2);
  check('nearest point becomes 1', approx(d.data[3], 1) && approx(d.data[2], 0.25), `got [${Array.from(d.data)}]`);
  check('negative values become 0', d.data[0] === 0);
  check('size is passed on', d.width === 2 && d.height === 2);
  // What WebKit's WebGPU returns, without reporting an error.
  check('an almost flat map is refused', throws(() => normalizeDepth(new Float32Array([5, 5.1, 5.2, 5.1]), 2, 2)));
  check('NaN is refused', throws(() => normalizeDepth(new Float32Array([0, NaN, 1, 2]), 2, 2)));
  check('all zeros is refused', throws(() => normalizeDepth(new Float32Array(4), 2, 2)));
}

console.log('\n=== decode size ===');
{
  const s12 = decodeSize(4032, 3024);
  check('a 12 MP photo stays as it is', s12.width === 4032 && s12.height === 3024);
  for (const [w, h] of [[5712, 4284], [6048, 8064], [20000, 1000]]) {
    const s = decodeSize(w, h);
    check(`${w}x${h} is scaled to fit an iOS canvas`, s.width * s.height <= MAX_PHOTO_PIXELS &&
      s.width * s.height > MAX_PHOTO_PIXELS * 0.99 && approx(s.width / s.height / (w / h), 1, 2e-3), `got ${s.width}x${s.height}`);
  }
  check('never zero pixels', decodeSize(50_000_000, 1).height === 1);
  const used = decodeSize(4032, 3024, MAX_USED_PIXELS);
  check('what is in use of it is scaled to its own limit', used.width * used.height <= MAX_USED_PIXELS &&
    used.width * used.height > MAX_USED_PIXELS * 0.99 && approx(used.width / used.height, 4 / 3, 2e-3), `got ${used.width}x${used.height}`);
}

// ---------- store (extended) ----------
console.log('\n=== parameter store (extended) ===');
{
  const store = new ParamStore();
  let hotHits = 0, coldHits = 0;
  store.subscribe(HOT_KEYS, () => hotHits++);
  store.subscribe(COLD_KEYS, () => coldHits++);

  // setMany with values already at their current defaults: no notification
  store.setMany({ gamma: defaultParams.gamma, brightness: defaultParams.brightness });
  check('setMany with unchanged values emits nothing', hotHits === 0 && coldHits === 0);

  // setMany mixing hot + cold keys fires each subscriber set exactly once
  store.setMany({ gamma: 2.2, pixelsPerMm: 5 });
  check('setMany mixed hot+cold fires hot subscriber once', hotHits === 1);
  check('setMany mixed hot+cold fires cold subscriber once', coldHits === 1);

  // widthMm is now a COLD key (affects curved mesh geometry)
  let widthHits = 0;
  store.subscribe(new Set(['widthMm']), () => widthHits++);
  store.set('widthMm', 50);
  check('widthMm notifies a widthMm subscriber', widthHits === 1);
  check('widthMm does not trigger hot subscriber', hotHits === 1);
  check('widthMm triggers cold subscriber', coldHits === 2);

  // Subscriber receives the correct changedKeys set
  let receivedKeys = null;
  store.subscribe(HOT_KEYS, (keys) => { receivedKeys = keys; });
  store.set('gamma', 1.0);
  check('subscriber receives a Set containing the changed key',
    receivedKeys instanceof Set && receivedKeys.has('gamma'),
    `got ${receivedKeys}`);
}

// ---------- photo -> print grid ----------
console.log('\n=== resample ===');
{
  // Grid points in the middle of each source pixel reproduce the source.
  const centres = (n) => Float32Array.from({ length: n }, (_, i) => (i + 0.5) / n);
  const src = new Float32Array([0, 1, 2, 3, 4, 5]); // 3x2
  const same = resample(src, 3, 2, centres(3), centres(2));
  check('one grid point per pixel is a copy', same.length === 6 && same.every((v, i) => approx(v, src[i])), `got [${Array.from(same)}]`);

  const point = (img, w, h, u, v) => resample(img, w, h, new Float32Array([u]), new Float32Array([v]))[0];
  check('finer than the photo: linear interpolation', approx(point(src, 3, 2, 1 / 3, 0.5), 2.0), // half-way between pixels 0 and 1, rows 0 and 1
    `got ${point(src, 3, 2, 1 / 3, 0.5)}`);
  check('corners stay on the corner pixels', approx(point(src, 3, 2, 0, 0), 0) && approx(point(src, 3, 2, 1, 1), 5));

  const ramp = Float32Array.from({ length: 8 }, (_, i) => i); // 8x1
  const halves = resample(ramp, 8, 1, new Float32Array([0.25, 0.75]), new Float32Array([0.5]));
  check('coarser than the photo: average of the area', approx(halves[0], 1.5) && approx(halves[1], 5.5), `got [${Array.from(halves)}]`);

  // Pixel-fine noise, 20 pixels per grid step. Picking single pixels, as the
  // app used to, turned this into full-depth speckle in the print.
  const N = 400, noise = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) noise[y * N + x] = (x + y) % 2;
  const calm = resample(noise, N, N, evenMap(21, 0, 1), evenMap(21, 0, 1));
  const worst = Math.max(...calm.map(v => Math.abs(v - 0.5)));
  check('fine noise averages out', worst < 0.02, `off by up to ${worst.toFixed(3)}`);

  const flat = resample(new Float32Array(35).fill(0.3), 7, 5, computeFocusMap(50, 0.2, 0.4, 5), evenMap(3, 0, 1));
  check('a flat photo stays flat on any grid', flat.length === 150 && flat.every(v => approx(v, 0.3)));

  // Only the window's own part of the photo is used (give or take half a step).
  const sides = new Float32Array(100);
  sides.fill(1, 50);
  const right = resample(sides, 100, 1, evenMap(10, 0.55, 1), new Float32Array([0.5]));
  check('a window samples its own part of the photo', right.every(v => approx(v, 1)), `got [${Array.from(right)}]`);
}

{
  const twice = repeatColumns(new Float32Array([1, 2, 3, 4, 5, 6]), 3, 2); // 3x2
  check('repeatColumns puts copies side by side', twice.join() === '1,2,3,1,2,3,4,5,6,4,5,6', `got ${twice.join()}`);
}

console.log('\n=== smoothing ===');
{
  // The mean over what is inside the square, straight from the definition.
  const W = 13, H = 7;
  const src = Float32Array.from({ length: W * H }, (_, i) => (i * 7919 % 101) / 101);
  for (const r of [1, 2, 5, 9, 20]) {
    const { data } = applyImageParams(src, W, H, { ...defaultParams, brightness: 0, contrast: 0, gamma: 1, mirror: false, smoothingPx: r });
    let worst = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let outer = 0, rows = 0;
      for (let ny = Math.max(0, y - r); ny <= Math.min(H - 1, y + r); ny++) {
        let sum = 0, n = 0;
        for (let nx = Math.max(0, x - r); nx <= Math.min(W - 1, x + r); nx++) { sum += src[ny * W + nx]; n++; }
        outer += sum / n; rows++;
      }
      worst = Math.max(worst, Math.abs(data[y * W + x] - outer / rows));
    }
    check(`radius ${r}: the plain average`, worst < 1e-6, `off by ${worst}`);
  }
}

console.log('\n=== photo window ===');
{
  const whole = (w) => approx(w.x0, 0) && approx(w.x1, 1) && approx(w.y0, 0) && approx(w.y1, 1);
  check('same proportions: the whole photo', whole(coverWindow(4 / 3, 4 / 3)));

  const square = coverWindow(4 / 3, 1); // 3:4 portrait into a square
  check('trims the long side only, centred', approx(square.x0, 0) && approx(square.x1, 1) &&
    approx(square.y0, 0.125) && approx(square.y1, 0.875), JSON.stringify(square));
  const tall = coverWindow(1, 2);
  check('trims the width for a tall target', approx(tall.x0, 0.25) && approx(tall.x1, 0.75) && approx(tall.y1 - tall.y0, 1));

  const high = coverWindow(2, 1, 0.5, 0.3);
  check('centred on the face where possible', approx((high.y0 + high.y1) / 2, 0.3));
  const top = coverWindow(2, 1, 0.5, 0.05);
  check('stays inside the photo', approx(top.y0, 0) && approx(top.y1, 0.5));

  const even = evenMap(5, 0.2, 0.6);
  check('evenMap runs from one end to the other', [0.2, 0.3, 0.4, 0.5, 0.6].every((v, i) => approx(even[i], v)));
  check('evenMap with one point takes the middle', approx(evenMap(1, 0.2, 0.6)[0], 0.4));
}

// ---------- face-focus sampling maps ----------
console.log('\n=== face-focus sampling maps ===');
{
  const n = 41;
  const map = computeFocusMap(n, 0.25, 0.5, 4);
  check('focus map length = n', map.length === n);
  check('focus map spans 0..1', map[0] === 0 && approx(map[n - 1], 1), `got ${map[0]}..${map[n - 1]}`);
  let mono = true;
  for (let i = 1; i < n; i++) if (map[i] <= map[i - 1]) mono = false;
  check('focus map strictly increasing', mono);

  // Inside [0.25, 0.5] cells are density-times smaller than outside.
  const steps = [];
  for (let i = 1; i < n; i++) steps.push({ mid: (map[i] + map[i - 1]) / 2, d: map[i] - map[i - 1] });
  const inside = steps.find(s => s.mid > 0.3 && s.mid < 0.45).d;
  const outside = steps.find(s => s.mid > 0.6).d;
  check('focus region sampled 4x denser', approx(outside / inside, 4, 1e-3), `ratio ${(outside / inside).toFixed(4)}`);

  // Degenerate inputs fall back to a uniform grid.
  const uni = computeFocusMap(5, 0.6, 0.4, 4);
  check('inverted region -> uniform map', [0, 0.25, 0.5, 0.75, 1].every((v, i) => approx(uni[i], v)));
  const flat = computeFocusMap(5, 0.2, 0.8, 1);
  check('density 1 -> uniform map', [0, 0.25, 0.5, 0.75, 1].every((v, i) => approx(flat[i], v)));

  // On a closed cylinder the next column after the last is the first again.
  const ring = computeFocusMap(5, 0.5, 0.5, 4, true);
  check('wrapping uniform map: steps of 1/n', [0, 0.2, 0.4, 0.6, 0.8].every((v, i) => approx(ring[i], v)), `got [${Array.from(ring)}]`);
  const focused = computeFocusMap(n, 0.25, 0.5, 4, true);
  const seam = 1 - focused[n - 1], before = focused[n - 1] - focused[n - 2];
  check('wrapping focus map: the step across the seam is like its neighbour', approx(seam, before, 1e-3), `${seam} vs ${before}`);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — engine checks (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
