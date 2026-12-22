import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
const PRESETS = {
    front: [
        0,
        0,
        1
    ],
    right: [
        1,
        0,
        0
    ],
    back: [
        0,
        0,
        -1
    ],
    left: [
        -1,
        0,
        0
    ],
    top: [
        0,
        1,
        0.001
    ],
    'three-quarter': [
        0.6,
        0.5,
        0.7
    ]
};
const BACKLIT_VERT = `
  attribute float aThickness; // name tag only, see updateShading()
  varying float vThickness;
  varying vec2 vAside;
  uniform float uR;     // lamp inner radius; 0 = flat tag
  uniform bool uSquare; // uR is half the inside width of a box
  uniform float uYMid;  // y-coordinate of the bulb in mesh space

  void main() {
    // Lamp: distance from its inner wall (axis at x=0, z=-R in mesh space).
    vec2 q = abs(vec2(position.x, position.z + uR));
    float r = uSquare ? max(q.x, q.y) : length(q);
    vThickness = uR > 0.0 ? r - uR : aThickness;
    // From the point of the wall that is nearest to the bulb.
    vAside = vec2(uSquare ? min(q.x, q.y) : 0.0, position.y - uYMid);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const BACKLIT_FRAG = `
  varying float vThickness;
  varying vec2 vAside;
  uniform float uR;
  uniform float uZMin;
  uniform float uZMax;
  uniform float uContrast;   // gamma on the brightness curve
  uniform float uBrightness; // overall multiplier

  // thin areas → warm backlight; thick areas → near-black
  const vec3 LIGHT = vec3(1.00, 0.97, 0.88);
  const vec3 DARK  = vec3(0.03, 0.02, 0.01);

  void main() {
    // The further aside, the flatter the light hits the wall.
    float falloff = uR > 0.0 ? uR / length(vec3(uR, vAside)) : 1.0;
    float t  = clamp((vThickness - uZMin) / max(uZMax - uZMin, 0.001), 0.0, 1.0);
    float br = clamp(pow(1.0 - t, uContrast) * uBrightness * falloff, 0.0, 1.0);
    gl_FragColor = vec4(mix(DARK, LIGHT, br), 1.0);
  }
`;
function computeNormals(pos, idx, out) {
    out.fill(0);
    for(let t = 0; t < idx.length; t += 3){
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        out[a] += nx;
        out[a + 1] += ny;
        out[a + 2] += nz;
        out[b] += nx;
        out[b + 1] += ny;
        out[b + 2] += nz;
        out[c] += nx;
        out[c + 1] += ny;
        out[c + 2] += nz;
    }
    for(let v = 0; v < out.length; v += 3){
        const len = Math.sqrt(out[v] * out[v] + out[v + 1] * out[v + 1] + out[v + 2] * out[v + 2]) || 1;
        out[v] /= len;
        out[v + 1] /= len;
        out[v + 2] /= len;
    }
}
export class Preview {
    container;
    renderer;
    scene;
    camera;
    controls;
    litMaterial;
    backlitUniforms = {
        uZMin: {
            value: 0.5
        },
        uZMax: {
            value: 2.0
        },
        uContrast: {
            value: 1.3
        },
        uBrightness: {
            value: 1.0
        },
        uR: {
            value: 0.0
        },
        uSquare: {
            value: false
        },
        uYMid: {
            value: 0.0
        }
    };
    backlitMaterial;
    wireMaterial;
    labelRenderer;
    group = new THREE.Group();
    scaleBarGroup = new THREE.Group();
    scaleBarOut = [
        0,
        0
    ];
    scaleLineMat = null;
    scaleLabel = new THREE.Object3D();
    mesh = null;
    geometry = null;
    litLights = [];
    litBackLights = [];
    backlitLights = [];
    isLamp = false;
    mode = 'lit';
    frame = 0;
    frontCount = 0;
    modelSize = 0;
    rims = [];
    preset = null;
    shift = {
        x: 0,
        y: 0
    };
    above;
    below;
    onPresetChange = ()=>{};
    constructor(container){
        this.container = container;
        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            alpha: true
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.setClearColor(0x000000, 0);
        container.appendChild(this.renderer.domElement);
        this.scene = new THREE.Scene();
        this.scene.add(this.group);
        this.group.add(this.scaleBarGroup);
        this.labelRenderer = new CSS2DRenderer();
        this.labelRenderer.domElement.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;z-index:1;';
        container.appendChild(this.labelRenderer.domElement);
        this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
        this.camera.position.set(150, 120, 200);
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.08;
        this.controls.maxPolarAngle = Math.PI * 0.49;
        this.controls.minDistance = 30;
        this.controls.maxDistance = 1500;
        this.controls.addEventListener('change', ()=>this.requestRender());
        this.controls.addEventListener('start', ()=>{
            this.preset = null;
            this.onPresetChange(null);
        });
        const key = new THREE.DirectionalLight(0xffffff, 1.6);
        key.position.set(120, 200, 200);
        const fill = new THREE.DirectionalLight(0xffffff, 0.4);
        fill.position.set(-150, 60, 100);
        const amb = new THREE.AmbientLight(0xffffff, 0.35);
        this.litLights = [
            key,
            fill,
            amb
        ];
        const keyBack = new THREE.DirectionalLight(0xffffff, 1.6);
        keyBack.position.set(-120, 200, -200);
        const fillBack = new THREE.DirectionalLight(0xffffff, 0.4);
        fillBack.position.set(150, 60, -100);
        this.litBackLights = [
            keyBack,
            fillBack
        ];
        const ambBack = new THREE.AmbientLight(0xffeedd, 0.02);
        this.backlitLights = [
            ambBack
        ];
        this.litMaterial = new THREE.MeshStandardMaterial({
            color: 0xf7f3e8,
            roughness: 0.7,
            metalness: 0.0,
            side: THREE.DoubleSide
        });
        this.backlitMaterial = new THREE.ShaderMaterial({
            uniforms: this.backlitUniforms,
            vertexShader: BACKLIT_VERT,
            fragmentShader: BACKLIT_FRAG,
            side: THREE.DoubleSide
        });
        this.wireMaterial = new THREE.MeshBasicMaterial({
            color: 0x444444,
            wireframe: true
        });
        this.applyMode('lit');
        this.renderer.domElement.addEventListener('webglcontextrestored', ()=>this.requestRender());
        this.above = container.querySelector('.preview-top');
        this.below = container.querySelector('.preview-dims');
        const observer = new ResizeObserver(()=>this.layOut());
        for (const el of [
            container,
            this.above,
            this.below
        ])observer.observe(el);
        this.layOut();
    }
    layOut() {
        const { clientWidth: w, clientHeight: h } = this.container;
        if (w === 0 || h === 0) return;
        const size = this.renderer.getSize(new THREE.Vector2());
        const resized = size.x !== w || size.y !== h;
        if (resized) {
            this.renderer.setSize(w, h, false);
            this.labelRenderer.setSize(w, h);
        }
        if (this.preset) this.applyPreset(this.preset);
        else this.applyShift();
        if (resized) this.render();
    }
    applyShift() {
        const { clientWidth: w, clientHeight: h } = this.container;
        this.camera.setViewOffset(w, h, this.shift.x, this.shift.y, w, h);
        this.requestRender();
    }
    render() {
        this.turnScaleBar(this.controls.getAzimuthalAngle());
        this.renderer.render(this.scene, this.camera);
        this.labelRenderer.render(this.scene, this.camera);
    }
    requestRender() {
        this.frame ||= requestAnimationFrame(()=>{
            this.frame = 0;
            this.controls.update();
            this.render();
        });
    }
    setMesh(m, lamp, keepView) {
        if (this.mesh) {
            this.group.remove(this.mesh);
            this.geometry?.dispose();
        }
        this.frontCount = m.gridWidth * m.gridHeight;
        this.backlitUniforms.uR.value = lamp?.R ?? 0;
        this.backlitUniforms.uSquare.value = lamp?.square ?? false;
        this.backlitUniforms.uYMid.value = lamp?.yMid ?? 0;
        if (this.isLamp !== !!lamp) {
            this.isLamp = !!lamp;
            this.applyMode(this.mode);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.positions.length), 3));
        if (!lamp) {
            geo.setAttribute('aThickness', new THREE.BufferAttribute(new Float32Array(m.vertexCount), 1));
        }
        geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
        this.geometry = geo;
        this.updateShading();
        const mat = this.currentMaterial();
        const threeMesh = new THREE.Mesh(geo, mat);
        const center = new THREE.Vector3(...m.bbox.min).add(new THREE.Vector3(...m.bbox.max)).divideScalar(2);
        threeMesh.position.copy(center).negate();
        this.group.add(threeMesh);
        this.mesh = threeMesh;
        this.updateScaleBar(m);
        this.rims = [];
        const W = m.gridWidth;
        for (const row of [
            0,
            m.gridHeight - 1
        ]){
            for(let i = 0; i < W; i += Math.ceil(W / 64)){
                this.rims.push(new THREE.Vector3().fromArray(m.positions, (row * W + i) * 3).sub(center));
            }
        }
        const before = this.modelSize;
        const size = this.modelSize = Math.max(...m.bbox.max.map((v, a)=>v - m.bbox.min[a]), 1);
        this.controls.minDistance = size * 0.4;
        this.controls.maxDistance = size * 10;
        if (keepView && before > 0 && !this.preset) {
            this.camera.position.multiplyScalar(size / before);
            this.controls.target.multiplyScalar(size / before);
        } else {
            this.applyPreset(keepView && this.preset || 'three-quarter');
        }
        this.requestRender();
    }
    notifyZUpdated() {
        if (!this.geometry) return;
        this.geometry.attributes.position.needsUpdate = true;
        this.updateShading();
        this.requestRender();
    }
    setMode(mode) {
        this.mode = mode;
        this.applyMode(mode);
        if (this.mesh) {
            this.mesh.material = this.currentMaterial();
        }
        if (this.scaleLineMat) {
            this.scaleLineMat.color.set(mode === 'backlit' ? 0xffffff : 0x333333);
        }
        this.requestRender();
    }
    setBacklitContrast(v) {
        this.backlitUniforms.uContrast.value = v;
        this.requestRender();
    }
    setBacklitBrightness(v) {
        this.backlitUniforms.uBrightness.value = v;
        this.requestRender();
    }
    updateShading() {
        const { position, normal, aThickness } = this.geometry.attributes;
        const pos = position.array;
        computeNormals(pos, this.geometry.index.array, normal.array);
        normal.needsUpdate = true;
        const n = this.frontCount, R = this.backlitUniforms.uR.value, square = this.backlitUniforms.uSquare.value;
        let min = Infinity, max = -Infinity;
        for(let k = 0; k < n; k++){
            const x = pos[k * 3], z = pos[k * 3 + 2];
            const t = R === 0 ? z : (square ? Math.max(Math.abs(x), Math.abs(z + R)) : Math.sqrt(x * x + (z + R) * (z + R))) - R;
            if (t < min) min = t;
            if (t > max) max = t;
        }
        this.backlitUniforms.uZMin.value = min;
        this.backlitUniforms.uZMax.value = max;
        if (!aThickness) return;
        const thickness = aThickness.array.fill(max);
        for(let k = 0; k < n; k++)thickness[k] = thickness[k + n] = pos[k * 3 + 2];
        aThickness.needsUpdate = true;
    }
    applyMode(mode) {
        [
            ...this.litLights,
            ...this.litBackLights,
            ...this.backlitLights
        ].forEach((l)=>this.scene.remove(l));
        if (mode === 'lit' || mode === 'wireframe') {
            this.litLights.forEach((l)=>this.scene.add(l));
            if (this.isLamp) this.litBackLights.forEach((l)=>this.scene.add(l));
            this.scene.background = new THREE.Color(0xefeee9);
        } else if (mode === 'backlit') {
            this.backlitLights.forEach((l)=>this.scene.add(l));
            this.scene.background = new THREE.Color(0x0c0a08);
        }
    }
    currentMaterial() {
        switch(this.mode){
            case 'lit':
                return this.litMaterial;
            case 'backlit':
                return this.backlitMaterial;
            case 'wireframe':
                return this.wireMaterial;
        }
    }
    applyPreset(p) {
        if (!this.mesh) return;
        const { clientWidth: w, clientHeight: h } = this.container;
        const [top, bottom] = this.freeHeight(h);
        const roomX = w * 0.86, roomY = (bottom - top) * 0.86 - 10;
        const toCamera = new THREE.Vector3(...PRESETS[p]).normalize();
        const right = new THREE.Vector3(0, 1, 0).cross(toCamera).normalize();
        const up = toCamera.clone().cross(right);
        this.turnScaleBar(Math.atan2(toCamera.x, toCamera.z));
        const outline = [
            ...this.rims,
            this.scaleLabel.getWorldPosition(new THREE.Vector3())
        ].map((c)=>[
                c.dot(right),
                c.dot(up),
                c.dot(toCamera)
            ]);
        const focal = h / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
        const seenFrom = (distance)=>{
            const xs = outline.map(([x, , z])=>x * focal / (distance - z));
            const ys = outline.map(([, y, z])=>y * focal / (distance - z));
            return [
                Math.min(...xs),
                Math.max(...xs),
                Math.min(...ys),
                Math.max(...ys)
            ];
        };
        let near = Math.max(...outline.map((c)=>c[2])), far = near + this.modelSize * 100;
        for(let i = 0; i < 30; i++){
            const [x0, x1, y0, y1] = seenFrom((near + far) / 2);
            if (x1 - x0 > roomX || y1 - y0 > roomY) near = (near + far) / 2;
            else far = (near + far) / 2;
        }
        const [x0, x1, y0, y1] = seenFrom(far);
        this.shift = {
            x: (x0 + x1) / 2,
            y: (h - top - bottom - y0 - y1) / 2
        };
        this.applyShift();
        this.camera.position.copy(toCamera).multiplyScalar(far);
        this.controls.target.set(0, 0, 0);
        this.controls.update();
        this.preset = p;
        this.onPresetChange(p);
        this.requestRender();
    }
    freeHeight(h) {
        const pane = this.container.getBoundingClientRect(), readout = this.below.getBoundingClientRect();
        const top = this.above.getBoundingClientRect().bottom - pane.top;
        const bottom = readout.height ? readout.top - pane.top : h;
        return bottom - top > h * 0.35 ? [
            top,
            bottom
        ] : [
            0,
            h
        ];
    }
    resetView() {
        this.applyPreset('three-quarter');
    }
    turnScaleBar(azimuth) {
        const quarter = Math.round(azimuth / (Math.PI / 2));
        this.scaleBarGroup.rotation.y = quarter * Math.PI / 2;
        this.scaleBarGroup.position.set(0, 0, this.scaleBarOut[Math.abs(quarter) % 2]).applyEuler(this.scaleBarGroup.rotation);
    }
    updateScaleBar(m) {
        for(let i = this.scaleBarGroup.children.length - 1; i >= 0; i--){
            const child = this.scaleBarGroup.children[i];
            if (child instanceof CSS2DObject) child.element.remove();
            this.scaleBarGroup.remove(child);
        }
        const [sx, sy, sz] = m.bbox.max.map((v, a)=>v - m.bbox.min[a]);
        const candidates = [
            1,
            2,
            5,
            10,
            20,
            25,
            50,
            100,
            150,
            200
        ];
        const target = sx * 0.30;
        const barLen = candidates.reduce((p, c)=>Math.abs(c - target) < Math.abs(p - target) ? c : p);
        const tickH = Math.max(1, sy * 0.04);
        const yPos = -sy / 2 - tickH * 2.5;
        this.scaleBarOut = [
            sz / 2,
            sx / 2
        ];
        const pts = [
            new THREE.Vector3(-barLen / 2, 0, 0),
            new THREE.Vector3(barLen / 2, 0, 0),
            new THREE.Vector3(-barLen / 2, -tickH / 2, 0),
            new THREE.Vector3(-barLen / 2, tickH / 2, 0),
            new THREE.Vector3(barLen / 2, -tickH / 2, 0),
            new THREE.Vector3(barLen / 2, tickH / 2, 0)
        ];
        this.scaleLineMat = new THREE.LineBasicMaterial({
            color: this.mode === 'backlit' ? 0xffffff : 0x333333
        });
        const bar = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), this.scaleLineMat);
        bar.position.set(0, yPos, 0);
        this.scaleBarGroup.add(bar);
        const div = document.createElement('div');
        div.className = 'scale-label';
        div.textContent = `${barLen} mm`;
        const label = new CSS2DObject(div);
        label.position.set(0, yPos - tickH * 1.5, 0);
        this.scaleBarGroup.add(label);
        this.scaleLabel = label;
    }
}
