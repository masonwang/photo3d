import { computeFocusMap, coverWindow } from './image-processor.js';
import { capResolution } from './mesh-generator.js';
export const FACE_LINES = 1.125;
const MAX_FACE_DENSITY = 2;
const faceDensity = (from, to)=>to > from ? Math.min(MAX_FACE_DENSITY, 1 + (FACE_LINES - 1) / (to - from)) : 1;
export const faceMap = (n, from, to, wrap = false)=>computeFocusMap(n, from, to, faceDensity(from, to), wrap);
export const facePixels = (pixelsPerMm, from, to)=>{
    const density = faceDensity(from, to);
    return pixelsPerMm * FACE_LINES * density / (1 + (to - from) * (density - 1));
};
export function placePhoto(photoAspect, printAspect, faces, mirror) {
    const face = faces.length === 0 ? {
        x0: 0.5,
        x1: 0.5,
        y0: 0.5,
        y1: 0.5
    } : {
        x0: Math.min(...faces.map((f)=>f.x)),
        x1: Math.max(...faces.map((f)=>f.x + f.w)),
        y0: Math.min(...faces.map((f)=>f.y)),
        y1: Math.max(...faces.map((f)=>f.y + f.h))
    };
    const win = coverWindow(photoAspect, printAspect, (face.x0 + face.x1) / 2, (face.y0 + face.y1) / 2);
    const within = (v, from, to)=>Math.min(1, Math.max(0, (v - from) / (to - from)));
    let x0 = within(face.x0, win.x0, win.x1), x1 = within(face.x1, win.x0, win.x1);
    if (mirror) [x0, x1] = [
        1 - x1,
        1 - x0
    ];
    return {
        win,
        face: {
            x0,
            x1,
            y0: within(face.y0, win.y0, win.y1),
            y1: within(face.y1, win.y0, win.y1)
        }
    };
}
export function samplePositions({ win }, colMap, rowMap, mirror) {
    const last = colMap.length - 1;
    return {
        sampleCols: colMap.map((u, i)=>win.x0 + (win.x1 - win.x0) * (mirror ? 1 - colMap[last - i] : u)),
        sampleRows: rowMap.map((v)=>win.y0 + (win.y1 - win.y0) * v)
    };
}
function copiesAround(p, photoAspect) {
    if (p.arcDeg < 360) return 1;
    if (p.copies > 0) return p.copies;
    const tall = p.widthMm * photoAspect;
    if (p.heightMm <= 0) return Math.max(1, Math.ceil(tall / p.fitHeightMm - 0.01));
    const kept = (n)=>Math.min(n * p.heightMm / tall, tall / (n * p.heightMm));
    let n = 1;
    while(kept(n + 1) > kept(n))n++;
    return n;
}
export function lampLayout(p, photoAspect, faces) {
    const closed = p.arcDeg >= 360;
    const copies = copiesAround(p, photoAspect);
    const widthMm = p.widthMm / copies;
    const heightMm = p.heightMm > 0 ? p.heightMm : widthMm * photoAspect;
    const lines = faces.length > 0 ? FACE_LINES : 1;
    const pixelsPerMm = capResolution(p.pixelsPerMm, p.widthMm * heightMm * lines ** 2, closed ? 2 : 4);
    const W = Math.max(8, Math.round(widthMm * pixelsPerMm * lines));
    const H = Math.max(8, Math.round(heightMm * pixelsPerMm * lines));
    const placed = placePhoto(photoAspect, H / W, faces, p.mirror);
    const { x0, x1, y0, y1 } = placed.face;
    const oneMap = faceMap(W, x0, x1, closed);
    const rowMap = faceMap(H, y0, y1);
    const turn = copies % 2 === 0 ? 0.5 / copies : 0;
    const colMap = Float32Array.from({
        length: W * copies
    }, (_, i)=>(Math.floor(i / W) + oneMap[i % W]) / copies - turn);
    return {
        copies,
        colMap,
        rowMap,
        ...samplePositions(placed, oneMap, rowMap, p.mirror),
        pixelsPerMm,
        facePixelsPerMm: x1 > x0 && y1 > y0 ? Math.min(facePixels(pixelsPerMm, x0, x1), facePixels(pixelsPerMm, y0, y1)) : null
    };
}
