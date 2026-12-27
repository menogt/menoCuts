"use client";

/**
 * Keeps projects in this browser. The edit is saved a moment after every change, each media file
 * is copied once, and the last project opens again after a reload. Nothing is uploaded.
 */

import { create } from "zustand";
import { addedFonts, restoreFonts } from "@/engine/fonts";
import {
  fromBase64, isMadeHere, matchMedia, MAX_INSIDE, mediaKindOf, mediaPrint, packLut, portableDraft, projectFileName, readProjectFile,
  repairDraft, tableIds, toBase64, toProjectFile, unpackLut, usedFonts, usedLuts, usedMedia, type ProjectFile, type ProjectLut, type ProjectMedia,
} from "@/engine/projectFile";
import { createEmptyDraft, type DraftDocument, type LutPreset } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { loadMediaFile } from "./fileImporter";
import { mediaRuntime } from "./mediaRuntime";
import { playbackClock } from "./playbackClock";

export interface ProjectInfo {
  id: string;
  name: string;
  savedAt: number;
  openedAt: number;
  clips: number;
  durationUs: number;
  thumb?: string;
}

export type AppScreen = "booting" | "home" | "editor";

interface ProjectsState {
  /** new = nothing to keep yet; problem = the edit is not (completely) saved, see message */
  status: "new" | "saving" | "saved" | "problem";
  message: string;
  /** Set while a project is being opened */
  busy: string | null;
  /** Media of the open project that was not found */
  missing: ProjectMedia[];
  /** What else a person should know about the project they opened */
  notes: string[];
  /** booting = checking storage before showing Home or reloading; home = Home overlay; editor = workspace */
  screen: AppScreen;
  /** Projects prepared for Home, sorted by most recently opened */
  homeProjects: ProjectInfo[];
  /** Project ids open in another browser tab */
  lockedIds: string[];
  /** Project id whose previous open crashed before drawing */
  failedId: string;
  /** Deleted in the last days and still here, newest first */
  bin: ProjectInfo[];
  /** A short message over Home and the editor. `undo` is the deleted project it can bring back, `reopen` puts it on screen again */
  said: { text: string; undo?: string; reopen?: boolean } | null;
  /** A video is being exported, and is lost when the edit goes off the screen */
  exporting: boolean;
}

export const useProjects = create<ProjectsState>(() => ({
  status: "new",
  message: "",
  busy: null,
  missing: [],
  notes: [],
  screen: "booting",
  homeProjects: [],
  lockedIds: [],
  failedId: "",
  bin: [],
  said: null,
  exporting: false,
}));
const show = (next: Partial<ProjectsState>) => useProjects.setState(next);
const notice = (text: string) => useEditorStore.getState().setStatusNotice(text);
let saidTimer = 0;
/** Unlike `notice` this also shows on Home */
export function say(text: string, more: { undo?: string; reopen?: boolean } = {}): void {
  show({ said: { text, ...more } });
  window.clearTimeout(saidTimer);
  saidTimer = window.setTimeout(() => show({ said: null }), more.undo ? 10_000 : 5_000);
}
/** Stays on screen until a person has read it */
const note = (text: string) => show({ notes: [...useProjects.getState().notes.filter((n) => n !== text), text] });

// ---- the browser's database ----

interface StoredProject {
  id: string;
  name: string;
  savedAt: number;
  openedAt: number;
  playheadUs: number;
  draft: DraftDocument;
  /** `print` is the key of the file in "files" */
  media: ProjectMedia[];
  /** Keys in "luts" */
  luts: string[];
  /** Set when a person deleted it. It can be brought back for a few days */
  deletedAt?: number;
}
interface StoredVersion {
  project: string;
  savedAt: number;
  record: StoredProject;
}
interface StoredMatte {
  startSec: number;
  fps: number;
  breaks?: boolean[];
  frames: Blob[];
}
type Shelf = "projects" | "versions" | "files" | "mattes" | "luts";

const DB = "menocuts-projects";
/** An earlier state is kept every few minutes, so a wrong "Clear" can be taken back after a reload too */
const VERSION_GAP_MS = 5 * 60_000;
const VERSIONS_KEPT = 12;
/** So long a deleted project can be brought back, unless its room is needed */
const BIN_MS = 7 * 24 * 60 * 60_000;
const SAVE_AFTER_MS = 600;
const SAVE_AT_LEAST_MS = 4000;

/** Kept open, because a page that is closing has no time to open it */
let db: IDBDatabase | null = null;
let connecting: Promise<IDBDatabase> | null = null;

async function database(): Promise<IDBDatabase> {
  if (db) return db;
  connecting ??= connect().finally(() => (connecting = null));
  return connecting;
}

function connect(): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("projects", { keyPath: "id" });
      open.result.createObjectStore("versions", { keyPath: ["project", "savedAt"] });
      for (const shelf of ["files", "mattes", "luts"]) open.result.createObjectStore(shelf);
    };
    open.onerror = () => fail(open.error);
    window.setTimeout(() => fail(new Error("The browser's database does not answer.")), 10_000);
    open.onsuccess = () => {
      const opened = open.result;
      const gone = () => {
        opened.close();
        db = null;
      };
      // A newer version of the app in another tab may need to change the database
      opened.onversionchange = gone;
      opened.onclose = gone;
      db = opened;
      ok(opened);
    };
  });
}

async function within<T>(shelves: Shelf[], mode: IDBTransactionMode, work: (shelf: (name: Shelf) => IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const tx = (await database()).transaction(shelves, mode);
  return new Promise((ok, fail) => {
    const request = work((name) => tx.objectStore(name));
    tx.oncomplete = () => ok(request?.result as T);
    tx.onabort = () => fail(tx.error ?? new DOMException("The browser stopped saving.", "AbortError"));
  });
}
const read = <T>(shelf: Shelf, key: IDBValidKey) => within<T | undefined>([shelf], "readonly", (s) => s(shelf).get(key));
const all = <T>(shelf: Shelf) => within<T[]>([shelf], "readonly", (s) => s(shelf).getAll());
const versionsOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

const isFull = (err: unknown) => err instanceof DOMException && err.name === "QuotaExceededError";

/** Small notes from one start to the next. Some browsers refuse them, and then there are none */
type Notes = "localStorage" | "sessionStorage";
function remember(where: Notes, key: string, value: string): void {
  try {
    window[where].setItem(key, value);
  } catch {}
}
function recall(where: Notes, key: string): string {
  try {
    return window[where].getItem(key) ?? "";
  } catch {
    return "";
  }
}

// ---- one tab per project ----

const LOCK = "menocuts-project:";
/** The project of this tab, so that a reload opens it again and not one from another tab */
const OPEN = "menocuts-open";
let heldId = "";
let release: (() => void) | null = null;

/** Null when another tab has the project open. A page that is just closing gets a moment to let go */
async function lock(id: string): Promise<(() => void) | null> {
  // Only secure pages have locks; without them the last tab to save wins
  if (!navigator.locks) return () => {};
  return new Promise((ok) => {
    navigator.locks
      .request(LOCK + id, { signal: AbortSignal.timeout(1500) }, () => new Promise<void>((free) => ok(free)))
      .catch(() => ok(null));
  });
}

function take(id: string, free: (() => void) | null): void {
  release?.();
  release = free;
  heldId = id;
  // From now on another tab may clear away what only the project before needed
  kept.clear();
  remember("sessionStorage", OPEN, id);
}

async function hold(id: string): Promise<boolean> {
  if (heldId === id) return true;
  const free = await lock(id);
  if (free) take(id, free);
  return free !== null;
}
const letGo = () => take("", null);

// ---- saving ----

/** Name, size and fingerprint of the media of the open project, by media id */
const described = new Map<string, ProjectMedia>();
/** Keys of what is known to be in the database already */
const kept = new Set<string>();
/** Keys of what could not be copied there; true = no room. Not tried again until something is deleted or a person saves */
const refused = new Map<string, boolean>();
const lutKeys = new WeakMap<LutPreset, string>();
/** Fingerprints by file, because reading a large one again takes a moment */
const prints = new WeakMap<File, string>();

async function printOf(file: File): Promise<string> {
  const print = prints.get(file) ?? (await mediaPrint(file));
  prints.set(file, print);
  return print;
}

const materialsOf = (draft: DraftDocument) => [...draft.materials.videos, ...draft.materials.audios];
const mediaIds = (draft: DraftDocument) => materialsOf(draft).map((m) => m.id);
const lutsOf = (draft: DraftDocument) => usedLuts(draft, useEditorStore.getState().luts);
const matteIds = (draft: DraftDocument) => [...new Set(draft.videoSegments.flatMap((s) => s.mask?.matteMaterialId ?? []))];

/** Reads name and fingerprint once. A file that was moved or changed on the disk cannot be read and has no fingerprint */
async function describe({ id, name }: { id: string; name: string }): Promise<void> {
  if (described.has(id)) return;
  const file = await mediaRuntime.sourceFile(id).catch(() => undefined);
  // It came with the app or is missing
  if (file === null) return;
  const print = file ? await printOf(file).catch(() => "") : "";
  described.set(id, { id, file: file?.name ?? name, size: file?.size ?? 0, print });
}

async function lutKey(lut: LutPreset): Promise<void> {
  if (!lutKeys.has(lut)) lutKeys.set(lut, `${lut.id} ${await mediaPrint(new Blob([lut.data as BlobPart]))}`);
}

/** Every file the edit needs, as far as it was described. Also those that were not found */
function mediaOf(draft: DraftDocument): ProjectMedia[] {
  const { missing } = useProjects.getState();
  return mediaIds(draft).flatMap((id) => described.get(id) ?? missing.find((m) => m.id === id) ?? []);
}

/** From what is known without waiting */
const recordOf = (draft: DraftDocument): StoredProject => ({
  id: draft.id,
  name: draft.name,
  savedAt: Date.now(),
  openedAt: Date.now(),
  playheadUs: playbackClock.getTimeUs(),
  draft: portableDraft(draft, true),
  media: mediaOf(draft),
  luts: lutsOf(draft).flatMap((lut) => lutKeys.get(lut) ?? []),
});

/** Writes the record and now and then keeps the state before it */
function putRecord(shelf: (name: Shelf) => IDBObjectStore, record: StoredProject): void {
  const projects = shelf("projects");
  const versions = shelf("versions");
  projects.get(record.id).onsuccess = (e) => {
    const old = (e.target as IDBRequest<StoredProject | undefined>).result;
    projects.put(record);
    if (!old || isBlank(old.draft)) return;
    versions.getAllKeys(versionsOf(record.id)).onsuccess = (found) => {
      const keys = (found.target as IDBRequest<Array<[string, number]>>).result;
      const cleared = old.draft.videoSegments.length > 0 && !record.draft.videoSegments.length;
      if (!cleared && old.savedAt - (keys.at(-1)?.[1] ?? 0) < VERSION_GAP_MS) return;
      versions.put({ project: old.id, savedAt: old.savedAt, record: old } satisfies StoredVersion);
      for (const key of keys.slice(0, Math.max(0, keys.length + 1 - VERSIONS_KEPT))) versions.delete(key);
    };
  };
}

/** What an edit needs besides its record */
interface Part {
  shelf: "files" | "mattes" | "luts";
  key: string;
  name: string;
  /** Recorded here, so nobody has it anywhere else */
  own: boolean;
  make: () => Promise<unknown>;
}

const partsOf = (draft: DraftDocument): Part[] => [
  ...mediaOf(draft)
    .filter((m) => described.get(m.id) === m)
    .map((m): Part => ({ shelf: "files", key: m.print, name: m.file, own: isMadeHere(m), make: () => mediaRuntime.sourceFile(m.id) })),
  ...matteIds(draft)
    .filter((id) => mediaRuntime.isGeneratedMatte(id))
    .map((id): Part => ({ shelf: "mattes", key: id, name: "a cutout", own: false, make: () => packMatte(id) })),
  ...lutsOf(draft).map((lut): Part => ({ shelf: "luts", key: lutKeys.get(lut) ?? lut.id, name: `the colour table ${lut.name}`, own: false, make: () => packLut(lut) })),
];

async function packMatte(id: string): Promise<StoredMatte> {
  const { startSec, fps, breaks, frames } = mediaRuntime.generatedMatte(id)!;
  const pictures: Blob[] = [];
  for (const canvas of frames) {
    const png = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
    if (!png) throw new Error("This cutout cannot be packed.");
    pictures.push(png);
  }
  return { startSec, fps, breaks, frames: pictures };
}

/** On a full disk, deleted projects go first and the work is tried again */
async function withRoom<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (!isFull(err) || !(await emptyBin())) throw err;
    return work();
  }
}

/** Copies one part into the database, unless it is there. What does not work is remembered in `refused` */
async function keep({ shelf, key, name, make }: Part): Promise<void> {
  try {
    if (!key) throw new Error("This file cannot be read.");
    if (!(await within<number>([shelf], "readonly", (s) => s(shelf).count(key)))) {
      if (shelf !== "luts") show({ message: shelf === "files" ? `Copying ${name} into this browser...` : "Saving cutouts..." });
      const thing = await make();
      if (!thing) throw new Error("This file is gone.");
      await withRoom(() => within([shelf], "readwrite", (s) => void s(shelf).put(thing, key)));
    }
    kept.add(key);
  } catch (err) {
    refused.set(key, isFull(err));
  }
}

function explain(lost: Part[]): string {
  const names = (full: boolean) => [...new Set(lost.filter(({ key }) => refused.get(key) === full).map(({ name }) => name))].join(", ");
  const why = [names(true) && `this browser has no room for ${names(true)}`, names(false) && `${names(false)} could not be copied`];
  return [
    `The edit is saved, but ${why.filter(Boolean).join(", and ")}.`,
    lost.some(({ own }) => own) ? 'What was recorded here exists nowhere else, and "Save file" keeps it.' : "",
    lost.some(({ own, shelf }) => !own && shelf === "files") ? "Keep your files: you will be asked for them next time." : "",
  ].filter(Boolean).join(" ");
}

let asked = false;
let changed = false;
let changedAt = 0;
let timer = 0;
let saving: Promise<void> | null = null;
/** The edit when it was last stored and all its media was described */
let last: DraftDocument | null = null;
/** True from the start of a save until the edit is in the database, so it stays true after a save that failed */
let unsaved = false;
/** The edit as it was in the last project file a person saved */
let downloaded: DraftDocument | null = null;
/** Projects that a demo, a style pack or an undo took off the screen before their last change was stored */
const behind = new Map<string, DraftDocument>();

export function isBlankDraft(d: DraftDocument): boolean {
  return !mediaIds(d).length && ![d.videoSegments, d.audioSegments, d.captions, d.effects, d.stickers, d.markers].some((list) => list.length);
}
const isBlank = isBlankDraft;
/** Nothing in it, or a demo nobody has changed */
const isUntouched = (draft: DraftDocument) => (isBlank(draft) || draft.revision < 2) && last?.id !== draft.id;

export async function lockedProjectIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  try {
    const locks = await navigator.locks?.query?.();
    const mine = heldId ? LOCK + heldId : "";
    for (const entry of locks?.held ?? []) {
      const name = entry.name ?? "";
      if (name.startsWith(LOCK) && name !== mine) ids.add(name.slice(LOCK.length));
    }
  } catch {}
  return ids;
}

/** A style pack in the address would open again after a reload, in place of the edit that was made from it */
function leaveAddress(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("pack") && !url.searchParams.has("amv")) return;
  url.searchParams.delete("pack");
  url.searchParams.delete("amv");
  window.history.replaceState(window.history.state, "", url);
}

/** Stores one edit and what it needs. `gone` = it is not on screen any more */
async function write(draft: DraftDocument, gone = false): Promise<void> {
  if (isUntouched(draft)) {
    unsaved = false;
    letGo();
    return show({ status: "new", message: "" });
  }
  show({ status: "saving", message: "Saving..." });
  unsaved = true;
  if (heldId !== draft.id) {
    if (!(await hold(draft.id))) return show({ status: "problem", message: "This project is open in another tab. Changes here are not saved." });
    // Another tab may have saved it while this one had let go of it. That state stays in the list of versions
    try {
      const theirs = await read<StoredProject>("projects", draft.id);
      if (theirs) await within(["versions"], "readwrite", (s) => void s("versions").put({ project: theirs.id, savedAt: theirs.savedAt, record: theirs } satisfies StoredVersion));
    } catch (err) {
      letGo();
      throw err;
    }
  }

  await Promise.all([...materialsOf(draft).map(describe), ...lutsOf(draft).map(lutKey)]);
  // It may have changed while the files were read, and an older state must never come after a newer one
  const { draft: now } = useEditorStore.getState();
  const newest = now.id === draft.id ? now : behind.get(draft.id) ?? draft;
  // The edit first, so a large file never delays it. On a full disk it matters more than an earlier version of it
  const record = recordOf(newest);
  await within(["projects", "versions"], "readwrite", (s) => putRecord(s, record)).catch(() => within(["projects"], "readwrite", (s) => void s("projects").put(record)));
  unsaved = false;
  last = draft;
  if (!gone) leaveAddress();

  for (const part of partsOf(draft)) {
    if (kept.has(part.key) || refused.has(part.key)) continue;
    await keep(part);
    // What changed meanwhile goes first, then the rest
    if (!gone && (changed || behind.size)) return;
  }
  const lost = partsOf(draft).filter(({ key }) => refused.has(key));
  if (gone) {
    if (lost.length) note(`"${draft.name}": ${explain(lost)}`);
    return;
  }
  unsaved = lost.some(({ own }) => own);
  if (lost.length) show({ status: "problem", message: explain(lost) });
  else show({ status: "saved", message: "Saved in this browser" });
  // Asks the browser, once, not to clear the projects when the disk runs low
  if (!asked && described.size) void navigator.storage?.persist?.().catch(() => false);
  asked ||= described.size > 0;
}

/** One round: first what was left behind, then the open project */
async function save(): Promise<void> {
  for (const [id, draft] of behind) {
    await write(draft, true).catch(() => note(`The last changes of "${draft.name}" are not saved. Undo (Ctrl+Z) brings that project back.`));
    if (behind.get(id) === draft) behind.delete(id);
  }
  changed = false;
  await withRoom(() => write(useEditorStore.getState().draft)).catch((err) =>
    show({
      status: "problem",
      message: isFull(err)
        ? "This browser's storage is full, so the edit is not saved. Delete an old project or save a project file."
        : "This browser does not let menoCuts keep projects. Save a project file before you close the tab.",
    })
  );
}
const round = () => (saving ??= save().finally(() => (saving = null)));

/** Gives files another chance that could not be copied before */
function tryAgain(): void {
  refused.clear();
  for (const [id, { print }] of described) if (!print) described.delete(id);
}

/** Saves until nothing is left to save. `again` = a person asked for it */
export async function saveNow(again = false): Promise<void> {
  window.clearTimeout(timer);
  if (off || opening) return;
  if (again) tryAgain();
  // A save that failed is tried again
  if (again || (unsaved && !saving)) changed = true;
  while (saving || changed || behind.size) await round();
}

async function autosave(): Promise<void> {
  if (off || opening) return;
  if (!saving) {
    await round();
    // What changed meanwhile waits a moment, so dragging something does not save without a pause
    if (changed && !saving) saveSoon();
    return;
  }
  // Something large is being copied, and the edit itself does not wait for that
  const { draft } = useEditorStore.getState();
  changedAt = Date.now();
  if (last?.id !== draft.id || heldId !== draft.id) return;
  await within(["projects", "versions"], "readwrite", (s) => putRecord(s, recordOf(draft))).catch(() => {});
}

function saveSoon(): void {
  if (off || opening) return;
  if (!changed) changedAt = Date.now();
  changed = true;
  if (useProjects.getState().status === "saved") show({ status: "saving", message: "Saving..." });
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void autosave(), Date.now() - changedAt > SAVE_AT_LEAST_MS ? 0 : SAVE_AFTER_MS);
}

/** Asks before the open edit is left behind, when it could not be saved. A project file has everything, so then not */
export function mayLeave(): boolean {
  if (!unsaved || saving || useEditorStore.getState().draft === downloaded) return true;
  return window.confirm('The last changes are not saved, and only "Save file" in the project menu keeps them. Go on without them?');
}

/** One write without waiting for anything, because the page may be gone in a moment. False when that is not enough */
function storeAtOnce(draft: DraftDocument): boolean {
  if (!db || last?.id !== draft.id || heldId !== draft.id) return isUntouched(draft);
  const tx = db.transaction(["projects", "versions"], "readwrite");
  // The same rule as in putRecord. changedAt stays the same when this runs again, so there is one version and not three
  if (last.videoSegments.length && !draft.videoSegments.length) {
    tx.objectStore("versions").put({ project: last.id, savedAt: changedAt, record: { ...recordOf(last), savedAt: changedAt } } satisfies StoredVersion);
  }
  tx.objectStore("projects").put(recordOf(draft));
  tx.commit();
  // Files, colour tables and cutouts that are new since the last save still have to be copied
  const known = mediaIds(last);
  return !saving && !unsaved && mediaIds(draft).every((id) => known.includes(id)) && partsOf(draft).every(({ key }) => kept.has(key) || refused.has(key));
}

function saveOnLeaving(): boolean {
  if (off || opening) return true;
  const open = changed || saving || unsaved ? [useEditorStore.getState().draft] : [];
  return [...behind.values(), ...open].map(storeAtOnce).every(Boolean);
}

// ---- opening ----

let opening = false;
/** An agent's own window: the MCP server keeps the project there */
let off = false;

/** The project that was put on screen and not drawn yet. When the page dies on it, the next start leaves it closed */
const TRYING = "menocuts-opening";
let trying = "";
/** False in a tab nobody has looked at yet: browsers draw nothing there */
let seen = false;

function setTrying(id: string): void {
  trying = id;
  remember("localStorage", TRYING, id);
  if (!id) show({ failedId: "" });
}

/** Called after every picture of the preview */
export function projectDrawn(id: string): void {
  if (trying === id && id) setTrying("");
}

/** True when the work was done */
async function working(text: string, work: () => Promise<void>): Promise<boolean> {
  if (useProjects.getState().busy) return false;
  show({ busy: text });
  let done = false;
  try {
    await saveNow();
    if (!mayLeave()) return false;
    opening = true;
    mediaRuntime.turn++;
    await work();
    leaveAddress();
    done = true;
  } catch (err) {
    show({ notes: [err instanceof Error ? err.message : "That project could not be opened."] });
  } finally {
    opening = false;
    changed = false;
    show({ busy: null });
    // The project before is still open, and this tab may have let go of it
    if (!done) saveSoon();
  }
  return done;
}

const STUCK_MS = 20_000;
let movedAt = 0;

/** Gives up when nothing has loaded for a while, so one bad file can't keep a project closed */
function unstuck<T>(work: Promise<T>): Promise<T> {
  movedAt = Date.now();
  return new Promise((ok, fail) => {
    const watch = window.setInterval(() => {
      // Browsers don't load videos in a tab nobody has looked at yet
      if (document.visibilityState === "hidden") movedAt = Date.now();
      if (Date.now() - movedAt < STUCK_MS) return;
      window.clearInterval(watch);
      fail(new Error("This file does not load."));
    }, 1000);
    void work.then(ok, fail).finally(() => {
      movedAt = Date.now();
      window.clearInterval(watch);
    });
  });
}

/** Loads one media file for the edit. New items are returned, known ones are filled in */
async function attach(draft: DraftDocument, want: ProjectMedia, file: File): Promise<Awaited<ReturnType<typeof loadMediaFile>> | null> {
  const audio = draft.materials.audios.find((m) => m.id === want.id);
  const video = draft.materials.videos.find((m) => m.id === want.id);
  const kind = audio ? "audio" : video ? (video.kind === "image" ? "image" : "video") : mediaKindOf(file);
  if (!kind) throw new Error(`${file.name} is not a media file`);
  const load = loadMediaFile(want.id, file, kind, audio?.beatMap);
  // A long song may take its time, and decoding it always ends
  const fresh = await (kind === "audio" ? load : unstuck(load));
  const print = await printOf(file).catch(() => "");
  // Files with the same content are stored once, under the name of the first. Every item keeps its own name
  described.set(want.id, { id: want.id, file: print && print === want.print ? want.file : file.name, size: file.size, print });
  if (video && "video" in fresh) Object.assign(video, { objectUrl: fresh.video.objectUrl, thumbnailUrl: fresh.video.thumbnailUrl });
  return video || audio ? null : fresh;
}

function closeProject(): void {
  mediaRuntime.closeProject();
  described.clear();
  last = null;
  unsaved = false;
}

/** Puts an edit and its media on screen */
async function present(draft: DraftDocument, media: ProjectMedia[], fileOf: (m: ProjectMedia) => Promise<File | undefined>, playheadUs = 0): Promise<void> {
  closeProject();
  const missing: ProjectMedia[] = [];
  const fresh = await Promise.all(
    media.map(async (m) => {
      const file = await unstuck(fileOf(m)).catch(() => undefined);
      if (file) return attach(draft, m, file).catch(() => void missing.push(m));
      missing.push(m);
    })
  );
  for (const item of fresh) {
    if (item && "video" in item) draft.materials.videos.push(item.video);
    else if (item) draft.materials.audios.push(item.audio);
  }
  // Clips that come with the app have an address instead of a file
  await Promise.all(
    draft.materials.videos.map(async (m) => {
      if (!m.objectUrl || described.has(m.id)) return;
      const load = m.kind === "image" ? mediaRuntime.registerImageElement(m.id, m.objectUrl) : mediaRuntime.registerVideoElement(m.id, m.objectUrl);
      await unstuck<{ thumbnailUrl: string }>(load).then((info) => (m.thumbnailUrl = info.thumbnailUrl)).catch(() => missing.push({ id: m.id, file: m.name, size: 0, print: "" }));
    })
  );
  // The list of a project may be short of something its clips, stickers or sounds need
  for (const id of usedMedia(draft)) {
    const known = materialsOf(draft).find((m) => m.id === id);
    if (described.has(id) || missing.some((m) => m.id === id) || (known && "objectUrl" in known && known.objectUrl)) continue;
    missing.push({ id, file: known?.name ?? id, size: 0, print: "" });
  }
  useEditorStore.getState().openDraft(draft, playheadUs);
  show({ missing: media.filter((m) => missing.includes(m)).concat(missing.filter((m) => !media.includes(m))) });
}

/** Cutouts live outside the edit. Returns the clips whose cutout is gone */
async function bringMattes(draft: DraftDocument): Promise<string[]> {
  const gone: string[] = [];
  const known = new Set(mediaIds(draft));
  for (const id of matteIds(draft)) {
    if (known.has(id) || mediaRuntime.isGeneratedMatte(id)) continue;
    try {
      const matte = await read<StoredMatte>("mattes", id);
      if (!matte) throw new Error("This cutout is not in this browser.");
      const frames = await Promise.all(matte.frames.map(unpackPicture));
      mediaRuntime.registerGeneratedMatte(id, { startSec: matte.startSec, fps: matte.fps, breaks: matte.breaks, frames });
      kept.add(id);
    } catch {
      gone.push(...draft.videoSegments.filter((s) => s.mask?.matteMaterialId === id).map((s) => s.id));
    }
  }
  return gone;
}

async function unpackPicture(png: Blob): Promise<HTMLCanvasElement> {
  const picture = await createImageBitmap(png);
  const canvas = document.createElement("canvas");
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext("2d")?.drawImage(picture, 0, 0);
  picture.close();
  return canvas;
}

/** Names of the colour tables an edit asks for that nobody added in this window */
function tablesGone(draft: DraftDocument): string[] {
  const here = useEditorStore.getState().luts.map((l) => l.id);
  return tableIds(draft).filter((id) => !here.includes(id)).map((id) => id.replace("cube:", ""));
}

/** A media file of a project in this browser. One without a fingerprint was never copied */
async function storedFile({ print }: ProjectMedia): Promise<File | undefined> {
  const file = print ? await read<File>("files", print) : undefined;
  if (!file) return undefined;
  kept.add(print);
  prints.set(file, print);
  return file;
}

async function openRecord(record: StoredProject): Promise<void> {
  setTrying(record.id);
  const { draft, notes } = repairDraft(record.draft, true);
  // The next save writes the edit without what this version cannot read, so the whole one stays in the list of versions
  if (notes.length) {
    const whole: StoredVersion = { project: record.id, savedAt: record.savedAt, record };
    await within(["versions"], "readwrite", (s) => void s("versions").put(whole)).catch(() => {});
  }
  // A damaged record must not take the open project along
  const { luts, media } = record;
  for (const key of Array.isArray(luts) ? luts : []) {
    const packed = await read<ProjectLut>("luts", key).catch(() => undefined);
    const lut = packed && (await unpackLut(packed));
    if (!lut) continue;
    lutKeys.set(lut, key);
    kept.add(key);
    useEditorStore.getState().registerLut(lut);
  }
  await present(draft, Array.isArray(media) ? media : [], storedFile, record.playheadUs);
  const gone = await bringMattes(draft);
  last = draft;
  show({ status: "saved", message: "Saved in this browser", notes: [...notes, ...advice({ cutouts: gone, fonts: [], tables: tablesGone(draft) })] });
}

/** What could not be brought along */
export interface Gaps {
  /** Clips whose cutout has to be made again */
  cutouts: string[];
  fonts: string[];
  tables: string[];
}

const advice = ({ cutouts, fonts, tables }: Gaps): string[] => [
  ...(cutouts.length ? [`The cutout of ${cutouts.length} clip${cutouts.length > 1 ? "s" : ""} is not in this browser. Make it again in the clip's Cutout settings.`] : []),
  ...(fonts.length ? [`Not in this browser: the font ${fonts.join(", ")}. Add it in a title's settings; until then the standard font is used.`] : []),
  ...(tables.length ? [`Not in this browser: the colour table ${tables.join(", ")}. Add its .cube file under Filters; until then the colours are not right.`] : []),
];

export async function openProject(id: string, options?: { fromHome?: boolean }): Promise<"opened" | "locked" | "failed"> {
  const current = useEditorStore.getState().draft;
  if (id === current.id && !isBlank(current)) {
    show({ screen: "editor" });
    return "opened";
  }
  if ((await lockedProjectIds()).has(id)) {
    await refreshHome();
    if (!options?.fromHome) notice("That project is open in another tab.");
    return "locked";
  }
  let wasLocked = false;
  const ok = await working("Opening project...", async () => {
    if (!(await hold(id))) {
      wasLocked = true;
      return;
    }
    // Read only now: the tab that had it before may have saved it a moment ago
    const record = await read<StoredProject>("projects", id);
    if (!record || record.deletedAt) throw new Error("That project is not in this browser any more.");
    // Only for the order at the next start, so a full disk must not keep it closed
    await within(["projects"], "readwrite", (s) => void s("projects").put({ ...record, openedAt: Date.now() })).catch(() => {});
    await openRecord(record);
    show({ screen: "editor" });
  });
  if (wasLocked) {
    await refreshHome();
    if (!options?.fromHome) notice("That project is open in another tab.");
    return "locked";
  }
  return ok ? "opened" : "failed";
}

export async function newProject(): Promise<boolean> {
  return working("Opening a new project...", async () => {
    closeProject();
    letGo();
    useEditorStore.getState().openDraft(createEmptyDraft());
    show({ status: "new", message: "", missing: [], notes: [] });
  });
}

/** Ensures a clean empty project before starting new work from Home, without touching the edit behind it */
export async function prepareFreshProject(): Promise<boolean> {
  const open = useEditorStore.getState().draft;
  if (isBlank(open) && !heldId) return true;
  return newProject();
}

function toProjectInfo(raw: unknown): ProjectInfo | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id.trim()) return null;
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name : "Untitled Project";
    const savedAt = typeof rec.savedAt === "number" && Number.isFinite(rec.savedAt) ? rec.savedAt : 0;
    const openedAt = typeof rec.openedAt === "number" && Number.isFinite(rec.openedAt) ? rec.openedAt : savedAt;
    const draft = rec.draft && typeof rec.draft === "object" ? (rec.draft as Record<string, unknown>) : null;
    const segs = Array.isArray(draft?.videoSegments) ? draft.videoSegments : [];
    const durationUs = typeof draft?.durationUs === "number" && Number.isFinite(draft.durationUs) ? Math.max(0, draft.durationUs) : 0;
    const mats = draft?.materials && typeof draft.materials === "object" ? (draft.materials as Record<string, unknown>) : null;
    const videos = Array.isArray(mats?.videos) ? mats.videos : [];
    const firstMatId = segs[0] && typeof segs[0] === "object" ? (segs[0] as Record<string, unknown>).materialId : undefined;
    const pickThumb = (v: unknown) =>
      v && typeof v === "object" && typeof (v as Record<string, unknown>).thumbnailUrl === "string"
        ? ((v as Record<string, unknown>).thumbnailUrl as string)
        : undefined;
    const matched = firstMatId ? videos.find((v) => v && typeof v === "object" && (v as Record<string, unknown>).id === firstMatId) : undefined;
    const thumb = pickThumb(matched) ?? pickThumb(videos[0]);
    return { id: rec.id, name, savedAt, openedAt, clips: segs.length, durationUs, thumb };
  } catch {
    return null;
  }
}

const deletedAt = (raw: unknown): number => {
  const at = (raw as Partial<StoredProject> | null)?.deletedAt;
  return typeof at === "number" ? at : 0;
};

/** What is there, and what was deleted and can still be brought back */
async function listAll(): Promise<{ projects: ProjectInfo[]; bin: ProjectInfo[] }> {
  try {
    const records = await all<unknown>("projects");
    const infos = (some: unknown[]) => some.map(toProjectInfo).filter((p): p is ProjectInfo => p !== null);
    return {
      projects: infos(records.filter((r) => !deletedAt(r))).sort((a, b) => b.savedAt - a.savedAt),
      bin: infos(records.filter(deletedAt).sort((a, b) => deletedAt(b) - deletedAt(a))),
    };
  } catch {
    return { projects: [], bin: [] };
  }
}

export const listProjects = async (): Promise<ProjectInfo[]> => (await listAll()).projects;

function liveOpenInfo(): ProjectInfo | null {
  const d = useEditorStore.getState().draft;
  if (isBlank(d)) return null;
  const firstMatId = d.videoSegments[0]?.materialId;
  const thumb = d.materials.videos.find((m) => m.id === firstMatId)?.thumbnailUrl ?? d.materials.videos[0]?.thumbnailUrl;
  return {
    id: d.id,
    name: d.name,
    savedAt: Date.now(),
    openedAt: Date.now(),
    clips: d.videoSegments.length,
    durationUs: d.durationUs,
    thumb,
  };
}

/** Loads the project list, locks and crash marker for Home, sorted by most recently opened */
export async function refreshHome(): Promise<void> {
  const [{ projects: listed, bin }, locked] = await Promise.all([listAll(), lockedProjectIds()]);
  const sorted = [...listed].sort((a, b) => b.openedAt - a.openedAt || b.savedAt - a.savedAt);
  const open = liveOpenInfo();
  const homeProjects = open
    ? [open, ...sorted.filter((p) => p.id !== open.id)]
    : sorted;
  const failedId = recall("localStorage", TRYING);
  show({ homeProjects, bin, lockedIds: [...locked], failedId });
}

/** Opens Home while keeping the current project open and saving recent edits */
export async function showHome(): Promise<void> {
  if (useProjects.getState().exporting) return notice("The export is still running. Let it finish first.");
  useEditorStore.getState().setIsPlaying(false);
  await saveNow();
  await refreshHome();
  // A message about the last click in the editor means nothing here
  useEditorStore.getState().setStatusNotice(null);
  show({ screen: "home" });
}

export function enterEditor(): void {
  show({ screen: "editor" });
}

const atEditor = () => (window.history.state as { menoCuts?: string } | null)?.menoCuts === "editor";

/**
 * The browser's own Back button, or the swipe on a phone, goes from the editor to Home instead of leaving the site.
 * For that the editor is a step of its own in the tab's history.
 */
function followBackButton(): void {
  useProjects.subscribe((now, before) => {
    if (now.screen === before.screen) return;
    if (now.screen === "editor" && !atEditor()) window.history.pushState({ menoCuts: "editor" }, "");
    // Left with the button on the page, so the step is taken back, or Back would seem to do nothing on Home
    if (now.screen === "home" && before.screen === "editor" && atEditor()) window.history.back();
  });
  window.addEventListener("popstate", () => {
    const { screen, exporting } = useProjects.getState();
    if (atEditor()) {
      if (screen === "home") enterEditor();
    } else if (screen === "editor") {
      if (exporting) window.history.forward();
      else leaveAddress();
      void showHome();
    }
  });
}

/** Earlier states of the open project, newest first */
export async function listVersions(): Promise<Array<{ savedAt: number; clips: number }>> {
  const found = await within<StoredVersion[]>(["versions"], "readonly", (s) => s("versions").getAll(versionsOf(useEditorStore.getState().draft.id)));
  return found.map((v) => ({ savedAt: v.savedAt, clips: v.record?.draft?.videoSegments?.length ?? 0 })).reverse();
}

/** The state before is kept as a version too, so this can be taken back */
export async function openVersion(savedAt: number): Promise<void> {
  await working("Opening the earlier version...", async () => {
    const id = useEditorStore.getState().draft.id;
    if (!(await hold(id))) throw new Error("That project is open in another tab.");
    const [version, now] = await Promise.all([read<StoredVersion>("versions", [id, savedAt]), read<StoredProject>("projects", id)]);
    if (!version || !now) throw new Error("That version is not in this browser any more.");
    await within(["projects", "versions"], "readwrite", (s) => {
      s("versions").put({ project: id, savedAt: now.savedAt, record: now } satisfies StoredVersion);
      s("projects").put({ ...version.record, savedAt: Date.now(), openedAt: Date.now(), deletedAt: undefined });
    });
    await openRecord(version.record);
  });
}

/** Changes a project that is not open. False when it is gone, or open in another tab */
async function change(id: string, how: (record: StoredProject) => StoredProject): Promise<StoredProject | null> {
  const free = await lock(id);
  if (!free) return null;
  try {
    let done: StoredProject | null = null;
    await within(["projects"], "readwrite", (s) => {
      s("projects").get(id).onsuccess = (e) => {
        const record = (e.target as IDBRequest<StoredProject | undefined>).result;
        if (record) s("projects").put((done = how(record)));
      };
    });
    return done;
  } finally {
    free();
  }
}

const LOCKED = "That project is open in another tab";

/** Takes a project off the lists. It stays in the browser for some days, so this can be taken back */
export async function deleteProject(id: string): Promise<void> {
  const { busy, screen } = useProjects.getState();
  if (busy) return;
  const open = useEditorStore.getState().draft.id === id;
  // Bringing it back brings the last change back too. A demo may have taken it off the screen a moment ago
  if (open || behind.has(id)) await saveNow();
  if (open) {
    changed = false;
    unsaved = false;
    await newProject();
    if (useEditorStore.getState().draft.id === id) return;
  }
  behind.delete(id);
  await saving;
  try {
    const record = await change(id, (r) => ({ ...r, deletedAt: Date.now() }));
    if (record) say(`"${record.name}" is deleted.`, { undo: id, reopen: open && screen === "editor" });
    else if ((await lockedProjectIds()).has(id)) say(`${LOCKED}, so it was not deleted.`);
  } catch {
    say("This browser did not let menoCuts delete that project.");
  }
  await refreshHome();
}

export async function restoreProject(id: string, reopen = false): Promise<void> {
  const record = await change(id, (r) => ({ ...r, deletedAt: undefined })).catch(() => null);
  if (!record) say("That project could not be brought back.");
  else say(`"${record.name}" is back.`);
  await refreshHome();
  if (record && reopen && isBlank(useEditorStore.getState().draft)) await openProject(id);
}

/** Removes deleted projects for good, with the files only they needed */
async function erase(ids: string[]): Promise<boolean> {
  await within(["projects", "versions"], "readwrite", (s) => {
    for (const id of ids) {
      s("projects").delete(id);
      s("versions").delete(versionsOf(id));
    }
  });
  return tidy();
}

/** Without an id: everything that was deleted */
export async function eraseProject(id?: string): Promise<void> {
  if (useProjects.getState().busy) return;
  await saving;
  try {
    const ids = useProjects.getState().bin.map((p) => p.id).filter((one) => !id || one === id);
    if (!(await erase(ids))) say("Deleted. The media files go at the next start, because menoCuts is open in another tab too.");
  } catch {
    say("This browser did not let menoCuts delete that project.");
  }
  tryAgain();
  // There may be room now for what did not fit before
  if (last || unsaved) saveSoon();
  await refreshHome();
}

/** The disk is full: what a person deleted goes before anything new is lost. False when there was nothing */
async function emptyBin(): Promise<boolean> {
  try {
    const { bin } = await listAll();
    if (!bin.length) return false;
    await erase(bin.map((p) => p.id));
    show({ bin: [], ...(useProjects.getState().said?.undo ? { said: null } : {}) });
    return true;
  } catch {
    return false;
  }
}

export async function renameProject(id: string, to: string): Promise<void> {
  const name = to.trim().slice(0, 120);
  if (!name) return;
  if (useEditorStore.getState().draft.id === id) {
    useEditorStore.getState().setProjectName(name);
    await saveNow();
  } else if (!(await change(id, (r) => ({ ...r, name, draft: { ...r.draft, name } })).catch(() => null))) {
    say(`${LOCKED}, so it keeps its name.`);
  }
  await refreshHome();
}

/** Makes a second project from what is saved. Both use the same media files. Returns its id, or "" */
export async function duplicateProject(id: string): Promise<string> {
  if (useProjects.getState().busy) return "";
  const { draft } = useEditorStore.getState();
  if (draft.id === id || behind.has(id)) await saveNow();
  try {
    // A demo nobody has changed is not stored
    const from = (await read<StoredProject>("projects", id)) ?? (draft.id === id ? recordOf(draft) : undefined);
    if (!from) throw new Error("gone");
    const taken = new Set((await listProjects()).map((p) => p.name));
    const stem = from.name.replace(/ copy( \d+)?$/, "").slice(0, 110);
    let name = `${stem} copy`;
    for (let i = 2; taken.has(name); i++) name = `${stem} copy ${i}`;
    const fresh = createEmptyDraft().id;
    // Home sorts by when a project was opened, and the copy belongs beside the first
    const copy: StoredProject = { ...from, id: fresh, name, savedAt: Date.now(), openedAt: from.openedAt - 1, deletedAt: undefined, draft: { ...from.draft, id: fresh, name } };
    await within(["projects"], "readwrite", (s) => void s("projects").put(copy));
    await refreshHome();
    say(`"${name}" is made.`);
    return fresh;
  } catch (err) {
    say(isFull(err) ? "This browser has no room for a copy." : "That project could not be copied.");
    return "";
  }
}

/** Copies the open project and goes on in the copy */
export async function continueInCopy(): Promise<void> {
  const { id, name } = useEditorStore.getState().draft;
  const copy = await duplicateProject(id);
  if (!copy || (await openProject(copy)) !== "opened") return;
  say(`This is the copy now. "${name}" stays as it was.`);
}

/** Every text in a record. Damaged ones keep their files too */
function textsIn(value: unknown, found = new Set<unknown>()): Set<unknown> {
  if (typeof value === "string") found.add(value);
  else if (typeof value === "object" && value !== null) for (const inside of Object.values(value)) textsIn(inside, found);
  return found;
}

/**
 * Removes files that no project needs any more. False when another tab is open: it may still need files
 * that are in no project just now, to undo something
 */
async function tidy(): Promise<boolean> {
  const locks = await navigator.locks?.query();
  if (locks?.held?.some(({ name = "" }) => name.startsWith(LOCK) && name !== LOCK + heldId)) return false;
  kept.clear();
  await within(["projects", "versions", "files", "mattes", "luts"], "readwrite", (s) => {
    s("projects").getAll().onsuccess = (p) => {
      s("versions").getAll().onsuccess = (v) => {
        const used = textsIn([(p.target as IDBRequest<StoredProject[]>).result, (v.target as IDBRequest<StoredVersion[]>).result]);
        for (const shelf of ["files", "mattes", "luts"] as const) {
          s(shelf).getAllKeys().onsuccess = (k) => {
            for (const key of (k.target as IDBRequest<string[]>).result) {
              if (used.has(key)) kept.add(key);
              else s(shelf).delete(key);
            }
          };
        }
      };
    };
  });
  return true;
}

/** At the start: deleted projects whose days are over, then files nobody needs */
async function clean(): Promise<void> {
  const over = (await all<StoredProject>("projects")).filter((r) => deletedAt(r) && deletedAt(r) < Date.now() - BIN_MS);
  if (over.length) await erase(over.map((r) => r.id));
  else await tidy();
}

// ---- project files ----

/** Media made in the app goes into the file, because nobody has it anywhere else. `beside` is what is too large for that */
async function packProject(): Promise<{ project: ProjectFile; beside: File[]; unreadable: string[] }> {
  const { draft, luts } = useEditorStore.getState();
  const beside: File[] = [];
  const unreadable: string[] = [];
  const media: ProjectMedia[] = [];
  let room = 4 * MAX_INSIDE;
  await Promise.all(materialsOf(draft).map(describe));
  for (const m of mediaOf(draft)) {
    media.push(m);
    if (!isMadeHere(m) || described.get(m.id) !== m) continue;
    try {
      const file = (await mediaRuntime.sourceFile(m.id))!;
      if (file.size > Math.min(MAX_INSIDE, room)) beside.push(file);
      else {
        media[media.length - 1] = { ...m, data: toBase64(new Uint8Array(await file.arrayBuffer())) };
        room -= file.size;
      }
    } catch {
      unreadable.push(m.file);
    }
  }
  return { project: await toProjectFile(draft, media, luts), beside, unreadable };
}

export const currentProjectFile = async (): Promise<ProjectFile> => (await packProject()).project;

function download(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function downloadProjectFile(): Promise<void> {
  const { draft } = useEditorStore.getState();
  try {
    const { project, beside, unreadable } = await packProject();
    download(new Blob([JSON.stringify(project, null, 1)], { type: "application/json" }), projectFileName(project.draft.name));
    for (const file of beside) download(file, file.name);
    if (!unreadable.length) downloaded = draft;
    const outside = project.media.some((m) => !m.data && !beside.some((file) => file.name === m.file) && !unreadable.includes(m.file));
    // What somebody has to do something about stays on screen
    const tell = unreadable.length || beside.length ? note : notice;
    tell([
      "Project file saved.",
      unreadable.length ? `Without ${unreadable.join(", ")}, because this browser cannot read it any more.` : "",
      beside.length ? `Too large to go inside, so saved next to it: ${beside.map((file) => file.name).join(", ")}. Keep them together.` : "",
      outside ? "Your media files are not inside: send them along." : "",
    ].filter(Boolean).join(" "));
  } catch (err) {
    note(`The project file was not saved: ${err instanceof Error ? err.message : "this browser could not write it."}`);
  }
}

/** Puts a project file on screen. `fileOf` finds media; what it does not find is listed as missing */
export async function presentProjectFile(project: ProjectFile, fileOf: (m: ProjectMedia) => Promise<File | undefined>): Promise<Gaps> {
  for (const packed of project.luts.filter((l) => l.data)) {
    const lut = await unpackLut(packed);
    if (lut) useEditorStore.getState().registerLut(lut);
  }
  const inside = new Map(project.media.map((m) => [m.id, m.data]));
  // The browser's database keeps files, so the text goes no further than here
  await present(project.draft, project.media.map(({ data: _, ...m }) => m), async (m) => {
    const bytes = fromBase64(inside.get(m.id) ?? "");
    return bytes?.length ? new File([bytes as BlobPart], m.file) : fileOf(m);
  });
  await restoreFonts();
  const cutouts = await bringMattes(project.draft);
  return { tables: tablesGone(project.draft), cutouts, fonts: usedFonts(project.draft).filter((name) => !addedFonts().includes(name)) };
}

export async function openProjectFile(file: File): Promise<boolean> {
  const opened = await working(`Opening ${file.name}...`, async () => {
    const { project, notes } = readProjectFile(await file.text());
    // A project of its own: opening an old file must not replace the newer edit in this browser
    project.draft.id = createEmptyDraft().id;
    // An untouched edit is not saved, and this one should be
    project.draft.revision = Math.max(2, project.draft.revision);
    const gaps = await presentProjectFile(project, storedFile);
    show({ notes: [...notes, ...advice(gaps)], screen: "editor" });
    notice(`Opened "${project.draft.name}".`);
  });
  if (!opened) return false;
  changed = true;
  await saveNow();
  return true;
}

/** For drop zones: true when one of the files is a project, which then opens */
export function takeProjectFile(files: FileList | File[]): boolean {
  const file = [...files].find((f) => /\.json$/i.test(f.name));
  if (file) void openProjectFile(file);
  return file !== undefined;
}

/** Fills the gaps of the open project with files a person chose */
export async function addMissingFiles(files: File[]): Promise<void> {
  const draft = structuredClone(useEditorStore.getState().draft);
  const { turn } = mediaRuntime;
  const left = () => mediaRuntime.turn !== turn || useEditorStore.getState().draft.id !== draft.id;
  const { missing } = useProjects.getState();
  const offered = await Promise.all(files.map(async (f) => ({ file: f.name, size: f.size, print: await printOf(f).catch(() => "") })));
  const here = [...described.values()];
  const matches = matchMedia([...missing, ...here], offered).filter(({ id }) => missing.some((m) => m.id === id));
  // One file for the only gap: the person knows what belongs there, unless it is a file that is here already
  if (!matches.length && missing.length === 1 && files.length === 1 && !here.some((m) => m.print === offered[0].print)) {
    matches.push({ id: missing[0].id, index: 0, same: false });
  }
  if (!matches.length && !left()) return notice("None of these files belongs to this project.");
  const done = new Set<string>();
  const fresh: NonNullable<Awaited<ReturnType<typeof attach>>>[] = [];
  const other: string[] = [];
  const unreadable: string[] = [];
  for (const { id, index, same } of matches) {
    if (left()) break;
    try {
      const item = await attach(draft, missing.find((m) => m.id === id)!, files[index]);
      if (item) fresh.push(item);
      done.add(id);
      if (!same) other.push(files[index].name);
    } catch {
      unreadable.push(files[index].name);
    }
  }
  if (left()) return notice("The files were not added, because another project was opened.");
  const { missing: gaps, notes } = useProjects.getState();
  show({
    missing: gaps.filter((m) => !done.has(m.id)),
    notes: [
      ...notes,
      ...(other.length ? [`Not the same file as in the project, so check the cuts: ${other.join(", ")}`] : []),
      ...(unreadable.length ? [`This browser cannot read ${unreadable.join(", ")}.`] : []),
    ],
  });
  // The edit may have gone on while the files were loading, so only what was missing is put in
  useEditorStore.getState().commitDraftMutation((d) => {
    for (const now of d.materials.videos) {
      const loaded = done.has(now.id) ? draft.materials.videos.find((m) => m.id === now.id) : undefined;
      if (loaded) Object.assign(now, { objectUrl: loaded.objectUrl, thumbnailUrl: loaded.thumbnailUrl });
    }
    const known = mediaIds(d);
    for (const item of fresh) {
      if ("video" in item && !known.includes(item.video.id)) d.materials.videos.push(item.video);
      if ("audio" in item && !known.includes(item.audio.id)) d.materials.audios.push(item.audio);
    }
    return d;
  }, false);
}

/** Why the edit cannot be exported as it is, or null */
export function exportProblem(): string | null {
  const used = usedMedia(useEditorStore.getState().draft);
  const names = useProjects.getState().missing.filter((m) => used.includes(m.id)).map((m) => m.file);
  return names.length ? `Missing media: ${[...new Set(names)].join(", ")}. Choose the files first, or delete their clips.` : null;
}

// ---- start ----

let started = false;

/** Sets up saving, reopens this tab's project on reload, or prepares Home for a new visit */
export async function startProjects(): Promise<void> {
  if (started) return;
  started = true;
  if ((window as unknown as Record<string, unknown>).__MENOCUTS_AGENT__ === true) {
    off = true;
    show({ screen: "editor" });
    return;
  }
  useEditorStore.subscribe((now, before) => {
    if (now.draft === before.draft) return;
    // A demo, a style pack or an undo over one takes a project off the screen, and its last change may not be stored yet
    const left = now.draft.id !== before.draft.id && !opening && (changed || saving || unsaved);
    if (left) behind.set(before.draft.id, before.draft);
    saveSoon();
    if (left) void saveNow();
  });
  seen = document.visibilityState === "visible";
  document.addEventListener("visibilitychange", () => {
    seen = document.visibilityState === "visible";
    if (!seen) saveOnLeaving();
  });
  window.addEventListener("pagehide", () => {
    saveOnLeaving();
    // Closed while it was loading, or before anybody saw it: that says nothing about the project
    if (trying && (opening || !seen)) setTrying("");
  });
  window.addEventListener("beforeunload", (e) => {
    // The browser asks before closing only when something would be lost
    const kept = saveOnLeaving() || useEditorStore.getState().draft === downloaded;
    if (!kept || useProjects.getState().exporting) e.preventDefault();
  });
  followBackButton();

  const params = new URLSearchParams(window.location.search);
  if (params.has("pack") || params.has("amv")) {
    show({ screen: "editor" });
    return;
  }

  // Only a reload in the same tab reopens its project automatically; fresh visits open Home
  const own = recall("sessionStorage", OPEN);
  if (own) {
    const found = await read<StoredProject>("projects", own).catch(() => undefined);
    const record = found?.deletedAt ? undefined : found;
    if (record && recall("localStorage", TRYING) === record.id) {
      letGo();
      await refreshHome();
      show({ screen: "home", failedId: record.id });
      return;
    }
    if (record && (await hold(record.id))) {
      const reopened = await working("Opening your last project...", async () => {
        // Another tab may have saved it a moment ago
        const latest = await read<StoredProject>("projects", record.id);
        if (!latest) return letGo();
        await openRecord(latest);
        show({ screen: "editor" });
        notice(`"${latest.name}" is back as you left it.`);
      });
      if (reopened && !isBlank(useEditorStore.getState().draft)) {
        await clean().catch(() => {});
        return;
      }
    }
    letGo();
  }

  await refreshHome();
  show({ screen: "home" });
  void clean().catch(() => {});
}
