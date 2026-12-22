export const LAYER_MM = 0.16;
const FAST = {
    layer: 3.4,
    area: 0.0125,
    relief: 0.18
};
const ORDINARY = {
    layer: 0,
    area: 0.054,
    relief: 0.335
};
export function measure({ positions: p, indices: idx, bbox }, R = Infinity, square = false) {
    const flat = R === Infinity;
    let volume = 0, sideways = 0;
    for(let t = 0; t < idx.length; t += 3){
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        const ax = p[a], ay = p[a + 1], az = p[a + 2];
        const ux = p[b] - ax, uy = p[b + 1] - ay, uz = p[b + 2] - az;
        const vx = p[c] - ax, vy = p[c + 1] - ay, vz = p[c + 2] - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        volume += ax * nx + ay * ny + az * nz;
        if (flat) {
            sideways += Math.abs(nx);
        } else {
            const x = ax + (ux + vx) / 3, z = az + (uz + vz) / 3 + R;
            if (square) sideways += Math.abs(Math.abs(x) > Math.abs(z) ? nz : nx);
            else sideways += Math.abs(nx * z - nz * x) / Math.sqrt(x * x + z * z);
        }
    }
    return {
        heightMm: bbox.max[1] - bbox.min[1],
        volumeMm3: volume / 6,
        reliefMm2: sideways / 2
    };
}
export function printHours({ heightMm, volumeMm3, reliefMm2 }) {
    const hours = (k)=>(k.layer * heightMm + k.area * volumeMm3 + k.relief * reliefMm2) / LAYER_MM / 3600;
    return {
        fast: hours(FAST),
        ordinary: hours(ORDINARY)
    };
}
export function formatHours({ fast, ordinary }) {
    const round = (h)=>{
        if (h < 0.95) return [
            String(Math.max(5, Math.round(h * 12) * 5)),
            'min'
        ];
        return [
            String(h < 10 ? Math.round(h * 2) / 2 : Math.round(h)),
            'h'
        ];
    };
    const [a, unitA] = round(fast), [b, unitB] = round(ordinary);
    if (unitA !== unitB) return `${a} ${unitA} – ${b} ${unitB}`;
    return a === b ? `${a} ${unitA}` : `${a}–${b} ${unitA}`;
}
