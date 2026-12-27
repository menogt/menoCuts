/**
 * Cutout models off the main thread, so the UI stays live and cancel is just terminate().
 * WASM only: IS-Net needs ceil_mode pooling, which ONNX Runtime's WebGPU backend lacks.
 */

import * as ort from "onnxruntime-web/wasm";

/** any = IS-Net, for whatever stands out. person = MODNet, which knows people and finds them in a messy room */
export type MatteModel = "any" | "person";

export interface MatteWorkerRequest {
  model: MatteModel;
  tensor: Float32Array;
  width: number;
  height: number;
  threads: number;
  wasmPaths: string;
}

export type MatteWorkerReply =
  | { type: "progress"; label: string }
  | { type: "result"; data: Float32Array; ms: number }
  | { type: "error"; message: string };

const MODEL_CACHE_NAME = "menocuts-ai-models-v1";
const MODEL_URLS: Record<MatteModel, string> = {
  any: "https://huggingface.co/SacredNoir/isnet-general-use-onnx/resolve/main/isnet-general-use-q8.onnx",
  person: "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model_fp16.onnx",
};
/** Breaks in a row before giving up; any progress resets the count */
const MAX_BREAKS = 4;

const sessions = new Map<MatteModel, Promise<ort.InferenceSession>>();

const reply = (msg: MatteWorkerReply, transfer: ArrayBuffer[] = []) => self.postMessage(msg, { transfer });
const progress = (label: string) => reply({ type: "progress", label });

/** A big download often breaks on slow connections, so it continues where it stopped */
async function downloadModel(url: string): Promise<ArrayBuffer> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let have = 0;
  let total = 0;
  for (let breaks = 0; ; ) {
    try {
      const res = await fetch(url, { mode: "cors", headers: have ? { Range: `bytes=${have}-` } : undefined });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      // A server that ignores Range sends the file from the start
      if (have && res.status !== 206) {
        parts.length = 0;
        have = 0;
      }
      total ||= Number(res.headers.get("content-length")) || 0;
      const stream = res.body.getReader();
      for (;;) {
        const { done, value } = await stream.read();
        if (done) break;
        parts.push(value);
        have += value.byteLength;
        breaks = 0;
        const mb = (n: number) => (n / 1_048_576).toFixed(0);
        progress(`Downloading the cutout model, once only: ${mb(have)}${total ? ` of ${mb(total)}` : ""} MB...`);
      }
      if (total && have < total) throw new Error("the connection closed early");
      break;
    } catch (err) {
      if (++breaks >= MAX_BREAKS) {
        throw new Error(`The cutout model could not be downloaded (${err instanceof Error ? err.message : err}). Check the connection and try again.`);
      }
      await new Promise((r) => setTimeout(r, 1000 * breaks));
    }
  }
  if (have < 1_000_000) throw new Error("The downloaded cutout model looks incomplete.");
  return new Blob(parts).arrayBuffer();
}

async function fetchModelBytes(url: string): Promise<ArrayBuffer> {
  const cache = typeof caches === "undefined" ? null : await caches.open(MODEL_CACHE_NAME).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) {
    progress("Loading the saved cutout model...");
    return hit.arrayBuffer();
  }
  const buf = await downloadModel(url);
  // Storage quota errors are fine; the bytes stay in memory for this session
  await cache
    ?.put(url, new Response(buf.slice(0), { headers: { "Content-Type": "application/octet-stream" } }))
    .catch(() => {});
  return buf;
}

async function createSession(model: MatteModel, threads: number, wasmPaths: string): Promise<ort.InferenceSession> {
  ort.env.wasm.wasmPaths = wasmPaths;
  ort.env.wasm.numThreads = threads;
  const bytes = await fetchModelBytes(MODEL_URLS[model]);
  progress(`Starting ONNX Runtime (${threads} thread${threads > 1 ? "s" : ""})...`);
  return ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
}

self.onmessage = async (event: MessageEvent<MatteWorkerRequest>) => {
  const { model, tensor, width, height, threads, wasmPaths } = event.data;
  try {
    const starting = sessions.get(model) ?? createSession(model, threads, wasmPaths);
    sessions.set(model, starting);
    const session = await starting.catch((err) => {
      sessions.delete(model);
      throw err;
    });
    const start = performance.now();
    const results = await session.run({
      [session.inputNames[0]]: new ort.Tensor("float32", tensor, [1, 3, height, width]),
    });
    const ms = performance.now() - start;
    const data = new Float32Array(results[session.outputNames[0]].data as Float32Array);
    reply({ type: "result", data, ms }, [data.buffer]);
  } catch (err) {
    reply({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
