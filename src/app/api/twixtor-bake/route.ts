import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const execFileAsync = promisify(execFile);
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
const MAX_RANGE_SEC = 12;
const BAKE_FPS = 120;
const MIN_CHUNK_FRAMES = 48;
const CHUNK_OVERLAP_SEC = 0.15;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

let baking = false;

/** This route runs FFmpeg on the host, so only same-origin pages on this machine may call it. */
function isLocalRequest(request: Request): boolean {
  const host = request.headers.get("host");
  if (!host) return false;
  try {
    if (!LOCAL_HOSTS.has(new URL(`http://${host}`).hostname)) return false;
    const origin = request.headers.get("origin");
    return !origin || new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Pin the demuxer from magic bytes so an upload can't be parsed as a playlist that opens other files. */
async function detectDemuxer(file: string): Promise<"mov" | "matroska" | null> {
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(12);
    await handle.read(head, 0, 12, 0);
    if (head.toString("latin1", 4, 8) === "ftyp") return "mov";
    if (head.readUInt32BE(0) === 0x1a45dfa3) return "matroska";
    return null;
  } finally {
    await handle.close();
  }
}

/**
 * minterpolate is single-threaded and slow, so split the range into chunks that run on
 * separate cores, each reading a little past its ends so motion is known across the joins.
 */
async function bakeRange(
  dir: string,
  input: string,
  demuxer: string,
  startSec: number,
  durSec: number,
  output: string,
  requestSignal: AbortSignal
) {
  const totalFrames = Math.max(1, Math.round(durSec * BAKE_FPS));
  // Leave a core for the editor
  const workers = Math.max(1, Math.min(4, os.availableParallelism() - 1));
  const chunks = Math.max(1, Math.min(workers, Math.floor(totalFrames / MIN_CHUNK_FRAMES)));
  // One failed chunk stops the others
  const stop = new AbortController();
  const options = {
    cwd: dir,
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30 * 60_000,
    signal: AbortSignal.any([requestSignal, stop.signal]),
  };

  const names = await Promise.all(
    Array.from({ length: chunks }, async (_, i) => {
      const from = Math.round((totalFrames * i) / chunks);
      const frames = Math.round((totalFrames * (i + 1)) / chunks) - from;
      const chunkStart = startSec + from / BAKE_FPS;
      const lead = Math.min(chunkStart, i ? CHUNK_OVERLAP_SEC : 0);
      const length = frames / BAKE_FPS;
      const name = `chunk-${i}.mp4`;
      await execFileAsync(
        "ffmpeg",
        [
          "-v", "error", "-y",
          "-protocol_whitelist", "file",
          "-f", demuxer,
          "-ss", (chunkStart - lead).toFixed(6),
          "-t", (lead + length + (i < chunks - 1 ? CHUNK_OVERLAP_SEC : 0)).toFixed(6),
          "-i", input,
          "-an",
          "-vf",
          // minterpolate drops its last frames, so pad the tail and cut back to the exact length
          `tpad=stop_mode=clone:stop_duration=0.2,minterpolate=fps=${BAKE_FPS}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=fdiff,trim=start=${lead.toFixed(6)},setpts=PTS-STARTPTS,format=yuv420p`,
          "-frames:v", String(frames),
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "14",
          // Short GOP keeps the editor's frame-accurate seeks fast
          "-g", "12",
          "-video_track_timescale", "12000",
          "-movflags", "+faststart",
          name,
        ],
        options
      );
      return name;
    })
  ).catch((err) => {
    stop.abort();
    throw err;
  });

  if (names.length === 1) return rename(path.join(dir, names[0]), output);
  await writeFile(path.join(dir, "chunks.txt"), names.map((n) => `file ${n}\n`).join(""));
  await execFileAsync(
    "ffmpeg",
    ["-v", "error", "-y", "-f", "concat", "-i", "chunks.txt", "-c", "copy", "-movflags", "+faststart", output],
    options
  );
}

/** Motion-compensated (MCI/AOBMC) 120 fps bake of one source range. Returns the MP4 bytes. */
export async function POST(request: Request) {
  if (!isLocalRequest(request)) {
    return NextResponse.json({ error: "Twixtor bake only runs on localhost." }, { status: 403 });
  }
  const url = new URL(request.url);
  const startSec = Number(url.searchParams.get("start"));
  const durSec = Number(url.searchParams.get("dur"));
  if (!Number.isFinite(startSec) || startSec < 0 || !(durSec > 0) || durSec > MAX_RANGE_SEC) {
    return NextResponse.json({ error: `Range must be 0 to ${MAX_RANGE_SEC} seconds.` }, { status: 400 });
  }
  if (!request.body) return NextResponse.json({ error: "Missing video body." }, { status: 400 });
  if (baking) return NextResponse.json({ error: "Another bake is already running." }, { status: 409 });

  baking = true;
  let dir: string | null = null;
  try {
    dir = await mkdtemp(path.join(os.tmpdir(), "menocuts-twixtor-"));
    const input = path.join(dir, "input");
    const output = path.join(dir, "output.mp4");
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, done) {
        received += chunk.length;
        done(received > MAX_UPLOAD_BYTES ? new Error("Video is larger than 1 GB.") : null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(request.body as unknown as NodeReadableStream),
      limit,
      createWriteStream(input)
    );

    const demuxer = await detectDemuxer(input);
    if (!demuxer) {
      return NextResponse.json({ error: "Only MP4, MOV, MKV and WebM clips can be baked." }, { status: 415 });
    }

    await bakeRange(dir, input, demuxer, startSec, durSec, output, request.signal);

    const bytes = await readFile(output);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "video/mp4" } });
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === "ENOENT";
    console.error("twixtor-bake failed", err);
    return NextResponse.json(
      { error: missing ? "FFmpeg is not installed or not on PATH." : "FFmpeg could not bake this clip." },
      { status: 500 }
    );
  } finally {
    baking = false;
    // A cancelled FFmpeg holds its files open for a moment on Windows
    if (dir) {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((err) =>
        console.error("twixtor-bake could not remove its temp folder", err)
      );
    }
  }
}
