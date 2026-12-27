"use client";

import { useEffect, useRef, useState } from "react";
import { US_PER_SEC } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { Icon } from "./icons";
import {
  addMissingFiles, continueInCopy, deleteProject, downloadProjectFile, listProjects, listVersions, newProject, openProject, openProjectFile, openVersion,
  useProjects, type ProjectInfo,
} from "./projectStore";

const DOT = { new: "bg-muted/50", saving: "bg-amber-400 animate-pulse", saved: "bg-emerald-400", problem: "bg-red-brand" };
const LABEL = { new: "Nothing to save", saving: "Saving", saved: "Saved", problem: "Not saved" };
const BUTTON = "px-2 py-1.5 rounded border border-hairline bg-field text-[11px] text-ink hover:border-muted/70";

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

const length = (us: number) => `${Math.floor(us / US_PER_SEC / 60)}:${String(Math.floor(us / US_PER_SEC) % 60).padStart(2, "0")}`;

/** Project name, save state and everything about projects, in the top bar */
export function ProjectMenu() {
  const name = useEditorStore((s) => s.draft.name);
  const openId = useEditorStore((s) => s.draft.id);
  const setProjectName = useEditorStore((s) => s.setProjectName);
  const { status, message } = useProjects();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [versions, setVersions] = useState<Array<{ savedAt: number; clips: number }>>([]);
  const [space, setSpace] = useState("");
  const [sure, setSure] = useState("");
  const box = useRef<HTMLDivElement>(null);

  // The lists are read again whenever something was saved while the menu is open
  useEffect(() => {
    if (!open || status === "saving") return;
    let here = true;
    void Promise.all([listProjects(), listVersions(), navigator.storage?.estimate?.()])
      .then(([p, v, used]) => {
        if (!here) return;
        setProjects(p);
        setVersions(v);
        const gb = (n = 0) => (n / 1e9 < 0.1 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toFixed(1)} GB`);
        setSpace(used?.quota ? `${gb(used.usage)} of ${gb(used.quota)} used` : "");
      })
      .catch(() => here && setProjects([]));
    return () => {
      here = false;
    };
  }, [open, status, openId, sure]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : box.current?.contains(e.target as Node)) return;
      // A field that vanishes with the menu does not tell what was typed into it. Escape means: leave it as it was
      const field = document.activeElement;
      if (e instanceof MouseEvent && field instanceof HTMLElement && box.current?.contains(field)) field.blur();
      setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const leave = (work: Promise<unknown>) => {
    setOpen(false);
    void work;
  };

  return (
    <div ref={box} className="relative min-w-0">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={message || "Projects"}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 h-8 lg:h-7 max-w-full sm:max-w-sm px-3 rounded-full border border-hairline bg-field/70 hover:bg-elevated text-xs"
      >
        <span className="text-ink font-medium truncate">{name}</span>
        {status !== "new" && (
          <span className="flex items-center gap-1 shrink-0 text-[10px] text-muted">
            <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${DOT[status]}`} />
            {LABEL[status]}
          </span>
        )}
        <Icon name="chevron" className="w-3.5 h-3.5 text-muted" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Projects"
          className="fixed sm:absolute left-2 right-2 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 top-12 sm:top-10 z-50 sm:w-[340px] rounded-xl border border-hairline bg-surface shadow-2xl p-3 space-y-3"
        >
          <label className="block space-y-1">
            <span className="text-[10px] text-muted">Project name</span>
            <input
              key={openId}
              defaultValue={name}
              maxLength={120}
              onBlur={(e) => e.target.value.trim() !== name && setProjectName(e.target.value)}
              onKeyDown={(e) => (e.key === "Enter" || (e.key === "s" && (e.ctrlKey || e.metaKey))) && e.currentTarget.blur()}
              className="w-full px-2 py-1.5 rounded border border-hairline bg-field text-xs text-ink"
            />
          </label>
          {message && <p className={`text-[11px] ${status === "problem" ? "text-red-text" : "text-muted"}`}>{message}</p>}

          <div className="grid grid-cols-2 gap-1.5">
            <button type="button" className={BUTTON} onClick={() => leave(newProject())}>New</button>
            <button type="button" className={BUTTON} title="Copies this project and goes on in the copy" onClick={() => leave(continueInCopy())}>Duplicate</button>
            <label className={`${BUTTON} text-center cursor-pointer`}>
              Open file
              <input
                type="file"
                accept=".json,application/json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) leave(openProjectFile(file));
                }}
              />
            </label>
            <button type="button" className={BUTTON} onClick={() => leave(downloadProjectFile())}>Save file</button>
          </div>
          <p className="text-[10px] text-muted">
            A project file holds the whole edit for another computer or an AI agent, with what you recorded here. Your media files stay outside.
          </p>

          <div className="space-y-1.5">
            <div className="flex justify-between text-[10px] text-muted">
              <span>In this browser</span>
              <span>{space}</span>
            </div>
            {projects.length === 0 && <p className="text-[11px] text-muted">Projects show up here as soon as you add something.</p>}
            <ul className="max-h-56 overflow-y-auto space-y-1">
              {projects.map((p) => (
                <li key={p.id} className={`flex items-center gap-2 rounded border p-1 ${p.id === openId ? "border-red-brand/70" : "border-hairline"}`}>
                  <button
                    type="button"
                    disabled={p.id === openId}
                    onClick={() => leave(openProject(p.id))}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left"
                  >
                    {p.thumb ? (
                      <img src={p.thumb} alt="" width={56} height={32} className="w-14 h-8 object-cover rounded-sm bg-elevated shrink-0" />
                    ) : (
                      <span className="w-14 h-8 rounded-sm bg-elevated shrink-0" />
                    )}
                    <span className="min-w-0">
                      <span className="block text-[11px] text-ink truncate">{p.name}</span>
                      <span className="block text-[10px] text-muted truncate">
                        {p.clips} clip{p.clips === 1 ? "" : "s"}, {length(p.durationUs)}, {p.id === openId ? "open now" : ago(p.savedAt)}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete project ${p.name}`}
                    onBlur={() => setSure("")}
                    onClick={() => {
                      if (sure !== p.id) return setSure(p.id);
                      void deleteProject(p.id).then(() => setSure(""));
                    }}
                    className={`shrink-0 px-1.5 py-1 rounded text-[10px] ${sure === p.id ? "bg-red-cta text-white" : "text-muted hover:text-red-text"}`}
                  >
                    {sure === p.id ? "Delete it?" : "Delete"}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {versions.length > 0 && (
            <details>
              <summary className="text-[11px] text-muted">Earlier versions of this project ({versions.length})</summary>
              <ul className="mt-1.5 max-h-32 overflow-y-auto space-y-1">
                {versions.map((v) => (
                  <li key={v.savedAt}>
                    <button type="button" className={`${BUTTON} w-full text-left`} onClick={() => leave(openVersion(v.savedAt))}>
                      {new Date(v.savedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}, {v.clips} clip{v.clips === 1 ? "" : "s"}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** Full-screen spinner shown while opening or switching a project; mounted outside inert workspace */
export function ProjectBusy() {
  const busy = useProjects((s) => s.busy);
  if (!busy) return null;
  return (
    <div role="status" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 text-sm text-ink">
      <span className="flex items-center gap-3 px-4 py-3 rounded border border-hairline bg-surface">
        <span aria-hidden="true" className="w-4 h-4 rounded-full border-2 border-muted/40 border-t-red-brand animate-spin" />
        {busy}
      </span>
    </div>
  );
}

/** Under the top bar: media that was not found, and what else to know about the opened project */
export function ProjectBar() {
  const { missing, notes } = useProjects();
  // Two clips can need the same file, and two files can have the same name
  const names = [...new Map(missing.map((m) => [m.print || m.file, m.file])).values()];
  if (!names.length && !notes.length) return null;
  return (
    <section aria-label="About this project" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2 bg-elevated border-b border-hairline text-[11px] text-ink">
      <div className="min-w-0 flex-1 space-y-0.5">
        {names.length > 0 && (
          <p>
            <strong className="text-red-text">{names.length === 1 ? "A media file is missing:" : `${names.length} media files are missing:`}</strong>{" "}
            {names.join(", ")}
          </p>
        )}
        {notes.map((n) => <p key={n} className="text-muted">{n}</p>)}
      </div>
      {names.length > 0 && (
        <label className="px-2.5 py-1 rounded bg-red-cta text-white font-semibold cursor-pointer">
          Choose files
          <input
            type="file"
            multiple
            accept="video/*,image/*,audio/*"
            className="sr-only"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) void addMissingFiles(files);
            }}
          />
        </label>
      )}
      {notes.length > 0 && (
        <button type="button" className="px-2 py-1 rounded border border-hairline text-muted hover:text-ink" onClick={() => useProjects.setState({ notes: [] })}>
          OK
        </button>
      )}
    </section>
  );
}
