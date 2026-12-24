"use client";

import { useId } from "react";
import { US_PER_SEC, type ClipMaskSpec, type MaskPathPoint, type StickerOverlay, type VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass, fieldClass, undoable, useUndoStep } from "./controls";
import { PathShapeEditor, PATH_SHAPES } from "./PathShapeEditor";

export function defaultPathMask(prev?: ClipMaskSpec): ClipMaskSpec {
  return {
    matteMaterialId: prev?.matteMaterialId,
    rimGlow: prev?.rimGlow ?? 0.35,
    rimColor: prev?.rimColor ?? "#54fce2",
    feather: prev?.feather ?? 0.2,
    stickersBehindSubject: prev?.stickersBehindSubject ?? false,
    // "original" would make a fresh shape mask invisible
    bgMode: prev && prev.bgMode !== "original" ? prev.bgMode : "dim-bg",
    kind: "path",
    pathKeyframes: prev?.pathKeyframes ?? [{ offsetUs: 0, points: PATH_SHAPES.Oval.map((p) => ({ ...p })) }],
    invert: prev?.invert ?? false,
  };
}

/** Same interpolation the eye expects from the renderer: linear between equal-count keyframes */
function pointsAt(mask: ClipMaskSpec, offsetUs: number): MaskPathPoint[] {
  const keys = [...(mask.pathKeyframes ?? [])].sort((a, b) => a.offsetUs - b.offsetUs);
  if (keys.length === 0) return PATH_SHAPES.Oval;
  const next = keys.findIndex((k) => k.offsetUs >= offsetUs);
  if (next === 0) return keys[0].points;
  if (next < 0) return keys[keys.length - 1].points;
  const a = keys[next - 1];
  const b = keys[next];
  const t = (offsetUs - a.offsetUs) / Math.max(1, b.offsetUs - a.offsetUs);
  const mix = (x = 0, y = 0) => x + (y - x) * t;
  return a.points.map((p, i) => {
    const q = b.points[i] ?? p;
    return { x: mix(p.x, q.x), y: mix(p.y, q.y), inX: mix(p.inX, q.inX), inY: mix(p.inY, q.inY), outX: mix(p.outX, q.outX), outY: mix(p.outY, q.outY) };
  });
}

export function PathMaskControls({ seg }: { seg: VideoSegment }) {
  const updateSegment = useEditorStore((s) => s.updateSegment);
  const aspect = useEditorStore((s) => s.draft.aspectRatio);
  const fps = useEditorStore((s) => s.draft.fps);
  const thumb = useEditorStore((s) => s.draft.materials.videos.find((m) => m.id === seg.materialId)?.thumbnailUrl);
  // Paused playhead only: the store time does not tick during playback
  const timeUs = useEditorStore((s) => s.currentTimeUs);

  const mask = seg.mask!;
  const keys = mask.pathKeyframes ?? [];
  const offsetUs = Math.round(Math.max(0, Math.min(seg.targetRange.durationUs, timeUs - seg.targetRange.startUs)));
  const near = keys.findIndex((k) => Math.abs(k.offsetUs - offsetUs) < US_PER_SEC / (fps || 30));
  const points = pointsAt(mask, offsetUs);
  const setMask = (patch: Partial<ClipMaskSpec>) => updateSegment(seg.id, { mask: { ...mask, ...patch } });

  /** One keyframe is a static shape; with more, editing between keys adds one */
  const writePoints = (next: MaskPathPoint[]) => {
    const list = keys.map((k) => ({ ...k }));
    if (list.length === 0) list.push({ offsetUs: 0, points: next });
    else if (list.length === 1) list[0].points = next;
    else if (near >= 0) list[near].points = next;
    else list.push({ offsetUs, points: next });
    setMask({ pathKeyframes: list.sort((a, b) => a.offsetUs - b.offsetUs) });
  };

  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted">Path Shape</p>
      <PathShapeEditor
        points={points}
        aspect={aspect}
        imageUrl={thumb}
        onChange={writePoints}
        onTopology={(edit) => setMask({ pathKeyframes: (keys.length ? keys : [{ offsetUs: 0, points }]).map((k) => ({ ...k, points: edit(k.points) })) })}
      />
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          className={buttonClass}
          disabled={near >= 0}
          onClick={() =>
            undoable(() =>
              setMask({ pathKeyframes: [...keys, { offsetUs, points }].sort((a, b) => a.offsetUs - b.offsetUs) })
            )
          }
        >
          Keyframe at playhead
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={near < 0 || keys.length <= 1}
          onClick={() => undoable(() => setMask({ pathKeyframes: keys.filter((_, i) => i !== near) }))}
        >
          Delete keyframe
        </button>
      </div>
      {keys.length > 1 && (
        <p className="font-mono text-[10px] text-muted">
          Keys: {keys.map((k) => `${(k.offsetUs / US_PER_SEC).toFixed(2)}s`).join(", ")}
        </p>
      )}
      <label className="flex items-center justify-between p-2 rounded bg-field border border-hairline text-xs">
        <span className="text-ink">Invert shape</span>
        <input type="checkbox" checked={Boolean(mask.invert)} onChange={(e) => undoable(() => setMask({ invert: e.target.checked }))} />
      </label>
    </div>
  );
}

const overlaps = (st: StickerOverlay, seg: VideoSegment) =>
  st.startUs < seg.targetRange.startUs + seg.targetRange.durationUs && st.startUs + st.durationUs > seg.targetRange.startUs;

export function BehindTextField({ seg }: { seg: VideoSegment }) {
  const id = useId();
  const undo = useUndoStep();
  // The sticker whose start is inside this clip wins over one spilling in from a neighbour
  const sticker = useEditorStore((s) => {
    const list = s.draft.stickers.filter((st) => st.kind === "behind-text" && st.layer !== "top" && overlaps(st, seg));
    return list.find((st) => st.startUs >= seg.targetRange.startUs) ?? list[0];
  });
  const locked = useEditorStore((s) => s.draft.trackControls.stickers.locked);
  const setSelection = useEditorStore((s) => s.setSelection);
  const mask = seg.mask;
  // The renderer only cuts out decoded footage, not procedural demo scenes
  const isDemo = useEditorStore((s) => s.draft.materials.videos.find((m) => m.id === seg.materialId)?.kind === "demo-scene");
  const hasSubject = Boolean(mask && mask.kind !== "none" && (mask.kind !== "ai-matte" || mask.matteMaterialId));

  const write = (text: string) => {
    undo.record();
    const store = useEditorStore.getState();
    store.commitDraftMutation((d) => {
      if (!sticker) {
        if (!text) return d;
        d.stickers.push({
          id: `st-behind-text-${seg.id}-${Date.now()}`,
          kind: "behind-text",
          name: "Behind-Subject 3D Text",
          startUs: seg.targetRange.startUs,
          durationUs: seg.targetRange.durationUs,
          xPercent: 50,
          yPercent: 44,
          scale: 1,
          opacity: 1,
          labelText: text,
          layer: "behind-subject",
        });
      } else if (!text) {
        d.stickers = d.stickers.filter((st) => st.id !== sticker.id);
      } else {
        d.stickers = d.stickers.map((st) => (st.id === sticker.id ? { ...st, labelText: text, layer: "behind-subject" } : st));
      }
      return d;
    }, false);
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs text-muted">
        Text behind subject
      </label>
      <input
        id={id}
        type="text"
        value={sticker?.labelText.replace(/^BEHIND:\s*/i, "") ?? ""}
        placeholder="e.g. HERO"
        disabled={locked}
        onFocus={undo.arm}
        onChange={(e) => write(e.target.value)}
        className={fieldClass}
      />
      {locked && <p className="text-[10px] text-muted">Stickers track is locked.</p>}
      {isDemo && (
        <p role="alert" className="text-[10px] leading-snug text-amber-200">
          Masks do not cut out built-in demo scenes, so the text stays on top. Use a video or photo clip.
        </p>
      )}
      {!isDemo && !hasSubject && (
        <p role="alert" className="text-[10px] leading-snug text-amber-200">
          This clip has no subject mask, so there is nothing to hide the text behind. Add a mask above.
        </p>
      )}
      {sticker && (
        <button type="button" className={`${buttonClass} w-full`} onClick={() => setSelection({ type: "sticker", id: sticker.id })}>
          Position and style text
        </button>
      )}
    </div>
  );
}
