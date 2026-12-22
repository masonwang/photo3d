export function reliefZ(lum, i, j, W, H, borderMm, minZ, maxZ) {
    if (borderMm > 0 && (i === 0 || i === W - 1 || j === 0 || j === H - 1)) {
        return minZ;
    }
    return minZ + (1 - lum) * (maxZ - minZ);
}
export const MAX_TRIANGLES = 5_000_000;
export function capResolution(pixelsPerMm, areaMm2, trianglesPerCell) {
    return Math.min(pixelsPerMm, Math.sqrt(MAX_TRIANGLES / (trianglesPerCell * areaMm2)));
}
export function buildMesh(h, p) {
    const W = h.width;
    const H = h.height;
    if (W < 2 || H < 2) throw new Error('Heightmap must be at least 2x2');
    const pixelMm = p.widthMm / (W - 1);
    const innerWMm = (W - 1) * pixelMm;
    const innerHMm = (H - 1) * pixelMm;
    const borderMm = Math.max(0, p.borderMm);
    const totalWMm = innerWMm + 2 * borderMm;
    const totalHMm = innerHMm + 2 * borderMm;
    const minZ = p.minThicknessMm;
    const maxZ = p.maxThicknessMm;
    const positions = [];
    const indices = [];
    for(let j = 0; j < H; j++){
        for(let i = 0; i < W; i++){
            const x = borderMm + i * pixelMm;
            const y = borderMm + (H - 1 - j) * pixelMm;
            const z = reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
            positions.push(x, y, z);
        }
    }
    const gridIdx = (i, j)=>j * W + i;
    for(let j = 0; j < H - 1; j++){
        for(let i = 0; i < W - 1; i++){
            const v00 = gridIdx(i, j);
            const v10 = gridIdx(i + 1, j);
            const v01 = gridIdx(i, j + 1);
            const v11 = gridIdx(i + 1, j + 1);
            indices.push(v00, v01, v11);
            indices.push(v00, v11, v10);
        }
    }
    const perim = [];
    for(let i = 0; i < W; i++)perim.push({
        i,
        j: 0
    });
    for(let j = 1; j < H; j++)perim.push({
        i: W - 1,
        j
    });
    for(let i = W - 2; i >= 0; i--)perim.push({
        i,
        j: H - 1
    });
    for(let j = H - 2; j >= 1; j--)perim.push({
        i: 0,
        j
    });
    const PN = perim.length;
    if (borderMm === 0) {
        const ringStart = positions.length / 3;
        for (const e of perim){
            const x = e.i * pixelMm;
            const y = (H - 1 - e.j) * pixelMm;
            positions.push(x, y, 0);
        }
        const ring = (k)=>ringStart + (k % PN + PN) % PN;
        const centerIdx = positions.length / 3;
        positions.push(innerWMm / 2, innerHMm / 2, 0);
        for(let k = 0; k < PN; k++){
            indices.push(centerIdx, ring(k), ring(k + 1));
        }
        for(let k = 0; k < PN; k++){
            const a_top = gridIdx(perim[k].i, perim[k].j);
            const b_top = gridIdx(perim[(k + 1) % PN].i, perim[(k + 1) % PN].j);
            const a_bot = ring(k);
            const b_bot = ring(k + 1);
            indices.push(a_top, b_top, b_bot);
            indices.push(a_top, b_bot, a_bot);
        }
    } else {
        const innerRingStart = positions.length / 3;
        for (const e of perim){
            const x = borderMm + e.i * pixelMm;
            const y = borderMm + (H - 1 - e.j) * pixelMm;
            positions.push(x, y, maxZ);
        }
        const innerRing = (k)=>innerRingStart + (k % PN + PN) % PN;
        const BL = positions.length / 3;
        positions.push(0, 0, 0);
        const BR = positions.length / 3;
        positions.push(totalWMm, 0, 0);
        const TR = positions.length / 3;
        positions.push(totalWMm, totalHMm, 0);
        const TL = positions.length / 3;
        positions.push(0, totalHMm, 0);
        const BL_T = positions.length / 3;
        positions.push(0, 0, maxZ);
        const BR_T = positions.length / 3;
        positions.push(totalWMm, 0, maxZ);
        const TR_T = positions.length / 3;
        positions.push(totalWMm, totalHMm, maxZ);
        const TL_T = positions.length / 3;
        positions.push(0, totalHMm, maxZ);
        indices.push(BL, TL, TR);
        indices.push(BL, TR, BR);
        indices.push(BL, BR, BR_T);
        indices.push(BL, BR_T, BL_T);
        indices.push(BR, TR, TR_T);
        indices.push(BR, TR_T, BR_T);
        indices.push(TR, TL, TL_T);
        indices.push(TR, TL_T, TR_T);
        indices.push(TL, BL, BL_T);
        indices.push(TL, BL_T, TL_T);
        const innerCount = PN;
        for(let k = 0; k < W - 1; k++){
            indices.push(TL_T, innerRing(k), innerRing(k + 1));
        }
        indices.push(TL_T, innerRing(W - 1), TR_T);
        const rightEnd = W - 1 + (H - 1);
        for(let k = W - 1; k < rightEnd; k++){
            indices.push(TR_T, innerRing(k), innerRing(k + 1));
        }
        indices.push(TR_T, innerRing(rightEnd), BR_T);
        const bottomEnd = rightEnd + (W - 1);
        for(let k = rightEnd; k < bottomEnd; k++){
            indices.push(BR_T, innerRing(k), innerRing(k + 1));
        }
        indices.push(BR_T, innerRing(bottomEnd), BL_T);
        for(let k = bottomEnd; k < innerCount; k++){
            indices.push(BL_T, innerRing(k), innerRing(k + 1));
        }
        indices.push(BL_T, innerRing(innerCount), TL_T);
        for(let k = 0; k < PN; k++){
            const a_top = gridIdx(perim[k].i, perim[k].j);
            const b_top = gridIdx(perim[(k + 1) % PN].i, perim[(k + 1) % PN].j);
            const a_bot = innerRing(k);
            const b_bot = innerRing(k + 1);
            indices.push(a_top, b_top, b_bot);
            indices.push(a_top, b_bot, a_bot);
        }
    }
    let minX = Infinity, minY = Infinity, minZ_ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ_ = -Infinity;
    for(let i = 0; i < positions.length; i += 3){
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ_) minZ_ = z;
        if (z > maxZ_) maxZ_ = z;
    }
    return {
        positions: new Float32Array(positions),
        indices: new Uint32Array(indices),
        vertexCount: positions.length / 3,
        triangleCount: indices.length / 3,
        bbox: {
            min: [
                minX,
                minY,
                minZ_
            ],
            max: [
                maxX,
                maxY,
                maxZ_
            ]
        },
        gridWidth: W,
        gridHeight: H
    };
}
function columnAngles(W, arcRad, isCylinder, colMap) {
    const sin = new Float64Array(W), cos = new Float64Array(W);
    for(let i = 0; i < W; i++){
        const u = colMap ? colMap[i] : isCylinder ? i / W : i / (W - 1);
        sin[i] = Math.sin((u - 0.5) * arcRad);
        cos[i] = Math.cos((u - 0.5) * arcRad);
    }
    return {
        sin,
        cos
    };
}
export function wallTriangles(W, H, backRows, closed) {
    const nCols = closed ? W : W - 1;
    const nextI = closed ? (i)=>(i + 1) % W : (i)=>i + 1;
    const indices = new Uint32Array(3 * (2 * nCols * (H - 1) + 2 * nCols * (backRows - 1) + 4 * nCols + (closed ? 0 : 4 * (H - 1))));
    let t = 0;
    const triangle = (a, b, c)=>{
        indices[t++] = a;
        indices[t++] = b;
        indices[t++] = c;
    };
    const frontIdx = (i, j)=>j * W + i;
    const backIdx = (i, j)=>(H + j) * W + i;
    for(let j = 0; j < H - 1; j++){
        for(let i = 0; i < nCols; i++){
            const v00 = frontIdx(i, j), v10 = frontIdx(nextI(i), j);
            const v01 = frontIdx(i, j + 1), v11 = frontIdx(nextI(i), j + 1);
            triangle(v00, v01, v11);
            triangle(v00, v11, v10);
        }
    }
    for(let j = 0; j < backRows - 1; j++){
        for(let i = 0; i < nCols; i++){
            const v00 = backIdx(i, j), v10 = backIdx(nextI(i), j);
            const v01 = backIdx(i, j + 1), v11 = backIdx(nextI(i), j + 1);
            triangle(v00, v11, v01);
            triangle(v00, v10, v11);
        }
    }
    for(let i = 0; i < nCols; i++){
        triangle(frontIdx(i, 0), frontIdx(nextI(i), 0), backIdx(nextI(i), 0));
        triangle(frontIdx(i, 0), backIdx(nextI(i), 0), backIdx(i, 0));
    }
    for(let i = 0; i < nCols; i++){
        triangle(frontIdx(i, H - 1), backIdx(i, backRows - 1), backIdx(nextI(i), backRows - 1));
        triangle(frontIdx(i, H - 1), backIdx(nextI(i), backRows - 1), frontIdx(nextI(i), H - 1));
    }
    if (!closed) {
        for(let j = 0; j < H - 1; j++){
            triangle(frontIdx(0, j), backIdx(0, j), backIdx(0, j + 1));
            triangle(frontIdx(0, j), backIdx(0, j + 1), frontIdx(0, j + 1));
        }
        for(let j = 0; j < H - 1; j++){
            triangle(backIdx(W - 1, j), frontIdx(W - 1, j), frontIdx(W - 1, j + 1));
            triangle(backIdx(W - 1, j), frontIdx(W - 1, j + 1), backIdx(W - 1, j + 1));
        }
    }
    return indices;
}
export function bounds(positions, from) {
    const min = from ? [
        ...from.min
    ] : [
        Infinity,
        Infinity,
        Infinity
    ];
    const max = from ? [
        ...from.max
    ] : [
        -Infinity,
        -Infinity,
        -Infinity
    ];
    for(let i = 0; i < positions.length; i += 3){
        for(let a = 0; a < 3; a++){
            const c = positions[i + a];
            if (c < min[a]) min[a] = c;
            if (c > max[a]) max[a] = c;
        }
    }
    return {
        min,
        max
    };
}
export function buildCurvedMesh(h, p, colMap, rowMap) {
    const W = h.width, H = h.height;
    if (W < 2 || H < 2) throw new Error('Heightmap must be at least 2x2');
    const arcRad = p.arcDeg * Math.PI / 180;
    const isCylinder = p.arcDeg >= 360;
    const R = p.widthMm / arcRad;
    const mmPerPxH = p.widthMm * H / W / (H - 1);
    const totalH = (H - 1) * mmPerPxH;
    const minZ = p.minThicknessMm, maxZ = p.maxThicknessMm;
    const borderMm = Math.max(0, p.borderMm);
    const useColMap = colMap && colMap.length === W ? colMap : undefined;
    const useRowMap = rowMap && rowMap.length === H ? rowMap : undefined;
    if (isCylinder && useColMap && useColMap[W - 1] >= 1) {
        throw new Error('A lamp needs a wrapping column map: one ending at 1 puts two columns on the seam');
    }
    const { sin, cos } = columnAngles(W, arcRad, isCylinder, useColMap);
    const rowY = (j)=>useRowMap ? (1 - useRowMap[j]) * totalH : (H - 1 - j) * mmPerPxH;
    const backRows = isCylinder ? 2 : H;
    const positions = new Float32Array(W * (H + backRows) * 3);
    let v = 0;
    const vertex = (x, y, z)=>{
        positions[v++] = x;
        positions[v++] = y;
        positions[v++] = z;
    };
    for(let j = 0; j < H; j++){
        const y = rowY(j);
        for(let i = 0; i < W; i++){
            const r = R + reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
            vertex(r * sin[i], y, r * cos[i] - R);
        }
    }
    for(let j = 0; j < backRows; j++){
        const y = rowY(isCylinder ? j * (H - 1) : j);
        for(let i = 0; i < W; i++)vertex(R * sin[i], y, R * cos[i] - R);
    }
    const indices = wallTriangles(W, H, backRows, isCylinder);
    return {
        positions,
        indices,
        vertexCount: positions.length / 3,
        triangleCount: indices.length / 3,
        bbox: bounds(positions),
        gridWidth: W,
        gridHeight: H,
        colMap: useColMap,
        rowMap: useRowMap
    };
}
function appendHex(pos, idx, base, corners) {
    for (const c of corners)pos.push(c[0], c[1], c[2]);
    const tris = [
        4,
        5,
        6,
        6,
        5,
        7,
        0,
        2,
        1,
        2,
        3,
        1,
        0,
        4,
        2,
        2,
        4,
        6,
        1,
        3,
        5,
        3,
        7,
        5,
        0,
        1,
        4,
        1,
        5,
        4,
        2,
        6,
        3,
        6,
        7,
        3
    ];
    for (const t of tris)idx.push(base + t);
}
export function appendSolids(mesh, pos, idx) {
    const positions = new Float32Array(mesh.positions.length + pos.length);
    positions.set(mesh.positions);
    positions.set(pos, mesh.positions.length);
    const indices = new Uint32Array(mesh.indices.length + idx.length);
    indices.set(mesh.indices);
    for(let i = 0; i < idx.length; i++)indices[mesh.indices.length + i] = idx[i] + mesh.vertexCount;
    return {
        ...mesh,
        positions,
        indices,
        vertexCount: positions.length / 3,
        triangleCount: indices.length / 3,
        bbox: bounds(pos, mesh.bbox)
    };
}
export function appendBoxMesh(mesh, min, max) {
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const pos = [], idx = [];
    appendHex(pos, idx, 0, [
        [
            x0,
            y0,
            z0
        ],
        [
            x0,
            y0,
            z1
        ],
        [
            x1,
            y0,
            z0
        ],
        [
            x1,
            y0,
            z1
        ],
        [
            x0,
            y1,
            z0
        ],
        [
            x0,
            y1,
            z1
        ],
        [
            x1,
            y1,
            z0
        ],
        [
            x1,
            y1,
            z1
        ]
    ]);
    return appendSolids(mesh, pos, idx);
}
export function sweep(pos, idx, profile, stations, closed, at) {
    const first = pos.length / 3;
    for(let i = 0; i < stations; i++){
        for (const [r, y] of profile){
            const [x, z] = at(i, r);
            pos.push(x, y, z);
        }
    }
    const v = (i, corner)=>first + i % stations * 4 + corner % 4;
    const segments = closed ? stations : stations - 1;
    for(let i = 0; i < segments; i++){
        for(let c = 0; c < 4; c++){
            idx.push(v(i, c), v(i + 1, c + 1), v(i, c + 1));
            idx.push(v(i, c), v(i + 1, c), v(i + 1, c + 1));
        }
    }
    if (closed) return;
    idx.push(v(0, 0), v(0, 1), v(0, 2), v(0, 0), v(0, 2), v(0, 3));
    idx.push(v(segments, 0), v(segments, 2), v(segments, 1), v(segments, 0), v(segments, 3), v(segments, 2));
}
export function endRings({ min, max }, wallMm, heightMm, depthMm) {
    const y0 = min[1], y1 = max[1];
    const h = Math.min(heightMm, (y1 - y0) / 2);
    const d = Math.min(depthMm, y1 - y0 - h);
    const inner = wallMm - d;
    return [
        [
            [
                inner,
                y1 - h
            ],
            [
                wallMm,
                y1 - h - d
            ],
            [
                wallMm,
                y1
            ],
            [
                inner,
                y1
            ]
        ],
        [
            [
                inner,
                y0
            ],
            [
                wallMm,
                y0
            ],
            [
                wallMm,
                y0 + h + d
            ],
            [
                inner,
                y0 + h
            ]
        ]
    ];
}
export function addBaseMesh(panel, curve, baseHeightMm = 2, baseDepthMm = 2, ribWidthMm = 2, ribMinSpacingMm = 30) {
    const { R, arcRad } = curve;
    const rIn = R - baseDepthMm;
    if (baseDepthMm <= 0 || rIn <= 0) return panel;
    const y0 = panel.bbox.min[1];
    const yt = panel.bbox.max[1];
    const halfArc = arcRad / 2;
    const arcLen = R * arcRad;
    const pos = [];
    const idx = [];
    const slab = (phiA, phiB, profile, seg, closed = false)=>sweep(pos, idx, profile, closed ? seg : seg + 1, closed, (i, r)=>{
            const phi = phiA + (phiB - phiA) * (i / seg);
            return [
                r * Math.sin(phi),
                r * Math.cos(phi) - R
            ];
        });
    const upright = (rOut, yhi)=>[
            [
                rIn,
                y0
            ],
            [
                rOut,
                y0
            ],
            [
                rOut,
                yhi
            ],
            [
                rIn,
                yhi
            ]
        ];
    if (arcRad >= 2 * Math.PI - 0.01) {
        if (baseHeightMm > 0) {
            const N = Math.max(8, Math.ceil(arcLen / 2));
            for (const ring of endRings(panel.bbox, R, baseHeightMm, baseDepthMm))slab(-Math.PI, Math.PI, ring, N, true);
        }
    } else {
        if (baseHeightMm > 0) {
            const seg = Math.max(2, Math.ceil(arcLen / 2));
            slab(-halfArc, halfArc, upright(R + baseDepthMm, Math.min(yt, y0 + baseHeightMm)), seg);
        }
        if (ribWidthMm > 0) {
            const gaps = Math.max(1, Math.floor(arcLen / ribMinSpacingMm));
            const dphi = ribWidthMm / 2 / R;
            for(let k = 0; k <= gaps; k++){
                const phiC = -halfArc + arcRad * k / gaps;
                const a = Math.max(-halfArc, phiC - dphi);
                const b = Math.min(halfArc, phiC + dphi);
                if (b > a) slab(a, b, upright(R, yt), 1);
            }
        }
    }
    return pos.length === 0 ? panel : appendSolids(panel, pos, idx);
}
export function updateFrontZ(positions, h, borderMm, _pixelMm, minZ, maxZ) {
    const W = h.width, H = h.height;
    for(let j = 0; j < H; j++){
        for(let i = 0; i < W; i++){
            const idx = (j * W + i) * 3;
            positions[idx + 2] = reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
        }
    }
}
export function updateFrontCurved(positions, h, p, colMap) {
    const W = h.width, H = h.height;
    const arcRad = p.arcDeg * Math.PI / 180;
    const R = p.widthMm / arcRad;
    const minZ = p.minThicknessMm, maxZ = p.maxThicknessMm;
    const borderMm = p.borderMm;
    const isCylinder = p.arcDeg >= 360;
    const useColMap = colMap && colMap.length === W ? colMap : undefined;
    const { sin, cos } = columnAngles(W, arcRad, isCylinder, useColMap);
    for(let j = 0; j < H; j++){
        for(let i = 0; i < W; i++){
            const r = R + reliefZ(h.data[j * W + i], i, j, W, H, borderMm, minZ, maxZ);
            const idx = (j * W + i) * 3;
            positions[idx + 0] = r * sin[i];
            positions[idx + 2] = r * cos[i] - R;
        }
    }
}
export function buildMaskedMesh(W, H, pitchMm, thickness, cellMask) {
    if (W < 2 || H < 2) throw new Error('Heightmap must be at least 2x2');
    const CW = W - 1, CH = H - 1;
    const positions = new Float32Array(2 * W * H * 3);
    for(let j = 0; j < H; j++){
        for(let i = 0; i < W; i++){
            const k = j * W + i, f = k * 3, b = (W * H + k) * 3;
            positions[f] = positions[b] = i * pitchMm;
            positions[f + 1] = positions[b + 1] = (H - 1 - j) * pitchMm;
            positions[f + 2] = thickness[k];
        }
    }
    const back = W * H;
    const inside = (i, j)=>i >= 0 && j >= 0 && i < CW && j < CH && cellMask[j * CW + i] === 1;
    let count = 0;
    for(let j = 0; j < CH; j++){
        for(let i = 0; i < CW; i++){
            if (!inside(i, j)) continue;
            count += 4;
            if (!inside(i - 1, j)) count += 2;
            if (!inside(i, j + 1)) count += 2;
            if (!inside(i + 1, j)) count += 2;
            if (!inside(i, j - 1)) count += 2;
        }
    }
    const indices = new Uint32Array(count * 3);
    let t = 0;
    const triangle = (a, b, c)=>{
        indices[t++] = a;
        indices[t++] = b;
        indices[t++] = c;
    };
    const wall = (a, b)=>{
        triangle(b, a, a + back);
        triangle(b, a + back, b + back);
    };
    for(let j = 0; j < CH; j++){
        for(let i = 0; i < CW; i++){
            if (!inside(i, j)) continue;
            const v00 = j * W + i, v10 = v00 + 1;
            const v01 = v00 + W, v11 = v01 + 1;
            triangle(v00, v01, v11);
            triangle(v00, v11, v10);
            triangle(v00 + back, v11 + back, v01 + back);
            triangle(v00 + back, v10 + back, v11 + back);
            if (!inside(i - 1, j)) wall(v00, v01);
            if (!inside(i, j + 1)) wall(v01, v11);
            if (!inside(i + 1, j)) wall(v11, v10);
            if (!inside(i, j - 1)) wall(v10, v00);
        }
    }
    const used = new Uint8Array(2 * W * H);
    for (const v of indices)used[v] = 1;
    const min = [
        Infinity,
        Infinity,
        Infinity
    ];
    const max = [
        -Infinity,
        -Infinity,
        -Infinity
    ];
    for(let v = 0; v < used.length; v++){
        if (!used[v]) continue;
        for(let a = 0; a < 3; a++){
            const c = positions[v * 3 + a];
            if (c < min[a]) min[a] = c;
            if (c > max[a]) max[a] = c;
        }
    }
    return {
        positions,
        indices,
        vertexCount: 2 * W * H,
        triangleCount: indices.length / 3,
        bbox: {
            min,
            max
        },
        gridWidth: W,
        gridHeight: H
    };
}
export function cleanDiagonalPinches(mask, CW, CH) {
    let changed = true;
    while(changed){
        changed = false;
        for(let j = 0; j < CH - 1; j++){
            for(let i = 0; i < CW - 1; i++){
                const a = j * CW + i, b = a + 1, c = a + CW, d = c + 1;
                if (mask[a] && mask[d] && !mask[b] && !mask[c]) {
                    mask[b] = mask[c] = 1;
                    changed = true;
                } else if (mask[b] && mask[c] && !mask[a] && !mask[d]) {
                    mask[a] = mask[d] = 1;
                    changed = true;
                }
            }
        }
    }
}
