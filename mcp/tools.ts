/**
 * The tools that work on the open project. The server on the person's computer (server.ts) and
 * the one that reaches a browser tab over the internet (src/components/remoteAgent.ts) share them.
 */
import { z } from "zod";
import { analyzeCuts, cutSheetCells, pickCutsToShow } from "../src/engine/cutCheck";
import { activeBeatMap } from "../src/engine/musicFollow";
import { planSync, type SyncPlan } from "../src/engine/musicSync";
import type { DraftDocument, SfxKind } from "../src/engine/types";
import type { AgentBridge } from "../src/components/agentBridge";
import type { Sheet, SheetCell } from "./contactSheet";
import type { SoundReading } from "../src/engine/soundCheck";
import { addFinishTools } from "./finish";
import { addTalkTools } from "./talk";
import {
  blockAt, blueprintShape, describeNotes, fitBlueprint, isScanned, listBlueprints, noteSchema, noteShots, planEdit, planShape, reviewEdit, shotPage,
} from "./director";
import {
  BEAT_FIXES, beatFix, builtInSounds, changeCutMoves, changeHits, clipSchema, cutMoveSchema, deleteItems, describeBeats, describeMedia, describeMoments, describePlan, describeProject, EditError,
  effectSchema, finish, followsMusic, footageNamed, footagePart, footageToLand, gradeSchema, HIT_LISTS, hitSchema, listOptions, onFrame, OPTION_KINDS, setClips,
  missedHits, onItsPeak, setOverlays, setSounds, setTexts, songOf, soundSchema, stickerSchema, syncOptions, syncShape, textSchema, warnings,
} from "./timeline";

/** What the tools need from an editor window, wherever it is */
export interface EditorPort {
  draft(): Promise<DraftDocument>;
  change(edit: (draft: DraftDocument) => DraftDocument, notice: string): Promise<DraftDocument>;
  undo(): Promise<boolean>;
  luts(): Promise<string[]>;
  fonts(): Promise<string[]>;
  addSfx(kinds: SfxKind[]): Promise<void>;
  mattes(draft: DraftDocument): Promise<Set<string>>;
  sheet(cells: SheetCell[], columns: number): Promise<Sheet>;
  /** Pictures of imported footage as base64 JPEG, null where there is none */
  footageFrames(mediaId: string, times: number[]): Promise<Array<string | null>>;
  makeCutout(clipId: string, onProgress: (text: string) => void): Promise<string>;
  ensureMusic(audioId: string): Promise<void>;
  ensureFootage(onProgress: (text: string) => void, parts?: Parameters<AgentBridge["ensureFootage"]>[0]): Promise<void>;
  correctBeats(audioId: string, action: Parameters<AgentBridge["correctBeats"]>[1], at?: number, to?: number): Promise<void>;
  /** Writes down what is said in a video, on the person's computer */
  hearSpeech(mediaId: string, options: Parameters<AgentBridge["hearSpeech"]>[1], onProgress: (text: string) => void): Promise<void>;
  findFaces(mediaId: string, onProgress: (text: string) => void): Promise<void>;
  /** Returns how often something was put right */
  fixWords(mediaId: string, fixes: Array<{ heard: string; right: string }>): Promise<number>;
  /** Small pictures of footage as red, green and blue bytes, base64 */
  footagePixels(mediaId: string, times: number[]): ReturnType<AgentBridge["footagePixels"]>;
  /** The finished sound of a project in numbers, with a target at the level that reaches it. It need not be the one that is open, only its media */
  measureSound(draft: DraftDocument, target?: number): Promise<SoundReading>;
  /** Second of a sound at which it hits, between two seconds of it */
  loudestMoment(mediaId: string, from: number, to: number): Promise<number | null>;
}

export interface Job {
  name: string;
  progress: string;
  state: "running" | "done" | "failed";
  result: string;
  finished: Promise<void>;
}

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export const text = (value: unknown): Content => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });

export interface ToolSpec {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  readOnly: boolean;
  /** Takes checked arguments. Never throws: problems come back as an error result */
  run: (args: Record<string, unknown>) => Promise<{ content: Content[]; isError?: boolean }>;
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^page\.evaluate: (Error: )?/, "").split("\n")[0];

export function pickTimes(a: { times?: number[]; from?: number; to?: number; count?: number }, end: number): number[] {
  if (a.times?.length) return a.times;
  const from = a.from ?? 0;
  const to = Math.min(a.to ?? end, end);
  if (to <= from) throw new EditError(`Nothing to show between ${from} and ${to} s`);
  const count = a.count ?? 12;
  return Array.from({ length: count }, (_, i) => Math.round((from + ((i + 0.5) / count) * (to - from)) * 1000) / 1000);
}
export const timesShape = {
  times: z.array(z.number().min(0)).min(1).max(24).optional().describe("Exact seconds. Otherwise frames are spread evenly from `from` to `to`"),
  from: z.number().min(0).optional(),
  to: z.number().min(0).optional(),
  count: z.number().int().min(1).max(24).optional().describe("Default 12"),
};
type TimesInput = { times?: number[]; from?: number; to?: number; count?: number };

/** `referenceFrames` reads frames of a video file by its path, where there is a way to */
export function createToolbox(editor: EditorPort, referenceFrames?: (file: string, times: number[]) => Promise<Array<string | null>>) {
  const tools: ToolSpec[] = [];
  const referenceShape: z.ZodRawShape = referenceFrames
    ? {
        reference: z.string().optional().describe("Full path of the video to compare with"),
        reference_offset: z.number().optional().describe("Reference second that matches timeline second 0. Default 0"),
      }
    : {};
  let job: Job | null = null;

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
    tools.push({ name, description, shape, readOnly: opts.readOnly ?? false, run: handler as ToolSpec["run"] });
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

  const songName = z.string().optional().describe("Default: the song in use");
  const second = z.number().min(0).max(3600);

  async function knownLuts(wanted: Array<string | undefined>) {
    const names = wanted.filter((l): l is string => !!l);
    if (!names.length) return;
    const luts = await editor.luts();
    const missing = names.filter((l) => !luts.includes(l));
    if (missing.length) throw new EditError(`No colour table called ${missing.join(", ")}. Use one of: ${luts.join(", ")}. Add your own .cube file with import_media`);
  }

  const replaceAll = z.boolean().optional().describe("true: whatever is not in this call is deleted. Default false: the rest stays");

  tool("get_project", "Read the project: media, clips, text, effects, stickers, sound and colour. Pass ids to get keyframes, speed keys and text layouts of those items.",
    { ids: z.array(z.string()).min(1).max(60).optional() },
    async ({ ids }) => [text(describeProject(await editor.draft(), ids))], { readOnly: true });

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

  tool("list_shots", "Look through footage shot by shot: a picture of each shot with its name, length and how much moves in it. 20 shots a call; go on with `from` until the end. The first call for a video scans it, which can take a minute or two.",
    { media: z.string().describe("Media name or id"), from: second.optional().describe("Second of the footage to go on from") },
    async ({ media, from = 0 }) => {
      const material = footageNamed(await editor.draft(), media);
      const part = blockAt(Math.min(from, material.durationUs / 1e6));
      if (!isScanned(material, part)) {
        const scan = await quickOrJob("Scanning the footage", async (state) => {
          await editor.ensureFootage((progress) => (state.progress = progress), { [material.id]: part });
          return "Scanned. Call list_shots again";
        });
        if (job?.state === "running") return scan;
      }
      const page = shotPage(await editor.draft(), material.id, from);
      if (!page.cells.length) return [text(page.text)];
      const images = await editor.footageFrames(material.id, page.cells.map((c) => c.at));
      const { image } = await editor.sheet(page.cells.map((c, i) => ({ label: c.label, image: images[i] })), Math.min(5, page.cells.length));
      return [{ type: "image", data: image, mimeType: "image/jpeg" }, text(page.text)];
    }, { readOnly: true });

  tool("note_shots", "Write down what you saw in the shots: who, how near, the feeling, how strong. plan_edit and review_edit work with these notes, and they stay in the project. Without `shots` it reads them back, strongest first.",
    { shots: z.array(noteSchema).min(1).max(60).optional() },
    async ({ shots }) => {
      if (!shots) {
        const notes = describeNotes(await editor.draft());
        return [text(notes.length ? { notes } : "Nothing is noted yet. Start with list_shots")];
      }
      const after = await editor.change((d) => noteShots(d, shots), `Agent: looked at ${shots.length} shot(s)`);
      return [text({ done: `${shots.length} shot(s) noted`, noted_in_all: after.director?.shots.length })];
    });

  tool("fit_blueprint", "Lay the build of a proven edit over the song in use: when to hold, when to cut, how near each shot is and what it has to show, in seconds of this song. Without `blueprint` it says what each one is for.",
    blueprintShape,
    async ({ blueprint, ...rest }) => [text(blueprint ? fitBlueprint(await withMusic(rest.media), { blueprint, ...rest }) : listBlueprints())], { readOnly: true });

  tool("plan_edit", "Plan the edit before you cut: one sentence for the idea, and a job for every shot. Says what is weak in it. build: true puts the plan on V1 as a rough cut without effects.",
    planShape,
    async (input) => {
      const before = await editor.draft();
      const { planned, clips, answer } = planEdit(before.audioSegments.length ? await withMusic() : before, input);
      const after = await editor.change((d) => (input.build ? setClips({ ...d, director: planned.director }, clips, true) : { ...d, director: planned.director }), input.build ? "Agent: rough cut" : "Agent: plan");
      return [text(input.build ? { ...answer, ...(await outcome(after, "rough cut on V1", after.videoSegments.map((s) => s.id))) } : answer)];
    });

  tool("review_edit", "A cold look at the edit on the timeline: what is weak in it, worst first, with a score, and every shot as a picture in order. Use it on the rough cut and again after every round of changes.",
    {},
    async () => {
      const draft = await editor.draft();
      const { answer, cells } = reviewEdit(draft.audioSegments.length ? await withMusic() : draft);
      const { image } = await editor.sheet(cells.map((c) => ({ label: c.label, timeSec: onFrame(c.at) / 1e6 })), Math.min(6, cells.length));
      return [{ type: "image", data: image, mimeType: "image/jpeg" }, text(answer)];
    }, { readOnly: true });

  tool("check_cuts", "Measure cut timing, camera speed before and after each cut, direction continuity, and whole-edit jitter, with a labelled contact sheet (4 frames before and 4 after each cut). Default shows the 6 cuts most likely to be weak; pass times for up to 8 specific cuts.",
    {
      times: z.array(second).min(1).max(8).optional().describe("Timeline seconds of specific V1 cuts to inspect (at most 8). Omit for the 6 weakest cuts"),
    },
    async ({ times }) => {
      const cur = await editor.draft();
      const draft = cur.audioSegments.length ? await withMusic() : cur;
      const report = analyzeCuts(draft);
      if (!report.total_cuts) throw new EditError("There is no touching V1 cut to check yet");
      let chosen: ReturnType<typeof pickCutsToShow>;
      try {
        chosen = pickCutsToShow(report, times);
      } catch (err) {
        throw new EditError(err instanceof Error ? err.message : String(err));
      }
      const cells = cutSheetCells(draft, chosen);
      const { image } = await editor.sheet(cells, 8);
      const clean = (c: (typeof report.cuts)[number]) => {
        const { atUs: _, weakness: __, ...rest } = c;
        return rest;
      };
      return [
        { type: "image", data: image, mimeType: "image/jpeg" },
        text({
          total_cuts: report.total_cuts,
          jitter_per_sec: report.jitter_per_sec,
          findings: report.findings.map((f) => f.message),
          shown_cuts: chosen.map(clean),
          cuts: report.cuts.map(clean),
        }),
      ];
    }, { readOnly: true });

  tool("view_timeline", "Look at finished frames of the edit as a labelled contact sheet, exactly as they will be exported. " + (referenceFrames ? "With a reference video, each frame is shown beside the reference with a difference score (0 = same). " : "") + "Takes 10 seconds or more for a full sheet; ask for fewer frames to go faster.",
    {
      ...timesShape,
      ...referenceShape,
    },
    async ({ reference, reference_offset = 0, ...pick }: TimesInput & { reference?: string; reference_offset?: number }) => {
      const draft = await editor.draft();
      const end = draft.durationUs / 1e6;
      if (!end) throw new EditError("The timeline is empty");
      const times = pickTimes(pick, end);
      const late = times.filter((t) => t >= end);
      if (late.length) throw new EditError(`The project ends at ${end.toFixed(3)} s, so there is no frame at ${late.join(", ")} s`);
      const refs = reference && referenceFrames ? await referenceFrames(reference, times.map((t) => Math.max(0, t + reference_offset))) : [];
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

  tool("set_overlays", "Add or change full-frame effects (glow, shake, blur...) and stickers (light effects, flares, bars, and ui-card: typed prompts, chat messages, counting numbers, headlines, badges and pointers for ads).",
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

  tool("add_cut_moves", "Put camera moves on both sides of touching V1 cuts (old shot rushes away, new shot arrives moving the same way). Use only on strong cuts (at most 40% of cuts, aim for about 1 in 3, at most 2 drop-slam per 30s). `remove` takes cut moves off first. One call is one undo step.",
    {
      cuts: z.array(cutMoveSchema).max(100).optional(),
      remove: z.object({ from: second.optional(), to: second.optional() }).strict().optional().describe("Timeline seconds. {} = all of them"),
    },
    async ({ cuts = [], remove }) => {
      let result: ReturnType<typeof changeCutMoves> | undefined;
      const after = await editor.change((d) => (result = changeCutMoves(d, cuts, remove)).draft, "Agent: cut moves");
      const done = [remove && "cut moves removed", cuts.length && `${cuts.length} cut move(s) added`].filter(Boolean).join(", ");
      const out = await outcome(after, done);
      const check = [...(out.check ?? []), ...(result?.warnings ?? [])];
      return [text({ ...out, ...(check.length ? { check } : {}) })];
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
      const effects = builtInSounds(a.sounds ?? []);
      if (effects.length) await editor.addSfx(effects);
      const before = await editor.draft();
      const sounds = await Promise.all((a.sounds ?? []).map((s) => onItsPeak(before, s, (id, from, to) => editor.loudestMoment(id, from, to))));
      const after = await editor.change((d) => {
        const next = a.sounds || a.replace_sounds ? setSounds(d, sounds, a.replace_sounds ?? false) : structuredClone(d);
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

  async function makeCutouts(ids: string[], state: Job): Promise<string> {
    for (const [i, id] of ids.entries()) {
      const clip = `clip ${i + 1} of ${ids.length}`;
      state.progress = clip;
      const matteMaterialId = await editor.makeCutout(id, (text) => (state.progress = `${clip}: ${text}`));
      await editor.change((d) => ({
        ...d,
        videoSegments: d.videoSegments.map((s) =>
          s.id === id
            ? { ...s, mask: { ...(s.mask ?? { bgMode: "dim-bg" as const, rimGlow: 0.5, rimColor: "#54fce2", feather: 0.2 }), kind: "ai-matte" as const, matteMaterialId } }
            : s
        ),
      }), `Agent: cutout ${i + 1} of ${ids.length}`);
    }
    return `${ids.length} cutout(s) ready. Check them with view_timeline`;
  }

  tool("make_cutouts", "Cut the character out of clips with the editor's own AI, then use wait_for_job. Clips keep their background settings; clips without a cutout get one. Do this after the clips' footage range is final.",
    { clip_ids: z.array(z.string()).min(1).max(40) },
    async ({ clip_ids }) => {
      const draft = await editor.draft();
      const missing = clip_ids.filter((id) => !draft.videoSegments.some((s) => s.id === id));
      if (missing.length) throw new EditError(`No clip has the id ${missing.join(", ")}`);
      startJob("Making cutouts", (state) => makeCutouts(clip_ids, state));
      return [text("Started. Call wait_for_job")];
    });

  addTalkTools({ editor, tool, quickOrJob, outcome, makeCutouts });
  addFinishTools({ editor, tool, quickOrJob, outcome });

  tool("wait_for_job", "Wait for an export, cutouts or a scan. Returns the result, or the progress if it is still running; then call it again.",
    { seconds: z.number().min(1).max(50).optional().describe("Longest wait in this call. Default 45") },
    async ({ seconds = 45 }) => {
      if (!job) return [text("No job was started")];
      const current = job;
      await finishes(current, seconds);
      if (current.state === "failed") throw new EditError(`${current.name} failed: ${current.result}`);
      return [text(current.state === "done" ? current.result : `${current.name} is still running: ${current.progress.replace(/\.+$/, "")}. Call wait_for_job again`)];
    }, { readOnly: true, duringJob: true });

  return { tools, tool, startJob };
}
