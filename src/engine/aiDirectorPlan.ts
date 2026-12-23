import { EFFECT_CATALOG } from "./aiDirectorCatalog";
import { nearest, timelineBeats, timelineEndUs, type BeatGrid } from "./aiDirectorGrid";
import { enhanceEdit, isCraftedEdit } from "./aiDirectorEnhance";
import { footageMaterials, layCuts, sourceTemplates, withoutSplitScreens } from "./aiDirectorRecut";
import {
  US_PER_SEC,
  type CaptionStylePreset,
  type CaptionWord,
  type DraftDocument,
  type EffectInstance,
  type EffectKind,
  type KineticCaptionClip,
  type MotionRigSpec,
  type StickerOverlay,
  type TransitionKind,
  type VideoSegment,
} from "./types";

/**
 * Multi-act AMV planner: intro, drop 1, drop 2 climax, outro. Every cut, flare, dip and
 * bar-open is taken from the beat grid, never computed from an arbitrary offset.
 */

export interface AutoEditOptions {
  title?: string;
  heroText?: string;
  dropText?: string;
  outroText?: string;
  lutId?: string;
  lutIntensity?: number;
  cutGear?: number;
  durationUs?: number;
  letterbox?: boolean;
  twixtor?: boolean;
  maskTransitions?: boolean;
  flares?: boolean;
  beatDips?: boolean;
  behindText?: boolean;
  captions?: boolean;
  /** Rebuild even when the timeline already holds a designed edit */
  recut?: boolean;
}

export interface ActPlan {
  totalUs: number;
  drop1Us: number;
  drop2Us: number | null;
  outroUs: number | null;
  cutsUs: number[];
}

const MIN_CUT_US = 350_000;
/** An intro longer than this share of the edit is not a high-velocity cut any more */
const MAX_INTRO_SHARE = 0.4;

export function planActs(grid: BeatGrid, totalUs: number, cutGear?: number): ActPlan {
  const beats = grid.beatsUs.filter((t) => t > 0 && t <= totalUs - MIN_CUT_US);
  const period = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : US_PER_SEC / 2;
  const n = beats.length;

  let drop1 = 0;
  // A drop detected late in the song is the climax, not the end of a very long intro
  let lateDrop: number | null = null;
  if (n >= 3) {
    const wanted = grid.dropUs !== null ? nearest(beats, grid.dropUs) : null;
    const index = wanted === null ? -1 : beats.indexOf(wanted);
    if (index >= 1 && index <= n - 3 && wanted! <= totalUs * MAX_INTRO_SHARE) drop1 = wanted!;
    else {
      const early = beats.slice(1, Math.max(2, n - 2)).filter((t) => t <= totalUs * MAX_INTRO_SHARE);
      const downs = early.filter((t) => grid.downbeatsUs.includes(t));
      drop1 = nearest(downs.length ? downs : early.length ? early : [beats[1]], totalUs * 0.24);
      if (index > 0 && wanted! - drop1 >= period * 4 && totalUs - wanted! >= period * 3) lateDrop = wanted;
    }
  }
  const after = (t: number, count: number) => beats[Math.min(n - 1, beats.indexOf(t) + count)];

  let outro: number | null = null;
  if (n >= 12) {
    const found = beats.find((t) => t >= Math.max(after(lateDrop ?? drop1, 4), totalUs * 0.82));
    if (found !== undefined && totalUs - found >= Math.max(MIN_CUT_US, period)) outro = found;
  }
  let drop2: number | null = null;
  const climaxEnd = outro ?? totalUs;
  if (lateDrop !== null) drop2 = lateDrop;
  else if (n >= 16 && climaxEnd - drop1 >= period * 8) {
    const room = beats.filter((t) => t >= drop1 + period * 3.5 && t <= climaxEnd - period * 3.5);
    const downs = grid.downbeatsUs.filter((t) => room.includes(t));
    const target = drop1 + (climaxEnd - drop1) * 0.55;
    if (room.length) drop2 = nearest(downs.length ? downs : room, target);
  }

  // Fast songs would strobe at 2-beat cuts
  const stretch = period < 400_000 ? 2 : 1;
  const step = (cutGear ?? 2) * stretch;
  const cuts = [0];
  // Mix in short cuts so neither slow nor half-time songs drag
  const drop1Pattern = cutGear !== undefined ? [step] : period >= 480_000 ? [2, 1, 1] : stretch === 2 ? [4, 2, 2] : [step];
  const act = (from: number, to: number, pattern: number[]) => {
    let turn = 0;
    // The opening shot counts from 0 so it is not cut again on the very first beat
    const inside = [...(from === 0 ? [0] : []), ...beats.filter((t) => t >= from && t < to)];
    for (let i = 0; i < inside.length; i += pattern[turn++ % pattern.length]) {
      const t = inside[i];
      const beatsPerCut = pattern[turn % pattern.length];
      // Leave the last shot of an act long enough to read
      if (to - t < Math.min(period * beatsPerCut * 0.5, MIN_CUT_US * 2)) break;
      if (t - cuts[cuts.length - 1] >= MIN_CUT_US) cuts.push(t);
    }
    if (from > 0 && !cuts.includes(from)) {
      while (from - cuts[cuts.length - 1] < MIN_CUT_US && cuts.length > 1) cuts.pop();
      cuts.push(from);
      cuts.sort((a, b) => a - b);
    }
  };
  if (drop1 > 0) act(0, drop1, [4 * stretch]);
  act(drop1, drop2 ?? climaxEnd, drop1Pattern);
  if (drop2 !== null) act(drop2, climaxEnd, stretch === 2 ? drop1Pattern : [step]);
  if (outro !== null) act(outro, totalUs, [4 * stretch]);
  // Hold the climax shot for a bar so its slow-mo and title can land
  const held = drop2;
  const kept = held === null ? cuts : cuts.filter((t) => t <= held || t >= Math.min(held + period * 3.9, climaxEnd));
  kept.push(totalUs);
  return {
    totalUs,
    drop1Us: drop1,
    drop2Us: drop2,
    outroUs: outro,
    cutsUs: [...new Set(kept)].sort((a, b) => a - b),
  };
}

const RIG_BASE: MotionRigSpec = { inPreset: "none", outPreset: "none", velocityBlur: 1 };

function words(text: string, startUs: number, durationUs: number, accentLast = true): CaptionWord[] {
  const parts = text.split(/\s+/).filter(Boolean);
  const step = Math.floor(Math.min(durationUs / parts.length, 220_000));
  return parts.map((part, i) => ({
    text: part,
    accent: accentLast && parts.length > 1 && i === parts.length - 1,
    startUs: startUs + i * step,
    endUs: startUs + durationUs,
  }));
}

function planTotalUs(draft: DraftDocument, limit?: number): number {
  const audioEnd = draft.audioSegments.reduce(
    (m, a) => Math.max(m, a.targetRange.startUs + a.targetRange.durationUs),
    0
  );
  let total = audioEnd || timelineEndUs(draft);
  if (!total) {
    total = Math.min(
      30 * US_PER_SEC,
      footageMaterials(draft).reduce((sum, m) => sum + Math.min(m.durationUs, 8 * US_PER_SEC), 0)
    );
  }
  return limit ? Math.min(total, limit) : total;
}

/**
 * Replaces V1, effects, stickers and captions with a planned edit. Audio and V2 are kept,
 * except V2 halves of a split screen, whose V1 half no longer exists after the re-cut.
 */
export function planAutoEdit(draft: DraftDocument, opts: AutoEditOptions): DraftDocument {
  const totalUs = planTotalUs(draft, opts.durationUs);
  if (totalUs <= 0 || !sourceTemplates(draft).length) return draft;
  if (!opts.recut && isCraftedEdit(draft)) return enhanceEdit(draft, opts);
  draft = withoutSplitScreens(draft);
  const grid = timelineBeats({ ...draft, durationUs: totalUs });
  const plan = planActs(grid, totalUs, opts.cutGear);
  const { drop1Us, drop2Us, outroUs, cutsUs } = plan;
  const climaxEnd = outroUs ?? totalUs;
  const heroUs = drop2Us ?? drop1Us;
  const heroIndex = Math.max(0, cutsUs.indexOf(heroUs));

  // Words on screen are the user's or none at all
  const heroText = opts.heroText || opts.title?.split(/\s+/)[0];
  const behindText = opts.behindText !== false && Boolean(heroText);
  const segments = layCuts(draft, cutsUs, (i, templates) =>
    // The behind-subject shot should land on footage that already has a matte, if any does
    behindText && i === heroIndex ? templates.find((t) => t.segment?.mask?.matteMaterialId) : undefined
  );

  const maskTransitions = opts.maskTransitions !== false;
  const act1: TransitionKind[] = maskTransitions
    ? ["mask-slash-wipe", "tile-zoom-warp", "mask-path-reveal", "eye-zoom-punch"]
    : ["whip-pan", "tile-zoom-warp", "eye-zoom-punch", "pinch-warp"];
  const act2: TransitionKind[] = maskTransitions
    ? ["mask-foreground-wipe", "whip-whiteout", "mask-luma-matte", "tunnel-warp"]
    : ["whip-whiteout", "zoom-burst", "tunnel-warp", "bleach-impact"];
  let n1 = 0;
  let n2 = 0;

  segments.forEach((seg, i) => {
    const t = seg.targetRange.startUs;
    const inDrop = t >= drop1Us && t < climaxEnd;
    const inClimax = drop2Us !== null && t >= drop2Us && t < climaxEnd;
    const isOutro = outroUs !== null && t >= outroUs;
    const flowDir: 1 | -1 = i % 2 === 0 ? 1 : -1;

    let kind: TransitionKind = "none";
    if (i > 0) {
      if (isOutro) kind = t === outroUs ? (maskTransitions ? "mask-luma-matte" : "dip-black") : "cross-dissolve";
      else if (t === drop2Us) kind = maskTransitions ? "mask-iris-dive" : "beat-blackout";
      else if (t === drop1Us) kind = maskTransitions ? "mask-slash-wipe" : "eye-zoom-punch";
      else if (inClimax) kind = act2[n2++ % act2.length];
      else if (inDrop) kind = act1[n1++ % act1.length];
      else kind = "cross-dissolve";
    }
    const shortest = Math.min(seg.targetRange.durationUs, segments[i - 1]?.targetRange.durationUs ?? Infinity);
    const base = kind.startsWith("mask-") ? 420_000 : 300_000;
    seg.transitionIn =
      kind === "none"
        ? { kind, durationUs: 0 }
        : { kind, durationUs: Math.min(base, Math.round(shortest * 0.6)) };

    if (opts.twixtor !== false) {
      seg.speedCurve = inDrop ? (t === drop2Us || i % 2 === 0 ? "xenoz-twixtor" : "slam-coast") : "none";
      delete seg.speedGraph;
    }
    seg.motionRig = inDrop
      ? {
          ...RIG_BASE,
          inPreset: "zoom-in-settle",
          outPreset: "zoom-in-push",
          flowDir,
          secondaryScale: 0.06,
          circularShake: 0.26,
          swingDeg: 2,
          swingFreqHz: 1.25,
        }
      : { ...RIG_BASE, inPreset: isOutro ? "none" : "zoom-out-settle", flowDir, secondaryScale: 0.08 };
    const zooms = seg.keyframes.map((k) => k.scale);
    const pans = seg.keyframes.flatMap((k) => [k.xOffset - seg.keyframes[0].xOffset, k.yOffset - seg.keyframes[0].yOffset]);
    const still = !zooms.length || (Math.max(...zooms) / Math.min(...zooms) < 1.06 && pans.every((p) => Math.abs(p) < 0.03));
    if (!inDrop && still) {
      // Slow push so a slowed or held shot never looks frozen
      const { scale, xOffset, yOffset, rotationDeg, opacity } = seg;
      const at = (n: number, offsetUs: number, zoom: number) => ({
        id: `${seg.id}-push-${n}`, offsetUs, scale: scale * zoom, xOffset, yOffset, rotationDeg, opacity,
      });
      seg.keyframes = [at(0, 0, 1), at(1, seg.targetRange.durationUs, 1.1)];
    }
    seg.animIn = i === 0 ? "fade-in" : t === drop1Us ? "xenoz-slam" : "none";
    seg.animInUs = 280_000;
    seg.animOut = i === segments.length - 1 ? "fade-out" : "none";
  });

  const fx = (kind: EffectKind, startUs: number, durationUs: number, intensity: number, n = 0): EffectInstance => ({
    id: `ai-fx-${kind}-${startUs}-${n}`,
    kind,
    name: EFFECT_CATALOG.find((e) => e.kind === kind)!.name,
    enabled: true,
    zOrder: kind === "beat-dip" ? 9000 : 8100 + n * 10,
    beatReactive: EFFECT_CATALOG.find((e) => e.kind === kind)!.defaultBeatReactive,
    intensity,
    speed: 1,
    startUs,
    durationUs,
  });

  const effects: EffectInstance[] = [
    fx("deep-glow", drop1Us, climaxEnd - drop1Us, 0.32),
    fx("s-shake", drop1Us, climaxEnd - drop1Us, 0.24, 1),
  ];
  if (drop2Us !== null) effects.push(fx("optics-warp", drop2Us, climaxEnd - drop2Us, 0.26, 2));

  const beats = grid.beatsUs.filter((t) => t < totalUs);
  const beatBefore = (t: number) => [...beats].reverse().find((b) => b < t);
  if (opts.beatDips !== false) {
    const dips = new Set<number>();
    for (const t of [drop1Us, drop2Us]) {
      const b = t ? beatBefore(t) : undefined;
      if (b) dips.add(b);
    }
    if (drop2Us !== null) {
      grid.downbeatsUs.filter((t) => t > drop2Us && t < climaxEnd).slice(0, 3).forEach((t) => dips.add(t));
    }
    [...dips].sort((a, b) => a - b).forEach((t) => effects.push(fx("beat-dip", t, 130_000, 1)));
  }

  const stickers: StickerOverlay[] = [];
  const sticker = (s: Omit<StickerOverlay, "xPercent" | "yPercent" | "scale" | "opacity"> & Partial<StickerOverlay>) =>
    stickers.push({ xPercent: 50, yPercent: 50, scale: 1, opacity: 1, ...s });

  if (opts.letterbox !== false && drop1Us >= US_PER_SEC / 2) {
    sticker({
      id: "ai-st-bars",
      kind: "cinema-bars",
      name: "2.35:1 Cinema Bars",
      startUs: 0,
      durationUs: Math.min(totalUs, drop1Us + 450_000),
      snapOpenAtUs: drop1Us,
      labelText: "2.35:1",
    });
  }
  if (opts.flares !== false) {
    const spots: Array<[number, number]> = [[50, 42], [66, 38], [36, 46]];
    const downs = grid.downbeatsUs.filter((t) => t > drop1Us && t < climaxEnd);
    const times = [...new Set([drop1Us, ...(drop2Us ? [drop2Us] : []), ...downs.filter((_, i) => i % 2 === 0)])]
      .filter((t) => t > 0)
      .slice(0, 8)
      .sort((a, b) => a - b);
    times.forEach((t, i) =>
      sticker({
        id: `ai-st-flare-${t}`,
        kind: "optical-flare",
        name: "Point Star Optical Flare",
        startUs: t,
        durationUs: Math.min(450_000, totalUs - t),
        xPercent: spots[i % spots.length][0],
        yPercent: spots[i % spots.length][1],
        labelText: "SNAP",
      })
    );
  }

  if (behindText && segments[heroIndex]) {
    // Stop at the outro, which has its own centred title
    const hero = segments
      .slice(heroIndex, heroIndex + (drop2Us === null ? 2 : 1))
      .filter((s, i) => i === 0 || s.targetRange.startUs < climaxEnd);
    const startUs = hero[0].targetRange.startUs;
    const last = hero[hero.length - 1].targetRange;
    for (const seg of hero) {
      seg.mask = {
        kind: "ai-matte",
        matteMaterialId: seg.mask?.matteMaterialId,
        bgMode: "original",
        rimGlow: 0.5,
        rimColor: "#54fce2",
        feather: 0.3,
        stickersBehindSubject: true,
      };
    }
    sticker({
      id: `ai-st-behind-${startUs}`,
      kind: "behind-text",
      name: "Behind-Subject 3D Text",
      startUs,
      durationUs: last.startUs + last.durationUs - startUs,
      yPercent: 44,
      labelText: heroText ?? "",
      layer: "behind-subject",
    });
  }

  const captions: KineticCaptionClip[] = [];
  const caption = (text: string, style: CaptionStylePreset, startUs: number, stopUs: number, y: number, size: number) => {
    const durationUs = stopUs - startUs;
    if (durationUs < 300_000 || !text.trim()) return;
    captions.push({
      id: `ai-cap-${startUs}`,
      startUs,
      durationUs,
      style,
      xPercent: 50,
      yPercent: y,
      align: "center",
      fontSizePx: size,
      words: words(text, startUs, durationUs),
    });
  };
  if (opts.captions !== false) {
    const title = opts.title ?? "";
    if (drop1Us > 0) {
      const from = beats.find((t) => t > 0 && t < drop1Us / 2) ?? 0;
      const until = beatBefore(drop1Us) || drop1Us;
      const readable = beats.find((t) => t >= from + 2_200_000) ?? until;
      caption(title.toUpperCase(), "zyper-cinematic", from, Math.min(until, readable), 74, 72);
    }
    const dropEnd = Math.min(beats.filter((t) => t > drop1Us)[3] ?? climaxEnd, drop2Us ?? climaxEnd);
    // Keep the top title off the behind-subject shot
    if (heroUs !== drop1Us || !behindText) caption(opts.dropText ?? "", "impact-condensed", drop1Us, dropEnd, 72, 96);
    if (outroUs !== null) caption(opts.outroText || title.toUpperCase(), "zyper-bento", outroUs, Math.min(totalUs, outroUs + 2_600_000), 80, 64);
  }

  // Keep markers the user dropped (mk-<time>); a preset's cut labels are wrong after a re-cut
  const markers = draft.markers.filter((m) => /^mk-\d+$/.test(m.id));
  const mark = (id: string, timeUs: number | null, label: string, color: string) => {
    if (timeUs !== null && timeUs > 0) markers.push({ id: `ai-mk-${id}`, timeUs, label, color });
  };
  mark("drop1", drop1Us, "Drop 1", "#fe1f20");
  mark("drop2", drop2Us, "Drop 2", "#35dcff");
  mark("outro", outroUs, "Outro", "#32ff9a");

  const lutId = opts.lutId ?? (draft.colorGrade.lutId !== "none" ? draft.colorGrade.lutId : "xenoz-obsidian");
  if (opts.lutId) segments.forEach((s: VideoSegment) => delete s.lutOverride);

  return {
    ...draft,
    videoSegments: [...segments, ...draft.videoSegments.filter((s) => s.trackIndex === 1)],
    effects,
    stickers,
    captions,
    markers,
    colorGrade: {
      ...draft.colorGrade,
      lutId,
      lutIntensity: opts.lutIntensity ?? draft.colorGrade.lutIntensity,
    },
  };
}
