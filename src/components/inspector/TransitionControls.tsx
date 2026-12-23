"use client";

import { DEFAULT_TRANSITION_PRISM, TRANSITION_CATALOG } from "@/engine/catalog";
import { US_PER_SEC, type TransitionKind, type TransitionParams, type VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass, fieldClass, SliderRow, undoable, XYPicker } from "./controls";
import { PathShapeEditor, PATH_SHAPES } from "./PathShapeEditor";

const CATEGORIES = [...new Set(TRANSITION_CATALOG.map((t) => t.cat))];
const DEFAULT_US = 380_000;

export function TransitionControls({ seg }: { seg: VideoSegment }) {
  const updateSegment = useEditorStore((s) => s.updateSegment);
  const aspect = useEditorStore((s) => s.draft.aspectRatio);
  const thumb = useEditorStore((s) => s.draft.materials.videos.find((m) => m.id === seg.materialId)?.thumbnailUrl);

  const { kind, durationUs, params = {} } = seg.transitionIn;
  const card = TRANSITION_CATALOG.find((t) => t.kind === kind);
  const set = (patch: Partial<VideoSegment["transitionIn"]>) =>
    updateSegment(seg.id, { transitionIn: { ...seg.transitionIn, ...patch } });
  const setParams = (patch: Partial<TransitionParams>) => set({ params: { ...params, ...patch } });
  const isMask = kind.startsWith("mask-");
  const path = params.path ?? PATH_SHAPES.Oval;

  return (
    <div className="pt-3 border-t border-hairline space-y-2.5">
      <label htmlFor="clip-trans-sel" className="block font-mono text-[10px] uppercase text-muted">
        Transition In
      </label>
      <select
        id="clip-trans-sel"
        value={kind}
        onChange={(e) => {
          const next = e.target.value as TransitionKind;
          undoable(() =>
            set({ kind: next, durationUs: next === "none" ? 0 : durationUs || DEFAULT_US })
          );
        }}
        className={fieldClass}
      >
        {CATEGORIES.map((cat) => (
          <optgroup key={cat} label={cat}>
            {TRANSITION_CATALOG.filter((t) => t.cat === cat).map((t) => (
              <option key={t.kind} value={t.kind}>
                {t.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {card && <p className="text-[10px] text-muted leading-snug">{card.desc}</p>}

      {kind !== "none" && (
        <SliderRow
          id="trans-dur"
          label="Duration"
          recordUndo
          value={durationUs / US_PER_SEC}
          min={0.1}
          max={1.5}
          step={0.01}
          display={`${(durationUs / US_PER_SEC).toFixed(2)}s`}
          onChange={(s) => set({ durationUs: Math.round(s * US_PER_SEC) })}
        />
      )}

      {isMask && (
        <>
          <XYPicker
            label="Centre"
            x={params.centerX ?? 0.5}
            y={params.centerY ?? 0.5}
            aspect={aspect}
            imageUrl={thumb}
            onChange={(centerX, centerY) => setParams({ centerX, centerY })}
          />
          <SliderRow id="trans-angle" label="Angle" recordUndo value={params.angleDeg ?? 0} min={-180} max={180} step={1} display={`${Math.round(params.angleDeg ?? 0)} deg`} onChange={(angleDeg) => setParams({ angleDeg })} />
          <SliderRow id="trans-feather" label="Feather" recordUndo value={params.feather ?? 0.15} min={0} max={1} onChange={(feather) => setParams({ feather })} />
          <SliderRow id="trans-prism" label="Prism Edge" recordUndo value={params.prism ?? DEFAULT_TRANSITION_PRISM} min={0} max={1} onChange={(prism) => setParams({ prism })} />
          {kind === "mask-path-reveal" && (
            <div className="space-y-1">
              <p className="text-xs text-muted">Reveal Shape</p>
              <PathShapeEditor
                points={path}
                aspect={aspect}
                imageUrl={thumb}
                onChange={(next) => setParams({ path: next })}
                onTopology={(edit) => setParams({ path: edit(path) })}
              />
            </div>
          )}
          <button
            type="button"
            className={`${buttonClass} w-full`}
            disabled={!seg.transitionIn.params}
            onClick={() => undoable(() => set({ params: undefined }))}
          >
            Reset mask settings
          </button>
        </>
      )}
    </div>
  );
}
