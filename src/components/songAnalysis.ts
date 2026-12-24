"use client";

import { analyzeAudioBeats, MIN_SONG_SEC, monoOf } from "@/engine/audioEngine";
import type { MusicWorkerReply, MusicWorkerRequest } from "@/engine/musicWorker";
import type { BeatMap } from "@/engine/types";

/** A sound is analysed once, however often it is asked for */
const known = new WeakMap<AudioBuffer, Promise<BeatMap>>();
let queue: Promise<unknown> = Promise.resolve();

function inWorker(buffer: AudioBuffer): Promise<BeatMap> {
  return new Promise<BeatMap>((resolve, reject) => {
    const worker = new Worker(new URL("../engine/musicWorker.ts", import.meta.url), { type: "module" });
    const finish = () => worker.terminate();
    worker.onmessage = ({ data }: MessageEvent<MusicWorkerReply>) => {
      finish();
      if (data.type === "result") resolve(data.beatMap);
      else reject(new Error(data.message));
    };
    worker.onerror = (event) => {
      finish();
      reject(new Error(event.message || "The music worker could not start."));
    };
    const samples = monoOf(buffer);
    // The samples move to the worker, and the buffer is still needed for playing
    const mono = samples === buffer.getChannelData(0) ? samples.slice() : samples;
    const request: MusicWorkerRequest = { mono, sampleRate: buffer.sampleRate };
    worker.postMessage(request, [mono.buffer]);
  });
}

/** Beats, drums, sections and loudness of a sound, without blocking the page */
export async function analyzeSong(buffer: AudioBuffer, gear: BeatMap["gear"]): Promise<BeatMap> {
  if (buffer.duration < MIN_SONG_SEC) return analyzeAudioBeats(buffer, gear);
  let work = known.get(buffer);
  if (!work) {
    // One at a time: every song needs a few hundred megabytes while it is analysed
    work = queue.then(() => inWorker(buffer)).catch((err) => {
      console.warn("The song is analysed on the page itself:", err);
      return analyzeAudioBeats(buffer);
    });
    known.set(buffer, work);
    queue = work.catch(() => known.delete(buffer));
  }
  return { ...(await work), gear };
}
