/**
 * The project file: one JSON document with the whole edit and a list of the media it needs.
 * The editor and the MCP server read and write the same file, so a person can open an agent's
 * project and the other way round. Media stays outside: a file is known by its name, size and a
 * fingerprint, so it is found again on another computer. Only what was made in the app is inside.
 */

import { CAPTION_STYLES, EFFECT_KINDS, STICKER_KINDS, TRANSITION_KINDS } from "./catalog";
import { isValidCutMove } from "./cutMoves";
import {
  createDefaultAudioSegment,
  createDefaultSegmentFields,
  createEmptyDraft,
  US_PER_SEC,
  type DraftDocument,
  type LutPreset,
  type StickerOverlay,
} from "./types";

export const PROJECT_FORMAT = "menocuts-project";
export const PROJECT_VERSION = 1;
export const PROJECT_ENDING = ".menocuts.json";

export interface ProjectMedia {
  /** The id the timeline uses */
  id: string;
  /** File name with its ending */
  file: string;
  /** Bytes; 0 = not known */
  size: number;
  /** See mediaPrint; empty = not known */
  print: string;
  /** Where the file is on the computer that saved the project. Only the MCP server writes it */
  path?: string;
  /** The file itself as base64, for media made in the app: nobody else has it. Only in project files */
  data?: string;
}

export interface ProjectLut {
  id: string;
  name: string;
  size: number;
  /** Red, green and blue of every entry, compressed, as base64 */
  data?: string;
  /** A .cube file, in projects an agent saved before the tables were stored inside */
  path?: string;
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: typeof PROJECT_VERSION;
  savedAt: string;
  draft: DraftDocument;
  media: ProjectMedia[];
  luts: ProjectLut[];
  /** Added fonts the titles use. Font files are never inside: most may not be passed on */
  fonts: Array<{ name: string; path?: string }>;
}

/** What the MCP server wrote before there was one format for both */
interface AgentProject {
  draft: DraftDocument;
  files: Record<string, string>;
  fonts?: Record<string, string>;
  luts?: Record<string, string>;
}

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** A timeline of years would take for ever to draw, and nobody cuts more than a day */
const isTime = (v: unknown): v is number => isNumber(v) && Math.abs(v) <= 24 * 60 * 60 * US_PER_SEC;
const bagsOf = (v: unknown): Bag[] => (Array.isArray(v) ? v.filter(isBag) : []);
const textOf = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

// ---- finding media again ----

export type MediaKind = "video" | "image" | "audio";

export function mediaKindOf({ name, type }: { name: string; type: string }): MediaKind | null {
  if (type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(name)) return "audio";
  if (type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(name)) return "image";
  if (type.startsWith("video/") || /\.(mp4|webm|mov|m4v|mkv)$/i.test(name)) return "video";
  return null;
}

/** True for recordings, freeze frames and baked slow motion: no file was chosen for them, so they are named after their id */
export const isMadeHere = ({ id, file }: ProjectMedia) => file.startsWith(`${id}.`);

/** Media made in the app goes inside the project file up to this size; a browser cannot handle much longer texts */
export const MAX_INSIDE = 32 * 1024 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

/** Null when the text is damaged */
export function fromBase64(text: string): Uint8Array | null {
  try {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Read completely up to this size */
const WHOLE = 64 * 1024 * 1024;
/** Read at once, so that the page never stands still */
const PIECE = 4 * 1024 * 1024;
const PARTS = 64;
const PART = 256 * 1024;

/**
 * The same for the same content on every computer. Up to 64 MB every byte counts, so two takes of a recording
 * are two files even when only a second of them differs. Of a larger file 64 parts count, from its first to its last byte
 */
export async function mediaPrint(file: Blob): Promise<string> {
  const { size } = file;
  const length = size <= WHOLE ? PIECE : PART;
  const starts = size <= WHOLE
    ? Array.from({ length: Math.ceil(size / PIECE) }, (_, i) => i * PIECE)
    : Array.from({ length: PARTS }, (_, i) => Math.round(((size - PART) * i) / (PARTS - 1)));
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (const start of starts) {
    const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
    // Four bytes at a time are faster; the end of the file is filled up with zeros
    const words = new Uint32Array(Math.ceil(bytes.length / 4));
    new Uint8Array(words.buffer).set(bytes);
    for (let i = 0; i < words.length; i++) {
      a = Math.imul(a ^ words[i], 2654435761);
      a = (a << 13) | (a >>> 19);
      b = Math.imul(b ^ words[i], 1597334677);
      b = (b << 17) | (b >>> 15);
    }
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${file.size.toString(36)}-${hex(a)}${hex(b)}`;
}

/** The image a picture sticker shows: the one it names, or else the newest that was added. A freeze frame belongs to its clip */
export const stickerPicture = (draft: DraftDocument, sticker: StickerOverlay): string | undefined =>
  sticker.materialId ?? draft.materials.videos.filter((m) => m.kind === "image" && !m.id.startsWith("freeze-")).pop()?.id;

/** Media files the edit really shows or plays. Scenes and sounds the app makes itself have no file, and what only lies in the library does not count */
export function usedMedia(draft: DraftDocument): string[] {
  const { videos } = draft.materials;
  const ids = [
    ...draft.videoSegments.map((s) => s.materialId),
    // A cutout made in the app is no media file
    ...draft.videoSegments.flatMap((s) => videos.find((m) => m.id === s.mask?.matteMaterialId)?.id ?? []),
    ...draft.stickers.flatMap((s) => (s.kind === "picture" && stickerPicture(draft, s)) || ((s.ui?.look === "timeline" || s.ui?.look === "photo") && s.materialId) || []),
    ...draft.audioSegments.map((s) => s.materialId),
  ];
  return [...new Set(ids)].filter((id) => !/^audio-(demo-124$|sfx-)/.test(id) && !videos.some((m) => m.id === id && m.kind === "demo-scene"));
}

export interface MediaMatch {
  id: string;
  /** Position in the list of offered files */
  index: number;
  /** False when only the name fits, so the picture may differ */
  same: boolean;
}

/**
 * Which of the offered files is which media item; `wanted` is all media of the project. One file can serve
 * several items. What is not certain is left out, because a wrong clip is worse than a missing one
 */
export function matchMedia(wanted: ProjectMedia[], offered: Array<Omit<ProjectMedia, "id">>): MediaMatch[] {
  const name = (m: { file: string }) => m.file.toLowerCase();
  // Without an entry in the project an item is only known by its title, which has no ending
  const fits = (o: { file: string }, want: ProjectMedia) => [name(o), name(o).replace(/\.\w+$/, "")].includes(name(want));
  return wanted.flatMap((want) => {
    const byPrint = want.print ? offered.findIndex((o) => o.print === want.print) : -1;
    if (byPrint >= 0) return [{ id: want.id, index: byPrint, same: true }];
    // A file whose content is another item's is never taken for its name
    const named = offered.map((o, index) => ({ o, index })).filter(({ o }) => fits(o, want) && !wanted.some((w) => w.print && w.print === o.print));
    const sized = named.find(({ o }) => want.size > 0 && o.size === want.size);
    // Every camera starts with C0001 again. Among items of the same name only the size can still tell
    const others = wanted.filter((w) => w.id !== want.id && name(w) === name(want) && !(want.print && w.print === want.print));
    const best = others.length ? (others.some((w) => w.size === want.size) ? undefined : sized) : (sized ?? named[0]);
    return best ? [{ id: want.id, index: best.index, same: !want.print && (!want.size || best.o.size === want.size) }] : [];
  });
}

// ---- colour tables ----

async function through(bytes: Uint8Array, change: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(change as ReadableWritablePair<Uint8Array, BufferSource>);
  return new Uint8Array(await new Response(stream as ReadableStream).arrayBuffer());
}

export async function packLut({ id, name, size, data }: LutPreset): Promise<ProjectLut> {
  if (!data) return { id, name, size };
  const rgb = new Uint8Array(size ** 3 * 3);
  for (let i = 0; i < size ** 3; i++) rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3);
  return { id, name, size, data: toBase64(await through(rgb, new CompressionStream("deflate-raw"))) };
}

/** Null when the table is damaged */
export async function unpackLut({ id, name, size, data }: ProjectLut): Promise<LutPreset | null> {
  const small = data && size >= 2 && size <= 256 ? fromBase64(data) : null;
  if (!small) return null;
  try {
    const rgb = await through(small, new DecompressionStream("deflate-raw"));
    if (rgb.length !== size ** 3 * 3) return null;
    const rgba = new Uint8Array(size ** 3 * 4).fill(255);
    for (let i = 0; i < size ** 3; i++) rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
    return { id, name, size, data: rgba, category: "Custom .cube", description: `${size}x${size}x${size} uploaded 3D LUT.` };
  } catch {
    return null;
  }
}

/** Added colour tables the edit names, for the whole picture, for one clip or anywhere else. The built-in ones have an id every copy of the app knows */
export function tableIds(draft: DraftDocument): string[] {
  const ids = new Set<string>();
  JSON.stringify({ ...draft, materials: null }, (key, value) => {
    if (typeof value === "string" && value.startsWith("cube:") && key !== "text" && key !== "name") ids.add(value);
    return value;
  });
  return [...ids];
}

export function usedLuts(draft: DraftDocument, luts: LutPreset[]): LutPreset[] {
  const ids = tableIds(draft);
  return luts.filter((l) => ids.includes(l.id));
}

export function usedFonts(draft: DraftDocument): string[] {
  const names = new Set<string>();
  JSON.stringify(draft.captions, (key, value) => {
    if (key === "font" && typeof value === "string") names.add(value);
    return value;
  });
  return [...names].sort();
}

// ---- writing ----

/** Everything but the files of this site, like /xenoz-assets/a.mp4: addresses that only work in the page that made them, and other sites */
const isPageUrl = (url: string | undefined) => !url || !/^\/[\w.-]/.test(url);

/** The edit without anything that only the current page can use. Previews are big, so files go without them */
export function portableDraft(draft: DraftDocument, keepPreviews = false): DraftDocument {
  const clean = <T extends { objectUrl?: string; thumbnailUrl?: string }>(list: T[]) =>
    list.map((m) => {
      const copy = { ...m };
      if (isPageUrl(copy.objectUrl)) delete copy.objectUrl;
      if (!keepPreviews) delete copy.thumbnailUrl;
      return copy;
    });
  return { ...draft, materials: { videos: clean(draft.materials.videos), audios: clean(draft.materials.audios) } };
}

export async function toProjectFile(draft: DraftDocument, media: ProjectMedia[], luts: LutPreset[]): Promise<ProjectFile> {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    draft: portableDraft(draft),
    media,
    luts: await Promise.all(usedLuts(draft, luts).map(packLut)),
    fonts: usedFonts(draft).map((name) => ({ name })),
  };
}

export const projectFileName = (name: string) => `${name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").trim() || "project"}${PROJECT_ENDING}`;

// ---- reading ----

/** Keeps every field that has the expected type and takes the rest from `base` */
function fit<T>(raw: unknown, base: T): T {
  // [0, 0, 0] stands for exactly three numbers, [] for any list
  if (Array.isArray(base)) return ((base.length ? numbers(raw, base.length) : Array.isArray(raw)) ? raw : base) as T;
  if (isBag(base)) {
    if (!isBag(raw)) return base;
    const out: Bag = { ...raw };
    for (const [key, value] of Object.entries(base)) out[key] = value === undefined || value === null ? (raw[key] ?? value) : fit(raw[key], value);
    return out as T;
  }
  return typeof raw === typeof base && (typeof raw !== "number" || Number.isFinite(raw)) ? (raw as T) : base;
}

const range = (v: unknown): v is { startUs: number; durationUs: number } => isBag(v) && isTime(v.startUs) && isTime(v.durationUs) && v.durationUs >= 0;

/**
 * The same without numbers that no edit has, like a length of years or a size of millions. Some drawing would
 * take for ever with them, so they count as missing
 */
function withoutExtremes(value: unknown, key = ""): unknown {
  if (typeof value === "number") return (key.endsWith("Us") ? isTime(value) : key === "revision" || Math.abs(value) <= 100_000) ? value : null;
  if (Array.isArray(value)) return value.map((v) => withoutExtremes(v, key));
  if (!isBag(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => {
    const kept = withoutExtremes(v, k);
    return kept === null && v !== null ? [] : [[k, kept]];
  }));
}

type Check = (v: unknown) => boolean;
const numbers = (v: unknown, count?: number, limit = Infinity): boolean => Array.isArray(v) && (count === undefined || v.length === count) && v.every((x) => isNumber(x) && Math.abs(x) <= limit);
const texts: Check = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const listOf = (v: unknown, usable: (item: Bag) => boolean): boolean => Array.isArray(v) && v.every((x) => isBag(x) && usable(x));
const has = (item: Bag, ...keys: string[]) => keys.every((key) => isNumber(item[key]));
const partsFit = (item: Bag, parts: Record<string, Check>) => Object.entries(parts).every(([key, usable]) => (item[key] ?? null) === null || usable(item[key]));

/** What an item can do without, and what makes it usable. A wrong one would stop the drawing, so it is left out */
/** Spelled out here, because musicFollow.ts builds on this file */
const MUSIC_PARTS = ["kick", "snare", "hat", "beat", "bar", "loud", "low", "mid", "high"];
const FOLLOWED = ["strength", "zoom", "shake", "turn", "x", "y", "bend", "blur", "size"];
const CARD_LOOKS = [
  "prompt", "chat", "counter", "headline", "badge", "pointer", "tasks", "timeline", "word", "crayon", "strike", "tape", "stamp", "title", "checklist", "messages", "chart",
  "versus", "comment", "follow", "photo", "countdown", "names", "circle", "brackets",
];
const isHex: Check = (v) => /^#[0-9a-f]{6}$/i.test(String(v));
const isHexPair: Check = (v) => Array.isArray(v) && v.length === 2 && v.every((c) => /^#[0-9a-f]{6}$/i.test(String(c)));
const CLIP_PARTS: Record<string, Check> = {
  follow: (v) => isFollow(v),
  cutIn: isValidCutMove,
  cutOut: isValidCutMove,
  land: (v) => isBag(v) && has(v, "sourceUs", "atUs"),
  forHits: isBag,
  footage: (v) => isBag(v) && has(v, "startUs", "endUs"),
  speedGraph: (v) => listOf(v, (k) => has(k, "u", "rate") && partsFit(k, { ease: (e) => numbers(e, 4) })),
  // Every row between the corners is drawn, and they are parts of the frame
  cornerPin: (v) => isBag(v) && listOf(v.keys, (k) => isNumber(k.at) && numbers(k.quad, 8, 100)) && Array.isArray(v.keys) && v.keys.length > 0,
  screen: (v) =>
    isBag(v) && ["phone", "window", "card"].includes(String(v.look)) && Array.isArray(v.keys) && v.keys.length > 0 && listOf(v.keys, (k) => has(k, "at", "x", "y", "scale", "turn", "tilt", "roll", "lookX", "lookY") && Number(k.scale) > 0 && Number(k.scale) <= 20) &&
    partsFit(v, { ratio: (x) => isNumber(x) && Number(x) >= 0.1 && Number(x) <= 10, shadow: isNumber, edge: isHex, backdrop: (b) => isHexPair(b) }),
  nest: (v) => isBag(v) && has(v, "x", "y", "ratio", "copies") && Number(v.copies) <= 12 && partsFit(v, { depths: (d) => numbers(d) }),
  window: (v) => numbers(v, 8),
  gradeOverride: isBag,
  motionBlur: isNumber,
  lumaSoft: isNumber,
  lutKeys: (v) => listOf(v, (k) => isTime(k.offsetUs) && typeof k.lutId === "string"),
  mask: (v) =>
    isBag(v) && typeof v.kind === "string" &&
    partsFit(v, { light: isNumber, pathKeyframes: (keys) => listOf(keys, (k) => isNumber(k.offsetUs) && listOf(k.points, (p) => has(p, "x", "y"))) }),
  motionRig: isBag,
  moment: (v) => isBag(v) && typeof v.id === "string" && isBag(v.before),
};
const TRANSITION_PARTS: Record<string, Check> = { params: (v) => isBag(v) && partsFit(v, { path: (path) => listOf(path, (p) => has(p, "x", "y")) }) };
const isFollow: Check = (v) => listOf(v, (f) => FOLLOWED.includes(String(f.value)) && MUSIC_PARTS.includes(String(f.part)) && isNumber(f.amount) && partsFit(f, { releaseUs: (r) => isNumber(r) && Number(r) > 0 }));
const EFFECT_PARTS: Record<string, Check> = { follow: isFollow, strength: (v) => listOf(v, (k) => has(k, "atUs", "value")), underGrade: (v) => typeof v === "boolean" };
const STICKER_PARTS: Record<string, Check> = {
  follow: isFollow,
  path: (v) => listOf(v, (p) => has(p, "at", "x", "y", "scale") && Math.abs(Number(p.scale)) <= 1000),
  colorHex: (v) => typeof v === "string",
  ui: (v) =>
    isBag(v) && CARD_LOOKS.includes(String(v.look)) &&
    partsFit(v, {
      values: (x) => numbers(x), size: (x) => numbers(x, 2), tilt: isNumber,
      lines: (l) => listOf(l, (x) => typeof x.text === "string" && isNumber(x.at) && partsFit(x, { done: isNumber })), command: (x) => typeof x === "string", footer: (x) => typeof x === "string",
      type: (x) => numbers(x, 2), press: isNumber, width: isNumber, keep: isNumber, clicks: (x) => numbers(x), cuts: (x) => numbers(x), land: (x) => numbers(x, 2), play: (x) => numbers(x, 2), levels: (x) => numbers(x),
      layers: (l) => listOf(l, (x) => typeof x.text === "string" && isNumber(x.at) && partsFit(x, { from: isNumber, to: isNumber, color: isHex })),
      count: (c) => isBag(c) && has(c, "from", "to") && partsFit(c, { start: isNumber, end: isNumber, prefix: (x) => typeof x === "string", suffix: (x) => typeof x === "string" }),
    }),
};
const LINE_PARTS: Record<string, Check> = {
  corners: (v) => numbers(v),
  sizes: (v) => numbers(v),
  tilts: (v) => numbers(v),
  rise: (v) => numbers(v),
  drift: (v) => numbers(v, 2),
  underline: (v) => numbers(v, 2),
  sides: texts,
  slam: (v) =>
    isBag(v) &&
    partsFit(v, {
      from: (x) => numbers(x, 2),
      pivot: (x) => numbers(x, 2),
      dim: (x) => numbers(x, 2),
      hide: (x) => numbers(x),
      flash: (x) => numbers(x),
      wave: (x) => isBag(x) && has(x, "amount", "period", "peak") && numbers(x.scale, 2),
    }),
  places: (v) => listOf(v, (p) => Array.isArray(p.corners) && p.corners.length > 0 && p.corners.every((c) => numbers(c, 9)) && partsFit(p, { face: (f) => listOf(f, (k) => isNumber(k.at) && typeof k.color === "string") })),
};
const TITLE_PARTS: Record<string, Check> = {
  follow: isFollow,
  pop: (v) => listOf(v, (line) => typeof line.text === "string" && has(line, "at", "x", "y", "size") && partsFit(line, LINE_PARTS)),
};
const VIDEO_PARTS: Record<string, Check> = {
  speech: (v) => isBag(v) && typeof v.language === "string" && listOf(v.words, (w) => typeof w.text === "string" && has(w, "startUs", "endUs")) && Array.isArray(v.words) && Array.isArray(v.pausesUs) && v.pausesUs.every((p) => numbers(p, 2)),
  faces: (v) => listOf(v, (f) => has(f, "atUs", "x", "y", "w", "h")),
  sceneCuts: (v) => isBag(v) && has(v, "startUs", "endUs") && numbers(v.cutsUs) && partsFit(v, { blank: (b) => listOf(b, (r) => range(r)) }), movement: (v) => isBag(v) && has(v, "startUs", "stepUs") && typeof v.values === "string",
};
const isBeatMap: Check = (v) => isBag(v) && isNumber(v.bpm) && ["beatsUs", "downbeatsUs", "energyCurve", "waveformPeaks"].every((key) => numbers(v[key]));

const BEAT_PARTS: Record<string, Check> = {
  music: (v) =>
    isBag(v) && isBag(v.curves) && Number(v.curves.stepMs) > 0 && ["loud", "low", "mid", "high"].every((key) => typeof (v.curves as Bag)[key] === "string") &&
    numbers(v.dropsUs) && listOf(v.hits, (h) => has(h, "atUs", "strength") && ["kick", "snare", "hat"].includes(String(h.band))) && listOf(v.sections, (s) => has(s, "startUs", "endUs", "energy")) &&
    partsFit(v, { found: (f) => isBag(f) && has(f, "bpm", "dropUs") && numbers(f.beatsUs) && numbers(f.downbeatsUs) }),
};

/** Brings an edit from a file or from the browser's database into the shape this version draws. Says what had to go */
export function repairDraft(damaged: unknown, keepPreviews = false): { draft: DraftDocument; notes: string[] } {
  const raw = withoutExtremes(damaged);
  if (!isBag(raw)) throw new Error("This project file has no edit in it.");
  const notes: string[] = [];
  const leftOut = (count: number, what: string) => {
    if (count) notes.push(`${count} ${what}${count > 1 ? "s" : ""} could not be read and ${count > 1 ? "were" : "was"} left out`);
  };
  let lost = 0;
  const cleaned = (item: Bag, parts: Record<string, Check>): Bag => {
    const copy = { ...item };
    for (const [key, usable] of Object.entries(parts)) {
      if ((copy[key] ?? null) === null || usable(copy[key])) continue;
      delete copy[key];
      lost++;
    }
    return copy;
  };
  const entries = (list: unknown, usable: (item: Bag) => boolean): Bag[] => {
    const good = bagsOf(list).filter(usable);
    if (Array.isArray(list)) lost += list.length - good.length;
    return good;
  };
  /** `known` gives the kind of an item this version cannot draw */
  const keep = (key: string, what: string, usable: (item: Bag) => boolean, unknownKind?: (item: Bag) => string | null) => {
    const all = Array.isArray(raw[key]) ? (raw[key] as unknown[]) : [];
    const strange = new Set<string>();
    const good = all.filter((item): item is Bag => {
      if (!isBag(item) || typeof item.id !== "string" || !usable(item)) return false;
      const kind = unknownKind?.(item) ?? null;
      if (kind !== null) strange.add(kind);
      return kind === null;
    });
    if (strange.size) notes.push(`Not known to this version of menoCuts and left out: ${what} ${[...strange].join(", ")}`);
    if (!strange.size) leftOut(all.length - good.length, what);
    return good;
  };
  const kindIn = (kinds: readonly string[], key = "kind") => (item: Bag) => (kinds.includes(String(item[key])) ? null : String(item[key]));
  const clip = (item: Bag) => typeof item.materialId === "string" && range(item.sourceRange) && range(item.targetRange);

  const draft = fit(raw, createEmptyDraft());
  if (!["16:9", "9:16", "1:1"].includes(draft.aspectRatio)) draft.aspectRatio = "16:9";
  if (!isNumber(draft.audioSettings.gainDb ?? 0) || Math.abs(draft.audioSettings.gainDb ?? 0) > 40) delete draft.audioSettings.gainDb;
  if (draft.fps < 1 || draft.fps > 240) draft.fps = 30;
  draft.activeAudioId = textOf(raw.activeAudioId) ?? null;
  draft.videoSegments = keep("videoSegments", "clip", clip).map((item) => {
    const trackIndex = item.trackIndex === 1 ? 1 : 0;
    const whole = fit({ ...cleaned(item, CLIP_PARTS), trackIndex }, {
      ...createDefaultSegmentFields(trackIndex),
      speed: 1,
      transitionIn: { kind: "none", durationUs: 0 },
    }) as unknown as DraftDocument["videoSegments"][number];
    if (!(TRANSITION_KINDS as readonly string[]).includes(whole.transitionIn.kind)) {
      notes.push(`Not known to this version of menoCuts and left out: transition ${whole.transitionIn.kind}`);
      whole.transitionIn = { kind: "none", durationUs: 0 };
    }
    whole.transitionIn = cleaned(whole.transitionIn as unknown as Bag, TRANSITION_PARTS) as unknown as typeof whole.transitionIn;
    whole.keyframes = entries(whole.keyframes, (k) => isTime(k.offsetUs)).map((k, i) =>
      fit(k, { id: `key-${i}`, scale: 1, xOffset: 0, yOffset: 0, rotationDeg: 0, opacity: 1 })
    ) as unknown as typeof whole.keyframes;
    return whole;
  });
  draft.audioSegments = keep("audioSegments", "sound", clip).map(
    (item) => fit(cleaned(item, { underVoiceDb: isNumber }), createDefaultAudioSegment(String(item.id), String(item.materialId), 0, 0)) as DraftDocument["audioSegments"][number]
  );
  draft.effects = keep("effects", "effect", range, kindIn(EFFECT_KINDS)).map((item, i) =>
    fit(cleaned(item, EFFECT_PARTS), { name: String(item.kind), enabled: true, zOrder: i, beatReactive: false, intensity: 1, speed: 1 })
  ) as unknown as DraftDocument["effects"];
  draft.stickers = keep("stickers", "sticker", range, kindIn(STICKER_KINDS)).map((item) =>
    fit(cleaned(item, STICKER_PARTS), { name: String(item.kind), xPercent: 50, yPercent: 50, scale: 1, opacity: 1, labelText: "" })
  ) as unknown as DraftDocument["stickers"];
  draft.captions = keep("captions", "text", (t) => Array.isArray(t.words) && range(t), kindIn(CAPTION_STYLES, "style")).map((item) => ({
    ...fit(cleaned(item, TITLE_PARTS), { yPercent: 50, fontSizePx: 48 }),
    words: entries(item.words, (w) => typeof w.text === "string").map((w) => fit(w, { startUs: 0, endUs: item.durationUs })),
  })) as unknown as DraftDocument["captions"];
  draft.markers = keep("markers", "marker", (m) => isTime(m.timeUs)).map((item) => fit(item, { label: "", color: "#fe1f20" })) as unknown as DraftDocument["markers"];

  const isFocus: Check = (v) => isBag(v) && has(v, "x", "y") && Number(v.x) >= 0 && Number(v.x) <= 1 && Number(v.y) >= 0 && Number(v.y) <= 1;
  const { director } = raw;
  if (director !== undefined && !(isBag(director) && listOf(director.shots, (s) => typeof s.mediaId === "string" && isTime(s.startUs) && isTime(s.endUs)) && (director.plan === undefined || (isBag(director.plan) && typeof director.plan.idea === "string")))) {
    delete draft.director;
    lost++;
  } else if (draft.director) {
    draft.director.shots = draft.director.shots.map((s) => cleaned(s as unknown as Bag, { focus: isFocus }) as unknown as typeof s);
  }

  const isTalk = (v: unknown) =>
    isBag(v) && (CAPTION_STYLES as readonly string[]).includes(String(v.style)) && has(v, "mostWords", "yPercent", "fontSizePx") && Array.isArray(v.keywords) && v.keywords.every((k) => typeof k === "string");
  if (raw.talk !== undefined && !isTalk(raw.talk)) {
    delete draft.talk;
    lost++;
  }

  if (!isTime(raw.durationUs) || raw.durationUs < 0) {
    const clips = [...draft.videoSegments, ...draft.audioSegments].map((s) => s.targetRange);
    draft.durationUs = [...clips, ...draft.captions, ...draft.effects, ...draft.stickers].reduce((end, x) => Math.max(end, x.startUs + x.durationUs), 0);
  }

  const materials = isBag(raw.materials) ? raw.materials : {};
  const media = (key: string) => bagsOf(materials[key]).filter((m) => typeof m.id === "string" && isTime(m.durationUs));
  draft.materials = {
    videos: media("videos").map((m) => fit(cleaned(m, VIDEO_PARTS), { name: "Clip", kind: "video", width: 1920, height: 1080, accentHex: "#373e51" })) as unknown as DraftDocument["materials"]["videos"],
    // Without its beats a sound is left out here, and they are found again when its file is loaded
    audios: media("audios").filter((m) => isBeatMap(m.beatMap)).map((m) => fit({ ...m, beatMap: cleaned(m.beatMap as Bag, BEAT_PARTS) }, { name: "Sound", kind: "uploaded" })) as unknown as DraftDocument["materials"]["audios"],
  };
  // A file from somebody else must not make this page load something from another site
  draft.materials = portableDraft(draft, keepPreviews).materials;
  leftOut(lost, "setting");
  return { draft, notes: [...new Set(notes)] };
}

/** Projects an agent saved as version 1 name every file by its place on the computer */
export function fromAgentProject(old: AgentProject): Omit<ProjectFile, "draft"> & { draft: unknown } {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    savedAt: "",
    draft: old.draft,
    media: Object.entries(old.files ?? {}).map(([id, path]) => ({ id, file: baseName(path), size: 0, print: "", path })),
    luts: Object.entries(old.luts ?? {}).map(([id, path]) => ({ id, name: id.replace(/^cube:/, ""), size: 0, path })),
    fonts: Object.entries(old.fonts ?? {}).map(([name, path]) => ({ name, path })),
  };
}

export function readProjectFile(content: unknown): { project: ProjectFile; notes: string[] } {
  let raw = content;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw.replace(/^\ufeff/, ""));
    } catch {
      throw new Error("This is not a menoCuts project file.");
    }
  }
  if (!isBag(raw)) throw new Error("This is not a menoCuts project file.");
  if (raw.format === "menocuts-agent-project") raw = fromAgentProject(raw as unknown as AgentProject);
  if (!isBag(raw) || raw.format !== PROJECT_FORMAT) throw new Error("This is not a menoCuts project file.");
  if (typeof raw.version !== "number" || raw.version > PROJECT_VERSION) {
    throw new Error("This project was saved with a newer menoCuts. Reload the page to get the newest version, then open it again.");
  }
  const { draft, notes } = repairDraft(raw.draft);
  return {
    project: {
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      savedAt: textOf(raw.savedAt) ?? "",
      draft,
      media: bagsOf(raw.media).flatMap((m) => {
        const id = textOf(m.id);
        const file = textOf(m.file);
        const [path, data] = [textOf(m.path), textOf(m.data)];
        return id && file ? [{ id, file: baseName(file), size: isNumber(m.size) ? m.size : 0, print: textOf(m.print) ?? "", ...(path && { path }), ...(data && { data }) }] : [];
      }),
      luts: bagsOf(raw.luts).flatMap((l) => {
        const id = textOf(l.id);
        return id ? [{ id, name: textOf(l.name) ?? id, size: isNumber(l.size) ? l.size : 0, data: textOf(l.data), path: textOf(l.path) }] : [];
      }),
      fonts: bagsOf(raw.fonts).flatMap((f) => (textOf(f.name) ? [{ name: String(f.name), path: textOf(f.path) }] : [])),
    },
    notes,
  };
}
