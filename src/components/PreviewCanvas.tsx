"use client";

import { useEffect, useRef, useState } from "react";
import { restoreFonts } from "@/engine/fonts";
import { UI_CARD_FONTS } from "@/engine/uiCards";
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
import { Icon } from "./icons";
import { dbToGain, voiceSpans } from "@/engine/voiceDuck";
import { mediaRuntime } from "./mediaRuntime";
import { acceptPlan, dropPlan } from "./MusicSyncPanel";
import { playbackClock } from "./playbackClock";
import { projectDrawn } from "./projectStore";
import { SAFE_ZONES, safePath, type SafeZoneId } from "@/engine/safeZones";
import { StartScreen } from "./StartScreen";

function getDimensionsForAspect(ratio: AspectRatio): { width: number; height: number } {
  if (ratio === "9:16") return { width: 540, height: 960 };
  if (ratio === "1:1") return { width: 720, height: 720 };
  return { width: 960, height: 540 };
}

const ZONE_KEY = "menocuts-safe-zone";

/** How long the preview keeps drawing at full speed after the last change, and how often it draws once it rests */
const SETTLE_MS = 1500;
const RESTING_MS = 250;

const VIEWS = [
  { id: "edit", label: "Edit", title: "Your edit" },
  { id: "split", label: "Split", title: "Before and after the grade, with a line you can drag" },
  { id: "raw", label: "Raw + Edit", title: "The untouched footage above the edit. The export shows it like this too" },
] as const;
const ROUND = "w-8 h-8 lg:w-7 lg:h-7 rounded-full inline-flex items-center justify-center text-muted hover:text-ink hover:bg-elevated";
const TOGGLE = "h-7 px-2 rounded text-[11px] font-medium transition-colors";

export function PreviewCanvas() {
  const playerRef = useRef<HTMLElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const exportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const glowRef = useRef<HTMLCanvasElement | null>(null);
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
  const upright = draft.aspectRatio === "9:16";
  const [zone, setZone] = useState<SafeZoneId | "">("");

  useEffect(() => {
    try {
      const kept = localStorage.getItem(ZONE_KEY) ?? "";
      if (kept in SAFE_ZONES) setZone(kept as SafeZoneId);
    } catch {}
  }, []);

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
        ...UI_CARD_FONTS.map((font) => document.fonts.load(font)),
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
    const allow = () => mediaRuntime.allowSound();
    const taps = ["click", "touchend", "keydown"];
    for (const tap of taps) window.addEventListener(tap, allow, true);
    return () => {
      for (const tap of taps) window.removeEventListener(tap, allow, true);
    };
  }, []);

  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let shown: unknown[] = [];
    let changedAt = 0;
    let drawnAt = 0;
    let glowAt = 0;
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
          active.audioSettings,
          voiceSpans(active)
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
          mediaRuntime.syncVideoFrame(r.materialId, r.sec, state.isPlaying, r.rate, r.volume * dbToGain(active.audioSettings.gainDb ?? 0), r.muted, r.owner, r.range)
        );
        // Also when the playhead has come to rest, so the clips after it are ready when Play is pressed
        if (state.isPlaying || now - changedAt > 300) primeUpcoming(active, playUs, state.isPlaying);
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

        // The picture lights the room around it. A few pixels, a few times a second, are enough for that
        const glow = glowRef.current;
        if (glow && now - glowAt > 120) {
          glowAt = now;
          glow.getContext("2d")?.drawImage(glCanvas, 0, 0, glow.width, glow.height);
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

  const view = choperisCompare ? "raw" : compareSplitEnabled ? "split" : "edit";

  const stepFrame = (delta: number) => {
    setCurrentTimeUs(playbackClock.getTimeUs() + delta * Math.round(US_PER_SEC / draft.fps));
  };

  return (
    <section
      ref={playerRef}
      aria-label="Player"
      className="@container flex flex-col bg-void min-h-0 flex-1"
    >
      {shadowProposal && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-overlay border-b border-overlay-edge/60 text-xs"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-block w-2 h-2 rounded-full bg-violet-400 shrink-0" aria-hidden="true" />
            <span className="font-semibold text-ink">
              {!previewingShadow ? "Your timeline" : isSync ? "Sync to music" : "Preview of the AI edit"}
            </span>
            {!isSync && (
              <span className="text-muted truncate hidden sm:inline">
                ({shadowProposal.ops.length} changes)
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setPreviewingShadow(!previewingShadow)} className="px-2 py-1 rounded border border-hairline bg-surface text-ink">
              {previewingShadow ? "Show original" : isSync ? "Show plan" : "Show AI edit"}
            </button>
            <button type="button" disabled={outdatedSync} onClick={() => (isSync ? acceptPlan() : commitShadowProposal())} className="px-2.5 py-1 rounded bg-red-cta text-white font-semibold hover:bg-red-brand disabled:opacity-40">
              Apply
            </button>
            <button type="button" onClick={() => (isSync ? dropPlan() : discardShadowProposal())} className="px-2 py-1 rounded border border-hairline text-muted hover:text-ink">
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="relative flex-1 bg-void min-h-[44vh] lg:min-h-[200px] overflow-hidden">
        <div className="absolute inset-3 sm:inset-5 flex items-center justify-center" style={{ containerType: "size" }}>
        {webglError ? (
          <div role="alert" className="max-w-md p-4 rounded border border-red-brand/50 bg-surface text-xs space-y-1">
            <p className="font-semibold text-ink">WebGL2 Unavailable</p>
            <p className="text-muted">{webglError}</p>
          </div>
        ) : (
          <div
            className="relative shrink-0"
            style={{
              aspectRatio: `${dims.width} / ${dims.height}`,
              width: `min(100cqw, ${((100 * dims.width) / dims.height).toFixed(3)}cqh)`,
            }}
          >
            <canvas ref={glowRef} width={24} height={14} aria-hidden="true" className={`room-light ${hasVisuals ? "" : "invisible"}`} />
            <div className="absolute inset-0 rounded-xl bg-black overflow-hidden ring-1 ring-hairline shadow-2xl">
            <canvas ref={glCanvasRef} width={dims.width} height={dims.height} className="block w-full h-full object-contain" aria-label="Live video preview canvas" />
            <canvas ref={overlayCanvasRef} width={dims.width} height={dims.height} className="pointer-events-none absolute inset-0 w-full h-full object-contain" aria-hidden="true" />

            {upright && zone && hasVisuals && (
              <div data-testid="safe-zone" className="pointer-events-none absolute inset-0">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
                  <path d={`M0 0H100V100H0Z${safePath(zone)}`} fillRule="evenodd" fill="rgb(10 10 12 / 0.62)" />
                  <path d={safePath(zone)} fill="none" stroke="white" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
                </svg>
                <span className="absolute top-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-void/85 px-1.5 py-0.5 text-[10px] text-ink">{SAFE_ZONES[zone].label} covers the dark part</span>
              </div>
            )}

            {!hasVisuals && <StartScreen />}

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
          </div>
        )}
        </div>
      </div>

      <div className="flex flex-wrap @[560px]:grid @[560px]:grid-cols-[1fr_auto_1fr] items-center justify-center gap-x-3 gap-y-2 px-3 py-2 lg:py-1 bg-bar border-y border-hairline">
        <div role="group" aria-label="View" className="hidden @[560px]:flex w-fit items-center gap-0.5 p-0.5 rounded-full border border-hairline bg-void">
          {VIEWS.map(({ id, label, title }) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              title={title}
              onClick={() => {
                if (compareSplitEnabled !== (id === "split")) setCompareSplitEnabled(id === "split");
                if (choperisCompare !== (id === "raw")) setChoperisCompare(id === "raw");
              }}
              className={`px-2.5 py-1 lg:py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors ${
                view === id ? "bg-elevated text-ink" : "text-muted hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => stepFrame(-1)} aria-label="Previous frame" title="One frame back" className={ROUND}>
            <Icon name="prev" />
          </button>
          <button
            type="button"
            onClick={togglePlaying}
            aria-label={isPlaying ? "Pause" : "Play"}
            title={`${isPlaying ? "Pause" : "Play"} (Space)`}
            className="w-9 h-9 lg:w-7 lg:h-7 rounded-full bg-ink text-void inline-flex items-center justify-center hover:bg-white active:scale-95 transition-transform"
          >
            <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4" aria-hidden="true">
              <path d={isPlaying ? "M6 4h4v16H6zM14 4h4v16h-4z" : "M8 4.500v15L20 12 8 4.500z"} />
            </svg>
          </button>
          <button type="button" onClick={() => stepFrame(1)} aria-label="Next frame" title="One frame forward" className={ROUND}>
            <Icon name="next" />
          </button>
          <div className="ml-1.5 font-mono text-xs text-ink tabular-nums whitespace-nowrap">
            <span ref={timecodeRef}>{formatTimecode(0, draft.fps)}</span>
            <span className="text-muted @min-[560px]:@max-[700px]:hidden"> / {formatTimecode(draft.durationUs, draft.fps)}</span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            onClick={() => toggleSwitch("motionBlurEnabled")}
            aria-pressed={motionBlurEnabled}
            title="Motion blur that follows the speed of the clips"
            className={`${TOGGLE} ${motionBlurEnabled ? "bg-fx text-teal-200" : "text-muted hover:text-ink"}`}
          >
            Blur
          </button>
          <button
            type="button"
            onClick={() => toggleSwitch("captionsEnabled")}
            aria-pressed={captionsEnabled}
            title="Show captions"
            className={`${TOGGLE} ${captionsEnabled ? "bg-fx text-teal-200" : "text-muted hover:text-ink"}`}
          >
            CC
          </button>
          <select
            value={draft.aspectRatio}
            onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
            aria-label="Picture format"
            title={`Picture format, ${dims.width} x ${dims.height}`}
            className="w-[62px] h-7 px-1.5 rounded border border-hairline bg-field font-mono text-[11px] text-ink"
          >
            {([["YouTube, TV", "16:9"], ["TikTok, Reels, Shorts", "9:16"], ["Square post", "1:1"]] as const).map(([place, r]) => (
              <optgroup key={r} label={place}>
                <option value={r}>{r}</option>
              </optgroup>
            ))}
          </select>
          {upright && (
            <span className={`relative ${ROUND} ${zone ? "bg-fx text-teal-200" : ""} focus-within:ring-2 focus-within:ring-red-brand`} title="Show what TikTok, Reels or Shorts cover. It is not in the export">
              <Icon name="phone" />
              <select
                value={zone}
                aria-label="Safe zone"
                onChange={(e) => {
                  setZone(e.target.value as SafeZoneId | "");
                  try {
                    localStorage.setItem(ZONE_KEY, e.target.value);
                  } catch {}
                }}
                className="absolute inset-0 w-full h-full cursor-pointer opacity-0"
              >
                <option value="">No safe zone</option>
                {Object.entries(SAFE_ZONES).map(([id, { label }]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </span>
          )}
          <button
            type="button"
            onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : playerRef.current?.requestFullscreen?.())}
            aria-label="Full screen"
            title="Full screen"
            className={ROUND}
          >
            <Icon name="full" />
          </button>
        </div>
      </div>
    </section>
  );
}
