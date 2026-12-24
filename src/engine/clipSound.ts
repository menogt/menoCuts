import { evaluateSpeedCurve } from "./speedCurves";
import { US_PER_SEC, type DraftDocument } from "./types";

/**
 * The video clips' own sound for the export, without browser APIs: what is heard when, and that
 * sound at the clip's speed. It follows the preview, where a video element plays it: on each track
 * the clip under the playhead is heard, cut hard at its ends and at its own pitch whatever the speed.
 */

/** Below this rate (or in reverse) play() can't follow, so the preview steps the picture and is silent */
export const MIN_PLAY_RATE = 0.25;
export const SOUND_RATE = 48_000;
const STEP_US = 10_000;

/**
 * A long clip takes many seconds of work, and the page must not stand still for that. So the calculations stop
 * after every few milliseconds and say how much is done (0..1)
 */
export type Steps<T> = Generator<number, T>;

/** All in one go */
export function atOnce<T>(steps: Steps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** With a pause at least every 50 ms, in which the page draws, shows the progress and notices a click on Cancel */
export async function inPieces<T>(steps: Steps<T>, signal: AbortSignal, onProgress: (share: number) => void = () => {}): Promise<T> {
  for (;;) {
    const from = performance.now();
    let step = steps.next();
    while (!step.done && performance.now() - from < 20) step = steps.next();
    if (step.done) return step.value;
    onProgress(step.value);
    // A timer would do too, but browsers slow those down in a tab nobody looks at
    await new Promise<void>((go) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        go();
      };
      port2.postMessage(null);
    });
    signal.throwIfAborted();
  }
}

/** One unbroken stretch of a clip's sound on the timeline */
export interface ClipSound {
  materialId: string;
  startSec: number;
  endSec: number;
  gain: number;
  /** Source time heard at a timeline time */
  sourceAt: (sec: number) => number;
}

export const planClipSound = (draft: DraftDocument) => atOnce(planSteps(draft));

export function* planSteps(draft: DraftDocument): Steps<ClipSound[]> {
  const plan: ClipSound[] = [];
  const videos = new Set(draft.materials.videos.filter((m) => m.kind === "video").map((m) => m.id));
  for (const trackIndex of [0, 1]) {
    const track = trackIndex ? draft.trackControls.v2 : draft.trackControls.v1;
    if (track.hidden || track.muted) continue;
    // Where clips overlap only the one planFrame picks is heard: V1 goes by start, V2 as listed
    const clips = draft.videoSegments.filter((s) => s.trackIndex === trackIndex);
    if (!trackIndex) clips.sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
    const shownAt = (us: number) =>
      clips.find(({ targetRange: t }) => us >= t.startUs && us < t.startUs + t.durationUs);

    for (const seg of clips) {
      const gain = seg.muted ? 0 : Math.max(0, Math.min(1, seg.volume ?? 1));
      if (!gain || !videos.has(seg.materialId)) continue;
      const endUs = Math.min(draft.durationUs, seg.targetRange.startUs + seg.targetRange.durationUs);
      const heard = (us: number) =>
        us < endUs && shownAt(us) === seg && evaluateSpeedCurve(seg, us).instantaneousRate >= MIN_PLAY_RATE;
      let fromUs = -1;
      for (let us = Math.max(0, seg.targetRange.startUs); us < endUs + STEP_US; us += STEP_US) {
        if (us % US_PER_SEC < STEP_US) yield us / draft.durationUs;
        const atUs = Math.min(us, endUs);
        if (heard(atUs)) {
          if (fromUs < 0) fromUs = atUs;
        } else if (fromUs >= 0) {
          plan.push({
            materialId: seg.materialId,
            startSec: fromUs / US_PER_SEC,
            endSec: atUs / US_PER_SEC,
            gain,
            sourceAt: (sec) => evaluateSpeedCurve(seg, sec * US_PER_SEC).sourceSec,
          });
          fromUs = -1;
        }
      }
    }
  }
  return plan;
}

/** Windowed-sinc resampling to 48 kHz. Web Audio only interpolates, which dulls 44.1 kHz sound */
export const toSoundRate = (input: Float32Array, rate: number) => atOnce(rateSteps(input, rate));

export function* rateSteps(input: Float32Array, rate: number): Steps<Float32Array> {
  if (rate === SOUND_RATE) return input;
  let [step, rest] = [SOUND_RATE, rate];
  while (rest) [step, rest] = [rest, step % rest];
  const up = SOUND_RATE / step;
  const down = rate / step;
  const cutoff = Math.min(1, up / down);
  const half = Math.ceil(16 / cutoff);
  const kernels: Float32Array[] = [];
  for (let phase = 0; phase < up; phase++) {
    // Thousands of them for an odd rate
    if (phase % 256 === 255) yield 0;
    kernels.push(
      Float32Array.from({ length: half * 2 }, (_, i) => {
        const x = i + 1 - half - phase / up;
        const sinc = x ? Math.sin(Math.PI * cutoff * x) / (Math.PI * x) : cutoff;
        return sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / half));
      })
    );
  }
  // Silence on both sides, because a read outside an array slows down the whole loop
  const padded = new Float32Array(input.length + half * 2);
  padded.set(input, half - 1);
  const out = new Float32Array(Math.ceil((input.length * up) / down));
  for (let n = 0, whole = 0, phase = 0; n < out.length; n++) {
    if (n % 4096 === 4095) yield n / out.length;
    const kernel = kernels[phase];
    let sum = 0;
    for (let i = 0; i < kernel.length; i++) sum += kernel[i] * padded[whole + i];
    out[n] = sum;
    phase += down;
    whole += Math.floor(phase / up);
    phase %= up;
  }
  return out;
}

const HOP = SOUND_RATE / 100;
const WINDOW = HOP * 2;
const REACH = HOP * 1.5;
const FADE = HOP / 2;

/** How many samples one stretch takes. Its fade-out runs past the end, over the next clip's fade-in, so a split leaves no dip */
export const stretchLength = (sound: ClipSound) => Math.round(sound.endSec * SOUND_RATE) - Math.round(sound.startSec * SOUND_RATE) + FADE;

/**
 * One stretch as it sounds on the timeline. Speed is made the way browsers make it, so the pitch
 * stays: play on at normal speed, and once 15 ms off blend over to a spot that looks alike.
 */
export const stretchSound = (source: Float32Array[], sourceStartSec: number, sound: ClipSound) =>
  atOnce(stretchSteps(source, sourceStartSec, sound, source.map(() => new Float32Array(stretchLength(sound)))));

/** Writes into `out`, one list per channel */
export function* stretchSteps(source: Float32Array[], sourceStartSec: number, sound: ClipSound, out: Float32Array[]): Steps<Float32Array[]> {
  const first = Math.round(sound.startSec * SOUND_RATE);
  const length = stretchLength(sound);
  let from: number | null = null;
  for (let n = 0; n < length; n += HOP) {
    if (n) yield n / length;
    const wanted = Math.round((sound.sourceAt((first + n) / SOUND_RATE) - sourceStartSec) * SOUND_RATE);
    from ??= wanted;
    const to: number = Math.abs(wanted - from) <= REACH ? from : closestMatch(source, from, wanted);
    for (let c = 0; c < source.length; c++) {
      for (let i = 0; i < HOP && n + i < length; i++) {
        const level = sound.gain * Math.min(1, (n + i) / FADE, (length - n - i) / FADE);
        const a = source[c][from + i] || 0;
        const b = source[c][to + i] || 0;
        out[c][n + i] = level * (a + ((b - a) * i) / HOP);
      }
    }
    from = to + HOP;
  }
  return out;
}

/** The spot near `wanted` that looks most like the sound at `from` */
function closestMatch(source: Float32Array[], from: number, wanted: number): number {
  const likeness = (at: number, step: number) => {
    let product = 0;
    let energy = 1e-9;
    for (const channel of source) {
      for (let i = 0; i < WINDOW; i += step) {
        const b = channel[at + i] || 0;
        product += (channel[from + i] || 0) * b;
        energy += b * b;
      }
    }
    return product / Math.sqrt(energy);
  };
  const search = (centre: number, reach: number, stride: number, step: number) => {
    let best = centre;
    let top = likeness(centre, step);
    for (let at = centre - reach; at <= centre + reach; at += stride) {
      const score = likeness(at, step);
      if (score > top) [best, top] = [at, score];
    }
    return best;
  };
  // Roughly over the whole reach, then to the sample around the best spot
  return search(search(wanted, REACH, 4, 8), 3, 1, 1);
}
