/**
 * Colour and sound: the meters against known values, and (with --video, a recording in which somebody talks) the four
 * finishing tools through the MCP server on spoilt shots and a bad mix.
 *   npx tsx scripts/qc/finish-test.ts --out dir [--video talk.mp4] [--url http://localhost:3120]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { onItsPeak } from "../../mcp/timeline";
import { balancedTarget, differences, fitGrade, gradePixels, NO_GRADE, readColor } from "../../src/engine/colorCheck";
import { CEILING_DB, findLevel, limitPeaks } from "../../src/engine/limiter";
import { loudnessBetween, measureLoudness } from "../../src/engine/loudness";
import { readProjectFile } from "../../src/engine/projectFile";
import { balanceParts, judgeSound, loudestAt, type SoundReading } from "../../src/engine/soundCheck";
import { createDefaultAudioSegment, createDefaultSegmentFields, createEmptyDraft, type DraftDocument } from "../../src/engine/types";
import { duckAt, duckPoints, voiceSpans } from "../../src/engine/voiceDuck";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/finish");
const root = path.resolve(__dirname, "../..");
mkdirSync(out, { recursive: true });
let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${(typeof detail === "string" ? detail : JSON.stringify(detail) ?? "").slice(0, 900)}`}`);
}
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: out });
const RATE = 48_000;
const sine = (hz: number, db: number, sec: number) => Float32Array.from({ length: sec * RATE }, (_, i) => 10 ** (db / 20) * Math.sin((2 * Math.PI * hz * i) / RATE));

function meters() {
  const tone = sine(1000, -23, 8);
  check("a tone of -23 on both sides measures -23 LUFS", near(measureLoudness([tone, tone], RATE).overall, -23, 0.1));
  const half = new Float32Array(16 * RATE);
  half.set(tone);
  check("silence does not pull the average down", near(measureLoudness([half, half], RATE).overall, -23, 0.2), measureLoudness([half, half], RATE).overall);
  check("loudness of one stretch", near(loudnessBetween(measureLoudness([half, half], RATE), 1, 6), -23, 0.2));
  const between = Float32Array.from({ length: RATE }, (_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
  check("a peak between two samples is found", near(measureLoudness([between], RATE).peakDb, 0, 0.15), measureLoudness([between], RATE).peakDb);
  const torn = sine(200, 0, 2).map((v) => Math.max(-1, Math.min(1, v * 3)));
  check("a torn sound is found", measureLoudness([torn], RATE).clippedAt.length > 5 && !measureLoudness([tone], RATE).clippedAt.length);
  // A quiet tone with a loud knock every half second, like a voice close to the microphone
  const spiky = sine(300, -26, 8).map((v, i) => v + (i % 24_000 < 400 ? 0.6 * Math.sin((2 * Math.PI * 900 * i) / RATE) : 0));
  const plain = measureLoudness([spiky, spiky], RATE);
  const level = findLevel([spiky, spiky], RATE, -16);
  const [left, right] = [spiky.slice(), spiky.slice()];
  limitPeaks([left, right], RATE, level);
  const loud = measureLoudness([left, right], RATE);
  check("the level that reaches the wanted loudness", near(loud.overall, -16, 0.4) && plain.overall < -18, [plain.overall, level, loud.overall]);
  check("no peak gets through the ceiling", left.every((v) => Math.abs(v) <= 10 ** (CEILING_DB / 20) + 1e-4) && loud.peakDb < -0.9 && !loud.clippedAt.length, loud.peakDb);
  const quiet = sine(300, -20, 1);
  const same = quiet.slice();
  limitPeaks([same], RATE, 0);
  check("below the ceiling nothing is touched", same.every((v, i) => Math.abs(v - quiet[i]) < 1e-6));
  const hit = new Float32Array(2 * RATE).fill(0.01);
  hit.fill(0.8, 1.2 * RATE, 1.23 * RATE);
  check("the loudest moment of an effect", near(loudestAt(hit, RATE, 0, 2), 1.2, 0.011), loudestAt(hit, RATE, 0, 2));
}

/** A picture with skin, sky, grey stone and shadows */
function scene(): Float32Array {
  const spots = [[0.78, 0.58, 0.46], [0.45, 0.6, 0.82], [0.5, 0.5, 0.5], [0.7, 0.7, 0.7], [0.08, 0.08, 0.09], [0.92, 0.92, 0.91], [0.3, 0.42, 0.22], [0.25, 0.25, 0.25]];
  return Float32Array.from({ length: 1200 * 3 }, (_, i) => Math.max(0, Math.min(1, spots[((i / 3) | 0) % 8][i % 3] + (((i * 7919) % 100) / 100 - 0.5) * 0.06)));
}

function colours() {
  const good = scene();
  const look = readColor(good);
  const bad = gradePixels(good, { ...NO_GRADE, temperature: -0.3, tint: 0.12, brightness: -0.25, contrast: -0.2 });
  const says = differences(look, readColor(bad)).map((d) => d.words);
  check("a spoilt shot is called colder and darker", says.includes("colder") && (says.includes("darker") || says.includes("duller in the lights")), says);
  const mended = gradePixels(bad, fitGrade(bad, look, false));
  const error = (a: Float32Array) => a.reduce((sum, v, i) => sum + Math.abs(v - good[i]), 0) / good.length;
  check("matching brings it back", differences(look, readColor(mended)).length === 0 && error(mended) < error(bad) * 0.45, [error(bad), error(mended)]);
  const alone = readColor(gradePixels(bad, fitGrade(bad, balancedTarget(readColor(bad)), true)));
  check("cleaning it alone makes the greys grey", Math.abs(alone.greys.warm) < 0.015 && Math.abs(alone.greys.green) < 0.015, alone);
  const same = fitGrade(good, look, false);
  check("a shot that is right stays as it is", Object.values(same).every((v) => Math.abs(v) < 0.02), same);
  const night = gradePixels(good, { ...NO_GRADE, brightness: -0.6, whites: -0.5 });
  const kept = readColor(gradePixels(night, fitGrade(night, balancedTarget(readColor(night)), true)));
  check("a dark scene stays dark", kept.middle < readColor(night).middle + 0.08, [readColor(night).middle, kept.middle]);
  const sunset = gradePixels(good, { ...NO_GRADE, temperature: 0.4 });
  const held = fitGrade(sunset, balancedTarget(readColor(sunset)), true, NO_GRADE, { light: false });
  check("light that is meant can be kept", held.temperature === 0 && held.tint === 0, held);
}

function talkDraft(): DraftDocument {
  const draft = createEmptyDraft();
  const words = [1, 1.4, 1.8, 2.2, 6, 6.4, 6.8].map((s, i) => ({ text: `w${i}`, startUs: s * 1e6, endUs: (s + 0.35) * 1e6 }));
  draft.materials.videos = [{ id: "v", name: "Talk", kind: "video", durationUs: 10e6, width: 1280, height: 720, accentHex: "#333333", speech: { language: "en", words, pausesUs: [] } }];
  draft.materials.audios = [{ id: "a", name: "Song", kind: "uploaded", durationUs: 60e6, beatMap: { bpm: 120, beatsUs: Array.from({ length: 120 }, (_, i) => i * 5e5), downbeatsUs: [], dropUs: 0, energyCurve: [], waveformPeaks: [], gear: 1, music: { steady: true, hits: [], sections: [], dropsUs: [], curves: { stepMs: 10, loud: "", low: "", mid: "", high: "" } } } }] as unknown as DraftDocument["materials"]["audios"];
  draft.videoSegments = [{ id: "c", materialId: "v", ...createDefaultSegmentFields(0), speed: 1, transitionIn: { kind: "none", durationUs: 0 }, muted: false, volume: 1, sourceRange: { startUs: 0, durationUs: 10e6 }, targetRange: { startUs: 0, durationUs: 10e6 } } as unknown as DraftDocument["videoSegments"][number]];
  draft.audioSegments = [{ ...createDefaultAudioSegment("s", "a", 10e6), fadeOutUs: 0 }];
  draft.durationUs = 10e6;
  return draft;
}

async function rules() {
  const draft = talkDraft();
  const spans = voiceSpans(draft);
  check("words close together are one line for the music", spans.length === 2 && spans[0][0] === 1e6, spans);
  check("the music is down before the first word and up in the pause", duckAt(spans, 1e6) === 1 && duckAt(spans, 0.9e6) > 0 && duckAt(spans, 0.5e6) === 0 && duckAt(spans, 4.5e6) === 0 && duckAt(spans, 2.4e6) === 1);
  const points = duckPoints(spans, 0, 10e6);
  const straight = points.slice(1).every((b, i) => [0.25, 0.5, 0.75].every((p) => near(duckAt(spans, points[i] + (b - points[i]) * p), duckAt(spans, points[i]) + (duckAt(spans, b) - duckAt(spans, points[i])) * p, 0.01)));
  check("export and preview follow the same line", straight, points);

  const flat = (lufs: number) => Array.from({ length: 97 }, () => lufs * 10);
  const reading: SoundReading = { overall: -24, peakDb: -9, clippedAt: [], sides: [-25, -25], mix: flat(-24), voice: flat(-22), music: flat(-20), effects: null, edges: [{ id: "s", start: -20, end: -20 }], warning: null };
  const said = judgeSound(draft, reading);
  const all = JSON.stringify(said.fix_first);
  check("a loud song over a voice is the first thing that is said", /Music covers the voice/.test(said.fix_first[0].problem) && said.measured.voice_above_music === -2, said);
  check("too quiet and chopped off are found as well", /quieter than other videos/.test(all) && /chopped off/.test(all), all);
  const mixed = balanceParts(draft, reading);
  const song = mixed.draft.audioSegments[0];
  // 11 dB too loud under the voice, of which the dip takes 5
  check("the song goes down, with a dip under the words, and ends in a fade", near(20 * Math.log10(song.volume / 0.85), -6, 0.3) && song.underVoiceDb === 5 && song.fadeOutUs > 500_000, song);
  check("the project that came in is not changed", draft.audioSegments[0].volume === 0.85 && draft.audioSegments[0].underVoiceDb === undefined);

  const joined = talkDraft();
  joined.audioSegments = [
    { ...createDefaultAudioSegment("a1", "a", 4e6), fadeOutUs: 10_000 },
    { ...createDefaultAudioSegment("a2", "a", 6e6, 4e6), sourceRange: { startUs: 20.2e6, durationUs: 6e6 }, fadeInUs: 10_000 },
  ];
  check("a song joined off the beat stumbles", /stumbles/.test(JSON.stringify(judgeSound(joined, { ...reading, edges: [] }).fix_first)));
  joined.audioSegments[1].sourceRange.startUs = 20e6;
  check("joined on the beat it does not", !/stumbles/.test(JSON.stringify(judgeSound(joined, { ...reading, edges: [] }).fix_first)));
  const hole = { ...reading, edges: [], mix: flat(-20).map((v, i) => (i > 40 && i < 60 ? -700 : v)) };
  check("a hole in the sound is found", /Dead silence/.test(JSON.stringify(judgeSound(draft, hole).fix_first)));

  const peak = async () => 0.7;
  const placed = await onItsPeak(draft, { media: "Song", peak_at: 5 }, peak);
  check("an effect lands with its loudest moment", placed.start === 4.3 && !("peak_at" in placed), placed);
  const early = await onItsPeak(draft, { media: "Song", peak_at: 0.2, duration: 2 }, peak);
  check("one that would begin too early loses its first part", early.start === 0 && early.source_start === 0.5 && early.duration === 1.5, early);

  const saved = talkDraft();
  saved.audioSegments[0].underVoiceDb = 5;
  saved.audioSettings.gainDb = 3;
  const file = (d: unknown) => readProjectFile({ format: "menocuts-project", version: 1, draft: d, media: [], fonts: [], luts: [] }).project.draft;
  const back = file(saved);
  check("both settings are saved with the project", back.audioSegments[0].underVoiceDb === 5 && back.audioSettings.gainDb === 3);
  const broken = structuredClone(saved) as any;
  broken.audioSegments[0].underVoiceDb = "loud";
  broken.audioSettings.gainDb = 900;
  const safe = file(broken);
  check("broken ones are left out", safe.audioSegments[0].underVoiceDb === undefined && safe.audioSettings.gainDb === undefined, [safe.audioSegments[0], safe.audioSettings]);
}

async function tools(video: string) {
  // One scene in five shots. Two are spoilt like by a wrong camera setting
  const cut = (name: string, from: number, filter?: string) => ffmpeg("-ss", String(from), "-t", "2", "-i", video, "-an", ...(filter ? ["-vf", filter] : []), "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", `${name}.mp4`);
  cut("shot-a", 6);
  cut("shot-b", 12, "colorbalance=rs=-.22:bs=.24:rm=-.2:bm=.24:rh=-.12:bh=.14,eq=brightness=-0.09");
  cut("shot-c", 20);
  cut("shot-d", 28, "colorbalance=rm=.25:bm=-.25:rh=.1:bh=-.15,eq=contrast=0.62");
  ffmpeg("-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*110*t)*(0.55+0.45*sin(2*PI*2*t))+0.35*sin(2*PI*440*t)+0.25*sin(2*PI*660*t)':s=48000:d=40", "-ac", "2", "song.wav");
  const file = (name: string) => path.join(out, name);

  const client = new Client({ name: "qc", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [path.join(root, "node_modules/tsx/dist/cli.mjs"), path.join(root, "mcp/server.ts")], cwd: os.tmpdir(), stderr: "inherit",
    env: { ...(process.env as Record<string, string>), MENOCUTS_HEADLESS: "1", MENOCUTS_URL: opts.url ?? "http://localhost:3120" },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}, image?: string) => {
    const began = Date.now();
    const once = async (n: string, a: Record<string, unknown>) => (await client.callTool({ name: n, arguments: a }, undefined, { timeout: 100_000 })) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }> };
    let r = await once(name, args);
    const textOf = () => r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    while (!r.isError && /^(?!\{).*(still running|wait_for_job)/.test(textOf()) && Date.now() - began < 300_000) r = await once("wait_for_job", { seconds: 45 });
    const pic = r.content.find((c) => c.type === "image");
    if (pic && image) writeFileSync(file(`${image}.jpg`), Buffer.from(pic.data!, "base64"));
    let data: any = null;
    try { data = JSON.parse(textOf()); } catch {}
    console.log(`     ${name} took ${((Date.now() - began) / 1000).toFixed(1)} s`);
    return { error: r.isError === true, raw: textOf(), data };
  };
  try {
    await call("import_media", { paths: ["shot-a.mp4", "shot-b.mp4", "shot-c.mp4", "shot-d.mp4", "song.wav"].map(file).concat(path.resolve(video)) });
    const talk = path.basename(video).replace(/\.[^.]+$/, "");

    const ids = ["a", "b", "c", "d"];
    await call("set_clips", { replace_all: true, clips: ids.map((n, i) => ({ id: `s-${n}`, media: `shot-${n}`, start: i * 2, duration: 2 })) });
    const seen = await call("check_colors", {}, "colours-before");
    const jumps = (seen.data?.jumps ?? []).map((j: { says: string }) => j.says).join("; ");
    check("check_colors names the shots that fall out", /s-b is [^;]*colder/.test(jumps) && /s-d is [^;]*warmer/.test(jumps), seen.raw);
    const matched = await call("match_colors", { clips: ["s-b", "s-c", "s-d"], to: "s-a" }, "colours-after");
    console.log(`     ${JSON.stringify(matched.data?.clips)}`);
    const again = await call("check_colors");
    const left = (again.data?.jumps ?? []).filter((j: { says: string }) => /much/.test(j.says));
    check("match_colors brings them together", !matched.error && !left.length && (again.data?.jumps?.length ?? 9) < seen.data?.jumps?.length, again.data?.jumps);
    const [before, after] = ["colours-before.jpg", "colours-after.jpg"].map((f) => spreadOf(file(f)));
    check("the finished pictures are nearer to each other too", after < before * 0.5, { before, after });
    const wrong = await call("match_colors", { clips: ["nobody"] });
    check("an unknown clip is refused", wrong.error && /nobody/.test(wrong.raw), wrong.raw);
    const undone = await call("undo");
    check("one undo takes the colours back", !undone.error && !(await call("get_project")).data.clips?.some((c: { grade?: unknown }) => c.grade));

    const begun = await call("start_talk_edit", { media: talk, replace_all: true });
    check("the talk is on the timeline", !begun.error, begun.raw);
    const end = (await call("get_project")).data.duration as number;
    const length = Math.min(end, 38);
    await call("set_project", { replace_sounds: true, sounds: [{ id: "music", media: "song", start: 0, duration: length, volume: 1, fade_in: 0, fade_out: 0 }, { id: "boom", media: "sfx:impact", peak_at: 3, volume: 0.4 }] });
    const heard = await call("check_sound");
    console.log(`     ${JSON.stringify(heard.data?.measured)}`);
    check("check_sound hears that music covers the voice", /Music covers the voice/.test(heard.raw), heard.raw);
    const mix = await call("mix_sound");
    console.log(`     ${mix.data?.done} | ${JSON.stringify(mix.data?.measured)} | ${JSON.stringify(mix.data?.fix_first)}`);
    const m = mix.data?.measured;
    check("mix_sound makes the voice clear", m && m.voice_above_music > 7.5 && m.voice_above_music < 13 && !/covers the voice/.test(JSON.stringify(mix.data.fix_first)), mix.raw);
    check("and the whole as loud as other videos", m && near(m.loudness, -14, 1) && m.highest_peak <= -0.8, m);
    const project = (await call("get_project")).data;
    const music = project.sounds.find((s: { id: string }) => s.id === "music");
    check("the song dips under the words", music?.under_voice > 0 && music.volume < 1, music);
    if (opts.export !== "no") {
      const made = await call("export_video", { path: file("mixed.mp4"), resolution: "720p", overwrite: true });
      const stats = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file("mixed.mp4"), "-af", "ebur128=peak=true", "-vn", "-f", "null", "-"], { encoding: "utf8" }).stderr.split("Summary")[1] ?? "";
      const lufs = Number(stats.match(/I:\s+(-?[\d.]+)/)?.[1]);
      check("ffmpeg measures the same in the exported file", !made.error && near(lufs, m.loudness, 0.7), { lufs, tool: m.loudness, made: made.raw });
    }
  } finally {
    await client.close();
  }
}

/** How far apart the cells of a sheet in one row are in colour, 0..255 */
function spreadOf(picture: string): number {
  const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-i", picture, "-vf", "scale=40:10:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  const cells = [0, 1, 2, 3].map((c) => [0, 1, 2].map((k) => {
    let sum = 0;
    for (let y = 2; y < 9; y++) for (let x = c * 10 + 2; x < c * 10 + 8; x++) sum += raw[(y * 40 + x) * 3 + k];
    return sum / 42;
  }));
  return Math.max(...cells.map((a) => Math.max(...a.map((v, k) => Math.abs(v - cells[0][k])))));
}

async function main() {
  meters();
  colours();
  await rules();
  if (opts.video) await tools(path.resolve(opts.video));
  console.log(failures ? `${failures} failed` : "all ok");
  process.exitCode = failures ? 1 : 0;
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
