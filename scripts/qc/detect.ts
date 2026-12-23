/** Frame-level fault detectors over an exported video. Needs ffmpeg/ffprobe on PATH. */
import { execFileSync } from "node:child_process";

export type Range = [startSec: number, endSec: number];

export interface Finding {
  kind: "black-border" | "frozen" | "black-frame";
  startSec: number;
  endSec: number;
  detail: string;
}

export interface DetectOptions {
  /** Where black is intended (beat dips, fades) */
  expectBlack?: Range[];
  /** Where a held frame is intended */
  expectStill?: Range[];
}

const W = 320;
const H = 180;
const BLACK = 10;

export function probe(file: string): { fps: number; durationSec: number; width: number; height: number; frames: number } {
  const json = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=width,height,r_frame_rate,nb_read_frames:format=duration", "-of", "json", file], { encoding: "utf8" })
  );
  const s = json.streams[0];
  const [n, d] = s.r_frame_rate.split("/").map(Number);
  return { fps: n / d, durationSec: Number(json.format.duration), width: s.width, height: s.height, frames: Number(s.nb_read_frames) };
}

function grayFrames(file: string): Buffer[] {
  const raw = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-vf", `scale=${W}:${H}:flags=area,format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024 * 1024 });
  const size = W * H;
  return Array.from({ length: Math.floor(raw.length / size) }, (_, i) => raw.subarray(i * size, (i + 1) * size));
}

const litFraction = (f: Buffer) => {
  let lit = 0;
  for (let i = 0; i < f.length; i++) if (f[i] > 60) lit++;
  return lit / f.length;
};

const mean = (f: Buffer) => {
  let sum = 0;
  for (let i = 0; i < f.length; i++) sum += f[i];
  return sum / f.length;
};

/** Brightest value of an edge-parallel line `k` pixels in, and how much of it is visibly lit */
function line(f: Buffer, side: "top" | "bottom" | "left" | "right", k: number): { max: number; lit: number } {
  const horizontal = side === "top" || side === "bottom";
  const n = horizontal ? W : H;
  let max = 0;
  let lit = 0;
  for (let i = 0; i < n; i++) {
    const v = horizontal
      ? f[(side === "top" ? k : H - 1 - k) * W + i]
      : f[i * W + (side === "left" ? k : W - 1 - k)];
    if (v > max) max = v;
    if (v > 24) lit++;
  }
  return { max, lit: lit / n };
}

/**
 * Width of a black band against one edge. It must end in a hard edge, so vignettes and dark
 * backgrounds that fade in gradually do not count.
 */
function band(f: Buffer, side: "top" | "bottom" | "left" | "right"): number {
  const limit = (side === "top" || side === "bottom" ? H : W) / 3;
  let k = 0;
  while (k < limit && line(f, side, k).max <= BLACK) k++;
  // A single line at this resolution is within resampling blur
  if (k < 2 || k >= limit) return 0;
  // One resampled line of blur is allowed at the boundary
  // Content must be lit across most of the edge, or it is just a dark part of the picture
  return line(f, side, k).lit > 0.7 || line(f, side, k + 1).lit > 0.7 ? k : 0;
}

/** All-black lines against an edge, hard-edged or not */
function blackLines(f: Buffer, side: "top" | "bottom"): number {
  let k = 0;
  while (k < H / 3 && line(f, side, k).max <= BLACK) k++;
  return k;
}

function borderSides(f: Buffer): string[] {
  const t = band(f, "top");
  const b = band(f, "bottom");
  const l = band(f, "left");
  const r = band(f, "right");
  // Top and bottom bars together are a letterbox, which is a look rather than a fault. Only one
  // of them may show a hard edge when the picture behind the other is dark.
  const bar = Math.max(t, b);
  const letterbox = bar >= 2 && Math.min(blackLines(f, "top"), blackLines(f, "bottom")) >= bar - 1;
  return [
    !letterbox && t ? `top ${t}px` : "",
    !letterbox && b ? `bottom ${b}px` : "",
    l ? `left ${l}px` : "",
    r ? `right ${r}px` : "",
  ].filter(Boolean);
}

const isSame = (a: Buffer, b: Buffer) => {
  let changed = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 3 && ++changed > a.length * 0.001) return false;
  return true;
};

const inside = (ranges: Range[] | undefined, t: number, pad: number) =>
  Boolean(ranges?.some(([a, b]) => t >= a - pad && t <= b + pad));

export function detect(file: string, opts: DetectOptions = {}): Finding[] {
  const { fps } = probe(file);
  const frames = grayFrames(file);
  const findings: Finding[] = [];
  // Empty as well as dim: a title or emblem on a black plate is not a black frame
  const dark = frames.map((f) => mean(f) < 6 && litFraction(f) < 0.001);

  /** Merge consecutive flagged frames into one finding */
  const runs = (kind: Finding["kind"], flag: (i: number) => string | null, minFrames: number) => {
    let start = -1;
    let detail = "";
    for (let i = 0; i <= frames.length; i++) {
      const hit = i < frames.length ? flag(i) : null;
      if (hit !== null) {
        if (start < 0) [start, detail] = [i, hit];
      } else if (start >= 0) {
        if (i - start >= minFrames) {
          findings.push({ kind, startSec: +(start / fps).toFixed(3), endSec: +((i - 1) / fps).toFixed(3), detail: `${i - start} frame(s) ${detail}`.trim() });
        }
        start = -1;
      }
    }
  };

  const pad = 1.5 / fps;
  runs("black-frame", (i) => (dark[i] && !inside(opts.expectBlack, i / fps, pad) ? "" : null), 1);
  runs("black-border", (i) => {
    if (dark[i] || inside(opts.expectBlack, i / fps, pad)) return null;
    const sides = borderSides(frames[i]);
    return sides.length ? `(${sides.join(", ")} at ${W}x${H})` : null;
  }, 1);
  // 3 repeats in a row is a visible stall at 30 fps
  runs("frozen", (i) => (i > 0 && !dark[i] && !inside(opts.expectStill, i / fps, pad) && isSame(frames[i - 1], frames[i]) ? "repeated" : null), 3);
  return findings;
}
