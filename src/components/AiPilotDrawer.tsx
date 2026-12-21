"use client";

import { useState } from "react";
import { applyEditOps, compilePromptLocally } from "@/engine/aiDirector";
import type { EditOp } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";

const STARTER_BRIEFS = [
  "Sync cuts to the beat drops, apply Teal & Ember cinema grade, add beat zoom punch and whip-pan transitions",
  "Warm 35mm vintage film look with halation bloom, matte fade, film grain, and editorial serif captions",
  "Midnight Neon hype music edit with glitch slices on downbeats, punchy bass EQ, and crimson box captions",
  "Tri-X monochrome noir look with CRT TV scan lines and flash-cut transitions",
];

export function AiPilotDrawer() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);

  const aiDrawerOpen = useEditorStore((s) => s.aiDrawerOpen);
  const baseDraft = useEditorStore((s) => s.draft);
  const shadowProposal = useEditorStore((s) => s.shadowProposal);
  const previewingShadow = useEditorStore((s) => s.previewingShadow);

  const setAiDrawerOpen = useEditorStore((s) => s.setAiDrawerOpen);
  const stageShadowProposal = useEditorStore((s) => s.stageShadowProposal);
  const setPreviewingShadow = useEditorStore((s) => s.setPreviewingShadow);
  const commitShadowProposal = useEditorStore((s) => s.commitShadowProposal);
  const discardShadowProposal = useEditorStore((s) => s.discardShadowProposal);

  if (!aiDrawerOpen) return null;

  const activeAudio = baseDraft.materials.audios.find((a) => a.id === baseDraft.activeAudioId);

  const runPrompt = async (briefText: string) => {
    const trimmed = briefText.trim();
    if (!trimmed) return;
    setLoading(true);
    try {
      const res = await fetch("/api/ai-director", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: trimmed,
          context: {
            durationUs: baseDraft.durationUs,
            bpm: activeAudio?.beatMap.bpm,
            dropUs: activeAudio?.beatMap.dropUs,
            segmentCount: baseDraft.videoSegments.length,
            activeLut: baseDraft.colorGrade.lutId,
          },
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          mode?: string;
          rationale?: string;
          ops?: EditOp[];
        };
        if (json.mode === "llm-api" && Array.isArray(json.ops) && json.ops.length > 0) {
          stageShadowProposal({
            id: `shadow-preview-${Date.now()}`,
            prompt: trimmed,
            baseRevision: baseDraft.revision,
            source: "llm-api",
            rationale: json.rationale || "AI Pilot staged an edit plan.",
            ops: json.ops,
            draft: applyEditOps(baseDraft, json.ops),
          });
          return;
        }
      }
      stageShadowProposal(compilePromptLocally(trimmed, baseDraft));
    } catch {
      stageShadowProposal(compilePromptLocally(trimmed, baseDraft));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="AI Pilot Shadow-Draft Director"
      className="fixed bottom-16 right-4 z-40 w-[min(380px,calc(100vw-2rem))] max-h-[75vh] flex flex-col rounded border border-hairline bg-surface shadow-2xl overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 py-3 bg-void border-b border-hairline">
        <div>
          <h2 className="text-xs font-semibold text-ink">AI Pilot</h2>
          <p className="text-[11px] text-muted">
            Stages edits in a Shadow Draft before changing your timeline.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAiDrawerOpen(false)}
          aria-label="Close AI Pilot"
          className="px-2 py-1 text-xs font-mono text-muted hover:text-ink"
        >
          ESC
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runPrompt(prompt);
          }}
          className="space-y-2"
        >
          <label htmlFor="ai-pilot-input" className="sr-only">
            Edit instruction
          </label>
          <textarea
            id="ai-pilot-input"
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe your look, beat cuts, transitions, or effects..."
            className="w-full p-2.5 rounded bg-void border border-hairline text-xs text-ink placeholder:text-muted/70 resize-none"
          />
          <button
            type="submit"
            disabled={loading || !prompt.trim()}
            className="w-full py-2 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-45 transition-colors"
          >
            {loading ? "Staging Shadow Draft..." : "Preview in Shadow Draft"}
          </button>
        </form>

        {shadowProposal && (
          <div className="p-3 rounded bg-void border border-red-brand/60 space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="text-red-text uppercase">Shadow Draft Ready</span>
              <span className="text-muted">base rev #{shadowProposal.baseRevision}</span>
            </div>
            <p className="text-xs text-ink">{shadowProposal.rationale}</p>
            <ul className="list-disc pl-4 text-[11px] text-muted space-y-0.5">
              {shadowProposal.ops.map((op, i) => (
                <li key={i}>{op.summary}</li>
              ))}
            </ul>
            <div className="flex gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setPreviewingShadow(!previewingShadow)}
                className="flex-1 py-1.5 rounded border border-hairline bg-elevated text-xs text-ink"
              >
                {previewingShadow ? "Show Original" : "Show Shadow"}
              </button>
              <button
                type="button"
                onClick={() => commitShadowProposal()}
                className="flex-1 py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand"
              >
                Commit
              </button>
              <button
                type="button"
                onClick={() => discardShadowProposal()}
                className="px-2.5 py-1.5 rounded border border-hairline text-xs text-muted hover:text-ink"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        <div className="space-y-1.5 pt-1 border-t border-hairline">
          <p className="font-mono text-[10px] uppercase text-muted">Quick Edit Recipes</p>
          {STARTER_BRIEFS.map((brief, i) => (
            <button
              key={i}
              type="button"
              onClick={() => {
                setPrompt(brief);
                void runPrompt(brief);
              }}
              className="w-full text-left p-2 rounded border border-hairline bg-void text-[11px] text-muted hover:text-ink hover:border-muted/60 leading-snug"
            >
              {brief}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
