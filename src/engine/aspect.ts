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
