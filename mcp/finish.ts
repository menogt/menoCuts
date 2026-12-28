/**
 * The two finishing rooms: colour and sound. Both work like the people who do this for a living: first measure, then
 * repair, one thing at a time and in a fixed order, then look or measure again. The look and the loudness come last.
 */
import { z } from "zod";
import {
  balancedTarget, differences, ENOUGH_GREY, ENOUGH_SKIN, fitGrade, gradePixels, readColor, SLIDERS, type GradeSliders, type ShotColor,
} from "../src/engine/colorCheck";
import { fromBase64 } from "../src/engine/projectFile";
import { balanceParts, judgeSound, PEAK_LIMIT_DB, SOCIAL_LUFS, VOICE_GAP } from "../src/engine/soundCheck";
import { US_PER_SEC, type DraftDocument, type VideoSegment } from "../src/engine/types";
import { EditError, onFrame } from "./timeline";
import { text, type Content, type EditorPort, type Job } from "./tools";

const sec = (us: number) => Math.round(us / 1000) / 1000;
const round = (v: number, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;

/* ---------- Colour ---------- */

/** One shot of V1: a clip, or the pieces it was split into */
interface Shot {
  clips: VideoSegment[];
  samples: Float32Array[];
}

const MOST_SHOTS = 60;

function shotsOnV1(draft: DraftDocument): VideoSegment[][] {
  const kinds = new Map(draft.materials.videos.map((m) => [m.id, m.kind]));
  const out: VideoSegment[][] = [];
  const v1 = draft.videoSegments.filter((s) => s.trackIndex === 0 && kinds.get(s.materialId) !== "demo-scene").sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  for (const s of v1) {
    const last = out[out.length - 1]?.at(-1);
    const goesOn = last && last.materialId === s.materialId && Math.abs(last.sourceRange.startUs + last.sourceRange.durationUs - s.sourceRange.startUs) < 60_000 && JSON.stringify(last.gradeOverride) === JSON.stringify(s.gradeOverride);
    if (goesOn) out[out.length - 1].push(s);
    else out.push([s]);
  }
  return out;
}

/** Without black bars and without what the clip crops away */
function seenPixels(bytes: Uint8Array, width: number, height: number, crop: VideoSegment["crop"] | undefined): Float32Array {
  const rowDark = (y: number) => {
    for (let i = y * width * 3; i < (y + 1) * width * 3; i++) if (bytes[i] > 14) return false;
    return true;
  };
  let [top, bottom] = [Math.floor((crop?.top ?? 0) * height), Math.ceil((1 - (crop?.bottom ?? 0)) * height)];
  const [left, right] = [Math.floor((crop?.left ?? 0) * width), Math.ceil((1 - (crop?.right ?? 0)) * width)];
  const [first, last] = [top, bottom];
  while (top < first + height * 0.3 && top < bottom - 2 && rowDark(top)) top++;
  while (bottom > last - height * 0.3 && bottom > top + 2 && rowDark(bottom - 1)) bottom--;
  // A dark picture is not a bar
  if (top - first >= height * 0.3 || last - bottom >= height * 0.3) [top, bottom] = [first, last];
  const out = new Float32Array(Math.max(0, bottom - top) * Math.max(0, right - left) * 3);
  let n = 0;
  for (let y = top; y < bottom; y++) for (let i = (y * width + left) * 3; i < (y * width + right) * 3; i++) out[n++] = bytes[i] / 255;
  return out;
}

const joinAll = (parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

async function sampled(editor: EditorPort, shots: VideoSegment[][]): Promise<Shot[]> {
  const out: Shot[] = [];
  for (const clips of shots) {
    const [first, last] = [clips[0], clips[clips.length - 1]];
    const [from, to] = [first.sourceRange.startUs, last.sourceRange.startUs + last.sourceRange.durationUs];
    const times = to - from < 0.25 * US_PER_SEC ? [(from + to) / 2] : [0.12, 0.5, 0.88].map((p) => from + (to - from) * p);
    const pictures = await editor.footagePixels(first.materialId, times.map((t) => t / US_PER_SEC));
    out.push({ clips, samples: pictures.flatMap((p) => (p ? [seenPixels(fromBase64(p.data) ?? new Uint8Array(0), p.width, p.height, first.crop)] : [])).filter((p) => p.length) });
  }
  return out;
}

/** What the clip's sliders are now, its own over the project's */
const slidersOf = (draft: DraftDocument, s: VideoSegment) => Object.fromEntries(SLIDERS.map((k) => [k, s.gradeOverride?.[k] ?? draft.colorGrade[k]])) as unknown as GradeSliders;
const nameOf = (shot: Shot) => shot.clips[0].id;
const startOf = (shot: Shot) => shot.clips[0].targetRange.startUs;

const numbersOf = (c: ShotColor) => ({
  black: round(c.black), middle: round(c.middle), white: round(c.white), colourful: round(c.color),
  ...(c.greys.share >= ENOUGH_GREY ? { greys_warm: round(c.greys.warm, 3), greys_green: round(c.greys.green, 3) } : { greys: "too few to tell" }),
  ...(c.skin.share >= ENOUGH_SKIN ? { skin_brightness: round(c.skin.bright) } : {}),
});

/** How strong a difference is, in words an AI can weigh */
const much = (size: number) => (size >= 3 ? "much " : size < 1.5 ? "a little " : "");
const listOf = (d: ReturnType<typeof differences>) => d.slice(0, 4).map((x) => much(x.size) + x.words).join(", ");
const apart = (a: ShotColor, b: ShotColor) => differences(a, b).reduce((sum, d) => sum + d.size, 0);

function judgeColors(draft: DraftDocument, shots: Shot[]) {
  const looks = shots.map((s) => readColor(gradePixels(joinAll(s.samples), slidersOf(draft, s.clips[0]))));
  const own: Array<{ shot: string; at: number; weight: number; problem: string; try: string }> = [];
  shots.forEach((shot, i) => {
    const c = looks[i];
    const say = (weight: number, problem: string, fix: string) => own.push({ shot: nameOf(shot), at: sec(startOf(shot)), weight, problem, try: fix });
    if (c.lostBright > 0.05) say(6, `${Math.round(c.lostBright * 100)} % of it is burnt out to white`, "Lower highlights and whites, unless it is a lamp, a window or a flash");
    if (c.lostDark > 0.3 && c.middle > 0.08) say(4, `${Math.round(c.lostDark * 100)} % of it is lost in black`, "Raise shadows and blacks a little");
    if (c.white - c.black < 0.42 && c.white > 0.25) say(5, "Flat: nothing in it is really dark or really bright", "match_colors without `to` stretches it, or raise contrast");
    if (c.greys.share >= ENOUGH_GREY) {
      const [warm, green] = [c.greys.warm / 0.07, c.greys.green / 0.05];
      if (Math.max(Math.abs(warm), Math.abs(green)) > 1) say(4, `What should be grey looks ${Math.abs(warm) > Math.abs(green) ? (warm > 0 ? "orange" : "blue") : green > 0 ? "green" : "pink"}`, "Look at it: sunset, night, neon and club light stay as they are. A wrong white balance goes away with match_colors");
    }
    if (c.skin.share > 0.08 && c.skin.bright < 0.32 && c.middle < 0.35) say(3, "The skin is very dark", "Raise brightness or shadows if the face should be read");
    if (shot.samples.length === 3) {
      const [a, b] = [shot.samples[0], shot.samples[2]].map((p) => readColor(gradePixels(p, slidersOf(draft, shot.clips[0]))));
      if (Math.abs(a.middle - b.middle) > 0.2) say(2, "Its light changes a lot from start to end", "One setting cannot fit all of it. Use the part that fits its neighbours, or split it");
    }
  });
  const joins = shots.slice(1).flatMap((shot, i) => {
    const d = differences(looks[i], looks[i + 1]);
    return d.length ? [{ at: sec(startOf(shot)), size: d.reduce((sum, x) => sum + x.size, 0), says: `${nameOf(shot)} is ${listOf(d)} than ${nameOf(shots[i])}` }] : [];
  });
  const total = looks.map((a, i) => looks.reduce((sum, b, k) => sum + (i === k ? 0 : Math.min(12, apart(a, b))), 0));
  const hero = total.indexOf(Math.min(...total));
  return {
    looks,
    answer: {
      shots: shots.map((s, i) => ({ shot: nameOf(s), ...(s.clips.length > 1 ? { pieces: s.clips.map((c) => c.id) } : {}), at: sec(startOf(s)), ...numbersOf(looks[i]) })),
      problems: own.sort((a, b) => b.weight - a.weight).slice(0, 14).map(({ weight: _, ...p }) => p),
      jumps: joins.sort((a, b) => b.size - a.size).slice(0, 14).map(({ size: _, ...j }) => j),
      nearest_to_all_others: nameOf(shots[hero]),
      now_look: [
        "Which shots are the same place and time? Only between those is a jump a mistake. Between two scenes it tells a story.",
        "Choose a hero for each scene: a wide shot with people in it, or the one that is nearest to all others. Then match_colors to it.",
        "Is a coloured light meant (sunset, night, neon)? Then keep it: keep_light true.",
        "Repair first, look last: one lut for the whole scene, laid over shots that already match. Then call this again, because a look can bring new jumps out.",
      ],
      measured: "Clip and project sliders are in the numbers, colour tables (lut) are not. 0 = black, 1 = white. greys_warm above 0 = orange, below = blue",
    },
  };
}

/* ---------- Tools ---------- */

type AddTool = <S extends z.ZodRawShape>(
  name: string, description: string, shape: S, run: (args: z.infer<z.ZodObject<S>>) => Promise<Content[]>, opts?: { readOnly?: boolean; duringJob?: boolean }
) => void;

export function addFinishTools({ editor, tool, quickOrJob, outcome }: {
  editor: EditorPort;
  tool: AddTool;
  quickOrJob: (name: string, work: (job: Job) => Promise<unknown>) => Promise<Content[]>;
  outcome: (draft: DraftDocument, changed: string, ids?: string[]) => Promise<Record<string, unknown>>;
}) {
  const clipIds = z.array(z.string()).min(1).max(MOST_SHOTS);
  const picture = async (shots: Shot[]): Promise<Content> => {
    const step = Math.max(1, shots.length / 24);
    const seen = Array.from({ length: Math.min(24, shots.length) }, (_, i) => shots[Math.floor(i * step)]);
    const cells = seen.map((s) => ({ label: `${sec(startOf(s)).toFixed(1)}s ${nameOf(s)}`, timeSec: onFrame((startOf(s) + s.clips[0].targetRange.durationUs / 2) / US_PER_SEC) / US_PER_SEC }));
    const { image } = await editor.sheet(cells, Math.min(6, cells.length));
    return { type: "image", data: image, mimeType: "image/jpeg" };
  };
  const chosen = (draft: DraftDocument, ids?: string[]) => {
    const all = shotsOnV1(draft);
    const missing = (ids ?? []).filter((id) => !all.some((s) => s.some((c) => c.id === id)));
    if (missing.length) throw new EditError(`No clip with footage on V1 has the id ${missing.join(", ")}`);
    const shots = ids ? all.filter((s) => s.some((c) => ids.includes(c.id))) : all;
    if (!shots.length) throw new EditError("There is no footage on V1 yet");
    return shots;
  };

  tool("check_colors", "Read the colours of the shots on V1 as a colourist reads the scopes: black, white, middle, which way the greys lean, and where a shot jumps against the one before it. With a picture of every shot. Use it before you choose a look, and again after it.",
    { clips: clipIds.optional().describe("Default: all shots, up to 60 in one call") },
    async ({ clips }) => {
      const draft = await editor.draft();
      const all = chosen(draft, clips);
      const shots = (await sampled(editor, all.slice(0, MOST_SHOTS))).filter((s) => s.samples.length);
      if (!shots.length) throw new EditError("The footage could not be read");
      const { answer } = judgeColors(draft, shots);
      return [await picture(shots), text({ ...answer, ...(all.length > MOST_SHOTS ? { more: `${all.length - MOST_SHOTS} shots were not read. Pass their ids in clips` } : {}) })];
    }, { readOnly: true });

  tool("match_colors", "Repair the colours of clips so they belong together: brightness, contrast, blacks, whites, white balance and saturation of each clip are moved until it measures like the shot named in `to`. Without `to` every clip is cleaned by itself: true blacks and whites, neutral greys, and dark scenes stay dark. Sets the clips' grade; luts stay. Match only shots of the same scene.",
    {
      clips: clipIds.describe("Clips to change"),
      to: z.string().optional().describe("The hero: the clip they should look like. It is not changed"),
      strength: z.number().min(0.1).max(1).optional().describe("Part of the way, default 1. About 0.6 for a shot between two scenes"),
      keep_light: z.boolean().optional().describe("true: leave the white balance alone, for sunset, night, neon"),
      keep_saturation: z.boolean().optional(),
    },
    async ({ clips, to, strength = 1, keep_light = false, keep_saturation = false }) => {
      const draft = await editor.draft();
      const heroShot = to ? chosen(draft, [to])[0] : undefined;
      const wanted = chosen(draft, clips).filter((s) => s !== heroShot && !(to && s.some((c) => c.id === to)));
      if (!wanted.length) throw new EditError("Name at least one clip besides the hero");
      const [hero] = heroShot ? await sampled(editor, [heroShot]) : [];
      if (heroShot && !hero.samples.length) throw new EditError(`The footage of ${to} could not be read`);
      const heroLook = hero && readColor(gradePixels(joinAll(hero.samples), slidersOf(draft, hero.clips[0])));
      const shots = (await sampled(editor, wanted)).filter((s) => s.samples.length);
      const grades = new Map<string, GradeSliders>();
      const rows = shots.map((shot) => {
        const pixels = joinAll(shot.samples);
        const start = slidersOf(draft, shot.clips[0]);
        const before = readColor(gradePixels(pixels, start));
        const target = heroLook ?? balancedTarget(before);
        const grade = fitGrade(pixels, target, !heroLook, start, { strength, light: !keep_light, color: !keep_saturation });
        const after = readColor(gradePixels(pixels, grade));
        // Cleaning a clean shot, or matching a shot that cannot get nearer, changes nothing
        const worse = heroLook ? apart(after, target) > apart(before, target) : false;
        const useful = !worse && SLIDERS.some((k) => Math.abs(grade[k] - start[k]) >= 0.02);
        if (useful) for (const c of shot.clips) grades.set(c.id, grade);
        const still = heroLook ? listOf(differences(heroLook, useful ? after : before)) : "";
        const atLimit = SLIDERS.filter((k) => Math.abs(grade[k]) >= 0.59);
        return {
          clip: nameOf(shot),
          ...(useful ? { grade: Object.fromEntries(SLIDERS.filter((k) => grade[k]).map((k) => [k, grade[k]])) } : { unchanged: worse ? "it would not get nearer" : "it is right already" }),
          ...(heroLook ? { was: listOf(differences(heroLook, before)) || "the same", now: still || "the same" } : {}),
          ...(useful && atLimit.length ? { careful: `${atLimit.join(", ")} went as far as is sensible. Perhaps this is another scene` } : {}),
        };
      });
      const image = async (d: DraftDocument) => picture([...(hero ? [hero] : []), ...shots].map((s) => ({ ...s, clips: s.clips.map((c) => d.videoSegments.find((x) => x.id === c.id) ?? c) })));
      if (!grades.size) return [await image(draft), text({ done: "nothing had to change", clips: rows })];
      const after = await editor.change((d) => ({
        ...d, videoSegments: d.videoSegments.map((s) => (grades.has(s.id) ? { ...s, gradeOverride: { ...s.gradeOverride, ...grades.get(s.id)! } } : s)),
      }), `Agent: ${heroLook ? `matched ${grades.size} clip(s) to ${to}` : `cleaned the colours of ${grades.size} clip(s)`}`);
      return [
        await image(after),
        text({ ...(await outcome(after, `colours of ${grades.size} clip(s) set`)), clips: rows, now_look: `${heroLook ? "The first picture is the hero. " : ""}Trust the picture more than the numbers: do skin, sky and grass look believable? If a shot went wrong, undo, or give it its own grade with set_clips` }),
      ];
    });

  const loudness = z.number().min(-30).max(-9).optional().describe(`How loud the whole video should be, in LUFS. Default ${SOCIAL_LUFS}, what YouTube plays at and right for short videos. -23 for television`);

  tool("check_sound", "Listen to the finished sound with meters, as a sound editor does before a video leaves the house: is it as loud as others, does music cover the voice, does something tear, click, stop dead or join off the beat. Every finding with its second. Use it before export.",
    { loudness },
    async ({ loudness: target = SOCIAL_LUFS }) => quickOrJob("Measuring the sound", async () => {
      const draft = await editor.draft();
      if (!draft.durationUs) throw new EditError("The timeline is empty");
      return {
        ...judgeSound(draft, await editor.measureSound(draft), target),
        ask_the_person: "Meters cannot hear. Whether the song fits, a sound is annoying or a loud moment is meant, only a person can say",
      };
    }), { readOnly: true });

  tool("mix_sound", "Mix the sound in the order it is done by hand: even out the voice between clips, bring the music below it and let it dip while somebody speaks, take clicks off the edges, then set the loudness of the whole video. Volumes the person chose for effects stay. Call check_sound before and look at what it says.",
    {
      loudness,
      voice_above_music: z.number().min(3).max(20).optional().describe(`Decibels. Default ${VOICE_GAP}. 6 = music is a big part of it, 14 = calm explanation`),
      level_only: z.boolean().optional().describe("true: only the loudness of the whole video, the balance stays"),
    },
    async ({ loudness: target = SOCIAL_LUFS, voice_above_music, level_only = false }) => quickOrJob("Mixing the sound", async (job) => {
      const draft = await editor.draft();
      if (!draft.durationUs) throw new EditError("The timeline is empty");
      job.progress = "measuring";
      const first = await editor.measureSound(draft);
      const before = judgeSound(draft, first, target);
      if (first.overall <= -69) throw new EditError("Nothing can be heard. Put a song on the timeline or give the clips a volume first");
      let next = draft;
      let reading = first;
      const done: string[] = [];
      if (!level_only) {
        const step = balanceParts(next, reading, { gap: voice_above_music });
        done.push(...step.done);
        if (step.done.length) {
          job.progress = "balancing";
          reading = await editor.measureSound(step.draft);
          // Once more: evening out the voice moved the music's place too
          next = balanceParts(step.draft, reading, { gap: voice_above_music, voices: false, edges: false }).draft;
        }
      }
      job.progress = "setting the loudness";
      reading = await editor.measureSound(next, target);
      const set = next.audioSettings;
      if (Math.abs(first.overall - target) > 0.5 || first.peakDb > PEAK_LIMIT_DB || next !== draft) next = { ...next, audioSettings: { ...set, limiterEnabled: true, gainDb: reading.level } };
      const result = judgeSound(next, reading, target);
      if (next === draft) return { done: "the sound is right already", ...before };
      done.push(`the whole video from ${round(first.overall, 1)} to ${round(reading.overall, 1)} LUFS`);
      const mixed = next;
      const after = await editor.change((d) => ({
        ...d, audioSettings: mixed.audioSettings,
        audioSegments: d.audioSegments.map((s) => mixed.audioSegments.find((x) => x.id === s.id) ?? s),
        videoSegments: d.videoSegments.map((s) => ({ ...s, volume: mixed.videoSegments.find((x) => x.id === s.id)?.volume ?? s.volume })),
      }), "Agent: mixed the sound");
      return { ...(await outcome(after, done.join("; "))), score_before: before.score, ...result };
    }));
}
