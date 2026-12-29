import { uniqueId } from "./aiDirectorGrid";
import {
  createDefaultSegmentFields,
  type ClipMaskSpec,
  type DraftDocument,
  type VideoMaterial,
  type VideoSegment,
} from "./types";

/**
 * Lay new cuts over the existing V1 clips. Each new slot copies a template clip, so masks,
 * rigs, grades and speed ramps survive a re-cut, and no slot reads past its source.
 * A slot plays the shot its template selected: running past that selection would show
 * whatever comes next in the source file, including hidden cuts.
 */

export interface SourceTemplate {
  material: VideoMaterial;
  segment: VideoSegment | null;
}

/** Alpha-matte videos live in the media bin too and must never be cut in as footage. */
export function footageMaterials(draft: DraftDocument): VideoMaterial[] {
  const mattes = new Set(draft.videoSegments.map((s) => s.mask?.matteMaterialId));
  return draft.materials.videos.filter((m) => !mattes.has(m.id) && !/(^|[_\- ])matte([_\- .]|$)/i.test(m.name));
}

const MIN_SHOT_US = 400_000;
/** Cut times are accurate to about a frame, so stay clear of them */
const CUT_MARGIN_US = 45_000;

/** Split a selection at the hard cuts inside it, so no slot shows two shots. */
function singleShots({ material, segment }: SourceTemplate): SourceTemplate[] {
  if (!segment || !material.sceneCuts) return [{ material, segment }];
  const from = segment.sourceRange.startUs;
  const to = from + segment.sourceRange.durationUs;
  const inside = material.sceneCuts.cutsUs.filter((t) => t > from - CUT_MARGIN_US && t < to + CUT_MARGIN_US);
  if (!inside.length) return [{ material, segment }];
  const edges = [from - CUT_MARGIN_US, ...inside, to + CUT_MARGIN_US];
  const shots = edges.slice(1).flatMap((edge, i) => {
    const startUs = Math.max(from, edges[i] + CUT_MARGIN_US);
    const durationUs = Math.min(to, edge - CUT_MARGIN_US) - startUs;
    return durationUs > 0 ? [{ startUs, durationUs }] : [];
  });
  if (!shots.length) return [{ material, segment }];
  const longest = shots.reduce((a, b) => (b.durationUs > a.durationUs ? b : a));
  const usable = shots.filter((s) => s.durationUs >= MIN_SHOT_US);
  return (usable.length ? usable : [longest]).map((sourceRange) => ({ material, segment: { ...segment, sourceRange } }));
}

export function sourceTemplates(draft: DraftDocument): SourceTemplate[] {
  const existing = draft.videoSegments
    .filter((s) => s.trackIndex === 0)
    .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs)
    .flatMap((segment) => {
      const material = draft.materials.videos.find((m) => m.id === segment.materialId);
      return material ? singleShots({ material, segment }) : [];
    });
  if (existing.length) return existing;
  return footageMaterials(draft).map((material) => ({ material, segment: null }));
}

const SPLIT_OFFSET = 0.2;
const isHalf = (s: VideoSegment) => Math.abs(s.yOffset) >= SPLIT_OFFSET || Math.abs(s.xOffset) >= SPLIT_OFFSET;
const overlaps = (a: VideoSegment, b: VideoSegment) =>
  a.targetRange.startUs < b.targetRange.startUs + b.targetRange.durationUs &&
  b.targetRange.startUs < a.targetRange.startUs + a.targetRange.durationUs;

/** Undo split screens before a re-cut: the V1 half goes back to full frame and its V2 half is dropped. */
export function withoutSplitScreens(draft: DraftDocument): DraftDocument {
  const halves = draft.videoSegments.filter(isHalf);
  const paired = new Set(
    halves.filter((s) => halves.some((o) => o.trackIndex !== s.trackIndex && overlaps(s, o))).map((s) => s.id)
  );
  if (!paired.size) return draft;
  return {
    ...draft,
    videoSegments: draft.videoSegments
      .filter((s) => s.trackIndex === 0 || !paired.has(s.id))
      .map((s) => (paired.has(s.id)
          ? {
              ...s,
              xOffset: 0,
              yOffset: 0,
              scale: Math.max(1, s.scale),
              fitMode: "cover" as const,
              crop: { top: 0, right: 0, bottom: 0, left: 0 },
              keyframes: [],
            }
          : s
      )),
  };
}

/** Choose a source window inside the media. A clip too short for the slot is slowed to fill it. */
export function fitSource(material: VideoMaterial, wantStartUs: number, targetUs: number, speed: number) {
  const media = Math.max(1, material.durationUs);
  const need = Math.round(targetUs * speed);
  if (need <= media) {
    const startUs = Math.max(0, Math.min(Math.round(wantStartUs), media - need));
    return { sourceRange: { startUs, durationUs: need }, speed };
  }
  return { sourceRange: { startUs: 0, durationUs: media }, speed: media / Math.max(1, targetUs) };
}

/** A matte generated in the browser only covers the source window it was made from. */
export function matteStillCovers(
  draft: DraftDocument,
  mask: ClipMaskSpec,
  template: VideoSegment,
  source: { startUs: number; durationUs: number }
): boolean {
  if (!mask.matteMaterialId) return true;
  if (draft.materials.videos.some((m) => m.id === mask.matteMaterialId)) return true;
  const have = template.sourceRange;
  return source.startUs >= have.startUs && source.startUs + source.durationUs <= have.startUs + have.durationUs;
}

const selectedUs = (t: SourceTemplate) =>
  Math.min(t.segment?.sourceRange.durationUs ?? t.material.durationUs, t.material.durationUs);

/** Next shot in order that can fill the slot at 40% speed or faster, else the longest one. */
function templateFor(templates: SourceTemplate[], index: number, durationUs: number): SourceTemplate {
  const inOrder = templates.map((_, k) => templates[(index + k) % templates.length]);
  return (
    inOrder.find((t) => selectedUs(t) >= durationUs * 0.4) ??
    inOrder.reduce((best, t) => (selectedUs(t) > selectedUs(best) ? t : best))
  );
}

/**
 * Build contiguous V1 clips between consecutive cut points (which must start at 0).
 * `prefer` may override which template a slot uses.
 */
export function layCuts(
  draft: DraftDocument,
  cutsUs: number[],
  prefer?: (index: number, templates: SourceTemplate[]) => SourceTemplate | undefined
): VideoSegment[] {
  const templates = sourceTemplates(draft);
  if (!templates.length) return [];
  const cursor = new Map<SourceTemplate, number>();
  const made: VideoSegment[] = [];
  const others = draft.videoSegments.filter((s) => s.trackIndex !== 0);

  for (let i = 0; i < cutsUs.length - 1; i++) {
    const startUs = cutsUs[i];
    const durationUs = cutsUs[i + 1] - startUs;
    const template = prefer?.(i, templates) ?? templateFor(templates, i, durationUs);
    const { material, segment } = template;
    const speed = segment && segment.speedCurve === "none" ? Math.max(0.05, segment.speed || 1) : 1;
    const need = Math.round(durationUs * speed);
    const from = segment?.sourceRange.startUs ?? 0;
    const to = Math.min(material.durationUs, from + (segment?.sourceRange.durationUs ?? material.durationUs));
    // Reuse of a long selection carries on where it left off, then starts over
    let want = cursor.get(template) ?? from;
    if (want + need > to) want = from;
    const selected = to - from;
    const fit =
      selected < need && (selected >= need * 0.4 || material.sceneCuts)
        ? { sourceRange: { startUs: from, durationUs: selected }, speed: selected / durationUs }
        : fitSource(material, want, durationUs, speed);
    cursor.set(template, fit.sourceRange.startUs + fit.sourceRange.durationUs);

    const base: VideoSegment = segment
      ? (JSON.parse(JSON.stringify(segment)) as VideoSegment)
      : {
          ...createDefaultSegmentFields(0),
          id: "",
          materialId: material.id,
          sourceRange: fit.sourceRange,
          targetRange: { startUs, durationUs },
          speed: 1,
          transitionIn: { kind: "none", durationUs: 0 },
          wholeFootage: true,
        };
    if (segment && base.keyframes.length) {
      const ratio = durationUs / Math.max(1, segment.targetRange.durationUs);
      base.keyframes = base.keyframes.map((k) => ({ ...k, offsetUs: Math.round(k.offsetUs * ratio) }));
    }
    if (base.mask && segment && !matteStillCovers(draft, base.mask, segment, fit.sourceRange)) {
      delete base.mask.matteMaterialId;
    }
    base.id = uniqueId(segment?.id ?? `ai-seg-${startUs}`, [...made, ...others]);
    base.materialId = material.id;
    base.sourceRange = fit.sourceRange;
    base.speed = fit.speed;
    base.targetRange = { startUs, durationUs };
    made.push(base);
  }
  return made;
}
