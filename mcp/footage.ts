/** Reading video files on disk with ffmpeg: frames for the agent to look at, and hard cuts. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { EditError } from "./timeline";

function run(cmd: string, args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, timeout: 110_000, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout, stderr: stderr.toString() });
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new EditError(`This needs ${cmd}. Install ffmpeg and put it on PATH`));
      reject(new EditError(`${cmd} could not read the file: ${stderr.toString().trim().split("\n").pop()?.slice(0, 200) || err.message}`));
    });
  });
}

/** Paths go to ffmpeg and to the page, so they must be real local files, never URLs or ffmpeg protocols */
export function localFile(file: string): string {
  if (!path.isAbsolute(file)) throw new EditError(`Use a full path, not "${file}"`);
  if (!existsSync(file)) throw new EditError(`There is no file at ${file}`);
  return path.normalize(file);
}

export async function videoLength(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const n = Number(stdout.toString().trim());
  if (!Number.isFinite(n) || n <= 0) throw new EditError(`${path.basename(file)} has no readable length`);
  return n;
}

const rates = new Map<string, number>();
async function frameRate(file: string): Promise<number> {
  const known = rates.get(file);
  if (known) return known;
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate", "-of", "csv=p=0", file]);
  const [a, b = 1] = stdout.toString().trim().split("/").map(Number);
  const rate = a > 0 && b > 0 ? a / b : 30;
  rates.set(file, rate);
  return rate;
}

/** JPEG frames as base64, or null where the file has no picture. JPEG colour is BT.601, video mostly BT.709 */
export async function frames(file: string, times: number[], width = 640): Promise<Array<string | null>> {
  const out: Array<string | null> = Array(times.length).fill(null);
  // Aim just before the frame on screen at that time: past it ffmpeg gives the next frame, and half a frame early it can give the one before
  const fps = await frameRate(file);
  const seek = (t: number) => Math.max(0, (Math.floor(t * fps + 0.05) - 0.1) / fps).toFixed(4);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < times.length; i = next++) {
      const { stdout } = await run("ffmpeg", [
        "-nostdin", "-v", "error", "-ss", seek(times[i]), "-i", file, "-frames:v", "1", "-vf", `scale=${width}:-2:out_color_matrix=bt601:out_range=pc`, "-q:v", "2", "-f", "mjpeg", "-",
      ]);
      if (stdout.length) out[i] = stdout.toString("base64");
    }
  };
  // Three at a time keeps the machine free for the editor
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

export async function findCuts(file: string, from: number, to: number, sensitivity: number): Promise<Array<{ at: number; strength: number }>> {
  const { stdout } = await run("ffmpeg", [
    "-nostdin", "-v", "error", "-ss", String(from), "-t", String(to - from), "-i", file, "-an",
    "-vf", `scale=320:-2,select='gt(scene,${sensitivity})',metadata=print:file=-`, "-f", "null", "-",
  ]);
  const cuts: Array<{ at: number; strength: number }> = [];
  for (const m of stdout.toString().matchAll(/pts_time:([\d.]+)[\s\S]*?scene_score=([\d.]+)/g)) {
    const cut = { at: Math.round((from + Number(m[1])) * 1000) / 1000, strength: Math.round(Number(m[2]) * 100) / 100 };
    const last = cuts[cuts.length - 1];
    // A flash or a blended frame reports the same cut twice, and the first frames have nothing before them
    if (cut.at - from < 0.05) continue;
    if (!last || cut.at - last.at > 0.1) cuts.push(cut);
    else if (cut.strength > last.strength) cuts[cuts.length - 1] = cut;
  }
  return cuts;
}
