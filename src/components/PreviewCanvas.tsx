"use client";

import { useEffect, useRef, useState } from "react";
import { computeBeatPulse } from "@/engine/audioEngine";
import { renderKineticCaptions, getDisplayFontFamily } from "@/engine/captions";
import { PingPongCompositor } from "@/engine/compositor";
import { renderDemoScene } from "@/engine/demoFootage";
import { compositeMaskedSubject, drawCroppedToContext, drawMaskBackdrop } from "@/engine/masking";
import { evaluateMotionRig } from "@/engine/motionRig";
import { evaluateSegmentTransform, evaluateSpeedCurve, renderStickers } from "@/engine/overlays";
import {
  formatTimecode,
  US_PER_SEC,
  type AspectRatio,
  type DraftDocument,
  type VideoSegment,
} from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { mediaRuntime } from "./mediaRuntime";
import { playbackClock } from "./playbackClock";

function getDimensionsForAspect(ratio: AspectRatio): { width: number; height: number } {
  if (ratio === "9:16") return { width: 540, height: 960 };
  if (ratio === "1:1") return { width: 720, height: 720 };
  return { width: 960, height: 540 };
}

export function PreviewCanvas() {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const exportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchToRef = useRef<HTMLCanvasElement | null>(null);
  const scratchFromRef = useRef<HTMLCanvasElement | null>(null);
  const captionScratchRef = useRef<HTMLCanvasElement | null>(null);
  const matteScratchRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutScratchRef = useRef<HTMLCanvasElement | null>(null);
  const alphaScratchRef = useRef<HTMLCanvasElement | null>(null);
  const compositorRef = useRef<PingPongCompositor | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);

  const [webglError, setWebglError] = useState<string | null>(null);
  const [choperisCompare, setChoperisCompare] = useState(false);
  const [motionBlurEnabled, setMotionBlurEnabled] = useState(true);
  const choperisCompareRef = useRef(false);
  choperisCompareRef.current = choperisCompare;
  const motionBlurEnabledRef = useRef(true);
  motionBlurEnabledRef.current = motionBlurEnabled;

  const draft = useEditorStore((s) =>
    s.shadowProposal && s.previewingShadow ? s.shadowProposal.draft : s.draft
  );
  const luts = useEditorStore((s) => s.luts);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const compareSplitEnabled = useEditorStore((s) => s.compareSplitEnabled);
  const compareSplitX = useEditorStore((s) => s.compareSplitX);
  const captionsEnabled = useEditorStore((s) => s.captionsEnabled);
  const shadowProposal = useEditorStore((s) => s.shadowProposal);
  const previewingShadow = useEditorStore((s) => s.previewingShadow);

  const togglePlaying = useEditorStore((s) => s.togglePlaying);
  const setCurrentTimeUs = useEditorStore((s) => s.setCurrentTimeUs);
  const setAspectRatio = useEditorStore((s) => s.setAspectRatio);
  const setCompareSplitEnabled = useEditorStore((s) => s.setCompareSplitEnabled);
  const setCompareSplitX = useEditorStore((s) => s.setCompareSplitX);
  const toggleCaptionsEnabled = useEditorStore((s) => s.toggleCaptionsEnabled);
  const setPreviewingShadow = useEditorStore((s) => s.setPreviewingShadow);
  const commitShadowProposal = useEditorStore((s) => s.commitShadowProposal);
  const discardShadowProposal = useEditorStore((s) => s.discardShadowProposal);

  const dims = getDimensionsForAspect(draft.aspectRatio);
  const hasVisuals = draft.videoSegments.length > 0;

  useEffect(() => {
    const updateLabel = (us: number) => {
      if (timecodeRef.current) {
        timecodeRef.current.textContent = formatTimecode(us, useEditorStore.getState().draft.fps);
      }
    };
    updateLabel(playbackClock.getTimeUs());
    return playbackClock.subscribe(updateLabel);
  }, []);

  useEffect(() => {
    // Preload SIL OFL Inter Tight display webfont immediately so Canvas2D never falls back to sans-serif
    if (typeof document !== "undefined" && "fonts" in document) {
      const disp = getDisplayFontFamily().split(",")[0].trim();
      void Promise.all([
        document.fonts.load(`400 64px ${disp}`),
        document.fonts.load(`500 64px ${disp}`),
        document.fonts.load(`700 64px ${disp}`),
        document.fonts.load(`italic 500 64px ${disp}`),
      ]).catch(() => {});
    }

    const canvas = glCanvasRef.current;
    if (!canvas) return;
    try {
      const comp = new PingPongCompositor(canvas, useEditorStore.getState().luts);
      compositorRef.current = comp;
      setWebglError(null);
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : "Failed to initialize WebGL2 compositor.");
    }

    scratchToRef.current = document.createElement("canvas");
    scratchFromRef.current = document.createElement("canvas");
    captionScratchRef.current = document.createElement("canvas");
    matteScratchRef.current = document.createElement("canvas");
    cutoutScratchRef.current = document.createElement("canvas");
    alphaScratchRef.current = document.createElement("canvas");
    exportCanvasRef.current = document.createElement("canvas");
    mediaRuntime.setCompositeCanvas(exportCanvasRef.current);

    return () => {
      mediaRuntime.pauseAllVideos();
      mediaRuntime.setCompositeCanvas(null);
      mediaRuntime.setOfflineFrameRenderer(null);
      compositorRef.current?.dispose();
      compositorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const comp = compositorRef.current;
    if (!comp) return;
    for (const lut of luts) comp.registerLut(lut);
  }, [luts]);

  useEffect(() => {
    const state = useEditorStore.getState();
    const active = state.getActiveDraft();
    if (isPlaying) {
      try {
        mediaRuntime.ensureBuffersForDraft(active);
      } catch {
        // AudioContext resumes on gesture
      }
    } else {
      mediaRuntime.audioGraph.stop();
      mediaRuntime.pauseAllVideos();
    }
  }, [isPlaying, draft.audioSegments.length, draft.trackControls.audio.muted]);

  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const drawCroppedImage = drawCroppedToContext;

    const renderBackdropAndTuckedStickers = (
      ctx: CanvasRenderingContext2D,
      activeDraft: DraftDocument,
      seg: VideoSegment,
      playheadUs: number,
      rgbSrc: { source: CanvasImageSource; width: number; height: number } | null,
      w: number,
      h: number
    ) => {
      const mask = seg.mask;
      if (!mask || mask.kind === "none") return;
      const globalTimeSec = playheadUs / US_PER_SEC;
      const localSec = Math.max(0, (playheadUs - seg.targetRange.startUs) / US_PER_SEC);
      const tr = evaluateSegmentTransform(seg, playheadUs);

      // Smoothly reveal original background when revealOriginalAtSec is crossed (e.g. cursor thumbs-up click!)
      const revealAlpha =
        mask.revealOriginalAtSec !== undefined
          ? Math.max(0, Math.min(1, (localSec - mask.revealOriginalAtSec) / 0.14))
          : 0;

      if (mask.bgMode === "dim-bg" || mask.bgMode === "original") {
        if (rgbSrc) {
          ctx.save();
          ctx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
          ctx.rotate((tr.rotationDeg * Math.PI) / 180);
          ctx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
          ctx.translate(-w * 0.5, -h * 0.5);
          if (mask.bgMode === "dim-bg") ctx.filter = "brightness(0.76) saturate(0.92)";
          drawCroppedImage(ctx, rgbSrc.source, rgbSrc.width, rgbSrc.height, w, h, seg);
          ctx.restore();
        }
      } else {
        drawMaskBackdrop(ctx, mask.bgMode, globalTimeSec, w, h);
        if (revealAlpha > 0.01 && rgbSrc) {
          ctx.save();
          ctx.globalAlpha = revealAlpha;
          ctx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
          ctx.rotate((tr.rotationDeg * Math.PI) / 180);
          ctx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
          ctx.translate(-w * 0.5, -h * 0.5);
          drawCroppedImage(ctx, rgbSrc.source, rgbSrc.width, rgbSrc.height, w, h, seg);
          ctx.restore();
        }
      }

      // Render tucked interactive stickers (e.g. thumbs-up badge) BEHIND the rotoscoped subject foreground!
      if (mask.stickersBehindSubject && !activeDraft.trackControls.stickers.hidden) {
        const tucked = activeDraft.stickers.filter(
          (st) => st.kind === "cursor-like" && playheadUs >= st.startUs && playheadUs <= st.startUs + st.durationUs
        );
        if (tucked.length > 0) {
          renderStickers(ctx, tucked, playheadUs, activeDraft.fps, w, h);
        }
      }
    };

    const drawSegmentOntoContext = (
      ctx: CanvasRenderingContext2D,
      activeDraft: DraftDocument,
      seg: VideoSegment,
      playheadUs: number,
      playing: boolean,
      trackMuted: boolean,
      w: number,
      h: number
    ) => {
      const mat = activeDraft.materials.videos.find((m) => m.id === seg.materialId);
      const { sourceSec, instantaneousRate } = evaluateSpeedCurve(seg, playheadUs);
      const tr = evaluateSegmentTransform(seg, playheadUs);
      const mask = seg.mask && seg.mask.kind !== "none" ? seg.mask : null;

      if (mask && (mat?.kind === "video" || mat?.kind === "image") && cutoutScratchRef.current && alphaScratchRef.current) {
        const synced =
          mat.kind === "video"
            ? mediaRuntime.syncVideoFrame(
                mat.id,
                sourceSec,
                playing,
                instantaneousRate,
                seg.volume ?? 1,
                trackMuted || (seg.muted ?? false)
              )
            : (() => {
                const img = mediaRuntime.getImageElement(mat.id);
                return img
                  ? { source: img, width: img.naturalWidth || w, height: img.naturalHeight || h }
                  : null;
              })();
        if (synced) {
          const matteSynced =
            mask.kind === "ai-matte" && mask.matteMaterialId
              ? mediaRuntime.getGeneratedMatteFrame(mask.matteMaterialId, sourceSec) ??
                mediaRuntime.syncVideoFrame(mask.matteMaterialId, sourceSec, playing, instantaneousRate, 0, true, true)
              : null;
          renderBackdropAndTuckedStickers(ctx, activeDraft, seg, playheadUs, synced, w, h);
          compositeMaskedSubject(
            ctx,
            cutoutScratchRef.current,
            alphaScratchRef.current,
            synced.source,
            synced.width,
            synced.height,
            matteSynced,
            seg,
            tr,
            mask,
            w,
            h
          );
          return;
        }
      }

      ctx.save();
      ctx.globalAlpha = tr.opacity;
      ctx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
      ctx.rotate((tr.rotationDeg * Math.PI) / 180);
      ctx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
      ctx.translate(-w * 0.5, -h * 0.5);

      if (mat?.kind === "video") {
        const synced = mediaRuntime.syncVideoFrame(
          mat.id,
          sourceSec,
          playing,
          instantaneousRate,
          seg.volume ?? 1,
          trackMuted || (seg.muted ?? false),
          seg.trackIndex === 1
        );
        if (synced) drawCroppedImage(ctx, synced.source, synced.width, synced.height, w, h, seg);
      } else if (mat?.kind === "image") {
        const img = mediaRuntime.getImageElement(mat.id);
        if (img) drawCroppedImage(ctx, img, img.naturalWidth || w, img.naturalHeight || h, w, h, seg);
      } else {
        const crop = seg.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
        if (crop.top + crop.right + crop.bottom + crop.left > 0.001) {
          ctx.beginPath();
          ctx.rect(
            w * crop.left,
            h * crop.top,
            w * (1 - crop.left - crop.right),
            h * (1 - crop.top - crop.bottom)
          );
          ctx.clip();
        }
        renderDemoScene(ctx, mat?.demoSceneIndex ?? 0, sourceSec, w, h);
      }
      ctx.restore();
    };

    const resolveCompositeFrame = (
      activeDraft: DraftDocument,
      mainSeg: VideoSegment | null,
      overlaySeg: VideoSegment | null,
      playheadUs: number,
      playing: boolean,
      scratchCanvas: HTMLCanvasElement,
      w: number,
      h: number
    ): TexImageSource => {
      if (scratchCanvas.width !== w || scratchCanvas.height !== h) {
        scratchCanvas.width = w;
        scratchCanvas.height = h;
      }
      const ctx = scratchCanvas.getContext("2d");
      if (!ctx) return scratchCanvas;

      ctx.fillStyle = "#07080c";
      ctx.fillRect(0, 0, w, h);

      if (mainSeg && !activeDraft.trackControls.v1.hidden) {
        drawSegmentOntoContext(
          ctx,
          activeDraft,
          mainSeg,
          playheadUs,
          playing,
          activeDraft.trackControls.v1.muted,
          w,
          h
        );
      }
      if (overlaySeg && !activeDraft.trackControls.v2.hidden) {
        drawSegmentOntoContext(
          ctx,
          activeDraft,
          overlaySeg,
          playheadUs,
          playing,
          activeDraft.trackControls.v2.muted,
          w,
          h
        );
      }
      return scratchCanvas;
    };

    const applyDarkSubjectOcclusion = (
      captionCanvas: HTMLCanvasElement,
      videoCanvas: HTMLCanvasElement,
      w: number,
      h: number
    ) => {
      const matte = matteScratchRef.current;
      if (!matte) return;
      // Downsampled 320x180 dark-silhouette foreground extractor (occludes text behind dark character coat/body)
      const mw = 320;
      const mh = Math.max(90, Math.round((h / Math.max(1, w)) * mw));
      if (matte.width !== mw || matte.height !== mh) {
        matte.width = mw;
        matte.height = mh;
      }
      const mctx = matte.getContext("2d", { willReadFrequently: true });
      if (!mctx) return;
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
          // Soft alpha for crisp dark silhouette ink (luma < 44) while letting bright explosion/glow show behind text
          if (luma < 32) {
            d[i + 3] = 245;
          } else if (luma < 52) {
            d[i + 3] = Math.round(((52 - luma) / 20) * 245);
          } else {
            d[i + 3] = 0;
          }
        }
      }
      mctx.putImageData(img, 0, 0);
      const cctx = captionCanvas.getContext("2d");
      if (cctx) {
        cctx.save();
        cctx.globalCompositeOperation = "destination-out";
        cctx.drawImage(matte, 0, 0, w, h);
        cctx.restore();
      }
    };

    const drawSegmentOntoContextExact = async (
      ctx: CanvasRenderingContext2D,
      activeDraft: DraftDocument,
      seg: VideoSegment,
      playheadUs: number,
      w: number,
      h: number
    ) => {
      const mat = activeDraft.materials.videos.find((m) => m.id === seg.materialId);
      const { sourceSec } = evaluateSpeedCurve(seg, playheadUs);
      const tr = evaluateSegmentTransform(seg, playheadUs);
      const mask = seg.mask && seg.mask.kind !== "none" ? seg.mask : null;

      if (mask && (mat?.kind === "video" || mat?.kind === "image") && cutoutScratchRef.current && alphaScratchRef.current) {
        const synced =
          mat.kind === "video"
            ? await mediaRuntime.seekVideoExact(mat.id, sourceSec)
            : (() => {
                const img = mediaRuntime.getImageElement(mat.id);
                return img
                  ? { source: img, width: img.naturalWidth || w, height: img.naturalHeight || h }
                  : null;
              })();
        if (synced) {
          const matteSynced =
            mask.kind === "ai-matte" && mask.matteMaterialId
              ? mediaRuntime.getGeneratedMatteFrame(mask.matteMaterialId, sourceSec) ??
                (await mediaRuntime.seekVideoExact(mask.matteMaterialId, sourceSec))
              : null;
          renderBackdropAndTuckedStickers(ctx, activeDraft, seg, playheadUs, synced, w, h);
          compositeMaskedSubject(
            ctx,
            cutoutScratchRef.current,
            alphaScratchRef.current,
            synced.source,
            synced.width,
            synced.height,
            matteSynced,
            seg,
            tr,
            mask,
            w,
            h
          );
          return;
        }
      }

      ctx.save();
      ctx.globalAlpha = tr.opacity;
      ctx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
      ctx.rotate((tr.rotationDeg * Math.PI) / 180);
      ctx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
      ctx.translate(-w * 0.5, -h * 0.5);

      if (mat?.kind === "video") {
        const synced = await mediaRuntime.seekVideoExact(mat.id, sourceSec);
        if (synced) drawCroppedImage(ctx, synced.source, synced.width, synced.height, w, h, seg);
      } else if (mat?.kind === "image") {
        const img = mediaRuntime.getImageElement(mat.id);
        if (img) drawCroppedImage(ctx, img, img.naturalWidth || w, img.naturalHeight || h, w, h, seg);
      } else {
        renderDemoScene(ctx, mat?.demoSceneIndex ?? 0, sourceSec, w, h);
      }
      ctx.restore();
    };

    const drawChoperisStackedCompare = (
      targetCtx: CanvasRenderingContext2D,
      rawCanvas: HTMLCanvasElement,
      gradedCanvas: HTMLCanvasElement,
      overlayCanvas: HTMLCanvasElement | null,
      w: number,
      h: number
    ) => {
      // Choperis "EDITING PROCESS" stacked Raw-Top vs Final-Edit-Bottom comparison view
      targetCtx.save();
      targetCtx.fillStyle = "#050608";
      targetCtx.fillRect(0, 0, w, h);
      // Subtle wireframe grid backdrop
      targetCtx.strokeStyle = "rgba(254, 31, 32, 0.14)";
      targetCtx.lineWidth = 1;
      for (let gx = 0; gx < w; gx += 48) {
        targetCtx.beginPath();
        targetCtx.moveTo(gx, 0);
        targetCtx.lineTo(gx, h);
        targetCtx.stroke();
      }
      for (let gy = 0; gy < h; gy += 48) {
        targetCtx.beginPath();
        targetCtx.moveTo(0, gy);
        targetCtx.lineTo(w, gy);
        targetCtx.stroke();
      }

      const padY = Math.round(h * 0.055);
      const gap = Math.round(h * 0.045);
      const boxH = Math.floor((h - padY * 2 - gap) * 0.5);
      const boxW = Math.min(w - 32, Math.round(boxH * (w / Math.max(1, h))));
      const boxX = Math.floor((w - boxW) * 0.5);
      const topY = padY;
      const botY = padY + boxH + gap;

      // Top: RAW / REMAKE CLIPS
      targetCtx.drawImage(rawCanvas, boxX, topY, boxW, boxH);
      targetCtx.strokeStyle = "rgba(255,255,255,0.28)";
      targetCtx.lineWidth = 1.5;
      targetCtx.strokeRect(boxX, topY, boxW, boxH);

      // Bottom: FINAL EDIT (WebGL2 + Overlays)
      targetCtx.drawImage(gradedCanvas, boxX, botY, boxW, boxH);
      if (overlayCanvas) targetCtx.drawImage(overlayCanvas, boxX, botY, boxW, boxH);
      targetCtx.strokeStyle = "rgba(254, 31, 32, 0.85)";
      targetCtx.lineWidth = 2;
      targetCtx.strokeRect(boxX, botY, boxW, boxH);

      // Labels
      targetCtx.font = `700 ${Math.max(11, Math.round(h * 0.024))}px monospace`;
      targetCtx.fillStyle = "#f5f6f8";
      targetCtx.textBaseline = "bottom";
      targetCtx.fillText("REMAKE CLIPS (RAW)", boxX, topY - 4);
      targetCtx.fillStyle = "#ff5c5d";
      targetCtx.fillText("EDIT (MENO CUT FINAL)", boxX, botY - 4);
      targetCtx.restore();
    };

    // Register deterministic frame-by-frame offline renderer (zero dropped frames for MP4 master export)
    mediaRuntime.setOfflineFrameRenderer(async (playUs, width, height) => {
      const state = useEditorStore.getState();
      const active = state.getActiveDraft();
      const comp = compositorRef.current;
      const glCanvas = glCanvasRef.current;
      const ovCanvas = overlayCanvasRef.current;
      const scratchTo = scratchToRef.current;
      const scratchFrom = scratchFromRef.current;
      const expCanvas = exportCanvasRef.current;
      if (!comp || !glCanvas || !scratchTo || !scratchFrom || !expCanvas) return null;

      if (glCanvas.width !== width || glCanvas.height !== height) {
        glCanvas.width = width;
        glCanvas.height = height;
      }
      if (ovCanvas && (ovCanvas.width !== width || ovCanvas.height !== height)) {
        ovCanvas.width = width;
        ovCanvas.height = height;
      }
      if (scratchTo.width !== width || scratchTo.height !== height) {
        scratchTo.width = width;
        scratchTo.height = height;
      }
      if (scratchFrom.width !== width || scratchFrom.height !== height) {
        scratchFrom.width = width;
        scratchFrom.height = height;
      }

      const v1Segs = active.videoSegments.filter((s) => s.trackIndex === 0);
      const v2Segs = active.videoSegments.filter((s) => s.trackIndex === 1);
      const segIdx = v1Segs.findIndex(
        (s) => playUs >= s.targetRange.startUs && playUs < s.targetRange.startUs + s.targetRange.durationUs
      );
      const mainSeg = segIdx >= 0 ? v1Segs[segIdx] : null;
      const overlaySeg =
        v2Segs.find(
          (s) => playUs >= s.targetRange.startUs && playUs < s.targetRange.startUs + s.targetRange.durationUs
        ) ?? null;

      const ctxTo = scratchTo.getContext("2d");
      if (ctxTo) {
        ctxTo.fillStyle = "#07080c";
        ctxTo.fillRect(0, 0, width, height);
        if (mainSeg && !active.trackControls.v1.hidden) {
          await drawSegmentOntoContextExact(ctxTo, active, mainSeg, playUs, width, height);
        }
        if (overlaySeg && !active.trackControls.v2.hidden) {
          await drawSegmentOntoContextExact(ctxTo, active, overlaySeg, playUs, width, height);
        }
      }

      let fromSource: TexImageSource | null = null;
      let toSourceOut: TexImageSource = scratchTo;
      let transitionProgress = 1;
      let transitionKind = mainSeg?.transitionIn.kind ?? "none";

      // TRUE AFTER EFFECTS CENTERED TRANSITIONS: straddle symmetrically across every cut [cut - half, cut + half]
      // First half [cut - half, cut): LIVE outgoing clip plays into cut (progress 0.0 -> 0.5)
      // Second half [cut, cut + half]: LIVE incoming clip settles out of cut (progress 0.5 -> 1.0)
      const nextSeg = segIdx >= 0 && segIdx + 1 < v1Segs.length ? v1Segs[segIdx + 1] : null;
      const nextDur = nextSeg && nextSeg.transitionIn.kind !== "none" ? nextSeg.transitionIn.durationUs : 0;
      const nextHalf = Math.round(nextDur * 0.5);
      const timeToNextCut = nextSeg ? nextSeg.targetRange.startUs - playUs : Infinity;

      const curDur = mainSeg && segIdx > 0 && transitionKind !== "none" ? mainSeg.transitionIn.durationUs : 0;
      const curHalf = Math.round(curDur * 0.5);
      const intoCurUs = mainSeg ? playUs - mainSeg.targetRange.startUs : Infinity;

      if (mainSeg && nextSeg && nextDur > 0 && timeToNextCut > 0 && timeToNextCut <= nextHalf) {
        // Pre-cut half (0.0 -> 0.5): current live clip is `fromSource`, upcoming clip start is `toSource`!
        transitionKind = nextSeg.transitionIn.kind;
        transitionProgress = (nextHalf - timeToNextCut) / Math.max(1, nextDur);
        fromSource = scratchTo; // live outgoing clip already drawn in scratchTo!
        const ctxNext = scratchFrom.getContext("2d");
        if (ctxNext) {
          ctxNext.fillStyle = "#07080c";
          ctxNext.fillRect(0, 0, width, height);
          await drawSegmentOntoContextExact(ctxNext, active, nextSeg, nextSeg.targetRange.startUs, width, height);
          toSourceOut = scratchFrom;
        }
      } else if (mainSeg && segIdx > 0 && curDur > 0 && intoCurUs >= 0 && intoCurUs < curHalf) {
        // Post-cut half (0.5 -> 1.0): previous clip tail is `fromSource`, current live clip is `toSource`!
        const prevSeg = v1Segs[segIdx - 1];
        transitionProgress = 0.5 + intoCurUs / Math.max(1, curDur);
        const ctxFrom = scratchFrom.getContext("2d");
        if (ctxFrom) {
          ctxFrom.fillStyle = "#07080c";
          ctxFrom.fillRect(0, 0, width, height);
          await drawSegmentOntoContextExact(
            ctxFrom,
            active,
            prevSeg,
            prevSeg.targetRange.startUs + prevSeg.targetRange.durationUs - 16_000,
            width,
            height
          );
          fromSource = scratchFrom;
        }
      }

      const activeAudio = active.materials.audios.find((a) => a.id === active.activeAudioId);
      const beatPulse = computeBeatPulse(playUs, activeAudio?.beatMap ?? null);
      const activeEffects = active.trackControls.effects.hidden
        ? []
        : active.effects.filter((fx) => playUs >= fx.startUs && playUs <= fx.startUs + fx.durationUs);

      const effectiveGrade =
        mainSeg?.lutOverride
          ? { ...active.colorGrade, lutId: mainSeg.lutOverride }
          : active.colorGrade;
      const rig = mainSeg ? evaluateMotionRig(mainSeg, playUs) : null;
      const mbOn = motionBlurEnabledRef.current;

      comp.render({
        toSource: toSourceOut,
        fromSource,
        transitionKind,
        transitionProgress,
        timeSec: playUs / US_PER_SEC,
        beatPulse,
        colorGrade: effectiveGrade,
        colorWheels: active.colorWheels,
        hsl: active.hsl,
        chromaKey: active.chromaKey,
        activeEffects,
        compareSplitX: -1,
        rigTransform: rig ? [rig.dx, rig.dy, rig.scaleMul, (rig.rotDeg * Math.PI) / 180] : [0, 0, 1, 0],
        rigAnchor: rig ? [rig.anchorX, rig.anchorY] : [0.5, 0.5],
        motionVel: rig && mbOn ? [rig.vx, rig.vy, rig.vScale, rig.vRot] : [0, 0, 0, 0],
      });

      if (ovCanvas) {
        const ovCtx = ovCanvas.getContext("2d");
        if (ovCtx) {
          ovCtx.clearRect(0, 0, width, height);
          if (!active.trackControls.stickers.hidden && active.stickers.length > 0) {
            const topStickers = mainSeg?.mask?.stickersBehindSubject
              ? active.stickers.filter((st) => st.kind !== "cursor-like")
              : active.stickers;
            renderStickers(ovCtx, topStickers, playUs, active.fps, width, height);
          }
          if (state.captionsEnabled && !active.trackControls.text.hidden && active.captions.length > 0) {
            const tmp = captionScratchRef.current;
            if (tmp) {
              if (tmp.width !== width || tmp.height !== height) {
                tmp.width = width;
                tmp.height = height;
              }
              const tctx = tmp.getContext("2d");
              if (tctx) {
                renderKineticCaptions(tctx, active.captions, playUs, width, height);
                const needsOcclude = active.captions.some(
                  (c) => c.behindSubject && playUs >= c.startUs && playUs <= c.startUs + c.durationUs
                );
                if (needsOcclude) {
                  applyDarkSubjectOcclusion(tmp, scratchTo, width, height);
                }
                ovCtx.drawImage(tmp, 0, 0);
              }
            }
          }
        }
      }

      if (expCanvas.width !== width || expCanvas.height !== height) {
        expCanvas.width = width;
        expCanvas.height = height;
      }
      const ectx = expCanvas.getContext("2d");
      if (ectx) {
        if (choperisCompareRef.current) {
          drawChoperisStackedCompare(ectx, scratchTo, glCanvas, ovCanvas, width, height);
        } else {
          ectx.drawImage(glCanvas, 0, 0);
          if (ovCanvas) ectx.drawImage(ovCanvas, 0, 0);
        }
      }
      return expCanvas;
    });

    const wGlobal = window as unknown as Record<string, unknown>;
    wGlobal.__menoCutsStepFrame = async (playUs: number) => {
      mediaRuntime.setOfflineExportActive(true);
      playbackClock.setTimeUs(playUs);
      const w = glCanvasRef.current?.width || 1280;
      const h = glCanvasRef.current?.height || 720;
      await mediaRuntime.renderExactOfflineFrame(playUs, w, h);
      return { playUs, w, h };
    };
    wGlobal.__menoCutsReleaseStep = () => {
      mediaRuntime.setOfflineExportActive(false);
    };

    const tick = (now: number) => {
      const dtSec = Math.min(0.08, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      if (mediaRuntime.isOfflineExportActive()) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const state = useEditorStore.getState();
      const active = state.getActiveDraft();
      let playUs = playbackClock.getTimeUs();

      if (state.isPlaying && active.durationUs > 0) {
        playUs += Math.round(dtSec * US_PER_SEC);
        if (playUs >= active.durationUs) {
          playUs = 0;
          mediaRuntime.pauseAllVideos();
          mediaRuntime.audioGraph.stop();
        }
        playbackClock.setTimeUs(playUs);
        mediaRuntime.ensureBuffersForDraft(active);
        mediaRuntime.audioGraph.syncSegments(
          active.audioSegments,
          playUs,
          true,
          active.trackControls.audio.muted,
          active.audioSettings
        );
      }

      const comp = compositorRef.current;
      const glCanvas = glCanvasRef.current;
      const ovCanvas = overlayCanvasRef.current;
      const scratchTo = scratchToRef.current;
      const scratchFrom = scratchFromRef.current;

      if (comp && glCanvas && scratchTo && scratchFrom) {
        const { width, height } = getDimensionsForAspect(active.aspectRatio);
        if (glCanvas.width !== width || glCanvas.height !== height) {
          glCanvas.width = width;
          glCanvas.height = height;
        }
        if (ovCanvas && (ovCanvas.width !== width || ovCanvas.height !== height)) {
          ovCanvas.width = width;
          ovCanvas.height = height;
        }

        const v1Segs = active.videoSegments.filter((s) => s.trackIndex === 0);
        const v2Segs = active.videoSegments.filter((s) => s.trackIndex === 1);

        const segIdx = v1Segs.findIndex(
          (s) => playUs >= s.targetRange.startUs && playUs < s.targetRange.startUs + s.targetRange.durationUs
        );
        const mainSeg = segIdx >= 0 ? v1Segs[segIdx] : null;
        const overlaySeg =
          v2Segs.find(
            (s) => playUs >= s.targetRange.startUs && playUs < s.targetRange.startUs + s.targetRange.durationUs
          ) ?? null;

        if (!mainSeg && !overlaySeg && state.isPlaying) {
          mediaRuntime.pauseAllVideos();
        }

        const liveCurrent = resolveCompositeFrame(
          active,
          mainSeg,
          overlaySeg,
          playUs,
          state.isPlaying,
          scratchTo,
          width,
          height
        );

        let toSource: TexImageSource = liveCurrent;
        let fromSource: TexImageSource | null = null;
        let transitionProgress = 1;
        let transitionKind = mainSeg?.transitionIn.kind ?? "none";

        const nextSeg = segIdx >= 0 && segIdx + 1 < v1Segs.length ? v1Segs[segIdx + 1] : null;
        const nextDur = nextSeg && nextSeg.transitionIn.kind !== "none" ? nextSeg.transitionIn.durationUs : 0;
        const nextHalf = Math.round(nextDur * 0.5);
        const timeToNextCut = nextSeg ? nextSeg.targetRange.startUs - playUs : Infinity;

        const curDur = mainSeg && segIdx > 0 && transitionKind !== "none" ? mainSeg.transitionIn.durationUs : 0;
        const curHalf = Math.round(curDur * 0.5);
        const intoCurUs = mainSeg ? playUs - mainSeg.targetRange.startUs : Infinity;

        if (mainSeg && nextSeg && nextDur > 0 && timeToNextCut > 0 && timeToNextCut <= nextHalf) {
          transitionKind = nextSeg.transitionIn.kind;
          transitionProgress = (nextHalf - timeToNextCut) / Math.max(1, nextDur);
          fromSource = liveCurrent;
          toSource = resolveCompositeFrame(
            active,
            nextSeg,
            overlaySeg,
            nextSeg.targetRange.startUs,
            false,
            scratchFrom,
            width,
            height
          );
        } else if (mainSeg && segIdx > 0 && curDur > 0 && intoCurUs >= 0 && intoCurUs < curHalf) {
          const prevSeg = v1Segs[segIdx - 1];
          transitionProgress = 0.5 + intoCurUs / Math.max(1, curDur);
          fromSource = resolveCompositeFrame(
            active,
            prevSeg,
            overlaySeg,
            prevSeg.targetRange.startUs + prevSeg.targetRange.durationUs - 16_000,
            false,
            scratchFrom,
            width,
            height
          );
        }

        const activeAudio = active.materials.audios.find((a) => a.id === active.activeAudioId);
        const beatPulse = computeBeatPulse(playUs, activeAudio?.beatMap ?? null);
        const activeEffects = active.trackControls.effects.hidden
          ? []
          : active.effects.filter((fx) => playUs >= fx.startUs && playUs <= fx.startUs + fx.durationUs);

        const effectiveGrade =
          mainSeg?.lutOverride
            ? { ...active.colorGrade, lutId: mainSeg.lutOverride }
            : active.colorGrade;
        const rig = mainSeg ? evaluateMotionRig(mainSeg, playUs) : null;
        const mbOn = motionBlurEnabledRef.current;

        comp.render({
          toSource,
          fromSource,
          transitionKind,
          transitionProgress,
          timeSec: playUs / US_PER_SEC,
          beatPulse,
          colorGrade: effectiveGrade,
          colorWheels: active.colorWheels,
          hsl: active.hsl,
          chromaKey: active.chromaKey,
          activeEffects,
          compareSplitX: state.compareSplitEnabled ? state.compareSplitX : -1,
          rigTransform: rig ? [rig.dx, rig.dy, rig.scaleMul, (rig.rotDeg * Math.PI) / 180] : [0, 0, 1, 0],
          rigAnchor: rig ? [rig.anchorX, rig.anchorY] : [0.5, 0.5],
          motionVel: rig && mbOn ? [rig.vx, rig.vy, rig.vScale, rig.vRot] : [0, 0, 0, 0],
        });

        // Overlay Canvas: Motion Stickers + Kinetic Captions
        if (ovCanvas) {
          const ovCtx = ovCanvas.getContext("2d");
          if (ovCtx) {
            ovCtx.clearRect(0, 0, width, height);
            if (!active.trackControls.stickers.hidden && active.stickers.length > 0) {
              renderStickers(ovCtx, active.stickers, playUs, active.fps, width, height);
            }
            if (state.captionsEnabled && !active.trackControls.text.hidden && active.captions.length > 0) {
              // Render captions on reusable scratch canvas so stickers beneath stay intact
              const tmp = captionScratchRef.current;
              if (tmp) {
                if (tmp.width !== width || tmp.height !== height) {
                  tmp.width = width;
                  tmp.height = height;
                }
                const tctx = tmp.getContext("2d");
                if (tctx) {
                  renderKineticCaptions(tctx, active.captions, playUs, width, height);
                  const needsOcclude = active.captions.some(
                    (c) => c.behindSubject && playUs >= c.startUs && playUs <= c.startUs + c.durationUs
                  );
                  if (needsOcclude) {
                    applyDarkSubjectOcclusion(tmp, scratchTo, width, height);
                  }
                  ovCtx.drawImage(tmp, 0, 0);
                }
              }
            }
          }
        }

        const expCanvas = exportCanvasRef.current;
        if (expCanvas) {
          if (expCanvas.width !== width || expCanvas.height !== height) {
            expCanvas.width = width;
            expCanvas.height = height;
          }
          const ectx = expCanvas.getContext("2d");
          if (ectx) {
            if (choperisCompareRef.current) {
              drawChoperisStackedCompare(ectx, scratchTo, glCanvas, ovCanvas, width, height);
              // Mirror onto visible overlay canvas so user sees the live stacked comparison in the Player
              const ovCtx = ovCanvas?.getContext("2d");
              if (ovCtx) {
                ovCtx.clearRect(0, 0, width, height);
                ovCtx.drawImage(expCanvas, 0, 0);
              }
            } else {
              ectx.drawImage(glCanvas, 0, 0);
              if (ovCanvas) ectx.drawImage(ovCanvas, 0, 0);
            }
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      const wg = window as unknown as Record<string, unknown>;
      delete wg.__menoCutsStepFrame;
      delete wg.__menoCutsReleaseStep;
    };
  }, []);

  const stepFrame = (delta: number) => {
    setCurrentTimeUs(playbackClock.getTimeUs() + delta * Math.round(US_PER_SEC / draft.fps));
  };

  return (
    <section
      aria-label="Player"
      className="flex flex-col bg-void border-b border-hairline min-h-0 flex-1"
    >
      {shadowProposal && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-elevated border-b border-red-brand/60 text-xs"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-block w-2 h-2 rounded-full bg-red-brand shrink-0" aria-hidden="true" />
            <span className="font-semibold text-ink">
              {previewingShadow ? "Shadow Draft Preview" : "Original Timeline"}
            </span>
            <span className="text-muted truncate hidden sm:inline">
              ({shadowProposal.ops.length} AI edits)
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setPreviewingShadow(!previewingShadow)} className="px-2 py-1 rounded border border-hairline bg-surface text-ink">
              {previewingShadow ? "Show Original" : "Show Shadow"}
            </button>
            <button type="button" onClick={() => commitShadowProposal()} className="px-2.5 py-1 rounded bg-red-cta text-white font-semibold hover:bg-red-brand">
              Commit
            </button>
            <button type="button" onClick={() => discardShadowProposal()} className="px-2 py-1 rounded border border-hairline text-muted hover:text-ink">
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="px-3.5 py-1.5 flex items-center justify-between text-[11px] text-muted border-b border-hairline/60 bg-surface/40">
        <span>Player</span>
        <span className="font-mono text-[10px]">
          {dims.width}x{dims.height} | {draft.fps} fps
        </span>
      </div>

      <div className="relative flex-1 flex items-center justify-center p-3 sm:p-4 overflow-hidden bg-void min-h-[240px]">
        {webglError ? (
          <div role="alert" className="max-w-md p-4 rounded border border-red-brand/50 bg-surface text-xs space-y-1">
            <p className="font-semibold text-ink">WebGL2 Unavailable</p>
            <p className="text-muted">{webglError}</p>
          </div>
        ) : (
          <div
            className="relative flex items-center justify-center max-h-full max-w-full border border-hairline/70 bg-black overflow-hidden"
            style={{
              aspectRatio: `${dims.width} / ${dims.height}`,
              height: draft.aspectRatio === "9:16" ? "100%" : "auto",
              width: draft.aspectRatio === "9:16" ? "auto" : "100%",
              maxWidth: draft.aspectRatio === "9:16" ? "320px" : "820px",
              maxHeight: "100%",
            }}
          >
            <canvas ref={glCanvasRef} width={dims.width} height={dims.height} className="block w-full h-full object-contain" aria-label="Live video preview canvas" />
            <canvas ref={overlayCanvasRef} width={dims.width} height={dims.height} className="pointer-events-none absolute inset-0 w-full h-full object-contain" aria-hidden="true" />

            {!hasVisuals && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-void/90 text-center px-6">
                <p className="text-xs font-medium text-ink">Player ready</p>
                <p className="text-[11px] text-muted mt-1">
                  Import a video or photo on the left, or drop media onto the timeline below.
                </p>
              </div>
            )}

            {compareSplitEnabled && hasVisuals && (
              <>
                <div className="pointer-events-none absolute top-0 bottom-0 w-px bg-ink" style={{ left: `${compareSplitX * 100}%` }} />
                <span className="pointer-events-none absolute top-2 left-2 px-1.5 py-0.5 text-[10px] font-mono bg-void/85 text-ink rounded">ORIGINAL</span>
                <span className="pointer-events-none absolute top-2 right-2 px-1.5 py-0.5 text-[10px] font-mono bg-void/85 text-ink rounded">GRADED</span>
                <input
                  type="range"
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={compareSplitX}
                  onChange={(e) => setCompareSplitX(parseFloat(e.target.value))}
                  aria-label="Before and after split position"
                  className="absolute bottom-3 left-1/2 -translate-x-1/2 w-44 studio-range"
                />
              </>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 items-center gap-2 px-3.5 py-2 bg-surface border-t border-hairline">
        <div className="font-mono text-[11px] text-ink tabular-nums">
          <span ref={timecodeRef}>{formatTimecode(0, draft.fps)}</span>
          <span className="text-muted"> / {formatTimecode(draft.durationUs, draft.fps)}</span>
        </div>

        <div className="flex items-center justify-center gap-1.5">
          <button type="button" onClick={() => stepFrame(-1)} aria-label="Previous frame" className="px-2 py-1 rounded border border-hairline bg-void text-[11px] font-mono text-muted hover:text-ink">
            -1F
          </button>
          <button type="button" onClick={togglePlaying} aria-label={isPlaying ? "Pause" : "Play"} className="min-w-[68px] px-3 py-1 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand transition-colors">
            {isPlaying ? "Pause" : "Play"}
          </button>
          <button type="button" onClick={() => stepFrame(1)} aria-label="Next frame" className="px-2 py-1 rounded border border-hairline bg-void text-[11px] font-mono text-muted hover:text-ink">
            +1F
          </button>
        </div>

        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setAspectRatio(draft.aspectRatio === "16:9" ? "9:16" : draft.aspectRatio === "9:16" ? "1:1" : "16:9")}
            title="Cycle canvas aspect ratio"
            className="px-2 py-1 rounded border border-hairline bg-void text-[11px] font-mono text-ink hover:border-muted"
          >
            {draft.aspectRatio}
          </button>
          <button
            type="button"
            onClick={() => setCompareSplitEnabled(!compareSplitEnabled)}
            aria-pressed={compareSplitEnabled}
            title="Left/Right A/B grade comparison wipe"
            className={`hidden sm:inline-block px-2 py-1 rounded border text-[11px] ${
              compareSplitEnabled ? "border-red-brand text-ink bg-elevated" : "border-hairline text-muted hover:text-ink bg-void"
            }`}
          >
            A/B
          </button>
          <button
            type="button"
            onClick={() => setChoperisCompare(!choperisCompare)}
            aria-pressed={choperisCompare}
            title="Choperis Raw-vs-Edit stacked comparison view (works in live preview and export)"
            className={`hidden md:inline-block px-2 py-1 rounded border text-[11px] ${
              choperisCompare ? "border-red-brand text-white bg-red-cta" : "border-hairline text-muted hover:text-ink bg-void"
            }`}
          >
            Raw vs Edit
          </button>
          <button
            type="button"
            onClick={() => setMotionBlurEnabled(!motionBlurEnabled)}
            aria-pressed={motionBlurEnabled}
            title="Toggle velocity-linked GPU Motion Blur (Gio AMV rule: check graphs OFF first, then turn ON)"
            className={`hidden sm:inline-block px-2 py-1 rounded border text-[11px] font-mono ${
              motionBlurEnabled ? "border-cyan-400/60 text-cyan-300 bg-elevated" : "border-hairline text-muted hover:text-ink bg-void"
            }`}
          >
            MB
          </button>
          <button
            type="button"
            onClick={toggleCaptionsEnabled}
            aria-pressed={captionsEnabled}
            className={`hidden sm:inline-block px-2 py-1 rounded border text-[11px] ${
              captionsEnabled ? "border-muted/50 text-ink bg-elevated" : "border-hairline text-muted hover:text-ink bg-void"
            }`}
          >
            CC
          </button>
        </div>
      </div>
    </section>
  );
}
