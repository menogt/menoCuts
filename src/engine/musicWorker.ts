/** The analysis of one song off the main thread, so the page stays live. See songAnalysis.ts */

import { beatMapOf } from "./audioEngine";
import { analyzeMusic } from "./musicMap";
import type { BeatMap } from "./types";

export interface MusicWorkerRequest {
  mono: Float32Array;
  sampleRate: number;
}

export type MusicWorkerReply = { type: "result"; beatMap: BeatMap } | { type: "error"; message: string };

const reply = (msg: MusicWorkerReply) => self.postMessage(msg);

self.onmessage = ({ data: { mono, sampleRate } }: MessageEvent<MusicWorkerRequest>) => {
  try {
    reply({ type: "result", beatMap: beatMapOf(mono, analyzeMusic(mono, sampleRate)) });
  } catch (err) {
    reply({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
