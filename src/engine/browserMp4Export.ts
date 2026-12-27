import { breathe } from "./breathe";
import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  Quality,
} from "mediabunny";
import { US_PER_SEC, type DraftDocument } from "./types";

export interface BrowserMp4ExportOptions {
  draft: DraftDocument;
  width: number;
  height: number;
  fps: 30 | 60;
  renderFrame: (timeUs: number, width: number, height: number) => Promise<HTMLCanvasElement | null>;
  /** `warning` tells the user what is missing from the sound. `onProgress` gets the share that is done */
  renderAudioBuffer: (onProgress: (share: number) => void) => Promise<{ buffer: AudioBuffer; warning: string | null }>;
  onProgress?: (pct: number, label: string) => void;
  signal?: AbortSignal;
}

export interface BrowserMp4ExportResult {
  blob: Blob;
  width: number;
  height: number;
  fps: number;
  totalFrames: number;
  audioCodec: string | null;
  warning: string | null;
}

/**
 * Check whether the current browser exposes WebCodecs video encoding APIs
 * needed for zero-server MP4 rendering via `mediabunny`.
 */
export function isBrowserMp4Supported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof VideoEncoder !== "undefined" &&
    typeof VideoFrame !== "undefined"
  );
}

/** Reacts to Cancel at once, also while something runs that nobody can stop */
function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((ok, fail) => {
    signal?.addEventListener("abort", () => fail(new DOMException("Export canceled.", "AbortError")), { once: true });
    work.then(ok, fail);
  });
}

/**
 * Deterministically render the active timeline directly into a fast-start H.264 MP4
 * inside the browser using WebCodecs + `mediabunny` (zero server GPU or local FFmpeg needed).
 */
export async function exportBrowserMp4(
  opts: BrowserMp4ExportOptions
): Promise<BrowserMp4ExportResult> {
  if (!isBrowserMp4Supported()) {
    throw new Error("WebCodecs is unavailable in this browser. Use Quick Live WebM instead.");
  }

  const evenW = Math.max(2, opts.width & ~1);
  const evenH = Math.max(2, opts.height & ~1);
  const fps = opts.fps;
  const totalFrames = Math.max(1, Math.round((opts.draft.durationUs / US_PER_SEC) * fps));
  const videoBitrate = Math.min(evenW, evenH) >= 1080 ? 8_000_000 : 5_000_000;

  opts.onProgress?.(2, "Checking browser H.264 & audio encoders...");

  const videoCodec = await getFirstEncodableVideoCodec(["avc"], {
    width: evenW,
    height: evenH,
    frameRate: fps,
    quality: new Quality({ bitrate: videoBitrate }),
  });
  if (!videoCodec) {
    throw new Error(
      "This browser cannot encode H.264 MP4 via WebCodecs. Switch to Quick Live WebM."
    );
  }

  // Prefer AAC for universal MP4 playback; fall back to Opus if AAC encoder is unavailable.
  let audioCodec: "aac" | "opus" | null = null;
  let warning: string | null = null;
  if (typeof AudioEncoder !== "undefined") {
    const picked = await getFirstEncodableAudioCodec(["aac", "opus"], {
      numberOfChannels: 2,
      sampleRate: 48000,
      quality: QUALITY_HIGH,
    });
    if (picked === "aac" || picked === "opus") {
      audioCodec = picked;
    } else {
      warning = "Audio encoder unavailable in this browser; exported video-only MP4.";
    }
  } else {
    warning = "AudioEncoder unavailable in this browser; exported video-only MP4.";
  }

  if (opts.signal?.aborted) {
    throw new DOMException("Export canceled.", "AbortError");
  }

  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = evenW;
  exportCanvas.height = evenH;
  const ectx = exportCanvas.getContext("2d");
  if (!ectx) {
    throw new Error("Could not allocate 2D export canvas.");
  }

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });

  const videoSource = new CanvasSource(exportCanvas, {
    codec: videoCodec,
    quality: new Quality({ bitrate: videoBitrate }),
    keyFrameInterval: 2,
  });
  output.addVideoTrack(videoSource, { frameRate: fps });

  let audioSource: AudioBufferSource | null = null;
  if (audioCodec) {
    audioSource = new AudioBufferSource({
      codec: audioCodec,
      quality: QUALITY_HIGH,
    });
    output.addAudioTrack(audioSource);
  }

  await output.start();

  if (audioSource) {
    const label = `Mixing 48 kHz stereo audio (${audioCodec?.toUpperCase()})`;
    opts.onProgress?.(4, `${label}...`);
    try {
      const mix = await unlessAborted(opts.renderAudioBuffer((share) => opts.onProgress?.(4, `${label}: ${Math.round(share * 100)} %`)), opts.signal);
      warning = mix.warning;
      await unlessAborted(audioSource.add(mix.buffer), opts.signal);
    } catch (err) {
      await output.cancel().catch(() => {});
      throw err;
    }
    audioSource.close();
  }

  const frameDurSec = 1 / fps;
  for (let i = 0; i < totalFrames; i++) {
    if (opts.signal?.aborted) {
      await output.cancel().catch(() => {});
      throw new DOMException("Export canceled.", "AbortError");
    }

    const frameUs = Math.min(opts.draft.durationUs - 1000, Math.round((i / fps) * US_PER_SEC));
    let rendered: HTMLCanvasElement | null;
    try {
      rendered = await opts.renderFrame(frameUs, evenW, evenH);
    } catch (err) {
      // A wrong frame is worse than no file: stop and say which one failed
      await output.cancel().catch(() => {});
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Export stopped at frame ${i + 1} / ${totalFrames} (${(i / fps).toFixed(2)}s): ${reason}`);
    }
    if (!rendered) {
      await output.cancel().catch(() => {});
      throw new Error("Preview canvas renderer is unavailable.");
    }

    ectx.clearRect(0, 0, evenW, evenH);
    ectx.drawImage(rendered, 0, 0, evenW, evenH);

    await videoSource.add(i / fps, frameDurSec, {
      keyFrame: i % (fps * 2) === 0,
    });

    if ((i + 1) % 6 === 0 || i === totalFrames - 1) {
      const pct = Math.min(95, 5 + Math.round(((i + 1) / totalFrames) * 90));
      opts.onProgress?.(
        pct,
        `Encoding frame ${i + 1} / ${totalFrames} (${evenW}x${evenH} @ ${fps} fps)`
      );
      await breathe();
    }
  }

  videoSource.close();
  opts.onProgress?.(98, "Finalizing fast-start MP4 container...");
  await output.finalize();

  const buf = output.target.buffer;
  if (!buf || buf.byteLength === 0) {
    throw new Error("Browser MP4 encoder produced an empty file.");
  }

  return {
    blob: new Blob([buf], { type: "video/mp4" }),
    width: evenW,
    height: evenH,
    fps,
    totalFrames,
    audioCodec,
    warning,
  };
}
