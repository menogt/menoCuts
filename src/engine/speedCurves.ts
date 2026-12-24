import { US_PER_SEC, type SpeedCurvePreset, type SpeedGraphKey, type VideoSegment } from "./types";

/**
 * AE-style speed graph -> time remap.
 *
 * Every ramp, preset or custom, is a list of velocity keys. Velocity is always positive and
 * the remap is its normalized integral, so source time can never run backwards.
 */

export const MIN_GRAPH_RATE = 0.02;
export const MAX_GRAPH_RATE = 8;
export const MAX_GRAPH_KEYS = 64;
const SAMPLES = 512;

type Ease = [number, number, number, number];
const LINEAR: Ease = [0, 0, 1, 1];
const SMOOTH: Ease = [0.4, 0, 0.6, 1];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const axis = (a: number, b: number, s: number) =>
  3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;

/** The place s on the curve where x(s) = t, by bisection */
function placeOnEase(e: Ease, t: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (axis(e[0], e[2], mid) < t) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** CSS-style cubic-bezier easing: solve x(s) = t, return y(s). */
export function cubicBezierEase(e: Ease, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return axis(e[1], e[3], placeOnEase(e, t));
}

/** Editable key lists behind each preset. Twixtor's 0.4 knee keeps its mean rate at ~1, so 4.3x and 0.08x are the real speeds. */
export const SPEED_GRAPH_PRESETS: Record<Exclude<SpeedCurvePreset, "custom">, SpeedGraphKey[]> = {
  none: [{ u: 0, rate: 1 }, { u: 1, rate: 1 }],
  "xenoz-twixtor": [
    { u: 0, rate: 4.3, ease: [0.12, 0.42, 0.42, 1] },
    { u: 0.4, rate: 0.08, ease: LINEAR },
    { u: 0.6, rate: 0.08, ease: [0.58, 0, 0.88, 0.58] },
    { u: 1, rate: 4.3 },
  ],
  "slam-coast": [
    { u: 0, rate: 3.6, ease: [0.1, 0.6, 0.35, 1] },
    { u: 0.45, rate: 0.42, ease: SMOOTH },
    { u: 1, rate: 0.34 },
  ],
  montage: [
    { u: 0, rate: 2, ease: SMOOTH },
    { u: 0.5, rate: 0.3, ease: SMOOTH },
    { u: 1, rate: 2 },
  ],
  hero: [
    { u: 0, rate: 1.6, ease: SMOOTH },
    { u: 0.38, rate: 0.3, ease: LINEAR },
    { u: 0.66, rate: 0.3, ease: SMOOTH },
    { u: 1, rate: 1.6 },
  ],
  bullet: [
    { u: 0, rate: 2.2, ease: SMOOTH },
    { u: 0.3, rate: 0.12, ease: LINEAR },
    { u: 0.72, rate: 0.12, ease: SMOOTH },
    { u: 1, rate: 2.2 },
  ],
  "flash-in": [{ u: 0, rate: 2.6, ease: [0.2, 0.6, 0.4, 1] }, { u: 1, rate: 0.7 }],
  "flash-out": [{ u: 0, rate: 0.7, ease: [0.6, 0, 0.8, 0.4] }, { u: 1, rate: 2.6 }],
};

/** Sort, clamp and pin the ends to 0 and 1. Returns null when there is no usable graph. */
export function sanitizeSpeedGraph(keys: SpeedGraphKey[] | undefined): SpeedGraphKey[] | null {
  if (!Array.isArray(keys)) return null;
  const clean = keys
    .filter((k) => k && Number.isFinite(k.u) && Number.isFinite(k.rate))
    .slice(0, MAX_GRAPH_KEYS)
    .map((k) => {
      const ease = Array.isArray(k.ease) && k.ease.length === 4 && k.ease.every(Number.isFinite)
        ? (k.ease.map((v) => clamp(v, 0, 1)) as Ease)
        : SMOOTH;
      return { u: clamp(k.u, 0, 1), rate: clamp(k.rate, MIN_GRAPH_RATE, MAX_GRAPH_RATE), ease };
    })
    .sort((a, b) => a.u - b.u);
  if (clean.length < 2) return null;
  clean[0].u = 0;
  clean[clean.length - 1].u = 1;
  return clean;
}

export function resolveSpeedGraph(seg: Pick<VideoSegment, "speedCurve" | "speedGraph">): SpeedGraphKey[] | null {
  if (!seg.speedCurve || seg.speedCurve === "none") return null;
  if (seg.speedCurve === "custom") return sanitizeSpeedGraph(seg.speedGraph);
  return SPEED_GRAPH_PRESETS[seg.speedCurve] ?? null;
}

function rawRate(keys: SpeedGraphKey[], u: number): number {
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (u <= b.u || i === keys.length - 2) {
      const t = clamp((u - a.u) / Math.max(1e-6, b.u - a.u), 0, 1);
      return a.rate + (b.rate - a.rate) * cubicBezierEase(a.ease ?? SMOOTH, t);
    }
  }
  return keys[keys.length - 1].rate;
}

interface GraphTable {
  progress: Float64Array;
  rate: Float64Array;
}
const tableCache = new Map<string, GraphTable>();

function tableFor(keys: SpeedGraphKey[]): GraphTable {
  const id = JSON.stringify(keys);
  const hit = tableCache.get(id);
  if (hit) return hit;
  const progress = new Float64Array(SAMPLES + 1);
  const rate = new Float64Array(SAMPLES + 1);
  for (let i = 0; i <= SAMPLES; i++) rate[i] = rawRate(keys, i / SAMPLES);
  for (let i = 1; i <= SAMPLES; i++) progress[i] = progress[i - 1] + (rate[i - 1] + rate[i]) / (2 * SAMPLES);
  const total = progress[SAMPLES];
  for (let i = 0; i <= SAMPLES; i++) {
    progress[i] /= total;
    rate[i] /= total;
  }
  if (tableCache.size > 200) tableCache.clear();
  const table = { progress, rate };
  tableCache.set(id, table);
  return table;
}

/** Normalized source progress w (0..1) and velocity dw/du at clip progress u. */
export function sampleSpeedGraph(keys: SpeedGraphKey[], u: number): { w: number; rate: number } {
  const table = tableFor(keys);
  const x = clamp(u, 0, 1) * SAMPLES;
  const i = Math.min(SAMPLES - 1, Math.floor(x));
  const f = x - i;
  return {
    w: table.progress[i] + (table.progress[i + 1] - table.progress[i]) * f,
    rate: table.rate[i] + (table.rate[i + 1] - table.rate[i]) * f,
  };
}

/** The piece of an easing curve between two places s on it, as an easing of its own */
function easePart(e: Ease, from: number, to: number): Ease {
  const handles = (a: number, b: number) => {
    const slope = (s: number) => a * (1 - s) * (1 - s) + 2 * (b - a) * s * (1 - s) + (1 - b) * s * s;
    const stretch = (to - from) / Math.max(1e-9, axis(a, b, to) - axis(a, b, from));
    return [slope(from) * stretch, 1 - slope(to) * stretch];
  };
  const [x, y] = [handles(e[0], e[2]), handles(e[1], e[3])];
  return [x[0], y[0], x[1], y[1]];
}

/** A graph cut in two at `u` (0..1). Each part runs like the whole did there; `share` of the source lies before the cut */
export function splitSpeedGraph(keys: SpeedGraphKey[], u: number): { before: SpeedGraphKey[]; after: SpeedGraphKey[]; share: number } {
  const next = Math.max(1, keys.findIndex((k, i) => i === keys.length - 1 || u <= k.u));
  const [a, b] = [keys[next - 1], keys[next]];
  const ease = a.ease ?? SMOOTH;
  const cut = placeOnEase(ease, clamp((u - a.u) / Math.max(1e-6, b.u - a.u), 0, 1));
  // A piece of a strong S curve can need handles outside 0..1. With a key where the slope turns, they stay inside
  const turns = [[ease[0], ease[2]], [ease[1], ease[3]]].map(([p, q]) => (2 * p - q) / (1 + 3 * (p - q))).sort((s, t) => s - t);
  const places = (from: number, to: number) => {
    const fits = easePart(ease, from, to).every((v) => v > -1e-6 && v < 1 + 1e-6);
    return [from, ...(fits ? [] : turns.filter((s) => s > from && s < to)), to];
  };
  const keysAt = (stops: number[]) =>
    stops.map((s, i): SpeedGraphKey => ({
      u: s === cut ? u : a.u + (b.u - a.u) * axis(ease[0], ease[2], s),
      rate: a.rate + (b.rate - a.rate) * axis(ease[1], ease[3], s),
      ...(i < stops.length - 1 && { ease: easePart(ease, s, stops[i + 1]) }),
    }));
  const after = keysAt(places(cut, 1)).slice(0, -1).filter((k) => b.u - k.u > 1e-6);
  return {
    before: [...keys.slice(0, next - 1), ...keysAt(places(0, cut))].map((k) => ({ ...k, u: k.u / u })),
    after: [...after, ...keys.slice(next)].map((k) => ({ ...k, u: (k.u - u) / (1 - u) })),
    share: sampleSpeedGraph(keys, u).w,
  };
}

/**
 * Source time and playback rate at `playheadUs`.
 *
 * Playheads outside the clip extrapolate at the edge velocity, which gives transitions live
 * handles. Callers clamp to the media duration; sourceSec is only floored at 0 here.
 */
export function evaluateSpeedCurve(
  seg: VideoSegment,
  playheadUs: number
): { sourceSec: number; instantaneousRate: number } {
  const localUs = playheadUs - seg.targetRange.startUs;
  const graph = resolveSpeedGraph(seg);

  if (!graph) {
    const speed = Math.max(0.05, seg.speed || 1);
    return {
      sourceSec: Math.max(0, (seg.sourceRange.startUs + localUs * speed) / US_PER_SEC),
      instantaneousRate: speed,
    };
  }

  const durUs = Math.max(1, seg.targetRange.durationUs);
  const srcPerTarget = seg.sourceRange.durationUs / durUs;
  const u = localUs / durUs;
  const { w, rate } = sampleSpeedGraph(graph, u);
  const overshootUs = u < 0 ? localUs : u > 1 ? localUs - durUs : 0;
  const instantaneousRate = rate * srcPerTarget;
  return {
    sourceSec: Math.max(
      0,
      (seg.sourceRange.startUs + w * seg.sourceRange.durationUs + overshootUs * instantaneousRate) / US_PER_SEC
    ),
    instantaneousRate,
  };
}
