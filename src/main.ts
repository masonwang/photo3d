/**
 * Wire-up: open photo -> crop -> sample onto a print grid -> mesh -> preview.
 * The AI models' share is added when it arrives, and parameter changes go
 * through the hot/cold paths.
 */

import { ParamStore, HOT_KEYS, COLD_KEYS, defaultParams } from './store';
import {
  MAX_USED_PIXELS,
  applyImageParams,
  autoTone,
  coverWindow,
  decodePhoto,
  evenMap,
  greyArea,
  releaseCanvas,
  reliefBrightness,
  renderTextMask,
  repeatColumns,
  resample,
  smallCopy,
  type Luminance,
} from './image-processor';
import { buildCurvedMesh, addBaseMesh, updateFrontCurved, type Mesh } from './mesh-generator';
import { nameTagLayout, buildNameTagMesh, updateNameTagZ, addNameTagFoot } from './nametag';
import { lampLayout } from './lamp';
import { SIDES, boxLayout, buildBoxMesh, updateBoxRelief, addBoxRings } from './box';
import { meshToBinaryStl, validateBinaryStlBuffer } from './stl-writer';
import { LAYER_MM, formatHours, measure, printHours } from './print-time';
import { Preview } from './preview';
import type { LampLight, RenderMode, ViewPreset } from './preview';
import { mountControls, mountSides, showStatus, SHAPES } from './ui';
import { cancelCrop, chooseCrop, type CropRect } from './crop';
import { estimateDepth, INPUT_PX } from './depth-estimator';
import { detectFaceRegions, type FaceRegion } from './face-detector';

const controlsHost = document.getElementById('controls') as HTMLElement;
const previewHost = document.getElementById('preview-canvas') as HTMLElement;
const emptyMsg = document.getElementById('preview-empty') as HTMLElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const selfieInput = document.getElementById('selfie-input') as HTMLInputElement;
const cropBtn = document.getElementById('crop-btn') as HTMLButtonElement;
const downloadBtn = document.getElementById('download-btn') as HTMLButtonElement;
const statusPill = document.getElementById('status-pill') as HTMLElement;
const dimsEl = document.getElementById('preview-dims') as HTMLElement;
const noteEl = document.getElementById('print-note') as HTMLElement;
const presetButtons = document.querySelectorAll<HTMLButtonElement>('#view-presets button');
const modeButtons = document.querySelectorAll<HTMLButtonElement>('#render-modes button');
const resetBtn = document.getElementById('reset-view') as HTMLButtonElement;
const backlitControls = document.getElementById('backlit-controls') as HTMLElement;
const blContrast = document.getElementById('bl-contrast') as HTMLInputElement;
const blBrightness = document.getElementById('bl-brightness') as HTMLInputElement;
const blContrastVal = document.getElementById('bl-contrast-val') as HTMLElement;
const blBrightnessVal = document.getElementById('bl-brightness-val') as HTMLElement;

// Start on the first shape's defaults (Name tag), not the generic store defaults.
const store = new ParamStore({ ...defaultParams, ...SHAPES[0].defaults });
let shape = SHAPES[0];

// ============================================================ The photos

/** A photo, or the area of it that is in use, with what the AI found there. */
type Photo = {
  // Decoded again for "Redo crop": keeping it that way would take 50 MB, four
  // times over for a box lamp, and iPhones close a tab that takes too much.
  file: File;
  area: CropRect | null;    // in use, in pixels of the decoded photo; null = all of it
  grey: Luminance;          // what the relief is made from
  small: HTMLCanvasElement; // in colour, for the AI models
  thumbnail: string;        // URL
  // Undefined until the AI has looked.
  depth?: Luminance | null; // null = that failed
  faces?: FaceRegion[];
};

/** One per side of the box lamp, in the order of SIDES. The other shapes use the first. */
const photos: Array<Photo | null> = SIDES.map(() => null);
let side = 0; // the one selected

/** What a side shows. Without a photo of its own that is the front's. */
const photoOn = (i: number): Photo | null => photos[i] ?? photos.find(photo => photo) ?? null;

/** The photos on the current shape, each of them once. */
function photosInUse(): Photo[] {
  const all = shape.kind === 'box' ? photos.map((_, i) => photoOn(i)) : [photoOn(0)];
  return [...new Set(all)].filter(photo => photo !== null);
}

let useDepthAI = true;

const { commonHost, photosHost } = mountControls(controlsHost, store, (chosen) => {
  shape = chosen;
  openNote = '';
  fileInput.multiple = shape.kind === 'box';
  scheduleColdRebuild();
  updateAi(); // a name tag needs no faces, a box lamp has more photos
});
mountDepthAiButton(commonHost);
const showSides = mountSides(photosHost, SIDES, (i) => {
  selectSide(i);
  if (!photos[i]) fileInput.click();
}, () => {
  photos[side] = null;
  updateSides();
  buildAndShow();
  updateAi();
});
updateSides();
const preview = new Preview(previewHost);

/** Bring the thumbnails in line with the photos. */
function updateSides(): void {
  showSides(photos.map((own, i) => ({ picture: photoOn(i)?.thumbnail, own: own !== null })), side);
  cropBtn.disabled = !photoOn(0);
}

/** Make a side of the box lamp the one that photos are opened for, and turn the lamp to it. */
function selectSide(i: number): void {
  side = i;
  updateSides();
  preview.applyPreset(SIDES[i]);
}

// ============================================================ Building models

/** The photo, and its depth if in use, sampled on a print grid. */
type Samples = {
  cols: number; rows: number; grey: Float32Array; depth: Float32Array | null;
  toned?: Float32Array; // `grey` after autoTone(), kept because no slider changes it
};

/** What is on screen. */
type Model = {
  mesh: Mesh;
  updateRelief: () => void;       // redoes the relief of `mesh` in place, after a tone change
  lamp: LampLight | null;         // for shapes with a light inside or behind them
  pixelsPerMm: number;            // may be below the setting, see capResolution
  facePixelsPerMm: number | null;
};

let shown: Model | null = null;
let shownShape = '';

/** Height / width. */
const aspect = ({ grey }: Photo) => grey.height / grey.width;

function samplePhoto({ grey, depth }: Photo, colMap: Float32Array, rowMap: Float32Array, copies = 1): Samples {
  const sample = ({ data, width, height }: Luminance) =>
    repeatColumns(resample(data, width, height, colMap, rowMap), colMap.length, copies);
  return {
    cols: colMap.length * copies,
    rows: rowMap.length,
    grey: sample(grey),
    depth: useDepthAI && depth ? sample(depth) : null,
  };
}

/** Mix photo and depth, then apply the Image settings: 1 = thin, 0 = thick. */
function toRelief(s: Samples): Luminance {
  const p = store.get();
  const grey = p.autoTone ? (s.toned ??= autoTone(s.grey)) : s.grey;
  return applyImageParams(reliefBrightness(grey, s.depth, p), s.cols, s.rows, p);
}

function buildNameTag(photo: Photo): Model {
  const p = store.get();
  const name = p.tagName.trim();
  const L = nameTagLayout({ ...p, hasText: name.length > 0 }, aspect(photo));
  // Very long or tall photos are trimmed to the tag, not squashed into it.
  const win = coverWindow(aspect(photo), L.photo.h / L.photo.w);
  const samples = samplePhoto(
    photo, evenMap(L.photo.cols, win.x0, win.x1), evenMap(L.photo.rows, win.y0, win.y1),
  );
  const textMask = L.band ? renderTextMask(name, L.band.cols, L.band.rows) : null;
  const tag = buildNameTagMesh(L, toRelief(samples).data, textMask, p.minThicknessMm, p.maxThicknessMm);
  // Printed upright on its hole end; the bars stop it tipping and peel off after.
  const mesh = addNameTagFoot(tag, L, p.baseExtendMm, p.baseHeightMm, p.baseTabWidthMm, p.maxThicknessMm);
  const footDepth = mesh === tag ? undefined : p.baseExtendMm;
  return {
    mesh,
    updateRelief: () => {
      const { minThicknessMm, maxThicknessMm } = store.get();
      updateNameTagZ(mesh.positions, L, toRelief(samples).data, textMask, minThicknessMm, maxThicknessMm, footDepth);
    },
    lamp: null,
    pixelsPerMm: L.pixelsPerMm,
    facePixelsPerMm: null,
  };
}

function buildCurved(photo: Photo): Model {
  const p = store.get();
  const L = lampLayout(p, aspect(photo), photo.faces ?? []);
  const samples = samplePhoto(photo, L.sampleCols, L.sampleRows, L.copies);
  const panel = buildCurvedMesh(toRelief(samples), p, L.colMap, L.rowMap);
  const arcRad = p.arcDeg * Math.PI / 180;
  const R = p.widthMm / arcRad;
  const mesh = addBaseMesh(panel, { R, arcRad }, p.baseHeightMm, p.baseExtendMm, p.baseTabWidthMm);
  return {
    mesh,
    updateRelief: () => updateFrontCurved(mesh.positions, toRelief(samples), store.get(), mesh.colMap),
    lamp: { R, yMid: (panel.bbox.min[1] + panel.bbox.max[1]) / 2, square: false },
    pixelsPerMm: L.pixelsPerMm,
    facePixelsPerMm: L.facePixelsPerMm,
  };
}

function buildBox(onSides: Photo[]): Model {
  const p = store.get();
  const L = boxLayout(p, onSides.map(photo => ({ aspect: aspect(photo), faces: photo.faces ?? [] })));
  // The same photo is laid out the same way on every side, so once will do.
  const distinct = [...new Set(onSides)];
  const samples = distinct.map((photo) => {
    const { sampleCols, sampleRows } = L.sides[onSides.indexOf(photo)];
    return samplePhoto(photo, sampleCols, sampleRows);
  });
  const reliefs = () => {
    const each = samples.map(s => toRelief(s).data);
    return onSides.map(photo => each[distinct.indexOf(photo)]);
  };
  const box = buildBoxMesh(L, reliefs(), p.minThicknessMm, p.maxThicknessMm);
  const mesh = addBoxRings(box, L, p.baseHeightMm, p.baseExtendMm);
  return {
    mesh,
    updateRelief: () => {
      const { minThicknessMm, maxThicknessMm } = store.get();
      updateBoxRelief(mesh.positions, L, reliefs(), minThicknessMm, maxThicknessMm);
    },
    lamp: { R: L.widthMm / 2, yMid: L.heightMm / 2, square: true },
    pixelsPerMm: L.pixelsPerMm,
    facePixelsPerMm: L.facePixelsPerMm,
  };
}

/** Build the model from scratch (cold path). The view stays put unless `refit`. */
function buildAndShow(refit = false): void {
  window.clearTimeout(coldPathTimer);
  coldPathTimer = undefined;
  const photo = photoOn(0);
  if (!photo) return;
  switch (shape.kind) {
    case 'tag': shown = buildNameTag(photo); break;
    case 'curved': shown = buildCurved(photo); break;
    case 'box': shown = buildBox(photos.map((_, i) => photoOn(i)!)); break;
  }
  preview.setMesh(shown.mesh, shown.lamp, !refit && shownShape === shape.id);
  shownShape = shape.id;
  emptyMsg.style.display = 'none';
  downloadBtn.disabled = false;
  showInfo();
}

/** Rewrite the relief of the model on screen (hot path). */
function updateRelief(): void {
  // A rebuild that is about to run covers this change too.
  if (!shown || coldPathTimer !== undefined) return;
  shown.updateRelief();
  preview.notifyZUpdated();
  // Measuring a lamp takes a moment: once the slider rests, not at every step.
  window.clearTimeout(infoTimer);
  infoTimer = window.setTimeout(showInfo, 150);
}

let infoTimer: number | undefined;
let coldPathTimer: number | undefined;

function scheduleColdRebuild(): void {
  if (!photoOn(0)) return;
  window.clearTimeout(infoTimer); // of a model that is about to go
  window.clearTimeout(coldPathTimer);
  showStatus(statusPill, 'Updating…', 'working');
  coldPathTimer = window.setTimeout(() => {
    buildAndShow();
    settleStatus();
  }, 150);
}

// Cold first: when one change has keys of both kinds (Reset, shape switch), the
// relief must not be redone on a mesh that no longer fits the parameters.
store.subscribe(COLD_KEYS, scheduleColdRebuild);
store.subscribe(HOT_KEYS, updateRelief);

// ============================================================ Size and warnings

// Most printers stop at 220-256 mm in every direction.
const PRINTER_MM = 256;

let openNote = ''; // about the photos opened last

function showInfo(): void {
  if (!shown) return;
  const { mesh, lamp, facePixelsPerMm } = shown;
  const p = store.get();
  const cylinder = shape.kind === 'curved' && p.arcDeg >= 360;
  const [w, h, d] = mesh.bbox.max.map((v, a) => v - mesh.bbox.min[a]);
  const across = lamp ? (2 * (lamp.R + p.maxThicknessMm)).toFixed(0) : ''; // of a lamp, outside
  const facts = [
    cylinder ? `⌀ ${across} × ${h.toFixed(0)} mm`
      : lamp?.square ? `${across} × ${across} × ${h.toFixed(0)} mm`
        : `${w.toFixed(0)} × ${h.toFixed(0)} × ${lamp ? d.toFixed(0) : p.maxThicknessMm.toFixed(1)} mm`,
    `prints in ${formatHours(printHours(measure(mesh, lamp?.R, lamp?.square)))}`,
    `${(mesh.triangleCount * 50 / 1e6).toFixed(0)} MB`,
  ];
  const detail = document.createElement('span'); // left out on phones
  detail.className = 'detail';
  detail.textContent = ` · ${mesh.triangleCount.toLocaleString()} triangles`
    + (facePixelsPerMm ? ` · faces ${facePixelsPerMm.toFixed(1)} px/mm` : '');
  dimsEl.replaceChildren(facts.join(' · '), detail);
  dimsEl.title = `Print time: from a fast printer to an ordinary one, solid, in ${LAYER_MM} mm layers`;
  dimsEl.style.display = 'block';

  const notes: string[] = [];
  if (openNote) notes.push(openNote);
  if (h > PRINTER_MM) {
    notes.push(`${h.toFixed(0)} mm is taller than most printers can print. ` + (
      p.heightMm > 0 ? 'Lower the height.'
        : cylinder ? 'Set Photos around to auto, or set a height to trim the photo.'
          : `Reduce the width to ${Math.floor(p.widthMm * PRINTER_MM / h / 5) * 5} mm, or set a height to trim the photo.`));
  } else if (w > PRINTER_MM) {
    notes.push(`${w.toFixed(0)} mm is wider than most printers can print.`);
  }
  if (shown.pixelsPerMm < p.pixelsPerMm) {
    notes.push(`Resolution is held at ${shown.pixelsPerMm.toFixed(1)} px/mm: a larger file would choke most slicers.`);
  }
  noteEl.textContent = notes.join(' ');
}

// ============================================================ AI models

let aiMessage = ''; // progress of a result we are waiting for; '' = not waiting
let aiPhoto: Photo | null = null; // the photo it is about
let aiCount = ''; // " (photo 2 of 4)", if there are several

/** When other work is done: back to the AI progress, or nothing. */
function settleStatus(): void {
  showStatus(statusPill, aiMessage, 'working');
}

/** Show a model's progress on `photo`, unless nobody is waiting for it any more. */
const sayFor = (photo: Photo) => (message: string): void => {
  if (photo !== aiPhoto || !aiMessage) return;
  aiMessage = message + aiCount;
  settleStatus();
};

/** `work`, done once per photo and remembered; failures can be retried. */
function oncePerPhoto<T>(work: (photo: Photo) => Promise<T>): (photo: Photo) => Promise<T> {
  const results = new WeakMap<Photo, Promise<T>>();
  return (photo) => {
    let result = results.get(photo);
    if (!result) {
      result = work(photo);
      result.catch(() => results.delete(photo));
      results.set(photo, result);
    }
    return result;
  };
}

const depthOf = oncePerPhoto(photo => estimateDepth(photo.small, sayFor(photo)));
const facesOf = oncePerPhoto(photo => detectFaceRegions(photo.small, sayFor(photo)));

let aiRun = 0;

/**
 * Get whatever the current photos, shape and settings need from the AI models,
 * and rebuild after each photo. Called whenever that may have changed; the
 * latest call wins. The model stays usable meanwhile, made from the photos alone.
 */
async function updateAi(): Promise<void> {
  const run = ++aiRun;
  const needsDepth = (photo: Photo) => useDepthAI && photo.depth === undefined;
  const needsFaces = (photo: Photo) => shape.kind !== 'tag' && !photo.faces;
  const waiting = photosInUse().filter(photo => needsDepth(photo) || needsFaces(photo));
  let failed = 0;
  for (const [i, photo] of waiting.entries()) {
    aiPhoto = photo;
    aiCount = waiting.length > 1 ? ` (photo ${i + 1} of ${waiting.length})` : '';
    aiMessage = `Preparing AI…${aiCount}`;
    settleStatus();
    const wantDepth = needsDepth(photo), wantFaces = needsFaces(photo);
    const [depth, found] = await Promise.allSettled([
      wantDepth ? depthOf(photo) : null,
      wantFaces ? facesOf(photo) : null,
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
      photo.faces = (found.status === 'fulfilled' && found.value) || []; // none = an even grid
      if (found.status === 'rejected') console.warn('Face detection failed:', found.reason);
    }
    if ((wantDepth && photo.depth) || (wantFaces && photo.faces?.length)) buildAndShow();
  }
  if (aiMessage) { aiMessage = ''; settleStatus(); }

  if (!failed) return;
  const inUse = photosInUse();
  if (inUse.some(photo => photo.depth)) {
    showStatus(statusPill, `AI depth failed for ${failed} of ${inUse.length} photos, so the relief there uses the photo only`, 'info', 6000);
  } else {
    useDepthAI = false;
    updateDepthAiButton();
    showStatus(statusPill, 'AI depth failed, so the relief uses the photo only', 'info', 6000);
  }
}

// ============================================================ Opening photos

/** The side that photos are opened for. Only the box lamp has more than one. */
const target = () => (shape.kind === 'box' ? side : 0);

/** Take what is needed of a decoded photo. */
function takePhoto(file: File, image: HTMLCanvasElement, area: CropRect | null): Photo {
  const used = area ?? { x: 0, y: 0, w: image.width, h: image.height };
  const small = smallCopy(image, INPUT_PX, used);
  return { file, area, grey: greyArea(image, used), small, thumbnail: smallCopy(small, 240).toDataURL('image/jpeg') };
}

/** Put photos on a side and those after it: as they are at once, the AI's share later. */
async function usePhotos(added: Photo[], from: number, note = ''): Promise<void> {
  added.forEach((photo, i) => { photos[(from + i) % photos.length] = photo; });
  openNote = note;
  updateSides();
  aiRun++; // what the AI is at now was asked for before these photos; updateAi() starts over
  aiMessage = '';
  showStatus(statusPill, 'Building…', 'busy');
  await new Promise(r => setTimeout(r, 20)); // let that appear first
  buildAndShow(shape.kind !== 'box'); // a box stays turned to the side it shows
  settleStatus();
  updateAi();
}

let openRun = 0;

/**
 * Open a photo and let the user crop it. For "Redo crop", `earlier` is the photo
 * as it is in use now. Cancelling keeps what was open.
 */
async function openPhoto(file: File, earlier?: Photo): Promise<void> {
  const run = ++openRun, to = target();
  showStatus(statusPill, 'Opening photo…', 'busy');
  let image: HTMLCanvasElement;
  try {
    image = await decodePhoto(file);
  } catch (err) {
    console.error(err);
    const message = earlier ? "The photo can't be read any more. Please open it again." : (err as Error).message;
    if (run === openRun) showStatus(statusPill, message, 'error', 4000);
    return;
  }
  if (run === openRun) { // no other photo was opened meanwhile
    settleStatus();
    const now = earlier && (earlier.area ?? { x: 0, y: 0, w: image.width, h: image.height });
    const area = await chooseCrop(image, now ?? null, shape.kind === 'box' ? `Crop photo (${SIDES[to]} side)` : undefined);
    const same = now && area && area.x === now.x && area.y === now.y && area.w === now.w && area.h === now.h;
    if (area && !same) await usePhotos([takePhoto(file, image, area)], to);
  }
  releaseCanvas(image);
}

/**
 * Open a photo for each side of the box lamp, from the selected one on. They are
 * not cropped first: each is trimmed around its faces, and "Redo crop" is there.
 */
async function openSeveral(files: File[]): Promise<void> {
  const run = ++openRun, from = target();
  const added: Photo[] = [];
  let unreadable = 0;
  for (const file of files) {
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
    if (run !== openRun) return; // another photo was opened meanwhile
  }
  if (added.length === 0) {
    showStatus(statusPill, "These files can't be opened as photos.", 'error', 4000);
    return;
  }
  const left = files.length - added.length - unreadable;
  const notes: string[] = [];
  if (unreadable) notes.push(`${unreadable} of the ${files.length} files can't be opened as a photo.`);
  if (left) notes.push(`The lamp has four sides, so ${left} ${left > 1 ? 'photos were' : 'photo was'} left out.`);
  await usePhotos(added, from, notes.join(' '));
}

function openFiles(files: Iterable<File>): void {
  const list = [...files];
  if (!list.length) return;
  cancelCrop(); // the photo opened before may have got that far behind the file picker
  if (list.length > 1 && shape.kind === 'box') openSeveral(list);
  else openPhoto(list[0]);
}

for (const input of [fileInput, selfieInput]) {
  input.addEventListener('change', () => {
    const files = [...input.files ?? []];
    input.value = ''; // so choosing the same file again counts as a change
    openFiles(files);
  });
}
cropBtn.addEventListener('click', () => {
  const photo = photoOn(target());
  if (photo) openPhoto(photo.file, photo);
});

const dialogOpen = () => document.querySelector('dialog[open]') !== null;

// Drop a photo anywhere on the page. Dragged text is left to the browser.
const draggingFile = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
window.addEventListener('dragover', (e) => {
  if (!draggingFile(e)) return;
  e.preventDefault(); // or the browser would leave the page to show the file
  previewHost.classList.toggle('dropping', !dialogOpen());
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) previewHost.classList.remove('dropping'); // left the window
});
window.addEventListener('drop', (e) => {
  previewHost.classList.remove('dropping');
  if (!draggingFile(e)) return;
  e.preventDefault();
  if (dialogOpen()) return;
  // Dropped on a thumbnail, it goes on that side of the box lamp.
  const thumbnail = e.target instanceof Element && e.target.closest<HTMLElement>('[data-side]');
  if (thumbnail) selectSide(Number(thumbnail.dataset.side));
  openFiles(e.dataTransfer!.files);
});

window.addEventListener('paste', (e) => {
  const files = e.clipboardData?.files;
  // Text copied from an office app can carry a picture of itself along.
  if (!files?.length || dialogOpen() || e.clipboardData!.types.includes('text/plain')) return;
  e.preventDefault();
  openFiles(files);
});

// ============================================================ Download

downloadBtn.addEventListener('click', () => {
  if (coldPathTimer !== undefined) { buildAndShow(); settleStatus(); } // a change made just now
  if (!shown) return;
  const buf = meshToBinaryStl(shown.mesh, 'lithophane-app v0.1', shape.standsOn);
  const problem = validateBinaryStlBuffer(buf);
  if (problem) {
    showStatus(statusPill, `STL invalid: ${problem}`, 'error', 4000);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
  const tagName = store.get().tagName.trim().replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_');
  const photoName = photoOn(0)!.file.name.replace(/\.[^.]+$/, '') || 'photo';
  a.download = `${(shape.kind === 'tag' && tagName) || photoName}_${shape.id}.stl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Safari starts the download a moment later and needs the URL until then.
  window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  // Not "saved": Safari on iPhones asks first.
  showStatus(statusPill, `${a.download} is ready (${(buf.byteLength / 1e6).toFixed(1)} MB)`, 'info', 3000);
});

// ============================================================ Preview toolbar

preview.onPresetChange = (p) => {
  presetButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.preset === p)));
};
presetButtons.forEach(btn => {
  btn.addEventListener('click', () => preview.applyPreset(btn.dataset.preset as ViewPreset));
});
resetBtn.addEventListener('click', () => preview.resetView());

function setRenderMode(mode: RenderMode) {
  preview.setMode(mode);
  backlitControls.classList.toggle('visible', mode === 'backlit');
  modeButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
}
modeButtons.forEach(btn => {
  btn.addEventListener('click', () => setRenderMode(btn.dataset.mode as RenderMode));
});

blContrast.addEventListener('input', () => {
  blContrastVal.textContent = Number(blContrast.value).toFixed(1);
  preview.setBacklitContrast(Number(blContrast.value));
});
blBrightness.addEventListener('input', () => {
  blBrightnessVal.textContent = Number(blBrightness.value).toFixed(2);
  preview.setBacklitBrightness(Number(blBrightness.value));
});

// Quick-keys
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || dialogOpen()) return; // e.g. Cmd+R
  const el = e.target;
  if (el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === 'text')) return;
  switch (e.key.toLowerCase()) {
    case 'f': preview.applyPreset('front'); break;
    case 'b': preview.applyPreset('back'); break;
    case 't': preview.applyPreset('top'); break;
    case 'r': preview.resetView(); break;
    case 'l': setRenderMode('lit'); break;
    case 'k': setRenderMode('backlit'); break;
    case 'w': setRenderMode('wireframe'); break;
  }
});

// ============================================================ AI Depth controls

/** Add the on/off button and a hint to the AI Depth sliders in the Customize panel. */
function mountDepthAiButton(host: HTMLElement): void {
  const group = host.querySelector('#ctl-depthMix')!.closest('.control-group')!;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'depth-ai-btn';
  btn.title = 'Use Depth Anything to estimate real geometry instead of photo brightness';
  btn.addEventListener('click', () => {
    useDepthAI = !useDepthAI;
    updateDepthAiButton();
    for (const photo of photos) if (photo?.depth === null) photo.depth = undefined; // try again
    if (photosInUse().some(photo => photo.depth)) buildAndShow(); // add it or drop it right away
    updateAi();
  });
  group.querySelector('h3')!.after(btn);

  const note = document.createElement('p');
  note.className = 'depth-ai-note';
  note.textContent = 'Near parts are thicker, so the subject stands out. Swap near and far to make it glow instead. For more photo detail, lower Depth mix.';
  group.append(note);
  updateDepthAiButton();
}

function updateDepthAiButton(): void {
  const btn = document.getElementById('depth-ai-btn') as HTMLButtonElement;
  btn.textContent = useDepthAI ? 'Disable AI Depth' : 'Enable AI Depth';
  btn.classList.toggle('active', useDepthAI);
  for (const id of ['ctl-depthMix', 'ctl-nearThin']) {
    (document.getElementById(id) as HTMLInputElement).disabled = !useDepthAI;
  }
}
