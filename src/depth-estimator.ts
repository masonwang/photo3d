/**
 * AI depth estimation via Depth Anything V2 Small (see ai-runtime.ts for where
 * it runs). The download is ~50 MB for WebGPU or ~27 MB for WASM, cached by the
 * browser afterwards.
 */

import { infer, type Model, type Say } from './ai-runtime';
import { smallCopy, normalizeDepth, type Luminance } from './image-processor';

const MODEL: Model = {
  task: 'depth-estimation',
  id: 'onnx-community/depth-anything-v2-small',
  name: 'AI depth model',
  running: 'Estimating depth…',
  // 5 s instead of 11 in Safari. The relief differs by 0.02 mm on average.
  sizeWithoutGpu: 392,
};

// The model itself works at 518 px on the short side with a GPU; its output is scaled back
// to the size of the image it is given, so a full-size photo only costs time.
export const INPUT_PX = 1036;

/** Depth of a photo in [0,1]; higher = closer to the camera. */
export async function estimateDepth(photo: HTMLCanvasElement, say: Say): Promise<Luminance> {
  return infer(MODEL, smallCopy(photo, INPUT_PX), {}, say, (output) => {
    const { data, dims } = output.predicted_depth as { data: Float32Array; dims: number[] };
    return normalizeDepth(data, dims[dims.length - 1], dims[dims.length - 2]);
  });
}
