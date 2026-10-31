import { ParamStore } from './store.js';
export const SHAPES = [
    {
        id: 'nametag',
        name: 'Name tag',
        shapeGroups: [
            {
                title: 'Name tag',
                controls: [
                    {
                        kind: 'text',
                        key: 'tagName',
                        label: 'Name',
                        placeholder: 'Your name',
                        maxLength: 24
                    },
                    {
                        kind: 'range',
                        key: 'widthMm',
                        label: 'Width',
                        min: 25,
                        max: 80,
                        step: 1,
                        format: (v)=>`${v.toFixed(0)} mm`
                    },
                    {
                        kind: 'range',
                        key: 'textMm',
                        label: 'Text size',
                        min: 4,
                        max: 14,
                        step: 0.5,
                        format: (v)=>`${v.toFixed(1)} mm`
                    },
                    {
                        kind: 'range',
                        key: 'holeMm',
                        label: 'Hole',
                        min: 0,
                        max: 8,
                        step: 0.5,
                        format: (v)=>v === 0 ? 'none' : `${v.toFixed(1)} mm`
                    }
                ]
            }
        ],
        defaults: {
            widthMm: 40,
            heightMm: 0,
            minThicknessMm: 0.6,
            maxThicknessMm: 2.6,
            pixelsPerMm: 5,
            borderMm: 2,
            holeMm: 4,
            textMm: 7,
            baseExtendMm: 5,
            baseHeightMm: 1,
            baseTabWidthMm: 1.2,
            mirror: false,
            invert: true,
            gamma: 1.0,
            brightness: 0,
            contrast: 30,
            smoothingPx: 1,
            asciiStl: false
        }
    },
    {
        id: 'lamp',
        name: 'Lamp',
        shapeGroups: [
            {
                title: 'Geometry',
                controls: [
                    {
                        kind: 'range',
                        key: 'widthMm',
                        label: 'Diameter',
                        min: 20,
                        max: 300,
                        step: 5,
                        format: (v)=>`${v.toFixed(0)} mm`,
                        toDisplay: (s)=>Math.round(s / Math.PI),
                        toStore: (d)=>d * Math.PI
                    },
                    {
                        kind: 'range',
                        key: 'heightMm',
                        label: 'Height',
                        min: 0,
                        max: 300,
                        step: 1,
                        format: (v)=>v === 0 ? 'auto' : `${v.toFixed(0)} mm`
                    }
                ]
            }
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
            asciiStl: false
        },
        examples: [
            {
                src: 'demo/lamp-print-1.jpg',
                alt: 'Printed lithophane lamp, lit from inside, showing two people with arms raised'
            },
            {
                src: 'demo/lamp-print-2.jpg',
                alt: 'Printed lithophane lamp, lit from inside, showing a child pointing upward'
            }
        ]
    }
];
function buildExamples(examples, container) {
    const wrap = document.createElement('div');
    wrap.className = 'control-group';
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'demo-link';
    link.textContent = 'See real-world demo →';
    link.addEventListener('click', ()=>openExamples(examples));
    wrap.appendChild(link);
    container.appendChild(wrap);
}
function openExamples(examples) {
    const dlg = document.createElement('dialog');
    dlg.className = 'example-dialog';
    for (const ex of examples){
        const img = document.createElement('img');
        img.src = ex.src;
        img.alt = ex.alt;
        dlg.appendChild(img);
    }
    dlg.addEventListener('click', ()=>dlg.close());
    dlg.addEventListener('close', ()=>dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
}
const COMMON_GROUPS = [
    {
        title: 'Lithophane',
        controls: [
            {
                kind: 'range',
                key: 'minThicknessMm',
                label: 'Min thickness',
                min: 0.4,
                max: 1.5,
                step: 0.05,
                format: (v)=>`${v.toFixed(2)} mm`
            },
            {
                kind: 'range',
                key: 'maxThicknessMm',
                label: 'Max thickness',
                min: 1.5,
                max: 4.5,
                step: 0.05,
                format: (v)=>`${v.toFixed(2)} mm`
            },
            {
                kind: 'range',
                key: 'pixelsPerMm',
                label: 'Resolution',
                min: 3,
                max: 20,
                step: 1,
                format: (v)=>`${v.toFixed(0)} px/mm`
            }
        ]
    },
    {
        title: 'Image',
        controls: [
            {
                kind: 'toggle',
                key: 'mirror',
                label: 'Mirror horizontally'
            },
            {
                kind: 'toggle',
                key: 'invert',
                label: 'Invert'
            },
            {
                kind: 'range',
                key: 'gamma',
                label: 'Gamma',
                min: 0.5,
                max: 3.0,
                step: 0.05,
                format: (v)=>v.toFixed(2)
            },
            {
                kind: 'range',
                key: 'brightness',
                label: 'Brightness',
                min: -50,
                max: 50,
                step: 1,
                format: (v)=>`${v > 0 ? '+' : ''}${v.toFixed(0)}`
            },
            {
                kind: 'range',
                key: 'contrast',
                label: 'Contrast',
                min: -50,
                max: 50,
                step: 1,
                format: (v)=>`${v > 0 ? '+' : ''}${v.toFixed(0)}`
            },
            {
                kind: 'range',
                key: 'smoothingPx',
                label: 'Smoothing',
                min: 0,
                max: 4,
                step: 1,
                format: (v)=>`${v.toFixed(0)} px`
            }
        ]
    },
    {
        title: 'Border',
        controls: [
            {
                kind: 'range',
                key: 'borderMm',
                label: 'Border width',
                min: 0,
                max: 8,
                step: 0.5,
                format: (v)=>`${v.toFixed(1)} mm`
            }
        ]
    },
    {
        title: 'Base',
        shapes: [
            'lamp',
            'nametag'
        ],
        controls: [
            {
                kind: 'range',
                key: 'baseExtendMm',
                label: 'Foot depth',
                min: 0,
                max: 30,
                step: 0.5,
                format: (v)=>`${v.toFixed(1)} mm`
            },
            {
                kind: 'range',
                key: 'baseHeightMm',
                label: 'Base height',
                min: 0,
                max: 30,
                step: 0.5,
                format: (v)=>`${v.toFixed(1)} mm`
            },
            {
                kind: 'range',
                key: 'baseTabWidthMm',
                label: 'Bar width',
                min: 0.6,
                max: 4,
                step: 0.1,
                format: (v)=>`${v.toFixed(1)} mm`,
                shapes: [
                    'nametag'
                ]
            }
        ]
    },
    {
        title: 'Output',
        controls: [
            {
                kind: 'toggle',
                key: 'asciiStl',
                label: 'ASCII STL (debug)'
            }
        ]
    }
];
export function mountControls(host, store, onShapeChange) {
    host.innerHTML = '';
    const inputEls = new Map();
    const valueEls = new Map();
    const formatFns = new Map();
    const displayFns = new Map();
    let shapeKeys = new Set();
    const shapeOnlyGroups = [];
    const showGroupsFor = (id)=>{
        for (const g of shapeOnlyGroups)g.el.hidden = !g.shapes.includes(id);
    };
    let currentShape = SHAPES[0];
    function buildControl(c, container, trackSet) {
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
            const cur = store.get()[c.key];
            const toDisplay = c.toDisplay ?? ((v)=>v);
            const toStore = c.toStore ?? ((v)=>v);
            const displayCur = toDisplay(cur);
            input.value = String(displayCur);
            const valEl = document.createElement('span');
            valEl.className = 'value';
            valEl.textContent = c.format ? c.format(displayCur) : String(displayCur);
            input.addEventListener('input', ()=>{
                const v = Number(input.value);
                store.set(c.key, toStore(v));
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
            input.addEventListener('input', ()=>store.set(c.key, input.value));
            row.appendChild(input);
        } else {
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.id = `ctl-${c.key}`;
            input.checked = Boolean(store.get()[c.key]);
            input.addEventListener('change', ()=>store.set(c.key, input.checked));
            row.appendChild(input);
        }
        if (c.kind === 'range' && c.shapes) shapeOnlyGroups.push({
            el: row,
            shapes: c.shapes
        });
        inputEls.set(c.key, row.querySelector('input'));
        trackSet.add(c.key);
        container.appendChild(row);
    }
    function buildGroups(groups, container, trackSet) {
        for (const g of groups){
            const groupEl = document.createElement('div');
            groupEl.className = 'control-group';
            if (g.shapes) shapeOnlyGroups.push({
                el: groupEl,
                shapes: g.shapes
            });
            const h3 = document.createElement('h3');
            h3.textContent = g.title;
            groupEl.appendChild(h3);
            for (const c of g.controls)buildControl(c, groupEl, trackSet);
            container.appendChild(groupEl);
        }
    }
    function refreshInputs() {
        for (const [k, el] of inputEls){
            const v = store.get()[k];
            if (el.type === 'checkbox') {
                el.checked = Boolean(v);
            } else if (el.type === 'text') {
                el.value = String(v ?? '');
            } else {
                const displayFn = displayFns.get(k);
                const displayVal = displayFn ? displayFn(v) : v;
                el.value = String(displayVal);
                const valEl = valueEls.get(k);
                if (valEl) {
                    const fmt = formatFns.get(k);
                    valEl.textContent = fmt ? fmt(displayVal) : String(displayVal);
                }
            }
        }
    }
    const shapeSectionEl = document.createElement('div');
    shapeSectionEl.className = 'control-group shape-selector-group';
    const shapeLabel = document.createElement('h3');
    shapeLabel.textContent = 'Shape';
    shapeSectionEl.appendChild(shapeLabel);
    const select = document.createElement('select');
    select.className = 'shape-select';
    for (const s of SHAPES){
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        select.appendChild(opt);
    }
    shapeSectionEl.appendChild(select);
    host.appendChild(shapeSectionEl);
    const shapeParamsHost = document.createElement('div');
    host.appendChild(shapeParamsHost);
    function renderShapeParams(shape) {
        for (const k of shapeKeys){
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
    const customizeWrap = document.createElement('div');
    customizeWrap.className = 'customize-wrap';
    const customizeBtn = document.createElement('button');
    customizeBtn.className = 'customize-btn';
    customizeBtn.textContent = 'Customize ▸';
    customizeWrap.appendChild(customizeBtn);
    host.appendChild(customizeWrap);
    const commonHost = document.createElement('div');
    commonHost.className = 'common-params';
    commonHost.hidden = true;
    const commonKeys = new Set();
    buildGroups(COMMON_GROUPS, commonHost, commonKeys);
    showGroupsFor(currentShape.id);
    host.appendChild(commonHost);
    customizeBtn.addEventListener('click', ()=>{
        const open = !commonHost.hidden;
        commonHost.hidden = open;
        customizeBtn.textContent = open ? 'Customize ▸' : 'Customize ▾';
    });
    const resetWrap = document.createElement('div');
    resetWrap.className = 'control-group';
    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'Reset to defaults';
    resetBtn.addEventListener('click', ()=>{
        store.setMany({
            ...currentShape.defaults
        });
        refreshInputs();
    });
    resetWrap.appendChild(resetBtn);
    host.appendChild(resetWrap);
    const contactWrap = document.createElement('div');
    contactWrap.className = 'contact';
    const contactBtn = document.createElement('button');
    contactBtn.type = 'button';
    contactBtn.className = 'contact-link';
    contactBtn.textContent = 'Contact us';
    contactBtn.setAttribute('aria-expanded', 'false');
    contactWrap.appendChild(contactBtn);
    let addrRow = null;
    contactBtn.addEventListener('click', ()=>{
        if (addrRow) {
            addrRow.hidden = !addrRow.hidden;
            contactBtn.setAttribute('aria-expanded', String(!addrRow.hidden));
            return;
        }
        const email = [
            'leiwangtalk',
            'gmail.com'
        ].join('@');
        addrRow = document.createElement('div');
        addrRow.className = 'contact-address';
        const addr = document.createElement('a');
        addr.href = `mailto:${email}?subject=` + encodeURIComponent('Photo → Lithophane feedback');
        addr.textContent = email;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'contact-copy';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', async ()=>{
            try {
                await navigator.clipboard.writeText(email);
                copyBtn.textContent = 'Copied';
            } catch  {
                getSelection()?.selectAllChildren(addr);
                copyBtn.textContent = 'Press ⌘C';
            }
            window.setTimeout(()=>{
                copyBtn.textContent = 'Copy';
            }, 1500);
        });
        addrRow.append(addr, copyBtn);
        contactWrap.appendChild(addrRow);
        contactBtn.setAttribute('aria-expanded', 'true');
    });
    host.appendChild(contactWrap);
    select.addEventListener('change', ()=>{
        const shape = SHAPES.find((s)=>s.id === select.value) ?? SHAPES[0];
        currentShape = shape;
        store.setMany({
            ...shape.defaults
        });
        renderShapeParams(shape);
        showGroupsFor(shape.id);
        refreshInputs();
        onShapeChange(shape.id);
    });
    return {
        commonHost
    };
}
export function showStatus(host, text, hideAfterMs = 1500, type = 'info') {
    host.textContent = text;
    host.classList.add('show');
    host.classList.toggle('loading', hideAfterMs === 0 && type === 'info');
    host.classList.toggle('error', type === 'error');
    if (hideAfterMs > 0) {
        window.setTimeout(()=>{
            host.classList.remove('show', 'loading', 'error');
        }, hideAfterMs);
    }
}
