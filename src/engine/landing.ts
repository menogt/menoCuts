import { fromBase64 } from "./projectFile";
import { MAX_GRAPH_RATE, MIN_GRAPH_RATE, sampleSpeedGraph } from "./speedCurves";
import { US_PER_SEC, type FootageMovement, type SpeedGraphKey, type VideoMaterial, type VideoSegment } from "./types";

/** Cut times are accurate to about a frame, so clips stay clear of them */
const CUT_MARGIN_US = 45_000;
/** Below this a clip looks frozen */
const SLOWEST = 0.08;

interface Stretch {
  startUs: number;
  endUs: number;
}

/** The stretch of footage without a hard cut around a moment. Null when nobody looked for cuts there */
export function shotAround(material: VideoMaterial, sourceUs: number): { startUs: number; endUs: number } | null {
  const cuts = material.sceneCuts;
  if (!cuts || sourceUs < cuts.startUs || sourceUs > cuts.endUs) return null;
  const before = cuts.cutsUs.findLast((t) => t <= sourceUs);
  const after = cuts.cutsUs.find((t) => t > sourceUs);
  return {
    startUs: before === undefined ? cuts.startUs : before + CUT_MARGIN_US,
    endUs: after === undefined ? Math.min(cuts.endUs, material.durationUs) : after - CUT_MARGIN_US,
  };
}

/** Whether there is nothing to see here, such as a black gap between two shots */
export const isBlank = (material: VideoMaterial, sourceUs: number) =>
  material.sceneCuts?.blank?.some((b) => sourceUs >= b.startUs && sourceUs < b.startUs + b.durationUs) ?? false;

/** Every shot of the scanned footage, in order */
export function shotsOf(material: VideoMaterial): Array<{ startUs: number; endUs: number }> {
  const cuts = material.sceneCuts;
  if (!cuts) return [];
  return [cuts.startUs, ...cuts.cutsUs].flatMap((t) => {
    const shot = shotAround(material, t);
    return shot && shot.endUs - shot.startUs > 2 * CUT_MARGIN_US && !isBlank(material, (shot.startUs + shot.endUs) / 2) ? [shot] : [];
  });
}

/** Share of the time before the beat at full speed, and share of the time after it that stays slow */
const RUSH = 0.5;
const HOLD = 0.4;

/**
 * Gives the clip a speed ramp whose slow part begins when `sourceUs` of the footage is on screen, exactly at
 * the timeline time `atUs`. The clip keeps its place and length; only what it shows changes, and it stays inside
 * its shot, and inside `within` when given. A clip with a cutout keeps to the footage it has now, because the
 * cutout was made for that. Throws an Error with a plain sentence when the moment cannot be there.
 */
export function landOn(seg: VideoSegment, material: VideoMaterial, land: { sourceUs: number; atUs: number }, options: { fast?: number; slow?: number; within?: Stretch } = {}): VideoSegment {
  const { startUs, durationUs } = seg.targetRange;
  const before = land.atUs - startUs;
  const after = durationUs - before;
  if (before < 0 || after <= 0) throw new Error("The beat is not inside this clip.");
  if (material.kind === "image") throw new Error("A picture has no movement to land on a beat.");
  const used = { startUs: seg.sourceRange.startUs, endUs: Math.min(material.durationUs, seg.sourceRange.startUs + seg.sourceRange.durationUs) };
  const own = land.sourceUs >= used.startUs && land.sourceUs <= used.endUs;
  const free = shotAround(material, land.sourceUs) ?? (own ? used : { startUs: 0, endUs: material.durationUs });
  const limit = options.within ?? (seg.mask?.matteMaterialId ? used : free);
  const shot = { startUs: Math.max(free.startUs, limit.startUs), endUs: Math.min(free.endUs, limit.endUs) };
  const [head, tail] = [land.sourceUs - shot.startUs, shot.endUs - land.sourceUs];
  if (head < 0 || tail < 0) throw new Error(limit === free ? "This moment lies on a cut in the footage. Pick one inside a shot." : "This moment lies outside the footage of this clip.");

  const short = 20_000;
  const slow = Math.min(options.slow ?? 0.4, before > short ? head / before : Infinity, after > short ? tail / after : Infinity);
  if (slow < SLOWEST) {
    throw new Error(`There is too little footage ${head / Math.max(1, before) < tail / after ? "before" : "after"} this moment in its shot. Pick another moment, a beat nearer to that end of the clip, or a shorter clip.`);
  }
  const fast = Math.max(slow, options.fast ?? 2.4);
  // The mean speed of a stretch is (1 + part) / 2 of its fast end and the rest of the slow one, because the easing is symmetric
  const speedFor = (footage: number, time: number, part: number) =>
    time > short ? Math.max(slow, Math.min(fast, MAX_GRAPH_RATE, (footage / time - (slow * (1 - part)) / 2) / ((1 + part) / 2))) : slow;
  const rushIn = speedFor(head, before, RUSH);
  const hold = after * HOLD;
  const rushOut = speedFor(tail - hold * slow, after - hold, 0);

  const u = before / durationUs;
  const rate = (v: number) => Math.max(MIN_GRAPH_RATE, v);
  const keys: SpeedGraphKey[] = [
    ...(before > short ? [{ u: 0, rate: rate(rushIn) }, { u: u * RUSH, rate: rate(rushIn) }] : [{ u: 0, rate: rate(slow) }]),
    ...(before > short ? [{ u, rate: rate(slow) }] : []),
    { u: u + (1 - u) * HOLD, rate: rate(slow) },
    { u: 1, rate: rate(rushOut) },
  ];
  const total = Math.round(before * ((rushIn * (1 + RUSH)) / 2 + (slow * (1 - RUSH)) / 2) * (before > short ? 1 : 0) + (before > short ? 0 : before * slow) + hold * slow + ((after - hold) * (slow + rushOut)) / 2);
  const length = Math.min(total, shot.endUs - shot.startUs);
  // Measured on the graph itself, so the moment is exact and rounding ends up at the edges
  const start = Math.round(land.sourceUs - sampleSpeedGraph(keys, u).w * length);
  return {
    ...seg,
    speedCurve: "custom",
    speedGraph: keys,
    speed: length / durationUs,
    sourceRange: { startUs: Math.max(0, start), durationUs: length },
    land: { sourceUs: Math.round(land.sourceUs), atUs: Math.round(land.atUs) },
  };
}

export interface Moment {
  sourceUs: number;
  /** 0..1 against the strongest moment of this footage */
  strength: number;
}

/** Seconds of movement before a moment and of calm after it that are compared */
const LOOK_SEC = 0.27;
const APART_US = 400_000;
const EDGE_US = 120_000;

const scores = new WeakMap<FootageMovement, { cuts: VideoMaterial["sceneCuts"]; found: Array<{ sourceUs: number; score: number }> }>();

/** Every step of the footage where movement gives way to calm, best first */
function scoreOf(material: VideoMaterial): Array<{ sourceUs: number; score: number }> {
  const { movement, sceneCuts } = material;
  if (!movement) return [];
  const known = scores.get(movement);
  if (known && known.cuts === sceneCuts) return known.found;
  const values = fromBase64(movement.values) ?? new Uint8Array(0);
  const reach = Math.max(1, Math.round((LOOK_SEC * US_PER_SEC) / movement.stepUs));
  const mean = (from: number, to: number) => {
    let sum = 0;
    for (let i = Math.max(0, from); i < Math.min(values.length, to); i++) sum += values[i];
    return sum / reach;
  };
  const found: Array<{ sourceUs: number; score: number }> = [];
  for (let i = 1; i < values.length; i++) {
    const sourceUs = movement.startUs + i * movement.stepUs;
    const [rush, calm] = [mean(i - reach, i), mean(i, i + reach)];
    if (rush <= calm || isBlank(material, sourceUs)) continue;
    const shot = shotAround(material, sourceUs);
    if (shot && (sourceUs - shot.startUs < EDGE_US || shot.endUs - sourceUs < EDGE_US)) continue;
    found.push({ sourceUs, score: rush - calm + rush * 0.25 });
  }
  found.sort((a, b) => b.score - a.score || a.sourceUs - b.sourceUs);
  scores.set(movement, { cuts: sceneCuts, found });
  return found;
}

/** Moments worth landing on: a movement that peaks and stops. Strongest first. Needs `material.movement` */
export function momentsOf(material: VideoMaterial, fromUs = 0, toUs = material.durationUs): Moment[] {
  const found = scoreOf(material);
  const top = found[0]?.score || 1;
  const kept: Moment[] = [];
  for (const { sourceUs, score } of found) {
    if (sourceUs < fromUs || sourceUs > toUs || kept.some((m) => Math.abs(m.sourceUs - sourceUs) < APART_US)) continue;
    kept.push({ sourceUs: Math.round(sourceUs), strength: Math.round((score / top) * 1000) / 1000 });
  }
  return kept;
}
