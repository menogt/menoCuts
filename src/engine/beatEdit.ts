import { lastBefore } from "./musicFollow";
import { US_PER_SEC, type BeatMap } from "./types";

/**
 * Beats put right by hand. Every change gives a new map and keeps the beats that were found in `music.found`.
 * A change that cannot be made gives back the same map.
 */

/** Beats closer together than this are one beat */
const CLOSEST_US = 10_000;
const MIN_BPM = 20;
const MAX_BPM = 400;

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
const songEndUs = (map: BeatMap) => map.music?.sections.at(-1)?.endUs ?? Infinity;
const roundBpm = (bpm: number) => Math.round(bpm * 1000) / 1000;

function gapUs(beats: number[]): number {
  return beats.length > 1 ? middle(beats.slice(1).map((t, i) => t - beats[i])) : 0;
}

/** Which beats are the first of a bar, as indexes */
function barStarts(map: BeatMap): number[] {
  const first = new Set(map.downbeatsUs);
  return map.beatsUs.flatMap((t, i) => (first.has(t) ? [i] : []));
}

function beatsPerBar(starts: number[]): number {
  return starts.length > 1 ? middle(starts.slice(1).map((at, i) => at - starts[i])) : 4;
}

/** Index of the beat nearest to a time of the song, -1 without beats */
export function nearestBeat({ beatsUs }: BeatMap, us: number): number {
  if (Number.isNaN(us)) return -1;
  const i = lastBefore(beatsUs.length, (n) => beatsUs[n], us);
  return i < 0 || beatsUs[i + 1] - us < us - beatsUs[i] ? Math.min(i + 1, beatsUs.length - 1) : i;
}

/** The map with other beats. The drop goes to the first beat of a bar that is nearest to `dropUs` */
function withBeats(map: BeatMap, beats: number[], barsAt: number[], bpm?: number, dropUs = map.dropUs): BeatMap {
  const clean = (times: number[]) => [...new Set(times.map(Math.round))].filter((t) => t >= 0).sort((a, b) => a - b);
  const beatsUs = clean(beats);
  const all = new Set(beatsUs);
  const downbeatsUs = clean(barsAt).filter((t) => all.has(t));
  const gap = gapUs(beatsUs);
  const drop = nearestBeat({ ...map, beatsUs: downbeatsUs }, dropUs);
  const found = map.music?.found ?? { bpm: map.bpm, beatsUs: map.beatsUs, downbeatsUs: map.downbeatsUs, dropUs: map.dropUs };
  return {
    ...map,
    bpm: bpm ?? (gap ? roundBpm((60 * US_PER_SEC) / gap) : map.bpm),
    beatsUs,
    downbeatsUs,
    // 0 = the song has no drop
    dropUs: map.dropUs && drop >= 0 ? downbeatsUs[drop] : map.dropUs,
    ...(map.music && { music: { ...map.music, found } }),
  };
}

/** All beats earlier or later. Beats that ran from edge to edge of the song still do */
export function shiftBeats(map: BeatMap, byUs: number): BeatMap {
  const { beatsUs } = map;
  // Also false for NaN
  const isInside = Math.abs(byUs) < beatsUs[beatsUs.length - 1];
  if (!isInside || Math.round(byUs) === 0) return map;
  const gap = gapUs(beatsUs);
  const end = songEndUs(map);
  const starts = barStarts(map);
  const bar = beatsPerBar(starts);
  const moved = beatsUs.map((t) => t + byUs);
  const bars = starts.map((i) => moved[i]);
  const isBar = (i: number, from: number | undefined) => from !== undefined && (i - from) % bar === 0;
  if (gap && beatsUs[0] < gap) {
    for (let i = -1, t = moved[0] - gap; t >= 0; i--, t -= gap) {
      moved.unshift(t);
      if (isBar(i, starts[0])) bars.push(t);
    }
  }
  if (gap && beatsUs[beatsUs.length - 1] + gap >= end) {
    for (let i = beatsUs.length, t = moved[moved.length - 1] + gap; t < end; i++, t += gap) {
      moved.push(t);
      if (isBar(i, starts.at(-1))) bars.push(t);
    }
  }
  const inside = moved.filter((t) => t >= 0 && t < end);
  return inside.length ? withBeats(map, inside, bars, map.bpm, map.dropUs + byUs) : map;
}

/** Twice the tempo: a beat between every two, and bars of as many beats as before */
export function doubleBeats(map: BeatMap): BeatMap {
  const { beatsUs } = map;
  if (beatsUs.length < 2 || map.bpm * 2 > MAX_BPM) return map;
  const last = beatsUs[beatsUs.length - 1];
  const after = last + gapUs(beatsUs) / 2;
  const beats = beatsUs.flatMap((t, i) => (i + 1 < beatsUs.length ? [t, (t + beatsUs[i + 1]) / 2] : after < songEndUs(map) ? [t, after] : [t]));
  const starts = barStarts(map);
  const bar = beatsPerBar(starts);
  const bars = starts.flatMap((at, i) => (2 * at + bar < 2 * (starts[i + 1] ?? Infinity) ? [2 * at, 2 * at + bar] : [2 * at]));
  return withBeats(map, beats, bars.filter((i) => i < beats.length).map((i) => beats[i]), roundBpm(map.bpm * 2));
}

/** Half the tempo: every second beat goes. The drop keeps its beat */
export function halveBeats(map: BeatMap): BeatMap {
  const { beatsUs, downbeatsUs } = map;
  if (beatsUs.length < 3 || map.bpm / 2 < MIN_BPM) return map;
  const starts = barStarts(map);
  const drop = map.dropUs ? Math.max(0, nearestBeat({ ...map, beatsUs: downbeatsUs }, map.dropUs)) : 0;
  const bars = starts.filter((_, i) => i % 2 === drop % 2);
  // Counted from the last bar that stays, so a bar with a beat too many does not turn the others around
  const stays = beatsUs.filter((_, i) => (i - (bars.findLast((at) => at <= i) ?? bars[0] ?? 0)) % 2 === 0);
  return withBeats(map, stays, bars.map((i) => beatsUs[i]), roundBpm(map.bpm / 2));
}

/** One beat to another time, never past its neighbours */
export function moveBeat(map: BeatMap, index: number, toUs: number): BeatMap {
  const { beatsUs } = map;
  const from = beatsUs[index];
  const lo = index > 0 ? beatsUs[index - 1] + CLOSEST_US : 0;
  const hi = index + 1 < beatsUs.length ? beatsUs[index + 1] - CLOSEST_US : songEndUs(map);
  const to = Math.round(Math.max(lo, Math.min(hi, toUs)));
  if (from === undefined || Number.isNaN(to) || lo > hi || to === from) return map;
  const move = (t: number) => (t === from ? to : t);
  return withBeats(map, beatsUs.map(move), map.downbeatsUs.map(move), undefined, move(map.dropUs));
}

export function addBeat(map: BeatMap, atUs: number): BeatMap {
  const near = map.beatsUs[nearestBeat(map, atUs)];
  if (!(atUs >= 0 && atUs < songEndUs(map)) || Math.abs(near - atUs) < CLOSEST_US) return map;
  return withBeats(map, [...map.beatsUs, atUs], map.downbeatsUs.length ? map.downbeatsUs : [atUs]);
}

/** When the first beat of a bar goes, the next one takes its place */
export function removeBeat(map: BeatMap, index: number): BeatMap {
  const { beatsUs, downbeatsUs } = map;
  const gone = beatsUs[index];
  if (gone === undefined) return map;
  return withBeats(map, beatsUs.filter((t) => t !== gone), downbeatsUs.map((t) => (t === gone ? beatsUs[index + 1] ?? gone : t)));
}

/** This beat becomes the first of a bar. All bars keep their length */
export function barStartsAt(map: BeatMap, index: number): BeatMap {
  const { beatsUs, downbeatsUs } = map;
  if (beatsUs[index] === undefined || downbeatsUs.includes(beatsUs[index])) return map;
  const bar = beatsPerBar(barStarts(map));
  return withBeats(map, beatsUs, beatsUs.filter((_, i) => (i - index) % bar === 0), map.bpm);
}

/** Back to the beats that were found */
export function foundBeats(map: BeatMap): BeatMap {
  if (!map.music?.found) return map;
  const { found, ...music } = map.music;
  return { ...map, ...found, music };
}

export const isCorrected = (map: BeatMap): boolean => map.music?.found !== undefined;
