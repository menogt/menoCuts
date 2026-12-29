/**
 * Videos in which somebody talks: hear the words, cut the pauses, write captions, and put "moments" on what is said.
 * A moment is one line for the agent and becomes ordinary clips, stickers and sounds, so a person can change all of it.
 */
import { z } from "zod";
import { cutClip } from "../src/engine/cutClip";
import { cropToFace, faceOnScreen, type ScreenFace } from "../src/engine/faces";
import {
  captionLines, findSaid, layTalkCaptions, pausesOnTimeline, takeOut, TALK_DEFAULTS, TALK_LINE, wordsOnTimeline, type TimelineWord,
} from "../src/engine/speech";
import {
  createDefaultSegmentFields, US_PER_SEC, type DraftDocument, type SfxKind, type StickerOverlay, type TransformKeyframe, type UiCard, type UiCardLook, type VideoMaterial, type VideoSegment,
} from "../src/engine/types";
import type { EditorPort, Job, ToolSpec } from "./tools";
import { builtInSounds, EditError, finish, footageNamed, setSounds, type SoundInput } from "./timeline";

const us = (sec: number) => Math.round(sec * US_PER_SEC);
const sec = (t: number) => Math.round(t / 10_000) / 100;
const second = z.number().min(0).max(3600);
const [PAPER, RED] = ["#eceeed", "#ff2d2e"];

/* ---------- What a moment can be ---------- */

type Place = "behind" | "top" | "chest" | "side" | "face" | "picture";
interface MomentKind {
  what: string;
  sec: number;
  place: Place;
  look?: UiCardLook;
  /** Built-in sounds: seconds after the start, or "items" for each line */
  sounds?: Array<[SfxKind, number | "items" | "press", number]>;
}

export const MOMENT_KINDS = {
  "word-behind": { what: "one huge word (text) that stands behind the head", sec: 1.8, place: "behind", look: "word", sounds: [["impact", 0, 0.14]] },
  crayon: { what: "text written by hand with a red crayon and underlined", sec: 2, place: "top", look: "crayon", sounds: [["whoosh", 0.05, 0.1]] },
  strike: { what: "items: the old thing gets crossed out, the new one lands under it (\"8 hours\", \"4 minutes\")", sec: 2.6, place: "chest", look: "strike", sounds: [["whoosh", "items", 0.14]] },
  tape: { what: "text on a strip of torn tape, slapped on: a name, a side note", sec: 2, place: "chest", look: "tape", sounds: [["pop", 0, 0.2]] },
  stamp: { what: "one or two words (text) stamped over the picture: NO, SOLD, FAKE", sec: 1.4, place: "chest", look: "stamp", sounds: [["impact", 0.08, 0.26]] },
  title: { what: "text or items as a boxed headline, *words between stars* on red. For the hook", sec: 2.4, place: "top", look: "title", sounds: [["pop", 0, 0.16]] },
  checklist: { what: "a paper list (text = heading) whose items get ticked as they are said", sec: 4, place: "chest", look: "checklist", sounds: [["pop", "items", 0.16]] },
  messages: { what: "chat messages that come in one by one; an item starting with > is one's own", sec: 3.6, place: "chest", look: "messages", sounds: [["pop", "items", 0.2]] },
  chart: { what: "a line that draws itself on squared paper with the number at its tip (number, values, text = what it is)", sec: 3, place: "chest", look: "chart", sounds: [["ding", 1.7, 0.1]] },
  number: { what: "a huge number that counts up and lands (number, text = what it is)", sec: 2.2, place: "chest", look: "counter", sounds: [["impact", 1.3, 0.16]] },
  versus: { what: "two items side by side, the first gets crossed out", sec: 3, place: "chest", look: "versus", sounds: [["pop", "items", 0.18]] },
  photo: { what: "an imported picture (media) that drops in as a print, text written under it", sec: 2.6, place: "chest", look: "photo", sounds: [["whoosh", 0, 0.14]] },
  names: { what: "two or three names (items) that get connected by a line, for tools that work together", sec: 2.4, place: "chest", look: "names", sounds: [["pop", "items", 0.18]] },
  comment: { what: "a comment field in which text is typed and posted. For \"comment WORD and I send it to you\"", sec: 3, place: "chest", look: "comment", sounds: [["typing", 0.35, 0.22], ["pop", "press", 0.2]] },
  follow: { what: "a name (text) with its Follow button being pressed", sec: 2.4, place: "chest", look: "follow", sounds: [["click", "press", 0.4]] },
  countdown: { what: "3, 2, 1 (number.from)", sec: 2.4, place: "chest", look: "countdown", sounds: [["click", 0, 0.3]] },
  circle: { what: "a crayon circle round the face, text as a note over it", sec: 2, place: "face", look: "circle", sounds: [["whoosh", 0, 0.12]] },
  brackets: { what: "corners that snap round the face, text as a small tag", sec: 1.8, place: "face", look: "brackets", sounds: [["click", 0, 0.3]] },
  "punch-in": { what: "a fast zoom onto the face for one word or line, then hard back (zoom, default 1.28)", sec: 1.2, place: "picture" },
  "slow-push": { what: "a slow move towards the face over a serious sentence (zoom, default 1.14)", sec: 4, place: "picture" },
  spotlight: { what: "the room goes dark and only the person stays lit; text stands behind them if given", sec: 3, place: "picture", look: "word", sounds: [["impact", 0, 0.14]] },
  grey: { what: "black and white, for a memory, a mistake or a \"before\"", sec: 2.5, place: "picture" },
  paper: { what: "the person shrinks to a print on paper and text or items stand above, for an explanation of 4 to 6 s", sec: 5, place: "picture", look: "title", sounds: [["whoosh", 0, 0.16]] },
  split: { what: "media (video or picture) on the upper half, the person below", sec: 3, place: "picture" },
  "b-roll": { what: "media (video or picture) over the whole frame while the voice goes on", sec: 2.4, place: "picture" },
} satisfies Record<string, MomentKind>;
export type MomentName = keyof typeof MOMENT_KINDS;
const kindOf = (name: MomentName): MomentKind => MOMENT_KINDS[name];
/** These need the person cut out of the picture */
const CUT_OUT: MomentName[] = ["word-behind", "spotlight"];

export const momentSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_]{1,30}$/).optional().describe("Your own short name, such as hook. The same id again replaces that moment"),
    kind: z.enum(Object.keys(MOMENT_KINDS) as [MomentName, ...MomentName[]]),
    on: z.string().min(1).max(120).optional().describe("Starts when these words are said, exactly as get_words shows them. The best way to place a moment"),
    at: second.optional().describe("Timeline second. Together with `on`: the first time the words are said after it"),
    duration: z.number().min(0.3).max(20).optional(),
    text: z.string().max(80).optional(),
    items: z.array(z.object({ text: z.string().min(1).max(80), on: z.string().max(120).optional().describe("Comes when these words are said"), at: second.optional().describe("Timeline second") }).strict()).min(1).max(8).optional(),
    number: z.object({ from: z.number().optional(), to: z.number(), prefix: z.string().max(8).optional(), suffix: z.string().max(12).optional() }).strict().optional(),
    values: z.array(z.number()).min(2).max(40).optional().describe("chart: the heights of the line"),
    media: z.string().optional().describe("photo, split, b-roll: an imported file"),
    source_start: second.optional().describe("split, b-roll: second of the video"),
    zoom: z.number().min(1.02).max(2).optional(),
    x: z.number().min(0).max(100).optional().describe("Percent of the frame. Default: chosen so that it does not cover the face"),
    y: z.number().min(0).max(100).optional(),
    scale: z.number().min(0.2).max(3).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "use a #rrggbb colour").optional(),
    tilt: z.number().min(-30).max(30).optional().describe("Degrees"),
    sound: z.boolean().optional().describe("false = without its quiet sound"),
  })
  .strict();
export type MomentInput = z.infer<typeof momentSchema>;

const PREFIX = "talk-";
const idOf = (item: { id: string }) => (item.id.startsWith(PREFIX) && !item.id.startsWith(TALK_LINE) ? item.id.slice(PREFIX.length).split("-")[0] : null);

/* ---------- Changing the picture for a while ---------- */

const CHANGED = ["scale", "xOffset", "yOffset", "keyframes", "keyframeInterpolation", "mask", "gradeOverride", "screen", "mirrorEdges", "motionBlur"] as const;
type Changed = Partial<Pick<VideoSegment, (typeof CHANGED)[number]>>;

const endOf = (s: { targetRange: { startUs: number; durationUs: number } }) => s.targetRange.startUs + s.targetRange.durationUs;
const mainTrack = (d: DraftDocument) => d.videoSegments.filter((s) => s.trackIndex === 0).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);

/** Cuts the main track so that the stretch is made of whole clips. A cut close to an existing one uses that one */
function isolate(draft: DraftDocument, fromUs: number, toUs: number): VideoSegment[] {
  const NEAR = 120_000;
  const edge = (at: number) => {
    const edges = mainTrack(draft).flatMap((s) => [s.targetRange.startUs, endOf(s)]);
    const near = edges.filter((e) => Math.abs(e - at) < NEAR).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0];
    if (near !== undefined) return near;
    const seg = mainTrack(draft).find((s) => s.targetRange.startUs < at && endOf(s) > at);
    if (!seg) return at;
    const base = seg.id.replace(/\.\d+$/, "");
    let n = 2;
    while (draft.videoSegments.some((s) => s.id === `${base}.${n}`)) n++;
    draft.videoSegments.splice(draft.videoSegments.indexOf(seg), 1, ...cutClip(seg, at - seg.targetRange.startUs, `${base}.${n}`));
    return at;
  };
  const [from, to] = [edge(fromUs), edge(toUs)];
  return mainTrack(draft).filter((s) => s.targetRange.startUs >= from - 1000 && endOf(s) <= to + 1000);
}

function changePicture(draft: DraftDocument, seg: VideoSegment, id: string, change: Changed): VideoSegment {
  const now = draft.videoSegments.find((s) => s.id === seg.id)!;
  const before = now.moment?.before ?? Object.fromEntries(CHANGED.flatMap((k) => (now[k] === undefined ? [] : [[k, structuredClone(now[k])]])));
  const ids = [...new Set([...(now.moment?.id.split("+") ?? []), id])];
  const next: VideoSegment = { ...now, ...change, moment: { id: ids.join("+"), before } };
  draft.videoSegments = draft.videoSegments.map((s) => (s.id === seg.id ? next : s));
  return next;
}

/** Two moments on one stretch share its clips, so taking one off gives the picture back for both */
export function removeMoments(draft: DraftDocument, ids: string[] | "all"): { draft: DraftDocument; removed: string[] } {
  const next = structuredClone(draft);
  const gone = new Set<string>();
  const hit = (id: string | null) => id !== null && (ids === "all" || ids.includes(id));
  const keep = <T extends { id: string }>(list: T[]) => list.filter((x) => (hit(idOf(x)) ? (gone.add(idOf(x)!), false) : true));
  next.stickers = keep(next.stickers);
  next.audioSegments = keep(next.audioSegments);
  next.videoSegments = keep(next.videoSegments).map((s) => {
    const own = s.moment?.id.split("+") ?? [];
    if (!s.moment || !own.some(hit)) return s;
    own.filter(hit).forEach((id) => gone.add(id));
    const plain: VideoSegment = { ...s };
    for (const key of CHANGED) delete plain[key as "mask"];
    Object.assign(plain, s.moment.before);
    delete plain.moment;
    return plain;
  });
  return { draft: next, removed: [...gone] };
}

/* ---------- Where things go ---------- */

/** Height in px at 720p, so that captions make room and moments do not lie on each other */
function heightOf(ui: UiCard, label: string): number {
  const n = ui.lines?.length ?? 1;
  switch (ui.look) {
    case "checklist": return n * 57 + (label ? 96 : 46);
    case "messages": return (ui.lines ?? []).reduce((sum, l) => sum + (l.text.length > 24 ? 109 : 73), 0);
    case "chart": return 290;
    case "versus": return 210;
    case "photo": return 420;
    case "strike": return n > 1 ? 210 : 100;
    case "counter": return 260;
    case "countdown": return 300;
    case "names": return n > 2 ? 320 : 200;
    case "title": return Math.max(n, Math.ceil(label.length / 18)) * 75;
    case "comment": return 180;
    case "word": return 300;
    default: return 120;
  }
}
const unitOf = (draft: DraftDocument) => (draft.aspectRatio === "16:9" ? 1 / 720 : draft.aspectRatio === "1:1" ? 1 / 720 : 1.2 / 1280);
/** Share of the frame's height from top to bottom of a sticker, as [from, to] in percent */
function band(draft: DraftDocument, st: StickerOverlay): [number, number] {
  const half = st.ui ? heightOf(st.ui, st.labelText) * unitOf(draft) * st.scale * 50 : 5;
  return [st.yPercent - half, st.yPercent + half];
}

/** Captions again, away from the moments that stand in their place */
export function layCaptions(draft: DraftDocument): DraftDocument {
  if (!draft.talk) return layTalkCaptions(draft);
  const y = draft.talk.yPercent;
  const busy = draft.stickers
    .filter((s) => idOf(s) !== null && s.layer !== "behind-subject" && !["circle", "brackets"].includes(s.ui?.look ?? ""))
    .filter((s) => {
      const [top, bottom] = band(draft, s);
      return top < y + 6 && bottom > y - 6;
    })
    .map((s): [number, number] => [s.startUs, s.startUs + s.durationUs]);
  // On paper the words stand there already, and white ones would not be seen
  const paper = draft.videoSegments.filter((s) => s.moment && s.screen).map((s): [number, number] => [s.targetRange.startUs, endOf(s)]);
  const halves = draft.aspectRatio === "16:9" ? [] : draft.videoSegments.filter((s) => idOf(s) !== null && s.trackIndex === 1 && s.yOffset < 0);
  const laid = layTalkCaptions(draft, [...busy, ...paper]);
  // With two pictures the face is lower, so the words go to the seam between them
  const captions = laid.captions.map((c) => {
    const middle = c.startUs + c.durationUs / 2;
    return c.id.startsWith(TALK_LINE) && halves.some((s) => s.targetRange.startUs <= middle && endOf(s) > middle) ? { ...c, yPercent: 50 } : c;
  });
  return finish({ ...laid, captions });
}

interface Spot {
  x: number;
  y: number;
  scale: number;
}

function spotFor(draft: DraftDocument, place: Place, face: ScreenFace | null, ui: UiCard, label: string): Spot {
  const upright = draft.aspectRatio !== "16:9";
  const f = face ?? { x: 0.5, y: upright ? 0.4 : 0.42, w: upright ? 0.34 : 0.16, h: upright ? 0.24 : 0.36 };
  const [hair, chin] = [(f.y - f.h * 0.72) * 100, (f.y + f.h * 0.56) * 100];
  const high = heightOf(ui, label) * unitOf(draft) * 100;
  // The head covers the lower part of the letters, or it would just be a word above a head
  if (place === "behind") return { x: 50, y: Math.max(13, (f.y - f.h * 0.5) * 100), scale: 1 };
  if (place === "face") return { x: f.x * 100, y: (f.y - f.h * 0.06) * 100, scale: 1 };
  if (!upright) {
    // A wide frame has room beside the person
    const x = f.x > 0.5 ? Math.max(20, (f.x - f.w * 1.1) * 50) : Math.min(80, 100 - (1 - f.x - f.w * 1.1) * 50);
    return { x, y: Math.min(62, Math.max(high / 2 + 8, 46)), scale: Math.min(1, 0.92) };
  }
  if (place === "top" && hair - 7 > high * 0.8) {
    const room = hair - 7;
    const scale = Math.min(1, room / (high + 2));
    return { x: 50, y: 7 + room / 2, scale };
  }
  // Under the chin and over the part of the screen that apps cover with their buttons
  const [from, to] = [Math.min(chin + 3, 62), 80];
  const scale = Math.max(0.62, Math.min(1, (to - from) / high));
  return { x: 50, y: Math.min(to - (high * scale) / 2, from + Math.max((high * scale) / 2, (to - from) * 0.42)), scale };
}

/* ---------- Building ---------- */

export interface BuiltMoments {
  draft: DraftDocument;
  ids: string[];
  /** Clips that need the person cut out */
  cutouts: string[];
  sounds: SoundInput[];
  notes: string[];
}

export function buildMoments(start: DraftDocument, inputs: MomentInput[]): BuiltMoments {
  let draft = structuredClone(start);
  const named = inputs.flatMap((m) => m.id ?? []);
  const twice = named.find((x, i) => named.indexOf(x) !== i);
  if (twice) throw new EditError(`The id "${twice}" is in this call twice. Nothing was changed`);
  if (named.length) draft = removeMoments(draft, named).draft;
  const used = new Set([...draft.stickers, ...draft.videoSegments, ...draft.audioSegments].flatMap((x) => [idOf(x), ...("moment" in x && x.moment ? x.moment.id.split("+") : [])]));
  let counter = 0;
  const freshId = () => {
    do counter++;
    while (used.has(`m${counter}`) || named.includes(`m${counter}`));
    return `m${counter}`;
  };
  const words = wordsOnTimeline(draft);
  const end = Math.max(0, ...mainTrack(draft).map(endOf));
  if (!end) throw new EditError("There is no clip on V1 yet. Begin with start_talk_edit");
  const out: BuiltMoments = { draft, ids: [], cutouts: [], sounds: [], notes: [] };
  const spans: Array<{ id: string; from: number; to: number; band: [number, number] | null }> = [];

  for (const m of inputs) {
    const kind = kindOf(m.kind);
    const id = m.id ?? freshId();
    const label = `Moment ${m.id ?? m.kind}${m.on ? ` on "${m.on}"` : ""}`;
    const said = (phrase: string, after: number): TimelineWord[] => {
      if (!words.length) throw new EditError(`${label}: the words are not known yet. Call get_words first, or give \`at\``);
      const found = findSaid(words, phrase, after);
      if (!found) {
        const anywhere = after > 0 && findSaid(words, phrase);
        throw new EditError(`${label}: "${phrase}" is not said${anywhere ? ` after ${sec(after)} s, only at ${sec(anywhere[0].startUs)} s` : ""}. Take the words exactly as get_words gives them. Nothing was changed`);
      }
      return found;
    };
    if (m.on === undefined && m.at === undefined) throw new EditError(`${label}: give \`on\` (words) or \`at\` (seconds)`);
    const hit = m.on ? said(m.on, us(m.at ?? 0)) : null;
    // A hair before the word, so that eye and ear meet
    const startUs = Math.max(0, hit ? hit[0].startUs - 60_000 : us(m.at!));
    if (startUs >= end - 200_000) throw new EditError(`${label}: ${sec(startUs)} s is past the end of the video (${sec(end)} s)`);

    const times = m.items?.map((item) => (item.at !== undefined ? us(item.at) : item.on ? said(item.on, startUs)[0].startUs - 60_000 : null)) ?? [];
    const lastKnown = Math.max(0, ...times.map((t) => (t === null ? 0 : t - startUs)));
    const wanted = m.duration !== undefined ? us(m.duration) : Math.max(us(kind.sec), lastKnown + 1_300_000, m.items ? us(0.9 + m.items.length * 0.6) : 0);
    const durationUs = Math.min(wanted, end - startUs);
    const life = durationUs / US_PER_SEC;
    const lines = m.items?.map((item, i) => {
      const step = Math.min(0.8, Math.max(0.15, (life - 1) / m.items!.length));
      const at = times[i] === null ? 0.25 + i * step : (times[i]! - startUs) / US_PER_SEC;
      if (at < -0.1 || at > life) throw new EditError(`${label}: the item "${item.text}" comes at ${sec(startUs + us(at))} s, outside of the moment`);
      return { text: item.text, at: Math.round(Math.max(0, at) * 100) / 100 };
    });
    const need = (ok: unknown, what: string) => {
      if (!ok) throw new EditError(`${label}: ${m.kind} needs ${what}`);
    };
    const pieces = kind.place === "picture" || CUT_OUT.includes(m.kind) ? isolate(draft, startUs, startUs + durationUs) : [];
    if ((kind.place === "picture" || CUT_OUT.includes(m.kind)) && !pieces.length) throw new EditError(`${label}: there is no clip on V1 at ${sec(startUs)} s`);
    const under = mainTrack(draft).find((s) => endOf(s) > startUs + 1000 && s.targetRange.startUs <= startUs + 1000);
    const face = under ? faceOnScreen(draft, under, startUs, startUs + durationUs) : null;
    if (!face && (kind.place === "face" || m.kind === "word-behind") && (m.x === undefined || m.y === undefined)) out.notes.push(`${label}: no face was found there, so check its place with view_timeline`);

    if (CUT_OUT.includes(m.kind)) {
      for (const piece of pieces) {
        const old = draft.videoSegments.find((s) => s.id === piece.id)!.mask;
        changePicture(draft, piece, id, {
          mask: { rimGlow: 0, rimColor: "#ffffff", feather: 0.2, ...old, kind: "ai-matte", ...(m.kind === "spotlight" ? { bgMode: "dim-bg" as const, light: 0.26 } : { bgMode: old?.bgMode ?? "original" }) },
        });
      }
    }
    if (m.kind === "punch-in" || m.kind === "slow-push") {
      const zoom = m.zoom ?? (m.kind === "punch-in" ? 1.28 : 1.14);
      const [fx, fy] = [(m.x ?? (face?.x ?? 0.5) * 100) / 100 - 0.5, (m.y ?? (face?.y ?? 0.42) * 100) / 100 - 0.5];
      const [first, last] = [pieces[0].targetRange.startUs, endOf(pieces[pieces.length - 1])];
      const share = (at: number) => (m.kind === "punch-in" ? 1 - Math.pow(1 - Math.min(1, (at - first) / 130_000), 3) : (at - first) / (last - first));
      for (const piece of pieces) {
        const now = draft.videoSegments.find((s) => s.id === piece.id)!;
        const pose = (offsetUs: number, i: number): TransformKeyframe => {
          const z = 1 + (zoom - 1) * share(piece.targetRange.startUs + offsetUs);
          // The face stays where it is, everything else grows away from it
          return { id: `${piece.id}-k${i}`, offsetUs, scale: now.scale * z, xOffset: fx - z * (fx - now.xOffset), yOffset: fy - z * (fy - now.yOffset), rotationDeg: now.rotationDeg, opacity: now.opacity };
        };
        const long = piece.targetRange.durationUs;
        const parts = Math.max(2, Math.ceil(long / 400_000));
        const steps = m.kind === "punch-in" ? [0, 33_000, 67_000, 100_000, 133_000, long] : Array.from({ length: parts + 1 }, (_, i) => (long * i) / parts);
        changePicture(draft, piece, id, { keyframes: steps.filter((t) => t <= long).map((t, i) => pose(Math.round(t), i)), keyframeInterpolation: "spline" });
      }
    }
    if (m.kind === "grey") for (const piece of pieces) changePicture(draft, piece, id, { gradeOverride: { ...piece.gradeOverride, saturation: -1, contrast: 0.14 } });
    if (m.kind === "paper") {
      const upright = draft.aspectRatio !== "16:9";
      const small = upright ? { x: 50, y: 70, scale: 0.5 } : { x: 74, y: 52, scale: 0.6 };
      const ratio = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 }[draft.aspectRatio];
      const flat = { turn: 0, tilt: 0, roll: 0, lookX: 0.5, lookY: 0.5 };
      const [first, last] = [pieces[0].targetRange.startUs, endOf(pieces[pieces.length - 1])];
      for (const piece of pieces) {
        const local = (at: number) => (at - piece.targetRange.startUs) / US_PER_SEC;
        changePicture(draft, piece, id, {
          keyframes: [],
          screen: {
            look: "card", ratio, backdrop: [PAPER, PAPER], shadow: 0.5,
            keys: [
              { at: local(first), x: 50, y: 50, scale: 1, ...flat }, { at: local(first + 420_000), ...small, ...flat, roll: -1.5, ease: "snap" },
              { at: local(last - 300_000), ...small, ...flat, roll: -1.5, ease: "linear" }, { at: local(last), x: 50, y: 50, scale: 1, ...flat, ease: "smooth" },
            ],
          } as VideoSegment["screen"],
        });
      }
    }
    if (m.kind === "split" || m.kind === "b-roll") {
      need(m.media, "`media`, an imported video or picture");
      overlay(draft, m, id, label, startUs, durationUs, m.kind === "split");
      if (m.kind === "split") {
        const upright = draft.aspectRatio !== "16:9";
        for (const piece of pieces) {
          const now = draft.videoSegments.find((s) => s.id === piece.id)!;
          const [x, y] = [face?.x ?? 0.5, face?.y ?? 0.42];
          const shift = (to: number, from: number) => Math.max(0, Math.min(0.5, to - from));
          changePicture(draft, piece, id, { keyframes: [], ...(upright ? { yOffset: now.yOffset + shift(0.74, y) } : { xOffset: now.xOffset + shift(0.75, x) }) });
        }
      }
    }

    const look = kind.look;
    if (look && (m.kind !== "spotlight" || m.text) && (m.kind !== "paper" || m.text || m.items)) {
      const count = m.number && { from: m.number.from ?? 0, to: m.number.to, prefix: m.number.prefix, suffix: m.number.suffix };
      if (["word-behind", "crayon", "tape", "stamp", "comment", "follow", "title"].includes(m.kind)) need(m.text || (m.kind === "title" && m.items), "`text`");
      if (["checklist", "messages", "names"].includes(m.kind)) need(m.items, "`items`");
      if (m.kind === "strike" || m.kind === "versus") need(m.items?.length === 2, "two `items`");
      if (m.kind === "number") need(m.number, "`number`");
      const picture = m.kind === "photo" ? photoOf(draft, m, label) : undefined;
      const press = m.kind === "comment" ? Math.min(life - 0.9, 0.35 + (m.text ?? "").length * 0.09 + 0.3) : Math.min(1.1, life * 0.5);
      const ui: UiCard = {
        look,
        ...(lines ? { lines } : {}), ...(m.values ? { values: m.values } : {}), ...(m.tilt !== undefined ? { tilt: m.tilt } : m.kind === "tape" ? { tilt: -3 } : m.kind === "stamp" ? { tilt: -8 } : m.kind === "photo" ? { tilt: 2.5 } : {}),
        ...(count ? { count: { ...count, ...(m.kind === "countdown" ? { from: m.number?.from ?? m.number?.to ?? 3, to: 1 } : {}) } } : m.kind === "countdown" ? { count: { from: 3, to: 1 } } : {}),
        ...(m.kind === "comment" || m.kind === "follow" ? { press: Math.round(press * 100) / 100 } : {}),
        ...(m.kind === "comment" ? { type: [0.35, Math.round((press - 0.3) * 100) / 100] as [number, number] } : {}),
        ...(m.kind === "paper" ? { theme: "light" as const } : {}),
        ...(kind.place === "face" ? { size: [Math.min(92, (face?.w ?? 0.36) * (look === "circle" ? 172 : 150)), Math.min(80, (face?.h ?? 0.24) * (look === "circle" ? 165 : 150))] as [number, number] } : {}),
      };
      const place: Place = m.kind === "spotlight" ? "behind" : kind.place;
      const auto = m.kind === "paper" ? (draft.aspectRatio === "16:9" ? { x: 27, y: 48, scale: 1 } : { x: 50, y: 24, scale: 1 }) : spotFor(draft, place, face, ui, m.text ?? "");
      const sticker: StickerOverlay = {
        id: `${PREFIX}${id}`, kind: "ui-card", name: "App card", startUs, durationUs,
        xPercent: Math.round((m.x ?? auto.x) * 10) / 10, yPercent: Math.round((m.y ?? auto.y) * 10) / 10, scale: Math.round((m.scale ?? auto.scale) * 100) / 100, opacity: 1, labelText: m.text ?? "",
        ...(place === "behind" ? { layer: "behind-subject" as const } : {}), ...(m.color ? { colorHex: m.color } : place === "behind" ? { colorHex: PAPER } : m.kind === "tape" ? {} : { colorHex: RED }),
        ui, ...(picture ? { materialId: picture } : {}),
      };
      draft.stickers.push(sticker);
      if (place !== "behind") spans.push({ id, from: startUs, to: startUs + durationUs, band: kind.place === "face" ? null : band(draft, sticker) });
      if (m.sound !== false) {
        const moments = (kind.sounds ?? []).flatMap(([sfx, when, volume]) => (when === "items" ? (lines ?? [{ at: 0 }]).map((l) => ({ sfx, at: l.at, volume })) : [{ sfx, at: when === "press" ? press : Math.min(when, life - 0.1), volume }]));
        moments.forEach(({ sfx, at, volume }, n) => {
          const typing = sfx === "typing" ? { duration: Math.max(0.3, Math.min(2.4, press - 0.65)) } : {};
          out.sounds.push({ id: `${PREFIX}${id}-s${n + 1}`, media: `sfx:${sfx}`, start: Math.max(0, startUs / US_PER_SEC + at), volume, ...typing });
        });
      }
    }
    used.add(id);
    out.ids.push(id);
  }

  spans.sort((a, b) => a.from - b.from);
  spans.forEach((a, i) => {
    const clash = spans.slice(i + 1).find((b) => b.from < a.to - 150_000 && a.band && b.band && b.band[0] < a.band[1] && b.band[1] > a.band[0]);
    if (clash) out.notes.push(`${a.id} and ${clash.id} lie on each other from ${sec(clash.from)} to ${sec(Math.min(a.to, clash.to))} s. Move or shorten one`);
  });
  const all = draft.stickers.filter((s) => idOf(s) !== null).length;
  if (all > 4 && end / US_PER_SEC / all < 2.2) out.notes.push(`${all} moments in ${sec(end)} s are too many to follow. One every 3 to 6 seconds is plenty`);
  draft.stickers.sort((a, b) => a.startUs - b.startUs);
  // Counted at the end: a later moment may have cut one of these clips in two
  out.cutouts = draft.videoSegments.filter((s) => s.moment && s.mask?.kind === "ai-matte" && !s.mask.matteMaterialId).map((s) => s.id);
  out.draft = finish(draft);
  return out;
}

function photoOf(draft: DraftDocument, m: MomentInput, label: string): string {
  if (!m.media) throw new EditError(`${label}: photo needs \`media\`, an imported picture`);
  const found = footageOrPicture(draft, m.media);
  if (found.kind !== "image") throw new EditError(`${label}: "${found.name}" is a video. Use b-roll or split for videos`);
  return found.id;
}

function footageOrPicture(draft: DraftDocument, key: string): VideoMaterial {
  const short = key.split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{2,4}$/i, "").toLowerCase();
  const list = draft.materials.videos;
  const hits = list.filter((v) => v.id === key || v.name.toLowerCase() === key.toLowerCase() || v.name.toLowerCase() === short);
  if (hits.length !== 1) throw new EditError(hits.length ? `Several files are called "${key}". Use the id: ${hits.map((h) => h.id).join(", ")}` : `No media called "${key}". Imported: ${list.map((v) => v.name).join(", ")}`);
  return hits[0];
}

/** Another picture or video over the person, on V2, while the voice goes on */
function overlay(draft: DraftDocument, m: MomentInput, id: string, label: string, startUs: number, durationUs: number, half: boolean): void {
  const media = footageOrPicture(draft, m.media!);
  const over = draft.videoSegments.find((s) => s.trackIndex === 1 && s.targetRange.startUs < startUs + durationUs - 1000 && endOf(s) > startUs + 1000);
  if (over) throw new EditError(`${label}: V2 already has a clip there (${over.id})`);
  const from = us(m.source_start ?? 0);
  if (media.kind === "video" && from + durationUs > media.durationUs + 40_000) throw new EditError(`${label}: "${media.name}" has only ${sec(media.durationUs - from)} s left after ${sec(from)} s`);
  const frame = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 }[draft.aspectRatio];
  const upright = draft.aspectRatio !== "16:9";
  const shape = media.width / media.height;
  const crop = { top: 0, right: 0, bottom: 0, left: 0 };
  // Cut to the shape of the half it fills
  const want = half ? (upright ? frame * 2 : frame / 2) : frame;
  if (shape > want) crop.left = crop.right = (1 - want / shape) / 2;
  else crop.top = crop.bottom = (1 - shape / want) / 2;
  const place = !half ? { xOffset: 0, yOffset: 0 } : upright ? { xOffset: 0, yOffset: -0.25 } : { xOffset: -0.25, yOffset: 0 };
  const still = media.kind === "image" && !half;
  const key = (n: number, offsetUs: number, scale: number): TransformKeyframe => ({ id: `${PREFIX}${id}-k${n}`, offsetUs, scale, ...place, rotationDeg: 0, opacity: 1 });
  draft.videoSegments.push({
    id: `${PREFIX}${id}-v2`, materialId: media.id, sourceRange: { startUs: media.kind === "video" ? from : 0, durationUs }, targetRange: { startUs, durationUs }, speed: 1,
    transitionIn: { kind: "none", durationUs: 0 }, ...createDefaultSegmentFields(1), scale: 1, ...place, crop, fitMode: half ? "contain" : "cover", muted: true, volume: 0,
    // A photo that stands still looks like a mistake
    ...(still ? { keyframes: [key(0, 0, 1), key(1, durationUs, 1.09)] } : {}),
  } as VideoSegment);
}

/* ---------- What agents read ---------- */

export const TALK_RECIPE = {
  what: "For a person who talks to the camera: reels, tutorials, podcasts, ads. Everything lands on the timeline as normal clips, stickers and sounds",
  steps: [
    "1. import_media the video, then start_talk_edit. It writes down the words, cuts the pauses, frames the face for the chosen shape and writes captions. Long videos: wait_for_job",
    "2. Read the words. Repair names with get_words fix (\"clot code\" to \"Claude Code\"). Take out second tries, false starts and sentences nobody needs with cut_talk remove",
    "3. Write a plan before you add anything: which sentence is the hook, which 4 to 8 words deserve a moment, what is asked at the end",
    "4. add_moments in one call, each with `on` and the words it belongs to",
    "5. talk_captions with keywords: the names, numbers and verbs that carry the sentence, one in a line at most",
    "6. view_timeline in the middle of every moment. Is the face free, can every word be read, does a word behind the head still make sense? Fix by sending the same id again",
    "7. export_video",
  ],
  taste: [
    "One moment every 3 to 6 seconds, 1.5 to 4 s long. After a big one, leave the face alone for a while",
    "The first 2 seconds decide. Start on the strongest sentence, with a title, a word-behind or a photo, never with a greeting",
    "A moment shows what is said, it does not repeat it: a list gets a checklist, a number counts, a change gets strike, a \"no\" gets a stamp, a name gets tape, a screenshot gets photo",
    "Use 4 or 5 kinds in one video, not all of them, and no kind three times in a row. One accent colour",
    "punch-in on the word that matters, slow-push on the serious sentence. Not both close together",
    "Show other pictures (b-roll, split) when the person describes something that can be seen",
    "Only true numbers, and logos or pictures only when the person may use them",
  ],
  moments: Object.fromEntries(Object.entries(MOMENT_KINDS).map(([name, k]) => [name, k.what])),
  example: [
    { id: "hook", kind: "word-behind", on: "black hole", text: "BLACK HOLE" },
    { id: "myth", kind: "strike", on: "not holes", items: [{ text: "a hole" }, { text: "a crushed star" }] },
    { id: "why", kind: "checklist", on: "three things", text: "How it forms", items: [{ text: "Star runs out of fuel", on: "runs out" }, { text: "It collapses", on: "collapses" }, { text: "Gravity wins", on: "gravity" }] },
    { id: "wow", kind: "punch-in", on: "nothing can escape" },
    { id: "ask", kind: "comment", on: "comment", text: "SPACE" },
  ],
};

/* ---------- The tools ---------- */

interface Bench {
  editor: EditorPort;
  tool: <S extends z.ZodRawShape>(name: string, description: string, shape: S, run: (args: z.infer<z.ZodObject<S>>) => Promise<Awaited<ReturnType<ToolSpec["run"]>>["content"]>, opts?: { readOnly?: boolean }) => void;
  quickOrJob: (name: string, work: (job: Job) => Promise<unknown>) => Promise<Awaited<ReturnType<ToolSpec["run"]>>["content"]>;
  outcome: (draft: DraftDocument, changed: string, ids?: string[]) => Promise<Record<string, unknown>>;
  makeCutouts: (ids: string[], state: Job) => Promise<string>;
}

/** The words as sentences, with the second of each word when the stretch is short */
export function describeWords(draft: DraftDocument, fromSec = 0, toSec = Infinity) {
  const words = wordsOnTimeline(draft).filter((w) => w.endUs > fromSec * US_PER_SEC && w.startUs < toSec * US_PER_SEC);
  const lines = captionLines(words, 14);
  const close = words.length <= 220;
  return {
    words: words.length,
    said: lines.map((line) => (close ? line.map((w, i) => (i === 0 || i % 3 === 0 ? `[${sec(w.startUs)}] ${w.text}` : w.text)).join(" ") : `[${sec(line[0].startUs)}] ${line.map((w) => w.text).join(" ")}`)),
    ...(words.length ? {} : { note: "Nobody is heard there. Is the talking video on V1 with its sound on?" }),
  };
}

const talkingMedia = (draft: DraftDocument): string[] => [...new Set(mainTrack(draft).filter((s) => !s.muted && draft.materials.videos.some((m) => m.id === s.materialId && m.kind === "video")).map((s) => s.materialId))];

const hearing = {
  language: z.string().regex(/^[a-z]{2}$/).optional().describe("Two letters: en (default), es, de, hi, ja, ..."),
  careful: z.boolean().optional().describe("true: a bigger speech model for accents, noise and languages other than English. About 3 times slower, 250 MB once"),
};
const captionShape = {
  style: z.enum(["talk-clean", "talk-bold", "talk-bar"]).optional().describe("talk-clean = white words as they are said, keywords in a gold serif (default). talk-bold = two or three huge words at a time. talk-bar = on a black bar, the spoken word in red"),
  keywords: z.array(z.string().max(60)).max(60).optional().describe("Words that stand out: names, numbers, strong verbs"),
  words_per_line: z.number().int().min(1).max(8).optional().describe("Default 4, talk-bold 2"),
  y: z.number().min(5).max(95).optional().describe("Percent of the frame. Default: under the face, above the buttons of the apps"),
  size: z.number().min(16).max(120).optional().describe("px at 720p. Default 44"),
};

type CaptionInput = { style?: "talk-clean" | "talk-bold" | "talk-bar"; keywords?: string[]; words_per_line?: number; y?: number; size?: number };
export function setTalkCaptions(draft: DraftDocument, input: CaptionInput): DraftDocument {
  const old = draft.talk;
  const style = input.style ?? (old?.style as CaptionInput["style"]) ?? "talk-clean";
  const face = mainTrack(draft).map((s) => faceOnScreen(draft, s, s.targetRange.startUs, endOf(s))).find(Boolean);
  const under = draft.aspectRatio === "16:9" ? 86 : Math.max(62, Math.min(74, face ? (face.y + face.h * 0.62) * 100 + 5 : 66));
  return layCaptions({
    ...structuredClone(draft),
    talk: {
      style, keywords: input.keywords?.map((k) => k.toLowerCase()) ?? old?.keywords ?? [],
      mostWords: input.words_per_line ?? (old && old.style === style ? old.mostWords : style === "talk-bold" ? 2 : TALK_DEFAULTS.mostWords),
      yPercent: Math.round((input.y ?? old?.yPercent ?? under) * 10) / 10, fontSizePx: input.size ?? old?.fontSizePx ?? TALK_DEFAULTS.fontSizePx,
    },
  });
}

export function addTalkTools({ editor, tool, quickOrJob, outcome, makeCutouts }: Bench): void {
  const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value) });

  tool("start_talk_edit", "Begin a video in which somebody talks to the camera (reel, tutorial, podcast, ad). In one go: puts the video on V1 with its sound, writes down every word, frames the face for the shape, cuts the pauses but keeps a breath, and writes captions. Gives back the words with their seconds. Then cut_talk, add_moments and talk_captions. Read list_options talk-recipe first.",
    {
      media: z.string().optional().describe("Imported video. Default: the one on V1, or the only one there is"),
      shape: z.enum(["9:16", "1:1", "16:9"]).optional().describe("Default 9:16"),
      cut_pauses: z.boolean().optional().describe("Default true"),
      captions: z.enum(["talk-clean", "talk-bold", "talk-bar", "none"]).optional().describe("Default talk-clean"),
      ...hearing,
      replace_all: z.boolean().optional().describe("true: takes everything else off the timeline first"),
    },
    async ({ media, shape = "9:16", cut_pauses = true, captions = "talk-clean", language, careful, replace_all = false }) => {
      const draft = await editor.draft();
      const videos = draft.materials.videos.filter((m) => m.kind === "video");
      const onMain = [...new Set(mainTrack(draft).map((s) => s.materialId))];
      const pick = media ? footageNamed(draft, media) : (videos.find((v) => onMain.length === 1 && v.id === onMain[0]) ?? (videos.length === 1 ? videos[0] : undefined));
      if (!pick) throw new EditError(videos.length ? `Which video? Give \`media\`: ${videos.map((v) => `"${v.name}"`).join(", ")}` : "Import the talking video first, with import_media");
      const busy = draft.videoSegments.some((s) => s.materialId !== pick.id) || draft.captions.length + draft.effects.length + draft.stickers.length > 0 || mainTrack(draft).length > 1;
      if (busy && !replace_all) throw new EditError("There is an edit on the timeline already. Pass replace_all: true to begin again with this video, or go on with cut_talk, talk_captions and add_moments");
      return quickOrJob("Listening to the video", async (state) => {
        const report = (t: string) => (state.progress = t);
        await editor.hearSpeech(pick.id, { language, model: careful ? "careful" : undefined, again: careful }, report);
        await editor.findFaces(pick.id, report);
        let removed = 0;
        let framed = false;
        const after = await editor.change((d) => {
          const source = d.materials.videos.find((m) => m.id === pick.id)!;
          const long = Math.floor((source.durationUs * d.fps) / US_PER_SEC) * (US_PER_SEC / d.fps);
          let next: DraftDocument = {
            ...structuredClone(d), aspectRatio: shape, captions: [], effects: [], stickers: [], talk: undefined,
            audioSegments: replace_all ? [] : d.audioSegments,
            videoSegments: [{
              id: "talk", materialId: source.id, sourceRange: { startUs: 0, durationUs: Math.round(long) }, targetRange: { startUs: 0, durationUs: Math.round(long) }, speed: 1,
              transitionIn: { kind: "none", durationUs: 0 }, ...createDefaultSegmentFields(0), scale: 1, xOffset: 0, yOffset: 0, fitMode: "cover", wholeFootage: true, muted: false, volume: 1,
            } as VideoSegment],
          };
          const crop = cropToFace(next, next.videoSegments[0]);
          framed = Boolean(crop);
          if (crop) next.videoSegments[0].crop = crop;
          next = finish(next);
          if (cut_pauses) {
            const cut = takeOut(next, pausesOnTimeline(next, 0.4, 0.16));
            removed = cut.removedUs;
            next = finish(cut.draft);
          }
          return captions === "none" ? next : setTalkCaptions(next, { style: captions });
        }, "Agent: talking video");
        const faces = after.materials.videos.find((m) => m.id === pick.id)?.faces?.length ?? 0;
        return {
          ...(await outcome(after, `"${pick.name}" is on V1 in ${mainTrack(after).length} clip(s), ${sec(removed)} s of pauses are out`)),
          face: faces ? (framed ? "found, and the picture is framed round it" : "found") : "not found, so check the picture with view_timeline",
          ...describeWords(after),
        };
      });
    });

  tool("get_words", "Read what is said in the talking video, with timeline seconds. `fix` repairs words that were heard wrong, everywhere, captions included. The first call for a video listens to it, which can take a minute or more.",
    {
      from: second.optional(), to: second.optional(),
      fix: z.array(z.object({ heard: z.string().min(1).max(80), right: z.string().min(1).max(80) }).strict()).max(60).optional(),
      ...hearing,
      again: z.boolean().optional().describe("Listen again, for example with careful or another language"),
    },
    async ({ from, to, fix, language, careful, again }) => {
      const ids = talkingMedia(await editor.draft());
      if (!ids.length) throw new EditError("No video with its sound on is on V1. Begin with start_talk_edit, or give the clip a volume with set_clips");
      return quickOrJob("Listening to the video", async (state) => {
        for (const id of ids) await editor.hearSpeech(id, { language, model: careful ? "careful" : undefined, again }, (t) => (state.progress = t));
        let fixed = 0;
        for (const id of fix?.length ? ids : []) fixed += await editor.fixWords(id, fix!);
        const heard = await editor.draft();
        const after = heard.talk && (fixed || again) ? await editor.change(layCaptions, "Agent: words") : heard;
        return { ...(fix ? { fixed } : {}), ...describeWords(after, from, to) };
      });
    });

  tool("cut_talk", "Take stretches out of a talking video and close the gaps: pauses, second tries, sentences nobody needs. Captions, moments and sounds move along, music plays on. Look at get_words for the seconds.",
    {
      pauses: z.boolean().optional().describe("Cut the pauses"),
      longer_than: z.number().min(0.15).max(5).optional().describe("Pauses longer than this many seconds. Default 0.4"),
      keep: z.number().min(0).max(1).optional().describe("Seconds of each pause that stay as a breath. Default 0.16"),
      remove: z.array(z.object({ from: second, to: second }).strict()).max(100).optional().describe("Timeline seconds as they are now, before this cut"),
      remove_words: z.array(z.object({ text: z.string().min(1).max(300), after: second.optional() }).strict()).max(60).optional().describe("Takes these words out, from the first to the last of them. `after`: the first time they are said after this second"),
    },
    async ({ pauses = false, longer_than = 0.4, keep = 0.16, remove = [], remove_words = [] }) => {
      if (!pauses && !remove.length && !remove_words.length) throw new EditError("Say what to cut: pauses: true, remove or remove_words");
      if (pauses && keep >= longer_than) throw new EditError("`keep` has to be shorter than `longer_than`");
      let removed = 0;
      const after = await editor.change((d) => {
        const words = wordsOnTimeline(d);
        if ((pauses || remove_words.length) && !words.length) throw new EditError("The words are not known yet. Call get_words first");
        const spans = [...(pauses ? pausesOnTimeline(d, longer_than, keep) : []), ...remove.map((r): [number, number] => [us(r.from), us(r.to)])];
        for (const { text: phrase, after: later = 0 } of remove_words) {
          const found = findSaid(words, phrase, us(later));
          if (!found) throw new EditError(`"${phrase}" is not said${later ? ` after ${later} s` : ""}. Nothing was changed`);
          const next = words[words.indexOf(found[found.length - 1]) + 1];
          const last = found[found.length - 1].endUs;
          // Up to the next word, so no hole stays where the words were
          spans.push([Math.max(0, found[0].startUs - 30_000), next && next.startUs - last < 700_000 ? next.startUs - 50_000 : last + 60_000]);
        }
        const cut = takeOut(d, spans);
        removed = cut.removedUs;
        if (!removed) throw new EditError(pauses ? "There is no pause that long left. Nothing was changed" : "Nothing lies there. Nothing was changed");
        return layCaptions(finish(cut.draft));
      }, "Agent: cut the talk");
      return [text({ ...(await outcome(after, `${sec(removed)} s cut out`)), ...describeWords(after) })];
    });

  tool("talk_captions", "Captions of what is said, word by word, in the right place under the face. They follow every later cut and make room for moments by themselves. Fields left out stay as they are.",
    { ...captionShape, off: z.boolean().optional().describe("true: takes them away") },
    async ({ off, ...input }) => {
      const after = await editor.change((d) => {
        if (off) return layCaptions({ ...structuredClone(d), talk: undefined });
        if (!wordsOnTimeline(d).length) throw new EditError("The words are not known yet. Call get_words first");
        return setTalkCaptions(d, input);
      }, "Agent: captions");
      const lines = after.captions.filter((c) => c.id.startsWith(TALK_LINE));
      return [text(await outcome(after, off ? "captions are off" : `${lines.length} caption lines`))];
    });

  tool("add_moments", `Put moments on what is said: crossed-out words, paper checklists that tick along, a huge word behind the head, counting numbers, zooms onto the face, b-roll. Each finds its place beside the face, brings a quiet sound and becomes normal items. kinds: ${Object.keys(MOMENT_KINDS).join(", ")}. list_options talk-recipe says what each one is for. word-behind and spotlight cut the person out first, then call wait_for_job.`,
    {
      moments: z.array(momentSchema).max(40).optional(),
      remove: z.array(z.string()).max(60).optional().describe("Ids of moments to take off"),
      remove_all: z.boolean().optional(),
    },
    async ({ moments = [], remove = [], remove_all = false }) => {
      if (!moments.length && !remove.length && !remove_all) throw new EditError("Give moments, remove or remove_all");
      let built: BuiltMoments | null = null;
      let removed: string[] = [];
      const make = (d: DraftDocument) => {
        const cleared = remove_all || remove.length ? removeMoments(d, remove_all ? "all" : remove) : { draft: d, removed: [] };
        removed = cleared.removed;
        const unknown = remove.filter((id) => !removed.includes(id));
        if (unknown.length) throw new EditError(`No moment is called ${unknown.join(", ")}. Nothing was changed`);
        built = moments.length ? buildMoments(cleared.draft, moments) : { draft: finish(cleared.draft), ids: [], cutouts: [], sounds: [], notes: [] };
        return built;
      };
      // Once without changing anything: a wrong word is found before sounds are added
      const wanted = builtInSounds(make(await editor.draft()).sounds);
      if (wanted.length) await editor.addSfx(wanted);
      const after = await editor.change((d) => {
        const result = make(d);
        const music = d.activeAudioId;
        const heard = result.sounds.length ? setSounds(result.draft, result.sounds, false) : result.draft;
        return layCaptions({ ...heard, activeAudioId: music });
      }, "Agent: moments");
      const { ids, cutouts, notes } = built as unknown as BuiltMoments;
      const done = [removed.length && `${removed.length} moment(s) taken off`, ids.length && `${ids.length} moment(s) added`].filter(Boolean).join(", ");
      const say = async (d: DraftDocument) => {
        const result = await outcome(d, done, ids);
        const check = [...((result.check as string[]) ?? []), ...notes];
        const places = d.stickers.flatMap((s) => (idOf(s) && ids.includes(idOf(s)!) ? [{ id: idOf(s), from: sec(s.startUs), to: sec(s.startUs + s.durationUs), x: s.xPercent, y: s.yPercent }] : []));
        return { ...result, places, ...(check.length ? { check } : {}) };
      };
      if (!cutouts.length) return [text(await say(after))];
      return quickOrJob("Cutting the person out", async (state) => {
        await makeCutouts(cutouts, state);
        return say(await editor.draft());
      });
    });
}
