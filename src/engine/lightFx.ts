import { drawGlowDust, drawLightLine } from "./tealStudio";
import type { StickerOverlay } from "./types";

/**
 * "light-fx" stickers. The label picks the look, with optional numbers after colons:
 *   dust:seed:size:mix   glowing dust at three depths; size 0.5 = fine specks, mix 0 = no large ones; takes a colour
 *   line                 tapering light trail that draws itself across the frame
 *   swoosh:from:to:rx:ry crescent of light travelling round an ellipse (degrees, px at 720p)
 *   burst                star streaks flying out of the centre over a dark sky
 *   halftone             dot screen that dissolves after a cut
 *   eye-streak           thin horizontal lens streak
 *   prism-orb            soft white ball with a rainbow rim
 *   bars                 letterbox, its height follows the path's scale and curves with its bend
 *   warp:seed:size       star field flying outwards from x,y; the path's scale is the distance flown,
 *                        so the streaks get longer the faster it changes
 *   edge-line            glowing line opening along the top and bottom edge, then fading
 *   plate:w:h:deg:glow    white slab, the flash frame before a word lands (px at 720p; glow 0 = clean edges)
 *   glow:radius           soft light around x,y, for eyes, lamps and glints (px at 720p); takes a colour
 *   title-glow:off        black card with a soft teal light behind the title, dark after `off` seconds
 *   night                lifts blacks to deep navy; use on the behind-subject layer
 */

const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
const smooth = (t: number) => t * t * (3 - 2 * t);
const rand = (n: number) => {
  const x = Math.sin(n * 53.3 + 7.9) * 43758.5453;
  return x - Math.floor(x);
};

/** Position and scale along a sticker's motion path at `sec` after its start */
export function stickerPose(st: StickerOverlay, sec: number): { x: number; y: number; scale: number; bend?: number } {
  const path = st.path;
  if (!path?.length) return { x: st.xPercent, y: st.yPercent, scale: st.scale };
  if (sec <= path[0].at) return path[0];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (sec > b.at) continue;
    const t = (sec - a.at) / Math.max(1e-6, b.at - a.at);
    const mix = (from: number, to: number) => from + (to - from) * t;
    return { x: mix(a.x, b.x), y: mix(a.y, b.y), scale: mix(a.scale, b.scale), bend: mix(a.bend ?? 0, b.bend ?? 0) };
  }
  return path[path.length - 1];
}

function drawSwoosh(ctx: CanvasRenderingContext2D, progress: number, nums: number[], s: number): void {
  const [from = 90, to = -30, rx = 260, ry = 130] = nums;
  const head = from + (to - from) * (1 - (1 - progress) ** 2);
  const span = 78 * Math.sin(Math.PI * clamp01(0.12 + progress * 0.86));
  const dir = Math.sign(to - from) || 1;
  const thick = 15 * s;
  const point = (deg: number, off: number): [number, number] => {
    const a = (deg * Math.PI) / 180;
    return [Math.cos(a) * (rx * s + off), Math.sin(a) * (ry * s + off)];
  };
  // Filled crescent: outer edge there, inner edge back, both meeting at the tips
  ctx.beginPath();
  const steps = 28;
  for (let i = 0; i <= steps; i++) ctx.lineTo(...point(head - dir * span * (i / steps), 0));
  for (let i = steps; i >= 0; i--) {
    const u = i / steps;
    ctx.lineTo(...point(head - dir * span * u, -thick * Math.sin(Math.PI * u ** 0.75)));
  }
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "rgba(130, 255, 236, 0.95)";
  for (const blur of [26, 9]) {
    ctx.shadowBlur = blur * s;
    ctx.fill();
  }
}

/** Letterbox bars; `bend` curves their inner edges the way a clip's lens bend would */
function drawBars(ctx: CanvasRenderingContext2D, bar: number, bend: number, w: number, h: number): void {
  ctx.fillStyle = "#000000";
  if (Math.abs(bend) < 0.001) {
    ctx.fillRect(0, 0, w, bar);
    ctx.fillRect(0, h - bar, w, bar);
    return;
  }
  const edge = 0.5 - bar / h;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(-1, h * (0.5 + side * 0.51));
    for (let i = 0; i <= 48; i++) {
      const cx = ((i / 48 - 0.5) * w) / h;
      let y = edge;
      for (let k = 0; k < 4; k++) y = edge / (1 + bend * (cx * cx + y * y));
      ctx.lineTo((i / 48) * w, h * (0.5 + side * y));
    }
    ctx.lineTo(w + 1, h * (0.5 + side * 0.51));
    ctx.fill();
  }
}

/** Stars rushing past the camera. `from` and `to` are the distance flown when the shutter opens and closes */
function drawWarp(ctx: CanvasRenderingContext2D, seed: number, size: number, soft: number, color: string | undefined, from: number, to: number, x: number, y: number, w: number, h: number): void {
  const s = h / 720;
  const reach = Math.hypot(w, h) * 0.62;
  const span = Math.min(0.5, Math.abs(to - from));
  const base = ctx.globalAlpha;
  ctx.lineCap = "round";
  const HARD_EDGE = [[0, 1]];
  const SOFT_EDGE = [[2.4, 0.3], [1.2, 0.35], [0, 0.35]];
  for (let i = 0; i < 420; i++) {
    const near = (((rand(i * 3.1 + seed) + to) % 1) + 1) % 1;
    const r = reach * near ** 1.7;
    if (r < 16 * s) continue;
    const tail = reach * Math.max(0, near - span) ** 1.7;
    const angle = rand(i * 7.7 + seed + 0.5) * Math.PI * 2;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const width = (0.7 + 3.4 * near ** 1.6 * (0.35 + rand(i + seed * 2.3))) * s * size;
    // Light spread along a streak makes it dimmer than the point it comes from
    const light = clamp01((near - 0.05) * 6) * clamp01((1 - near) * 9) * Math.min(1, 0.42 + (3 * width) / Math.max(1, r - tail));
    const strength = base * light * (0.45 + 0.55 * rand(i * 1.9 + seed));
    ctx.strokeStyle = color ?? (i % 3 ? "#cfe9ea" : "#8fd3dc");
    ctx.beginPath();
    ctx.moveTo(x + cos * Math.min(tail, r - width * 0.4), y + sin * Math.min(tail, r - width * 0.4));
    ctx.lineTo(x + cos * r, y + sin * r);
    // A near star is out of focus: wider, dimmer and without an edge
    const blur = soft * near;
    for (const [wide, share] of blur > 0.05 ? SOFT_EDGE : HARD_EDGE) {
      ctx.lineWidth = width * (1 + wide * blur);
      ctx.globalAlpha = (strength * share) / (1 + 0.8 * blur);
      ctx.stroke();
    }
  }
}

let burstLayer: HTMLCanvasElement | null = null;
function drawBurst(ctx: CanvasRenderingContext2D, progress: number, w: number, h: number): void {
  const s = h / 720;
  const cover = smooth(clamp01((progress - 0.06) / 0.16)) * (1 - smooth(clamp01((progress - 0.6) / 0.2)));
  if (cover > 0.003) {
    ctx.save();
    ctx.globalAlpha *= cover;
    const sky = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w * 0.62);
    sky.addColorStop(0, "#04040e");
    sky.addColorStop(0.34, "#03071a");
    sky.addColorStop(1, "#0b1c4a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
  const fade = smooth(clamp01(progress / 0.12)) * (1 - smooth(clamp01((progress - 0.72) / 0.28)));
  if (fade <= 0.003) return;
  burstLayer ??= document.createElement("canvas");
  burstLayer.width = w;
  burstLayer.height = h;
  const c = burstLayer.getContext("2d");
  if (!c) return;
  c.translate(w / 2, h / 2);
  c.globalCompositeOperation = "lighter";
  const reach = Math.hypot(w, h) * 0.55;
  for (let i = 0; i < 120; i++) {
    // Streaks speed up as they pass the camera
    const life = (rand(i + 0.3) + progress * (0.8 + rand(i + 0.6) * 0.5)) % 1;
    const r = reach * (0.1 + 1.25 * life ** 1.5);
    const near = clamp01(r / reach);
    if (near < 0.16) continue;
    const white = i % 4 === 0;
    const len = (white ? 0.34 : 0.24 + 0.1 * rand(i + 0.8)) * r;
    const width = (white ? 46 : 13) * s * near ** 1.3 * (0.6 + 0.6 * rand(i + 0.9));
    c.save();
    c.rotate(rand(i) * Math.PI * 2);
    c.globalAlpha = clamp01((near - 0.12) * 7);
    const g = c.createLinearGradient(r - len, 0, r, 0);
    g.addColorStop(0, white ? "rgba(150,220,235,0)" : "rgba(0,214,184,0)");
    g.addColorStop(0.75, white ? "rgba(255,255,255,0.95)" : "rgba(20,236,200,0.9)");
    g.addColorStop(1, white ? "#ffffff" : "#5dffe4");
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(r - len, 0);
    c.quadraticCurveTo(r - len * 0.25, -width * 0.45, r, -width * 0.24);
    c.quadraticCurveTo(r + width * 0.4, 0, r, width * 0.24);
    c.quadraticCurveTo(r - len * 0.25, width * 0.45, r - len, 0);
    c.fill();
    c.restore();
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const alpha = ctx.globalAlpha * fade;
  // Bloom: wide haze, tight halo, then the streaks themselves
  for (const [blur, gain] of [[26, 0.85], [8, 0.9], [1.2, 1]]) {
    ctx.filter = `blur(${(blur * s).toFixed(1)}px)`;
    ctx.globalAlpha = alpha * gain;
    ctx.drawImage(burstLayer, 0, 0);
  }
  ctx.restore();
}

let dotTile: { size: number; canvas: HTMLCanvasElement } | null = null;
function drawHalftone(ctx: CanvasRenderingContext2D, progress: number, w: number, h: number): void {
  const size = Math.max(3, Math.round((h / 720) * 4));
  if (dotTile?.size !== size) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size * 2;
    const c = canvas.getContext("2d")!;
    c.fillStyle = "#ffffff";
    for (const [x, y] of [[0.5, 0.5], [1.5, 1.5]]) {
      c.beginPath();
      c.arc(x * size, y * size, size * 0.42, 0, Math.PI * 2);
      c.fill();
    }
    dotTile = { size, canvas };
  }
  const pattern = ctx.createPattern(dotTile.canvas, "repeat");
  if (!pattern) return;
  ctx.globalAlpha *= 0.34 * (1 - progress) ** 1.2;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
}

function drawPrismOrb(ctx: CanvasRenderingContext2D, sec: number, r: number): void {
  const spin = -0.9 + sec * 1.1;
  ctx.filter = `blur(${(r * 0.055).toFixed(1)}px)`;
  const rim = ctx.createConicGradient(spin, 0, 0);
  ["#ffd9a8", "#b8ff9e", "#66f3e2", "#74c6ff", "#a98bff", "#ff8df0", "#ffb3c4", "#ffd9a8"].forEach((c, i) =>
    rim.addColorStop(i / 7, c)
  );
  ctx.shadowColor = "rgba(190, 210, 255, 0.55)";
  ctx.shadowBlur = r * 0.3;
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  const milk = ctx.createRadialGradient(-r * 0.06, r * 0.06, 0, 0, 0, r);
  milk.addColorStop(0, "rgba(250, 249, 255, 0.98)");
  milk.addColorStop(0.55, "rgba(240, 240, 252, 0.88)");
  milk.addColorStop(0.86, "rgba(236, 240, 255, 0.28)");
  milk.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = milk;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Draws into a context already carrying the sticker's opacity */
let starWear: { size: number; canvas: HTMLCanvasElement } | null = null;

/** A hollow star of five blades, painted on whatever surface is under it: the surface's own grain and shadows stay */
function drawWallStar(ctx: CanvasRenderingContext2D, st: StickerOverlay, radius: number, deg: number): void {
  const size = Math.max(16, Math.ceil(radius * 2.7));
  if (starWear?.size !== size) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const c = canvas.getContext("2d");
    if (!c) return;
    const at = (r: number, a: number): [number, number] => [Math.cos(a) * r * radius, Math.sin(a) * r * radius];
    c.translate(size / 2, size / 2);
    c.fillStyle = "#ffffff";
    for (let k = 0; k < 5; k++) {
      const a = -Math.PI / 2 + (k * Math.PI * 2) / 5;
      const long = [1.12, 1.3, 0.92, 1.04, 1.18][k];
      const turn = Math.PI / 5;
      // From one needle tip round the inner corner and up the side of the next arm, where a slanted gap ends it
      c.beginPath();
      c.moveTo(...at(long, a));
      c.lineTo(...at(0.45, a + turn));
      c.lineTo(...at(0.66, a + turn * 1.62));
      c.lineTo(...at(0.4, a + turn * 1.66));
      c.lineTo(...at(0.25, a + turn));
      c.lineTo(...at(0.5, a + 0.02));
      c.closePath();
      c.fill();
    }
    // Worn paint: soft patches and small chips taken out
    c.globalCompositeOperation = "destination-out";
    let n = 7;
    const rnd = () => (n = (n * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 900; i++) {
      const big = i < 260;
      const r = (big ? 0.03 + 0.09 * rnd() : 0.004 + 0.012 * rnd()) * radius;
      const [x, y] = [(rnd() - 0.5) * size, (rnd() - 0.5) * size];
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(0, 0, 0, ${big ? 0.42 : 0.6})`);
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      c.fillStyle = g;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    }
    starWear = { size, canvas };
  }
  const tint = document.createElement("canvas");
  tint.width = tint.height = size;
  const t = tint.getContext("2d");
  if (!t) return;
  const paint = (color: string) => {
    t.globalCompositeOperation = "copy";
    t.drawImage(starWear!.canvas, 0, 0);
    t.globalCompositeOperation = "source-in";
    t.fillStyle = color;
    t.fillRect(0, 0, size, size);
    ctx.drawImage(tint, -size / 2, -size / 2);
  };
  ctx.rotate((deg * Math.PI) / 180);
  const strength = ctx.globalAlpha;
  ctx.globalCompositeOperation = "color";
  ctx.globalAlpha = strength * 0.6;
  paint(st.colorHex ?? "#2f86ad");
  // Dodge multiplies the light already there, so shaded parts of the wall stay shaded
  ctx.globalCompositeOperation = "color-dodge";
  ctx.globalAlpha = strength * 0.42;
  paint(st.colorHex ?? "#2f86ad");
}

export function drawLightFx(ctx: CanvasRenderingContext2D, st: StickerOverlay, sec: number, w: number, h: number): void {
  const [look, ...rest] = (st.labelText || "dust").split(":");
  const nums = rest.map(Number).filter(Number.isFinite);
  const s = h / 720;
  const progress = clamp01((sec * 1_000_000) / Math.max(1, st.durationUs));
  const pose = stickerPose(st, sec);
  const x = (pose.x / 100) * w;
  const y = (pose.y / 100) * h;
  switch (look) {
    case "line":
      return drawLightLine(ctx, progress, w, h);
    case "wall-star":
      ctx.translate(x, y);
      return drawWallStar(ctx, st, 100 * s * pose.scale, nums[0] ?? 0);
    case "swoosh":
      ctx.translate(x, y);
      ctx.scale(pose.scale, pose.scale);
      return drawSwoosh(ctx, progress, nums, s);
    case "plate": {
      const [pw = 260, ph = 150, deg = 0, glow = 34] = nums;
      ctx.translate(x, y);
      ctx.rotate((deg * Math.PI) / 180);
      ctx.fillStyle = "#ffffff";
      ctx.shadowColor = "rgba(150, 255, 240, 0.8)";
      ctx.shadowBlur = glow * s;
      ctx.beginPath();
      ctx.roundRect((-pw / 2) * s, (-ph / 2) * s, pw * s, ph * s, glow ? 7 * s : 0);
      ctx.fill();
      return;
    }
    case "glow": {
      const radius = (nums[0] ?? 46) * s * pose.scale * 6;
      const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, radius));
      const color = st.colorHex ?? "#ffffff";
      for (let i = 0; i <= 24; i++) {
        const k = i / 24;
        const strength = Math.min(0.875, Math.exp(-6 * k)) * (1 - k ** 4);
        g.addColorStop(k, color + Math.round(255 * strength).toString(16).padStart(2, "0"));
      }
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = g;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      return;
    }
    case "title-glow": {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, w, h);
      const on = smooth(clamp01(sec / 0.1)) * (0.92 + 0.08 * Math.sin(sec * 17)) * (sec < (nums[0] ?? Infinity) ? 1 : 0);
      ctx.translate(x, y);
      ctx.scale(1.35, 1);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 270 * s);
      g.addColorStop(0, "rgba(120, 226, 212, 0.8)");
      g.addColorStop(0.3, "rgba(66, 160, 150, 0.5)");
      g.addColorStop(0.65, "rgba(24, 70, 70, 0.2)");
      g.addColorStop(1, "rgba(4, 14, 16, 0)");
      ctx.globalAlpha *= on;
      ctx.fillStyle = g;
      ctx.fillRect(-w, -h, w * 2, h * 2);
      return;
    }
    case "burst":
      return drawBurst(ctx, progress, w, h);
    case "halftone":
      return drawHalftone(ctx, progress, w, h);
    case "prism-orb":
      ctx.translate(x, y);
      return drawPrismOrb(ctx, sec, 100 * s * pose.scale);
    case "night": {
      ctx.globalCompositeOperation = "lighten";
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#02030f");
      g.addColorStop(0.55, "#040824");
      g.addColorStop(1, "#0a1346");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      return;
    }
    case "bars":
      return drawBars(ctx, h * 0.026 * pose.scale, pose.bend ?? 0, w, h);
    case "warp": {
      // The first frame has nothing behind it, so its streaks take the speed it leaves with
      const step = 1 / 45;
      const before = sec < step ? 2 * pose.scale - stickerPose(st, sec + step).scale : stickerPose(st, sec - step).scale;
      return drawWarp(ctx, nums[0] ?? 0, nums[1] ?? 1, nums[2] ?? 0, st.colorHex, before, pose.scale, x, y, w, h);
    }
    case "edge-line": {
      const open = smooth(clamp01(progress / 0.42));
      ctx.globalAlpha *= clamp01(progress * 8) * (1 - smooth(clamp01((progress - 0.55) / 0.45)));
      ctx.globalCompositeOperation = "lighter";
      const color = st.colorHex ?? "#ff1a10";
      for (const edge of [0, h]) {
        for (const [reach, thick, alpha] of [[0.66, 40, 0.62], [0.6, 14, 0.75], [0.56, 3.2, 1]]) {
          ctx.save();
          ctx.translate(x, edge);
          ctx.scale(Math.max(0.001, w * reach * open), thick * s * pose.scale);
          const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
          g.addColorStop(0, color);
          g.addColorStop(0.72, `${color}b0`);
          g.addColorStop(1, `${color}00`);
          ctx.globalAlpha *= alpha;
          ctx.fillStyle = g;
          ctx.fillRect(-1, -1, 2, 2);
          ctx.restore();
        }
      }
      return;
    }
    case "eye-streak": {
      const on = smooth(clamp01(progress / 0.18)) * (1 - smooth(clamp01((progress - 0.82) / 0.18)));
      ctx.globalCompositeOperation = "screen";
      const g = ctx.createLinearGradient(x - w * 0.62, 0, x + w * 0.62, 0);
      g.addColorStop(0, "rgba(20, 220, 206, 0)");
      g.addColorStop(0.5, "rgba(120, 255, 244, 0.95)");
      g.addColorStop(1, "rgba(20, 220, 206, 0)");
      ctx.fillStyle = g;
      for (const [thick, alpha] of [[16, 0.22], [2.4, 0.95]]) {
        ctx.save();
        ctx.globalAlpha *= alpha * on;
        ctx.filter = `blur(${(thick * 0.4 * s).toFixed(1)}px)`;
        ctx.fillRect(x - w * 0.62, y - (thick / 2) * s, w * 1.24, thick * s);
        ctx.restore();
      }
      return;
    }
    default:
      return drawGlowDust(ctx, sec, w, h, pose.scale, nums[0] ?? 0, nums[1], st.colorHex, nums[2]);
  }
}
