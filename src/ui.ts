/**
 * UI controls: shape dropdown + shape-specific params always visible,
 * common lithophane params hidden behind a "Customize" toggle.
 */

import { ParamStore } from './store';
import type { Params } from './store';

type RangeSpec = {
  kind: 'range';
  key: keyof Params;
  label: string;
  shapes?: string[]; // only show for these shape ids (default: all)
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  toDisplay?: (storeVal: number) => number;
  toStore?: (displayVal: number) => number;
};

type ToggleSpec = {
  kind: 'toggle';
  key: keyof Params;
  label: string;
};

type TextSpec = {
  kind: 'text';
  key: keyof Params;
  label: string;
  placeholder?: string;
  maxLength?: number;
};

type ControlSpec = RangeSpec | ToggleSpec | TextSpec;

// `shapes`: only show this group for these shape ids (default: all shapes).
type ControlGroup = { title: string; controls: ControlSpec[]; shapes?: string[] };

export type Shape = {
  id: string;
  name: string;
  shapeGroups: ControlGroup[];  // shape-specific params shown by default
  defaults: Partial<Params>;    // full set of defaults for this shape
  examples?: Array<{ src: string; alt: string }>; // photos of real prints (demo/)
};

export const SHAPES: Shape[] = [
  {
    id: 'nametag',
    name: 'Name tag',
    shapeGroups: [
      {
        title: 'Name tag',
        controls: [
          { kind: 'text', key: 'tagName', label: 'Name', placeholder: 'Your name', maxLength: 24 },
          { kind: 'range', key: 'widthMm', label: 'Width', min: 25, max: 80, step: 1, format: v => `${v.toFixed(0)} mm` },
          { kind: 'range', key: 'textMm', label: 'Text size', min: 4, max: 14, step: 0.5, format: v => `${v.toFixed(1)} mm` },
          { kind: 'range', key: 'holeMm', label: 'Hole', min: 0, max: 8, step: 0.5, format: v => v === 0 ? 'none' : `${v.toFixed(1)} mm` },
        ],
      },
    ],
    // tagName is deliberately not a default, so switching shapes keeps the name.
    defaults: {
      widthMm: 40,
      heightMm: 0,
      minThicknessMm: 0.6,
      maxThicknessMm: 2.6,
      pixelsPerMm: 5,
      borderMm: 2,
      holeMm: 4,
      textMm: 7,
      // Peel-off foot bars: 1.2 mm wide, 1 mm tall (capped at the frame),
      // sticking out 5 mm front and back.
      baseExtendMm: 5,
      baseHeightMm: 1,
      baseTabWidthMm: 1.2,
      mirror: false,
      invert: true,
      gamma: 1.0,
      brightness: 0,
      contrast: 30,
      smoothingPx: 1,
      asciiStl: false,
    },
  },
  {
    id: 'lamp',
    name: 'Lamp',
    shapeGroups: [
      {
        title: 'Geometry',
        controls: [
          { kind: 'range', key: 'widthMm', label: 'Diameter', min: 20, max: 300, step: 5, format: v => `${v.toFixed(0)} mm`, toDisplay: (s: number) => Math.round(s / Math.PI), toStore: (d: number) => d * Math.PI },
          { kind: 'range', key: 'heightMm', label: 'Height', min: 0, max: 300, step: 1, format: v => v === 0 ? 'auto' : `${v.toFixed(0)} mm` },
        ],
      },
    ],
    defaults: {
      widthMm: 100 * Math.PI,
      arcDeg: 360,
      heightMm: 0,
      minThicknessMm: 0.5,
      maxThicknessMm: 2.0,
      pixelsPerMm: 4,
      borderMm: 0,
      baseExtendMm: 2,
      baseHeightMm: 2,
      baseTabWidthMm: 0,
      mirror: false,
      invert: true,
      gamma: 1.0,
      brightness: 0,
      contrast: 30,
      smoothingPx: 1,
      asciiStl: false,
    },
    examples: [
      { src: 'demo/lamp-print-1.jpg', alt: 'Printed lithophane lamp, lit from inside, showing two people with arms raised' },
      { src: 'demo/lamp-print-2.jpg', alt: 'Printed lithophane lamp, lit from inside, showing a child pointing upward' },
    ],
  },
];

/** "Real-world demo" link; photos load only when it is clicked. */
function buildExamples(examples: NonNullable<Shape['examples']>, container: HTMLElement): void {
  const wrap = document.createElement('div');
  wrap.className = 'control-group';
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'demo-link';
  link.textContent = 'See real-world demo →';
  link.addEventListener('click', () => openExamples(examples));
  wrap.appendChild(link);
  container.appendChild(wrap);
}

function openExamples(examples: NonNullable<Shape['examples']>): void {
  const dlg = document.createElement('dialog');
  dlg.className = 'example-dialog';
  for (const ex of examples) {
    const img = document.createElement('img');
    img.src = ex.src;
    img.alt = ex.alt;
    dlg.appendChild(img);
  }
  // Any click (photos or backdrop) closes; Esc closes natively.
  dlg.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
}

const COMMON_GROUPS: ControlGroup[] = [
  {
    title: 'Lithophane',
    controls: [
      { kind: 'range', key: 'minThicknessMm', label: 'Min thickness', min: 0.4, max: 1.5, step: 0.05, format: v => `${v.toFixed(2)} mm` },
      { kind: 'range', key: 'maxThicknessMm', label: 'Max thickness', min: 1.5, max: 4.5, step: 0.05, format: v => `${v.toFixed(2)} mm` },
      { kind: 'range', key: 'pixelsPerMm', label: 'Resolution', min: 3, max: 20, step: 1, format: v => `${v.toFixed(0)} px/mm` },
    ],
  },
  {
    title: 'Image',
    controls: [
      { kind: 'toggle', key: 'mirror', label: 'Mirror horizontally' },
      { kind: 'toggle', key: 'invert', label: 'Invert' },
      { kind: 'range', key: 'gamma', label: 'Gamma', min: 0.5, max: 3.0, step: 0.05, format: v => v.toFixed(2) },
      { kind: 'range', key: 'brightness', label: 'Brightness', min: -50, max: 50, step: 1, format: v => `${v > 0 ? '+' : ''}${v.toFixed(0)}` },
      { kind: 'range', key: 'contrast', label: 'Contrast', min: -50, max: 50, step: 1, format: v => `${v > 0 ? '+' : ''}${v.toFixed(0)}` },
      { kind: 'range', key: 'smoothingPx', label: 'Smoothing', min: 0, max: 4, step: 1, format: v => `${v.toFixed(0)} px` },
    ],
  },
  {
    title: 'Border',
    controls: [
      { kind: 'range', key: 'borderMm', label: 'Border width', min: 0, max: 8, step: 0.5, format: v => `${v.toFixed(1)} mm` },
    ],
  },
  {
    // Lamp: rings at both ends. Name tag: the peel-off foot bars it prints on.
    title: 'Base',
    shapes: ['lamp', 'nametag'],
    controls: [
      { kind: 'range', key: 'baseExtendMm', label: 'Foot depth', min: 0, max: 30, step: 0.5, format: v => `${v.toFixed(1)} mm` },
      { kind: 'range', key: 'baseHeightMm', label: 'Base height', min: 0, max: 30, step: 0.5, format: v => `${v.toFixed(1)} mm` },
      { kind: 'range', key: 'baseTabWidthMm', label: 'Bar width', min: 0.6, max: 4, step: 0.1, format: v => `${v.toFixed(1)} mm`, shapes: ['nametag'] },
    ],
  },
  {
    title: 'Output',
    controls: [
      { kind: 'toggle', key: 'asciiStl', label: 'ASCII STL (debug)' },
    ],
  },
];

export function mountControls(
  host: HTMLElement,
  store: ParamStore,
  onShapeChange: (id: string) => void,
): { commonHost: HTMLElement } {
  host.innerHTML = '';

  // Track all live input elements so we can refresh them after a shape switch
  const inputEls = new Map<string, HTMLInputElement>();
  const valueEls = new Map<string, HTMLElement>();
  const formatFns = new Map<string, ((v: number) => string) | undefined>();
  const displayFns = new Map<string, ((v: number) => number) | undefined>();
  let shapeKeys = new Set<string>();
  const shapeOnlyGroups: Array<{ el: HTMLElement; shapes: string[] }> = [];
  const showGroupsFor = (id: string) => {
    for (const g of shapeOnlyGroups) g.el.hidden = !g.shapes.includes(id);
  };
  let currentShape = SHAPES[0];

  // ── helpers ──────────────────────────────────────────────────────────────

  function buildControl(c: ControlSpec, container: HTMLElement, trackSet: Set<string>): void {
    const row = document.createElement('div');
    row.className = c.kind === 'toggle' ? 'control-row toggle' : 'control-row';
    const lbl = document.createElement('label');
    lbl.textContent = c.label;
    lbl.htmlFor = `ctl-${c.key}`;
    row.appendChild(lbl);

    if (c.kind === 'range') {
      const input = document.createElement('input');
      input.type = 'range';
      input.id = `ctl-${c.key}`;
      input.min = String(c.min);
      input.max = String(c.max);
      input.step = String(c.step);
      const cur = store.get()[c.key] as number;
      const toDisplay = c.toDisplay ?? ((v: number) => v);
      const toStore = c.toStore ?? ((v: number) => v);
      const displayCur = toDisplay(cur);
      input.value = String(displayCur);
      const valEl = document.createElement('span');
      valEl.className = 'value';
      valEl.textContent = c.format ? c.format(displayCur) : String(displayCur);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        store.set(c.key, toStore(v) as any);
        valEl.textContent = c.format ? c.format(v) : String(v);
      });
      row.appendChild(input);
      row.appendChild(valEl);
      valueEls.set(c.key, valEl);
      formatFns.set(c.key, c.format);
      displayFns.set(c.key, c.toDisplay);
    } else if (c.kind === 'text') {
      row.className = 'control-row text';
      const input = document.createElement('input');
      input.type = 'text';
      input.id = `ctl-${c.key}`;
      input.value = String(store.get()[c.key] ?? '');
      if (c.placeholder) input.placeholder = c.placeholder;
      if (c.maxLength) input.maxLength = c.maxLength;
      input.addEventListener('input', () => store.set(c.key, input.value as any));
      row.appendChild(input);
    } else {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = `ctl-${c.key}`;
      input.checked = Boolean(store.get()[c.key]);
      input.addEventListener('change', () => store.set(c.key, input.checked as any));
      row.appendChild(input);
    }
    if (c.kind === 'range' && c.shapes) shapeOnlyGroups.push({ el: row, shapes: c.shapes });
    inputEls.set(c.key, row.querySelector('input') as HTMLInputElement);
    trackSet.add(c.key);
    container.appendChild(row);
  }

  function buildGroups(groups: ControlGroup[], container: HTMLElement, trackSet: Set<string>): void {
    for (const g of groups) {
      const groupEl = document.createElement('div');
      groupEl.className = 'control-group';
      if (g.shapes) shapeOnlyGroups.push({ el: groupEl, shapes: g.shapes });
      const h3 = document.createElement('h3');
      h3.textContent = g.title;
      groupEl.appendChild(h3);
      for (const c of g.controls) buildControl(c, groupEl, trackSet);
      container.appendChild(groupEl);
    }
  }

  function refreshInputs(): void {
    for (const [k, el] of inputEls) {
      const v = (store.get() as any)[k];
      if (el.type === 'checkbox') {
        el.checked = Boolean(v);
      } else if (el.type === 'text') {
        el.value = String(v ?? '');
      } else {
        const displayFn = displayFns.get(k);
        const displayVal = displayFn ? displayFn(v as number) : (v as number);
        el.value = String(displayVal);
        const valEl = valueEls.get(k);
        if (valEl) {
          const fmt = formatFns.get(k);
          valEl.textContent = fmt ? fmt(displayVal) : String(displayVal);
        }
      }
    }
  }

  // ── Shape selector ────────────────────────────────────────────────────────

  const shapeSectionEl = document.createElement('div');
  shapeSectionEl.className = 'control-group shape-selector-group';
  const shapeLabel = document.createElement('h3');
  shapeLabel.textContent = 'Shape';
  shapeSectionEl.appendChild(shapeLabel);

  const select = document.createElement('select');
  select.className = 'shape-select';
  for (const s of SHAPES) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    select.appendChild(opt);
  }
  shapeSectionEl.appendChild(select);
  host.appendChild(shapeSectionEl);

  // ── Shape-specific params ─────────────────────────────────────────────────

  const shapeParamsHost = document.createElement('div');
  host.appendChild(shapeParamsHost);

  function renderShapeParams(shape: Shape): void {
    // Clean up old shape-specific tracking
    for (const k of shapeKeys) {
      inputEls.delete(k);
      valueEls.delete(k);
      formatFns.delete(k);
      displayFns.delete(k);
    }
    shapeKeys = new Set();
    shapeParamsHost.innerHTML = '';
    buildGroups(shape.shapeGroups, shapeParamsHost, shapeKeys);
    if (shape.examples?.length) buildExamples(shape.examples, shapeParamsHost);
  }

  renderShapeParams(currentShape);

  // ── Divider + Customize toggle ────────────────────────────────────────────

  const customizeWrap = document.createElement('div');
  customizeWrap.className = 'customize-wrap';

  const customizeBtn = document.createElement('button');
  customizeBtn.className = 'customize-btn';
  customizeBtn.textContent = 'Customize ▸';
  customizeWrap.appendChild(customizeBtn);
  host.appendChild(customizeWrap);

  // ── Common params (hidden until Customize clicked) ────────────────────────

  const commonHost = document.createElement('div');
  commonHost.className = 'common-params';
  commonHost.hidden = true;
  const commonKeys = new Set<string>();
  buildGroups(COMMON_GROUPS, commonHost, commonKeys);
  showGroupsFor(currentShape.id);
  host.appendChild(commonHost);

  customizeBtn.addEventListener('click', () => {
    const open = !commonHost.hidden;
    commonHost.hidden = open;
    customizeBtn.textContent = open ? 'Customize ▸' : 'Customize ▾';
  });

  // ── Reset to shape defaults ───────────────────────────────────────────────

  const resetWrap = document.createElement('div');
  resetWrap.className = 'control-group';
  const resetBtn = document.createElement('button');
  resetBtn.textContent = 'Reset to defaults';
  resetBtn.addEventListener('click', () => {
    store.setMany({ ...currentShape.defaults });
    refreshInputs();
  });
  resetWrap.appendChild(resetBtn);
  host.appendChild(resetWrap);

  // ── Contact link ──────────────────────────────────────────────────────────

  // "Contact us" reveals the address on click (it isn't in the page until
  // then, and is assembled at click time to keep it out of plain-text
  // scrapes). The revealed address is a mailto link — which only works when
  // the visitor has a mail app set up — with a Copy button as the fallback.
  const contactWrap = document.createElement('div');
  contactWrap.className = 'contact';
  const contactBtn = document.createElement('button');
  contactBtn.type = 'button';
  contactBtn.className = 'contact-link';
  contactBtn.textContent = 'Contact us';
  contactBtn.setAttribute('aria-expanded', 'false');
  contactWrap.appendChild(contactBtn);

  let addrRow: HTMLElement | null = null;
  contactBtn.addEventListener('click', () => {
    if (addrRow) {
      addrRow.hidden = !addrRow.hidden;
      contactBtn.setAttribute('aria-expanded', String(!addrRow.hidden));
      return;
    }
    const email = ['leiwangtalk', 'gmail.com'].join('@');
    addrRow = document.createElement('div');
    addrRow.className = 'contact-address';
    const addr = document.createElement('a');
    addr.href = `mailto:${email}?subject=` + encodeURIComponent('Photo → Lithophane feedback');
    addr.textContent = email;
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'contact-copy';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(email);
        copyBtn.textContent = 'Copied';
      } catch {
        // Clipboard API unavailable/blocked: select the text so ⌘C / Ctrl+C works.
        getSelection()?.selectAllChildren(addr);
        copyBtn.textContent = 'Press ⌘C';
      }
      window.setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    });
    addrRow.append(addr, copyBtn);
    contactWrap.appendChild(addrRow);
    contactBtn.setAttribute('aria-expanded', 'true');
  });
  host.appendChild(contactWrap);

  // ── Shape change ──────────────────────────────────────────────────────────

  select.addEventListener('change', () => {
    const shape = SHAPES.find(s => s.id === select.value) ?? SHAPES[0];
    currentShape = shape;
    store.setMany({ ...shape.defaults });
    renderShapeParams(shape);
    showGroupsFor(shape.id);
    refreshInputs();
    onShapeChange(shape.id);
  });

  return { commonHost };
}

export function showStatus(host: HTMLElement, text: string, hideAfterMs = 1500, type: 'info' | 'error' = 'info'): void {
  host.textContent = text;
  host.classList.add('show');
  host.classList.toggle('loading', hideAfterMs === 0 && type === 'info');
  host.classList.toggle('error', type === 'error');
  if (hideAfterMs > 0) {
    window.setTimeout(() => {
      host.classList.remove('show', 'loading', 'error');
    }, hideAfterMs);
  }
}
