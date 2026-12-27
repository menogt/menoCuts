import { drawPopLetters } from "./popLetters";
import { drawTalkCaption } from "./talkCaptions";
import type { CaptionStylePreset, KineticCaptionClip } from "./types";

/**
 * Clean-room Kinetic Caption & AMV Typography Engine.
 * Supports CapCut word-highlight captions, Voiceframe Blur-Rise kinetic text,
 * and Xenoz AMV Stretch-Slam, L->R Target Sweep, and Traveling Cyan Light-Sweep titles.
 */

function backOut(t: number): number {
  const s = 1.70158;
  const u = Math.max(0, Math.min(1, t)) - 1;
  return u * u * ((s + 1) * u + s) + 1;
}

function easeOutExpo(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u >= 1 ? 1 : 1 - Math.pow(2, -10 * u);
}

function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - u, 3);
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const v = max;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d > 1e-5) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return [h, s, v];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m, g + m, b + m];
}

function lerpColorHsv(a: [number, number, number], b: [number, number, number], t: number): string {
  const [h1, s1, v1] = rgbToHsv(a[0], a[1], a[2]);
  const [h2, s2, v2] = rgbToHsv(b[0], b[1], b[2]);
  let dh = h2 - h1;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  const h = (h1 + dh * t + 360) % 360;
  const [r, g, bl] = hsvToRgb(h, s1 + (s2 - s1) * t, v1 + (v2 - v1) * t);
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(bl * 255)})`;
}

let cachedDisplayFontFamily: string | null = null;

/**
 * Resolve the Next.js-loaded SIL OFL `Inter Tight` font family at runtime
 * so Canvas2D text matches the bundled Google Font verbatim.
 */
export function getDisplayFontFamily(): string {
  if (cachedDisplayFontFamily) return cachedDisplayFontFamily;
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue("--font-inter-tight")
      .trim();
    if (raw) {
      cachedDisplayFontFamily = `${raw}, 'Plus Jakarta Sans', system-ui, sans-serif`;
      return cachedDisplayFontFamily;
    }
  }
  return "'Inter Tight', 'Plus Jakarta Sans', system-ui, sans-serif";
}

interface StyleTokens {
  fontFamily: string;
  weight: string;
  italic?: boolean;
  unreadRgb: [number, number, number];
  activeRgb: [number, number, number];
  readRgb: [number, number, number];
  strokeColor: string;
  pillBg: string | null;
  uppercase: boolean;
}

const STYLE_MAP: Record<CaptionStylePreset, StyleTokens> = {
  "talk-clean": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [1.0, 0.18, 0.18],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
  "talk-bold": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [1.0, 0.18, 0.18],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
  "talk-bar": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [1.0, 0.18, 0.18],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
  "soft-serif": {
    fontFamily: "'Cormorant Garamond', Georgia, serif",
    weight: "600",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.31, 0.85, 0.93],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
  "zyper-cinematic": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "500",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.86, 0.08, 0.14],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
  "metal-3d": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.31, 0.85, 0.93],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: true,
  },
  "pop-letters": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.0, 0.94, 0.63],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
  "impact-condensed": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.86, 0.08, 0.14],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: true,
  },
  "punch-yellow": {
    fontFamily: "system-ui, -apple-system, sans-serif",
    weight: "800",
    unreadRgb: [0.85, 0.87, 0.91],
    activeRgb: [1.0, 0.84, 0.16],
    readRgb: [0.97, 0.98, 1.0],
    strokeColor: "#07080c",
    pillBg: null,
    uppercase: true,
  },
  "crimson-cinema": {
    fontFamily: "system-ui, -apple-system, sans-serif",
    weight: "700",
    unreadRgb: [0.76, 0.79, 0.85],
    activeRgb: [1.0, 0.24, 0.25],
    readRgb: [0.96, 0.97, 0.98],
    strokeColor: "#07080c",
    pillBg: "rgba(7, 8, 12, 0.78)",
    uppercase: true,
  },
  "editorial-serif": {
    fontFamily: "Georgia, serif",
    weight: "600",
    unreadRgb: [0.72, 0.75, 0.82],
    activeRgb: [1.0, 0.95, 0.84],
    readRgb: [0.96, 0.96, 0.97],
    strokeColor: "rgba(7, 8, 12, 0.9)",
    pillBg: null,
    uppercase: false,
  },
  "neon-box": {
    fontFamily: "monospace",
    weight: "700",
    unreadRgb: [0.78, 0.82, 0.88],
    activeRgb: [0.05, 0.06, 0.08],
    readRgb: [0.96, 0.97, 0.98],
    strokeColor: "#07080c",
    pillBg: "#fe1f20",
    uppercase: true,
  },
  "xenoz-stretch": {
    fontFamily: "'Plus Jakarta Sans', 'Arial Black', system-ui, sans-serif",
    weight: "900",
    italic: true,
    unreadRgb: [0.92, 0.96, 1.0],
    activeRgb: [0.24, 0.88, 1.0],
    readRgb: [0.95, 0.98, 1.0],
    strokeColor: "rgba(5, 8, 13, 0.9)",
    pillBg: null,
    uppercase: true,
  },
  "xenoz-sweep": {
    fontFamily: "'Plus Jakarta Sans', 'Arial Black', system-ui, sans-serif",
    weight: "900",
    italic: true,
    unreadRgb: [0.95, 0.98, 1.0],
    activeRgb: [0.21, 0.86, 1.0],
    readRgb: [0.95, 0.98, 1.0],
    strokeColor: "rgba(5, 8, 13, 0.85)",
    pillBg: null,
    uppercase: true,
  },
  "xenoz-marquee": {
    fontFamily: "'Arial Black', Impact, system-ui, sans-serif",
    weight: "900",
    italic: false,
    unreadRgb: [0.07, 0.1, 0.13],
    activeRgb: [0.2, 0.93, 1.0],
    readRgb: [0.07, 0.1, 0.13],
    strokeColor: "rgba(5, 8, 13, 0.95)",
    pillBg: null,
    uppercase: true,
  },
  "voiceframe-blur": {
    fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
    weight: "800",
    italic: false,
    unreadRgb: [0.9, 0.93, 0.96],
    activeRgb: [0.99, 0.25, 0.26],
    readRgb: [0.96, 0.97, 0.99],
    strokeColor: "rgba(7, 8, 12, 0.88)",
    pillBg: null,
    uppercase: false,
  },
  "molob-whisper": {
    fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
    weight: "500",
    italic: false,
    unreadRgb: [0.85, 0.88, 0.92],
    activeRgb: [1.0, 1.0, 1.0],
    readRgb: [0.92, 0.94, 0.97],
    strokeColor: "rgba(0, 0, 0, 0.85)",
    pillBg: null,
    uppercase: false,
  },
  "gothic-crimson": {
    fontFamily: "'Cormorant Garamond', Georgia, 'Times New Roman', serif",
    weight: "700",
    italic: false,
    unreadRgb: [0.92, 0.94, 0.97],
    activeRgb: [0.98, 0.12, 0.18],
    readRgb: [0.95, 0.96, 0.98],
    strokeColor: "rgba(5, 6, 10, 0.95)",
    pillBg: null,
    uppercase: false,
  },
  "winter-script": {
    fontFamily: "'Cormorant Garamond', Georgia, serif",
    weight: "500",
    italic: true,
    unreadRgb: [0.86, 0.95, 1.0],
    activeRgb: [0.55, 0.92, 1.0],
    readRgb: [0.94, 0.98, 1.0],
    strokeColor: "rgba(10, 28, 48, 0.82)",
    pillBg: null,
    uppercase: false,
  },
  "zyper-bento": {
    fontFamily: "'Arial Black', Impact, system-ui, sans-serif",
    weight: "900",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [1.0, 0.1, 0.1],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "rgba(5, 8, 12, 0.92)",
    pillBg: null,
    uppercase: true,
  },
  "rztrc-arc": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "500",
    italic: false,
    unreadRgb: [0.97, 1.0, 1.0],
    activeRgb: [0.39, 0.63, 0.98],
    readRgb: [0.97, 1.0, 1.0],
    strokeColor: "rgba(4, 20, 26, 0.55)",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-box": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "500",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.39, 0.63, 0.98],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "#0d1114",
    pillBg: "#FFFFFF",
    uppercase: false,
  },
  "script-vertical": {
    fontFamily: "'Plus Jakarta Sans', 'Arial Black', sans-serif",
    weight: "800",
    italic: false,
    unreadRgb: [0.96, 0.98, 1.0],
    activeRgb: [0.48, 0.91, 1.0],
    readRgb: [0.96, 0.98, 1.0],
    strokeColor: "rgba(5, 8, 13, 0.9)",
    pillBg: null,
    uppercase: true,
  },
  "rztrc-pop": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "500",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.39, 0.63, 0.98],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: "#FFFFFF",
    uppercase: false,
  },
  "rztrc-constellation": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "500",
    italic: false,
    unreadRgb: [0.94, 0.99, 1.0],
    activeRgb: [0.39, 0.63, 0.98],
    readRgb: [0.94, 0.99, 1.0],
    strokeColor: "#62FCE3",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-credit": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "500",
    italic: false,
    unreadRgb: [0.95, 0.99, 0.99],
    activeRgb: [0.39, 0.63, 0.98],
    readRgb: [0.95, 0.99, 0.99],
    strokeColor: "#041418",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-v2-hero": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "700",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.36, 1.0, 0.82],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "#061618",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-v2-pill": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "700",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [1.0, 1.0, 1.0],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: "rgba(7, 11, 16, 0.88)",
    uppercase: false,
  },
  "rztrc-v2-retro": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "700",
    italic: false,
    unreadRgb: [0.75, 0.91, 1.0],
    activeRgb: [0.42, 0.78, 1.0],
    readRgb: [0.75, 0.91, 1.0],
    strokeColor: "#6EC6FF",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-v2-orb-arc": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "700",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.48, 0.92, 1.0],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "#6EE7FF",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-v2-hey": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "800",
    italic: false,
    unreadRgb: [0.23, 0.31, 0.66],
    activeRgb: [0.23, 0.31, 0.66],
    readRgb: [0.23, 0.31, 0.66],
    strokeColor: "#F2FAFF",
    pillBg: null,
    uppercase: false,
  },
  "rztrc-v2-outro": {
    fontFamily: "DISPLAY_TOKEN",
    weight: "700",
    italic: false,
    unreadRgb: [1.0, 1.0, 1.0],
    activeRgb: [0.36, 0.96, 0.84],
    readRgb: [1.0, 1.0, 1.0],
    strokeColor: "transparent",
    pillBg: null,
    uppercase: false,
  },
};

function computeAnchorX(
  xPercent: number | undefined,
  align: "left" | "center" | "right" | undefined,
  totalW: number,
  width: number
): number {
  const ax = ((xPercent ?? 50) / 100) * width;
  if (align === "left") return Math.max(width * 0.05, ax);
  if (align === "right") return Math.min(width * 0.95 - totalW, ax - totalW);
  return Math.max(width * 0.04, Math.min(width * 0.96 - totalW, ax - totalW * 0.5));
}

interface TitleWord {
  text: string;
  accent?: boolean;
  startUs: number;
  endUs: number;
}

/** Greedy wrap, shrinking the font until the block fits inside the frame */
function fitLines(
  ctx: CanvasRenderingContext2D,
  words: TitleWord[],
  font: (px: number) => string,
  startSize: number,
  maxW: number,
  maxH: number,
  lineHeight: number
): { size: number; lines: TitleWord[][]; widths: number[] } {
  let size = startSize;
  for (;;) {
    ctx.font = font(size);
    const space = ctx.measureText(" ").width;
    const lines: TitleWord[][] = [];
    const widths: number[] = [];
    for (const w of words) {
      const ww = ctx.measureText(w.text).width;
      const i = lines.length - 1;
      if (i >= 0 && widths[i] + space + ww <= maxW) {
        lines[i].push(w);
        widths[i] += space + ww;
      } else {
        lines.push([w]);
        widths.push(ww);
      }
    }
    const fits = Math.max(...widths) <= maxW && lines.length * size * lineHeight <= maxH;
    if (fits || size <= 8) return { size, lines, widths };
    size = Math.floor(size * 0.92);
  }
}

/** Where a line starts, kept inside the frame whatever the clip's anchor says */
function lineLeft(clip: KineticCaptionClip, lineW: number, width: number): number {
  const ax = ((clip.xPercent ?? 50) / 100) * width;
  const left = clip.align === "left" ? ax : clip.align === "right" ? ax - lineW : ax - lineW * 0.5;
  return Math.max(width * 0.05, Math.min(width * 0.95 - lineW, left));
}

const blockTop = (yPercent: number, blockH: number, height: number) =>
  Math.max(height * 0.05, Math.min(height * 0.95 - blockH, (yPercent / 100) * height - blockH / 2));

const CRIMSON = "#dc1430";

/** Cinema typewriter: characters land one at a time, accent words in crimson */
function drawZyperCinematic(
  ctx: CanvasRenderingContext2D,
  clip: KineticCaptionClip,
  timeUs: number,
  width: number,
  height: number,
  alpha: number
): void {
  const family = getDisplayFontFamily();
  const font = (px: number) => `500 ${px}px ${family}`;
  const startSize = Math.max(18, Math.round(clip.fontSizePx * (height / 720)));
  const { size, lines, widths } = fitLines(ctx, clip.words, font, startSize, width * 0.86, height * 0.7, 1.22);
  const lineH = size * 1.22;
  const top = blockTop(clip.yPercent, lines.length * lineH, height);

  ctx.save();
  ctx.font = font(size);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
  ctx.shadowBlur = size * 0.22;
  ctx.shadowOffsetY = size * 0.04;
  const space = ctx.measureText(" ").width;
  let caret: { x: number; y: number } | null = null;
  // A word waits for the one before it to finish typing
  let typedUntilUs = 0;

  lines.forEach((line, li) => {
    // Position comes from the full line, so typed text never slides
    let x = lineLeft(clip, widths[li], width);
    const y = top + lineH * (li + 0.5);
    for (const w of line) {
      const chars = [...w.text];
      const perChar = Math.min(45_000, Math.max(1, (w.endUs - w.startUs) * 0.8) / Math.max(1, chars.length));
      const beginUs = Math.max(w.startUs, typedUntilUs);
      typedUntilUs = beginUs + perChar * chars.length;
      const shown = timeUs < beginUs ? 0 : Math.min(chars.length, 1 + Math.floor((timeUs - beginUs) / perChar));
      if (shown > 0) {
        const typed = chars.slice(0, shown).join("");
        ctx.globalAlpha = alpha;
        ctx.fillStyle = w.accent ? CRIMSON : "#f6f3ee";
        ctx.fillText(typed, x, y);
        caret = { x: x + ctx.measureText(typed).width, y };
      }
      x += ctx.measureText(w.text).width + space;
    }
  });

  const at = caret as { x: number; y: number } | null;
  if (at && Math.floor(timeUs / 260_000) % 2 === 0) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = CRIMSON;
    ctx.fillRect(at.x + size * 0.07, at.y - size * 0.42, Math.max(2, size * 0.06), size * 0.84);
  }
  ctx.restore();
}

/** Film subtitle: letters come into focus one by one in no fixed order; accents and the closing mark glow teal */
function drawSoftSerif(ctx: CanvasRenderingContext2D, clip: KineticCaptionClip, timeUs: number, width: number, height: number): void {
  const s = height / 720;
  const font = (px: number) => `500 ${px}px 'Cormorant Garamond', Georgia, serif`;
  const { size, lines, widths } = fitLines(ctx, clip.words, font, Math.max(14, Math.round(clip.fontSizePx * s)), width * 0.86, height * 0.7, 1.15);
  const lineH = size * 1.15;
  const top = blockTop(clip.yPercent, lines.length * lineH, height);
  const age = (timeUs - clip.startUs) / 1e6;
  const left = (clip.startUs + clip.durationUs - timeUs) / 1e6;
  const total = clip.words.reduce((n, w) => n + w.text.length, 0);
  const rand = (n: number) => {
    const x = Math.sin(n * 91.7 + 3.1) * 43758.5453;
    return x - Math.floor(x);
  };
  ctx.save();
  ctx.font = font(size);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const space = ctx.measureText(" ").width;
  let n = 0;
  lines.forEach((line, li) => {
    let x = lineLeft(clip, widths[li], width);
    const y = top + lineH * (li + 0.5);
    for (const w of line) {
      for (let i = 0; i < w.text.length; i++) {
        const ch = w.text[i];
        n++;
        // Measured from the whole word so kerning stays right
        const cx = x + ctx.measureText(w.text.slice(0, i + 1)).width - ctx.measureText(ch).width;
        const shown = Math.max(0, Math.min(1, (age - rand(n) * 0.22) / 0.26));
        const gone = Math.max(0, Math.min(1, (0.34 - left - rand(n + 50) * 0.12) / 0.22));
        const focus = Math.min(shown, 1 - gone);
        if (focus <= 0) continue;
        const teal = w.accent || (n > total - 3 && /[.!?…]/.test(ch));
        ctx.globalAlpha = focus * (0.86 + 0.14 * Math.sin(age * 5 + n * 1.3));
        ctx.filter = focus < 1 ? `blur(${((1 - focus) * 7 * s).toFixed(1)}px)` : "none";
        ctx.fillStyle = teal ? "#4fdcf0" : "#f3f3f1";
        ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
        ctx.shadowBlur = 5 * s;
        ctx.shadowOffsetY = 1.5 * s;
        ctx.fillText(ch, cx, y);
        ctx.shadowOffsetY = 0;
        ctx.shadowColor = teal ? "rgba(60, 215, 240, 0.9)" : "rgba(255, 255, 255, 0.35)";
        ctx.shadowBlur = 9 * s;
        ctx.fillText(ch, cx, y);
      }
      x += ctx.measureText(w.text).width + space;
    }
  });
  ctx.restore();
}

/** Tall compressed poster caps that slam in word by word */
function drawImpactCondensed(
  ctx: CanvasRenderingContext2D,
  clip: KineticCaptionClip,
  timeUs: number,
  width: number,
  height: number,
  alpha: number
): void {
  const family = getDisplayFontFamily();
  // Horizontal squeeze makes any loaded display face read as condensed
  const squeeze = 0.68;
  const font = (px: number) => `800 ${px}px ${family}`;
  const startSize = Math.max(22, Math.round(clip.fontSizePx * (height / 720) * 1.5));
  const words = clip.words.map((w) => ({ ...w, text: w.text.toUpperCase() }));
  const { size, lines, widths } = fitLines(ctx, words, font, startSize, (width * 0.84) / squeeze, height * 0.72, 0.96);
  const lineH = size * 0.96;
  const top = blockTop(clip.yPercent, lines.length * lineH, height);

  ctx.save();
  ctx.font = font(size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const space = ctx.measureText(" ").width;

  lines.forEach((line, li) => {
    const lineW = widths[li] * squeeze;
    let x = lineLeft(clip, lineW, width);
    const y = top + lineH * (li + 0.5);
    for (const w of line) {
      const ww = ctx.measureText(w.text).width * squeeze;
      if (timeUs >= w.startUs) {
        const p = easeOutExpo(Math.min(1, (timeUs - w.startUs) / 180_000));
        // Punch scale is capped by the side margin so a slam can't leave the frame
        const punch = 1 + (1 - p) * Math.min(0.5, (width * 0.08) / Math.max(1, ww));
        ctx.save();
        ctx.globalAlpha = alpha * Math.min(1, p * 2);
        ctx.translate(x + ww / 2, y);
        ctx.scale(squeeze * punch, punch);
        ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
        ctx.shadowBlur = size * 0.12;
        ctx.shadowOffsetY = size * 0.07;
        ctx.fillStyle = w.accent ? CRIMSON : "#ffffff";
        ctx.fillText(w.text, 0, 0);
        ctx.restore();
      }
      x += ww + space * squeeze;
    }
  });
  ctx.restore();
}

/** Measure wide-tracked Coolvetica string width (AE Tracking VA = +100 => +0.10em per char) */
function measureTrackedWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  trackingPx: number
): number {
  const chars = [...text];
  if (chars.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    total += ctx.measureText(chars[i]).width;
    if (i < chars.length - 1) total += trackingPx;
  }
  return total;
}

/**
 * Draw crisp Coolvetica Regular + AE Faux Bold (same-color subtle weight reinforce, ZERO black outline)
 * with authentic AE +100 tracking and optional 1-frame discrete per-character color chase (#64A1FA / #FF88DA / #5CFFB5).
 */
function drawTrackedCoolvetica(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  centerY: number,
  fontSize: number,
  trackingPx: number,
  baseColor: string,
  chaseCharIdx: number,
  chaseColor: string,
  fauxBold = true
): number {
  const chars = [...text];
  const totalW = measureTrackedWidth(ctx, text, trackingPx);
  let x = centerX - totalW * 0.5;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let nonSpaceIdx = 0;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const cw = ctx.measureText(ch).width;
    const isSpace = ch.trim().length === 0;
    const isChased = !isSpace && chaseCharIdx >= 0 && nonSpaceIdx === chaseCharIdx;
    if (!isSpace) nonSpaceIdx++;
    const color = isChased ? chaseColor : baseColor;

    ctx.fillStyle = color;
    if (fauxBold) {
      // Exact AE Character "Faux Bold" feel: micro same-color stroke without adding a dark border
      ctx.lineWidth = Math.max(0.8, fontSize * 0.022);
      ctx.lineJoin = "round";
      ctx.strokeStyle = color;
      ctx.strokeText(ch, x, centerY);
    }
    ctx.fillText(ch, x, centerY);
    x += cw + trackingPx;
  }
  return totalW;
}

export function renderKineticCaptions(
  ctx: CanvasRenderingContext2D,
  captions: KineticCaptionClip[],
  timeUs: number,
  width: number,
  height: number,
  /** Size of a text around its own place, 1 = as it is set */
  sizeOf?: (caption: KineticCaptionClip) => number
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const activeClips = captions.filter(
    (c) => timeUs >= c.startUs && timeUs < c.startUs + c.durationUs && c.words.length > 0
  );
  if (activeClips.length === 0) return;

  const scaleFactor = height / 720;

  for (const activeClip of activeClips) {
    if (sizeOf) {
      const size = sizeOf(activeClip);
      const [x, y] = [((activeClip.xPercent ?? 50) / 100) * width, (activeClip.yPercent / 100) * height];
      ctx.setTransform(size, 0, 0, size, x * (1 - size), y * (1 - size));
    }
    const rawTokens = STYLE_MAP[activeClip.style] ?? STYLE_MAP["punch-yellow"];
    const tokens =
      rawTokens.fontFamily === "DISPLAY_TOKEN"
        ? { ...rawTokens, fontFamily: getDisplayFontFamily() }
        : rawTokens;
    const fontSize = Math.max(18, Math.round(activeClip.fontSizePx * scaleFactor));
    const fontStyle = tokens.italic ? "italic " : "";
    ctx.font = `${fontStyle}${tokens.weight} ${fontSize}px ${tokens.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    const words = activeClip.words.map((w) => ({
      ...w,
      display: tokens.uppercase ? w.text.toUpperCase() : w.text,
    }));

    const baseY = (activeClip.yPercent / 100) * height;
    const clipAgeUs = timeUs - activeClip.startUs;
    const clipRemUs = activeClip.startUs + activeClip.durationUs - timeUs;
    const fadeOutAlpha = clipRemUs < 180_000 ? Math.max(0, clipRemUs / 180_000) : 1;

    if (activeClip.style === "zyper-cinematic") {
      drawZyperCinematic(ctx, activeClip, timeUs, width, height, fadeOutAlpha);
      continue;
    }
    if (activeClip.style === "soft-serif") {
      drawSoftSerif(ctx, activeClip, timeUs, width, height);
      continue;
    }
    if (activeClip.style === "metal-3d") {
      const text = activeClip.words.map((w) => w.text).join(" ").toUpperCase();
      const line = { text, at: 0, x: activeClip.xPercent ?? 50, y: activeClip.yPercent, size: activeClip.fontSizePx * 1.8, look: "metal3d" as const, wobble: 0.4 };
      if (text.trim()) drawPopLetters(ctx, { ...activeClip, pop: [line] }, timeUs, width, height, getDisplayFontFamily());
      continue;
    }
    if (activeClip.style === "pop-letters") {
      drawPopLetters(ctx, activeClip, timeUs, width, height, getDisplayFontFamily());
      continue;
    }
    if (activeClip.style === "talk-clean" || activeClip.style === "talk-bold" || activeClip.style === "talk-bar") {
      drawTalkCaption(ctx, activeClip, activeClip.style, timeUs, width, height);
      continue;
    }
    if (activeClip.style === "impact-condensed") {
      drawImpactCondensed(ctx, activeClip, timeUs, width, height, fadeOutAlpha);
      continue;
    }

    // 1. XENOZ STRETCH SLAM (Perpendicular X/Y stretch-blur impact + Cyan/Chrome vertical gradients)
    if (activeClip.style === "xenoz-stretch") {
      const lineGap = fontSize * 1.04;
      const startY = baseY - ((words.length - 1) * lineGap) * 0.5;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (timeUs < w.startUs) continue;
        const elapsedSec = (timeUs - w.startUs) / 1_000_000;
        const slamP = Math.min(1, elapsedSec / 0.22);
        const expo = easeOutExpo(slamP);
        // Alternate horizontal stretch (GOLD) and vertical stretch (THANGS) like Xenoz!
        const isVert = i % 2 === 1;
        const sx = isVert ? 1.0 - 0.14 * (1 - expo) : 1.0 + 0.95 * (1 - expo);
        const sy = isVert ? 1.0 + 1.45 * (1 - expo) : 1.0 - 0.1 * (1 - expo);
        const smear = (1 - expo) * fontSize * 0.42;
        const driftScale = 1.03 - 0.05 * Math.min(1, clipAgeUs / Math.max(1, activeClip.durationUs));

        const wordW = ctx.measureText(w.display).width;
        const leftX = computeAnchorX(activeClip.xPercent, activeClip.align, wordW, width);
        const cx = leftX + wordW * 0.5;
        const cy = startY + i * lineGap;

        ctx.save();
        ctx.globalAlpha = fadeOutAlpha * Math.min(1, slamP * 3.5);
        ctx.translate(cx, cy);
        ctx.scale(sx * driftScale, sy * driftScale);

        const grad = ctx.createLinearGradient(0, -fontSize * 0.55, 0, fontSize * 0.55);
        if (i === 0) {
          grad.addColorStop(0, "#68F2FF");
          grad.addColorStop(0.55, "#35DCFF");
          grad.addColorStop(1, "#1B8FB8");
        } else {
          grad.addColorStop(0, "#F5FAFF");
          grad.addColorStop(0.5, "#C7D6E2");
          grad.addColorStop(1, "#708294");
        }

        // Motion-blur directional ghost smear during the 2-frame slam
        if (smear > 1.5) {
          ctx.fillStyle = i === 0 ? "rgba(62, 224, 255, 0.28)" : "rgba(235, 245, 255, 0.28)";
          for (const dir of [-1, -0.5, 0.5, 1]) {
            ctx.fillText(
              w.display,
              -wordW * 0.5 + (isVert ? 0 : dir * smear),
              isVert ? dir * smear : 0
            );
          }
        }

        ctx.shadowColor = i === 0 ? "rgba(0, 175, 255, 0.88)" : "rgba(0, 0, 0, 0.82)";
        ctx.shadowBlur = (i === 0 ? 22 : 12) * scaleFactor;
        ctx.shadowOffsetY = 4 * scaleFactor;
        ctx.lineWidth = Math.max(2, fontSize * 0.06);
        ctx.strokeStyle = "rgba(5, 8, 13, 0.85)";
        ctx.strokeText(w.display, -wordW * 0.5, 0);
        ctx.fillStyle = grad;
        ctx.fillText(w.display, -wordW * 0.5, 0);
        ctx.restore();
      }
      continue;
    }

    // 2. XENOZ TARGET SWEEP (Left-to-right feathered wipe reveal + white/cyan stack + beat glow spike)
    if (activeClip.style === "xenoz-sweep") {
      const splitAt = Math.max(1, words.length - 1);
      const line1 = words.slice(0, splitAt).map((w) => w.display).join(" ");
      const line2 = words.length > 1 ? words.slice(splitAt).map((w) => w.display).join(" ") : "";
      const lines = line2 ? [line1, line2] : [line1];
      const lineGap = fontSize * 1.05;
      const startY = baseY - ((lines.length - 1) * lineGap) * 0.5;

      for (let li = 0; li < lines.length; li++) {
        const text = lines[li];
        const lSize = li === 1 ? Math.round(fontSize * 1.16) : fontSize;
        ctx.font = `italic 900 ${lSize}px ${tokens.fontFamily}`;
        const tw = ctx.measureText(text).width;
        const leftX = computeAnchorX(activeClip.xPercent, activeClip.align, tw, width);
        const cy = startY + li * lineGap;
        const delayUs = li * 240_000;
        const wipeP = easeOutCubic(Math.max(0, (clipAgeUs - delayUs) / 300_000));
        const endSpike = clipRemUs < 450_000 ? Math.sin((clipRemUs / 450_000) * Math.PI) : 0;

        ctx.save();
        ctx.globalAlpha = fadeOutAlpha;
        // Feathered L->R clip reveal
        ctx.beginPath();
        ctx.rect(leftX - 20, cy - lSize * 0.9, (tw + 40) * wipeP, lSize * 1.8);
        ctx.clip();

        ctx.shadowColor = li === 1 ? "rgba(0, 180, 255, 0.95)" : "rgba(180, 235, 255, 0.6)";
        ctx.shadowBlur = (li === 1 ? 24 + endSpike * 26 : 12 + endSpike * 16) * scaleFactor;
        ctx.lineWidth = Math.max(2, lSize * 0.06);
        ctx.strokeStyle = "rgba(5, 8, 13, 0.85)";
        ctx.strokeText(text, leftX, cy);
        ctx.fillStyle = li === 1 ? "#35DCFF" : "#F4FAFF";
        ctx.fillText(text, leftX, cy);
        ctx.restore();
      }
      continue;
    }

    // 3. XENOZ MARQUEE LIGHT-SWEEP (Extended heavy all-caps with traveling obsidian <-> electric cyan letter flicker)
    if (activeClip.style === "xenoz-marquee") {
      const fullText = words.map((w) => w.display).join(" ");
      const chars = [...fullText];
      const track = fontSize * 0.14;
      const charWidths = chars.map((ch) => ctx.measureText(ch).width);
      const totalW = charWidths.reduce((a, b) => a + b, 0) + track * Math.max(0, chars.length - 1);
      let cx = computeAnchorX(activeClip.xPercent, activeClip.align, totalW, width);
      const entryP = easeOutExpo(Math.min(1, clipAgeUs / 220_000));
      const phase = Math.floor((timeUs / 1_000_000) * 10); // 10Hz electric flicker sweep

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha;
      ctx.translate(cx + totalW * 0.5, baseY);
      ctx.scale(1.18 - 0.18 * entryP, 1.0 + 0.12 * (1 - entryP));
      ctx.translate(-(cx + totalW * 0.5), -baseY);

      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const cw = charWidths[i];
        const isBlackout = clipRemUs < 140_000;
        const lit = !isBlackout && ((i + phase) % 3 === 0 || (i * 2 + phase) % 5 === 1);

        ctx.save();
        if (lit) {
          ctx.shadowColor = "rgba(50, 238, 255, 0.95)";
          ctx.shadowBlur = 26 * scaleFactor;
          ctx.fillStyle = "#32EEFF";
        } else {
          ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
          ctx.shadowBlur = 10 * scaleFactor;
          ctx.fillStyle = "#0E161E";
        }
        ctx.lineWidth = Math.max(2, fontSize * 0.05);
        ctx.strokeStyle = lit ? "rgba(180, 248, 255, 0.9)" : "rgba(56, 92, 118, 0.45)";
        ctx.strokeText(ch, cx, baseY);
        ctx.fillText(ch, cx, baseY);
        ctx.restore();

        cx += cw + track;
      }
      ctx.restore();
      continue;
    }

    // 3B. MOLOB WHISPER (Minimal lowercase A24 cinema subtitle with subtle dark drop glow)
    if (activeClip.style === "molob-whisper") {
      const whisperSize = Math.max(15, Math.round(fontSize * 0.58));
      ctx.font = `500 ${whisperSize}px ${tokens.fontFamily}`;
      const lineText = words
        .filter((w) => timeUs >= w.startUs)
        .map((w) => w.text.toLowerCase())
        .join(" ");
      if (!lineText) continue;
      const tw = ctx.measureText(lineText).width;
      const lx = computeAnchorX(activeClip.xPercent, activeClip.align, tw, width);
      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * easeOutCubic(Math.min(1, clipAgeUs / 240_000));
      ctx.shadowColor = "rgba(0, 0, 0, 0.95)";
      ctx.shadowBlur = 12 * scaleFactor;
      ctx.fillStyle = "#f2f5fa";
      ctx.fillText(lineText, lx, baseY);
      ctx.restore();
      continue;
    }

    // 3C. WINTER FROST SCRIPT (Delicate cursive frost glow for Marin Winter style)
    if (activeClip.style === "winter-script") {
      const fullText = words.map((w) => w.text).join(" ");
      ctx.font = `italic 600 ${Math.round(fontSize * 1.08)}px ${tokens.fontFamily}`;
      const tw = ctx.measureText(fullText).width;
      const lx = computeAnchorX(activeClip.xPercent, activeClip.align, tw, width);
      const entryP = easeOutCubic(Math.min(1, clipAgeUs / 420_000));
      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * entryP;
      ctx.shadowColor = "rgba(110, 215, 255, 0.9)";
      ctx.shadowBlur = 18 * scaleFactor;
      ctx.lineWidth = Math.max(1.5, fontSize * 0.04);
      ctx.strokeStyle = "rgba(12, 34, 58, 0.72)";
      ctx.strokeText(fullText, lx, baseY + (1 - entryP) * 10 * scaleFactor);
      ctx.fillStyle = "#eef9ff";
      ctx.fillText(fullText, lx, baseY + (1 - entryP) * 10 * scaleFactor);
      ctx.restore();
      continue;
    }

    // 3D. ZYPER BENTO EDITORIAL POSTER LOCKUP ("TIME TO / CLOCK" stacked beside double-height crimson "OUT")
    if (activeClip.style === "zyper-bento") {
      const heroWord = words[words.length - 1];
      const leftWords = words.slice(0, Math.max(0, words.length - 1));
      const smallSize = Math.round(fontSize * 0.72);
      const heroSize = Math.round(fontSize * 1.48);

      ctx.font = `900 ${smallSize}px ${tokens.fontFamily}`;
      const line1 = leftWords.slice(0, Math.ceil(leftWords.length / 2)).map((w) => w.display).join(" ");
      const line2 = leftWords.slice(Math.ceil(leftWords.length / 2)).map((w) => w.display).join(" ");
      const leftW = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width);

      ctx.font = `900 ${heroSize}px ${tokens.fontFamily}`;
      const heroW = ctx.measureText(heroWord.display).width;
      const gap = leftW > 0 ? fontSize * 0.24 : 0;
      const totalW = leftW + gap + heroW;
      const startX = computeAnchorX(activeClip.xPercent, activeClip.align, totalW, width);

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha;
      // Stacked left words in crisp white (with crimson punctuation)
      if (leftW > 0) {
        ctx.font = `900 ${smallSize}px ${tokens.fontFamily}`;
        ctx.shadowColor = "rgba(0, 0, 0, 0.88)";
        ctx.shadowBlur = 10 * scaleFactor;
        ctx.lineWidth = Math.max(2, smallSize * 0.07);
        ctx.strokeStyle = "#06080c";
        if (line1) {
          const p1 = easeOutExpo(Math.min(1, clipAgeUs / 180_000));
          ctx.save();
          ctx.translate(startX, baseY - smallSize * 0.46 + (1 - p1) * 14 * scaleFactor);
          ctx.strokeText(line1, 0, 0);
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText(line1, 0, 0);
          ctx.restore();
        }
        if (line2) {
          const p2 = easeOutExpo(Math.max(0, (clipAgeUs - 90_000) / 180_000));
          ctx.save();
          ctx.translate(startX, baseY + smallSize * 0.48 + (1 - p2) * 14 * scaleFactor);
          ctx.strokeText(line2, 0, 0);
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText(line2, 0, 0);
          ctx.restore();
        }
      }

      // Double-height crimson hero word spanning both rows
      if (timeUs >= heroWord.startUs - 80_000) {
        const hp = easeOutExpo(Math.max(0, (timeUs - (heroWord.startUs - 80_000)) / 210_000));
        ctx.font = `900 ${heroSize}px ${tokens.fontFamily}`;
        ctx.save();
        ctx.translate(startX + leftW + gap + heroW * 0.5, baseY);
        ctx.scale(1.0 + 0.35 * (1 - hp), 1.0 + 0.55 * (1 - hp));
        ctx.shadowColor = "rgba(255, 26, 26, 0.9)";
        ctx.shadowBlur = 18 * scaleFactor;
        ctx.lineWidth = Math.max(2.5, heroSize * 0.055);
        ctx.strokeStyle = "#06080c";
        ctx.strokeText(heroWord.display, -heroW * 0.5, 0);
        ctx.fillStyle = "#FF1A1A";
        ctx.fillText(heroWord.display, -heroW * 0.5, 0);
        ctx.restore();
      }
      ctx.restore();
      continue;
    }

    // 3E. RZTRC / RETRO COOLVETICA CURVED ARC PATH TYPOGRAPHY (clean lowercase Coolvetica, wide tracking, zero overlap)
    if (activeClip.style === "rztrc-arc") {
      const fullText = words.map((w) => w.text.toLowerCase()).join(" ");
      const chars = [...fullText];
      const cx = ((activeClip.xPercent ?? 50) / 100) * width;
      const entryP = easeOutExpo(Math.min(1, clipAgeUs / 240_000));
      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * entryP;
      ctx.font = `500 ${fontSize}px ${tokens.fontFamily}`;
      ctx.textAlign = "center";

      const track = fontSize * 0.13;
      const charWs = chars.map((ch) => Math.max(fontSize * 0.3, ctx.measureText(ch).width) + track);
      const totalArcLen = charWs.reduce((a, b) => a + b, 0);
      const radius = Math.max(210 * scaleFactor, totalArcLen / 1.16);
      const arcSpan = totalArcLen / radius;
      let curAng = -Math.PI / 2 - arcSpan * 0.5;
      const frame24 = Math.floor(clipAgeUs / 41_708);
      const nonSpaceCount = chars.filter((c) => c.trim().length > 0).length;
      const chaseIdx = nonSpaceCount > 0 ? frame24 % nonSpaceCount : -1;

      ctx.shadowColor = "rgba(0, 12, 20, 0.55)";
      ctx.shadowBlur = 10 * scaleFactor;
      let ns = 0;

      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const halfA = (charWs[i] * 0.5) / radius;
        const ang = curAng + halfA;
        curAng += charWs[i] / radius;
        const isSpace = ch.trim().length === 0;
        const isLit = !isSpace && ns === chaseIdx;
        if (!isSpace) ns++;
        const x = cx + Math.cos(ang) * radius;
        const y = baseY + radius * 0.92 + Math.sin(ang) * radius;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(ang + Math.PI / 2);
        const col = isLit ? "#64A1FA" : "#FFFFFF";
        ctx.lineWidth = Math.max(0.8, fontSize * 0.022);
        ctx.strokeStyle = col;
        ctx.strokeText(ch, 0, 0);
        ctx.fillStyle = col;
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      }
      ctx.restore();
      continue;
    }

    // 3F. RZTRC COOLVETICA HERO + KANJI SPLIT + STEPPED WHITE ROUNDED BOX ("by 人々" above crisp white rounded box "some")
    if (activeClip.style === "rztrc-box") {
      const FRAME_US = 41_708; // 23.976 fps Retro step clock
      const f = Math.floor(clipAgeUs / FRAME_US);
      const heroSize = Math.round(fontSize * 1.12);
      const kanjiSize = Math.round(fontSize * 0.68);
      const bSize = Math.round(fontSize * 0.88);
      const topLeft = words[0];
      const topKanji = words.length >= 2 ? words[1] : null;
      const boxWord = words.length >= 3 ? words[2] : null;
      const trackHero = heroSize * 0.09;

      ctx.save();
      ctx.font = `500 ${heroSize}px ${tokens.fontFamily}`;
      const w0 = topLeft ? measureTrackedWidth(ctx, topLeft.text.toLowerCase(), trackHero) : 0;
      ctx.font = `700 ${kanjiSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
      const w1 = topKanji ? ctx.measureText(topKanji.text).width : 0;
      const topTotalW = w0 + (w1 > 0 ? fontSize * 0.3 + w1 : 0);
      const lx = computeAnchorX(activeClip.xPercent, activeClip.align, Math.max(topTotalW, fontSize * 3.4), width);
      // Generous vertical separation so Row 2 white rounded box NEVER touches Row 1 descenders ("by")!
      const topY = baseY - fontSize * 0.68;
      const boxY = baseY + fontSize * 0.72;

      // Row 1 stepped 5-frame reveal (f=0: 50% white box, f=1: blank, f=2: 100% white box, f=3: 75% text, f>=4: 100% Coolvetica)
      if (topLeft) {
        const boxW1 = Math.max(topTotalW + fontSize * 0.55, fontSize * 2.4);
        const boxH1 = heroSize * 1.18;
        const r1 = Math.max(10, 14 * scaleFactor);
        if (f === 0 || f === 2) {
          const sc = f === 0 ? 0.5 : 1.0;
          ctx.save();
          ctx.translate(lx + boxW1 * 0.5 - fontSize * 0.2, topY);
          ctx.scale(sc, sc);
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.roundRect(-boxW1 * 0.5, -boxH1 * 0.5, boxW1, boxH1, r1);
          ctx.fill();
          ctx.restore();
        } else if (f >= 3) {
          const textSc = f === 3 ? 0.75 : 1.0;
          const label = topLeft.text.toLowerCase();
          const chaseIdx = f >= 4 ? (f - 4) % Math.max(1, label.length) : -1;
          ctx.save();
          ctx.translate(lx + w0 * 0.5, topY);
          ctx.scale(textSc, textSc);
          ctx.font = `500 ${heroSize}px ${tokens.fontFamily}`;
          ctx.shadowColor = "rgba(0, 10, 16, 0.48)";
          ctx.shadowBlur = 10 * scaleFactor;
          drawTrackedCoolvetica(ctx, label, 0, 0, heroSize, trackHero, "#FFFFFF", chaseIdx, "#64A1FA", true);
          ctx.restore();
        }
      }

      if (topKanji && f >= 4) {
        const kx = lx + w0 + fontSize * 0.34;
        ctx.save();
        ctx.font = `700 ${kanjiSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
        ctx.fillStyle = "rgba(8, 16, 22, 0.78)";
        ctx.strokeStyle = "#64A1FA";
        ctx.lineWidth = 1.8 * scaleFactor;
        ctx.beginPath();
        ctx.roundRect(kx - 9 * scaleFactor, topY - kanjiSize * 0.58, w1 + 18 * scaleFactor, kanjiSize * 1.14, 8 * scaleFactor);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#FFFFFF";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(topKanji.text, kx, topY);
        ctx.restore();
      }

      // Row 2: Crisp solid pure-white Coolvetica rounded box (50% flash -> 1f blank -> 100% solid white rounded box w/ dark Coolvetica text)
      if (boxWord && f >= 5) {
        const f2 = f - 5;
        ctx.font = `500 ${bSize}px ${tokens.fontFamily}`;
        const trackB = bSize * 0.09;
        const bw = measureTrackedWidth(ctx, boxWord.text.toLowerCase(), trackB);
        const padX = bSize * 0.44;
        const padY = bSize * 0.24;
        const boxW = Math.max(topTotalW + 12 * scaleFactor, bw + padX * 2);
        const boxH = bSize + padY * 2;
        const rad = Math.max(10, 13 * scaleFactor);

        if (f2 === 0 || f2 >= 2) {
          const sc = f2 === 0 ? 0.5 : f2 === 2 ? 0.94 : 1.0;
          ctx.save();
          ctx.translate(lx + boxW * 0.5, boxY);
          ctx.scale(sc, sc);
          ctx.shadowColor = "rgba(100, 161, 250, 0.32)";
          ctx.shadowBlur = 16 * scaleFactor;
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.roundRect(-boxW * 0.5, -boxH * 0.5, boxW, boxH, rad);
          ctx.fill();
          if (f2 >= 3) {
            ctx.shadowBlur = 0;
            drawTrackedCoolvetica(ctx, boxWord.text.toLowerCase(), 0, 0, bSize, trackB, "#081218", -1, "#081218", true);
          }
          ctx.restore();
        }
      }
      ctx.restore();
      continue;
    }

    // 3G. SCRIPT VERTICAL STACK TYPOGRAPHY (vertical column graphic accent)
    if (activeClip.style === "script-vertical") {
      const fullText = words.map((w) => w.display).join(" ");
      const chars = [...fullText.slice(0, 12)];
      const stepY = fontSize * 0.94;
      const startY = baseY - ((chars.length - 1) * stepY) * 0.5;
      const x = ((activeClip.xPercent ?? 86) / 100) * width;
      const entryP = easeOutExpo(Math.min(1, clipAgeUs / 260_000));

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * entryP;
      ctx.font = `800 ${fontSize}px ${tokens.fontFamily}`;
      ctx.textAlign = "center";
      ctx.shadowColor = "rgba(124, 232, 255, 0.85)";
      ctx.shadowBlur = 16 * scaleFactor;
      ctx.lineWidth = Math.max(2, fontSize * 0.06);
      ctx.strokeStyle = "rgba(5, 8, 13, 0.9)";
      for (let i = 0; i < chars.length; i++) {
        const y = startY + i * stepY + (1 - entryP) * 18 * scaleFactor;
        ctx.strokeText(chars[i], x, y);
        ctx.fillStyle = "#F5FAFF";
        ctx.fillText(chars[i], x, y);
      }
      ctx.restore();
      continue;
    }

    // 3H. RETRO / RZTRC AUTHENTIC COOLVETICA KINETIC TYPOGRAPHY (exact tutorial recipe @ 23.976 fps):
    // - Lowercase Coolvetica Regular + AE Faux Bold (ZERO black outline!) + AE +100 wide tracking (+0.10em)
    // - Automatic width-matched stacked lines (just like retro 150px / typo 162px -> identical block width)
    // - Exact 5-frame stepped flash-box reveal: 50% white rounded box (1f) -> blank (1f) -> 100%/94% white box (1f) -> 75% text pop (1f) -> 100% hold
    // - Discrete 1-frame/character flat accent color chase (#64A1FA cornflower blue / #FF88DA pop-pink)
    // - Exact 3-frame stepped exit: 125% combined-block pop (1f) -> blank (1f) -> 148% oversized pure white rounded box flash (1f) -> cut
    if (activeClip.style === "rztrc-pop") {
      const FRAME_US = 41_708; // 23.976 fps exact tutorial cadence
      const totalF = Math.max(6, Math.floor(activeClip.durationUs / FRAME_US));
      const f = Math.floor(clipAgeUs / FRAME_US);
      const remF = Math.floor(Math.max(0, clipRemUs - 1) / FRAME_US);

      const stackByWord = words.length === 2 || words.some((w) => w.text.includes(" "));
      const lineTexts = stackByWord
        ? words.map((w) => w.text.toLowerCase())
        : words.length > 3
          ? [
              words.slice(0, Math.ceil(words.length / 2)).map((w) => w.text.toLowerCase()).join(" "),
              words.slice(Math.ceil(words.length / 2)).map((w) => w.text.toLowerCase()).join(" "),
            ]
          : [words.map((w) => w.text.toLowerCase()).join(" ")];

      const pinkRe = /(pink|paranoia|illegal|secret)/i;

      // Measure natural width of each line at base fontSize + +100 tracking (+0.10em),
      // then normalize per-line font size so stacked lines form a razor-matched Swiss editorial block!
      ctx.font = `500 ${fontSize}px ${tokens.fontFamily}`;
      const rawWidths = lineTexts.map((txt) => measureTrackedWidth(ctx, txt, fontSize * 0.1));
      const targetBlockW =
        lineTexts.length > 1
          ? Math.min(width * 0.44, Math.max(rawWidths[0], fontSize * 4.4))
          : Math.min(width * 0.56, rawWidths[0]);

      const lines = lineTexts.map((txt, li) => {
        const ratio = rawWidths[li] > 1 ? targetBlockW / rawWidths[li] : 1;
        const clampedRatio = lineTexts.length > 1 ? Math.max(0.76, Math.min(1.62, ratio)) : 1.0;
        const lSize = Math.round(fontSize * clampedRatio);
        ctx.font = `500 ${lSize}px ${tokens.fontFamily}`;
        const trk = lSize * 0.1;
        const lWidth = measureTrackedWidth(ctx, txt, trk);
        return { text: txt, size: lSize, track: trk, width: lWidth, isPink: pinkRe.test(txt) };
      });

      const maxLineW = Math.max(...lines.map((l) => l.width));
      const lineGap = Math.round(fontSize * 0.18);
      const blockH =
        lines.reduce((acc, l) => acc + l.size * 0.96, 0) + lineGap * Math.max(0, lines.length - 1);
      const blockLeftX = computeAnchorX(activeClip.xPercent, activeClip.align, maxLineW, width);
      const blockCx = blockLeftX + maxLineW * 0.5;
      const blockCy = baseY;

      // Stepped 3-frame exit (matches tutorial 18f 125% pop -> 19f blank -> 20f 150% oversized white rounded box!)
      const hasSteppedExit = totalF >= 10;
      if (hasSteppedExit && remF === 1) {
        // 19f: pure 1-frame blank blink gap before outro flash
        continue;
      }
      if (hasSteppedExit && remF === 0) {
        // 20f: oversized 148% pure #FFFFFF rounded-rectangle flash covering combined block
        const padX = fontSize * 0.52;
        const padY = fontSize * 0.42;
        const outW = (maxLineW + padX * 2) * 1.44;
        const outH = (blockH + padY * 2) * 1.44;
        ctx.save();
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(blockCx - outW * 0.5, blockCy - outH * 0.5, outW, outH, Math.max(16, 22 * scaleFactor));
        ctx.fill();
        ctx.restore();
        continue;
      }

      const globalPopScale = hasSteppedExit && remF === 2 ? 1.25 : 1.0;
      const staggerF = lines.length > 1 ? Math.min(5, Math.max(3, Math.floor((totalF - 8) * 0.36))) : 0;

      ctx.save();
      ctx.translate(blockCx, blockCy);
      ctx.scale(globalPopScale, globalPopScale);

      let cursorY = -blockH * 0.5;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        const ly = cursorY + line.size * 0.48;
        cursorY += line.size * 0.96 + lineGap;

        const startF = li * staggerF;
        const lf = f - startF;
        if (lf < 0) continue;

        // Exact tutorial 5-frame stepped entrance per line:
        // lf=0 -> 50% rounded white box | lf=1 -> blank gap | lf=2 -> 100% (or 94% line 2) white box | lf=3 -> 75% Coolvetica | lf>=4 -> 100% Coolvetica + 1f/char chase!
        const boxW = line.width + line.size * 0.46;
        const boxH = line.size * 1.12;
        const boxRad = Math.max(10, 14 * scaleFactor);

        if (lf === 0 || lf === 2) {
          const bScale = lf === 0 ? 0.5 : li === 1 ? 0.94 : 1.0;
          ctx.save();
          ctx.translate(0, ly);
          ctx.scale(bScale, bScale);
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          ctx.roundRect(-boxW * 0.5, -boxH * 0.5, boxW, boxH, boxRad);
          ctx.fill();
          ctx.restore();
          continue;
        }
        if (lf === 1) {
          // 1-frame blink gap
          continue;
        }

        const textScale = lf === 3 ? 0.75 : 1.0;
        const nonSpaceCount = [...line.text].filter((c) => c.trim().length > 0).length;
        // Exact 1-frame/char discrete accent color wave on Line 0 (matching retro 2's Source Text hold keyframes!)
        // and clean glowing pop-pink / solid white on hero Line 1
        const chaseIdx =
          lf >= 4 && li === 0 && nonSpaceCount > 0 ? (lf - 4) % nonSpaceCount : -1;
        const baseFill = line.isPink ? "#FF9AE0" : "#FFFFFF";
        const chaseFill = line.isPink ? "#FFFFFF" : "#64A1FA";

        ctx.save();
        ctx.translate(0, ly);
        ctx.scale(textScale, textScale);
        ctx.font = `500 ${line.size}px ${tokens.fontFamily}`;
        // Ultra-clean editorial shadow only (NO muddy black outline stroke!)
        ctx.shadowColor = line.isPink ? "rgba(255, 110, 210, 0.52)" : "rgba(0, 8, 16, 0.48)";
        ctx.shadowBlur = (line.isPink ? 18 : 10) * scaleFactor;
        ctx.shadowOffsetY = 2 * scaleFactor;
        drawTrackedCoolvetica(ctx, line.text, 0, 0, line.size, line.track, baseFill, chaseIdx, chaseFill, true);
        ctx.restore();
      }

      ctx.restore();
      continue;
    }

    // 3I. RZTRC COOLVETICA CONSTELLATION DOT-TO-OUTLINE DISPLAY (giant hollow glowing cyan-white "retro" + crisp star nodes)
    if (activeClip.style === "rztrc-constellation") {
      const fullText = words.map((w) => w.text.toLowerCase()).join(" ");
      const dispSize = Math.round(fontSize * 1.28);
      ctx.font = `500 ${dispSize}px ${tokens.fontFamily}`;
      const trk = dispSize * 0.1;
      const tw = measureTrackedWidth(ctx, fullText, trk);
      const lx = computeAnchorX(activeClip.xPercent, activeClip.align, tw, width);
      const assembleP = easeOutExpo(Math.min(1, clipAgeUs / 360_000));
      const slitWave = clipRemUs < 240_000 ? 1 - clipRemUs / 240_000 : 0;

      const strokeTracked = (ox: number, strokeCol: string, fillCol?: string) => {
        const chars = [...fullText];
        let x = lx + ox;
        ctx.textAlign = "left";
        for (let i = 0; i < chars.length; i++) {
          ctx.strokeStyle = strokeCol;
          ctx.strokeText(chars[i], x, baseY);
          if (fillCol) {
            ctx.fillStyle = fillCol;
            ctx.fillText(chars[i], x, baseY);
          }
          x += ctx.measureText(chars[i]).width + trk;
        }
      };

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha;
      const smearX = slitWave * 42 * scaleFactor;
      ctx.lineWidth = Math.max(2.6, dispSize * 0.03);
      ctx.lineJoin = "round";
      if (smearX > 1) {
        strokeTracked(-smearX, "rgba(255, 110, 210, 0.65)");
        strokeTracked(smearX, "rgba(100, 161, 250, 0.68)");
      }
      ctx.shadowColor = "rgba(100, 196, 255, 0.92)";
      ctx.shadowBlur = 22 * scaleFactor;
      strokeTracked(0, `rgba(232, 252, 255, ${0.35 + 0.65 * assembleP})`, `rgba(100, 161, 250, ${0.09 * assembleP})`);

      // Well-spaced twinkling 4-point constellation star nodes anchored across Coolvetica letter vertices
      const nodeCount = Math.min(12, Math.max(6, fullText.length * 2));
      for (let i = 0; i < nodeCount; i++) {
        const u = (i + 0.35) / nodeCount;
        const scatterX = Math.sin(i * 7.3) * 65 * (1 - assembleP) * scaleFactor;
        const scatterY = Math.cos(i * 11.1) * 48 * (1 - assembleP) * scaleFactor;
        const sx = lx + u * tw + scatterX;
        const sy = baseY + (i % 2 === 0 ? -1 : 1) * dispSize * 0.28 + scatterY;
        const twk = 0.55 + 0.45 * Math.sin((timeUs / 1_000_000) * 9 + i * 1.9);
        const sr = (7.0 + 4.5 * twk) * scaleFactor;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.moveTo(sx, sy - sr);
        ctx.lineTo(sx + sr * 0.24, sy - sr * 0.24);
        ctx.lineTo(sx + sr, sy);
        ctx.lineTo(sx + sr * 0.24, sy + sr * 0.24);
        ctx.lineTo(sx, sy + sr);
        ctx.lineTo(sx - sr * 0.24, sy + sr * 0.24);
        ctx.lineTo(sx - sr, sy);
        ctx.lineTo(sx - sr * 0.24, sy - sr * 0.24);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      continue;
    }

    // 3J. RZTRC COOLVETICA EDITORIAL OUTRO CREDIT CARD (deep jade-black plate + expanding mint rule + crisp tracked Coolvetica)
    if (activeClip.style === "rztrc-credit") {
      const fullText = words.map((w) => w.text.toLowerCase()).join(" ");
      const revealP = easeOutCubic(Math.min(1, clipAgeUs / 900_000));
      const visibleChars = Math.max(1, Math.round(fullText.length * revealP));
      const shown = fullText.slice(0, visibleChars);
      const creditOut = clipRemUs < 650_000 ? Math.max(0, clipRemUs / 650_000) : 1;
      ctx.save();
      ctx.fillStyle = "#030b0d";
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = creditOut;
      const g = ctx.createRadialGradient(width * 0.5, height * 0.5, 10, width * 0.5, height * 0.5, width * 0.42);
      g.addColorStop(0, "rgba(38, 198, 178, 0.24)");
      g.addColorStop(1, "rgba(3, 11, 13, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);

      const cSize = Math.round(fontSize * 0.96);
      ctx.font = `500 ${cSize}px ${tokens.fontFamily}`;
      ctx.shadowColor = "rgba(100, 210, 255, 0.72)";
      ctx.shadowBlur = 14 * scaleFactor;
      drawTrackedCoolvetica(ctx, shown, width * 0.5, baseY, cSize, cSize * 0.08, "#EFFCFF", -1, "#64A1FA", true);

      const ruleW = 210 * scaleFactor * easeOutExpo(Math.min(1, clipAgeUs / 700_000));
      ctx.fillStyle = "#62FCE3";
      ctx.fillRect(width * 0.5 - ruleW * 0.5, baseY + cSize * 0.72, ruleW, 2.2 * scaleFactor);
      ctx.restore();
      continue;
    }

    // 3K. RZTRC V2 HERO LYRIC LOCKUPS (zero white placeholder flash boxes; exact ORIG colors, casing & staggered layout!)
    if (activeClip.style === "rztrc-v2-hero") {
      const joined = words.map((w) => w.text).join(" ").trim();
      const cx = ((activeClip.xPercent ?? 74) / 100) * width;
      const entryP = easeOutExpo(Math.min(1, clipAgeUs / 180_000));

      // Special Walking-Feet Pill+Mint Lockup ("you're" @ 04.08s & "oh what's" @ 17.68s)
      if (/^(you're|oh what's)$/i.test(joined)) {
        const isYoure = /^you're$/i.test(joined);
        const pillChar = isYoure ? "y" : "o";
        const midStr = isYoure ? "ou'r" : "h what'";
        const endChar = isYoure ? "e" : "s";
        const mainSz = Math.round(fontSize * 0.88);
        const bigSz = Math.round(fontSize * 1.28);

        ctx.save();
        ctx.globalAlpha = fadeOutAlpha * entryP;
        ctx.translate(cx, baseY);
        ctx.scale(0.9 + 0.1 * entryP, 0.9 + 0.1 * entryP);

        const pillW = mainSz * 0.72;
        const pillH = mainSz * 1.54;
        ctx.font = `700 ${mainSz}px ${tokens.fontFamily}`;
        const midW = ctx.measureText(midStr).width;
        ctx.font = `800 ${bigSz}px ${tokens.fontFamily}`;
        const endW = ctx.measureText(endChar).width;
        const gap = mainSz * 0.34;
        const totW = pillW + gap + midW + gap * 0.95 + endW;
        let x = -totW * 0.5;

        // 1) Crisp white vertical rounded pill on first letter ("y" / "o")
        ctx.save();
        ctx.shadowColor = "rgba(98, 252, 227, 0.55)";
        ctx.shadowBlur = 14 * scaleFactor;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.roundRect(x, -pillH * 0.5, pillW, pillH, pillW * 0.28);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.font = `700 ${mainSz}px ${tokens.fontFamily}`;
        ctx.fillStyle = "#081418";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(pillChar, x + pillW * 0.5, 2 * scaleFactor);
        ctx.restore();
        x += pillW + gap;

        // 2) Clean white middle letters
        ctx.save();
        ctx.font = `700 ${mainSz}px ${tokens.fontFamily}`;
        ctx.fillStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0, 12, 16, 0.75)";
        ctx.shadowBlur = 10 * scaleFactor;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(midStr, x, 2 * scaleFactor);
        ctx.restore();
        x += midW + gap * 0.8;

        // 3) Oversized glowing emerald-mint final letter ("e" / "s") + subtle glowing mint underline sweep
        ctx.save();
        ctx.font = `800 ${bigSz}px ${tokens.fontFamily}`;
        ctx.fillStyle = "#48FFB8";
        ctx.shadowColor = "rgba(56, 255, 184, 0.95)";
        ctx.shadowBlur = 22 * scaleFactor;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(endChar, x, -4 * scaleFactor);
        ctx.strokeStyle = "rgba(180, 255, 232, 0.92)";
        ctx.lineWidth = 3.2 * scaleFactor;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x - bigSz * 0.12, bigSz * 0.44);
        ctx.quadraticCurveTo(x + endW * 0.5, bigSz * 0.52, x + endW * 1.05, bigSz * 0.36);
        ctx.stroke();
        ctx.restore();

        ctx.restore();
        continue;
      }

      // Special 3-tier "really / glad / to" lockup (ORIG 02.25s)
      if (words.length === 3 && /^really$/i.test(words[0].text) && /^glad$/i.test(words[1].text)) {
        const szTop = Math.round(fontSize * 0.78);
        const szMid = Math.round(fontSize * 1.72);
        const szBot = Math.round(fontSize * 1.22);
        ctx.save();
        ctx.globalAlpha = fadeOutAlpha;
        ctx.textBaseline = "middle";

        // "really" (top-left of right block)
        const p0 = easeOutExpo(Math.min(1, clipAgeUs / 150_000));
        ctx.save();
        ctx.translate(cx - fontSize * 0.62, baseY - szMid * 0.66);
        ctx.scale(0.86 + 0.14 * p0, 0.86 + 0.14 * p0);
        ctx.font = `700 ${szTop}px ${tokens.fontFamily}`;
        ctx.textAlign = "center";
        ctx.lineWidth = Math.max(2.5, szTop * 0.1);
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#061618";
        ctx.strokeText("really", 0, 0);
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText("really", 0, 0);
        ctx.restore();

        // Giant mint "glad" with crisp dark outline (center)
        if (clipAgeUs >= 70_000) {
          const p1 = easeOutExpo(Math.min(1, (clipAgeUs - 70_000) / 170_000));
          ctx.save();
          ctx.translate(cx, baseY - szMid * 0.04);
          ctx.scale(0.85 + 0.15 * p1, 0.85 + 0.15 * p1);
          ctx.font = `800 ${szMid}px ${tokens.fontFamily}`;
          ctx.textAlign = "center";
          ctx.shadowColor = "rgba(72, 255, 204, 0.55)";
          ctx.shadowBlur = 16 * scaleFactor;
          ctx.lineWidth = Math.max(4, szMid * 0.085);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "#06181A";
          ctx.strokeText("glad", 0, 0);
          ctx.fillStyle = "#5CFFD0";
          ctx.fillText("glad", 0, 0);
          ctx.restore();
        }

        // "to" (bottom-right under "ad")
        if (clipAgeUs >= 150_000) {
          const p2 = easeOutExpo(Math.min(1, (clipAgeUs - 150_000) / 170_000));
          ctx.save();
          ctx.translate(cx + fontSize * 1.15, baseY + szMid * 0.58);
          ctx.scale(0.85 + 0.15 * p2, 0.85 + 0.15 * p2);
          ctx.font = `800 ${szBot}px ${tokens.fontFamily}`;
          ctx.textAlign = "center";
          ctx.lineWidth = Math.max(3.5, szBot * 0.09);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "#06181A";
          ctx.strokeText("to", 0, 0);
          ctx.fillStyle = "#E6F4F2";
          ctx.fillText("to", 0, 0);
          ctx.restore();
        }
        ctx.restore();
        continue;
      }

      // Multi-line stacked hero lockups ("My name is / PINK / and I'm", "I've suffered / quite", "a few / times", "with / PARANOIA")
      const rowConfigs = words.map((w, idx) => {
        const raw = w.text;
        const isPink = /^(pink|paranoia)$/i.test(raw);
        const isMint = /^(and i'm|times)$/i.test(raw);
        const sz = isPink
          ? Math.round(fontSize * (/^paranoia$/i.test(raw) ? 1.18 : 1.48))
          : idx === 0
            ? Math.round(fontSize * 0.74)
            : Math.round(fontSize * (isMint ? 0.98 : 1.18));
        return { word: w, text: raw, isPink, isMint, sz };
      });

      const gapY = fontSize * 0.12;
      const totalH = rowConfigs.reduce((acc, r) => acc + r.sz * 0.96, 0) + gapY * Math.max(0, rowConfigs.length - 1);
      const isPinkBlock = rowConfigs.some((r) => /^PINK$/i.test(r.text));
      let curY = -totalH * 0.5;

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha;
      ctx.translate(cx, baseY);
      if (isPinkBlock) {
        ctx.rotate((-3.5 * Math.PI) / 180);
      }
      for (let i = 0; i < rowConfigs.length; i++) {
        const rc = rowConfigs[i];
        const ry = curY + rc.sz * 0.48;
        curY += rc.sz * 0.96 + gapY;
        if (timeUs < rc.word.startUs) continue;

        const wAgeSec = (timeUs - rc.word.startUs) / 1_000_000;
        const pop = easeOutExpo(Math.min(1, wAgeSec / 0.18));

        ctx.save();
        ctx.translate(0, ry);
        ctx.scale(0.88 + 0.12 * pop, 0.88 + 0.12 * pop);
        ctx.font = `${rc.isPink ? "800" : "700"} ${rc.sz}px ${tokens.fontFamily}`;
        ctx.textBaseline = "middle";

        // Split-color "I've suffered" (emerald "I've" + glowing white " suffered", ORIG 14.70s)
        if (/^i've suffered$/i.test(rc.text)) {
          const pA = "I've";
          const pB = " suffered";
          const wA = ctx.measureText(pA).width;
          const wB = ctx.measureText(pB).width;
          const startX = -(wA + wB) * 0.5;
          ctx.textAlign = "left";
          ctx.shadowColor = "rgba(56, 242, 168, 0.85)";
          ctx.shadowBlur = 16 * scaleFactor;
          ctx.fillStyle = "#3EE8A0";
          ctx.fillText(pA, startX, 0);
          ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
          ctx.shadowBlur = 16 * scaleFactor;
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText(pB, startX + wA, 0);
          ctx.restore();
          continue;
        }

        // Progressive character/outline reveal on "PINK" ("P[]>" @ 01.15s -> "PINK" @ 01.75s) and hollow "Q" -> "quite" (14.70s)
        ctx.textAlign = "center";
        if (/^quite$/i.test(rc.text) && wAgeSec < 0.34) {
          const sub = wAgeSec < 0.18 ? "Q" : rc.text.slice(0, Math.min(rc.text.length, Math.ceil((wAgeSec / 0.34) * rc.text.length)));
          ctx.strokeStyle = "rgba(245, 255, 252, 0.95)";
          ctx.lineWidth = Math.max(2.6, rc.sz * 0.05);
          ctx.shadowColor = "rgba(120, 255, 230, 0.85)";
          ctx.shadowBlur = 14 * scaleFactor;
          ctx.strokeText(sub, 0, 0);
          ctx.restore();
          continue;
        }

        if (/^PINK$/i.test(rc.text) && wAgeSec < 0.18) {
          ctx.shadowColor = "rgba(255, 76, 194, 0.92)";
          ctx.shadowBlur = 18 * scaleFactor;
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText("P", -rc.sz * 0.48, 0);
          ctx.strokeStyle = "#FF58C4";
          ctx.lineWidth = Math.max(3.0, rc.sz * 0.05);
          ctx.strokeRect(-rc.sz * 0.12, -rc.sz * 0.28, rc.sz * 0.32, rc.sz * 0.54);
          ctx.fillStyle = "#FF58C4";
          ctx.fillText(">", rc.sz * 0.48, 0);
          ctx.restore();
          continue;
        }

        const drawTxt = rc.text;

        if (rc.isPink) {
          ctx.shadowColor = "rgba(255, 76, 194, 0.92)";
          ctx.shadowBlur = 22 * scaleFactor;
          ctx.fillStyle = "#FF58C4";
        } else if (rc.isMint) {
          ctx.shadowColor = "rgba(76, 255, 208, 0.85)";
          ctx.shadowBlur = 18 * scaleFactor;
          ctx.fillStyle = "#5EFFD2";
        } else {
          ctx.shadowColor = "rgba(255, 255, 255, 0.55)";
          ctx.shadowBlur = 12 * scaleFactor;
          ctx.fillStyle = "#FFFFFF";
        }
        ctx.fillText(drawTxt, 0, 0);
        ctx.restore();
      }
      ctx.restore();
      continue;
    }

    // 3L. RZTRC V2 DARK MATTE CURSOR PILL ("by" -> "some" @ 5.42-5.88s & "I" -> "should" @ 19.02-19.48s, ORIG 05.45s & 19.15s)
    if (activeClip.style === "rztrc-v2-pill") {
      const cx = ((activeClip.xPercent ?? 18) / 100) * width;
      const ageSec = clipAgeUs / 1_000_000;
      const durSec = Math.max(0.2, activeClip.durationUs / 1_000_000);
      const entry = easeOutCubic(Math.min(1, ageSec / 0.08));
      const exit = clipRemUs < 90_000 ? Math.max(0, clipRemUs / 90_000) : 1;

      const pSize = Math.round(fontSize * 0.62);
      ctx.save();
      ctx.globalAlpha = entry * exit;
      ctx.font = `700 ${pSize}px ${tokens.fontFamily}`;

      // Phase 0 (0..0.08s): tiny white cursor square inside dark pill (ORIG 05.45s!)
      // Phase 1 (0.08..dur*0.48): word 0 ("by" / "I")
      // Phase 2 (dur*0.48..end): word 1 ("some" / "should")
      const isCursorOnly = ageSec < 0.095;
      const activeWord =
        words.length > 1 && ageSec >= durSec * 0.48 ? words[1].text : words[0].text;
      const textW = isCursorOnly ? 22 * scaleFactor : ctx.measureText(activeWord).width;
      const pillW = isCursorOnly ? 52 * scaleFactor : Math.max(96 * scaleFactor, textW + 46 * scaleFactor);
      const pillH = Math.max(38 * scaleFactor, pSize * 1.48);

      ctx.translate(cx, baseY);
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 12 * scaleFactor;
      ctx.fillStyle = isCursorOnly ? "#FFFFFF" : "rgba(8, 11, 15, 0.90)";
      ctx.beginPath();
      ctx.roundRect(-pillW * 0.5, -pillH * 0.5, pillW, pillH, 7 * scaleFactor);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.fillStyle = "#FFFFFF";
      if (!isCursorOnly) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(activeWord, 0, 1 * scaleFactor);
      }
      ctx.restore();
      continue;
    }

    // 3M. RZTRC V2 WIDE HOLLOW NEON "Retro" HEADER (Capital R, 1.38x wide, -1.8 deg tilt, ZERO vertex star dots! ORIG 06.40s & 20.05s)
    if (activeClip.style === "rztrc-v2-retro") {
      const label = words.map((w) => w.text).join(" ") || "Retro";
      const dispSize = Math.round(fontSize * 1.18);
      const cx = ((activeClip.xPercent ?? 50) / 100) * width;
      const entryP = easeOutExpo(Math.min(1, clipAgeUs / 260_000));

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * (0.35 + 0.65 * entryP);
      ctx.translate(cx, baseY);
      ctx.rotate((-1.8 * Math.PI) / 180);
      ctx.transform(1.36 * (0.94 + 0.06 * entryP), 0, -0.07, 0.96 + 0.04 * entryP, 0, 0);
      ctx.font = `700 ${dispSize}px ${tokens.fontFamily}`;
      const trk = dispSize * 0.085;
      const tw = measureTrackedWidth(ctx, label, trk);

      let x = -tw * 0.5;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";

      for (const ch of [...label]) {
        const cw = ctx.measureText(ch).width;
        // Soft outer sky-blue neon bloom
        ctx.save();
        ctx.shadowColor = "rgba(74, 174, 255, 0.95)";
        ctx.shadowBlur = 20 * scaleFactor;
        ctx.strokeStyle = "rgba(104, 194, 255, 0.85)";
        ctx.lineWidth = Math.max(2.8, dispSize * 0.028);
        ctx.strokeText(ch, x, 0);
        // Crisp bright ice-blue inner outline + subtle translucent glass fill
        ctx.shadowBlur = 6 * scaleFactor;
        ctx.strokeStyle = "#B8E4FF";
        ctx.lineWidth = Math.max(1.6, dispSize * 0.016);
        ctx.strokeText(ch, x, 0);
        ctx.fillStyle = "rgba(82, 156, 255, 0.07)";
        ctx.fillText(ch, x, 0);
        ctx.restore();
        x += cw + trk;
      }
      ctx.restore();
      continue;
    }

    // 3N. RZTRC V2 ORB-HUGGING CURVED ARC TEXT ("is this illegal?" / "here's twenty for ya" wrapping the (38%, 87%) iridescent orb!)
    if (activeClip.style === "rztrc-v2-orb-arc") {
      const fullText = words.map((w) => w.text.toLowerCase()).join(" ");
      const chars = [...fullText];
      const orbCx = ((activeClip.xPercent ?? 41) / 100) * width;
      const orbCy = ((activeClip.yPercent ?? 88) / 100) * height;
      const radius = 202 * scaleFactor;
      const entryP = easeOutExpo(Math.min(1, clipAgeUs / 220_000));

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * entryP;
      ctx.font = `700 ${fontSize}px ${tokens.fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const track = fontSize * 0.09;
      const charWs = chars.map((ch) => Math.max(fontSize * 0.28, ctx.measureText(ch).width) + track);
      const totalArcLen = charWs.reduce((a, b) => a + b, 0);
      const arcSpan = totalArcLen / radius;
      // Anchor arc around top-left/top rim of the orb (-118 deg center for short phrase, -106 deg for longer phrase)
      const centerAng = chars.length > 17 ? (-104 * Math.PI) / 180 : (-122 * Math.PI) / 180;
      let curAng = centerAng - arcSpan * 0.5;

      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const halfA = (charWs[i] * 0.5) / radius;
        const ang = curAng + halfA;
        curAng += charWs[i] / radius;

        const x = orbCx + Math.cos(ang) * radius;
        const y = orbCy + Math.sin(ang) * radius;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(ang + Math.PI / 2);
        ctx.shadowColor = "rgba(72, 224, 255, 0.98)";
        ctx.shadowBlur = 16 * scaleFactor;
        ctx.lineWidth = Math.max(2.0, fontSize * 0.06);
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(118, 236, 255, 0.85)";
        ctx.strokeText(ch, 0, 0);
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      }
      ctx.restore();
      continue;
    }

    // 3O. RZTRC V2 GIANT INDIGO-FILL + WHITE-CYAN NEON HALO "Hey!" / "Hey" (ORIG 10.72s & 24.30s)
    if (activeClip.style === "rztrc-v2-hey") {
      const label = words.map((w) => w.text).join(" ");
      const cx = ((activeClip.xPercent ?? 73) / 100) * width;
      const entryP = backOut(Math.min(1, clipAgeUs / 200_000));

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha * Math.min(1, clipAgeUs / 90_000);
      ctx.translate(cx, baseY);
      ctx.rotate((2.0 * Math.PI) / 180);
      ctx.scale(0.82 + 0.18 * entryP, 0.82 + 0.18 * entryP);
      ctx.font = `800 ${fontSize}px ${tokens.fontFamily}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";

      // Bright cyan-white neon outer bloom
      ctx.shadowColor = "rgba(110, 228, 255, 0.98)";
      ctx.shadowBlur = 26 * scaleFactor;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = Math.max(4.5, fontSize * 0.075);
      ctx.strokeText(label, 0, 0);

      // Deep royal-indigo interior fill matching ORIG 10.72s & 24.30s
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#3A4FA8";
      ctx.fillText(label, 0, 0);
      ctx.restore();
      continue;
    }

    // 3P. RZTRC V2 PURE BLACK + STACKED MINT-GLOW OUTRO ("Edited by:" + underline + right-offset "@rztrc", ORIG 28.50s)
    if (activeClip.style === "rztrc-v2-outro") {
      const fadeIn = easeOutCubic(Math.min(1, clipAgeUs / 450_000));
      const fadeOut = clipRemUs < 650_000 ? Math.max(0, clipRemUs / 650_000) : 1;

      ctx.save();
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = fadeIn * fadeOut;

      const line1 = words[0]?.text || "Edited by:";
      const line2 = words[1]?.text || "@rztrc";
      const sz = Math.round(fontSize * 1.0);
      ctx.font = `700 ${sz}px ${tokens.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";

      const w1 = ctx.measureText(line1).width;
      const wEdited = ctx.measureText("Edited").width;
      const x1 = width * 0.5 - w1 * 0.58;
      const y1 = height * 0.465;
      const x2 = x1 + wEdited * 0.82;
      const y2 = y1 + sz * 1.15;

      // Soft emerald-mint ambient halo behind lockup
      const g = ctx.createRadialGradient(width * 0.5, height * 0.5, 4, width * 0.5, height * 0.5, 160 * scaleFactor);
      g.addColorStop(0, "rgba(56, 238, 206, 0.30)");
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);

      ctx.shadowColor = "rgba(64, 244, 212, 0.96)";
      ctx.shadowBlur = 20 * scaleFactor;
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(line1, x1, y1);

      // Crisp short white underline bar under "Edited"
      const barH = Math.max(2.5, 3.4 * scaleFactor);
      ctx.beginPath();
      ctx.roundRect(x1 + 1 * scaleFactor, y1 + sz * 0.56, wEdited * 0.72, barH, barH * 0.5);
      ctx.fill();

      // Right-offset "@rztrc" on row 2
      ctx.fillText(line2, x2, y2);
      ctx.restore();
      continue;
    }

    // 4. VOICEFRAME BLUR-RISE + GOTHIC CRIMSON + Standard CapCut Word-Level Kinetic Captions
    let spaceW = ctx.measureText(" ").width * 1.15;
    let widths = words.map((w) => ctx.measureText(w.display).width);
    // Word-highlight styles are single-line: shrink rather than run off a narrow frame
    const rawW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, words.length - 1);
    const shrink = Math.min(1, (width * 0.86) / Math.max(1, rawW));
    if (shrink < 1) {
      ctx.font = `${fontStyle}${tokens.weight} ${Math.floor(fontSize * shrink)}px ${tokens.fontFamily}`;
      spaceW = ctx.measureText(" ").width * 1.15;
      widths = words.map((w) => ctx.measureText(w.display).width);
    }
    const totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, words.length - 1);
    let cursorX = computeAnchorX(activeClip.xPercent, activeClip.align, totalW, width);

    if (activeClip.style === "crimson-cinema" && tokens.pillBg) {
      const padX = fontSize * 0.55;
      const padY = fontSize * 0.34;
      ctx.fillStyle = tokens.pillBg;
      ctx.beginPath();
      ctx.roundRect(
        cursorX - padX,
        baseY - fontSize * 0.5 - padY,
        totalW + padX * 2,
        fontSize + padY * 2,
        6
      );
      ctx.fill();
    }

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const wordW = widths[i];
      const centerX = cursorX + wordW * 0.5;

      let state: "UNREAD" | "READING" | "READ" = "UNREAD";
      let localT = 0;
      if (timeUs >= w.startUs && timeUs <= w.endUs) {
        state = "READING";
        localT = (timeUs - w.startUs) / Math.max(1, w.endUs - w.startUs);
      } else if (timeUs > w.endUs) {
        state = "READ";
        localT = 1;
      }

      if (activeClip.style === "voiceframe-blur") {
        if (timeUs < w.startUs) {
          cursorX += wordW + spaceW;
          continue;
        }
        const riseP = easeOutCubic(Math.min(1, (timeUs - w.startUs) / 280_000));
        const riseY = (1 - riseP) * fontSize * 0.38;
        const emphScale = state === "READING" ? 1.0 + 0.14 * backOut(Math.min(1, localT * 3)) : 1.0;

        ctx.save();
        ctx.globalAlpha = fadeOutAlpha * riseP;
        ctx.translate(centerX, baseY + riseY);
        ctx.scale(emphScale, emphScale);
        if (riseP < 0.85) {
          ctx.shadowColor = "rgba(255, 255, 255, 0.55)";
          ctx.shadowBlur = (1 - riseP) * 18 * scaleFactor;
        } else {
          ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
          ctx.shadowBlur = 10 * scaleFactor;
        }
        ctx.lineWidth = Math.max(2.5, fontSize * 0.09);
        ctx.strokeStyle = tokens.strokeColor;
        ctx.lineJoin = "round";
        ctx.strokeText(w.display, -wordW * 0.5, 0);
        ctx.fillStyle = state === "READING" ? "#fe4244" : "#f5f6f8";
        ctx.fillText(w.display, -wordW * 0.5, 0);
        ctx.restore();
        cursorX += wordW + spaceW;
        continue;
      }

      if (activeClip.style === "gothic-crimson") {
        // Kakashi/Itachi style: crisp white serif + glowing crimson-red bold punch keyword on active word
        const isPunch = state === "READING" || i === words.length - 1;
        const sc = state === "READING" ? 1.18 : 1.0;
        ctx.save();
        ctx.globalAlpha = fadeOutAlpha;
        ctx.translate(centerX, baseY);
        ctx.scale(sc, sc);
        ctx.shadowColor = isPunch ? "rgba(255, 18, 32, 0.95)" : "rgba(0, 0, 0, 0.88)";
        ctx.shadowBlur = (isPunch ? 20 : 8) * scaleFactor;
        ctx.lineWidth = Math.max(2, fontSize * 0.07);
        ctx.strokeStyle = "#06070b";
        ctx.strokeText(w.display, -wordW * 0.5, 0);
        ctx.fillStyle = isPunch ? "#ff2230" : "#f4f6fa";
        ctx.fillText(w.display, -wordW * 0.5, 0);
        ctx.restore();
        cursorX += wordW + spaceW;
        continue;
      }

      const popScale = state === "READING" ? 1 + 0.16 * backOut(Math.min(1, localT * 2.8)) : 1.0;
      const liftY =
        state === "READING" ? -4 * scaleFactor * Math.sin(Math.min(1, localT) * Math.PI) : 0;

      ctx.save();
      ctx.globalAlpha = fadeOutAlpha;
      ctx.translate(centerX, baseY + liftY);
      ctx.scale(popScale, popScale);

      if (activeClip.style === "neon-box" && state === "READING" && tokens.pillBg) {
        const px = fontSize * 0.24;
        const py = fontSize * 0.18;
        ctx.fillStyle = tokens.pillBg;
        ctx.beginPath();
        ctx.roundRect(
          -wordW * 0.5 - px,
          -fontSize * 0.5 - py,
          wordW + px * 2,
          fontSize + py * 2,
          4
        );
        ctx.fill();
      }

      const fillColor =
        state === "READING"
          ? lerpColorHsv(tokens.unreadRgb, tokens.activeRgb, Math.min(1, localT * 3))
          : state === "READ"
            ? `rgb(${Math.round(tokens.readRgb[0] * 255)}, ${Math.round(tokens.readRgb[1] * 255)}, ${Math.round(tokens.readRgb[2] * 255)})`
            : `rgb(${Math.round(tokens.unreadRgb[0] * 255)}, ${Math.round(tokens.unreadRgb[1] * 255)}, ${Math.round(tokens.unreadRgb[2] * 255)})`;

      if (activeClip.style !== "neon-box" || state !== "READING") {
        ctx.lineWidth = Math.max(3, fontSize * 0.13);
        ctx.strokeStyle = tokens.strokeColor;
        ctx.lineJoin = "round";
        ctx.strokeText(w.display, -wordW * 0.5, 0);
      }

      ctx.fillStyle = fillColor;
      ctx.fillText(w.display, -wordW * 0.5, 0);
      ctx.restore();

      cursorX += wordW + spaceW;
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
