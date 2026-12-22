import { infer } from './ai-runtime.js';
import { smallCopy } from './image-processor.js';
const INPUT_PX = 683;
const MODEL = {
    task: 'object-detection',
    id: 'Xenova/yolos-tiny',
    name: 'face model',
    running: 'Looking for faces…',
    longestEdge: INPUT_PX
};
const HEAD_SHARE = 0.38;
export async function detectFaceRegions(photo, say) {
    const image = smallCopy(photo, INPUT_PX);
    return infer(MODEL, image, {
        threshold: 0.35
    }, say, (found)=>found.filter((d)=>d.label === 'person').map(({ box })=>({
                x: box.xmin / image.width,
                y: box.ymin / image.height,
                w: (box.xmax - box.xmin) / image.width,
                h: (box.ymax - box.ymin) * HEAD_SHARE / image.height
            })));
}
