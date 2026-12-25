/**
 * Real pictures for the cards in the library: the same engine that draws the edit draws a small sample of every
 * effect, transition, look, sticker and caption style, on the person's own clips when there are some.
 */
import { EFFECT_CATALOG } from "@/engine/aiDirector";
import { PingPongCompositor } from "@/engine/compositor";
import { STICKER_CATALOG } from "@/engine/overlays";
import {
  createDefaultSegmentFields,
  createEmptyDraft,
  US_PER_SEC,
  type BeatMap,
  type CaptionStylePreset,
  type DraftDocument,
  type EffectKind,
  type StickerKind,
  type TransitionKind,
  type VideoMaterial,
} from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { composeFrame, createScratchCanvases, drawTopOverlay, driveSync, planFrame } from "./frameRenderer";
import { mediaRuntime } from "./mediaRuntime";

export type Sample =
  | { type: "transition"; kind: TransitionKind }
  | { type: "effect"; kind: EffectKind }
  | { type: "look"; id: string }
  | { type: "sticker"; kind: StickerKind }
  | { type: "caption"; style: CaptionStylePreset };

export const SAMPLE_WIDTH = 256;
export const SAMPLE_HEIGHT = 144;
const SETTINGS = { width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT, captionsEnabled: true, motionBlur: true };
/** One turn of a moving card */
const LOOP_US = 1.6 * US_PER_SEC;
const CUT_US = LOOP_US / 2;
const TRANSITION_US = 0.9 * US_PER_SEC;

const BEATS: BeatMap = {
  bpm: 150,
  beatsUs: [0, 1, 2, 3].map((i) => i * 0.4 * US_PER_SEC),
  downbeatsUs: [0],
  dropUs: 0,
  energyCurve: Array.from({ length: 64 }, () => 0.8),
  waveformPeaks: Array.from({ length: 160 }, (_, i) => (i % 40 < 12 ? 0.9 : 0.35)),
  gear: 1,
};

const keyOf = (s: Sample) => `${s.type}:${"kind" in s ? s.kind : "id" in s ? s.id : s.style}`;

/** Moments that may stand for a sample. With several, the one where the most happens is taken */
function momentsOf(s: Sample): number[] {
  if (s.type === "transition") return [CUT_US - TRANSITION_US * 0.14];
  if (s.type === "effect") return [0.03, 0.1, 0.26, 0.5, 0.78, 0.96].map((share) => share * LOOP_US);
  return [(s.type === "caption" ? 1.1 : 1) * US_PER_SEC];
}

const demoClip = (i: number): VideoMaterial => ({
  id: `sample-${i}`, name: "", kind: "demo-scene", demoSceneIndex: i, durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#000",
});

/** The first two clips of the project that have a picture. With only one, or none, the demo pictures help out */
function clips(): VideoMaterial[] {
  const own = useEditorStore.getState().draft.materials.videos.filter((v) => v.thumbnailUrl && v.kind !== "demo-scene").slice(0, 2);
  return own.length ? [own[0], own[1] ?? demoClip(1)] : [demoClip(0), demoClip(1)];
}

/** Changes when the cards need new pictures */
export const samplePictures = (videos: VideoMaterial[]) =>
  videos.filter((v) => v.thumbnailUrl && v.kind !== "demo-scene").slice(0, 2).map((v) => v.id).join();

const images = new Map<string, HTMLImageElement>();
async function loadImages(): Promise<void> {
  await Promise.all(
    clips().map(async (v) => {
      if (v.kind === "demo-scene" || images.has(v.id) || !v.thumbnailUrl) return;
      const img = new Image();
      img.src = v.thumbnailUrl;
      images.set(v.id, img);
      await img.decode().catch(() => images.delete(v.id));
    })
  );
}

function draftOf(s: Sample): DraftDocument {
  const [a, b] = clips();
  const clip = (m: VideoMaterial, startUs: number, durationUs: number, kind: TransitionKind = "none") => ({
    ...createDefaultSegmentFields(0),
    id: `${m.id}-${startUs}`,
    // Thumbnails are still pictures. Asked for like a video, so their place in the frame is worked out the same way
    materialId: m.id,
    fitMode: "cover" as const,
    mirrorEdges: true,
    sourceRange: { startUs: 0, durationUs },
    targetRange: { startUs, durationUs },
    speed: 1,
    transitionIn: { kind, durationUs: kind === "none" ? 0 : TRANSITION_US },
  });
  const draft = createEmptyDraft();
  const span = { startUs: 0, durationUs: LOOP_US };
  draft.durationUs = LOOP_US;
  draft.materials.videos = [a, b].map((m) => (m.kind === "demo-scene" ? m : { ...m, kind: "video" as const }));
  draft.materials.audios = [{ id: "beat", name: "", kind: "demo-synth", durationUs: LOOP_US, beatMap: BEATS }];
  draft.activeAudioId = "beat";
  draft.videoSegments =
    s.type === "transition" ? [clip(a, 0, CUT_US), clip(b, CUT_US, CUT_US, s.kind)] : [clip(s.type === "caption" || s.type === "sticker" ? b : a, 0, LOOP_US)];
  if (s.type === "look") {
    draft.colorGrade.lutId = s.id;
    draft.colorGrade.lutIntensity = 1;
  }
  if (s.type === "effect") {
    const fx = EFFECT_CATALOG.find((e) => e.kind === s.kind);
    draft.effects = [{
      ...span, id: "fx", kind: s.kind, name: "", enabled: true, zOrder: 1,
      beatReactive: fx?.defaultBeatReactive ?? false, intensity: Math.max(0.9, fx?.defaultIntensity ?? 0), speed: fx?.defaultSpeed ?? 1,
    }];
  }
  if (s.type === "sticker") {
    const st = STICKER_CATALOG.find((e) => e.kind === s.kind);
    // Small ones that live in a corner come to the middle and closer
    const small = st && (st.defaultX !== 50 || st.defaultY !== 50);
    draft.stickers = [{
      ...span, id: "st", kind: s.kind, name: "", opacity: 1, labelText: st?.defaultLabel ?? "",
      xPercent: 50, yPercent: 50, scale: (st?.defaultScale ?? 1) * (small ? 2.4 : 1),
      ...(s.kind === "ui-card" ? { scale: 1.5, ui: { look: "prompt" as const, width: 560, type: [0.1, 0.9] as [number, number], press: 1.2 }, labelText: "Cut this to the beat" } : {}),
    }];
  }
  if (s.type === "caption") {
    draft.captions = [{
      id: "cap", ...span, style: s.style, yPercent: 50, fontSizePx: s.style === "metal-3d" ? 72 : 150,
      words: ["Feel", "the", "beat"].map((text, i) => ({ text, startUs: i * 0.3 * US_PER_SEC, endUs: i === 2 ? LOOP_US : (i + 1) * 0.3 * US_PER_SEC })),
    }];
  }
  return draft;
}

let engine: { comp: PingPongCompositor; gl: HTMLCanvasElement; top: HTMLCanvasElement; scratch: ReturnType<typeof createScratchCanvases> } | null = null;
let broken = false;
function getEngine() {
  if (engine || broken) return engine;
  const make = () => Object.assign(document.createElement("canvas"), { width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT });
  try {
    const gl = make();
    engine = { gl, top: make(), scratch: createScratchCanvases(), comp: new PingPongCompositor(gl, useEditorStore.getState().luts) };
  } catch {
    // The cards then show their names only
    broken = true;
  }
  return engine;
}

/** The editor itself comes first: no samples while a video is exported */
const mayDraw = () => !mediaRuntime.isOfflineExportActive() && !document.hidden;

function draw(target: HTMLCanvasElement, draft: DraftDocument, us: number): boolean {
  const e = getEngine();
  const ctx = target.getContext("2d");
  const topCtx = e?.top.getContext("2d");
  if (!e || !ctx || !topCtx) return false;
  const look = useEditorStore.getState().luts.find((l) => l.id === draft.colorGrade.lutId);
  if (look && !registered.has(look)) {
    e.comp.registerLut(look);
    registered.add(look);
  }
  const plan = planFrame(draft, us);
  const input = driveSync(composeFrame(draft, plan, us, SETTINGS, e.scratch), (r) => {
    const img = images.get(r.materialId);
    return img ? { source: img, width: img.naturalWidth, height: img.naturalHeight } : null;
  });
  if (!e.comp.render(input)) return false;
  ctx.drawImage(e.gl, 0, 0);
  drawTopOverlay(topCtx, draft, plan, us, SETTINGS, e.scratch.text);
  ctx.drawImage(e.top, 0, 0);
  return true;
}
const registered = new WeakSet<object>();

/** A tiny copy of a picture, to compare two of them */
function tiny(from: HTMLCanvasElement): Uint8ClampedArray {
  const ctx = (tinyCtx ??= Object.assign(document.createElement("canvas"), { width: 32, height: 18 }).getContext("2d", { willReadFrequently: true })!);
  ctx.drawImage(from, 0, 0, 32, 18);
  return ctx.getImageData(0, 0, 32, 18).data;
}
let tinyCtx: CanvasRenderingContext2D | null = null;

/** How much happens in a picture, compared with the untouched one. Nearly black and nearly white ones say little */
function interest(from: HTMLCanvasElement, plain: Uint8ClampedArray): number {
  const now = tiny(from);
  let change = 0;
  let light = 0;
  for (let i = 0; i < now.length; i++) {
    if (i % 4 === 3) continue;
    change += Math.abs(now[i] - plain[i]);
    light += now[i];
  }
  light /= now.length * 0.75 * 255;
  return light < 0.05 || light > 0.85 ? change * 0.1 : change;
}

function drawPoster(target: HTMLCanvasElement, sample: Sample): boolean {
  const draft = draftOf(sample);
  const moments = momentsOf(sample);
  let best = moments[0];
  if (moments.length > 1) {
    let most = -1;
    for (const us of moments) {
      if (!draw(target, { ...draft, effects: [] }, us)) return false;
      const plain = tiny(target);
      if (!draw(target, draft, us)) return false;
      const score = interest(target, plain);
      if (score > most) [most, best] = [score, us];
    }
  }
  return draw(target, draft, best);
}

const posters = new Map<string, HTMLCanvasElement>();
let waiting: Array<{ sample: Sample; pictures: string; done: (poster: HTMLCanvasElement) => void }> = [];
let running = false;

/** One picture at a time with room to breathe, so the page never stutters while the cards fill */
async function fill(): Promise<void> {
  if (running) return;
  running = true;
  await document.fonts.ready;
  let tries = 0;
  while (waiting.length && !broken) {
    await new Promise((r) => setTimeout(r, tries ? 40 : 8));
    if (!mayDraw() || useEditorStore.getState().isPlaying) {
      tries = 5;
      continue;
    }
    await loadImages();
    const job = waiting[0];
    if (!job) break;
    const key = `${job.pictures}|${keyOf(job.sample)}`;
    let poster = posters.get(key);
    if (!poster) {
      const fresh = Object.assign(document.createElement("canvas"), { width: SAMPLE_WIDTH, height: SAMPLE_HEIGHT });
      let ok = false;
      try {
        ok = drawPoster(fresh, job.sample);
      } catch (err) {
        console.error(`No sample for ${key}`, err);
        waiting = waiting.filter((w) => w !== job);
        continue;
      }
      if (!ok) {
        // Its shader is still compiling. The others can go first
        waiting = [...waiting.filter((w) => w !== job), ...(waiting.includes(job) ? [job] : [])];
        tries++;
        continue;
      }
      posters.set(key, (poster = fresh));
    }
    tries = 0;
    waiting = waiting.filter((w) => w !== job);
    job.done(poster);
  }
  running = false;
}

/** Draws the still picture of a card as soon as there is time for it. Returns a way to cancel */
export function showPoster(target: HTMLCanvasElement, sample: Sample, pictures: string): () => void {
  const job = {
    sample,
    pictures,
    done: (poster: HTMLCanvasElement) => {
      target.getContext("2d")?.drawImage(poster, 0, 0);
      target.dataset.ready = "true";
    },
  };
  waiting.push(job);
  void fill();
  return () => {
    waiting = waiting.filter((w) => w !== job);
  };
}

/** Lets a card move until the returned function is called, then puts its still picture back */
export function playSample(target: HTMLCanvasElement, sample: Sample, pictures: string): () => void {
  const draft = draftOf(sample);
  const start = performance.now();
  let raf = 0;
  const step = (now: number) => {
    raf = requestAnimationFrame(step);
    if (!mayDraw()) return;
    try {
      if (draw(target, draft, Math.round(((now - start) * 1000) % LOOP_US))) target.dataset.ready = "true";
    } catch {
      cancelAnimationFrame(raf);
    }
  };
  raf = requestAnimationFrame(step);
  return () => {
    cancelAnimationFrame(raf);
    const poster = posters.get(`${pictures}|${keyOf(sample)}`);
    if (poster) target.getContext("2d")?.drawImage(poster, 0, 0);
  };
}
