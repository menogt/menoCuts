/**
 * "Sync to music" and its neighbours in a real browser, with the buttons a person presses.
 *   npx tsx scripts/qc/sync-ui-test.ts --out dir [--url http://localhost:3120]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import type { DraftDocument, FollowValue } from "../../src/engine/types";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/sync-ui");
const url = opts.url ?? "http://localhost:3120";
mkdirSync(out, { recursive: true });

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}
const file = (name: string) => path.join(out, name);

/** 24 s at 120 beats a minute with kick and snare, quiet until 8 s */
function makeSong() {
  const rate = 44100;
  const samples = new Int16Array(rate * 24);
  const add = (at: number, length: number, f: (t: number) => number) => {
    for (let i = 0; i < length * rate; i++) {
      const k = Math.round(at * rate) + i;
      if (k < samples.length) samples[k] = Math.max(-32000, Math.min(32000, samples[k] + 32000 * f(i / rate)));
    }
  };
  let noise = 1;
  for (let beat = 0; beat < 48; beat++) {
    const [at, force] = [0.25 + beat * 0.5, beat < 16 ? 0.25 : 0.7];
    if (beat % 2 === 0) add(at, 0.18, (t) => force * Math.sin(2 * Math.PI * (50 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 18));
    else add(at, 0.15, (t) => ((noise = (noise * 16807) % 2147483647), force * 0.6 * (noise / 1073741823 - 1) * Math.exp(-t * 28)));
    if (beat >= 16) add(at, 0.45, (t) => 0.12 * Math.sin(2 * Math.PI * 110 * t));
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + samples.byteLength, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file("song.wav"), Buffer.concat([head, Buffer.from(samples.buffer)]));
}

/** Eight shots of 3 s; in each a pattern slides for 1.2 s and stops. Shot 4 is black */
function makeFootage() {
  const looks = ["red", "blue", "green", "black", "orange", "purple", "teal", "gold"];
  const parts = looks.map((c, i) =>
    c === "black"
      ? `color=black:s=640x360:r=30:d=3[v${i}]`
      : `color=${c}:s=640x360:r=30:d=3[b${i}];testsrc=s=200x200:r=30:d=3[t${i}];[b${i}][t${i}]overlay=x='min(t,1.2)*330':y=${40 + i * 10}[v${i}]`
  );
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-filter_complex", `${parts.join(";")};${looks.map((_, i) => `[v${i}]`).join("")}concat=n=8[v]`, "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "footage.mp4"], { cwd: out });
}

interface State {
  draft: DraftDocument;
  statusNotice: string | null;
  shadowProposal: { draft: DraftDocument } | null;
  undo: () => void;
  setSelection: (s: { type: string; id: string } | null) => void;
  setCurrentTimeUs: (us: number) => void;
  setTimelineZoom: (z: number) => void;
  addEffect: (kind: string) => void;
}
type Win = Window & { __menoCutsStore: { getState: () => State }; __menoCutsStepFrame: (us: number) => Promise<unknown>; __menoCutsReleaseStep: () => void };
const draft = (page: Page) => page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().draft);
const act = <T>(page: Page, f: (s: State, arg: T) => void, arg: T) =>
  page.evaluate(([code, a]) => (0, eval)(`(${code})`)((window as unknown as Win).__menoCutsStore.getState(), a), [f.toString(), arg] as const);
/** The sizes and places of clips, keys and effects */
const shape = (d: DraftDocument) => JSON.stringify([d.videoSegments, d.effects]);
const picture = (page: Page, sec: number) =>
  page.evaluate(async (t) => {
    const w = window as unknown as Win;
    await w.__menoCutsStepFrame(Math.round(t * 1e6));
    const c = Object.assign(document.createElement("canvas"), { width: 64, height: 36 });
    const g = c.getContext("2d")!;
    g.drawImage(document.querySelector<HTMLCanvasElement>('canvas[aria-label="Live video preview canvas"]')!, 0, 0, 64, 36);
    w.__menoCutsReleaseStep();
    return [...g.getImageData(0, 0, 64, 36).data];
  }, sec);
const apart = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

async function main() {
  makeSong();
  makeFootage();
  const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=d3d11", "--enable-gpu"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => "__menoCutsStore" in window && "__menoCutsStepFrame" in window);
    const blank = page.getByRole("button", { name: /new project|start empty|blank/i }).first();
    if (await blank.isVisible().catch(() => false)) await blank.click();
    else await act(page, (s) => (s as unknown as { clearTimeline: () => void }).clearTimeline(), null);
    await page.waitForTimeout(500);

    const input = page.locator('input[type="file"]').first();
    await input.setInputFiles([file("footage.mp4"), file("song.wav")]);
    await page.waitForFunction(() => {
      const { materials, audioSegments } = (window as unknown as Win).__menoCutsStore.getState().draft;
      return materials.videos.some((m) => m.name === "footage") && materials.audios.some((m) => m.name === "song") && audioSegments.length > 0;
    }, undefined, { timeout: 60_000 });
    let d = await draft(page);
    const song = () => d.materials.audios.find((a) => a.name === "song")!;
    check("the song has its map", Math.abs(song().beatMap.bpm - 120) < 0.1 && (song().beatMap.music?.hits.length ?? 0) > 40, song().beatMap.bpm);
    check("kicks and snares are told apart", (["kick", "snare"] as const).every((band) => (song().beatMap.music?.hits.filter((h) => h.band === band).length ?? 0) > 18));

    // ---- plan, use, undo ----
    await page.getByRole("tab", { name: "Audio", exact: true }).click();
    const panel = page.getByRole("region", { name: "Sync to music" });
    await panel.waitFor();
    const before = shape(d);
    const plan = async () => {
      await panel.getByRole("button", { name: "Show me the plan" }).click();
      await panel.getByRole("group", { name: "The plan" }).waitFor({ timeout: 90_000 });
    };
    let started = Date.now();
    await plan();
    console.log(`     first plan after ${((Date.now() - started) / 1000).toFixed(1)} s`);
    await page.screenshot({ path: file("plan.png") });
    const staged = await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().shadowProposal?.draft);
    check("the plan is only shown, not made", Boolean(staged) && shape(await draft(page)) === before);
    await panel.getByRole("button", { name: "Use it" }).click();
    d = await draft(page);
    const v1 = d.videoSegments.filter((s) => s.trackIndex === 0);
    const first = shape(d);
    check("using it makes the edit that was shown", first === shape(staged!) && v1.length > 8, v1.length);
    const beats = song().beatMap.beatsUs.map((b) => b + (d.audioSegments[0].targetRange.startUs - d.audioSegments[0].sourceRange.startUs));
    const worst = Math.max(...v1.slice(1).map((s) => Math.min(...beats.map((b) => Math.abs(b - s.targetRange.startUs)))));
    check("every cut within half a frame of a beat", worst <= 1e6 / d.fps / 2 + 1, worst);
    const cuts = d.materials.videos.find((m) => m.name === "footage")!.sceneCuts!;
    check("the scan finds the cuts of the footage", cuts.cutsUs.length === 7 && cuts.cutsUs.every((c, i) => Math.abs(c - (i + 1) * 3e6) < 40_000), cuts);
    check("black footage is left out", !v1.some((s) => s.sourceRange.startUs < 11.9e6 && s.sourceRange.startUs + s.sourceRange.durationUs > 9.1e6));
    await act(page, (s) => s.undo(), null);
    check("one undo takes it all back", shape(await draft(page)) === before);
    started = Date.now();
    await plan();
    check("the second plan does not scan again", Date.now() - started < 4000, Date.now() - started);
    await panel.getByRole("button", { name: "Use it" }).click();
    check("the same version gives the same edit", shape(await draft(page)) === first);
    await act(page, (s) => s.undo(), null);
    await plan();
    await panel.getByRole("button", { name: "Try another" }).click();
    await page.waitForTimeout(1200);
    await panel.getByRole("button", { name: "Use it" }).click();
    check("another version gives another edit", shape(await draft(page)) !== first);

    // ---- on the frames ----
    d = await draft(page);
    const [, cut] = d.videoSegments.filter((s) => s.trackIndex === 0);
    const at = cut.targetRange.startUs / 1e6;
    const [old, fresh, later] = [await picture(page, at - 1 / 30), await picture(page, at), await picture(page, at + 1 / 30)];
    check("the picture changes on the frame of the cut", apart(old, fresh) > 8 && apart(old, fresh) > apart(fresh, later) * 1.5, [apart(old, fresh), apart(fresh, later)]);

    // ---- beats by hand ----
    const correct = page.getByRole("group", { name: "Correct the beats" });
    const beatsNow = async () => (await draft(page)).materials.audios.find((a) => a.name === "song")!.beatMap;
    const found = await beatsNow();
    await correct.getByRole("button", { name: "10 ms later" }).click();
    await page.waitForTimeout(200);
    check("beats move 10 ms", (await beatsNow()).beatsUs[5] === found.beatsUs[5] + 10_000);
    await correct.getByRole("button", { name: "Half as many beats" }).click();
    await page.waitForTimeout(200);
    check("half as many beats", Math.abs((await beatsNow()).bpm - 60) < 0.1, (await beatsNow()).bpm);
    await correct.getByRole("button", { name: "Back to what was found" }).click();
    await page.waitForTimeout(200);
    check("back to what was found", JSON.stringify((await beatsNow()).beatsUs) === JSON.stringify(found.beatsUs));
    await act(page, (s) => s.setTimelineZoom(2), null);
    await page.waitForTimeout(300);
    const handle = page.locator('[data-beat-handle="6"]').first();
    if (await handle.count()) {
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2, { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(200);
      const dragged = await beatsNow();
      const moved = dragged.beatsUs.filter((b) => !found.beatsUs.includes(b));
      check("one beat can be dragged", moved.length === 1 && dragged.beatsUs.length === found.beatsUs.length, moved);
      await act(page, (s) => s.undo(), null);
      check("and undone", JSON.stringify((await beatsNow()).beatsUs) === JSON.stringify(found.beatsUs));
    } else check("beat handles are on the timeline", false);
    await page.screenshot({ path: file("timeline.png") });

    // ---- follow the music ----
    for (const [value, part, amount] of [["zoom", "kick", 0.4], ["x", "beat", 0.3]] as Array<[FollowValue, string, number]>) {
      await page.evaluate(([v, p, a]) => {
        const s = (window as unknown as { __menoCutsStore: { getState: () => { draft: DraftDocument; commitDraftMutation: (f: (d: DraftDocument) => DraftDocument) => void } } }).__menoCutsStore.getState();
        s.commitDraftMutation((draft) => ({
          ...draft, effects: [],
          videoSegments: draft.videoSegments.map((c) => ({ ...c, keyframes: [], mirrorEdges: true, motionBlur: 0, speedCurve: "none" as const, sourceRange: { startUs: 2_000_000, durationUs: 1 }, speed: 0.05, follow: [{ value: v, part: p, amount: a }] as typeof c.follow })),
        }));
      }, [value, part, amount] as const);
      const beat = found.beatsUs[28] / 1e6;
      const hit = Math.round(beat * 30) / 30;
      const [quiet, loud, gone] = [await picture(page, hit - 1 / 30), await picture(page, hit), await picture(page, hit + 0.4)];
      check(`${value} follows the ${part}`, apart(quiet, loud) > 3 && apart(quiet, gone) < apart(quiet, loud) * 0.35, [apart(quiet, loud), apart(quiet, gone)]);
    }
    await act(page, (s) => s.setSelection({ type: "video", id: s.draft.videoSegments[2].id }), null);
    await page.waitForTimeout(300);
    const follow = page.getByRole("button", { name: "+ Follow the music" }).first();
    check("the inspector offers it", await follow.isVisible().catch(() => false));
    await follow.click().catch(() => {});
    check("and adds a row", (await draft(page)).videoSegments[2].follow?.length === 2, (await draft(page)).videoSegments[2].follow);
    await page.screenshot({ path: file("inspector.png") });
    check("no errors on the page", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
  console.log(failures ? `${failures} failed` : "all sync UI checks passed");
  process.exit(failures ? 1 : 0);
}
void main();
