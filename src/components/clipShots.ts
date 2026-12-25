/**
 * Small pictures from all along the footage, for the clips on the timeline. They are read one after another while
 * the editor rests, and never while something plays or a video is exported.
 */
import { CanvasSink, Input, MATROSKA, MP4, QTFF, UrlSource, WEBM } from "mediabunny";
import { renderDemoScene } from "@/engine/demoFootage";
import { US_PER_SEC, type VideoMaterial } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { mediaRuntime } from "./mediaRuntime";

const HEIGHT = 90;
const MOST = 240;

interface Strip {
  /** Seconds between two pictures */
  step: number;
  shots: Map<number, string>;
  wanted: Set<number>;
  version: number;
  unreadable?: boolean;
}

const strips = new Map<string, Strip>();
const listeners = new Set<() => void>();

const keyOf = (m: VideoMaterial) => `${m.id}|${mediaRuntime.urlOf(m.id) ?? ""}`;

export function stripOf(m: VideoMaterial): Strip {
  const key = keyOf(m);
  let strip = strips.get(key);
  if (!strip) {
    strip = { step: Math.max(0.5, m.durationUs / US_PER_SEC / MOST), shots: new Map(), wanted: new Set(), version: 0 };
    strips.set(key, strip);
  }
  return strip;
}

export function watchStrips(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The picture nearest to a moment of the footage that is there already */
export function shotAt(strip: Strip, slot: number): string | undefined {
  for (let far = 0; far <= 6; far++) {
    const shot = strip.shots.get(slot - far) ?? strip.shots.get(slot + far);
    if (shot) return shot;
  }
}

export function askForShots(m: VideoMaterial, slots: number[]): void {
  if (m.kind === "image") return;
  const strip = stripOf(m);
  if (strip.unreadable) return;
  for (const slot of slots) if (!strip.shots.has(slot)) strip.wanted.add(slot);
  if (strip.wanted.size) start();
}

const resting = () => !useEditorStore.getState().isPlaying && !mediaRuntime.isOfflineExportActive() && !document.hidden;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function keep(strip: Strip, slot: number, canvas: HTMLCanvasElement): void {
  strip.shots.set(slot, canvas.toDataURL("image/jpeg", 0.72));
  strip.wanted.delete(slot);
  strip.version++;
  listeners.forEach((l) => l());
}

async function readVideo(m: VideoMaterial, strip: Strip, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): Promise<void> {
  const url = mediaRuntime.urlOf(m.id);
  if (!url) return void strip.wanted.clear();
  const input = new Input({ source: new UrlSource(url, { getRetryDelay: () => null }), formats: [MP4, QTFF, WEBM, MATROSKA] });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error("not readable");
    const slots = [...strip.wanted].sort((a, b) => a - b);
    let i = 0;
    for await (const shot of new CanvasSink(track, { height: HEIGHT, poolSize: 2 }).canvasesAtTimestamps(slots.map((s) => s * strip.step))) {
      const slot = slots[i++];
      if (shot) {
        canvas.width = shot.canvas.width;
        canvas.height = shot.canvas.height;
        ctx.drawImage(shot.canvas, 0, 0);
        keep(strip, slot, canvas);
      } else strip.wanted.delete(slot);
      // The rest stays wanted and is read once the editor rests again
      if (!resting()) return;
      await wait(0);
    }
  } finally {
    input.dispose();
  }
}

let running = false;
function start(): void {
  if (running) return;
  running = true;
  void (async () => {
    // Whoever just dropped a clip wants to see it play first
    await wait(700);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    for (;;) {
      const materials = useEditorStore.getState().getActiveDraft().materials.videos;
      const m = materials.find((v) => strips.get(keyOf(v))?.wanted.size);
      if (!ctx || !m) break;
      if (!resting()) {
        await wait(400);
        continue;
      }
      const strip = stripOf(m);
      if (m.kind === "demo-scene") {
        canvas.width = 160;
        canvas.height = HEIGHT;
        for (const slot of [...strip.wanted]) {
          renderDemoScene(ctx, m.demoSceneIndex ?? 0, slot * strip.step, canvas.width, canvas.height);
          keep(strip, slot, canvas);
        }
      } else {
        await readVideo(m, strip, canvas, ctx).catch(() => {
          // The clip keeps the one picture it was imported with
          strip.unreadable = true;
          strip.wanted.clear();
        });
      }
    }
    running = false;
  })();
}
