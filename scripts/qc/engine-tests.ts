/**
 * Engine invariants that need no browser.
 *   npx tsx scripts/qc/engine-tests.ts [--url http://localhost:3121 --llm]
 * --llm also sends one brief to the running AI Director route (uses the server's provider key).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { applyEditOps, compileLocalOps, EFFECT_CATALOG, validateOps } from "@/engine/aiDirector";
import { buildDirectorContext } from "@/engine/aiDirectorContext";
import { runDirector } from "@/engine/aiDirectorProviders";
import {
  BUILT_IN_LUT_IDS, CAPTION_STYLES, EFFECT_KINDS, MASK_BG_MODES, MASK_KINDS, RIG_IN_PRESETS, RIG_OUT_PRESETS,
  SPEED_CURVES, STICKER_KINDS, TRANSITION_CATALOG, TRANSITION_KINDS,
} from "@/engine/catalog";
import { createBuiltInLuts } from "@/engine/colorMath";
import { STICKER_CATALOG } from "@/engine/overlays";
import { evaluateSpeedCurve, sampleSpeedGraph, sanitizeSpeedGraph, SPEED_GRAPH_PRESETS } from "@/engine/speedCurves";
import {
  createDefaultAudioSegment, createDefaultAudioSettings, createDefaultChromaKey, createDefaultColorGrade,
  createDefaultColorWheels, createDefaultHsl, createDefaultSegmentFields, createDefaultTrackControls, US_PER_SEC,
  type DraftDocument, type EditOp, type SpeedGraphKey, type VideoSegment,
} from "@/engine/types";
import { parseArgs } from "./args";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ": " + detail : ""}`);
}

// ---- speed graphs ----
function segment(keys: SpeedGraphKey[]): VideoSegment {
  return {
    ...createDefaultSegmentFields(0),
    id: "s", materialId: "m", speed: 1, speedCurve: "custom", speedGraph: keys,
    transitionIn: { kind: "none", durationUs: 0 },
    sourceRange: { startUs: 60 * US_PER_SEC, durationUs: 2 * US_PER_SEC },
    targetRange: { startUs: 5 * US_PER_SEC, durationUs: 2 * US_PER_SEC },
  };
}

function monotone(keys: SpeedGraphKey[]): string {
  let last = -1;
  for (let i = 0; i <= 2000; i++) {
    const { w, rate } = sampleSpeedGraph(keys, i / 2000);
    if (!(w > last) || !(rate > 0)) return `w/rate broke at u=${i / 2000}`;
    last = w;
  }
  if (Math.abs(sampleSpeedGraph(keys, 0).w) > 1e-9 || Math.abs(sampleSpeedGraph(keys, 1).w - 1) > 1e-9) return "ends are not 0 and 1";
  // Including the extrapolated handles either side of the clip
  const seg = segment(keys);
  last = -1;
  for (let t = 4_600_000; t <= 7_400_000; t += 1000) {
    const { sourceSec } = evaluateSpeedCurve(seg, t);
    if (!(sourceSec > last)) return `source time not increasing at ${t}us`;
    last = sourceSec;
  }
  return "";
}

for (const [name, keys] of Object.entries(SPEED_GRAPH_PRESETS)) check(`speed ${name} strictly monotone`, !monotone(keys), monotone(keys));
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
let bad = "";
for (let n = 0; n < 100 && !bad; n++) {
  const keys = sanitizeSpeedGraph(
    Array.from({ length: 2 + Math.floor(random() * 7) }, () => ({
      u: random(), rate: random() * 10 - 1, ease: [random(), random(), random(), random()] as [number, number, number, number],
    }))
  )!;
  bad = monotone(keys);
}
check("speed 100 random custom graphs strictly monotone", !bad, bad);

const twixtor = SPEED_GRAPH_PRESETS["xenoz-twixtor"];
for (const [u, want] of [[0, 4.3], [0.5, 0.08], [1, 4.3]]) {
  const got = sampleSpeedGraph(twixtor, u).rate;
  check(`twixtor at u=${u} is ${want}x`, Math.abs(got - want) / want < 0.04, `got ${got.toFixed(4)}`);
}

// ---- catalog vs types ----
const types = readFileSync(path.join(process.cwd(), "src/engine/types.ts"), "utf8");
const union = (name: string) => {
  const body = new RegExp(`export type ${name} =([^;]+);`).exec(types)?.[1] ?? "";
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};
const same = (a: readonly string[], b: readonly string[]) => {
  const diff = [...a.filter((x) => !b.includes(x)), ...b.filter((x) => !a.includes(x))];
  return { ok: a.length > 0 && diff.length === 0 && new Set(a).size === a.length, detail: diff.join(", ") };
};
const lists: Array<[string, readonly string[]]> = [
  ["TransitionKind", TRANSITION_KINDS], ["EffectKind", EFFECT_KINDS], ["StickerKind", STICKER_KINDS],
  ["SpeedCurvePreset", SPEED_CURVES], ["ClipMaskKind", MASK_KINDS], ["ClipMaskBgMode", MASK_BG_MODES],
  ["MotionRigInPreset", RIG_IN_PRESETS], ["MotionRigOutPreset", RIG_OUT_PRESETS], ["CaptionStylePreset", CAPTION_STYLES],
];
for (const [name, list] of lists) {
  const r = same(union(name), list);
  check(`catalog matches ${name}`, r.ok, r.detail);
}
for (const [name, list, kinds] of [
  ["transition picker", TRANSITION_CATALOG.map((t) => t.kind), TRANSITION_KINDS],
  ["effect library", EFFECT_CATALOG.map((e) => e.kind), EFFECT_KINDS],
  ["sticker library", STICKER_CATALOG.map((s) => s.kind), STICKER_KINDS],
] as Array<[string, string[], string[]]>) {
  const r = same(kinds, list);
  check(`${name} covers every kind once`, r.ok, r.detail);
}

// ---- LUTs ----
const luts = createBuiltInLuts();
const lutCheck = same(BUILT_IN_LUT_IDS, luts.map((l) => l.id));
check("BUILT_IN_LUT_IDS matches createBuiltInLuts()", lutCheck.ok, lutCheck.detail);
const filmic = luts.find((l) => l.id === "zyper-filmic");
if (filmic?.data) {
  const n = filmic.size;
  let spread = 0;
  for (let i = 0; i < n; i++) {
    const at = (i + i * n + i * n * n) * 4;
    const [r, g, b] = filmic.data.subarray(at, at + 3);
    spread = Math.max(spread, Math.max(r, g, b) - Math.min(r, g, b));
  }
  check("zyper-filmic keeps true black", Math.max(...filmic.data.subarray(0, 3)) === 0);
  check("zyper-filmic keeps neutrals", spread <= 1, `channel spread ${spread}`);
} else check("zyper-filmic exists", false);

// ---- AI Director ----
function fixture(bpm = 124): DraftDocument {
  const beat = 60_000_000 / bpm;
  const durationUs = 30 * US_PER_SEC;
  const beatsUs = Array.from({ length: Math.floor(durationUs / beat) }, (_, i) => Math.round(i * beat));
  const videos = [1, 2, 3].map((i) => ({
    id: `mat-${i}`, name: `Clip ${i}`, kind: "video" as const, objectUrl: `blob:${i}`,
    durationUs: 20 * US_PER_SEC, width: 1280, height: 720, accentHex: "#333333",
  }));
  return {
    id: "qc", name: "QC", revision: 1, fps: 30, aspectRatio: "16:9", durationUs,
    materials: {
      videos,
      audios: [{
        id: "song", name: "Song", kind: "uploaded", durationUs,
        beatMap: { bpm, beatsUs, downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0), dropUs: beatsUs[16], energyCurve: [], waveformPeaks: [], gear: 2 },
      }],
    },
    videoSegments: videos.map((m, i) => ({
      ...createDefaultSegmentFields(0),
      id: `seg-${i}`, materialId: m.id, speed: 1,
      transitionIn: { kind: "none" as const, durationUs: 0 },
      sourceRange: { startUs: 0, durationUs: 10 * US_PER_SEC },
      targetRange: { startUs: i * 10 * US_PER_SEC, durationUs: 10 * US_PER_SEC },
    })),
    audioSegments: [createDefaultAudioSegment("a1", "song", durationUs)],
    activeAudioId: "song",
    audioSettings: createDefaultAudioSettings(),
    colorGrade: createDefaultColorGrade(), colorWheels: createDefaultColorWheels(), hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(), effects: [], stickers: [], captions: [], markers: [],
    trackControls: createDefaultTrackControls(),
  };
}

const FRAME = US_PER_SEC / 30 + 1;
const BRIEF =
  "Create a Zyper-style high-velocity AMV with letterbox intro, 120fps Twixtor drop, masking transitions, rotoscoped text behind subject, and beat-synced optical flares";
const PROMPTS = [BRIEF, "make a multi-act anime montage with beat dips and captions", "add a mask wipe at 14.8s and put HERO X behind the character"];

function verifyPlan(label: string, draft: DraftDocument, ops: EditOp[], fullEdit: boolean) {
  const beats = draft.materials.audios[0].beatMap.beatsUs;
  const context = { durationUs: draft.durationUs, beatsUs: beats, segmentIds: draft.videoSegments.map((s) => s.id) };
  const validated = validateOps(ops, context);
  check(`${label}: ops pass the schema`, ops.length > 0 && !validated.errors.length && !validated.repairs.length, [...validated.errors, ...validated.repairs].join("; ") || "no ops");
  const next = applyEditOps(draft, validated.ops);
  if (!fullEdit) return next;

  const onBeat = (t: number) => beats.some((b) => Math.abs(b - t) <= FRAME);
  const main = next.videoSegments.filter((s) => s.trackIndex === 0).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  const offCuts = main.slice(1).filter((s) => !onBeat(s.targetRange.startUs));
  check(`${label}: cuts land on beats`, main.length > 4 && !offCuts.length, `${main.length} clips, off beat at ${offCuts.map((s) => s.targetRange.startUs).join(",")}`);
  const gaps = main.slice(1).filter((s, i) => Math.abs(main[i].targetRange.startUs + main[i].targetRange.durationUs - s.targetRange.startUs) > FRAME);
  check(`${label}: main track has no gaps or overlaps`, !gaps.length, `${gaps.length}`);
  const overrun = main.filter((s) => {
    const mat = next.materials.videos.find((m) => m.id === s.materialId);
    return !mat || s.sourceRange.startUs < 0 || s.sourceRange.startUs + s.sourceRange.durationUs > mat.durationUs + FRAME;
  });
  check(`${label}: source ranges stay inside the media`, !overrun.length, overrun.map((s) => s.id).join(","));
  const timed = [
    ...next.stickers.filter((s) => s.kind === "optical-flare").map((s) => ["flare", s.startUs] as const),
    ...next.stickers.filter((s) => s.snapOpenAtUs !== undefined).map((s) => ["bar snap", s.snapOpenAtUs!] as const),
    ...next.effects.filter((e) => e.kind === "beat-dip").map((e) => ["beat dip", e.startUs] as const),
  ];
  const off = timed.filter(([, t]) => !onBeat(t));
  check(`${label}: flares, bar snap and dips are on beats`, timed.length > 0 && !off.length, off.map((o) => o.join("@")).join(", ") || "none present");
  return next;
}

for (const [i, prompt] of PROMPTS.entries()) {
  const draft = fixture();
  const planned = verifyPlan(`local "${prompt.slice(0, 32)}..."`, draft, compileLocalOps(prompt, draft).ops, i < 2);
  if (i === 0) {
    const main = planned.videoSegments.filter((s) => s.trackIndex === 0);
    check("brief: has mask transitions", main.some((s) => s.transitionIn.kind.startsWith("mask-")));
    check("brief: has a Twixtor ramp", main.some((s) => s.speedCurve === "xenoz-twixtor"));
    check("brief: has behind-subject text", planned.stickers.some((s) => s.layer === "behind-subject"));
    check("brief: has letterbox and flares", planned.stickers.some((s) => s.kind === "cinema-bars") && planned.stickers.some((s) => s.kind === "optical-flare"));
  }
}

// A split screen's V1 half must not survive a re-cut as a half-black frame
{
  const draft = fixture();
  const top = { ...draft.videoSegments[0], id: "top", trackIndex: 1 as const, yOffset: -0.25 };
  const pip = { ...draft.videoSegments[1], id: "pip", trackIndex: 1 as const, scale: 0.3 };
  Object.assign(draft.videoSegments[0], { yOffset: 0.25, fitMode: "contain", crop: { top: 0.25, right: 0, bottom: 0.25, left: 0 } });
  draft.videoSegments.push(top, pip);
  const next = applyEditOps(draft, compileLocalOps(BRIEF, draft).ops);
  const kept = next.videoSegments.filter((s) => s.trackIndex === 1).map((s) => s.id);
  check("re-cut removes split-screen halves", next.videoSegments.every((s) => Math.abs(s.yOffset) < 0.2 && s.crop.top === 0));
  check("re-cut keeps ordinary V2 clips", kept.join() === "pip", kept.join());
}

// Selections that hide hard cuts must be split into single shots
{
  const draft = fixture();
  const cutsUs = [2.1, 4.3, 6.0, 8.8].map((t) => t * US_PER_SEC);
  draft.materials.videos.forEach((m) => { m.sceneCuts = { startUs: 0, endUs: 10 * US_PER_SEC, cutsUs }; });
  const next = applyEditOps(draft, compileLocalOps(BRIEF, draft).ops);
  const crossing = next.videoSegments.filter((s) => cutsUs.some((t) => t > s.sourceRange.startUs && t < s.sourceRange.startUs + s.sourceRange.durationUs));
  check("no slot crosses a hidden source cut", next.videoSegments.length > 4 && !crossing.length, crossing.map((s) => JSON.stringify(s.sourceRange)).join(" "));
}

// A designed edit must be polished, never flattened into the generic plan
{
  const crafted = () => {
    const draft = fixture();
    const shot = draft.videoSegments[0];
    const key = (offsetUs: number, scale: number) => ({ id: `k${offsetUs}`, offsetUs, scale, xOffset: 0, yOffset: 0, rotationDeg: 0, opacity: 1 });
    draft.videoSegments = Array.from({ length: 10 }, (_, i) => ({
      ...shot,
      id: `shot-${i}`,
      lutOverride: i % 2 ? "rztrc-emerald" : "rztrc-indigo",
      keyframes: [key(0, 1.2), key(2_900_000, 1)],
      targetRange: { startUs: i * 3 * US_PER_SEC, durationUs: 3 * US_PER_SEC },
      sourceRange: { startUs: i * US_PER_SEC, durationUs: 3 * US_PER_SEC },
    }));
    draft.captions = ["My name is", "and I'm", "really glad", "to meet you"].map((text, i) => ({
      id: `lyric-${i}`, startUs: i * 4 * US_PER_SEC, durationUs: 2 * US_PER_SEC, style: CAPTION_STYLES[0], yPercent: 50, align: "center" as const, fontSizePx: 60,
      words: [{ text, startUs: i * 4 * US_PER_SEC, endUs: (i * 4 + 2) * US_PER_SEC }],
    }));
    return draft;
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const prompt of [BRIEF, PROMPTS[1]]) {
    const draft = crafted();
    const next = applyEditOps(draft, compileLocalOps(prompt, draft).ops);
    const label = `crafted edit, "${prompt.slice(0, 24)}..."`;
    check(`${label}: every shot is kept as built`, same(next.videoSegments, crafted().videoSegments));
    check(`${label}: every lyric is kept`, same(next.captions, crafted().captions));
    const twice = applyEditOps(next, compileLocalOps(prompt, next).ops);
    check(`${label}: running it again adds nothing`, twice.stickers.length === next.stickers.length && twice.effects.length === next.effects.length);
  }
  const draft = crafted();
  const recut = applyEditOps(draft, compileLocalOps("Recut this from scratch as an AMV montage", draft).ops);
  check("crafted edit: an explicit recut is honoured", recut.videoSegments.length > 12 && !recut.captions.some((c) => c.id.startsWith("lyric-")), `${recut.videoSegments.length} clips`);
  check("crafted edit: the model is told", buildDirectorContext(draft, BRIEF, [], []).crafted && !buildDirectorContext(fixture(), BRIEF, [], []).crafted);
  const raw = fixture();
  const planned = applyEditOps(raw, compileLocalOps(BRIEF, raw).ops);
  const text = [...planned.captions.flatMap((c) => c.words.map((w) => w.text)), ...planned.stickers.filter((s) => s.kind === "behind-text").map((s) => s.labelText)].join(" ");
  check("raw clips: no filler words on screen", !/\b(HERO|NO LIMITS|Meno Cut)\b/.test(text), text);
}

// Editorial checks: an edit can be technically clean and still be a bad cut
for (const bpm of [100, 128, 172]) {
  for (const dropShare of [0.25, 0.85]) {
    const draft = fixture(bpm);
    const map = draft.materials.audios[0].beatMap;
    map.dropUs = map.beatsUs[Math.floor(map.beatsUs.length * dropShare)];
    // Short selections taken from the middle of long source files
    draft.videoSegments.forEach((s) => { s.sourceRange = { startUs: 4 * US_PER_SEC, durationUs: 1_500_000 }; });
    draft.markers = [{ id: "mk-old-preset", timeUs: 1, label: "Old", color: "#fff" }, { id: "mk-1766400000000", timeUs: 2, label: "Mine", color: "#fff" }];
    const label = `${bpm} BPM, drop at ${dropShare * 100}%`;
    const next = verifyPlan(label, draft, compileLocalOps(BRIEF, draft).ops, true);
    const drop1 = next.markers.find((m) => m.id === "ai-mk-drop1")?.timeUs ?? Infinity;
    check(`${label}: intro stays under 40%`, drop1 <= draft.durationUs * 0.4, `${drop1}`);
    // The end card holds to the last frame
    const outro = next.markers.find((m) => m.id === "ai-mk-outro")?.timeUs ?? Infinity;
    const main = next.videoSegments.filter((s) => s.trackIndex === 0);
    const inDrop = main.filter((s) => s.targetRange.startUs >= drop1);
    const mean = inDrop.reduce((n, s) => n + s.targetRange.durationUs, 0) / inDrop.length / US_PER_SEC;
    check(`${label}: drop cuts average under 1.3s`, mean < 1.3, mean.toFixed(2));
    check(`${label}: titles stay on screen under 4s`, next.captions.every((c) => c.startUs >= outro || c.durationUs < 4 * US_PER_SEC), next.captions.map((c) => c.durationUs).join(","));
    const text = [...next.captions, ...next.stickers.filter((s) => s.kind === "behind-text")].sort((a, b) => a.startUs - b.startUs);
    check(`${label}: titles never overlap`, text.every((t, i) => !i || text[i - 1].startUs + text[i - 1].durationUs <= t.startUs + 1), text.map((t) => `${t.startUs}+${t.durationUs}`).join(" "));
    const strays = main.filter((s) => s.sourceRange.startUs < 4 * US_PER_SEC || s.sourceRange.startUs + s.sourceRange.durationUs > 5_500_001);
    check(`${label}: short cuts stay inside the selected shot`, strays.every((s) => s.targetRange.durationUs > 3_700_000), `${strays.length}`);
    check(`${label}: keeps only the user's markers`, next.markers.some((m) => m.label === "Mine") && !next.markers.some((m) => m.label === "Old"));
  }
}

const junk = validateOps(
  [{ op: "launch_missiles" }, "nonsense", { op: "set_transitions", payload: { kind: "not-a-transition" } }, { op: "set_lut", payload: { lutId: "zyper-filmic", lutIntensity: 99 } }],
  { durationUs: 30 * US_PER_SEC }
);
check("malformed model ops are dropped or clamped", junk.ops.every((o) => o.op !== ("launch_missiles" as EditOp["op"])) && junk.errors.length >= 2 && junk.ops.every((o) => Number(o.payload.lutIntensity ?? 0) <= 1), JSON.stringify(junk));

async function placeholders() {
  const draft = fixture();
  const reply = { ops: [{ op: "auto_edit_amv", summary: "Edit", payload: { heroText: "ZYPER", dropText: "DROP", outroText: "OUTRO" } }] };
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }))) as typeof fetch;
  const ask = async (prompt: string) =>
    (await runDirector({ prompt, context: buildDirectorContext(draft, prompt, [], []), env: { NVIDIA_API_KEY: "test" }, fetchImpl })).ops[0]?.payload;
  const plain = await ask("Make an AMV with a drop and an outro");
  check("section names are not used as titles", plain?.heroText === "ZYPER" && !plain.dropText && !plain.outroText, JSON.stringify(plain));
  const quoted = await ask('End on the word "OUTRO"');
  check("a quoted section name is kept", quoted?.outroText === "OUTRO", JSON.stringify(quoted));
}

async function llm(url: string) {
  const draft = fixture();
  const res = await fetch(new URL("/api/ai-director", url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: BRIEF, context: buildDirectorContext(draft, BRIEF, [], []) }),
    signal: AbortSignal.timeout(120_000),
  });
  const reply = (await res.json()) as { mode?: string; ops?: EditOp[]; provider?: string; fallbackReason?: string };
  if (reply.mode !== "llm-api") return check("LLM mode answered", false, `HTTP ${res.status}, ${reply.mode} (${reply.fallbackReason})`);
  verifyPlan(`llm (${reply.provider})`, draft, reply.ops ?? [], (reply.ops ?? []).some((o) => o.op === "auto_edit_amv"));
}

const opts = parseArgs();
void (async () => {
  await placeholders();
  if (opts.llm) await llm(opts.url ?? "http://localhost:3121").catch((e) => check("LLM mode answered", false, String(e)));
  console.log(failures ? `${failures} engine check(s) failed` : "all engine checks passed");
  process.exitCode = failures ? 1 : 0;
})();
