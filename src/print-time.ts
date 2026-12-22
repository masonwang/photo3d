/**
 * Rough print time.
 *
 * For thin upright walls like these it comes down to three things: how many
 * layers there are, how much plastic goes into them, and how far the nozzle
 * goes in and out to follow the relief. The last one is slow work: a photo full
 * of fine detail can take twice as long as a calm one of the same size.
 *
 * The factors are fitted to what a slicer (Flash Studio 1.7.8, an OrcaSlicer)
 * says about 16 models from this app: tags, panels, tealight covers and lamps,
 * 40 to 210 mm tall, solid, 0.4 mm nozzle. The estimate is typically within
 * 10 % of the slicer, at worst 20 %. The tests hold the slicer's numbers.
 */

import type { Mesh } from './mesh-generator';

/** Layer height assumed: a usual choice for lithophanes. */
export const LAYER_MM = 0.16;

/** Seconds per layer, per mm2 of a layer's area, and per mm in or out. */
type Printer = { layer: number; area: number; relief: number };

const FAST: Printer = { layer: 3.4, area: 0.0125, relief: 0.18 };   // Flashforge Adventurer 5M, stock profile
const ORDINARY: Printer = { layer: 0, area: 0.054, relief: 0.335 }; // 60-80 mm/s, 1000 mm/s2 (generic Marlin profile)

/** What the print time depends on. */
export type PrintSize = { heightMm: number; volumeMm3: number; reliefMm2: number };

/**
 * Measure a closed mesh. `R` is the radius of a curved wall, whose axis is at
 * x = 0, z = -R; for a `square` box it is half the inside width. reliefMm2 is
 * the area of everything that faces sideways along the wall: per layer, that is
 * how far the relief goes in and out.
 */
export function measure({ positions: p, indices: idx, bbox }: Mesh, R = Infinity, square = false): PrintSize {
  const flat = R === Infinity;
  let volume = 0, sideways = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const ux = p[b] - ax, uy = p[b + 1] - ay, uz = p[b + 2] - az;
    const vx = p[c] - ax, vy = p[c + 1] - ay, vz = p[c + 2] - az;
    // The normal, as long as twice the triangle's area.
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    volume += ax * nx + ay * ny + az * nz; // six times the volume (divergence theorem)
    if (flat) {
      sideways += Math.abs(nx);
    } else {
      const x = ax + (ux + vx) / 3, z = az + (uz + vz) / 3 + R; // seen from the axis
      if (square) sideways += Math.abs(Math.abs(x) > Math.abs(z) ? nz : nx);
      else sideways += Math.abs(nx * z - nz * x) / Math.sqrt(x * x + z * z);
    }
  }
  return { heightMm: bbox.max[1] - bbox.min[1], volumeMm3: volume / 6, reliefMm2: sideways / 2 };
}

/** Hours on a fast printer and on an ordinary one. */
export type PrintHours = { fast: number; ordinary: number };

export function printHours({ heightMm, volumeMm3, reliefMm2 }: PrintSize): PrintHours {
  const hours = (k: Printer) =>
    (k.layer * heightMm + k.area * volumeMm3 + k.relief * reliefMm2) / LAYER_MM / 3600;
  return { fast: hours(FAST), ordinary: hours(ORDINARY) };
}

/** "35–50 min", "1.5–2.5 h", "50 min – 1.5 h": no finer than the estimate is good for. */
export function formatHours({ fast, ordinary }: PrintHours): string {
  const round = (h: number): [string, string] => {
    if (h < 0.95) return [String(Math.max(5, Math.round(h * 12) * 5)), 'min'];
    return [String(h < 10 ? Math.round(h * 2) / 2 : Math.round(h)), 'h'];
  };
  const [a, unitA] = round(fast), [b, unitB] = round(ordinary);
  if (unitA !== unitB) return `${a} ${unitA} – ${b} ${unitB}`;
  return a === b ? `${a} ${unitA}` : `${a}–${b} ${unitA}`;
}
