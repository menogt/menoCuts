"use client";

import {
  analyzeAudioBeats,
  SFX_CATALOG,
  StudioAudioGraph,
  synthesizeDemoTrack,
  synthesizeSfxBuffer,
} from "@/engine/audioEngine";
import { renderDemoScene } from "@/engine/demoFootage";
import type { BeatMap, DraftDocument, SfxKind } from "@/engine/types";

/**
 * Client-only media runtime with glitch-free HTMLVideoElement playback management:
 * - Actually calls video.play() during playback instead of seeking a paused video 7x/sec
 * - Queues scrub seeks while video.seeking === true to prevent keyframe decoder stalls
 * - Holds last-valid decoded frame per video so seeking never flashes black
 * - Supports Freeze Frame capture directly from the active preview
 */

function captureThumbFromSource(src: CanvasImageSource, sw: number, sh: number): string {
  const c = document.createElement("canvas");
  c.width = 240;
  c.height = 135;
  const ctx = c.getContext("2d");
  if (!ctx) return "";
  const scale = Math.max(c.width / Math.max(1, sw), c.height / Math.max(1, sh));
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.fillStyle = "#07080c";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, (c.width - dw) * 0.5, (c.height - dh) * 0.5, dw, dh);
  return c.toDataURL("image/jpeg", 0.72);
}

interface ManagedVideo {
  el: HTMLVideoElement;
  pendingSeekSec: number | null;
  lastFrameCanvas: HTMLCanvasElement;
  hasValidFrame: boolean;
}

interface GeneratedMatteEntry {
  startSec: number;
  fps: number;
  frames: HTMLCanvasElement[];
}

class MediaRuntime {
  public readonly audioGraph = new StudioAudioGraph();
  private videos = new Map<string, ManagedVideo>();
  private imageEls = new Map<string, HTMLImageElement>();
  private generatedMattes = new Map<string, GeneratedMatteEntry>();
  private objectUrls = new Map<string, string>();
  private demoAudioReady = false;
  private compositeCanvas: HTMLCanvasElement | null = null;
  private offlineFrameRenderer:
    | ((timeUs: number, width: number, height: number) => Promise<HTMLCanvasElement | null>)
    | null = null;
  private offlineExportActive = false;
  private activePlayingMaterialId: string | null = null;
  private micRecorder: MediaRecorder | null = null;
  private micStream: MediaStream | null = null;
  private micChunks: BlobPart[] = [];

  public setCompositeCanvas(canvas: HTMLCanvasElement | null): void {
    this.compositeCanvas = canvas;
  }

  public getCompositeCanvas(): HTMLCanvasElement | null {
    return this.compositeCanvas;
  }

  public setOfflineFrameRenderer(
    fn: ((timeUs: number, width: number, height: number) => Promise<HTMLCanvasElement | null>) | null
  ): void {
    this.offlineFrameRenderer = fn;
  }

  public setOfflineExportActive(active: boolean): void {
    this.offlineExportActive = active;
  }

  public isOfflineExportActive(): boolean {
    return this.offlineExportActive;
  }

  public async renderExactOfflineFrame(
    timeUs: number,
    width: number,
    height: number
  ): Promise<HTMLCanvasElement | null> {
    if (!this.offlineFrameRenderer) return null;
    return this.offlineFrameRenderer(timeUs, width, height);
  }

  /** Deterministically seek a video element and await 'seeked' for frame-accurate offline export */
  public async seekVideoExact(
    materialId: string,
    targetSec: number
  ): Promise<{ source: CanvasImageSource; width: number; height: number } | null> {
    const entry = this.videos.get(materialId);
    if (!entry) return null;
    const v = entry.el;
    if (!v.paused) v.pause();
    const dur = Math.max(0.1, v.duration || 1);
    const clamped = Math.max(0, Math.min(dur - 0.015, targetSec));

    if (Math.abs(v.currentTime - clamped) > 0.008 || v.readyState < 2) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          v.removeEventListener("seeked", onSeeked);
          clearTimeout(timer);
          resolve();
        };
        const onSeeked = () => finish();
        const timer = setTimeout(finish, 450);
        v.addEventListener("seeked", onSeeked);
        try {
          v.currentTime = clamped;
        } catch {
          finish();
        }
      });
    }

    if (v.readyState >= 2) {
      this.snapshotVideoFrame(entry);
      return { source: v, width: v.videoWidth || 1280, height: v.videoHeight || 720 };
    }
    if (entry.hasValidFrame) {
      return {
        source: entry.lastFrameCanvas,
        width: entry.lastFrameCanvas.width || 1280,
        height: entry.lastFrameCanvas.height || 720,
      };
    }
    return null;
  }

  public ensureDemoAudio(): void {
    if (this.demoAudioReady) return;
    const ctx = this.audioGraph.ensureContext();
    const buf = synthesizeDemoTrack(ctx);
    this.audioGraph.registerBuffer("audio-demo-124", buf);
    this.demoAudioReady = true;
  }

  public ensureSfxBuffer(kind: SfxKind): {
    id: string;
    name: string;
    durationUs: number;
    beatMap: BeatMap;
  } {
    const id = `audio-sfx-${kind}`;
    const spec = SFX_CATALOG.find((s) => s.kind === kind) ?? SFX_CATALOG[0];
    let buf = this.audioGraph.getBuffer(id);
    if (!buf) {
      const ctx = this.audioGraph.ensureContext();
      buf = synthesizeSfxBuffer(ctx, kind);
      this.audioGraph.registerBuffer(id, buf);
    }
    return {
      id,
      name: spec.name,
      durationUs: Math.round(buf.duration * 1_000_000),
      beatMap: analyzeAudioBeats(buf, 1),
    };
  }

  public ensureBuffersForDraft(draft: DraftDocument): void {
    for (const seg of draft.audioSegments) {
      if (seg.materialId === "audio-demo-124") {
        this.ensureDemoAudio();
      } else if (seg.materialId.startsWith("audio-sfx-")) {
        const kind = seg.materialId.replace("audio-sfx-", "") as SfxKind;
        if (!this.audioGraph.getBuffer(seg.materialId)) {
          this.ensureSfxBuffer(kind);
        }
      }
    }
  }

  /** Extract the audio track from an imported video file into an independent editable AudioBuffer */
  public async extractAudioFromVideo(
    videoMaterialId: string,
    newAudioId: string
  ): Promise<{ durationUs: number; beatMap: BeatMap }> {
    const objectUrl = this.objectUrls.get(videoMaterialId);
    if (!objectUrl) {
      throw new Error("Only imported video files with an audio track can be extracted.");
    }
    const resp = await fetch(objectUrl);
    const arrayBuf = await resp.arrayBuffer();
    const ctx = this.audioGraph.ensureContext();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    this.audioGraph.registerBuffer(newAudioId, decoded);
    const beatMap = analyzeAudioBeats(decoded, 4);
    return {
      durationUs: Math.round(decoded.duration * 1_000_000),
      beatMap,
    };
  }

  /** Start capturing live microphone voiceover */
  public async startVoiceoverRecording(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      throw new Error("Microphone recording is not supported in this browser.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.micStream = stream;
    this.micChunks = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.micChunks.push(ev.data);
    };
    rec.start(100);
    this.micRecorder = rec;
  }

  /** Stop microphone recording and decode into an editable AudioBuffer */
  public async stopVoiceoverRecording(
    newAudioId: string
  ): Promise<{ durationUs: number; beatMap: BeatMap }> {
    const rec = this.micRecorder;
    const stream = this.micStream;
    if (!rec) throw new Error("No active voiceover recording.");

    await new Promise<void>((resolve) => {
      rec.onstop = () => resolve();
      if (rec.state !== "inactive") rec.stop();
      else resolve();
    });

    if (stream) {
      for (const t of stream.getTracks()) t.stop();
    }
    this.micRecorder = null;
    this.micStream = null;

    const blob = new Blob(this.micChunks, { type: rec.mimeType || "audio/webm" });
    this.micChunks = [];
    const arrayBuf = await blob.arrayBuffer();
    const ctx = this.audioGraph.ensureContext();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    this.audioGraph.registerBuffer(newAudioId, decoded);
    const beatMap = analyzeAudioBeats(decoded, 1);
    return {
      durationUs: Math.max(300_000, Math.round(decoded.duration * 1_000_000)),
      beatMap,
    };
  }

  public generateDemoThumbnail(sceneIndex: number): string {
    if (typeof document === "undefined") return "";
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 135;
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    renderDemoScene(ctx, sceneIndex, 1.2, 240, 135);
    return c.toDataURL("image/jpeg", 0.78);
  }

  public async loadUploadedAudio(
    id: string,
    file: File
  ): Promise<{ durationUs: number; beatMap: BeatMap }> {
    const ctx = this.audioGraph.ensureContext();
    const arrayBuf = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    this.audioGraph.registerBuffer(id, decoded);
    const beatMap = analyzeAudioBeats(decoded, 4);
    return {
      durationUs: Math.round(decoded.duration * 1_000_000),
      beatMap,
    };
  }

  public registerVideoElement(
    id: string,
    objectUrl: string
  ): Promise<{
    durationUs: number;
    width: number;
    height: number;
    thumbnailUrl: string;
  }> {
    return new Promise((resolve, reject) => {
      const video = document.createElement("video");
      video.src = objectUrl;
      video.playsInline = true;
      video.preload = "auto";
      video.crossOrigin = "anonymous";
      video.muted = true;

      const lastFrameCanvas = document.createElement("canvas");
      const entry: ManagedVideo = {
        el: video,
        pendingSeekSec: null,
        lastFrameCanvas,
        hasValidFrame: false,
      };

      // Drain queued scrub seeks cleanly on 'seeked' so we never flood the decoder
      video.addEventListener("seeked", () => {
        this.snapshotVideoFrame(entry);
        if (entry.pendingSeekSec !== null) {
          const nextTarget = entry.pendingSeekSec;
          entry.pendingSeekSec = null;
          if (Math.abs(video.currentTime - nextTarget) > 0.02) {
            video.currentTime = nextTarget;
          }
        }
      });

      let settled = false;
      const finish = (thumb: string) => {
        if (settled) return;
        settled = true;
        this.snapshotVideoFrame(entry);
        this.videos.set(id, entry);
        this.objectUrls.set(id, objectUrl);
        resolve({
          durationUs: Math.max(1_000_000, Math.round((video.duration || 5) * 1_000_000)),
          width: video.videoWidth || 1280,
          height: video.videoHeight || 720,
          thumbnailUrl: thumb,
        });
      };

      video.onloadeddata = () => {
        const seekTarget = Math.min(0.4, (video.duration || 1) * 0.12);
        const onInitSeek = () => {
          video.removeEventListener("seeked", onInitSeek);
          const thumb = captureThumbFromSource(
            video,
            video.videoWidth || 1280,
            video.videoHeight || 720
          );
          finish(thumb);
        };
        video.addEventListener("seeked", onInitSeek);
        try {
          video.currentTime = seekTarget;
        } catch {
          video.removeEventListener("seeked", onInitSeek);
          finish(captureThumbFromSource(video, video.videoWidth || 1280, video.videoHeight || 720));
        }
      };

      video.onerror = () => {
        if (!settled) {
          settled = true;
          URL.revokeObjectURL(objectUrl);
          reject(new Error("Could not decode the selected video file."));
        }
      };
    });
  }

  private snapshotVideoFrame(entry: ManagedVideo): void {
    const v = entry.el;
    if (v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) return;
    if (entry.lastFrameCanvas.width !== v.videoWidth || entry.lastFrameCanvas.height !== v.videoHeight) {
      entry.lastFrameCanvas.width = v.videoWidth;
      entry.lastFrameCanvas.height = v.videoHeight;
    }
    const ctx = entry.lastFrameCanvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(v, 0, 0);
      entry.hasValidFrame = true;
    }
  }

  /**
   * Synchronize HTMLVideoElement for smooth glitch-free playback or scrubbing.
   * Returns a guaranteed valid CanvasImageSource (live video or last valid frame if seeking).
   */
  public syncVideoFrame(
    materialId: string,
    targetSec: number,
    isPlaying: boolean,
    playbackRate: number,
    volume: number,
    muted: boolean,
    allowConcurrent = false
  ): { source: CanvasImageSource; width: number; height: number } | null {
    const entry = this.videos.get(materialId);
    if (!entry) return null;
    const v = entry.el;
    const dur = Math.max(0.1, v.duration || 1);
    const clampedTarget = Math.max(0, Math.min(dur - 0.02, targetSec));

    if (isPlaying) {
      // Pause any other primary video unless this is a concurrent matte/V2 companion decoder
      if (!allowConcurrent) {
        if (this.activePlayingMaterialId && this.activePlayingMaterialId !== materialId) {
          const prev = this.videos.get(this.activePlayingMaterialId);
          if (prev && !prev.el.paused) prev.el.pause();
        }
        this.activePlayingMaterialId = materialId;
      }

      const safeRate = Math.max(0.25, Math.min(4, playbackRate));
      if (Math.abs(v.playbackRate - safeRate) > 0.01) {
        v.playbackRate = safeRate;
      }
      v.muted = muted;
      v.volume = Math.max(0, Math.min(1, volume));

      // Only seek when starting playback on a clip or if drift exceeds 0.42s, and never while seeking
      const drift = Math.abs(v.currentTime - clampedTarget);
      if (!v.seeking && (v.paused || drift > 0.42)) {
        v.currentTime = clampedTarget;
      }
      if (v.paused) {
        const p = v.play();
        if (p) {
          p.catch(() => {
            // Autoplay fallback if browser blocks unmuted video before user gesture
            v.muted = true;
            void v.play().catch(() => {});
          });
        }
      }
    } else {
      if (!v.paused) v.pause();
      if (this.activePlayingMaterialId === materialId) {
        this.activePlayingMaterialId = null;
      }
      const drift = Math.abs(v.currentTime - clampedTarget);
      if (drift > 0.03) {
        if (v.seeking) {
          // Queue the latest scrub position instead of flooding the decoder
          entry.pendingSeekSec = clampedTarget;
        } else {
          v.currentTime = clampedTarget;
        }
      }
    }

    // If decoder is mid-seek or not yet ready, return cached last valid frame (zero black flash!)
    if (!v.seeking && v.readyState >= 2) {
      this.snapshotVideoFrame(entry);
      return { source: v, width: v.videoWidth || 1280, height: v.videoHeight || 720 };
    }
    if (entry.hasValidFrame) {
      return {
        source: entry.lastFrameCanvas,
        width: entry.lastFrameCanvas.width || 1280,
        height: entry.lastFrameCanvas.height || 720,
      };
    }
    return null;
  }

  public pauseAllVideos(): void {
    this.activePlayingMaterialId = null;
    for (const entry of this.videos.values()) {
      if (!entry.el.paused) entry.el.pause();
      entry.pendingSeekSec = null;
    }
  }

  public registerImageElement(
    id: string,
    objectUrl: string
  ): Promise<{
    width: number;
    height: number;
    thumbnailUrl: string;
  }> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        this.imageEls.set(id, img);
        this.objectUrls.set(id, objectUrl);
        const thumb = captureThumbFromSource(
          img,
          img.naturalWidth || 1280,
          img.naturalHeight || 720
        );
        resolve({
          width: img.naturalWidth || 1280,
          height: img.naturalHeight || 720,
          thumbnailUrl: thumb,
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Could not decode the selected image file."));
      };
      img.src = objectUrl;
    });
  }

  /** Capture current preview frame as a standalone image material for Freeze Frame */
  public async captureFreezeFrame(id: string): Promise<{
    objectUrl: string;
    thumbnailUrl: string;
    width: number;
    height: number;
  } | null> {
    const canvas = this.compositeCanvas;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!blob) return null;
    const objectUrl = URL.createObjectURL(blob);
    const { width, height, thumbnailUrl } = await this.registerImageElement(id, objectUrl);
    return { objectUrl, thumbnailUrl, width, height };
  }

  public registerGeneratedMatte(id: string, entry: GeneratedMatteEntry): void {
    this.generatedMattes.set(id, entry);
  }

  public isGeneratedMatte(id: string | undefined): boolean {
    if (!id) return false;
    return this.generatedMattes.has(id);
  }

  public getGeneratedMatteFrame(
    id: string,
    sourceSec: number
  ): { source: CanvasImageSource; width: number; height: number } | null {
    const entry = this.generatedMattes.get(id);
    if (!entry || entry.frames.length === 0) return null;
    const rawIdx = Math.round((sourceSec - entry.startSec) * entry.fps);
    const idx = Math.max(0, Math.min(entry.frames.length - 1, rawIdx));
    const frame = entry.frames[idx];
    return { source: frame, width: frame.width, height: frame.height };
  }

  public disposeMedia(id: string): void {
    const entry = this.videos.get(id);
    if (entry) {
      entry.el.pause();
      entry.el.removeAttribute("src");
      entry.el.load();
      this.videos.delete(id);
    }
    this.imageEls.delete(id);
    this.generatedMattes.delete(id);
    const url = this.objectUrls.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      this.objectUrls.delete(id);
    }
  }

  public getImageElement(id: string): HTMLImageElement | undefined {
    return this.imageEls.get(id);
  }
}

export const mediaRuntime = new MediaRuntime();
