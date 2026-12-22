import { buildMaskedMesh, cleanDiagonalPinches, appendBoxMesh, capResolution } from './mesh-generator.js';
export const MIN_PHOTO_ASPECT = 0.5;
export const MAX_PHOTO_ASPECT = 2;
export function nameTagLayout(p, photoAspect) {
    const f = Math.max(1, p.borderMm);
    const d = Math.max(0, p.holeMm);
    const width = p.widthMm;
    const pw = width - 2 * f;
    const ph = pw * Math.min(MAX_PHOTO_ASPECT, Math.max(MIN_PHOTO_ASPECT, photoAspect));
    const bh = p.hasText ? p.textMm * 1.5 : 0;
    let y = f;
    const hole = d > 0 ? {
        cx: width / 2,
        cy: y + d / 2,
        r: d / 2
    } : null;
    if (d > 0) y += d + f;
    const photoRect = {
        x: f,
        y,
        w: pw,
        h: ph
    };
    y += ph;
    let bandRect = null;
    if (bh > 0) {
        y += f;
        bandRect = {
            x: f,
            y,
            w: pw,
            h: bh
        };
        y += bh;
    }
    const height = y + f;
    const pixelsPerMm = capResolution(p.pixelsPerMm, width * height, 4);
    const pitch = 1 / pixelsPerMm;
    const W = Math.round(width * pixelsPerMm) + 1;
    const H = Math.round(height * pixelsPerMm) + 1;
    const grid = (r)=>({
            ...r,
            cols: Math.max(2, Math.round(r.w * pixelsPerMm) + 1),
            rows: Math.max(2, Math.round(r.h * pixelsPerMm) + 1)
        });
    return {
        W,
        H,
        pixelsPerMm,
        pitchMm: pitch,
        widthMm: (W - 1) * pitch,
        heightMm: (H - 1) * pitch,
        cornerMm: Math.min(3, width / 4),
        frameMm: f,
        hole,
        photo: grid(photoRect),
        band: bandRect ? grid(bandRect) : null
    };
}
function sample(buf, cols, rows, u, v) {
    const fx = Math.min(1, Math.max(0, u)) * (cols - 1);
    const fy = Math.min(1, Math.max(0, v)) * (rows - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1);
    const dx = fx - x0, dy = fy - y0;
    return buf[y0 * cols + x0] * (1 - dx) * (1 - dy) + buf[y0 * cols + x1] * dx * (1 - dy) + buf[y1 * cols + x0] * (1 - dx) * dy + buf[y1 * cols + x1] * dx * dy;
}
const within = (r, x, y)=>x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
export function nameTagThickness(L, lum, textMask, minZ, maxZ) {
    const t = new Float32Array(L.W * L.H);
    const { photo, band } = L;
    for(let j = 0; j < L.H; j++){
        const y = j * L.pitchMm;
        for(let i = 0; i < L.W; i++){
            const x = i * L.pitchMm;
            let z = maxZ;
            if (within(photo, x, y)) {
                const g = sample(lum, photo.cols, photo.rows, (x - photo.x) / photo.w, (y - photo.y) / photo.h);
                z = minZ + (1 - g) * (maxZ - minZ);
            } else if (band && textMask && within(band, x, y)) {
                const a = sample(textMask, band.cols, band.rows, (x - band.x) / band.w, (y - band.y) / band.h);
                z = minZ + a * (maxZ - minZ);
            }
            t[j * L.W + i] = z;
        }
    }
    return t;
}
export function nameTagMask(L) {
    const CW = L.W - 1, CH = L.H - 1;
    const mask = new Uint8Array(CW * CH);
    const r = L.cornerMm;
    for(let j = 0; j < CH; j++){
        const y = (j + 0.5) * L.pitchMm;
        for(let i = 0; i < CW; i++){
            const x = (i + 0.5) * L.pitchMm;
            const dx = x - Math.min(L.widthMm - r, Math.max(r, x));
            const dy = y - Math.min(L.heightMm - r, Math.max(r, y));
            let ok = dx * dx + dy * dy <= r * r;
            if (ok && L.hole) {
                const hx = x - L.hole.cx, hy = y - L.hole.cy;
                ok = hx * hx + hy * hy > L.hole.r * L.hole.r;
            }
            mask[j * CW + i] = ok ? 1 : 0;
        }
    }
    cleanDiagonalPinches(mask, CW, CH);
    return mask;
}
export function buildNameTagMesh(L, lum, textMask, minZ, maxZ) {
    return buildMaskedMesh(L.W, L.H, L.pitchMm, nameTagThickness(L, lum, textMask, minZ, maxZ), nameTagMask(L));
}
export const FOOT_BAR_SPACING_MM = 8;
export function addNameTagFoot(mesh, L, depthMm, heightMm, barWidthMm, maxZ) {
    const h = Math.min(heightMm, L.frameMm);
    const x0 = L.cornerMm, x1 = L.widthMm - L.cornerMm;
    const w = Math.min(barWidthMm, x1 - x0);
    if (depthMm <= 0 || h <= 0 || w <= 0) return mesh;
    const bars = Math.max(2, Math.round((x1 - x0 - w) / FOOT_BAR_SPACING_MM) + 1);
    for(let b = 0; b < bars; b++){
        const left = x0 + (x1 - x0 - w) * (b / (bars - 1));
        mesh = appendBoxMesh(mesh, [
            left,
            L.heightMm - h,
            -depthMm
        ], [
            left + w,
            L.heightMm,
            maxZ + depthMm
        ]);
    }
    return mesh;
}
export function updateNameTagZ(positions, L, lum, textMask, minZ, maxZ, footDepthMm) {
    const t = nameTagThickness(L, lum, textMask, minZ, maxZ);
    for(let k = 0; k < t.length; k++)positions[k * 3 + 2] = t[k];
    if (footDepthMm !== undefined) {
        for(let v = 2 * L.W * L.H + 1; v < positions.length / 3; v += 2){
            positions[v * 3 + 2] = maxZ + footDepthMm;
        }
    }
}
