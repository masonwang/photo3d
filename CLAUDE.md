# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A from-scratch photo → lithophane converter. A browser app that turns a photo into a print-ready binary STL: pixel brightness, mixed with AI-estimated depth, becomes relief height. Five shapes ship, picked from the Shape dropdown (`SHAPES` in `ui.ts`):

- **Name tag** (default) — a selfie lithophane with the person's name in raised letters and a hanging hole; printed upright on peel-off foot bars.
- **Night light** — a bent panel on its own foot, to stand in front of a small LED.
- **Tealight cover** and **Lamp** — full 360° cylinders. The photo is repeated around them as often as it takes to keep them printable.
- **Box lamp** — four walls with solid corner posts and up to four photos, one per side.

All pipeline logic is hand-written; Three.js is used **only** for the 3D preview; Transformers.js is used **only** for the optional AI models (depth estimation and face detection).

Deployed to GitHub Pages at `mdxus.com` (on every push to `main`, `.github/workflows/deploy.yml` runs the type check and all tests, then `npm run build`, and publishes `dist/`; if anything fails, the site stays as it is). `dist/` is also tracked in git, so commit it along with `src/`.

## Commands

```bash
npm start          # build dist/ then serve at http://localhost:5173
npm run build      # transpile src/*.ts -> dist/*.js (zero-dependency, via build.mjs)
npm run serve      # static-serve dist/ (serve.mjs, default port 5173; pass a port arg)
npm test           # full verification suite (engine + mesh/STL + independent NumPy)
npx tsc --noEmit   # type check; the build itself only strips types (needs npm install)
```

Running one test layer:

```bash
node --experimental-strip-types tests/verify-engine.mjs   # store + image-processor units (tone, sampling, focus maps, smoothing)
node --experimental-strip-types tests/verify.mjs          # flat buildMesh + STL + integration; writes tests/test_*border.stl, test_integration.stl
node --experimental-strip-types tests/verify-curved.mjs   # curved walls: layout, mesh, base, which way up it prints, print time, hot/cold parity; writes tests/test_curved*.stl, test_lamp*.stl
node --experimental-strip-types tests/verify-nametag.mjs  # name-tag layout, masked mesh (hole), zones, parity, foot, STL; writes tests/test_nametag*.stl
node --experimental-strip-types tests/verify-box.mjs      # box lamp: layout, shell, every photo on its own side, parity, end rings, print time; writes tests/test_box.stl
python3 verify_stl.py                                     # independent geometry checks on tests/*.stl
```

There is no per-case test runner; each `verify*` file is a flat script that prints `OK`/`FAIL` lines and exits non-zero on failure. The five `.mjs` files don't depend on each other, so they can run at the same time. All but `verify-engine.mjs` must run before `verify_stl.py` because they produce the STL artifacts the Python checks read. `EXPECTED` in `verify_stl.py` hard-codes each artifact's radius/thickness — keep it in sync with the parameters in the JS tests.

Optional bundler path (requires `npm install` — registry access needed): `npm run build:vite`, `npm run dev:vite`. It writes to `dist/` too and leaves out `demo/`, so run `npm run build` again before committing.

## Build system — important constraints

The primary build is **zero-dependency**. `build.mjs` transpiles TypeScript with Node's built-in `module.stripTypeScriptTypes` (transform mode), rewrites relative imports to add `.js` extensions, and injects a three.js import map (CDN) into `index.html`. Consequences:

- Requires **Node 22.6+** (for `stripTypeScriptTypes`). Tests run via `node --experimental-strip-types`.
- `preview.ts` uses parameter properties (`constructor(private container: ...)`), which need transform mode — do not assume plain type-stripping is enough.
- three.js and `@huggingface/transformers` load at runtime from CDN via the import map. Keep bare specifiers in source — the import-map rewrite in `build.mjs` depends on this, so don't convert them to relative paths. `vite.config.ts` repeats the Transformers.js URL; keep the versions the same.
- Transformers.js is imported **dynamically** (`ai-runtime.ts`), so the app also starts when the CDN is blocked. A static import anywhere would undo that.
- Relative imports are normally extensionless. A module that **imports another module's values** and is loaded by the headless tests must use an explicit `.ts` extension (e.g. `lamp.ts` → `'./mesh-generator.ts'`), because Node can't resolve extensionless paths; `rewriteImports` in `build.mjs` turns `.ts` into `.js`, and `tsconfig.json` sets `allowImportingTsExtensions`.
- Do **not** add other runtime CDN/script loads. New features use native browser APIs or the two import-map deps (e.g. HEIC decoding uses `createImageBitmap` / `ImageDecoder` / `<img>` fallbacks, not a JS decoder library).
- The build cannot delete `dist/` on some mounts (EPERM); `cleanDist()` falls back to overwriting in place. Otherwise it empties `dist/` first, including files it didn't make.
- `demo/` holds photos of real prints, copied to `dist/demo/` and listed per shape in `SHAPES[].examples` (`ui.ts`; a "See real-world demo" link opens them full size, nothing loads until clicked). They are public on the site: resize them (~1000 px) and strip all EXIF/GPS before adding (e.g. `sips` HEIC → BMP → JPEG drops metadata and bakes in the rotation).

## Architecture

### Photo → lithophane end-to-end flow

`main.ts` orchestrates:

1. **Input** — "Open photo", drop, paste, or on touch devices "Take selfie" (`<input capture="user">`). All go through `openFiles`; opening another photo meanwhile makes the older one give up (`openRun`).
2. **Decode** — `decodePhoto(file)` → canvas, scaled down to 12.5 MP (a bigger one reads back blank on iOS). HEIC/HEIF goes through `bitmapForHeic` (Safari native → `ImageDecoder` → `<img>` fallback).
3. **Crop** — `chooseCrop(photo, initial)` (`crop.ts`) resolves to an area, or `null` if cancelled, in which case whatever was open stays open.
4. **First model** — `takePhoto` keeps what is needed of the photo, and `usePhotos` builds from that alone, so there is something to look at within a second.
5. **AI** — `updateAi()` fetches what the photos in use, the shape and the settings need: depth if AI Depth is on, faces for all shapes but the name tag. Results are remembered per photo (`oncePerPhoto`), the model is rebuilt once for every photo, and only the latest call counts (`aiRun`). If depth fails, the photo-only relief stays and a message says so; without faces the grid is even.
6. **Layout** — `nameTagLayout`, `lampLayout` or `boxLayout` decides the print grid and which photo position (0..1) every column and row shows.
7. **Relief** — `samplePhoto` samples photo and depth on that grid (`resample`, then `repeatColumns`); `toRelief` evens out the photo's tones (`autoTone`), mixes in the depth (`reliefBrightness`) and applies the Image settings (`applyImageParams`).
8. **Mesh** — `buildNameTagMesh` + `addNameTagFoot`, `buildCurvedMesh` + `addBaseMesh`, or `buildBoxMesh` + `addBoxRings`. The result is a `Model` (`shown`), which knows how to update its own relief (`updateRelief`).
9. **Preview and readout** — `preview.setMesh(...)`; `showInfo()` writes size, print time and file size, and warns when it is too big for common printers or the resolution was capped.
10. **Export** — `meshToBinaryStl(mesh, header, shape.standsOn)`. File name: `<name or photo>_<shape id>.stl`.

### The photos

`photos` in `main.ts` has a slot for each side of the box lamp, in the order of `SIDES`. The other shapes use the first. `photoOn(i)` is what a side shows: a side without a photo of its own shows the front's. "Open photo", "Take selfie", "Redo crop", drop and paste work on the selected side (`side`), and the thumbnails (`mountSides` in `ui.ts`) select it. With the box lamp, several files can be opened at once: they go on the sides from the selected one on, without the crop dialog.

iPhones close a tab that takes around 1 GB, so a `Photo` holds little: the greys of the area in use (`greyArea`, at most `MAX_USED_PIXELS`), a small colour copy for the AI, and the `File`. "Redo crop" decodes the file again instead of keeping 50 MB per photo around. Canvases are emptied as soon as they are done with (`releaseCanvas`).

### Which way the relief goes

`reliefBrightness` returns 1 = thin (lets light through), 0 = thick. The photo's bright parts are thin, so the lit print shows the photo itself. The AI depth runs the other way: near parts are thick, so the subject stands out. The two therefore have **separate switches**, `invert` (photo) and `nearThin` (depth): one switch for both turned either the photo or the depth into its negative. `depthMix` (default 0.35) is the depth's share; much more hides the photo's detail.

Everything thick is black when lit, so a dark photo would print as a black mass. `autoTone` ("Auto brightness", on by default) spreads each photo over the full range and lifts the middle tones of dark ones; photos that are fine hardly change. It works on one photo at a time, which also makes the sides of a box lamp match.

### Pipeline modules

1. **`ai-runtime.ts`** — loads and runs the AI models: `infer(model, image, options, say, read)`. WebGPU fp16 in Chromium, otherwise WASM q8 in a worker (5–10 s, page stays responsive; `Model.sizeWithoutGpu` gives it smaller images, which halves the time and changes the relief by 0.02 mm). A result that `read` rejects on WebGPU is retried on WASM. Runs are queued, since the runtime can't overlap them. Two traps:
   - **WebKit's WebGPU** (Safari, every iOS browser) runs the depth model without an error but returns an almost flat map (seen on macOS 26), so it is not used there.
   - Transformers.js 3.5.2 treats a processor's `longest_edge` as a target and **enlarges every image to it**. `Model.longestEdge` overrides that; without it the face model takes 34 s instead of 3 in Safari and finds fewer people.
2. **`depth-estimator.ts`** — Depth Anything v2 Small → `Luminance` in [0,1], higher = closer. `normalizeDepth` throws on a flat or broken map.
3. **`face-detector.ts`** — YOLOS-tiny (`Xenova/yolos-tiny`, COCO classes) → the top 38 % of every `person` box, in 0..1 photo coordinates.
4. **`image-processor.ts`** — everything on pixel buffers. `decodePhoto`, `greyArea`, `smallCopy` and `renderTextMask` need a browser; the rest is pure.
   - `resample(src, w, h, colMap, rowMap)` is the only sampler: every sample is the average of the source area nearest to it (one pixel per grid point printed as speckle), or linear interpolation where the grid is finer than the photo. The maps give each column's/row's position in the photo, so it serves even, face-focused and trimmed grids alike.
   - `computeFocusMap` (grid lines closer together on faces), `coverWindow` (trim a photo to a shape without stretching), `evenMap`, `repeatColumns`.
   - `applyImageParams(buf, W, H, p)` — mirror → brightness → contrast → gamma → smoothing. For one photo at a time: on all four sides of a box lamp together, it would mirror and blur them into each other.
5. **`lamp.ts`** — `lampLayout`, pure: grid, face focus, trimming and repeats for all curved shapes. `copies` = times the photo goes round a cylinder; 0 = auto: as few as keep it under `fitHeightMm`, or, with a set height, whatever trims the photo least. (Once around, a portrait photo makes a 100 mm lamp 420 mm tall.) The middle of a photo always faces front. Panels show it once. Faces get finer detail from **extra** grid lines (`faceMap`: `FACE_LINES` = an eighth more in both directions, at most twice as close on a face), never from the rest of the photo, which keeps the set resolution. Before, a fixed number of lines was packed 5× closer on faces, and with several people in the photo everything around them printed as a blur, at a quarter of the resolution. `faceMap`, `placePhoto` (trim to shape around the faces) and `samplePositions` do the same for the box lamp.
6. **`box.ts`** — the box lamp, pure. `boxLayout` lays out one photo per side; `widthMm` is the **inside** width. All sides share one grid; its rows are closer together from the highest face on any side to the lowest. `buildBoxMesh` / `updateBoxRelief` are the cold/hot paths, and the first calls the second, so they cannot disagree. The outside is one grid that runs right round, which makes the box a tube like a lamp (`wallTriangles`). A solid post of `maxZ` × `maxZ` fills every corner, so that neighbouring reliefs never meet. `addBoxRings` puts a ring inside both ends.
7. **`nametag.ts`** — pure name-tag logic. `nameTagLayout` stacks frame | hole | frame | photo | frame | name band | frame inside a rounded rectangle (photo aspect clamped to 0.5–2; band = 1.5 × text height; no band when the name is empty). `nameTagThickness` maps every vertex: photo = lithophane (minZ..maxZ), band background = minZ, letters = maxZ (dark when backlit, raised when front-lit), frame = maxZ. `nameTagMask` gives the outline/hole cell mask; `buildNameTagMesh` / `updateNameTagZ` are the cold/hot paths. `addNameTagFoot` appends the peel-off foot: thin bars (`appendBoxMesh`, `baseTabWidthMm` wide, ~8 mm apart) across the straight part of the top edge (the hole end, which goes on the plate), each sticking out `baseExtendMm` front and back and `baseHeightMm` tall, capped at the frame width so it never covers the hole. Each bar touches the tag only on a bar-width × thickness patch so it snaps off by hand. `updateNameTagZ(..., footDepthMm)` also moves every bar's front face when max thickness changes (bars are all vertices after the tag's 2·W·H).
8. **`mesh-generator.ts`** — relief buffer → watertight indexed triangle mesh (flat `positions` + `indices`, BufferGeometry-ready). Winding is CCW-outward everywhere.
   - `buildCurvedMesh` — front relief grid on an outer cylinder of radius `R + relief`, smooth back at `R = widthMm / arcRad`. `arcDeg >= 360` builds a closed tube, whose inner wall is just its two end rings (it is straight from top to bottom; this halves the STL). `colMap`/`rowMap` place columns and rows: pass the ones that sampled the photo, or the picture is distorted.
   - `addBaseMesh` — cylinder: a ring inside both ends (`endRings`). They slope at 45° towards the middle, because one of them is at the top of the print, where a flat ledge would need supports. Panel: a foot along the bottom edge that sticks out `baseDepthMm` in front and behind, or it would tip over; plus optional ribs (`ribWidthMm` 0 = none, as in the app: they show as dark lines when lit). Each part is one swept closed solid (`sweep`, `appendSolids`).
   - `buildMaskedMesh` — heightmap restricted to a cell mask (front + back quads per included cell, walls on every masked boundary). Used by name tags for rounded corners and the hole. `cleanDiagonalPinches` removes corner-only cell contacts that would make non-manifold vertices.
   - `capResolution` / `MAX_TRIANGLES` — the layouts lower the resolution above 5 M triangles (a 250 MB STL); the sliders alone could ask for twenty times that.
   - `updateFrontCurved` — hot-path rewrite of front-grid X/Z.
   - `buildMesh` (the original flat rectangle) and the ribs are not reachable from the UI; kept and still covered by the tests. `updateFrontZ`, its hot path, is unused and untested.
9. **`print-time.ts`** — rough print time: `measure(mesh, R, square)` gives height, volume and how much surface faces sideways (how far the nozzle goes in and out per layer), `printHours` turns that into hours on a fast and an ordinary printer. A busy photo takes up to twice as long as a calm one, so size alone won't do. The factors are fitted to a slicer's numbers for 16 of this app's models at 0.16 mm layers, solid, 0.4 mm nozzle; the numbers are in `verify-curved.mjs`, and those of box lamps, which weren't used for the fit, in `verify-box.mjs`. To recalibrate, slice exported STLs and refit.
10. **`stl-writer.ts`** — indexed mesh → binary STL `ArrayBuffer`. Hand-written `DataView` encoder; recomputes face normals from vertex order; turns the model upright (see below). `appendBaseSolidToStl` (a flat box base in STL space) is currently unused.

### Print orientation

Everything exports **upright**. This gives finer lithophane detail (shading comes from the nozzle's XY path instead of 0.1–0.2 mm layer steps); the feet keep thin walls from tipping.

The mesh is generated **lying in the XY plane** (X = width/chord, Y = height, Z = thickness/depth toward the viewer; curved walls bulge toward +Z around an axis at `x = 0, z = −R`; the box lamp's axis is at `z = −widthMm / 2`, with its front on the +Z side). The STL writer turns it, with the edge named by `Shape.standsOn` on the build plate:

```
'top' edge down     (x, y, z)  →  (x,  z, maxY − y)    name tag (its hole end is the straight one), cylinders, box lamp
'bottom' edge down  (x, y, z)  →  (x, −z, y − minY)    night light (its foot is there)
```

Both are rotations (determinant +1), so triangle winding is preserved. The 3D **preview always shows the mesh orientation** — only the downloaded STL is turned.

### Hot / cold path — the central design idea

`store.ts` partitions all parameters into `HOT_KEYS` and `COLD_KEYS`. `main.ts` subscribes a different handler to each set (cold first, so that a change with keys of both kinds never updates a mesh that no longer fits):

- **Hot** (min/max thickness, depth mix, near/far, auto brightness, gamma, brightness, contrast, invert, smoothing): redo the relief from the kept `samples` and rewrite only the front-grid vertices in place, via `updateNameTagZ`, `updateFrontCurved` or `updateBoxRelief` — no mesh rebuild. The readout follows once the slider rests, because measuring a lamp takes a moment.
- **Cold** (everything that changes the grid or the outline, including `mirror`, which moves the face-focused columns): debounced (~150 ms) full `buildAndShow()`. The view stays where it is.

Switching shape sets the new shape's defaults, which fires the cold subscription. The keys of `LOOK` (Image and AI Depth settings) are left alone, because they suit the photo, not the shape; "Reset to defaults" sets them, too. `tagName` is deliberately absent from shape defaults so the name survives a shape switch. The store starts on `SHAPES[0].defaults`, not just `defaultParams`. Every shape's defaults must set all keys its layout reads, or it inherits the previous shape's value. Control groups and single controls can carry `shapes: [...]` to show only for those. Cylinders store their circumference in `widthMm`; the slider shows the diameter.

The **AI Depth toggle** (`useDepthAI` in `main.ts`) sits outside the store — it is local state with its own async flow.

When editing the mesh, **`buildCurvedMesh` and `updateFrontCurved` must produce identical front-grid geometry** (likewise `buildMesh` / `updateFrontZ`). All of them call the shared `reliefZ()` and `columnAngles()` helpers — keep it that way, or the hot and cold paths will silently disagree. `verify-curved.mjs` checks this parity, including after `addBaseMesh`.

### Mesh invariants (do not break)

- `reliefZ()` clamps the heightmap's **outermost ring to `minZ` when a border is present**. Without this, a dark edge pixel reaches `maxZ` and, on the flat mesh, coincides with the border's inner-ring vertex → zero-area triangles + welded-but-separate vertices that break manifoldness in slicers. This bug is invisible to index-based checks; only the coordinate-dedup verifier catches it.
- The box lamp's picture ends one grid step before the posts, for the same reason: a dark pixel right at a post would land on the post's edge.
- The front grid occupies the **first `W*H` vertices** of the positions buffer (panels: the back grid is the next `W*H`; cylinders and the box lamp: the inner wall's `2*W`). The hot paths and the preview rely on this layout, and `addBaseMesh` / `addBoxRings` only append after it.
- `addBaseMesh` must carry `colMap` / `rowMap` through to the returned mesh: `main.ts` hot-updates using `mesh.colMap`, and a missing map silently moves face-focused columns back to uniform spacing.
- On a closed cylinder column `W` would be column 0 again, so column maps stop one step short of 1 (`wrap` in `computeFocusMap`). `buildCurvedMesh` refuses a map that doesn't.
- The wall must stay watertight, consistently wound, and a single closed shell: Euler χ = 2 for panels and hole-less name tags, χ = 0 for cylinders, the box lamp and a name tag with its hanging hole.
- Masks passed to `buildMaskedMesh` must have no diagonal-only cell contacts (run `cleanDiagonalPinches`); a pinch shows up as an Euler-number mismatch, not as a bad edge.
- The base is a **set of separate closed solids** that overlap/touch the wall (slicers union them). It is not part of the wall's manifold, so its STLs are not fed to `verify_stl.py` (coordinate dedup would weld the touching shells); `verify-curved.mjs` and `verify-box.mjs` check each shell by index instead.

### Verification strategy

Two **independent** implementations check the mesh, by design:

- `tests/verify.mjs` / `tests/verify-curved.mjs` / `tests/verify-nametag.mjs` / `tests/verify-box.mjs` — index-based topology checks (share the JS mesh data structures), plus dimensions, hot/cold parity, and whether the picture ends up where it should: a dark square in a test photo must come out square, in the right place, for faces, mirroring, set heights, repeats and all sides of the box lamp.
- `verify_stl.py` — reads raw STL bytes, dedups vertices by quantized coordinates, re-derives watertightness / winding / degenerate triangles / signed volume / Euler number with NumPy, plus a thickness (flat) or shell (curved, box lamp) bound.

The Python verifier exists specifically to catch geometry bugs the index-based checks are blind to (e.g. coincident vertices). When changing `mesh-generator.ts`, both must pass — a green JS run alone is not sufficient.

### Preview (`preview.ts`)

Three.js scene with `OrbitControls`, three render modes (lit / backlit custom `ShaderMaterial` that simulates light transmission through the relief, with adjustable controls / wireframe), view presets and a scale bar, which moves to the side that faces the camera.

- `setMesh(mesh, lamp, keepView)` is the cold path; `lamp` (inner radius, bulb height, square or round) is set for lamps and panels and makes the shader measure thickness from the inner wall. Name tags carry an `aThickness` attribute instead. `notifyZUpdated` is the hot path (flags the positions dirty, redoes normals and thickness). Normals are computed here, not by three.js, which took most of a second on a lamp.
- **Nothing is drawn unless something changed.** `requestRender` asks for one frame; there is no loop, so an open page uses no power. Anything that changes the picture has to call it, also after a lost WebGL context (phones drop it in the background).
- **The model has to fit between the controls**, which cover much of the picture on a phone. `applyPreset` finds the distance at which its outline (rims and scale label) fits into the free part of the pane (`freeHeight`), and shifts the picture there with `setViewOffset`. `layOut` repeats that when the pane or the controls change size, unless the user has turned the model.

## Untested surface

`preview.ts`, `main.ts`, `crop.ts`, `ui.ts`, `ai-runtime.ts`, `depth-estimator.ts`, `face-detector.ts` and the browser-only functions of `image-processor.ts` are not covered by the headless suite — only syntax-checked by the build and type-checked by `tsc`. Changes there need manual verification in the browser, in Chromium **and** WebKit: they run the AI models differently.

`ai-runtime.ts` additionally requires network access (HuggingFace Hub) for the first model download: about 50 MB for depth on WebGPU, 27 MB on WASM, 10–13 MB for faces.
