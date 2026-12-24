/**
 * menoCuts MCP server: lets Claude Code, Codex, Antigravity or any other MCP client edit video
 * in a real menoCuts window. See mcp/README.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { activeBeatMap } from "../src/engine/musicFollow";
import { planSync, type SyncPlan } from "../src/engine/musicSync";
import type { DraftDocument } from "../src/engine/types";
import { readProjectFile } from "../src/engine/projectFile";
import { Editor } from "./editor";
import { findCuts, frames, localFile, videoLength } from "./footage";
import { findMedia, placeFor, placeOf } from "./project";
import {
  BEAT_FIXES, beatFix, changeHits, clipSchema, deleteItems, describeBeats, describeMedia, describeMoments, describePlan, describeProject, EditError,
  effectSchema, finish, followsMusic, footageNamed, footagePart, footageToLand, gradeSchema, HIT_LISTS, hitSchema, listOptions, onFrame, OPTION_KINDS, setClips,
  missedHits, setOverlays, setSounds, setTexts, songOf, soundSchema, stickerSchema, syncOptions, syncShape, textSchema, warnings,
} from "./timeline";

const GUIDE = `menoCuts is a video editor. You edit the project open in its window; the person can watch and undo your edits. All times are seconds.

How to make a good edit:
1. import_media for the footage and the song. If there is a reference video, do not import it; pass its path to the tools below.
2. get_beats for the song, find_cuts and view_footage for the footage, so every clip starts on a real shot and lands on a beat. Do the same for a reference: its cuts tell you where to cut.
3. For an edit to music without a reference: put the song in with set_project and the shots you want on V1 with set_clips (V1 left empty = all imported footage), call sync_to_audio and read its plan, try another seed or pace if it does not fit, then call it again with apply: true. Look at it with view_timeline and add your own touches. Otherwise set_clips for the cuts first. Then speed ramps, camera keyframes, cutouts, transitions, text, overlays and colour, a layer at a time.
4. After every layer call view_timeline and look at the frames. With a reference, pass it: each frame comes back beside the original with a difference score. Fix the worst moments and look again. Looking and fixing repeatedly is what makes the result good; do not stop after one pass.
5. export_video, then wait_for_job until it is done.

Good to know:
- What a viewer feels is one strong moment on the beat. find_moments gives the moments of a video where a movement stops; \`land\` in set_clips puts one exactly on a kick, snare or drop from get_beats. Save the biggest one for the first of the drops.
- Hits: add_hits puts a zoom punch, shake, flash, split or glitch on a drum and can take them off again. Strong ones on drops and snares, few in quiet sections. \`follow\` on clips, text, effects and stickers keeps something breathing with a drum or the loudness: small amounts, one or two things at a time.
- If the beats are off, repair them with fix_beats before you cut: shift, double or halve the tempo, bar_starts_here.
- Cut inside a shot, never across a cut in the footage: check find_cuts.
- Slow footage with speed_keys: fast into the beat, slow on the pose, fast out. To hold the first or last frame of a shot, give that stretch a rate of 0.02 instead of running past the cut.
- Dense keyframes copied from a reference need keyframe_flow "spline".
- A cutout needs a matte: pass a matte video, or call make_cutouts (slow, seconds to minutes per clip).
- A flash or blur on a cut is a short transition (flash-cut, bokeh-defocus, whip-pan...). For the usual AMV hit, put hit-flash and hit-blur (0.1 to 0.3 s) on the cut or beat and end a rush-blur on the next cut, all in set_overlays. An effect with \`strength\` points rises, falls or pulses as you draw it.
- Cuts that hit hard are camera moves, not only effects. Give both clips mirror_edges and motion_blur (about 0.5 to 1) and dense keyframes: the old shot zooms or swings away in its last 2 or 3 frames, the new one lands rotated 10 to 30 degrees, zoomed in and with bend around -0.4, and is upright and sharp by its 4th frame. A stretch of 0.05 to 0.08 and a bow of about 0.15 on the first keys, back to 0 over 8 to 10 frames, make the hit elastic. Add warp-rush into the cut and warp-hit after it for turbulence. Vary direction and strength; leave quiet cuts quiet.
- One-frame glitches sell a hard cut: cold-flash on the last frame before it, frame-smear on the first frames after it; for a big accent frame-tear, then frame-invert, one frame each (0.03 s).
- Matching a reference's colour exactly: fit a .cube table from matching frames, add it with import_media and name it in lut (lut_strength 1).
- Many edits have a second look for the hit: the first frame after a cut is darker, harder or washed with light and settles within 2 to 8 frames. Give the clip lut_keys, the hit table at 0 and its normal one at 0.1 to 0.3 s.
- Colour bursts: ink-reveal on a hit lets colour explode out of a grey picture, ink-close takes it away before the cut, heat-reveal brings it back in the bright areas first. blood-rush pours red through bright skin.
- Titles and subtitles of a film scene: pop-letters lines with the look cinema and a serif font, about 30 px, typed in time with the voice. ice is a cold condensed title that can stand behind the character.
- Words that hit with the voice or a drum: pop-letters lines with the look slam and a condensed font, one line per word, each starting on its hit. Let words come from different directions ([1.8, 1], [0.8, 2.2], [1, 0.5]), leave out one single frame right after the hit, and make the key word red and larger.
- A character can land on the old shot before the cut: put the next clip on V2 for its last 3 to 8 frames with a cutout on a transparent background, its own lut, motion_blur and the pose the shot starts with, and let luma fall from 1 to 0 so the light on its edges comes first. V1 keeps its own camera and blur underneath.
- A title on the wall: text with in_scene and behind_subject on a clip with a cutout on its original background. It moves with the shot, so nothing has to be tracked. For solid letters use the look wall3d and read the four corners of the word off a frame; give every letter its own corners when the wall is curved, and its own face colours to let a light wander over the word.
- Smooth shakes: few keys, one curve per move, keyframe_flow "spline". Keys every 1 to 2 frames only in the first 4 frames after a cut, then every 4 to 10. A key on every frame copies measuring errors and looks jittery.
- Footage with its own black bars: crop them away on every clip. mirror_edges then mirrors the picture, not the bars.
- Something that flies in front of everything, bars included, or a logo: a picture sticker with a path.
- Split screen: give each clip a window (four corners, slanted if you like), one on V1 and one on V2, with mirror_edges and their own keyframes.
- Soft dissolves: blur keyframes that rise at the end of one clip and fall at the start of the next, with a cross-dissolve on the cut.
- An animated letterbox is a light-fx sticker "bars" with a path: scale 1 = 2.6 % of the frame height, 0 = open.
- For a title with weight use the look metal3d or emblem3d (solid 3D letters). Add a bold font file with import_media and name it in font.
- Colour tables can fade inside a clip (lut_keys), its grade sliders cannot: for those, split the clip and give each part its own grade.
- An old tape or film look sits in the footage, not on top of it: tape-bleed with before_colors, and the colour table fitted with it. before_colors works for every effect in set_overlays.
- Your own ids ("s01") make a long edit easier to change later.
- Check a transition by viewing frames just before, on and just after the cut.
- save_project often; cutouts made by make_cutouts are not stored in the file.
- A person's project file opens with open_project. If media is missing, pass media_folder.`;

const isFontFile = (file: string) => /\.(otf|ttf|woff2?)$/i.test(file);
const editor = new Editor();
const server = new McpServer({ name: "menocuts", version: "0.1.0" }, { instructions: GUIDE });

interface Job {
  name: string;
  progress: string;
  state: "running" | "done" | "failed";
  result: string;
  finished: Promise<void>;
}
let job: Job | null = null;

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^page\.evaluate: (Error: )?/, "").split("\n")[0];

/** Clients give up on slow calls, so exports and cutouts run in the background */
function startJob(name: string, work: (job: Job) => Promise<string>) {
  const started: Job = { name, progress: "starting", state: "running", result: "", finished: Promise.resolve() };
  started.finished = work(started).then(
    (result) => void Object.assign(started, { state: "done", result }),
    (err) => void Object.assign(started, { state: "failed", result: reason(err) })
  );
  job = started;
  return started;
}

/** Waits at most this long; true when the job is over */
async function finishes(current: Job, seconds: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([current.finished, new Promise((r) => (timer = setTimeout(r, seconds * 1000)))]);
  clearTimeout(timer);
  return current.state !== "running";
}

/** Work that is usually quick but not always: answers at once if it can, otherwise the agent waits for the job */
async function quickOrJob(name: string, work: (job: Job) => Promise<unknown>): Promise<Content[]> {
  const before = job;
  const current = startJob(name, async (state) => JSON.stringify(await work(state)));
  if (!(await finishes(current, 20))) return [text(`${name} takes a while. Call wait_for_job for the result`)];
  job = before;
  if (current.state === "failed") throw new EditError(current.result);
  return [text(current.result)];
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const text = (value: unknown): Content => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });

let queue: Promise<unknown> = Promise.resolve();
/** One call at a time: they all share one editor window */
function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (args: z.infer<z.ZodObject<S>>) => Promise<Content[]>,
  opts: { readOnly?: boolean; duringJob?: boolean } = {}
) {
  const handler = (args: unknown) => {
    const call = async () => {
      try {
        if (job?.state === "running" && !opts.duringJob) throw new EditError(`${job.name} is still running (${job.progress}). Call wait_for_job first`);
        return { content: await run(args as z.infer<z.ZodObject<S>>) };
      } catch (err) {
        if (!(err instanceof EditError)) console.error(err);
        return { content: [text(reason(err))], isError: true };
      }
    };
    if (opts.duringJob) return call();
    const result = queue.then(call);
    queue = result;
    return result;
  };
  server.registerTool(
    name,
    { description, inputSchema: z.object(shape).strict(), annotations: { readOnlyHint: opts.readOnly ?? false, openWorldHint: false } },
    handler as never
  );
}

async function outcome(draft: DraftDocument, changed: string, ids: string[] = []) {
  const map = activeBeatMap(draft);
  if (map && !map.music && followsMusic(draft)) await editor.ensureMusic(draft.activeAudioId!);
  const mattes = await editor.mattes(draft);
  const notes = warnings(draft, (id) => mattes.has(id));
  return { done: changed, ...(ids.length ? { ids } : {}), duration: Math.round(draft.durationUs / 1000) / 1000, ...(notes.length ? { check: notes } : {}) };
}
const report = async (...of: Parameters<typeof outcome>): Promise<Content[]> => [text(await outcome(...of))];

/** The project, with the song's drums found first when it has none yet */
async function withMusic(media?: string): Promise<DraftDocument> {
  const draft = await editor.draft();
  const song = songOf(draft, media);
  if (song.beatMap.music) return draft;
  await editor.ensureMusic(song.id);
  return editor.draft();
}

const newIds = (before: Array<{ id: string }>, after: Array<{ id: string }>) => {
  const old = new Set(before.map((x) => x.id));
  return after.map((x) => x.id).filter((x) => !old.has(x));
};

/** An imported file's path, or a path given directly */
async function footagePath(source: string): Promise<string> {
  if (path.isAbsolute(source)) return localFile(source);
  const media = describeMedia(await editor.draft()).filter((m) => m.id === source || m.name.toLowerCase() === source.toLowerCase());
  const file = media.length === 1 ? editor.fileOf(media[0].id) : undefined;
  if (!file) throw new EditError(`"${source}" is neither an imported file nor a full path`);
  return file;
}

function pickTimes(a: { times?: number[]; from?: number; to?: number; count?: number }, end: number): number[] {
  if (a.times?.length) return a.times;
  const from = a.from ?? 0;
  const to = Math.min(a.to ?? end, end);
  if (to <= from) throw new EditError(`Nothing to show between ${from} and ${to} s`);
  const count = a.count ?? 12;
  return Array.from({ length: count }, (_, i) => Math.round((from + ((i + 0.5) / count) * (to - from)) * 1000) / 1000);
}
const timesShape = {
  times: z.array(z.number().min(0)).min(1).max(24).optional().describe("Exact seconds. Otherwise frames are spread evenly from `from` to `to`"),
  from: z.number().min(0).optional(),
  to: z.number().min(0).optional(),
  count: z.number().int().min(1).max(24).optional().describe("Default 12"),
};

tool("get_project", "Read the project: media, clips, text, effects, stickers, sound and colour. Pass ids to get keyframes, speed keys and text layouts of those items.",
  { ids: z.array(z.string()).min(1).max(60).optional() },
  async ({ ids }) => [text(describeProject(await editor.draft(), ids))], { readOnly: true });

tool("import_media", "Import video, image, audio, font (.otf, .ttf, .woff2) and colour table (.cube) files from this computer. Nothing is placed on the timeline.",
  { paths: z.array(z.string()).min(1).max(20).describe("Full paths") },
  async ({ paths }) => {
    const files = paths.map(localFile);
    const fonts: string[] = [];
    const luts: string[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        if (isFontFile(file)) fonts.push(await editor.importFont(file));
        else if (/\.cube$/i.test(file)) luts.push(await editor.importLut(file));
        else await editor.importFile(file);
      } catch (err) {
        if (!(err instanceof EditError)) throw err;
        failed.push(`${path.basename(file)}: ${err.message}`);
      }
    }
    if (failed.length === files.length) throw new EditError(failed.join(" | "));
    return [text({ media: describeMedia(await editor.draft()), ...(fonts.length ? { fonts_added: fonts } : {}), ...(luts.length ? { luts_added: luts } : {}), ...(failed.length ? { not_imported: failed } : {}) })];
  });

const songName = z.string().optional().describe("Default: the song in use");
const second = z.number().min(0).max(3600);

tool("get_beats", "What a song does: tempo, bars, beats, drops (strongest first), sections with their energy, and the drum hits as [second, strength 0..1].",
  {
    media: songName,
    from: second.optional().describe("Only this part. Use it for long songs"),
    to: second.optional(),
    hits: z.enum(HIT_LISTS).optional().describe("strong = kicks and snares from strength 0.5 (default), all = also weak ones and hats"),
  },
  async ({ media, ...part }) => [text(describeBeats(await withMusic(media), media, part))], { readOnly: true });

tool("fix_beats", "Correct the beats of a song when they are not where you hear them. Times as get_beats gives them; `at` picks the nearest beat.",
  {
    media: songName,
    action: z.enum(BEAT_FIXES).describe("shift = move all beats by `by`, double or halve = tempo, move = the beat at `at` goes to `to`, add or remove = one beat at `at`, bar_starts_here = the beat at `at` is the first of its bar, reset = back to the beats that were found"),
    at: second.optional(),
    to: second.optional(),
    by: z.number().min(-10).max(10).optional().describe("Seconds, negative = earlier"),
  },
  async ({ media, ...fix }) => {
    const draft = await withMusic(media);
    const song = songOf(draft, media);
    const { action, at, to } = beatFix(draft, song, fix);
    await editor.correctBeats(song.id, action, at, to);
    const { bpm, bars, times_are } = describeBeats(await editor.draft(), song.id, { hits: "none" });
    return [text({ done: `beats of ${song.name} corrected`, bpm, first_bars: bars.slice(0, 8), times_are })];
  });

tool("find_moments", "Find the moments of a video that are worth landing on a beat: a movement that peaks and stops. Use them with `land` in set_clips. The first call for a video scans it, which can take a minute.",
  {
    media: z.string().describe("Media name or id"),
    from: second.optional().describe("Second of the footage"),
    to: second.optional(),
    count: z.number().int().min(1).max(60).optional().describe("Default 12"),
  },
  async ({ media, ...part }) => {
    const { id } = footageNamed(await editor.draft(), media);
    return quickOrJob("Scanning the footage", async (state) => {
      await editor.ensureFootage((progress) => (state.progress = progress), { [id]: footagePart(part) });
      return describeMoments(await editor.draft(), id, part);
    });
  }, { readOnly: true });

tool("find_cuts", "Find the hard cuts inside a video file, such as raw footage or a reference edit. Whip pans and flashes can show up as cuts.",
  {
    source: z.string().describe("Media name, media id or full path"),
    from: z.number().min(0).optional(), to: z.number().min(0).optional(),
    sensitivity: z.number().min(0.05).max(0.9).optional().describe("Lower finds more. Default 0.25"),
  },
  async ({ source, from = 0, to, sensitivity = 0.25 }) => {
    const file = await footagePath(source);
    const length = await videoLength(file);
    const end = Math.min(to ?? length, length, from + 600);
    if (end <= from) throw new EditError(`The video is only ${length} s long`);
    return [text({ length, searched: [from, end], cuts: await findCuts(file, from, end, sensitivity) })];
  }, { readOnly: true });

tool("view_footage", "Look at frames of a video file as a labelled contact sheet.",
  { source: z.string().describe("Media name, media id or full path"), ...timesShape },
  async ({ source, ...pick }) => {
    const file = await footagePath(source);
    const times = pickTimes(pick, await videoLength(file));
    const images = await frames(file, times);
    const { image } = await editor.sheet(times.map((t, i) => ({ label: `${t.toFixed(2)}s`, image: images[i] })), Math.min(4, times.length));
    return [{ type: "image", data: image, mimeType: "image/jpeg" }];
  }, { readOnly: true });

tool("view_timeline", "Look at finished frames of the edit as a labelled contact sheet, exactly as they will be exported. With a reference video, each frame is shown beside the reference with a difference score (0 = same). Takes 10 seconds or more for a full sheet; ask for fewer frames to go faster.",
  {
    ...timesShape,
    reference: z.string().optional().describe("Full path of the video to compare with"),
    reference_offset: z.number().optional().describe("Reference second that matches timeline second 0. Default 0"),
  },
  async ({ reference, reference_offset = 0, ...pick }) => {
    const draft = await editor.draft();
    const end = draft.durationUs / 1e6;
    if (!end) throw new EditError("The timeline is empty");
    const times = pickTimes(pick, end);
    const late = times.filter((t) => t >= end);
    if (late.length) throw new EditError(`The project ends at ${end.toFixed(3)} s, so there is no frame at ${late.join(", ")} s`);
    const refs = reference ? await frames(localFile(reference), times.map((t) => Math.max(0, t + reference_offset))) : [];
    const sheet = await editor.sheet(
      times.map((t, i) => ({ label: `${t.toFixed(2)}s`, timeSec: onFrame(t) / 1e6, reference: refs[i] })),
      Math.min(reference ? 2 : 4, times.length)
    );
    const scored = times.map((t, i) => ({ at: t, diff: sheet.differences[i] })).filter((x) => x.diff !== null).sort((a, b) => b.diff! - a.diff!);
    return [
      { type: "image", data: sheet.image, mimeType: "image/jpeg" },
      ...(scored.length ? [text({ average_difference: Math.round((scored.reduce((s, x) => s + x.diff!, 0) / scored.length) * 10) / 10, worst_first: scored.slice(0, 8) })] : []),
    ];
  }, { readOnly: true });

tool("list_options", "List the names other tools accept, with what each one looks like.",
  { kind: z.enum(OPTION_KINDS) },
  async ({ kind }) => [text(listOptions(kind))], { readOnly: true, duringJob: true });

async function knownLuts(wanted: Array<string | undefined>) {
  const names = wanted.filter((l): l is string => !!l);
  if (!names.length) return;
  const luts = await editor.luts();
  const missing = names.filter((l) => !luts.includes(l));
  if (missing.length) throw new EditError(`No colour table called ${missing.join(", ")}. Use one of: ${luts.join(", ")}. Add your own .cube file with import_media`);
}

const replaceAll = z.boolean().optional().describe("true: whatever is not in this call is deleted. Default false: the rest stays");

tool("set_clips", "Add or change video clips. Clips on one track may not overlap. The whole call is rejected if any clip is wrong.",
  { clips: z.array(clipSchema).min(1).max(200), replace_all: replaceAll },
  async ({ clips, replace_all = false }) => {
    await knownLuts(clips.flatMap((c) => [c.lut, ...(c.lut_keys ?? []).map((k) => k.lut)]));
    const before = await editor.draft();
    const set = async () => {
      const after = await editor.change((d) => setClips(d, clips, replace_all), `Agent: set ${clips.length} clip(s)`);
      return outcome(after, `${clips.length} clip(s) set`, newIds(before.videoSegments, after.videoSegments));
    };
    const toLand = footageToLand(before, clips);
    if (!Object.keys(toLand).length) return [text(await set())];
    return quickOrJob("Scanning the footage and setting the clips", async (state) => {
      await editor.ensureFootage((progress) => (state.progress = progress), toLand);
      return set();
    });
  });

tool("set_text", "Add or change titles and lyrics.",
  { texts: z.array(textSchema).min(1).max(200), replace_all: replaceAll },
  async ({ texts, replace_all = false }) => {
    const wanted = new Set(texts.flatMap((t) => [t.font, ...(t.lines ?? []).map((l) => l.font)]).filter((f): f is string => !!f));
    if (wanted.size) {
      const fonts = await editor.fonts();
      const missing = [...wanted].filter((f) => !fonts.includes(f));
      if (missing.length) throw new EditError(`No font called ${missing.join(", ")}. Add its file with import_media. Added fonts: ${fonts.join(", ") || "none"}`);
    }
    const before = await editor.draft();
    const after = await editor.change((d) => setTexts(d, texts, replace_all), `Agent: set ${texts.length} text(s)`);
    return report(after, `${texts.length} text(s) set`, newIds(before.captions, after.captions));
  });

tool("set_overlays", "Add or change full-frame effects (glow, shake, blur...) and stickers (light effects, flares, bars, badges...).",
  { effects: z.array(effectSchema).max(100).optional(), stickers: z.array(stickerSchema).max(200).optional(), replace_all: replaceAll },
  async ({ effects = [], stickers = [], replace_all = false }) => {
    if (!effects.length && !stickers.length && !replace_all) throw new EditError("Give effects, stickers or both");
    const before = await editor.draft();
    const after = await editor.change((d) => setOverlays(d, effects, stickers, replace_all), "Agent: set overlays");
    return report(after, `${effects.length} effect(s) and ${stickers.length} sticker(s) set`, [...newIds(before.effects, after.effects), ...newIds(before.stickers, after.stickers)]);
  });

tool("sync_to_audio", "Let the editor cut V1 to the song: cuts on beats and drums, speed ramps that land on hits, hit moves, the biggest moment on the drop. Needs a song, and footage on V1 or, when V1 is empty, imported. First gives only the plan; apply: true carries it out as one step that undo takes back. Hit moves made before, also with add_hits, are replaced, so add your own afterwards.",
  { apply: z.boolean().optional().describe("Default false = only show the plan"), ...syncShape },
  async ({ apply = false, ...input }) =>
    quickOrJob("Syncing to the music", async (state) => {
      const options = syncOptions(input);
      state.progress = "listening to the song";
      await withMusic();
      state.progress = "looking through the footage";
      await editor.ensureFootage((progress) => (state.progress = progress));
      if (!apply) return describePlan(planSync(await editor.draft(), options));
      let plan: SyncPlan | undefined;
      const after = await editor.change((d) => (plan = planSync(d, options)).draft, "Agent: synced the edit to the music");
      return { ...(await outcome(after, "edit synced to the music")), summary: plan?.summary, notes: plan?.notes };
    }));

tool("add_hits", "Put hit moves on drum hits: short camera moves on V1 and one-shot effects that land on the exact frame. They become normal keyframes and effects. `remove` takes hit moves off again, before new ones are added.",
  {
    hits: z.array(hitSchema).max(200).optional(),
    remove: z.object({ from: second.optional(), to: second.optional() }).strict().optional().describe("Timeline seconds. {} = all of them"),
  },
  async ({ hits = [], remove }) =>
{
    const missed = hits.length ? missedHits(await editor.draft(), hits) : [];
    const after = await editor.change((d) => changeHits(d, hits, remove), "Agent: hit moves");
    const done = [remove && "hit moves removed", hits.length && `${hits.length - missed.length} hit(s) added`].filter(Boolean).join(", ");
    const note = "No V1 clip with a camera of its own is there (nothing on V1, a card, or a motion rig)";
    return [text({ ...(await outcome(after, done)), ...(missed.length ? { not_added: missed, why: note } : {}) })];
  });

tool("set_project", "Set the project's name, shape, frame rate, overall colour and sound. Only the fields given are changed.",
  {
    name: z.string().min(1).max(120).optional(),
    aspect: z.enum(["16:9", "9:16", "1:1"]).optional(),
    fps: z.enum(["24", "30", "60"]).optional(),
    grade: gradeSchema.optional(),
    lut: z.string().max(120).optional().describe("Colour table: one from list_options or an added .cube file"),
    lut_strength: z.number().min(0).max(1).optional(),
    sounds: z.array(soundSchema).max(40).optional().describe("Songs and sound clips; same id rules as clips"),
    replace_sounds: z.boolean().optional(),
  },
  async (a) => {
    await knownLuts([a.lut]);
    const before = await editor.draft();
    const after = await editor.change((d) => {
      const next = a.sounds || a.replace_sounds ? setSounds(d, a.sounds ?? [], a.replace_sounds ?? false) : structuredClone(d);
      if (a.name) next.name = a.name;
      if (a.aspect) next.aspectRatio = a.aspect;
      if (a.fps) next.fps = Number(a.fps);
      next.colorGrade = {
        ...next.colorGrade, ...a.grade,
        ...(a.lut ? { lutId: a.lut, lutIntensity: a.lut_strength ?? 0.85 } : a.lut_strength !== undefined ? { lutIntensity: a.lut_strength } : {}),
      };
      return finish(next);
    }, "Agent: project settings");
    return report(after, "project updated", newIds(before.audioSegments, after.audioSegments));
  });

tool("delete_items", "Delete clips, text, effects, stickers or sounds by id.",
  { ids: z.array(z.string()).min(1).max(400) },
  async ({ ids }) => report(await editor.change((d) => deleteItems(d, ids), `Agent: deleted ${ids.length} item(s)`), `${ids.length} item(s) deleted`));

tool("undo", "Undo the last change in the editor, whoever made it.", {},
  async () => [text((await editor.undo()) ? "Undone" : "There is nothing to undo")]);

tool("make_cutouts", "Cut the character out of clips with the editor's own AI, then use wait_for_job. Clips keep their background settings; clips without a cutout get one. Do this after the clips' footage range is final.",
  { clip_ids: z.array(z.string()).min(1).max(40) },
  async ({ clip_ids }) => {
    const draft = await editor.draft();
    const missing = clip_ids.filter((id) => !draft.videoSegments.some((s) => s.id === id));
    if (missing.length) throw new EditError(`No clip has the id ${missing.join(", ")}`);
    startJob("Making cutouts", async (state) => {
      for (const [i, id] of clip_ids.entries()) {
        const clip = `clip ${i + 1} of ${clip_ids.length}`;
        state.progress = clip;
        const matteMaterialId = await editor.makeCutout(id, (text) => (state.progress = `${clip}: ${text}`));
        await editor.change((d) => ({
          ...d,
          videoSegments: d.videoSegments.map((s) =>
            s.id === id
              ? { ...s, mask: { ...(s.mask ?? { bgMode: "dim-bg" as const, rimGlow: 0.5, rimColor: "#54fce2", feather: 0.2 }), kind: "ai-matte" as const, matteMaterialId } }
              : s
          ),
        }), `Agent: cutout ${i + 1} of ${clip_ids.length}`);
      }
      return `${clip_ids.length} cutout(s) ready. Check them with view_timeline`;
    });
    return [text("Started. Call wait_for_job")];
  });

function outputFile(file: string, ext: string, overwrite: boolean): string {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== ext) throw new EditError(`Give a full path ending in ${ext}`);
  if (existsSync(file) && !overwrite) throw new EditError(`${file} already exists. Choose another name, or pass overwrite: true if it may be replaced`);
  mkdirSync(path.dirname(file), { recursive: true });
  return path.normalize(file);
}

tool("export_video", "Export the finished MP4, then use wait_for_job. Takes from about the length of the video to several times that.",
  {
    path: z.string().describe("Full path ending in .mp4"),
    resolution: z.enum(["720p", "1080p"]).optional().describe("Default 1080p"),
    fps: z.enum(["30", "60"]).optional().describe("Default 30"),
    overwrite: z.boolean().optional(),
  },
  async ({ path: target, resolution = "1080p", fps = "30", overwrite = false }) => {
    const file = outputFile(target, ".mp4", overwrite);
    if (!(await editor.draft()).durationUs) throw new EditError("The timeline is empty");
    startJob("Export", async (state) => {
      const missing = await editor.export(file, resolution, fps, state);
      return `Saved ${file} (${(await videoLength(file)).toFixed(2)} s)${missing ? `. ${missing}` : ""}`;
    });
    return [text("Started. Call wait_for_job")];
  });

tool("wait_for_job", "Wait for an export, cutouts or a scan. Returns the result, or the progress if it is still running; then call it again.",
  { seconds: z.number().min(1).max(50).optional().describe("Longest wait in this call. Default 45") },
  async ({ seconds = 45 }) => {
    if (!job) return [text("No job was started")];
    const current = job;
    await finishes(current, seconds);
    if (current.state === "failed") throw new EditError(`${current.name} failed: ${current.result}`);
    return [text(current.state === "done" ? current.result : `${current.name} is still running: ${current.progress.replace(/\.+$/, "")}. Call wait_for_job again`)];
  }, { readOnly: true, duringJob: true });

tool("save_project", "Save the whole edit to a project file. A person can open the same file in the editor (project name > Open file). Media stays outside: keep the files, or put them beside the project file and move the folder as one.",
  {
    path: z.string().describe("Full path ending in .json"),
    overwrite: z.boolean().optional(),
    share: z.boolean().optional().describe("Leave out where files are on this computer. For passing the project on; media is then found by name and content"),
  },
  async ({ path: target, overwrite = false, share = false }) => {
    const file = outputFile(target, ".json", overwrite);
    const project = await editor.save();
    const place = (m: { path?: string }) => ({ ...m, path: m.path && !share ? placeFor(m.path, file) : undefined });
    writeFileSync(file, JSON.stringify({ ...project, media: project.media.map(place), fonts: project.fonts.map(place) } as typeof project, null, 1));
    const unknown = project.media.filter((m) => !m.path && !m.data);
    return [text({ saved: file, ...(unknown.length && !share ? { check: [`Not imported by an agent, so put these beside the project file: ${unknown.map((m) => m.file).join(", ")}`] } : {}) })];
  });

tool("open_project", "Open a project file made by save_project or saved by a person in the editor. It replaces the open project and cannot be undone, so save_project first if that one matters.",
  {
    path: z.string(),
    media_folder: z.string().optional().describe("Also look here for media that is not where it was. The project file's own folder is always searched"),
  },
  async ({ path: target, media_folder }) => {
    const file = localFile(target);
    let read: ReturnType<typeof readProjectFile>;
    try {
      read = readProjectFile(readFileSync(file, "utf8"));
    } catch (err) {
      throw new EditError(err instanceof Error ? err.message : "That file is not a menoCuts project");
    }
    const { project, notes } = read;
    const found = await findMedia(project, file, media_folder && localFile(media_folder));
    const local = <T extends { path?: string }>(list: T[], fits: (file: string) => boolean) =>
      list.map((item) => ({ ...item, path: [placeOf(item.path, file)].find((p) => p && fits(p)) ?? undefined }));
    const more = await editor.show(
      { ...project, fonts: local(project.fonts, isFontFile), luts: local(project.luts, (f) => /\.cube$/i.test(f)) },
      found.places
    );
    const check = [...notes, ...more, ...(found.changed.length ? [`Not the same file as when the project was saved, so look at its clips: ${found.changed.join(", ")}`] : [])];
    return [text({ opened: project.draft.name, ...(check.length ? { check } : {}) })];
  });

const stop = () => void editor.close().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.stdin.on("close", stop);

void server.connect(new StdioServerTransport());
