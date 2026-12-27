/**
 * Makes a talking video through the MCP server, like an agent would, with a real recording.
 *   npx tsx scripts/qc/talk-mcp-test.ts --out dir --video talk.mp4 [--said talk.srt] [--url http://localhost:3120]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/talk");
const root = path.resolve(__dirname, "../..");
if (!opts.video) throw new Error("--video, a recording in which somebody talks");
mkdirSync(out, { recursive: true });

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${(JSON.stringify(detail) ?? "").slice(0, 700)}`}`);
}
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
/** Share of words that are wrong, missing or too many */
function wrongShare(right: string[], heard: string[]): number {
  let row = Array.from({ length: heard.length + 1 }, (_, i) => i);
  right.forEach((word, i) => {
    const next = [i + 1];
    heard.forEach((h, j) => next.push(Math.min(row[j] + (h === word ? 0 : 1), row[j + 1] + 1, next[j] + 1)));
    row = next;
  });
  return row[heard.length] / right.length;
}

async function main() {
  const client = new Client({ name: "qc", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, "node_modules/tsx/dist/cli.mjs"), path.join(root, "mcp/server.ts")],
    cwd: os.tmpdir(),
    env: { ...(process.env as Record<string, string>), MENOCUTS_HEADLESS: "1", MENOCUTS_URL: opts.url ?? "http://localhost:3120" },
    stderr: "inherit",
  }));
  const once = async (name: string, args: Record<string, unknown> = {}, image?: string) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 100_000 })) as { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }> };
    const pic = r.content.find((c) => c.type === "image");
    if (pic && image) writeFileSync(path.join(out, `${image}.jpg`), Buffer.from(pic.data!, "base64"));
    const raw = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    return { error: r.isError === true, raw };
  };
  /** Waits for long work and says how long it took */
  const call = async (name: string, args: Record<string, unknown> = {}, image?: string) => {
    const began = Date.now();
    let r = await once(name, args, image);
    let last = "";
    while (!r.error && !r.raw.startsWith("{") && /still running|wait_for_job/.test(r.raw) && Date.now() - began < 15 * 60_000) {
      if (r.raw !== last) console.log(`     ${Math.round((Date.now() - began) / 1000)} s: ${(last = r.raw).slice(0, 160)}`);
      r = await once("wait_for_job", { seconds: 45 });
    }
    let data: any = null;
    try {
      data = JSON.parse(r.raw);
    } catch {}
    console.log(`     ${name} took ${((Date.now() - began) / 1000).toFixed(1)} s`);
    return { ...r, data };
  };

  const recipe = await call("list_options", { kind: "talk-recipe" });
  check("the recipe tells an agent how to go about it", !recipe.error && /add_moments/.test(recipe.raw), recipe.raw);
  const imported = await call("import_media", { paths: [path.resolve(opts.video!)] });
  check("the recording is imported", !imported.error, imported.raw);

  const begun = await call("start_talk_edit", { replace_all: true });
  check("one call makes a cut and captioned video", !begun.error && begun.data?.words > 20, begun.raw);
  if (begun.error || !begun.data) throw new Error("nothing to go on with");
  writeFileSync(path.join(out, "begun.json"), JSON.stringify(begun.data, null, 1));
  check("the face is found and framed", /framed/.test(begun.data.face), begun.data.face);
  const said = (begun.data.said as string[]).join(" ").replace(/\[[\d.]+\] /g, "");
  if (opts.said) {
    const right = plain(readFileSync(opts.said, "utf8").replace(/^\d+\s*$|^.*-->.*$/gm, " "));
    const wrong = wrongShare(right, plain(said));
    check(`at most one word in six is wrong (${(wrong * 100).toFixed(1)} %)`, wrong < 0.167, said.slice(0, 300));
  }
  const words = plain(said);
  await call("view_timeline", { count: 9 }, "1-begun");

  const again = await call("get_words", { from: 0, to: 8 });
  check("a second look at the words needs no second listening", !again.error && again.data?.said.length > 0, again.raw);

  // Phrases of this recording, spread over it
  const phrase = (share: number, count = 2) => words.slice(Math.floor(words.length * share), Math.floor(words.length * share) + count).join(" ");
  const long = begun.data.duration ?? 0;
  const added = await call("add_moments", {
    moments: [
      { id: "hook", kind: "title", at: 0.1, text: "This is *the hook*" },
      { id: "behind", kind: "word-behind", at: 4, text: "LISTEN" },
      { id: "punch", kind: "punch-in", at: 7.5 },
      { id: "list", kind: "checklist", at: 10, text: "How it works", items: [{ text: "Say it" }, { text: "Show it" }, { text: "Cut it" }] },
      { id: "said", kind: "tape", on: phrase(0.5), text: "right here" },
    ],
  });
  check("five moments are added in one call, with the cutout", !added.error && added.data?.places?.length === 4, added.raw);
  writeFileSync(path.join(out, "moments.json"), added.raw);
  const seconds = [1.2, 4.9, 8.2, 13, ...(added.data?.places ?? []).filter((p: any) => p.id === "said").map((p: any) => p.from + 1)];
  const seen = await call("view_timeline", { times: seconds }, "2-moments");
  check("they can be looked at", !seen.error, seen.raw);

  const lost = await call("add_moments", { moments: [{ kind: "tape", on: "zebra parliament", text: "x" }] });
  check("words nobody says are refused with advice", lost.error && /is not said/.test(lost.raw), lost.raw);
  const keyed = await call("talk_captions", { style: "talk-bold", keywords: [phrase(0.2, 1)] });
  check("captions change their style in one call", !keyed.error, keyed.raw);
  const cut = await call("cut_talk", { remove: [{ from: 0, to: 1 }] });
  check("a second is cut out", !cut.error && /cut out/.test(cut.raw), cut.raw);
  const off = await call("add_moments", { remove: ["list"] });
  check("a moment comes off again", !off.error && /taken off/.test(off.raw), off.raw);

  if (!opts.quick) {
    const file = path.join(out, "talk.mp4");
    const exported = await call("export_video", { path: file });
    check("the video is exported", !exported.error && existsSync(file), exported.raw);
  }
  console.log(`     length on the timeline: ${long}`);
  await client.close();
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  process.exit(failures ? 1 : 0);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
