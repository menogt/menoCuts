import type { DraftDocument, FaceSpot, VideoSegment } from "./types";

/**
 * Reads the answers of YuNet, a small face detector (MIT licence, see public/models/NOTICE.md), and tells where the
 * face of a talking person is on screen. Without browser APIs.
 */

/** The model takes one size only */
export const FACE_INPUT = 640;
const SURE = 0.6;

/** Picture values as the model wants them: blue, green, red, 0..255, one plane each */
export function faceInput(rgba: Uint8ClampedArray): Float32Array<ArrayBuffer> {
  const plane = FACE_INPUT * FACE_INPUT;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    out[i] = rgba[i * 4 + 2];
    out[plane + i] = rgba[i * 4 + 1];
    out[plane * 2 + i] = rgba[i * 4];
  }
  return out;
}

/** The biggest face in a picture that was fitted into the model's square from its top left corner */
export function biggestFace(outputs: Record<string, ArrayLike<number>>, fit: { width: number; height: number }): Omit<FaceSpot, "atUs"> | null {
  let best: { score: number; x: number; y: number; w: number; h: number } | null = null;
  for (const stride of [8, 16, 32]) {
    const [cls, obj, box] = [outputs[`cls_${stride}`], outputs[`obj_${stride}`], outputs[`bbox_${stride}`]];
    if (!cls || !obj || !box) continue;
    const across = FACE_INPUT / stride;
    for (let i = 0; i < across * across; i++) {
      const score = Math.sqrt(Math.max(0, Math.min(1, cls[i])) * Math.max(0, Math.min(1, obj[i])));
      if (score < SURE) continue;
      const w = Math.exp(box[i * 4 + 2]) * stride;
      const h = Math.exp(box[i * 4 + 3]) * stride;
      if (best && w * h * score <= best.w * best.h * best.score) continue;
      best = { score, w, h, x: ((i % across) + box[i * 4]) * stride, y: (Math.floor(i / across) + box[i * 4 + 1]) * stride };
    }
  }
  if (!best) return null;
  const { x, y, w, h } = best;
  return { x: x / fit.width, y: y / fit.height, w: w / fit.width, h: h / fit.height };
}

export interface ScreenFace {
  /** Middle and size in parts of the frame */
  x: number;
  y: number;
  w: number;
  h: number;
}

const FRAME = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 };
export const frameShape = (draft: DraftDocument) => FRAME[draft.aspectRatio];

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

/** The usual place of the face in a stretch of footage. A person who talks moves a little, a title should not */
export function faceIn(faces: FaceSpot[] | undefined, fromUs: number, toUs: number): Omit<FaceSpot, "atUs"> | null {
  if (!faces?.length) return null;
  let near = faces.filter((f) => f.atUs >= fromUs - 400_000 && f.atUs <= toUs + 400_000);
  if (!near.length) {
    const [first] = [...faces].sort((a, b) => Math.abs(a.atUs - fromUs) - Math.abs(b.atUs - fromUs));
    if (Math.abs(first.atUs - fromUs) > 6_000_000) return null;
    near = [first];
  }
  return { x: middle(near.map((f) => f.x)), y: middle(near.map((f) => f.y)), w: middle(near.map((f) => f.w)), h: middle(near.map((f) => f.h)) };
}

/** Where a clip shows the face, before its camera moves: after its crop, its fit, its place and its size */
export function faceOnScreen(draft: DraftDocument, seg: VideoSegment, fromUs: number, toUs: number): ScreenFace | null {
  const media = draft.materials.videos.find((m) => m.id === seg.materialId);
  const rate = seg.sourceRange.durationUs / seg.targetRange.durationUs;
  const source = (us: number) => seg.sourceRange.startUs + (us - seg.targetRange.startUs) * rate;
  const face = faceIn(media?.faces, source(Math.max(fromUs, seg.targetRange.startUs)), source(Math.min(toUs, seg.targetRange.startUs + seg.targetRange.durationUs)));
  if (!face || !media) return null;
  const { left, right, top, bottom } = seg.crop;
  const [keepW, keepH] = [Math.max(0.01, 1 - left - right), Math.max(0.01, 1 - top - bottom)];
  const shape = (media.width * keepW) / (media.height * keepH) / frameShape(draft);
  const fit = seg.fitMode === "cover" ? Math.max(1 / shape, 1) : Math.min(1 / shape, 1);
  const [wide, high] = [shape * fit * seg.scale, fit * seg.scale];
  const x = ((face.x - left) / keepW - 0.5) * (seg.flipH ? -1 : 1);
  return { x: 0.5 + x * wide + seg.xOffset, y: 0.5 + ((face.y - top) / keepH - 0.5) * high + seg.yOffset, w: (face.w / keepW) * wide, h: (face.h / keepH) * high };
}

/**
 * Cuts the footage to the shape of the frame around the face, instead of around its middle. Somebody who stands far
 * away comes closer, as long as the recording is sharp enough for it
 */
export function cropToFace(draft: DraftDocument, seg: VideoSegment): VideoSegment["crop"] | null {
  const media = draft.materials.videos.find((m) => m.id === seg.materialId);
  const face = faceIn(media?.faces, seg.sourceRange.startUs, seg.sourceRange.startUs + seg.sourceRange.durationUs);
  if (!media || !face) return null;
  const shape = media.width / media.height;
  const frame = frameShape(draft);
  const [wide, high] = shape > frame ? [frame / shape, 1] : [1, shape / frame];
  const closer = Math.min(Math.max(1, (GOOD_FACE * high) / face.h), 2, Math.max(1, (media.height * high) / SHARP_ENOUGH));
  if (Math.abs(shape / frame - 1) < 0.02 && closer < 1.15) return null;
  const [keepW, keepH] = [wide / closer, high / closer];
  const from = (at: number, keep: number) => Math.max(0, Math.min(1 - keep, at));
  const left = from(face.x - keepW / 2, keepW);
  // The eyes a third from the top
  const top = from(face.y - keepH * 0.38, keepH);
  return { left, right: 1 - keepW - left, top, bottom: 1 - keepH - top };
}
/** Height of a face in a frame that shows head and shoulders, and the fewest lines of picture that still look sharp */
const [GOOD_FACE, SHARP_ENOUGH] = [0.22, 470];
