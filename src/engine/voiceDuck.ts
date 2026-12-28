import { wordsOnTimeline } from "./speech";
import type { DraftDocument } from "./types";

/**
 * Music that makes room while somebody speaks. It follows the words themselves, so it stays right when the talk is cut
 * again. The way down begins just before a line, and in short breaths the music stays down, or it would pump.
 */

/** From and to, in microseconds of the timeline */
export type VoiceSpan = [number, number];

const DOWN_US = 220_000;
const UP_US = 650_000;
/** Breaths up to this long belong to the line */
const BREATH_US = 900_000;

const found = new WeakMap<DraftDocument, VoiceSpan[]>();

export function voiceSpans(draft: DraftDocument): VoiceSpan[] {
  const known = found.get(draft);
  if (known) return known;
  const voices = new Set(draft.materials.audios.filter((a) => a.kind === "voiceover").map((a) => a.id));
  const spoken: VoiceSpan[] = [
    ...(draft.trackControls.v1.hidden || draft.trackControls.v1.muted ? [] : wordsOnTimeline(draft).map((w): VoiceSpan => [w.startUs, w.endUs])),
    ...draft.audioSegments
      .filter((s) => voices.has(s.materialId) && !s.muted && s.volume > 0)
      .map((s): VoiceSpan => [s.targetRange.startUs, s.targetRange.startUs + s.targetRange.durationUs]),
  ].sort((a, b) => a[0] - b[0]);
  const lines: VoiceSpan[] = [];
  for (const [from, to] of spoken) {
    const last = lines[lines.length - 1];
    if (last && from - last[1] <= BREATH_US) last[1] = Math.max(last[1], to);
    else lines.push([from, to]);
  }
  found.set(draft, lines);
  return lines;
}

/** How far the music is down at a moment, 0..1 */
export function duckAt(lines: VoiceSpan[], us: number): number {
  let most = 0;
  for (const [from, to] of lines) {
    if (us <= from - DOWN_US) break;
    if (us < to + UP_US) most = Math.max(most, us < from ? (us - from + DOWN_US) / DOWN_US : us <= to ? 1 : 1 - (us - to) / UP_US);
  }
  return most;
}

/** The moments at which that changes direction, for drawing it as a line between two moments of the timeline */
export function duckPoints(lines: VoiceSpan[], fromUs: number, toUs: number): number[] {
  const points = lines.flatMap(([from, to]) => [from - DOWN_US, from, to, to + UP_US]);
  // Where one line's way up meets the next one's way down
  lines.forEach(([, to], i) => {
    const next = lines[i + 1];
    if (next && next[0] - DOWN_US < to + UP_US) {
      const gap = next[0] - to;
      points.push(to + (UP_US * gap) / (UP_US + DOWN_US));
    }
  });
  return [fromUs, ...points.filter((p) => p > fromUs && p < toUs).sort((a, b) => a - b), toUs];
}

export const dbToGain = (db: number) => 10 ** (db / 20);
/** The voice lives here. Music that is only thinned in this place can stay louder */
export const CARVE = { hz: 420, q: 0.5, db: -4 };
