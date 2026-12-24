import { drawSlam } from "./slamText";
import { drawTitle3D } from "./text3d";
import type { KineticCaptionClip, PopLine } from "./types";
import { drawWallText } from "./wallText";

/**
 * Letter-by-letter lyric type: every letter has its own size, tilt and colour and flies into
 * place on its own beat. Looks: glow, neon (tinted fill, bright outline), sticker (dark
 * outline), block (letters on black slabs), wire (constellation outline), chrome (dark metal
 * with a bright bevel), tube (serif neon tubing), metal3d and emblem3d (solid 3D letters, see
 * text3d.ts), wall3d (solid letters standing on a wall, see wallText.ts). cinema and ice do not
 * fly: cinema letters fade in left to right, ice in any order. slam moves whole words, see slamText.ts.
 */

const COLORS: Record<string, string> = {
  w: "#ffffff",
  g: "#00f0a0",
  t: "#6dfbdc",
  p: "#ffa6ff",
  b: "#2c62ff",
  s: "#8fd0ff",
  r: "#ff1206",
};
const GLOWS: Record<string, string> = {
  w: "rgba(255, 236, 244, 0.95)",
  g: "rgba(0, 220, 130, 0.95)",
  t: "rgba(0, 226, 150, 0.95)",
  p: "rgba(178, 40, 255, 0.95)",
  b: "rgba(30, 80, 255, 0.95)",
  s: "rgba(70, 150, 255, 0.95)",
  r: "rgba(255, 28, 8, 0.95)",
};
const LETTER_IN_US = 170_000;
const LETTER_OUT_US = 100_000;

const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};
const easeOutBack = (t: number) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

/** Layout for clips without a hand-made one: the longest word is the big neon line */
export function autoPopLines(clip: KineticCaptionClip): PopLine[] {
  const words = clip.words.filter((w) => w.text.trim());
  if (!words.length) return [];
  const key = words.reduce((a, b) => (b.accent || (!a.accent && b.text.length > a.text.length) ? b : a));
  const rows: Array<{ text: string; at: number; big: boolean }> = [];
  for (const w of words) {
    const at = (w.startUs - clip.startUs) / 1e6;
    const last = rows[rows.length - 1];
    if (w === key && words.length > 1) rows.push({ text: w.text.toUpperCase(), at, big: true });
    else if (last && !last.big && last.text.length + w.text.length < 13) last.text += ` ${w.text}`;
    else rows.push({ text: w.text, at, big: false });
  }
  const size = clip.fontSizePx;
  const heights = rows.map((r) => size * (r.big ? 1.6 : 0.9));
  let y = clip.yPercent - (heights.reduce((a, b) => a + b, 0) / 720) * 50;
  return rows.map((r, i) => {
    const center = y + (heights[i] / 720) * 50;
    y += (heights[i] / 720) * 100;
    const mint = i > 0 && !r.big ? Math.floor(hash(r.text.length + i) * r.text.length) : -1;
    return {
      text: r.text,
      at: r.at,
      x: clip.xPercent ?? 50,
      y: center,
      size: size * (r.big ? 1.6 : 0.85),
      look: r.big ? "neon" : "glow",
      colors: [...r.text].map((_, k) => (r.big ? "t" : k === mint ? "g" : "w")).join(""),
      wobble: r.big ? 0.2 : 0.7,
    };
  });
}

/** Bright points along a word's outline, cached because finding them reads pixels back */
const dotCache = new Map<string, Array<[number, number]>>();
function outlineDots(text: string, font: string, size: number): Array<[number, number]> {
  const key = `${text}|${font}`;
  const known = dotCache.get(key);
  if (known) return known;
  const c = document.createElement("canvas");
  const pad = size * 0.3;
  const probe = c.getContext("2d")!;
  probe.font = font;
  const width = probe.measureText(text).width;
  c.width = Math.ceil(width + pad * 2);
  c.height = Math.ceil(size * 1.6);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.lineWidth = size * 0.045;
  ctx.strokeText(text, pad, c.height / 2);
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillText(text, pad, c.height / 2);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  const dots: Array<[number, number]> = [];
  for (let i = 0; i < 9000 && dots.length < text.length * 13; i++) {
    const x = Math.floor(hash(i) * c.width);
    const y = Math.floor(hash(i + 0.5) * c.height);
    if (px[(y * c.width + x) * 4 + 3] < 140) continue;
    const at: [number, number] = [x - pad, y - c.height / 2];
    if (dots.every((d) => Math.hypot(d[0] - at[0], d[1] - at[1]) > size * 0.09)) dots.push(at);
  }
  dotCache.set(key, dots);
  return dots;
}

let tube: HTMLCanvasElement | null = null;
function drawWire(ctx: CanvasRenderingContext2D, line: PopLine, size: number, font: string, sec: number, s: number): void {
  ctx.font = font;
  ctx.textAlign = "left";
  const textW = ctx.measureText(line.text).width;
  const left = -textW / 2;
  const grow = clamp01(sec / 0.45);
  const pad = 30 * s;
  tube ??= document.createElement("canvas");
  tube.width = Math.ceil(textW + pad * 2);
  tube.height = Math.ceil(size * 1.5);
  const c = tube.getContext("2d")!;
  c.font = font;
  c.textBaseline = "middle";
  c.lineJoin = "round";
  const y0 = tube.height / 2;
  const pass = (op: GlobalCompositeOperation, color: string, lineW: number) => {
    c.globalCompositeOperation = op;
    c.strokeStyle = c.fillStyle = color;
    if (lineW) {
      c.lineWidth = lineW * s;
      c.strokeText(line.text, pad, y0);
    } else c.fillText(line.text, pad, y0);
  };
  // Two thin parallel lines outside the letter shape
  pass("source-over", "#8dbcff", 13);
  pass("destination-out", "#000", 9);
  pass("source-over", "#6fa8ff", 5);
  pass("destination-out", "#000", 0);
  ctx.lineJoin = "round";
  ctx.globalAlpha = grow;
  ctx.shadowColor = "rgba(60, 130, 255, 0.95)";
  for (const blur of [30, 12]) {
    ctx.shadowBlur = blur * s;
    ctx.drawImage(tube, left - pad, -y0);
  }
  ctx.shadowBlur = 0;

  ctx.globalCompositeOperation = "lighter";
  outlineDots(line.text, font, size).forEach(([x, y], i) => {
    // Points drift in from open space and lock onto the outline
    const p = clamp01((sec - hash(i + 3) * 0.16) / 0.3);
    const away = (1 - easeOutBack(p)) * size * 0.9;
    const angle = hash(i + 9) * Math.PI * 2;
    const twinkle = 0.65 + 0.35 * Math.sin(sec * 9 + i * 1.7);
    ctx.globalAlpha = clamp01(p * 3) * twinkle;
    const r = (1.5 + hash(i + 20) * 1.9) * s;
    const cx = left + x + Math.cos(angle) * away;
    const cy = y + Math.sin(angle) * away;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 3.4);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.28, "rgba(235,244,255,0.9)");
    g.addColorStop(1, "rgba(80,140,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 3.4, 0, Math.PI * 2);
    ctx.fill();
  });
}

function drawGlyph(ctx: CanvasRenderingContext2D, ch: string, look: PopLine["look"], code: string, size: number, s: number): void {
  const fill = COLORS[code] ?? COLORS.w;
  const glow = GLOWS[code] ?? GLOWS.w;
  ctx.lineJoin = "round";
  if (look === "chrome") {
    ctx.lineJoin = "miter";
    ctx.miterLimit = 3;
    ctx.fillStyle = "#060b10";
    for (let d = 7; d > 0; d--) ctx.fillText(ch, d * size * 0.008, d * size * 0.011);
    // Bright bevel, then the dark face over its inner half
    const rim = ctx.createLinearGradient(0, -size * 0.4, 0, size * 0.4);
    rim.addColorStop(0, "#f4fcff");
    rim.addColorStop(0.5, "#8fb6c6");
    rim.addColorStop(1, "#e6f7fd");
    ctx.strokeStyle = rim;
    ctx.lineWidth = size * 0.05;
    ctx.shadowColor = "rgba(70, 215, 240, 0.75)";
    ctx.shadowBlur = size * 0.12;
    ctx.strokeText(ch, 0, 0);
    ctx.shadowBlur = 0;
    const face = ctx.createLinearGradient(-size * 0.2, -size * 0.4, size * 0.2, size * 0.4);
    face.addColorStop(0, "#4a6a7a");
    face.addColorStop(0.42, "#1a2b36");
    face.addColorStop(0.58, "#0f1b24");
    face.addColorStop(1, "#38596a");
    ctx.fillStyle = face;
    ctx.fillText(ch, 0, 0);
    return;
  }
  if (look === "tube") {
    ctx.fillStyle = "rgba(30, 6, 80, 0.45)";
    ctx.fillText(ch, 0, 0);
    ctx.strokeStyle = code === "w" ? "#8a3dff" : fill;
    ctx.shadowColor = code === "w" ? "rgba(112, 40, 255, 1)" : glow;
    ctx.lineWidth = size * 0.045;
    for (const blur of [0.32, 0.14]) {
      ctx.shadowBlur = size * blur;
      ctx.strokeText(ch, 0, 0);
    }
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#f6dcff";
    ctx.lineWidth = Math.max(1.2 * s, size * 0.013);
    ctx.strokeText(ch, 0, 0);
    return;
  }
  if (look === "sticker") {
    ctx.shadowColor = code === "w" ? "rgba(20, 10, 16, 0.85)" : "rgba(0, 60, 40, 0.95)";
    ctx.shadowBlur = size * 0.16;
    ctx.strokeStyle = code === "w" ? "#1d1519" : "#04281f";
    ctx.lineWidth = size * 0.15;
    ctx.strokeText(ch, 0, 0);
    ctx.shadowBlur = 0;
    const g = ctx.createLinearGradient(0, -size * 0.36, 0, size * 0.36);
    g.addColorStop(0, code === "w" ? "#d9c9cd" : "#42d9b0");
    g.addColorStop(0.45, code === "w" ? "#ffffff" : "#7dffe0");
    g.addColorStop(1, code === "w" ? "#fff3f4" : "#58f0c8");
    ctx.fillStyle = g;
    ctx.fillText(ch, 0, 0);
    return;
  }
  if (look === "neon") {
    ctx.shadowColor = glow;
    ctx.shadowBlur = size * 0.3;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(2 * s, size * 0.045);
    ctx.strokeText(ch, 0, 0);
    ctx.shadowBlur = size * 0.12;
    ctx.strokeText(ch, 0, 0);
    ctx.shadowBlur = 0;
    ctx.fillStyle = fill;
    ctx.fillText(ch, 0, 0);
    return;
  }
  ctx.fillStyle = fill;
  ctx.shadowColor = glow;
  ctx.shadowBlur = size * 0.42;
  ctx.fillText(ch, 0, 0);
  ctx.shadowBlur = size * 0.16;
  ctx.fillText(ch, 0, 0);
}

/** Letters that stay in their place and only fade, for film titles, subtitles and cut-out titles */
function drawStill(ctx: CanvasRenderingContext2D, line: PopLine, size: number, font: string, sec: number, left: number, s: number): void {
  const ice = line.look === "ice";
  const chars = [...line.text];
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const advances = chars.map((ch) => ctx.measureText(ch).width * (ice ? 1.04 : 1.07));
  const letters = chars.flatMap((ch, i) => (ch === " " ? [] : [i]));
  const turn = ice ? [...letters].sort((a, b) => hash(a * 5 + 2.3) - hash(b * 5 + 2.3)) : letters;
  const step = line.stagger ?? 0.045;
  const outStep = ice ? 0 : Math.min(step, 0.02);
  const leaving = letters.length * outStep + 0.14;
  let x = -advances.reduce((a, b) => a + b, 0) / 2;
  chars.forEach((ch, i) => {
    const center = x + advances[i] / 2;
    x += advances[i];
    if (ch === " ") return;
    const order = turn.indexOf(i);
    const p = clamp01((sec - order * step) / 0.13);
    const show = p * p * (3 - 2 * p) * (1 - clamp01((leaving - left - order * outStep) / 0.14));
    if (show <= 0) return;
    const code = line.colors?.[i] ?? (ice ? "s" : "w");
    ctx.save();
    ctx.translate(center, (line.rise?.[i] ?? 0) * size);
    ctx.globalAlpha *= show;
    if (p < 0.9) ctx.filter = `blur(${((1 - p) * 0.09 * size).toFixed(1)}px)`;
    if (ice) {
      // Every letter is cut out by hand: its top and bottom edges step up and down
      const half = advances[i];
      const top = new Path2D();
      const n = 5;
      const bite = (k: number) => (hash(i * 13 + k) - 0.35) * 0.05 * size;
      ctx.shadowColor = code === "w" ? "rgba(120, 240, 255, 0.95)" : "rgba(0, 190, 255, 0.95)";
      for (let k = 0; k <= n; k++) {
        const px = -half + (2 * half * k) / n;
        top.lineTo(px, -size * 0.6 + size * 0.235 + bite(k));
        if (k < n) top.lineTo(px + (2 * half) / n, -size * 0.6 + size * 0.235 + bite(k) * 0.6);
      }
      for (let k = n; k >= 0; k--) top.lineTo(-half + (2 * half * k) / n, size * 0.6 - size * 0.2 - bite(k + 20));
      top.closePath();
      const face = ctx.createLinearGradient(0, -size * 0.38, 0, size * 0.42);
      face.addColorStop(0, code === "w" ? "#ffffff" : "#48e8fb");
      face.addColorStop(0.5, code === "w" ? "#d2f8fd" : "#1fcdf0");
      face.addColorStop(1, code === "w" ? "#5fcfe6" : "#109fd0");
      ctx.fillStyle = face;
      for (const blur of [0.34, 0.12]) {
        ctx.shadowBlur = size * blur;
        ctx.globalAlpha = show * 0.42;
        ctx.fillText(ch, 0, 0);
      }
      ctx.globalAlpha = show;
      ctx.shadowBlur = 0;
      ctx.clip(top);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
      return;
    }
    const big = size > 44 * s;
    const fill = COLORS[code] ?? COLORS.w;
    if (code !== "w" || !big) {
      ctx.shadowColor = GLOWS[code] ?? GLOWS.w;
      ctx.shadowBlur = size * (big ? 0.5 : 0.7);
      ctx.fillStyle = fill;
      ctx.globalAlpha = show * (big ? 0.9 : 0.6);
      ctx.fillText(ch, 0, 0);
      if (big) ctx.fillText(ch, 0, 0);
      ctx.globalAlpha = show;
    }
    ctx.shadowBlur = 0;
    if (big) {
      ctx.fillStyle = "rgba(14, 22, 26, 0.55)";
      for (let d = 3; d > 0; d--) ctx.fillText(ch, d * size * 0.012, d * size * 0.016);
      const face = ctx.createLinearGradient(0, -size * 0.38, size * 0.1, size * 0.36);
      face.addColorStop(0, code === "w" ? "#ffffff" : fill);
      face.addColorStop(0.55, code === "w" ? "#f2f5f5" : fill);
      face.addColorStop(1, code === "w" ? "#a9b3b5" : "#a80a04");
      ctx.fillStyle = face;
    } else ctx.fillStyle = code === "w" ? "#f1f1ef" : fill;
    ctx.fillText(ch, 0, 0);
    if (big && code !== "w") {
      // The coloured word carries the title, so it is heavier
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = size * 0.022;
      ctx.strokeText(ch, 0, 0);
    }
    ctx.restore();
  });
}

export function drawPopLetters(
  ctx: CanvasRenderingContext2D,
  clip: KineticCaptionClip,
  timeUs: number,
  width: number,
  height: number,
  family: string
): void {
  const s = height / 720;
  const ageUs = timeUs - clip.startUs;
  const leftUs = clip.startUs + clip.durationUs - timeUs;
  const lines = clip.pop?.length ? clip.pop : autoPopLines(clip);

  const age = clamp01(ageUs / clip.durationUs);
  lines.forEach((line, li) => {
    // Each line travels with the camera
    const push = 1 + ((line.grow ?? 1.07) - 1) * age;
    const travel = age ** 1.6;
    const lineUs = ageUs - line.at * 1e6;
    if (lineUs < 0) return;
    const chars = [...line.text];
    const base = line.size * s * push;
    const wobble = line.wobble ?? 0.6;
    const sizes = chars.map((ch, i) => {
      const own = line.sizes?.[i] ?? 1 + (hash(i * 3 + li * 17 + chars.length) - 0.5) * 0.24 * wobble;
      return base * (ch === " " ? 1 : own);
    });
    const own = line.font ?? clip.font;
    const font = (px: number) =>
      own ? `${line.look === "cinema" ? 500 : 800} ${px.toFixed(1)}px "${own.replace(/["\\]/g, "")}", ${family}`
      : line.look === "tube" ? `600 ${px.toFixed(1)}px 'Cormorant Garamond', Georgia, serif` : `800 ${px.toFixed(1)}px ${family}`;
    const cx = ((line.x + (line.drift?.[0] ?? 0) * travel) / 100) * width;
    const cy = ((line.y + (line.drift?.[1] ?? 0) * travel) / 100) * height;

    if (line.look === "wall3d") return drawWallText(ctx, line, font, lineUs / 1e6);
    if (line.look === "slam") {
      drawSlam(ctx, { line, font, palette: COLORS, x: cx, y: cy, size: line.size * s, age: lineUs / 1e6, left: leftUs / 1e6, width, height });
      return;
    }
    if (line.look === "metal3d" || line.look === "emblem3d") {
      drawTitle3D(ctx, {
        line, font, size: line.size * s, x: cx, y: cy,
        age: lineUs / 1e6, left: leftUs / 1e6, life: clip.durationUs / 1e6 - line.at,
      });
      return;
    }

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(((line.tilt ?? 0) * Math.PI) / 180);
    ctx.textBaseline = "middle";

    if (line.look === "cinema" || line.look === "ice") {
      drawStill(ctx, line, base, font(base), lineUs / 1e6, leftUs / 1e6, s);
      ctx.restore();
      return;
    }

    if (line.look === "wire") {
      ctx.globalAlpha = clamp01(leftUs / LETTER_OUT_US);
      drawWire(ctx, line, base, `600 ${base.toFixed(1)}px ${family}`, lineUs / 1e6, s);
      ctx.restore();
      return;
    }

    ctx.textAlign = "center";
    const advances = chars.map((ch, i) => {
      ctx.font = font(sizes[i]);
      return ctx.measureText(ch).width * (line.look === "sticker" || line.look === "chrome" ? 1.05 : 1.01);
    });
    const total = advances.reduce((a, b) => a + b, 0);
    const stagger = (line.stagger ?? 0.028) * 1e6;

    if (line.look === "block") {
      const open = easeOutBack(clamp01(lineUs / 140_000));
      ctx.globalAlpha = clamp01(leftUs / 90_000);
      ctx.fillStyle = lineUs < 85_000 ? "#ffffff" : "#020303";
      ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
      ctx.shadowBlur = 14 * s;
      const pad = base * 0.14;
      ctx.fillRect(-total / 2 - pad, -base * 0.56, (total + pad * 2) * open, base * 1.1);
      ctx.shadowBlur = 0;
    }

    let x = -total / 2;
    chars.forEach((ch, i) => {
      const center = x + advances[i] / 2;
      x += advances[i];
      if (ch === " ") return;
      const seed = i * 7.3 + li * 31.7 + clip.startUs / 1e5;
      const p = clamp01((lineUs - i * stagger) / LETTER_IN_US);
      if (p <= 0) return;
      const out = 1 - clamp01((leftUs - hash(seed + 4) * 70_000) / LETTER_OUT_US);
      if (out >= 1) return;
      const e = easeOutBack(p);
      const angle = hash(seed) * Math.PI * 2;
      const fly = (1 - e) * base * 0.9;

      ctx.save();
      if (line.arcRadius) {
        // Letters stand on a circle centred on (x, y)
        const r = line.arcRadius * s * push;
        const a = center / r;
        ctx.translate(Math.sin(a) * r, -Math.cos(a) * r);
        ctx.rotate(a);
      } else {
        // Bigger letters share the baseline of the rest
        ctx.translate(center, (base - sizes[i]) * 0.3 + (line.rise?.[i] ?? (hash(seed + 1) - 0.5) * 0.1 * wobble) * base);
        ctx.rotate(((line.tilts?.[i] ?? (hash(seed + 2) - 0.5) * 9 * wobble) * Math.PI) / 180);
      }
      ctx.translate(Math.cos(angle) * fly, Math.sin(angle) * fly * 0.8 + out * out * base * 0.5);
      ctx.rotate((1 - e) * (hash(seed + 3) - 0.5) * 1.6 + out * (hash(seed + 5) - 0.5));
      const scale = (0.35 + 0.65 * e) * (1 - out * 0.7);
      ctx.scale(scale, scale);
      if (p < 0.75) ctx.filter = `blur(${((1 - p) * 7 * s).toFixed(1)}px)`;
      ctx.globalAlpha = clamp01(p * 2.4) * (1 - out);
      ctx.font = font(sizes[i]);
      drawGlyph(ctx, ch, line.look, line.colors?.[i] ?? "w", sizes[i], s);
      ctx.restore();
    });

    if (line.underline) {
      const p = clamp01((lineUs - 60_000) / 220_000);
      ctx.globalAlpha = clamp01(leftUs / LETTER_OUT_US);
      ctx.strokeStyle = "#ffffff";
      ctx.shadowColor = "rgba(210, 255, 246, 0.95)";
      ctx.shadowBlur = 14 * s;
      ctx.lineWidth = Math.max(4 * s, base * 0.075);
      ctx.lineCap = "round";
      const from = -total / 2 + total * line.underline[0];
      const to = -total / 2 + total * line.underline[1];
      ctx.beginPath();
      ctx.moveTo(from, base * 0.52);
      ctx.lineTo(from + (to - from) * p, base * 0.52);
      ctx.stroke();
    }
    ctx.restore();
  });
}
