# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A from-scratch photo → lithophane converter. A browser app that turns a photo into a print-ready binary STL: pixel brightness (or AI-estimated depth) becomes relief height (dark = thick, bright = thin). Two shapes ship, picked from the Shape dropdown (`SHAPES` in `ui.ts`): **Name tag** (default — a selfie lithophane with the person's name in raised letters and a hanging hole; printed upright on peel-off foot bars) and **Lamp** (a full 360° cylinder, printed upright). The earlier Curve (arc panel) shape was removed from the UI; its mesh code remains and is still tested. All pipeline logic is hand-written; Three.js is used **only** for the 3D preview; Transformers.js is used **only** for the optional AI models (depth estimation and face detection).

Deployed to GitHub Pages at `mdxus.com` (`.github/workflows/deploy.yml` runs `npm run build` and publishes `dist/` on every push to `main`).

## Commands

```bash
npm start          # build dist/ then serve at http://localhost:5173
npm run build      # transpile src/*.ts -> dist/*.js (zero-dependency, via build.mjs)
npm run serve      # static-serve dist/ (serve.mjs, default port 5173; pass a port arg)
npm test           # full verification suite (engine + mesh/STL + independent NumPy)
```

Running one test layer:

```bash
node --experimental-strip-types tests/verify-engine.mjs   # store + image-processor units (incl. face-focus maps)
node --experimental-strip-types tests/verify.mjs          # flat buildMesh + STL + integration; writes tests/test_*border.stl, test_integration.stl
node --experimental-strip-types tests/verify-curved.mjs   # curved/lamp/focus/base + hot/cold parity; writes tests/test_curved*.stl, test_lamp.stl
node --experimental-strip-types tests/verify-nametag.mjs  # name-tag layout, masked mesh (hole), zones, parity, flat STL; writes tests/test_nametag*.stl
python3 verify_stl.py                                     # independent geometry checks on tests/*.stl
```

There is no per-case test runner; each `verify*` file is a flat script that prints `OK`/`FAIL` lines and exits non-zero on failure. `verify.mjs`, `verify-curved.mjs` and `verify-nametag.mjs` must run before `verify_stl.py` because they produce the STL artifacts the Python checks read. `EXPECTED` in `verify_stl.py` hard-codes each artifact's radius/thickness — keep it in sync with the parameters in the JS tests.

Optional bundler path (requires `npm install` — registry access needed): `npm run build:vite`, `npm run dev:vite`.

## Build system — important constraints

The primary build is **zero-dependency**. `build.mjs` transpiles TypeScript with Node's built-in `module.stripTypeScriptTypes` (transform mode), rewrites relative imports to add `.js` extensions, and injects a three.js import map (CDN) into `index.html`. Consequences:

- Requires **Node 22.6+** (for `stripTypeScriptTypes`). Tests run via `node --experimental-strip-types`.
- `preview.ts` uses parameter properties (`constructor(private container: ...)`), which need transform mode — do not assume plain type-stripping is enough.
- three.js and `@huggingface/transformers` are never installed locally; both load at runtime from CDN via the import map. Keep bare specifiers in source — the import-map rewrite in `build.mjs` depends on this, so don't convert them to relative paths.
- Relative imports are normally extensionless. A module that **imports another module's values** and is loaded by the headless tests must use an explicit `.ts` extension (e.g. `nametag.ts` → `'./mesh-generator.ts'`), because Node can't resolve extensionless paths; `rewriteImports` in `build.mjs` turns `.ts` into `.js`, and `tsconfig.json` sets `allowImportingTsExtensions`.
- Do **not** add other runtime CDN/script loads. New features use native browser APIs or the two import-map deps (e.g. HEIC decoding uses `createImageBitmap` / `ImageDecoder` / `<img>` fallbacks, not a JS decoder library).
- The build cannot delete `dist/` on some mounts (EPERM); `cleanDist()` falls back to overwriting in place.
- `demo/` holds photos of real prints, copied to `dist/demo/` and listed per shape in `SHAPES[].examples` (`ui.ts`; a "See real-world demo" link opens them full size, nothing loads until clicked). They are public on the site: resize them (~1000 px) and strip all EXIF/GPS before adding (e.g. `sips` HEIC → BMP → JPEG drops metadata and bakes in the rotation).

## Architecture

### Photo → lithophane end-to-end flow

When the user opens a photo file, `main.ts` orchestrates these steps in order:

0. **Input** — "Open photo" (file picker) or, on touch devices only, "Take selfie" (`<input capture="user">`, opens the front camera). Both go through `loadFromInput`.
1. **Decode** — `decodeImageToRgba(file)` draws the image into an offscreen `<canvas>` and reads back raw RGBA pixels into an `Rgba` object (width, height, Uint8ClampedArray). HEIC/HEIF files go through `bitmapForHeic` (Safari native → `ImageDecoder` → `<img>` fallback). The original decoded result is saved as `originalRgba` / `originalBlob` and never mutated.
2. **Crop** (`crop.ts`) — `showCropModal()` is called immediately after decode. The user can drag-select a region (mouse or touch), click "Use Full Image," or cancel. On confirm, `cropRgba()` copies the selected pixel rect into a new `Rgba` and re-encodes it as a PNG `Blob`; both become the active `sourceRgba` / `sourceBlob`. On skip, the originals pass through unchanged. The "Crop" toolbar button calls `openCropModal()` again at any time to re-crop from the original (not the already-cropped image).
3. **Face detection** (`runFaceDetection`) — **Lamp only**: runs in `proceedWithSource` when Lamp is the active shape, or lazily on switching to Lamp (`facesFor` records which source it ran on). `detectFaceRegions()` finds `person` boxes and keeps the top 38% of each as the head region; results are stored normalized in `lastFaceRegions`. Failure or no people → empty list → uniform grid.
4. **Depth estimation** *(optional, AI path)* — if AI Depth is enabled, `estimateDepth(sourceBlob)` is awaited; the result is cached as `lastRawDepth`. Failure silently falls back to the photo path.
5. **Focus maps** — `buildFocusMaps(gridW, gridH)` takes the union bbox of all face regions and builds `colMap` / `rowMap` with `computeFocusMap(..., density 5)`: non-uniform grid → source-coordinate mappings that put 5× more grid cells per unit width inside the face band. `null` when no faces were found.
6. **Luminance derivation** — `deriveLuminance(gridW, gridH, focus)` in `main.ts` picks either the AI or photo path:
   - *AI path*: resample `lastRawDepth` to the grid (`resampleFloat32Bilinear`, or `resampleFloat32Focused` with focus maps), optionally blend with greyscale photo (`depthBlend` slider), then pass through `applyImageParams`.
   - *Photo path*: resample `sourceRgba` to the grid (nearest-neighbor `resampleRgba`, or bilinear `resampleRgbaFocused` with focus maps), then `rgbaToLuminance` (Rec.709 greyscale + `applyImageParams`).
7. **Mesh build** — branches on the active shape (`shapeId` in `main.ts`):
   - *Name tag* (`buildNameTag`): `nameTagLayout(params, photoAspect)` → luminance at the layout's photo grid (no focus maps) → `renderTextMask(name, …)` for the band → `buildNameTagMesh` → `addNameTagFoot` (peel-off bars).
   - *Lamp*: `buildCurvedMesh(lum, params, colMap, rowMap)` builds the panel; `addBaseMesh(...)` appends the stability base.
8. **Preview** — `preview.setMesh(mesh)` hands the geometry to Three.js; `setLightCenter` / `setIsLamp` position the backlight.
9. **Export** — on "Download STL", `meshToBinaryStl(lastMesh, header, vertical)` applies the vertical-orientation transform and writes a binary STL (both shapes print upright). File name: `<name>_nametag.stl` or `<photo>_litho.stl`.

Parameter changes after load are routed through the hot/cold paths (see below) without re-running steps 1–4.

### Pipeline modules

`source image → [face-detector] → [depth-estimator | image-processor] → mesh-generator → stl-writer`, orchestrated by `main.ts`:

1. **`face-detector.ts`** — canvas → head regions in source pixels, via YOLOS-tiny (`Xenova/yolos-tiny`, COCO object detection, Transformers.js). Singleton pipeline, lazy-loaded; threshold 0.35.
2. **`depth-estimator.ts`** *(optional, AI path)* — source Blob → `Luminance` depth map in [0,1] via Depth Anything v2 Small (Transformers.js, runs client-side on WebGPU or WASM). Higher value = closer to camera. A singleton pipeline is lazy-loaded on first use; model weights (~25 MB quantized) are cached by the browser after first download. Output feeds `applyImageParams()` just like the photo path.
3. **`nametag.ts`** — pure name-tag logic. `nameTagLayout` stacks frame | hole | frame | photo | frame | name band | frame inside a rounded rectangle (photo aspect clamped to 0.5–2; band = 1.5 × text height; no band when the name is empty). `nameTagThickness` maps every vertex: photo = lithophane (minZ..maxZ), band background = minZ, letters = maxZ (dark when backlit, raised when front-lit), frame = maxZ. `nameTagMask` gives the outline/hole cell mask; `buildNameTagMesh` / `updateNameTagZ` are the cold/hot paths. `addNameTagFoot` appends the peel-off foot: thin bars (`appendBoxMesh`, `baseTabWidthMm` wide, ~`FOOT_BAR_SPACING_MM` = 8 mm apart) across the straight part of the top edge (the hole end, which the vertical transform puts on the plate), each sticking out `baseExtendMm` front and back and `baseHeightMm` tall, capped at the frame width so it never covers the hole. Each bar touches the tag only on a bar-width × thickness patch so it snaps off by hand. `updateNameTagZ(..., footDepthMm)` also moves every bar's front face when max thickness changes (bars are all vertices after the tag's 2·W·H).
4. **`image-processor.ts`** — RGBA pixels → `Float32Array` luminance buffer in [0,1]. Exports:
   - `rgbaToLuminance(src, p)` — full photo path (grayscale + image ops).
   - `applyImageParams(buf, W, H, p)` — image-adjustment chain only (mirror → invert → brightness → contrast → gamma → smoothing); shared by both the photo path and the AI depth path.
   - `resampleFloat32` (nearest) / `resampleFloat32Bilinear` — float32 depth-map resampling.
   - `computeFocusMap`, `resampleRgbaFocused`, `resampleFloat32Focused` — face-focus non-uniform sampling.
   - `resampleRgba` / `rgbaToGrey` / `decodeImageToRgba` — RGBA helpers.
   - `renderTextMask(text, cols, rows)` — canvas-rasterised text coverage for the name band.
   - `decodeImageToRgba` and `renderTextMask` are the browser-coupled functions.
5. **`mesh-generator.ts`** — luminance buffer → watertight indexed triangle mesh (flat `positions` + `indices`, BufferGeometry-ready). Winding is CCW-outward everywhere.
   - `buildMaskedMesh` — heightmap restricted to a cell mask (front + back quads per included cell, walls on every masked boundary). Used by name tags for rounded corners and the hole. `cleanDiagonalPinches` removes corner-only cell contacts that would make non-manifold vertices.
   - `buildCurvedMesh` — the Lamp (and the removed Curve shape). Front relief grid on an outer cylinder of radius `R + relief`, smooth back grid at radius `R = widthMm / arcRad`, top/bottom walls, and left/right walls for arcs. `arcDeg >= 360` builds a closed tube (Lamp) with no side walls. Optional `colMap`/`rowMap` place columns/rows non-uniformly (column map ignored for the full cylinder).
   - `addBaseMesh` — appends the stability base behind the panel: a bar along the arc in the top `baseHeightMm` strip (mesh `y = maxY`, which becomes the build-plate side in the STL), plus vertical ribs (`baseTabWidthMm` wide, evenly spaced ≥ 30 mm apart). The Lamp gets rings at both ends and no ribs. `baseExtendMm` is the radial depth; 0 disables the base.
   - `updateFrontCurved` — hot-path rewrite of front-grid X/Z.
   - `addBaseMesh` arc branch (ribs) and `buildMesh` / `updateFrontZ` (the original flat rectangle) are no longer reachable from the UI; kept and still covered by the tests.
6. **`stl-writer.ts`** — indexed mesh → binary STL `ArrayBuffer`. Hand-written `DataView` encoder; recomputes face normals from vertex order. Applies a **vertical-orientation transform** at export time (see below). `appendBaseSolidToStl` (a flat box base in STL space) is currently unused.

### Print orientation

Everything exports **upright**. For name tags this gives finer lithophane detail (shading comes from the nozzle's XY path instead of 0.1–0.2 mm layer steps); the peel-off bars keep the 2–3 mm tag from tipping.

The mesh is generated **lying in the XY plane** (X = width/chord, Y = height, Z = thickness/depth toward the viewer; curved panels bulge toward +Z around an axis at `x = 0, z = −R`). The STL writer applies a coordinate transform at export so the file arrives in slicers already standing upright:

```
mesh coords  →  STL coords
(x, y, z)   →  (x, z, maxY − y)
```

Effect: X stays (width); Y becomes thickness (was Z); Z becomes height (was Y, flipped). The panel's top edge (y = maxY in mesh space), where the base bar sits, lands at z = 0 in the STL, on the build plate. Printing vertically produces better lithophane quality because FDM layer lines run parallel to the light-transmission axis rather than across it.

The 3D **preview always shows the mesh orientation** — only the downloaded STL is vertical. The transform determinant is +1, so triangle winding is preserved without any extra adjustment.

### Hot / cold path — the central design idea

`store.ts` partitions parameters into `HOT_KEYS` and `COLD_KEYS` (`asciiStl` is in neither). `main.ts` subscribes a different handler to each set:

- **Hot** (min/max thickness, gamma, brightness, contrast, mirror, invert, smoothing): re-derive luminance and rewrite only the front-grid vertices in place via `updateNameTagZ` (name tag; reuses the cached layout and text mask) or `updateFrontCurved` (lamp) — no mesh rebuild. Instant. Works in both photo mode and AI depth mode (cached raw depth is re-processed via `applyImageParams`).
- **Cold** (width, height, arc angle, resolution, border, base height/depth/rib width, tag name, hole, text size): structural change → debounced (~150ms) full `buildAndShow()`.

Switching shape calls `store.setMany(shape.defaults)`, which fires the cold subscription. `tagName` is deliberately absent from shape defaults so the name survives a shape switch. The store starts on `SHAPES[0].defaults` (Name tag), not just `defaultParams`. Control groups with `shapes: [...]` (Base → Lamp and Name tag) are hidden for other shapes. For name tags the Base sliders size the foot bars; a control can also carry `shapes` (Bar width → Name tag only).

The **AI Depth toggle** (`useDepthAI` in `main.ts`) sits outside the store — it is local state with its own async flow. Switching it on triggers `estimateDepth()` → caches `lastRawDepth` → rebuilds. The `sourceBlob` (original File) is kept alongside `sourceRgba` so the estimator always receives the full-resolution image regardless of the grid resolution setting.

When editing the mesh, **`buildCurvedMesh` and `updateFrontCurved` must produce identical front-grid geometry** (likewise `buildMesh` / `updateFrontZ`). All of them call the shared `reliefZ()` helper — keep it that way, or the hot and cold paths will silently disagree. `verify-curved.mjs` checks this parity, including after `addBaseMesh`.

### Mesh invariants (do not break)

- `reliefZ()` clamps the heightmap's **outermost ring to `minZ` when a border is present**. Without this, a dark edge pixel reaches `maxZ` and, on the flat mesh, coincides with the border's inner-ring vertex → zero-area triangles + welded-but-separate vertices that break manifoldness in slicers. This bug is invisible to index-based checks; only the coordinate-dedup verifier catches it.
- The front grid occupies the **first `W*H` vertices** of the positions buffer (curved: back grid is the next `W*H`). `updateFrontCurved` / `updateFrontZ` rely on this layout, and `addBaseMesh` only appends after it.
- `addBaseMesh` must carry `colMap` / `rowMap` through to the returned mesh: `main.ts` hot-updates `lastMesh` (panel + base) using `lastMesh.colMap`, and a missing map silently moves face-focused columns back to uniform spacing.
- The panel must stay watertight, consistently wound, and a single closed shell: Euler χ = 2 for arcs and hole-less name tags, χ = 0 for the Lamp tube and for a name tag with its hanging hole.
- Masks passed to `buildMaskedMesh` must have no diagonal-only cell contacts (run `cleanDiagonalPinches`); a pinch shows up as an Euler-number mismatch, not as a bad edge.
- The base is a **union of separate closed hexahedra** that overlap/touch the panel and each other (slicers union them). It is not part of the panel's manifold, so its STLs are not fed to `verify_stl.py` (coordinate dedup would weld the touching shells); `verify-curved.mjs` checks each shell by index instead.

### Verification strategy

Two **independent** implementations check the mesh, by design:

- `tests/verify.mjs` / `tests/verify-curved.mjs` — index-based topology checks (share the JS mesh data structures), plus dimension, radius, focus-map, base and hot/cold-parity checks.
- `verify_stl.py` — reads raw STL bytes, dedups vertices by quantized coordinates, re-derives watertightness / winding / degenerate triangles / signed volume / Euler number with NumPy, plus a thickness (flat) or radial-shell (curved) bound.

The Python verifier exists specifically to catch geometry bugs the index-based checks are blind to (e.g. coincident vertices). When changing `mesh-generator.ts`, both must pass — a green JS run alone is not sufficient.

### Preview (`preview.ts`)

Three.js scene with `OrbitControls`, render-on-demand (only renders after a change, not a continuous loop), three render modes (lit / backlit custom `ShaderMaterial` that simulates light transmission through the relief, with adjustable controls / wireframe), view presets, a scale bar, and a triangle-count dims overlay. `setMesh` is the cold path (new geometry); `notifyZUpdated` is the hot path (flags the existing position attribute dirty + recomputes normals).

## Untested surface

`preview.ts`, `main.ts`, `crop.ts`, `renderTextMask`, `depth-estimator.ts`, `face-detector.ts`, and the DOM parts of `image-processor.ts`/`ui.ts` require a real browser and are not covered by the headless suite — they are only syntax-checked by the build. Changes there need manual verification in the browser.

`depth-estimator.ts` and `face-detector.ts` additionally require network access (HuggingFace Hub) for the first model download.
