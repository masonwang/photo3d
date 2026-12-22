export function applyImageParams(src, W, H, p) {
    const out = src.slice();
    if (p.mirror) {
        for(let y = 0; y < H; y++){
            const row = y * W;
            for(let x = 0; x < W / 2; x++){
                const a = row + x, b = row + (W - 1 - x);
                const t = out[a];
                out[a] = out[b];
                out[b] = t;
            }
        }
    }
    const bAdd = p.brightness / 100;
    if (bAdd !== 0) {
        for(let i = 0; i < out.length; i++)out[i] = clamp01(out[i] + bAdd);
    }
    const c = (p.contrast + 100) / 100;
    if (c !== 1) {
        for(let i = 0; i < out.length; i++)out[i] = clamp01((out[i] - 0.5) * c + 0.5);
    }
    const g = p.gamma;
    if (g !== 1) {
        for(let i = 0; i < out.length; i++)out[i] = Math.pow(out[i], g);
    }
    const r = Math.max(0, Math.round(p.smoothingPx));
    if (r > 0) return {
        width: W,
        height: H,
        data: boxBlur(out, W, H, r)
    };
    return {
        width: W,
        height: H,
        data: out
    };
}
function isHeic(blob) {
    if (blob.type === 'image/heic' || blob.type === 'image/heif') return true;
    const name = (blob.name ?? '').toLowerCase();
    return name.endsWith('.heic') || name.endsWith('.heif');
}
async function bitmapForHeic(blob) {
    try {
        return await createImageBitmap(blob);
    } catch  {}
    const ImageDecoder = window.ImageDecoder;
    if (typeof ImageDecoder !== 'undefined') {
        try {
            const type = blob.type || 'image/heic';
            if (await ImageDecoder.isTypeSupported(type)) {
                const dec = new ImageDecoder({
                    data: blob.stream(),
                    type
                });
                const { image } = await dec.decode();
                const bmp = await createImageBitmap(image);
                image.close?.();
                dec.close();
                return bmp;
            }
        } catch  {}
    }
    const url = URL.createObjectURL(blob);
    try {
        const img = new Image();
        await new Promise((res, rej)=>{
            img.onload = ()=>res();
            img.onerror = rej;
            img.src = url;
        });
        return await createImageBitmap(img);
    } catch  {
        throw new Error('HEIC not supported in this browser. Try Safari.');
    } finally{
        URL.revokeObjectURL(url);
    }
}
export const MAX_PHOTO_PIXELS = 12_500_000;
export const MAX_USED_PIXELS = 6_000_000;
export function decodeSize(w, h, maxPixels = MAX_PHOTO_PIXELS) {
    const k = Math.min(1, Math.sqrt(maxPixels / (w * h)));
    return {
        width: Math.max(1, Math.floor(w * k)),
        height: Math.max(1, Math.floor(h * k))
    };
}
function drawScaled(image, { x, y, w, h }, width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {
        willReadFrequently: true
    });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, x, y, w, h, 0, 0, width, height);
    return canvas;
}
export function releaseCanvas(canvas) {
    canvas.width = canvas.height = 0;
}
export async function decodePhoto(file, maxPixels = MAX_PHOTO_PIXELS) {
    const bmp = await (isHeic(file) ? bitmapForHeic(file) : createImageBitmap(file).catch(()=>{
        throw new Error("This file can't be opened as a photo.");
    }));
    const { width, height } = decodeSize(bmp.width, bmp.height, maxPixels);
    const canvas = drawScaled(bmp, {
        x: 0,
        y: 0,
        w: bmp.width,
        h: bmp.height
    }, width, height);
    bmp.close();
    return canvas;
}
export function greyArea(photo, area) {
    const { width, height } = decodeSize(area.w, area.h, MAX_USED_PIXELS);
    const canvas = drawScaled(photo, area, width, height);
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
    releaseCanvas(canvas);
    return {
        width,
        height,
        data: rgbaToGrey({
            width,
            height,
            data
        })
    };
}
export function smallCopy(photo, maxSide, area = {
    x: 0,
    y: 0,
    w: photo.width,
    h: photo.height
}) {
    const k = Math.min(1, maxSide / Math.max(area.w, area.h));
    return drawScaled(photo, area, Math.max(1, Math.round(area.w * k)), Math.max(1, Math.round(area.h * k)));
}
export function renderTextMask(text, cols, rows) {
    const canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext('2d', {
        willReadFrequently: true
    });
    const inkAt = (px)=>{
        ctx.font = `bold ${px}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
        const m = ctx.measureText(text);
        return {
            left: -m.actualBoundingBoxLeft,
            right: m.actualBoundingBoxRight,
            top: -m.actualBoundingBoxAscent,
            bottom: m.actualBoundingBoxDescent
        };
    };
    const wanted = rows / 1.5 / 0.72;
    let ink = inkAt(wanted);
    const fit = Math.min(1, cols * 0.94 / (ink.right - ink.left), rows * 0.88 / (ink.bottom - ink.top));
    ink = inkAt(wanted * fit);
    ctx.fillStyle = '#fff';
    ctx.fillText(text, (cols - ink.left - ink.right) / 2, (rows - ink.top - ink.bottom) / 2);
    const a = ctx.getImageData(0, 0, cols, rows).data;
    const mask = new Float32Array(cols * rows);
    for(let k = 0; k < mask.length; k++)mask[k] = a[k * 4 + 3] / 255;
    return mask;
}
export function rgbaToGrey(src) {
    const { data } = src;
    const grey = new Float32Array(src.width * src.height);
    for(let i = 0, j = 0; i < data.length; i += 4, j++){
        grey[j] = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    }
    return grey;
}
export function autoTone(grey) {
    const counts = new Uint32Array(256);
    for (const v of grey)counts[Math.round(clamp01(v) * 255)]++;
    const toneAt = (share)=>{
        let tone = 0;
        for(let n = counts[0]; n < share * grey.length; n += counts[++tone]);
        return tone / 255;
    };
    const darkest = toneAt(0.005), brightest = toneAt(0.995);
    const range = Math.max(brightest - darkest, 0.4);
    const from = Math.min(Math.max(0, (darkest + brightest - range) / 2), 1 - range);
    const middle = clamp01((toneAt(0.5) - from) / range);
    const power = middle < 0.4 ? Math.max(0.6, Math.log(0.4) / Math.log(middle)) : 1;
    return grey.map((v)=>clamp01((v - from) / range) ** power);
}
export function reliefBrightness(grey, depth, p) {
    const share = depth ? p.depthMix : 0;
    const g = (1 - share) * (p.invert ? -1 : 1);
    const d = share * (p.nearThin ? 1 : -1);
    const base = (p.invert ? 1 - share : 0) + (p.nearThin ? 0 : share);
    return depth ? grey.map((v, i)=>base + g * v + d * depth[i]) : grey.map((v)=>base + g * v);
}
export function normalizeDepth(raw, width, height) {
    let min = Infinity, max = -Infinity, sum = 0;
    for (const v of raw){
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
    }
    if (!Number.isFinite(sum) || !(max > 0) || max - min < 0.1 * max) {
        throw new Error(`Depth map is unusable (${min}..${max})`);
    }
    return {
        width,
        height,
        data: raw.map((v)=>Math.max(0, v / max))
    };
}
export function coverWindow(photoAspect, targetAspect, cx = 0.5, cy = 0.5) {
    const w = Math.min(1, photoAspect / targetAspect);
    const h = Math.min(1, targetAspect / photoAspect);
    const x0 = Math.min(1 - w, Math.max(0, cx - w / 2));
    const y0 = Math.min(1 - h, Math.max(0, cy - h / 2));
    return {
        x0,
        x1: x0 + w,
        y0,
        y1: y0 + h
    };
}
export function evenMap(n, from, to) {
    return Float32Array.from({
        length: n
    }, (_, i)=>from + (to - from) * (n > 1 ? i / (n - 1) : 0.5));
}
export function computeFocusMap(n, faceMin, faceMax, density = 4, wrap = false) {
    const map = new Float32Array(n);
    if (n <= 1) {
        if (n === 1) map[0] = 0.5;
        return map;
    }
    const steps = wrap ? n : n - 1;
    const fa = Math.max(0, Math.min(1, faceMin));
    const fb = Math.max(0, Math.min(1, faceMax));
    if (fa >= fb || density <= 1) {
        for(let i = 0; i < n; i++)map[i] = i / steps;
        return map;
    }
    const d = density;
    const totalW = 1 + (fb - fa) * (d - 1);
    const cwFaceStart = fa / totalW;
    const cwFaceEnd = (fa + (fb - fa) * d) / totalW;
    for(let i = 0; i < n; i++){
        const g = i / steps;
        let u;
        if (g <= cwFaceStart) {
            u = g * totalW;
        } else if (g <= cwFaceEnd) {
            u = fa + (g - cwFaceStart) * totalW / d;
        } else {
            u = fb + (g - cwFaceEnd) * totalW;
        }
        map[i] = Math.max(0, Math.min(1, u));
    }
    return map;
}
function spans(map, size) {
    const n = map.length;
    const from = new Float32Array(n), to = new Float32Array(n);
    for(let i = 0; i < n; i++){
        const prev = i > 0 ? map[i - 1] : 2 * map[i] - (map[i + 1] ?? map[i]);
        const next = i < n - 1 ? map[i + 1] : 2 * map[i] - (map[i - 1] ?? map[i]);
        let a = (prev + map[i]) / 2 * size;
        let b = (map[i] + next) / 2 * size;
        if (b - a < 1) {
            const c = (a + b) / 2;
            a = c - 0.5;
            b = c + 0.5;
        }
        from[i] = Math.min(size - 0.5, Math.max(0, a));
        to[i] = Math.max(0.5, Math.min(size, b));
    }
    return {
        from,
        to
    };
}
export function resample(src, srcW, srcH, colMap, rowMap) {
    const W = colMap.length, H = rowMap.length;
    const cols = spans(colMap, srcW), rows = spans(rowMap, srcH);
    const firstRow = Math.floor(rows.from[0]);
    const lastRow = Math.ceil(rows.to[H - 1]);
    const tmp = new Float32Array(W * (lastRow - firstRow));
    for(let y = firstRow, k = 0; y < lastRow; y++){
        const row = y * srcW;
        for(let i = 0; i < W; i++, k++){
            const a = cols.from[i], b = cols.to[i];
            let sum = 0;
            for(let x = Math.floor(a); x < b; x++)sum += src[row + x] * (Math.min(b, x + 1) - Math.max(a, x));
            tmp[k] = sum / (b - a);
        }
    }
    const out = new Float32Array(W * H);
    for(let j = 0; j < H; j++){
        const a = rows.from[j], b = rows.to[j];
        for(let y = Math.floor(a); y < b; y++){
            const weight = (Math.min(b, y + 1) - Math.max(a, y)) / (b - a);
            const row = (y - firstRow) * W;
            for(let i = 0; i < W; i++)out[j * W + i] += tmp[row + i] * weight;
        }
    }
    return out;
}
export function repeatColumns(src, cols, n) {
    if (n === 1) return src;
    const out = new Float32Array(src.length * n);
    for(let from = 0, to = 0; from < src.length; from += cols){
        const row = src.subarray(from, from + cols);
        for(let i = 0; i < n; i++, to += cols)out.set(row, to);
    }
    return out;
}
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
function boxBlur(src, W, H, r) {
    const reach = (i, n)=>Math.min(i + r, n - 1) - Math.max(i - r, 0) + 1;
    const rows = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    for(let y = 0; y < H; y++){
        let sum = 0;
        for(let x = -r; x < W; x++){
            if (x + r < W) sum += src[y * W + x + r];
            if (x > r) sum -= src[y * W + x - r - 1];
            if (x >= 0) rows[y * W + x] = sum / reach(x, W);
        }
    }
    const sums = new Float64Array(W);
    for(let y = -r; y < H; y++){
        const next = (y + r) * W, past = (y - r - 1) * W;
        if (y + r < H) for(let x = 0; x < W; x++)sums[x] += rows[next + x];
        if (y > r) for(let x = 0; x < W; x++)sums[x] -= rows[past + x];
        if (y >= 0) for(let x = 0, n = reach(y, H); x < W; x++)out[y * W + x] = sums[x] / n;
    }
    return out;
}
