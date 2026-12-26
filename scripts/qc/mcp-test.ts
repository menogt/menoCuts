/**
 * Drives the MCP server over stdio against a running build, like an agent would.
 *   npx tsx scripts/qc/mcp-test.ts --out dir [--url http://localhost:3120]
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { BrowserContext } from "playwright-core";
import { Editor } from "../../mcp/editor";
import { findMedia } from "../../mcp/project";
import { describeProject } from "../../mcp/timeline";
import { readProjectFile } from "../../src/engine/projectFile";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/mcp");
const root = path.resolve(__dirname, "../..");
const asset = (f: string) => path.join(root, "public/rztrc-assets", f);
mkdirSync(out, { recursive: true });

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
}

async function main() {
  const client = new Client({ name: "qc", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, "node_modules/tsx/dist/cli.mjs"), path.join(root, "mcp/server.ts")],
    // Agents start the server from their own folder
    cwd: os.tmpdir(),
    env: { ...(process.env as Record<string, string>), MENOCUTS_HEADLESS: "1", MENOCUTS_URL: opts.url ?? "http://localhost:3120" },
    stderr: "inherit",
  });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}, image?: string) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 100_000 })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string; data?: string }>;
    };
    const pic = r.content.find((c) => c.type === "image");
    if (pic && image) writeFileSync(path.join(out, `${image}.jpg`), Buffer.from(pic.data!, "base64"));
    const raw = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    let data: any = raw;
    try {
      data = JSON.parse(raw);
    } catch {}
    return { error: r.isError === true, data, raw, picture: Boolean(pic) };
  };
  const wait = async () => {
    for (let i = 0; i < 10; i++) {
      const r = await call("wait_for_job", { seconds: 45 });
      if (r.error || !/still running/.test(r.raw)) return r;
    }
    return { error: true, raw: "gave up", data: "", picture: false };
  };
  /** For tools that answer at once or start a job, whichever the footage needs */
  const settled = async (name: string, args: Record<string, unknown>) => {
    const r = await call(name, args);
    return !r.error && /Call wait_for_job/.test(r.raw) ? wait() : r;
  };

  try {
    const { tools } = await client.listTools();
    check("tools are listed", tools.length === 27, tools.map((t) => t.name));
    const odd = JSON.stringify(tools).match(/"(anyOf|oneOf|allOf|const|\$ref|prefixItems)":|"items":\[|"type":\[/g);
    check("tool formats use only what every model accepts", !odd, odd);
    console.log(`     tool list is ${JSON.stringify(tools).length} characters`);

    const raw = asset("apothecary_raw.mp4");
    const media = await call("import_media", { paths: [raw, asset("apothecary_matte.mp4"), asset("rztrc_audio.mp3")] });
    check("imports video and song", !media.error && media.data.media?.length === 3, media.raw);
    const [footage, matte, song] = media.data.media ?? [];
    let project = await call("get_project");
    check("importing leaves the timeline empty", project.data.clips.length === 0 && project.data.sounds.length === 0 && project.data.duration === 0, project.data);

    const cuts = await call("find_cuts", { source: footage.name });
    check("finds cuts in the footage", cuts.data.cuts?.length >= 3, cuts.raw);
    console.log(`     cuts: ${cuts.data.cuts?.map((c: { at: number }) => c.at).join(", ")}`);
    check("shows footage", (await call("view_footage", { source: footage.id, count: 12 }, "footage")).picture);

    const sound = await call("set_project", { name: "MCP test", sounds: [{ media: song.name, duration: 4 }] });
    check("places the song", sound.data.duration === 4, sound.raw);
    const beats = await call("get_beats");
    check("gives beats in timeline seconds", beats.data.times_are === "timeline seconds" && beats.data.beats.length > 3, beats.raw);

    const plain = await call("set_clips", { clips: [{ media: footage.id, start: 0, duration: 4, source_start: 1 }] });
    check("places a clip", plain.data.ids?.length === 1, plain.raw);
    const same = await call("view_timeline", { times: [0.5, 1.2, 2.5, 3.5], reference: raw, reference_offset: 1 }, "same");
    check("an untouched clip matches its own footage", same.data.average_difference < 1.5, same.raw);
    const shifted = await call("view_timeline", { times: [0.5, 1.2, 2.5, 3.5], reference: raw, reference_offset: 7 });
    check("a different moment scores clearly worse", shifted.data.average_difference > 5, shifted.raw);

    const edit = await call("set_clips", {
      replace_all: true,
      clips: [
        { media: footage.name, start: 0, duration: 1.4, source_start: 0.7, source_duration: 1.5, speed_keys: [{ u: 0, rate: 2 }, { u: 0.4, rate: 0.4 }, { u: 1, rate: 1.5 }], cutout: { matte: matte.name, background: "teal-bloom", rim_glow: 0.8 } },
        { media: footage.name, start: 1.4, duration: 1.2, source_start: 6.5, transition: { kind: "light-streaks", duration: 0.4 }, keyframes: [{ at: 0, scale: 1.4, x: 0.1 }, { at: 1.2, scale: 1 }] },
        { media: footage.name, start: 2.6, duration: 1.4, source_start: 4.6, transition: { kind: "whip-pan" }, grade: { saturation: -0.8 } },
        { media: footage.name, track: "V2", start: 2.8, duration: 0.8, source_start: 8.3, card: { keys: [{ at: 0, quad: [0.1, 0.1, 0.5, 0.15, 0.5, 0.5, 0.12, 0.55] }] } },
      ],
    });
    check("sets a whole cut at once", edit.data.ids?.length === 4 && !edit.data.check, edit.raw);
    const text = await call("set_text", {
      texts: [
        { text: "stay with me", start: 0.2, duration: 1, style: "zyper-cinematic", accents: ["me"], y: 80 },
        { start: 1.6, duration: 0.9, lines: [{ text: "MENO", at: 0, x: 60, y: 45, size: 170, look: "sticker", colors: "wgtw" }] },
      ],
    });
    check("adds text", text.data.ids?.length === 2, text.raw);
    const fx = await call("set_overlays", { effects: [{ kind: "deep-glow", intensity: 0.2 }], stickers: [{ kind: "light-fx", label: "dust:3", start: 0, duration: 2 }] });
    check("adds overlays", fx.data.ids?.length === 2, fx.raw);
    check("shows the edit", (await call("view_timeline", { times: [0.3, 0.9, 1.35, 1.45, 1.9, 2.3, 3.0, 3.8] }, "edit")).picture);

    const ad = await call("set_overlays", { stickers: [{ id: "ask", kind: "ui-card", start: 0, duration: 1.2, label: "Cut this to the beat", ui: { look: "prompt", type: [0.1, 0.6], press: 0.8 } }] });
    const floating = await call("set_clips", { clips: [{ id: edit.data.ids[0], screen: { look: "phone", backdrop: ["#ffffff", "#e3e6ef"], keys: [{ at: 0, turn: -25 }, { at: 1, turn: 15 }] } }] });
    const clicks = await call("set_project", { sounds: [{ id: "tap", media: "sfx:click", start: 0.8 }] });
    check("puts a clip on a phone, types a prompt and clicks without any file", !ad.error && !floating.error && clicks.data.ids?.join() === "tap", [ad.raw, floating.raw, clicks.raw].join(" "));
    check("shows the phone", (await call("view_timeline", { times: [0.2, 0.7, 0.9] }, "ad")).picture);
    await call("set_clips", { clips: [{ id: edit.data.ids[0], remove: ["screen"] }] });
    await call("delete_items", { ids: ["ask", "tap"] });

    const id = edit.data.ids[1];
    const swing = { id, mirror_edges: true, motion_blur: 0.8, colors_first: true, keyframe_flow: "spline", keyframes: [{ at: 0.25, scale: 2, rotation: 25, bend: -0.4 }, { at: 0.35, scale: 1.2, rotation: 8, bend: -0.1 }, { at: 0.45, scale: 1, rotation: 0 }] };
    check("a swinging camera with mirrored edges is kept", !(await call("set_clips", { clips: [swing] })).error);
    const swung = (await call("get_project", { ids: [id] })).data.clips.find((c: { id: string }) => c.id === id);
    check("camera settings read back", swung?.mirror_edges === true && swung?.motion_blur === 0.8 && swung?.colors_first === true && swung?.keyframes?.[0]?.bend === -0.4, swung);
    const swinging = await call("view_timeline", { times: [1.67, 1.7], reference: raw, reference_offset: 5.1 }, "swing");
    const resting = await call("view_timeline", { times: [2.2, 2.3], reference: raw, reference_offset: 5.1 }, "swing-rest");
    check("the camera swings, then comes to rest", swinging.data.average_difference > resting.data.average_difference + 3, [swinging.data, resting.data]);
    // An elastic hit: the same still pose, once as shot and once stretched and arced
    const atRest = { id, keyframe_flow: "spline", keyframes: [{ at: 0, scale: 1.1 }] };
    await call("set_clips", { clips: [atRest] });
    const asShot = (await call("view_timeline", { times: [1.9], reference: raw, reference_offset: 5.1 }, "as-shot")).data.average_difference;
    await call("set_clips", { clips: [{ ...atRest, keyframes: [{ at: 0, scale: 1.1, stretch: 0.3, bow: 0.4 }] }] });
    const elastic = (await call("view_timeline", { times: [1.9], reference: raw, reference_offset: 5.1 }, "elastic")).data.average_difference;
    check("stretch and bow change the picture", elastic > asShot + 1, [asShot, elastic]);
    await call("set_clips", { clips: [{ id, mirror_edges: false, motion_blur: 0, colors_first: false, keyframe_flow: "ease", keyframes: [{ at: 0, scale: 1.4, x: 0.1 }, { at: 1.2, scale: 1 }] }] });
    const overlap = await call("set_clips", { clips: [{ id, start: 1.0 }] });
    check("rejects overlapping clips", overlap.error && /overlap/.test(overlap.raw), overlap.raw);
    const long = await call("set_clips", { clips: [{ media: footage.name, start: 4, duration: 5, source_start: 14 }] });
    check("rejects footage past the end of the file", long.error && /long/.test(long.raw), long.raw);
    check("rejects unknown names", (await call("set_clips", { clips: [{ media: "nope", start: 9, duration: 1 }] })).error);
    check("rejects a URL as a file", (await call("import_media", { paths: ["https://example.com/a.mp4"] })).error);
    await call("set_clips", { clips: [{ id, scale: 1.2 }] });
    const detail = await call("get_project", { ids: [id] });
    check("a small change keeps the rest of the clip", detail.data.clips?.[0].keyframes.length === 2 && detail.data.clips[0].transition.kind === "light-streaks" && detail.data.clips[0].scale === 1.2, detail.raw);
    await call("undo");
    check("undo takes back one step", (await call("get_project", { ids: [id] })).data.clips[0].scale === undefined);
    await call("set_clips", { clips: [{ id: edit.data.ids[0], remove: ["cutout", "speed_curve"] }] });
    const plainer = (await call("get_project", { ids: [edit.data.ids[0]] })).data.clips[0];
    check("parts of a clip can be removed", !plainer.cutout && !plainer.speed_curve && !plainer.speed_keys, plainer);
    await call("undo");
    const bare = await call("set_clips", { clips: [{ id, cutout: { background: "night-sky" } }] });
    check("warns about a cutout without a matte", /make_cutouts/.test(JSON.stringify(bare.data.check)), bare.raw);
    await call("undo");

    // What went wrong for an agent copying a real edit
    const keys = Array.from({ length: 30 }, (_, i) => ({ u: Math.round((i / 29) * 1000) / 1000, rate: 0.5 + (i % 5) * 0.4 }));
    await call("set_clips", { clips: [{ id, speed_keys: keys }] });
    const kept = (await call("get_project", { ids: [id] })).data.clips[0].speed_keys;
    check("keeps every speed key", kept?.length === 30 && kept[20].rate === keys[20].rate, kept?.length);
    await call("undo");
    // 11.867 is how agents write frame 356; the second clip leaves a gap far shorter than a frame
    const own = await call("set_clips", {
      clips: [
        { id: "s01", media: footage.name, start: 4, duration: 0.467, source_start: 0.7 },
        { id: "s02", media: footage.name, start: 4.4672, duration: 0.4, source_start: 6.5 },
        { id: "s03", media: footage.name, start: 4.867, duration: 0.3, source_start: 4.6, transition: { kind: "flash-cut", duration: 0.2 } },
      ],
    });
    check("adds clips under the agent's own ids", own.data.ids?.join() === "s01,s02,s03", own.raw);
    check("no sliver of a gap is left", !own.data.check?.some((c: string) => /gap/.test(c)), own.data.check);
    const clash = await call("set_clips", { clips: [{ id: "s04", media: footage.name, start: 4.5, duration: 0.2 }] });
    check("overlap errors point at the clip in the call", clash.error && /s04 \(number 1 in this call\)/.test(clash.raw), clash.raw);
    check("a mistyped id is not a new clip", (await call("set_clips", { clips: [{ id: "s99", scale: 2 }] })).error);
    check("one id twice is refused", (await call("set_clips", { clips: [{ id: "s01", scale: 2 }, { id: "s01", scale: 3 }] })).error);
    await call("set_overlays", { effects: [{ id: "flash", kind: "flash-strobe", start: 4.2, duration: 0.1, intensity: 1, on_beat: false }, { id: "soft", kind: "lens-blur", start: 4.6, duration: 0.1, intensity: 1 }] });
    await call("view_timeline", { times: [4.15, 4.2, 4.233, 4.267, 4.55, 4.6, 4.633, 4.667] }, "beat-effects");
    // Any font file will do; every build has these
    const fontDir = path.join(process.cwd(), ".next", "static", "media");
    const font = existsSync(fontDir) ? readdirSync(fontDir).find((f) => f.endsWith(".woff2")) : undefined;
    check("a build with a font file is present", Boolean(font));
    const added = await call("import_media", { paths: [path.join(fontDir, font ?? "")] });
    const name = added.data?.fonts_added?.[0];
    check("adds a font file", !added.error && name, added.raw);
    const title = (id: string, look: string, f?: string) => ({ id, start: 2.7, duration: 0.8, lines: [{ text: "MENO", at: 0, x: 50, y: 50, size: 200, look, ...(f ? { font: f } : {}) }] });
    check("an unknown font is refused", (await call("set_text", { texts: [title("t3d", "metal3d", "No Such Font")] })).error);
    const without = await call("view_timeline", { times: [3.1] }, "title-off");
    check("sets a 3D title in that font", !without.error && !(await call("set_text", { texts: [title("t3d", "metal3d", name)] })).error);
    check("the 3D title draws", !(await call("view_timeline", { times: [2.75, 2.9, 3.1, 3.3] }, "title-3d")).error);
    const glitches = ["frame-tear", "frame-invert", "frame-burst", "frame-smear", "cold-flash"];
    await call("set_overlays", { effects: glitches.map((kind, i) => ({ id: kind, kind, start: 3.6 + i * 0.1, duration: 0.03, intensity: 1, on_beat: false })) });
    check("one-frame glitches draw", !(await call("view_timeline", { times: glitches.map((_, i) => 3.6 + i * 0.1) }, "glitches")).error);
    await call("delete_items", { ids: glitches });
    const hits = ["warp-hit", "warp-rush", "shard-burst"];
    await call("set_overlays", { effects: hits.map((kind, i) => ({ id: kind, kind, start: 3.6 + i * 0.2, duration: 0.15, intensity: 1, on_beat: false })) });
    check("warp effects draw", !(await call("view_timeline", { times: hits.map((_, i) => 3.65 + i * 0.2) }, "warps")).error);
    await call("delete_items", { ids: hits });
    const reveals = ["ink-reveal", "ink-close", "heat-reveal", "line-glow", "fade-black", "whip-out", "blood-rush"];
    await call("set_overlays", { effects: reveals.map((kind, i) => ({ id: kind, kind, start: 1.5 + i * 0.35, duration: 0.3, intensity: 1, on_beat: false })) });
    const revealTimes = reveals.map((_, i) => 1.65 + i * 0.35);
    check("reveal and fade effects draw", !(await call("view_timeline", { times: revealTimes }, "reveals")).error);
    await call("delete_items", { ids: reveals });
    // A table that swaps red and blue is easy to see
    const cube = path.join(out, "qc-swap.cube");
    writeFileSync(cube, "LUT_3D_SIZE 2\n" + Array.from({ length: 8 }, (_, i) => `${(i >> 2) & 1} ${(i >> 1) & 1} ${i & 1}`).join("\n") + "\n");
    const table = await call("import_media", { paths: [cube] });
    check("adds a colour table file", table.data?.luts_added?.join() === "cube:qc-swap", table.raw);
    check("an unknown colour table is refused", (await call("set_clips", { clips: [{ id, lut: "cube:nope" }] })).error);
    const still = { times: [2.1], reference: raw, reference_offset: 5.1 };
    const uncoloured = await call("view_timeline", still);
    await call("set_clips", { clips: [{ id, lut: "cube:qc-swap" }] });
    const coloured = await call("view_timeline", still, "cube");
    check("the colour table changes the picture", coloured.data.average_difference > uncoloured.data.average_difference + 2, [uncoloured.data, coloured.data]);
    // Halfway from no table to the swapped one the picture stands in the middle
    const into = 2.1 - (await call("get_project", { ids: [id] })).data.clips[0].start;
    const fading = await call("set_clips", { clips: [{ id, lut_keys: [{ at: into - 0.2, lut: "none" }, { at: into + 0.2, lut: "cube:qc-swap" }] }] });
    const half = (await call("view_timeline", still, "cube-half")).data?.average_difference;
    const [none, full] = [uncoloured, coloured].map((x) => x.data.average_difference);
    check("one colour table fades into the next", !fading.error && Math.abs(half - (none + full) / 2) < (full - none) * 0.2, [none, half, full, fading.raw]);
    check("colour table keys are read back", (await call("get_project", { ids: [id] })).data.clips[0].lut_keys?.[1].lut === "cube:qc-swap");
    check("an unknown table among the keys is refused", (await call("set_clips", { clips: [{ id, lut_keys: [{ at: 0, lut: "cube:nope" }] }] })).error);
    await call("set_clips", { clips: [{ id, lut: "cube:qc-swap" }] });
    check("one table takes the place of the keys", (await call("get_project", { ids: [id] })).data.clips[0].lut_keys === undefined);
    const lens = await call("set_clips", { clips: [{ id, motion_blur: 0.5, keyframes: [{ at: 0, scale: 1.4, x: 0.1, blur: 40 }, { at: 1.2, scale: 1, blur: 0 }] }] });
    check("a defocus key is kept", !lens.error && (await call("get_project", { ids: [id] })).data.clips[0].keyframes[0].blur === 40, lens.raw);
    check("defocus and colour table draw", !(await call("view_timeline", { times: [1.63, 2, 2.5] }, "defocus")).error);
    const split = { id: edit.data.ids[2], window: [0, 0, 0.5, 0, 0.6, 1, 0, 1] };
    check("a split-screen window is kept", !(await call("set_clips", { clips: [split] })).error && (await call("get_project", { ids: [split.id] })).data.clips[0].window?.[4] === 0.6);
    check("the window draws", !(await call("view_timeline", { times: [2.7] }, "window")).error);
    check("new title looks draw", !(await call("set_text", { texts: ["emblem3d", "cinema", "ice"].map((look, i) => ({ ...title(look, look, name), start: 1.6 + i * 0.8 })) })).error
      && !(await call("view_timeline", { times: [2.1, 2.9, 3.7] }, "looks")).error);
    for (const kind of ["text-styles", "speed-curves", "cutout-backgrounds", "luts"]) {
      const list = await call("list_options", { kind });
      check(`${kind} are described`, Array.isArray(list.data) && list.data.length > 5 && list.data.every((x: string) => /^[\w-]+: \S/.test(x)), list.raw);
    }

    const file = path.join(out, "project.json");
    rmSync(file, { force: true });
    const before = (await call("get_project")).data;
    check("saves", !(await call("save_project", { path: file })).error && existsSync(file));
    check("does not overwrite silently", (await call("save_project", { path: file })).error);
    await call("delete_items", { ids: before.clips.map((c: { id: string }) => c.id) });
    check("deletes", (await call("get_project")).data.clips.length === 0);
    const opened = await call("open_project", { path: file });
    const after = (await call("get_project")).data;
    const shape = (p: any) => JSON.stringify([p.clips, p.texts, p.effects, p.stickers, p.sounds, p.media.filter((m: any) => !/^audio-sfx-/.test(m.id))]); // files from before did not keep a built-in sound that nothing uses
    check("opens to the same timeline, with the same ids", !opened.error && shape(before) === shape(after), [opened.raw, shape(after)]);

    const withClick = path.join(out, "click.json");
    await call("set_project", { sounds: [{ id: "tap", media: "sfx:click", start: 0.5 }] });
    await call("save_project", { path: withClick, overwrite: true });
    await call("delete_items", { ids: ["tap"] });
    const clicked = await call("open_project", { path: withClick });
    const tap = (await call("get_project")).data.sounds.find((x: any) => x.id === "tap");
    check("a built-in sound survives saving and opening", !clicked.error && !clicked.data.check && tap?.media === "Mouse Click", [clicked.raw, tap]);
    await call("delete_items", { ids: ["tap"] });

    const saved = JSON.parse(readFileSync(file, "utf8"));
    const files = Object.fromEntries(saved.media.map((m: any) => [m.id, path.resolve(out, m.path)]));
    const older = path.join(out, "older.json");
    writeFileSync(older, JSON.stringify({ format: "menocuts-agent-project", version: 1, draft: { ...saved.draft, materials: { videos: [], audios: [] } }, files, luts: { "cube:qc-swap": cube } }));
    const openedOld = await call("open_project", { path: older });
    check("project files from earlier versions open", !openedOld.error && shape((await call("get_project")).data) === shape(before), openedOld.raw);

    // Somebody else's computer: other folder, other file names, no places in the file
    const away = path.join(out, "moved", "clips");
    rmSync(path.dirname(away), { recursive: true, force: true });
    mkdirSync(away, { recursive: true });
    const shared = path.join(out, "moved", "shared.json");
    check("saves for sharing without places", !(await call("save_project", { path: shared, share: true })).error && !readFileSync(shared, "utf8").includes('"path"'));
    const [lost, ...rest] = saved.media as Array<{ id: string; file: string }>;
    rest.forEach((m, i) => copyFileSync(files[m.id], path.join(away, `renamed ${i}${path.extname(m.file)}`)));
    const partly = await call("open_project", { path: shared });
    check("finds renamed media beside the project and names what is missing", !partly.error && partly.raw.includes(lost.file) && !rest.some((m) => partly.raw.includes(m.file)), partly.raw);
    const whole = await call("open_project", { path: shared, media_folder: path.dirname(files[lost.id]) });
    check("media_folder brings the rest", !whole.error && !whole.data.check && shape((await call("get_project")).data) === shape(before), whole.raw);
    const trap = path.join(out, "trap.json");
    writeFileSync(trap, JSON.stringify({ ...saved, media: [{ ...lost, file: "nowhere.mp4", size: 1, print: "x", path: "\\\\127.0.0.1\\share\\nowhere.mp4" }] }));
    const trapped = await call("open_project", { path: trap });
    check("a project cannot make the server reach another computer", !trapped.error && /nowhere\.mp4/.test(trapped.raw), trapped.raw);
    writeFileSync(trap, '{"hello":1}');
    check("a file that is no project is refused", /not a menoCuts project/.test((await call("open_project", { path: trap })).raw));
    await call("open_project", { path: file });

    if (opts.export !== "false") {
      const video = path.join(out, "test.mp4");
      rmSync(video, { force: true });
      check("starts an export", !(await call("export_video", { path: video, resolution: "720p" })).error);
      check("blocks edits during an export", (await call("get_project")).error);
      const done = await wait();
      check("exports the video", !done.error && existsSync(video) && /5\.1/.test(done.raw), done.raw);
      check("works again after the export", !(await call("get_project")).error);
      // Video rounding and fine edges alone score about 1.5, so the right frame must also beat its neighbours
      const against = async (reference_offset: number, image?: string) =>
        (await call("view_timeline", { times: [0.5, 1.9, 2.3, 3.5], reference: video, reference_offset }, image)).data.average_difference as number;
      const scores = [await against(0, "export"), await against(-0.033), await against(0.033)];
      check("exported frames match the preview", scores[0] < 2 && scores[0] < scores[1] && scores[0] < scores[2], scores);
      console.log(`     export against preview: ${scores[0]}, one frame early ${scores[1]}, one frame late ${scores[2]}`);
      // On each cut and one frame either side: a late cut or a black frame scores high here
      const cutFrames = [1.367, 1.4, 4.433, 4.467, 4.5, 4.833, 4.9, 4.933];
      const atCuts = await call("view_timeline", { times: cutFrames, reference: video }, "export-cuts");
      check("cuts land on the same frame in the export", atCuts.data.worst_first?.[0].diff < 4, atCuts.raw);
    }

    // The music tools, on the edit as it was saved
    const heard = (await call("get_beats", { hits: "all" })).data;
    check("gives drums, sections and drops", heard.hits?.kick.length > 0 && heard.hits.hat && heard.sections?.length > 0 && Array.isArray(heard.drops) && heard.bars.length > 0, heard);
    const middle = (await call("get_beats", { from: 1, to: 2, hits: "none" })).data;
    check("gives a part of the song", !middle.hits && middle.beats.length > 0 && middle.beats.every((t: number) => t >= 1 && t <= 2), middle);
    const doubled = await call("fix_beats", { action: "double" });
    check("doubles the tempo", Math.abs(doubled.data.bpm - 2 * heard.bpm) < 0.1, doubled.raw);
    await call("fix_beats", { action: "reset" });
    const nudged = await call("fix_beats", { action: "shift", by: 0.02 });
    check("shifts the beats", !nudged.error && (await call("get_beats")).data.beats.some((t: number) => Math.abs(t - heard.beats[1] - 0.02) < 0.002), nudged.raw);
    await call("fix_beats", { action: "reset" });
    check("reset brings the found beats back", JSON.stringify((await call("get_beats")).data.beats) === JSON.stringify(heard.beats));
    check("a correction without its time is refused", (await call("fix_beats", { action: "move", at: 1 })).error);

    const wanted = { seed: 3, pace: "fast" };
    const untouched = shape((await call("get_project")).data);
    const plan = await settled("sync_to_audio", wanted);
    check("plans a sync", !plan.error && plan.data.steps?.length > 0 && Boolean(plan.data.summary), plan.raw);
    check("a plan changes nothing", shape((await call("get_project")).data) === untouched);
    const synced = await settled("sync_to_audio", { ...wanted, apply: true });
    check("carries out the same plan", !synced.error && synced.data.summary === plan.data.summary && shape((await call("get_project")).data) !== untouched, synced.raw);
    check("the synced edit draws", !(await call("view_timeline", { from: 0, to: 4, count: 12 }, "synced")).error);
    await call("undo");
    check("one undo takes the sync back", shape((await call("get_project")).data) === untouched);

    const [before2] = (await call("get_project", { ids: [id] })).data.clips;
    const beat = heard.beats.find((t: number) => t > before2.start + 0.3 && t < before2.start + before2.duration - 0.2);
    const onBeat = async (image: string) => (await call("view_timeline", { times: [beat], reference: raw, reference_offset: 5.1 }, image)).data.average_difference;
    const calm = await onBeat("follow-off");
    const following = await call("set_clips", { clips: [{ id, mirror_edges: true, follow: [{ value: "zoom", part: "beat", amount: 1 }] }] });
    check("a clip that follows the beat moves on it", !following.error && Math.abs((await onBeat("follow-on")) - calm) > 1, following.raw);
    check("follow is read back", (await call("get_project", { ids: [id] })).data.clips[0].follow?.[0].part === "beat");
    await call("undo");
    const hit = await call("add_hits", { hits: [{ at: beat, kind: "punch" }, { at: beat, kind: "flash", strength: 1 }] });
    check("adds hits", !hit.error && (await call("get_project")).data.effects.some((e: any) => e.kind === "hit-flash" && Math.abs(e.start - beat) < 0.02), hit.raw);
    await call("add_hits", { remove: {} });
    const [after2] = (await call("get_project", { ids: [id] })).data.clips;
    check("takes hits off again", JSON.stringify(after2.keyframes) === JSON.stringify(before2.keyframes), [before2.keyframes, after2.keyframes]);

    const found = await settled("find_moments", { media: footage.name });
    check("finds moments with their shots", found.data.moments?.length > 0 && found.data.moments[0].shot?.length === 2, found.raw);
    let landed = found;
    let moment = 0;
    for (const m of found.data.moments ?? []) {
      moment = m.at;
      landed = await settled("set_clips", { clips: [{ id: "landing", media: footage.name, start: 6, duration: 1.2, source_start: Math.max(0, m.at - 0.5), land: { moment, at: 6.5 } }] });
      if (!landed.error) break;
    }
    const there = await call("view_timeline", { times: [6.5], reference: raw, reference_offset: moment - 6.5 }, "landing");
    check("the moment is on screen on its beat", !landed.error && there.data.average_difference < 3, [landed.raw, there.raw]);
  } finally {
    await client.close();
  }
  await closedWindow();
  console.log(failures ? `${failures} FAILED` : "all MCP checks passed");
  process.exitCode = failures ? 1 : 0;
}

/** Somebody closes the agent's window: the next call opens it again with the whole edit */
async function closedWindow() {
  process.env.MENOCUTS_HEADLESS = "1";
  process.env.MENOCUTS_URL = opts.url ?? "http://localhost:3120";
  const file = path.join(out, "project.json");
  const { project } = readProjectFile(readFileSync(file, "utf8"));
  const editor = new Editor();
  try {
    await editor.show(project, (await findMedia(project, file)).places);
    const seen = async () => {
      const { image } = await editor.sheet([{ label: "", timeSec: 2 }], 1);
      return JSON.stringify([await editor.luts(), describeProject(await editor.draft()), image]);
    };
    const before = await seen();
    await (editor as unknown as { browser: BrowserContext }).browser.close();
    const after = await seen();
    check("a closed window comes back with the whole edit", before === after && before.includes("cube:qc-swap"), [before, after]);
  } catch (err) {
    check("a closed window comes back with the whole edit", false, String(err));
  } finally {
    await editor.close();
  }
}

void main();
