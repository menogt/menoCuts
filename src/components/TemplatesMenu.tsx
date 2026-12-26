"use client";

import { useEffect, useRef, useState } from "react";
import { useEditorStore } from "@/store/useEditorStore";
import { triggerLoadDemoProject, triggerLoadEmeraldPopPack, triggerLoadObsidianVelocityPack } from "./fileImporter";
import { Icon } from "./icons";
import { mayLeave } from "./projectStore";

export const TEMPLATES = [
  { name: "Demo project", about: "Three clips, a 124 BPM beat and captions", dot: "bg-red-brand", load: async () => triggerLoadDemoProject() },
  { name: "Emerald Glow Pop", about: "Soft green glow with pop lyrics", dot: "bg-emerald-400", load: triggerLoadEmeraldPopPack },
  { name: "Obsidian Velocity", about: "Dark, fast, cyan titles", dot: "bg-cyan-400", load: triggerLoadObsidianVelocityPack },
] as const;
const ITEM = "w-full flex items-center gap-2.5 px-2.5 py-2 rounded text-left hover:bg-elevated focus-visible:bg-elevated";

/** Ready-made projects to start from, and clearing the timeline */
export function TemplatesMenu() {
  const hasClips = useEditorStore((s) => s.draft.videoSegments.length > 0);
  const clearTimeline = useEditorStore((s) => s.clearTimeline);
  const setStatusNotice = useEditorStore((s) => s.setStatusNotice);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const load = async (start: () => Promise<unknown>) => {
    setOpen(false);
    if (!mayLeave()) return;
    setLoading(true);
    try {
      await start();
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "Could not load this template.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div ref={box} className="relative hidden sm:block">
      <button
        type="button"
        aria-expanded={open}
        disabled={loading}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 px-2 py-1.5 rounded text-xs text-muted hover:text-ink hover:bg-elevated disabled:opacity-50"
      >
        {loading ? "Loading..." : "Templates"}
        <Icon name="chevron" className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div className="pop absolute left-0 top-9 z-50 w-72 rounded-lg border border-hairline bg-surface shadow-2xl p-1.5">
          {TEMPLATES.map((t) => (
            <button key={t.name} type="button" className={ITEM} onClick={() => void load(t.load)}>
              <span aria-hidden="true" className={`w-1.5 h-6 rounded-full ${t.dot}`} />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-ink">{t.name}</span>
                <span className="block text-[11px] text-muted">{t.about}</span>
              </span>
            </button>
          ))}
          {hasClips && (
            <button
              type="button"
              className={`${ITEM} mt-1 border-t border-hairline rounded-t-none text-xs text-red-text`}
              onClick={() => {
                setOpen(false);
                clearTimeline();
              }}
            >
              <Icon name="trash" className="w-3.5 h-3.5" />
              Clear the timeline
            </button>
          )}
        </div>
      )}
    </div>
  );
}
