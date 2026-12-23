"use client";

import { nearestUs, timelineBeatsUs } from "@/components/timelineBeats";
import { playbackClock } from "@/components/playbackClock";
import { US_PER_SEC, type DraftDocument, type EffectInstance } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass, SliderRow, undoable } from "./controls";

const DIP_FRAMES = 4; // matches the AI planner's ~130ms dips

function makeDip(startUs: number, durationUs: number, n: number): EffectInstance {
  return {
    id: `fx-beat-dip-${Date.now()}-${n}`,
    kind: "beat-dip",
    name: "Beat Dip",
    enabled: true,
    zOrder: 9000 + n,
    beatReactive: false,
    intensity: 1,
    speed: 1,
    startUs,
    durationUs,
  };
}

/** Adds dips as one undo step, skipping times that already have one */
function addDips(times: number[]) {
  const store = useEditorStore.getState();
  if (store.draft.trackControls.effects.locked) return store.setStatusNotice("Effects track is locked.");
  const frameUs = Math.round(US_PER_SEC / (store.draft.fps || 30));
  const fresh = times.filter(
    (t) => t < store.draft.durationUs && !store.draft.effects.some((f) => f.kind === "beat-dip" && Math.abs(f.startUs - t) < frameUs)
  );
  if (fresh.length === 0) return store.setStatusNotice("Those beats already have dips.");
  store.commitDraftMutation((d) => {
    d.effects.push(...fresh.map((t, i) => makeDip(t, DIP_FRAMES * frameUs, d.effects.length + i)));
    return d;
  });
  store.setStatusNotice(`Added ${fresh.length} beat dip${fresh.length > 1 ? "s" : ""}.`);
}

export function BeatDipPanel({ draft }: { draft: DraftDocument }) {
  const downbeats = timelineBeatsUs(draft, "downbeats");
  const dips = draft.effects.filter((f) => f.kind === "beat-dip").length;
  return (
    <div className="pt-3 border-t border-hairline space-y-2">
      <p className="font-mono text-[10px] uppercase text-muted">Beat Dips ({dips})</p>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          className={buttonClass}
          disabled={draft.durationUs <= 0}
          onClick={() => {
            const t = playbackClock.getTimeUs();
            addDips([nearestUs(timelineBeatsUs(draft), t) ?? t]);
          }}
        >
          Dip at nearest beat
        </button>
        <button type="button" className={buttonClass} disabled={downbeats.length === 0} onClick={() => addDips(downbeats.filter((t) => t > 0))}>
          Dip every downbeat
        </button>
      </div>
      {dips > 0 && (
        <button
          type="button"
          className={`${buttonClass} w-full`}
          onClick={() =>
            useEditorStore.getState().commitDraftMutation((d) => {
              d.effects = d.effects.filter((f) => f.kind !== "beat-dip");
              return d;
            })
          }
        >
          Remove all dips
        </button>
      )}
    </div>
  );
}

export function BeatDipControls({ fx, draft }: { fx: EffectInstance; draft: DraftDocument }) {
  const updateEffect = useEditorStore((s) => s.updateEffect);
  const frameUs = US_PER_SEC / (draft.fps || 30);
  const beats = timelineBeatsUs(draft);
  const frames = Math.max(1, Math.round(fx.durationUs / frameUs));
  return (
    <div className="space-y-2">
      <SliderRow id="dip-frames" label="Dip Length" recordUndo value={frames} min={1} max={12} step={1} display={`${frames} frame${frames > 1 ? "s" : ""}`} onChange={(n) => updateEffect(fx.id, { durationUs: Math.round(n * frameUs) })} />
      <p className="font-mono text-[10px] text-muted">Starts at {(fx.startUs / US_PER_SEC).toFixed(3)}s</p>
      <button
        type="button"
        className={`${buttonClass} w-full`}
        disabled={beats.length === 0}
        onClick={() => {
          const t = nearestUs(beats, fx.startUs);
          if (t !== null && t !== fx.startUs) undoable(() => updateEffect(fx.id, { startUs: t }));
        }}
      >
        Snap to nearest beat
      </button>
    </div>
  );
}
