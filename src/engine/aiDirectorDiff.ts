import { secondsLabel } from "./aiDirectorGrid";
import type { DraftDocument, VideoSegment } from "./types";

/** What a staged draft would add, change or remove, in words the drawer can list. */

export interface DiffRow {
  change: "add" | "remove" | "change";
  label: string;
  atUs?: number;
  before?: string;
  after?: string;
}

export interface DiffSection {
  title: string;
  rows: DiffRow[];
}

type Fields = Record<string, string>;
interface Item {
  id: string;
  label: string;
  atUs?: number;
  fields: Fields;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const value = (v: unknown) => (typeof v === "number" ? String(Math.round(v * 100) / 100) : Array.isArray(v) ? v.join(", ") : String(v));

function compare(title: string, before: Item[], after: Item[]): DiffSection | null {
  const rows: DiffRow[] = [];
  const old = new Map(before.map((i) => [i.id, i]));
  for (const item of after) {
    const prev = old.get(item.id);
    old.delete(item.id);
    const summary = Object.values(item.fields).filter(Boolean).join(", ");
    if (!prev) {
      rows.push({ change: "add", label: item.label, atUs: item.atUs, after: summary });
      continue;
    }
    const keys = [...new Set([...Object.keys(prev.fields), ...Object.keys(item.fields)])].filter(
      (k) => (prev.fields[k] ?? "") !== (item.fields[k] ?? "")
    );
    if (keys.length) {
      rows.push({
        change: "change",
        label: item.label,
        atUs: item.atUs,
        before: keys.map((k) => `${k} ${prev.fields[k] || "none"}`).join(", "),
        after: keys.map((k) => `${k} ${item.fields[k] || "none"}`).join(", "),
      });
    }
  }
  for (const gone of old.values()) {
    rows.push({ change: "remove", label: gone.label, atUs: gone.atUs, before: Object.values(gone.fields).filter(Boolean).join(", ") });
  }
  rows.sort((a, b) => (a.atUs ?? 0) - (b.atUs ?? 0));
  return rows.length ? { title, rows } : null;
}

function clips(d: DraftDocument): Item[] {
  const name = (s: VideoSegment) => d.materials.videos.find((m) => m.id === s.materialId)?.name ?? "clip";
  return d.videoSegments.map((s) => ({
    id: s.id,
    label: name(s),
    atUs: s.targetRange.startUs,
    fields: {
      start: secondsLabel(s.targetRange.startUs),
      length: secondsLabel(s.targetRange.durationUs),
      source: `${secondsLabel(s.sourceRange.startUs)} +${secondsLabel(s.sourceRange.durationUs)}`,
      transition: s.transitionIn.kind === "none" ? "" : `${s.transitionIn.kind} ${secondsLabel(s.transitionIn.durationUs)}`,
      ramp: s.speedCurve === "none" ? "" : s.speedCurve,
      rig: s.motionRig ? `${s.motionRig.inPreset}/${s.motionRig.outPreset}` : "",
      mask: s.mask && s.mask.kind !== "none" ? `${s.mask.kind}${s.mask.matteMaterialId ? "" : " (no matte yet)"}` : "",
      lut: s.lutOverride ?? "",
    },
  }));
}

export function diffDrafts(before: DraftDocument, after: DraftDocument): DiffSection[] {
  const flat = (title: string, a: object, b: object): DiffSection | null => {
    const rows: DiffRow[] = [];
    for (const key of Object.keys(b) as Array<keyof typeof b>) {
      const x = value((a as typeof b)[key]);
      const y = value(b[key]);
      if (x !== y) rows.push({ change: "change", label: String(key), before: x, after: y });
    }
    return rows.length ? { title, rows } : null;
  };
  const timed = <T extends { id: string; startUs: number; durationUs: number }>(
    list: T[],
    label: (i: T) => string,
    extra: (i: T) => Fields
  ): Item[] =>
    list.map((i) => ({
      id: i.id,
      label: label(i),
      atUs: i.startUs,
      fields: { start: secondsLabel(i.startUs), length: secondsLabel(i.durationUs), ...extra(i) },
    }));
  const effects = (d: DraftDocument) =>
    timed(d.effects, (e) => e.name, (e) => ({ strength: pct(e.intensity) }));
  const stickers = (d: DraftDocument) =>
    timed(d.stickers, (s) => (s.kind === "behind-text" ? `Behind text “${s.labelText}”` : s.name), (s) => ({
      opens: s.snapOpenAtUs === undefined ? "" : secondsLabel(s.snapOpenAtUs),
      text: s.kind === "behind-text" ? s.labelText : "",
    }));
  const captions = (d: DraftDocument) =>
    timed(d.captions, (c) => `“${c.words.map((w) => w.text).join(" ")}”`, (c) => ({ style: c.style }));

  return [
    compare("Clips and cuts", clips(before), clips(after)),
    compare("Effects", effects(before), effects(after)),
    compare("Overlays", stickers(before), stickers(after)),
    compare("Captions", captions(before), captions(after)),
    flat("Grade", before.colorGrade, after.colorGrade),
    flat("Color wheels", before.colorWheels, after.colorWheels),
    flat("Audio", before.audioSettings, after.audioSettings),
    before.durationUs === after.durationUs
      ? null
      : { title: "Timeline", rows: [{ change: "change" as const, label: "duration", before: secondsLabel(before.durationUs), after: secondsLabel(after.durationUs) }] },
  ].filter((s): s is DiffSection => s !== null);
}
