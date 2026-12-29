/**
 * Footage wider than the frame, moved with x: motion blur, mirrored edges and hits must show the same part of it
 * as the plain camera does, and mirror only past its end. Needs the editor and ffmpeg.
 *   npx tsx scripts/qc/wide-footage-test.ts --out dir [--url http://localhost:3120]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { parseArgs } from "./args";
const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/wide-footage");
mkdirSync(out, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${detail})`);
};
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 1 << 28 });

type Place = Record<string, unknown>;
const pairs: Array<[string, Place, Place]> = [
  ["blur, to the right", { x: 0.5 }, { motion_blur: 0.02 }],
  ["blur, zoomed and to the left", { x: -0.6, y: 0.05, scale: 1.4 }, { motion_blur: 0.02 }],
  ["blur, turned", { x: 0.4, scale: 1.5, rotation: 8 }, { motion_blur: 0.02 }],
  ["mirrored edges, inside the footage", { x: 0.55, scale: 1.1 }, { mirror_edges: true }],
  ["flipped", { x: 0.45, scale: 1.2, flip_h: true }, { motion_blur: 0.02 }],
  ["cropped", { x: 0.3, scale: 1.1, crop: { left: 0.2 } }, { motion_blur: 0.02 }],
  ["camera move", { keyframes: [{ at: 0, scale: 1.2, x: -0.5 }, { at: 1, scale: 1.2, x: 0.5 }], keyframe_flow: "spline" }, { motion_blur: 0.01 }],
];

async function main() {
  const picture = path.join(out, "wide.png");
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=1920x804:r=1:d=1", "-f", "lavfi", "-i", "gradients=s=1920x804:n=8:seed=7:type=spiral:d=1:r=1", "-filter_complex", "[0]drawgrid=w=97:h=61:t=14:c=white@0.6[a];[a][1]blend=all_mode=difference,gblur=2", "-frames:v", "1", picture);
  const client = new Client({ name: "wide-footage-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["node_modules/tsx/dist/cli.mjs", "mcp/server.ts"], env: { ...process.env, MENOCUTS_HEADLESS: "1", MENOCUTS_URL: opts.url ?? "http://localhost:3120" } as Record<string, string>, stderr: "inherit" }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })) as { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean };
    if (r.isError) throw new Error(`${name}: ${r.content[0]?.text}`);
    return r.content;
  };
  const frame = async (at: number, name: string) => {
    const image = (await call("view_timeline", { times: [at] })).find((c) => c.type === "image");
    const file = path.join(out, `${name}.jpg`);
    writeFileSync(file, Buffer.from(image!.data!, "base64"));
    // Without the label line on top of the sheet
    return ffmpeg("-i", file, "-vf", "crop=iw:ih*0.9:0:ih*0.1,scale=90:144:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-");
  };
  const apart = (a: Buffer, b: Buffer) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

  await call("import_media", { paths: [picture] });
  await call("set_project", { aspect: "9:16", fps: "30" });
  const shot = (id: string, start: number, more: Place) => ({ id, media: "wide", start, duration: 1, fit: "cover", ...more });
  await call("set_clips", { replace_all: true, clips: [...pairs.flatMap(([, place, extra], i) => [shot(`plain${i}`, i * 2, place), shot(`moved${i}`, i * 2 + 1, { ...place, ...extra })]), shot("end", pairs.length * 2, { x: 1.9, mirror_edges: true }), shot("hit", pairs.length * 2 + 1, { x: 0.5 })] });
  for (const [i, [name]] of pairs.entries()) {
    const off = apart(await frame(i * 2 + 0.2, `${i}-plain`), await frame(i * 2 + 1.2, `${i}-moved`));
    check(name, off < 4, off.toFixed(2));
  }
  // The test can tell pictures apart, and past the end of the footage there is a mirror and no black
  const [first, second] = [await frame(0.2, "x"), await frame(2.2, "y")];
  check("different places look different", apart(first, second) > 15, apart(first, second).toFixed(2));
  const end = await frame(pairs.length * 2 + 0.5, "end");
  // x 1.9 is 0.28 of the frame past the end: that strip is the mirror image of what follows it
  const spare = (1920 / 804 / (9 / 16) - 1) / 2;
  const edge = Math.round((1.9 - spare) * 90);
  let strange = 0;
  for (let y = 4; y < 140; y++) for (let d = 3; d < edge - 2; d++) for (let c = 0; c < 3; c++) strange += Math.abs(end[(y * 90 + edge - 1 - d) * 3 + c] - end[(y * 90 + edge + d) * 3 + c]);
  strange /= 136 * (edge - 5) * 3;
  check("mirror past the end", edge > 20 && strange < 10, `${edge} px, ${strange.toFixed(2)}`);
  // A shake that has died away leaves the picture where it was
  await call("add_hits", { hits: [{ at: pairs.length * 2 + 1.05, kind: "shake", strength: 0.8 }] });
  const after = apart(first, await frame(pairs.length * 2 + 1.95, "hit"));
  check("after a hit", after < 4, after.toFixed(2));
  await client.close();
  console.log(failures ? `${failures} FAILED` : "WIDE FOOTAGE TEST PASSED");
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
