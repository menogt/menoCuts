/** Finds the biggest face in pictures, off the main thread. The model is 230 KB and comes with the app */
import * as ort from "onnxruntime-web/wasm";
import { biggestFace, FACE_INPUT, faceInput } from "./faces";
import type { FaceSpot } from "./types";

export interface FaceRequest {
  rgba: Uint8ClampedArray;
  /** The part of the square the picture fills */
  fit: { width: number; height: number };
  wasmPaths: string;
  model: string;
}
export type FaceReply = { face: Omit<FaceSpot, "atUs"> | null } | { error: string };

let session: Promise<ort.InferenceSession> | null = null;

self.onmessage = async (event: MessageEvent<FaceRequest>) => {
  const { rgba, fit, wasmPaths, model } = event.data;
  try {
    ort.env.wasm.wasmPaths = wasmPaths;
    ort.env.wasm.numThreads = 1;
    session ??= ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
    const net = await session;
    const out = await net.run({ [net.inputNames[0]]: new ort.Tensor("float32", faceInput(rgba), [1, 3, FACE_INPUT, FACE_INPUT]) });
    const data = Object.fromEntries(Object.entries(out).map(([name, t]) => [name, t.data as Float32Array]));
    self.postMessage({ face: biggestFace(data, fit) } satisfies FaceReply);
  } catch (err) {
    session = null;
    self.postMessage({ error: err instanceof Error ? err.message : String(err) } satisfies FaceReply);
  }
};
