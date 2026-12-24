import { endUs, nearest, secondsLabel, timelineEndUs, uniqueId, v1Segments } from "./aiDirectorGrid";
import { layCuts, matteStillCovers, sourceTemplates, withoutSplitScreens, type SourceTemplate } from "./aiDirectorRecut";
import { addHits, canHit, frameOf, frameUs, onFrameUs, randomFrom, removeHits, type Hit } from "./hitMoves";
import { isBlank, landOn, momentsOf, shotAround, shotsOf } from "./landing";
import { activeBeatMap } from "./musicFollow";
import { createDefaultAudioSegment, type DraftDocument, type MusicHit, type VideoMaterial, type VideoSegment } from "./types";

export const HIT_KINDS = ["punch", "shake", "flash", "split", "glitch"] as const;
export type HitKind = (typeof HIT_KINDS)[number];

export const PACES = ["calm", "normal", "fast"] as const;
export const CUT_MODES = ["new", "move", "keep"] as const;

export interface SyncOptions {
  /** Same project, same options, same seed: same edit */
  seed: number;
  /** new = cut the footage again to the song, move = pull the cuts that are there onto the nearest beats, keep = leave them */
  cuts: (typeof CUT_MODES)[number];
  /** Speed ramps whose slow moment lands on a beat */
  ramps: boolean;
  /** Which hit moves may be used, [] = none */
  hits: HitKind[];
  pace: (typeof PACES)[number];
  /** 0..1 */
  strength: number;
}

export interface SyncStep {
  atUs: number;
  what: "cut" | "ramp" | "hit" | "drop";
  /** Plain words, for people and agents */
  text: string;
}

export interface SyncPlan {
  options: SyncOptions;
  /** The edit with the plan carried out */
  draft: DraftDocument;
  steps: SyncStep[];
  summary: string;
  /** What could not be done, in plain words */
  notes: string[];
}

export const DEFAULT_SYNC: SyncOptions = { seed: 1, cuts: "new", ramps: true, hits: [...HIT_KINDS], pace: "normal", strength: 0.6 };

/** The song as it plays on the timeline: every clip of it, with its trim and its speed */
export interface TimelineMusic {
  startUs: number;
  endUs: number;
  beatsUs: number[];
  barsUs: number[];
  dropsUs: number[];
  hits: MusicHit[];
  sections: Array<{ startUs: number; endUs: number; energy: number }>;
}

export function timelineMusic(draft: DraftDocument): TimelineMusic | null {
  const map = activeBeatMap(draft);
  const song = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  if (!map || !song) return null;
  const whole = { startUs: 0, durationUs: song.durationUs };
  const placed = draft.audioSegments.filter((s) => s.materialId === song.id);
  const clips = placed.length ? placed : [{ sourceRange: whole, targetRange: whole, speed: 1 }];
  const at = <T>(list: T[], time: (item: T) => number, put: (item: T, us: number) => T) =>
    clips.flatMap((c) =>
      list.flatMap((item) => {
        const local = (time(item) - c.sourceRange.startUs) / (c.speed || 1);
        return local >= 0 && local < c.targetRange.durationUs ? [put(item, Math.round(c.targetRange.startUs + local))] : [];
      })
    );
  const times = (list: number[]) => [...new Set(at(list, (t) => t, (_, us) => us))].sort((a, b) => a - b);
  return {
    startUs: Math.min(...clips.map((c) => c.targetRange.startUs)),
    endUs: Math.max(...clips.map((c) => endUs(c.targetRange))),
    beatsUs: times(map.beatsUs),
    barsUs: times(map.downbeatsUs),
    // In their own order: strongest first
    dropsUs: at(map.music?.dropsUs ?? (map.dropUs > 0 ? [map.dropUs] : []), (t) => t, (_, us) => us),
    hits: at(map.music?.hits ?? [], (h) => h.atUs, (h, atUs) => ({ ...h, atUs })).sort((a, b) => a.atUs - b.atUs),
    sections: clips.flatMap((c) =>
      (map.music?.sections ?? []).flatMap((s) => {
        const place = (us: number) => Math.round(c.targetRange.startUs + Math.max(0, Math.min(c.targetRange.durationUs, (us - c.sourceRange.startUs) / (c.speed || 1))));
        const [startUs, end] = [place(s.startUs), place(s.endUs)];
        return end > startUs ? [{ startUs, endUs: end, energy: s.energy }] : [];
      })
    ),
  };
}

/** A beat of the edit with everything a choice needs */
interface Beat {
  atUs: number;
  /** Kick or snare on it, 0..1 */
  hit: number;
  bar: boolean;
  drop: boolean;
  energy: number;
}

const NEAR_US = 45_000;

function beatsOf(music: TimelineMusic): Beat[] {
  const bars = new Set(music.barsUs);
  const drops = new Set(music.dropsUs.map((d) => nearest(music.beatsUs, d)));
  const drums = music.hits.filter((h) => h.band !== "hat");
  let first = 0;
  return music.beatsUs.map((atUs) => {
    while (first < drums.length && drums[first].atUs < atUs - NEAR_US) first++;
    let hit = 0;
    for (let i = first; i < drums.length && drums[i].atUs <= atUs + NEAR_US; i++) hit = Math.max(hit, drums[i].strength);
    const energy = music.sections.find((s) => atUs >= s.startUs - NEAR_US && atUs < s.endUs - NEAR_US)?.energy ?? 0.6;
    return { atUs, hit, bar: bars.has(atUs), drop: drops.has(atUs), energy };
  });
}

/** Beats from one cut to the next: calm, middle and loud parts of the song */
const CUT_EVERY = { calm: [8, 4, 4], normal: [4, 4, 2], fast: [4, 2, 1] } as const;
const SHORTEST_US = { calm: 700_000, normal: 380_000, fast: 260_000 } as const;
const levelOf = (energy: number) => (energy < 0.45 ? 0 : energy < 0.75 ? 1 : 2);

/** Beats to cut on. A drop always gets a cut, and the shots right after it are shorter */
function chooseCuts(beats: Beat[], from: number, to: number, { seed, pace }: SyncOptions): Beat[] {
  const random = randomFrom(seed, 1);
  const cuts: Beat[] = [];
  let last = from;
  let sinceDrop = Infinity;
  for (let i = 0; i < beats.length; ) {
    const here = beats[i];
    const every = Math.max(1, CUT_EVERY[pace][levelOf(here.energy)] / (sinceDrop < 8 ? 2 : 1));
    // Around the usual length, the beat with the clearest hit wins
    const reach = Math.max(1, Math.round(every * 0.5));
    let best = -1;
    let bestScore = -Infinity;
    for (let k = Math.max(1, every - reach); k <= every + reach && i + k - 1 < beats.length; k++) {
      const beat = beats[i + k - 1];
      const score = beat.hit + (beat.bar ? 0.4 : 0) + random() * 0.35 - (Math.abs(k - every) / every) * 0.9;
      const fits = beat.atUs - last >= SHORTEST_US[pace] && to - beat.atUs >= SHORTEST_US[pace];
      if (fits && score > bestScore) [best, bestScore] = [i + k - 1, score];
      if (beat.drop && beat.atUs > last && to - beat.atUs >= SHORTEST_US[pace]) {
        best = i + k - 1;
        break;
      }
    }
    if (best < 0) {
      i += every + reach;
      continue;
    }
    // A cut too close before a drop would steal from it
    if (beats[best].drop && cuts.length && beats[best].atUs - last < SHORTEST_US[pace]) cuts.pop();
    cuts.push(beats[best]);
    last = beats[best].atUs;
    sinceDrop = beats[best].drop ? 0 : sinceDrop + best + 1 - i;
    i = best + 1;
  }
  return cuts;
}

interface Shot {
  template: SourceTemplate;
  /** Where its clips may take their picture from. A long take gives several entries with the same limits */
  startUs: number;
  endUs: number;
  moments: Array<{ sourceUs: number; strength: number }>;
}

const TAKE_US = 4_000_000;

/** What to show of a shot: where movements stop, or places spread over it when nothing moves clearly */
function piecesOf(material: VideoMaterial, startUs: number, end: number): Shot["moments"][] {
  const count = Math.max(1, Math.round((end - startUs) / TAKE_US));
  const length = (end - startUs) / count;
  return Array.from({ length: count }, (_, i) => {
    const from = startUs + i * length;
    const moments = momentsOf(material, from, from + length).slice(0, 6);
    return moments.length ? moments : [0.5, 0.25, 0.75].map((share) => ({ sourceUs: Math.round(from + length * share), strength: 0 }));
  });
}

/** Everything there is to show, shot by shot in the order of the edit or of the media bin */
function shotList(draft: DraftDocument): Shot[] {
  const seen = new Set<string>();
  return sourceTemplates(draft).flatMap((template) => {
    const { material, segment } = template;
    const inShots = material.kind === "video" && material.sceneCuts;
    const range = segment?.sourceRange ?? { startUs: 0, durationUs: material.durationUs };
    let ranges = [{ startUs: range.startUs, endUs: Math.min(material.durationUs, range.startUs + range.durationUs) }];
    // An earlier sync only shows pieces, so start again from the footage it had
    const allowed = segment ? segment.footage : ranges[0];
    if (allowed) {
      const inside = inShots ? shotsOf(material) : [allowed];
      ranges = inside.map((s) => ({ startUs: Math.max(s.startUs, allowed.startUs), endUs: Math.min(s.endUs, allowed.endUs) }));
    }
    return ranges.flatMap(({ startUs, endUs: end }) => {
      const key = `${material.id} ${startUs} ${end}`;
      if (seen.has(key) || end - startUs < 200_000 || isBlank(material, (startUs + end) / 2)) return [];
      seen.add(key);
      return piecesOf(material, startUs, end).map((moments) => ({ template, startUs, endUs: end, moments }));
    });
  });
}

interface Pick {
  shot: Shot;
  moment: number;
}

/** A shot for every slot: the footage in its order, spread over the whole edit, and the strongest moments on the drops */
function pickShots(shots: Shot[], slots: Array<{ durationUs: number; drop: boolean; energy: number }>, seed: number): Pick[] {
  const random = randomFrom(seed, 2);
  const used = new Map<Shot, number>();
  const take = (shot: Shot): Pick => {
    const n = used.get(shot) ?? 0;
    used.set(shot, n + 1);
    return { shot, moment: shot.moments[n % shot.moments.length].sourceUs };
  };
  const fits = (shot: Shot, slot: { durationUs: number }) => shot.endUs - shot.startUs >= slot.durationUs * 0.45;
  const picks: Array<Pick | null> = slots.map(() => null);
  const ranked = [...shots].sort((a, b) => b.moments[0].strength - a.moments[0].strength);
  if (shots.length > 2) {
    slots.forEach((slot, i) => {
      const best = slot.drop && ranked.find((s) => !used.has(s) && fits(s, slot));
      if (best) picks[i] = take(best);
    });
  }
  const free = shots.filter((s) => !used.has(s));
  const line = free.length ? free : shots;
  const open = slots.map((_, i) => i).filter((i) => !picks[i]);
  open.forEach((i, n) => {
    const slot = slots[i];
    const [from, to] = [Math.floor((n * line.length) / open.length), Math.floor(((n + 1) * line.length) / open.length)];
    // More shots than slots: the best of the ones whose turn it is. More slots than shots: round and round
    const turn = line.length >= open.length ? line.slice(from, Math.max(from + 1, to)) : [line[n % line.length]];
    const around = [...turn, ...line.map((_, k) => line[(from + k) % line.length])];
    const neighbour = (s: Shot) => shots.length > 1 && (picks[i - 1]?.shot === s || picks[i + 1]?.shot === s);
    const choice = turn.filter((s) => fits(s, slot) && !neighbour(s));
    const score = (s: Shot) => s.moments[0].strength * slot.energy + random() * 0.4;
    const best = choice.map((s) => [score(s), s] as const).sort((a, b) => b[0] - a[0])[0]?.[1];
    picks[i] = take(best ?? around.find((s) => fits(s, slot) && !neighbour(s)) ?? around.find((s) => !neighbour(s)) ?? turn[0]);
  });
  return picks as Pick[];
}

/** Shows a moment at a given time with the speed unchanged, or slower when the shot is too short */
function showMoment(seg: VideoSegment, shot: { startUs: number; endUs: number }, moment: number, atUs: number): VideoSegment {
  const length = shot.endUs - shot.startUs;
  const need = Math.min(length, seg.targetRange.durationUs);
  const speed = need / seg.targetRange.durationUs;
  const want = moment - (atUs - seg.targetRange.startUs) * speed;
  const startUs = Math.round(Math.max(shot.startUs, Math.min(shot.endUs - need, want)));
  return { ...seg, speedCurve: "none", speedGraph: undefined, speed, sourceRange: { startUs, durationUs: Math.round(need) } };
}

/** The beat inside a clip a movement should land on: the clearest hit in its middle */
function landingBeat(beats: Beat[], seg: VideoSegment): Beat | null {
  const { startUs, durationUs } = seg.targetRange;
  const share = (b: Beat) => (b.atUs - startUs) / durationUs;
  const inside = beats.filter((b) => share(b) >= 0.25 && share(b) <= 0.68);
  const score = (b: Beat) => b.hit + (b.bar ? 0.3 : 0) - Math.abs(share(b) - 0.45);
  return inside.reduce<Beat | null>((best, b) => (!best || score(b) > score(best) ? b : best), null);
}

const RAMP_FROM_US = 650_000;

/** Cuts the footage again to the song */
function newCuts(before: DraftDocument, music: TimelineMusic, beats: Beat[], options: SyncOptions, steps: SyncStep[], notes: string[]): DraftDocument {
  const draft = withoutSplitScreens(before);
  if (draft !== before) notes.push("Split screens are taken apart, because the new cuts fall at other places.");
  const shots = shotList(draft);
  if (!shots.length) throw new Error("Add footage first: there is no video or picture to cut.");
  const v1End = Math.max(0, ...v1Segments(draft).map((s) => endUs(s.targetRange)));
  const footage = [...new Map(shots.map((s) => [`${s.template.material.id} ${s.startUs}`, s.endUs - s.startUs])).values()].reduce((a, b) => a + b, 0);
  const end = onFrameUs(draft, Math.min(music.endUs, v1End || music.startUs + footage));
  const inRange = beats.filter((b) => b.atUs < end);
  const cuts = chooseCuts(inRange, 0, end, options).map((b) => ({ ...b, atUs: onFrameUs(draft, b.atUs) }));
  if (!cuts.length) throw new Error("The edit is too short to cut on the beats of this song.");
  const edges = [0, ...cuts.map((c) => c.atUs), end];
  const slots = edges.slice(1).map((to, i) => ({ durationUs: to - edges[i], drop: i > 0 && cuts[i - 1].drop, energy: i > 0 ? cuts[i - 1].energy : (beats[0]?.energy ?? 0.5) }));
  const picks = pickShots(shots, slots, options.seed);
  if (new Set(picks.map((p) => p.shot)).size < picks.length) notes.push(`There is less footage than the ${picks.length} clips need, so some shots are shown more than once, at other moments when they have any.`);
  if (end < music.endUs - 1_000_000) notes.push(`The edit is as long as ${v1End ? "your clips on V1" : "your footage"} (${secondsLabel(end)}), the song goes on longer.`);
  if (v1End > end + 1_000_000) notes.push(`The song ends at ${secondsLabel(end)}, so V1 ends there too. It was ${secondsLabel(v1End)} long.`);

  const random = randomFrom(options.seed, 3);
  const main = layCuts(draft, edges, (i) => picks[i].shot.template).map((seg, i): VideoSegment => {
    const { shot, moment } = picks[i];
    const material = shot.template.material;
    const { segment } = shot.template;
    const footage = segment?.footage ?? { startUs: segment?.sourceRange.startUs ?? 0, endUs: segment ? endUs(segment.sourceRange) : material.durationUs };
    const plain: VideoSegment = { ...seg, land: undefined, footage, transitionIn: { kind: "none", durationUs: 0 } };
    if (material.kind !== "video") return plain;
    const beat = landingBeat(inRange, seg);
    const atUs = beat ? onFrameUs(draft, beat.atUs) : seg.targetRange.startUs + Math.round(seg.targetRange.durationUs * 0.4);
    const still = { ...showMoment(plain, shot, moment, atUs), land: { sourceUs: moment, atUs } };
    const wants = options.ramps && beat && seg.targetRange.durationUs >= RAMP_FROM_US && random() < 0.35 + slots[i].energy * 0.6;
    const done = wants ? ramped(still, material, { sourceUs: moment, atUs }, options, steps, shot) : still;
    if (!done.mask?.matteMaterialId || !segment || matteStillCovers(draft, done.mask, segment, done.sourceRange)) return done;
    return { ...done, mask: { ...done.mask, matteMaterialId: undefined } };
  });
  const cutout = (s: VideoSegment | null) => s?.mask?.kind === "ai-matte";
  const open = main.filter((s) => cutout(s) && !s.mask?.matteMaterialId).length;
  if (open) notes.push(`${open} clip(s) show footage their cutout was not made for. Make their cutouts again.`);
  cuts.forEach((c, i) => {
    const name = picks[i + 1].shot.template.material.name;
    steps.push({ atUs: c.atUs, what: c.drop ? "drop" : "cut", text: `${c.drop ? "Drop: cut" : "Cut"} to ${name} at ${secondsLabel(picks[i + 1].moment)} of the footage` });
  });
  return { ...draft, videoSegments: [...main, ...draft.videoSegments.filter((s) => s.trackIndex !== 0)] };
}

function ramped(seg: VideoSegment, material: VideoMaterial, land: { sourceUs: number; atUs: number }, { strength }: SyncOptions, steps: SyncStep[], within: { startUs: number; endUs: number }): VideoSegment {
  try {
    const done = landOn(seg, material, land, { fast: 1.5 + 1.8 * strength, slow: 0.6 - 0.35 * strength, within });
    steps.push({ atUs: land.atUs, what: "ramp", text: `Rush in, then slow on the moment at ${secondsLabel(land.sourceUs)} of ${material.name}` });
    return done;
  } catch {
    // Too little footage around the moment: the clip simply runs at one speed
    return seg;
  }
}

/** Pulls the cuts that are there onto beats. What starts or ends with a cut on another track goes along */
function moveCuts(draft: DraftDocument, beats: Beat[], options: SyncOptions, steps: SyncStep[]): DraftDocument {
  const main = v1Segments(draft);
  const touching = (i: number) => i > 0 && Math.abs(endUs(main[i - 1].targetRange) - main[i].targetRange.startUs) <= frameUs(draft, 1);
  const starts = main.map((s) => s.targetRange.startUs);
  const ends = main.map((s) => endUs(s.targetRange));
  const moved = new Map<number, number>();
  const free = beats.map((b) => ({ ...b, atUs: onFrameUs(draft, b.atUs) }));
  main.forEach((seg, i) => {
    const from = seg.targetRange.startUs;
    if (i === 0 && from === 0) return;
    const least = i > 0 ? starts[i - 1] + SHORTEST_US[options.pace] : 0;
    const most = ends[i] - SHORTEST_US[options.pace];
    const gap = (b: Beat) => Math.abs(b.atUs - from) - (b.hit * 0.12 + (b.bar ? 0.1 : 0)) * 1_000_000;
    const best = free.filter((b) => b.atUs >= least && b.atUs <= most && (touching(i) || i === 0 || b.atUs >= ends[i - 1])).sort((a, b) => gap(a) - gap(b))[0];
    if (!best || Math.abs(best.atUs - from) > 700_000) return;
    if (touching(i)) ends[i - 1] = best.atUs;
    starts[i] = best.atUs;
    if (best.atUs === from) return;
    moved.set(from, best.atUs);
    steps.push({ atUs: best.atUs, what: best.drop ? "drop" : "cut", text: `Cut moved from ${secondsLabel(from)}` });
  });
  const near = 2 * frameUs(draft, 1);
  const along = (us: number) => {
    for (const [from, to] of moved) if (Math.abs(us - from) <= near) return us + to - from;
    return us;
  };
  const range = <T extends { startUs: number; durationUs: number }>(item: T): T => {
    const [from, to] = [along(item.startUs), along(item.startUs + item.durationUs)];
    return to > from ? { ...item, startUs: from, durationUs: to - from } : item;
  };
  const byId = new Map(main.map((seg, i) => {
    const targetRange = { startUs: starts[i], durationUs: ends[i] - starts[i] };
    const ratio = targetRange.durationUs / seg.targetRange.durationUs;
    if (ratio === 1 && starts[i] === seg.targetRange.startUs) return [seg.id, seg];
    const material = draft.materials.videos.find((m) => m.id === seg.materialId);
    const { startUs, durationUs } = seg.sourceRange;
    // A cutout exists only for the footage it was made from
    const limit = seg.mask?.matteMaterialId ? startUs + durationUs : material?.kind === "video" ? Math.min(material.durationUs, shotAround(material, startUs + durationUs / 2)?.endUs ?? Infinity) : Infinity;
    const length = Math.round(Math.max(durationUs * Math.min(1, ratio), Math.min(durationUs * ratio, limit - startUs)));
    const next: VideoSegment = {
      ...seg, land: undefined, targetRange, sourceRange: { startUs, durationUs: length }, speed: seg.speed * (length / durationUs / ratio),
      keyframes: seg.keyframes.map((k) => ({ ...k, offsetUs: Math.round(k.offsetUs * ratio) })),
    };
    return [seg.id, next];
  }));
  let v2End = 0;
  const v2 = draft.videoSegments.filter((s) => s.trackIndex !== 0).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  for (const seg of v2) {
    const old = seg.targetRange;
    const wish = range(old);
    const from = Math.max(wish.startUs, v2End);
    const length = endUs(wish) - from;
    // Too little room in front of it: this clip stays where it was
    const targetRange = length >= old.durationUs * 0.5 ? { startUs: from, durationUs: length } : { ...old, startUs: Math.max(old.startUs, v2End), durationUs: Math.max(1, endUs(old) - Math.max(old.startUs, v2End)) };
    const ratio = targetRange.durationUs / old.durationUs;
    const footage = Math.round(seg.sourceRange.durationUs * Math.min(1, ratio));
    v2End = endUs(targetRange);
    byId.set(seg.id, { ...seg, targetRange, sourceRange: { ...seg.sourceRange, durationUs: footage }, speed: seg.speed * (footage / seg.sourceRange.durationUs / ratio) });
  }
  return {
    ...draft,
    videoSegments: draft.videoSegments.map((s) => byId.get(s.id) ?? s),
    effects: draft.effects.map(range),
    stickers: draft.stickers.map(range),
  };
}

/** Ramps for the clips of an edit that is already cut, unless they have a ramp of their own */
function addRamps(draft: DraftDocument, beats: Beat[], options: SyncOptions, steps: SyncStep[]): DraftDocument {
  return {
    ...draft,
    videoSegments: draft.videoSegments.map((seg) => {
      const material = draft.materials.videos.find((m) => m.id === seg.materialId);
      if (seg.trackIndex !== 0 || seg.speedCurve !== "none" || material?.kind !== "video" || seg.targetRange.durationUs < RAMP_FROM_US) return seg;
      const beat = landingBeat(beats, seg);
      const { startUs, durationUs } = seg.sourceRange;
      const moment = momentsOf(material, startUs, startUs + durationUs)[0];
      return beat && moment ? ramped(seg, material, { sourceUs: moment.sourceUs, atUs: onFrameUs(draft, beat.atUs) }, options, steps, { startUs, endUs: startUs + durationUs }) : seg;
    }),
  };
}

const HIT_WORDS: Record<HitKind, string> = { punch: "Zoom punch", shake: "Shake", flash: "Flash", split: "Colour split", glitch: "One-frame glitch" };

/** Which hits get a move: every drop, most cuts in loud parts, and the beats ramps land on. Quiet parts stay quiet */
function chooseHits(draft: DraftDocument, beats: Beat[], options: SyncOptions): Hit[] {
  const allowed = new Set(options.hits);
  if (!allowed.size) return [];
  const random = randomFrom(options.seed, 4);
  const main = v1Segments(draft);
  const cuts = new Set(main.slice(1).map((s) => frameOf(draft, s.targetRange.startUs)));
  const lands = new Set(main.flatMap((s) => (s.land && s.speedCurve === "custom" ? [frameOf(draft, s.land.atUs)] : [])));
  const end = Math.max(0, ...main.map((s) => endUs(s.targetRange)));
  const hits: Hit[] = [];
  const pick = (kinds: HitKind[]) => {
    const usable = kinds.filter((k) => allowed.has(k));
    return usable.length ? usable[Math.floor(random() * usable.length)] : null;
  };
  let last = -Infinity;
  let lastKind: HitKind | null = null;
  for (const beat of beats) {
    // The numbers are drawn for every beat, so one choice does not shift all the others
    const [chance, seed] = [random(), 1 + Math.floor(random() * 1e6)];
    const frame = frameOf(draft, beat.atUs);
    if (beat.atUs >= end || frame === 0) continue;
    const [onCut, landing] = [cuts.has(frame), lands.has(frame)];
    const add = (kind: HitKind, strength: number) => hits.push({ atUs: beat.atUs, kind, strength: Math.round(Math.min(1, strength) * 1000) / 1000, seed });
    const force = options.strength * (0.45 + 0.35 * beat.energy + 0.35 * beat.hit);
    if (beat.drop) {
      for (const kind of (["shake", "flash", "split"] as const).filter((k) => allowed.has(k))) add(kind, options.strength * 1.35);
      if (!allowed.has("shake") && allowed.has("punch")) add("punch", options.strength * 1.35);
    } else {
      const wish = beat.energy < 0.35 ? 0 : onCut ? 0.35 + 0.55 * beat.energy : landing ? 0.65 : beat.energy > 0.7 && beat.hit > 0.7 ? 0.25 : 0;
      if (chance >= wish || beat.atUs - last < 280_000) continue;
      const kinds: HitKind[] = onCut ? ["shake", "shake", "punch", "split", "glitch", "flash"] : landing ? ["punch", "punch", "split"] : ["punch"];
      const kind = pick(kinds.filter((k) => k !== lastKind || k === "shake" || k === "punch"));
      if (!kind) continue;
      add(kind, onCut || landing ? force : force * 0.6);
      lastKind = kind;
    }
    last = beat.atUs;
  }
  return hits;
}

/** Throws an Error with a plain sentence when there is nothing to sync */
export function planSync(draft: DraftDocument, options: SyncOptions): SyncPlan {
  const music = timelineMusic(draft);
  if (!music) throw new Error("Add a song first, then sync to it.");
  if (music.beatsUs.length < 4) throw new Error("No beat was found in this song. Add beats by hand, or take another song.");
  if (draft.trackControls.v1.locked) throw new Error("Track V1 is locked. Unlock it first.");
  const steps: SyncStep[] = [];
  const notes: string[] = [];
  const beats = beatsOf(music);
  let next = removeHits(draft);
  const song = draft.materials.audios.find((a) => a.id === draft.activeAudioId)!;
  const isPlaced = draft.audioSegments.some((s) => s.materialId === song.id);
  if (options.cuts === "new") next = newCuts(next, music, beats, options, steps, notes);
  else {
    if (!v1Segments(next).length) throw new Error("There are no clips on V1 yet. Choose new cuts.");
    if (options.cuts === "move") next = moveCuts(next, beats, options, steps);
    if (options.ramps) next = addRamps(next, beats, options, steps);
  }
  if (!isPlaced) {
    const length = Math.min(song.durationUs, Math.max(...v1Segments(next).map((s) => endUs(s.targetRange))));
    next = { ...next, audioSegments: [...next.audioSegments, createDefaultAudioSegment(uniqueId("song", next.audioSegments), song.id, length)] };
    notes.push("The song was not on the timeline yet, so it is placed at the start.");
  }
  const hits = chooseHits(next, beats, options).filter((h) => canHit(next, h));
  next = addHits(next, hits);
  for (const h of hits) steps.push({ atUs: onFrameUs(draft, h.atUs), what: "hit", text: `${HIT_WORDS[h.kind]}, strength ${Math.round(h.strength * 100)} %` });
  next.durationUs = Math.max(timelineEndUs(next), ...[...next.captions, ...next.effects, ...next.stickers].map((x) => x.startUs + x.durationUs));
  steps.sort((a, b) => a.atUs - b.atUs);
  const count = (what: SyncStep["what"][]) => steps.filter((s) => what.includes(s.what)).length;
  const words = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const cutWords = options.cuts === "keep" ? "cuts stay" : options.cuts === "move" ? `${words(count(["cut", "drop"]), "cut")} moved` : words(count(["cut", "drop"]), "cut");
  const summary = `Synced to ${song.name}: ${cutWords}, ${words(count(["ramp"]), "ramp")}, ${words(count(["hit"]), "hit move")}.`;
  return { options, draft: next, steps, summary, notes };
}
