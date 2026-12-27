"use client";

import { AudioSampleSink, CanvasSink, Input, MATROSKA, MP4, OGG, QTFF, UrlSource, WEBM, type InputAudioTrack, type WrappedCanvas } from "mediabunny";
import {
  analyzeAudioBeats,
  SFX_CATALOG,
  StudioAudioGraph,
  synthesizeDemoTrack,
  synthesizeSfxBuffer,
  type PlacedSound,
} from "@/engine/audioEngine";
import { SPEECH_RATE } from "@/engine/speech";
import { inPieces, MIN_PLAY_RATE, planSteps, rateSteps, SOUND_RATE, stretchLength, stretchSteps } from "@/engine/clipSound";
import { renderDemoScene } from "@/engine/demoFootage";
import type { BeatMap, DraftDocument, SfxKind } from "@/engine/types";
import { analyzeSong } from "./songAnalysis";

/**
 * Client-only media runtime with glitch-free HTMLVideoElement playback management:
 * - Actually calls video.play() during playback instead of seeking a paused video 7x/sec
 * - Queues scrub seeks while video.seeking === true to prevent keyframe decoder stalls
 * - Holds last-valid decoded frame per video so seeking never flashes black
 * - Keeps a small decoder pool per material so both sides of a cut can move at once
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

/** Waits for an event after which `ready` holds, but not for ever */
function until(video: HTMLVideoElement, event: string, ready: () => boolean, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (ready()) finish();
    };
    const finish = () => {
      window.clearTimeout(timer);
      video.removeEventListener(event, check);
      resolve();
    };
    const timer = window.setTimeout(finish, ms);
    video.addEventListener(event, check);
  });
}

/** A video recorded in a browser does not say how long it is. Sent far past its end, the browser finds the end */
async function findLength(video: HTMLVideoElement): Promise<void> {
  if (video.duration !== Infinity) return;
  const found = until(video, "durationchange", () => Number.isFinite(video.duration), 10_000);
  video.currentTime = 1e7;
  await found;
  const back = until(video, "seeked", () => !video.seeking, 3000);
  video.currentTime = 0;
  await back;
}

interface ManagedVideo {
  el: HTMLVideoElement;
  pendingSeekSec: number | null;
  lastFrameCanvas: HTMLCanvasElement;
  hasValidFrame: boolean;
  /** Source time of lastFrameCanvas */
  frameSec: number;
  /** Segment currently driving this decoder */
  owner: string | null;
  usedTick: number;
}

export interface MediaFrame {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** Reads one file in order without a video element */
interface HiddenReader {
  input: Input;
  sink: CanvasSink;
  frames: AsyncGenerator<WrappedCanvas, void, unknown> | null;
  now: WrappedCanvas | null;
  next: WrappedCanvas | null;
}

const MAX_LIVE_DECODERS = 3;
const MAX_PLAY_RATE = 8;

interface GeneratedMatteEntry {
  startSec: number;
  fps: number;
  frames: HTMLCanvasElement[];
  /** breaks[i]: don't blend frame i into i + 1 (cut or very fast motion) */
  breaks?: boolean[];
  blend?: HTMLCanvasElement;
}

/** Part of a file's sound as 48 kHz channels, silent where the file has none. Null when nothing is there */
async function readSound(
  track: InputAudioTrack,
  fromSec: number,
  toSec: number,
  signal: AbortSignal,
  onProgress: (share: number) => void
): Promise<Float32Array[] | null> {
  let channels: Float32Array[] | null = null;
  let rate = SOUND_RATE;
  let next = NaN;
  for await (const sample of new AudioSampleSink(track).samples(fromSec, toSec)) {
    if (!channels) {
      rate = sample.sampleRate;
      const length = Math.ceil((toSec - fromSec) * rate);
      channels = Array.from({ length: sample.numberOfChannels }, () => new Float32Array(length));
    }
    // Some files round their block times, and a block that is one sample off would click
    const due = Math.round((sample.timestamp - fromSec) * rate);
    const at = Math.abs(due - next) <= 1 ? next : due;
    next = at + sample.numberOfFrames;
    const frameOffset = Math.max(0, -at);
    const frameCount = Math.min(sample.numberOfFrames, channels[0].length - at) - frameOffset;
    if (frameCount > 0) {
      channels.forEach((channel, planeIndex) =>
        sample.copyTo(channel.subarray(at + frameOffset), { planeIndex, format: "f32-planar", frameOffset, frameCount })
      );
    }
    onProgress((sample.timestamp - fromSec) / (toSec - fromSec) / 2);
    sample.close();
    // Leaving the loop stops the decoder as well
    if (signal.aborted) break;
  }
  signal.throwIfAborted();
  if (!channels) return null;
  const count = channels.length;
  // One after the other and in the same list, because a long song fills hundreds of megabytes
  for (let c = 0; c < count; c++) {
    channels[c] = await inPieces(rateSteps(channels[c], rate), signal, (share) => onProgress(0.5 + (c + share) / count / 2));
  }
  return channels;
}

/** Reads displayed width and height after phone rotation metadata, falling back to the video element */
async function displayVideoSize(
  objectUrl: string,
  fallbackW: number,
  fallbackH: number
): Promise<{ width: number; height: number }> {
  const input = new Input({
    source: new UrlSource(objectUrl, { getRetryDelay: () => null }),
    formats: [MP4, QTFF, WEBM, MATROSKA],
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return { width: fallbackW, height: fallbackH };
    const [w, h] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight()]);
    return w > 0 && h > 0 ? { width: Math.round(w), height: Math.round(h) } : { width: fallbackW, height: fallbackH };
  } catch {
    return { width: fallbackW, height: fallbackH };
  } finally {
    input.dispose();
  }
}

class MediaRuntime {
  public readonly audioGraph = new StudioAudioGraph();
  /** Goes up when another project takes over, so files that still load for the one before are not added to it */
  public turn = 0;
  private videos = new Map<string, ManagedVideo[]>();
  private exactVideos = new Map<string, ManagedVideo>();
  private exactQueue = new Map<string, Promise<unknown>>();
  private liveTick = 0;
  private imageEls = new Map<string, HTMLImageElement>();
  private generatedMattes = new Map<string, GeneratedMatteEntry>();
  private objectUrls = new Map<string, string>();
  /** Seconds, for files whose decoders cannot tell the length themselves */
  private lengths = new Map<string, number>();
  /** The file behind each media item, so a project can be saved together with its media */
  private sources = new Map<string, File>();
  private demoAudioReady = false;
  private compositeCanvas: HTMLCanvasElement | null = null;
  private offlineFrameRenderer:
    | ((timeUs: number, width: number, height: number) => Promise<HTMLCanvasElement | null>)
    | null = null;
  private offlineExportActive = false;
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

  /**
   * Seek a dedicated decoder and confirm the requested frame is the one presented.
   * Throws instead of handing a stale frame to an export.
   */
  public seekVideoExact(materialId: string, targetSec: number): Promise<MediaFrame | null> {
    if (!this.videos.has(materialId)) return Promise.resolve(null);
    const prev = this.exactQueue.get(materialId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(() => this.seekExactNow(materialId, targetSec));
    this.exactQueue.set(materialId, next);
    return next;
  }

  /** Media time of the picture each exact decoder last presented */
  private exactShown = new WeakMap<HTMLVideoElement, number>();

  private lengthOf(id: string, v: HTMLVideoElement): number {
    return Math.max(0.1, (v.duration === Infinity ? this.lengths.get(id) : v.duration) || 1);
  }

  /** Where the file of a material can be read in this tab */
  public urlOf(id: string): string | undefined {
    return this.objectUrls.get(id);
  }

  private hiddenReaders = new Map<string, Promise<HiddenReader | null>>();

  /**
   * Browsers do not paint video elements in a tab nobody sees, but an AI may be editing in it (see agentLink.ts)
   * or an export may be running. There the frames are decoded without an element.
   */
  private async readHidden(materialId: string, targetSec: number): Promise<MediaFrame | null> {
    const url = this.objectUrls.get(materialId);
    if (!url) return null;
    let opening = this.hiddenReaders.get(materialId);
    if (!opening) {
      opening = (async () => {
        const input = new Input({ source: new UrlSource(url, { getRetryDelay: () => null }), formats: [MP4, QTFF, WEBM, MATROSKA] });
        const track = await input.getPrimaryVideoTrack();
        if (track && (await track.canDecode())) return { input, sink: new CanvasSink(track, { alpha: true, poolSize: 4 }), frames: null, now: null, next: null };
        input.dispose();
        return null;
      })().catch(() => null);
      this.hiddenReaders.set(materialId, opening);
    }
    const r = await opening;
    if (!r) return null;
    // Reading on is much faster than starting again at the last key frame
    if (!r.frames || !r.now || targetSec < r.now.timestamp || targetSec > r.now.timestamp + 3) {
      await r.frames?.return();
      r.frames = r.sink.canvases(Math.max(0, targetSec));
      r.now = (await r.frames.next()).value ?? null;
      r.next = (await r.frames.next()).value ?? null;
    }
    while (r.next && r.next.timestamp <= targetSec + 0.0005) {
      r.now = r.next;
      r.next = (await r.frames.next()).value ?? null;
    }
    return r.now && { source: r.now.canvas, width: r.now.canvas.width, height: r.now.canvas.height };
  }

  private closeHidden(id: string): void {
    void this.hiddenReaders.get(id)?.then(async (r) => {
      await r?.frames?.return();
      r?.input.dispose();
    });
    this.hiddenReaders.delete(id);
  }

  private async seekExactNow(materialId: string, targetSec: number): Promise<MediaFrame | null> {
    let entry = this.exactVideos.get(materialId);
    if (!entry) {
      const url = this.objectUrls.get(materialId);
      if (!url) return null;
      entry = this.createDecoder(url);
      this.exactVideos.set(materialId, entry);
    }
    const v = entry.el;
    if (document.hidden) {
      const frame = await this.readHidden(materialId, Math.max(0, Math.min(this.lengthOf(materialId, v) - 0.015, targetSec)));
      if (frame) return frame;
    }

    const waitFor = (event: string, ms: number, start?: () => void) =>
      new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          v.removeEventListener(event, finish);
          v.removeEventListener("error", finish);
          resolve();
        };
        const timer = setTimeout(finish, ms);
        v.addEventListener(event, finish);
        v.addEventListener("error", finish);
        start?.();
      });

    if (v.readyState < 2) await waitFor("loadeddata", 8000);
    const dur = this.lengthOf(materialId, v);
    const target = Math.max(0, Math.min(dur - 0.015, targetSec));
    const onTarget = () => !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - target) < 0.006;

    // "seeked" can fire while the element still paints the old picture, so also wait for the
    // frame callback. A seek inside the frame already on show never triggers one.
    const presented = (ms: number) =>
      new Promise<number | null>((resolve) => {
        if (!v.requestVideoFrameCallback) return resolve(target);
        const timer = setTimeout(() => {
          v.cancelVideoFrameCallback(id);
          resolve(null);
        }, ms);
        const id = v.requestVideoFrameCallback((_, meta) => {
          clearTimeout(timer);
          resolve(meta.mediaTime);
        });
      });

    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0 || !onTarget()) {
        const shown = this.exactShown.get(v);
        const near = shown !== undefined && Math.abs(shown - target) < 0.045;
        let frameTime = presented(1500 * (attempt + 1));
        // Retries nudge the time so the element can't treat the seek as a no-op
        await waitFor("seeked", 1500 * (attempt + 1), () => {
          v.currentTime = target + attempt * 0.001;
        });
        if (near) frameTime = Promise.race([frameTime, new Promise<null>((r) => setTimeout(() => r(null), 50))]);
        const at = await frameTime;
        if (at !== null) this.exactShown.set(v, at);
        else if (!near) continue;
      }
      if (onTarget()) {
        return { source: v, width: v.videoWidth || 1280, height: v.videoHeight || 720 };
      }
    }
    // Hidden while it was waiting
    const frame = document.hidden ? await this.readHidden(materialId, target) : null;
    if (frame) return frame;
    throw new Error(`Could not decode the frame at ${target.toFixed(3)}s of "${materialId}".`);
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

  /** Throws when another project was opened since `turn`, because its sound is gone with the project before */
  private stillOpen(turn: number): void {
    if (this.turn !== turn) throw new Error("Not added, because another project was opened.");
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
    const { turn } = this;
    const file =
      (await this.sourceFile(videoMaterialId)) ?? new File([await fetch(objectUrl).then((r) => r.blob())], `${newAudioId}.mp4`, { type: "video/mp4" });
    const ctx = this.audioGraph.ensureContext();
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    this.audioGraph.registerBuffer(newAudioId, decoded);
    this.sources.set(newAudioId, file);
    const beatMap = await analyzeSong(decoded, 4);
    this.stillOpen(turn);
    return {
      durationUs: Math.round(decoded.duration * 1_000_000),
      beatMap,
    };
  }

  /**
   * The sound the video clips make in the preview, for the export mix. Only the parts that are
   * heard are decoded, one at a time. A file that can't be read is left out and named in `warning`.
   */
  public async renderClipSounds(
    draft: DraftDocument,
    signal: AbortSignal,
    onProgress: (share: number) => void
  ): Promise<{ sounds: PlacedSound[]; warning: string | null }> {
    const plan = await inPieces(planSteps(draft), signal);
    const total = plan.reduce((sum, clip) => sum + clip.endSec - clip.startSec, 0);
    let done = 0;
    const sounds: PlacedSound[] = [];
    const unreadable: string[] = [];
    for (const { id, name } of draft.materials.videos) {
      const clips = plan.filter((clip) => clip.materialId === id);
      const url = this.objectUrls.get(id);
      if (!clips.length || !url) continue;
      const input = new Input({
        // Without this a dead URL is asked again for ever
        source: new UrlSource(url, { getRetryDelay: () => null }),
        formats: [MP4, QTFF, WEBM, MATROSKA, OGG],
      });
      try {
        if (!(await input.getAudioTracks()).length) continue;
        const [track] = await input.getAudioTracks({ filter: (t) => t.canDecode() });
        if (!track) throw new Error("No decoder for this sound.");
        for (const clip of clips) {
          // A little more on both sides, for the fade-out and the search for look-alike spots. From a
          // whole second, or the decoded blocks fall between two samples and tick where they meet
          const fromSec = Math.floor(clip.sourceAt(clip.startSec) - 0.1);
          const part = (from: number, to: number) => (share: number) =>
            onProgress((done + (from + (to - from) * share) * (clip.endSec - clip.startSec)) / total);
          const source = await readSound(track, fromSec, clip.sourceAt(clip.endSec) + 0.1, signal, part(0, 0.6));
          if (source) {
            const buffer = new AudioBuffer({ length: stretchLength(clip), numberOfChannels: source.length, sampleRate: SOUND_RATE });
            const out = source.map((_, c) => buffer.getChannelData(c));
            await inPieces(stretchSteps(source, fromSec, clip, out), signal, part(0.6, 1));
            sounds.push({ startSec: Math.round(clip.startSec * SOUND_RATE) / SOUND_RATE, buffer });
          }
          done += clip.endSec - clip.startSec;
        }
      } catch (err) {
        signal.throwIfAborted();
        console.warn(`The sound of "${name}" could not be read:`, err);
        unreadable.push(`"${name}"`);
      } finally {
        input.dispose();
      }
    }
    const warning = unreadable.length
      ? `The sound of ${unreadable.join(", ")} could not be read, so it is missing from this video.`
      : null;
    return { sounds, warning };
  }

  /** The sound of a video as the speech model hears it: one channel, 16 kHz. Null when it has none */
  public async speechSound(id: string, signal: AbortSignal, onProgress: (share: number) => void): Promise<Float32Array | null> {
    const url = this.objectUrls.get(id);
    if (!url) throw new Error("The file of this video is not loaded.");
    const input = new Input({ source: new UrlSource(url, { getRetryDelay: () => null }), formats: [MP4, QTFF, WEBM, MATROSKA, OGG] });
    try {
      if (!(await input.getAudioTracks()).length) return null;
      const [track] = await input.getAudioTracks({ filter: (t) => t.canDecode() });
      if (!track) throw new Error("This browser cannot read the sound of this video.");
      const length = await input.computeDuration();
      const all = new Float32Array(Math.ceil(length * SPEECH_RATE));
      // A minute at a time, because a long talk as full sound fills the memory
      const PIECE = 60;
      for (let from = 0; from < length; from += PIECE) {
        const to = Math.min(length, from + PIECE);
        const channels = await readSound(track, from, to, signal, (share) => onProgress((from + share * (to - from)) / length));
        if (!channels) continue;
        const ctx = new OfflineAudioContext(1, Math.ceil((to - from) * SPEECH_RATE), SPEECH_RATE);
        const buffer = ctx.createBuffer(channels.length, channels[0].length, SOUND_RATE);
        channels.forEach((c, i) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, i));
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start();
        const heard = (await ctx.startRendering()).getChannelData(0);
        const at = Math.round(from * SPEECH_RATE);
        all.set(heard.subarray(0, Math.min(heard.length, all.length - at)), at);
      }
      return all;
    } finally {
      input.dispose();
    }
  }

  /** Everything that is heard in the edit, the same for every kind of export. Fails with an AbortError when `signal` stops it */
  public async renderSound(
    draft: DraftDocument,
    signal: AbortSignal,
    onProgress: (share: number) => void
  ): Promise<{ buffer: AudioBuffer; warning: string | null }> {
    const clips = await this.renderClipSounds(draft, signal, onProgress);
    const buffer = await this.audioGraph.renderOfflineAudioBuffer(
      draft.audioSegments,
      draft.durationUs,
      draft.trackControls.audio.muted,
      draft.audioSettings,
      clips.sounds
    );
    return { buffer, warning: clips.warning };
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
    const { turn } = this;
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

    const file = new File(this.micChunks, `${newAudioId}.webm`, { type: rec.mimeType || "audio/webm" });
    this.micChunks = [];
    const ctx = this.audioGraph.ensureContext();
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    this.audioGraph.registerBuffer(newAudioId, decoded);
    this.sources.set(newAudioId, file);
    const beatMap = await analyzeSong(decoded, 1);
    this.stillOpen(turn);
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
    file: File,
    known?: BeatMap
  ): Promise<{ durationUs: number; beatMap: BeatMap }> {
    const ctx = this.audioGraph.ensureContext();
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    this.audioGraph.registerBuffer(id, decoded);
    this.sources.set(id, file);
    const beatMap = known ?? (await analyzeSong(decoded, 4));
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
      const entry = this.createDecoder(objectUrl);
      const video = entry.el;

      let settled = false;
      const finish = (thumb: string) => {
        if (settled) return;
        settled = true;
        this.snapshotVideoFrame(entry);
        this.objectUrls.set(id, objectUrl);
        this.lengths.set(id, video.duration);
        // Second decoder is warmed up front so the first transition has a live handle
        this.videos.set(id, [entry, this.createDecoder(objectUrl)]);
        const fallbackW = video.videoWidth || 1280;
        const fallbackH = video.videoHeight || 720;
        void displayVideoSize(objectUrl, fallbackW, fallbackH).then(({ width, height }) =>
          resolve({
            durationUs: Math.max(1_000_000, Math.round((video.duration || 5) * 1_000_000)),
            width,
            height,
            thumbnailUrl: thumb,
          })
        );
      };

      const fail = (reason: string) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(objectUrl);
        reject(new Error(reason));
      };

      video.onloadeddata = async () => {
        await findLength(video);
        if (video.duration === Infinity) return fail("It does not say how long it is. Convert it to MP4, then import that file.");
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
        // A file with a damaged index may never get there; its first frame will do
        window.setTimeout(() => settled || onInitSeek(), 3000);
        try {
          video.currentTime = seekTarget;
        } catch {
          video.removeEventListener("seeked", onInitSeek);
          finish(captureThumbFromSource(video, video.videoWidth || 1280, video.videoHeight || 720));
        }
      };

      video.onerror = () => fail("Could not decode the selected video file.");
    });
  }

  private createDecoder(objectUrl: string): ManagedVideo {
    const video = document.createElement("video");
    video.src = objectUrl;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.muted = true;

    const entry: ManagedVideo = {
      el: video,
      pendingSeekSec: null,
      lastFrameCanvas: document.createElement("canvas"),
      hasValidFrame: false,
      frameSec: 0,
      owner: null,
      usedTick: -1,
    };

    // Drain queued scrub seeks cleanly on 'seeked' so we never flood the decoder
    video.addEventListener("seeked", () => {
      this.snapshotVideoFrame(entry);
      if (entry.pendingSeekSec !== null) {
        const nextTarget = entry.pendingSeekSec;
        entry.pendingSeekSec = null;
        if (Math.abs(video.currentTime - nextTarget) > 0.008) {
          video.currentTime = nextTarget;
        }
      }
    });
    return entry;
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
      entry.frameSec = v.currentTime;
    }
  }

  /** The decoder already driving `owner`, else the idle one parked closest to the target */
  private acquireDecoder(materialId: string, owner: string, targetSec: number): ManagedVideo | null {
    const pool = this.videos.get(materialId);
    if (!pool) return null;
    let entry = pool.find((e) => e.owner === owner);
    if (!entry) {
      const distance = (e: ManagedVideo) => Math.abs(e.el.currentTime - targetSec);
      entry = pool.filter((e) => e.usedTick !== this.liveTick).sort((a, b) => distance(a) - distance(b))[0];
      const url = this.objectUrls.get(materialId);
      if (!entry && url && pool.length < MAX_LIVE_DECODERS) {
        entry = this.createDecoder(url);
        pool.push(entry);
      }
      entry ??= pool[0];
      entry.owner = owner;
      entry.pendingSeekSec = null;
    }
    entry.usedTick = this.liveTick;
    return entry;
  }

  private seekWhenIdle(entry: ManagedVideo, sec: number, tolerance: number): void {
    const v = entry.el;
    if (v.seeking) {
      // Queue the latest position instead of flooding the decoder
      entry.pendingSeekSec = sec;
    } else if (Math.abs(v.currentTime - sec) > tolerance) {
      v.currentTime = sec;
    }
  }

  public beginLiveFrame(): void {
    this.liveTick++;
  }

  /** Pause every decoder the frame that was just drawn didn't ask for */
  public endLiveFrame(): void {
    for (const pool of this.videos.values()) {
      for (const e of pool) {
        if (e.usedTick !== this.liveTick && !e.el.paused) e.el.pause();
      }
    }
  }

  /** Park an idle decoder on an upcoming clip's first frame so the cut doesn't wait on a seek */
  public primeVideo(materialId: string, owner: string, targetSec: number): void {
    const entry = this.acquireDecoder(materialId, owner, targetSec);
    if (!entry) return;
    if (!entry.el.paused) entry.el.pause();
    this.seekWhenIdle(entry, Math.max(0, targetSec), 0.05);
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
    owner: string,
    range: [number, number] = [0, Infinity]
  ): MediaFrame | null {
    const entry = this.acquireDecoder(materialId, owner, targetSec);
    if (!entry) return null;
    const v = entry.el;
    const dur = this.lengthOf(materialId, v);
    const clampedTarget = Math.max(0, Math.min(dur - 0.02, targetSec));
    // play() on an ended element restarts from zero, so the tail is seek-driven too
    const seekDriven = playbackRate < MIN_PLAY_RATE || clampedTarget > dur - 0.08;
    const inRange = (sec: number) => sec >= range[0] - 0.03 && sec <= range[1] + 0.03;
    // A lagging decoder may be a little behind, but never in the neighbouring shot
    const strayed = !inRange(v.currentTime);

    if (isPlaying && !seekDriven) {
      v.muted = muted;
      v.volume = Math.max(0, Math.min(1, volume));

      const drift = clampedTarget - v.currentTime;
      // Silent decoders can be re-timed freely; audible ones only jump on large drift
      const limit = muted ? 0.2 : 0.42;
      if (!v.seeking && (strayed || Math.abs(drift) > limit || (v.paused && Math.abs(drift) > 0.04))) {
        v.currentTime = clampedTarget;
      }
      const catchUp = muted && !v.seeking ? Math.max(-0.2, Math.min(0.2, drift * 1.5)) : 0;
      const safeRate = Math.max(MIN_PLAY_RATE, Math.min(MAX_PLAY_RATE, playbackRate * (1 + catchUp)));
      if (Math.abs(v.playbackRate - safeRate) > 0.01) {
        v.playbackRate = safeRate;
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
      this.seekWhenIdle(entry, clampedTarget, isPlaying ? 0.008 : 0.03);
    }

    // If decoder is mid-seek or not yet ready, return cached last valid frame (zero black flash!)
    if (!v.seeking && v.readyState >= 2 && inRange(v.currentTime)) {
      this.snapshotVideoFrame(entry);
      return { source: v, width: v.videoWidth || 1280, height: v.videoHeight || 720 };
    }
    // Any sibling's cache may be closer to the target than this decoder's own
    const cached = (this.videos.get(materialId) ?? [])
      .filter((e) => e.hasValidFrame)
      // Frames from this clip's own span win over merely nearer ones
      .sort(
        (a, b) =>
          Number(inRange(b.frameSec)) - Number(inRange(a.frameSec)) ||
          Math.abs(a.frameSec - clampedTarget) - Math.abs(b.frameSec - clampedTarget)
      )[0];
    if (cached) {
      return {
        source: cached.lastFrameCanvas,
        width: cached.lastFrameCanvas.width || 1280,
        height: cached.lastFrameCanvas.height || 720,
      };
    }
    return null;
  }

  public pauseAllVideos(): void {
    for (const pool of this.videos.values()) {
      for (const entry of pool) {
        if (!entry.el.paused) entry.el.pause();
        entry.pendingSeekSec = null;
      }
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

  public generatedMatte(id: string): GeneratedMatteEntry | undefined {
    return this.generatedMattes.get(id);
  }

  public keepSource(id: string, file: File): void {
    this.sources.set(id, file);
  }

  /** The address the file of a media item plays from */
  public mediaUrl(id: string): string | undefined {
    return this.objectUrls.get(id);
  }

  /** Null for media that came with the app or was never loaded */
  public async sourceFile(id: string): Promise<File | null> {
    const known = this.sources.get(id);
    if (known) return known;
    const url = this.objectUrls.get(id);
    if (!url?.startsWith("blob:")) return null;
    const blob = await fetch(url).then((r) => r.blob());
    const file = new File([blob], `${id}.${blob.type.split("/")[1]?.replace("jpeg", "jpg") || "mp4"}`, { type: blob.type });
    this.sources.set(id, file);
    return file;
  }

  /** Frees everything of the open project, before another one opens */
  public closeProject(): void {
    for (const id of new Set([...this.videos.keys(), ...this.imageEls.keys(), ...this.generatedMattes.keys()])) this.disposeMedia(id);
    this.sources.clear();
    this.audioGraph.closeProject();
    this.demoAudioReady = false;
  }

  public isGeneratedMatte(id: string | undefined): boolean {
    if (!id) return false;
    return this.generatedMattes.has(id);
  }

  public getGeneratedMatteFrame(id: string, sourceSec: number): MediaFrame | null {
    const entry = this.generatedMattes.get(id);
    if (!entry || entry.frames.length === 0) return null;
    const last = entry.frames.length - 1;
    const pos = Math.max(0, Math.min(last, (sourceSec - entry.startSec) * entry.fps));
    const i = Math.floor(pos);
    const f = pos - i;
    let frame = entry.frames[f < 0.5 ? i : Math.min(last, i + 1)];
    if (f > 0.02 && f < 0.98 && i < last && !entry.breaks?.[i]) {
      // Mattes are sampled well below timeline fps, so cross-fade neighbours
      const blend = (entry.blend ??= document.createElement("canvas"));
      const a = entry.frames[i];
      if (blend.width !== a.width || blend.height !== a.height) {
        blend.width = a.width;
        blend.height = a.height;
      }
      const ctx = blend.getContext("2d");
      if (ctx) {
        ctx.globalAlpha = 1;
        ctx.drawImage(a, 0, 0);
        ctx.globalAlpha = f;
        ctx.drawImage(entry.frames[i + 1], 0, 0, a.width, a.height);
        frame = blend;
      }
    }
    return { source: frame, width: frame.width, height: frame.height };
  }

  public disposeMedia(id: string): void {
    const exact = this.exactVideos.get(id);
    for (const entry of [...(this.videos.get(id) ?? []), ...(exact ? [exact] : [])]) {
      entry.el.pause();
      entry.el.removeAttribute("src");
      entry.el.load();
    }
    this.videos.delete(id);
    this.exactVideos.delete(id);
    this.exactQueue.delete(id);
    this.closeHidden(id);
    this.imageEls.delete(id);
    this.generatedMattes.delete(id);
    this.sources.delete(id);
    this.lengths.delete(id);
    this.audioGraph.dropBuffer(id);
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
