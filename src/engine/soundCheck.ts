import { gated, shortTerm, SILENCE } from "./loudness";
import { wordsOnTimeline } from "./speech";
import { US_PER_SEC, type AudioSegment, type DraftDocument } from "./types";
import { dbToGain, voiceSpans } from "./voiceDuck";

/**
 * What a sound editor checks before a mix leaves the house, on the finished sound: is every word clear, does nothing
 * jump, click or tear, does the song join on the beat, is it as loud as other videos. And the first steps of a mix, in
 * the order they are done by hand: even voices, music around them, clean edges, and the overall level last.
 */

export interface SoundReading {
  overall: number;
  peakDb: number;
  clippedAt: number[];
  /** Left and right */
  sides: number[];
  /** Loudness of 0.4 s in tenths of a LUFS, one value every 0.1 s. The parts are as they go into the mix */
  mix: number[];
  voice: number[] | null;
  music: number[] | null;
  effects: number[] | null;
  /** How loud each sound is in its first and last moment, in dB before its volume */
  edges: Array<{ id: string; start: number; end: number }>;
  warning: string | null;
  /** The overall level at which this was measured, when a loudness was asked for */
  level?: number;
}

export interface SoundProblem {
  at?: number;
  weight: number;
  problem: string;
  try: string;
}

/** What short videos are played at. Louder ones are only turned down */
export const SOCIAL_LUFS = -14;
export const PEAK_LIMIT_DB = -1;
/** Music this far below a voice leaves every word clear */
export const VOICE_GAP = 9;
const LEAST_GAP = 6;
const AUDIBLE = -50;
const STEP = 0.1;
const sec = (us: number) => Math.round(us / 1000) / 1000;
const round = (v: number) => Math.round(v * 10) / 10;

export const tenths = (blocks: Float32Array) => Array.from(blocks, (v) => Math.round(v * 10));
export function powerDb(x: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
  return sum ? Math.max(-120, 10 * Math.log10(sum / x.length)) : -120;
}

/** Loudness of a sound's first and last 20 ms */
export function edgeLevels(x: Float32Array, rate: number, s: AudioSegment): { start: number; end: number } {
  const at = (us: number) => Math.round((us / US_PER_SEC) * rate);
  const piece = Math.round(rate * 0.02);
  const [from, to] = [at(s.sourceRange.startUs), Math.min(x.length, at(s.sourceRange.startUs + s.targetRange.durationUs * s.speed))];
  return { start: round(powerDb(x.subarray(from, from + piece))), end: round(powerDb(x.subarray(Math.max(from, to - piece), to))) };
}

/** Where a sound hits: the start of its loudest 10 ms, so a whoosh or an impact can be put on a moment */
export function loudestAt(x: Float32Array, rate: number, fromSec: number, toSec: number): number {
  const piece = Math.max(1, Math.round(rate * 0.01));
  let [best, most] = [fromSec, -1];
  for (let i = Math.max(0, Math.round(fromSec * rate)); i + piece <= Math.min(x.length, Math.round(toSec * rate)); i += piece) {
    let sum = 0;
    for (let k = i; k < i + piece; k++) sum += x[k] * x[k];
    if (sum > most) [best, most] = [i / rate, sum];
  }
  return best;
}

/** Only values whose whole 0.4 s lie in the stretch, or the nearest one of a short stretch */
function between(blocks: number[], fromUs: number, toUs: number): number[] {
  const from = Math.max(0, Math.round(fromUs / US_PER_SEC / STEP));
  const to = Math.round((toUs / US_PER_SEC - 0.4) / STEP);
  return blocks.slice(Math.min(from, blocks.length - 1), Math.max(from + 1, to + 1)).map((v) => v / 10);
}
const loudIn = (blocks: number[], fromUs: number, toUs: number) => gated(between(blocks, fromUs, toUs));

/** Sentences rather than whole stretches of talk, so a finding names a moment */
function lines(draft: DraftDocument): Array<[number, number]> {
  const words = wordsOnTimeline(draft);
  if (!words.length) return voiceSpans(draft).map(([a, b]) => [a, b]);
  const out: Array<[number, number]> = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && w.startUs - last[1] < 350_000 && w.endUs - last[0] < 5 * US_PER_SEC) last[1] = Math.max(last[1], w.endUs);
    else out.push([w.startUs, w.endUs]);
  }
  return out.filter(([a, b]) => b - a > 250_000);
}

const songsOf = (draft: DraftDocument) => {
  const songs = new Map(draft.materials.audios.filter((a) => a.kind !== "sfx" && a.kind !== "voiceover").map((a) => [a.id, a]));
  return draft.audioSegments.filter((s) => songs.has(s.materialId) && !s.muted && s.volume > 0).map((s) => ({ s, song: songs.get(s.materialId)! }));
};
const endOf = (s: AudioSegment) => s.targetRange.startUs + s.targetRange.durationUs;
const sourceEnd = (s: AudioSegment) => s.sourceRange.startUs + s.targetRange.durationUs * s.speed;
/** The same recording goes on, so there is nothing to hear */
const goesOn = (a: AudioSegment, b: AudioSegment) => a.materialId === b.materialId && Math.abs(endOf(a) - b.targetRange.startUs) < 5000 && Math.abs(sourceEnd(a) - b.sourceRange.startUs) < 5000;
const TINY_FADE_US = 12_000;

/** Edges that would click or end a sound in the middle of a note */
function hardEdges(draft: DraftDocument, reading: SoundReading): Array<{ s: AudioSegment; side: "start" | "end" }> {
  return reading.edges.flatMap(({ id, start, end }) => {
    const s = draft.audioSegments.find((x) => x.id === id)!;
    const loud = (db: number) => db + 20 * Math.log10(Math.max(1e-4, s.volume)) > -46;
    const others = draft.audioSegments.filter((x) => x !== s);
    return [
      ...(s.fadeInUs < 6000 && loud(start) && s.sourceRange.startUs > 1000 && !others.some((x) => goesOn(x, s)) ? [{ s, side: "start" as const }] : []),
      ...(s.fadeOutUs < 6000 && loud(end) && !others.some((x) => goesOn(s, x)) ? [{ s, side: "end" as const }] : []),
    ];
  });
}

/** Loudness of the voice and the distance to the music, for each line */
function voiceLines(draft: DraftDocument, reading: SoundReading) {
  if (!reading.voice) return [];
  return lines(draft).flatMap(([from, to]) => {
    const voice = loudIn(reading.voice!, from, to);
    if (voice <= AUDIBLE) return [];
    const music = reading.music ? loudIn(reading.music, from, to) : SILENCE;
    return [{ from, to, voice, gap: voice - music }];
  });
}

export function judgeSound(draft: DraftDocument, reading: SoundReading, target = SOCIAL_LUFS) {
  const problems: SoundProblem[] = [];
  const say = (weight: number, problem: string, fix: string, atUs?: number) => problems.push({ ...(atUs === undefined ? {} : { at: sec(atUs) }), weight, problem, try: fix });
  const spoken = voiceLines(draft, reading);

  if (reading.overall <= SILENCE + 1) say(20, "Nothing can be heard", "Put a song on the timeline with set_project, or give the clips a volume");
  else {
    const off = reading.overall - target;
    // Never above a bad balance: that comes first, and level cannot repair it
    if (Math.abs(off) > 1.5) say(Math.min(8, 3 + Math.abs(off)), `${round(Math.abs(off))} dB ${off > 0 ? "louder" : "quieter"} than other videos (${round(reading.overall)} LUFS, ${target} is usual)`, off > 0 ? "Turn everything down with mix_sound. The apps would do it anyway" : "Bring the parts into balance first, then lift everything with mix_sound");
  }
  if (reading.clippedAt.length) say(12, `The sound tears: it hits the ceiling at ${reading.clippedAt.slice(0, 5).map(round).join(", ")} s`, "Turn the loud part down, or everything", reading.clippedAt[0] * US_PER_SEC);
  else if (reading.peakDb > PEAK_LIMIT_DB + 0.2) say(5, `The highest peak is ${round(reading.peakDb)} dB. Above ${PEAK_LIMIT_DB} the apps' own compression can make it crackle`, "mix_sound leaves that room");

  const drowned = spoken.filter((l) => l.gap < LEAST_GAP);
  if (drowned.length) {
    const worst = [...drowned].sort((a, b) => a.gap - b.gap)[0];
    say(Math.min(16, 8 + drowned.length), `Music covers the voice in ${drowned.length} of ${spoken.length} lines. Worst at ${sec(worst.from)} s: the voice is only ${round(worst.gap)} dB above it`, `mix_sound, or lower the song and give it under_voice. ${VOICE_GAP} dB is clear`, worst.from);
  }
  const usual = [...spoken.map((l) => l.voice)].sort((a, b) => a - b)[spoken.length >> 1];
  spoken.filter((l) => Math.abs(l.voice - usual) > 6).slice(0, 3).forEach((l) => say(4, `The voice is ${round(Math.abs(l.voice - usual))} dB ${l.voice > usual ? "louder" : "quieter"} than usual in this line`, "Fine when it is acted. Otherwise change that clip's volume", l.from));

  const hard = hardEdges(draft, reading);
  hard.slice(0, 4).forEach(({ s, side }) => say(side === "end" && endOf(s) >= draft.durationUs - 50_000 ? 7 : 4, side === "start" ? `${s.id} starts in the middle of a loud sound and can click` : `${s.id} is chopped off while it is loud`,
    side === "start" ? "A fade_in of 0.01 s, or start it on a beat" : "Let it end by itself, end on a hit, or give it a fade_out", side === "start" ? s.targetRange.startUs : endOf(s)));

  const songs = songsOf(draft).sort((a, b) => a.s.targetRange.startUs - b.s.targetRange.startUs);
  songs.forEach(({ s, song }, i) => {
    const next = songs[i + 1];
    if (!next || next.song !== song || goesOn(s, next.s) || Math.abs(endOf(s) - next.s.targetRange.startUs) > 60_000 || !song.beatMap.music?.steady || !song.beatMap.bpm) return;
    const beats = song.beatMap.beatsUs;
    const apart = (us: number) => beats.reduce((best, b) => (Math.abs(us - b) < Math.abs(best) ? us - b : best), Infinity);
    const beatUs = (60 / song.beatMap.bpm) * US_PER_SEC;
    let slip = Math.abs(apart(sourceEnd(s)) - apart(next.s.sourceRange.startUs)) % beatUs;
    slip = Math.min(slip, beatUs - slip);
    if (slip > 45_000) say(8, `The song stumbles: the two parts join ${Math.round(slip / 1000)} ms off the beat`, "Join on the first beat of a bar on both sides, get_beats gives them, and overlap them by a tiny fade", next.s.targetRange.startUs);
  });

  // A hole in the sound is only a tool right before a drop
  const drops = songs.flatMap(({ s, song }) => (song.beatMap.music?.dropsUs ?? []).map((d) => s.targetRange.startUs + (d - s.sourceRange.startUs) / s.speed));
  let holes = 0;
  for (let i = 5, from = -1; i < reading.mix.length - 5; i++) {
    const quiet = reading.mix[i] <= -600;
    if (quiet && from < 0) from = i;
    if (!quiet && from >= 0) {
      const [a, b] = [(from + 4) * STEP * US_PER_SEC, i * STEP * US_PER_SEC];
      if (b - a > 250_000 && !drops.some((d) => d > a && d - b < 400_000) && holes++ < 3) say(5, `Dead silence for ${sec(b - a)} s. Real places are never fully silent`, "Let the song or the sound of a clip go on underneath", a);
      from = -1;
    }
  }
  if (reading.sides.length === 2 && Math.abs(reading.sides[0] - reading.sides[1]) > 9 && reading.overall > SILENCE + 1) say(6, `Nearly everything comes from the ${reading.sides[0] > reading.sides[1] ? "left" : "right"}`, "Check the pan of the sounds, or whether a recording has only one side");

  const seconds = Math.round(1 / STEP);
  const short = shortTerm(Float32Array.from(reading.mix, (v) => v / 10));
  return {
    score: Math.max(0, 100 - Math.round(problems.reduce((sum, p) => sum + p.weight, 0))),
    fix_first: problems.sort((a, b) => b.weight - a.weight).map(({ weight: _, ...p }) => p),
    measured: {
      loudness: round(reading.overall), wanted: target, highest_peak: round(reading.peakDb),
      ...(spoken.length ? { voice_lines: spoken.length, voice_above_music: reading.music ? round(Math.min(40, [...spoken.map((l) => l.gap)].sort((a, b) => a - b)[spoken.length >> 1])) : "no music" } : {}),
      // The shape of the edit: a flat line has no story
      loudness_each_second: Array.from(short).filter((_, i) => i % (seconds * Math.max(1, Math.ceil(short.length / seconds / 60))) === 0).map((v) => Math.round(v)),
    },
    ...(reading.warning ? { note: reading.warning } : {}),
  };
}

export interface MixOptions {
  /** Decibels between voice and music */
  gap?: number;
  voices?: boolean;
  music?: boolean;
  edges?: boolean;
}

const clampVolume = (v: number) => Math.round(Math.max(0.01, Math.min(2, v)) * 1000) / 1000;

/** Everything but the overall level. Changes only volumes and fades, and says what it did */
export function balanceParts(draft: DraftDocument, reading: SoundReading, options: MixOptions = {}): { draft: DraftDocument; done: string[] } {
  const done: string[] = [];
  const next: DraftDocument = { ...draft, videoSegments: [...draft.videoSegments], audioSegments: [...draft.audioSegments] };
  const spoken = voiceLines(draft, reading);

  // 1. The voice alone. A clip's own sound cannot go above 1, so the loud ones come down to the quiet ones
  let lowered = 0;
  if (options.voices !== false && spoken.length) {
    const talking = draft.videoSegments.flatMap((s) => {
      const [from, to] = [s.targetRange.startUs, s.targetRange.startUs + s.targetRange.durationUs];
      const own = spoken.filter((l) => l.from >= from - 100_000 && l.to <= to + 100_000);
      return s.trackIndex === 0 && !s.muted && own.length ? [{ s, loud: gated(own.map((l) => l.voice)) }] : [];
    });
    const loudest = Math.max(...talking.map((t) => t.loud));
    const aim = Math.min(...talking.map((t) => t.loud).filter((l) => l > loudest - 9)) + 1;
    for (const { s, loud } of talking) {
      if (loud - aim < 1) continue;
      next.videoSegments = next.videoSegments.map((x) => (x.id === s.id ? { ...x, volume: clampVolume((x.volume ?? 1) * dbToGain(aim - loud)) } : x));
      lowered = Math.max(lowered, loud - aim);
    }
    if (lowered) done.push(`evened out the voice between clips (up to ${round(lowered)} dB)`);
  }

  // 2. The music around it: a step down that is always there, and a gentle dip under the words
  if (options.music !== false && spoken.length && reading.music) {
    const gap = options.gap ?? VOICE_GAP;
    const dip = Math.max(0, Math.min(6, gap - 4));
    const songs = new Set(songsOf(draft).map(({ s }) => s.id));
    let most = 0;
    next.audioSegments = next.audioSegments.map((s) => {
      const under = songs.has(s.id) ? spoken.filter((l) => l.to > s.targetRange.startUs && l.from < endOf(s)) : [];
      if (!under.length) return s;
      const gaps = under.map((l) => l.gap).sort((a, b) => a - b);
      const now = gaps[under.length >> 1];
      if (now > 45) return s;
      // A line that is spoken softly needs a little more room than the usual one
      const more = Math.max(0, Math.min(3, LEAST_GAP + 1 - (gap - (now - gaps[0]))));
      most = Math.max(most, more);
      // The voice went down as well where it was evened out
      const by = now - gap - lowered / 2 + dip - (s.underVoiceDb ?? 0);
      return { ...s, volume: clampVolume(s.volume * dbToGain(by)), underVoiceDb: round(dip + more) };
    });
    done.push(`music about ${Math.round(gap + most)} dB below the voice, ${Math.round(dip + most)} dB of that only while somebody speaks`);
  }

  // 3. Edges
  if (options.edges !== false) {
    const hard = hardEdges(draft, reading);
    for (const { s, side } of hard) {
      const last = side === "end" && songsOf(draft).some((x) => x.s.id === s.id) && endOf(s) >= draft.durationUs - 50_000;
      const fade = last ? Math.min(800_000, Math.round(s.targetRange.durationUs / 4)) : TINY_FADE_US;
      next.audioSegments = next.audioSegments.map((x) => (x.id === s.id ? { ...x, ...(side === "start" ? { fadeInUs: fade } : { fadeOutUs: fade }) } : x));
    }
    if (hard.length) done.push(`${hard.length} hard edge(s) of sounds softened`);
  }
  return { draft: next, done };
}
