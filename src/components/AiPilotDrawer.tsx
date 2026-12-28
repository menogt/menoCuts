"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { applyEditOps, compileLocalOps, validateOps } from "@/engine/aiDirector";
import { buildDirectorContext, type DirectorTurn } from "@/engine/aiDirectorContext";
import { diffDrafts, type DiffSection } from "@/engine/aiDirectorDiff";
import { secondsLabel, timelineBeats, timelineEndUs } from "@/engine/aiDirectorGrid";
import type { DirectorReply, FallbackReason, Thumbnail } from "@/engine/aiDirectorProviders";
import { footageMaterials } from "@/engine/aiDirectorRecut";
import { runClientImageMatte, runClientVideoMatte } from "@/engine/clientMatting";
import { US_PER_SEC, type DraftDocument, type SceneCuts, type VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { count } from "./usage";
import { Icon } from "./icons";
import { mediaRuntime } from "./mediaRuntime";
import { scanSceneCuts } from "./sceneCuts";

const STARTER_BRIEFS = [
  {
    name: "Cut to the beat drops",
    brief: "Sync cuts to the beat drops, apply Teal & Ember cinema grade, add beat zoom punch and whip-pan transitions",
  },
  {
    name: "High-velocity AMV",
    brief:
      "Create a Zyper-style high-velocity AMV with letterbox intro, Twixtor drop, masking transitions, rotoscoped text behind subject, and beat-synced optical flares",
  },
  {
    name: "Warm 35mm film",
    brief: "Warm 35mm vintage film look with halation bloom, matte fade, film grain, and editorial serif captions",
  },
  {
    name: "Midnight neon hype",
    brief: "Midnight Neon hype music edit with glitch slices on downbeats, punchy bass EQ, and crimson box captions",
  },
];

const FALLBACK_TEXT: Record<FallbackReason, string> = {
  "no-key": "no AI key is configured",
  timeout: "the model took too long",
  "provider-error": "the AI provider returned an error",
  refused: "the model declined the request",
  truncated: "the model's reply was cut off",
  "invalid-reply": "the model's reply could not be used",
  busy: "too many requests, try again in a minute",
};

const ROWS_SHOWN = 5;
const MARK = { add: ["+", "text-emerald-300"], remove: ["−", "text-red-text"], change: ["~", "text-amber-200"] } as const;

interface Turn extends DirectorTurn {
  id: number;
  note?: string;
  details?: string[];
}

interface Applied {
  draftId: string;
  /** Revision after our last change; Undo is only offered while nothing else has happened */
  revision: number;
  steps: number;
  matteSegmentIds: string[];
}

const needsMatte = (draft: DraftDocument, s: VideoSegment) =>
  s.mask?.kind === "ai-matte" &&
  !(
    s.mask.matteMaterialId &&
    (mediaRuntime.isGeneratedMatte(s.mask.matteMaterialId) ||
      draft.materials.videos.some((v) => v.id === s.mask?.matteMaterialId))
  );

async function smallThumbnail(url: string): Promise<string | null> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = Math.max(1, Math.round((160 * img.naturalHeight) / Math.max(1, img.naturalWidth)));
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.6);
  } catch {
    return null;
  }
}

async function collectThumbnails(draft: DraftDocument): Promise<Thumbnail[]> {
  const out: Thumbnail[] = [];
  for (const material of footageMaterials(draft)) {
    if (out.length >= 6) break;
    if (!material.thumbnailUrl) continue;
    const dataUrl = await smallThumbnail(material.thumbnailUrl);
    // Labels match the ones in the director context
    if (dataUrl) out.push({ clip: `clip-${draft.materials.videos.indexOf(material) + 1}`, dataUrl });
  }
  return out;
}

async function askServer(body: unknown, signal: AbortSignal): Promise<DirectorReply | null> {
  try {
    const res = await fetch("/api/ai-director", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    return res.ok ? ((await res.json()) as DirectorReply) : null;
  } catch {
    return null;
  }
}

function DiffView({ sections }: { sections: DiffSection[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  if (!sections.length) return <p className="text-[11px] text-muted">No visible change to the timeline.</p>;
  return (
    <div className="space-y-2 max-h-52 overflow-y-auto pr-1" data-testid="ai-diff">
      {sections.map((section) => (
        <div key={section.title}>
          <p className="font-mono text-[10px] uppercase text-muted">
            {section.title} ({section.rows.length})
          </p>
          <ul className="space-y-0.5">
            {(expanded[section.title] ? section.rows : section.rows.slice(0, ROWS_SHOWN)).map((row, i) => (
              <li key={i} className="text-[11px] text-ink leading-snug">
                <span className={`font-mono ${MARK[row.change][1]}`} aria-label={row.change}>
                  {MARK[row.change][0]}
                </span>{" "}
                {row.atUs !== undefined && <span className="font-mono text-muted">{secondsLabel(row.atUs)} </span>}
                {row.label}
                <span className="text-muted">
                  {row.change === "change" ? `: ${row.before} → ${row.after}` : row.after ? `: ${row.after}` : ""}
                </span>
              </li>
            ))}
          </ul>
          {section.rows.length > ROWS_SHOWN && (
            <button
              type="button"
              onClick={() => setExpanded((e) => ({ ...e, [section.title]: !e[section.title] }))}
              className="text-[10px] font-mono text-muted underline hover:text-ink"
            >
              {expanded[section.title] ? "Show fewer" : `Show all ${section.rows.length}`}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function AiPilotDrawer() {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [sendThumbnails, setSendThumbnails] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [matting, setMatting] = useState<{ busy: boolean; text: string }>({ busy: false, text: "" });

  // Refs, not state, so a second submit in the same frame is rejected too
  const inFlight = useRef<AbortController | null>(null);
  const turnId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);

  const aiDrawerOpen = useEditorStore((s) => s.aiDrawerOpen);
  const draft = useEditorStore((s) => s.draft);
  const song = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  const proposal = useEditorStore((s) => s.shadowProposal);
  const previewing = useEditorStore((s) => s.previewingShadow);

  const stageShadowProposal = useEditorStore((s) => s.stageShadowProposal);
  const setPreviewingShadow = useEditorStore((s) => s.setPreviewingShadow);
  const commitShadowProposal = useEditorStore((s) => s.commitShadowProposal);
  const discardShadowProposal = useEditorStore((s) => s.discardShadowProposal);

  // A different project starts a fresh conversation
  const [projectId, setProjectId] = useState(draft.id);
  if (projectId !== draft.id) {
    setProjectId(draft.id);
    setTurns([]);
    setApplied(null);
    setMatting({ busy: false, text: "" });
  }
  useEffect(() => () => inFlight.current?.abort(), [draft.id]);
  useEffect(() => {
    if (turns.length) logEnd.current?.scrollIntoView({ block: "nearest" });
  }, [turns, proposal, aiDrawerOpen]);

  // If the timeline was edited by hand since staging, show what Apply would do now
  const target = useMemo(() => {
    if (!proposal) return null;
    return proposal.baseRevision === draft.revision ? proposal.draft : applyEditOps(draft, proposal.ops);
  }, [proposal, draft]);
  const sections = useMemo(() => (target ? diffDrafts(draft, target) : []), [draft, target]);

  if (!aiDrawerOpen) return null;

  const say = (turn: Omit<Turn, "id">) => {
    const id = ++turnId.current;
    setTurns((t) => [...t.slice(-19), { ...turn, id }]);
  };

  const runPrompt = async (briefText: string) => {
    const brief = briefText.trim();
    if (!brief || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    setPrompt("");
    say({ role: "user", text: brief });
    try {
      const start = useEditorStore.getState();
      const staged = start.shadowProposal?.ops ?? [];
      const view = start.shadowProposal?.draft ?? start.draft;
      if (!start.draft.videoSegments.length && !start.draft.materials.videos.length) {
        say({ role: "director", text: "Add at least one clip or photo first, then I can plan the edit." });
        return;
      }
      const scanning = scanSceneCuts(start.draft, controller.signal).catch(() => new Map<string, SceneCuts>());
      count("pilot");
      const reply = await askServer(
        {
          prompt: brief,
          context: buildDirectorContext(view, brief, staged, turns),
          thumbnails: sendThumbnails ? await collectThumbnails(view) : [],
        },
        controller.signal
      );
      const cuts = await scanning;
      const now = useEditorStore.getState();
      // Cancelled, discarded, applied or switched projects while waiting: the answer is stale
      if (controller.signal.aborted || now.draft.id !== start.draft.id || now.shadowProposal !== start.shadowProposal) return;

      // Facts about the footage, not an edit: no undo step and no new revision
      const base: DraftDocument = cuts.size
        ? {
            ...now.draft,
            materials: {
              ...now.draft.materials,
              videos: now.draft.materials.videos.map((m) => (cuts.has(m.id) ? { ...m, sceneCuts: cuts.get(m.id) } : m)),
            },
          }
        : now.draft;
      if (cuts.size) useEditorStore.setState({ draft: base });
      let ops = staged;
      let text: string;
      let note: string;
      let details: string[] = [];
      let source: "llm-api" | "local-compiler" = "local-compiler";

      const checked =
        reply?.mode === "llm-api"
          ? validateOps(reply.ops, { durationUs: timelineEndUs(view), beatsUs: timelineBeats(base).beatsUs })
          : null;
      if (reply && checked?.ops.length) {
        source = "llm-api";
        ops = staged.length && reply.apply !== "replace" ? [...staged, ...checked.ops] : checked.ops;
        text = reply.rationale ?? "Edit plan ready.";
        note = `AI model: ${reply.provider} · ${reply.model}${reply.thumbnailsSent ? ` · ${reply.thumbnailsSent} thumbnails sent` : ""}`;
        details = [...(reply.passed ?? []), ...(reply.repairs ?? []), ...checked.errors];
      } else {
        const local = compileLocalOps(brief, base, staged);
        ops = local.ops;
        const added = local.ops.slice(local.ops.length > staged.length ? staged.length : 0).map((o) => o.summary);
        text = [local.recognized ? added.slice(0, 6).join(" · ") : "", ...local.notes].filter(Boolean).join(". ") || "Plan updated.";
        const why = reply?.fallbackReason
          ? `${FALLBACK_TEXT[reply.fallbackReason]}${reply.detail ? `, ${reply.detail}` : ""}`
          : "the AI service could not be reached";
        note = `Local compiler (${why})`;
      }

      if (ops.length) {
        stageShadowProposal({
          id: `shadow-${turnId.current}-${base.revision}`,
          prompt: brief,
          baseRevision: base.revision,
          source,
          rationale: text,
          ops,
          draft: applyEditOps(base, ops),
        });
        setApplied(null);
      }
      say({ role: "director", text, note, details });
    } catch {
      say({ role: "director", text: "That request could not be turned into an edit. Nothing was changed." });
    } finally {
      // A cancelled run must not clear the busy state of the run that replaced it
      if (inFlight.current === controller) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  };

  const cancel = () => {
    inFlight.current?.abort();
    inFlight.current = null;
    setLoading(false);
  };

  const apply = () => {
    if (!target) return;
    const before = new Map(draft.videoSegments.map((s) => [s.id, JSON.stringify([s.mask, s.sourceRange])]));
    const matteSegmentIds = target.videoSegments
      .filter((s) => needsMatte(target, s) && before.get(s.id) !== JSON.stringify([s.mask, s.sourceRange]))
      .map((s) => s.id);
    if (!commitShadowProposal().ok) return;
    const committed = useEditorStore.getState().draft;
    setApplied({ draftId: committed.id, revision: committed.revision, steps: 1, matteSegmentIds });
    setMatting({ busy: false, text: "" });
    say({ role: "director", text: "Applied to the timeline." });
  };

  const discard = () => {
    cancel();
    discardShadowProposal();
    say({ role: "director", text: "Discarded the staged edit." });
  };

  const canUndo = applied !== null && applied.draftId === draft.id && applied.revision === draft.revision && !proposal;
  const undo = () => {
    if (!applied || !canUndo) return;
    for (let i = 0; i < applied.steps; i++) useEditorStore.getState().undo();
    setApplied(null);
    setMatting({ busy: false, text: "" });
    say({ role: "director", text: "Undone. The timeline is as it was before Apply." });
  };

  const pending = draft.videoSegments.filter((s) => applied?.matteSegmentIds.includes(s.id) && needsMatte(draft, s));
  const materialOf = (s: VideoSegment) => draft.materials.videos.find((v) => v.id === s.materialId);
  const matteable = pending.filter((s) => ["video", "image"].includes(materialOf(s)?.kind ?? ""));

  /** Same flow as the Inspector's "Generate AI Matte", for every clip the edit rotoscoped. */
  const runMatting = async () => {
    if (matting.busy || !matteable.length) return;
    useEditorStore.getState().setIsPlaying(false);
    const made = new Map<string, string>();
    let failure = "";
    for (let i = 0; i < matteable.length; i++) {
      const seg = matteable[i];
      const material = materialOf(seg)!;
      const report = (text: string) => setMatting({ busy: true, text: `Clip ${i + 1}/${matteable.length}: ${text}` });
      report("preparing matting...");
      try {
        const matteId = `ai-matte-${seg.id}-${Date.now()}`;
        if (material.kind === "image") {
          const img = mediaRuntime.getImageElement(material.id);
          if (!img) throw new Error("Image element is not loaded.");
          const canvas = await runClientImageMatte(img, img.naturalWidth || 1280, img.naturalHeight || 720, report);
          mediaRuntime.registerGeneratedMatte(matteId, { startSec: 0, fps: 1, frames: [canvas] });
        } else {
          const result = await runClientVideoMatte(
            material.id,
            seg.sourceRange.startUs / US_PER_SEC,
            seg.sourceRange.durationUs / US_PER_SEC,
            10,
            (id, sec) => mediaRuntime.seekVideoExact(id, sec),
            report
          );
          mediaRuntime.registerGeneratedMatte(matteId, result);
        }
        made.set(seg.id, matteId);
      } catch (err) {
        failure = err instanceof Error ? err.message : "Client AI matting failed.";
        break;
      }
    }
    if (made.size) {
      const store = useEditorStore.getState();
      const untouched = applied !== null && store.draft.revision === applied.revision;
      store.commitDraftMutation((d) => {
        d.videoSegments = d.videoSegments.map((s) =>
          made.has(s.id) && s.mask ? { ...s, mask: { ...s.mask, matteMaterialId: made.get(s.id) } } : s
        );
        return d;
      });
      if (untouched) {
        setApplied((a) => a && { ...a, revision: useEditorStore.getState().draft.revision, steps: a.steps + 1 });
      }
    }
    setMatting({ busy: false, text: failure || `Matte ready for ${made.size} clip(s).` });
  };

  return (
    <section aria-label="AI Pilot" className="flex-1 min-h-0 w-full flex flex-col">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-hairline">
        <div>
          <h2 className="flex items-center gap-2 text-xs font-semibold text-ink">
            <Icon name="spark" className="w-4 h-4 text-violet-400" />
            Your editing assistant
          </h2>
          <p className="text-[11px] text-muted mt-0.5">AI Pilot: built in</p>
        </div>
        {song && (
          <span className="px-2 py-1 rounded bg-field font-mono text-[10px] text-muted whitespace-nowrap">
            {Math.round(song.beatMap.bpm)} BPM
          </span>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3">
        {(turns.length > 0 || loading) && (
          <div className="space-y-1.5" aria-live="polite">
            {turns.map((t) => (
              <div
                key={t.id}
                className={`rounded-lg px-3 py-2 text-xs leading-relaxed ${
                  t.role === "user" ? "bg-overlay border border-overlay-edge/50 text-ink ml-6" : "bg-void text-muted mr-2 border border-hairline"
                }`}
              >
                <p>{t.text}</p>
                {t.note && <p className="mt-1 font-mono text-[10px] opacity-80">{t.note}</p>}
                {t.details && t.details.length > 0 && (
                  <details className="mt-1 font-mono text-[10px]">
                    <summary>{t.details.length} adjustment(s) to the model&apos;s plan</summary>
                    {t.details.map((d, i) => (
                      <p key={i}>{d}</p>
                    ))}
                  </details>
                )}
              </div>
            ))}
            {loading && <p className="px-1 text-xs text-muted animate-pulse">Planning your edit...</p>}
          </div>
        )}

        {proposal && (
          <div className="p-3 rounded-lg bg-field border border-overlay-edge/60 space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="font-sans text-xs font-semibold text-violet-300">Ready to look at</span>
              <span className="text-muted">
                {proposal.ops.length} change{proposal.ops.length === 1 ? "" : "s"}
              </span>
            </div>
            {proposal.baseRevision !== draft.revision && (
              <p className="text-[11px] text-amber-200">
                The timeline changed after staging. The list below is recalculated against it.
              </p>
            )}
            <DiffView sections={sections} />
            <div className="flex gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setPreviewingShadow(!previewing)}
                className="flex-1 py-1.5 rounded border border-hairline bg-elevated text-xs text-ink"
              >
                {previewing ? "Show original" : "Show AI edit"}
              </button>
              <button
                type="button"
                onClick={apply}
                disabled={loading || !sections.length}
                className="flex-1 py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-45"
              >
                Apply
              </button>
              <button
                type="button"
                onClick={discard}
                className="px-2.5 py-1.5 rounded border border-hairline text-xs text-muted hover:text-ink"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {canUndo && (
          <button
            type="button"
            onClick={undo}
            disabled={matting.busy}
            className="w-full py-1.5 rounded border border-hairline bg-elevated text-xs text-ink disabled:opacity-45"
          >
            Undo AI edit
          </button>
        )}

        {(pending.length > 0 || matting.text) && (
          <div className="p-2.5 rounded bg-field border border-amber-400/50 space-y-1.5 text-[11px]">
            {pending.length > 0 && (
              <p className="text-amber-200">
                {pending.length} rotoscoped clip(s) have no matte yet, so the text is not behind the subject until one is made.
              </p>
            )}
            {pending.length > matteable.length && (
              <p className="text-muted">
                {pending.length - matteable.length} of them are synthetic demo scenes, which cannot be matted. Use a video or
                photo clip for this effect.
              </p>
            )}
            {matteable.length > 0 && (
              <button
                type="button"
                onClick={() => void runMatting()}
                disabled={matting.busy}
                className="w-full py-1.5 rounded border border-red-brand/60 bg-surface text-xs text-ink hover:bg-red-cta hover:text-white disabled:opacity-50"
              >
                {matting.busy ? "Generating mattes..." : `Run AI matting for ${matteable.length} clip(s) (in-browser)`}
              </button>
            )}
            {matting.text && <p className="font-mono text-[10px] text-muted">{matting.text}</p>}
          </div>
        )}

        {!turns.length && !proposal && (
          <div className="space-y-1.5">
            <p className="pb-1 text-xs text-muted leading-relaxed">
              Say what you want. You see the edit first and decide if it goes on your timeline.
            </p>
            <p className="text-[11px] font-medium text-muted">Start with</p>
            {STARTER_BRIEFS.map(({ name, brief }) => (
              <button
                key={name}
                type="button"
                disabled={loading}
                title={brief}
                onClick={() => void runPrompt(brief)}
                className="group w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded border border-hairline bg-field text-left text-xs font-medium text-ink hover:bg-elevated"
              >
                {name}
                <Icon name="arrow" className="w-3.5 h-3.5 text-muted group-hover:text-ink" />
              </button>
            ))}
          </div>
        )}
        <div ref={logEnd} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runPrompt(prompt);
        }}
        className="flex flex-wrap gap-2 p-3 border-t border-hairline"
      >
        <label htmlFor="ai-pilot-input" className="sr-only">
          Edit instruction
        </label>
        <textarea
          id="ai-pilot-input"
          rows={2}
          maxLength={1500}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void runPrompt(prompt);
            }
          }}
          placeholder={
            proposal
              ? "Refine: make the drop 2x faster, add a mask wipe at 14.8s..."
              : "Describe your edit..."
          }
          className="flex-1 min-w-0 px-2.5 py-2 rounded bg-field border border-hairline text-xs text-ink placeholder:text-muted resize-none"
        />
        {loading ? (
          <button type="button" onClick={cancel} className="px-3 rounded border border-hairline bg-field text-xs text-ink hover:bg-elevated">
            Cancel
          </button>
        ) : (
          <button
            type="submit"
            disabled={!prompt.trim()}
            className="px-3.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-45 transition-colors"
          >
            {proposal ? "Refine" : "Run"}
          </button>
        )}
        <details className="basis-full text-[11px] text-muted">
          <summary>What the AI gets to see</summary>
          <p className="mt-1.5 leading-snug">
            With an AI key set, your request and timeline timings go to that provider. Clip names are sent only if you type
            them.
          </p>
          <label className="mt-1.5 flex items-center gap-1.5">
            <input type="checkbox" checked={sendThumbnails} onChange={(e) => setSendThumbnails(e.target.checked)} />
            Also show it small pictures of the clips
          </label>
        </details>
      </form>
    </section>
  );
}
