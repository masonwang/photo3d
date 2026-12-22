/**
 * Three.js preview pane: scene, OrbitControls, view presets, lit/backlit modes.
 *
 * Renders on demand: only redraws when something changes (orbit, parameter,
 * preset). Two materials kept around: opaque "lit" for inspecting geometry,
 * and a ShaderMaterial for "backlit" lithophane simulation that maps the
 * thickness at each vertex to brightness.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { Mesh as MyMesh } from './mesh-generator';

export type RenderMode = 'lit' | 'backlit' | 'wireframe';
export type ViewPreset = 'front' | 'right' | 'back' | 'left' | 'top' | 'three-quarter';

/** Where each preset looks from. */
const PRESETS: Record<ViewPreset, [number, number, number]> = {
  front: [0, 0, 1],
  right: [1, 0, 0],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  top: [0, 1, 0.001],
  'three-quarter': [0.6, 0.5, 0.7],
};

/** Set for a lamp: inner radius (half the inside width if it is square), and the height of the bulb. */
export type LampLight = { R: number; yMid: number; square: boolean };

const BACKLIT_VERT = /* glsl */`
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

const BACKLIT_FRAG = /* glsl */`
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

/**
 * Vertex normals, averaged over the adjoining triangles by area. Same result as
 * three.js's computeVertexNormals(), but 4x faster: that took most of a second
 * on a lamp, which has millions of triangles.
 */
function computeNormals(pos: Float32Array, idx: Uint32Array, out: Float32Array): void {
  out.fill(0);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
    out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
    out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
  }
  for (let v = 0; v < out.length; v += 3) {
    const len = Math.sqrt(out[v] * out[v] + out[v + 1] * out[v + 1] + out[v + 2] * out[v + 2]) || 1;
    out[v] /= len; out[v + 1] /= len; out[v + 2] /= len;
  }
}

export class Preview {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private litMaterial: THREE.MeshStandardMaterial;
  private backlitUniforms = {
    uZMin:       { value: 0.5 },
    uZMax:       { value: 2.0 },
    uContrast:   { value: 1.3 },
    uBrightness: { value: 1.0 },
    uR:          { value: 0.0 },
    uSquare:     { value: false },
    uYMid:       { value: 0.0 },
  };
  private backlitMaterial: THREE.ShaderMaterial;
  private wireMaterial: THREE.MeshBasicMaterial;
  private labelRenderer: CSS2DRenderer;
  private group = new THREE.Group();
  private scaleBarGroup = new THREE.Group();
  private scaleBarOut = [0, 0]; // from the model's middle to its front or back, and to its sides
  private scaleLineMat: THREE.LineBasicMaterial | null = null;
  private scaleLabel = new THREE.Object3D();
  private mesh: THREE.Mesh | null = null;
  private geometry: THREE.BufferGeometry | null = null;
  private litLights: THREE.Light[] = [];
  private litBackLights: THREE.Light[] = [];  // extra back lights for cylinder mode
  private backlitLights: THREE.Light[] = [];
  private isLamp = false;
  private mode: RenderMode = 'lit';
  private frame = 0; // the animation frame asked for; 0 = none
  private frontCount = 0; // vertices in the front grid, which come first in the mesh
  private modelSize = 0;  // longest side in mm
  private rims: THREE.Vector3[] = []; // points along the model's upper and lower edge
  private preset: ViewPreset | null = null; // the view on show; null once the user turned the model
  private shift = { x: 0, y: 0 }; // px the picture is moved left and up, to clear the controls
  private above: Element; // the controls and warnings in front of the picture, at its top
  private below: Element; // the size readout, at its bottom

  /** Told which preset is showing, or null once the user turns the model. */
  onPresetChange: (p: ViewPreset | null) => void = () => {};

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(this.group);
    this.group.add(this.scaleBarGroup);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.style.cssText =
      'position:absolute;top:0;left:0;pointer-events:none;z-index:1;';
    container.appendChild(this.labelRenderer.domElement);

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
    this.camera.position.set(150, 120, 200);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49; // can't fly under the bed
    this.controls.minDistance = 30;
    this.controls.maxDistance = 1500;
    this.controls.addEventListener('change', () => this.requestRender());
    this.controls.addEventListener('start', () => {
      this.preset = null;
      this.onPresetChange(null);
    });

    // --- Lit setup: front+top key, soft fill, ambient ---
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(120, 200, 200);
    const fill = new THREE.DirectionalLight(0xffffff, 0.4);
    fill.position.set(-150, 60, 100);
    const amb = new THREE.AmbientLight(0xffffff, 0.35);
    this.litLights = [key, fill, amb];

    // --- Lit back lights: mirror images of key+fill for cylinder/lamp mode ---
    const keyBack = new THREE.DirectionalLight(0xffffff, 1.6);
    keyBack.position.set(-120, 200, -200);
    const fillBack = new THREE.DirectionalLight(0xffffff, 0.4);
    fillBack.position.set(150, 60, -100);
    this.litBackLights = [keyBack, fillBack];

    // --- Backlit setup: faint ambient only; shader handles all brightness ---
    const ambBack = new THREE.AmbientLight(0xffeedd, 0.02);
    this.backlitLights = [ambBack];

    // --- Materials ---
    this.litMaterial = new THREE.MeshStandardMaterial({
      color: 0xf7f3e8,
      roughness: 0.7,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    this.backlitMaterial = new THREE.ShaderMaterial({
      uniforms: this.backlitUniforms,
      vertexShader: BACKLIT_VERT,
      fragmentShader: BACKLIT_FRAG,
      side: THREE.DoubleSide,
    });

    this.wireMaterial = new THREE.MeshBasicMaterial({
      color: 0x444444,
      wireframe: true,
    });

    this.applyMode('lit');

    // Phones drop the picture of a page in the background; three.js brings its
    // own state back, but nothing else would ask for a new picture.
    this.renderer.domElement.addEventListener('webglcontextrestored', () => this.requestRender());

    // --- Resize: of the pane itself, or of what lies on top of it ---
    this.above = container.querySelector('.preview-top')!;
    this.below = container.querySelector('.preview-dims')!;
    const observer = new ResizeObserver(() => this.layOut());
    for (const el of [container, this.above, this.below]) observer.observe(el);
    this.layOut();
  }

  private layOut(): void {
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
    // Resizing blanks the canvas, so don't wait for the next frame.
    if (resized) this.render();
  }

  /** Also sets the aspect ratio. */
  private applyShift(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    this.camera.setViewOffset(w, h, this.shift.x, this.shift.y, w, h);
    this.requestRender();
  }

  private render(): void {
    this.turnScaleBar(this.controls.getAzimuthalAngle());
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
  }

  /** Draw in the next frame. Nothing runs in between, which saves a phone's battery. */
  requestRender() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.controls.update(); // asks for another frame while the model still swings on
      this.render();
    });
  }

  /**
   * Replace the mesh entirely (cold path). With `keepView` the camera stays on
   * the same spot of the model, moved in or out if the size changed; otherwise
   * it goes back to the three-quarter view.
   */
  setMesh(m: MyMesh, lamp: LampLight | null, keepView: boolean): void {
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
    // Recenter at origin so OrbitControls orbits around the print center.
    const center = new THREE.Vector3(...m.bbox.min).add(new THREE.Vector3(...m.bbox.max)).divideScalar(2);
    threeMesh.position.copy(center).negate();
    this.group.add(threeMesh);
    this.mesh = threeMesh;
    this.updateScaleBar(m);
    this.rims = [];
    const W = m.gridWidth;
    for (const row of [0, m.gridHeight - 1]) {
      for (let i = 0; i < W; i += Math.ceil(W / 64)) {
        this.rims.push(new THREE.Vector3().fromArray(m.positions, (row * W + i) * 3).sub(center));
      }
    }

    const before = this.modelSize;
    const size = this.modelSize = Math.max(...m.bbox.max.map((v, a) => v - m.bbox.min[a]), 1);
    this.controls.minDistance = size * 0.4;
    this.controls.maxDistance = size * 10;
    if (keepView && before > 0 && !this.preset) {
      this.camera.position.multiplyScalar(size / before);
      this.controls.target.multiplyScalar(size / before);
    } else {
      this.applyPreset((keepView && this.preset) || 'three-quarter');
    }
    this.requestRender();
  }

  /** Hot path: front-grid positions were rewritten in place. */
  notifyZUpdated(): void {
    if (!this.geometry) return;
    this.geometry.attributes.position.needsUpdate = true;
    this.updateShading();
    this.requestRender();
  }

  setMode(mode: RenderMode): void {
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

  setBacklitContrast(v: number): void {
    this.backlitUniforms.uContrast.value = v;
    this.requestRender();
  }

  setBacklitBrightness(v: number): void {
    this.backlitUniforms.uBrightness.value = v;
    this.requestRender();
  }

  /** Bring normals, thickness and its range in line with the positions. */
  private updateShading(): void {
    const { position, normal, aThickness } = this.geometry!.attributes;
    const pos = position.array as Float32Array;
    computeNormals(pos, this.geometry!.index!.array as Uint32Array, normal.array as Float32Array);
    normal.needsUpdate = true;

    const n = this.frontCount, R = this.backlitUniforms.uR.value, square = this.backlitUniforms.uSquare.value;
    let min = Infinity, max = -Infinity;
    for (let k = 0; k < n; k++) {
      const x = pos[k * 3], z = pos[k * 3 + 2];
      const t = R === 0 ? z
        : (square ? Math.max(Math.abs(x), Math.abs(z + R)) : Math.sqrt(x * x + (z + R) * (z + R))) - R;
      if (t < min) min = t;
      if (t > max) max = t;
    }
    this.backlitUniforms.uZMin.value = min;
    this.backlitUniforms.uZMax.value = max;

    if (!aThickness) return;
    // Name tag: how much plastic the light passes through at each vertex. The
    // back gets the same value as the front point it lies behind, so the
    // picture also shows from behind and the edges don't glow. The foot bars,
    // which come after both grids, let nothing through.
    const thickness = (aThickness.array as Float32Array).fill(max);
    for (let k = 0; k < n; k++) thickness[k] = thickness[k + n] = pos[k * 3 + 2];
    aThickness.needsUpdate = true;
  }

  private applyMode(mode: RenderMode): void {
    // Clear all current lights
    [...this.litLights, ...this.litBackLights, ...this.backlitLights].forEach(l => this.scene.remove(l));

    if (mode === 'lit' || mode === 'wireframe') {
      this.litLights.forEach(l => this.scene.add(l));
      if (this.isLamp) this.litBackLights.forEach(l => this.scene.add(l));
      this.scene.background = new THREE.Color(0xefeee9);
    } else if (mode === 'backlit') {
      this.backlitLights.forEach(l => this.scene.add(l));
      this.scene.background = new THREE.Color(0x0c0a08); // dark room
    }
  }

  private currentMaterial(): THREE.Material {
    switch (this.mode) {
      case 'lit': return this.litMaterial;
      case 'backlit': return this.backlitMaterial;
      case 'wireframe': return this.wireMaterial;
    }
  }

  /** Show the model from a preset direction, as large as fits between the controls. */
  applyPreset(p: ViewPreset): void {
    if (!this.mesh) return;
    const { clientWidth: w, clientHeight: h } = this.container;
    const [top, bottom] = this.freeHeight(h);
    const roomX = w * 0.86, roomY = (bottom - top) * 0.86 - 10; // the label's lower half: 8 px

    // The outline as seen from there: right, up and towards the camera.
    const toCamera = new THREE.Vector3(...PRESETS[p]).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(toCamera).normalize();
    const up = toCamera.clone().cross(right);
    this.turnScaleBar(Math.atan2(toCamera.x, toCamera.z));
    const outline = [...this.rims, this.scaleLabel.getWorldPosition(new THREE.Vector3())]
      .map(c => [c.dot(right), c.dot(up), c.dot(toCamera)]);
    const focal = h / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    /** Its left, right, bottom and top on screen from this far away, in px from the target. */
    const seenFrom = (distance: number) => {
      const xs = outline.map(([x, , z]) => x * focal / (distance - z));
      const ys = outline.map(([, y, z]) => y * focal / (distance - z));
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };

    // Closer looks larger, so halve the range until the size is right.
    let near = Math.max(...outline.map(c => c[2])), far = near + this.modelSize * 100;
    for (let i = 0; i < 30; i++) {
      const [x0, x1, y0, y1] = seenFrom((near + far) / 2);
      if (x1 - x0 > roomX || y1 - y0 > roomY) near = (near + far) / 2;
      else far = (near + far) / 2;
    }
    const [x0, x1, y0, y1] = seenFrom(far);
    this.shift = { x: (x0 + x1) / 2, y: (h - top - bottom - y0 - y1) / 2 };
    this.applyShift();

    this.camera.position.copy(toCamera).multiplyScalar(far);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.preset = p;
    this.onPresetChange(p);
    this.requestRender();
  }

  /** Where the free part of the pane begins and ends, in px from its top. */
  private freeHeight(h: number): [number, number] {
    const pane = this.container.getBoundingClientRect(), readout = this.below.getBoundingClientRect();
    const top = this.above.getBoundingClientRect().bottom - pane.top;
    const bottom = readout.height ? readout.top - pane.top : h; // it is hidden until there is a model
    return bottom - top > h * 0.35 ? [top, bottom] : [0, h];
  }

  resetView(): void { this.applyPreset('three-quarter'); }

  /** Put the scale bar below the side of the model that faces a camera at this angle. */
  private turnScaleBar(azimuth: number): void {
    const quarter = Math.round(azimuth / (Math.PI / 2));
    this.scaleBarGroup.rotation.y = quarter * Math.PI / 2;
    this.scaleBarGroup.position.set(0, 0, this.scaleBarOut[Math.abs(quarter) % 2])
      .applyEuler(this.scaleBarGroup.rotation);
  }

  private updateScaleBar(m: MyMesh): void {
    // Remove old children and detach any CSS2D label divs from the DOM.
    for (let i = this.scaleBarGroup.children.length - 1; i >= 0; i--) {
      const child = this.scaleBarGroup.children[i];
      if (child instanceof CSS2DObject) child.element.remove();
      this.scaleBarGroup.remove(child);
    }

    const [sx, sy, sz] = m.bbox.max.map((v, a) => v - m.bbox.min[a]);

    // Pick the nearest "nice" length to ~30 % of model width.
    const candidates = [1, 2, 5, 10, 20, 25, 50, 100, 150, 200];
    const target = sx * 0.30;
    const barLen = candidates.reduce((p, c) =>
      Math.abs(c - target) < Math.abs(p - target) ? c : p);

    const tickH = Math.max(1, sy * 0.04);
    const yPos  = -sy / 2 - tickH * 2.5; // just below the model
    this.scaleBarOut = [sz / 2, sx / 2];

    // Line segments: horizontal bar + left tick + right tick.
    const pts = [
      new THREE.Vector3(-barLen / 2, 0, 0), new THREE.Vector3(barLen / 2, 0, 0),
      new THREE.Vector3(-barLen / 2, -tickH / 2, 0), new THREE.Vector3(-barLen / 2, tickH / 2, 0),
      new THREE.Vector3( barLen / 2, -tickH / 2, 0), new THREE.Vector3( barLen / 2, tickH / 2, 0),
    ];
    this.scaleLineMat = new THREE.LineBasicMaterial({
      color: this.mode === 'backlit' ? 0xffffff : 0x333333,
    });
    const bar = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(pts),
      this.scaleLineMat,
    );
    bar.position.set(0, yPos, 0);
    this.scaleBarGroup.add(bar);

    // CSS2D label centred under the bar.
    const div = document.createElement('div');
    div.className = 'scale-label';
    div.textContent = `${barLen} mm`;
    const label = new CSS2DObject(div);
    label.position.set(0, yPos - tickH * 1.5, 0);
    this.scaleBarGroup.add(label);
    this.scaleLabel = label;
  }
}
