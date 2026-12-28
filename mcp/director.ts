/**
 * What a director does before and after the cutting: knowing the shots, having an idea, planning it on the
 * song, and looking at the result with a cold eye. Everything here only reads and counts; the seeing is the agent's.
 */
import { z } from "zod";
import { footageMaterials } from "../src/engine/aiDirectorRecut";
import { momentsOf, shotsOf } from "../src/engine/landing";
import { timelineMusic, type TimelineMusic } from "../src/engine/musicSync";
import { fromBase64 } from "../src/engine/projectFile";
import { US_PER_SEC, type DraftDocument, type ShotNote, type VideoMaterial } from "../src/engine/types";
import { BLUEPRINTS, SHOT_SIZES, type Blueprint, type ShotSize } from "./blueprints";
import { cutInside, EditError, footageNamed, onFrame, songOf, type ClipInput } from "./timeline";

const us = (sec: number) => Math.round(sec * US_PER_SEC);
const sec = (t: number) => Math.round(t / 1000) / 1000;
const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
const second = z.number().min(0).max(3600);
const names = <T extends string>(list: readonly T[]) => z.enum(list as unknown as [T, ...T[]]);
const MOVES = ["left", "right", "in", "out", "still"] as const;

/* ---------- Shots ---------- */

export interface Shot {
  /** Letter of the file and the second the shot starts, such as "A12.4" */
  id: string;
  material: VideoMaterial;
  startUs: number;
  endUs: number;
  /** How much moves in it, 0..1 */
  movement: number;
}

const videosOf = (draft: DraftDocument) => footageMaterials(draft).filter((m) => m.kind === "video");
const letterOf = (i: number) => (i < 26 ? "" : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + (i % 26));
/** A shot shorter than this is a flash or a mistake of the search */
const SHORTEST_US = 300_000;

export function shotsIn(draft: DraftDocument, material: VideoMaterial): Shot[] {
  const letter = letterOf(videosOf(draft).findIndex((m) => m.id === material.id));
  const { movement } = material;
  const values = (movement && fromBase64(movement.values)) || new Uint8Array(0);
  return shotsOf(material)
    .filter((s) => s.endUs - s.startUs >= SHORTEST_US)
    .map(({ startUs, endUs }) => {
      const at = (t: number) => (movement ? Math.max(0, Math.round((t - movement.startUs) / movement.stepUs)) : 0);
      return { id: `${letter}${(startUs / US_PER_SEC).toFixed(1)}`, material, startUs, endUs, movement: Math.round(mean([...values.slice(at(startUs), at(endUs))]) / 2.55) / 100 };
    });
}

const allShots = (draft: DraftDocument) => videosOf(draft).flatMap((m) => shotsIn(draft, m));

function shotNamed(shots: Shot[], id: string): Shot {
  const shot = shots.find((s) => s.id.toLowerCase() === id.trim().toLowerCase());
  if (!shot) throw new EditError(`No shot is called "${id}". list_shots gives the names, such as ${shots.slice(0, 3).map((s) => s.id).join(", ") || "A0.0 (nothing is scanned yet)"}`);
  return shot;
}

/** The same shot, although a longer scan may have moved its edges by a frame */
const isOf = (note: ShotNote, mediaId: string, us: number) => note.mediaId === mediaId && us >= note.startUs - 60_000 && us < note.endUs;
const noteOf = (draft: DraftDocument, shot: Shot) => draft.director?.shots.find((n) => isOf(n, shot.material.id, (shot.startUs + shot.endUs) / 2));

/** Footage is searched in blocks of this length, so paging through it does not search twice */
const BLOCK_SEC = 600;
export const SHOTS_A_PAGE = 20;

export function blockAt(from: number) {
  const start = Math.floor(from / BLOCK_SEC) * BLOCK_SEC;
  return { startUs: us(start), endUs: us(start + BLOCK_SEC) };
}

export const isScanned = (material: VideoMaterial, part: { startUs: number; endUs: number }) =>
  !!material.sceneCuts && material.sceneCuts.startUs <= part.startUs && material.sceneCuts.endUs >= Math.min(part.endUs, material.durationUs) - 100_000;

export function shotPage(draft: DraftDocument, media: string, from = 0) {
  const material = footageNamed(draft, media);
  if (!material.sceneCuts) throw new EditError(`"${material.name}" could not be scanned. Look at it with view_footage instead`);
  const rest = shotsIn(draft, material).filter((s) => s.endUs > us(from) + SHORTEST_US);
  const page = rest.slice(0, SHOTS_A_PAGE);
  const more = rest[SHOTS_A_PAGE]?.startUs ?? (material.sceneCuts.endUs < material.durationUs - 500_000 ? material.sceneCuts.endUs : undefined);
  return {
    cells: page.map((s) => ({ label: s.id, at: (s.startUs + s.endUs) / 2 / US_PER_SEC })),
    material,
    text: {
      media: material.name,
      shots: page.map((s) => `${s.id}: ${sec(s.startUs)} to ${sec(s.endUs)}, movement ${s.movement}${noteOf(draft, s) ? ", noted" : ""}`),
      ...(more === undefined ? { end: "These are the last shots" } : { next: `list_shots with from ${sec(more)}` }),
    },
  };
}

export const noteSchema = z
  .object({
    shot: z.string().describe("Name from list_shots, such as A12.4"),
    who: z.string().max(80).optional().describe("Who or what it shows, always with the same word: \"girl\", \"dragon\", \"nobody\""),
    size: names(SHOT_SIZES).optional().describe("wide = whole place or figure, half = waist up or two people, close = face, detail = eyes, a hand, an object"),
    feeling: z.string().max(80).optional().describe("One or two words: what a viewer feels here"),
    about: z.string().max(160).optional().describe("What happens"),
    moves: names(MOVES).optional().describe("Where the main movement on screen goes. in / out = towards us / away"),
    strength: z.number().int().min(1).max(5).optional().describe("1 = filler, 3 = useful, 5 = the few pictures people would remember. At most one in ten is a 5"),
    focus: z
      .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
      .strict()
      .optional()
      .describe("Place of the face or main subject in the footage, x and y from 0 to 1 from top left"),
  })
  .strict();

export function noteShots(draft: DraftDocument, inputs: Array<z.infer<typeof noteSchema>>): DraftDocument {
  const shots = allShots(draft);
  const notes = [...(draft.director?.shots ?? [])];
  for (const { shot: id, ...seen } of inputs) {
    const shot = shotNamed(shots, id);
    const i = notes.findIndex((n) => isOf(n, shot.material.id, (shot.startUs + shot.endUs) / 2));
    const note: ShotNote = { ...notes[i], mediaId: shot.material.id, startUs: shot.startUs, endUs: shot.endUs, ...JSON.parse(JSON.stringify(seen)) };
    if (i < 0) notes.push(note);
    else notes[i] = note;
  }
  return { ...draft, director: { ...draft.director, shots: notes } };
}

/** The notes again, best shots first, for choosing */
export function describeNotes(draft: DraftDocument) {
  const shots = allShots(draft);
  const rows = shots.flatMap((s) => {
    const n = noteOf(draft, s);
    return n ? [{ strength: n.strength ?? 0, line: `${s.id} (${((s.endUs - s.startUs) / US_PER_SEC).toFixed(1)} s) ${[n.strength && `strength ${n.strength}`, n.size, n.who, n.feeling, n.about, n.moves && `moves ${n.moves}`, n.focus && `focus (${n.focus.x.toFixed(2)}, ${n.focus.y.toFixed(2)})`].filter(Boolean).join(", ")}` }] : [];
  });
  return rows.sort((a, b) => b.strength - a.strength).map((r) => r.line);
}

/* ---------- The song as a frame for the plan ---------- */

/** Beats as a person taps them: not faster than this and not slower */
const [FASTEST_TAP, SLOWEST_TAP] = [0.36, 0.75];

interface Grid {
  stepUs: number;
  /** Time of a beat counted from the drop. Fractions lie between beats, and beyond the last one it goes on evenly */
  at: (beat: number) => number;
  nearest: (us: number) => number;
}

function gridFrom(music: TimelineMusic, dropUs: number): Grid {
  const gaps = music.beatsUs.slice(1).map((t, i) => t - music.beatsUs[i]).sort((a, b) => a - b);
  let stepUs = gaps[Math.floor(gaps.length / 2)] ?? 500_000;
  let every = 1;
  while (stepUs / US_PER_SEC < FASTEST_TAP) [stepUs, every] = [stepUs * 2, every * 2];
  while (stepUs / US_PER_SEC > SLOWEST_TAP) [stepUs, every] = [stepUs / 2, every / 2];
  const at = (beat: number) => {
    const even = dropUs + beat * stepUs;
    const first = music.beatsUs.reduce((best, t, i) => (Math.abs(t - dropUs) < Math.abs(music.beatsUs[best] - dropUs) ? i : best), 0);
    const known = Number.isInteger(beat * every) ? music.beatsUs[first + beat * every] : undefined;
    // A beat that was found wins, unless the tempo jumped in between
    return known !== undefined && Math.abs(known - even) < stepUs * 0.45 ? known : Math.round(even);
  };
  return { stepUs, at, nearest: (t) => at(Math.round((t - dropUs) / stepUs)) };
}

const closest = (list: number[], us: number) => list.reduce((best, t) => (Math.abs(t - us) < Math.abs(best - us) ? t : best), list[0] ?? us);

/** Where the edit turns: a strong drop with enough song around it, or the biggest step up in loudness */
function turnOf(music: TimelineMusic, fromUs: number, toUs: number): { atUs: number; found: boolean } {
  const fits = (t: number) => t >= fromUs + 3 * US_PER_SEC && t <= toUs - 4 * US_PER_SEC;
  const drop = music.dropsUs.find(fits);
  if (drop !== undefined) return { atUs: drop, found: true };
  const steps = music.sections.slice(1).map((s, i) => ({ atUs: s.startUs, rise: s.energy - music.sections[i].energy })).filter((s) => fits(s.atUs) && s.rise > 0.1);
  steps.sort((a, b) => b.rise - a.rise);
  if (steps[0]) return { atUs: steps[0].atUs, found: true };
  const middle = fromUs + (toUs - fromUs) * 0.4;
  return { atUs: closest(music.barsUs, middle), found: false };
}

function musicOf(draft: DraftDocument, media?: string) {
  const song = songOf(draft, media);
  const music = timelineMusic({ ...draft, activeAudioId: song.id })!;
  return { song, music, placed: draft.audioSegments.some((a) => a.materialId === song.id) };
}

/* ---------- Blueprints ---------- */

export const blueprintShape = {
  blueprint: names(BLUEPRINTS.map((b) => b.id)).optional().describe("Leave out to read what each one is for"),
  media: z.string().optional().describe("The song. Default: the one in use"),
  length: z.number().min(8).max(240).optional().describe("Seconds, when the song is not on the timeline yet. Default 35"),
  drop: second.optional().describe("Where the edit turns, when you hear it somewhere else"),
};

export const listBlueprints = () => BLUEPRINTS.map(({ id, use_when, idea }) => ({ id, use_when, idea }));

interface Slot {
  at: number;
  duration: number;
  size: ShotSize;
  show: string;
}

const SHORTEST_QUIET_US = 1_100_000;

export function fitBlueprint(draft: DraftDocument, input: { blueprint: string; media?: string; length?: number; drop?: number }) {
  const plan = BLUEPRINTS.find((b) => b.id === input.blueprint) as Blueprint;
  const { song, music, placed } = musicOf(draft, input.media);
  const notes: string[] = [];
  let [startUs, endUs] = [music.startUs, music.endUs];
  let turn = input.drop !== undefined ? { atUs: us(input.drop), found: true } : turnOf(music, startUs, endUs);
  const lengthUs = us(input.length ?? 35);
  if (!placed && endUs - startUs > lengthUs) {
    // The part of the song around its drop, beginning on a bar
    const wish = Math.max(startUs, Math.min(endUs - lengthUs, turn.atUs - lengthUs * 0.42));
    startUs = Math.min(closest(music.barsUs, wish), endUs - lengthUs);
    endUs = Math.min(endUs, startUs + lengthUs);
  }
  if (turn.atUs <= startUs || turn.atUs >= endUs) throw new EditError(`The drop has to lie inside the edit, between ${sec(startUs)} and ${sec(endUs)} s`);
  if (!turn.found) notes.push("This song has no clear drop. The turn is only a place that suits; pass `drop` if you hear a better one");
  const grid = gridFrom(music, turn.atUs);
  turn = { ...turn, atUs: grid.at(0) };
  const place = (t: number) => sec(t - (placed ? 0 : startUs));

  const slots: Array<Slot & { part: string }> = [];
  const add = (part: string, from: number, to: number, { size, show }: { size: ShotSize; show: string }) =>
    slots.push({ part, at: place(from), duration: sec(to - from), size, show });

  const blackUs = turn.atUs - startUs > 6 * US_PER_SEC ? us(plan.blackSec) : 0;
  const quietEnd = turn.atUs - blackUs;
  let quiet = [...plan.before.shots];
  const lengthOf = (s: { share: number }) => (s.share / quiet.reduce((sum, x) => sum + x.share, 0)) * (quietEnd - startUs);
  while (quiet.length > 1 && quiet.some((s) => lengthOf(s) < SHORTEST_QUIET_US)) quiet = quiet.filter((s) => s !== quiet.reduce((a, b) => (b.share < a.share ? b : a)));
  let from = startUs;
  let used = 0;
  quiet.forEach((s, i) => {
    used += lengthOf(s);
    const to = i === quiet.length - 1 ? quietEnd : Math.max(from + SHORTEST_QUIET_US / 2, grid.nearest(startUs + used));
    add("before the drop", from, to, s);
    from = to;
  });

  const { shots: last } = plan.ending;
  const beatsLeft = (endUs - turn.atUs) / grid.stepUs;
  const lastBeats = Math.min(last.reduce((sum, s) => sum + s.beats, 0), beatsLeft * 0.4);
  const endAt = Math.floor(beatsLeft - lastBeats);
  let beat = 0;
  let round = 0;
  for (let i = 0; beat < endAt - 0.4; i++) {
    const shot = plan.after.phrase[i % plan.after.phrase.length];
    if (i > 0 && i % plan.after.phrase.length === 0) round++;
    const next = endAt - (beat + shot.beats) < 0.6 ? endAt : beat + shot.beats;
    add(round ? `after the drop, round ${round + 1}` : "after the drop", grid.at(beat), grid.at(next), shot);
    beat = next;
  }
  const share = lastBeats / last.reduce((sum, s) => sum + s.beats, 0);
  last.forEach((s, i) => {
    const next = beat + s.beats * share;
    add("ending", grid.at(beat), i === last.length - 1 ? endUs : grid.at(Math.round(next)), s);
    beat = Math.round(next);
  });
  if (round) notes.push("Each new round keeps the rhythm and needs new pictures, a step stronger than the last time. Do not show the same shots again");

  return {
    blueprint: plan.name, idea: plan.idea,
    song: placed ? { name: song.name, times_are: "timeline seconds" } : { name: song.name, put_it_in_with: { media: song.name, start: 0, source_start: sec(startUs), duration: sec(endUs - startUs) } },
    drop_at: place(turn.atUs), one_beat: sec(grid.stepUs),
    parts: { before_the_drop: plan.before.job, ...(blackUs ? { black: `${place(quietEnd)} to ${place(turn.atUs)}: nothing, only sound` } : {}), after_the_drop: plan.after.job, ending: plan.ending.job },
    slots: slots.filter((s) => s.duration > 0.05),
    rules: plan.rules,
    ...(notes.length ? { notes } : {}),
    next: "This is a frame, not an order. Choose a shot of yours for each slot, change what your footage or song wants differently, and hand it to plan_edit",
  };
}

/* ---------- Looking at a cut, planned or built ---------- */

interface Cut {
  atUs: number;
  endUs: number;
  mediaId: string;
  fromUs: number;
  toUs: number;
  note?: ShotNote;
  /** Name for messages */
  name: string;
}

export interface Problem {
  at?: number;
  problem: string;
  try: string;
  weight: number;
}

const lengthOf = (c: Cut) => (c.endUs - c.atUs) / US_PER_SEC;
const isLead = (note: ShotNote | undefined, lead: string) => !!note?.who?.toLowerCase().includes(lead.toLowerCase());

const sameFootage = (a: Cut, b: Cut) => a.mediaId === b.mediaId && Math.min(a.toUs, b.toUs) - Math.max(a.fromUs, b.fromUs) > 200_000;
/** A shot that comes back once, much later, is a memory. More often or sooner, or a fourth one, and it is a lack of shots */
const ECHO_AFTER_US = 6 * US_PER_SEC;
const MOST_ECHOES = 3;
function echoesIn(cuts: Cut[]): Array<{ first: Cut; again: Cut }> {
  return cuts.flatMap((again, i) => {
    const same = cuts.filter((c) => c !== again && sameFootage(c, again));
    const first = same[0];
    return same.length === 1 && cuts.indexOf(first) < i && again.atUs - first.endUs >= ECHO_AFTER_US ? [{ first, again }] : [];
  }).slice(0, MOST_ECHOES);
}

/** Everything about choice, order and length that can be counted */
function storyProblems(draft: DraftDocument, cuts: Cut[], music: TimelineMusic | null, dropUs: number | undefined): Problem[] {
  const out: Problem[] = [];
  const plan = draft.director?.plan;
  const say = (weight: number, problem: string, fix: string, atUs?: number) => out.push({ weight, problem, try: fix, ...(atUs === undefined ? {} : { at: sec(atUs) }) });

  const bare = cuts.filter((c) => !c.note);
  if (bare.length) say(Math.min(10, bare.length), `${bare.length} shot(s) in the cut were never looked at: ${bare.slice(0, 8).map((c) => c.name).join(", ")}`, "Look at them with list_shots and write them down with note_shots, or the rest of this list stays blind");

  const echoes = echoesIn(cuts);
  let repeats = 0;
  cuts.forEach((c, i) => {
    const before = cuts.slice(0, i - 1 < 0 ? 0 : i - 1).find((b) => sameFootage(b, c));
    if (before && !echoes.some((e) => e.again === c) && repeats++ < 3) say(6, `${c.name} shows the same footage as the shot at ${sec(before.atUs)} s`, "Another shot. A repeat works once, much later, when it means something new", c.atUs);
  });

  const drop = dropUs === undefined ? undefined : cuts.find((c) => Math.abs(c.atUs - dropUs) < 90_000);
  if (dropUs !== undefined && cuts.length > 2) {
    const strengths = cuts.map((c) => c.note?.strength ?? 0);
    const best = Math.max(...(draft.director?.shots ?? []).map((n) => n.strength ?? 0), 0);
    if (!drop) say(10, "No cut lands on the drop", "Start a new shot exactly there", dropUs);
    else if (drop.note && (drop.note.strength ?? 0) < Math.max(4, best)) say(14, `The drop shows ${drop.name}, strength ${drop.note.strength ?? "not noted"}, but the footage has a ${best}`, "The strongest picture of all belongs here", dropUs);
    // Opening on the end, or planting a picture that comes back after the drop, is a choice, as long as the drop is as strong
    const strongDrop = drop?.note?.strength === 5;
    const planted = (c: Cut) => c === cuts[0] || echoes.some((e) => e.first === c && e.again.atUs >= dropUs);
    const early = cuts.filter((c, i) => c.atUs < dropUs - 1_000_000 && strengths[i] === 5 && !(strongDrop && planted(c)));
    if (early.length) say(5, `${early.map((c) => c.name).join(", ")}: a strongest picture is shown before the drop`, "Keep it for the drop or after it, and hint at it before", early[0].atUs);
    const [quiet, loud] = [cuts.filter((c) => c.atUs < dropUs - 100_000 && c.atUs >= dropUs - 8 * US_PER_SEC), cuts.filter((c) => c.atUs >= dropUs - 100_000 && c.atUs < dropUs + 8 * US_PER_SEC)];
    if (quiet.length && loud.length && mean(quiet.map(lengthOf)) < mean(loud.map(lengthOf)) * 1.4) {
      say(9, `No contrast at the drop: shots are ${mean(quiet.map(lengthOf)).toFixed(1)} s before it and ${mean(loud.map(lengthOf)).toFixed(1)} s after it`, "Hold longer before it. The hit is only as big as the calm in front of it", dropUs);
    }
  }

  let runs = 0;
  let jumps = 0;
  let clashes = 0;
  cuts.forEach((c, i) => {
    const [a, b] = [cuts[i - 2]?.note, cuts[i - 1]?.note];
    const n = c.note;
    if (!n || !b) return;
    if (a && n.size && a.size === n.size && b.size === n.size && cuts[i - 3]?.note?.size !== n.size && runs++ < 3) say(4, `Three ${n.size} shots in a row up to here`, "Go nearer or further away with one of them", c.atUs);
    if (n.size === b.size && n.who && n.who === b.who && n.size !== "detail" && cuts[i - 1].mediaId === c.mediaId && Math.abs(c.fromUs - cuts[i - 1].toUs) < 2_500_000 && jumps++ < 3) say(3, "Jump cut: the same person at the same size, a moment later", "Change the size, or put something else in between", c.atUs);
    const against = (n.moves === "left" && b.moves === "right") || (n.moves === "right" && b.moves === "left");
    if (against && lengthOf(c) < 1.2 && lengthOf(cuts[i - 1]) < 1.2 && clashes++ < 3) say(2, "The movement turns round on this cut", "Fine between two enemies. Otherwise join shots that go the same way, or mirror one with flip_h", c.atUs);
  });

  if (plan?.lead) {
    const whole = cuts.reduce((sum, c) => sum + lengthOf(c), 0);
    const share = cuts.filter((c) => isLead(c.note, plan.lead!)).reduce((sum, c) => sum + lengthOf(c), 0) / (whole || 1);
    if (share < 0.4) say(8, `It is meant to be about "${plan.lead}", who is on screen ${Math.round(share * 100)} % of the time`, "More of them, or change who it is about");
  }

  const lengths = cuts.map(lengthOf);
  const loudLengths = dropUs === undefined ? lengths : cuts.filter((c) => c.atUs >= dropUs - 100_000).map(lengthOf);
  if (loudLengths.length > 6 && plan?.blueprint !== "entrance") {
    const m = mean(loudLengths);
    if (Math.sqrt(mean(loudLengths.map((x) => (x - m) ** 2))) / m < 0.25) say(6, `Nearly all shots are the same length (${m.toFixed(1)} s)`, "Let long and short take turns, and hold one of them twice as long as you dare");
  }
  if (cuts.length > 3 && lengthOf(cuts[cuts.length - 1]) < 1.4) say(6, "The last shot is over before it can sink in", "Hold the last picture for 2 s or more", cuts[cuts.length - 1].atUs);

  if (music?.beatsUs.length) {
    const marks = [...music.beatsUs, ...music.hits.filter((h) => h.band !== "hat").map((h) => h.atUs)].sort((a, b) => a - b);
    // Quick drawings between two beats are a texture, not a rhythm
    const loud = cuts.filter((c, i) => i > 0 && lengthOf(c) > 0.2 && (music.sections.find((s) => c.atUs >= s.startUs && c.atUs < s.endUs)?.energy ?? 1) >= 0.5);
    const off = loud.filter((c) => !marks.some((t) => Math.abs(t - c.atUs) <= 70_000));
    if (loud.length > 3 && off.length / loud.length > 0.25) say(8, `${off.length} of ${loud.length} cuts in the loud parts miss the beat, such as ${off.slice(0, 5).map((c) => sec(c.atUs)).join(", ")} s`, "Move them onto a beat, a kick or a snare");
  }
  return out;
}

const scoreOf = (problems: Problem[]) => Math.max(0, 100 - problems.reduce((sum, p) => sum + p.weight, 0));
const listed = (problems: Problem[]) => [...problems].sort((a, b) => b.weight - a.weight).map(({ weight: _, ...p }) => p);

/* ---------- The plan ---------- */

export const planShape = {
  idea: z.string().min(10).max(400).describe("One sentence: what the edit says and what a viewer should feel at the end. Not how it looks"),
  lead: z.string().max(80).optional().describe("Who it is about, with the word you used for `who` in note_shots"),
  blueprint: names(BLUEPRINTS.map((b) => b.id)).optional(),
  drop: second.optional().describe("Timeline second where it turns. Default: the song's strongest drop"),
  shots: z
    .array(
      z
        .object({
          at: second.describe("Timeline second"),
          duration: z.number().min(0.03).max(60),
          shot: z.string().describe("Name from list_shots"),
          from: second.optional().describe("Second of the footage where it starts. Default: the part of the shot with its best moment"),
          job: z.string().min(3).max(160).describe("Why this shot is here: what the viewer learns or feels that the shot before did not give"),
        })
        .strict()
    )
    .min(3).max(200),
  build: z.boolean().optional().describe("true: put it on V1 as a rough cut, replacing all clips. Default false: only check the plan"),
};
export type PlanInput = z.infer<z.ZodObject<typeof planShape>>;

/** Below this a shot looks like slow motion that was not meant */
const SLOWEST = 0.4;

export function planEdit(draft: DraftDocument, input: PlanInput) {
  const shots = allShots(draft);
  const problems: Problem[] = [];
  const hasSong = draft.materials.audios.length > 0;
  const music = hasSong && draft.audioSegments.length ? timelineMusic(draft) : null;
  const cuts: Cut[] = [];
  const clips: ClipInput[] = [];
  const list = [...input.shots].sort((a, b) => a.at - b.at);
  list.forEach((s, i) => {
    const shot = shotNamed(shots, s.shot);
    const next = list[i + 1];
    // Rounded seconds must not overlap
    const duration = next && s.at + s.duration > next.at ? next.at - s.at : s.duration;
    if (duration < 0.03) throw new EditError(`Two shots start at ${s.at} s`);
    const [room, need] = [shot.endUs - shot.startUs, us(duration)];
    let fromUs = s.from === undefined ? NaN : us(s.from);
    if (s.from !== undefined && (fromUs < shot.startUs - 60_000 || fromUs >= shot.endUs)) throw new EditError(`${shot.id} runs from ${sec(shot.startUs)} to ${sec(shot.endUs)} s, so it cannot start at ${s.from} s`);
    if (s.from === undefined) {
      const best = momentsOf(shot.material, shot.startUs, shot.endUs)[0]?.sourceUs ?? (shot.startUs + shot.endUs) / 2;
      fromUs = Math.max(shot.startUs, Math.min(shot.endUs - need, best - need * 0.4));
    }
    fromUs = Math.max(shot.startUs, fromUs);
    const footage = Math.min(need, shot.endUs - fromUs);
    if (footage < need * SLOWEST) problems.push({ at: s.at, weight: 6, problem: `${shot.id} has only ${sec(footage)} s of footage for ${duration.toFixed(2)} s`, try: room >= need ? "Start earlier in the shot" : "A longer shot, or a shorter place for this one" });
    clips.push({ media: shot.material.id, start: s.at, duration, source_start: sec(fromUs), source_duration: Math.max(0.03, sec(footage)) });
    cuts.push({ atUs: onFrame(s.at), endUs: onFrame(s.at + duration), mediaId: shot.material.id, fromUs, toUs: fromUs + footage, note: noteOf(draft, shot), name: shot.id });
  });
  const dropUs = input.drop !== undefined ? us(input.drop) : music ? turnOf(music, music.startUs, music.endUs).atUs : undefined;
  const planned: DraftDocument = {
    ...draft,
    director: { shots: draft.director?.shots ?? [], plan: { idea: input.idea, ...(input.lead ? { lead: input.lead } : {}), ...(input.blueprint ? { blueprint: input.blueprint } : {}), ...(dropUs === undefined ? {} : { dropUs }) } },
  };
  problems.push(...storyProblems(planned, cuts, music, dropUs));
  const jobs = list.map((s) => s.job.trim().toLowerCase());
  if (new Set(jobs).size < jobs.length * 0.6) problems.push({ weight: 6, problem: "Many shots have the same job", try: "If two shots say the same, one of them can go" });
  return { planned, clips, answer: { idea: input.idea, plan_score: scoreOf(problems), fix_first: listed(problems), ...(music ? {} : { note: "The song is not on the timeline yet, so beats and drop were not checked. Put it there with set_project" }) } };
}

/* ---------- The critic ---------- */

/** Pictures in the critic's sheet. A longer edit shows every second or third shot */
const MOST_SEEN = 42;
/** Looks that lie over a whole film are no hits */
const isAccent = (e: { durationUs: number }) => e.durationUs <= 1.2 * US_PER_SEC;

export function reviewEdit(draft: DraftDocument) {
  const v1 = draft.videoSegments.filter((s) => s.trackIndex === 0);
  if (v1.length < 2) throw new EditError("There is no cut on V1 to look at yet");
  const shots = allShots(draft);
  const music = draft.audioSegments.length ? timelineMusic(draft) : null;
  const plan = draft.director?.plan;
  const dropUs = plan?.dropUs ?? (music ? turnOf(music, music.startUs, music.endUs).atUs : undefined);
  const problems: Problem[] = [];
  const say = (weight: number, problem: string, fix: string, atUs?: number) => problems.push({ weight, problem, try: fix, ...(atUs === undefined ? {} : { at: sec(atUs) }) });

  const cuts: Cut[] = [];
  let crossed = 0;
  for (const s of v1) {
    const [fromUs, toUs] = [s.sourceRange.startUs, s.sourceRange.startUs + s.sourceRange.durationUs];
    const [atUs, endUs] = [s.targetRange.startUs, s.targetRange.startUs + s.targetRange.durationUs];
    const material = draft.materials.videos.find((m) => m.id === s.materialId);
    const middle = (fromUs + toUs) / 2;
    const shot = shots.find((x) => x.material.id === s.materialId && middle >= x.startUs && middle < x.endUs);
    const inside = cutInside(material, fromUs, toUs);
    if (inside !== undefined && crossed++ < 3) say(6, `${s.id} runs over a cut in the footage at ${sec(inside)} s`, "End it before that, or start it after", atUs);
    const before = cuts[cuts.length - 1];
    // A shot split in two for a grade or a ramp is still one shot
    if (before && before.mediaId === s.materialId && Math.abs(before.toUs - fromUs) < 60_000 && Math.abs(before.endUs - atUs) < 20_000) [before.endUs, before.toUs] = [endUs, toUs];
    else cuts.push({ atUs, endUs, mediaId: s.materialId, fromUs, toUs, note: shot && noteOf(draft, shot), name: shot?.id ?? s.id });
  }
  problems.push(...storyProblems(draft, cuts, music, dropUs));

  if (!plan) say(8, "There is no idea written down for this edit", "Say in one sentence what it is about, with plan_edit");
  const joined = v1.slice(1).filter((s) => s.transitionIn.kind !== "none");
  const kinds = new Set(joined.map((s) => s.transitionIn.kind));
  if (joined.length > 3 && joined.length / v1.length > 0.35) say(6, `${joined.length} of ${v1.length} cuts have a transition`, "Plain hard cuts for 7 or 8 of 10. A transition should mean something");
  if (kinds.size > 3) say(5, `${kinds.size} kinds of transition: ${[...kinds].join(", ")}`, "Choose two or three for the whole edit");

  const accents = draft.effects.filter((e) => e.enabled !== false && isAccent(e));
  if (dropUs !== undefined) {
    const early = accents.filter((e) => e.startUs < dropUs - 600_000);
    if (early.length > 2) say(8, `${early.length} accents before the drop`, "Take them out. The first real hit should be the drop", early[0].startUs);
    const loudSec = (draft.durationUs - dropUs) / US_PER_SEC;
    const late = accents.length - early.length;
    if (loudSec > 2 && late / loudSec > 3) say(6, `${(late / loudSec).toFixed(1)} accents a second after the drop`, "When everything hits, nothing does. Keep them on the strongest third of the cuts");
    const cutAtDrop = v1.some((s) => (s.cutIn && Math.abs(s.targetRange.startUs - dropUs) <= 100_000) || (s.cutOut && Math.abs(s.targetRange.startUs + s.targetRange.durationUs - dropUs) <= 100_000));
    if (!late && !cutAtDrop && !v1.some((s) => s.keyframes.length && s.targetRange.startUs >= dropUs - 100_000)) say(8, "The drop has no force: no hit, no camera move", "Give the drop and two or three strong beats after it a hit with add_hits or a cut move with add_cut_moves, and leave the rest plain", dropUs);
  }
  let gaps = 0;
  let holes = 0;
  // Many very short shots are a texture. One or two are what a trim left behind
  const scraps = cuts.filter((c) => c.endUs - c.atUs < 110_000);
  if (scraps.length <= 2) scraps.forEach((c) => say(3, `${c.name} is on screen for only ${Math.round((c.endUs - c.atUs) / 33_333)} frame(s)`, "Left over from a trim? Give its time to a neighbour. Keep it if it is meant as a flash", c.atUs));
  const covers = draft.videoSegments.filter((s) => s.trackIndex === 1 && s.opacity === 1 && s.scale >= 1 && !s.window && !s.mask && !s.screen && !s.cornerPin && !s.keyframes.length).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  covers.slice(1).forEach((s, i) => {
    const bare = s.targetRange.startUs - covers[i].targetRange.startUs - covers[i].targetRange.durationUs;
    if (bare > 5_000 && bare < 250_000) say(4, `The clip on V1 peeps out for ${sec(bare)} s between two clips on V2`, "Let the first V2 clip run until the second one starts", s.targetRange.startUs - bare);
  });
  cuts.forEach((c, i) => {
    const gap = c.atUs - (cuts[i - 1]?.endUs ?? 0);
    const meant = dropUs !== undefined && Math.abs(c.atUs - dropUs) < 120_000 && gap < 2_500_000;
    if (gap > 5_000 && gap <= 60_000 && holes++ < 3) say(5, "A single black frame flashes before this shot", "Let the shot before it run until this one starts", c.atUs);
    if (gap > 60_000 && !meant && gaps++ < 3) say(5, `${sec(gap)} s of black before this shot`, "Close it, or keep black for the moment before the drop", c.atUs);
  });
  const tail = draft.durationUs - Math.max(...cuts.map((c) => c.endUs));
  if (tail > 300_000) say(8, `The picture ends ${sec(tail)} s before the sound`, "Fill it, or end the song earlier with a fade", Math.max(...cuts.map((c) => c.endUs)));
  const slow = v1.filter((s) => s.speed < 0.6).reduce((sum, s) => sum + s.targetRange.durationUs, 0) / (draft.durationUs || 1);
  if (slow > 0.5) say(4, `${Math.round(slow * 100)} % of it is slow motion`, "Keep it for the moments that deserve it");

  const mid = (c: Cut) => sec((c.atUs + c.endUs) / 2);
  const step = Math.max(1, cuts.length / MOST_SEEN);
  const seen = Array.from({ length: Math.min(MOST_SEEN, cuts.length) }, (_, i) => cuts[Math.floor(i * step)]);
  const answer = {
    ...(plan ? { idea: plan.idea } : {}),
    score: scoreOf(problems), fix_first: listed(problems),
    measured: { shots: cuts.length, average_length: Math.round(mean(cuts.map(lengthOf)) * 100) / 100, echoes: echoesIn(cuts).length, accents: accents.length, transitions: joined.length, ...(dropUs === undefined ? {} : { drop_at: sec(dropUs) }) },
    now_look: [
      "Read the pictures from left to right as if there was no sound. Say in one sentence what happens. Is it the idea above?",
      "Which picture is the weakest? Replace it, or take it out and give its time to the one before.",
      "Is the picture on the drop the one you would put on a poster?",
      "Who do you feel for, and since when? If that is later than the third shot, change the beginning.",
      "The score only counts. If you like a broken rule better, keep it and say why.",
    ],
  };
  return { answer, cells: seen.map((c) => ({ label: `${sec(c.atUs).toFixed(1)}s ${c.name}`, at: mid(c) })) };
}
