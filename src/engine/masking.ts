import type { EvaluatedTransform } from "./overlays";
import { drawNightSky, drawRimLitSubject, drawTealBloom, drawTealStage } from "./tealStudio";
import {
  type ClipMaskBgMode,
  type ClipMaskSpec,
  type MaskPathKeyframe,
  type MaskPathPoint,
  type VideoSegment,
} from "./types";

/**
 * Clean-room Subject Masking, AI Rotoscope Matte Compositing, and Continuous Studio Backdrops.
 * Powers rztrc-style uninterrupted emerald studio spaces, dual-zone floor stages,
 * starfield sky replacements, silhouette rim-aura glow, and foreground-occluded stickers.
 */

/** Where the cropped picture lies on the canvas: x, y, width, height */
export function pictureRect(seg: VideoSegment, sw: number, sh: number, w: number, h: number): [number, number, number, number] {
  const crop = seg.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const cw = Math.max(2, sw * (1 - crop.left - crop.right));
  const ch = Math.max(2, sh * (1 - crop.top - crop.bottom));
  const fit = seg.fitMode === "cover" ? Math.max(w / cw, h / ch) : Math.min(w / cw, h / ch);
  return [(w - cw * fit) * 0.5, (h - ch * fit) * 0.5, cw * fit, ch * fit];
}

/** The picture and its eight mirrored neighbours */
export function drawMirrored(ctx: CanvasRenderingContext2D, seg: VideoSegment, sw: number, sh: number, w: number, h: number, draw: () => void): void {
  const [, , dw, dh] = pictureRect(seg, sw, sh, w, h);
  for (const ix of [-1, 0, 1]) {
    for (const iy of [-1, 0, 1]) {
      ctx.save();
      ctx.translate(w * 0.5 + dw * ix, h * 0.5 + dh * iy);
      ctx.scale(ix ? -1 : 1, iy ? -1 : 1);
      ctx.translate(-w * 0.5, -h * 0.5);
      draw();
      ctx.restore();
    }
  }
}

/** Fills what a cropped picture leaves free of the canvas with its mirror image, so edges mirrored later start at the picture and not at black bars */
export function fillWithMirror(ctx: CanvasRenderingContext2D, seg: VideoSegment, sw: number, sh: number, w: number, h: number): void {
  const [x, y, dw, dh] = pictureRect(seg, sw, sh, w, h);
  const flip = (upright: boolean, edge: number, side: 1 | -1, gap: number, size: number) => {
    const from = side > 0 ? edge : edge - Math.min(gap, size);
    const long = Math.min(gap, size);
    ctx.save();
    if (upright) {
      ctx.translate(0, 2 * edge);
      ctx.scale(1, -1);
      ctx.drawImage(ctx.canvas, 0, from, w, long, 0, from, w, long);
    } else {
      ctx.translate(2 * edge, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(ctx.canvas, from, 0, long, h, from, 0, long, h);
    }
    ctx.restore();
  };
  // A row that is only half covered counts as outside
  if (y > 0.5) {
    const [top, bottom] = [Math.ceil(y - 0.01), Math.floor(y + dh + 0.01)];
    flip(true, top, 1, top, bottom - top);
    flip(true, bottom, -1, h - bottom, bottom - top);
  }
  if (x > 0.5) {
    const [left, right] = [Math.ceil(x - 0.01), Math.floor(x + dw + 0.01)];
    flip(false, left, 1, left, right - left);
    flip(false, right, -1, w - right, right - left);
  }
}

export function drawCroppedToContext(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource,
  sw: number,
  sh: number,
  w: number,
  h: number,
  seg: VideoSegment
): void {
  const crop = seg.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const sx = sw * crop.left;
  const sy = sh * crop.top;
  const cw = Math.max(2, sw * (1 - crop.left - crop.right));
  const ch = Math.max(2, sh * (1 - crop.top - crop.bottom));
  // Shrinking 1080p footage without this leaves dotted lines
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, sx, sy, cw, ch, ...pictureRect(seg, sw, sh, w, h));
}

/**
 * Draw continuous synthetic backdrops keyed strictly to global timeline seconds so
 * background gradients and floating sparkle particles NEVER hard-cut between consecutive masked clips.
 */
export function drawMaskBackdrop(
  ctx: CanvasRenderingContext2D,
  bgMode: ClipMaskBgMode,
  globalTimeSec: number,
  w: number,
  h: number
): void {
  const s = h / 720;

  if (bgMode === "teal-bloom" || bgMode === "teal-bloom-dark") {
    drawTealBloom(ctx, bgMode === "teal-bloom-dark", globalTimeSec, w, h);
    return;
  }
  if (bgMode === "transparent") return;
  if (bgMode === "night-sky") {
    drawNightSky(ctx, globalTimeSec, w, h);
    return;
  }
  if (bgMode === "teal-stage") {
    drawTealStage(ctx, w, h);
    return;
  }

  if (bgMode === "emerald-studio") {
    // Deep dark-teal studio canvas (#031819 edges -> #1fa89a backlit mint-cyan radial glow)
    ctx.fillStyle = "#031517";
    ctx.fillRect(0, 0, w, h);

    const g1 = ctx.createRadialGradient(w * 0.44, h * 0.5, w * 0.04, w * 0.48, h * 0.52, w * 0.68);
    g1.addColorStop(0, "rgba(42, 188, 174, 0.72)");
    g1.addColorStop(0.38, "rgba(17, 102, 100, 0.48)");
    g1.addColorStop(0.75, "rgba(5, 34, 38, 0.25)");
    g1.addColorStop(1, "rgba(3, 18, 20, 0)");
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, w, h);

    // Subtle secondary ambient glow in right negative space (keeps right side lush emerald, never crushed black)
    const g2 = ctx.createRadialGradient(w * 0.78, h * 0.46, 10, w * 0.78, h * 0.46, w * 0.42);
    g2.addColorStop(0, "rgba(32, 148, 138, 0.26)");
    g2.addColorStop(1, "rgba(3, 20, 22, 0)");
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, w, h);

    // Continuous slow-drifting mint/white sparkle dust particles (shared across all Act 1 cuts!)
    ctx.save();
    for (let i = 0; i < 28; i++) {
      const seed = i * 53.71;
      const px =
        (((Math.sin(seed) * 0.5 + 0.5) * w + Math.sin(globalTimeSec * 0.45 + seed) * 28 * s) % w + w) % w;
      const py =
        h -
        ((((Math.cos(seed * 1.37) * 0.5 + 0.5) * h + globalTimeSec * (14 + (i % 4) * 9) * s) % (h + 40)) - 20);
      const rad = (1.8 + (i % 4) * 1.3) * s;
      const alpha = 0.28 + 0.36 * (0.5 + 0.5 * Math.sin(globalTimeSec * 2.8 + seed));
      ctx.fillStyle = i % 3 === 0 ? `rgba(148, 255, 240, ${alpha})` : `rgba(255, 255, 255, ${alpha * 0.85})`;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (bgMode === "feet-stage") {
    // rztrc Act 1 walking feet set: pure charcoal-black upper void above bright glowing cyan-mint lit floor plane
    const horizonY = h * 0.55;
    ctx.fillStyle = "#040d0f";
    ctx.fillRect(0, 0, w, h);

    // Top-down vertical volumetric white-cyan light shaft behind the robes
    const shaft = ctx.createLinearGradient(w * 0.5, 0, w * 0.5, horizonY + h * 0.25);
    shaft.addColorStop(0, "rgba(60, 220, 206, 0.24)");
    shaft.addColorStop(0.65, "rgba(92, 245, 232, 0.42)");
    shaft.addColorStop(1, "rgba(40, 180, 172, 0)");
    ctx.fillStyle = shaft;
    ctx.fillRect(w * 0.24, 0, w * 0.52, horizonY + h * 0.25);

    // Bright cyan-mint lit floor plane
    const floorG = ctx.createLinearGradient(0, horizonY - h * 0.04, 0, h);
    floorG.addColorStop(0, "rgba(22, 132, 126, 0.0)");
    floorG.addColorStop(0.14, "rgba(56, 204, 192, 0.88)");
    floorG.addColorStop(0.55, "rgba(38, 168, 158, 0.94)");
    floorG.addColorStop(1, "rgba(12, 74, 72, 0.98)");
    ctx.fillStyle = floorG;
    ctx.fillRect(0, horizonY - h * 0.04, w, h - horizonY + h * 0.04);

    // Floor glow pool + sparkles
    const pool = ctx.createRadialGradient(w * 0.5, h * 0.72, 10, w * 0.5, h * 0.72, w * 0.36);
    pool.addColorStop(0, "rgba(180, 255, 248, 0.45)");
    pool.addColorStop(1, "rgba(32, 160, 152, 0)");
    ctx.fillStyle = pool;
    ctx.fillRect(0, horizonY, w, h - horizonY);
    return;
  }

  if (bgMode === "starfield-indigo") {
    // Deep pitch-navy starry sky (#030917) with crisp twinkling stars
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#020612");
    sky.addColorStop(0.6, "#051026");
    sky.addColorStop(1, "#091b38");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    for (let i = 0; i < 58; i++) {
      const seed = i * 71.13;
      const sx = ((Math.sin(seed) * 0.5 + 0.5) * w);
      const sy = ((Math.cos(seed * 1.61) * 0.5 + 0.5) * h);
      const twk = 0.45 + 0.55 * Math.sin(globalTimeSec * (2.6 + (i % 3)) + seed);
      const sr = (1.1 + (i % 3) * 0.85) * s;
      ctx.fillStyle = i % 4 === 0 ? `rgba(146, 224, 255, ${twk})` : `rgba(255, 255, 255, ${twk * 0.9})`;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

/** Vertices of an animated mask path at clip-local time (linear between keyframes, held outside) */
export function evaluateMaskPath(keys: MaskPathKeyframe[], localUs: number): MaskPathPoint[] {
  if (keys.length === 0) return [];
  const sorted = [...keys].sort((a, b) => a.offsetUs - b.offsetUs);
  const next = sorted.findIndex((key) => key.offsetUs > localUs);
  if (next === 0) return sorted[0].points;
  if (next < 0) return sorted[sorted.length - 1].points;
  const a = sorted[next - 1];
  const b = sorted[next];
  const t = (localUs - a.offsetUs) / Math.max(1, b.offsetUs - a.offsetUs);
  const lerp = (x = 0, y = 0) => x + (y - x) * t;
  return a.points.map((p, i) => {
    const q = b.points[i] ?? p;
    return {
      x: lerp(p.x, q.x),
      y: lerp(p.y, q.y),
      inX: lerp(p.inX, q.inX),
      inY: lerp(p.inY, q.inY),
      outX: lerp(p.outX, q.outX),
      outY: lerp(p.outY, q.outY),
    };
  });
}

/** Feathered white-on-transparent fill of a closed bezier path (0..1 frame coordinates) */
function drawPathMatte(
  ctx: CanvasRenderingContext2D,
  points: MaskPathPoint[],
  feather: number,
  w: number,
  h: number
): void {
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (feather > 0.001) ctx.filter = `blur(${(feather * h * 0.06).toFixed(2)}px)`;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(points[0].x * w, points[0].y * h);
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    ctx.bezierCurveTo(
      (a.x + (a.outX ?? 0)) * w,
      (a.y + (a.outY ?? 0)) * h,
      (b.x + (b.inX ?? 0)) * w,
      (b.y + (b.inY ?? 0)) * h,
      b.x * w,
      b.y * h
    );
  });
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Apply pixel-accurate alpha cutout onto `cutoutCanvas` using either:
 * - A synced grayscale AI rotoscope matte video frame (`ai-matte`)
 * - Or procedural soft feathered oval / rounded-box shape masks (`ellipse` / `rounded-rect`)
 * - Or an animated bezier `path` (needs `localUs`, the time since the clip started, to animate)
 * `mask.invert` swaps which side of the matte is kept.
 */
export function compositeMaskedSubject(
  targetCtx: CanvasRenderingContext2D,
  cutoutCanvas: HTMLCanvasElement,
  alphaCanvas: HTMLCanvasElement,
  rgbSource: CanvasImageSource,
  rgbW: number,
  rgbH: number,
  matteSource: { source: CanvasImageSource; width: number; height: number } | null,
  seg: VideoSegment,
  tr: EvaluatedTransform,
  mask: ClipMaskSpec,
  w: number,
  h: number,
  localUs = 0
): void {
  if (cutoutCanvas.width !== w || cutoutCanvas.height !== h) {
    cutoutCanvas.width = w;
    cutoutCanvas.height = h;
  }
  const cctx = cutoutCanvas.getContext("2d", { willReadFrequently: true });
  if (!cctx) return;

  cctx.clearRect(0, 0, w, h);
  cctx.save();
  cctx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
  cctx.rotate((tr.rotationDeg * Math.PI) / 180);
  cctx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
  cctx.translate(-w * 0.5, -h * 0.5);
  drawCroppedToContext(cctx, rgbSource, rgbW, rgbH, w, h, seg);
  cctx.restore();

  if (mask.kind === "dark-void-key") {
    // Pixel-exact zero-hole key for dark-backdrop anime shots (Maomao hands & bust):
    // Keeps 100% of face, ribbon, skin, and dark-emerald hair solid while smoothly replacing pure dark void pixels (RGB <= 12)
    // with the luminous backlit emerald studio canvas — zero matte holes, zero jagged sticker stroke!
    const rgbData = cctx.getImageData(0, 0, w, h);
    const dst = rgbData.data;
    const low = 8 + Math.round(mask.feather * 8);
    const high = low + 18;
    const span = Math.max(1, high - low);
    for (let i = 0; i < dst.length; i += 4) {
      const r = dst[i];
      const g = dst[i + 1];
      const b = dst[i + 2];
      const cmax = r > g ? (r > b ? r : b) : g > b ? g : b;
      if (cmax <= low) {
        dst[i + 3] = 0;
      } else if (cmax < high) {
        const t = (cmax - low) / span;
        dst[i + 3] = Math.round(t * t * (3 - 2 * t) * 255);
      } else {
        dst[i + 3] = 255;
      }
    }
    if (mask.invert) {
      for (let i = 3; i < dst.length; i += 4) dst[i] = 255 - dst[i];
    }
    cctx.putImageData(rgbData, 0, 0);
  } else if (mask.kind === "path") {
    const points = evaluateMaskPath(mask.pathKeyframes ?? [], localUs);
    const actx = points.length >= 3 ? alphaCanvas.getContext("2d", { willReadFrequently: true }) : null;
    if (actx) {
      if (alphaCanvas.width !== w || alphaCanvas.height !== h) {
        alphaCanvas.width = w;
        alphaCanvas.height = h;
      }
      drawPathMatte(actx, points, mask.feather, w, h);
      cctx.save();
      cctx.globalCompositeOperation = mask.invert ? "destination-out" : "destination-in";
      cctx.drawImage(alphaCanvas, 0, 0);
      cctx.restore();
    }
  } else if (mask.kind === "ai-matte" && matteSource) {
    if (alphaCanvas.width !== w || alphaCanvas.height !== h) {
      alphaCanvas.width = w;
      alphaCanvas.height = h;
    }
    const actx = alphaCanvas.getContext("2d", { willReadFrequently: true });
    if (actx) {
      actx.fillStyle = "#000000";
      actx.fillRect(0, 0, w, h);
      actx.save();
      actx.translate(w * (0.5 + tr.xOffset), h * (0.5 + tr.yOffset));
      actx.rotate((tr.rotationDeg * Math.PI) / 180);
      actx.scale(tr.scale * (seg.flipH ? -1 : 1), tr.scale * (seg.flipV ? -1 : 1));
      actx.translate(-w * 0.5, -h * 0.5);
      drawCroppedToContext(actx, matteSource.source, matteSource.width, matteSource.height, w, h, seg);
      actx.restore();

      const rgbData = cctx.getImageData(0, 0, w, h);
      const mData = actx.getImageData(0, 0, w, h).data;
      const dst = rgbData.data;
      for (let i = 0; i < dst.length; i += 4) {
        // inverted: scale by existing alpha so letterbox areas stay transparent
        dst[i + 3] = mask.invert ? (dst[i + 3] * (255 - mData[i])) / 255 : mData[i];
      }
      cctx.putImageData(rgbData, 0, 0);
    }
  } else if (mask.kind === "ellipse") {
    cctx.save();
    cctx.globalCompositeOperation = mask.invert ? "destination-out" : "destination-in";
    const rx = w * (0.42 - mask.feather * 0.08);
    const ry = h * (0.46 - mask.feather * 0.08);
    const grad = cctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(rx, ry) * Math.max(0.15, 0.78 - mask.feather * 0.55),
      w * 0.5,
      h * 0.5,
      Math.max(rx, ry)
    );
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    cctx.fillStyle = grad;
    cctx.fillRect(0, 0, w, h);
    cctx.restore();
  } else if (mask.kind === "rounded-rect") {
    const padX = w * 0.08;
    const padY = h * 0.1;
    cctx.save();
    cctx.globalCompositeOperation = mask.invert ? "destination-out" : "destination-in";
    cctx.fillStyle = "#ffffff";
    cctx.beginPath();
    cctx.roundRect(padX, padY, w - padX * 2, h - padY * 2, 24 * (h / 720));
    cctx.fill();
    cctx.restore();
  } else if (mask.kind === "feet-lighting") {
    const s = h / 720;
    if (mask.bgMode === "emerald-studio") {
      // Optical emerald-studio side-auras + warm portrait lift for Shot 15 Petal Face (ORIG 12.10s -> 13.45s, zero hard matte edges!)
      cctx.save();
      cctx.globalCompositeOperation = "screen";
      const leftAura = cctx.createRadialGradient(w * 0.11, h * 0.48, 12 * s, w * 0.11, h * 0.48, w * 0.36);
      leftAura.addColorStop(0, "rgba(56, 232, 204, 0.62)");
      leftAura.addColorStop(0.55, "rgba(24, 156, 142, 0.28)");
      leftAura.addColorStop(1, "rgba(0, 0, 0, 0)");
      cctx.fillStyle = leftAura;
      cctx.fillRect(0, 0, w * 0.52, h);

      const rightAura = cctx.createRadialGradient(w * 0.89, h * 0.50, 12 * s, w * 0.89, h * 0.50, w * 0.36);
      rightAura.addColorStop(0, "rgba(56, 232, 204, 0.58)");
      rightAura.addColorStop(0.55, "rgba(24, 156, 142, 0.26)");
      rightAura.addColorStop(1, "rgba(0, 0, 0, 0)");
      cctx.fillStyle = rightAura;
      cctx.fillRect(w * 0.48, 0, w * 0.52, h);

      // Subtle warm peach portrait lift on face center
      const warmCenter = cctx.createRadialGradient(w * 0.5, h * 0.44, 10 * s, w * 0.5, h * 0.44, w * 0.30);
      warmCenter.addColorStop(0, "rgba(255, 198, 176, 0.14)");
      warmCenter.addColorStop(1, "rgba(0, 0, 0, 0)");
      cctx.fillStyle = warmCenter;
      cctx.fillRect(w * 0.2, 0, w * 0.6, h);

      const sideBokeh: Array<[number, number, number, number]> = [
        [0.09, 0.48, 7.5, 0.72],
        [0.16, 0.30, 5.5, 0.52],
        [0.21, 0.76, 6.0, 0.50],
        [0.88, 0.52, 8.0, 0.74],
        [0.82, 0.26, 5.5, 0.48],
        [0.91, 0.78, 6.5, 0.54],
      ];
      for (const [bx, by, brad, balpha] of sideBokeh) {
        const bg = cctx.createRadialGradient(w * bx, h * by, 1, w * bx, h * by, brad * 2.2 * s);
        bg.addColorStop(0, `rgba(240, 255, 250, ${balpha})`);
        bg.addColorStop(0.45, `rgba(92, 248, 224, ${balpha * 0.55})`);
        bg.addColorStop(1, "rgba(0, 0, 0, 0)");
        cctx.fillStyle = bg;
        cctx.beginPath();
        cctx.arc(w * bx, h * by, brad * 2.2 * s, 0, Math.PI * 2);
        cctx.fill();
      }
      cctx.restore();
    } else {
      // Optical stage relighting for walking courtyard feet (zero hard rotoscope seams):
      // 1) Crush upper wall/background (y = 0..0.55) into pitch-dark #050810 void so kinetic text pops
      cctx.save();
      const topDark = cctx.createLinearGradient(0, 0, 0, h * 0.64);
      topDark.addColorStop(0, "rgba(4, 7, 15, 0.97)");
      topDark.addColorStop(0.52, "rgba(5, 8, 16, 0.92)");
      topDark.addColorStop(0.82, "rgba(6, 14, 20, 0.42)");
      topDark.addColorStop(1, "rgba(6, 16, 20, 0)");
      cctx.fillStyle = topDark;
      cctx.fillRect(0, 0, w, h * 0.64);

      // 2) Luminous teal-mint lit floor wash across y = 0.50..1.0 preserving dark hem & shoe ink
      cctx.globalCompositeOperation = "screen";
      const floorWash = cctx.createLinearGradient(0, h * 0.48, 0, h);
      floorWash.addColorStop(0, "rgba(24, 158, 142, 0)");
      floorWash.addColorStop(0.32, "rgba(38, 196, 174, 0.34)");
      floorWash.addColorStop(0.75, "rgba(44, 214, 190, 0.46)");
      floorWash.addColorStop(1, "rgba(26, 160, 146, 0.50)");
      cctx.fillStyle = floorWash;
      cctx.fillRect(0, h * 0.48, w, h * 0.52);

      const pool = cctx.createRadialGradient(w * 0.52, h * 0.78, 12 * s, w * 0.52, h * 0.78, w * 0.48);
      pool.addColorStop(0, "rgba(116, 252, 232, 0.30)");
      pool.addColorStop(0.6, "rgba(36, 188, 168, 0.16)");
      pool.addColorStop(1, "rgba(0, 0, 0, 0)");
      cctx.fillStyle = pool;
      cctx.fillRect(0, h * 0.46, w, h * 0.54);

      // 3) Soft glowing floor bokeh dots matching ORIG 04.08s
      const orbs: Array<[number, number, number, number]> = [
        [0.19, 0.85, 8.5, 0.88],
        [0.06, 0.74, 5.5, 0.62],
        [0.29, 0.66, 6.0, 0.48],
        [0.84, 0.81, 6.5, 0.55],
        [0.92, 0.68, 4.5, 0.45],
      ];
      for (const [ox, oy, orad, oalpha] of orbs) {
        const og = cctx.createRadialGradient(w * ox, h * oy, 1, w * ox, h * oy, orad * 2.2 * s);
        og.addColorStop(0, `rgba(255, 255, 255, ${oalpha})`);
        og.addColorStop(0.45, `rgba(120, 255, 235, ${oalpha * 0.55})`);
        og.addColorStop(1, "rgba(0, 0, 0, 0)");
        cctx.fillStyle = og;
        cctx.beginPath();
        cctx.arc(w * ox, h * oy, orad * 2.2 * s, 0, Math.PI * 2);
        cctx.fill();
      }
      cctx.restore();
    }
  }

  if (mask.defocus) {
    const actx = alphaCanvas.getContext("2d", { willReadFrequently: true });
    if (actx) {
      if (alphaCanvas.width !== w || alphaCanvas.height !== h) {
        alphaCanvas.width = w;
        alphaCanvas.height = h;
      }
      actx.save();
      actx.globalCompositeOperation = "copy";
      actx.filter = `blur(${((mask.defocus * h) / 720).toFixed(1)}px)`;
      actx.drawImage(cutoutCanvas, 0, 0);
      actx.restore();
      cctx.save();
      cctx.globalCompositeOperation = "copy";
      cctx.drawImage(alphaCanvas, 0, 0);
      cctx.restore();
    }
  }

  if (mask.bgMode === "teal-bloom" || mask.bgMode === "teal-bloom-dark" || mask.bgMode === "teal-stage") {
    drawRimLitSubject(targetCtx, cutoutCanvas, alphaCanvas, mask.rimColor || "#54fce2", mask.rimGlow, tr, w, h);
    return;
  }

  // Stamp masked subject, with an optional soft rim glow hugging the cutout edge
  targetCtx.save();
  const actx = mask.rimGlow > 0.02 ? alphaCanvas.getContext("2d", { willReadFrequently: true }) : null;
  if (actx) {
    if (alphaCanvas.width !== w || alphaCanvas.height !== h) {
      alphaCanvas.width = w;
      alphaCanvas.height = h;
    }
    // Tinted silhouette, blurred behind the subject so only the halo outside the edge shows
    actx.save();
    actx.clearRect(0, 0, w, h);
    actx.drawImage(cutoutCanvas, 0, 0);
    actx.globalCompositeOperation = "source-in";
    actx.fillStyle = mask.rimColor || "#54fce2";
    actx.fillRect(0, 0, w, h);
    actx.restore();

    const s = h / 720;
    // Above 1 the halo is laid on again, up to a burning outline
    const layers = [];
    for (let left = Math.min(3, mask.rimGlow); left > 0.02; left -= 1) layers.push(Math.min(1, left));
    targetCtx.save();
    targetCtx.globalCompositeOperation = "screen";
    for (const [radius, alpha] of layers.flatMap((gain) => (mask.rimReach ? [[mask.rimReach, gain]] : [
      [18, 0.85 * gain],
      [5, 0.8 * gain],
    ]))) {
      targetCtx.filter = `blur(${(radius * s).toFixed(2)}px)`;
      targetCtx.globalAlpha = tr.opacity * alpha;
      targetCtx.drawImage(alphaCanvas, 0, 0);
    }
    targetCtx.restore();
  }
  targetCtx.globalAlpha = tr.opacity;
  targetCtx.drawImage(cutoutCanvas, 0, 0);
  targetCtx.restore();
}
