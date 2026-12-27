/**
 * Engine invariants that need no browser.
 *   npx tsx scripts/qc/engine-tests.ts [--url http://localhost:3121 --llm]
 * --llm also sends one brief to the running AI Director route (uses the server's provider key).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { applyEditOps, compileLocalOps, EFFECT_CATALOG, validateOps } from "@/engine/aiDirector";
import { exportSize } from "@/engine/aspect";
import { safePath } from "@/engine/safeZones";
import { buildDirectorContext } from "@/engine/aiDirectorContext";
import { runDirector } from "@/engine/aiDirectorProviders";
import {
  BUILT_IN_LUT_IDS, CAPTION_STYLES, EFFECT_KINDS, MASK_BG_MODES, MASK_KINDS, RIG_IN_PRESETS, RIG_OUT_PRESETS,
  SPEED_CURVES, STICKER_KINDS, TRANSITION_CATALOG, TRANSITION_KINDS,
} from "@/engine/catalog";
import { inPieces, MIN_PLAY_RATE, planClipSound, rateSteps, SOUND_RATE, stretchLength, stretchSound, stretchSteps, toSoundRate, type ClipSound } from "@/engine/clipSound";
import { createBuiltInLuts, tablesAt } from "@/engine/colorMath";
import { stickerPose } from "@/engine/lightFx";
import { evaluateMaskPath } from "@/engine/masking";
import { evaluateSegmentTransform, STICKER_CATALOG } from "@/engine/overlays";
import { fromBase64, isMadeHere, matchMedia, mediaPrint, packLut, portableDraft, readProjectFile, toBase64, toProjectFile, unpackLut, usedMedia } from "@/engine/projectFile";
import { slamScales } from "@/engine/slamText";
import { effectFragSource } from "@/engine/shaders";
import { evaluateSpeedCurve, sampleSpeedGraph, sanitizeSpeedGraph, SPEED_GRAPH_PRESETS } from "@/engine/speedCurves";
import { nestCopies, strengthAt } from "@/engine/compositor";
import { spline } from "@/engine/spline";
import {
  createDefaultAudioSegment, createDefaultAudioSettings, createDefaultChromaKey, createDefaultColorGrade,
  createDefaultColorWheels, createDefaultHsl, createDefaultSegmentFields, createDefaultTrackControls, US_PER_SEC,
  type DraftDocument, type EditOp, type SpeedGraphKey, type VideoSegment,
} from "@/engine/types";
import { mapPoint, squareToQuad } from "@/engine/wallText";
import { useEditorStore } from "@/store/useEditorStore";
import { builtInSounds, describeProject, setClips, setOverlays, setSounds, setTexts, textSchema, warnings } from "../../mcp/timeline";
import { screenCorners, screenPoseAt } from "@/engine/screenFrame";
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

// An effect needs its own number in the compositor and a shader body behind it
const codeTable = /const EFFECT_CODE[^{]*\{([^}]+)\}/.exec(readFileSync(path.join(process.cwd(), "src/engine/compositor.ts"), "utf8"))?.[1] ?? "";
const effectCodes = [...codeTable.matchAll(/"([^"]+)": (\d+)/g)].map((m) => ({ kind: m[1], code: Number(m[2]) }));
const numbered = same(EFFECT_KINDS, effectCodes.map((e) => e.kind));
const bodiless = effectCodes.filter(({ code }) => {
  try {
    return !effectFragSource(code).includes(`// ${code}: `);
  } catch {
    return true;
  }
}).map((e) => e.kind);
check("every effect has its own shader", numbered.ok && !bodiless.length && new Set(effectCodes.map((e) => e.code)).size === effectCodes.length, [numbered.detail, ...bodiless].join(", "));

// ---- LUTs ----
const luts = createBuiltInLuts();
const lutCheck = same(BUILT_IN_LUT_IDS, luts.map((l) => l.id));
const sizes = (["9:16", "1:1", "16:9"] as const).flatMap((a) => (["720p", "1080p"] as const).map((r) => Object.values(exportSize(a, r)).join("x"))).join(" ");
check("safe zones have the measures the apps give", safePath("tiktok") === "M11.11 12.5L88.89 12.5L88.89 43.75L72.22 43.75L72.22 65.63L11.11 65.63Z" && safePath("shorts") === "M4.44 15L82.22 15L82.22 65L4.44 65Z", safePath("tiktok"));
check("export sizes go by the short side", sizes === "720x1280 1080x1920 720x720 1080x1080 1280x720 1920x1080", sizes);
check("BUILT_IN_LUT_IDS matches createBuiltInLuts()", lutCheck.ok, lutCheck.detail);
const fading = [["hit", 0], ["hit", 100], ["calm", 300], ["calm", 500], ["end", 500]].map(([lutId, ms]) => ({ lutId: String(lutId), offsetUs: Number(ms) * 1000 }));
const faded = [-50, 50, 200, 300, 400, 500, 900].map((ms) => Object.values(tablesAt(fading, ms * 1000)).join(" ")).join(", ");
check("colour tables fade into each other over time", faded === "hit, hit, hit calm 0.5, calm, calm, end, end", faded);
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

// ---- V2 layers and items that stand in the shot, through the MCP tools ----
{
  const over = {
    id: "over", media: "mat-2", track: "V2" as const, start: 9, duration: 1, motion_blur: 0.5, cutout: { background: "transparent" as const },
    keyframes: [{ at: 0, luma: 1, scale: 2 }, { at: 0.5, luma: 0.4 }, { at: 1, scale: 1 }], keyframe_flow: "spline" as const, luma_soft: 0.2,
    nest: { x: 0.4, y: 0.5, ratio: 0.58, copies: 7, turn: -4 },
  };
  let draft = setClips(fixture(), [over], false);
  const seg = draft.videoSegments.find((s) => s.id === "over")!;
  const lumaAt = (sec: number) => evaluateSegmentTransform(seg, (9 + sec) * US_PER_SEC).luma;
  check("luma keys fall smoothly to everything visible", lumaAt(0) === 1 && Math.abs(lumaAt(0.5) - 0.4) < 1e-6 && lumaAt(0.75) < 0.4 && lumaAt(1) === 0, [0, 0.5, 0.75, 1].map(lumaAt).join(" "));
  const hit = setClips(draft, [{ id: "over", keyframes: [{ at: 0, stretch: 0.08, bow: 0.16, bow_x: -0.1 }, { at: 0.5, stretch: 0.02 }, { at: 1 }], keyframe_flow: "ease" }], false);
  const shape = (sec: number) => {
    const t = evaluateSegmentTransform(hit.videoSegments.find((s) => s.id === "over")!, (9 + sec) * US_PER_SEC);
    return [t.stretch, t.bow, t.bowX].map((v) => Math.round(v * 1000) / 1000).join(" ");
  };
  const through = setClips(draft, [{ id: "over", keyframes: [{ at: -0.25, x: 0 }, { at: 1.25, x: 0.6 }], keyframe_flow: "spline" }], false).videoSegments.find((s) => s.id === "over")!;
  const passing = [-0.25, 0, 0.5, 1, 1.25].map((sec) => Math.round(evaluateSegmentTransform(through, (9 + sec) * US_PER_SEC).xOffset * 1000) / 1000).join(" ");
  check("the camera keeps moving through the transitions at both ends", passing === "0 0.1 0.3 0.5 0.6", passing);
  let farKey = "";
  try {
    setClips(draft, [{ id: "over", keyframes: [{ at: 9.2 }] }], false);
  } catch (e) {
    farKey = String(e);
  }
  check("a key far outside its clip is refused", /after the clip ends/.test(farKey), farKey);
  check("squash, stretch and arcs settle along the keys", shape(0) === "0.08 0.16 -0.1" && shape(0.25) === "0.05 0.08 -0.05" && shape(0.5) === "0.02 0 0" && shape(1) === "0 0 0", [0, 0.25, 0.5, 1].map(shape).join(" | "));
  const hitKeys = JSON.stringify((describeProject(hit, ["over"]) as { clips: Array<Record<string, unknown>> }).clips[0].keyframes);
  check("squash, stretch and arcs read back", hitKeys.includes('"stretch":0.08,"bow":0.16,"bow_x":-0.1') && !hitKeys.includes('"bow":0,'), hitKeys);
  const told = describeProject(draft, ["over"]) as { clips: Array<Record<string, unknown>> };
  check("a layer reads back as it was written", JSON.stringify(told.clips[0].nest) === JSON.stringify(over.nest) && JSON.stringify(told.clips[0].keyframes).includes('"luma":0.4') && told.clips[0].luma_soft === 0.2, JSON.stringify(told.clips[0]));
  const sizes = (depths: number[], scale: number) => nestCopies({ x: 0.5, y: 0.5, ratio: 1, copies: 1, depths }, scale).map((c) => Math.round(c.size * 1000) / 1000).join(" ");
  check("copies at equal distances shrink like in a real tunnel, and the camera passes them", sizes([-0.5, 0, 1], 1) === "2 1 0.5" && sizes([-0.5, 0, 1], 2) === "1 0.333", `${sizes([-0.5, 0, 1], 1)} / ${sizes([-0.5, 0, 1], 2)}`);
  check("nest can be taken off again", !setClips(draft, [{ id: "over", remove: ["nest"] }], false).videoSegments.find((s) => s.id === "over")!.nest);
  let refused = "";
  try { setClips(draft, [{ id: "seg-0", nest: over.nest }], false); } catch (e) { refused = String(e); }
  check("nest is refused on V1", refused.includes("V2"), refused);
  draft = setTexts(draft, [{ id: "wall", text: "MENO", start: 1, duration: 1, in_scene: true, behind_subject: true }], false);
  draft = setOverlays(draft, [], [{ id: "bars", kind: "light-fx", label: "bars", in_scene: true, start: 0, duration: 2, path: [{ at: 0, x: 50, y: 50, scale: 4, bend: -0.04 }, { at: 1, x: 50, y: 50, scale: 4 }] }], false);
  const both = describeProject(draft, ["wall", "bars"]) as { texts: Array<Record<string, unknown>>; stickers: Array<Record<string, unknown>> };
  check("texts and stickers can stand in the shot", both.texts[0].in_scene === true && both.stickers[0].in_scene === true);
  draft = setOverlays(draft, [{ id: "dim", kind: "fade-black", start: 1, duration: 2, strength: [{ at: 1, value: 1 }, { at: 0, value: 0 }] }], [], false);
  const dim = draft.effects.find((e) => e.id === "dim")!.strength!;
  check("an effect's strength follows its points", strengthAt(dim, 500_000) === 0.5 && strengthAt(dim, 5e6) === 1 && strengthAt(dim, -1) === 0, JSON.stringify(dim));
  const under = setOverlays(draft, [{ id: "tape", kind: "tape-bleed", start: 0, duration: 2, before_colors: true }], [], false);
  const said = (describeProject(under, ["tape", "dim"]) as { effects: Array<Record<string, unknown>> }).effects;
  check("an effect can work under the colours, and says so", under.effects.find((e) => e.id === "tape")?.underGrade === true && said.find((e) => e.id === "tape")?.before_colors === true && said.find((e) => e.id === "dim")?.before_colors === undefined, JSON.stringify(said));
  const mixed = setTexts(draft, [{ id: "text-900", text: "A", start: 0, duration: 1 }, { text: "B", start: 1, duration: 1 }], false);
  check("ids made up in a call never meet the ones given in it", mixed.captions.filter((c) => ["A", "B"].includes(c.words[0].text)).length === 2 && new Set(mixed.captions.map((c) => c.id)).size === mixed.captions.length, mixed.captions.map((c) => c.id).join());
  check("an effect can be made constant again", !setOverlays(draft, [{ id: "dim", strength: [] }], [], false).effects.find((e) => e.id === "dim")!.strength);
  check("the bend of the bars runs along their path", Math.abs(stickerPose(draft.stickers.find((s) => s.id === "bars")!, 0.5).bend! + 0.02) < 1e-9);
}

// ---- letters on a wall ----
{
  const quad = [100, 80, 420, 20, 460, 300, 90, 260];
  const m = squareToQuad(quad);
  const far = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y], i) => Math.hypot(mapPoint(m, x, y)[0] - quad[i * 2], mapPoint(m, x, y)[1] - quad[i * 2 + 1]));
  check("a letter's front lands on its four corners", Math.max(...far) < 1e-6, far.join(", "));
  const path = [[0, 0, 5], [1, 10, 5], [2, 11, 5], [3, 30, 5]];
  const seen = Array.from({ length: 61 }, (_, i) => spline(path, i / 20));
  check("a curve goes through its keys and never turns back", path.every(([at, v]) => Math.abs(spline(path, at)[0] - v) < 1e-9) && seen.every((v, i) => !i || v[0] > seen[i - 1][0]) && seen.every((v) => Math.abs(v[1] - 5) < 1e-9));
  const base: DraftDocument = {
    id: "w", name: "w", revision: 0, fps: 30, aspectRatio: "16:9", durationUs: 0,
    materials: { videos: [], audios: [] }, videoSegments: [], audioSegments: [], activeAudioId: null,
    audioSettings: createDefaultAudioSettings(), colorGrade: createDefaultColorGrade(), colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(), chromaKey: createDefaultChromaKey(), effects: [], stickers: [], captions: [], markers: [],
    trackControls: createDefaultTrackControls(),
  };
  const place = { corners: [[0, 10, 10, 20, 10, 20, 30, 10, 30]] };
  const title = (places: Array<typeof place>, look: "wall3d" | "glow" = "wall3d") => {
    try {
      setTexts(base, [{ text: "GO UP", start: 0, duration: 1, lines: [{ text: "GO UP", at: 0, x: 50, y: 50, size: 60, look, places }] }], false);
      return "";
    } catch (e) {
      return String(e);
    }
  };
  check("a wall title takes one place or one per letter", title([place]) === "" && title([place, place, place, place]) === "", title([place]));
  const withImage: DraftDocument = { ...base, materials: { ...base.materials, videos: [{ id: "coin", name: "coin.png", kind: "image" } as DraftDocument["materials"]["videos"][number], { id: "raw", name: "raw.mp4", kind: "video" } as DraftDocument["materials"]["videos"][number]] } };
  const pictured = setOverlays(withImage, [], [{ id: "p", kind: "picture", media: "coin.png", start: 0, duration: 1, path: [{ at: 0, x: 0, y: 0, scale: 0.2 }] }], false);
  let refused = "";
  try {
    setOverlays(withImage, [], [{ id: "p", kind: "picture", media: "raw", start: 0, duration: 1 }], false);
  } catch (e) {
    refused = String(e);
  }
  check("a picture sticker takes an image and refuses a video", pictured.stickers[0].materialId === "coin" && refused.includes("is a video"), refused);
  const slam = textSchema.safeParse({ text: "LOST", start: 0, duration: 1, lines: [{ text: "LOST", at: 0, x: 50, y: 50, size: 100, look: "slam", corners: [10, 10, 40, 10, 40, 30, 10, 30], slam: { from: [1.8, 0.5], hide: [1], smear: true } }] });
  const sizes = [0, 0.1, 0.4].map((sec) => slamScales({ from: [1.8, 0.5], settle: 0.4 }, sec)[0]);
  check("a slam word starts at its first size and settles at its own", slam.success && sizes[0].join() === "1.8,0.5" && sizes[1][0] < 1.4 && sizes[1][0] > 1 && sizes[2].join() === "1,1", `${slam.error?.message} ${sizes.join(" ")}`);
  check("a wrong number of places is explained", title([place, place]).includes("4 letters but 2 places") && title([place], "glow").includes("wall3d"), title([place, place]));
}

// ---- the video clips' own sound in the export ----
{
  const range = (start: number, sec: number) => ({ startUs: start * US_PER_SEC, durationUs: sec * US_PER_SEC });
  /** Clips on an empty timeline, each the fixture's 10 s clip with changes */
  const plan = (clips: Array<Partial<VideoSegment>>, edit?: (draft: DraftDocument) => void) => {
    const draft = fixture();
    draft.videoSegments = clips.map((change, i) => ({ ...draft.videoSegments[0], id: `c${i}`, ...change }));
    edit?.(draft);
    return planClipSound(draft);
  };
  const tell = (sounds: ClipSound[]) =>
    sounds.map((s) => `${s.startSec}-${s.endSec}s plays ${s.sourceAt(s.startSec)}-${s.sourceAt(s.endSec)}s at ${s.gain}`).join(", ") || "silent";
  for (const [name, sounds, want] of [
    ["a clip plays as it is", plan([{}]), "0-10s plays 0-10s at 1"],
    ["a trimmed clip starts at its trim point", plan([{ sourceRange: range(4, 2), targetRange: range(3, 2) }]), "3-5s plays 4-6s at 1"],
    ["the sound ends with the timeline", plan([{}], (d) => { d.durationUs = 6 * US_PER_SEC; }), "0-6s plays 0-6s at 1"],
    ["half volume", plan([{ volume: 0.5 }]), "0-10s plays 0-10s at 0.5"],
    ["a muted clip is silent", plan([{ muted: true }]), "silent"],
    ["a muted track is silent", plan([{}], (d) => { d.trackControls.v1.muted = true; }), "silent"],
    ["a hidden track is silent", plan([{}], (d) => { d.trackControls.v1.hidden = true; }), "silent"],
    ["the audio track's mute leaves clips alone", plan([{}], (d) => { d.trackControls.audio.muted = true; }), "0-10s plays 0-10s at 1"],
    ["a picture has no sound", plan([{}], (d) => { d.materials.videos[0].kind = "image"; }), "silent"],
    ["double speed", plan([{ speed: 2, sourceRange: range(0, 20) }]), "0-10s plays 0-20s at 1"],
    ["a frozen clip is silent", plan([{ speed: 0.05 }]), "silent"],
    ["a V2 clip sounds over V1", plan([{}, { trackIndex: 1, sourceRange: range(7, 2), targetRange: range(5, 2) }]), "0-10s plays 0-10s at 1, 5-7s plays 7-9s at 1"],
    ["V2 has its own mute", plan([{}, { trackIndex: 1, targetRange: range(5, 2) }], (d) => { d.trackControls.v2.muted = true; }), "0-10s plays 0-10s at 1"],
    ["where clips overlap, the one on show is heard", plan([{ sourceRange: range(1, 9), targetRange: range(6, 9) }, {}]), "0-10s plays 0-10s at 1, 10-15s plays 5-10s at 1"],
    ["a transition cuts the sound at the cut", plan([{}, { targetRange: range(10, 10), transitionIn: { kind: TRANSITION_KINDS[1], durationUs: US_PER_SEC } }]), "0-10s plays 0-10s at 1, 10-20s plays 0-10s at 1"],
    // What "Extract Audio to Track" leaves behind: the clip muted and its sound on the audio track
    ["an extracted clip is not mixed twice", plan([{ muted: true }, { targetRange: range(10, 10) }], (d) => { d.audioSegments.push(createDefaultAudioSegment("x", "audio-ext-1", 10 * US_PER_SEC)); }), "10-20s plays 0-10s at 1"],
  ] as Array<[string, ClipSound[], string]>) check(`clip sound: ${name}`, tell(sounds) === want, tell(sounds));

  const ramp = { ...fixture().videoSegments[0], id: "c0", speedCurve: "xenoz-twixtor" as const };
  const ramped = plan([ramp]);
  const at = (sec: number) => evaluateSpeedCurve(ramp, sec * US_PER_SEC);
  const quiet = Array.from({ length: 1000 }, (_, i) => i / 100).filter((sec) => !ramped.some((s) => sec >= s.startSec && sec < s.endSec));
  check("clip sound: a speed graph is silent only while it nearly stands still", ramped.length === 2 && quiet.length > 200 && quiet.every((sec) => at(sec).instantaneousRate < MIN_PLAY_RATE), tell(ramped));
  check("clip sound: a speed graph's sound stays with the picture", ramped.every((s) => [0, 0.5, 1].every((u) => { const sec = s.startSec + u * (s.endSec - s.startSec); return Math.abs(s.sourceAt(sec) - at(sec).sourceSec) < 1e-6; })), tell(ramped));

  const tone = (hz: number, sec: number, rate = SOUND_RATE) => Float32Array.from({ length: sec * rate }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
  const measure = (sound: Float32Array, from: number, to: number) => {
    const part = sound.subarray(from * SOUND_RATE, to * SOUND_RATE);
    return { hz: part.filter((v, i) => i > 0 && part[i - 1] < 0 && v >= 0).length / (to - from), level: Math.sqrt((2 * part.reduce((n, v) => n + v * v, 0)) / part.length) };
  };
  const source = [tone(440, 20)];
  for (const [name, clip, gain] of [["at double speed", { speed: 2 }, 1], ["at half speed and half volume", { speed: 0.5, volume: 0.5 }, 0.5]] as Array<[string, Partial<VideoSegment>, number]>) {
    const { hz, level } = measure(stretchSound(source, 0, plan([clip])[0])[0], 1, 9);
    check(`clip sound: 440 Hz stays 440 Hz ${name}`, Math.abs(hz - 440) < 2 && Math.abs(level - gain) < 0.03 * gain, `${hz} Hz, level ${level.toFixed(3)}`);
  }
  const whole = stretchSound(source, 0, plan([{}])[0])[0];
  const halves = new Float32Array(whole.length);
  for (const s of plan([{ targetRange: range(0, 4) }, { sourceRange: range(4, 6), targetRange: range(4, 6) }])) stretchSound(source, 0, s)[0].forEach((v, i) => { halves[Math.round(s.startSec * SOUND_RATE) + i] += v; });
  check("clip sound: a split clip sounds like the whole one", halves.every((v, i) => Math.abs(v - whole[i]) < 1e-5));
  const [got, want] = [toSoundRate(tone(5000, 1, 44_100), 44_100), tone(5000, 1)];
  const off = want.reduce((worst, v, i) => (i < 100 || i > want.length - 100 ? worst : Math.max(worst, Math.abs(v - got[i]))), 0);
  check("clip sound: 44.1 kHz keeps its pitch and level at 48 kHz", got.length === want.length && off < 0.002, `${got.length} samples, off by ${off}`);
}

// ---- cutting a clip ----
{
  const draft = fixture();
  const us = (sec: number) => Math.round(sec * US_PER_SEC);
  const whole: VideoSegment = {
    ...draft.videoSegments[0],
    animIn: "zoom-in", animOut: "fade-out", keyframeInterpolation: "spline",
    keyframes: [[0, 1, 0], [3, 1.5, 0.2], [4.6, 1.1, -0.1], [9, 1.3, 0.3]].map(([at, scale, xOffset]) => ({ id: `k${at}`, offsetUs: us(at), scale, xOffset, yOffset: 0, rotationDeg: 0, opacity: 1 })),
    lutKeys: Object.entries({ 0: "a", 1: "b", 3.5: "b", 4.5: "c", 6: "c", 7: "d" }).map(([at, lutId]) => ({ offsetUs: us(Number(at)), lutId })).sort((a, b) => a.offsetUs - b.offsetUs),
    speedCurve: "custom", speedGraph: [{ u: 0, rate: 0.2, ease: [0.87, 0, 0.13, 1] }, { u: 1, rate: 4 }],
    cornerPin: { border: 8, keys: [{ at: 6, quad: [0, 0, 1, 0, 1, 1, 0, 1] }] },
    mask: {
      kind: "path", bgMode: MASK_BG_MODES[0], rimGlow: 0, rimColor: "#ffffff", feather: 0, revealOriginalAtSec: 4.7,
      pathKeyframes: [1, 8].map((at) => ({ offsetUs: us(at), points: [{ x: at / 10, y: 0.2 }, { x: 0.9, y: 0.5 }, { x: 0.4, y: at / 10 }] })),
    },
  };
  draft.videoSegments[0] = whole;
  const look = (clip: VideoSegment, sec: number) => {
    const local = us(sec) - clip.targetRange.startUs;
    const { lutId, nextLutId, lutMix = 0 } = tablesAt(clip.lutKeys!, local);
    const outline = evaluateMaskPath(clip.mask!.pathKeyframes!, local).flatMap((p) => [p.x, p.y]);
    const moments = [clip.mask!.revealOriginalAtSec!, clip.cornerPin!.keys[0].at].map((at) => local / US_PER_SEC - at);
    return { tables: `${lutId} ${nextLutId}`, values: [...Object.values(evaluateSegmentTransform(clip, us(sec))), lutMix, ...outline, ...moments], source: evaluateSpeedCurve(clip, us(sec)).sourceSec };
  };
  const partAt = (sec: number) => useEditorStore.getState().draft.videoSegments.find((s) => us(sec) < s.targetRange.startUs + s.targetRange.durationUs)!;
  useEditorStore.getState().openDraft(structuredClone(draft));
  // The first cut goes through a fade between two tables, the second one through a table that stays
  const different = [4, 5].map((cut) => {
    useEditorStore.getState().splitSegmentAt(partAt(cut).id, us(cut));
    return [0.1, 1.5, 3, 3.9, 3.99, 4, 4.3, 4.6, 4.8, 4.99, 5, 5.2, 6.5, 8, 9.9].filter((sec) => {
      const [want, got] = [look(whole, sec), look(partAt(sec), sec)];
      return got.tables !== want.tables || Math.abs(got.source - want.source) > 0.003 || got.values.some((v, i) => !(Math.abs(v - want.values[i]) < 1e-6));
    }).join(" ");
  });
  const parts = [0, 4, 5].map(partAt);
  check("a clip cut in pieces looks like the whole one at every moment", new Set(parts).size === 3 && different.join("") === "", different.join(" | "));
  const tables = parts.map((p) => p.lutKeys!.map((k) => `${k.lutId}${k.offsetUs / US_PER_SEC}`).join(" ")).join(" | ");
  check("each piece keeps all camera keys and the colour tables it still needs", parts.every((p) => p.keyframes.length === 4) && tables === "a0 b1 b3.5 c4.5 c6 d7 | b-0.5 c0.5 c2 d3 | c0 c1 d2", tables);
}

const junk = validateOps(
  [{ op: "launch_missiles" }, "nonsense", { op: "set_transitions", payload: { kind: "not-a-transition" } }, { op: "set_lut", payload: { lutId: "zyper-filmic", lutIntensity: 99 } }],
  { durationUs: 30 * US_PER_SEC }
);
check("malformed model ops are dropped or clamped", junk.ops.every((o) => o.op !== ("launch_missiles" as EditOp["op"])) && junk.errors.length >= 2 && junk.ops.every((o) => Number(o.payload.lutIntensity ?? 0) <= 1), JSON.stringify(junk));

/** The export pauses while it calculates a long clip, and that must not be heard */
async function soundInPieces() {
  const song = Float32Array.from({ length: 10 * 44_100 }, (_, i) => Math.sin(i / 7) * 0.5 + Math.sin(i / 90) * 0.4);
  const clip: ClipSound = { materialId: "m", startSec: 0.5, endSec: 6.5, gain: 1, sourceAt: (sec) => (sec - 0.5) * 1.3 };
  const whole = stretchSound([toSoundRate(song, 44_100)], 0, clip)[0];
  const shares: number[] = [];
  const cancel = new AbortController();
  const source = [await inPieces(rateSteps(song, 44_100), cancel.signal, (share) => shares.push(share))];
  const [pieces] = await inPieces(stretchSteps(source, 0, clip, [new Float32Array(stretchLength(clip))]), cancel.signal);
  check("clip sound: calculated in pieces it stays the same", shares.length > 1 && pieces.length === whole.length && pieces.every((v, i) => v === whole[i]), `${shares.length} pauses`);
  const stopped = inPieces(rateSteps(song, 44_100), cancel.signal).then(() => "finished", (err: Error) => err.name);
  cancel.abort();
  check("clip sound: Cancel stops the calculation", (await stopped) === "AbortError", await stopped);
}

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

/** Floating screens and app cards, the pieces of an ad */
function adPieces() {
  const flight = [{ at: 1, look_at: [0.2, 0.9], scale: 2, ease: "snap" }, { at: 0, x: 160, turn: -30 }, { at: 2, x: 50 }] as never;
  let draft = setClips(fixture(), [{ id: "seg-0", screen: { look: "window", backdrop: ["#ffffff", "#e3e6ef"], keys: flight } }], false);
  const keys = draft.videoSegments[0].screen!.keys;
  check("a screen keeps what a key leaves out", keys.map((k) => [k.at, k.x, k.turn, k.scale, k.lookY, k.ease ?? "-"].join()).join(" ") === "0,160,-30,0.8,0.5,- 1,160,-30,2,0.9,snap 2,50,-30,2,0.9,-", JSON.stringify(keys));
  const pose = screenPoseAt(keys, 1.5);
  check("a screen flies from key to key", pose.x === 105 && pose.lookX === 0.2 && screenPoseAt(keys, -1).x === 160 && screenPoseAt(keys, 9).x === 50, JSON.stringify(pose));
  const flat = screenCorners({ ...keys[0], x: 50, turn: 0, scale: 1 }, [1280, 720], 1280, 720).flat().map(Math.round).join();
  check("a screen without a turn fills the frame exactly", flat === "0,0,1,1280,0,1,1280,720,1,0,720,1", flat);
  const turned = screenCorners({ ...keys[0], x: 50, turn: 30, scale: 1 }, [1280, 720], 1280, 720);
  check("a turned screen has perspective", Math.abs(turned[0][1] - turned[1][1]) > 40 && turned.every((c) => c.every(Number.isFinite)), JSON.stringify(turned));
  draft = setOverlays(draft, [], [{ id: "ask", kind: "ui-card", start: 1, duration: 2, label: "Hi", ui: { look: "prompt", type: [0.2, 1], press: 1.3 } }, { id: "log", kind: "ui-card", start: 1, duration: 2, ui: { look: "chat", lines: [{ text: "Done ✓", at: 0.5 }] } }], false);
  const opened = readProjectFile({ format: "menocuts-project", version: 1, draft, media: [], fonts: [], luts: [] }).project.draft;
  check("screens and app cards survive a project file", JSON.stringify(opened.videoSegments[0].screen) === JSON.stringify(draft.videoSegments[0].screen) && JSON.stringify(opened.stickers.map((s) => s.ui)) === JSON.stringify(draft.stickers.map((s) => s.ui)), JSON.stringify(opened.videoSegments[0].screen));
  const broken = structuredClone(draft) as unknown as { videoSegments: Array<Record<string, unknown>>; stickers: Array<Record<string, unknown>> };
  broken.videoSegments[0].screen = { look: "tv", keys: [] };
  broken.stickers[0].ui = { look: "chat", lines: [{ text: 5 }] };
  const cleaned = readProjectFile({ format: "menocuts-project", version: 1, draft: broken, media: [], fonts: [], luts: [] }).project.draft;
  check("broken screens and app cards are left out", !cleaned.videoSegments[0].screen && !cleaned.stickers[0].ui);
  const said = (edit: () => unknown) => { try { edit(); return ""; } catch (e) { return String(e); } };
  check("a card without a look, and a backdrop on V2, are refused with a reason",
    /needs `ui`/.test(said(() => setOverlays(draft, [], [{ kind: "ui-card", start: 0 }], false))) &&
    /V1 only/.test(said(() => setClips(draft, [{ id: "v2", media: "mat-1", track: "V2", start: 0, duration: 1, screen: { look: "card", backdrop: ["#000000", "#000000"], keys: [{ at: 0 }] } }], false))));
  check("sound effects are known by name", builtInSounds([{ media: "sfx:whoosh" }, { media: "Song" }]).join() === "whoosh" && /sfx:click/.test(said(() => builtInSounds([{ media: "sfx:boing" }]))));
  const twice = setSounds(draft, [{ id: "one", media: "song", start: 0, duration: 20 }, { id: "two", media: "song", start: 0, source_start: 4, duration: 20 }], true);
  check("a song that plays twice at once is reported", warnings(twice, () => true).some((w) => /plays twice/.test(w)) && !warnings(setSounds(twice, [{ id: "one", media: "song", start: 0, duration: 20 }], true), () => true).some((w) => /plays twice/.test(w)));
  const wiped = setClips(draft, [{ id: "seg-0", screen: { look: "card", edge: "#fe2f30", keys: [{ at: 0, show: [0, 0] }, { at: 1, show: [0, 1], ease: "linear" }, { at: 2 }] } }], false);
  const wipe = wiped.videoSegments[0].screen!.keys;
  check("a screen can be wiped in, and stays there", screenPoseAt(wipe, 0.5).right === 0.5 && screenPoseAt(wipe, 1.5).right === 1 && screenPoseAt(wipe, 0.5).left === 0 && screenPoseAt(keys, 0.5).right === undefined, JSON.stringify(wipe));
  const list = setOverlays(draft, [], [{ id: "todo", kind: "ui-card", start: 0, duration: 3, ui: { look: "tasks", lines: [{ text: "Listening", at: 0, done: 1 }] } }, { id: "line", kind: "ui-card", start: 0, duration: 3, ui: { look: "timeline", cuts: [0, 0.4, 1], levels: [0.2, 1], land: [0, 1], play: [1, 3], layers: [{ text: "Glow", at: 1, color: "#8b5cf6" }] } }], false);
  const reopened = readProjectFile({ format: "menocuts-project", version: 1, draft: { ...list, videoSegments: wiped.videoSegments }, media: [], fonts: [], luts: [] }).project.draft;
  check("to-do lists, timelines and wipes survive a project file", JSON.stringify(reopened.stickers.map((x) => x.ui)) === JSON.stringify(list.stickers.map((x) => x.ui)) && JSON.stringify(reopened.videoSegments[0].screen) === JSON.stringify(wiped.videoSegments[0].screen), JSON.stringify(reopened.stickers.map((x) => x.ui)));
  check("a clip can leave its screen", !setClips(draft, [{ id: "seg-0", remove: ["screen"] }], false).videoSegments[0].screen);
}

/** When a model has no requests left, the next one answers */
async function modelsInTurn() {
  const draft = fixture();
  const good = JSON.stringify({ ops: [{ op: "set_lut", summary: "Look", payload: { lutId: "zyper-filmic" } }] });
  const asked: string[] = [];
  let gemini: () => Response = () => new Response("{}", { status: 429 });
  let nvidia: (model: string) => Response = () => new Response(JSON.stringify({ choices: [{ message: { content: good } }] }));
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const model = String(url).includes("googleapis") ? "gemini" : (JSON.parse(String(init.body)).model as string);
    asked.push(model);
    return model === "gemini" ? gemini() : nvidia(model);
  }) as typeof fetch;
  const env = { GEMINI_API_KEY: "secret-g", NVIDIA_API_KEY: "secret-n", NVIDIA_MODEL: "one, two" };
  const ask = async () => {
    asked.length = 0;
    return runDirector({ prompt: "x", context: buildDirectorContext(draft, "x", [], []), env, fetchImpl });
  };
  const first = await ask();
  check("AI: NVIDIA answers when Gemini is out of requests", first.mode === "llm-api" && first.model === "one" && asked.join() === "gemini,one" && !!first.passed?.[0].includes("out of requests"), JSON.stringify([asked, first.passed]));
  await ask();
  check("AI: a model without requests is not asked first for a while", asked.join() === "one", asked.join());
  nvidia = (model) => (model === "one" ? new Response("{}", { status: 404 }) : new Response("{}", { status: 429 }));
  gemini = () => new Response("{}", { status: 500 });
  const none = await ask();
  check("AI: with every model down the simple planner takes over", none.mode === "fallback-local" && none.passed?.length === 3, JSON.stringify([asked, none]));
  check("AI: no key shows up in an answer", !JSON.stringify([first, none]).includes("secret"));
}

async function projectFiles() {
  const draft = fixture();
  const lut = { id: "cube:My look", name: "My look", size: 5, category: "Custom .cube", description: "", data: new Uint8Array(5 ** 3 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 37) % 256)) };
  draft.colorGrade.lutId = lut.id;
  draft.materials.videos[0].objectUrl = "blob:http://localhost/abc";
  draft.materials.videos[0].thumbnailUrl = "data:image/jpeg;base64,AAAA";
  draft.captions = [{ id: "t", startUs: 0, durationUs: 1e6, style: "metal-3d", yPercent: 50, fontSizePx: 40, words: [], font: "Big Font" } as unknown as DraftDocument["captions"][number]];
  const media = [{ id: draft.materials.videos[0].id, file: "raw.mp4", size: 10, print: "a-1" }];
  const written = await toProjectFile(draft, media, [lut, { ...lut, id: "cube:Not used" }]);
  const text = JSON.stringify(written);
  const { project, notes } = readProjectFile(text);
  check("a project file gives the same edit back", JSON.stringify(project.draft) === JSON.stringify(portableDraft(draft)) && !notes.length && JSON.stringify(project.media) === JSON.stringify(media), notes.join("; "));
  check("a project file holds no page addresses or previews", !/blob:|data:image/.test(text));
  check("a project file names its fonts and used colour tables", project.fonts.map((f) => f.name).join() === "Big Font" && project.luts.map((l) => l.id).join() === lut.id);
  const table = await unpackLut(project.luts[0]);
  check("a colour table survives the file unchanged", table !== null && table.data!.every((v, i) => v === lut.data[i]) && table.data!.length === lut.data.length);
  check("a damaged colour table is refused", (await unpackLut({ ...(await packLut(lut)), size: 6 })) === null && (await unpackLut({ id: "x", name: "x", size: 5, data: "%%%" })) === null);
  const onClips = fixture();
  onClips.videoSegments[0].lutOverride = lut.id;
  onClips.videoSegments[1].lutKeys = [{ offsetUs: 0, lutId: "cube:Hit" }];
  const along = (await toProjectFile(onClips, media, [lut, { ...lut, id: "cube:Hit" }, { ...lut, id: "cube:Not used" }])).luts.map((l) => l.id).join();
  check("a colour table that only one clip uses goes along", along === `${lut.id},cube:Hit`, along);
  const voice = new Uint8Array(20_000).map((_, i) => i * 7);
  const [chosen, recorded] = readProjectFile(JSON.stringify({ ...written, media: [...media, { id: "vo-1", file: "vo-1.webm", size: voice.length, print: "", data: toBase64(voice) }] })).project.media;
  check("a recording comes back out of the project file", !isMadeHere(chosen) && isMadeHere(recorded) && fromBase64(recorded.data!)!.join() === voice.join() && fromBase64("%%%") === null);

  const old = readProjectFile({ format: "menocuts-agent-project", version: 1, draft: { ...draft, materials: { videos: [], audios: [] } }, files: { [media[0].id]: "D:\\clips\\raw.mp4" }, luts: { "cube:My look": "D:\\clips\\My look.cube" }, fonts: { "Big Font": "D:\\Big Font.ttf" } }).project;
  check("project files from older agents still open", old.media[0].file === "raw.mp4" && old.media[0].path === "D:\\clips\\raw.mp4" && old.luts[0].path!.endsWith(".cube") && old.fonts[0].path!.endsWith(".ttf") && old.draft.videoSegments.length === draft.videoSegments.length);

  const refuses = (content: unknown, why: RegExp) => {
    try {
      readProjectFile(content);
      return false;
    } catch (err) {
      return why.test(String(err));
    }
  };
  check("files that are no project are refused", ["", "{", "[]", '{"a":1}', null].every((c) => refuses(c, /not a menoCuts project/)) && refuses({ ...written, draft: 5 }, /no edit/) && refuses({ ...written, version: 2 }, /newer menoCuts/));
  const damaged = readProjectFile({
    ...written,
    draft: {
      ...draft, fps: "fast", colorGrade: { ...draft.colorGrade, contrast: "much" },
      videoSegments: [...draft.videoSegments, { id: "broken" }, { ...draft.videoSegments[0], id: "odd", scale: null, trackIndex: 9, transitionIn: { kind: "from-the-future", durationUs: 5 } }],
      effects: [{ id: "e", kind: "from-the-future", startUs: 0, durationUs: 5 }],
      materials: { ...draft.materials, videos: [{ ...draft.materials.videos[0], objectUrl: "https://example.com/tracker.mp4" }, { ...draft.materials.videos[0], id: "far", objectUrl: "//example.com/a.mp4" }] },
    },
  });
  const odd = damaged.project.draft.videoSegments.at(-1)!;
  check("a damaged project opens with what is usable", damaged.project.draft.fps === 30 && damaged.project.draft.colorGrade.contrast === 0 && odd.scale === 1 && odd.trackIndex === 0 && odd.transitionIn.kind === "none" && damaged.project.draft.videoSegments.length === draft.videoSegments.length + 1 && !damaged.project.draft.effects.length, JSON.stringify(odd));
  check("it says what was left out", damaged.notes.length === 3 && damaged.notes.some((n) => /1 clip could not/.test(n)) && damaged.notes.some((n) => /effect from-the-future/.test(n)), damaged.notes.join("; "));
  check("a project cannot load media from another site", !/example\.com/.test(JSON.stringify(damaged.project)));
  // Each of these stopped the preview or the whole page before
  const risky = readProjectFile({
    ...written,
    draft: {
      ...draft, durationUs: 1e300,
      videoSegments: [{ ...draft.videoSegments[0], keyframes: [null, { offsetUs: 0, scale: "big" }], cornerPin: {}, speedGraph: [null] }, { ...draft.videoSegments[0], id: "far", targetRange: { startUs: 1e300, durationUs: 1 } }],
      captions: [{ ...draft.captions[0], words: [null], pop: {} }],
      materials: {
        videos: ["/\\example.com/a.mp4", "/\t/example.com/a.mp4", "/xenoz-assets/a.mp4"].map((objectUrl, i) => ({ ...draft.materials.videos[0], id: `v${i}`, objectUrl })),
        audios: [{ id: "s", name: "s", durationUs: 1, beatMap: {} }],
      },
    },
  });
  const { videoSegments: [left, ...far], captions: [title], materials, durationUs } = risky.project.draft;
  check(
    "a damaged project cannot stop the drawing",
    JSON.stringify(left.keyframes.map((k) => k.scale)) === "[1]" && !left.cornerPin && !left.speedGraph && !far.length && !title.words.length && !title.pop && !materials.audios.length &&
      durationUs === 30 * US_PER_SEC && materials.videos.map((m) => m.objectUrl ?? "").join() === ",,/xenoz-assets/a.mp4" && risky.notes.some((n) => /settings could not be read/.test(n)),
    JSON.stringify([left.keyframes, left.cornerPin, left.speedGraph, far, title, materials.audios, durationUs, materials.videos.map((m) => m.objectUrl), risky.notes])
  );

  const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 31) >> 3);
  const print = (change?: number) => {
    const copy = bytes.slice();
    if (change !== undefined) copy[change] ^= 1;
    return mediaPrint(new Blob([copy]));
  };
  const prints = await Promise.all([print(), print(), print(5), print(700_000), print(1.5 * 1024 * 1024), print(bytes.length - 5), mediaPrint(new Blob([bytes.subarray(1)])), mediaPrint(new Blob([])), mediaPrint(new Blob([bytes.subarray(0, 9)]))]);
  check("a media fingerprint knows a file again and tells changed ones apart", prints[0] === prints[1] && new Set(prints).size === prints.length - 1, prints.join(" "));
  const parts: number[][] = [];
  const film = { size: 5e9, slice: (from: number, to: number) => { parts.push([from, to]); return new Blob([new Uint8Array(to - from)]); } } as unknown as Blob;
  await mediaPrint(film);
  check("a very large file is read in parts, from its first to its last byte", parts.length === 64 && parts[0][0] === 0 && parts[63][1] === film.size && parts.every(([from, to], i) => to - from < 1e6 && (!i || from > parts[i - 1][1])), parts.join(" "));

  const want = [{ id: "a", file: "Raw.mp4", size: 10, print: "p1" }, { id: "b", file: "Raw.mp4", size: 10, print: "p1" }, { id: "c", file: "song.wav", size: 5, print: "p2" }, { id: "d", file: "old.png", size: 0, print: "" }, { id: "e", file: "gone.mp4", size: 1, print: "p9" }];
  const have = [{ file: "song.wav", size: 6, print: "p3" }, { file: "renamed.mp4", size: 10, print: "p1" }, { file: "OLD.png", size: 77, print: "p4" }];
  check("media is found by content first, then by name", JSON.stringify(matchMedia(want, have)) === JSON.stringify([
    { id: "a", index: 1, same: true }, { id: "b", index: 1, same: true }, { id: "c", index: 0, same: false }, { id: "d", index: 2, same: true },
  ]), JSON.stringify(matchMedia(want, have)));
  const cameras = [{ id: "a", file: "C0001.MP4", size: 10, print: "p1" }, { id: "b", file: "C0001.MP4", size: 11, print: "p2" }];
  const found = [[10, "p1"], [11, "p3"], [12, "p3"]].map(([size, seen]) => matchMedia(cameras, [{ file: "C0001.MP4", size: Number(size), print: String(seen) }]).map((m) => m.id + m.same).join()).join(" | ");
  check("two files of the same name are never mixed up", found === "atrue | bfalse | ", found);

  const shown = fixture();
  const image = (id: string) => ({ ...shown.materials.videos[0], id, kind: "image" as const });
  shown.materials.videos.push(image("logo"), image("freeze-1"), { ...shown.materials.videos[0], id: "spare" });
  shown.stickers = [{ id: "s", kind: "picture", startUs: 0, durationUs: 1e6 } as DraftDocument["stickers"][number]];
  shown.activeAudioId = "removed song";
  check("only media the edit shows or plays is asked for", usedMedia(shown).join() === "mat-1,mat-2,mat-3,logo,song", usedMedia(shown).join());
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
  await soundInPieces();
  await placeholders();
  await modelsInTurn();
  adPieces();
  await projectFiles();
  if (opts.llm) await llm(opts.url ?? "http://localhost:3121").catch((e) => check("LLM mode answered", false, String(e)));
  console.log(failures ? `${failures} engine check(s) failed` : "all engine checks passed");
  process.exitCode = failures ? 1 : 0;
})();
