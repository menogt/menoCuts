"use client";

import { nearestUs, timelineBeatsUs } from "@/components/timelineBeats";
import { playbackClock } from "@/components/playbackClock";
import { US_PER_SEC, type DraftDocument, type OverlayLayer, type StickerOverlay } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { UiCardControls } from "./AdControls";
import { buttonClass, chipClass, fieldClass, undoable, useUndoStep, XYPicker } from "./controls";

export function StickerControls({ st, draft }: { st: StickerOverlay; draft: DraftDocument }) {
  const updateSticker = useEditorStore((s) => s.updateSticker);
  const color = useUndoStep();
  const beats = timelineBeatsUs(draft);
  const under = draft.videoSegments.find(
    (s) => s.trackIndex === 0 && st.startUs >= s.targetRange.startUs && st.startUs < s.targetRange.startUs + s.targetRange.durationUs
  );
  const thumb = draft.materials.videos.find((m) => m.id === under?.materialId)?.thumbnailUrl;
  const layer: OverlayLayer = st.layer ?? "top";
  const images = draft.materials.videos.filter((m) => m.kind === "image");
  const setSnap = (us: number | undefined) => undoable(() => updateSticker(st.id, { snapOpenAtUs: us }));

  return (
    <>
      {st.kind === "ui-card" && <UiCardControls key={`${st.id}-${st.ui?.look}`} st={st} />}
      <XYPicker
        label="Position"
        x={st.xPercent / 100}
        y={st.yPercent / 100}
        aspect={draft.aspectRatio}
        imageUrl={thumb}
        onChange={(x, y) => updateSticker(st.id, { xPercent: Math.round(x * 100), yPercent: Math.round(y * 100) })}
      />

      <div className="space-y-1">
        <p className="text-xs text-muted">Layer</p>
        <div className="grid grid-cols-2 gap-1.5">
          {([["top", "On top"], ["behind-subject", "Behind subject"]] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={layer === id} className={chipClass(layer === id)} onClick={() => layer !== id && undoable(() => updateSticker(st.id, { layer: id }))}>
              {label}
            </button>
          ))}
        </div>
        {layer === "behind-subject" && !under?.mask && (
          <p role="alert" className="text-[10px] leading-snug text-amber-200">
            The clip under this sticker has no subject mask, so nothing will cover it.
          </p>
        )}
      </div>

      <label className="flex items-center justify-between gap-2 text-xs text-muted">
        Move with the clip&apos;s camera
        <input type="checkbox" checked={Boolean(st.inScene)} onChange={(e) => undoable(() => updateSticker(st.id, { inScene: e.target.checked || undefined }))} />
      </label>

      {st.kind === "picture" && (
        <label className="block space-y-1 text-xs text-muted">
          Picture
          <select className={fieldClass} value={st.materialId ?? ""} onChange={(e) => undoable(() => updateSticker(st.id, { materialId: e.target.value || undefined }))}>
            <option value="">{images.length ? "Newest image" : "Import an image first"}</option>
            {images.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="flex items-center justify-between gap-2 text-xs">
        <label htmlFor="st-color" className="text-muted">
          Colour
        </label>
        <div className="flex items-center gap-2">
          <button type="button" disabled={!st.colorHex} onClick={() => undoable(() => updateSticker(st.id, { colorHex: undefined }))} className="text-[10px] font-mono text-muted underline disabled:opacity-40">
            Default
          </button>
          <input
            id="st-color"
            type="color"
            value={st.colorHex ?? "#ffffff"}
            onFocus={color.arm}
            onBlur={color.arm}
            onChange={(e) => {
              color.record();
              updateSticker(st.id, { colorHex: e.target.value });
            }}
            className="w-10 h-7 bg-transparent border border-hairline rounded"
          />
        </div>
      </div>

      {st.kind === "cinema-bars" && (
        <div className="space-y-1.5">
          <label htmlFor="st-snap" className="text-xs text-muted">
            Bars snap open at (seconds)
          </label>
          <input
            id="st-snap"
            key={st.snapOpenAtUs ?? "none"}
            type="number"
            step={0.01}
            min={0}
            placeholder="Never"
            defaultValue={st.snapOpenAtUs === undefined ? "" : (st.snapOpenAtUs / US_PER_SEC).toFixed(2)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const v = e.target.value === "" ? undefined : Math.max(0, Math.round(parseFloat(e.target.value) * US_PER_SEC));
              const shown = st.snapOpenAtUs === undefined ? "" : (st.snapOpenAtUs / US_PER_SEC).toFixed(2);
              if (e.target.value !== shown) setSnap(v);
            }}
            className={fieldClass}
          />
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              className={buttonClass}
              disabled={beats.length === 0}
              onClick={() => setSnap(nearestUs(beats, st.snapOpenAtUs ?? playbackClock.getTimeUs()) ?? undefined)}
            >
              Snap to nearest beat
            </button>
            <button type="button" className={buttonClass} onClick={() => setSnap(playbackClock.getTimeUs())}>
              Use playhead
            </button>
          </div>
          <button type="button" className={`${buttonClass} w-full`} disabled={st.snapOpenAtUs === undefined} onClick={() => setSnap(undefined)}>
            Keep bars closed
          </button>
        </div>
      )}
    </>
  );
}
