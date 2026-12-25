import { isCraftedEdit, RECUT_WORDS } from "./aiDirectorEnhance";
import { applyEditOps } from "./aiDirectorApply";
import { hashText, nearest, secondsLabel, timelineBeats, timelineEndUs } from "./aiDirectorGrid";
import { validateOps } from "./aiDirectorSchema";
import {
  US_PER_SEC,
  type CaptionStylePreset,
  type DraftDocument,
  type EditOp,
  type ShadowDraftProposal,
  type TransitionKind,
} from "./types";

/**
 * Deterministic prompt compiler, used when no model is configured or a model fails.
 * Full-edit briefs become auto_edit_amv; commands are read clause by clause and appended
 * to whatever is already staged; anything else falls through to the look recipes.
 */

export interface CompiledOps {
  /** The complete staged list: previous ops plus (or replaced by) the new ones */
  ops: EditOp[];
  notes: string[];
  recognized: boolean;
}

const STYLE_LUTS: Array<[RegExp, string, string]> = [
  [/cozy|cosy|christmas|candle/, "mood-cozy", "Cozy Winter"],
  [/zyper|steel.?gold|to.?be.?hero/, "zyper-steel", "Zyper Steel & Gold"],
  [/filmic/, "zyper-filmic", "Zyper Filmic"],
  [/molob|sukuna|bloody.?mary|dark.?cinema/, "molob-noir", "Molob Noir"],
  [/neptun|cobalt/, "neptun-cobalt", "Neptun Cobalt"],
  [/blubz|ichigo|molten/, "blubz-molten", "Blubz Molten"],
  [/winter|frost|marin/, "winter-frost", "Winter Frost"],
  [/nostalgi|memor(y|ies)|bittersweet/, "mood-nostalgia", "Golden Memory"],
  [/heartbreak|melanchol|\bsad\b|lonely|\brain(y|ing)?\b/, "mood-heartbreak", "Rainy Heartbreak"],
  [/adrenaline/, "mood-adrenaline", "Adrenaline"],
  [/dream|ethereal|magical/, "mood-dream", "Daydream"],
  [/villain|sinister/, "mood-shadow", "Deep Shadow"],
  [/emerald|mint|apothecary|maomao|rztrc/, "rztrc-emerald", "Rztrc Emerald"],
  [/indigo/, "rztrc-indigo", "Rztrc Indigo"],
  [/xenoz|obsidian|solo.?leveling/, "xenoz-obsidian", "Xenoz Obsidian"],
  [/teal|orange|blockbuster/, "teal-orange", "Teal & Ember"],
  [/noir|black.?and.?white|monochrome|b&w/, "noir-mono", "Tri-X Noir"],
  [/neon|tokyo|cyber/, "tokyo-night", "Midnight Neon"],
  [/warm|kodak/, "kodak-warm", "Warm 2383"],
  [/golden|sunset/, "golden-hour", "Golden Sunset"],
];

/** Longest phrases first, so "mask wipe" is not read as a plain wipe. */
const TRANSITION_WORDS: Array<[RegExp, TransitionKind]> = [
  [/(mask )?iris( dive)?/, "mask-iris-dive"],
  [/luma( matte| wipe)?/, "mask-luma-matte"],
  [/foreground wipe/, "mask-foreground-wipe"],
  [/(mask )?path( reveal)?|shape (mask|reveal)/, "mask-path-reveal"],
  [/slash( wipe)?|mask(ing)?[ -](wipe|transition)s?/, "mask-slash-wipe"],
  [/whip.?out|white.?out/, "whip-whiteout"],
  [/whip( pan)?/, "whip-pan"],
  [/eye zoom|zoom punch transition/, "eye-zoom-punch"],
  [/tile( zoom)?/, "tile-zoom-warp"],
  [/tunnel/, "tunnel-warp"],
  [/film burn/, "film-burn"],
  [/glitch (wipe|transition|cut)/, "glitch-wipe"],
  [/flash (cut|transition)/, "flash-cut"],
  [/cross.?(dissolve|fade)|dissolve/, "cross-dissolve"],
  [/dip to black|black fade/, "dip-black"],
  [/hard cut/, "none"],
];

interface Acts {
  drop1: number;
  drop2: number | null;
  outro: number | null;
  end: number;
}

function actsOf(draft: DraftDocument): Acts {
  const grid = timelineBeats(draft);
  const mark = (id: string) => draft.markers.find((m) => m.id === `ai-mk-${id}`)?.timeUs ?? null;
  const end = timelineEndUs(draft);
  const drop = grid.dropUs ?? grid.beatsUs[Math.floor(grid.beatsUs.length * 0.3)] ?? 0;
  return { drop1: mark("drop1") ?? nearest(grid.beatsUs, drop), drop2: mark("drop2"), outro: mark("outro"), end };
}

/** The part of the edit a clause names, or null when it names none. */
function rangeIn(clause: string, acts: Acts): { startUs: number; endUs: number; name: string } | null {
  const stop = acts.outro ?? acts.end;
  if (/drop ?2(?![\d.]|\s*(?:x\b|×|times))|second drop|climax/.test(clause)) return { startUs: acts.drop2 ?? acts.drop1, endUs: stop, name: "drop 2" };
  if (/\bintro\b|opening|opener/.test(clause)) return { startUs: 0, endUs: acts.drop1 || stop, name: "intro" };
  if (/\boutro\b|ending/.test(clause)) return { startUs: acts.outro ?? Math.round(acts.end * 0.8), endUs: acts.end, name: "outro" };
  if (/\bdrop\b|chorus/.test(clause)) return { startUs: acts.drop1, endUs: stop, name: "drop" };
  return null;
}

export function timeIn(text: string): number | null {
  const clock = text.match(/(?:\bat|@|around|near)\s+(\d+):(\d{2}(?:\.\d+)?)/i);
  if (clock) return Math.round((Number(clock[1]) * 60 + Number(clock[2])) * US_PER_SEC);
  const plain = text.match(/(?:\bat|@|around|near)\s+(\d+(?:\.\d+)?)\s*(?:s\b|secs?\b|seconds?\b|(?![\d.:x]|\s*fps))/i);
  return plain ? Math.round(Number(plain[1]) * US_PER_SEC) : null;
}

const quoted = (text: string) => text.match(/["“]([^"”]{1,80})["”]|(?:^|\s)'([^']{1,80})'(?=$|[\s.,!])/)?.slice(1).find(Boolean);

const GENERIC_TEXT = /^(?:(?:a|an|the|some|rotoscoped|roto|3d|kinetic|bold|big|hero)\s+)*(?:text|title|typography|lettering|words?)?$/i;

/** The words a clause wants placed behind the character. */
export function behindTextIn(clause: string): string | null {
  const explicit = clause.match(/BEHIND:\s*([^,;.]{1,40})/);
  if (explicit) return explicit[1].trim();
  if (!/behind[ -](?:the )?(?:subject|character|person|her|him|them|hero|fighter)/i.test(clause)) return null;
  const inQuotes = quoted(clause);
  if (inQuotes) return inQuotes;
  const placed = clause.match(/\b(?:put|place|add|write|set|drop)\s+(?:the\s+(?:text|word|title)\s+)?(.+?)\s+behind\b/i)?.[1]?.trim();
  if (placed && !GENERIC_TEXT.test(placed)) return placed;
  const caps = clause.match(/\b(?!AMV\b|HD\b|FPS\b)[A-Z][A-Z0-9]{2,}(?:\s+[A-Z0-9]+)*\b/)?.[0];
  return caps ?? "HERO";
}

const off = (q: string, word: string) => new RegExp(`\\b(?:no|without|skip|remove)\\s+(?:the\\s+|any\\s+)?(?:${word})`).test(q);

function autoEditOp(prompt: string, draft: DraftDocument): EditOp {
  const q = prompt.toLowerCase();
  const style = STYLE_LUTS.find(([re]) => re.test(q));
  const behind = behindTextIn(prompt);
  const title = prompt.match(/\b(?:titled|called|title)\s*:?\s*["“']([^"”']{1,40})["”']/i)?.[1];
  const payload: Record<string, unknown> = {
    letterbox: !off(q, "letterbox|bars"),
    twixtor: !off(q, "twixtor|velocity|ramps?"),
    maskTransitions: !off(q, "mask(ing)?"),
    flares: !off(q, "flares?"),
    beatDips: !off(q, "dips?|blackouts?"),
    behindText: !off(q, "behind|rotoscop\\w*|roto"),
    captions: !off(q, "captions?|text|typography"),
    ...(style ? { lutId: style[1], lutIntensity: 0.9 } : {}),
    // Text was asked for but not given: the project's own name beats a filler word
    ...(behind ? { heroText: behind === "HERO" ? draft.name.split(/\s+/)[0].slice(0, 12).toUpperCase() : behind } : {}),
    ...(title ? { title } : {}),
    ...(RECUT_WORDS.test(prompt) ? { recut: true } : {}),
    ...(/\b(rapid|frantic|hyper|every beat)\b/.test(q) ? { cutGear: 1 } : /\b(chill|slow.?burn|calm)\b/.test(q) ? { cutGear: 4 } : {}),
  };
  return {
    op: "auto_edit_amv",
    summary: !payload.recut && isCraftedEdit(draft)
      ? "Polish this edit: keep every cut, lyric and look, and add light accents only where there are none"
      : `Build a multi-act AMV on the beat grid${style ? ` with the ${style[2]} grade` : ""}: intro, drops, climax, outro`,
    payload,
  };
}

/** Flags a follow-up can switch off (or back on) inside an already staged auto edit. */
const TOGGLES: Array<[string, string]> = [
  ["letterbox", "letterbox|cinema bars|bars"],
  ["flares", "(optical )?flares?"],
  ["beatDips", "(beat )?dips?|blackouts?"],
  ["captions", "captions?|typography"],
  ["behindText", "behind[- ](subject )?text"],
  ["twixtor", "twixtor|velocity ramps?|speed ramps?"],
  ["maskTransitions", "mask(ing)? transitions?"],
];

interface ClauseResult {
  op?: EditOp;
  note?: string;
}

function readClause(clause: string, acts: Acts, draft: DraftDocument): ClauseResult[] {
  const q = clause.toLowerCase();
  const at = timeIn(clause);
  const range = rangeIn(q, acts);
  const out: ClauseResult[] = [];
  const add = (op: EditOp["op"], summary: string, payload: Record<string, unknown>) =>
    out.push({ op: { op, summary, payload } });
  const where = range ? ` on the ${range.name}` : "";
  const span = range ? { startUs: range.startUs, endUs: range.endUs } : {};
  const beats = timelineBeats(draft).beatsUs;
  if (at !== null && at >= acts.end) out.push({ note: `${secondsLabel(at)} is past the end (${secondsLabel(acts.end)}), so the last cut or beat is used` });

  const behind = behindTextIn(clause);
  if (behind) {
    add("apply_roto_mask", `Rotoscope the subject and put “${behind}” behind it${where}`, {
      behindText: behind,
      bgMode: "original",
      ...(at !== null ? { startUs: at - 1000, endUs: at + 1000 } : span),
    });
    return out;
  }

  const speed = q.match(/(\d+(?:\.\d+)?)\s*(?:x|×|times)\s*(faster|slower|speed)/) ?? q.match(/\b()(faster|slower)\b|\b()(speed (?:it |this )?up|slow (?:it |this )?down)/);
  if (speed && !/transition|cuts?\b/.test(q)) {
    const slower = /slow/.test(speed[0]);
    const amount = speed[1] ? Number(speed[1]) : 1.5;
    const speedMultiplier = slower ? 1 / amount : amount;
    add("set_speed_curve", `Play footage ${amount}x ${slower ? "slower" : "faster"}${where || " on every clip"}`, {
      speedMultiplier,
      ...span,
    });
    return out;
  }

  const transition = TRANSITION_WORDS.find(([re]) => re.test(q));
  if (transition) {
    const kind = transition[1];
    if (at !== null) {
      // Too close to the end to open a new cut: restyle the last one instead
      const late = at > acts.end - 500_000;
      add("set_transitions", late ? `${kind} on the last cut` : `${kind} at ${secondsLabel(nearest(beats, at))}`, {
        cuts: [{ atUs: Math.min(at, acts.end), kind, createCut: !late }],
      });
    } else {
      add("set_transitions", `${kind} on ${range ? `the ${range.name}` : "every cut"}`, { kind, ...span });
    }
    return out;
  }

  const fx = /\bflares?\b/.test(q) ? "optical-flare"
    : /black.?outs?|beat.?dips?|beat_dip/.test(q) ? "beat-dip"
    : /letterbox|cinema ?bars/.test(q) ? "cinema-bars"
    : /deep.?glow/.test(q) ? "deep-glow"
    : /s.?shake/.test(q) ? "s-shake"
    : null;
  if (fx) {
    const from = range?.startUs ?? acts.drop1;
    const to = range?.endUs ?? acts.outro ?? acts.end;
    const downs = timelineBeats(draft).downbeatsUs.filter((t) => t >= from && t < to).slice(0, 6);
    const payload: Record<string, unknown> =
      fx === "cinema-bars"
        ? { fx, snapOpenAtUs: at ?? acts.drop1 }
        : fx === "deep-glow" || fx === "s-shake"
          ? { fx, startUs: from, durationUs: Math.max(30_000, to - from) }
          : { fx, ...(at !== null ? { atUs: nearest(beats, Math.min(at, acts.end)) } : { times: downs.length ? downs : [from] }) };
    add("add_beat_fx", `Add ${fx}${at !== null ? ` at ${secondsLabel(at)}` : where || " on the drop"}`, payload);
    return out;
  }

  const text = quoted(clause);
  if (text && /caption|title|text|say|write|word/.test(q)) {
    const startUs = nearest(beats, at ?? range?.startUs ?? 0);
    add("add_kinetic_caption", `Caption “${text}” at ${secondsLabel(startUs)}`, {
      text,
      startUs,
      style: /impact|bold/.test(q) ? "impact-condensed" : /bento|poster/.test(q) ? "zyper-bento" : "zyper-cinematic",
      yPercent: 72,
    });
    return out;
  }

  if (/\b(look|grade|lut|colou?r|make it|switch|use)\b/.test(q)) {
    const style = STYLE_LUTS.find(([re]) => re.test(q));
    if (style) add("set_lut", `Regrade with ${style[2]}`, { lutId: style[1], lutIntensity: 0.9 });
  }
  return out;
}

const splitClauses = (prompt: string) =>
  prompt
    .split(/[;\n]|,(?![^"“”]*["”])|\.(?=\s|$)|\bthen\b|\band\b(?=\s+(?:add|make|put|place|remove|apply|use|set|give|speed|slow)\b)/i)
    .map((c) => c.trim())
    .filter(Boolean);

export function compileLocalOps(prompt: string, baseDraft: DraftDocument, staged: EditOp[] = []): CompiledOps {
  const q = prompt.toLowerCase();
  const restart = /start over|from scratch|new edit|redo (it|the edit)|instead, (create|make|build)/.test(q);
  const hasPlan = staged.some((o) => o.op === "auto_edit_amv");
  const asksForEdit = /\b(amv|montage|multi.?act|auto.?edit|full edit|music video|anime edit)\b/.test(q);
  const full = asksForEdit && (restart || !hasPlan || /^\s*(create|build|generate|produce)\b/.test(q));
  const notes: string[] = [];

  if (full) {
    const ops = [autoEditOp(prompt, baseDraft)];
    const planned = applyEditOps(baseDraft, ops);
    // Explicit timestamps in the brief override the planner at those moments
    for (const clause of splitClauses(prompt).filter((c) => timeIn(c) !== null)) {
      for (const r of readClause(clause, actsOf(planned), planned)) {
        if (r.op) ops.push(r.op);
        if (r.note) notes.push(r.note);
      }
    }
    if (/\b\d{2,3}\s*fps\b/.test(q)) notes.push("Twixtor here is a velocity ramp; export frame rate is chosen at export");
    if (timelineBeats(baseDraft).synthetic) notes.push("No beat map on the timeline, so a 120 BPM grid is used");
    return { ops, notes, recognized: true };
  }

  let ops = restart ? [] : [...staged];
  let view = ops.length ? applyEditOps(baseDraft, ops) : baseDraft;
  let recognized = false;

  const clauses = splitClauses(prompt);
  // A fresh brief with no anchor (time, act, speed, quoted words) describes a look, not a command
  const anchored = clauses.some(
    (c) =>
      timeIn(c) !== null ||
      behindTextIn(c) !== null ||
      quoted(c) !== undefined ||
      /\b(drop|intro|outro|climax|chorus)\b|\d\s*x\b|faster|slower/i.test(c)
  );
  const look = !staged.length && !anchored ? compileRecipe(prompt) : [];
  if (look.length) {
    ops = look;
    recognized = true;
  }

  for (const clause of look.length ? [] : clauses) {
    const lower = clause.toLowerCase();
    const plan = ops.findIndex((o) => o.op === "auto_edit_amv");
    const toggle = TOGGLES.find(([, words]) => off(lower, words));
    if (toggle && plan >= 0) {
      ops[plan] = { ...ops[plan], payload: { ...ops[plan].payload, [toggle[0]]: false } };
      notes.push(`Turned off ${toggle[0]} in the staged edit`);
      recognized = true;
      view = applyEditOps(baseDraft, ops);
      continue;
    }
    if (toggle?.[0] === "maskTransitions" || /\b(remove|clear|no)\b.*\btransitions\b/.test(lower)) {
      ops.push({ op: "set_transitions", summary: "Remove transitions (hard cuts)", payload: { kind: "none" } });
      recognized = true;
      continue;
    }
    if (/\b(remove|clear)\b.*\beffects\b/.test(lower)) {
      ops.push({ op: "clear_effects", summary: "Remove all effects", payload: {} });
      recognized = true;
      continue;
    }
    for (const r of readClause(clause, actsOf(view), view)) {
      if (r.note) notes.push(r.note);
      if (!r.op) continue;
      ops.push(r.op);
      recognized = true;
      view = applyEditOps(baseDraft, ops);
    }
  }

  if (!recognized) {
    const recipe = compileRecipe(prompt);
    if (recipe.length) {
      ops = [...ops, ...recipe];
      recognized = true;
    } else if (!staged.length) {
      ops = [
        { op: "set_lut", summary: "Apply Meno Crimson 3D LUT (80%)", payload: { lutId: "crimson-studio", lutIntensity: 0.8 } },
        { op: "add_effect", summary: "Add Beat Zoom Punch", payload: { kind: "beat-zoom", intensity: 0.65, beatReactive: true } },
        { op: "sync_cuts_to_beats", summary: "Align cuts to downbeats with zoom-burst", payload: { transition: "zoom-burst", gear: 4 } },
      ];
      notes.push("Nothing specific recognised, so a default studio stack is staged");
    } else notes.push("Nothing in that request was recognised, so the staged plan is unchanged");
  }
  const checked = validateOps(ops, { durationUs: timelineEndUs(view), beatsUs: timelineBeats(baseDraft).beatsUs });
  return { ops: checked.ops, notes: [...notes, ...checked.errors], recognized };
}

export function compilePromptLocally(
  prompt: string,
  baseDraft: DraftDocument,
  staged: EditOp[] = []
): ShadowDraftProposal {
  const { ops, notes } = compileLocalOps(prompt, baseDraft, staged);
  const added = Math.max(0, ops.length - staged.length);
  return {
    id: `shadow-${hashText(`${prompt}|${baseDraft.revision}|${JSON.stringify(ops)}`)}`,
    prompt,
    baseRevision: baseDraft.revision,
    source: "local-compiler",
    rationale: [`${ops.length} timeline ops staged${staged.length ? ` (${added} new)` : ""}.`, ...notes].join(" "),
    ops,
    draft: applyEditOps(baseDraft, ops),
  };
}

/** Keyword look recipes (the original presets), used when no specific command matched. */
function compileRecipe(prompt: string): EditOp[] {
  const q = prompt.toLowerCase();
  const ops: EditOp[] = [];
  if (/molob|bloody.?mary|dark.?cinema|sukuna/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Molob Dark Cinema 3D LUT (92%)", payload: { lutId: "molob-noir", lutIntensity: 0.92 } },
      { op: "set_color_grade", summary: "Dark cinema exposure & heavy 0.42 vignette", payload: { contrast: 0.22, vignette: 0.42, shadows: -0.14 } },
      { op: "add_effect", summary: "Add Selective Emissive Glow (blazing eyes in dark)", payload: { kind: "selective-emissive", intensity: 0.78, beatReactive: true } },
      { op: "add_effect", summary: "Add Radial God-Rays volumetric bursts", payload: { kind: "radial-godrays", intensity: 0.55, beatReactive: true } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Molob Double-Exposure Ghost dissolves", payload: { transition: "double-ghost", gear: 4 } },
      { op: "set_captions_style", summary: "Set Molob Whisper lowercase cinema captions", payload: { style: "molob-whisper" } }
    );
  } else if (/neptun|my.?eyes|cobalt/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Neptun Nocturne Cobalt 3D LUT (90%)", payload: { lutId: "neptun-cobalt", lutIntensity: 0.9 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen", payload: { kind: "deep-glow", intensity: 0.75, beatReactive: true } },
      { op: "add_effect", summary: "Add Saber Plasma neon border", payload: { kind: "saber-plasma", intensity: 0.72, beatReactive: true } },
      { op: "add_sticker", summary: "Add Multi-Depth Snow Bokeh particles", payload: { kind: "snow-bokeh" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Neptun Anamorphic Laser Streak flares", payload: { transition: "anamorphic-streak", gear: 2 } },
      { op: "set_captions_style", summary: "Set cyan L->R sweep captions", payload: { style: "xenoz-sweep" } }
    );
  } else if (/blubz|ichigo|bleach|molten/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Blubz Molten Teal 3D LUT (90%)", payload: { lutId: "blubz-molten", lutIntensity: 0.9 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen", payload: { kind: "deep-glow", intensity: 0.82, beatReactive: true } },
      { op: "add_effect", summary: "Add Radial God-Rays", payload: { kind: "radial-godrays", intensity: 0.65, beatReactive: true } },
      { op: "add_sticker", summary: "Add Molten Ember Sparks particles", payload: { kind: "ember-sparks" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Eye Zoom Punch transitions", payload: { transition: "eye-zoom-punch", gear: 2 } },
      { op: "set_speed_curve", summary: "Apply Xenoz Velocity curves", payload: { curve: "xenoz-twixtor" } }
    );
  } else if (/marin|winter|snow|frost/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Choperis Winter Season Swap LUT (95%)", payload: { lutId: "winter-frost", lutIntensity: 0.95 } },
      { op: "add_effect", summary: "Add 35mm Halation Dream Glow", payload: { kind: "halation-bloom", intensity: 0.68 } },
      { op: "add_sticker", summary: "Add Multi-Depth Snow Bokeh", payload: { kind: "snow-bokeh" } },
      { op: "add_sticker", summary: "Add Live Audio Waveform interlude", payload: { kind: "audio-wave" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with 3D Tunnel Mirror Warp", payload: { transition: "tunnel-warp", gear: 4 } },
      { op: "set_captions_style", summary: "Set Winter Frost Script captions", payload: { style: "winter-script" } }
    );
  } else if (/zyper|to.?be.?hero|steel.?gold/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Zyper Steel & Gold 3D LUT (90%)", payload: { lutId: "zyper-steel", lutIntensity: 0.9 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen", payload: { kind: "deep-glow", intensity: 0.72, beatReactive: true } },
      { op: "add_sticker", summary: "Add Point Star Optical Flare", payload: { kind: "optical-flare", labelText: "SNAP" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Zyper Pinch-Stretch Lens Warp", payload: { transition: "pinch-warp", gear: 2 } },
      { op: "set_captions_style", summary: "Set Zyper Bento Editorial Poster typography", payload: { style: "zyper-bento" } }
    );
  } else if (/rztrc|apothecary|maomao|emerald|mint/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Rztrc Bioluminescent Mint LUT (92%)", payload: { lutId: "rztrc-emerald", lutIntensity: 0.92 } },
      { op: "add_effect", summary: "Add Pop Halftone Glow", payload: { kind: "halftone-glow", intensity: 0.74, beatReactive: true } },
      { op: "add_sticker", summary: "Add Trim-Path Gesture Arcs", payload: { kind: "gesture-arcs" } },
      { op: "add_sticker", summary: "Add Luminous Mint Bokeh Orbs", payload: { kind: "bokeh-orbs" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Bokeh Light-Leak Orb Wipe", payload: { transition: "bokeh-wipe", gear: 4 } },
      { op: "set_captions_style", summary: "Set Rztrc Curved Arc typography", payload: { style: "rztrc-arc" } }
    );
  } else if (/script|shatter|filmstrip|dossier/.test(q)) {
    ops.push(
      { op: "add_effect", summary: "Add Curved Barrel Cinema Matte", payload: { kind: "curved-letterbox", intensity: 0.85 } },
      { op: "add_effect", summary: "Add Shattered Glass Refraction", payload: { kind: "shattered-glass", intensity: 0.65, beatReactive: true } },
      { op: "add_sticker", summary: "Add 3D HUD Dossier Callout", payload: { kind: "hud-callout", labelText: "SATORU GOJO" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with 35mm Film-Strip Vertical Scroll", payload: { transition: "film-strip-scroll", gear: 4 } },
      { op: "set_captions_style", summary: "Set Script Vertical Stack typography", payload: { style: "script-vertical" } }
    );
  } else if (/xenoz|solo.?leveling|montagem|amv|anime.?edit/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Xenoz Obsidian Cyan 3D LUT (90%)", payload: { lutId: "xenoz-obsidian", lutIntensity: 0.9 } },
      { op: "set_color_grade", summary: "Obsidian contrast (+0.16), vignette (0.26)", payload: { contrast: 0.16, vignette: 0.26, highlights: 0.06, shadows: -0.06 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen (beat-reactive)", payload: { kind: "deep-glow", intensity: 0.72, beatReactive: true } },
      { op: "add_effect", summary: "Add S_Shake Drift + Beat Impulse", payload: { kind: "s-shake", intensity: 0.5, beatReactive: true } },
      { op: "add_effect", summary: "Add Optics Warp + Edge Chroma", payload: { kind: "optics-warp", intensity: 0.58, beatReactive: true } },
      { op: "sync_cuts_to_beats", summary: "Beat-lock cuts with Xenoz Tile Zoom Warp transitions", payload: { transition: "tile-zoom-warp", gear: 2 } },
      { op: "set_speed_curve", summary: "Apply Xenoz Velocity (fast-slow-fast Twixtor) curves", payload: { curve: "xenoz-twixtor" } },
      { op: "set_captions_style", summary: "Switch typography to Xenoz Stretch Slam", payload: { style: "xenoz-stretch" } }
    );
  } else if (/teal|orange|cinema|blockbuster|movie|moody/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Teal & Ember 3D LUT (85%)", payload: { lutId: "teal-orange", lutIntensity: 0.85 } },
      { op: "set_color_grade", summary: "Boost contrast (+0.22), lift shadows (+0.12), vignette (0.32)", payload: { contrast: 0.22, shadows: 0.12, highlights: -0.1, vignette: 0.32 } }
    );
    if (/cinema|movie/.test(q)) {
      ops.push({ op: "add_sticker", summary: "Add 2.35:1 Cinema Letterbox Bars", payload: { kind: "cinema-bars" } });
    }
  } else if (/vhs|90s|camcorder|tape/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply 70s Kodachrome 3D LUT (78%)", payload: { lutId: "vintage-70s", lutIntensity: 0.78 } },
      { op: "add_effect", summary: "Add 90s VHS Tape pass", payload: { kind: "vhs-tape", intensity: 0.72, speed: 1.0 } },
      { op: "add_sticker", summary: "Add REC Camera Frame overlay", payload: { kind: "rec-frame" } }
    );
  } else if (/warm|kodak|film|35mm|vintage|retro|analog/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Warm 2383 Print 3D LUT (82%)", payload: { lutId: "kodak-warm", lutIntensity: 0.82 } },
      { op: "set_color_grade", summary: "Warm temp (+0.25), matte fade (0.18), grain (0.42)", payload: { temperature: 0.25, fade: 0.18, grain: 0.42, contrast: 0.14 } }
    );
  } else if (/noir|black.?and.?white|mono|b&w/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Tri-X Noir 3D LUT (100%)", payload: { lutId: "noir-mono", lutIntensity: 1.0 } },
      { op: "set_color_grade", summary: "High contrast (+0.32), film grain (0.38)", payload: { contrast: 0.32, grain: 0.38, vignette: 0.38 } }
    );
  } else if (/neon|tokyo|cyber|night|club|hype|music video/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Midnight Neon 3D LUT (88%)", payload: { lutId: "tokyo-night", lutIntensity: 0.88 } },
      { op: "set_color_grade", summary: "Cool temp (-0.18), punchy saturation (+0.22), contrast (+0.25)", payload: { temperature: -0.18, saturation: 0.22, contrast: 0.25, vignette: 0.28 } }
    );
  } else if (/golden|sunset|travel/.test(q)) {
    ops.push({ op: "set_lut", summary: "Apply Golden Sunset 3D LUT (85%)", payload: { lutId: "golden-hour", lutIntensity: 0.85 } });
  }

  if (/crt|tv|scan/.test(q)) ops.push({ op: "add_effect", summary: "Add CRT TV Scan pass", payload: { kind: "crt-scan", intensity: 0.65, speed: 1.0 } });
  if (/zoom|punch|beat|drop|hype|sync|rhythm/.test(q)) ops.push({ op: "add_effect", summary: "Add Beat Zoom Punch", payload: { kind: "beat-zoom", intensity: 0.75, beatReactive: true } });
  if (/bloom|halation|glow|dream|film|35mm|warm/.test(q)) ops.push({ op: "add_effect", summary: "Add 35mm Halation Glow", payload: { kind: "halation-bloom", intensity: 0.62 } });
  if (/glitch|cyber|tear|rgb/.test(q)) ops.push({ op: "add_effect", summary: "Add Glitch Slice Shift", payload: { kind: "glitch-shift", intensity: 0.68, beatReactive: true } });
  if (/strobe|club|flash/.test(q)) ops.push({ op: "add_effect", summary: "Add Club Flash Strobe", payload: { kind: "flash-strobe", intensity: 0.6, beatReactive: true } });
  if (/outline|edge/.test(q)) ops.push({ op: "add_effect", summary: "Add Neon Edge Outline", payload: { kind: "neon-edge", intensity: 0.75, beatReactive: true } });
  if (/shake|handheld|action/.test(q)) ops.push({ op: "add_effect", summary: "Add Handheld Shake", payload: { kind: "camera-shake", intensity: 0.48, beatReactive: true } });
  if (/blur|speed/.test(q)) ops.push({ op: "add_effect", summary: "Add Action Zoom Blur", payload: { kind: "radial-blur", intensity: 0.55, beatReactive: true } });
  if (/old film|projector|sepia/.test(q)) ops.push({ op: "add_effect", summary: "Add Old Film Projector", payload: { kind: "old-film", intensity: 0.7 } });
  if (/fisheye/.test(q)) ops.push({ op: "add_effect", summary: "Add Fisheye Wide lens", payload: { kind: "fisheye-lens", intensity: 0.65 } });
  if (/mirror|kaleidoscope/.test(q)) ops.push({ op: "add_effect", summary: "Add 4-Way Mirror", payload: { kind: "mirror-split", intensity: 0.9 } });
  if (/thermal|heat/.test(q)) ops.push({ op: "add_effect", summary: "Add Thermal Infrared", payload: { kind: "thermal-vision", intensity: 0.85 } });
  if (/montage|hero|bullet|slow.?mo|ramp/.test(q)) {
    ops.push({ op: "set_speed_curve", summary: "Apply Montage speed curve across main clips", payload: { curve: /hero|slow/.test(q) ? "hero" : "montage" } });
  }

  if (/beat|drop|sync|fast|cut|montage|rhythm|hype/.test(q)) {
    const trans: TransitionKind = /glitch/.test(q)
      ? "glitch-wipe"
      : /spin/.test(q)
        ? "spin-blur"
        : /flash/.test(q)
          ? "flash-cut"
          : /zoom/.test(q)
            ? "zoom-burst"
            : "whip-pan";
    ops.push({
      op: "sync_cuts_to_beats",
      summary: `Snap cuts to beat grid with ${trans} transitions`,
      payload: { transition: trans, gear: /fast|rapid|hype/.test(q) ? 2 : 4 },
    });
  }

  if (/bass|punch|club|hype|drop/.test(q)) {
    ops.push({ op: "set_audio_eq", summary: "Boost bass (+5 dB), highs (+2 dB), limiter ON", payload: { bassDb: 5, trebleDb: 2, limiterEnabled: true } });
  }

  if (/caption|subtitle|text|lyric|pop|tiktok|reel/.test(q)) {
    const style: CaptionStylePreset = /crimson|red|cinema/.test(q)
      ? "crimson-cinema"
      : /serif|editorial/.test(q)
        ? "editorial-serif"
        : /neon|box|cyber/.test(q)
          ? "neon-box"
          : "punch-yellow";
    ops.push({ op: "set_captions_style", summary: `Set kinetic captions to ${style}`, payload: { style } });
  }

  return ops;
}
