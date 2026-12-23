/**
 * IS-Net inference off the main thread, so the UI stays live and cancel is just terminate().
 * WASM only: the model needs ceil_mode pooling, which ONNX Runtime's WebGPU backend lacks.
 */

import * as ort from "onnxruntime-web/wasm";

export interface MatteWorkerRequest {
  tensor: Float32Array;
  size: number;
  threads: number;
  wasmPaths: string;
}

export type MatteWorkerReply =
  | { type: "progress"; label: string }
  | { type: "result"; data: Float32Array; ms: number }
  | { type: "error"; message: string };

const MODEL_CACHE_NAME = "menocuts-ai-models-v1";
const MODEL_URLS = [
  "https://huggingface.co/SacredNoir/isnet-general-use-onnx/resolve/main/isnet-general-use-q8.onnx",
  "https://staticimgly.com/@imgly/background-removal-data/latest/dist/isnet_quint8.onnx",
];

let sessionPromise: Promise<ort.InferenceSession> | null = null;

const reply = (msg: MatteWorkerReply, transfer: ArrayBuffer[] = []) => self.postMessage(msg, { transfer });
const progress = (label: string) => reply({ type: "progress", label });

async function fetchModelBytes(): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  if (typeof caches !== "undefined") {
    cache = await caches.open(MODEL_CACHE_NAME).catch(() => null);
  }

  let lastErr: Error | null = null;
  for (const url of MODEL_URLS) {
    try {
      const hit = await cache?.match(url);
      if (hit) {
        progress("Loading cached IS-Net ONNX model...");
        return await hit.arrayBuffer();
      }
      progress("Downloading IS-Net model (~44 MB, cached once)...");
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 1_000_000) throw new Error("Downloaded model file looks truncated.");
      // Storage quota errors are fine; the bytes stay in memory for this session
      await cache
        ?.put(url, new Response(buf.slice(0), { headers: { "Content-Type": "application/octet-stream" } }))
        .catch(() => {});
      return buf;
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw new Error(`Could not download client AI matting model. ${lastErr?.message ?? ""}`.trim());
}

async function createSession(threads: number, wasmPaths: string): Promise<ort.InferenceSession> {
  ort.env.wasm.wasmPaths = wasmPaths;
  ort.env.wasm.numThreads = threads;
  const bytes = await fetchModelBytes();
  progress(`Starting ONNX Runtime (${threads} thread${threads > 1 ? "s" : ""})...`);
  return ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
}

self.onmessage = async (event: MessageEvent<MatteWorkerRequest>) => {
  const { tensor, size, threads, wasmPaths } = event.data;
  try {
    sessionPromise ??= createSession(threads, wasmPaths).catch((err) => {
      sessionPromise = null;
      throw err;
    });
    const session = await sessionPromise;
    const start = performance.now();
    const results = await session.run({
      [session.inputNames[0]]: new ort.Tensor("float32", tensor, [1, 3, size, size]),
    });
    const ms = performance.now() - start;
    const data = new Float32Array(results[session.outputNames[0]].data as Float32Array);
    reply({ type: "result", data, ms }, [data.buffer]);
  } catch (err) {
    reply({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
