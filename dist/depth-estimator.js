import { infer } from './ai-runtime.js';
import { smallCopy, normalizeDepth } from './image-processor.js';
const MODEL = {
    task: 'depth-estimation',
    id: 'onnx-community/depth-anything-v2-small',
    name: 'AI depth model',
    running: 'Estimating depth…',
    sizeWithoutGpu: 392
};
export const INPUT_PX = 1036;
export async function estimateDepth(photo, say) {
    return infer(MODEL, smallCopy(photo, INPUT_PX), {}, say, (output)=>{
        const { data, dims } = output.predicted_depth;
        return normalizeDepth(data, dims[dims.length - 1], dims[dims.length - 2]);
    });
}
