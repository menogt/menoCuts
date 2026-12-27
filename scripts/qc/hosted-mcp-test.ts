/**
 * An AI edits in a person's tab through the hosted MCP server (repo menopixels-mcp).
 * Needs that server running (npm run dev there) and this app built with NEXT_PUBLIC_MCP_URL set to it.
 *   npx tsx scripts/qc/hosted-mcp-test.ts --out dir [--talk talk.mp4] [--url http://localhost:3120]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chromium } from "playwright-core";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/hosted-mcp");
const asset = (f: string) => path.resolve(__dirname, "../../public/rztrc-assets", f);
mkdirSync(out, { recursive: true });

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail).slice(0, 500)}`}`);
}

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, acceptDownloads: true });
  const page = await context.newPage();
  const crashes: string[] = [];
  page.on("pageerror", (e) => crashes.push(e.message));
  await page.goto(opts.url ?? "http://localhost:3120");
  const button = page.getByRole("button", { name: "Connect AI" });
  await button.click();
  await page.screenshot({ path: path.join(out, "1-off.png") });
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByText("Ready. Waiting for your AI").waitFor({ timeout: 20_000 });
  const link = await page.getByLabel("Your link").inputValue();
  await page.screenshot({ path: path.join(out, "2-on.png") });
  await page.keyboard.press("Escape");
  check("the editor connects and shows a link", /\/c\/[\w-]{32}$/.test(link), link);

  const connect = async (to: string) => {
    const client = new Client({ name: "qc", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(to)));
    return async (name: string, args: Record<string, unknown> = {}, image?: string) => {
      const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 110_000 })) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }> };
      const pic = r.content.find((c) => c.type === "image");
      if (pic && image) writeFileSync(path.join(out, `${image}.jpg`), Buffer.from(pic.data!, "base64"));
      return { error: r.isError === true, raw: r.content.map((c) => c.text ?? "").join("\n"), picture: pic?.data?.length ?? 0 };
    };
  };
  const call = await connect(link);
  const wait = async () => {
    for (let i = 0; i < 6; i++) {
      const r = await call("wait_for_job", { seconds: 45 });
      if (r.error || !/still running/.test(r.raw)) return r;
    }
    return { error: true, raw: "gave up", picture: 0 };
  };

  await page.locator('input[type="file"][multiple]').first().setInputFiles([asset("apothecary_raw.mp4"), asset("rztrc_audio.mp3")]);
  let r = await call("get_project");
  for (let i = 0; i < 40 && !(/apothecary_raw/.test(r.raw) && /rztrc_audio/.test(r.raw)); i++) {
    await page.waitForTimeout(500);
    r = await call("get_project");
  }
  check("get_project lists what the person dropped in", /apothecary_raw/.test(r.raw) && /rztrc_audio/.test(r.raw), r.raw);
  r = await call("view_footage", { media: "apothecary_raw.mp4", count: 6 }, "footage");
  check("view_footage", !r.error && r.picture > 20_000, r);
  r = await call("find_cuts", { media: "apothecary_raw.mp4", from: 0, to: 20 });
  if (/wait_for_job/.test(r.raw)) r = await wait();
  check("find_cuts", !r.error && JSON.parse(r.raw).cuts.length > 0, r);
  r = await call("get_beats", { from: 0, to: 5 });
  check("get_beats", !r.error && /bpm/.test(r.raw), r);

  // The director tools
  r = await call("list_shots", { media: "apothecary_raw.mp4" }, "shots");
  if (/wait_for_job/.test(r.raw)) {
    await wait();
    r = await call("list_shots", { media: "apothecary_raw.mp4" }, "shots");
  }
  const names = [...new Set(r.raw.match(/\b[A-Z]{1,2}\d+\.\d\b/g) ?? [])];
  check("list_shots shows named shots", !r.error && r.picture > 20_000 && names.length > 3, r);
  r = await call("note_shots", { shots: names.slice(0, 4).map((shot, i) => ({ shot, who: "girl", size: i % 2 ? "close" : "wide", feeling: "calm", strength: i + 2 })) });
  check("note_shots", !r.error && /4 shot\(s\) noted/.test(r.raw), r);
  r = await call("fit_blueprint", { blueprint: "duel", media: "rztrc_audio.mp3", length: 12 });
  if (/wait_for_job/.test(r.raw)) {
    await wait();
    r = await call("fit_blueprint", { blueprint: "duel", media: "rztrc_audio.mp3", length: 12 });
  }
  check("fit_blueprint", !r.error && /slots/.test(r.raw), r);
  r = await call("plan_edit", { idea: "She finds what nobody else sees", lead: "girl", build: true, shots: names.slice(0, 4).map((shot, i) => ({ at: i, duration: 1, shot, job: `step ${i + 1}` })) });
  check("plan_edit builds the rough cut", !r.error && /rough cut on V1/.test(r.raw), r);
  r = await call("review_edit", {}, "review");
  check("review_edit", !r.error && r.picture > 10_000 && /"score"/.test(r.raw) && /nobody else sees/.test(r.raw), r);
  const cutAt = Number(names[1].replace(/^[A-Z]+/, ""));
  r = await call("set_clips", { replace_all: true, clips: [{ media: "apothecary_raw.mp4", start: 0, duration: 1, source_start: Math.max(0, cutAt - 0.5), source_duration: 1 }] });
  check("set_clips warns about a cut inside a clip", !r.error && /run over a cut/.test(r.raw), r);

  r = await call("set_clips", {
    replace_all: true,
    clips: [
      { id: "a", media: "apothecary_raw.mp4", start: 0, duration: 1, source_start: 1, keyframes: [{ at: 0, scale: 1.3 }, { at: 1, scale: 1 }], mirror_edges: true },
      { id: "b", media: "apothecary_raw.mp4", start: 1, duration: 1, source_start: 4, transition: { kind: "whip-pan", duration: 0.2 } },
    ],
  });
  check("set_clips", !r.error && /"ids"|clip\(s\) set/.test(r.raw), r);
  r = await call("set_clips", { clips: [{ id: "a", media: "apothecary_raw.mp4", start: 0, duration: 1, source_start: 1, sparkle: true }] });
  check("wrong arguments are explained", r.error && /sparkle/.test(r.raw), r);
  r = await call("set_text", { texts: [{ id: "t", style: "pop-letters", start: 0, duration: 2, lines: [{ text: "MENO", at: 0, x: 50, y: 50, size: 120, look: "glow" }] }] });
  check("set_text", !r.error, r);
  r = await call("view_timeline", { times: [0.2, 0.7, 1.05, 1.6] }, "timeline");
  check("view_timeline", !r.error && r.picture > 20_000, r);
  await page.screenshot({ path: path.join(out, "3-editing.png") });
  r = await call("undo");
  check("undo", r.raw === "Undone", r);

  const download = page.waitForEvent("download", { timeout: 110_000 });
  r = await call("export_video", { resolution: "720p" });
  check("export starts", !r.error, r);
  r = await wait();
  check("export ends in the person's downloads", !r.error && /Downloads/.test(r.raw), r);
  if (!r.error) await (await download).saveAs(path.join(out, "export.mp4"));

  // A recording in which somebody talks, with --talk file.mp4. The first time, the models are downloaded
  if (opts.talk) {
    const name = path.basename(opts.talk);
    await page.locator('input[type="file"][multiple]').first().setInputFiles([path.resolve(opts.talk)]);
    for (let i = 0; i < 40 && !(await call("get_project")).raw.includes(path.parse(name).name); i++) await page.waitForTimeout(500);
    const long = async (tool: string, args: Record<string, unknown>) => {
      let answer = await call(tool, args);
      for (let i = 0; i < 14 && !answer.error && !answer.raw.startsWith("{"); i++) answer = await call("wait_for_job", { seconds: 45 });
      return answer;
    };
    r = await long("start_talk_edit", { media: name, replace_all: true });
    check("start_talk_edit writes down the words in the person's tab", !r.error && JSON.parse(r.raw).words > 10, r);
    r = await long("add_moments", { moments: [{ id: "one", kind: "word-behind", at: 2, text: "HELLO" }, { id: "two", kind: "strike", at: 5, items: [{ text: "slow" }, { text: "fast" }] }] });
    check("add_moments with a cutout", !r.error && /2 moment\(s\) added/.test(r.raw) && !/no matte/.test(r.raw), r);
    r = await call("view_timeline", { times: [1, 3, 7] }, "talk");
    check("the talking video can be looked at", !r.error && r.picture > 20_000, r);
    await page.screenshot({ path: path.join(out, "4-talk.png") });
  }

  await page.reload();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    r = await call("get_project");
    if (/apothecary_raw/.test(r.raw)) break;
  }
  check("connects again after a reload", !r.error && /apothecary_raw/.test(r.raw), r);
  await button.click();
  await page.getByRole("button", { name: "New link" }).click();
  await page.waitForFunction((old) => (document.querySelector('[aria-label="Your link"]') as HTMLInputElement)?.value !== old, link);
  await page.waitForTimeout(1500);
  r = await call("get_project");
  check("a new link stops the old one", r.error && /not connected/.test(r.raw), r);
  const again = await connect(await page.getByLabel("Your link").inputValue());
  check("the new link works", !(await again("get_project")).error);
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.waitForTimeout(500);
  check("turned off means off", (await again("get_project")).error);
  check("no errors on the page", crashes.length === 0, crashes);
  await browser.close();
  console.log(failures ? `${failures} failed` : "all passed");
  process.exit(failures ? 1 : 0);
}
void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
