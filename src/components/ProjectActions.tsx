"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import { deleteProject, duplicateProject, renameProject, restoreProject, useProjects, type ProjectInfo } from "./projectStore";

const ITEM = "block w-full px-3 py-2.5 sm:py-2 text-left text-xs text-ink hover:bg-overlay";

/** The "..." button of a project on Home: rename, duplicate, delete */
export function ProjectActions({ project, up = false }: { project: ProjectInfo; up?: boolean }) {
  const [open, setOpen] = useState<"" | "list" | "name">("");
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : box.current?.contains(e.target as Node)) return;
      setOpen("");
      if (e instanceof KeyboardEvent) opener.current?.focus();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const run = (work: Promise<unknown>) => {
    setOpen("");
    opener.current?.focus();
    void work;
  };

  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={opener}
        type="button"
        aria-expanded={open !== ""}
        aria-label={`More for ${project.name}`}
        title="Rename, duplicate, delete"
        onClick={() => setOpen(open ? "" : "list")}
        className={`h-9 w-9 inline-flex items-center justify-center rounded-lg hover:bg-elevated hover:text-ink ${open ? "bg-elevated text-ink" : "text-muted"}`}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div className={`pop absolute right-0 z-20 rounded-lg border border-hairline bg-elevated shadow-2xl ${up ? "bottom-full mb-1" : "top-full mt-1"}`}>
          {open === "list" ? (
            <div role="group" aria-label={project.name} className="w-32 overflow-hidden rounded-lg">
              <button type="button" autoFocus className={ITEM} onClick={() => setOpen("name")}>Rename</button>
              <button type="button" className={ITEM} onClick={() => run(duplicateProject(project.id))}>Duplicate</button>
              <button type="button" className={`${ITEM} text-red-text`} onClick={() => run(deleteProject(project.id))}>Delete</button>
            </div>
          ) : (
            <form
              className="flex w-56 max-w-[70vw] gap-1.5 p-2"
              onSubmit={(e) => {
                e.preventDefault();
                run(renameProject(project.id, String(new FormData(e.currentTarget).get("name"))));
              }}
            >
              <input
                name="name"
                autoFocus
                required
                maxLength={120}
                autoComplete="off"
                defaultValue={project.name}
                aria-label="New name"
                onFocus={(e) => e.target.select()}
                className="min-w-0 flex-1 h-9 sm:h-8 px-2 rounded border border-hairline bg-field text-base sm:text-xs text-ink"
              />
              <button type="submit" className="h-9 sm:h-8 px-2.5 rounded bg-red-cta text-xs font-semibold text-white hover:bg-red-brand">Save</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

/** What just happened to a project, over Home and the editor. A deleted one can be brought back from here */
export function ProjectToast() {
  const said = useProjects((s) => s.said);
  return (
    <div role="status" className="fixed bottom-4 left-1/2 z-[55] -translate-x-1/2">
      {said && (
        <p className="rise flex w-max max-w-[92vw] items-center gap-3 rounded-lg border border-hairline bg-elevated py-2 pl-3.5 pr-2 text-xs text-ink shadow-2xl">
          <span className="min-w-0 break-words py-1">{said.text}</span>
          {said.undo && (
            <button
              type="button"
              onClick={() => void restoreProject(said.undo!, said.reopen)}
              className="h-9 sm:h-7 shrink-0 rounded-md bg-ink px-3 font-semibold text-void hover:bg-white"
            >
              Undo
            </button>
          )}
        </p>
      )}
    </div>
  );
}
