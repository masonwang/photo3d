export function meshToBinaryStl(mesh, headerText = 'lithophane-app', plate = 'top') {
    const triCount = mesh.triangleCount;
    const buf = new ArrayBuffer(84 + 50 * triCount);
    const view = new DataView(buf);
    for(let i = 0; i < Math.min(80, headerText.length); i++){
        view.setUint8(i, headerText.charCodeAt(i) & 0x7f);
    }
    view.setUint32(80, triCount, true);
    let offset = 84;
    const pos = mesh.positions;
    const idx = mesh.indices;
    const up = plate === 'top' ? -1 : 1;
    const zero = plate === 'top' ? mesh.bbox.max[1] : mesh.bbox.min[1];
    for(let t = 0; t < triCount; t++){
        const i0 = idx[t * 3 + 0] * 3;
        const i1 = idx[t * 3 + 1] * 3;
        const i2 = idx[t * 3 + 2] * 3;
        const v0x = pos[i0], v0y = -up * pos[i0 + 2], v0z = up * (pos[i0 + 1] - zero);
        const v1x = pos[i1], v1y = -up * pos[i1 + 2], v1z = up * (pos[i1 + 1] - zero);
        const v2x = pos[i2], v2y = -up * pos[i2 + 2], v2z = up * (pos[i2 + 1] - zero);
        const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
        const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const len = Math.hypot(nx, ny, nz);
        if (len > 0) {
            nx /= len;
            ny /= len;
            nz /= len;
        } else {
            nx = 0;
            ny = 0;
            nz = 0;
        }
        view.setFloat32(offset + 0, nx, true);
        view.setFloat32(offset + 4, ny, true);
        view.setFloat32(offset + 8, nz, true);
        view.setFloat32(offset + 12, v0x, true);
        view.setFloat32(offset + 16, v0y, true);
        view.setFloat32(offset + 20, v0z, true);
        view.setFloat32(offset + 24, v1x, true);
        view.setFloat32(offset + 28, v1y, true);
        view.setFloat32(offset + 32, v1z, true);
        view.setFloat32(offset + 36, v2x, true);
        view.setFloat32(offset + 40, v2y, true);
        view.setFloat32(offset + 44, v2z, true);
        view.setUint16(offset + 48, 0, true);
        offset += 50;
    }
    return buf;
}
export function appendBaseSolidToStl(stlBuf, mesh, baseHeightMm = 3, baseExtendMm = 10) {
    const x0 = mesh.bbox.min[0];
    const x1 = mesh.bbox.max[0];
    const y0 = -baseExtendMm;
    const y1 = mesh.bbox.max[2] + baseExtendMm;
    const z0 = 0;
    const z1 = baseHeightMm;
    const tris = [
        [
            0,
            0,
            -1,
            x0,
            y0,
            z0,
            x0,
            y1,
            z0,
            x1,
            y0,
            z0
        ],
        [
            0,
            0,
            -1,
            x1,
            y0,
            z0,
            x0,
            y1,
            z0,
            x1,
            y1,
            z0
        ],
        [
            0,
            0,
            1,
            x0,
            y0,
            z1,
            x1,
            y0,
            z1,
            x0,
            y1,
            z1
        ],
        [
            0,
            0,
            1,
            x1,
            y0,
            z1,
            x1,
            y1,
            z1,
            x0,
            y1,
            z1
        ],
        [
            0,
            -1,
            0,
            x0,
            y0,
            z0,
            x1,
            y0,
            z0,
            x0,
            y0,
            z1
        ],
        [
            0,
            -1,
            0,
            x1,
            y0,
            z0,
            x1,
            y0,
            z1,
            x0,
            y0,
            z1
        ],
        [
            0,
            1,
            0,
            x0,
            y1,
            z0,
            x0,
            y1,
            z1,
            x1,
            y1,
            z0
        ],
        [
            0,
            1,
            0,
            x1,
            y1,
            z0,
            x0,
            y1,
            z1,
            x1,
            y1,
            z1
        ],
        [
            -1,
            0,
            0,
            x0,
            y0,
            z0,
            x0,
            y0,
            z1,
            x0,
            y1,
            z0
        ],
        [
            -1,
            0,
            0,
            x0,
            y0,
            z1,
            x0,
            y1,
            z1,
            x0,
            y1,
            z0
        ],
        [
            1,
            0,
            0,
            x1,
            y0,
            z0,
            x1,
            y1,
            z0,
            x1,
            y0,
            z1
        ],
        [
            1,
            0,
            0,
            x1,
            y0,
            z1,
            x1,
            y1,
            z0,
            x1,
            y1,
            z1
        ]
    ];
    const existingTriCount = new DataView(stlBuf).getUint32(80, true);
    const newTriCount = existingTriCount + tris.length;
    const newBuf = new ArrayBuffer(84 + 50 * newTriCount);
    new Uint8Array(newBuf).set(new Uint8Array(stlBuf));
    new DataView(newBuf).setUint32(80, newTriCount, true);
    const view = new DataView(newBuf);
    let offset = 84 + 50 * existingTriCount;
    for (const t of tris){
        for(let i = 0; i < 12; i++)view.setFloat32(offset + i * 4, t[i], true);
        view.setUint16(offset + 48, 0, true);
        offset += 50;
    }
    return newBuf;
}
export function validateBinaryStlBuffer(buf) {
    if (buf.byteLength < 84) return `file too small: ${buf.byteLength} bytes`;
    const view = new DataView(buf);
    const triCount = view.getUint32(80, true);
    const expectedSize = 84 + 50 * triCount;
    if (buf.byteLength !== expectedSize) {
        return `size mismatch: file=${buf.byteLength}, expected=${expectedSize} for ${triCount} triangles`;
    }
    let offset = 84;
    for(let t = 0; t < triCount; t++){
        for(let f = 0; f < 12; f++){
            const v = view.getFloat32(offset + f * 4, true);
            if (!Number.isFinite(v)) return `non-finite float at triangle ${t} field ${f}`;
        }
        offset += 50;
    }
    return null;
}
