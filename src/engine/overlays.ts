import {
  formatTimecode,
  US_PER_SEC,
  type SpeedCurvePreset,
  type StickerKind,
  type StickerOverlay,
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
  { kind: "gesture-arcs", name: "Trim-Path Gesture Arcs", category: "AMV", defaultLabel: "ARCS", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "optical-flare", name: "Point Star Optical Flare", category: "Light", defaultLabel: "SNAP", defaultX: 52, defaultY: 46, defaultScale: 1 },
  { kind: "bokeh-orbs", name: "Luminous Mint Bokeh Orbs", category: "Atmosphere", defaultLabel: "BOKEH", defaultX: 50, defaultY: 50, defaultScale: 1 },
  { kind: "cursor-like", name: "Cursor Thumbs-Up Click", category: "AMV", defaultLabel: "LIKE", defaultX: 66, defaultY: 44, defaultScale: 1 },
];

export const SPEED_CURVE_LABELS: Array<{ id: SpeedCurvePreset; label: string; desc: string }> = [
  { id: "none", label: "Normal", desc: "Constant speed" },
  { id: "xenoz-twixtor", label: "Xenoz Velocity", desc: "2.2x slam -> 0.42x slow-mo pose -> 2.1x whip" },
  { id: "slam-coast", label: "Slam & Coast", desc: "EaseOutExpo entry punch into smooth drift" },
  { id: "montage", label: "Montage", desc: "Fast start, slow beat middle, fast exit" },
  { id: "hero", label: "Hero Moment", desc: "Normal -> dramatic slow-mo peak -> normal" },
  { id: "bullet", label: "Bullet Time", desc: "Ultra-slow drop in middle" },
  { id: "flash-in", label: "Flash In", desc: "Fast ramp-in settling to normal" },
  { id: "flash-out", label: "Flash Out", desc: "Normal accelerating fast into cut" },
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

export interface EvaluatedTransform {
  scale: number;
  xOffset: number;
  yOffset: number;
  rotationDeg: number;
  opacity: number;
}

/**
 * Evaluate transform for a clip at playheadUs by combining:
 * 1) Keyframe interpolation (if keyframes exist) OR static clip properties
 * 2) Clip In / Out animation offsets
 */
export function evaluateSegmentTransform(
  seg: VideoSegment,
  playheadUs: number
): EvaluatedTransform {
  const localUs = Math.max(0, playheadUs - seg.targetRange.startUs);
  const durUs = Math.max(1, seg.targetRange.durationUs);

  let scale = seg.scale ?? 1;
  let xOffset = seg.xOffset ?? 0;
  let yOffset = seg.yOffset ?? 0;
  let rotationDeg = seg.rotationDeg ?? 0;
  let opacity = seg.opacity ?? 1;

  // 1. Keyframe interpolation
  if (seg.keyframes && seg.keyframes.length > 0) {
    const sorted = [...seg.keyframes].sort((a, b) => a.offsetUs - b.offsetUs);
    if (localUs <= sorted[0].offsetUs) {
      ({ scale, xOffset, yOffset, rotationDeg, opacity } = sorted[0]);
    } else if (localUs >= sorted[sorted.length - 1].offsetUs) {
      ({ scale, xOffset, yOffset, rotationDeg, opacity } = sorted[sorted.length - 1]);
    } else {
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (localUs >= a.offsetUs && localUs <= b.offsetUs) {
          const t = smoothstep((localUs - a.offsetUs) / Math.max(1, b.offsetUs - a.offsetUs));
          scale = a.scale + (b.scale - a.scale) * t;
          xOffset = a.xOffset + (b.xOffset - a.xOffset) * t;
          yOffset = a.yOffset + (b.yOffset - a.yOffset) * t;
          rotationDeg = a.rotationDeg + (b.rotationDeg - a.rotationDeg) * t;
          opacity = a.opacity + (b.opacity - a.opacity) * t;
          break;
        }
      }
    }
  }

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

  return {
    scale: Math.max(0.05, scale),
    xOffset,
    yOffset,
    rotationDeg,
    opacity: Math.max(0, Math.min(1, opacity)),
  };
}

/**
 * Evaluate CapCut-style Speed Curves (returns effective source time in seconds + instantaneous rate).
 */
export function evaluateSpeedCurve(
  seg: VideoSegment,
  playheadUs: number
): { sourceSec: number; instantaneousRate: number } {
  const localUs = Math.max(0, playheadUs - seg.targetRange.startUs);
  const durUs = Math.max(1, seg.targetRange.durationUs);
  const u = Math.max(0, Math.min(1, localUs / durUs));
  const baseSpeed = Math.max(0.25, seg.speed || 1);

  if (!seg.speedCurve || seg.speedCurve === "none") {
    return {
      sourceSec: (seg.sourceRange.startUs + localUs * baseSpeed) / US_PER_SEC,
      instantaneousRate: baseSpeed,
    };
  }

  // Normalized monotone warped progress w(u) in [0..1] + derivative w'(u)
  let w = u;
  let dw = 1;
  if (seg.speedCurve === "xenoz-twixtor") {
    // Aggressive fast-slow-fast AMV velocity graph (steep cut spikes + crisp slow-mo pose hold)
    w = u + 0.24 * Math.sin(2 * Math.PI * u) * (1 - 0.25 * Math.sin(Math.PI * u));
    w = Math.max(0, Math.min(1, w));
    dw = 1 + 0.24 * 2 * Math.PI * Math.cos(2 * Math.PI * u);
  } else if (seg.speedCurve === "slam-coast") {
    // EaseOutExpo arrival velocity into smooth slow drift
    w = 1 - Math.pow(1 - u, 2.45);
    dw = 2.45 * Math.pow(Math.max(0.04, 1 - u), 1.45);
  } else if (seg.speedCurve === "montage") {
    // Fast start, slow mid, fast end
    w = u + 0.16 * Math.sin(2 * Math.PI * u);
    dw = 1 + 0.16 * 2 * Math.PI * Math.cos(2 * Math.PI * u);
  } else if (seg.speedCurve === "hero") {
    // Smooth slow-mo dip in middle
    w = u - 0.12 * Math.sin(2 * Math.PI * u);
    dw = 1 - 0.12 * 2 * Math.PI * Math.cos(2 * Math.PI * u);
  } else if (seg.speedCurve === "bullet") {
    w = u - 0.145 * Math.sin(2 * Math.PI * u);
    dw = 1 - 0.145 * 2 * Math.PI * Math.cos(2 * Math.PI * u);
  } else if (seg.speedCurve === "flash-in") {
    w = 1 - Math.pow(1 - u, 1.85);
    dw = 1.85 * Math.pow(Math.max(0.05, 1 - u), 0.85);
  } else if (seg.speedCurve === "flash-out") {
    w = Math.pow(u, 1.85);
    dw = 1.85 * Math.pow(Math.max(0.05, u), 0.85);
  }

  const warpedSourceUs = seg.sourceRange.startUs + w * seg.sourceRange.durationUs;
  return {
    sourceSec: Math.max(0, warpedSourceUs / US_PER_SEC),
    instantaneousRate: Math.max(0.25, Math.min(4, baseSpeed * Math.max(0.25, dw))),
  };
}

/** Render CapCut-style Motion Stickers & Framing Overlays onto Canvas2D */
export function renderStickers(
  ctx: CanvasRenderingContext2D,
  stickers: StickerOverlay[],
  timeUs: number,
  fps: number,
  width: number,
  height: number
): void {
  const s = height / 720;

  for (const st of stickers) {
    if (timeUs < st.startUs || timeUs > st.startUs + st.durationUs) continue;
    const localSec = (timeUs - st.startUs) / US_PER_SEC;
    const cx = (st.xPercent / 100) * width;
    const cy = (st.yPercent / 100) * height;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, st.opacity));

    if (st.kind === "cursor-like") {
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

    if (st.kind === "optical-flare") {
      // Eye/Glint point-anchored optical flare: razor-thin full-width cyan anamorphic eye streak for "EYE", star glint otherwise
      const isEyeBeam = st.labelText.toUpperCase() === "EYE";
      const pulse = 0.80 + 0.25 * Math.sin(localSec * 10.0);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.globalCompositeOperation = "screen";

      if (isEyeBeam) {
        const env = Math.sin(Math.min(1, localSec / Math.max(0.1, st.durationUs / US_PER_SEC)) * Math.PI);
        const beamW = width * 0.44 * st.scale * (0.65 + 0.35 * env);
        // Wide soft cyan anamorphic glow band across the eyes
        const bandG = ctx.createLinearGradient(-beamW, 0, beamW, 0);
        bandG.addColorStop(0, "rgba(42, 224, 240, 0)");
        bandG.addColorStop(0.28, "rgba(72, 242, 238, 0.38)");
        bandG.addColorStop(0.5, "rgba(218, 255, 252, 0.82)");
        bandG.addColorStop(0.72, "rgba(72, 242, 238, 0.38)");
        bandG.addColorStop(1, "rgba(42, 224, 240, 0)");
        ctx.fillStyle = bandG;
        ctx.fillRect(-beamW, -7.5 * s, beamW * 2, 15 * s);
        // Razor-thin luminous white-cyan horizontal core needle
        const coreG = ctx.createLinearGradient(-beamW * 0.88, 0, beamW * 0.88, 0);
        coreG.addColorStop(0, "rgba(110, 255, 248, 0)");
        coreG.addColorStop(0.35, "rgba(180, 255, 252, 0.85)");
        coreG.addColorStop(0.5, "rgba(255, 255, 255, 1)");
        coreG.addColorStop(0.65, "rgba(180, 255, 252, 0.85)");
        coreG.addColorStop(1, "rgba(110, 255, 248, 0)");
        ctx.fillStyle = coreG;
        ctx.fillRect(-beamW * 0.88, -1.6 * s, beamW * 1.76, 3.2 * s);
        // Tight tiny specular eye pinpoint
        const pin = ctx.createRadialGradient(0, 0, 1, 0, 0, 26 * s * pulse);
        pin.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        pin.addColorStop(0.35, "rgba(98, 252, 227, 0.55)");
        pin.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = pin;
        ctx.beginPath();
        ctx.arc(0, 0, 26 * s * pulse, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const rCore = 28 * s * st.scale * pulse;
        const halo = ctx.createRadialGradient(0, 0, 1, 0, 0, rCore * 2.2);
        halo.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        halo.addColorStop(0.25, "rgba(126, 216, 255, 0.72)");
        halo.addColorStop(0.6, "rgba(42, 168, 255, 0.2)");
        halo.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 0, rCore * 2.2, 0, Math.PI * 2);
        ctx.fill();
        const streakW = rCore * 4.4;
        const sg = ctx.createLinearGradient(-streakW, 0, streakW, 0);
        sg.addColorStop(0, "rgba(126, 216, 255, 0)");
        sg.addColorStop(0.5, "rgba(235, 250, 255, 0.95)");
        sg.addColorStop(1, "rgba(126, 216, 255, 0)");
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
      // 2.35:1 anamorphic letterbox bars
      const barH = Math.round(height * 0.115 * st.scale);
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
