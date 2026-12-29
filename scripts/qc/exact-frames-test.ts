/**
 * Every exported frame must hold exactly the frame of the footage that belongs there, also on a busy computer:
 * no black first frame, no picture kept from the frame before. Needs the editor and ffmpeg.
 *   npx tsx scripts/qc/exact-frames-test.ts --out dir [--url http://localhost:3120] [--load 3]
 * --load keeps that many processor cores busy during the export.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { parseArgs } from "./args";
const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/exact-frames");
mkdirSync(out, { recursive: true });
const ffmpeg = (args: string[], input?: Buffer) => execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args].filter((a) => !input || a !== "-nostdin"), { input, maxBuffer: 1 << 30 });

const W = 320, H = 180, BITS = 10, SHOT = 20, FPS = 60;
/** A frame that shows its number in the upper half: ten bars, white for 1, with the opposite below them */
function numbered(value: number): Buffer {
  const frame = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) frame[y * W + x] = y >= H / 2 ? 128 : ((value >> Math.floor((x * BITS) / W)) & 1) === (y < H / 4 ? 1 : 0) ? 225 : 30;
  return frame;
}
function read(frame: Buffer, half: 0 | 1): number | null {
  let value = 0;
  for (let bit = 0; bit < BITS; bit++) {
    const x = Math.floor(((bit + 0.5) * W) / BITS), top = frame[Math.floor(H * (0.125 + half / 2)) * W + x], low = frame[Math.floor(H * (0.375 + half / 2)) * W + x];
    if (Math.abs(top - low) < 60) return null;
    if (top > low) value |= 1 << bit;
  }
  return value;
}
/** A new, heavy file at every cut on two tracks, each used from its first frame, in three frame rates */
const SHOTS = 16;
const files = Array.from({ length: SHOTS * 2 }, (_, i) => ({ name: `count${i}`, fps: i % 8 === 2 ? 24 : i % 8 === 5 ? 30 : 60, first: 1 + i * 30, half: (i % 2) as 0 | 1, from: Math.floor(i / 2) * SHOT }));

async function main() {
  for (const f of files) ffmpeg(["-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-r", String(f.fps), "-i", "-", "-vf", "scale=1920:1080:flags=neighbor,noise=alls=22:allf=t", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-g", "12", "-pix_fmt", "yuv420p", path.join(out, `${f.name}.mp4`)], Buffer.concat(Array.from({ length: Math.ceil(f.fps / 2) }, (_, n) => numbered(f.first + n))));
  const client = new Client({ name: "exact-frames-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["node_modules/tsx/dist/cli.mjs", "mcp/server.ts"], env: { ...process.env, MENOCUTS_HEADLESS: "1", MENOCUTS_URL: opts.url ?? "http://localhost:3120" } as Record<string, string>, stderr: "ignore" }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 })) as { content: Array<{ type: string; text?: string }>; isError?: boolean };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    if (r.isError) throw new Error(`${name}: ${text}`);
    return text;
  };
  for (let i = 0; i < files.length; i += 16) await call("import_media", { paths: files.slice(i, i + 16).map((f) => path.join(out, `${f.name}.mp4`)) });
  await call("set_project", { aspect: "16:9", fps: String(FPS) });
  await call("set_clips", { replace_all: true, clips: files.map((f) => ({ id: f.name, media: f.name, track: f.half ? "V2" : "V1", start: f.from / FPS, duration: SHOT / FPS, source_start: 0, source_duration: SHOT / FPS, fit: "cover", ...(f.half ? { y: 0.5 } : {}) })) });
  const busy = Array.from({ length: Number(opts.load ?? 0) }, () => spawn(process.execPath, ["-e", "for(;;)Math.sqrt(Math.random())"], { stdio: "ignore" }));
  const video = path.join(out, "export.mp4"), from = Date.now();
  try {
    await call("export_video", { path: video, resolution: "720p", fps: String(FPS), overwrite: true });
    while (/still running/.test(await call("wait_for_job", { seconds: 50 })));
  } finally {
    for (const b of busy) b.kill();
    await client.close();
  }
  const raw = ffmpeg(["-i", video, "-vf", `scale=${W}:${H}:flags=area,format=gray`, "-f", "rawvideo", "-"]);
  const total = files.length * SHOT, wrong: string[] = [];
  for (const f of files) for (let k = 0; k < SHOT; k++) {
    const n = f.from + k, want = f.first + Math.floor((k * f.fps) / FPS + 0.01), got = raw.length >= (n + 1) * W * H ? read(raw.subarray(n * W * H, (n + 1) * W * H), f.half) : null;
    if (got !== want) wrong.push(`${f.name} (${f.fps} fps) frame ${k}: ${got === null ? "no picture" : got - want > 0 ? `+${got - want}` : got - want}`);
  }
  console.log(`${wrong.length ? "FAIL" : "ok  "} ${total - wrong.length} of ${total} pictures right, export took ${((Date.now() - from) / 1000).toFixed(0)} s, ${busy.length} cores kept busy`);
  if (wrong.length) console.log(wrong.slice(0, 40).join("\n"));
  console.log(wrong.length ? "EXACT FRAMES TEST FAILED" : "EXACT FRAMES TEST PASSED");
  process.exit(wrong.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
