import { nearest, timelineBeats, v1Segments } from "./aiDirectorGrid";
import type { AutoEditOptions } from "./aiDirectorPlan";
import { US_PER_SEC, type DraftDocument, type StickerOverlay } from "./types";

/** Only these words in a brief allow the director to throw away an edit someone built */
export const RECUT_WORDS =
  /\bre-?(?:cut|edit|build|make|do)\b|\bfrom scratch\b|\bstart (?:over|again|fresh)\b|\b(?:replace|discard|scrap|ignore|forget) (?:the|my|this|all|every)\b|\bnew edit\b/i;

const isDirectors = (item: { id: string }) => item.id.startsWith("ai-");

/**
 * True when the timeline already carries design work: shots with their own look or camera
 * move, plus lyrics or graphics. A pile of raw clips, or the director's own last plan, is not.
 */
export function isCraftedEdit(draft: DraftDocument): boolean {
  const shots = v1Segments(draft).filter((s) => !isDirectors(s));
  if (shots.length < 5) return false;
  const designed = shots.filter(
    (s) => s.cornerPin || s.screen || s.lutOverride || s.speedCurve === "custom" || (s.mask && s.mask.kind !== "none") || s.keyframes.length > 1
  );
  const graphics = [...draft.captions, ...draft.stickers].filter((i) => !isDirectors(i));
  return designed.length >= shots.length * 0.4 && graphics.length >= 3;
}

/** Keep every cut, lyric, look and set piece; add light accents only where there are none */
export function enhanceEdit(draft: DraftDocument, opts: AutoEditOptions): DraftDocument {
  const grid = timelineBeats(draft);
  const shots = v1Segments(draft);
  const end = Math.max(...shots.map((s) => s.targetRange.startUs + s.targetRange.durationUs));
  const cuts = shots.slice(1).map((s) => s.targetRange.startUs);
  const drop = grid.dropUs ? nearest(cuts, grid.dropUs) : cuts[0];

  const effects = draft.effects.filter((e) => !isDirectors(e));
  const stickers = draft.stickers.filter((s) => !isDirectors(s));
  if (!effects.some((e) => e.kind === "deep-glow" || e.kind === "halation-bloom")) {
    effects.push({
      id: "ai-fx-deep-glow-polish",
      kind: "deep-glow",
      name: "Deep Glow",
      enabled: true,
      zOrder: 8100,
      beatReactive: true,
      intensity: 0.14,
      speed: 1,
      startUs: 0,
      durationUs: end,
    });
  }
  const accent = (id: string, labelText: string, startUs: number, durationUs: number, opacity: number): StickerOverlay => ({
    id,
    kind: "light-fx",
    name: labelText.split(":")[0],
    startUs,
    durationUs: Math.min(durationUs, end - startUs),
    xPercent: 50,
    yPercent: 50,
    scale: 0.5,
    opacity,
    labelText,
  });
  if (opts.flares !== false && !stickers.some((s) => ["light-fx", "bokeh-orbs", "optical-flare"].includes(s.kind))) {
    stickers.push(
      accent("ai-st-dust", "dust:7", drop, end - drop, 0.7),
      accent("ai-st-halftone", "halftone", drop, 0.34 * US_PER_SEC, 0.8)
    );
  }
  return {
    ...draft,
    effects,
    stickers,
    // Shots with their own grade keep it; a requested look reaches only the ungraded ones
    colorGrade: opts.lutId
      ? { ...draft.colorGrade, lutId: opts.lutId, lutIntensity: opts.lutIntensity ?? 0.6 }
      : draft.colorGrade,
    markers: [
      ...draft.markers.filter((m) => !isDirectors(m)),
      { id: "ai-mk-drop1", timeUs: drop, label: "Drop 1", color: "#fe1f20" },
    ],
  };
}
