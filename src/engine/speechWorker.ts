/**
 * Writes down what is said, off the main thread. Whisper (MIT licence) runs in this browser, so the voice never leaves
 * the computer. Only the model is downloaded, once.
 */
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

/** base hears clear voices well, small is for strong accents, noise and other languages, and about 3 times slower */
const MODELS = {
  fast: { id: "onnx-community/whisper-base_timestamped", revision: "608c49e61301901684bc36cac8f74b95ff6b5a8e" },
  careful: { id: "onnx-community/whisper-small_timestamped", revision: "65caa70f294b46e1c33ff820aae6b16d048ab818" },
};
export type SpeechModel = keyof typeof MODELS;

export interface SpeechRequest {
  sound: Float32Array;
  model: SpeechModel;
  /** Two letters, such as "en" */
  language: string;
  threads: number;
}

export type SpeechReply =
  | { type: "progress"; label: string }
  /** Times count from the start of the sound that was sent */
  | { type: "result"; words: Array<{ text: string; from: number; to: number }> }
  | { type: "error"; message: string };

const reply = (msg: SpeechReply) => self.postMessage(msg);
let loaded: { model: SpeechModel; hear: Promise<AutomaticSpeechRecognitionPipeline> } | null = null;

function load(model: SpeechModel, threads: number): Promise<AutomaticSpeechRecognitionPipeline> {
  if (loaded?.model === model) return loaded.hear;
  env.allowLocalModels = false;
  const { wasm, versions } = env.backends.onnx;
  if (wasm) {
    wasm.numThreads = threads;
    // Left alone, the library fetches the engine for graphics cards, which is twice as big (see next.config.ts)
    wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${versions?.web}/dist/`;
  }
  const parts = new Map<string, { loaded: number; total: number }>();
  const { id, revision } = MODELS[model];
  const hear = pipeline("automatic-speech-recognition", id, {
    revision,
    device: "wasm",
    dtype: "q8",
    progress_callback: (p) => {
      if (p.status !== "progress") return;
      parts.set(p.file, { loaded: p.loaded, total: p.total });
      const sum = (key: "loaded" | "total") => [...parts.values()].reduce((all, x) => all + x[key], 0) / 1_048_576;
      if (sum("total") > 5) reply({ type: "progress", label: `Getting the speech model ready, downloaded once only: ${sum("loaded").toFixed(0)} of ${sum("total").toFixed(0)} MB` });
    },
  }) as Promise<AutomaticSpeechRecognitionPipeline>;
  loaded = { model, hear };
  hear.catch(() => (loaded = null));
  return hear;
}

self.onmessage = async (event: MessageEvent<SpeechRequest>) => {
  const { sound, model, language, threads } = event.data;
  try {
    const hear = await load(model, threads);
    const heard = await hear(sound, { return_timestamps: "word", language, task: "transcribe" });
    const { chunks = [] } = (Array.isArray(heard) ? heard[0] : heard) as { chunks?: Array<{ text: string; timestamp: [number, number | null] }> };
    const length = sound.length / 16_000;
    reply({
      type: "result",
      words: chunks.flatMap(({ text, timestamp: [from, to] }) => (text.trim() ? [{ text: text.trim(), from: Math.min(from, length), to: Math.min(to ?? length, length) }] : [])),
    });
  } catch (err) {
    reply({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
