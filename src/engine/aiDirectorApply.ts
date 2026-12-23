import { EFFECT_CATALOG } from "./aiDirectorCatalog";
import { hashText, nearest, timelineBeats, timelineEndUs, uniqueId, v1Segments } from "./aiDirectorGrid";
import { planAutoEdit, type AutoEditOptions } from "./aiDirectorPlan";
import { fitSource, layCuts, matteStillCovers, sourceTemplates } from "./aiDirectorRecut";
import { validateOps } from "./aiDirectorSchema";
import { STICKER_CATALOG } from "./overlays";
import { evaluateSpeedCurve } from "./speedCurves";
import {
  US_PER_SEC,
  type CaptionStylePreset,
  type CaptionWord,
  type DraftDocument,
  type EditOp,
  type EffectInstance,
  type EffectKind,
  type KineticCaptionClip,
  type StickerKind,
  type StickerOverlay,
  type TransitionKind,
  type TransitionParams,
  type VideoSegment,
} from "./types";

/** Deterministic EditOp interpreter: the same draft and ops always give the same result. */

type Payload = Record<string, unknown>;

const cloneDraft = (d: DraftDocument) => JSON.parse(JSON.stringify(d)) as DraftDocument;
const num = (v: unknown, fallback: number) => (typeof v === "number" ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);

/** V1 clips a payload addresses: explicit ids, else a time range, else all of them. */
export function targetSegments(draft: DraftDocument, p: Payload): VideoSegment[] {
  if (draft.trackControls.v1.locked) return [];
  const main = v1Segments(draft);
  if (Array.isArray(p.segmentIds)) return draft.videoSegments.filter((s) => (p.segmentIds as string[]).includes(s.id));
  if (typeof p.startUs === "number" || typeof p.endUs === "number") {
    const from = num(p.startUs, 0);
    const to = num(p.endUs, Infinity);
    // A clip belongs to the range that holds its midpoint, so neighbours are not dragged in
    return main.filter((s) => {
      const mid = s.targetRange.startUs + s.targetRange.durationUs / 2;
      return mid >= from && mid < to;
    });
  }
  return main;
}

export function buildBeatSyncedSegments(
  draft: DraftDocument,
  transition: TransitionKind,
  gearOverride?: 1 | 2 | 4
): DraftDocument {
  const next = cloneDraft(draft);
  const audio = next.materials.audios.find((a) => a.id === next.activeAudioId);
  if (!audio || next.trackControls.v1.locked || !sourceTemplates(next).length) return next;

  const gear = gearOverride ?? audio.beatMap.gear;
  const grid = timelineBeats(next);
  const cutGrid =
    gear === 4 ? grid.downbeatsUs : gear === 2 ? grid.beatsUs.filter((_, i) => i % 2 === 0) : grid.beatsUs;
  const total = timelineEndUs(next);
  const cuts = [0];
  for (const t of cutGrid) {
    if (t > 650_000 && t < total - 500_000 && t - cuts[cuts.length - 1] >= 800_000) cuts.push(t);
  }
  cuts.push(total);

  const main = layCuts(next, cuts);
  main.forEach((seg, i) => {
    const shortest = Math.min(seg.targetRange.durationUs, main[i - 1]?.targetRange.durationUs ?? Infinity);
    seg.transitionIn =
      i === 0 || transition === "none"
        ? { kind: "none", durationUs: 0 }
        : { kind: transition, durationUs: Math.min(320_000, Math.round(shortest * 0.6)) };
  });
  next.videoSegments = [...main, ...next.videoSegments.filter((s) => s.trackIndex === 1)];
  return next;
}

/** Split a V1 clip without moving anything, keeping the footage continuous across the new cut. */
function splitAt(draft: DraftDocument, atUs: number): VideoSegment | null {
  const seg = v1Segments(draft).find(
    (s) => atUs > s.targetRange.startUs + 200_000 && atUs < s.targetRange.startUs + s.targetRange.durationUs - 200_000
  );
  if (!seg) return null;
  const headUs = atUs - seg.targetRange.startUs;
  const material = draft.materials.videos.find((m) => m.id === seg.materialId);
  const limit = seg.sourceRange.startUs + seg.sourceRange.durationUs;
  const atSource = Math.round(
    Math.max(seg.sourceRange.startUs + 1, Math.min(limit - 1, evaluateSpeedCurve(seg, atUs).sourceSec * US_PER_SEC))
  );
  const tail = JSON.parse(JSON.stringify(seg)) as VideoSegment;
  tail.id = uniqueId(`${seg.id}~${atUs}`, draft.videoSegments);
  tail.targetRange = { startUs: atUs, durationUs: seg.targetRange.durationUs - headUs };
  tail.sourceRange = { startUs: atSource, durationUs: Math.min(limit, material?.durationUs ?? limit) - atSource };
  seg.targetRange = { startUs: seg.targetRange.startUs, durationUs: headUs };
  seg.sourceRange = { startUs: seg.sourceRange.startUs, durationUs: atSource - seg.sourceRange.startUs };
  for (const half of [seg, tail]) half.speed = half.sourceRange.durationUs / half.targetRange.durationUs;
  tail.keyframes = tail.keyframes
    .filter((k) => k.offsetUs >= headUs)
    .map((k) => ({ ...k, offsetUs: k.offsetUs - headUs }));
  seg.keyframes = seg.keyframes.filter((k) => k.offsetUs <= headUs);
  seg.animOut = "none";
  tail.animIn = "none";
  draft.videoSegments.push(tail);
  draft.videoSegments.sort((a, b) => a.trackIndex - b.trackIndex || a.targetRange.startUs - b.targetRange.startUs);
  return tail;
}

function setTransition(draft: DraftDocument, seg: VideoSegment, kind: TransitionKind, p: Payload) {
  const main = v1Segments(draft);
  const prev = main[main.indexOf(seg) - 1];
  if (!prev) return;
  const limit = Math.round(Math.min(seg.targetRange.durationUs, prev.targetRange.durationUs) * 0.8);
  const durationUs = kind === "none" ? 0 : Math.min(num(p.durationUs, kind.startsWith("mask-") ? 420_000 : 340_000), limit);
  const params = p.params as TransitionParams | undefined;
  seg.transitionIn = params ? { kind, durationUs, params } : { kind, durationUs };
}

function placeSticker(draft: DraftDocument, sticker: Omit<StickerOverlay, "id">) {
  const base = `ai-st-${sticker.kind}-${sticker.startUs}`;
  const same = draft.stickers.findIndex(
    (s) => s.kind === sticker.kind && s.startUs === sticker.startUs && s.layer === sticker.layer
  );
  // Asking again for the same overlay at the same time updates it instead of stacking
  if (same >= 0) draft.stickers[same] = { ...sticker, id: draft.stickers[same].id };
  else draft.stickers.push({ ...sticker, id: uniqueId(base, draft.stickers) });
}

function addSticker(draft: DraftDocument, p: Payload, end: number) {
  const kind = p.kind as StickerKind;
  const meta = STICKER_CATALOG.find((s) => s.kind === kind);
  if (!meta) return;
  const startUs = Math.min(num(p.startUs, 0), Math.max(0, end - 100_000));
  const snapOpen = typeof p.snapOpenAtUs === "number" ? p.snapOpenAtUs : undefined;
  // Momentary overlays default to a short hit, frames and atmosphere to the rest of the edit
  const momentary = kind === "optical-flare" || kind === "cursor-like" || kind === "starburst";
  const fallback = snapOpen !== undefined ? snapOpen + 450_000 - startUs : momentary ? 600_000 : end - startUs;
  const durationUs = Math.max(60_000, Math.min(num(p.durationUs, fallback), end - startUs));
  const layer = kind === "behind-text" ? "behind-subject" : (p.layer as StickerOverlay["layer"]);
  placeSticker(draft, {
    kind,
    name: meta.name,
    startUs,
    durationUs,
    xPercent: num(p.xPercent, meta.defaultX),
    yPercent: num(p.yPercent, meta.defaultY),
    scale: num(p.scale, meta.defaultScale),
    opacity: num(p.opacity, 1),
    labelText: str(p.labelText, meta.defaultLabel),
    ...(layer ? { layer } : {}),
    ...(snapOpen !== undefined ? { snapOpenAtUs: snapOpen } : {}),
    ...(typeof p.colorHex === "string" ? { colorHex: p.colorHex } : {}),
  });
}

function addEffect(draft: DraftDocument, p: Payload, end: number) {
  const kind = p.kind as EffectKind;
  const meta = EFFECT_CATALOG.find((e) => e.kind === kind);
  if (!meta) return;
  const windowed = typeof p.startUs === "number" || typeof p.durationUs === "number";
  const startUs = Math.min(num(p.startUs, 0), Math.max(0, end - 30_000));
  const durationUs = Math.max(30_000, Math.min(num(p.durationUs, end - startUs), end - startUs));
  const existing = draft.effects.find((e) => e.kind === kind && (!windowed || e.startUs === startUs));
  const fx: EffectInstance = {
    id: existing?.id ?? uniqueId(`ai-fx-${kind}-${startUs}`, draft.effects),
    kind,
    name: meta.name,
    enabled: true,
    zOrder: existing?.zOrder ?? (kind === "beat-dip" ? 9000 : 8100 + draft.effects.length * 10),
    beatReactive: typeof p.beatReactive === "boolean" ? p.beatReactive : meta.defaultBeatReactive,
    intensity: num(p.intensity, meta.defaultIntensity),
    speed: num(p.speed, meta.defaultSpeed),
    startUs,
    durationUs,
  };
  draft.effects = existing ? draft.effects.map((e) => (e === existing ? fx : e)) : [...draft.effects, fx];
}

function timedWords(list: Array<{ text: string; accent?: boolean }>, startUs: number, durationUs: number): CaptionWord[] {
  const step = Math.floor(Math.min(durationUs / list.length, 320_000));
  return list.map((w, i) => ({ ...w, startUs: startUs + i * step, endUs: startUs + durationUs }));
}

function setSpeed(draft: DraftDocument, seg: VideoSegment, p: Payload) {
  if (typeof p.curve === "string") {
    seg.speedCurve = p.curve as VideoSegment["speedCurve"];
    if (p.speedGraph) seg.speedGraph = p.speedGraph as VideoSegment["speedGraph"];
    else delete seg.speedGraph;
  }
  const times = num(p.speedMultiplier, 1);
  const material = draft.materials.videos.find((m) => m.id === seg.materialId);
  if (times === 1 || !material) return;
  const had = seg.sourceRange.durationUs / Math.max(1, seg.targetRange.durationUs);
  const fit = fitSource(material, seg.sourceRange.startUs, seg.targetRange.durationUs, had * times);
  if (seg.mask && !matteStillCovers(draft, seg.mask, seg, fit.sourceRange)) delete seg.mask.matteMaterialId;
  seg.sourceRange = fit.sourceRange;
  seg.speed = fit.speed;
}

function applyOne(draft: DraftDocument, item: EditOp): DraftDocument {
  const p = item.payload;
  const end = timelineEndUs(draft) || 4 * US_PER_SEC;
  switch (item.op) {
    case "set_color_grade":
      draft.colorGrade = { ...draft.colorGrade, ...(p as Partial<DraftDocument["colorGrade"]>) };
      return draft;
    case "set_lut": {
      const lutId = str(p.lutId, "none");
      const lutIntensity = num(p.lutIntensity, 0.85);
      if (p.segmentIds || typeof p.startUs === "number" || typeof p.endUs === "number") {
        for (const s of targetSegments(draft, p)) s.lutOverride = lutId;
      } else {
        // A project-wide grade has to clear per-clip LUTs or it would be invisible
        for (const s of draft.videoSegments) delete s.lutOverride;
        draft.colorGrade = { ...draft.colorGrade, lutId, lutIntensity };
      }
      return draft;
    }
    case "set_wheels":
      draft.colorWheels = { ...draft.colorWheels, ...(p as Partial<DraftDocument["colorWheels"]>) };
      return draft;
    case "clear_effects":
      draft.effects = [];
      return draft;
    case "add_effect":
      addEffect(draft, p, end);
      return draft;
    case "add_sticker":
      addSticker(draft, p, end);
      return draft;
    case "add_beat_fx": {
      const grid = timelineBeats(draft);
      const fx = p.fx as "deep-glow" | "s-shake" | "cinema-bars" | "optical-flare" | "beat-dip";
      const at = (p.atUs ?? p.startUs) as number | undefined;
      if (fx === "cinema-bars") {
        const open = num(p.snapOpenAtUs, at ?? (grid.dropUs ? nearest(grid.beatsUs, grid.dropUs) : grid.beatsUs[4] ?? end));
        addSticker(draft, { kind: "cinema-bars", startUs: 0, snapOpenAtUs: open, scale: p.scale }, end);
        return draft;
      }
      const times = Array.isArray(p.times)
        ? (p.times as number[])
        : [at ?? (grid.dropUs ? nearest(grid.beatsUs, grid.dropUs) : 0)];
      for (const t of times.filter((t) => t < end)) {
        if (fx === "optical-flare") {
          addSticker(draft, { ...p, kind: "optical-flare", startUs: t, durationUs: num(p.durationUs, 450_000) }, end);
        } else {
          const durationUs = num(p.durationUs, fx === "beat-dip" ? 130_000 : Math.min(2 * US_PER_SEC, end - t));
          addEffect(draft, { kind: fx, startUs: t, durationUs, intensity: p.intensity }, end);
        }
      }
      return draft;
    }
    case "set_speed_curve":
      for (const s of targetSegments(draft, p)) setSpeed(draft, s, p);
      return draft;
    case "set_motion_rig": {
      const rig = { ...p };
      for (const k of ["segmentIds", "startUs", "endUs", "all"]) delete rig[k];
      for (const s of targetSegments(draft, p)) {
        s.motionRig = { inPreset: "none", outPreset: "none", ...s.motionRig, ...rig };
      }
      return draft;
    }
    case "apply_roto_mask": {
      let chosen = p.segmentIds || p.all || typeof p.startUs === "number" || typeof p.endUs === "number";
      const titled = draft.stickers.find((s) => s.kind === "behind-text");
      let targets = targetSegments(draft, p);
      // New words with no place named go where the behind-subject title already is
      if (!chosen && typeof p.behindText === "string" && titled) {
        targets = targetSegments(draft, { startUs: titled.startUs, endUs: titled.startUs + titled.durationUs });
        chosen = true;
      }
      if (!chosen) {
        // Matting every clip is slow, so an unaddressed roto lands on the drop shot only
        const drop = timelineBeats(draft).dropUs ?? 0;
        const main = v1Segments(draft);
        const hit = main.find((s) => drop < s.targetRange.startUs + s.targetRange.durationUs - 200_000) ?? main[0];
        targets = hit ? targets.filter((s) => s === hit) : [];
      }
      for (const s of targets) {
        s.mask = {
          ...s.mask,
          kind: "ai-matte",
          bgMode: (p.bgMode as never) ?? s.mask?.bgMode ?? "original",
          rimGlow: num(p.rimGlow, s.mask?.rimGlow ?? 0.5),
          rimColor: str(p.rimColor, s.mask?.rimColor ?? "#54fce2"),
          feather: num(p.feather, s.mask?.feather ?? 0.3),
          stickersBehindSubject: true,
        };
      }
      if (typeof p.behindText === "string" && targets.length) {
        const starts = targets.map((s) => s.targetRange.startUs);
        const startUs = Math.min(...starts);
        const stopUs = Math.max(...targets.map((s) => s.targetRange.startUs + s.targetRange.durationUs));
        // One behind-subject title per moment
        draft.stickers = draft.stickers.filter(
          (s) => !(s.kind === "behind-text" && s.startUs < stopUs && s.startUs + s.durationUs > startUs)
        );
        addSticker(
          draft,
          { kind: "behind-text", startUs, durationUs: stopUs - startUs, labelText: p.behindText, colorHex: p.colorHex },
          end
        );
      }
      return draft;
    }
    case "add_kinetic_caption": {
      const list = p.words as Array<{ text: string; accent?: boolean }>;
      const startUs = Math.min(num(p.startUs, 0), Math.max(0, end - 200_000));
      const durationUs = Math.max(200_000, Math.min(num(p.durationUs, 2 * US_PER_SEC), end - startUs));
      const clip: Omit<KineticCaptionClip, "id"> = {
        startUs,
        durationUs,
        words: timedWords(list, startUs, durationUs),
        style: str(p.style, "zyper-cinematic") as CaptionStylePreset,
        xPercent: num(p.xPercent, 50),
        yPercent: num(p.yPercent, 72),
        align: "center",
        fontSizePx: num(p.fontSizePx, 72),
        ...(p.behindSubject ? { behindSubject: true } : {}),
      };
      // Replace a caption that would print on top of this one
      draft.captions = draft.captions.filter(
        (c) =>
          !(c.startUs < startUs + durationUs && c.startUs + c.durationUs > startUs && Math.abs(c.yPercent - clip.yPercent) < 14)
      );
      draft.captions.push({ ...clip, id: uniqueId(`ai-cap-${startUs}`, draft.captions) });
      return draft;
    }
    case "set_transitions": {
      if (draft.trackControls.v1.locked) return draft;
      if (Array.isArray(p.cuts)) {
        for (const cut of p.cuts as Payload[]) {
          const atUs = cut.atUs as number;
          const starts = v1Segments(draft).slice(1);
          let seg: VideoSegment | undefined = starts.find(
            (s) => s.targetRange.startUs === nearest(starts.map((x) => x.targetRange.startUs), atUs)
          );
          if (cut.createCut && (!seg || Math.abs(seg.targetRange.startUs - atUs) > 400_000)) {
            const beat = nearest(timelineBeats(draft).beatsUs, atUs);
            seg = splitAt(draft, Math.abs(beat - atUs) <= 400_000 ? beat : atUs) ?? seg;
          }
          if (seg) setTransition(draft, seg, cut.kind as TransitionKind, cut);
        }
        return draft;
      }
      const inRange = typeof p.startUs === "number" || typeof p.endUs === "number";
      const chosen = inRange
        ? v1Segments(draft).filter(
            (s) => s.targetRange.startUs >= num(p.startUs, 0) && s.targetRange.startUs < num(p.endUs, Infinity)
          )
        : targetSegments(draft, p);
      for (const s of chosen) setTransition(draft, s, p.kind as TransitionKind, p);
      return draft;
    }
    case "sync_cuts_to_beats":
      return buildBeatSyncedSegments(
        draft,
        str(p.transition, "whip-pan") as TransitionKind,
        p.gear as 1 | 2 | 4 | undefined
      );
    case "auto_edit_amv":
      return draft.trackControls.v1.locked ? draft : planAutoEdit(draft, p as AutoEditOptions);
    case "set_audio_eq":
      draft.audioSettings = { ...draft.audioSettings, ...(p as Partial<DraftDocument["audioSettings"]>) };
      return draft;
    case "set_captions_style":
      draft.captions = draft.captions.map((c) => ({ ...c, style: p.style as CaptionStylePreset }));
      return draft;
    case "generate_captions": {
      const style = str(p.style, "punch-yellow") as CaptionStylePreset;
      const lines = (p.lines as string[] | undefined) ?? ["CUT ON EVERY DROP", "GRADED IN REAL TIME"];
      const slot = Math.floor(Math.max(3 * US_PER_SEC, end) / lines.length);
      const beats = timelineBeats(draft).beatsUs;
      draft.captions = lines.map((line, i) => {
        const startUs = beats.length ? nearest(beats, i * slot) : i * slot;
        const durationUs = Math.max(400_000, slot - 200_000);
        return {
          id: `ai-cap-${startUs}-${hashText(line)}`,
          startUs,
          durationUs,
          style,
          yPercent: 80,
          fontSizePx: 44,
          words: timedWords(line.split(/\s+/).map((text) => ({ text })), startUs, durationUs),
        };
      });
      return draft;
    }
    default:
      return draft;
  }
}

export function applyEditOps(baseDraft: DraftDocument, ops: EditOp[]): DraftDocument {
  let draft = cloneDraft(baseDraft);
  // Ops are validated again here so no caller can push an unknown kind into the engine
  const { ops: safe } = validateOps(ops, {
    durationUs: timelineEndUs(baseDraft),
    beatsUs: timelineBeats(baseDraft).beatsUs,
  });
  for (const item of safe) draft = applyOne(draft, item);

  const stop = (list: Array<{ startUs: number; durationUs: number }>) =>
    list.reduce((m, r) => Math.max(m, r.startUs + r.durationUs), 0);
  draft.durationUs = Math.max(
    stop(draft.videoSegments.map((s) => s.targetRange)),
    stop(draft.audioSegments.map((a) => a.targetRange)),
    stop(draft.captions),
    stop(draft.effects),
    stop(draft.stickers)
  );
  return draft;
}
