"use client";

import { useEffect, useRef, useState } from "react";
import type { FormatChoice } from "@/engine/aspect";
import { US_PER_SEC } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { useAgentLink } from "./agentLink";
import { ConnectAi } from "./ConnectAi";
import { importMediaFiles, triggerLoadDemoProject } from "./fileImporter";
import { Icon } from "./icons";
import {
  deleteProject,
  enterEditor,
  isBlankDraft,
  openProject,
  openProjectFile,
  prepareFreshProject,
  refreshHome,
  useProjects,
  type ProjectInfo,
} from "./projectStore";
import { TEMPLATES } from "./TemplatesMenu";

const FORMATS: ReadonlyArray<{ id: FormatChoice; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "9:16", label: "9:16" },
  { id: "16:9", label: "16:9" },
  { id: "1:1", label: "1:1" },
];

const INITIAL_GRID_COUNT = 8;

function ago(ms: number): string {
  if (!ms) return "saved";
  const min = Math.round((Date.now() - ms) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

const lengthOf = (us: number) => {
  const sec = Math.max(0, Math.floor(us / US_PER_SEC));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};

function Thumb({ src, name, large = false }: { src?: string; name: string; large?: boolean }) {
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={large ? 320 : 240}
        height={large ? 180 : 135}
        className="w-full h-full object-cover"
      />
    );
  }
  return (
    <span className="w-full h-full flex items-center justify-center bg-field text-muted/45" aria-label={`${name} preview placeholder`}>
      <Icon name="film" className={large ? "w-6 h-6" : "w-5 h-5"} />
    </span>
  );
}

function FormatSwitch({ value, onChange }: { value: FormatChoice; onChange: (v: FormatChoice) => void }) {
  return (
    <div role="group" aria-label="Format" className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-field p-0.5">
      {FORMATS.map((f) => (
        <button
          key={f.id}
          type="button"
          aria-pressed={value === f.id}
          onClick={() => onChange(f.id)}
          className={`h-8 sm:h-7 px-2.5 rounded-md font-mono text-[11px] transition-colors duration-150 ${
            value === f.id
              ? "bg-elevated text-ink font-medium"
              : "text-muted hover:text-ink"
          }`}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}

/** Calm front door shown on first visit, fresh return visits, or when clicking the logo */
export function HomeScreen() {
  const { homeProjects, lockedIds, failedId, notes } = useProjects();
  const openDraft = useEditorStore((s) => s.draft);
  const openHereId = isBlankDraft(openDraft) ? "" : openDraft.id;

  const [format, setFormat] = useState<FormatChoice>("auto");
  const [showAll, setShowAll] = useState(false);
  const [sure, setSure] = useState("");
  const [over, setOver] = useState(false);
  const [busyText, setBusyText] = useState("");
  const [problem, setProblem] = useState("");
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  const lockedSet = new Set(lockedIds);
  const continueProject: ProjectInfo | undefined = homeProjects[0];
  const otherProjects = homeProjects.slice(1);
  const visibleOthers = showAll ? otherProjects : otherProjects.slice(0, INITIAL_GRID_COUNT);
  const hasProjects = Boolean(continueProject);

  // Move focus to Home when it appears, and refresh locks/list when returning to this tab
  useEffect(() => {
    headingRef.current?.focus();
    const sync = () => {
      if (document.visibilityState === "visible") void refreshHome();
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  // A project that is open in another tab can be opened here as soon as that tab is closed, and nothing tells this page
  const waits = lockedIds.length > 0;
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => document.visibilityState === "visible" && void refreshHome(), 2000);
    return () => clearInterval(timer);
  }, [waits]);

  const addFiles = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    const list = [...files];
    setProblem("");
    const json = list.find((f) => /\.json$/i.test(f.name));
    if (json) {
      const ok = await openProjectFile(json);
      if (!ok) {
        const msg = useProjects.getState().notes.at(-1);
        if (msg) setProblem(msg);
      }
      return;
    }
    const ready = await prepareFreshProject();
    if (!ready) return;
    setBusyText("Bringing in your clips...");
    const { importedCount, errors } = await importMediaFiles(list, { autoAddToTimeline: true, format });
    setBusyText("");
    if (errors.length) setProblem(errors.join(" "));
    if (importedCount > 0) enterEditor();
  };

  const openFromFile = async (file: File | undefined) => {
    if (!file) return;
    setProblem("");
    const ok = await openProjectFile(file);
    if (!ok) {
      const msg = useProjects.getState().notes.at(-1);
      if (msg) setProblem(msg);
    }
  };

  const handleOpen = async (id: string) => {
    setProblem("");
    await openProject(id, { fromHome: true });
  };

  const handleTemplate = async (load: () => Promise<unknown>) => {
    setProblem("");
    const ready = await prepareFreshProject();
    if (!ready) return;
    setBusyText("Loading template...");
    try {
      await load();
      enterEditor();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not load this template.");
    } finally {
      setBusyText("");
    }
  };

  const handleDemo = async () => {
    setProblem("");
    const ready = await prepareFreshProject();
    if (!ready) return;
    triggerLoadDemoProject();
    enterEditor();
  };

  const handleDelete = async (id: string) => {
    if (sure !== id) {
      setSure(id);
      return;
    }
    setSure("");
    await deleteProject(id);
  };

  const cardSurface = "rounded-xl border border-hairline bg-surface hover:bg-elevated hover:border-muted/45 transition-colors duration-150";
  const primaryRed = "bg-red-cta hover:bg-red-brand text-white transition-colors duration-150";

  return (
    <div
      aria-label="Home"
      className={`fixed inset-0 z-40 flex flex-col bg-void text-ink ${over ? "ring-2 ring-inset ring-red-brand" : ""}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void addFiles(e.dataTransfer.files);
      }}
    >
      <header className="bg-bar h-12 lg:h-11 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-hairline shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/brand/menocuts-icon.png?v=2"
            alt="menoCuts logo"
            width={26}
            height={26}
            className="w-6 h-6 max-w-none rounded-[6px] shrink-0"
          />
          <span className="font-display text-[15px] font-bold tracking-tight text-ink whitespace-nowrap leading-none">
            meno<span className="text-red-brand">Cuts</span>
          </span>
        </div>
        <ConnectAi />
      </header>

      <main className="flex-1 overflow-y-auto overflow-x-hidden">
        <div className="rise mx-auto w-full max-w-[920px] px-4 sm:px-6 py-5 sm:py-7 space-y-5 sm:space-y-6">
          {/* Heading */}
          <div className="space-y-1">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="font-display text-2xl sm:text-[30px] font-bold tracking-tight text-ink leading-tight outline-none"
            >
              {busyText || "What are we making today?"}
            </h1>
            <p className="text-xs sm:text-[13px] text-muted">
              Drop clips and a song anywhere here. They stay on your device.
            </p>
          </div>

          {(problem || notes.length > 0) && (
            <div role="alert" className="rounded-lg border border-red-brand/50 bg-surface px-3.5 py-2.5 text-xs text-red-text flex items-center justify-between gap-3">
              <span>{problem || notes[0]}</span>
              <button
                type="button"
                onClick={() => {
                  setProblem("");
                  useProjects.setState({ notes: [] });
                }}
                className="shrink-0 text-muted hover:text-ink"
                aria-label="Dismiss message"
              >
                OK
              </button>
            </div>
          )}

          {/* Continue card (only with saved or open projects; strongest element on the page) */}
          {continueProject && (() => {
            const isOpenHere = continueProject.id === openHereId;
            const isLocked = !isOpenHere && lockedSet.has(continueProject.id);
            const isFailed = !isOpenHere && !isLocked && failedId === continueProject.id;
            return (
              <section aria-label="Continue editing" className="space-y-2">
                <h2 className="text-xs font-medium text-muted">Continue</h2>
                <div className="rounded-xl border border-hairline bg-surface p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5">
                  <button
                    type="button"
                    disabled={isLocked}
                    onClick={() => void handleOpen(continueProject.id)}
                    className="group flex items-center gap-3 sm:gap-4 min-w-0 flex-1 text-left disabled:opacity-75"
                  >
                    <span className="w-[116px] sm:w-[208px] aspect-video rounded-lg overflow-hidden border border-hairline bg-field shrink-0 block">
                      <Thumb src={continueProject.thumb} name={continueProject.name} large />
                    </span>

                    <span className="min-w-0 flex-1 space-y-1 block">
                      <span className="text-[15px] sm:text-lg font-semibold text-ink group-hover:text-white line-clamp-2 sm:line-clamp-none sm:block sm:truncate break-words" title={continueProject.name}>
                        {continueProject.name}
                      </span>
                      <span className="block text-xs text-muted">
                        {continueProject.clips} clip{continueProject.clips === 1 ? "" : "s"} · {lengthOf(continueProject.durationUs)} ·{" "}
                        {isOpenHere ? "Open now" : ago(continueProject.savedAt)}
                      </span>
                      {isLocked && <span className="block text-xs text-muted">Open in another tab</span>}
                      {isFailed && (
                        <span className="block text-xs text-red-text">
                          &quot;{continueProject.name}&quot; did not open last time. Open it to try again.
                        </span>
                      )}
                    </span>
                  </button>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    {isLocked ? (
                      <button
                        type="button"
                        disabled
                        className="flex-1 sm:flex-none h-11 sm:h-9 px-4 rounded-lg border border-hairline bg-field text-xs font-medium text-muted whitespace-nowrap"
                      >
                        Open in another tab
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleOpen(continueProject.id)}
                        className={`${primaryRed} flex-1 sm:flex-none h-11 sm:h-9 px-5 rounded-lg text-xs sm:text-[13px] font-semibold whitespace-nowrap`}
                      >
                        Continue
                      </button>
                    )}
                    {!isLocked && (
                      <button
                        type="button"
                        aria-label={`Delete project ${continueProject.name}`}
                        onBlur={() => setSure("")}
                        onClick={() => void handleDelete(continueProject.id)}
                        className={`h-11 sm:h-9 px-3 rounded-lg text-[11px] whitespace-nowrap transition-colors duration-150 ${
                          sure === continueProject.id
                            ? "bg-red-cta text-white font-semibold"
                            : "text-muted hover:text-red-text hover:bg-elevated"
                        }`}
                      >
                        {sure === continueProject.id ? "Delete for good?" : "Delete"}
                      </button>
                    )}
                  </div>
                </div>
              </section>
            );
          })()}

          {/* Three ways to begin + Format switch beside Add your clips */}
          {!hasProjects ? (
            <section aria-label="Start something new" className="space-y-3">
              {/* Primary Add your clips card with Format switch cleanly beside it */}
              <div className="rounded-xl border border-hairline bg-surface p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <label className="group flex items-center gap-3.5 min-w-0 cursor-pointer">
                  <span className={`w-10 h-10 shrink-0 rounded-lg inline-flex items-center justify-center ${primaryRed}`}>
                    <Icon name="plus" className="w-5 h-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm sm:text-[15px] font-semibold leading-tight text-ink group-hover:text-white">
                      Add your clips
                    </span>
                    <span className="block mt-0.5 text-xs text-muted">
                      Pick videos, photos and a song from your device
                    </span>
                  </span>
                  <input
                    type="file"
                    multiple
                    accept="video/*,image/*,audio/*"
                    className="sr-only"
                    onChange={(e) => {
                      void addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>

                <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                  <span className="text-[11px] text-muted">Format</span>
                  <FormatSwitch value={format} onChange={setFormat} />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => useAgentLink.setState({ panelOpen: true })}
                  className={`${cardSurface} p-4 text-left flex items-start gap-3`}
                >
                  <span className="w-9 h-9 shrink-0 rounded-lg inline-flex items-center justify-center bg-elevated text-ink">
                    <Icon name="link" className="w-[18px] h-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold leading-tight text-ink">Edit with your own AI</span>
                    <span className="block mt-1 text-[11px] leading-snug text-muted">
                      Claude, ChatGPT and others work here while you watch
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleDemo()}
                  className={`${cardSurface} p-4 text-left flex items-start gap-3`}
                >
                  <span className="w-9 h-9 shrink-0 rounded-lg inline-flex items-center justify-center bg-elevated text-ink">
                    <Icon name="play" className="w-[18px] h-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold leading-tight text-ink">Try the demo</span>
                    <span className="block mt-1 text-[11px] leading-snug text-muted">
                      A short finished edit to click around in
                    </span>
                  </span>
                </button>
              </div>
            </section>
          ) : (
            <section aria-label="Start something new" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-medium text-muted">Start fresh</h2>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-muted">Format</span>
                  <FormatSwitch value={format} onChange={setFormat} />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className={`${cardSurface} p-3.5 flex items-start gap-3 cursor-pointer`}>
                  <span className="w-9 h-9 shrink-0 rounded-lg inline-flex items-center justify-center bg-elevated text-ink">
                    <Icon name="plus" className="w-[18px] h-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold leading-tight text-ink">Add your clips</span>
                    <span className="block mt-1 text-[11px] leading-snug text-muted">
                      Pick videos, photos and a song
                    </span>
                  </span>
                  <input
                    type="file"
                    multiple
                    accept="video/*,image/*,audio/*"
                    className="sr-only"
                    onChange={(e) => {
                      void addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>

                <button
                  type="button"
                  onClick={() => useAgentLink.setState({ panelOpen: true })}
                  className={`${cardSurface} p-3.5 text-left flex items-start gap-3`}
                >
                  <span className="w-9 h-9 shrink-0 rounded-lg inline-flex items-center justify-center bg-elevated text-ink">
                    <Icon name="link" className="w-[18px] h-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold leading-tight text-ink">Edit with your own AI</span>
                    <span className="block mt-1 text-[11px] leading-snug text-muted">
                      Claude, ChatGPT and others work here while you watch
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleDemo()}
                  className={`${cardSurface} p-3.5 text-left flex items-start gap-3`}
                >
                  <span className="w-9 h-9 shrink-0 rounded-lg inline-flex items-center justify-center bg-elevated text-ink">
                    <Icon name="play" className="w-[18px] h-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold leading-tight text-ink">Try the demo</span>
                    <span className="block mt-1 text-[11px] leading-snug text-muted">
                      A short finished edit to click around in
                    </span>
                  </span>
                </button>
              </div>
            </section>
          )}

          {/* Your projects grid (only when there are others besides Continue) */}
          {otherProjects.length > 0 && (
            <section aria-label="Your projects" className="space-y-2.5">
              <div className="flex items-center gap-2">
                <h2 className="text-xs font-medium text-muted">Your projects</h2>
                <span className="font-mono text-[11px] text-muted/80">{otherProjects.length}</span>
              </div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {visibleOthers.map((p) => {
                  const isLocked = lockedSet.has(p.id);
                  const isFailed = !isLocked && failedId === p.id;
                  const confirming = sure === p.id;
                  return (
                    <li
                      key={p.id}
                      className="group rounded-xl border border-hairline bg-surface hover:border-muted/45 overflow-hidden flex flex-col min-w-0 transition-colors duration-150"
                    >
                      <button
                        type="button"
                        disabled={isLocked}
                        onClick={() => void handleOpen(p.id)}
                        className="text-left min-w-0 hover:bg-elevated/50 transition-colors duration-150 disabled:opacity-75"
                      >
                        <div className="aspect-video w-full bg-field border-b border-hairline overflow-hidden">
                          <Thumb src={p.thumb} name={p.name} />
                        </div>
                        <div className="px-2.5 pt-2.5 pb-1 space-y-0.5 min-w-0">
                          <span className="block text-xs font-medium text-ink truncate" title={p.name}>
                            {p.name}
                          </span>
                          <span className="block text-[11px] text-muted truncate">
                            {lengthOf(p.durationUs)} · {ago(p.savedAt)}
                          </span>
                          {isLocked && <span className="block text-[11px] text-muted">Open in another tab</span>}
                          {isFailed && <span className="block text-[11px] text-red-text">Did not open last time</span>}
                        </div>
                      </button>
                      <div className="px-2.5 pb-2 pt-0.5 flex items-center justify-between gap-2">
                        <span className="text-[10px] text-muted/75 truncate">
                          {p.clips} clip{p.clips === 1 ? "" : "s"}
                        </span>
                        {!isLocked && (
                          <button
                            type="button"
                            aria-label={`Delete project ${p.name}`}
                            onBlur={() => setSure("")}
                            onClick={() => void handleDelete(p.id)}
                            className={`px-1.5 py-0.5 rounded text-[10px] transition-opacity duration-150 ${
                              confirming
                                ? "bg-red-cta text-white font-semibold opacity-100"
                                : "text-muted hover:text-red-text sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 focus-visible:opacity-100"
                            }`}
                          >
                            {confirming ? "Delete for good?" : "Delete"}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {!showAll && otherProjects.length > INITIAL_GRID_COUNT && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowAll(true)}
                    className="px-3.5 py-1.5 rounded-lg border border-hairline bg-surface hover:bg-elevated text-xs text-ink transition-colors duration-150"
                  >
                    Show all ({otherProjects.length})
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Templates (same ones as TemplatesMenu, also visible on phones; non-red dots so red stays on main CTA) */}
          <section aria-label="Templates" className="space-y-2.5">
            <h2 className="text-xs font-medium text-muted">Templates</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {TEMPLATES.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => void handleTemplate(t.load)}
                  className={`${cardSurface} px-3.5 py-3 text-left flex items-center gap-3 min-w-0`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-7 rounded-full shrink-0 ${t.dot === "bg-red-brand" ? "bg-muted/60" : t.dot}`}
                  />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-ink truncate">{t.name}</span>
                    <span className="block text-[11px] text-muted truncate">{t.about}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          {/* Quiet footer links */}
          <footer className="pt-3 border-t border-hairline flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11px] text-muted">
            <label className="text-muted hover:text-ink underline underline-offset-2 cursor-pointer">
              Open project file
              <input
                type="file"
                accept=".json,application/json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void openFromFile(file);
                }}
              />
            </label>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>Free, no account</span>
              <span aria-hidden="true">·</span>
              <a className="underline underline-offset-2 hover:text-ink" href="https://www.menopixels.studio/privacy" target="_blank" rel="noopener">
                Privacy
              </a>
              <span aria-hidden="true">·</span>
              <a className="underline underline-offset-2 hover:text-ink" href="https://www.menopixels.studio/terms" target="_blank" rel="noopener">
                Terms
              </a>
            </p>
          </footer>
        </div>
      </main>
    </div>
  );
}
