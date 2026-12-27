"use client";

import { FACE_INPUT } from "@/engine/faces";
import type { FaceReply, FaceRequest } from "@/engine/faceWorker";
import { correctWords, findPauses, settled, SPEECH_RATE, speechPieces } from "@/engine/speech";
import type { SpeechModel, SpeechReply, SpeechRequest } from "@/engine/speechWorker";
import { US_PER_SEC, type FaceSpot, type SpokenWord, type VideoMaterial } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { mediaRuntime } from "./mediaRuntime";
import { learn } from "./musicActions";

/** Listens to the videos somebody talks in, and looks where their face is. All of it happens on this computer */

const ORT_WASM = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
/** Looks at a face at least this often, and never more than MOST_LOOKS times in one video */
const FACE_STEP_SEC = 0.75;
const MOST_LOOKS = 90;

const videoOf = (id: string): VideoMaterial => {
  const found = useEditorStore.getState().draft.materials.videos.find((m) => m.id === id);
  if (!found || found.kind !== "video") throw new Error(`No video has the id ${id}.`);
  return found;
};
const teach = (id: string, facts: Partial<VideoMaterial>) => learn((m) => ({ ...m, videos: m.videos.map((v) => (v.id === id ? { ...v, ...facts } : v)) }));

function ask<Reply>(worker: Worker, request: object, transfer: Transferable[], onReply: (msg: Reply, done: () => void) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<Reply>) => {
      try {
        onReply(event.data, resolve);
      } catch (err) {
        reject(err);
      }
    };
    worker.onerror = (event) => reject(new Error(event.message || "The worker could not start."));
    worker.postMessage(request, transfer);
  });
}

export interface HearOptions {
  /** Two letters, such as "en". Default: the language it was heard in before, or English */
  language?: string;
  model?: SpeechModel;
  /** Listen again although the words are known */
  again?: boolean;
}

let working: Promise<unknown> = Promise.resolve();
/** One after the other, because each of them keeps the whole computer busy */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = working.then(work, work);
  working = result.catch(() => {});
  return result;
}

export const ensureSpeech = (id: string, onProgress: (text: string) => void, options: HearOptions = {}) =>
  inTurn(async () => {
    const known = videoOf(id).speech;
    if (known && !options.again && (!options.language || options.language === known.language)) return;
    const url = mediaRuntime.mediaUrl(id);
    const signal = new AbortController().signal;
    onProgress("Reading the sound");
    const sound = await mediaRuntime.speechSound(id, signal, (share) => onProgress(`Reading the sound: ${Math.round(share * 100)} %`));
    if (!sound) throw new Error(`"${videoOf(id).name}" has no sound, so there is nothing to hear.`);
    const length = sound.length / SPEECH_RATE;
    const pauses = findPauses(sound);
    const pieces = speechPieces(length, pauses);
    const language = options.language ?? known?.language ?? "en";
    const words: SpokenWord[] = [];
    const threads = crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))) : 1;
    const worker = new Worker(new URL("../engine/speechWorker.ts", import.meta.url), { type: "module" });
    try {
      for (const [i, [from, to]] of pieces.entries()) {
        if (i) onProgress(`Writing down what is said: ${Math.round((from / length) * 100)} %`);
        const part = sound.slice(Math.round(from * SPEECH_RATE), Math.round(to * SPEECH_RATE));
        const request: SpeechRequest = { sound: part, model: options.model ?? "fast", language, threads };
        await ask<SpeechReply>(worker, request, [part.buffer], (msg, done) => {
          if (msg.type === "progress") return onProgress(msg.label);
          if (msg.type === "error") throw new Error(`The words could not be written down: ${msg.message}`);
          for (const w of msg.words) words.push({ text: w.text, startUs: Math.round((from + w.from) * US_PER_SEC), endUs: Math.round((from + Math.max(w.to, w.from + 0.04)) * US_PER_SEC) });
          done();
        });
      }
    } finally {
      worker.terminate();
    }
    // Another project may be open by now
    if (mediaRuntime.mediaUrl(id) !== url) return;
    teach(id, { speech: { language, words: settled(words, pauses), pausesUs: pauses.map(([a, b]) => [Math.round(a * US_PER_SEC), Math.round(b * US_PER_SEC)]) } });
  });

export function fixWords(id: string, fixes: Array<{ heard: string; right: string }>): number {
  const { speech } = videoOf(id);
  if (!speech) return 0;
  const { words, changed } = correctWords(speech.words, fixes);
  if (changed) teach(id, { speech: { ...speech, words } });
  return changed;
}

export const ensureFaces = (id: string, onProgress: (text: string) => void) =>
  inTurn(async () => {
    const video = videoOf(id);
    if (video.faces) return;
    const url = mediaRuntime.mediaUrl(id);
    const length = video.durationUs / US_PER_SEC;
    const looks = Math.max(3, Math.min(MOST_LOOKS, Math.ceil(length / FACE_STEP_SEC)));
    const canvas = Object.assign(document.createElement("canvas"), { width: FACE_INPUT, height: FACE_INPUT });
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const worker = new Worker(new URL("../engine/faceWorker.ts", import.meta.url), { type: "module" });
    const faces: FaceSpot[] = [];
    try {
      for (let i = 0; i < looks; i++) {
        onProgress(`Looking for the face: ${Math.round((i / looks) * 100)} %`);
        const sec = ((i + 0.5) / looks) * length;
        const frame = await mediaRuntime.seekVideoExact(id, sec);
        if (!frame) continue;
        const fit = FACE_INPUT / Math.max(frame.width, frame.height);
        const size = { width: Math.round(frame.width * fit), height: Math.round(frame.height * fit) };
        ctx.clearRect(0, 0, FACE_INPUT, FACE_INPUT);
        ctx.drawImage(frame.source, 0, 0, size.width, size.height);
        const rgba = ctx.getImageData(0, 0, FACE_INPUT, FACE_INPUT).data;
        const request: FaceRequest = { rgba, fit: size, wasmPaths: ORT_WASM, model: new URL("/models/yunet.onnx", location.href).href };
        await ask<FaceReply>(worker, request, [rgba.buffer], (msg, done) => {
          if ("error" in msg) throw new Error(`The face could not be looked for: ${msg.error}`);
          if (msg.face) faces.push({ atUs: Math.round(sec * US_PER_SEC), ...msg.face });
          done();
        });
      }
    } finally {
      worker.terminate();
    }
    if (mediaRuntime.mediaUrl(id) === url) teach(id, { faces: faces.map((f) => ({ atUs: f.atUs, x: round(f.x), y: round(f.y), w: round(f.w), h: round(f.h) })) });
  });

const round = (n: number) => Math.round(n * 10_000) / 10_000;
