"use client";

import { create } from "zustand";
import { CUT_MODES, DEFAULT_SYNC, HIT_KINDS, PACES, type HitKind, type SyncOptions, type SyncPlan } from "@/engine/musicSync";
import { US_PER_SEC, type DraftDocument } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass, chipClass, SliderRow } from "./inspector/controls";
import { prepareSync } from "./musicActions";

const CUT_LABELS: Record<SyncOptions["cuts"], string> = { new: "New cuts", move: "Move my cuts", keep: "Keep my cuts" };
const HIT_LABELS: Record<HitKind, string> = { punch: "Punch", shake: "Shake", flash: "Flash", split: "Colour split", glitch: "Glitch" };
const PACE_LABELS: Record<SyncOptions["pace"], string> = { calm: "Calm", normal: "Normal", fast: "Fast" };
const SETTLE_MS = 250;

// Outside the component, so a plan goes on while another tab is open
interface SyncState {
  options: SyncOptions;
  plan: SyncPlan | null;
  /** The staged proposal that shows the plan */
  proposalId: string | null;
  busy: boolean;
  /** Share of the footage that was looked through, 0..1 */
  progress: number;
  error: string | null;
}
const useSync = create<SyncState>(() => ({ options: DEFAULT_SYNC, plan: null, proposalId: null, busy: false, progress: 0, error: null }));

let running: AbortController | null = null;
let settling: ReturnType<typeof setTimeout> | undefined;

function isShown(): boolean {
  const { shadowProposal } = useEditorStore.getState();
  return shadowProposal !== null && shadowProposal.id === useSync.getState().proposalId;
}

function stopPlanning() {
  clearTimeout(settling);
  running?.abort();
  running = null;
  useSync.setState({ busy: false });
}

async function makePlan() {
  stopPlanning();
  const mine = new AbortController();
  running = mine;
  useSync.setState({ busy: true, progress: 0, error: null });
  const start = useEditorStore.getState();
  // A plan that was used, thrown away or replaced in the meantime must not come back
  const outdated = () => {
    const now = useEditorStore.getState();
    return mine.signal.aborted || now.draft.id !== start.draft.id || now.shadowProposal?.id !== start.shadowProposal?.id;
  };
  try {
    const plan = await prepareSync(useSync.getState().options, mine.signal, (progress) => {
      if (running === mine) useSync.setState({ progress });
    });
    if (outdated()) return;
    const id = `sync-${Date.now()}`;
    useSync.setState({ plan, proposalId: id });
    const store = useEditorStore.getState();
    store.stageShadowProposal({
      id, prompt: "Sync to music", baseRevision: store.draft.revision, source: "local-compiler", rationale: plan.summary, ops: [], draft: plan.draft,
    });
    store.setStatusNotice("The plan is ready. The player and the timeline show it.");
  } catch (err) {
    if (outdated()) return;
    // The plan on screen no longer fits the options
    if (isShown()) useEditorStore.getState().discardShadowProposal();
    useSync.setState({ error: err instanceof Error ? err.message : "The plan could not be made." });
  } finally {
    if (running === mine) stopPlanning();
  }
}

/** Makes the plan again once the changes stop */
function planAgain() {
  clearTimeout(settling);
  settling = setTimeout(() => {
    if (running || isShown()) void makePlan();
  }, SETTLE_MS);
}

function setOptions(patch: Partial<SyncOptions>) {
  useSync.setState((s) => ({ options: { ...s.options, ...patch } }));
  if (running || isShown()) planAgain();
}

// A plan belongs to one state of the project, so an edit or a corrected beat needs a new one
useEditorStore.subscribe((now, before) => {
  if (now.draft !== before.draft && !running && isShown() && now.shadowProposal?.baseRevision !== now.draft.revision) planAgain();
});

export function acceptPlan() {
  stopPlanning();
  const store = useEditorStore.getState();
  if (store.commitShadowProposal().ok) store.setStatusNotice("Synced to the music. Undo takes it back.");
}

export function dropPlan() {
  stopPlanning();
  const store = useEditorStore.getState();
  store.discardShadowProposal();
  store.setStatusNotice("Threw the plan away.");
}

function whyNot(draft: DraftDocument, cuts: SyncOptions["cuts"]): string | null {
  if (!draft.materials.audios.some((a) => a.id === draft.activeAudioId)) return "Add a song first. The cuts and moves follow its beats and drums.";
  if (draft.videoSegments.some((s) => s.trackIndex === 0)) return null;
  if (!draft.materials.videos.length) return "Add footage first.";
  if (cuts !== "new") return "There are no clips on the main track yet. Choose new cuts.";
  return null;
}

function Choice<T extends string>({ label, options, labels, value, onChange }: {
  label: string; options: readonly T[]; labels: Record<T, string>; value: T; onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="space-y-1">
      <p className="text-xs text-muted">{label}</p>
      <div className="grid grid-cols-3 gap-1.5">
        {options.map((o) => (
          <button key={o} type="button" aria-pressed={value === o} className={chipClass(value === o)} onClick={() => value !== o && onChange(o)}>
            {labels[o]}
          </button>
        ))}
      </div>
    </div>
  );
}

export function MusicSyncPanel() {
  const { options, plan, proposalId, busy, progress, error } = useSync();
  const reason = useEditorStore((s) => whyNot(s.draft, options.cuts));
  const shown = useEditorStore((s) => s.shadowProposal !== null && s.shadowProposal.id === proposalId);
  const fits = useEditorStore((s) => s.shadowProposal?.baseRevision === s.draft.revision);
  const setCurrentTimeUs = useEditorStore((s) => s.setCurrentTimeUs);

  return (
    <section aria-label="Sync to music" className="p-2.5 rounded bg-field border border-hairline space-y-2.5">
      <h3 className="text-xs font-semibold text-ink">Sync to music</h3>
      <Choice label="Cuts" options={CUT_MODES} labels={CUT_LABELS} value={options.cuts} onChange={(cuts) => setOptions({ cuts })} />
      <label className="flex items-center justify-between gap-2 text-xs text-muted">
        Speed ramps onto the beat
        <input type="checkbox" checked={options.ramps} onChange={(e) => setOptions({ ramps: e.target.checked })} />
      </label>
      <div role="group" aria-label="Hit moves" className="space-y-1">
        <p className="text-xs text-muted">Hit moves</p>
        <div className="grid grid-cols-3 gap-1.5">
          {HIT_KINDS.map((kind) => {
            const on = options.hits.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={on}
                className={chipClass(on)}
                // In the order of the list, so the same choice always gives the same plan
                onClick={() => setOptions({ hits: HIT_KINDS.filter((k) => (k === kind ? !on : options.hits.includes(k))) })}
              >
                {HIT_LABELS[kind]}
              </button>
            );
          })}
        </div>
      </div>
      <Choice label="Pace" options={PACES} labels={PACE_LABELS} value={options.pace} onChange={(pace) => setOptions({ pace })} />
      <SliderRow id="sync-strength" label="Strength" value={options.strength} min={0} max={1} display={`${Math.round(options.strength * 100)}%`} onChange={(strength) => setOptions({ strength })} />
      <div className="flex items-center justify-between gap-1.5 text-xs">
        <span className="text-muted">Version {options.seed}</span>
        <div className="flex gap-1.5">
          <button type="button" className={buttonClass} aria-label="Previous version" disabled={options.seed <= 1} onClick={() => setOptions({ seed: options.seed - 1 })}>
            Back
          </button>
          <button type="button" className={buttonClass} onClick={() => setOptions({ seed: options.seed + 1 })}>
            Try another
          </button>
        </div>
      </div>

      {!shown && !busy && (
        <button
          type="button"
          disabled={reason !== null}
          onClick={() => void makePlan()}
          className="w-full py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-40"
        >
          Show me the plan
        </button>
      )}
      {!shown && reason && <p className="text-[10px] text-muted leading-snug">{reason}</p>}
      {busy && (
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span role="status" className="text-muted">
            {progress > 0 && progress < 1 ? `Looking through the footage: ${Math.round(progress * 100)}%` : "Making the plan..."}
          </span>
          <button type="button" className={buttonClass} aria-label="Cancel the plan" onClick={stopPlanning}>
            Cancel
          </button>
        </div>
      )}
      {error && !busy && <p role="alert" className="text-[11px] text-red-text leading-snug">{error}</p>}

      {shown && plan && (
        <div role="group" aria-label="The plan" className="pt-2 border-t border-hairline space-y-2">
          {plan.summary && <p className="text-[11px] text-ink leading-snug">{plan.summary}</p>}
          <ol className="max-h-52 overflow-y-auto space-y-0.5">
            {plan.steps.map((step, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => setCurrentTimeUs(step.atUs)}
                  className="w-full flex items-baseline gap-2 px-1.5 py-1 rounded text-left text-[11px] text-muted hover:text-ink hover:bg-elevated"
                >
                  <span className="shrink-0 font-mono text-[10px]">{(step.atUs / US_PER_SEC).toFixed(2)}s</span>
                  <span className={step.what === "drop" ? "text-red-text" : ""}>{step.text}</span>
                </button>
              </li>
            ))}
          </ol>
          {plan.notes.map((note) => (
            <p key={note} className="text-[10px] text-amber-200 leading-snug">{note}</p>
          ))}
          <div className="grid grid-cols-2 gap-1.5">
            <button type="button" disabled={busy || !fits} onClick={acceptPlan} className="py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-40">
              Use it
            </button>
            <button type="button" onClick={dropPlan} className={buttonClass}>
              Throw away
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
