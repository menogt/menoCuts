/**
 * Does every clip move in the live preview? The footage carries its own frame numbers and has only one key frame,
 * like many downloaded and AI-made clips, so a seek is slow. Run it alone: it measures time.
 *   npx tsx scripts/qc/preview-play-test.ts --out dir [--url http://localhost:3120] [--only "plain,iphone"] [--trace]
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, devices } from "playwright-core";
import { parseArgs } from "./args";
const opts = parseArgs();
const url = opts.url ?? "http://localhost:3120";
const out = path.resolve(opts.out ?? "qc-out/preview-play");
mkdirSync(out, { recursive: true });
const files = [1, 2, 3].map((n) => path.join(out, `numbers-${n}.mp4`));
let failures = 0;
type Clip = { from: number; len: number; speed?: number; volume?: number; curve?: string; track?: 0 | 1; x?: number; y?: number; scale?: number };
type Scene = { name: string; clips: Clip[]; ios?: boolean; cpu?: number; phone?: boolean };
const cuts = (more: Partial<Clip> = {}): Clip[] => [12, 3, 17, 8, 14, 1].map((from) => ({ from, len: 1.2, ...more }));
const scenes: Scene[] = [
  { name: "plain", clips: cuts() },
  { name: "sound on", clips: cuts({ volume: 1 }) },
  { name: "iphone rules, silent", clips: cuts(), ios: true },
  { name: "iphone rules, sound on", clips: cuts({ volume: 1 }), ios: true },
  { name: "phone, three files, sound on", clips: cuts({ volume: 1 }), ios: true, phone: true },
  { name: "slow 0.5", clips: cuts({ speed: 0.5 }) },
  { name: "slow 0.2", clips: cuts({ speed: 0.2 }) },
  { name: "fast 3", clips: cuts({ speed: 3 }) },
  { name: "slow computer x6", clips: cuts(), cpu: 6 },
  { name: "slow computer x6, sound on", clips: cuts({ volume: 1 }), cpu: 6 },
  { name: "short cuts 0.4s", clips: [12, 3, 17, 8, 14, 1, 10, 5, 18, 2, 13, 7].map((from) => ({ from, len: 0.4 })) },
  { name: "long edit", clips: Array.from({ length: 5 }, () => cuts()).flat() },
  { name: "two layers", clips: [...cuts(), ...[5, 15, 9].map((from) => ({ from, len: 2.4, track: 1 as const, scale: 0.2, x: 0.35, y: 0.35 }))] },
];
async function main() {
  // Ten squares, white where the frame number has that bit
  const bits = [...Array(10).keys()].map((b) => `drawbox=x=${140 + b * 100}:y=260:w=100:h=200:color=white:t=fill:enable='eq(mod(floor(n/${2 ** b}),2),1)'`);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=20", "-f", "lavfi", "-i", "sine=440:r=48000:d=20",
    "-vf", ["drawbox=x=140:y=260:w=1000:h=200:color=black:t=fill", ...bits].join(","), "-c:v", "libx264", "-preset", "veryfast", "-g", "600", "-keyint_min", "600", "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", files[0]]);
  for (const copy of files.slice(1)) copyFileSync(files[0], copy);
  const { only } = opts;
  for (const scene of scenes.filter((s) => !only || only.split(",").some((o) => s.name.includes(o)))) {
    // A new one each time: Chrome's test mode crashes after a few of these in a row
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext(scene.phone ? devices["iPhone 13"] : { viewport: { width: 1440, height: 900 } });
    await context.addInitScript("globalThis.__name = (f) => f");
    if (opts.trace) await context.addInitScript(() => {
      const w = window as any; w.__v = []; w.__log = [];
      const make = document.createElement.bind(document);
      document.createElement = ((tag: string, o?: any) => {
        const el = make(tag, o) as any;
        if (tag === "video") {
          const n = w.__v.push(el) - 1;
          for (const type of ["seeking", "seeked", "play", "playing", "pause", "waiting", "stalled", "error", "loadeddata"]) el.addEventListener(type, () => w.__log.push(`${Math.round(performance.now() - (w.__t0 ?? 0))} v${n} ${type} ${el.currentTime.toFixed(2)} r${el.playbackRate.toFixed(2)} rs${el.readyState}`));
        }
        return el;
      }) as any;
    });
    if (scene.ios) await context.addInitScript(() => {
      // As on an iPhone: sound only from a play() inside a tap, and a video that is unmuted without one stops
      const P = HTMLMediaElement.prototype;
      const play = P.play;
      P.play = function () { return this.muted ? play.call(this) : Promise.reject(new DOMException("no gesture", "NotAllowedError")); };
      const d = Object.getOwnPropertyDescriptor(P, "muted")!;
      Object.defineProperty(P, "muted", { ...d, set(v: boolean) { d.set!.call(this, v); if (!v && !this.paused) this.pause(); } });
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => console.log("  page error:", e.message));
    await page.goto(url);
    await page.waitForFunction(() => "__menoCutsStore" in window);
    await page.waitForTimeout(800);
    const home = page.locator('div[aria-label="Home"]');
    await home.locator("input[type=file][multiple]").first().setInputFiles(scene.phone ? files : files[0]);
    await page.waitForFunction((n) => {
      const { draft } = (window as any).__menoCutsStore.getState();
      return draft.materials.videos.filter((m: any) => m.name.startsWith("numbers")).length === n && draft.videoSegments.length > 0;
    }, scene.phone ? 3 : 1);
    await home.waitFor({ state: "hidden" });
    await page.evaluate((clips) => {
      const store = (window as any).__menoCutsStore;
      const { draft } = store.getState();
      const base = draft.videoSegments[0];
      const files = draft.materials.videos.filter((m: any) => m.name.startsWith("numbers"));
      const at = [0, 0];
      const videoSegments = clips.map((c: any, i: number) => {
        const t = c.track ?? 0, startUs = at[t];
        at[t] += c.len * 1e6;
        const speed = c.speed ?? 1;
        return { ...base, id: `t${i}`, materialId: files[i % files.length].id, trackIndex: t, speed, volume: c.volume ?? 0, muted: !c.volume, scale: c.scale ?? 1, xOffset: c.x ?? 0, yOffset: c.y ?? 0,
          sourceRange: { startUs: c.from * 1e6, durationUs: c.len * speed * 1e6 }, targetRange: { startUs, durationUs: c.len * 1e6 } };
      });
      store.setState({ draft: { ...draft, aspectRatio: "16:9", videoSegments, durationUs: at[0] } });
      store.getState().setCurrentTimeUs(0);
    }, scene.clips);
    await page.waitForTimeout(1500);
    const cdp = await context.newCDPSession(page);
    if (scene.cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: scene.cpu });
    const main = scene.clips.filter((c) => !c.track);
    const total = main.reduce((s, c) => s + c.len, 0);
    const watching = page.evaluate((sec) => new Promise((ok) => {
      const gl = [...document.querySelectorAll<HTMLCanvasElement>('section[aria-label="Player"] canvas')].sort((a, b) => b.width - a.width)[0];
      const c = document.createElement("canvas"); c.width = 1280; c.height = 720;
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      const out: Array<[number, number]> = [];
      let t0 = 0, t = 0;
      const store = (window as any).__menoCutsStore;
      const step = (now: number) => {
        if (!store.getState().isPlaying) return void requestAnimationFrame(step);
        if (!t0) (window as any).__t0 = now;
        // Counts as the player does, which never jumps more than 80 ms
        t += t0 ? Math.min(80, now - t0) : 0;
        t0 = now;
        ctx.drawImage(gl, 0, 0, 1280, 720);
        const row = ctx.getImageData(0, 360, 1280, 1).data;
        let n = 0;
        for (let b = 0; b < 10; b++) if (row[(190 + b * 100) * 4 + 1] > 125) n |= 1 << b;
        out.push([t, n]);
        if (t < sec * 1000 - 150) requestAnimationFrame(step); else ok(out);
      };
      requestAnimationFrame(step);
    }), total) as Promise<Array<[number, number]>>;
    await page.locator('section[aria-label="Player"]').getByRole("button", { name: /^Play/ }).first().click();
    const log = await watching;
    if (opts.trace) console.log((await page.evaluate(() => (window as any).__log.slice(-160))).join("\n"));
    if (opts.verbose) console.log(log.map(([t, n]) => `${Math.round(t)}:${n}`).join(" "));
    let from = 0, bad = 0;
    const per = main.map((c) => {
      const part = log.filter(([t]) => t >= from * 1000 && t < (from + c.len) * 1000);
      from += c.len;
      const lo = c.from * 30 - 2, hi = (c.from + c.len * (c.speed ?? 1)) * 30 + 2;
      const own = part.filter(([, n]) => n >= lo && n <= hi);
      let still = 0, since = part[0]?.[0] ?? 0, last = -1;
      for (const [t, n] of part) { if (n !== last) { last = n; since = t; } still = Math.max(still, t - since); }
      const pictures = new Set(own.map(([, n]) => n)).size;
      // Slow test machines drop pictures, but a clip that stands still shows one or two
      if (pictures < Math.min(30 * c.len * (c.speed ?? 1), 30 * c.len) * 0.2 || still > c.len * 600) bad++;
      return `${pictures}/${Math.min(30 * c.len * (c.speed ?? 1), part.length) | 0} still ${Math.round(still)}ms${own.length < part.length * 0.8 ? ` WRONG ${part.length - own.length}` : ""}`;
    });
    if (bad) failures++;
    console.log(`${bad ? "FAIL" : "ok  "} ${scene.name}: ${(log.length / (log.at(-1)![0] / 1000)).toFixed(0)} fps\n   ${per.join(" | ")}`);
    await browser.close();
  }
  console.log(failures ? `${failures} failed` : "all ok");
  process.exitCode = failures ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(1); });
