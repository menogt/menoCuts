/**
 * The one place that decides what a timeline frame is made of. Live preview and offline
 * export both drive `composeFrame`; they differ only in how a video frame is fetched.
 */

import { computeBeatPulse } from "@/engine/audioEngine";
import { renderKineticCaptions } from "@/engine/captions";
import type { CameraShutter, RenderFrameInput } from "@/engine/compositor";
import { renderDemoScene } from "@/engine/demoFootage";
import { compositeMaskedSubject, drawCroppedToContext, drawMaskBackdrop } from "@/engine/masking";
import { evaluateMotionRig } from "@/engine/motionRig";
import { evaluateSegmentTransform, isBehindSubjectSticker, renderStickers } from "@/engine/overlays";
import { evaluateSpeedCurve } from "@/engine/speedCurves";
import {
  US_PER_SEC,
  type ClipMaskSpec,
  type DraftDocument,
  type KineticCaptionClip,
  type StickerOverlay,
  type TransitionKind,
  type TransitionParams,
  type VideoSegment,
} from "@/engine/types";
import { drawNightSky, drawPinnedCard } from "@/engine/tealStudio";
import { mediaRuntime, type MediaFrame } from "./mediaRuntime";

export interface VideoRequest {
  materialId: string;
  sec: number;
  /** Source seconds per timeline second; negative while a handle is mirrored */
  rate: number;
  owner: string;
  volume: number;
  muted: boolean;
  /** Source span this clip shows; live playback must not drift outside it into another shot */
  range: [number, number];
}

export interface ScratchCanvases {
  to: HTMLCanvasElement;
  from: HTMLCanvasElement;
  text: HTMLCanvasElement;
  occluder: HTMLCanvasElement;
  cutout: HTMLCanvasElement;
  alpha: HTMLCanvasElement;
}

export interface FrameSettings {
  width: number;
  height: number;
  captionsEnabled: boolean;
  motionBlur: boolean;
}

type FrameGen<T> = Generator<VideoRequest, T, MediaFrame | null>;

export function createScratchCanvases(): ScratchCanvases {
  const make = () => document.createElement("canvas");
  return { to: make(), from: make(), text: make(), occluder: make(), cutout: make(), alpha: make() };
}

export function driveSync<T>(gen: FrameGen<T>, fetch: (r: VideoRequest) => MediaFrame | null): T {
  let step = gen.next();
  while (!step.done) step = gen.next(fetch(step.value));
  return step.value;
}

export async function driveAsync<T>(
  gen: FrameGen<T>,
  fetch: (r: VideoRequest) => Promise<MediaFrame | null>
): Promise<T> {
  let step = gen.next();
  while (!step.done) step = gen.next(await fetch(step.value));
  return step.value;
}

export interface FramePlan {
  main: VideoSegment | null;
  overlay: VideoSegment | null;
  /** Incoming side (or the only clip outside a transition) */
  to: VideoSegment | null;
  /** Outgoing side, only during a transition */
  from: VideoSegment | null;
  next: VideoSegment | null;
  transitionKind: TransitionKind;
  transitionProgress: number;
  transitionParams?: TransitionParams;
}

const contains = (s: VideoSegment, us: number) =>
  us >= s.targetRange.startUs && us < s.targetRange.startUs + s.targetRange.durationUs;

/** Transitions straddle the cut: [cut - half, cut) is progress 0..0.5, [cut, cut + half) is 0.5..1 */
export function planFrame(draft: DraftDocument, playUs: number): FramePlan {
  const v1 = draft.videoSegments
    .filter((s) => s.trackIndex === 0)
    .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  const idx = v1.findIndex((s) => contains(s, playUs));
  const main = idx >= 0 ? v1[idx] : null;
  const next = idx >= 0 ? (v1[idx + 1] ?? null) : null;
  const plan: FramePlan = {
    main,
    overlay: draft.videoSegments.find((s) => s.trackIndex === 1 && contains(s, playUs)) ?? null,
    to: main,
    from: null,
    next,
    transitionKind: main?.transitionIn.kind ?? "none",
    transitionProgress: 1,
    transitionParams: main?.transitionIn.params,
  };
  if (!main) return plan;

  const nextDur = next && next.transitionIn.kind !== "none" ? next.transitionIn.durationUs : 0;
  const nextHalf = Math.round(nextDur * 0.5);
  const toCut = next ? next.targetRange.startUs - playUs : Infinity;
  const curDur = idx > 0 && main.transitionIn.kind !== "none" ? main.transitionIn.durationUs : 0;
  const into = playUs - main.targetRange.startUs;

  if (next && nextDur > 0 && toCut > 0 && toCut <= nextHalf) {
    plan.from = main;
    plan.to = next;
    plan.transitionKind = next.transitionIn.kind;
    plan.transitionProgress = (nextHalf - toCut) / nextDur;
    plan.transitionParams = next.transitionIn.params;
  } else if (curDur > 0 && into < Math.round(curDur * 0.5)) {
    plan.from = v1[idx - 1];
    plan.transitionProgress = 0.5 + into / curDur;
  }
  return plan;
}

/** Ping-pong a time back into [lo, hi] */
function mirrorTime(sec: number, lo: number, hi: number): { sec: number; dir: 1 | -1 } {
  const span = hi - lo;
  const m = (((sec - lo) % (2 * span)) + 2 * span) % (2 * span);
  return m <= span ? { sec: lo + m, dir: 1 } : { sec: lo + 2 * span - m, dir: -1 };
}

/**
 * Source time at `playUs`, including transition handles outside the clip's own range.
 *
 * Handles bounce off the clip's trim points instead of running past them: AMV sources are
 * usually compilations, so the footage beyond a trim is a different shot.
 */
export function sampleSource(
  seg: VideoSegment,
  playUs: number,
  mediaDurSec: number
): { sec: number; rate: number; range: [number, number] } {
  const start = seg.targetRange.startUs;
  const end = start + seg.targetRange.durationUs;
  const max = Number.isFinite(mediaDurSec) ? mediaDurSec - 0.02 : Infinity;
  let lo = Math.min(max, evaluateSpeedCurve(seg, start).sourceSec);
  let hi = Math.min(max, evaluateSpeedCurve(seg, end).sourceSec);
  if (hi - lo < 0.05) [lo, hi] = [0, max];
  if (contains(seg, playUs)) {
    const r = evaluateSpeedCurve(seg, playUs);
    return { sec: r.sourceSec, rate: r.instantaneousRate, range: [lo, hi] };
  }
  const edgeUs = playUs < start ? start : end;
  // Extrapolated here because evaluateSpeedCurve floors at 0, which would freeze a head handle
  const edge = evaluateSpeedCurve(seg, edgeUs);
  const linear = edge.sourceSec + ((playUs - edgeUs) / US_PER_SEC) * edge.instantaneousRate;
  if (!Number.isFinite(max)) return { sec: linear, rate: edge.instantaneousRate, range: [lo, hi] };
  const m = mirrorTime(linear, lo, hi);
  return { sec: m.sec, rate: edge.instantaneousRate * m.dir, range: [lo, hi] };
}

/** Masks that leave a foreground cutout which things can sit behind */
function subjectMask(seg: VideoSegment): ClipMaskSpec | null {
  const mask = seg.mask;
  return mask && mask.kind !== "none" && mask.kind !== "feet-lighting" ? mask : null;
}

interface BehindItems {
  stickers: StickerOverlay[];
  captions: KineticCaptionClip[];
  timeUs: (item: { startUs: number; durationUs: number }) => number;
}

/** Behind-subject items belonging to one side of the frame */
function behindItemsFor(
  draft: DraftDocument,
  seg: VideoSegment | null,
  playUs: number,
  settings: FrameSettings,
  tucksCursor: boolean
): BehindItems {
  const segStart = seg?.targetRange.startUs ?? 0;
  const segEnd = seg ? segStart + seg.targetRange.durationUs : Infinity;
  const activeAt = (i: { startUs: number; durationUs: number }, t: number) =>
    t >= i.startUs && t <= i.startUs + i.durationUs;
  // A handle shows the item as it stands at the clip's edge if it isn't active right now
  const timeUs = (i: { startUs: number; durationUs: number }) =>
    activeAt(i, playUs) ? playUs : Math.max(segStart, Math.min(segEnd - 1, playUs));
  const belongs = (i: { startUs: number; durationUs: number }) =>
    i.startUs < segEnd && i.startUs + i.durationUs > segStart && activeAt(i, timeUs(i));
  return {
    stickers: draft.trackControls.stickers.hidden
      ? []
      : draft.stickers.filter((s) => isBehindSubjectSticker(s, tucksCursor) && belongs(s)),
    captions:
      !settings.captionsEnabled || draft.trackControls.text.hidden
        ? []
        : draft.captions.filter((c) => c.behindSubject && belongs(c)),
    timeUs,
  };
}

/** Fallback for clips without a matte: treat the dark central silhouette as foreground */
function applyDarkSubjectOcclusion(
  matte: HTMLCanvasElement,
  textCanvas: HTMLCanvasElement,
  videoCanvas: HTMLCanvasElement,
  w: number,
  h: number
): void {
  const mw = 320;
  const mh = Math.max(90, Math.round((h / Math.max(1, w)) * mw));
  if (matte.width !== mw || matte.height !== mh) {
    matte.width = mw;
    matte.height = mh;
  }
  const mctx = matte.getContext("2d", { willReadFrequently: true });
  const tctx = textCanvas.getContext("2d");
  if (!mctx || !tctx) return;
  mctx.drawImage(videoCanvas, 0, 0, mw, mh);
  const img = mctx.getImageData(0, 0, mw, mh);
  const d = img.data;
  const xMin = Math.floor(mw * 0.24);
  const xMax = Math.ceil(mw * 0.76);
  const yMin = Math.floor(mh * 0.35);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const i = (y * mw + x) * 4;
      if (y < yMin || x < xMin || x > xMax) {
        d[i + 3] = 0;
        continue;
      }
      const luma = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      // Soft alpha for crisp dark silhouette ink while bright explosion/glow shows behind text
      d[i + 3] = luma < 32 ? 245 : luma < 52 ? Math.round(((52 - luma) / 20) * 245) : 0;
    }
  }
  mctx.putImageData(img, 0, 0);
  tctx.save();
  tctx.globalCompositeOperation = "destination-out";
  tctx.drawImage(matte, 0, 0, w, h);
  tctx.restore();
}

function drawBehindItems(
  ctx: CanvasRenderingContext2D,
  draft: DraftDocument,
  items: BehindItems,
  scratch: ScratchCanvases,
  w: number,
  h: number,
  occludeByDarkness: boolean
): void {
  for (const st of items.stickers) {
    renderStickers(ctx, [st], items.timeUs(st), draft.fps, w, h);
  }
  if (items.captions.length === 0) return;
  const text = scratch.text;
  if (text.width !== w || text.height !== h) {
    text.width = w;
    text.height = h;
  }
  const tctx = text.getContext("2d");
  if (!tctx) return;
  for (const cap of items.captions) {
    renderKineticCaptions(tctx, [cap], items.timeUs(cap), w, h);
    if (occludeByDarkness) applyDarkSubjectOcclusion(scratch.occluder, text, ctx.canvas, w, h);
    ctx.drawImage(text, 0, 0);
  }
}

/** The clip's own camera can run in the shader (mirrored edges, lens bend, motion blur) when nothing else shares its canvas */
function hasShaderCamera(plan: FramePlan, seg: VideoSegment | null, playUs: number, draft: DraftDocument): seg is VideoSegment {
  if (!seg || seg.trackIndex !== 0 || seg.cornerPin || seg.window || seg.motionRig) return false;
  // A cutout over its own background moves as one picture; over another backdrop only the character moves
  if (seg.mask && seg.mask.kind !== "none" && seg.mask.bgMode !== "original" && seg.mask.bgMode !== "dim-bg") return false;
  if (!seg.mirrorEdges && !seg.motionBlur) return false;
  if (plan.overlay && !draft.trackControls.v2.hidden) return false;
  const active = (i: { startUs: number; durationUs: number }) => playUs >= i.startUs && playUs <= i.startUs + i.durationUs;
  return !draft.stickers.some((s) => isBehindSubjectSticker(s, false) && active(s)) && !draft.captions.some((c) => c.behindSubject && active(c));
}

/** The picture and its eight mirrored neighbours, for clips whose camera is drawn on the canvas */
function drawMirrored(ctx: CanvasRenderingContext2D, w: number, h: number, draw: () => void): void {
  for (const ix of [-1, 0, 1]) {
    for (const iy of [-1, 0, 1]) {
      ctx.save();
      ctx.translate(w * (ix + 0.5), h * (iy + 0.5));
      ctx.scale(ix ? -1 : 1, iy ? -1 : 1);
      ctx.translate(-w * 0.5, -h * 0.5);
      draw();
      ctx.restore();
    }
  }
}

function withTransform(
  ctx: CanvasRenderingContext2D,
  seg: VideoSegment,
  tr: ReturnType<typeof evaluateSegmentTransform>,
  w: number,
  h: number,
  draw: () => void
): void {
  ctx.save();
  ctx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
  ctx.rotate((tr.rotationDeg * Math.PI) / 180);
  ctx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
  ctx.translate(-w * 0.5, -h * 0.5);
  draw();
  ctx.restore();
}

/** The clip, cut to its window when it has one */
function* drawSegment(ctx: CanvasRenderingContext2D, ...rest: DrawArgs): FrameGen<void> {
  const [, seg] = rest;
  const [w, h] = [rest[7], rest[8]];
  if (!seg.window) return yield* paintSegment(ctx, ...rest);
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 8; i += 2) ctx.lineTo(seg.window[i] * w, seg.window[i + 1] * h);
  ctx.closePath();
  ctx.clip();
  yield* paintSegment(ctx, ...rest);
  ctx.restore();
}
type DrawArgs = Parameters<typeof paintSegment> extends [CanvasRenderingContext2D, ...infer R] ? R : never;

function* paintSegment(
  ctx: CanvasRenderingContext2D,
  draft: DraftDocument,
  seg: VideoSegment,
  playUs: number,
  trackMuted: boolean,
  audible: boolean,
  behind: BehindItems | null,
  scratch: ScratchCanvases,
  w: number,
  h: number,
  shaderCamera = false
): FrameGen<void> {
  const mat = draft.materials.videos.find((m) => m.id === seg.materialId);
  const isVideo = mat?.kind === "video";
  const { sec, rate, range } = sampleSource(seg, playUs, isVideo ? mat.durationUs / US_PER_SEC : Infinity);
  const camera = evaluateSegmentTransform(seg, playUs);
  const tr = shaderCamera ? { ...camera, scale: 1, xOffset: 0, yOffset: 0, rotationDeg: 0 } : camera;

  let frame: MediaFrame | null = null;
  if (mat && isVideo) {
    frame = yield {
      materialId: mat.id,
      sec,
      rate,
      owner: seg.id,
      volume: seg.volume ?? 1,
      muted: !audible || trackMuted || (seg.muted ?? false),
      range,
    };
  } else if (mat?.kind === "image") {
    const img = mediaRuntime.getImageElement(mat.id);
    if (img) frame = { source: img, width: img.naturalWidth || w, height: img.naturalHeight || h };
  }

  if (seg.cornerPin && frame) {
    if (seg.trackIndex === 0) drawNightSky(ctx, playUs / US_PER_SEC, w, h);
    const crop = seg.crop ?? { top: 0, bottom: 0 };
    const localSec = (playUs - seg.targetRange.startUs) / US_PER_SEC;
    drawPinnedCard(ctx, seg.cornerPin, localSec, { ...frame, top: crop.top, bottom: 1 - crop.bottom }, tr.opacity, w, h);
    return;
  }

  const mask = seg.mask && seg.mask.kind !== "none" ? seg.mask : null;
  if (mask && frame) {
    let matte: MediaFrame | null = null;
    if (mask.kind === "ai-matte" && mask.matteMaterialId) {
      const matteSec = sec + (mask.matteOffsetSec ?? 0);
      matte =
        mediaRuntime.getGeneratedMatteFrame(mask.matteMaterialId, matteSec) ??
        (yield {
          materialId: mask.matteMaterialId,
          sec: matteSec,
          rate,
          owner: `${seg.id}:matte`,
          volume: 0,
          muted: true,
          range: [range[0] + (mask.matteOffsetSec ?? 0), range[1] + (mask.matteOffsetSec ?? 0)],
        });
    }
    const rgb = frame;
    const hasCutout = subjectMask(seg) !== null && (mask.kind !== "ai-matte" || matte !== null);

    if (mask.bgMode === "dim-bg" || mask.bgMode === "original") {
      withTransform(ctx, seg, tr, w, h, () => {
        if (mask.bgMode === "dim-bg") ctx.filter = "brightness(0.76) saturate(0.92)";
        drawCroppedToContext(ctx, rgb.source, rgb.width, rgb.height, w, h, seg);
      });
    } else {
      const globalSec = playUs / US_PER_SEC;
      drawMaskBackdrop(ctx, mask.bgMode, globalSec, w, h);
      // Smoothly reveal original background once revealOriginalAtSec is crossed (e.g. cursor thumbs-up click)
      const localSec = Math.max(0, (playUs - seg.targetRange.startUs) / US_PER_SEC);
      const reveal =
        mask.revealOriginalAtSec !== undefined
          ? Math.max(0, Math.min(1, (localSec - mask.revealOriginalAtSec) / 0.14))
          : 0;
      if (reveal > 0.01) {
        withTransform(ctx, seg, tr, w, h, () => {
          ctx.globalAlpha = reveal;
          drawCroppedToContext(ctx, rgb.source, rgb.width, rgb.height, w, h, seg);
        });
      }
    }

    if (behind && hasCutout) drawBehindItems(ctx, draft, behind, scratch, w, h, false);
    compositeMaskedSubject(
      ctx,
      scratch.cutout,
      scratch.alpha,
      rgb.source,
      rgb.width,
      rgb.height,
      matte,
      seg,
      tr,
      mask,
      w,
      h,
      playUs - seg.targetRange.startUs
    );
    if (behind && !hasCutout) drawBehindItems(ctx, draft, behind, scratch, w, h, true);
    return;
  }

  withTransform(ctx, seg, tr, w, h, () => {
    ctx.globalAlpha = tr.opacity;
    if (frame) {
      const { source, width, height } = frame;
      const picture = () => drawCroppedToContext(ctx, source, width, height, w, h, seg);
      if (seg.mirrorEdges && !shaderCamera) drawMirrored(ctx, w, h, picture);
      else picture();
    } else if (mat?.kind !== "video" && mat?.kind !== "image") {
      const crop = seg.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
      if (crop.top + crop.right + crop.bottom + crop.left > 0.001) {
        ctx.beginPath();
        ctx.rect(w * crop.left, h * crop.top, w * (1 - crop.left - crop.right), h * (1 - crop.top - crop.bottom));
        ctx.clip();
      }
      renderDemoScene(ctx, mat?.demoSceneIndex ?? 0, sec, w, h);
    }
  });
  if (behind) drawBehindItems(ctx, draft, behind, scratch, w, h, true);
}

/** Draw one side (main clip + overlay track) into a scratch canvas */
function* drawSide(
  canvas: HTMLCanvasElement,
  draft: DraftDocument,
  plan: FramePlan,
  seg: VideoSegment | null,
  playUs: number,
  settings: FrameSettings,
  scratch: ScratchCanvases
): FrameGen<void> {
  const { width: w, height: h } = settings;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);

  const main = draft.trackControls.v1.hidden ? null : seg;
  const behind = behindItemsFor(draft, main, playUs, settings, Boolean(plan.main?.mask?.stickersBehindSubject));
  if (main) {
    yield* drawSegment(
      ctx,
      draft,
      main,
      playUs,
      draft.trackControls.v1.muted,
      main === plan.main,
      behind,
      scratch,
      w,
      h,
      hasShaderCamera(plan, main, playUs, draft)
    );
  } else {
    drawBehindItems(ctx, draft, behind, scratch, w, h, true);
  }
  if (plan.overlay && !draft.trackControls.v2.hidden) {
    yield* drawSegment(ctx, draft, plan.overlay, playUs, draft.trackControls.v2.muted, true, null, scratch, w, h);
  }
}

type RigUniforms = {
  transform: [number, number, number, number];
  anchor: [number, number];
  vel: [number, number, number, number];
  shutter?: CameraShutter;
};

function rigUniforms(draft: DraftDocument, plan: FramePlan, seg: VideoSegment | null, playUs: number, motionBlur: boolean): RigUniforms {
  if (hasShaderCamera(plan, seg, playUs, draft)) {
    const pose = (us: number) => {
      const t = evaluateSegmentTransform(seg, us);
      return { bend: t.bend, blur: t.blur, at: [t.xOffset, t.yOffset, t.scale, (t.rotationDeg * Math.PI) / 180] as [number, number, number, number] };
    };
    const open = pose(playUs);
    const close = pose(playUs + (motionBlur ? ((seg.motionBlur ?? 0) * US_PER_SEC) / Math.max(1, draft.fps) : 0));
    return { transform: open.at, anchor: [0.5, 0.5], vel: [0, 0, 0, 0], shutter: { transform: close.at, bend: [open.bend, close.bend], defocus: open.blur / 720 } };
  }
  const rig = seg ? evaluateMotionRig(seg, playUs) : null;
  return {
    transform: rig ? [rig.dx, rig.dy, rig.scaleMul, (rig.rotDeg * Math.PI) / 180] : [0, 0, 1, 0],
    anchor: rig ? [rig.anchorX, rig.anchorY] : [0.5, 0.5],
    vel: rig && motionBlur ? [rig.vx, rig.vy, rig.vScale, rig.vRot] : [0, 0, 0, 0],
  };
}

/** Draw both sides and return the compositor input for `playUs` */
export function* composeFrame(
  draft: DraftDocument,
  plan: FramePlan,
  playUs: number,
  settings: FrameSettings,
  scratch: ScratchCanvases
): FrameGen<RenderFrameInput> {
  yield* drawSide(scratch.to, draft, plan, plan.to, playUs, settings, scratch);
  if (plan.from) yield* drawSide(scratch.from, draft, plan, plan.from, playUs, settings, scratch);

  const activeAudio = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  const to = rigUniforms(draft, plan, plan.to, playUs, settings.motionBlur);
  const from = rigUniforms(draft, plan, plan.from, playUs, settings.motionBlur);
  const lut = plan.main?.lutOverride;

  return {
    toSource: scratch.to,
    fromSource: plan.from ? scratch.from : null,
    transitionKind: plan.transitionKind,
    transitionProgress: plan.transitionProgress,
    transitionParams: plan.transitionParams,
    timeSec: playUs / US_PER_SEC,
    beatPulse: computeBeatPulse(playUs, activeAudio?.beatMap ?? null),
    colorGrade:
      lut || plan.main?.gradeOverride
        ? { ...draft.colorGrade, ...plan.main?.gradeOverride, ...(lut ? { lutId: lut } : {}) }
        : draft.colorGrade,
    colorWheels: draft.colorWheels,
    hsl: draft.hsl,
    chromaKey: draft.chromaKey,
    activeEffects: draft.trackControls.effects.hidden
      ? []
      : draft.effects.filter((fx) => playUs >= fx.startUs && playUs <= fx.startUs + fx.durationUs),
    compareSplitX: -1,
    rigTransform: to.transform,
    rigAnchor: to.anchor,
    motionVel: to.vel,
    fromRigTransform: from.transform,
    fromRigAnchor: from.anchor,
    fromMotionVel: from.vel,
    shutter: to.shutter,
    fromShutter: from.shutter,
  };
}

/** Stickers and captions that sit above the graded picture. Behind-subject items never appear here. */
export function drawTopOverlay(
  ctx: CanvasRenderingContext2D,
  draft: DraftDocument,
  plan: FramePlan,
  playUs: number,
  settings: FrameSettings,
  textCanvas: HTMLCanvasElement
): void {
  const { width, height } = settings;
  ctx.clearRect(0, 0, width, height);
  if (!draft.trackControls.stickers.hidden) {
    const tucksCursor = Boolean(plan.main?.mask?.stickersBehindSubject);
    const top = draft.stickers.filter((s) => !isBehindSubjectSticker(s, tucksCursor));
    renderStickers(ctx, top, playUs, draft.fps, width, height);
  }
  if (settings.captionsEnabled && !draft.trackControls.text.hidden) {
    const top = draft.captions.filter((c) => !c.behindSubject);
    if (top.length === 0) return;
    if (textCanvas.width !== width || textCanvas.height !== height) {
      textCanvas.width = width;
      textCanvas.height = height;
    }
    // Captions render on their own canvas so the stickers beneath stay intact
    const tctx = textCanvas.getContext("2d");
    if (!tctx) return;
    renderKineticCaptions(tctx, top, playUs, width, height);
    ctx.drawImage(textCanvas, 0, 0);
  }
}

/** Warm up the next clip's decoders shortly before its cut (or transition) begins */
export function primeUpcoming(draft: DraftDocument, plan: FramePlan, playUs: number): void {
  const next = plan.next;
  if (!next || plan.from || plan.to !== plan.main) return;
  const lead = next.transitionIn.kind !== "none" ? next.transitionIn.durationUs * 0.5 : 0;
  const startUs = next.targetRange.startUs - lead;
  if (startUs - playUs > 1_200_000) return;
  const mat = draft.materials.videos.find((m) => m.id === next.materialId);
  if (mat?.kind !== "video") return;
  const { sec } = sampleSource(next, startUs, mat.durationUs / US_PER_SEC);
  mediaRuntime.primeVideo(mat.id, next.id, sec);
  const mask = next.mask;
  if (mask?.kind === "ai-matte" && mask.matteMaterialId && !mediaRuntime.isGeneratedMatte(mask.matteMaterialId)) {
    mediaRuntime.primeVideo(mask.matteMaterialId, `${next.id}:matte`, sec + (mask.matteOffsetSec ?? 0));
  }
}
