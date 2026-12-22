import { FACE_LINES, faceMap, facePixels, placePhoto, samplePositions } from './lamp.js';
import { appendSolids, bounds, capResolution, endRings, reliefZ, sweep, wallTriangles } from './mesh-generator.js';
export const SIDES = [
    'front',
    'right',
    'back',
    'left'
];
export function boxLayout(p, photos) {
    const { widthMm, heightMm } = p;
    const lines = photos.some(({ faces })=>faces.length > 0) ? FACE_LINES : 1;
    const pixelsPerMm = capResolution(p.pixelsPerMm, 4 * widthMm * heightMm * lines ** 2, 2);
    const pictureMm = widthMm - 2 / pixelsPerMm;
    const cols = Math.max(8, Math.round(pictureMm * pixelsPerMm * lines) + 1);
    const rows = Math.max(8, Math.round(heightMm * pixelsPerMm * lines) + 1);
    const placed = photos.map(({ aspect, faces })=>placePhoto(aspect, heightMm / pictureMm, faces, p.mirror));
    const faces = placed.map(({ face })=>face).filter((f)=>f.x1 > f.x0 && f.y1 > f.y0);
    const y0 = Math.min(...faces.map((f)=>f.y0)), y1 = Math.max(...faces.map((f)=>f.y1));
    const rowMap = faceMap(rows, y0, y1);
    return {
        widthMm,
        heightMm,
        pictureMm,
        cols,
        rows,
        sides: placed.map((one)=>{
            const colMap = faceMap(cols, one.face.x0, one.face.x1);
            return {
                colMap,
                ...samplePositions(one, colMap, rowMap, p.mirror)
            };
        }),
        rowMap,
        pixelsPerMm,
        facePixelsPerMm: faces.length > 0 ? Math.min(facePixels(pixelsPerMm, y0, y1), ...faces.map((f)=>facePixels(pixelsPerMm, f.x0, f.x1))) : null
    };
}
const TURNS = [
    [
        1,
        0
    ],
    [
        0,
        1
    ],
    [
        -1,
        0
    ],
    [
        0,
        -1
    ]
];
function onSide(positions, side, half) {
    const [cos, sin] = TURNS[side];
    return (k, along, out)=>{
        positions[k * 3] = cos * along + sin * out;
        positions[k * 3 + 2] = cos * out - sin * along - half;
    };
}
const sideColumns = (L)=>L.cols + 3;
export function updateBoxRelief(positions, L, reliefs, minZ, maxZ) {
    const { cols, rows, pictureMm } = L, half = L.widthMm / 2, outside = half + maxZ;
    const columns = sideColumns(L);
    L.sides.forEach(({ colMap }, side)=>{
        const put = onSide(positions, side, half), relief = reliefs[side];
        for(let j = 0; j < rows; j++){
            let k = (j * 4 + side) * columns;
            put(k++, -outside, outside);
            put(k++, -half, outside);
            for(let i = 0; i < cols; i++){
                put(k++, (colMap[i] - 0.5) * pictureMm, half + reliefZ(relief[j * cols + i], i, j, cols, rows, 0, minZ, maxZ));
            }
            put(k, half, outside);
        }
    });
}
export function buildBoxMesh(L, reliefs, minZ, maxZ) {
    const { cols, rows, pictureMm } = L, half = L.widthMm / 2;
    const columns = sideColumns(L), around = 4 * columns;
    const positions = new Float32Array(around * (rows + 2) * 3);
    for(let j = 0; j < rows + 2; j++){
        const down = j < rows ? L.rowMap[j] : j - rows;
        for(let i = 0; i < around; i++)positions[(j * around + i) * 3 + 1] = (1 - down) * L.heightMm;
    }
    updateBoxRelief(positions, L, reliefs, minZ, maxZ);
    const edge = (half + pictureMm / 2) / 2;
    L.sides.forEach(({ colMap }, side)=>{
        const put = onSide(positions, side, half);
        for (const end of [
            rows,
            rows + 1
        ]){
            let k = (end * 4 + side) * columns;
            put(k++, -half, half);
            put(k++, -edge, half);
            for(let i = 0; i < cols; i++)put(k++, (colMap[i] - 0.5) * pictureMm, half);
            put(k, edge, half);
        }
    });
    const indices = wallTriangles(around, rows, 2, true);
    return {
        positions,
        indices,
        vertexCount: positions.length / 3,
        triangleCount: indices.length / 3,
        bbox: bounds(positions),
        gridWidth: around,
        gridHeight: rows
    };
}
export function addBoxRings(box, L, heightMm, depthMm) {
    const half = L.widthMm / 2;
    if (heightMm <= 0 || depthMm <= 0 || depthMm >= half) return box;
    const pos = [], idx = [];
    for (const profile of endRings(box.bbox, half, heightMm, depthMm)){
        sweep(pos, idx, profile, 4, true, (side, r)=>{
            const [cos, sin] = TURNS[side];
            return [
                (sin - cos) * r,
                (sin + cos) * r - half
            ];
        });
    }
    return appendSolids(box, pos, idx);
}
