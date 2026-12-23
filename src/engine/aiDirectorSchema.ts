import { EFFECT_CATALOG } from "./aiDirectorCatalog";
import { nearest, secondsLabel } from "./aiDirectorGrid";
import {
  BUILT_IN_LUT_IDS,
  CAPTION_STYLES,
  EFFECT_KINDS,
  MASK_BG_MODES,
  RIG_IN_PRESETS,
  RIG_OUT_PRESETS,
  SPEED_CURVES,
  STICKER_KINDS,
  TRANSITION_KINDS,
} from "./catalog";
import { sanitizeSpeedGraph } from "./speedCurves";
import { US_PER_SEC, type EditOp } from "./types";

/**
 * Validate and repair EditOps from any source (LLM, local compiler, client). Pure, so the
 * route and the browser run the same rules. Anything that reaches applyEditOps is in range.
 */

export interface SchemaContext {
  durationUs: number;
  beatsUs?: number[];
  segmentIds?: string[];
}

export interface ValidationResult {
  ops: EditOp[];
  /** Values that were clamped or renamed */
  repairs: string[];
  /** Values or ops that had to be dropped */
  errors: string[];
}

export const BEAT_FX = ["deep-glow", "s-shake", "cinema-bars", "optical-flare", "beat-dip"] as const;
export type BeatFx = (typeof BEAT_FX)[number];

export const OP_NAMES: Record<EditOp["op"], true> = {
  set_color_grade: true, set_lut: true, set_wheels: true, add_effect: true, clear_effects: true,
  sync_cuts_to_beats: true, set_transitions: true, set_audio_eq: true, set_captions_style: true,
  generate_captions: true, add_sticker: true, set_speed_curve: true, set_motion_rig: true,
  apply_roto_mask: true, add_kinetic_caption: true, add_beat_fx: true, auto_edit_amv: true,
};

const MAX_OPS = 60;
const MAX_US = 3600 * US_PER_SEC;
const SNAP_US = 130_000;

const ALIASES: Record<string, string> = {
  beatdip: "beat-dip", blackout: "beat-dip", beatblackoutfx: "beat-dip", flare: "optical-flare",
  lensflare: "optical-flare", letterbox: "cinema-bars", cinematicbars: "cinema-bars", shake: "s-shake",
  glow: "deep-glow", twixtor: "xenoz-twixtor", velocity: "xenoz-twixtor", slomo: "bullet",
  maskwipe: "mask-slash-wipe", slashwipe: "mask-slash-wipe", iriswipe: "mask-iris-dive",
  maskiris: "mask-iris-dive", lumawipe: "mask-luma-matte", lumamatte: "mask-luma-matte",
  dissolve: "cross-dissolve", crossfade: "cross-dissolve", whip: "whip-pan", hardcut: "none", cut: "none",
  tealorange: "teal-orange", tealandorange: "teal-orange", monochrome: "noir-mono",
  captions: "generate_captions", autoedit: "auto_edit_amv", settransition: "set_transitions",
  syncbeats: "sync_cuts_to_beats", rotomask: "apply_roto_mask", addcaption: "add_kinetic_caption",
  beatfx: "add_beat_fx", speedramp: "set_speed_curve", colorgrade: "set_color_grade",
};

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** Exact, then punctuation-insensitive, then alias, then a small typo. */
export function matchName<T extends string>(value: unknown, list: readonly T[]): T | null {
  if (typeof value !== "string" || value.length > 60) return null;
  if ((list as readonly string[]).includes(value)) return value as T;
  const key = squash(value);
  if (!key) return null;
  const same = list.find((v) => squash(v) === key);
  if (same) return same;
  const alias = ALIASES[key];
  if (alias && (list as readonly string[]).includes(alias)) return alias as T;
  if (key.length < 5) return null;
  const close = list.filter((v) => editDistance(squash(v), key) <= (key.length > 9 ? 2 : 1));
  return close.length === 1 ? close[0] : null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Field readers that record what they had to change. */
function reader(src: Obj, label: string, out: Obj, repairs: string[], errors: string[]) {
  const num = (key: string, min: number, max: number, integer = false) => {
    const raw = src[key];
    if (raw === undefined || raw === null) return;
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
    if (!Number.isFinite(n)) {
      errors.push(`${label}.${key} is not a number`);
      return;
    }
    let v = Math.max(min, Math.min(max, n));
    if (integer) v = Math.round(v);
    if (v !== n && !(integer && Math.abs(v - n) < 1)) repairs.push(`${label}.${key}: ${n} clamped to ${v}`);
    else if (typeof raw !== "number") repairs.push(`${label}.${key}: converted text to a number`);
    out[key] = v;
  };
  const pick = <T extends string>(key: string, list: readonly T[]) => {
    const raw = src[key];
    if (raw === undefined || raw === null) return;
    const hit = matchName(raw, list);
    if (hit === null) errors.push(`${label}.${key}: unknown value "${String(raw).slice(0, 40)}"`);
    else {
      if (hit !== raw) repairs.push(`${label}.${key}: "${String(raw).slice(0, 40)}" read as "${hit}"`);
      out[key] = hit;
    }
  };
  const flag = (key: string) => {
    const raw = src[key];
    if (typeof raw === "boolean") out[key] = raw;
    else if (raw === "true" || raw === "false") out[key] = raw === "true";
    else if (raw !== undefined && raw !== null) errors.push(`${label}.${key} is not a boolean`);
  };
  const text = (key: string, max = 80) => {
    const raw = src[key];
    if (typeof raw !== "string") return;
    const clean = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
    if (clean) out[key] = clean;
  };
  const color = (key: string) => {
    const raw = src[key];
    if (typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw)) out[key] = raw;
    else if (raw !== undefined && raw !== null) errors.push(`${label}.${key} is not a #rrggbb colour`);
  };
  const time = (key: string, min = 0) => num(key, min, MAX_US, true);
  return { num, pick, flag, text, color, time };
}

function readTarget(src: Obj, out: Obj, label: string, ctx: SchemaContext, repairs: string[], errors: string[]): boolean {
  const r = reader(src, label, out, repairs, errors);
  r.time("startUs");
  r.time("endUs");
  r.flag("all");
  if (Array.isArray(src.segmentIds)) {
    const asked = src.segmentIds.filter((v): v is string => typeof v === "string").slice(0, 400);
    const known = ctx.segmentIds ? asked.filter((id) => ctx.segmentIds!.includes(id)) : asked;
    if (known.length < asked.length) errors.push(`${label}.segmentIds: ${asked.length - known.length} unknown id(s)`);
    // An explicit selection that matches nothing must not widen into "every clip"
    if (asked.length > 0 && known.length === 0) return false;
    if (known.length > 0) out.segmentIds = known;
  }
  return true;
}

function readParams(raw: unknown, label: string, repairs: string[], errors: string[]): Obj | undefined {
  if (!isObj(raw)) return undefined;
  const out: Obj = {};
  const r = reader(raw, label, out, repairs, errors);
  r.num("centerX", 0, 1);
  r.num("centerY", 0, 1);
  r.num("angleDeg", -360, 360);
  r.num("feather", 0, 1);
  r.num("prism", 0, 1);
  if (Array.isArray(raw.path)) {
    const points = raw.path.slice(0, 16).flatMap((p) => {
      if (!isObj(p) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return [];
      const pt: Obj = {};
      const pr = reader(p, `${label}.path`, pt, repairs, errors);
      pr.num("x", 0, 1);
      pr.num("y", 0, 1);
      for (const k of ["inX", "inY", "outX", "outY"]) pr.num(k, -1, 1);
      return [pt];
    });
    if (points.length >= 3) out.path = points;
    else errors.push(`${label}.path needs at least 3 points`);
  }
  return Object.keys(out).length ? out : undefined;
}

function readWords(raw: unknown): Array<{ text: string; accent?: boolean }> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 16).flatMap((w) => {
    const text = typeof w === "string" ? w : isObj(w) && typeof w.text === "string" ? w.text : "";
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!clean) return [];
    return [isObj(w) && w.accent === true ? { text: clean, accent: true } : { text: clean }];
  });
}

/** Returns null when the op cannot be made usable. */
function readPayload(
  op: EditOp["op"],
  src: Obj,
  ctx: SchemaContext,
  repairs: string[],
  errors: string[]
): Obj | null {
  const out: Obj = {};
  const r = reader(src, op, out, repairs, errors);
  const snap = (key: string) => {
    const t = out[key];
    if (typeof t !== "number" || !ctx.beatsUs?.length) return;
    const beat = nearest(ctx.beatsUs, t);
    if (beat !== t && Math.abs(beat - t) <= SNAP_US) {
      out[key] = beat;
      repairs.push(`${op}.${key}: ${secondsLabel(t)} snapped to the beat at ${secondsLabel(beat)}`);
    }
  };

  switch (op) {
    case "set_color_grade": {
      for (const k of ["brightness", "contrast", "saturation", "temperature", "tint", "highlights", "shadows", "whites", "blacks"]) r.num(k, -1, 1);
      for (const k of ["fade", "vignette", "grain"]) r.num(k, 0, 1);
      return Object.keys(out).length ? out : null;
    }
    case "set_lut": {
      r.pick("lutId", BUILT_IN_LUT_IDS);
      r.num("lutIntensity", 0, 1);
      if (!out.lutId) return null;
      return readTarget(src, out, op, ctx, repairs, errors) ? out : null;
    }
    case "set_wheels": {
      for (const [k, lo, hi] of [["lift", -0.5, 0.5], ["gamma", 0.3, 3], ["gain", 0, 3]] as const) {
        const v = src[k];
        if (v === undefined) continue;
        if (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n))) {
          out[k] = v.map((n) => Math.max(lo, Math.min(hi, n as number)));
        } else errors.push(`${op}.${k} must be three numbers`);
      }
      r.num("lumaMix", 0, 1);
      return Object.keys(out).length ? out : null;
    }
    case "clear_effects":
      return out;
    case "add_effect": {
      r.pick("kind", EFFECT_KINDS);
      if (!out.kind) return null;
      r.num("intensity", 0, 1);
      r.num("speed", 0.1, 3);
      r.flag("beatReactive");
      r.time("startUs");
      r.time("durationUs", 30_000);
      return out;
    }
    case "add_sticker": {
      r.pick("kind", STICKER_KINDS);
      if (!out.kind) return null;
      r.time("startUs");
      r.time("durationUs", 60_000);
      r.num("xPercent", 0, 100);
      r.num("yPercent", 0, 100);
      r.num("scale", 0.3, 2.5);
      r.num("opacity", 0, 1);
      r.text("labelText", 60);
      r.pick("layer", ["top", "behind-subject"] as const);
      r.color("colorHex");
      r.time("snapOpenAtUs");
      snap("snapOpenAtUs");
      return out;
    }
    case "set_speed_curve": {
      r.pick("curve", SPEED_CURVES);
      r.num("speedMultiplier", 0.1, 8);
      if (Array.isArray(src.speedGraph)) {
        const graph = sanitizeSpeedGraph(src.speedGraph as never);
        if (graph) out.speedGraph = graph;
        else errors.push(`${op}.speedGraph needs at least two {u, rate} keys`);
      }
      if (out.curve === "custom" && !out.speedGraph) return null;
      if (!out.curve && out.speedGraph) out.curve = "custom";
      if (!out.curve && out.speedMultiplier === undefined) return null;
      return readTarget(src, out, op, ctx, repairs, errors) ? out : null;
    }
    case "set_motion_rig": {
      r.pick("inPreset", RIG_IN_PRESETS);
      r.pick("outPreset", RIG_OUT_PRESETS);
      r.num("inDurSec", 0.05, 3);
      r.num("outDurSec", 0.05, 3);
      r.num("anchorX", 0, 1);
      r.num("anchorY", 0, 1);
      r.num("secondaryScale", -0.5, 0.5);
      r.num("circularShake", 0, 1);
      r.num("swingDeg", 0, 10);
      r.num("swingFreqHz", 0.1, 8);
      r.num("velocityBlur", 0, 2);
      if (Object.keys(out).length === 0) return null;
      return readTarget(src, out, op, ctx, repairs, errors) ? out : null;
    }
    case "apply_roto_mask": {
      r.pick("bgMode", MASK_BG_MODES);
      r.num("rimGlow", 0, 1);
      r.color("rimColor");
      r.num("feather", 0, 1);
      r.text("behindText", 40);
      if (typeof out.behindText === "string") {
        out.behindText = (out.behindText as string).replace(/^BEHIND:\s*/i, "");
        if (!out.behindText) delete out.behindText;
      }
      r.color("colorHex");
      return readTarget(src, out, op, ctx, repairs, errors) ? out : null;
    }
    case "add_kinetic_caption": {
      let words = readWords(src.words);
      r.text("text", 160);
      if (!words.length && typeof out.text === "string") words = readWords((out.text as string).split(/\s+/));
      delete out.text;
      if (!words.length) {
        errors.push(`${op} has no text`);
        return null;
      }
      const accents = readWords(src.accentWords).map((w) => squash(w.text));
      out.words = words.map((w) => (accents.includes(squash(w.text)) ? { ...w, accent: true } : w));
      r.pick("style", CAPTION_STYLES);
      r.time("startUs");
      r.time("durationUs", 200_000);
      r.num("xPercent", 0, 100);
      r.num("yPercent", 0, 100);
      r.num("fontSizePx", 16, 220);
      r.flag("behindSubject");
      return out;
    }
    case "add_beat_fx": {
      // Accept the pasted-spec spelling ({type:"BEAT_DIP"}) as well
      const fx = matchName(src.fx ?? src.kind ?? src.type, BEAT_FX);
      if (!fx) {
        errors.push(`${op}.fx: expected one of ${BEAT_FX.join(", ")}`);
        return null;
      }
      out.fx = fx;
      r.time("atUs");
      snap("atUs");
      r.time("startUs");
      snap("startUs");
      r.time("durationUs", 30_000);
      if (Array.isArray(src.times)) {
        const times = src.times.slice(0, 64).filter((t): t is number => Number.isFinite(t));
        out.times = times.map((t) => {
          const c = Math.max(0, Math.min(MAX_US, Math.round(t)));
          const beat = ctx.beatsUs?.length ? nearest(ctx.beatsUs, c) : c;
          return Math.abs(beat - c) <= SNAP_US ? beat : c;
        });
      }
      r.num("intensity", 0, 1);
      r.num("xPercent", 0, 100);
      r.num("yPercent", 0, 100);
      r.num("scale", 0.3, 2.5);
      r.color("colorHex");
      r.text("labelText", 40);
      r.time("snapOpenAtUs");
      snap("snapOpenAtUs");
      return out;
    }
    case "set_transitions": {
      r.pick("kind", TRANSITION_KINDS);
      r.num("durationUs", 0, 2 * US_PER_SEC, true);
      const params = readParams(src.params, op, repairs, errors);
      if (params) out.params = params;
      if (Array.isArray(src.cuts)) {
        const cuts = src.cuts.slice(0, 100).flatMap((c) => {
          if (!isObj(c)) return [];
          const cut: Obj = {};
          const cr = reader(c, `${op}.cuts`, cut, repairs, errors);
          cr.time("atUs");
          cr.pick("kind", TRANSITION_KINDS);
          cr.num("durationUs", 0, 2 * US_PER_SEC, true);
          cr.flag("createCut");
          const p = readParams(c.params, `${op}.cuts.params`, repairs, errors);
          if (p) cut.params = p;
          return typeof cut.atUs === "number" && cut.kind ? [cut] : [];
        });
        if (cuts.length) out.cuts = cuts;
      }
      if (!out.cuts && !out.kind) return null;
      return readTarget(src, out, op, ctx, repairs, errors) ? out : null;
    }
    case "sync_cuts_to_beats": {
      r.pick("transition", TRANSITION_KINDS);
      r.num("gear", 1, 4, true);
      if (out.gear === 3) out.gear = 4;
      return out;
    }
    case "set_audio_eq": {
      for (const k of ["bassDb", "midDb", "trebleDb"]) r.num(k, -12, 12);
      r.num("volume", 0, 2);
      r.flag("limiterEnabled");
      return Object.keys(out).length ? out : null;
    }
    case "set_captions_style": {
      r.pick("style", CAPTION_STYLES);
      return out.style ? out : null;
    }
    case "generate_captions": {
      r.pick("style", CAPTION_STYLES);
      if (Array.isArray(src.lines)) {
        const lines = src.lines.filter((l): l is string => typeof l === "string" && !!l.trim()).slice(0, 40);
        if (lines.length) out.lines = lines.map((l) => l.trim().slice(0, 120));
      }
      return out;
    }
    case "auto_edit_amv": {
      r.text("title", 48);
      r.text("heroText", 24);
      r.text("dropText", 24);
      r.text("outroText", 48);
      r.pick("lutId", BUILT_IN_LUT_IDS);
      r.num("lutIntensity", 0, 1);
      r.num("cutGear", 1, 4, true);
      r.time("durationUs", US_PER_SEC);
      for (const k of ["letterbox", "twixtor", "maskTransitions", "flares", "beatDips", "behindText", "captions", "recut"]) r.flag(k);
      return out;
    }
  }
}

export function validateOps(input: unknown, ctx: SchemaContext): ValidationResult {
  const repairs: string[] = [];
  const errors: string[] = [];
  const ops: EditOp[] = [];
  const list = Array.isArray(input) ? input : [];
  if (!Array.isArray(input)) errors.push("ops is not an array");
  if (list.length > MAX_OPS) errors.push(`only the first ${MAX_OPS} ops are used`);

  const names = Object.keys(OP_NAMES) as EditOp["op"][];
  let createsClips = false;
  for (const item of list.slice(0, MAX_OPS)) {
    if (!isObj(item)) {
      errors.push("an op is not an object");
      continue;
    }
    const op = matchName(item.op, names);
    if (!op) {
      errors.push(`unknown op "${String(item.op).slice(0, 40)}"`);
      continue;
    }
    if (op !== item.op) repairs.push(`op "${String(item.op).slice(0, 40)}" read as "${op}"`);
    // Some models put the fields beside "op" instead of inside "payload"
    const rest: Obj = { ...item };
    delete rest.op;
    delete rest.summary;
    delete rest.payload;
    const src = isObj(item.payload) ? item.payload : rest;
    // Re-cutting ops mint clip ids that later ops may name
    const opCtx = createsClips ? { ...ctx, segmentIds: undefined } : ctx;
    const payload = readPayload(op, src, opCtx, repairs, errors);
    if (!payload) {
      errors.push(`dropped ${op}: nothing usable in its payload`);
      continue;
    }
    if (op === "auto_edit_amv" || op === "sync_cuts_to_beats") createsClips = true;
    const summary =
      typeof item.summary === "string" && item.summary.trim()
        ? item.summary.trim().slice(0, 200)
        : describeOp(op, payload);
    ops.push({ op, summary, payload });
  }
  return { ops, repairs, errors };
}

export function describeOp(op: EditOp["op"], p: Obj): string {
  const what =
    op === "add_effect" || op === "add_sticker"
      ? (EFFECT_CATALOG.find((e) => e.kind === p.kind)?.name ?? String(p.kind))
      : String(p.fx ?? p.kind ?? p.curve ?? p.lutId ?? p.style ?? p.transition ?? p.behindText ?? "");
  const at = typeof p.atUs === "number" ? ` at ${secondsLabel(p.atUs)}` : "";
  return `${op.replace(/_/g, " ")}${what ? `: ${what}` : ""}${at}`;
}
