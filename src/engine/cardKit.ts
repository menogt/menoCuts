/** What the cards of uiCards.ts and talkCards.ts are drawn with. Sizes are px at 720p */
import type { StickerOverlay, UiCard } from "./types";

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const out3 = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
export const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const back = (t: number) => {
  const u = clamp01(t) - 1;
  return 1 + 2.4 * u * u * u + 1.4 * u * u;
};

export const UI = "'Inter Tight', 'Plus Jakarta Sans', system-ui, sans-serif";
/** Wide and heavy, for numbers and headlines */
export const WIDE = "Archivo, 'Inter Tight', 'Arial Black', sans-serif";
export const UI_CARD_FONTS = [`600 40px 'Inter Tight'`, `500 40px 'Inter Tight'`, `900 expanded 40px Archivo`, `400 40px 'Caveat Brush'`];
export const ACCENT = "#fe2f30";

export const channels = (hex: string) => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.replace(/./g, "$&$&") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0);
};
export const fade = (hex: string, alpha: number) => `rgba(${channels(hex).join(", ")}, ${alpha})`;
export const lighter = (hex: string, t: number) => `rgb(${channels(hex).map((c) => Math.round(c + (255 - c) * t)).join(", ")})`;
export const inkOn = (hex: string) => {
  const [r, g, b] = channels(hex);
  return r * 0.3 + g * 0.59 + b * 0.11 > 150 ? "#101218" : "#ffffff";
};

export interface Scene {
  ctx: CanvasRenderingContext2D;
  st: StickerOverlay;
  ui: UiCard;
  sec: number;
  life: number;
  /** Room in px at 720p, so nothing is wider than an upright frame */
  room: number;
  /** The whole frame in the same px */
  frame: [number, number];
  accent: string;
  picture?: HTMLImageElement;
}

export function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1];
    if (last !== undefined && ctx.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

export function shrinkToFit(ctx: CanvasRenderingContext2D, texts: string[], font: (px: number) => string, px: number, room: number): number {
  ctx.font = font(px);
  const widest = Math.max(1, ...texts.map((t) => ctx.measureText(t).width));
  return widest > room ? (px * room) / widest : px;
}

export const heavy = (px: number) => `900 expanded ${px}px ${WIDE}`;
