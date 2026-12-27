/**
 * What is said in a video, without browser APIs: where nobody talks, which words are heard at which moment of the
 * timeline, taking stretches out of an edit, and the captions that follow the words.
 */
import { cutClip } from "./cutClip";
import { evaluateSpeedCurve, resolveSpeedGraph } from "./speedCurves";
import { US_PER_SEC, type DraftDocument, type KineticCaptionClip, type SpokenWord, type TalkCaptions, type VideoSegment } from "./types";

/** What the speech model hears with */
export const SPEECH_RATE = 16_000;
const WINDOW_SEC = 0.02;

type Span = [number, number];

/** Loudness of every 20 ms in dB */
function levelsOf(samples: Float32Array): Float32Array {
  const size = SPEECH_RATE * WINDOW_SEC;
  const levels = new Float32Array(Math.floor(samples.length / size));
  for (let i = 0; i < levels.length; i++) {
    let sum = 0;
    for (let n = i * size; n < (i + 1) * size; n++) sum += samples[n] * samples[n];
    levels[i] = 10 * Math.log10(sum / size + 1e-10);
  }
  return levels;
}

/** Quiet stretches of at least `least` seconds, in seconds. A noisy room is quiet too when nobody talks in it */
export function findPauses(samples: Float32Array, least = 0.2): Span[] {
  const levels = levelsOf(samples);
  if (!levels.length) return [];
  const sorted = Float32Array.from(levels).sort();
  const share = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const [floor, voice] = [share(0.05), share(0.92)];
  if (voice < -60) return [[0, levels.length * WINDOW_SEC]];
  // Above the noise of the room, and never so high that the quiet ends of words count as a pause
  const limit = Math.max(voice - 34, Math.min(floor + 9, voice - 17));
  const loud = Array.from(levels, (l) => l > limit);
  const fill = (what: boolean, shorter: number) => {
    for (let i = 0; i < loud.length; ) {
      let end = i;
      while (end < loud.length && loud[end] === loud[i]) end++;
      if (loud[i] === what && (end - i) * WINDOW_SEC < shorter) for (let n = i; n < end; n++) loud[n] = !what;
      i = end;
    }
  };
  fill(false, 0.08); // the closed lips of a p or t
  fill(true, 0.07); // a click of the mouse or the tongue
  const pauses: Span[] = [];
  for (let i = 0; i < loud.length; ) {
    let end = i;
    while (end < loud.length && loud[end] === loud[i]) end++;
    if (!loud[i] && (end - i) * WINDOW_SEC >= least) pauses.push([i * WINDOW_SEC, end * WINDOW_SEC]);
    i = end;
  }
  return pauses;
}

/** Pieces of at most `most` seconds for the speech model, cut where nobody talks */
export function speechPieces(lengthSec: number, pauses: Span[], most = 28): Span[] {
  const pieces: Span[] = [];
  let from = pauses[0]?.[0] === 0 ? Math.max(0, pauses[0][1] - 0.3) : 0;
  while (from < lengthSec - 0.1) {
    let to = Math.min(lengthSec, from + most);
    if (to < lengthSec) {
      const middles = pauses.map(([a, b]) => (a + b) / 2).filter((t) => t > from + 5 && t <= to);
      to = middles.at(-1) ?? to;
    }
    const talks = pauses.reduce((left, [a, b]) => left - Math.max(0, Math.min(b, to) - Math.max(a, from)), to - from);
    // Asked about silence, a speech model makes words up
    if (talks > 0.15) pieces.push([from, to]);
    from = to;
  }
  return pieces;
}

export interface TimelineWord {
  text: string;
  /** Timeline */
  startUs: number;
  endUs: number;
  clipId: string;
  mediaId: string;
  /** Place in the words of its video */
  index: number;
}

/** Timeline time at which a clip shows a moment of its footage */
function timelineUs(seg: VideoSegment, sourceUs: number): number {
  const { startUs, durationUs } = seg.targetRange;
  if (!resolveSpeedGraph(seg)) return startUs + (sourceUs - seg.sourceRange.startUs) / (seg.sourceRange.durationUs / durationUs);
  let [from, to] = [startUs, startUs + durationUs];
  for (let i = 0; i < 24; i++) {
    const middle = (from + to) / 2;
    if (evaluateSpeedCurve(seg, middle).sourceSec * US_PER_SEC < sourceUs) from = middle;
    else to = middle;
  }
  return from;
}

const talks = (seg: VideoSegment) => !seg.muted && (seg.volume ?? 1) > 0;

/** The words of the main track as they are heard, in order */
export function wordsOnTimeline(draft: DraftDocument): TimelineWord[] {
  const heard: TimelineWord[] = [];
  for (const seg of draft.videoSegments) {
    const speech = draft.materials.videos.find((m) => m.id === seg.materialId)?.speech;
    if (seg.trackIndex !== 0 || !talks(seg) || !speech) continue;
    const [from, to] = [seg.sourceRange.startUs, seg.sourceRange.startUs + seg.sourceRange.durationUs];
    const [first, last] = [seg.targetRange.startUs, seg.targetRange.startUs + seg.targetRange.durationUs];
    speech.words.forEach((word, index) => {
      // A word belongs to the clip that has its middle, so a cut never says it twice
      const middle = (word.startUs + word.endUs) / 2;
      if (middle < from || middle >= to) return;
      heard.push({
        text: word.text, index, clipId: seg.id, mediaId: seg.materialId,
        startUs: Math.round(Math.max(first, timelineUs(seg, word.startUs))), endUs: Math.round(Math.min(last, timelineUs(seg, word.endUs))),
      });
    });
  }
  return heard.sort((a, b) => a.startUs - b.startUs);
}

/** Pauses of the main track that are longer than `longerSec`, without the breath of `keepSec` that stays */
export function pausesOnTimeline(draft: DraftDocument, longerSec: number, keepSec: number): Span[] {
  const spans: Span[] = [];
  const end = Math.max(0, ...draft.videoSegments.filter((s) => s.trackIndex === 0).map((s) => s.targetRange.startUs + s.targetRange.durationUs));
  for (const seg of draft.videoSegments) {
    const speech = draft.materials.videos.find((m) => m.id === seg.materialId)?.speech;
    if (seg.trackIndex !== 0 || !talks(seg) || !speech) continue;
    const [from, to] = [seg.sourceRange.startUs, seg.sourceRange.startUs + seg.sourceRange.durationUs];
    for (const [a, b] of speech.pausesUs) {
      const [start, stop] = [timelineUs(seg, Math.max(a, from)), timelineUs(seg, Math.min(b, to))];
      if (Math.min(b, to) > Math.max(a, from)) spans.push([start, stop]);
    }
  }
  return joined(spans, 1000).flatMap(([start, stop]): Span[] => {
    const [atStart, atEnd] = [start < 1000, stop > end - 1000];
    if (stop - start < (atStart || atEnd ? keepSec + 0.1 : longerSec) * US_PER_SEC) return [];
    // More of the breath stays before the next word, because words start softly
    const [before, after] = [atStart ? 0 : keepSec * 0.42, atEnd ? 0 : keepSec * (atStart ? 0.75 : 0.58)];
    const cut: Span = [start + (atEnd ? keepSec * 1.6 : before) * US_PER_SEC, stop - after * US_PER_SEC];
    return cut[1] - cut[0] > 0.06 * US_PER_SEC ? [cut] : [];
  });
}

function joined(spans: Span[], gapUs: number): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + gapUs) last[1] = Math.max(last[1], b);
    else if (b > a) out.push([a, b]);
  }
  return out;
}

/** Nobody can follow a shot that is shorter */
const SHORTEST_US = 140_000;

/**
 * Takes stretches out of the whole edit and closes the gaps. What lies over the main track moves along; music under it
 * goes on without a cut and ends with the picture.
 */
export function takeOut(draft: DraftDocument, spans: Span[]): { draft: DraftDocument; removedUs: number } {
  const next = structuredClone(draft);
  const frame = US_PER_SEC / Math.max(1, draft.fps);
  const onFrame = (us: number) => Math.round(Math.round(us / frame) * frame);
  const main = next.videoSegments.filter((s) => s.trackIndex === 0).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  const end = Math.max(0, ...main.map((s) => s.targetRange.startUs + s.targetRange.durationUs));
  let gone = joined(spans.map(([a, b]): Span => [onFrame(Math.max(0, a)), onFrame(Math.min(end, b))]), 0);
  // Splinters between two cuts, or between a cut and the edge of a clip, go as well
  const edges = main.flatMap((s) => [s.targetRange.startUs, s.targetRange.startUs + s.targetRange.durationUs]);
  gone = joined(
    gone.map(([a, b]): Span => [
      edges.reduce((at, edge) => (edge < a && a - edge < SHORTEST_US ? Math.min(at, edge) : at), a),
      edges.reduce((at, edge) => (edge > b && edge - b < SHORTEST_US ? Math.max(at, edge) : at), b),
    ]),
    SHORTEST_US
  );
  if (!gone.length) return { draft: next, removedUs: 0 };

  const moved = (us: number) => us - gone.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, us) - a), 0);
  const taken = new Set(next.videoSegments.map((s) => s.id));
  const pieceId = (id: string): string => {
    const base = id.replace(/\.\d+$/, "");
    for (let n = 2; ; n++) if (!taken.has(`${base}.${n}`)) return taken.add(`${base}.${n}`), `${base}.${n}`;
  };
  const kept: VideoSegment[] = [];
  for (const whole of main) {
    let rest: VideoSegment | null = whole;
    const stop = whole.targetRange.startUs + whole.targetRange.durationUs;
    for (const [a, b] of gone) {
      if (!rest || b <= rest.targetRange.startUs || a >= stop) continue;
      if (a > rest.targetRange.startUs) {
        const [left, right] = cutClip(rest, a - rest.targetRange.startUs, pieceId(whole.id));
        kept.push(left);
        rest = right;
      }
      if (b >= stop) rest = null;
      else if (b > rest.targetRange.startUs) {
        const id: string = rest.id;
        rest = cutClip(rest, b - rest.targetRange.startUs, id)[1];
      }
    }
    if (rest) kept.push(rest);
  }
  for (const seg of kept) seg.targetRange = { ...seg.targetRange, startUs: moved(seg.targetRange.startUs) };

  /** False when all of it is gone */
  const shift = (item: { startUs: number; durationUs: number }): boolean => {
    const [from, to] = [moved(item.startUs), moved(item.startUs + item.durationUs)];
    item.startUs = from;
    item.durationUs = to - from;
    return to - from >= 30_000;
  };
  const over = next.videoSegments.filter((s) => s.trackIndex !== 0).filter((s) => {
    const before = s.targetRange.durationUs;
    const stays = shift(s.targetRange);
    if (s.targetRange.durationUs !== before) s.sourceRange.durationUs = Math.round((s.sourceRange.durationUs * s.targetRange.durationUs) / before);
    return stays;
  });
  next.videoSegments = [...kept, ...over];
  for (const text of next.captions) for (const word of text.words) Object.assign(word, { startUs: moved(word.startUs), endUs: moved(word.endUs) });
  for (const fx of next.effects) for (const key of fx.strength ?? []) key.atUs = moved(fx.startUs + key.atUs) - moved(fx.startUs);
  next.captions = next.captions.filter(shift);
  next.effects = next.effects.filter(shift);
  next.stickers = next.stickers.filter(shift);
  for (const marker of next.markers) marker.timeUs = moved(marker.timeUs);
  const music = new Set(next.materials.audios.filter((a) => a.kind !== "sfx" && a.kind !== "voiceover").map((a) => a.id));
  const newEnd = moved(end);
  next.audioSegments = next.audioSegments.filter((sound) => {
    if (!music.has(sound.materialId)) {
      sound.targetRange.startUs = moved(sound.targetRange.startUs);
      return true;
    }
    const { startUs, durationUs } = sound.targetRange;
    const over = startUs + durationUs - newEnd;
    if (over <= 0 || startUs + durationUs > end + US_PER_SEC) return true;
    if (startUs >= newEnd) return false;
    const share = (durationUs - over) / durationUs;
    sound.targetRange = { startUs, durationUs: durationUs - over };
    sound.sourceRange = { ...sound.sourceRange, durationUs: Math.round(sound.sourceRange.durationUs * share) };
    sound.fadeOutUs = Math.max(sound.fadeOutUs ?? 0, Math.min(600_000, durationUs - over));
    return true;
  });
  const lists = [...next.videoSegments, ...next.audioSegments].map((s) => s.targetRange);
  next.durationUs = [...lists, ...next.captions, ...next.effects, ...next.stickers].reduce((last, x) => Math.max(last, x.startUs + x.durationUs), 0);
  return { draft: next, removedUs: gone.reduce((sum, [a, b]) => sum + b - a, 0) };
}

/* ---------- Captions ---------- */

export const TALK_LINE = "talk-line-";
const bare = (text: string) => text.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/**
 * The model lets a word last until the next one begins, so the last word before a pause reaches all over it, and now
 * and then one lies in the pause. But nobody talks in a pause, and a word left there would go when the pause is cut
 */
export function settled(words: SpokenWord[], pauses: Span[]): SpokenWord[] {
  const quiet = pauses.map(([a, b]) => [a * US_PER_SEC, b * US_PER_SEC]);
  const out = words.map((w) => {
    let { startUs, endUs } = w;
    const inside = quiet.find(([a, b]) => startUs >= a - 30_000 && endUs <= b + 30_000);
    if (inside) {
      const [a, b] = inside;
      const long = Math.min(260_000, Math.max(120_000, endUs - startUs));
      const before = a > 0 && startUs - a <= b - endUs;
      [startUs, endUs] = before ? [a - long, a] : [b, b + long];
    } else {
      for (const [a, b] of quiet) {
        if (startUs < a && endUs > b) {
          // All over the pause: it was said before it, unless next to nothing of it was
          if (a - startUs >= 60_000 || a - startUs >= endUs - b) endUs = a;
          else startUs = b;
        }
        if (startUs >= a && startUs < b && endUs > b) startUs = Math.min(b, endUs - 40_000);
        if (endUs > a && endUs <= b && startUs < a) endUs = Math.max(a, startUs + 40_000);
      }
    }
    return { ...w, startUs: Math.round(Math.max(0, startUs)), endUs: Math.round(endUs) };
  });
  for (let i = 1; i < out.length; i++) {
    out[i].startUs = Math.max(out[i].startUs, out[i - 1].startUs + 10_000);
    out[i - 1].endUs = Math.max(out[i - 1].startUs + 10_000, Math.min(out[i - 1].endUs, out[i].startUs));
    out[i].endUs = Math.max(out[i].endUs, out[i].startUs + 10_000);
  }
  return out;
}

/** First place at or after `fromUs` where these words are said one after another */
export function findSaid(words: TimelineWord[], phrase: string, fromUs = 0): TimelineWord[] | null {
  const wanted = phrase.split(/\s+/).map(bare).filter(Boolean);
  if (!wanted.length) return null;
  const said = words.map((w) => bare(w.text));
  for (let i = 0; i + wanted.length <= words.length; i++) {
    if (words[i].startUs >= fromUs - 20_000 && wanted.every((w, n) => said[i + n] === w)) return words.slice(i, i + wanted.length);
  }
  return null;
}

/** Words that are read in one go: never over a full stop, a breath or a jump */
export function captionLines(words: TimelineWord[], most: number): TimelineWord[][] {
  const lines: TimelineWord[][] = [];
  let line: TimelineWord[] = [];
  words.forEach((word, i) => {
    line.push(word);
    const next = words[i + 1];
    const left = next ? next.startUs - word.endUs : Infinity;
    const ends = /[.!?…]["')]*$/.test(word.text) || left > 450_000 || !next;
    // "the" and "a" belong to the word after them
    const hangs = /^(a|an|the|to|of|in|and|is|my|your)$/i.test(bare(word.text));
    const pauses = /[,;:]$/.test(word.text) && line.length >= Math.ceil(most / 2);
    if (ends || pauses || (line.length >= most && !(hangs && line.length < most + 1))) {
      lines.push(line);
      line = [];
    }
  });
  return lines;
}

/** Writes the captions again from the words. Under a moment that fills their place they stay away */
export function layTalkCaptions(draft: DraftDocument, busy: Span[] = []): DraftDocument {
  const others = draft.captions.filter((c) => !c.id.startsWith(TALK_LINE));
  const { talk } = draft;
  if (!talk) return others.length === draft.captions.length ? draft : { ...draft, captions: others };
  const words = wordsOnTimeline(draft);
  const lines = captionLines(words, talk.mostWords);
  // "drive a car" stands out as a whole, not every "a"
  const keys = new Set<TimelineWord>();
  for (const key of talk.keywords) {
    for (let hit = findSaid(words, key); hit; hit = findSaid(words, key, hit[0].startUs + 25_000)) hit.forEach((w) => keys.add(w));
  }
  const made = lines.flatMap((line, i): KineticCaptionClip[] => {
    let startUs = Math.max(0, line[0].startUs - 40_000);
    const next = lines[i + 1]?.[0].startUs ?? Infinity;
    // A line stays until the next one comes, but not through a long silence
    let endUs = Math.min(next - 40_000, line[line.length - 1].endUs + 500_000, Math.max(draft.durationUs, startUs + 100_000));
    if (endUs - startUs < 60_000) return [];
    for (const [a, b] of busy) {
      if (a >= endUs || b <= startUs) continue;
      // What is left before or after the moment, if it can still be read
      if (a - startUs >= endUs - b) endUs = a;
      else startUs = b;
      if (endUs - startUs < 350_000) return [];
    }
    return [{
      id: `${TALK_LINE}${i + 1}`, startUs, durationUs: endUs - startUs, style: talk.style, xPercent: 50, yPercent: talk.yPercent, align: "center", fontSizePx: talk.fontSizePx,
      words: line.map((w) => ({ text: w.text, startUs: w.startUs, endUs: w.endUs, ...(keys.has(w) ? { accent: true } : {}) })),
    }];
  });
  return { ...draft, captions: [...others, ...made].sort((a, b) => a.startUs - b.startUs) };
}

export const TALK_DEFAULTS: TalkCaptions = { style: "talk-clean", keywords: [], mostWords: 4, yPercent: 66, fontSizePx: 44 };

/** Replaces words that were heard wrong. A name of two words keeps both of its places when it was heard as two */
export function correctWords(words: SpokenWord[], fixes: Array<{ heard: string; right: string }>): { words: SpokenWord[]; changed: number } {
  let list = words;
  let changed = 0;
  for (const { heard, right } of fixes) {
    const from = heard.split(/\s+/).map(bare).filter(Boolean);
    const to = right.trim().split(/\s+/).filter(Boolean);
    if (!from.length) continue;
    const out: SpokenWord[] = [];
    for (let i = 0; i < list.length; ) {
      if (!from.every((w, n) => i + n < list.length && bare(list[i + n].text) === w)) {
        out.push(list[i++]);
        continue;
      }
      const old = list.slice(i, i + from.length);
      const [startUs, endUs] = [old[0].startUs, old[old.length - 1].endUs];
      const tail = /[.,!?;:…]+$/.exec(old[old.length - 1].text)?.[0] ?? "";
      to.forEach((text, n) => {
        const same = to.length === old.length;
        const step = (endUs - startUs) / to.length;
        out.push({
          text: n === to.length - 1 && !/[.,!?;:…]$/.test(text) ? text + tail : text,
          startUs: Math.round(same ? old[n].startUs : startUs + n * step), endUs: Math.round(same ? old[n].endUs : startUs + (n + 1) * step),
        });
      });
      changed++;
      i += from.length;
    }
    list = out;
  }
  return { words: list, changed };
}
