import type { AspectRatio } from "./types";

export type FormatChoice = "auto" | AspectRatio;

/**
 * Picks a canvas format from the displayed size of the first video or photo:
 * clearly taller than wide -> 9:16, nearly square -> 1:1, everything else -> 16:9.
 */
export function autoAspectRatio(width: number, height: number): AspectRatio {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "16:9";
  const ratio = width / height;
  if (ratio < 0.85) return "9:16";
  if (ratio <= 1.18) return "1:1";
  return "16:9";
}

export type ExportResolution = "720p" | "1080p";

/** Size of the exported video. The number is the short side, so an upright 1080p video is 1080 x 1920 as phones and apps expect */
export function exportSize(aspect: AspectRatio, resolution: ExportResolution): { width: number; height: number } {
  const short = resolution === "1080p" ? 1080 : 720;
  const long = Math.round((short * 16) / 9);
  if (aspect === "9:16") return { width: short, height: long };
  if (aspect === "1:1") return { width: short, height: short };
  return { width: long, height: short };
}
