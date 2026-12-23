/**
 * Contact sheet, forensic strip and fault detection for an exported video.
 *   npx tsx scripts/qc/sheet.ts --video out.mp4 --out dir [--report render-report.json]
 *     [--times 1.5,3.2] [--dips 2.0-2.13] [--still 4-4.5] [--black 0-0.2]
 * With --report, strip times and expected dips come from the timeline that was rendered.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "./args";
import { detect, probe, type Range } from "./detect";
import type { RenderReport } from "./render";

const ranges = (text?: string): Range[] => (text ? text.split(",").map((r) => r.split("-").map(Number) as Range) : []);

function tile(video: string, times: number[], cols: number, outFile: string, tmp: string, duration: number) {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const font = process.platform === "win32" ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : "";
  times.forEach((t, i) => {
    const at = Math.max(0, Math.min(duration - 0.05, t));
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-ss", at.toFixed(3), "-i", video, "-frames:v", "1", "-vf", `scale=480:-2,drawtext=${font}text='${at.toFixed(2)}s':x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6`, path.join(tmp, `f${i}.png`)]);
  });
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-i", path.join(tmp, "f%d.png"), "-vf", `tile=${cols}x${Math.ceil(times.length / cols)}:padding=4:color=red`, "-frames:v", "1", outFile]);
  rmSync(tmp, { recursive: true, force: true });
}

/** Spread picks across the list so every kind of moment gets a look */
const pick = (list: number[], n: number) =>
  list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]);

export function runSheet(opts: Record<string, string>) {
  const video = opts.video;
  if (!video) throw new Error("--video is required");
  const out = opts.out ?? path.dirname(video);
  mkdirSync(out, { recursive: true });
  const info = probe(video);
  const report = opts.report ? (JSON.parse(readFileSync(opts.report, "utf8")) as RenderReport) : null;

  const even = Array.from({ length: 16 }, (_, i) => ((i + 0.5) * info.durationSec) / 16);
  const fromReport = report
    ? [
        ...report.clips.filter((c) => c.transition !== "none" && c.startSec > 0).map((c) => c.startSec),
        ...report.clips.filter((c) => c.mask !== "none").map((c) => c.startSec + c.durationSec / 2),
        ...report.stickers.filter((s) => ["optical-flare", "behind-text", "cinema-bars"].includes(s.kind)).map((s) => s.startSec + 0.12),
      ].sort((a, b) => a - b)
    : [];
  const wanted = opts.times ? opts.times.split(",").map(Number) : fromReport.length ? fromReport : even;
  const strip = pick(wanted, 8);

  tile(video, even, 4, path.join(out, "contact-16.png"), path.join(out, ".tmp-contact"), info.durationSec);
  tile(video, strip, 4, path.join(out, "strip-8.png"), path.join(out, ".tmp-strip"), info.durationSec);

  const dips: Range[] = [...ranges(opts.dips), ...(report?.dips.map((d) => [d.startSec, d.startSec + d.durationSec] as Range) ?? [])];
  // Blackout-style transitions are black on purpose around their cut
  const blackouts: Range[] = report?.clips
    .filter((c) => ["beat-blackout", "dip-black"].includes(c.transition))
    .map((c) => [c.startSec - c.transitionSec, c.startSec + c.transitionSec] as Range) ?? [];
  // Only the very first and last moments of a fade are meant to be black
  const fades: Range[] = (report?.clips ?? []).flatMap((c) => {
    const out: Range[] = [];
    if (c.fadeInSec) out.push([c.startSec, c.startSec + c.fadeInSec / 3]);
    if (c.fadeOutSec) out.push([c.startSec + c.durationSec - c.fadeOutSec / 3, c.startSec + c.durationSec]);
    return out;
  });
  const findings = detect(video, { expectBlack: [...dips, ...blackouts, ...fades, ...ranges(opts.black)], expectStill: ranges(opts.still) });

  const result = { video, info, stripTimes: strip, findings };
  writeFileSync(path.join(out, "sheet-report.json"), JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1]?.endsWith("sheet.ts")) {
  const { info, findings, stripTimes } = runSheet(parseArgs());
  console.log(`${info.width}x${info.height} @ ${info.fps} fps, ${info.durationSec.toFixed(2)}s, ${info.frames} frames`);
  console.log(`strip at ${stripTimes.map((t) => t.toFixed(2)).join(", ")}`);
  for (const f of findings) console.log(`FAIL ${f.kind} ${f.startSec}s-${f.endSec}s ${f.detail}`);
  console.log(findings.length ? `${findings.length} finding(s)` : "no faults detected");
  process.exitCode = findings.length ? 1 : 0;
}
