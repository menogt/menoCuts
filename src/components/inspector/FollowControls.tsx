"use client";

import { ensureMusic } from "@/components/musicActions";
import { activeBeatMap, FOLLOW_VALUES, MUSIC_PARTS } from "@/engine/musicFollow";
import type { FollowValue, MusicFollow, MusicPart, VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass, SliderRow, undoable } from "./controls";

const PART_LABELS: Record<MusicPart, string> = {
  kick: "Kick", snare: "Snare", hat: "Hi-hat", beat: "Beat", bar: "Bar", loud: "Loudness", low: "Bass", mid: "Voice and melody", high: "Highs",
};

const percent = (v: number) => `${Math.round(v * 100)}%`;
const VALUES: Record<FollowValue, { label: string; start: number; show: (v: number) => string; onlyUp?: boolean }> = {
  strength: { label: "Strength", start: 0.7, show: percent, onlyUp: true },
  zoom: { label: "Zoom", start: 0.1, show: percent },
  shake: { label: "Shake", start: 0.5, show: percent, onlyUp: true },
  turn: { label: "Turn", start: 4, show: (v) => `${v.toFixed(1)} deg` },
  x: { label: "Sideways", start: 0.05, show: percent },
  y: { label: "Up and down", start: 0.05, show: percent },
  bend: { label: "Lens bend", start: -0.2, show: (v) => v.toFixed(2) },
  blur: { label: "Blur", start: 8, show: (v) => `${v.toFixed(1)} px` },
  size: { label: "Size", start: 0.15, show: percent },
};

const smallField = "w-full min-w-0 px-1.5 py-1 rounded bg-surface border border-hairline text-[11px] text-ink";

/** A followed camera is only drawn whole with mirrored edges or motion blur. V2 stays as it is: mirrored, it would cover V1 */
export function followPatch(seg: VideoSegment, follow: MusicFollow[] | undefined): Partial<VideoSegment> {
  const showsEdges = follow?.some((f) => f.value !== "zoom" || f.amount < 0);
  return showsEdges && seg.trackIndex === 0 && !seg.mirrorEdges && !seg.motionBlur ? { follow, mirrorEdges: true } : { follow };
}

/** Values of a clip, effect, text or sticker that move with the music */
export function FollowControls({
  kind,
  follow = [],
  onChange,
}: {
  kind: keyof typeof FOLLOW_VALUES;
  follow?: MusicFollow[];
  onChange: (follow: MusicFollow[] | undefined) => void;
}) {
  const hasSong = useEditorStore((s) => activeBeatMap(s.draft) !== null);
  const limits: Partial<Record<FollowValue, number>> = FOLLOW_VALUES[kind];
  const values = Object.keys(limits) as FollowValue[];
  const fresh = (value: FollowValue, part: MusicPart): MusicFollow => ({ value, part, amount: VALUES[value].start });
  const change = (i: number, next: MusicFollow) => onChange(follow.map((f, n) => (n === i ? next : f)));

  const add = () => {
    const value = values.find((v) => !follow.some((f) => f.value === v)) ?? values[0];
    undoable(() => onChange([...follow, fresh(value, "kick")]));
    const store = useEditorStore.getState();
    if (activeBeatMap(store.draft)?.music) return;
    ensureMusic().catch((err) => store.setStatusNotice(err instanceof Error ? err.message : "The song could not be analysed."));
  };

  return (
    <div className="pt-3 border-t border-hairline space-y-2">
      <p className="font-mono text-[10px] uppercase text-muted">Follow the music</p>
      {follow.map((f, i) => {
        const { label, show, onlyUp } = VALUES[f.value];
        const limit = limits[f.value] ?? 1;
        return (
          <div key={i} role="group" aria-label={`${label} follows ${PART_LABELS[f.part]}`} className="p-2 rounded bg-field border border-hairline space-y-1.5">
            <div className="flex items-center gap-1.5">
              <select
                aria-label={`Value ${i + 1} that follows the music`}
                value={f.value}
                onChange={(e) => undoable(() => change(i, { ...f, ...fresh(e.target.value as FollowValue, f.part) }))}
                className={smallField}
              >
                {values.map((v) => (
                  <option key={v} value={v}>
                    {VALUES[v].label}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Part of the music for ${label}, row ${i + 1}`}
                value={f.part}
                // Every part dies away in its own time
                onChange={(e) => undoable(() => change(i, { ...f, part: e.target.value as MusicPart, releaseUs: undefined }))}
                className={smallField}
              >
                {MUSIC_PARTS.map((p) => (
                  <option key={p} value={p}>
                    {PART_LABELS[p]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  const rest = follow.filter((_, n) => n !== i);
                  undoable(() => onChange(rest.length ? rest : undefined));
                }}
                aria-label={`Remove ${label} follows ${PART_LABELS[f.part]}`}
                className="shrink-0 px-1.5 py-0.5 rounded border border-hairline text-[10px] font-mono text-muted hover:text-red-text"
              >
                x
              </button>
            </div>
            <SliderRow
              id={`follow-${kind}-${i}`}
              label="Amount"
              recordUndo
              value={f.amount}
              min={onlyUp ? 0 : -limit}
              max={limit}
              step={limit > 1 ? 0.5 : 0.01}
              display={show(f.amount)}
              onChange={(amount) => change(i, { ...f, amount })}
            />
          </div>
        );
      })}
      <button type="button" className={`${buttonClass} w-full`} disabled={!hasSong} onClick={add}>
        + Follow the music
      </button>
      {!hasSong && <p className="text-[10px] text-muted leading-snug">Add a song first.</p>}
    </div>
  );
}
