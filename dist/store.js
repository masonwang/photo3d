export const defaultParams = {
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
    textMm: 7
};
export const HOT_KEYS = new Set([
    'minThicknessMm',
    'maxThicknessMm',
    'depthMix',
    'nearThin',
    'autoTone',
    'gamma',
    'brightness',
    'contrast',
    'invert',
    'smoothingPx'
]);
export const COLD_KEYS = new Set([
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
    'textMm'
]);
export class ParamStore {
    state;
    listeners = [];
    constructor(initial = {
        ...defaultParams
    }){
        this.state = {
            ...initial
        };
    }
    get() {
        return this.state;
    }
    set(key, value) {
        if (this.state[key] === value) return;
        this.state[key] = value;
        this.emit(new Set([
            key
        ]));
    }
    setMany(patch) {
        const changed = new Set();
        for (const k of Object.keys(patch)){
            const v = patch[k];
            if (v !== undefined && this.state[k] !== v) {
                this.state[k] = v;
                changed.add(k);
            }
        }
        if (changed.size) this.emit(changed);
    }
    subscribe(keys, fn) {
        const entry = {
            keys: new Set(keys),
            fn
        };
        this.listeners.push(entry);
        return ()=>{
            const i = this.listeners.indexOf(entry);
            if (i >= 0) this.listeners.splice(i, 1);
        };
    }
    emit(changed) {
        for (const { keys, fn } of this.listeners){
            let intersects = false;
            for (const k of changed)if (keys.has(k)) {
                intersects = true;
                break;
            }
            if (intersects) fn(changed);
        }
    }
}
