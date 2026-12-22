/**
 * Person detection via YOLOS-tiny (COCO classes; see ai-runtime.ts for where it
 * runs). Works for frontal, profile and partial-body shots.
 */

import { infer, type Model, type Say } from './ai-runtime';
import { smallCopy } from './image-processor';

// The size the model is meant for: 512 x 683 for a 3:4 photo. Larger is much
// slower (34 s instead of 3 at 1333 px in Safari) and finds fewer people.
const INPUT_PX = 683;

const MODEL: Model = {
  task: 'object-detection',
  id: 'Xenova/yolos-tiny',
  name: 'face model',
  running: 'Looking for faces…',
  longestEdge: INPUT_PX,
};

// The head is taken to be the top 38 % of a detected person.
const HEAD_SHARE = 0.38;

/** A head region, in 0..1 photo coordinates. */
export type FaceRegion = { x: number; y: number; w: number; h: number };

type Detection = { label: string; box: { xmin: number; ymin: number; xmax: number; ymax: number } };

export async function detectFaceRegions(photo: HTMLCanvasElement, say: Say): Promise<FaceRegion[]> {
  const image = smallCopy(photo, INPUT_PX);
  return infer(MODEL, image, { threshold: 0.35 }, say, (found: Detection[]) => found
    .filter(d => d.label === 'person')
    .map(({ box }) => ({
      x: box.xmin / image.width,
      y: box.ymin / image.height,
      w: (box.xmax - box.xmin) / image.width,
      h: (box.ymax - box.ymin) * HEAD_SHARE / image.height,
    })));
}
