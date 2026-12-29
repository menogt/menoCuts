/**
 * The one place that decides what a timeline frame is made of. Live preview and offline
 * export both drive `composeFrame`; they differ only in how a video frame is fetched.
 */

import { computeBeatPulse } from "@/engine/audioEngine";
import { renderKineticCaptions } from "@/engine/captions";
import { tablesAt } from "@/engine/colorMath";
import type { CameraShutter, FrameGrade, FrameLayer, RenderFrameInput, Warp } from "@/engine/compositor";
import { cutMoveMirror, cutMoveMotionBlur, frameGeometry, hasCutMoves } from "@/engine/cutMoves";
import { renderDemoScene } from "@/engine/demoFootage";
import { compositeMaskedSubject, drawCroppedToContext, drawMaskBackdrop, drawMirrored, fillWithMirror, pictureRect } from "@/engine/masking";
import { activeBeatMap, followed, followedCamera, followedShare, songTimeUs } from "@/engine/musicFollow";
import { evaluateMotionRig } from "@/engine/motionRig";
import { evaluateSegmentTransform, isBehindSubjectSticker, renderStickers } from "@/engine/overlays";
import { stickerPicture } from "@/engine/projectFile";
import { evaluateSpeedCurve } from "@/engine/speedCurves";
import {
  US_PER_SEC,
  type ClipMaskSpec,
  type ColorGradeParams,
  type DraftDocument,
  type KineticCaptionClip,
  type StickerOverlay,
  type TransitionKind,
  type TransitionParams,
  type VideoSegment,
} from "@/engine/types";
import { drawBackdrop, drawScreenFrame } from "@/engine/screenFrame";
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
  layer: HTMLCanvasElement;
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
  return { to: make(), from: make(), text: make(), occluder: make(), cutout: make(), alpha: make(), layer: make() };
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

interface SideItems {
  stickers: StickerOverlay[];
  captions: KineticCaptionClip[];
  /** These two stand in the shot in front of the subject */
  frontStickers: StickerOverlay[];
  frontCaptions: KineticCaptionClip[];
  timeUs: (item: { startUs: number; durationUs: number }) => number;
}

/** Items behind the subject or standing in the shot that belong to one side of the frame */
function sideItemsFor(
  draft: DraftDocument,
  seg: VideoSegment | null,
  playUs: number,
  settings: FrameSettings,
  tucksCursor: boolean
): SideItems {
  const segStart = seg?.targetRange.startUs ?? 0;
  const segEnd = seg ? segStart + seg.targetRange.durationUs : Infinity;
  const activeAt = (i: { startUs: number; durationUs: number }, t: number) =>
    t >= i.startUs && t < i.startUs + i.durationUs;
  // A handle shows the item as it stands at the clip's edge if it isn't active right now
  const timeUs = (i: { startUs: number; durationUs: number }) =>
    activeAt(i, playUs) ? playUs : Math.max(segStart, Math.min(segEnd - 1, playUs));
  const belongs = (i: { startUs: number; durationUs: number }) =>
    i.startUs < segEnd && i.startUs + i.durationUs > segStart && activeAt(i, timeUs(i));
  const stickers = draft.trackControls.stickers.hidden ? [] : draft.stickers.filter(belongs);
  const captions = !settings.captionsEnabled || draft.trackControls.text.hidden ? [] : draft.captions.filter(belongs);
  const behind = (s: StickerOverlay) => isBehindSubjectSticker(s, tucksCursor);
  return {
    stickers: stickers.filter(behind),
    captions: captions.filter((c) => c.behindSubject),
    frontStickers: stickers.filter((s) => s.inScene && !behind(s)),
    frontCaptions: captions.filter((c) => c.inScene && !c.behindSubject),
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

const textSize = (draft: DraftDocument, us: number) => (cap: KineticCaptionClip) => 1 + followed(draft, cap.follow, "size", us);

const withMusic = (draft: DraftDocument, st: StickerOverlay, us: number): StickerOverlay =>
  st.follow?.length
    ? { ...st, scale: st.scale * (1 + followed(draft, st.follow, "size", us)), opacity: st.opacity * followedShare(draft, st.follow, us) }
    : st;

const pictureOf = (draft: DraftDocument) => (st: StickerOverlay) => mediaRuntime.getImageElement(stickerPicture(draft, st) ?? "");

function drawSideItems(
  ctx: CanvasRenderingContext2D,
  draft: DraftDocument,
  items: SideItems,
  scratch: ScratchCanvases,
  w: number,
  h: number,
  occludeByDarkness: boolean,
  /** Puts what stands in the shot where the clip's picture is */
  place: (draw: () => void) => void,
  front = false
): void {
  const inPlace = (item: { inScene?: boolean }, draw: () => void) => (item.inScene ? place(draw) : draw());
  const [stickers, captions] = front ? [items.frontStickers, items.frontCaptions] : [items.stickers, items.captions];
  for (const st of stickers) {
    inPlace(st, () => renderStickers(ctx, [withMusic(draft, st, items.timeUs(st))], items.timeUs(st), draft.fps, w, h, pictureOf(draft)));
  }
  if (captions.length === 0) return;
  const text = scratch.text;
  if (text.width !== w || text.height !== h) {
    text.width = w;
    text.height = h;
  }
  const tctx = text.getContext("2d");
  if (!tctx) return;
  for (const cap of captions) {
    renderKineticCaptions(tctx, [cap], items.timeUs(cap), w, h, textSize(draft, items.timeUs(cap)));
    if (occludeByDarkness && !cap.inScene) applyDarkSubjectOcclusion(scratch.occluder, text, ctx.canvas, w, h);
    inPlace(cap, () => ctx.drawImage(text, 0, 0));
  }
}

/** Things pinned to the screen, or drawn by a rig of their own, need the clip on the canvas already in its place */
const canUseShaderCamera = (seg: VideoSegment) => !seg.cornerPin && !seg.screen && !seg.window && !seg.motionRig;

/** The V1 clip's own camera can run in the shader (mirrored edges, lens bend, motion blur) when nothing pinned to the screen shares its canvas */
function hasShaderCamera(seg: VideoSegment | null, playUs: number, draft: DraftDocument): seg is VideoSegment {
  if (!seg || seg.trackIndex !== 0 || !canUseShaderCamera(seg)) return false;
  // A cutout over its own background moves as one picture; over another backdrop only the character moves
  if (seg.mask && seg.mask.kind !== "none" && seg.mask.bgMode !== "original" && seg.mask.bgMode !== "dim-bg") return false;
  if (!seg.mirrorEdges && !seg.motionBlur && !hasCutMoves(seg)) return false;
  const pinned = (i: { startUs: number; durationUs: number; inScene?: boolean }) =>
    !i.inScene && playUs >= i.startUs && playUs < i.startUs + i.durationUs;
  return !draft.stickers.some((s) => isBehindSubjectSticker(s, false) && pinned(s)) && !draft.captions.some((c) => c.behindSubject && pinned(c));
}

/** The project's colours with the clip's own settings and tables on top, or `without` if the clip has none */
function gradeOf(draft: DraftDocument, seg: VideoSegment | null, playUs: number, without: FrameGrade): FrameGrade {
  if (!seg?.lutKeys?.length && !seg?.lutOverride && !seg?.gradeOverride) return without;
  const tables = seg.lutKeys?.length ? tablesAt(seg.lutKeys, playUs - seg.targetRange.startUs) : seg.lutOverride ? { lutId: seg.lutOverride } : {};
  return { ...draft.colorGrade, ...seg.gradeOverride, ...tables };
}

/**
 * The V2 clip as a layer of its own, with its own camera, blur and colours. Otherwise it is
 * painted into V1's picture, which only works while V1's camera is on the canvas too.
 */
function layerOf(draft: DraftDocument, plan: FramePlan, playUs: number): VideoSegment | null {
  const seg = plan.overlay;
  if (!seg || draft.trackControls.v2.hidden) return null;
  const own =
    seg.motionBlur || seg.nest || seg.gradeOverride || (seg.lutOverride && seg.lutOverride !== "none") || seg.lutKeys ||
    seg.keyframes.some((k) => k.bend || k.stretch || k.bow || k.bowX || k.blur || k.luma) || seg.follow?.some((f) => f.value === "bend" || f.value === "blur");
  return own || hasShaderCamera(plan.to, playUs, draft) || hasShaderCamera(plan.from, playUs, draft) ? seg : null;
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

let demoCanvas: HTMLCanvasElement | undefined;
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
  items: SideItems | null,
  scratch: ScratchCanvases,
  w: number,
  h: number,
  shaderCamera = false
): FrameGen<void> {
  const mat = draft.materials.videos.find((m) => m.id === seg.materialId);
  const isVideo = mat?.kind === "video";
  const { sec, rate, range } = sampleSource(seg, playUs, isVideo ? mat.durationUs / US_PER_SEC : Infinity);
  const camera = followedCamera(draft, seg, evaluateSegmentTransform(seg, playUs, draft.fps, frameGeometry(draft, seg)), playUs);
  const [shiftX, shiftY] = shaderCamera ? footageShift(draft, seg, playUs, w, h) : [0, 0];
  const tr = shaderCamera ? { ...camera, scale: 1, xOffset: shiftX, yOffset: shiftY, rotationDeg: 0 } : camera;
  const place = (draw: () => void) => withTransform(ctx, { ...seg, flipH: false, flipV: false }, tr, w, h, draw);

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

  if (seg.screen) {
    if (mat && !frame && !isVideo && mat.kind !== "image") {
      demoCanvas ??= document.createElement("canvas");
      demoCanvas.width = 1280;
      demoCanvas.height = 720;
      renderDemoScene(demoCanvas.getContext("2d")!, mat.demoSceneIndex ?? 0, sec, 1280, 720);
      frame = { source: demoCanvas, width: 1280, height: 720 };
    }
    if (seg.trackIndex === 0 && seg.screen.backdrop) drawBackdrop(ctx, seg.screen.backdrop, playUs / US_PER_SEC, w, h);
    if (items) drawSideItems(ctx, draft, items, scratch, w, h, false, place);
    if (frame) drawScreenFrame(ctx, seg.screen, (playUs - seg.targetRange.startUs) / US_PER_SEC, { ...frame, crop: seg.crop }, tr.opacity, w, h);
    if (items) drawSideItems(ctx, draft, items, scratch, w, h, false, place, true);
    return;
  }

  if (seg.cornerPin && frame) {
    if (seg.trackIndex === 0) drawNightSky(ctx, playUs / US_PER_SEC, w, h);
    const crop = seg.crop ?? { top: 0, bottom: 0 };
    const localSec = (playUs - seg.targetRange.startUs) / US_PER_SEC;
    drawPinnedCard(ctx, seg.cornerPin, localSec, { ...frame, top: crop.top, bottom: 1 - crop.bottom }, tr.opacity, w, h);
    return;
  }

  const mirror = cutMoveMirror(draft, seg);
  const mirrorOut = () => {
    if (frame && shaderCamera && mirror) fillWithMirror(ctx, seg, frame.width, frame.height, w, h);
  };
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
        if (mask.bgMode === "dim-bg") ctx.filter = `brightness(${mask.light ?? 0.76}) saturate(${mask.light === undefined ? 0.92 : 0.7})`;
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

    if (items && hasCutout) drawSideItems(ctx, draft, items, scratch, w, h, false, place);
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
    if (items && !hasCutout) drawSideItems(ctx, draft, items, scratch, w, h, true, place);
    if (items) drawSideItems(ctx, draft, items, scratch, w, h, false, place, true);
    mirrorOut();
    return;
  }

  withTransform(ctx, seg, tr, w, h, () => {
    ctx.globalAlpha = tr.opacity;
    if (frame) {
      const { source, width, height } = frame;
      const picture = () => drawCroppedToContext(ctx, source, width, height, w, h, seg);
      if (mirror && !shaderCamera) drawMirrored(ctx, seg, width, height, w, h, picture);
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
  if (items) drawSideItems(ctx, draft, items, scratch, w, h, true, place);
  if (items) drawSideItems(ctx, draft, items, scratch, w, h, false, place, true);
  mirrorOut();
}

/** Draw one side (main clip, and the overlay track unless it is a layer of its own) into a scratch canvas */
function* drawSide(
  canvas: HTMLCanvasElement,
  draft: DraftDocument,
  plan: FramePlan,
  seg: VideoSegment | null,
  playUs: number,
  settings: FrameSettings,
  scratch: ScratchCanvases,
  layer: VideoSegment | null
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
  const items = sideItemsFor(draft, main, playUs, settings, Boolean(plan.main?.mask?.stickersBehindSubject));
  if (main) {
    yield* drawSegment(
      ctx,
      draft,
      main,
      playUs,
      draft.trackControls.v1.muted,
      main === plan.main,
      items,
      scratch,
      w,
      h,
      hasShaderCamera(main, playUs, draft)
    );
  } else {
    drawSideItems(ctx, draft, items, scratch, w, h, true, (draw) => draw());
    drawSideItems(ctx, draft, items, scratch, w, h, false, (draw) => draw(), true);
  }
  if (plan.overlay && !layer && !draft.trackControls.v2.hidden) {
    yield* drawSegment(ctx, draft, plan.overlay, playUs, draft.trackControls.v2.muted, true, null, scratch, w, h);
  }
}

type RigUniforms = {
  transform: [number, number, number, number];
  anchor: [number, number];
  vel: [number, number, number, number];
  shutter?: CameraShutter;
};

/**
 * Footage larger than the frame loses its sides when it is drawn for the shader camera. This is how far to
 * draw it off centre (parts of the frame, on whole pixels) so that the canvas holds what the camera looks at.
 */
function footageShift(draft: DraftDocument, seg: VideoSegment, playUs: number, w: number, h: number): [number, number] {
  const material = draft.materials.videos.find((m) => m.id === seg.materialId);
  if (!seg.wholeFootage || seg.nest || (material?.kind !== "video" && material?.kind !== "image") || !material.width || !material.height) return [0, 0];
  // A small V2 picture is a box with its own place, so it stays where it is
  if (seg.trackIndex === 1 && Math.min(seg.scale, ...seg.keyframes.map((k) => k.scale)) < 1) return [0, 0];
  const [, , dw, dh] = pictureRect(seg, material.width, material.height, w, h);
  const [spareX, spareY] = [Math.max(0, (dw - w) / 2), Math.max(0, (dh - h) / 2)];
  if (spareX < 1 && spareY < 1) return [0, 0];
  const t = followedCamera(draft, seg, evaluateSegmentTransform(seg, playUs, draft.fps, frameGeometry(draft, seg)), playUs);
  const [x, y, turn, scale] = [-t.xOffset * w, -t.yOffset * h, (-t.rotationDeg * Math.PI) / 180, Math.max(0.01, t.scale)];
  // The point of the picture in the middle of the frame
  const seenX = (x * Math.cos(turn) - y * Math.sin(turn)) / scale;
  const seenY = (x * Math.sin(turn) + y * Math.cos(turn)) / scale;
  const hold = (seen: number, spare: number) => Math.max(-Math.floor(spare), Math.min(Math.floor(spare), Math.round(seen)));
  return [-hold(seenX, spareX) / w, -hold(seenY, spareY) / h];
}

/** Where a clip's own camera stands when the shutter opens and closes */
function cameraOf(draft: DraftDocument, seg: VideoSegment, playUs: number, { motionBlur, width: w, height: h }: FrameSettings): RigUniforms & { shutter: CameraShutter; luma: number } {
  const frame = frameGeometry(draft, seg);
  const [shiftX, shiftY] = footageShift(draft, seg, playUs, w, h);
  const pose = (us: number) => {
    const t = followedCamera(draft, seg, evaluateSegmentTransform(seg, us, draft.fps, frame), us);
    const turn = (t.rotationDeg * Math.PI) / 180;
    // Take back what the footage was drawn off centre
    const [dx, dy] = [shiftX * w * t.scale, shiftY * h * t.scale];
    const x = t.xOffset - (dx * Math.cos(turn) - dy * Math.sin(turn)) / w;
    const y = t.yOffset - (dx * Math.sin(turn) + dy * Math.cos(turn)) / h;
    return { ...t, at: [x, y, t.scale, turn] as [number, number, number, number], warp: [t.stretch, t.bow, t.bowX] as Warp };
  };
  const exposure = motionBlur ? (cutMoveMotionBlur(seg, playUs, draft.fps) * US_PER_SEC) / Math.max(1, draft.fps) : 0;
  const [open, middle, close] = [pose(playUs), pose(playUs + exposure / 2), pose(playUs + exposure)];
  return {
    transform: open.at, anchor: [0.5, 0.5], vel: [0, 0, 0, 0], luma: middle.luma,
    shutter: { transform: close.at, bend: [open.bend, close.bend], warp: [open.warp, close.warp], defocus: middle.blur / 720 },
  };
}

function rigUniforms(draft: DraftDocument, seg: VideoSegment | null, playUs: number, settings: FrameSettings): RigUniforms {
  if (hasShaderCamera(seg, playUs, draft)) return cameraOf(draft, seg, playUs, settings);
  const rig = seg ? evaluateMotionRig(seg, playUs) : null;
  return {
    transform: rig ? [rig.dx, rig.dy, rig.scaleMul, (rig.rotDeg * Math.PI) / 180] : [0, 0, 1, 0],
    anchor: rig ? [rig.anchorX, rig.anchorY] : [0.5, 0.5],
    vel: rig && settings.motionBlur ? [rig.vx, rig.vy, rig.vScale, rig.vRot] : [0, 0, 0, 0],
  };
}

/** Draw the V2 clip on a see-through canvas of its own */
function* drawLayer(
  draft: DraftDocument,
  seg: VideoSegment,
  grade: ColorGradeParams,
  playUs: number,
  settings: FrameSettings,
  scratch: ScratchCanvases
): FrameGen<FrameLayer | undefined> {
  const { width: w, height: h } = settings;
  const canvas = scratch.layer;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.clearRect(0, 0, w, h);
  const inShader = canUseShaderCamera(seg);
  yield* drawSegment(ctx, draft, seg, playUs, draft.trackControls.v2.muted, true, null, scratch, w, h, inShader);
  const { transform, shutter, luma } = cameraOf(draft, seg, playUs, settings);
  const still: [number, number, number, number] = [0, 0, 1, 0];
  return {
    source: canvas,
    transform: inShader ? transform : still,
    shutter: inShader ? shutter : { transform: still, bend: [0, 0] },
    mirror: Boolean(seg.mirrorEdges && inShader && !seg.nest),
    luma,
    lumaSoft: Math.max(0.02, seg.lumaSoft ?? 0.55),
    nest: seg.nest,
    colorGrade: gradeOf(draft, seg.lutOverride === "none" ? { ...seg, lutOverride: undefined } : seg, playUs, grade),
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
  const overlay = layerOf(draft, plan, playUs);
  yield* drawSide(scratch.to, draft, plan, plan.to, playUs, settings, scratch, overlay);
  if (plan.from) yield* drawSide(scratch.from, draft, plan, plan.from, playUs, settings, scratch, overlay);

  const songUs = songTimeUs(draft, playUs);
  const to = rigUniforms(draft, plan.to, playUs, settings);
  const from = rigUniforms(draft, plan.from, playUs, settings);
  const colorGrade = gradeOf(draft, plan.main, playUs, draft.colorGrade);
  const layer = overlay ? yield* drawLayer(draft, overlay, colorGrade, playUs, settings, scratch) : undefined;

  return {
    toSource: scratch.to,
    fromSource: plan.from ? scratch.from : null,
    transitionKind: plan.transitionKind,
    transitionProgress: plan.transitionProgress,
    transitionParams: plan.transitionParams,
    timeSec: playUs / US_PER_SEC,
    beatPulse: songUs === null ? 0 : computeBeatPulse(songUs, activeBeatMap(draft)),
    colorGrade,
    colorsFirst: Boolean(plan.main?.colorsFirst && to.shutter && !plan.from),
    colorWheels: draft.colorWheels,
    hsl: draft.hsl,
    chromaKey: draft.chromaKey,
    activeEffects: draft.trackControls.effects.hidden
      ? []
      : draft.effects
          .filter((fx) => playUs >= fx.startUs && playUs < fx.startUs + fx.durationUs)
          .map((fx) => (fx.follow?.length ? { ...fx, intensity: fx.intensity * followedShare(draft, fx.follow, playUs) } : fx)),
    compareSplitX: -1,
    rigTransform: to.transform,
    rigAnchor: to.anchor,
    motionVel: to.vel,
    fromRigTransform: from.transform,
    fromRigAnchor: from.anchor,
    fromMotionVel: from.vel,
    shutter: to.shutter,
    fromShutter: from.shutter,
    // Clips that never heard of the switch keep their mirrored edges
    open: Boolean(to.shutter) && cutMoveMirror(draft, plan.to) === false,
    fromOpen: Boolean(from.shutter) && cutMoveMirror(draft, plan.from) === false,
    layer,
  };
}

/** Stickers and captions that sit above the graded picture. Items behind the subject or in the shot never appear here. */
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
    const top = draft.stickers.filter((s) => !s.inScene && !isBehindSubjectSticker(s, tucksCursor));
    renderStickers(ctx, top.map((s) => withMusic(draft, s, playUs)), playUs, draft.fps, width, height, pictureOf(draft));
  }
  if (settings.captionsEnabled && !draft.trackControls.text.hidden) {
    const top = draft.captions.filter((c) => !c.inScene && !c.behindSubject);
    if (top.length === 0) return;
    if (textCanvas.width !== width || textCanvas.height !== height) {
      textCanvas.width = width;
      textCanvas.height = height;
    }
    // Captions render on their own canvas so the stickers beneath stay intact
    const tctx = textCanvas.getContext("2d");
    if (!tctx) return;
    renderKineticCaptions(tctx, top, playUs, width, height, textSize(draft, playUs));
    ctx.drawImage(textCanvas, 0, 0);
  }
}

/** How far ahead clips are made ready. A seek in a file with few key frames can take over a second */
const PRIME_US = 3 * US_PER_SEC;

/** Parks decoders on the first frames of the clips that come next on both tracks, the nearest first */
export function primeUpcoming(draft: DraftDocument, playUs: number, isPlaying: boolean): void {
  const startOf = (seg: VideoSegment) =>
    seg.targetRange.startUs - (seg.trackIndex === 0 && seg.transitionIn.kind !== "none" ? seg.transitionIn.durationUs * 0.5 : 0);
  // After the end it plays from the start again
  const wait = (seg: VideoSegment) => startOf(seg) - playUs + (startOf(seg) > playUs ? 0 : draft.durationUs);
  const coming = draft.videoSegments
    .filter((s) => wait(s) <= PRIME_US)
    .sort((a, b) => wait(a) - wait(b))
    .slice(0, 6);
  for (const seg of coming) {
    if (seg.trackIndex === 0 ? draft.trackControls.v1.hidden : draft.trackControls.v2.hidden) continue;
    const mat = draft.materials.videos.find((m) => m.id === seg.materialId);
    if (mat?.kind !== "video") continue;
    const { sec } = sampleSource(seg, startOf(seg), mat.durationUs / US_PER_SEC);
    mediaRuntime.primeVideo(mat.id, seg.id, sec, isPlaying);
    const mask = seg.mask;
    if (mask?.kind === "ai-matte" && mask.matteMaterialId && !mediaRuntime.isGeneratedMatte(mask.matteMaterialId)) {
      mediaRuntime.primeVideo(mask.matteMaterialId, `${seg.id}:matte`, sec + (mask.matteOffsetSec ?? 0), isPlaying);
    }
  }
}
