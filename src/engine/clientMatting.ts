/**
 * Client-side AI subject matting powered by ONNX Runtime Web + quantized IS-Net.
 * Runs 100% in the user's browser (multi-threaded WASM in a worker) with Cache API
 * persistence, so the model downloads once and never incurs GPU server costs.
 */

import { breathe } from "./breathe";
import type { MatteWorkerReply, MatteWorkerRequest } from "./matteWorker";

const ORT_VERSION = "1.31.1";
const ORT_WASM_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
/** The quantized weights give cleaner mattes at 512 than at 1024, and run about 4x faster */
const MODEL_INPUT_SIZE = 512;
const MAX_VIDEO_MATTE_FRAMES = 120;
/** Longest matte side. 120 video frames at 640x360 is ~110 MB of canvas. */
const VIDEO_MATTE_SIZE = 640;
const IMAGE_MATTE_SIZE = 1024;
/** A new keyframe once the busiest quarter of the picture has changed this much in luma */
const KEYFRAME_CHANGE = 0.1;
const MAX_KEYFRAME_GAP_SEC = 0.8;
const CUT_CHANGE = 0.14;

function preprocessToTensor(source: CanvasImageSource, prepCanvas: HTMLCanvasElement): Float32Array {
  const S = MODEL_INPUT_SIZE;
  if (prepCanvas.width !== S || prepCanvas.height !== S) {
    prepCanvas.width = S;
    prepCanvas.height = S;
  }
  const pctx = prepCanvas.getContext("2d", { willReadFrequently: true });
  if (!pctx) throw new Error("Failed to create preprocessing canvas.");
  pctx.clearRect(0, 0, S, S);
  pctx.imageSmoothingQuality = "high";
  pctx.drawImage(source, 0, 0, S, S);

  const img = pctx.getImageData(0, 0, S, S).data;
  const planeSize = S * S;
  const floatData = new Float32Array(3 * planeSize);
  for (let i = 0; i < planeSize; i++) {
    const px = i * 4;
    floatData[i] = img[px] / 255 - 0.5;
    floatData[planeSize + i] = img[px + 1] / 255 - 0.5;
    floatData[planeSize * 2 + i] = img[px + 2] / 255 - 0.5;
  }
  return floatData;
}

export interface ClientMatteOptions {
  signal?: AbortSignal;
  /** Edge softness in matte pixels (default 1) */
  feather?: number;
}

let worker: Worker | null = null;
let abortRunning: (() => void) | null = null;
/** Workers run one inference at a time, so requests queue here */
let queue: Promise<unknown> = Promise.resolve();
let cancelGeneration = 0;

const canceled = () => new DOMException("Matting canceled.", "AbortError");

function stopWorker(): void {
  worker?.terminate();
  worker = null;
}

/** Abort every matting run in progress, including an inference already under way */
export function cancelClientMatting(): void {
  cancelGeneration++;
  abortRunning?.();
}

function cancelCheck(signal?: AbortSignal): () => void {
  const generation = cancelGeneration;
  return () => {
    if (signal?.aborted || generation !== cancelGeneration) throw canceled();
  };
}

/** Leaves cores for the UI and encoder; one thread when the page isn't cross-origin isolated */
function inferenceThreads(): number {
  if (typeof crossOriginIsolated === "undefined" || !crossOriginIsolated) return 1;
  return Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

function runModel(
  tensor: Float32Array,
  checkCancel: () => void,
  signal?: AbortSignal,
  onProgress?: (label: string) => void
): Promise<{ data: Float32Array; ms: number }> {
  const run = () =>
    new Promise<{ data: Float32Array; ms: number }>((resolve, reject) => {
      checkCancel();
      worker ??= new Worker(new URL("./matteWorker.ts", import.meta.url), { type: "module" });
      const w = worker;
      const finish = () => {
        abortRunning = null;
        signal?.removeEventListener("abort", abort);
        w.onmessage = null;
        w.onerror = null;
      };
      // A busy WASM thread can't be interrupted, only discarded
      const abort = () => {
        finish();
        stopWorker();
        reject(canceled());
      };
      const fail = (message: string) => {
        finish();
        stopWorker();
        reject(new Error(message));
      };
      abortRunning = abort;
      signal?.addEventListener("abort", abort);
      w.onmessage = (event: MessageEvent<MatteWorkerReply>) => {
        const msg = event.data;
        if (msg.type === "progress") onProgress?.(msg.label);
        else if (msg.type === "error") fail(msg.message);
        else {
          finish();
          resolve({ data: msg.data, ms: msg.ms });
        }
      };
      w.onerror = (event) => fail(event.message || "The matting worker could not start.");
      const request: MatteWorkerRequest = {
        tensor,
        size: MODEL_INPUT_SIZE,
        threads: inferenceThreads(),
        wasmPaths: ORT_WASM_CDN,
      };
      w.postMessage(request, [tensor.buffer]);
    });
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

/** Min-max normalize the model output and resample it to the matte size, as 0..1 alpha */
function outputToAlpha(
  rawData: ArrayLike<number>,
  outW: number,
  outH: number,
  maskScratch: HTMLCanvasElement
): Float32Array {
  const S = MODEL_INPUT_SIZE;
  const planeSize = S * S;
  if (maskScratch.width !== S || maskScratch.height !== S) {
    maskScratch.width = S;
    maskScratch.height = S;
  }

  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < planeSize; i++) {
    const v = Number(rawData[i]);
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const span = maxV - minV > 1e-5 ? maxV - minV : 1;

  const sctx = maskScratch.getContext("2d");
  if (!sctx) throw new Error("Failed to create matte output canvas.");
  const outImg = sctx.createImageData(S, S);
  const dst = outImg.data;
  for (let i = 0; i < planeSize; i++) {
    const gray = Math.round(Math.max(0, Math.min(1, (Number(rawData[i]) - minV) / span)) * 255);
    const o = i * 4;
    dst[o] = gray;
    dst[o + 1] = gray;
    dst[o + 2] = gray;
    dst[o + 3] = 255;
  }
  sctx.putImageData(outImg, 0, 0);

  const small = document.createElement("canvas");
  small.width = outW;
  small.height = outH;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Failed to create matte output canvas.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(maskScratch, 0, 0, outW, outH);
  const px = ctx.getImageData(0, 0, outW, outH).data;
  const alpha = new Float32Array(outW * outH);
  for (let i = 0; i < alpha.length; i++) alpha[i] = px[i * 4] / 255;
  return alpha;
}

/** 3x3 box blur blended in by `amount`, edges clamped */
function featherAlpha(src: Float32Array, w: number, h: number, amount: number): Float32Array {
  if (amount <= 0) return src;
  let cur = src;
  for (let pass = 0; pass < Math.ceil(amount); pass++) {
    const mix = Math.min(1, amount - pass);
    const out = new Float32Array(cur.length);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 1) * w;
      const y1 = y * w;
      const y2 = Math.min(h - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        const l = x > 0 ? x - 1 : 0;
        const r = x < w - 1 ? x + 1 : x;
        const avg =
          (cur[y0 + l] + cur[y0 + x] + cur[y0 + r] +
            cur[y1 + l] + cur[y1 + x] + cur[y1 + r] +
            cur[y2 + l] + cur[y2 + x] + cur[y2 + r]) / 9;
        out[y1 + x] = cur[y1 + x] + (avg - cur[y1 + x]) * mix;
      }
    }
    cur = out;
  }
  return cur;
}

/** Push the model's soft haze to clean black/white, then soften the edge by `feather` pixels */
function refineAlpha(src: Float32Array, w: number, h: number, feather: number): HTMLCanvasElement {
  const hard = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const t = Math.max(0, Math.min(1, (src[i] - 0.12) / 0.76));
    hard[i] = t * t * (3 - 2 * t);
  }
  const soft = featherAlpha(hard, w, h, feather);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to create matte output canvas.");
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < soft.length; i++) {
    const g = Math.round(soft[i] * 255);
    const o = i * 4;
    img.data[o] = g;
    img.data[o + 1] = g;
    img.data[o + 2] = g;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Tiny luma thumbnail used to spot cuts between sampled frames */
export function lumaSignature(source: CanvasImageSource, canvas: HTMLCanvasElement): Float32Array {
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const sig = new Float32Array(32 * 18);
  if (!ctx) return sig;
  ctx.drawImage(source, 0, 0, 32, 18);
  const d = ctx.getImageData(0, 0, 32, 18).data;
  for (let i = 0; i < sig.length; i++) {
    sig[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
  }
  return sig;
}

export function meanDiff(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / Math.max(1, a.length);
}

/** Mean difference of the quarter that changed most, so a still or black background can't hide motion */
function peakDiff(a: Float32Array, b: Float32Array): number {
  const diffs = a.map((v, i) => Math.abs(v - b[i])).sort();
  const top = diffs.subarray(Math.floor(diffs.length * 0.75));
  return top.reduce((sum, v) => sum + v, 0) / Math.max(1, top.length);
}

function computeMatteDims(sw: number, sh: number, longSide: number): { outW: number; outH: number } {
  const scale = Math.min(1, longSide / Math.max(1, sw, sh));
  return {
    outW: Math.max(64, Math.round(Math.max(1, sw) * scale)),
    outH: Math.max(64, Math.round(Math.max(1, sh) * scale)),
  };
}

/** Generate a single client-side IS-Net grayscale alpha matte canvas for an image clip. */
export async function runClientImageMatte(
  source: CanvasImageSource,
  sw: number,
  sh: number,
  onProgress?: (label: string) => void,
  options: ClientMatteOptions = {}
): Promise<HTMLCanvasElement> {
  const checkCancel = cancelCheck(options.signal);
  onProgress?.("Running IS-Net inference on frame...");
  const tensor = preprocessToTensor(source, document.createElement("canvas"));
  const { data } = await runModel(tensor, checkCancel, options.signal, onProgress);
  checkCancel();
  const { outW, outH } = computeMatteDims(sw, sh, IMAGE_MATTE_SIZE);
  const alpha = outputToAlpha(data, outW, outH, document.createElement("canvas"));
  return refineAlpha(alpha, outW, outH, options.feather ?? 1);
}

/** Sample indices worth running the model on: both sides of each cut, then wherever the picture moves */
function pickKeyframes(sigs: Float32Array[], cuts: boolean[], maxGap: number): number[] {
  const keys = [0];
  for (let i = 1; i < sigs.length; i++) {
    const last = keys[keys.length - 1];
    const cutHere = cuts[i - 1];
    const cutNext = i < sigs.length - 1 && cuts[i];
    const moved = peakDiff(sigs[i], sigs[last]) > KEYFRAME_CHANGE;
    if (cutHere || cutNext || moved || i - last >= maxGap || i === sigs.length - 1) keys.push(i);
  }
  return keys;
}

/**
 * Sample frames across a video clip range and generate grayscale IS-Net alpha mattes
 * inside the browser. The model runs on keyframes only; the samples between them are
 * interpolated. Caps total sampled frames to 120 to stay responsive and avoid OOM.
 */
export async function runClientVideoMatte(
  materialId: string,
  startSec: number,
  durationSec: number,
  sampleFps: number,
  seekFn: (
    matId: string,
    targetSec: number
  ) => Promise<{ source: CanvasImageSource; width: number; height: number } | null>,
  onProgress?: (label: string) => void,
  options: ClientMatteOptions = {}
): Promise<{ startSec: number; fps: number; frames: HTMLCanvasElement[]; breaks: boolean[] }> {
  const checkCancel = cancelCheck(options.signal);
  const safeDur = Math.max(0.2, durationSec);
  const effectiveFps = Math.max(1, Math.min(sampleFps, MAX_VIDEO_MATTE_FRAMES / safeDur));
  const totalFrames = Math.max(1, Math.min(MAX_VIDEO_MATTE_FRAMES, Math.ceil(safeDur * effectiveFps)));
  const feather = options.feather ?? 1;
  const timeOf = (i: number) => startSec + i / effectiveFps;
  const read = async (i: number) => {
    checkCancel();
    try {
      return await seekFn(materialId, timeOf(i));
    } catch {
      return null;
    }
  };

  // Pass 1: cheap thumbnails of every sample to find cuts and motion
  const sigCanvas = document.createElement("canvas");
  const sigs: Float32Array[] = [];
  let outW = 0;
  let outH = 0;
  for (let i = 0; i < totalFrames; i++) {
    onProgress?.(`Analysing motion ${i + 1} / ${totalFrames}...`);
    const frame = await read(i);
    if (frame && !outW) ({ outW, outH } = computeMatteDims(frame.width, frame.height, VIDEO_MATTE_SIZE));
    // An unreadable sample repeats its neighbour so indices stay aligned with time
    sigs.push(frame ? lumaSignature(frame.source, sigCanvas) : (sigs[i - 1] ?? new Float32Array(32 * 18)));
  }
  if (!outW) throw new Error("Could not read frames from the selected video clip.");

  const cuts = sigs.slice(1).map((sig, i) => meanDiff(sigs[i], sig) > CUT_CHANGE);
  const keys = pickKeyframes(sigs, cuts, Math.max(2, Math.round(effectiveFps * MAX_KEYFRAME_GAP_SEC)));

  // Pass 2: the model, on keyframes only
  const prepCanvas = document.createElement("canvas");
  const maskScratch = document.createElement("canvas");
  const alphas = new Map<number, Float32Array>();
  let spentMs = 0;
  let timed = 0;
  for (let k = 0; k < keys.length; k++) {
    const left = timed ? ` (about ${Math.ceil(((spentMs / timed) * (keys.length - k)) / 1000)} s left)` : "";
    const label = `Matting keyframe ${k + 1} / ${keys.length}${left}...`;
    onProgress?.(label);
    const frame = await read(keys[k]);
    if (!frame) continue;
    const tensor = preprocessToTensor(frame.source, prepCanvas);
    // Only inference time counts towards the estimate, not model download or session start
    const { data, ms } = await runModel(tensor, checkCancel, options.signal, onProgress);
    spentMs += ms;
    timed++;
    alphas.set(keys[k], outputToAlpha(data, outW, outH, maskScratch));
  }
  checkCancel();
  if (alphas.size === 0) throw new Error("Could not read frames from the selected video clip.");

  // Pass 3: fill every sample, cross-fading keyframes by how far the picture has travelled
  const solved = keys.filter((k) => alphas.has(k));
  const travel = [0];
  for (let i = 1; i < totalFrames; i++) travel.push(travel[i - 1] + meanDiff(sigs[i - 1], sigs[i]) + 1e-4);
  const sameShot = (a: number, b: number) => !cuts.slice(Math.min(a, b), Math.max(a, b)).some(Boolean);

  const frames: HTMLCanvasElement[] = [];
  const breaks: boolean[] = [];
  const mixed = new Float32Array(outW * outH);
  for (let i = 0; i < totalFrames; i++) {
    let before: number | undefined;
    let after: number | undefined;
    for (const k of solved) {
      if (k <= i && sameShot(k, i)) before = k;
      if (k >= i && sameShot(i, k)) {
        after = k;
        break;
      }
    }
    // A shot with no solved keyframe borrows the nearest one
    const a = before ?? after ?? solved.reduce((p, k) => (Math.abs(k - i) < Math.abs(p - i) ? k : p));
    const b = after ?? a;
    const from = alphas.get(a)!;
    const to = alphas.get(b)!;
    const t = b > a ? (travel[i] - travel[a]) / (travel[b] - travel[a]) : 0;
    for (let p = 0; p < mixed.length; p++) mixed[p] = from[p] + (to[p] - from[p]) * t;
    frames.push(refineAlpha(mixed, outW, outH, feather));
    // Playback may blend neighbouring samples except across a cut
    if (i < totalFrames - 1) breaks.push(cuts[i]);
    await breathe();
  }

  return { startSec, fps: effectiveFps, frames, breaks };
}
