import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { onlyOnThisComputer } from "../thisComputer";

const execFileAsync = promisify(execFile);

function safeSlug(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
  return cleaned || fallback;
}

export async function POST(request: Request) {
  const refused = onlyOnThisComputer(request);
  if (refused) return refused;
  try {
    const url = new URL(request.url);
    const action = url.searchParams.get("action") || "";
    const exportsDir = path.join(process.cwd(), "exports");
    await mkdir(exportsDir, { recursive: true });

    if (action === "init") {
      const jobId = `job-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
      const jobDir = path.join(exportsDir, `.${jobId}`);
      await mkdir(jobDir, { recursive: true });
      return NextResponse.json({ ok: true, jobId });
    }

    const jobId = safeSlug(url.searchParams.get("jobId") || "", "");
    if (!jobId || !jobId.startsWith("job-")) {
      return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
    }
    const jobDir = path.join(exportsDir, `.${jobId}`);

    if (action === "batch") {
      const body = (await request.json()) as {
        frames?: Array<{ idx: number; b64: string }>;
      };
      const frames = body.frames ?? [];
      await Promise.all(
        frames.map(async (f) => {
          const num = String(f.idx).padStart(6, "0");
          const buf = Buffer.from(f.b64, "base64");
          await writeFile(path.join(jobDir, `frame_${num}.jpg`), buf);
        })
      );
      return NextResponse.json({ ok: true, written: frames.length });
    }

    if (action === "audio") {
      const bytes = Buffer.from(await request.arrayBuffer());
      await writeFile(path.join(jobDir, "audio.wav"), bytes);
      return NextResponse.json({ ok: true, sizeBytes: bytes.length });
    }

    if (action === "finalize") {
      const fps = Math.max(15, Math.min(60, Number(url.searchParams.get("fps") || "30") || 30));
      const name = safeSlug(url.searchParams.get("name") || "meno-cut-master", "meno-cut-master");
      const outPath = path.join(exportsDir, `${name}.mp4`);

      const args = [
        "-y",
        "-framerate",
        String(fps),
        "-i",
        path.join(jobDir, "frame_%06d.jpg"),
        "-i",
        path.join(jobDir, "audio.wav"),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        "-shortest",
        "-movflags",
        "+faststart",
        outPath,
      ];

      await execFileAsync("ffmpeg", args, { maxBuffer: 16 * 1024 * 1024 });
      const info = await stat(outPath);
      await rm(jobDir, { recursive: true, force: true }).catch(() => {});

      return NextResponse.json({
        ok: true,
        filePath: outPath,
        sizeBytes: info.size,
      });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Offline export error" },
      { status: 500 }
    );
  }
}
