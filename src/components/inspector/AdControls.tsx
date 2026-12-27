"use client";

import { UI_CARD_LOOKS } from "@/engine/uiCards";
import { US_PER_SEC, type ScreenFrame, type StickerOverlay, type UiCard, type VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { chipClass, fieldClass, SliderRow, undoable, useUndoStep } from "./controls";

const BACKDROPS: Array<[string, [string, string] | undefined]> = [
  ["Light", ["#ffffff", "#e3e6ef"]],
  ["Dark", ["#232a3d", "#07080c"]],
  ["Red", ["#5a1018", "#0a0709"]],
  ["Violet", ["#4b2a8f", "#0b0816"]],
  ["Black", undefined],
];

/** Two keys that let the screen drift slowly, so it never stands still */
const drifting = (seg: VideoSegment, turn: number, scale: number): ScreenFrame["keys"] => {
  const key = { x: 50, y: 50, scale, turn, tilt: 5, roll: 0, lookX: 0.5, lookY: 0.5 };
  return [{ ...key, at: 0 }, { ...key, at: seg.targetRange.durationUs / US_PER_SEC, turn: turn + 12, tilt: -2, scale: scale * 1.05, ease: "linear" }];
};

/** Puts the clip on a floating phone, app window or card */
export function ScreenControls({ seg }: { seg: VideoSegment }) {
  const updateSegment = useEditorStore((s) => s.updateSegment);
  const { screen } = seg;
  const set = (patch: Partial<ScreenFrame> | null) =>
    updateSegment(seg.id, { screen: patch && { look: "phone", backdrop: BACKDROPS[1][1], keys: drifting(seg, -18, 0.82), ...screen, ...patch } } as Partial<VideoSegment>);
  // Flights with more keys come from an agent, and the sliders would flatten them
  const simple = screen?.keys.length === 2;
  const [turn, scale] = [screen?.keys[0].turn ?? 0, screen?.keys[0].scale ?? 0.82];

  return (
    <div className="pt-3 border-t border-hairline space-y-2.5">
      <p className="text-xs text-muted">Show on a floating screen</p>
      <div className="grid grid-cols-4 gap-1.5">
        {([["None", undefined], ["Phone", "phone"], ["App", "window"], ["Card", "card"]] as const).map(([label, look]) => (
          <button key={label} type="button" aria-pressed={screen?.look === look} className={chipClass(screen?.look === look)} onClick={() => screen?.look !== look && undoable(() => set(look ? { look } : null))}>
            {label}
          </button>
        ))}
      </div>
      {screen && simple && (
        <>
          <SliderRow id="screen-turn" recordUndo label="Turn" value={turn} min={-50} max={38} step={1} display={`${Math.round(turn)} deg`} onChange={(v) => set({ keys: drifting(seg, v, scale) })} />
          <SliderRow id="screen-size" recordUndo label="Size" value={scale} min={0.3} max={2} display={`${Math.round(scale * 100)}%`} onChange={(v) => set({ keys: drifting(seg, turn, v) })} />
        </>
      )}
      {screen && seg.trackIndex === 0 && (
        <div className="grid grid-cols-5 gap-1.5">
          {BACKDROPS.map(([label, colors]) => {
            const on = screen.backdrop?.join() === colors?.join();
            return (
              <button key={label} type="button" aria-pressed={on} className={chipClass(on)} onClick={() => undoable(() => set({ backdrop: colors }))}>
                {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const LOOK_NAMES: Record<UiCard["look"], string> = { prompt: "AI prompt", chat: "Chat", counter: "Number", headline: "Headline", badge: "Badge", pointer: "Pointer", tasks: "To-do list", timeline: "Timeline",
  word: "Huge word", crayon: "Crayon", strike: "Crossed out", tape: "Tape", stamp: "Stamp", title: "Boxed title", checklist: "Checklist", messages: "Messages", chart: "Chart", versus: "This or that",
  comment: "Comment", follow: "Follow", photo: "Photo", countdown: "Countdown", names: "Names", circle: "Circle", brackets: "Corners",
};
/** Made of lines that come one after another */
const WITH_LINES: Array<UiCard["look"]> = ["chat", "headline", "tasks", "strike", "title", "checklist", "messages", "versus", "names"];

/** What an app card shows. Lines come one after another; an agent can time each of them */
export function UiCardControls({ st }: { st: StickerOverlay }) {
  const updateSticker = useEditorStore((s) => s.updateSticker);
  const typing = useUndoStep();
  const ui: UiCard = st.ui ?? { look: "badge" };
  const set = (patch: Partial<UiCard>) => updateSticker(st.id, { ui: { ...ui, ...patch } });
  const gap = Math.min(1.1, st.durationUs / US_PER_SEC / 4);
  const count = ui.count ?? { from: 0, to: 100 };

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-3 gap-1.5">
        {UI_CARD_LOOKS.map((look) => (
          <button key={look} type="button" aria-pressed={ui.look === look} className={chipClass(ui.look === look)} onClick={() => undoable(() => set({ look }))}>
            {LOOK_NAMES[look]}
          </button>
        ))}
      </div>
      {WITH_LINES.includes(ui.look) && (
        <label className="block space-y-1 text-xs text-muted">
          One line each
          <textarea
            rows={4}
            className={fieldClass}
            defaultValue={(ui.lines ?? [{ text: st.labelText }]).map((l) => l.text).join("\n")}
            onFocus={typing.arm}
            onChange={(e) => {
              typing.record();
              const texts = e.target.value.split("\n").filter((t) => t.trim());
              set({ lines: texts.map((text, i) => ({ text, at: ui.lines?.[i]?.at ?? (ui.look !== "headline" ? 0.2 + i * gap : i * 0.14) })) });
            }}
          />
        </label>
      )}
      {(ui.look === "counter" || ui.look === "chart" || ui.look === "countdown") && (
        <div className="grid grid-cols-2 gap-1.5">
          {(["from", "to"] as const).map((end) => (
            <label key={end} className="block space-y-1 text-xs text-muted">
              {end === "from" ? "Count from" : "to"}
              <input type="number" className={fieldClass} value={count[end]} onFocus={typing.arm} onChange={(e) => { typing.record(); set({ count: { ...count, [end]: Number(e.target.value) || 0 } }); }} />
            </label>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        {(["light", "dark"] as const).map((theme) => (
          <button key={theme} type="button" aria-pressed={ui.theme === theme} className={chipClass(ui.theme === theme)} onClick={() => undoable(() => set({ theme }))}>
            {theme === "light" ? "Light" : "Dark"}
          </button>
        ))}
      </div>
    </div>
  );
}
