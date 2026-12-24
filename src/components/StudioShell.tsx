"use client";

import { useEffect, useRef, useState } from "react";
import { encodeAudioBufferToWav } from "@/engine/audioEngine";
import { exportBrowserMp4, isBrowserMp4Supported } from "@/engine/browserMp4Export";
import { onThisComputer } from "@/engine/thisComputer";
import { US_PER_SEC } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { AiPilotDrawer } from "./AiPilotDrawer";
import {
  triggerLoadDemoProject,
  triggerLoadEmeraldPopPack,
  triggerLoadObsidianVelocityPack,
  triggerLoadRztrcRemakeProject,
  triggerLoadRztrcV2Project,
  triggerLoadXenozRemakeProject,
} from "./fileImporter";
import { triggerLoadRztrcV3Project } from "./rztrcV3";
import { InspectorPanel } from "./InspectorPanel";
import { LeftLibraryPanel } from "./LeftLibraryPanel";
import { mediaRuntime } from "./mediaRuntime";
import { PreviewCanvas } from "./PreviewCanvas";
import { ConnectAi } from "./ConnectAi";
import { ProjectBar, ProjectMenu } from "./ProjectMenu";
import { exportProblem, mayLeave, saveNow, startProjects, useProjects } from "./projectStore";
import { TimelinePanel } from "./TimelinePanel";

export function StudioShell() {
  const exportAbortRef = useRef<AbortController | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [exportState, setExportState] = useState<"idle" | "recording" | "done" | "error">("idle");
  const [exportMode, setExportMode] = useState<"browser-mp4" | "live-webm" | "local-ffmpeg">("browser-mp4");
  const [isLocalHost, setIsLocalHost] = useState(false);
  const [exportFps, setExportFps] = useState<30 | 60>(30);
  const [exportRes, setExportRes] = useState<"720p" | "1080p">("720p");
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatusLabel, setExportStatusLabel] = useState("Rendering...");
  const [exportDownloadUrl, setExportDownloadUrl] = useState<string | null>(null);
  const [exportDownloadExt, setExportDownloadExt] = useState<"mp4" | "webm">("mp4");
  const [exportSizeLabel, setExportSizeLabel] = useState<string | null>(null);
  const [exportWarning, setExportWarning] = useState<string | null>(null);
  const [exportSavedPath, setExportSavedPath] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [loadingAmv, setLoadingAmv] = useState(false);
  const [mobilePane, setMobilePane] = useState<"monitor" | "library" | "inspector">("monitor");

  const draft = useEditorStore((s) => s.draft);
  const statusNotice = useEditorStore((s) => s.statusNotice);
  const aiDrawerOpen = useEditorStore((s) => s.aiDrawerOpen);
  const shadowProposal = useEditorStore((s) => s.shadowProposal);

  const setStatusNotice = useEditorStore((s) => s.setStatusNotice);
  const setAiDrawerOpen = useEditorStore((s) => s.setAiDrawerOpen);
  const clearTimeline = useEditorStore((s) => s.clearTimeline);
  const togglePlaying = useEditorStore((s) => s.togglePlaying);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const trimLeftAtPlayhead = useEditorStore((s) => s.trimLeftAtPlayhead);
  const trimRightAtPlayhead = useEditorStore((s) => s.trimRightAtPlayhead);
  const deleteSelection = useEditorStore((s) => s.deleteSelection);
  const duplicateSegment = useEditorStore((s) => s.duplicateSegment);
  const duplicateAudioSegment = useEditorStore((s) => s.duplicateAudioSegment);
  const addMarkerAtPlayhead = useEditorStore((s) => s.addMarkerAtPlayhead);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);

  useEffect(() => {
    if (!statusNotice) return;
    const t = setTimeout(() => setStatusNotice(null), 4000);
    return () => clearTimeout(t);
  }, [statusNotice, setStatusNotice]);

  // Default to zero-server Browser WebCodecs MP4 everywhere supported; show local FFmpeg only on localhost
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsLocalHost(onThisComputer());
    if (!isBrowserMp4Supported()) {
      setExportMode("live-webm");
    }
  }, []);

  // Auto-load royalty-free Style Packs (?pack=emerald|obsidian) or archived study demos (?amv=xenoz|rztrc)
  useEffect(() => {
    if (typeof window === "undefined") return;
    void startProjects();
    const params = new URLSearchParams(window.location.search);
    const packMode = params.get("pack");
    const amvMode = params.get("amv");
    const loader =
      packMode === "emerald"
        ? triggerLoadEmeraldPopPack
        : packMode === "obsidian"
          ? triggerLoadObsidianVelocityPack
          : amvMode === "rztrc-v3"
            ? triggerLoadRztrcV3Project
            : amvMode === "rztrc-v2"
            ? triggerLoadRztrcV2Project
            : amvMode === "rztrc"
              ? triggerLoadRztrcRemakeProject
              : amvMode === "xenoz"
                ? triggerLoadXenozRemakeProject
                : null;
    if (loader) {
      setLoadingAmv(true);
      void loader()
        .catch((err) =>
          setStatusNotice(err instanceof Error ? err.message : "Could not load preset.")
        )
        .finally(() => setLoadingAmv(false));
    }
  }, [setStatusNotice]);

  // Complete CapCut-aligned keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // While an export runs its window stays, because Cancel and the finished video are in it
        if (exportState !== "recording") setExportOpen(false);
        setShortcutsOpen(false);
        setAiDrawerOpen(false);
        setActiveTool("select");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveNow(true).then(() => {
          const { status, message } = useProjects.getState();
          if (status !== "new") setStatusNotice(message);
        });
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      // The edit on screen is about to go, so a change would be lost. In a running export it would show
      if (useProjects.getState().busy || exportState === "recording") return;

      const key = e.key.toLowerCase();
      if (e.code === "Space") {
        e.preventDefault();
        togglePlaying();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelection();
      } else if (key === "v" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setActiveTool("select");
      } else if (key === "b" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        splitAtPlayhead();
      } else if (key === "b" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setActiveTool("blade");
      } else if (key === "s" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        splitAtPlayhead();
      } else if (key === "q" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        trimLeftAtPlayhead();
      } else if (key === "w" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        trimRightAtPlayhead();
      } else if (key === "m" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        addMarkerAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && key === "d") {
        e.preventDefault();
        const sel = useEditorStore.getState().selection;
        if (sel?.type === "video") duplicateSegment(sel.id);
        else if (sel?.type === "audio") duplicateAudioSegment(sel.id);
      } else if ((e.ctrlKey || e.metaKey) && key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    togglePlaying,
    deleteSelection,
    setActiveTool,
    splitAtPlayhead,
    trimLeftAtPlayhead,
    trimRightAtPlayhead,
    duplicateSegment,
    duplicateAudioSegment,
    addMarkerAtPlayhead,
    undo,
    redo,
    setAiDrawerOpen,
    setStatusNotice,
    exportState,
  ]);

  /** What every kind of export begins with. The signal is what the Cancel button stops */
  const beginExport = (): AbortController => {
    const abort = new AbortController();
    exportAbortRef.current = abort;
    setExportError(null);
    setExportWarning(null);
    // The browser keeps a finished video in memory as long as it has an address
    if (exportDownloadUrl) URL.revokeObjectURL(exportDownloadUrl);
    setExportDownloadUrl(null);
    setExportSavedPath(null);
    setExportSizeLabel(null);
    return abort;
  };

  const endExport = (err: unknown, abort: AbortController, message: string) => {
    if (abort.signal.aborted) {
      setExportState("idle");
      setExportStatusLabel("Export canceled.");
      setExportProgress(0);
    } else {
      setExportError(err instanceof Error ? err.message : message);
      setExportState("error");
    }
  };

  const startOfflineMasterExport = async () => {
    const active = useEditorStore.getState().getActiveDraft();
    const problem = active.durationUs <= 0 ? "Add at least one clip to the timeline before exporting." : exportProblem();
    if (problem) {
      setExportError(problem);
      setExportState("error");
      return;
    }

    const abort = beginExport();
    setExportState("recording");
    setExportProgress(0);
    setExportStatusLabel("Initializing deterministic master renderer...");

    useEditorStore.getState().setIsPlaying(false);
    mediaRuntime.pauseAllVideos();
    mediaRuntime.audioGraph.stop();
    mediaRuntime.setOfflineExportActive(true);

    try {
      mediaRuntime.ensureBuffersForDraft(active);
      const baseH = exportRes === "1080p" ? 1080 : 720;
      const width =
        active.aspectRatio === "9:16"
          ? Math.round((baseH * 9) / 16)
          : active.aspectRatio === "1:1"
            ? baseH
            : Math.round((baseH * 16) / 9);
      const height = baseH;
      const fps = exportFps;
      const totalFrames = Math.max(1, Math.round((active.durationUs / US_PER_SEC) * fps));

      const initRes = await fetch("/api/offline-export?action=init", { method: "POST" });
      if (!initRes.ok) throw new Error("Failed to initialize offline export job.");
      const { jobId } = (await initRes.json()) as { jobId: string };

      // 1. Render lossless 48 kHz WAV audio mix via OfflineAudioContext
      setExportStatusLabel("Rendering 48 kHz stereo audio mix...");
      const sound = await mediaRuntime.renderSound(active, abort.signal, (share) => setExportStatusLabel(`Rendering 48 kHz stereo audio mix: ${Math.round(share * 100)} %`));
      setExportWarning(sound.warning);
      const wavBlob = encodeAudioBufferToWav(sound.buffer);
      const audRes = await fetch(`/api/offline-export?action=audio&jobId=${encodeURIComponent(jobId)}`, {
        method: "POST",
        body: wavBlob,
      });
      if (!audRes.ok) throw new Error("Failed to upload rendered WAV audio.");

      // 2. Deterministically render every single frame at exact t = i / fps (zero dropped frames!)
      const batchSize = 10;
      let batch: Array<{ idx: number; b64: string }> = [];

      for (let i = 0; i < totalFrames; i++) {
        abort.signal.throwIfAborted();
        const frameUs = Math.min(active.durationUs - 1000, Math.round((i / fps) * US_PER_SEC));
        const canvas = await mediaRuntime.renderExactOfflineFrame(frameUs, width, height);
        if (!canvas) throw new Error("Preview canvas renderer is unavailable.");
        const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
        const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        batch.push({ idx: i + 1, b64 });

        if (batch.length >= batchSize || i === totalFrames - 1) {
          const bRes = await fetch(
            `/api/offline-export?action=batch&jobId=${encodeURIComponent(jobId)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ frames: batch }),
            }
          );
          if (!bRes.ok) throw new Error(`Failed uploading frame batch at frame ${i + 1}.`);
          batch = [];
          const pct = Math.min(94, Math.round(((i + 1) / totalFrames) * 94));
          setExportProgress(pct);
          setExportStatusLabel(`Rendering frame ${i + 1} / ${totalFrames} (${width}x${height} @ ${fps}fps)`);
        }
      }

      // 3. Mux locked-FPS H.264 + AAC Master MP4 via FFmpeg
      setExportStatusLabel(`Encoding H.264 + AAC Master MP4 (${fps} fps)...`);
      setExportProgress(97);
      const slug = active.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const finRes = await fetch(
        `/api/offline-export?action=finalize&jobId=${encodeURIComponent(jobId)}&fps=${fps}&name=${encodeURIComponent(slug || "meno-cut-master")}`,
        { method: "POST" }
      );
      if (!finRes.ok) {
        const errJson = (await finRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error || "FFmpeg master encode failed.");
      }
      const fin = (await finRes.json()) as { filePath: string; sizeBytes: number };
      setExportSavedPath(fin.filePath);
      setExportProgress(100);
      setExportStatusLabel("Master MP4 render complete.");
      setExportState("done");
    } catch (err) {
      endExport(err, abort, "Master export failed.");
    } finally {
      mediaRuntime.setOfflineExportActive(false);
    }
  };

  const startBrowserMp4Export = async () => {
    const active = useEditorStore.getState().getActiveDraft();
    const problem = active.durationUs <= 0 ? "Add at least one clip to the timeline before exporting." : exportProblem();
    if (problem) {
      setExportError(problem);
      setExportState("error");
      return;
    }

    const abort = beginExport();
    setExportState("recording");
    setExportProgress(0);
    setExportStatusLabel("Initializing browser H.264 MP4 encoder...");

    useEditorStore.getState().setIsPlaying(false);
    mediaRuntime.pauseAllVideos();
    mediaRuntime.audioGraph.stop();
    mediaRuntime.setOfflineExportActive(true);

    try {
      mediaRuntime.ensureBuffersForDraft(active);
      const baseH = exportRes === "1080p" ? 1080 : 720;
      const width =
        active.aspectRatio === "9:16"
          ? Math.round((baseH * 9) / 16)
          : active.aspectRatio === "1:1"
            ? baseH
            : Math.round((baseH * 16) / 9);
      const height = baseH;

      const result = await exportBrowserMp4({
        draft: active,
        width,
        height,
        fps: exportFps,
        signal: abort.signal,
        renderFrame: (frameUs, w, h) => mediaRuntime.renderExactOfflineFrame(frameUs, w, h),
        renderAudioBuffer: (onProgress) => mediaRuntime.renderSound(active, abort.signal, onProgress),
        onProgress: (pct, label) => {
          setExportProgress(pct);
          setExportStatusLabel(label);
        },
      });

      setExportDownloadUrl(URL.createObjectURL(result.blob));
      setExportDownloadExt("mp4");
      setExportSizeLabel(`${(result.blob.size / (1024 * 1024)).toFixed(2)} MB`);
      setExportWarning(result.warning);
      setExportProgress(100);
      setExportStatusLabel("Browser MP4 render complete.");
      setExportState("done");
    } catch (err) {
      endExport(err, abort, "Browser MP4 export failed.");
    } finally {
      mediaRuntime.setOfflineExportActive(false);
    }
  };

  const startRealExport = async () => {
    if (exportMode === "browser-mp4") {
      await startBrowserMp4Export();
      return;
    }
    if (exportMode === "local-ffmpeg") {
      await startOfflineMasterExport();
      return;
    }
    const canvas = mediaRuntime.getCompositeCanvas();
    const problem = !canvas || draft.durationUs <= 0 ? "Add at least one clip to the timeline before exporting." : exportProblem();
    if (!canvas || problem) {
      setExportError(problem);
      setExportState("error");
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setExportError("MediaRecorder is not supported in this browser.");
      setExportState("error");
      return;
    }

    const abort = beginExport();
    setExportState("recording");
    setExportProgress(0);

    try {
      mediaRuntime.ensureBuffersForDraft(draft);
      setExportStatusLabel("Preparing the sound...");
      const { buffer, warning } = await mediaRuntime.renderSound(draft, abort.signal, (share) => setExportStatusLabel(`Preparing the sound: ${Math.round(share * 100)} %`));
      abort.signal.throwIfAborted();
      setExportStatusLabel("Recording...");
      const audioContext = mediaRuntime.audioGraph.ensureContext();
      const sound = new AudioBufferSourceNode(audioContext, { buffer });
      const soundTrack = audioContext.createMediaStreamDestination();
      sound.connect(soundTrack);
      const videoStream = canvas.captureStream(draft.fps);
      const combined = new MediaStream([...videoStream.getVideoTracks(), ...soundTrack.stream.getAudioTracks()]);

      const preferredTypes = [
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
        "video/mp4",
      ];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || "";
      const recorder = new MediaRecorder(
        combined,
        mimeType ? { mimeType, videoBitsPerSecond: 6_000_000 } : undefined
      );

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const totalMs = Math.max(1000, Math.round((draft.durationUs / US_PER_SEC) * 1000));
      const store = useEditorStore.getState();
      store.setCurrentTimeUs(0);
      store.setIsPlaying(true);

      recorder.start(250);
      sound.start();
      const startedAt = performance.now();
      const progressTimer = setInterval(() => {
        const elapsed = performance.now() - startedAt;
        setExportProgress(Math.min(99, Math.round((elapsed / totalMs) * 100)));
      }, 100);

      try {
        await new Promise<void>((resolve, reject) => {
          recorder.onerror = () => reject(new Error("MediaRecorder encoding error."));
          recorder.onstop = () => resolve();
          abort.signal.addEventListener("abort", () => reject(abort.signal.reason));
          setTimeout(() => {
            if (recorder.state !== "inactive") recorder.stop();
          }, totalMs + 150);
        });
      } finally {
        clearInterval(progressTimer);
        sound.disconnect();
        if (recorder.state !== "inactive") recorder.stop();
        useEditorStore.getState().setIsPlaying(false);
      }

      const blob = new Blob(chunks, { type: mimeType || "video/webm" });
      setExportDownloadUrl(URL.createObjectURL(blob));
      setExportDownloadExt("webm");
      setExportSizeLabel(`${(blob.size / (1024 * 1024)).toFixed(2)} MB`);
      setExportWarning(warning);
      setExportProgress(100);
      setExportState("done");

      if (!onThisComputer()) return;
      // Also persist the rendered file into workspace exports/ folder
      const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      try {
        const res = await fetch(`/api/save-export?name=${encodeURIComponent(slug || "meno-cut")}`, {
          method: "POST",
          body: blob,
        });
        if (res.ok) {
          const json = (await res.json()) as { filePath?: string };
          if (json.filePath) setExportSavedPath(json.filePath);
        }
      } catch {
        // Non-fatal: user can still download via browser link
      }
    } catch (err) {
      useEditorStore.getState().setIsPlaying(false);
      endExport(err, abort, "Export failed.");
    }
  };

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-void text-ink lg:overflow-hidden">
      {/* Clean CapCut-Style Top Bar */}
      <header className="h-11 px-3.5 flex items-center justify-between gap-3 bg-surface border-b border-hairline shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <img
              src="/brand/menocuts-icon.png"
              alt="menoCuts logo"
              width={26}
              height={26}
              className="w-6 h-6 rounded-[5px] border border-white/10 shrink-0"
            />
            <h1 className="max-sm:sr-only font-editorial text-xl font-semibold tracking-tight text-ink whitespace-nowrap leading-none">
              meno<span className="text-red-brand">Cuts</span>
            </h1>
          </div>
          <div className="hidden sm:flex items-center gap-1.5 border-l border-hairline pl-3">
            <button
              type="button"
              onClick={() => mayLeave() && triggerLoadDemoProject()}
              className="px-2 py-1 rounded border border-hairline bg-void text-[11px] text-muted hover:text-ink"
            >
              Demo
            </button>
            <button
              type="button"
              disabled={loadingAmv}
              onClick={() => {
                if (!mayLeave()) return;
                setLoadingAmv(true);
                void triggerLoadEmeraldPopPack()
                  .catch((err) =>
                    setStatusNotice(err instanceof Error ? err.message : "Could not load style pack.")
                  )
                  .finally(() => setLoadingAmv(false));
              }}
              className="px-2 py-1 rounded border border-emerald-400/60 bg-void text-[11px] text-emerald-300 hover:bg-emerald-500 hover:text-void disabled:opacity-50 transition-colors"
            >
              {loadingAmv ? "Loading..." : "Emerald Glow Pop"}
            </button>
            <button
              type="button"
              disabled={loadingAmv}
              onClick={() => {
                if (!mayLeave()) return;
                setLoadingAmv(true);
                void triggerLoadObsidianVelocityPack()
                  .catch((err) =>
                    setStatusNotice(err instanceof Error ? err.message : "Could not load style pack.")
                  )
                  .finally(() => setLoadingAmv(false));
              }}
              className="px-2 py-1 rounded border border-cyan-400/60 bg-void text-[11px] text-cyan-300 hover:bg-cyan-500 hover:text-void disabled:opacity-50 transition-colors"
            >
              Obsidian Velocity
            </button>
            {draft.videoSegments.length > 0 && (
              <button
                type="button"
                onClick={clearTimeline}
                className="px-2 py-1 rounded border border-hairline bg-void text-[11px] text-muted hover:text-red-text"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <ProjectMenu />

        <div className="flex items-center gap-2">
          <ConnectAi />
          <a
            href="https://github.com/menogt/menoCuts"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded border border-hairline bg-void text-xs text-muted hover:text-ink transition-colors"
            title="View menoCuts on GitHub"
          >
            GitHub
          </a>
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            className="hidden sm:block px-2.5 py-1 rounded border border-hairline bg-void text-xs text-muted hover:text-ink"
          >
            Shortcuts
          </button>
          <button
            type="button"
            onClick={() => {
              setExportState("idle");
              setExportError(null);
              setExportOpen(true);
            }}
            className="px-3.5 py-1 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand transition-colors"
          >
            Export
          </button>
        </div>
      </header>

      <ProjectBar />
      {statusNotice && (
        <p
          role="status"
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-40 max-w-[90vw] px-3 py-1.5 rounded bg-elevated border border-hairline shadow-lg text-[11px] text-ink pointer-events-none"
        >
          {statusNotice}
        </p>
      )}

      {/* Mobile View Switcher */}
      <nav
        aria-label="Mobile workspace view switcher"
        className="grid grid-cols-3 lg:hidden border-b border-hairline bg-void"
      >
        {(
          [
            { id: "library", label: "Media & FX" },
            { id: "monitor", label: "Player" },
            { id: "inspector", label: "Details" },
          ] as const
        ).map((pane) => (
          <button
            key={pane.id}
            type="button"
            aria-current={mobilePane === pane.id ? "page" : undefined}
            onClick={() => setMobilePane(pane.id)}
            className={`py-2.5 text-xs font-medium border-b-2 ${
              mobilePane === pane.id
                ? "border-red-brand text-ink bg-surface"
                : "border-transparent text-muted"
            }`}
          >
            {pane.label}
          </button>
        ))}
      </nav>

      {/* 3-Panel Top + Full-Width Bottom Timeline */}
      <main id="editor-main" className="flex-1 flex flex-col min-h-0">
        <div className="flex-1 flex flex-col lg:flex-row min-h-0">
          <div className={`${mobilePane === "library" ? "flex" : "hidden"} lg:flex min-h-0`}>
            <LeftLibraryPanel />
          </div>

          <div className={`${mobilePane === "monitor" ? "flex" : "hidden"} lg:flex flex-1 min-w-0 min-h-0 flex-col`}>
            <PreviewCanvas />
          </div>

          <div className={`${mobilePane === "inspector" ? "flex" : "hidden"} lg:flex min-h-0`}>
            <InspectorPanel />
          </div>
        </div>

        <TimelinePanel />
      </main>

      {/* Floating Bottom-Right AI Pilot Trigger (CapCut EditPilot Placement) */}
      <button
        type="button"
        onClick={() => setAiDrawerOpen(!aiDrawerOpen)}
        aria-expanded={aiDrawerOpen}
        className={`fixed bottom-4 right-4 z-40 px-3.5 py-2 rounded-full border text-xs font-semibold shadow-lg transition-colors flex items-center gap-2 ${
          aiDrawerOpen || shadowProposal
            ? "bg-red-cta border-red-brand text-white"
            : "bg-elevated border-hairline text-ink hover:border-red-brand"
        }`}
      >
        <span
          className={`w-2 h-2 rounded-full ${shadowProposal ? "bg-white" : "bg-red-brand"}`}
          aria-hidden="true"
        />
        <span>AI Pilot</span>
      </button>

      <AiPilotDrawer />

      {/* Export Dialog */}
      {exportOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md rounded border border-hairline bg-surface p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="export-dialog-title" className="text-sm font-semibold text-ink">
                Export Video
              </h2>
              <button
                type="button"
                disabled={exportState === "recording"}
                onClick={() => setExportOpen(false)}
                className="text-xs font-mono text-muted hover:text-ink disabled:invisible"
                aria-label="Close export dialog"
              >
                ESC
              </button>
            </div>

            <div className="space-y-2">
              <div className={`grid gap-1.5 ${isLocalHost ? "grid-cols-3" : "grid-cols-2"}`}>
                <button
                  type="button"
                  disabled={exportState === "recording"}
                  aria-pressed={exportMode === "browser-mp4"}
                  onClick={() => setExportMode("browser-mp4")}
                  className={`p-2 rounded border text-left ${
                    exportMode === "browser-mp4"
                      ? "border-red-brand bg-elevated text-ink"
                      : "border-hairline bg-void text-muted hover:text-ink"
                  }`}
                >
                  <p className="text-xs font-semibold">Master HD MP4</p>
                  <p className="text-[10px] text-muted">Browser WebCodecs, zero server</p>
                </button>
                <button
                  type="button"
                  disabled={exportState === "recording"}
                  aria-pressed={exportMode === "live-webm"}
                  onClick={() => setExportMode("live-webm")}
                  className={`p-2 rounded border text-left ${
                    exportMode === "live-webm"
                      ? "border-red-brand bg-elevated text-ink"
                      : "border-hairline bg-void text-muted hover:text-ink"
                  }`}
                >
                  <p className="text-xs font-semibold">Quick Live WebM</p>
                  <p className="text-[10px] text-muted">Fallback capture, instant</p>
                </button>
                {isLocalHost && (
                  <button
                    type="button"
                    disabled={exportState === "recording"}
                    aria-pressed={exportMode === "local-ffmpeg"}
                    onClick={() => setExportMode("local-ffmpeg")}
                    className={`p-2 rounded border text-left ${
                      exportMode === "local-ffmpeg"
                        ? "border-red-brand bg-elevated text-ink"
                        : "border-hairline bg-void text-muted hover:text-ink"
                    }`}
                  >
                    <p className="text-xs font-semibold">Local FFmpeg</p>
                    <p className="text-[10px] text-muted">Dev machine MP4</p>
                  </button>
                )}
              </div>

              {(exportMode === "browser-mp4" || exportMode === "local-ffmpeg") && (
                <div className="flex items-center justify-between gap-2 p-2.5 rounded bg-void border border-hairline text-xs">
                  <div className="flex items-center gap-1">
                    <span className="text-muted text-[11px] mr-1">Res:</span>
                    {(["720p", "1080p"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        disabled={exportState === "recording"}
                        aria-pressed={exportRes === r}
                        onClick={() => setExportRes(r)}
                        className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                          exportRes === r
                            ? "border-red-brand bg-elevated text-ink"
                            : "border-hairline text-muted hover:text-ink"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-muted text-[11px] mr-1">FPS:</span>
                    {([30, 60] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        disabled={exportState === "recording"}
                        aria-pressed={exportFps === f}
                        onClick={() => setExportFps(f)}
                        className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                          exportFps === f
                            ? "border-red-brand bg-elevated text-ink"
                            : "border-hairline text-muted hover:text-ink"
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="p-3 rounded bg-void border border-hairline text-xs space-y-1 text-muted font-mono">
              <p>Project: {draft.name}</p>
              <p>
                {draft.aspectRatio} | {exportMode === "browser-mp4" || exportMode === "local-ffmpeg" ? `${exportRes} @ ${exportFps} fps` : `${draft.fps} fps`} | {(draft.durationUs / US_PER_SEC).toFixed(1)}s
              </p>
              <p>
                Clips: {draft.videoSegments.length} | Effects: {draft.effects.filter((e) => e.enabled).length}
              </p>
            </div>

            {exportState === "recording" && (
              <div className="space-y-2">
                <div className="flex justify-between text-xs font-mono text-ink gap-2">
                  <span className="truncate">{exportStatusLabel}</span>
                  <span>{exportProgress}%</span>
                </div>
                <div className="h-2 bg-void rounded overflow-hidden border border-hairline">
                  <div className="h-full bg-red-brand transition-all" style={{ width: `${exportProgress}%` }} />
                </div>
              </div>
            )}

            {exportState === "error" && exportError && (
              <p role="alert" className="text-xs text-red-text">{exportError}</p>
            )}

            {exportState === "done" && (exportDownloadUrl || exportSavedPath) && (
              <div className="p-3 rounded bg-elevated border border-hairline space-y-2">
                <p className="text-xs text-ink font-medium">
                  Render complete.{exportSizeLabel ? ` (${exportSizeLabel})` : ""}
                </p>
                {exportWarning && (
                  <p data-testid="export-warning" className="text-[11px] text-amber-300">{exportWarning}</p>
                )}
                {exportSavedPath && (
                  <p className="font-mono text-[10px] text-muted break-all">
                    Saved: {exportSavedPath}
                  </p>
                )}
                {exportDownloadUrl && (
                  <a
                    href={exportDownloadUrl}
                    download={`${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "menocuts-export"}.${exportDownloadExt}`}
                    className="inline-block px-3.5 py-2 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand"
                  >
                    Download Video (.{exportDownloadExt})
                  </a>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              {exportState === "recording" ? (
                <button
                  type="button"
                  onClick={() => exportAbortRef.current?.abort()}
                  className="px-3 py-1.5 rounded border border-red-brand/60 text-xs text-red-text hover:bg-red-cta hover:text-white"
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setExportOpen(false)}
                  className="px-3 py-1.5 rounded border border-hairline text-xs text-muted hover:text-ink"
                >
                  Close
                </button>
              )}
              <button
                type="button"
                disabled={exportState === "recording" || draft.durationUs <= 0}
                onClick={() => void startRealExport()}
                className="px-4 py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand disabled:opacity-45"
              >
                {exportState === "recording" ? "Rendering..." : "Start Export"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shortcuts Dialog */}
      {shortcutsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="shortcuts-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-sm rounded border border-hairline bg-surface p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 id="shortcuts-title" className="text-sm font-semibold text-ink">
                Keyboard Shortcuts
              </h2>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                className="text-xs font-mono text-muted hover:text-ink"
                aria-label="Close shortcuts dialog"
              >
                ESC
              </button>
            </div>
            <dl className="space-y-2 text-xs">
              {[
                ["Space", "Play / Pause"],
                ["V", "Select tool"],
                ["B", "Blade tool (click clip to split)"],
                ["S / Ctrl+B", "Split clip at playhead"],
                ["Q / W", "Trim left / right at playhead"],
                ["M", "Add timeline marker at playhead"],
                ["Delete / Backspace", "Delete selected clip, sticker, audio, FX, or text"],
                ["Ctrl + D", "Duplicate selected clip"],
                ["Ctrl + S", "Save now (also saves by itself)"],
                ["Ctrl + Z / Shift+Z", "Undo / Redo"],
                ["Escape", "Close modal & return to Select tool"],
              ].map(([k, desc]) => (
                <div key={k} className="flex items-center justify-between py-1 border-b border-hairline">
                  <dt className="font-mono text-ink">{k}</dt>
                  <dd className="text-muted">{desc}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
