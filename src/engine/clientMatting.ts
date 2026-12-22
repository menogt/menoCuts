/**
 * Client-side AI subject matting powered by ONNX Runtime Web + quantized IS-Net.
 * Runs 100% in the user's browser (WebGPU with WASM fallback) with Cache API persistence
 * so the model downloads once and never incurs GPU server costs.
 */

const ORT_VERSION = "1.31.1";
const ORT_WASM_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const MODEL_CACHE_NAME = "menocuts-ai-models-v1";
const MODEL_URLS = [
  "https://huggingface.co/SacredNoir/isnet-general-use-onnx/resolve/main/isnet-general-use-q8.onnx",
  "https://staticimgly.com/@imgly/background-removal-data/latest/dist/isnet_quint8.onnx",
];
const MODEL_INPUT_SIZE = 1024;
const MAX_VIDEO_MATTE_FRAMES = 120;

type OrtModule = typeof import("onnxruntime-web");

let cachedOrt: OrtModule | null = null;
let cachedSession: import("onnxruntime-web").InferenceSession | null = null;
let sessionPromise: Promise<import("onnxruntime-web").InferenceSession> | null = null;

async function fetchModelBytesWithCache(
  onProgress?: (label: string) => void
): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(MODEL_CACHE_NAME);
    } catch {
      cache = null;
    }
  }

  let lastErr: Error | null = null;
  for (const url of MODEL_URLS) {
    try {
      if (cache) {
        const hit = await cache.match(url);
        if (hit) {
          onProgress?.("Loading cached IS-Net ONNX model...");
          return await hit.arrayBuffer();
        }
      }

      onProgress?.("Downloading IS-Net model (~44 MB, cached once)...");
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 1_000_000) {
        throw new Error("Downloaded model file looks truncated.");
      }

      if (cache) {
        try {
          await cache.put(
            url,
            new Response(buf.slice(0), {
              headers: { "Content-Type": "application/octet-stream" },
            })
          );
        } catch {
          // Ignore storage quota errors; keep in memory for this session.
        }
      }
      return buf;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw new Error(
    `Could not download client AI matting model. ${lastErr ? lastErr.message : ""}`.trim()
  );
}

async function getSessionAndOrt(
  onProgress?: (label: string) => void
): Promise<{ ort: OrtModule; session: import("onnxruntime-web").InferenceSession }> {
  if (!cachedOrt) {
    const mod = await import("onnxruntime-web");
    mod.env.wasm.wasmPaths = ORT_WASM_CDN;
    // Single-threaded WASM works everywhere without requiring COOP/COEP headers.
    mod.env.wasm.numThreads = 1;
    cachedOrt = mod;
  }

  if (cachedSession) {
    return { ort: cachedOrt, session: cachedSession };
  }

  if (!sessionPromise) {
    sessionPromise = (async () => {
      const modelBytes = await fetchModelBytesWithCache(onProgress);
      onProgress?.("Initializing ONNX Runtime (WebGPU / WASM)...");
      try {
        return await cachedOrt!.InferenceSession.create(modelBytes, {
          executionProviders: ["webgpu", "wasm"],
          graphOptimizationLevel: "all",
        });
      } catch {
        return await cachedOrt!.InferenceSession.create(modelBytes, {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "all",
        });
      }
    })();
  }

  try {
    cachedSession = await sessionPromise;
    return { ort: cachedOrt, session: cachedSession };
  } catch (err) {
    sessionPromise = null;
    throw err;
  }
}

function preprocessToTensor(
  ort: OrtModule,
  source: CanvasImageSource,
  prepCanvas: HTMLCanvasElement
): import("onnxruntime-web").Tensor {
  const S = MODEL_INPUT_SIZE;
  if (prepCanvas.width !== S || prepCanvas.height !== S) {
    prepCanvas.width = S;
    prepCanvas.height = S;
  }
  const pctx = prepCanvas.getContext("2d", { willReadFrequently: true });
  if (!pctx) throw new Error("Failed to create preprocessing canvas.");
  pctx.clearRect(0, 0, S, S);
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
  return new ort.Tensor("float32", floatData, [1, 3, S, S]);
}

function outputTensorToMatteCanvas(
  rawData: ArrayLike<number>,
  outW: number,
  outH: number,
  maskScratch: HTMLCanvasElement
): HTMLCanvasElement {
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
    const norm = Math.max(0, Math.min(1, (Number(rawData[i]) - minV) / span));
    const gray = Math.round(norm * 255);
    const o = i * 4;
    dst[o] = gray;
    dst[o + 1] = gray;
    dst[o + 2] = gray;
    dst[o + 3] = 255;
  }
  sctx.putImageData(outImg, 0, 0);

  const matteCanvas = document.createElement("canvas");
  matteCanvas.width = outW;
  matteCanvas.height = outH;
  const mctx = matteCanvas.getContext("2d");
  if (mctx) {
    mctx.drawImage(maskScratch, 0, 0, outW, outH);
  }
  return matteCanvas;
}

function computeMatteDims(sw: number, sh: number): { outW: number; outH: number } {
  const outW = 384;
  const outH = Math.max(128, Math.round((Math.max(1, sh) / Math.max(1, sw)) * outW));
  return { outW, outH };
}

/** Generate a single client-side IS-Net grayscale alpha matte canvas for an image clip. */
export async function runClientImageMatte(
  source: CanvasImageSource,
  sw: number,
  sh: number,
  onProgress?: (label: string) => void
): Promise<HTMLCanvasElement> {
  const { ort, session } = await getSessionAndOrt(onProgress);
  onProgress?.("Running IS-Net inference on frame...");
  const prepCanvas = document.createElement("canvas");
  const maskScratch = document.createElement("canvas");
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  const tensor = preprocessToTensor(ort, source, prepCanvas);
  const results = await session.run({ [inputName]: tensor });
  const output = results[outputName];
  const { outW, outH } = computeMatteDims(sw, sh);
  return outputTensorToMatteCanvas(output.data as Float32Array, outW, outH, maskScratch);
}

/**
 * Sample frames across a video clip range and generate grayscale IS-Net alpha mattes
 * inside the browser. Caps total sampled frames to 120 to stay responsive and avoid OOM.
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
  onProgress?: (label: string) => void
): Promise<{ startSec: number; fps: number; frames: HTMLCanvasElement[] }> {
  const { ort, session } = await getSessionAndOrt(onProgress);
  const safeDur = Math.max(0.2, durationSec);
  const effectiveFps = Math.max(1, Math.min(sampleFps, MAX_VIDEO_MATTE_FRAMES / safeDur));
  const totalFrames = Math.max(1, Math.min(MAX_VIDEO_MATTE_FRAMES, Math.ceil(safeDur * effectiveFps)));

  const prepCanvas = document.createElement("canvas");
  const maskScratch = document.createElement("canvas");
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const frames: HTMLCanvasElement[] = [];

  for (let i = 0; i < totalFrames; i++) {
    const tSec = startSec + i / effectiveFps;
    onProgress?.(`Matting frame ${i + 1} / ${totalFrames} (${effectiveFps.toFixed(1)} fps)...`);
    const frame = await seekFn(materialId, tSec);
    if (!frame) continue;

    const tensor = preprocessToTensor(ort, frame.source, prepCanvas);
    const results = await session.run({ [inputName]: tensor });
    const output = results[outputName];
    const { outW, outH } = computeMatteDims(frame.width, frame.height);
    frames.push(outputTensorToMatteCanvas(output.data as Float32Array, outW, outH, maskScratch));
    await new Promise<void>((r) => setTimeout(r, 0));
  }

  if (frames.length === 0) {
    throw new Error("Could not read frames from the selected video clip.");
  }

  return { startSec, fps: effectiveFps, frames };
}
