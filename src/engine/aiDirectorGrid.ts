import { US_PER_SEC, type DraftDocument } from "./types";

/** Beat timing in absolute timeline microseconds, and small deterministic id helpers. */

export interface BeatGrid {
  bpm: number;
  beatsUs: number[];
  downbeatsUs: number[];
  dropUs: number | null;
  /** True when the project has no beat map and a 120 BPM grid stands in */
  synthetic: boolean;
}

export const endUs = (r: { startUs: number; durationUs: number }) => r.startUs + r.durationUs;

export function v1Segments(draft: DraftDocument) {
  return draft.videoSegments
    .filter((s) => s.trackIndex === 0)
    .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
}

/** End of the picture or the soundtrack: the range an edit may cover. */
export function timelineEndUs(draft: DraftDocument): number {
  const video = draft.videoSegments.reduce((m, s) => Math.max(m, endUs(s.targetRange)), 0);
  const audio = draft.audioSegments.reduce((m, a) => Math.max(m, endUs(a.targetRange)), 0);
  return Math.max(video, audio) || draft.durationUs;
}

export function timelineBeats(draft: DraftDocument): BeatGrid {
  const audio = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  const map = audio?.beatMap;
  if (audio && map && map.beatsUs.length > 1) {
    const clips = draft.audioSegments.filter((s) => s.materialId === audio.id);
    // Beat maps are in song time; trimmed or shifted audio clips move them on the timeline
    const project = (list: number[]) => {
      if (clips.length === 0) return [...list];
      const out: number[] = [];
      for (const c of clips) {
        for (const t of list) {
          const local = (t - c.sourceRange.startUs) / (c.speed || 1);
          if (local >= 0 && local < c.targetRange.durationUs) out.push(Math.round(c.targetRange.startUs + local));
        }
      }
      return [...new Set(out)].sort((a, b) => a - b);
    };
    const beatsUs = project(map.beatsUs);
    if (beatsUs.length > 1) {
      return {
        bpm: map.bpm,
        beatsUs,
        downbeatsUs: project(map.downbeatsUs),
        dropUs: map.dropUs > 0 ? (project([map.dropUs])[0] ?? null) : null,
        synthetic: false,
      };
    }
  }
  const total = timelineEndUs(draft);
  const beatsUs: number[] = [];
  for (let t = 0; t < total && beatsUs.length < 4000; t += US_PER_SEC / 2) beatsUs.push(t);
  return { bpm: 120, beatsUs, downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0), dropUs: null, synthetic: true };
}

export function nearest(list: number[], t: number): number {
  let best = list.length ? list[0] : t;
  for (const v of list) if (Math.abs(v - t) < Math.abs(best - t)) best = v;
  return best;
}

/** FNV-1a: stable ids without clocks or randomness, so a replayed edit is identical. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function uniqueId(base: string, taken: Iterable<{ id: string }>): string {
  const used = new Set<string>();
  for (const item of taken) used.add(item.id);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

export const secondsLabel = (us: number) => `${(us / US_PER_SEC).toFixed(2)}s`;
