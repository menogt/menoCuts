import { getCloudflareContext } from "@opennextjs/cloudflare";
import { NextResponse } from "next/server";
import type { DirectorContext } from "@/engine/aiDirectorContext";
import { runDirector, type Thumbnail } from "@/engine/aiDirectorProviders";
import { validateOps } from "@/engine/aiDirectorSchema";

const MAX_PROMPT_CHARS = 1500;
const MAX_BODY_CHARS = 500_000;
const MAX_CONTEXT_CHARS = 60_000;
const MAX_THUMBNAIL_CHARS = 60_000;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The browser builds the context, but it is still untrusted input headed for a model. */
function readContext(raw: unknown): DirectorContext | null {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<DirectorContext>;
  if (JSON.stringify(c).length > MAX_CONTEXT_CHARS) return null;
  const durationUs = finite(c.durationUs) ? Math.max(0, c.durationUs) : 0;
  const beatsUs = list(c.beatsUs, 200).filter(finite);
  return {
    ...(c as DirectorContext),
    durationUs,
    beatsUs,
    segments: list(c.segments, 64).filter((s) => typeof (s as { id?: unknown })?.id === "string") as DirectorContext["segments"],
    currentOps: validateOps(list(c.currentOps, 30), { durationUs, beatsUs }).ops,
    turns: list(c.turns, 8) as DirectorContext["turns"],
  };
}

const readThumbnails = (raw: unknown): Thumbnail[] =>
  list(raw, 6).flatMap((t) => {
    const { clip, dataUrl } = (t ?? {}) as Partial<Thumbnail>;
    return typeof clip === "string" &&
      typeof dataUrl === "string" &&
      dataUrl.startsWith("data:image/jpeg;base64,") &&
      dataUrl.length <= MAX_THUMBNAIL_CHARS
      ? [{ clip: clip.slice(0, 20), dataUrl }]
      : [];
  });

interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Keeps one visitor from using up the keys. Only Cloudflare has the counter, see "ratelimits" in wrangler.jsonc */
async function askedTooOften(req: Request): Promise<boolean> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const counter = (env as { AI_LIMIT?: RateLimit }).AI_LIMIT;
    return counter ? !(await counter.limit({ key: req.headers.get("cf-connecting-ip") ?? "unknown" })).success : false;
  } catch {
    return false;
  }
}

/**
 * LLM-backed AI Director endpoint. Asks every model it has a key for in turn (Gemini, NVIDIA, Anthropic, OpenAI;
 * AI_DIRECTOR_PROVIDER overrides) and answers mode "fallback-local" with a reason when the browser should use the
 * deterministic compiler instead.
 */
export async function POST(req: Request) {
  let body: { prompt?: unknown; context?: unknown; thumbnails?: unknown };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_CHARS) return bad("Request is too large.", 413);
    body = JSON.parse(text);
  } catch {
    return bad("Body must be JSON.");
  }
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) return bad("Prompt is required.");
  if (prompt.length > MAX_PROMPT_CHARS) return bad(`Prompt must be under ${MAX_PROMPT_CHARS} characters.`);
  const context = readContext(body.context);
  if (!context) return bad("Timeline context is too large.", 413);

  if (await askedTooOften(req)) return NextResponse.json({ mode: "fallback-local", ops: [], fallbackReason: "busy" });
  return NextResponse.json(
    await runDirector({ prompt, context, thumbnails: readThumbnails(body.thumbnails), env: process.env })
  );
}
