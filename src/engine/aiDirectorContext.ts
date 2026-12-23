import { isCraftedEdit } from "./aiDirectorEnhance";
import { nearest, timelineBeats, timelineEndUs, v1Segments } from "./aiDirectorGrid";
import type { DraftDocument, EditOp } from "./types";

/**
 * What a model is told about the timeline. Built in the browser and trimmed for long edits.
 * Media stays local: a clip name is included only when the user wrote it in the prompt.
 */

export interface DirectorTurn {
  role: "user" | "director";
  text: string;
}

export interface DirectorContext {
  durationUs: number;
  bpm: number;
  beatGrid: "from-audio" | "assumed-120bpm";
  dropUs: number | null;
  beatsUs: number[];
  downbeatsUs: number[];
  omittedBeats?: number;
  segments: Array<{
    id: string;
    startUs: number;
    durationUs: number;
    clip: string;
    kind: string;
    hasMatte: boolean;
    mask: string;
    transitionIn: string;
    speedCurve: string;
  }>;
  omittedSegments?: number;
  clips: Array<{ clip: string; kind: string; durationUs: number; name?: string }>;
  acts: Array<{ label: string; timeUs: number }>;
  /** Ready-made targets for "the intro", "the drop", "the outro" */
  ranges: Record<string, { startUs: number; endUs: number }>;
  lut: string;
  /** The timeline already holds a designed edit */
  crafted: boolean;
  captions: Array<{ startUs: number; durationUs: number; text: string }>;
  currentOps: EditOp[];
  turns: DirectorTurn[];
}

const MAX_BEATS = 128;
const MAX_SEGMENTS = 48;

export function buildDirectorContext(
  draft: DraftDocument,
  prompt: string,
  currentOps: EditOp[],
  turns: DirectorTurn[]
): DirectorContext {
  const grid = timelineBeats(draft);
  const q = prompt.toLowerCase();
  const labels = new Map(draft.materials.videos.map((m, i) => [m.id, `clip-${i + 1}`]));
  const main = v1Segments(draft);

  // Long songs: keep the beats around the drop, where cut timing matters most
  let beats = grid.beatsUs;
  if (beats.length > MAX_BEATS) {
    const centre = beats.indexOf(nearest(beats, grid.dropUs ?? beats[0]));
    const from = Math.max(0, Math.min(beats.length - MAX_BEATS, centre - MAX_BEATS / 4));
    beats = beats.slice(from, from + MAX_BEATS);
  }
  let segments = main;
  if (segments.length > MAX_SEGMENTS) {
    const around = grid.dropUs ?? 0;
    const near = main.findIndex((s) => s.targetRange.startUs + s.targetRange.durationUs > around);
    const keep = new Set<number>();
    for (let i = 0; i < 12; i++) keep.add(i);
    for (let i = near - 8; i < near + 20; i++) keep.add(i);
    for (let i = main.length - 8; i < main.length; i++) keep.add(i);
    segments = main.filter((_, i) => keep.has(i));
  }

  const end = timelineEndUs(draft);
  const mark = (id: string) => draft.markers.find((m) => m.id === `ai-mk-${id}`)?.timeUs;
  const drop = mark("drop1") ?? grid.dropUs ?? 0;
  const drop2 = mark("drop2");
  const outro = mark("outro");
  const ranges: DirectorContext["ranges"] = {
    ...(drop > 0 ? { intro: { startUs: 0, endUs: drop } } : {}),
    drop: { startUs: drop, endUs: outro ?? end },
    ...(drop2 !== undefined ? { drop2: { startUs: drop2, endUs: outro ?? end } } : {}),
    ...(outro !== undefined ? { outro: { startUs: outro, endUs: end } } : {}),
  };

  return {
    durationUs: end,
    bpm: grid.bpm,
    beatGrid: grid.synthetic ? "assumed-120bpm" : "from-audio",
    dropUs: grid.dropUs,
    beatsUs: beats,
    downbeatsUs: grid.downbeatsUs.filter((t) => t >= beats[0] && t <= beats[beats.length - 1]),
    ...(grid.beatsUs.length > beats.length ? { omittedBeats: grid.beatsUs.length - beats.length } : {}),
    segments: segments.map((s) => ({
      id: s.id,
      startUs: s.targetRange.startUs,
      durationUs: s.targetRange.durationUs,
      clip: labels.get(s.materialId) ?? "clip",
      kind: draft.materials.videos.find((m) => m.id === s.materialId)?.kind ?? "video",
      hasMatte: Boolean(s.mask?.matteMaterialId),
      mask: s.mask?.kind ?? "none",
      transitionIn: s.transitionIn.kind,
      speedCurve: s.speedCurve,
    })),
    ...(main.length > segments.length ? { omittedSegments: main.length - segments.length } : {}),
    clips: draft.materials.videos.slice(0, 24).map((m) => {
      const stem = m.name.replace(/\.[a-z0-9]+$/i, "").toLowerCase();
      return {
        clip: labels.get(m.id)!,
        kind: m.kind,
        durationUs: m.durationUs,
        ...(stem.length > 2 && q.includes(stem) ? { name: m.name.slice(0, 60) } : {}),
      };
    }),
    acts: draft.markers.filter((m) => m.id.startsWith("ai-mk-")).map((m) => ({ label: m.label, timeUs: m.timeUs })),
    ranges,
    lut: draft.colorGrade.lutId,
    crafted: isCraftedEdit(draft),
    captions: draft.captions.slice(0, 12).map((c) => ({
      startUs: c.startUs,
      durationUs: c.durationUs,
      text: c.words.map((w) => w.text).join(" ").slice(0, 60),
    })),
    currentOps: currentOps.slice(-30),
    turns: turns.slice(-6).map((t) => ({ role: t.role, text: t.text.slice(0, 400) })),
  };
}

