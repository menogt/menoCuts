"use client";

import { useEffect, useRef, useState } from "react";
import { restoreFonts } from "@/engine/fonts";
import { getDisplayFontFamily } from "@/engine/captions";
import { PingPongCompositor } from "@/engine/compositor";
import { formatTimecode, US_PER_SEC, type AspectRatio } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import {
  composeFrame,
  createScratchCanvases,
  drawTopOverlay,
  driveAsync,
  driveSync,
  planFrame,
  primeUpcoming,
  type FrameSettings,
  type ScratchCanvases,
} from "./frameRenderer";
import { installAgentBridge } from "./agentBridge";
import { mediaRuntime } from "./mediaRuntime";
import { acceptPlan, dropPlan } from "./MusicSyncPanel";
import { playbackClock } from "./playbackClock";
import { projectDrawn } from "./projectStore";

function getDimensionsForAspect(ratio: AspectRatio): { width: number; height: number } {
  if (ratio === "9:16") return { width: 540, height: 960 };
  if (ratio === "1:1") return { width: 720, height: 720 };
  return { width: 960, height: 540 };
}

/** How long the preview keeps drawing at full speed after the last change, and how often it draws once it rests */
const SETTLE_MS = 1500;
const RESTING_MS = 250;

export function PreviewCanvas() {
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const exportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchRef = useRef<ScratchCanvases | null>(null);
  const compositorRef = useRef<PingPongCompositor | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);

  const [webglError, setWebglError] = useState<string | null>(null);
  const [choperisCompare, setChoperisCompare] = useState(false);
  const choperisCompareRef = useRef(false);
  choperisCompareRef.current = choperisCompare;

  const draft = useEditorStore((s) =>
    s.shadowProposal && s.previewingShadow ? s.shadowProposal.draft : s.draft
  );
  const luts = useEditorStore((s) => s.luts);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const compareSplitEnabled = useEditorStore((s) => s.compareSplitEnabled);
  const compareSplitX = useEditorStore((s) => s.compareSplitX);
  const captionsEnabled = useEditorStore((s) => s.draft.captionsEnabled !== false);
  const motionBlurEnabled = useEditorStore((s) => s.draft.motionBlurEnabled !== false);
  const shadowProposal = useEditorStore((s) => s.shadowProposal);
  const previewingShadow = useEditorStore((s) => s.previewingShadow);
  // A plan for the music has no edits to replay, so it only fits the project it was made for
  const isSync = shadowProposal?.ops.length === 0;
  const outdatedSync = useEditorStore((s) => isSync && s.shadowProposal?.baseRevision !== s.draft.revision);

  const togglePlaying = useEditorStore((s) => s.togglePlaying);
  const setCurrentTimeUs = useEditorStore((s) => s.setCurrentTimeUs);
  const setAspectRatio = useEditorStore((s) => s.setAspectRatio);
  const setCompareSplitEnabled = useEditorStore((s) => s.setCompareSplitEnabled);
  const setCompareSplitX = useEditorStore((s) => s.setCompareSplitX);
  const toggleSwitch = useEditorStore((s) => s.toggleSwitch);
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
        document.fonts.load("500 64px 'Cormorant Garamond'"),
        document.fonts.load("600 64px 'Cormorant Garamond'"),
      ]).catch(() => {});
    }

    void restoreFonts();

    const canvas = glCanvasRef.current;
    if (!canvas) return;
    try {
      const comp = new PingPongCompositor(canvas, useEditorStore.getState().luts);
      compositorRef.current = comp;
      setWebglError(null);
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : "Failed to initialize WebGL2 compositor.");
    }

    scratchRef.current = createScratchCanvases();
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

  // Compile the draft's transition and effect shaders ahead of the playhead
  useEffect(() => {
    compositorRef.current?.prewarm(
      draft.videoSegments.map((s) => s.transitionIn.kind),
      draft.effects.map((fx) => fx.kind)
    );
  }, [draft.videoSegments, draft.effects]);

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
    let shown: unknown[] = [];
    let changedAt = 0;
    let drawnAt = 0;
    let failed: unknown = null;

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

    const sizeCanvas = (c: HTMLCanvasElement | null, w: number, h: number) => {
      if (c && (c.width !== w || c.height !== h)) {
        c.width = w;
        c.height = h;
      }
    };

    // Register deterministic frame-by-frame offline renderer (zero dropped frames for MP4 master export)
    mediaRuntime.setOfflineFrameRenderer(async (playUs, width, height) => {
      const state = useEditorStore.getState();
      const active = state.getActiveDraft();
      const comp = compositorRef.current;
      const glCanvas = glCanvasRef.current;
      const ovCanvas = overlayCanvasRef.current;
      const scratch = scratchRef.current;
      const expCanvas = exportCanvasRef.current;
      if (!comp || !glCanvas || !scratch || !expCanvas) return null;

      sizeCanvas(glCanvas, width, height);
      sizeCanvas(ovCanvas, width, height);
      sizeCanvas(expCanvas, width, height);

      const settings: FrameSettings = {
        width,
        height,
        captionsEnabled: state.draft.captionsEnabled !== false,
        motionBlur: state.draft.motionBlurEnabled !== false,
      };
      const plan = planFrame(active, playUs);
      const input = await driveAsync(composeFrame(active, plan, playUs, settings, scratch), (r) =>
        mediaRuntime.seekVideoExact(r.materialId, r.sec)
      );
      // Block on shader compiles: an export must never contain a fallback frame
      if (!comp.render(input, { waitForPrograms: true })) {
        throw new Error("The WebGL compositor could not render this frame.");
      }

      const ovCtx = ovCanvas?.getContext("2d");
      if (ovCtx) drawTopOverlay(ovCtx, active, plan, playUs, settings, scratch.text);

      const ectx = expCanvas.getContext("2d");
      if (ectx) {
        if (choperisCompareRef.current) {
          drawChoperisStackedCompare(ectx, scratch.to, glCanvas, ovCanvas, width, height);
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
    // Lets a recording script on this machine drive the project shown on screen
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname)) wGlobal.__menoCutsStore = useEditorStore;
    const removeAgentBridge = installAgentBridge();
    wGlobal.__menoCutsReleaseStep = () => {
      mediaRuntime.setOfflineExportActive(false);
    };

    const draw = (now: number) => {
      const dtSec = Math.min(0.08, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      if (mediaRuntime.isOfflineExportActive()) return;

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
      const scratch = scratchRef.current;

      // A still picture is not drawn 60 times a second: full speed while something changes and shortly after,
      // then slowly, for video frames, fonts and shaders that arrive late
      const showing = [state, playUs, comp, choperisCompareRef.current];
      if (state.isPlaying || showing.some((value, i) => value !== shown[i])) changedAt = now;
      shown = showing;
      if (now - changedAt > SETTLE_MS && now - drawnAt < RESTING_MS) return;
      drawnAt = now;

      if (comp && glCanvas && scratch) {
        const { width, height } = getDimensionsForAspect(active.aspectRatio);
        sizeCanvas(glCanvas, width, height);
        sizeCanvas(ovCanvas, width, height);

        const settings: FrameSettings = {
          width,
          height,
          captionsEnabled: state.draft.captionsEnabled !== false,
          motionBlur: state.draft.motionBlurEnabled !== false,
        };
        const plan = planFrame(active, playUs);

        mediaRuntime.beginLiveFrame();
        const input = driveSync(composeFrame(active, plan, playUs, settings, scratch), (r) =>
          mediaRuntime.syncVideoFrame(r.materialId, r.sec, state.isPlaying, r.rate, r.volume, r.muted, r.owner, r.range)
        );
        if (state.isPlaying) primeUpcoming(active, plan, playUs);
        mediaRuntime.endLiveFrame();

        comp.render({ ...input, compareSplitX: state.compareSplitEnabled ? state.compareSplitX : -1 });

        // Overlay Canvas: Motion Stickers + Kinetic Captions
        const ovCtx = ovCanvas?.getContext("2d");
        if (ovCtx) drawTopOverlay(ovCtx, active, plan, playUs, settings, scratch.text);

        const expCanvas = exportCanvasRef.current;
        if (expCanvas) {
          sizeCanvas(expCanvas, width, height);
          const ectx = expCanvas.getContext("2d");
          if (ectx) {
            if (choperisCompareRef.current) {
              drawChoperisStackedCompare(ectx, scratch.to, glCanvas, ovCanvas, width, height);
              // Mirror onto the visible overlay canvas so the Player shows the stacked comparison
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
      projectDrawn(active.id);
    };

    const tick = (now: number) => {
      // Asked for first, so a picture that cannot be drawn does not stop the ones after it
      rafId = requestAnimationFrame(tick);
      try {
        draw(now);
      } catch (err) {
        const { draft: edit, setStatusNotice } = useEditorStore.getState();
        // Said once for each state of the edit
        if (failed !== edit) {
          console.error("The preview could not draw this picture:", err);
          setStatusNotice("Something at this point of the timeline cannot be drawn. Undo the last change, or delete what stands there.");
        }
        failed = edit;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      const wg = window as unknown as Record<string, unknown>;
      delete wg.__menoCutsStepFrame;
      delete wg.__menoCutsReleaseStep;
      delete wg.__menoCutsStore;
      removeAgentBridge();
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
              {!previewingShadow ? "Original Timeline" : isSync ? "Sync to music" : "Shadow Draft Preview"}
            </span>
            {!isSync && (
              <span className="text-muted truncate hidden sm:inline">
                ({shadowProposal.ops.length} AI edits)
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setPreviewingShadow(!previewingShadow)} className="px-2 py-1 rounded border border-hairline bg-surface text-ink">
              {previewingShadow ? "Show Original" : isSync ? "Show Plan" : "Show Shadow"}
            </button>
            <button type="button" disabled={outdatedSync} onClick={() => (isSync ? acceptPlan() : commitShadowProposal())} className="px-2.5 py-1 rounded bg-red-cta text-white font-semibold hover:bg-red-brand disabled:opacity-40">
              Commit
            </button>
            <button type="button" onClick={() => (isSync ? dropPlan() : discardShadowProposal())} className="px-2 py-1 rounded border border-hairline text-muted hover:text-ink">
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
            onClick={() => toggleSwitch("motionBlurEnabled")}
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
            onClick={() => toggleSwitch("captionsEnabled")}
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
