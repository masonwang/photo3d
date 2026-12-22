let library = null;
function transformers() {
    library ??= import('@huggingface/transformers').catch((err)=>{
        library = null;
        throw err;
    });
    return library;
}
transformers().catch(()=>{});
const WASM = {
    device: 'wasm',
    dtype: 'q8'
};
let backend = null;
async function pickBackend() {
    const { env } = await transformers();
    env.allowLocalModels = false;
    if (navigator.vendor === 'Google Inc.') {
        const adapter = await navigator.gpu?.requestAdapter().catch(()=>null);
        const software = adapter?.info?.isFallbackAdapter ?? adapter?.isFallbackAdapter;
        if (adapter?.features.has('shader-f16') && !software) return {
            device: 'webgpu',
            dtype: 'fp16'
        };
    }
    env.backends.onnx.wasm.proxy = true;
    return WASM;
}
function downloadProgress(name, say) {
    const files = new Map();
    return (e)=>{
        if (e.status === 'done' && (files.get(e.file)?.total ?? 0) > 1e6) say(`Starting ${name}…`);
        if (e.status !== 'progress') return;
        files.set(e.file, e);
        let loaded = 0, total = 0;
        for (const f of files.values()){
            loaded += f.loaded;
            total += f.total;
        }
        if (total < 1e6) return;
        const mb = (bytes)=>Math.round(bytes / 1e6);
        say(`Loading ${name}… ${mb(loaded)}${total > loaded ? ` of ${mb(total)}` : ''} MB`);
    };
}
const waiting = new Set();
const tellAll = (msg)=>{
    for (const say of waiting)say(msg);
};
const loaded = new Map();
function load(model, on) {
    let p = loaded.get(model.id);
    if (!p) {
        p = transformers().then(({ pipeline })=>pipeline(model.task, model.id, {
                ...on,
                progress_callback: downloadProgress(model.name, tellAll)
            })).then((pipe)=>{
            if (model.longestEdge) pipe.processor.image_processor.size = {
                longest_edge: model.longestEdge
            };
            if (model.sizeWithoutGpu && on.device === 'wasm') {
                pipe.processor.image_processor.size = {
                    width: model.sizeWithoutGpu,
                    height: model.sizeWithoutGpu
                };
            }
            return pipe;
        });
        p.catch(()=>loaded.delete(model.id));
        loaded.set(model.id, p);
    }
    return p;
}
let queue = Promise.resolve();
export function infer(model, image, options, say, read) {
    const mine = (msg)=>say(msg);
    waiting.add(mine);
    const run = async (on)=>{
        const model_ = await load(model, on);
        say(model.running);
        return read(await model_(image, options));
    };
    const job = queue.then(async ()=>{
        const on = await (backend ??= pickBackend().catch((err)=>{
            backend = null;
            throw err;
        }));
        try {
            return await run(on);
        } catch (err) {
            if (on.device === 'wasm') throw err;
            console.warn(`${model.id} failed on WebGPU, retrying on WASM:`, err);
            loaded.clear();
            const result = await run(WASM);
            backend = Promise.resolve(WASM);
            return result;
        }
    });
    queue = job.catch(()=>{}).then(()=>{
        waiting.delete(mine);
    });
    return job;
}
