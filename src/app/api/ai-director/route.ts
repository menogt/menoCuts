import { NextResponse } from "next/server";
import type { EditOp } from "@/engine/types";

/**
 * Optional LLM-backed AI Director endpoint.
 * When GEMINI_API_KEY is present in .env.local, translates user edit briefs into
 * typed EditOp[] JSON matching our Shadow-Draft protocol. Otherwise returns
 * mode: "fallback-local" so the client uses the zero-latency deterministic compiler.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      prompt?: string;
      context?: {
        durationUs?: number;
        bpm?: number;
        dropUs?: number;
        segmentCount?: number;
        activeLut?: string;
      };
    };

    const prompt = (body.prompt || "").trim();
    if (!prompt) {
      return NextResponse.json({ error: "Prompt is required." }, { status: 400 });
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return NextResponse.json({ mode: "fallback-local", ops: [] });
    }
    const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

    const systemInstruction = `You are Meno Cut AI Director. Convert the user's video editing prompt into a JSON object:
{
  "rationale": "1-sentence studio summary",
  "ops": [
    { "op": "set_lut", "summary": "...", "payload": { "lutId": "none|teal-orange|kodak-warm|tokyo-night|bleach-bypass|noir-mono|pastel-vlog|crimson-studio|rztrc-emerald|rztrc-indigo|xenoz-obsidian", "lutIntensity": 0.0..1.0 } },
    { "op": "set_color_grade", "summary": "...", "payload": { "brightness": -1..1, "contrast": -1..1, "saturation": -1..1, "temperature": -1..1, "tint": -1..1, "highlights": -1..1, "shadows": -1..1, "fade": 0..1, "vignette": 0..1, "grain": 0..1 } },
    { "op": "add_effect", "summary": "...", "payload": { "kind": "crt-scan|beat-zoom|halation-bloom|camera-shake|glitch-shift|rgb-prism|deep-glow|optics-warp|s-shake|circular-shake|warp-bend-shake|warp-puddle|rztrc-cards|halftone-glow", "intensity": 0..1, "speed": 0.2..2, "beatReactive": true|false } },
    { "op": "sync_cuts_to_beats", "summary": "...", "payload": { "transition": "none|cross-dissolve|whip-pan|zoom-burst|glitch-wipe|flash-cut|bloom-whip|silky-whip|bokeh-defocus|fisheye-suction|tile-zoom-warp", "gear": 1|2|4 } },
    { "op": "set_transitions", "summary": "...", "payload": { "kind": "cross-dissolve|whip-pan|zoom-burst|glitch-wipe|flash-cut|bloom-whip|silky-whip|bokeh-defocus|fisheye-suction|tile-zoom-warp", "durationUs": 350000 } },
    { "op": "set_audio_eq", "summary": "...", "payload": { "bassDb": -12..12, "midDb": -12..12, "trebleDb": -12..12, "limiterEnabled": true } },
    { "op": "set_captions_style", "summary": "...", "payload": { "style": "punch-yellow|crimson-cinema|editorial-serif|neon-box|rztrc-pop|rztrc-box|xenoz-stretch" } }
  ]
}
Return valid JSON only. No markdown fences.`;

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `Timeline context: ${JSON.stringify(body.context ?? {})}\nUser brief: ${prompt}`,
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
          },
        }),
      }
    );

    if (!res.ok) {
      return NextResponse.json({ mode: "fallback-local", ops: [] });
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return NextResponse.json({ mode: "fallback-local", ops: [] });
    }

    const parsed = JSON.parse(rawText) as { rationale?: string; ops?: EditOp[] };
    if (!Array.isArray(parsed.ops) || parsed.ops.length === 0) {
      return NextResponse.json({ mode: "fallback-local", ops: [] });
    }

    return NextResponse.json({
      mode: "llm-api",
      rationale: parsed.rationale || "AI Director generated an edit plan.",
      ops: parsed.ops,
    });
  } catch {
    return NextResponse.json({ mode: "fallback-local", ops: [] });
  }
}
