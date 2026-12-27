import { drawUiCard } from "./uiCards";
import { drawLightFx, stickerPose } from "./lightFx";
import { getDisplayFontFamily } from "./captions";
import { evaluateCutMoves, type FrameGeometry } from "./cutMoves";
import { spline } from "./spline";
import {
  formatTimecode,
  US_PER_SEC,
  type SpeedCurvePreset,
  type StickerKind,
  type StickerOverlay,
  type TransformKeyframe,
  type VideoSegment,
} from "./types";

/**
 * Clean-room CapCut-class Motion Stickers, Clip In/Out Animations,
 * Transform Keyframe Interpolation, and Speed Curve Evaluation.
 */

export const STICKER_CATALOG: Array<{
  kind: StickerKind;
  name: string;
  category: string;
  defaultLabel: string;
  defaultX: number;
  defaultY: number;
  defaultScale: number;
}> = [
  { kind: "rec-frame", name: "REC Camera Frame", category: "Camera", defaultLabel: "REC", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "cinema-bars", name: "2.35:1 Cinema Bars", category: "Frame", defaultLabel: "2.35:1", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "timecode-hud", name: "Timecode HUD", category: "Camera", defaultLabel: "24FPS RAW", defaultX: 18, defaultY: 14, defaultScale: 1 },
  { kind: "live-badge", name: "LIVE On-Air Badge", category: "Badge", defaultLabel: "LIVE", defaultX: 14, defaultY: 14, defaultScale: 1 },
  { kind: "viewfinder", name: "Focus Viewfinder", category: "Camera", defaultLabel: "AF-C", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "arrow-callout", name: "Callout Arrow", category: "Graphic", defaultLabel: "LOOK HERE", defaultX: 64, defaultY: 38, defaultScale: 1 },
  { kind: "starburst", name: "Promo Starburst", category: "Graphic", defaultLabel: "NEW", defaultX: 82, defaultY: 24, defaultScale: 1 },
  { kind: "subscribe-pill", name: "Subscribe Callout", category: "Social", defaultLabel: "SUBSCRIBE", defaultX: 50, defaultY: 86, defaultScale: 1 },
  { kind: "chrome-star", name: "Xenoz Chrome Star", category: "AMV", defaultLabel: "OUTRO", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "snow-bokeh", name: "Winter Snow Bokeh", category: "Atmosphere", defaultLabel: "SNOW", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "ember-sparks", name: "Molten Ember Sparks", category: "Atmosphere", defaultLabel: "EMBERS", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "audio-wave", name: "Live Audio Waveform", category: "AMV", defaultLabel: "WAVE", defaultX: 50, defaultY: 82, defaultScale: 1 },
  { kind: "music-card", name: "3D Music Lyric Card", category: "AMV", defaultLabel: "NOW PLAYING", defaultX: 74, defaultY: 42, defaultScale: 1 },
  { kind: "hud-callout", name: "3D HUD Dossier Callout", category: "AMV", defaultLabel: "SATORU GOJO", defaultX: 74, defaultY: 34, defaultScale: 1 },
  { kind: "light-fx", name: "Light FX (dust, line, burst...)", category: "AMV", defaultLabel: "dust", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "picture", name: "Picture or Logo (your newest image)", category: "Graphic", defaultLabel: "PICTURE", defaultX: 50, defaultY: 50, defaultScale: 0.4 },
  { kind: "gesture-arcs", name: "Trim-Path Gesture Arcs", category: "AMV", defaultLabel: "ARCS", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "optical-flare", name: "Point Star Optical Flare", category: "Light", defaultLabel: "SNAP", defaultX: 52, defaultY: 46, defaultScale: 1 },
  { kind: "bokeh-orbs", name: "Luminous Mint Bokeh Orbs", category: "Atmosphere", defaultLabel: "BOKEH", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "cursor-like", name: "Cursor Thumbs-Up Click", category: "AMV", defaultLabel: "LIKE", defaultX: 66, defaultY: 44, defaultScale: 1 },
  { kind: "behind-text", name: "Behind-Subject 3D Text", category: "AMV", defaultLabel: "HERO", defaultX: 50, defaultY: 44, defaultScale: 1 },
  { kind: "iridescent-orb", name: "Iridescent Pastel Orb", category: "AMV", defaultLabel: "ORB", defaultX: 38, defaultY: 87, defaultScale: 1 },
  { kind: "ui-card", name: "App card (prompt, chat, number, headline...)", category: "Ads", defaultLabel: "TRY IT FREE", defaultX: 50, defaultY: 50, defaultScale: 1 },
];

export const SPEED_CURVE_LABELS: Array<{ id: SpeedCurvePreset; label: string; desc: string }> = [
  { id: "none", label: "Normal", desc: "Constant speed" },
  { id: "xenoz-twixtor", label: "Xenoz Velocity", desc: "4.3x slam -> 0.08x pose hold -> 4.3x whip" },
  { id: "slam-coast", label: "Slam & Coast", desc: "EaseOutExpo entry punch into smooth drift" },
  { id: "montage", label: "Montage", desc: "Fast start, slow beat middle, fast exit" },
  { id: "hero", label: "Hero Moment", desc: "Normal -> dramatic slow-mo peak -> normal" },
  { id: "bullet", label: "Bullet Time", desc: "Ultra-slow drop in middle" },
  { id: "flash-in", label: "Flash In", desc: "Fast ramp-in settling to normal" },
  { id: "flash-out", label: "Flash Out", desc: "Normal accelerating fast into cut" },
  { id: "custom", label: "Custom Graph", desc: "Editable bezier speed graph" },
];

function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - u, 3);
}

function easeOutBack(t: number): number {
  const s = 1.70158;
  const u = Math.max(0, Math.min(1, t)) - 1;
  return u * u * ((s + 1) * u + s) + 1;
}

function smoothstep(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

/** Everything a keyframe can hold. What an older key does not know is 0 */
const KEYED = ["scale", "xOffset", "yOffset", "rotationDeg", "opacity", "bend", "stretch", "bow", "bowX", "blur", "luma"] as const;

export type EvaluatedTransform = Record<(typeof KEYED)[number], number>;

/** The clip's own values, or what its keyframes say at this moment */
export function keyedAt(seg: VideoSegment, localUs: number): EvaluatedTransform {
  const named = (values: number[]) => Object.fromEntries(KEYED.map((f, i) => [f, values[i]])) as EvaluatedTransform;
  if (!seg.keyframes?.length) {
    return named([seg.scale ?? 1, seg.xOffset ?? 0, seg.yOffset ?? 0, seg.rotationDeg ?? 0, seg.opacity ?? 1, 0, 0, 0, 0, 0, 0]);
  }
  const rows = seg.keyframes.map((k) => [k.offsetUs, ...KEYED.map((f) => k[f] ?? 0)]).sort((a, b) => a[0] - b[0]);
  const last = rows[rows.length - 1];
  if (localUs <= rows[0][0]) return named(rows[0].slice(1));
  if (localUs >= last[0]) return named(last.slice(1));
  if (seg.keyframeInterpolation === "spline") return named(spline(rows, localUs));
  const next = rows.findIndex((row) => localUs <= row[0]);
  const [a, b] = [rows[next - 1], rows[next]];
  const t = smoothstep((localUs - a[0]) / Math.max(1, b[0] - a[0]));
  return named(a.slice(1).map((v, i) => v + (b[i + 1] - v) * t));
}

/**
 * Evaluate transform for a clip at playheadUs by combining:
 * 1) Keyframe interpolation (if keyframes exist) OR static clip properties
 * 2) Clip In / Out animation offsets
 * 3) Live cut moves (cutIn / cutOut), never baked into keyframes
 */
export function evaluateSegmentTransform(
  seg: VideoSegment,
  playheadUs: number,
  fps = 30,
  frame?: FrameGeometry
): EvaluatedTransform {
  const localUs = Math.max(0, playheadUs - seg.targetRange.startUs);
  const durUs = Math.max(1, seg.targetRange.durationUs);
  const keyed = keyedAt(seg, playheadUs - seg.targetRange.startUs);
  let { scale, xOffset, yOffset, rotationDeg, opacity } = keyed;

  // 2. Clip In Animation
  const inDur = Math.min(seg.animInUs || 450_000, durUs * 0.5);
  if (seg.animIn !== "none" && localUs < inDur) {
    const p = localUs / Math.max(1, inDur);
    const e = easeOutCubic(p);
    if (seg.animIn === "fade-in") opacity *= e;
    else if (seg.animIn === "zoom-in") {
      scale *= 0.68 + 0.32 * e;
      opacity *= Math.min(1, p * 2.5);
    } else if (seg.animIn === "slide-up") {
      yOffset += (1 - e) * 0.45;
      opacity *= Math.min(1, p * 2);
    } else if (seg.animIn === "slide-left") {
      xOffset += (1 - e) * 0.45;
      opacity *= Math.min(1, p * 2);
    } else if (seg.animIn === "pop-bounce") {
      scale *= 0.4 + 0.6 * easeOutBack(p);
      opacity *= Math.min(1, p * 3);
    } else if (seg.animIn === "spin-in") {
      rotationDeg += (1 - e) * -90;
      scale *= 0.72 + 0.28 * e;
      opacity *= Math.min(1, p * 2.5);
    } else if (seg.animIn === "xenoz-slam") {
      const expo = 1 - Math.pow(2, -10 * p);
      scale *= 1.38 - 0.38 * expo;
      rotationDeg += (1 - expo) * -3.5;
    } else if (seg.animIn === "eye-pullback") {
      const expo = 1 - Math.pow(2, -9 * p);
      scale *= 2.08 - 1.08 * expo;
    }
  }

  // 3. Clip Out Animation
  const remUs = durUs - localUs;
  const outDur = Math.min(seg.animOutUs || 450_000, durUs * 0.5);
  if (seg.animOut !== "none" && remUs < outDur) {
    const p = 1 - remUs / Math.max(1, outDur); // 0 -> 1 leaving
    const e = easeOutCubic(p);
    if (seg.animOut === "fade-out") opacity *= 1 - e;
    else if (seg.animOut === "zoom-out") {
      scale *= 1 - 0.32 * e;
      opacity *= 1 - e;
    } else if (seg.animOut === "slide-down") {
      yOffset += e * 0.45;
      opacity *= 1 - e;
    } else if (seg.animOut === "slide-right") {
      xOffset += e * 0.45;
      opacity *= 1 - e;
    }
  }

  // 4. Cut moves (evaluated live, never inside keyedAt)
  const cut = evaluateCutMoves(seg, playheadUs, fps, { scale, rotationDeg }, frame);
  scale *= cut.scaleMul;
  xOffset += cut.xOffset;
  yOffset += cut.yOffset;
  rotationDeg += cut.rotationDeg;

  return {
    ...keyed,
    scale: Math.max(0.05, scale),
    xOffset,
    yOffset,
    rotationDeg,
    opacity: Math.max(0, Math.min(1, opacity)),
    bend: keyed.bend + cut.bend,
    blur: Math.max(0, keyed.blur + cut.blur),
    luma: Math.max(0, Math.min(1, keyed.luma)),
  };
}

/** Speed ramps live in speedCurves.ts; re-exported here for existing importers. */
export { evaluateSpeedCurve } from "./speedCurves";

/**
 * Whether a sticker is composited under the rotoscoped foreground. `tucksCursor` is the
 * clip mask's stickersBehindSubject flag, which only ever applied to the cursor click.
 */
export function isBehindSubjectSticker(st: StickerOverlay, tucksCursor: boolean): boolean {
  if (st.layer === "behind-subject") return true;
  if (st.kind === "behind-text") return st.layer !== "top";
  return tucksCursor && st.kind === "cursor-like";
}

function hexRgb(hex: string | undefined): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((hex ?? "").trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1];
  const n = parseInt(h, 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

const mixRgb = (a: number[], b: number[], t: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(", ")})`;

/** Extruded metallic title that sits behind the rotoscoped subject */
function drawBehindText(
  ctx: CanvasRenderingContext2D,
  st: StickerOverlay,
  localSec: number,
  width: number,
  height: number
): void {
  const label = st.labelText.replace(/^\s*BEHIND:\s*/i, "").trim().toUpperCase();
  if (!label) return;
  const s = height / 720;
  const base = hexRgb(st.colorHex) ?? [186, 198, 214];
  const white = [255, 255, 255];
  const black = [6, 8, 14];
  const baseSize = 230 * s * st.scale;
  const setFont = (px: number) => {
    ctx.font = `800 ${px}px ${getDisplayFontFamily()}`;
  };
  setFont(baseSize);

  // Break onto two lines rather than shrinking a long title into nothing
  let lines = [label];
  const words = label.split(/\s+/);
  if (words.length > 1 && ctx.measureText(label).width > width * 1.4) {
    const half = Math.ceil(words.length / 2);
    lines = [words.slice(0, half).join(" "), words.slice(half).join(" ")];
  }
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  // Margins leave room for the extrusion, drift and entry punch
  const fit = Math.min(1, (width * 0.84) / Math.max(1, widest), (height * 0.5) / (baseSize * lines.length));
  const size = baseSize * fit;
  setFont(size);
  const textW = widest * fit;
  const lineH = size * 0.94;
  const blockH = lineH * lines.length;
  const clampTo = (v: number, half: number, max: number) =>
    Math.max(half + max * 0.05, Math.min(max - half - max * 0.05, v));
  const cx = clampTo((st.xPercent / 100) * width, textW * 0.55, width);
  const cy = clampTo((st.yPercent / 100) * height, blockH * 0.55, height);

  const enter = Math.min(1, localSec / 0.32);
  const expo = enter >= 1 ? 1 : 1 - Math.pow(2, -10 * enter);
  const durSec = Math.max(0.2, st.durationUs / US_PER_SEC);
  const scale = 1.07 - 0.07 * expo + 0.025 * Math.min(1, localSec / durSec);
  // Face and extrusion drift against each other, which reads as parallax depth
  const sway = Math.sin(localSec * 1.3);
  const depth = Math.max(6, Math.round(size * 0.085));
  const exX = -sway * 0.55;
  const exY = 0.8;

  ctx.globalAlpha *= Math.min(1, localSec / 0.14, Math.max(0, durSec - localSec) / 0.14);
  ctx.translate(cx + sway * size * 0.025, cy);
  ctx.scale(scale, scale);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  lines.forEach((line, li) => {
    const y = (li - (lines.length - 1) / 2) * lineH;
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 26 * s;
    ctx.fillStyle = mixRgb(base, black, 0.82);
    ctx.fillText(line, exX * depth, y + exY * depth);
    ctx.restore();
    for (let i = depth - 1; i > 0; i--) {
      ctx.fillStyle = mixRgb(base, black, 0.45 + 0.4 * (i / depth));
      ctx.fillText(line, exX * i, y + exY * i);
    }

    const g = ctx.createLinearGradient(0, y - size * 0.38, 0, y + size * 0.38);
    g.addColorStop(0, mixRgb(base, white, 0.92));
    g.addColorStop(0.34, mixRgb(base, white, 0.35));
    g.addColorStop(0.52, mixRgb(base, black, 0.42));
    g.addColorStop(0.56, mixRgb(base, white, 0.75));
    g.addColorStop(1, mixRgb(base, black, 0.12));
    // Stroke first: the fill then hides the overlapping contours inside variable-font glyphs
    ctx.lineWidth = Math.max(2, size * 0.018);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.strokeText(line, 0, y);
    ctx.fillStyle = g;
    ctx.fillText(line, 0, y);
  });
}

/** Render CapCut-style Motion Stickers & Framing Overlays onto Canvas2D */
let trail: HTMLCanvasElement | null = null;
/** An image on its motion path, blurred along the way it travels while the shutter is open */
function drawPicture(ctx: CanvasRenderingContext2D, st: StickerOverlay, sec: number, image: HTMLImageElement, w: number, h: number): void {
  const at = (when: number) => {
    const p = stickerPose(st, when);
    const high = p.scale * h;
    return { x: (p.x / 100) * w, y: (p.y / 100) * h, wide: (high * image.naturalWidth) / Math.max(1, image.naturalHeight), high };
  };
  const draw = (to: CanvasRenderingContext2D, p: ReturnType<typeof at>) => to.drawImage(image, p.x - p.wide / 2, p.y - p.high / 2, p.wide, p.high);
  const HALF_SHUTTER = 1 / 120;
  const [a, b] = [at(sec - HALF_SHUTTER), at(sec + HALF_SHUTTER)];
  const steps = Math.min(24, Math.ceil(Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.abs(b.high - a.high)) / 2));
  if (steps < 2) return draw(ctx, at(sec));
  trail ??= document.createElement("canvas");
  trail.width = w;
  trail.height = h;
  const t = trail.getContext("2d")!;
  t.globalCompositeOperation = "lighter";
  t.globalAlpha = 1 / steps;
  for (let i = 0; i < steps; i++) draw(t, at(sec + ((2 * (i + 0.5)) / steps - 1) * HALF_SHUTTER));
  ctx.drawImage(trail, 0, 0);
}

export function renderStickers(
  ctx: CanvasRenderingContext2D,
  stickers: StickerOverlay[],
  timeUs: number,
  fps: number,
  width: number,
  height: number,
  pictureOf: (st: StickerOverlay) => HTMLImageElement | undefined = () => undefined
): void {
  const s = height / 720;

  for (const st of stickers) {
    if (timeUs < st.startUs || timeUs >= st.startUs + st.durationUs) continue;
    const localSec = (timeUs - st.startUs) / US_PER_SEC;
    const cx = (st.xPercent / 100) * width;
    const cy = (st.yPercent / 100) * height;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, st.opacity));

    if (st.kind === "ui-card") {
      drawUiCard(ctx, st, localSec, width, height, st.ui?.look === "timeline" || st.ui?.look === "photo" ? pictureOf(st) : undefined);
      ctx.restore();
      continue;
    }

    if (st.kind === "light-fx" || st.kind === "picture") {
      const image = st.kind === "picture" ? pictureOf(st) : undefined;
      if (image) drawPicture(ctx, st, localSec, image, width, height);
      else if (st.kind === "light-fx") drawLightFx(ctx, st, localSec, width, height);
      ctx.restore();
      continue;
    }

    if (st.kind === "iridescent-orb") {
      const durSec = Math.max(0.2, st.durationUs / US_PER_SEC);
      const prog = Math.max(0, Math.min(1, localSec / durSec));
      if (st.labelText === "WRIST_ARC") {
        // Shot 1 (0.00-0.77s): crisp glowing cyan-mint C-arc hugging right wrist (ORIG 00.35s)
        const arcR = 136 * s * st.scale;
        const fade = Math.sin(Math.min(1, prog * 1.15) * Math.PI * 0.85);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.globalCompositeOperation = "screen";
        ctx.lineCap = "round";
        ctx.strokeStyle = `rgba(72, 255, 226, ${0.85 * Math.max(0.45, fade)})`;
        ctx.lineWidth = 8.5 * s;
        ctx.shadowColor = "rgba(48, 252, 220, 1)";
        ctx.shadowBlur = 28 * s;
        ctx.beginPath();
        ctx.arc(0, 0, arcR, -0.88 + prog * 0.2, 0.96 + prog * 0.18);
        ctx.stroke();

        ctx.strokeStyle = `rgba(235, 255, 252, ${0.98 * Math.max(0.45, fade)})`;
        ctx.lineWidth = 4.2 * s;
        ctx.stroke();
        ctx.restore();
        ctx.restore();
        continue;
      }
      if (st.labelText === "HEY_ARC_1" || st.labelText === "HEY_ARC_2") {
        // Shot 13 (10.72s & 24.30s): crisp white glowing circular C-arc cleanly framing "Hey!" / "Hey"
        const isP2 = st.labelText === "HEY_ARC_2";
        const arcR = (isP2 ? 132 : 142) * s * st.scale;
        const startA = isP2 ? Math.PI * 0.98 + prog * 0.22 : Math.PI * 0.78 + prog * 0.10;
        const endA = isP2 ? Math.PI * 1.68 + prog * 0.22 : Math.PI * 1.22 + prog * 0.10;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 6.2 * s;
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(150, 228, 255, 0.98)";
        ctx.shadowBlur = 20 * s;
        ctx.beginPath();
        ctx.arc(0, 0, arcR, startA, endA);
        ctx.stroke();
        ctx.restore();
        ctx.restore();
        continue;
      }

      // Default ("ORB"): Large soft luminous iridescent pastel holographic orb (ORIG 08.95s & 22.55s)
      const entry = easeOutCubic(Math.min(1, (localSec + 0.06) / 0.16));
      const r = 184 * s * st.scale * (0.92 + 0.08 * entry);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.globalCompositeOperation = "screen";

      // Soft pastel multi-hue outer lobes (cyan-mint top-left, lavender-pink right, warm gold bottom)
      const lobes: Array<[number, number, string]> = [
        [-0.18, -0.16, "rgba(116, 240, 255, 0.68)"],
        [0.2, -0.08, "rgba(246, 178, 255, 0.60)"],
        [-0.06, 0.18, "rgba(142, 255, 222, 0.58)"],
        [0.14, 0.16, "rgba(255, 224, 168, 0.50)"],
      ];
      for (const [lx, ly, col] of lobes) {
        const lg = ctx.createRadialGradient(lx * r, ly * r, r * 0.06, lx * r, ly * r, r * 1.05);
        lg.addColorStop(0, col);
        lg.addColorStop(0.62, col.replace(/0\.\d+\)/, "0.22)"));
        lg.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(lx * r, ly * r, r * 1.05, 0, Math.PI * 2);
        ctx.fill();
      }

      // Pure white luminous Gaussian core
      const core = ctx.createRadialGradient(0, 0, r * 0.05, 0, 0, r * 0.96);
      core.addColorStop(0, "rgba(255, 255, 255, 0.99)");
      core.addColorStop(0.45, "rgba(245, 252, 255, 0.92)");
      core.addColorStop(0.76, "rgba(176, 236, 255, 0.42)");
      core.addColorStop(1, "rgba(120, 210, 255, 0)");
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.96, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "cursor-like") {
      if (st.labelText === "LIKE_V2" || st.labelText === "LIKE_V3") {
        const bold = st.labelText === "LIKE_V3";
        // Exact ORIG 04.45s -> 04.70s & 18.25s hollow dark-outlined thumbs-up inside crisp white circle drifting down-right!
        const durSec = Math.max(0.25, st.durationUs / US_PER_SEC);
        const prog = Math.max(0, Math.min(1, localSec / durSec));
        const entryP = easeOutBack(Math.min(1, (localSec + 0.09) / 0.12));
        const clickAt = 0.12;
        const clickAge = localSec - clickAt;
        const isPressed = clickAge >= 0 && clickAge < 0.08;
        const driftX = cx + smoothstep(prog) * width * 0.062;
        const driftY = cy + smoothstep(prog) * height * 0.155;
        const rad = 72 * s * st.scale * entryP * (isPressed ? 0.94 : 1.0);

        ctx.save();
        ctx.translate(driftX, driftY);

        // Subtle thin white click ripple ring
        if (clickAge >= 0 && clickAge < 0.34) {
          const rp = clickAge / 0.34;
          ctx.save();
          ctx.strokeStyle = `rgba(230, 250, 255, ${(1 - rp) * 0.65})`;
          ctx.lineWidth = 2.2 * s;
          ctx.beginPath();
          ctx.arc(0, 0, rad * (1.06 + rp * 0.55), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Crisp white circular badge with soft ambient glow
        ctx.save();
        ctx.shadowColor = "rgba(255, 255, 255, 0.55)";
        ctx.shadowBlur = 20 * s;
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(6, rad), 0, Math.PI * 2);
        ctx.fill();

        // Hollow dark-outlined thumbs-up icon (zero solid fill, matching ORIG 04.45s & 04.70s!)
        ctx.shadowBlur = 0;
        const k = rad / (bold ? 40 : 56);
        ctx.strokeStyle = "#1E222A";
        ctx.lineWidth = Math.max(2.4, (bold ? 4.4 : 3.8) * k);
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        // Left wrist cuff outline
        ctx.beginPath();
        ctx.roundRect(-20 * k, -3 * k, 9 * k, 20 * k, 2.2 * k);
        ctx.stroke();
        if (bold) {
          ctx.fillStyle = "#1E222A";
          ctx.fill();
        }
        // Raised thumb + curled fingers contour outline
        ctx.beginPath();
        ctx.moveTo(-11 * k, 0 * k);
        ctx.lineTo(-3 * k, -17 * k);
        ctx.quadraticCurveTo(3.5 * k, -20 * k, 5.5 * k, -13 * k);
        ctx.lineTo(4.2 * k, -4 * k);
        ctx.lineTo(16.5 * k, -4 * k);
        ctx.quadraticCurveTo(21.5 * k, -4 * k, 20 * k, 2.5 * k);
        ctx.lineTo(17 * k, 14 * k);
        ctx.quadraticCurveTo(15.5 * k, 17 * k, 10.5 * k, 17 * k);
        ctx.lineTo(-11 * k, 17 * k);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();

        // Cursor pointer arrow sweeping from bottom-left rim (04.45s) to bottom-right rim (04.70s)
        const ptrX = (-0.78 + smoothstep(prog) * 1.54) * rad;
        const ptrY = (0.58 + smoothstep(prog) * 0.16) * rad;
        const ptrScale = s * 0.92;
        ctx.save();
        ctx.translate(ptrX, ptrY);
        ctx.scale(ptrScale, ptrScale);
        ctx.shadowColor = "rgba(0,0,0,0.55)";
        ctx.shadowBlur = 6;
        ctx.fillStyle = "#FFFFFF";
        ctx.strokeStyle = "#181C24";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, 26);
        ctx.lineTo(7, 20);
        ctx.lineTo(12, 29);
        ctx.lineTo(16, 27);
        ctx.lineTo(11, 17);
        ctx.lineTo(20, 16);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        ctx.restore();
        ctx.restore();
        continue;
      }
      // rztrc signature interactive UI sticker: glowing circular thumbs-up badge + mouse cursor sweeping in & clicking with shockwave ring!
      const durSec = Math.max(0.4, st.durationUs / US_PER_SEC);
      const clickAt = Math.min(durSec * 0.52, 0.55);
      const entryP = easeOutBack(Math.min(1, localSec / 0.24));
      const clickAge = localSec - clickAt;
      const isPressed = clickAge >= 0 && clickAge < 0.14;
      const postClick = clickAge >= 0;
      const badgeScale = entryP * (isPressed ? 0.84 : postClick ? 1.0 + 0.14 * Math.exp(-clickAge * 10) : 1.0) * st.scale;
      const rad = 38 * s * badgeScale;

      ctx.save();
      ctx.translate(cx, cy);
      // Expanding luminous click ripple ring right on the beat click!
      if (postClick && clickAge < 0.48) {
        const rp = clickAge / 0.48;
        ctx.save();
        ctx.strokeStyle = `rgba(98, 252, 227, ${1 - rp})`;
        ctx.lineWidth = (4.5 - 3.5 * rp) * s;
        ctx.shadowColor = "rgba(98, 252, 227, 0.95)";
        ctx.shadowBlur = 18 * s;
        ctx.beginPath();
        ctx.arc(0, 0, rad * (1.05 + rp * 1.45), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Crisp white circular badge with soft luminous cyan outer halo (clean rztrc UI silhouette)
      ctx.save();
      ctx.shadowColor = postClick ? "rgba(98, 252, 227, 0.98)" : "rgba(120, 232, 255, 0.78)";
      ctx.shadowBlur = (postClick ? 34 : 22) * s;
      ctx.fillStyle = "#FFFFFF";
      ctx.strokeStyle = postClick ? "rgba(148, 255, 240, 0.95)" : "rgba(215, 252, 255, 0.85)";
      ctx.lineWidth = 2.0 * s;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(4, rad), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Clean vector thumbs-up icon inside the badge
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#081C22";
      const k = rad / 38;
      // Cuff rectangle
      ctx.fillRect(-16 * k, -2 * k, 8 * k, 16 * k);
      // Palm + raised thumb silhouette
      ctx.beginPath();
      ctx.moveTo(-6 * k, -2 * k);
      ctx.lineTo(0 * k, -16 * k);
      ctx.quadraticCurveTo(6 * k, -18 * k, 6 * k, -10 * k);
      ctx.lineTo(5 * k, -3 * k);
      ctx.lineTo(15 * k, -3 * k);
      ctx.quadraticCurveTo(19 * k, -3 * k, 18 * k, 3 * k);
      ctx.lineTo(15 * k, 13 * k);
      ctx.quadraticCurveTo(14 * k, 15 * k, 10 * k, 15 * k);
      ctx.lineTo(-6 * k, 15 * k);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Animated vector mouse pointer sweeping in along curved spline to tap the lower-right rim (never obscures the thumb!)
      const moveP = easeOutCubic(Math.min(1, localSec / Math.max(0.15, clickAt)));
      const ptrX = (1 - moveP) * 95 * s + rad * 0.56;
      const ptrY = (1 - moveP) * 82 * s + rad * 0.52;
      const ptrScale = (isPressed ? 0.86 : 1.0) * s * Math.min(1.5, st.scale * 0.72);
      ctx.save();
      ctx.translate(ptrX, ptrY);
      ctx.scale(ptrScale, ptrScale);
      ctx.shadowColor = "rgba(0,0,0,0.75)";
      ctx.shadowBlur = 8;
      ctx.fillStyle = "#FFFFFF";
      ctx.strokeStyle = "#071014";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 30);
      ctx.lineTo(8, 23);
      ctx.lineTo(14, 34);
      ctx.lineTo(19, 31);
      ctx.lineTo(13, 20);
      ctx.lineTo(23, 19);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "hud-callout") {
      // script MINAMI / SATORU GOJO futuristic beveled cyan HUD dossier box + diagonal leader line
      const boxW = 220 * s * st.scale;
      const boxH = 74 * s * st.scale;
      const drawP = Math.min(1, localSec / 0.28);
      ctx.save();
      ctx.translate(cx, cy);
      // Angled leader line pointing toward character center
      const lx = -boxW * 0.5 - 52 * s * st.scale;
      const ly = boxH * 0.5 + 34 * s * st.scale;
      ctx.strokeStyle = "rgba(124, 232, 255, 0.92)";
      ctx.lineWidth = 1.8 * s;
      ctx.shadowColor = "rgba(62, 224, 255, 0.9)";
      ctx.shadowBlur = 12 * s;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + (-boxW * 0.5 - lx) * drawP, ly + (0 - ly) * drawP);
      ctx.stroke();
      // Anchor target dot
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(lx, ly, 3.5 * s, 0, Math.PI * 2);
      ctx.fill();
      // Beveled HUD wireframe panel
      ctx.transform(1, -0.05, -0.08, 1, 0, 0);
      ctx.fillStyle = "rgba(8, 22, 34, 0.72)";
      ctx.strokeStyle = "rgba(124, 232, 255, 0.88)";
      ctx.beginPath();
      const cut = 12 * s;
      ctx.moveTo(-boxW * 0.5 + cut, -boxH * 0.5);
      ctx.lineTo(boxW * 0.5, -boxH * 0.5);
      ctx.lineTo(boxW * 0.5, boxH * 0.5 - cut);
      ctx.lineTo(boxW * 0.5 - cut, boxH * 0.5);
      ctx.lineTo(-boxW * 0.5, boxH * 0.5);
      ctx.lineTo(-boxW * 0.5, -boxH * 0.5 + cut);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 6 * s;
      ctx.fillStyle = "#e8f8ff";
      ctx.font = `800 ${Math.round(15 * s * st.scale)}px system-ui, sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText((st.labelText || "SUBJECT").toUpperCase().slice(0, 18), -boxW * 0.5 + 14 * s, -boxH * 0.5 + 12 * s);
      ctx.fillStyle = "#7ce8ff";
      ctx.font = `500 ${Math.round(9.5 * s * st.scale)}px monospace`;
      ctx.fillText("STATUS: ACTIVE // TRACK LOCK", -boxW * 0.5 + 14 * s, -boxH * 0.5 + 36 * s);
      ctx.fillStyle = "rgba(124, 232, 255, 0.55)";
      ctx.fillRect(-boxW * 0.5 + 14 * s, -boxH * 0.5 + 54 * s, (boxW - 28 * s) * drawP, 2 * s);
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "gesture-arcs") {
      // rztrc Apothecary Diaries animated glowing thin mint-white trim-path orbital arcs
      ctx.save();
      ctx.translate(cx, cy);
      for (let i = 0; i < 3; i++) {
        const radX = (130 + i * 56) * s * st.scale;
        const radY = (76 + i * 32) * s * st.scale;
        const rot = -0.35 + i * 0.42;
        const head = (localSec * (2.1 + i * 0.55) + i * 2.1) % (Math.PI * 2);
        const span = 1.15 + 0.35 * Math.sin(localSec * 3.0 + i);
        ctx.save();
        ctx.rotate(rot);
        ctx.strokeStyle = i === 1 ? "#62fce3" : "#e8fffb";
        ctx.lineWidth = (2.6 - i * 0.5) * s;
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(98, 252, 227, 0.95)";
        ctx.shadowBlur = 16 * s;
        ctx.beginPath();
        ctx.ellipse(0, 0, radX, radY, 0, head, head + span);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "behind-text") {
      drawBehindText(ctx, st, localSec, width, height);
      ctx.restore();
      continue;
    }

    if (st.kind === "optical-flare") {
      // Eye/Glint point-anchored optical flare: razor-thin full-width cyan anamorphic eye streak for "EYE", star glint otherwise
      const isEyeBeam = st.labelText.toUpperCase() === "EYE";
      const pulse = 0.80 + 0.25 * Math.sin(localSec * 10.0);
      // colorHex re-tints every layer; `white` is how far a layer's core is lifted toward white
      const hex = hexRgb(st.colorHex);
      const tint = (r: number, g: number, b: number, a: number, white = 0) => {
        const c = hex ? hex.map((v) => Math.round(v + (255 - v) * white)) : [r, g, b];
        return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
      };
      ctx.save();
      ctx.translate(cx, cy);
      ctx.globalCompositeOperation = "screen";

      if (isEyeBeam) {
        const env = Math.sin(Math.min(1, localSec / Math.max(0.1, st.durationUs / US_PER_SEC)) * Math.PI);
        const beamW = width * 0.44 * st.scale * (0.65 + 0.35 * env);
        // Wide soft cyan anamorphic glow band across the eyes
        const bandG = ctx.createLinearGradient(-beamW, 0, beamW, 0);
        bandG.addColorStop(0, tint(42, 224, 240, 0));
        bandG.addColorStop(0.28, tint(72, 242, 238, 0.38));
        bandG.addColorStop(0.5, tint(218, 255, 252, 0.82, 0.75));
        bandG.addColorStop(0.72, tint(72, 242, 238, 0.38));
        bandG.addColorStop(1, tint(42, 224, 240, 0));
        ctx.fillStyle = bandG;
        ctx.fillRect(-beamW, -7.5 * s, beamW * 2, 15 * s);
        // Razor-thin luminous white-cyan horizontal core needle
        const coreG = ctx.createLinearGradient(-beamW * 0.88, 0, beamW * 0.88, 0);
        coreG.addColorStop(0, tint(110, 255, 248, 0, 0.35));
        coreG.addColorStop(0.35, tint(180, 255, 252, 0.85, 0.35));
        coreG.addColorStop(0.5, "rgba(255, 255, 255, 1)");
        coreG.addColorStop(0.65, tint(180, 255, 252, 0.85, 0.35));
        coreG.addColorStop(1, tint(110, 255, 248, 0, 0.35));
        ctx.fillStyle = coreG;
        ctx.fillRect(-beamW * 0.88, -1.6 * s, beamW * 1.76, 3.2 * s);
        // Tight tiny specular eye pinpoint
        const pin = ctx.createRadialGradient(0, 0, 1, 0, 0, 26 * s * pulse);
        pin.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        pin.addColorStop(0.35, tint(98, 252, 227, 0.55));
        pin.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = pin;
        ctx.beginPath();
        ctx.arc(0, 0, 26 * s * pulse, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const rCore = 28 * s * st.scale * pulse;
        const halo = ctx.createRadialGradient(0, 0, 1, 0, 0, rCore * 2.2);
        halo.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        halo.addColorStop(0.25, tint(126, 216, 255, 0.72, 0.35));
        halo.addColorStop(0.6, tint(42, 168, 255, 0.2));
        halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, rCore * 2.2, 0, Math.PI * 2);
        ctx.fill();
        const streakW = rCore * 4.4;
        const sg = ctx.createLinearGradient(-streakW, 0, streakW, 0);
        sg.addColorStop(0, tint(126, 216, 255, 0, 0.35));
        sg.addColorStop(0.5, tint(235, 250, 255, 0.95, 0.75));
        sg.addColorStop(1, tint(126, 216, 255, 0, 0.35));
        ctx.fillStyle = sg;
        ctx.fillRect(-streakW, -1.8 * s, streakW * 2, 3.6 * s);
        ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
        ctx.fillRect(-1.2 * s, -rCore * 1.1, 2.4 * s, rCore * 2.2);
      }
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "bokeh-orbs") {
      // rztrc / Zyper multi-depth luminous white-core mint/cyan floating bokeh orbs
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      for (let i = 0; i < 24; i++) {
        const seed = i * 43.17;
        const rad = (10 + (i % 5) * 10) * s * st.scale;
        const px = ((Math.sin(seed) * 0.5 + 0.5) * width + Math.sin(localSec * 0.7 + seed) * 44 * s + width) % width;
        const py = height - ((((Math.cos(seed * 1.4) * 0.5 + 0.5) * height + localSec * (18 + (i % 4) * 14) * s) % (height + 80)) - 40);
        const g = ctx.createRadialGradient(px, py, rad * 0.08, px, py, rad);
        g.addColorStop(0, "rgba(255, 255, 255, 0.82)");
        g.addColorStop(0.45, i % 2 === 0 ? "rgba(98, 252, 227, 0.42)" : "rgba(108, 212, 255, 0.38)");
        g.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "snow-bokeh") {
      // Marin Winter / Neptun multi-depth falling crisp snowflakes + soft bokeh blobs
      const count = 44;
      for (let i = 0; i < count; i++) {
        const seed = i * 97.31;
        const depth = (i % 3) + 1; // 1=far, 2=mid, 3=foreground bokeh
        const speedY = (35 + depth * 32) * s;
        const px = ((Math.sin(seed) * 0.5 + 0.5) * width + Math.sin(localSec * 1.1 + seed) * 28 * depth + localSec * 18 * depth) % (width + 40) - 20;
        const py = (((Math.cos(seed * 1.7) * 0.5 + 0.5) * height + localSec * speedY) % (height + 40)) - 20;
        const rad = (depth === 3 ? 6.5 : depth === 2 ? 3.2 : 1.8) * s * st.scale;
        ctx.save();
        ctx.globalAlpha = Math.min(1, st.opacity * (depth === 3 ? 0.42 : depth === 2 ? 0.72 : 0.85));
        ctx.shadowColor = "rgba(180, 236, 255, 0.85)";
        ctx.shadowBlur = (depth === 3 ? 12 : 4) * s;
        ctx.fillStyle = depth === 3 ? "#D8F4FF" : "#FFFFFF";
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
      continue;
    }

    if (st.kind === "ember-sparks") {
      // Blubz Bleach / Molob rising molten amber/crimson sparks with glowing trails
      const count = 36;
      for (let i = 0; i < count; i++) {
        const seed = i * 61.73;
        const speedY = (55 + (i % 4) * 35) * s;
        const px = ((Math.sin(seed) * 0.5 + 0.5) * width + Math.sin(localSec * 2.2 + seed) * 36 * s + width) % width;
        const py = height - ((((Math.cos(seed * 1.3) * 0.5 + 0.5) * height + localSec * speedY) % (height + 40)) - 20);
        const rad = (1.6 + (i % 3) * 1.4) * s * st.scale;
        const hot = i % 3 === 0;
        ctx.save();
        ctx.shadowColor = hot ? "rgba(255, 196, 64, 0.95)" : "rgba(255, 62, 18, 0.95)";
        ctx.shadowBlur = 10 * s;
        ctx.fillStyle = hot ? "#FFF0B3" : "#FF6418";
        ctx.beginPath();
        ctx.ellipse(px, py, rad * 0.75, rad * 2.1, Math.sin(seed) * 0.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
      continue;
    }

    if (st.kind === "audio-wave") {
      // Marin Interlude glowing horizontal cyan audio spectrum line
      const bars = 48;
      const totalW = width * 0.62 * st.scale;
      const leftX = cx - totalW * 0.5;
      const stepX = totalW / bars;
      ctx.save();
      ctx.strokeStyle = "#48DCFF";
      ctx.lineWidth = 2.6 * s;
      ctx.shadowColor = "rgba(48, 200, 255, 0.95)";
      ctx.shadowBlur = 14 * s;
      ctx.beginPath();
      for (let i = 0; i <= bars; i++) {
        const u = i / bars;
        const env = Math.sin(u * Math.PI);
        const amp =
          (Math.sin(u * 26 + localSec * 9.5) * 0.5 +
            Math.cos(u * 53 - localSec * 14.0) * 0.35 +
            Math.sin(u * 13 + localSec * 5.0) * 0.25) *
          env *
          34 *
          s *
          st.scale;
        const x = leftX + i * stepX;
        const y = cy + amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "music-card") {
      // Kakashi/Itachi 3D tilted translucent music/lyric UI card
      const cardW = 240 * s * st.scale;
      const cardH = 92 * s * st.scale;
      const prog = Math.min(1, localSec / Math.max(1, st.durationUs / US_PER_SEC));
      ctx.save();
      ctx.translate(cx, cy);
      ctx.transform(1, -0.08, -0.14, 1, 0, 0); // subtle 3D perspective skew
      ctx.fillStyle = "rgba(10, 12, 18, 0.78)";
      ctx.strokeStyle = "rgba(254, 31, 32, 0.75)";
      ctx.lineWidth = 1.6 * s;
      ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
      ctx.shadowBlur = 18 * s;
      ctx.beginPath();
      ctx.roundRect(-cardW * 0.5, -cardH * 0.5, cardW, cardH, 10 * s);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;
      // Cover art badge
      const art = 52 * s * st.scale;
      ctx.fillStyle = "#d91618";
      ctx.beginPath();
      ctx.roundRect(-cardW * 0.5 + 14 * s, -art * 0.5, art, art, 6 * s);
      ctx.fill();
      ctx.fillStyle = "#f5f6f8";
      ctx.font = `700 ${Math.round(13 * s * st.scale)}px system-ui, sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(st.labelText.slice(0, 18) || "NOW PLAYING", -cardW * 0.5 + 78 * s, -22 * s);
      ctx.fillStyle = "#b0b7c6";
      ctx.font = `500 ${Math.round(10 * s * st.scale)}px monospace`;
      ctx.fillText("AMV SOUNDTRACK", -cardW * 0.5 + 78 * s, -3 * s);
      // Progress bar
      const barX = -cardW * 0.5 + 78 * s;
      const barW = cardW - 94 * s;
      ctx.fillStyle = "rgba(255,255,255,0.18)";
      ctx.fillRect(barX, 18 * s, barW, 4 * s);
      ctx.fillStyle = "#fe1f20";
      ctx.fillRect(barX, 18 * s, barW * prog, 4 * s);
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "cinema-bars") {
      // 2.35:1 anamorphic letterbox bars, optionally snapping open at snapOpenAtUs
      let open = 0;
      if (st.snapOpenAtUs !== undefined) {
        const since = (timeUs - st.snapOpenAtUs) / US_PER_SEC;
        const squeeze = -0.12 * Math.max(0, Math.min(1, 1 + since / 0.08));
        const p = since <= 0 ? 0 : since >= 0.22 ? 1 : 1 - Math.pow(2, -10 * (since / 0.22));
        open = squeeze * (1 - p) + p;
      }
      const barH = Math.round(height * 0.115 * st.scale * (1 - open));
      ctx.fillStyle = "#050608";
      ctx.fillRect(0, 0, width, barH);
      ctx.fillRect(0, height - barH, width, barH);
      ctx.restore();
      continue;
    }

    if (st.kind === "chrome-star") {
      // Xenoz outro emblem: pure #000000 backdrop + metallic chrome-beveled 5-point star with cyan outer glow
      const p = Math.min(1, localSec / 0.35);
      const expo = p >= 1 ? 1 : 1 - Math.pow(2, -10 * p);
      // Optional solid black outro plate when labelText includes "OUTRO"
      if (st.labelText.toUpperCase().includes("OUTRO")) {
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, width, height);
      }
      // Punch in large (14% height) -> snap cleanly down to 8.8% height along easeOutExpo
      const radius = height * (0.14 - 0.052 * expo) * st.scale;
      const innerR = radius * 0.36;
      const spikes = 5;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.shadowColor = "rgba(64, 180, 255, 0.95)";
      ctx.shadowBlur = (34 - 12 * expo) * s;

      const buildStarPath = (outer: number, inner: number) => {
        ctx.beginPath();
        for (let i = 0; i < spikes * 2; i++) {
          const r = i % 2 === 0 ? outer : inner;
          const ang = (i * Math.PI) / spikes - Math.PI / 2;
          const x = Math.cos(ang) * r;
          const y = Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      };

      buildStarPath(radius, innerR);
      const grad = ctx.createLinearGradient(-radius, -radius, radius, radius);
      grad.addColorStop(0, "#FFFFFF");
      grad.addColorStop(0.28, "#BCEBFF");
      grad.addColorStop(0.5, "#688296");
      grad.addColorStop(0.74, "#EBF7FF");
      grad.addColorStop(1, "#3B5266");
      ctx.fillStyle = grad;
      ctx.fill();

      // Faceted chrome bevel highlights
      ctx.shadowBlur = 0;
      for (let i = 0; i < spikes; i++) {
        const aOuter = ((i * 2) * Math.PI) / spikes - Math.PI / 2;
        const aLeft = ((i * 2 - 1) * Math.PI) / spikes - Math.PI / 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(aOuter) * radius, Math.sin(aOuter) * radius);
        ctx.lineTo(Math.cos(aLeft) * innerR, Math.sin(aLeft) * innerR);
        ctx.closePath();
        ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.42)" : "rgba(18,32,46,0.34)";
        ctx.fill();
      }
      buildStarPath(radius, innerR);
      ctx.lineWidth = 1.6 * s;
      ctx.strokeStyle = "rgba(160, 238, 255, 0.85)";
      ctx.stroke();
      ctx.restore();
      ctx.restore();
      continue;
    }

    if (st.kind === "rec-frame") {
      const m = 28 * s;
      const corner = 26 * s;
      ctx.strokeStyle = "rgba(245, 246, 248, 0.85)";
      ctx.lineWidth = 2.5 * s;
      // 4 viewfinder corner L-brackets
      const corners = [
        [m, m, 1, 1],
        [width - m, m, -1, 1],
        [m, height - m, 1, -1],
        [width - m, height - m, -1, -1],
      ];
      for (const [x, y, dx, dy] of corners) {
        ctx.beginPath();
        ctx.moveTo(x + dx * corner, y);
        ctx.lineTo(x, y);
        ctx.lineTo(x, y + dy * corner);
        ctx.stroke();
      }
      // Blinking REC dot
      const blink = Math.floor(localSec * 2) % 2 === 0;
      if (blink) {
        ctx.fillStyle = "#fe1f20";
        ctx.beginPath();
        ctx.arc(m + 24 * s, m + 22 * s, 7 * s, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#f5f6f8";
      ctx.font = `700 ${Math.round(18 * s)}px monospace`;
      ctx.textBaseline = "middle";
      ctx.fillText(st.labelText || "REC", m + 38 * s, m + 23 * s);
      ctx.textAlign = "right";
      ctx.fillText(formatTimecode(timeUs, fps), width - m - 16 * s, m + 23 * s);
      ctx.restore();
      continue;
    }

    if (st.kind === "viewfinder") {
      const rw = width * 0.36 * st.scale;
      const rh = height * 0.36 * st.scale;
      const x0 = cx - rw * 0.5;
      const y0 = cy - rh * 0.5;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 2 * s;
      const br = 22 * s;
      const pts = [
        [x0, y0, 1, 1],
        [x0 + rw, y0, -1, 1],
        [x0, y0 + rh, 1, -1],
        [x0 + rw, y0 + rh, -1, -1],
      ];
      for (const [x, y, dx, dy] of pts) {
        ctx.beginPath();
        ctx.moveTo(x + dx * br, y);
        ctx.lineTo(x, y);
        ctx.lineTo(x, y + dy * br);
        ctx.stroke();
      }
      // Center crosshair
      ctx.beginPath();
      ctx.moveTo(cx - 10 * s, cy);
      ctx.lineTo(cx + 10 * s, cy);
      ctx.moveTo(cx, cy - 10 * s);
      ctx.lineTo(cx, cy + 10 * s);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    ctx.translate(cx, cy);
    ctx.scale(st.scale * s, st.scale * s);

    if (st.kind === "live-badge") {
      const w = 96;
      const h = 34;
      ctx.fillStyle = "#d91618";
      ctx.beginPath();
      ctx.roundRect(-w * 0.5, -h * 0.5, w, h, 6);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(-w * 0.5 + 18, 0, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "700 16px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(st.labelText || "LIVE", -w * 0.5 + 31, 1);
    } else if (st.kind === "timecode-hud") {
      ctx.fillStyle = "rgba(7, 8, 12, 0.78)";
      ctx.strokeStyle = "rgba(245, 246, 248, 0.25)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-95, -22, 190, 44, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ff5c5d";
      ctx.font = "600 11px monospace";
      ctx.textAlign = "center";
      ctx.fillText(st.labelText || "24FPS RAW", 0, -6);
      ctx.fillStyle = "#f5f6f8";
      ctx.font = "700 15px monospace";
      ctx.fillText(formatTimecode(timeUs, fps), 0, 12);
    } else if (st.kind === "arrow-callout") {
      const bob = Math.sin(localSec * 5) * 6;
      ctx.translate(0, bob);
      ctx.strokeStyle = "#fe1f20";
      ctx.fillStyle = "#fe1f20";
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(42, -32);
      ctx.lineTo(-10, 20);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-18, 28);
      ctx.lineTo(-14, 4);
      ctx.lineTo(6, 22);
      ctx.closePath();
      ctx.fill();
      if (st.labelText) {
        ctx.fillStyle = "#07080c";
        ctx.fillRect(10, -62, Math.max(96, st.labelText.length * 10 + 18), 26);
        ctx.fillStyle = "#f5f6f8";
        ctx.font = "700 14px system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(st.labelText, 18, -49);
      }
    } else if (st.kind === "starburst") {
      const rot = localSec * 0.6;
      ctx.rotate(rot);
      ctx.fillStyle = "#fe1f20";
      ctx.beginPath();
      const spikes = 12;
      for (let i = 0; i < spikes * 2; i++) {
        const rad = i % 2 === 0 ? 48 : 34;
        const a = (i * Math.PI) / spikes;
        const x = Math.cos(a) * rad;
        const y = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.rotate(-rot);
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 16px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(st.labelText || "NEW", 0, 1);
    } else if (st.kind === "subscribe-pill") {
      const pop = 1 + 0.05 * Math.sin(localSec * 4.5);
      ctx.scale(pop, pop);
      const w = 180;
      const h = 44;
      ctx.fillStyle = "#d91618";
      ctx.beginPath();
      ctx.roundRect(-w * 0.5, -h * 0.5, w, h, 22);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 16px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(st.labelText || "SUBSCRIBE", 0, 1);
    }

    ctx.restore();
  }
}
