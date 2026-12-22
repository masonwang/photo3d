const REACH = {
    mouse: 10,
    touch: 24
};
let cancelOpen = ()=>{};
export const cancelCrop = ()=>cancelOpen();
export function chooseCrop(photo, initial, heading = 'Crop photo') {
    const dialog = document.createElement('dialog');
    dialog.className = 'crop-modal';
    dialog.setAttribute('aria-labelledby', 'crop-title');
    const header = document.createElement('div');
    header.className = 'crop-header';
    const title = document.createElement('h2');
    title.id = 'crop-title';
    title.textContent = heading;
    const hint = document.createElement('p');
    hint.className = 'crop-hint';
    hint.textContent = 'Drag to select an area, then move it or pull its edges. Or use the full image.';
    header.append(title, hint);
    const canvas = document.createElement('canvas');
    canvas.className = 'crop-canvas';
    const button = (label, className = '')=>{
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.className = className;
        return b;
    };
    const cancelBtn = button('Cancel');
    const fullBtn = button('Use full image');
    const applyBtn = button('Apply crop', 'primary-btn');
    const right = document.createElement('div');
    right.className = 'crop-footer-right';
    right.append(fullBtn, applyBtn);
    const footer = document.createElement('div');
    footer.className = 'crop-footer';
    footer.append(cancelBtn, right);
    dialog.append(header, canvas, footer);
    document.body.appendChild(dialog);
    const ctx = canvas.getContext('2d');
    const scaled = document.createElement('canvas');
    let sel = initial && {
        l: initial.x,
        t: initial.y,
        r: initial.x + initial.w,
        b: initial.y + initial.h
    };
    function layout() {
        const maxW = Math.min(window.innerWidth * 0.92 - 48, 960);
        const maxH = Math.max(120, window.innerHeight * 0.78 - 130);
        const k = Math.min(maxW / photo.width, maxH / photo.height);
        const dpr = window.devicePixelRatio || 1;
        canvas.style.width = `${Math.round(photo.width * k)}px`;
        canvas.style.height = `${Math.round(photo.height * k)}px`;
        canvas.width = scaled.width = Math.max(1, Math.round(photo.width * k * dpr));
        canvas.height = scaled.height = Math.max(1, Math.round(photo.height * k * dpr));
        const sctx = scaled.getContext('2d');
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(photo, 0, 0, scaled.width, scaled.height);
        draw();
    }
    function draw() {
        applyBtn.disabled = !sel;
        ctx.drawImage(scaled, 0, 0);
        if (!sel) return;
        const dpr = window.devicePixelRatio || 1;
        const k = canvas.width / photo.width;
        const x = sel.l * k, y = sel.t * k, w = (sel.r - sel.l) * k, h = (sel.b - sel.t) * k;
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.beginPath();
        ctx.rect(0, 0, canvas.width, canvas.height);
        ctx.rect(x, y, w, h);
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(255,255,255,0.3)';
        ctx.lineWidth = dpr * 0.5;
        ctx.beginPath();
        for (const f of [
            1 / 3,
            2 / 3
        ]){
            ctx.moveTo(x + w * f, y);
            ctx.lineTo(x + w * f, y + h);
            ctx.moveTo(x, y + h * f);
            ctx.lineTo(x + w, y + h * f);
        }
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = dpr;
        ctx.strokeRect(x, y, w, h);
        ctx.lineWidth = 3 * dpr;
        ctx.beginPath();
        const gx = Math.min(14 * dpr, w / 4), gy = Math.min(14 * dpr, h / 4);
        for (const [cx, sx] of [
            [
                x,
                1
            ],
            [
                x + w,
                -1
            ]
        ]){
            for (const [cy, sy] of [
                [
                    y,
                    1
                ],
                [
                    y + h,
                    -1
                ]
            ]){
                ctx.moveTo(cx + sx * gx, cy);
                ctx.lineTo(cx, cy);
                ctx.lineTo(cx, cy + sy * gy);
            }
            ctx.moveTo(cx, y + h / 2 - gy / 2);
            ctx.lineTo(cx, y + h / 2 + gy / 2);
        }
        for (const cy of [
            y,
            y + h
        ]){
            ctx.moveTo(x + w / 2 - gx / 2, cy);
            ctx.lineTo(x + w / 2 + gx / 2, cy);
        }
        ctx.stroke();
    }
    function locate(e) {
        const box = canvas.getBoundingClientRect();
        const unit = photo.width / box.width;
        return {
            x: (e.clientX - box.left) * unit,
            y: (e.clientY - box.top) * unit,
            unit
        };
    }
    function hit(e) {
        const none = {
            h: '',
            v: '',
            inside: false
        };
        if (!sel) return none;
        const { x, y, unit } = locate(e);
        const reach = (e.pointerType === 'mouse' ? REACH.mouse : REACH.touch) * unit;
        if (x < sel.l - reach || x > sel.r + reach || y < sel.t - reach || y > sel.b + reach) return none;
        const inX = Math.min(reach, (sel.r - sel.l) / 4), inY = Math.min(reach, (sel.b - sel.t) / 4);
        const h = x < sel.l + inX ? 'l' : x > sel.r - inX ? 'r' : '';
        const v = y < sel.t + inY ? 't' : y > sel.b - inY ? 'b' : '';
        const all = sel.r - sel.l >= photo.width && sel.b - sel.t >= photo.height;
        return all && !h && !v ? none : {
            h,
            v,
            inside: true
        };
    }
    function cursorFor(g) {
        if (g.h && g.v) return g.h === 'l' === (g.v === 't') ? 'nwse-resize' : 'nesw-resize';
        if (g.h) return 'ew-resize';
        if (g.v) return 'ns-resize';
        return g.inside ? 'move' : 'crosshair';
    }
    let drag = null;
    canvas.addEventListener('pointerdown', (e)=>{
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        const g = hit(e), start = locate(e);
        const s = sel ? {
            ...sel
        } : {
            l: start.x,
            t: start.y,
            r: start.x,
            b: start.y
        };
        if (g.inside && !g.h && !g.v) {
            drag = (m)=>{
                const p = locate(m);
                const dx = Math.min(photo.width - s.r, Math.max(-s.l, p.x - start.x));
                const dy = Math.min(photo.height - s.b, Math.max(-s.t, p.y - start.y));
                sel = {
                    l: s.l + dx,
                    r: s.r + dx,
                    t: s.t + dy,
                    b: s.b + dy
                };
            };
        } else {
            const fresh = !g.inside;
            const pull = (edge, by, size, fixed)=>{
                const at = Math.min(size, Math.max(0, edge + by));
                return [
                    Math.min(fixed, at),
                    Math.max(fixed, at)
                ];
            };
            drag = (m)=>{
                const p = locate(m), dx = p.x - start.x, dy = p.y - start.y;
                const [l, r] = fresh ? pull(start.x, dx, photo.width, start.x) : g.h === 'l' ? pull(s.l, dx, photo.width, s.r) : g.h === 'r' ? pull(s.r, dx, photo.width, s.l) : [
                    s.l,
                    s.r
                ];
                const [t, b] = fresh ? pull(start.y, dy, photo.height, start.y) : g.v === 't' ? pull(s.t, dy, photo.height, s.b) : g.v === 'b' ? pull(s.b, dy, photo.height, s.t) : [
                    s.t,
                    s.b
                ];
                sel = {
                    l,
                    r,
                    t,
                    b
                };
            };
            if (fresh) drag(e);
        }
        draw();
    });
    canvas.addEventListener('pointermove', (e)=>{
        if (drag) {
            drag(e);
            draw();
        } else canvas.style.cursor = cursorFor(hit(e));
    });
    const endDrag = (e)=>{
        if (!drag) return;
        drag = null;
        const least = 5 * locate(e).unit;
        if (sel && (sel.r - sel.l < least || sel.b - sel.t < least)) sel = null;
        draw();
        (sel ? applyBtn : fullBtn).focus();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    layout();
    window.addEventListener('resize', layout);
    dialog.showModal();
    (sel ? applyBtn : fullBtn).focus();
    return new Promise((resolve)=>{
        const finish = (r)=>{
            cancelOpen = ()=>{};
            window.removeEventListener('resize', layout);
            dialog.remove();
            resolve(r);
        };
        cancelOpen = ()=>finish(null);
        cancelBtn.addEventListener('click', ()=>finish(null));
        dialog.addEventListener('cancel', ()=>finish(null));
        fullBtn.addEventListener('click', ()=>finish({
                x: 0,
                y: 0,
                w: photo.width,
                h: photo.height
            }));
        applyBtn.addEventListener('click', ()=>{
            if (!sel) return;
            const x = Math.min(photo.width - 1, Math.round(sel.l)), y = Math.min(photo.height - 1, Math.round(sel.t));
            finish({
                x,
                y,
                w: Math.max(1, Math.round(sel.r) - x),
                h: Math.max(1, Math.round(sel.b) - y)
            });
        });
    });
}
