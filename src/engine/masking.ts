import type { EvaluatedTransform } from "./overlays";
import type { ClipMaskBgMode, ClipMaskSpec, VideoSegment } from "./types";

/**
 * Clean-room Subject Masking, AI Rotoscope Matte Compositing, and Continuous Studio Backdrops.
 * Powers rztrc-style uninterrupted emerald studio spaces, dual-zone floor stages,
 * starfield sky replacements, silhouette rim-aura glow, and foreground-occluded stickers.
 */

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

  const fit = seg.fitMode === "cover" ? Math.max(w / cw, h / ch) : Math.min(w / cw, h / ch);
  const dw = cw * fit;
  const dh = ch * fit;
  ctx.drawImage(src, sx, sy, cw, ch, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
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

/**
 * Apply pixel-accurate alpha cutout onto `cutoutCanvas` using either:
 * - A synced grayscale AI rotoscope matte video frame (`ai-matte`)
 * - Or procedural soft feathered oval / rounded-box shape masks (`ellipse` / `rounded-rect`)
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
  h: number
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
    cctx.putImageData(rgbData, 0, 0);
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
        dst[i + 3] = mData[i];
      }
      cctx.putImageData(rgbData, 0, 0);
    }
  } else if (mask.kind === "ellipse") {
    cctx.save();
    cctx.globalCompositeOperation = "destination-in";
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
    cctx.globalCompositeOperation = "destination-in";
    cctx.fillStyle = "#ffffff";
    cctx.beginPath();
    cctx.roundRect(padX, padY, w - padX * 2, h - padY * 2, 24 * (h / 720));
    cctx.fill();
    cctx.restore();
  }

  // Stamp masked subject with optional whisper-soft rim aura (NEVER an opaque neon sticker outline!)
  targetCtx.save();
  targetCtx.globalAlpha = tr.opacity;
  if (mask.rimGlow > 0.02) {
    targetCtx.save();
    targetCtx.globalAlpha = tr.opacity * Math.min(0.42, mask.rimGlow * 0.45);
    targetCtx.shadowColor = mask.rimColor || "#54fce2";
    targetCtx.shadowBlur = (18 + 20 * mask.rimGlow) * (h / 720);
    targetCtx.drawImage(cutoutCanvas, 0, 0);
    targetCtx.restore();
  }
  targetCtx.drawImage(cutoutCanvas, 0, 0);
  targetCtx.restore();
}
