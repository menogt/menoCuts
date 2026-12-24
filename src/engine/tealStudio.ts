import type { EvaluatedTransform } from "./overlays";
import type { CornerPin } from "./types";

/** Backlit teal set, light rim and glowing dust for cut-out subjects. */

const wrap = (v: number, span: number) => ((v % span) + span) % span;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const rand = (n: number) => {
  const x = Math.sin(n * 91.7 + 3.1) * 43758.5453;
  return x - Math.floor(x);
};

export function drawTealBloom(ctx: CanvasRenderingContext2D, dim: boolean, sec: number, w: number, h: number): void {
  ctx.fillStyle = dim ? "#04100f" : "#0c3236";
  ctx.fillRect(0, 0, w, h);
  const breathe = 1 + 0.04 * Math.sin(sec * 2.1);
  const cx = w * (dim ? 0.66 : 0.54);
  const cy = h * (dim ? 0.3 : 0.5);
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * (dim ? 0.55 : 0.6) * breathe);
  if (dim) {
    g.addColorStop(0, "rgba(26, 118, 104, 0.85)");
    g.addColorStop(0.45, "rgba(12, 66, 60, 0.7)");
    g.addColorStop(1, "rgba(4, 16, 15, 0)");
  } else {
    g.addColorStop(0, "#52d8c8");
    g.addColorStop(0.3, "#3cbcae");
    g.addColorStop(0.62, "#1f7675");
    g.addColorStop(1, "rgba(12, 50, 54, 0)");
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

export function drawTealStage(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const horizon = h * 0.585;
  ctx.fillStyle = "#020606";
  ctx.fillRect(0, 0, w, h);
  const back = ctx.createRadialGradient(w * 0.3, horizon, 0, w * 0.3, horizon, w * 0.42);
  back.addColorStop(0, "rgba(40, 150, 140, 0.5)");
  back.addColorStop(1, "rgba(2, 8, 8, 0)");
  ctx.fillStyle = back;
  ctx.fillRect(0, 0, w, horizon);
  const floor = ctx.createLinearGradient(0, horizon, 0, h);
  floor.addColorStop(0, "#1c6f6c");
  floor.addColorStop(0.3, "#2d9f95");
  floor.addColorStop(1, "#3dbcae");
  ctx.fillStyle = floor;
  ctx.fillRect(0, horizon, w, h - horizon);
  ctx.save();
  ctx.translate(w * 0.5, h * 0.87);
  ctx.scale(1, 0.16);
  const shade = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.27);
  shade.addColorStop(0, "rgba(8, 40, 40, 0.6)");
  shade.addColorStop(1, "rgba(8, 40, 40, 0)");
  ctx.fillStyle = shade;
  ctx.fillRect(-w, -w, w * 2, w * 2);
  ctx.restore();
}

let padded: HTMLCanvasElement | null = null;

/**
 * Wrap light around a cutout: a bright line just inside the edge, painted onto the subject,
 * and a wide bloom behind it. `cutout` is the subject on transparency; both canvases are w x h.
 */
export function drawRimLitSubject(
  target: CanvasRenderingContext2D,
  cutout: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  color: string,
  strength: number,
  tr: EvaluatedTransform,
  w: number,
  h: number
): void {
  // A distant subject carries a proportionally thinner, weaker rim
  const near = Math.min(1, Math.max(0.02, tr.scale));
  const s = (h / 720) * near;
  strength *= near ** 5;
  if (scratch.width !== w || scratch.height !== h) {
    scratch.width = w;
    scratch.height = h;
  }
  const sctx = scratch.getContext("2d", { willReadFrequently: true });
  const cctx = cutout.getContext("2d");
  if (!sctx || !cctx) return;
  const silhouette = (fill: string) => {
    sctx.save();
    sctx.globalCompositeOperation = "copy";
    sctx.drawImage(cutout, 0, 0);
    sctx.globalCompositeOperation = "source-in";
    sctx.fillStyle = fill;
    sctx.fillRect(0, 0, w, h);
    sctx.restore();
  };

  silhouette(color);
  target.save();
  target.globalCompositeOperation = "screen";
  for (const [radius, alpha] of [[52, 0.6], [20, 0.85], [7, 1], [3, 1]]) {
    target.filter = `blur(${(radius * s).toFixed(1)}px)`;
    target.globalAlpha = Math.min(1, tr.opacity * strength * alpha);
    target.drawImage(scratch, 0, 0);
  }
  target.restore();

  // Repeat the border pixels outwards, so a subject cropped by the frame gets no rim along it
  const pad = Math.ceil(40 * s);
  padded ??= document.createElement("canvas");
  padded.width = w + pad * 2;
  padded.height = h + pad * 2;
  const pctx = padded.getContext("2d");
  if (!pctx) return;
  pctx.drawImage(cutout, 0, 0, 1, h, 0, pad, pad, h);
  pctx.drawImage(cutout, w - 1, 0, 1, h, w + pad, pad, pad, h);
  pctx.drawImage(cutout, 0, 0, w, 1, pad, 0, w, pad);
  pctx.drawImage(cutout, 0, h - 1, w, 1, pad, h + pad, w, pad);
  pctx.drawImage(cutout, pad, pad);

  // Colour everywhere except well inside the subject, then keep only what lands on it
  for (const [radius, alpha, fill] of [[17, 0.55, color], [6, 0.95, "#c8fff8"], [2.2, 1, "#f4fffd"]] as const) {
    sctx.save();
    sctx.globalCompositeOperation = "copy";
    sctx.fillStyle = fill;
    sctx.fillRect(0, 0, w, h);
    sctx.globalCompositeOperation = "destination-out";
    sctx.filter = `blur(${(radius * s).toFixed(1)}px)`;
    sctx.drawImage(padded, -pad, -pad);
    sctx.restore();
    cctx.save();
    cctx.globalCompositeOperation = "source-atop";
    cctx.globalAlpha = Math.min(1, strength * alpha);
    cctx.drawImage(scratch, 0, 0);
    cctx.restore();
  }

  target.save();
  target.globalAlpha = tr.opacity;
  target.drawImage(cutout, 0, 0);
  target.restore();
}

/** Deep navy night with drifting stars */
export function drawNightSky(ctx: CanvasRenderingContext2D, sec: number, w: number, h: number): void {
  const s = h / 720;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#02030c");
  g.addColorStop(1, "#050a24");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 90; i++) {
    const depth = rand(i + 0.7);
    const x = wrap(rand(i) * w - sec * (10 + depth * 46) * s, w);
    const y = wrap(rand(i + 0.4) * h - sec * (4 + depth * 14) * s, h);
    const r = (1.1 + depth * depth * 3.4) * s;
    const hue = i % 5 === 0 ? "118, 226, 255" : i % 7 === 0 ? "255, 214, 226" : "226, 236, 255";
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
    glow.addColorStop(0, `rgba(${hue}, 1)`);
    glow.addColorStop(0.3, `rgba(${hue}, 0.75)`);
    glow.addColorStop(1, `rgba(${hue}, 0)`);
    ctx.globalAlpha = (0.35 + 0.65 * depth) * (0.65 + 0.35 * Math.sin(sec * 3 + i * 2.1));
    ctx.fillStyle = glow;
    ctx.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
  }
  ctx.globalAlpha = 1;
}

/** Warp a picture onto a quad by drawing thin rows, then frame it in light */
export function drawPinnedCard(
  ctx: CanvasRenderingContext2D,
  pin: CornerPin,
  sec: number,
  draw: { source: CanvasImageSource; width: number; height: number; top: number; bottom: number },
  opacity: number,
  w: number,
  h: number
): void {
  const keys = pin.keys;
  let i = keys.findIndex((k) => sec <= k.at);
  if (i < 0) i = keys.length - 1;
  const b = keys[i];
  const a = keys[Math.max(0, i - 1)];
  const t = b.at > a.at ? clamp01((sec - a.at) / (b.at - a.at)) : 1;
  const q = a.quad.map((v, n) => (v + (b.quad[n] - v) * t) * (n % 2 ? h : w));
  const s = h / 720;
  const at = (v: number): [number, number, number, number] => [
    q[0] + (q[6] - q[0]) * v,
    q[1] + (q[7] - q[1]) * v,
    q[2] + (q[4] - q[2]) * v,
    q[3] + (q[5] - q[3]) * v,
  ];
  const srcTop = draw.top * draw.height;
  const srcH = (draw.bottom - draw.top) * draw.height;
  const rows = Math.max(40, Math.round((q[7] - q[1]) / 2));
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.imageSmoothingQuality = "high";
  for (let r = 0; r < rows; r++) {
    const [x0, y0, x1, y1] = at(r / rows);
    const [, y2] = at((r + 1) / rows);
    ctx.save();
    ctx.transform((x1 - x0) / draw.width, (y1 - y0) / draw.width, 0, 1, x0, y0);
    ctx.drawImage(draw.source, 0, srcTop + (srcH * r) / rows, draw.width, srcH / rows, 0, 0, draw.width, y2 - y0 + 0.8);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.moveTo(q[0], q[1]);
  for (const n of [2, 4, 6]) ctx.lineTo(q[n], q[n + 1]);
  ctx.closePath();
  ctx.lineJoin = "miter";
  ctx.shadowColor = "rgba(64, 240, 232, 0.95)";
  for (const [width, blur, color] of [[pin.border + 3, 26, "#55f0ea"], [pin.border, 9, "#ffffff"]] as const) {
    ctx.shadowBlur = blur * s;
    ctx.strokeStyle = color;
    ctx.lineWidth = width * s;
    ctx.stroke();
  }
  ctx.restore();
}

/** Glowing dust at three depths. `seed` keeps scenes from sharing the same dot layout. */
export function drawGlowDust(ctx: CanvasRenderingContext2D, sec: number, w: number, h: number, density: number, seed: number, size = 1, color?: string, spread = 1): void {
  const s = h / 720;
  const tint = color && [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(", ");
  ctx.save();
  const count = Math.round(46 * density);
  for (let i = 0; i < count; i++) {
    const k = i + seed * 100;
    const depth = i % 9 === 0 ? 3 : i % 3 === 0 ? 2 : 1;
    const fine = 2 + rand(k) * 1.8;
    const near = depth === 3 ? 13 + rand(k) * 9 : depth === 2 ? 5 + rand(k) * 3 : fine;
    const r = (fine + (near - fine) * spread) * s * size;
    const x = wrap(rand(k + 0.1) * w + Math.sin(sec * 0.8 + k) * 14 * s - sec * depth * 26 * s, w + 60 * s) - 30 * s;
    const y = wrap(rand(k + 0.2) * h + Math.cos(sec * 0.7 + k) * 10 * s - sec * depth * 14 * s, h + 60 * s) - 30 * s;
    const teal = i % 4 === 1;
    ctx.globalAlpha = (depth === 3 ? 0.85 : 1) * (0.7 + 0.3 * Math.sin(sec * 4 + k * 2.3));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
    const hue = tint || (teal ? "26, 236, 186" : "255, 255, 255");
    g.addColorStop(0, `rgba(${hue}, 1)`);
    g.addColorStop(0.3, `rgba(${hue}, ${depth === 3 ? 0.94 : 1})`);
    g.addColorStop(0.4, `rgba(${hue}, 0.42)`);
    g.addColorStop(0.62, `rgba(${hue}, 0.13)`);
    g.addColorStop(1, `rgba(${hue}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** One tapering light trail that draws itself across the frame */
export function drawLightLine(ctx: CanvasRenderingContext2D, progress: number, w: number, h: number): void {
  const s = h / 720;
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [
      w * (u * u * 0.08 + 2 * u * t * 0.52 + t * t * 0.99),
      h * (u * u * 1.12 + 2 * u * t * 0.72 + t * t * 0.46),
    ];
  };
  const head = Math.min(1, progress * 1.5);
  const tail = Math.max(0, progress * 1.5 - 0.95);
  ctx.save();
  ctx.lineCap = "round";
  ctx.globalCompositeOperation = "screen";
  const steps = 26;
  for (const [width, blur, alpha] of [[8, 26, 0.45], [3.4, 10, 1]]) {
    ctx.shadowColor = "#5cffe6";
    ctx.shadowBlur = blur * s;
    for (let i = 0; i < steps; i++) {
      const a = tail + ((head - tail) * i) / steps;
      const b = tail + ((head - tail) * (i + 1.1)) / steps;
      const taper = Math.sin(Math.PI * ((i + 0.5) / steps)) ** 0.7;
      ctx.globalAlpha = alpha * taper;
      ctx.strokeStyle = "#e9fffb";
      ctx.lineWidth = width * s * (0.3 + 0.7 * taper);
      ctx.beginPath();
      ctx.moveTo(...at(a));
      ctx.lineTo(...at(b));
      ctx.stroke();
    }
  }
  ctx.restore();
}
