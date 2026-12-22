/**
 * Reactive parameter store for the lithophane pipeline.
 *
 * Subscribers register interest in a set of keys; they are only notified
 * when one of those keys changes. This lets the image processor, mesh
 * generator, and renderer each subscribe to just the slice that affects them
 * — the heart of the hot-path / cold-path architecture.
 */

export type Params = {
  // Geometry
  widthMm: number;
  minThicknessMm: number;
  maxThicknessMm: number;
  pixelsPerMm: number;
  // Shape-specific
  arcDeg: number;
  heightMm: number;  // 0 = auto from image aspect ratio
  copies: number;       // cylinder: times the photo is repeated around it, 0 = auto
  fitHeightMm: number;  // cylinder: auto repeats it until it is no taller than this
  // AI depth, mixed with the photo while it is switched on
  depthMix: number;   // 0 = photo only .. 1 = depth only
  nearThin: boolean;  // near parts thin instead of thick
  // Image processing
  mirror: boolean;
  autoTone: boolean;  // photo: use the full range, and brighten it if it is dark
  invert: boolean;    // photo: bright parts thick instead of thin
  gamma: number;
  brightness: number; // -100 .. 100
  contrast: number;   // -100 .. 100
  smoothingPx: number;
  // Border
  borderMm: number;
  // Base
  baseExtendMm: number;  // how far the base/ribs protrude behind the back face
  baseHeightMm: number;  // height of the horizontal base bar at the bottom
  baseTabWidthMm: number; // width of each vertical rib (0 = no ribs)
  // Name tag
  tagName: string;   // text on the name band ('' = no band)
  holeMm: number;    // hanging-hole diameter (0 = no hole)
  textMm: number;    // letter height
};

export const defaultParams: Params = {
  widthMm: 100,
  minThicknessMm: 0.5,
  maxThicknessMm: 2.0,
  pixelsPerMm: 4,
  arcDeg: 90,
  heightMm: 0,
  copies: 1,
  fitHeightMm: 256,
  depthMix: 0.35,
  nearThin: false,
  mirror: false,
  autoTone: true,
  invert: false,
  gamma: 1.0,
  brightness: 0,
  contrast: 30,
  smoothingPx: 1,
  borderMm: 0,
  baseExtendMm: 2,
  baseHeightMm: 2,
  baseTabWidthMm: 2,
  tagName: '',
  holeMm: 4,
  textMm: 7,
};

// Hot-path keys: change recomputes Z values on the existing mesh — instant.
export const HOT_KEYS = new Set<keyof Params>([
  'minThicknessMm',
  'maxThicknessMm',
  'depthMix',
  'nearThin',
  'autoTone',
  'gamma',
  'brightness',
  'contrast',
  'invert',
  'smoothingPx',
]);

// Cold-path keys: change requires rebuilding the mesh structure — debounced.
// `mirror` is here because it moves the face-focused columns of a lamp.
export const COLD_KEYS = new Set<keyof Params>([
  'mirror',
  'widthMm',
  'arcDeg',
  'heightMm',
  'copies',
  'fitHeightMm',
  'pixelsPerMm',
  'borderMm',
  'baseExtendMm',
  'baseHeightMm',
  'baseTabWidthMm',
  'tagName',
  'holeMm',
  'textMm',
]);

type Listener = (changedKeys: ReadonlySet<keyof Params>) => void;

export class ParamStore {
  private state: Params;
  private listeners: Array<{ keys: Set<keyof Params>; fn: Listener }> = [];

  constructor(initial: Params = { ...defaultParams }) {
    this.state = { ...initial };
  }

  get(): Readonly<Params> {
    return this.state;
  }

  set<K extends keyof Params>(key: K, value: Params[K]): void {
    if (this.state[key] === value) return;
    this.state[key] = value;
    this.emit(new Set([key]));
  }

  setMany(patch: Partial<Params>): void {
    const changed = new Set<keyof Params>();
    for (const k of Object.keys(patch) as Array<keyof Params>) {
      const v = patch[k];
      if (v !== undefined && this.state[k] !== v) {
        (this.state as any)[k] = v;
        changed.add(k);
      }
    }
    if (changed.size) this.emit(changed);
  }

  /** Subscribe; fn is called when any of `keys` changes. */
  subscribe(keys: Iterable<keyof Params>, fn: Listener): () => void {
    const entry = { keys: new Set(keys), fn };
    this.listeners.push(entry);
    return () => {
      const i = this.listeners.indexOf(entry);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  private emit(changed: Set<keyof Params>) {
    for (const { keys, fn } of this.listeners) {
      let intersects = false;
      for (const k of changed) if (keys.has(k)) { intersects = true; break; }
      if (intersects) fn(changed);
    }
  }
}
