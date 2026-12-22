import { ParamStore, HOT_KEYS, COLD_KEYS, defaultParams } from './store.js';
import { MAX_USED_PIXELS, applyImageParams, autoTone, coverWindow, decodePhoto, evenMap, greyArea, releaseCanvas, reliefBrightness, renderTextMask, repeatColumns, resample, smallCopy } from './image-processor.js';
import { buildCurvedMesh, addBaseMesh, updateFrontCurved } from './mesh-generator.js';
import { nameTagLayout, buildNameTagMesh, updateNameTagZ, addNameTagFoot } from './nametag.js';
import { lampLayout } from './lamp.js';
import { SIDES, boxLayout, buildBoxMesh, updateBoxRelief, addBoxRings } from './box.js';
import { meshToBinaryStl, validateBinaryStlBuffer } from './stl-writer.js';
import { LAYER_MM, formatHours, measure, printHours } from './print-time.js';
import { Preview } from './preview.js';
import { mountControls, mountSides, showStatus, SHAPES } from './ui.js';
import { cancelCrop, chooseCrop } from './crop.js';
import { estimateDepth, INPUT_PX } from './depth-estimator.js';
import { detectFaceRegions } from './face-detector.js';
const controlsHost = document.getElementById('controls');
const previewHost = document.getElementById('preview-canvas');
const emptyMsg = document.getElementById('preview-empty');
const fileInput = document.getElementById('file-input');
const selfieInput = document.getElementById('selfie-input');
const cropBtn = document.getElementById('crop-btn');
const downloadBtn = document.getElementById('download-btn');
const statusPill = document.getElementById('status-pill');
const dimsEl = document.getElementById('preview-dims');
const noteEl = document.getElementById('print-note');
const presetButtons = document.querySelectorAll('#view-presets button');
const modeButtons = document.querySelectorAll('#render-modes button');
const resetBtn = document.getElementById('reset-view');
const backlitControls = document.getElementById('backlit-controls');
const blContrast = document.getElementById('bl-contrast');
const blBrightness = document.getElementById('bl-brightness');
const blContrastVal = document.getElementById('bl-contrast-val');
const blBrightnessVal = document.getElementById('bl-brightness-val');
const store = new ParamStore({
    ...defaultParams,
    ...SHAPES[0].defaults
});
let shape = SHAPES[0];
const photos = SIDES.map(()=>null);
let side = 0;
const photoOn = (i)=>photos[i] ?? photos.find((photo)=>photo) ?? null;
function photosInUse() {
    const all = shape.kind === 'box' ? photos.map((_, i)=>photoOn(i)) : [
        photoOn(0)
    ];
    return [
        ...new Set(all)
    ].filter((photo)=>photo !== null);
}
let useDepthAI = true;
const { commonHost, photosHost } = mountControls(controlsHost, store, (chosen)=>{
    shape = chosen;
    openNote = '';
    fileInput.multiple = shape.kind === 'box';
    scheduleColdRebuild();
    updateAi();
});
mountDepthAiButton(commonHost);
const showSides = mountSides(photosHost, SIDES, (i)=>{
    selectSide(i);
    if (!photos[i]) fileInput.click();
}, ()=>{
    photos[side] = null;
    updateSides();
    buildAndShow();
    updateAi();
});
updateSides();
const preview = new Preview(previewHost);
function updateSides() {
    showSides(photos.map((own, i)=>({
            picture: photoOn(i)?.thumbnail,
            own: own !== null
        })), side);
    cropBtn.disabled = !photoOn(0);
}
function selectSide(i) {
    side = i;
    updateSides();
    preview.applyPreset(SIDES[i]);
}
let shown = null;
let shownShape = '';
const aspect = ({ grey })=>grey.height / grey.width;
function samplePhoto({ grey, depth }, colMap, rowMap, copies = 1) {
    const sample = ({ data, width, height })=>repeatColumns(resample(data, width, height, colMap, rowMap), colMap.length, copies);
    return {
        cols: colMap.length * copies,
        rows: rowMap.length,
        grey: sample(grey),
        depth: useDepthAI && depth ? sample(depth) : null
    };
}
function toRelief(s) {
    const p = store.get();
    const grey = p.autoTone ? s.toned ??= autoTone(s.grey) : s.grey;
    return applyImageParams(reliefBrightness(grey, s.depth, p), s.cols, s.rows, p);
}
function buildNameTag(photo) {
    const p = store.get();
    const name = p.tagName.trim();
    const L = nameTagLayout({
        ...p,
        hasText: name.length > 0
    }, aspect(photo));
    const win = coverWindow(aspect(photo), L.photo.h / L.photo.w);
    const samples = samplePhoto(photo, evenMap(L.photo.cols, win.x0, win.x1), evenMap(L.photo.rows, win.y0, win.y1));
    const textMask = L.band ? renderTextMask(name, L.band.cols, L.band.rows) : null;
    const tag = buildNameTagMesh(L, toRelief(samples).data, textMask, p.minThicknessMm, p.maxThicknessMm);
    const mesh = addNameTagFoot(tag, L, p.baseExtendMm, p.baseHeightMm, p.baseTabWidthMm, p.maxThicknessMm);
    const footDepth = mesh === tag ? undefined : p.baseExtendMm;
    return {
        mesh,
        updateRelief: ()=>{
            const { minThicknessMm, maxThicknessMm } = store.get();
            updateNameTagZ(mesh.positions, L, toRelief(samples).data, textMask, minThicknessMm, maxThicknessMm, footDepth);
        },
        lamp: null,
        pixelsPerMm: L.pixelsPerMm,
        facePixelsPerMm: null
    };
}
function buildCurved(photo) {
    const p = store.get();
    const L = lampLayout(p, aspect(photo), photo.faces ?? []);
    const samples = samplePhoto(photo, L.sampleCols, L.sampleRows, L.copies);
    const panel = buildCurvedMesh(toRelief(samples), p, L.colMap, L.rowMap);
    const arcRad = p.arcDeg * Math.PI / 180;
    const R = p.widthMm / arcRad;
    const mesh = addBaseMesh(panel, {
        R,
        arcRad
    }, p.baseHeightMm, p.baseExtendMm, p.baseTabWidthMm);
    return {
        mesh,
        updateRelief: ()=>updateFrontCurved(mesh.positions, toRelief(samples), store.get(), mesh.colMap),
        lamp: {
            R,
            yMid: (panel.bbox.min[1] + panel.bbox.max[1]) / 2,
            square: false
        },
        pixelsPerMm: L.pixelsPerMm,
        facePixelsPerMm: L.facePixelsPerMm
    };
}
function buildBox(onSides) {
    const p = store.get();
    const L = boxLayout(p, onSides.map((photo)=>({
            aspect: aspect(photo),
            faces: photo.faces ?? []
        })));
    const distinct = [
        ...new Set(onSides)
    ];
    const samples = distinct.map((photo)=>{
        const { sampleCols, sampleRows } = L.sides[onSides.indexOf(photo)];
        return samplePhoto(photo, sampleCols, sampleRows);
    });
    const reliefs = ()=>{
        const each = samples.map((s)=>toRelief(s).data);
        return onSides.map((photo)=>each[distinct.indexOf(photo)]);
    };
    const box = buildBoxMesh(L, reliefs(), p.minThicknessMm, p.maxThicknessMm);
    const mesh = addBoxRings(box, L, p.baseHeightMm, p.baseExtendMm);
    return {
        mesh,
        updateRelief: ()=>{
            const { minThicknessMm, maxThicknessMm } = store.get();
            updateBoxRelief(mesh.positions, L, reliefs(), minThicknessMm, maxThicknessMm);
        },
        lamp: {
            R: L.widthMm / 2,
            yMid: L.heightMm / 2,
            square: true
        },
        pixelsPerMm: L.pixelsPerMm,
        facePixelsPerMm: L.facePixelsPerMm
    };
}
function buildAndShow(refit = false) {
    window.clearTimeout(coldPathTimer);
    coldPathTimer = undefined;
    const photo = photoOn(0);
    if (!photo) return;
    switch(shape.kind){
        case 'tag':
            shown = buildNameTag(photo);
            break;
        case 'curved':
            shown = buildCurved(photo);
            break;
        case 'box':
            shown = buildBox(photos.map((_, i)=>photoOn(i)));
            break;
    }
    preview.setMesh(shown.mesh, shown.lamp, !refit && shownShape === shape.id);
    shownShape = shape.id;
    emptyMsg.style.display = 'none';
    downloadBtn.disabled = false;
    showInfo();
}
function updateRelief() {
    if (!shown || coldPathTimer !== undefined) return;
    shown.updateRelief();
    preview.notifyZUpdated();
    window.clearTimeout(infoTimer);
    infoTimer = window.setTimeout(showInfo, 150);
}
let infoTimer;
let coldPathTimer;
function scheduleColdRebuild() {
    if (!photoOn(0)) return;
    window.clearTimeout(infoTimer);
    window.clearTimeout(coldPathTimer);
    showStatus(statusPill, 'Updating…', 'working');
    coldPathTimer = window.setTimeout(()=>{
        buildAndShow();
        settleStatus();
    }, 150);
}
store.subscribe(COLD_KEYS, scheduleColdRebuild);
store.subscribe(HOT_KEYS, updateRelief);
const PRINTER_MM = 256;
let openNote = '';
function showInfo() {
    if (!shown) return;
    const { mesh, lamp, facePixelsPerMm } = shown;
    const p = store.get();
    const cylinder = shape.kind === 'curved' && p.arcDeg >= 360;
    const [w, h, d] = mesh.bbox.max.map((v, a)=>v - mesh.bbox.min[a]);
    const across = lamp ? (2 * (lamp.R + p.maxThicknessMm)).toFixed(0) : '';
    const facts = [
        cylinder ? `⌀ ${across} × ${h.toFixed(0)} mm` : lamp?.square ? `${across} × ${across} × ${h.toFixed(0)} mm` : `${w.toFixed(0)} × ${h.toFixed(0)} × ${lamp ? d.toFixed(0) : p.maxThicknessMm.toFixed(1)} mm`,
        `prints in ${formatHours(printHours(measure(mesh, lamp?.R, lamp?.square)))}`,
        `${(mesh.triangleCount * 50 / 1e6).toFixed(0)} MB`
    ];
    const detail = document.createElement('span');
    detail.className = 'detail';
    detail.textContent = ` · ${mesh.triangleCount.toLocaleString()} triangles` + (facePixelsPerMm ? ` · faces ${facePixelsPerMm.toFixed(1)} px/mm` : '');
    dimsEl.replaceChildren(facts.join(' · '), detail);
    dimsEl.title = `Print time: from a fast printer to an ordinary one, solid, in ${LAYER_MM} mm layers`;
    dimsEl.style.display = 'block';
    const notes = [];
    if (openNote) notes.push(openNote);
    if (h > PRINTER_MM) {
        notes.push(`${h.toFixed(0)} mm is taller than most printers can print. ` + (p.heightMm > 0 ? 'Lower the height.' : cylinder ? 'Set Photos around to auto, or set a height to trim the photo.' : `Reduce the width to ${Math.floor(p.widthMm * PRINTER_MM / h / 5) * 5} mm, or set a height to trim the photo.`));
    } else if (w > PRINTER_MM) {
        notes.push(`${w.toFixed(0)} mm is wider than most printers can print.`);
    }
    if (shown.pixelsPerMm < p.pixelsPerMm) {
        notes.push(`Resolution is held at ${shown.pixelsPerMm.toFixed(1)} px/mm: a larger file would choke most slicers.`);
    }
    noteEl.textContent = notes.join(' ');
}
let aiMessage = '';
let aiPhoto = null;
let aiCount = '';
function settleStatus() {
    showStatus(statusPill, aiMessage, 'working');
}
const sayFor = (photo)=>(message)=>{
        if (photo !== aiPhoto || !aiMessage) return;
        aiMessage = message + aiCount;
        settleStatus();
    };
function oncePerPhoto(work) {
    const results = new WeakMap();
    return (photo)=>{
        let result = results.get(photo);
        if (!result) {
            result = work(photo);
            result.catch(()=>results.delete(photo));
            results.set(photo, result);
        }
        return result;
    };
}
const depthOf = oncePerPhoto((photo)=>estimateDepth(photo.small, sayFor(photo)));
const facesOf = oncePerPhoto((photo)=>detectFaceRegions(photo.small, sayFor(photo)));
let aiRun = 0;
async function updateAi() {
    const run = ++aiRun;
    const needsDepth = (photo)=>useDepthAI && photo.depth === undefined;
    const needsFaces = (photo)=>shape.kind !== 'tag' && !photo.faces;
    const waiting = photosInUse().filter((photo)=>needsDepth(photo) || needsFaces(photo));
    let failed = 0;
    for (const [i, photo] of waiting.entries()){
        aiPhoto = photo;
        aiCount = waiting.length > 1 ? ` (photo ${i + 1} of ${waiting.length})` : '';
        aiMessage = `Preparing AI…${aiCount}`;
        settleStatus();
        const wantDepth = needsDepth(photo), wantFaces = needsFaces(photo);
        const [depth, found] = await Promise.allSettled([
            wantDepth ? depthOf(photo) : null,
            wantFaces ? facesOf(photo) : null
        ]);
        if (run !== aiRun) return;
        if (wantDepth) {
            photo.depth = depth.status === 'fulfilled' ? depth.value : null;
            if (depth.status === 'rejected') {
                console.error('AI depth estimation failed:', depth.reason);
                failed++;
            }
        }
        if (wantFaces) {
            photo.faces = found.status === 'fulfilled' && found.value || [];
            if (found.status === 'rejected') console.warn('Face detection failed:', found.reason);
        }
        if (wantDepth && photo.depth || wantFaces && photo.faces?.length) buildAndShow();
    }
    if (aiMessage) {
        aiMessage = '';
        settleStatus();
    }
    if (!failed) return;
    const inUse = photosInUse();
    if (inUse.some((photo)=>photo.depth)) {
        showStatus(statusPill, `AI depth failed for ${failed} of ${inUse.length} photos, so the relief there uses the photo only`, 'info', 6000);
    } else {
        useDepthAI = false;
        updateDepthAiButton();
        showStatus(statusPill, 'AI depth failed, so the relief uses the photo only', 'info', 6000);
    }
}
const target = ()=>shape.kind === 'box' ? side : 0;
function takePhoto(file, image, area) {
    const used = area ?? {
        x: 0,
        y: 0,
        w: image.width,
        h: image.height
    };
    const small = smallCopy(image, INPUT_PX, used);
    return {
        file,
        area,
        grey: greyArea(image, used),
        small,
        thumbnail: smallCopy(small, 240).toDataURL('image/jpeg')
    };
}
async function usePhotos(added, from, note = '') {
    added.forEach((photo, i)=>{
        photos[(from + i) % photos.length] = photo;
    });
    openNote = note;
    updateSides();
    aiRun++;
    aiMessage = '';
    showStatus(statusPill, 'Building…', 'busy');
    await new Promise((r)=>setTimeout(r, 20));
    buildAndShow(shape.kind !== 'box');
    settleStatus();
    updateAi();
}
let openRun = 0;
async function openPhoto(file, earlier) {
    const run = ++openRun, to = target();
    showStatus(statusPill, 'Opening photo…', 'busy');
    let image;
    try {
        image = await decodePhoto(file);
    } catch (err) {
        console.error(err);
        const message = earlier ? "The photo can't be read any more. Please open it again." : err.message;
        if (run === openRun) showStatus(statusPill, message, 'error', 4000);
        return;
    }
    if (run === openRun) {
        settleStatus();
        const now = earlier && (earlier.area ?? {
            x: 0,
            y: 0,
            w: image.width,
            h: image.height
        });
        const area = await chooseCrop(image, now ?? null, shape.kind === 'box' ? `Crop photo (${SIDES[to]} side)` : undefined);
        const same = now && area && area.x === now.x && area.y === now.y && area.w === now.w && area.h === now.h;
        if (area && !same) await usePhotos([
            takePhoto(file, image, area)
        ], to);
    }
    releaseCanvas(image);
}
async function openSeveral(files) {
    const run = ++openRun, from = target();
    const added = [];
    let unreadable = 0;
    for (const file of files){
        if (added.length === photos.length) break;
        showStatus(statusPill, `Opening photo ${added.length + 1} of ${Math.min(files.length, photos.length)}…`, 'busy');
        try {
            const image = await decodePhoto(file, MAX_USED_PIXELS);
            added.push(takePhoto(file, image, null));
            releaseCanvas(image);
        } catch (err) {
            console.error(err);
            unreadable++;
        }
        if (run !== openRun) return;
    }
    if (added.length === 0) {
        showStatus(statusPill, "These files can't be opened as photos.", 'error', 4000);
        return;
    }
    const left = files.length - added.length - unreadable;
    const notes = [];
    if (unreadable) notes.push(`${unreadable} of the ${files.length} files can't be opened as a photo.`);
    if (left) notes.push(`The lamp has four sides, so ${left} ${left > 1 ? 'photos were' : 'photo was'} left out.`);
    await usePhotos(added, from, notes.join(' '));
}
function openFiles(files) {
    const list = [
        ...files
    ];
    if (!list.length) return;
    cancelCrop();
    if (list.length > 1 && shape.kind === 'box') openSeveral(list);
    else openPhoto(list[0]);
}
for (const input of [
    fileInput,
    selfieInput
]){
    input.addEventListener('change', ()=>{
        const files = [
            ...input.files ?? []
        ];
        input.value = '';
        openFiles(files);
    });
}
cropBtn.addEventListener('click', ()=>{
    const photo = photoOn(target());
    if (photo) openPhoto(photo.file, photo);
});
const dialogOpen = ()=>document.querySelector('dialog[open]') !== null;
const draggingFile = (e)=>e.dataTransfer?.types.includes('Files') ?? false;
window.addEventListener('dragover', (e)=>{
    if (!draggingFile(e)) return;
    e.preventDefault();
    previewHost.classList.toggle('dropping', !dialogOpen());
});
window.addEventListener('dragleave', (e)=>{
    if (!e.relatedTarget) previewHost.classList.remove('dropping');
});
window.addEventListener('drop', (e)=>{
    previewHost.classList.remove('dropping');
    if (!draggingFile(e)) return;
    e.preventDefault();
    if (dialogOpen()) return;
    const thumbnail = e.target instanceof Element && e.target.closest('[data-side]');
    if (thumbnail) selectSide(Number(thumbnail.dataset.side));
    openFiles(e.dataTransfer.files);
});
window.addEventListener('paste', (e)=>{
    const files = e.clipboardData?.files;
    if (!files?.length || dialogOpen() || e.clipboardData.types.includes('text/plain')) return;
    e.preventDefault();
    openFiles(files);
});
downloadBtn.addEventListener('click', ()=>{
    if (coldPathTimer !== undefined) {
        buildAndShow();
        settleStatus();
    }
    if (!shown) return;
    const buf = meshToBinaryStl(shown.mesh, 'lithophane-app v0.1', shape.standsOn);
    const problem = validateBinaryStlBuffer(buf);
    if (problem) {
        showStatus(statusPill, `STL invalid: ${problem}`, 'error', 4000);
        return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([
        buf
    ], {
        type: 'application/octet-stream'
    }));
    const tagName = store.get().tagName.trim().replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_');
    const photoName = photoOn(0).file.name.replace(/\.[^.]+$/, '') || 'photo';
    a.download = `${shape.kind === 'tag' && tagName || photoName}_${shape.id}.stl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(()=>URL.revokeObjectURL(a.href), 60_000);
    showStatus(statusPill, `${a.download} is ready (${(buf.byteLength / 1e6).toFixed(1)} MB)`, 'info', 3000);
});
preview.onPresetChange = (p)=>{
    presetButtons.forEach((b)=>b.setAttribute('aria-pressed', String(b.dataset.preset === p)));
};
presetButtons.forEach((btn)=>{
    btn.addEventListener('click', ()=>preview.applyPreset(btn.dataset.preset));
});
resetBtn.addEventListener('click', ()=>preview.resetView());
function setRenderMode(mode) {
    preview.setMode(mode);
    backlitControls.classList.toggle('visible', mode === 'backlit');
    modeButtons.forEach((b)=>b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
}
modeButtons.forEach((btn)=>{
    btn.addEventListener('click', ()=>setRenderMode(btn.dataset.mode));
});
blContrast.addEventListener('input', ()=>{
    blContrastVal.textContent = Number(blContrast.value).toFixed(1);
    preview.setBacklitContrast(Number(blContrast.value));
});
blBrightness.addEventListener('input', ()=>{
    blBrightnessVal.textContent = Number(blBrightness.value).toFixed(2);
    preview.setBacklitBrightness(Number(blBrightness.value));
});
window.addEventListener('keydown', (e)=>{
    if (e.ctrlKey || e.metaKey || e.altKey || dialogOpen()) return;
    const el = e.target;
    if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement && el.type === 'text') return;
    switch(e.key.toLowerCase()){
        case 'f':
            preview.applyPreset('front');
            break;
        case 'b':
            preview.applyPreset('back');
            break;
        case 't':
            preview.applyPreset('top');
            break;
        case 'r':
            preview.resetView();
            break;
        case 'l':
            setRenderMode('lit');
            break;
        case 'k':
            setRenderMode('backlit');
            break;
        case 'w':
            setRenderMode('wireframe');
            break;
    }
});
function mountDepthAiButton(host) {
    const group = host.querySelector('#ctl-depthMix').closest('.control-group');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'depth-ai-btn';
    btn.title = 'Use Depth Anything to estimate real geometry instead of photo brightness';
    btn.addEventListener('click', ()=>{
        useDepthAI = !useDepthAI;
        updateDepthAiButton();
        for (const photo of photos)if (photo?.depth === null) photo.depth = undefined;
        if (photosInUse().some((photo)=>photo.depth)) buildAndShow();
        updateAi();
    });
    group.querySelector('h3').after(btn);
    const note = document.createElement('p');
    note.className = 'depth-ai-note';
    note.textContent = 'Near parts are thicker, so the subject stands out. Swap near and far to make it glow instead. For more photo detail, lower Depth mix.';
    group.append(note);
    updateDepthAiButton();
}
function updateDepthAiButton() {
    const btn = document.getElementById('depth-ai-btn');
    btn.textContent = useDepthAI ? 'Disable AI Depth' : 'Enable AI Depth';
    btn.classList.toggle('active', useDepthAI);
    for (const id of [
        'ctl-depthMix',
        'ctl-nearThin'
    ]){
        document.getElementById(id).disabled = !useDepthAI;
    }
}
