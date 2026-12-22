/**
 * Runs the optional AI models (Transformers.js, browser-only): picks where they
 * execute, reports their download, and recovers when the GPU lets us down.
 *
 * WebGPU at half precision takes about a second per photo. The fallback is WASM
 * in a worker: 5-10 s, but the page stays responsive meanwhile.
 *
 * WebGPU is used in Chromium only. WebKit (Safari, and every browser on iOS)
 * runs the same model without an error but returns an almost flat depth map
 * (seen on macOS 26, Transformers.js 3.5.2), so test there before widening this.
 */

let library: Promise<any> | null = null;

/** Transformers.js. Not a static import: the app has to start without it too. */
function transformers(): Promise<any> {
  // @ts-ignore: never installed; the import map in index.html points it at the CDN.
  library ??= import('@huggingface/transformers').catch((err) => { library = null; throw err; });
  return library;
}
transformers().catch(() => {}); // begin loading; a failure is reported once it is needed

/** Shows progress to the user. */
export type Say = (msg: string) => void;

export type Model = {
  task: string;
  id: string;       // Hugging Face repository; public, no token needed
  name: string;     // "Loading <name>…"
  running: string;  // shown while it works
  /**
   * Scale images to this many pixels on the long side. For models whose settings
   * give a shortest and a longest edge: Transformers.js 3.5.2 takes the longest
   * as a target, not a limit, and enlarges every image to it.
   */
  longestEdge?: number;
  /** Scale images to this many pixels on the short side where there is no GPU to use, to save time and memory. */
  sizeWithoutGpu?: number;
};

type Backend = { device: 'webgpu' | 'wasm'; dtype: 'fp16' | 'q8' };
const WASM: Backend = { device: 'wasm', dtype: 'q8' };

let backend: Promise<Backend> | null = null;

async function pickBackend(): Promise<Backend> {
  const { env } = await transformers();
  env.allowLocalModels = false;
  if (navigator.vendor === 'Google Inc.') {
    const adapter = await (navigator as any).gpu?.requestAdapter().catch(() => null);
    const software = adapter?.info?.isFallbackAdapter ?? adapter?.isFallbackAdapter;
    if (adapter?.features.has('shader-f16') && !software) return { device: 'webgpu', dtype: 'fp16' };
  }
  // Must be set before the first model loads; it cannot be switched on later.
  env.backends.onnx.wasm.proxy = true;
  return WASM;
}

/** Progress over all of a model's files, ignoring the tiny config files that finish first. */
function downloadProgress(name: string, say: Say) {
  const files = new Map<string, { loaded: number; total: number }>();
  return (e: { status: string; file: string; loaded: number; total: number }) => {
    if (e.status === 'done' && (files.get(e.file)?.total ?? 0) > 1e6) say(`Starting ${name}…`);
    if (e.status !== 'progress') return;
    files.set(e.file, e);
    let loaded = 0, total = 0;
    for (const f of files.values()) { loaded += f.loaded; total += f.total; }
    if (total < 1e6) return;
    const mb = (bytes: number) => Math.round(bytes / 1e6);
    // Servers that don't send a length report total = loaded.
    say(`Loading ${name}… ${mb(loaded)}${total > loaded ? ` of ${mb(total)}` : ''} MB`);
  };
}

// Everyone in the queue below. A download holds all of them up, whoever it was
// started for, so all are told how far it is.
const waiting = new Set<Say>();
const tellAll: Say = (msg) => { for (const say of waiting) say(msg); };

const loaded = new Map<string, Promise<any>>();

function load(model: Model, on: Backend): Promise<any> {
  let p = loaded.get(model.id);
  if (!p) {
    p = transformers().then(({ pipeline }) => pipeline(
      model.task, model.id, { ...on, progress_callback: downloadProgress(model.name, tellAll) },
    )).then((pipe) => {
      if (model.longestEdge) pipe.processor.image_processor.size = { longest_edge: model.longestEdge };
      if (model.sizeWithoutGpu && on.device === 'wasm') {
        pipe.processor.image_processor.size = { width: model.sizeWithoutGpu, height: model.sizeWithoutGpu };
      }
      return pipe;
    });
    p.catch(() => loaded.delete(model.id)); // so the next attempt downloads again
    loaded.set(model.id, p);
  }
  return p;
}

// One model at a time: the runtime does not support overlapping runs.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Run `model` on `image`. `read` turns the raw output into the result and must
 * throw if it is unusable: a GPU driver can return garbage without an error,
 * and that is then retried on WASM like any other GPU failure.
 */
export function infer<T>(
  model: Model, image: HTMLCanvasElement, options: object, say: Say, read: (output: any) => T,
): Promise<T> {
  const mine: Say = msg => say(msg); // one of its own, in case two jobs share a `say`
  waiting.add(mine);
  const run = async (on: Backend): Promise<T> => {
    const model_ = await load(model, on);
    say(model.running);
    return read(await model_(image, options));
  };
  const job = queue.then(async () => {
    const on = await (backend ??= pickBackend().catch((err) => { backend = null; throw err; }));
    try {
      return await run(on);
    } catch (err) {
      if (on.device === 'wasm') throw err;
      console.warn(`${model.id} failed on WebGPU, retrying on WASM:`, err);
      loaded.clear();
      const result = await run(WASM);
      backend = Promise.resolve(WASM); // it worked, so the GPU was at fault, not the network
      return result;
    }
  });
  queue = job.catch(() => {}).then(() => { waiting.delete(mine); });
  return job;
}
