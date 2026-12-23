import { US_PER_SEC, type MotionRigSpec, type VideoSegment } from "./types";

/**
 * Clean-room Dual-Null AMV Motion Rig & Velocity-Linked Blur Engine.
 * Implements Gio AMV, Koki, Lynt Edits, Wizzy AE, Mello, and Ryzen DFM techniques:
 * - Separate Null 1 (Incoming ease-out, starting 1 frame before cut) & Null 2 (Outgoing ease-in)
 * - Focal Anchor Point scaling (no slow Z-axis 3D drift)
 * - Phase-quadrature Circular X/Y Position Shake (Y peaks at X/beat midpoints -> elliptical path)
 * - Flow-matched damped Rotation Swing (+deg -> -deg -> 0) + Secondary Scale drift (zero dead frames)
 * - Centered finite-difference instantaneous velocity vector (vx, vy, vScale, vRot) driving GPU velocity blur
 */

export interface EvaluatedMotionRig {
  /** Additive X offset in normalized screen units */
  dx: number;
  /** Additive Y offset in normalized screen units */
  dy: number;
  /** Multiplicative scale factor (1.0 = neutral) */
  scaleMul: number;
  /** Additive rotation in degrees */
  rotDeg: number;
  /** Focal anchor point (0..1, default 0.5, 0.5) */
  anchorX: number;
  anchorY: number;
  /** Instantaneous velocities for GPU velocity-linked motion blur (screen-widths/sec, rad/sec) */
  vx: number;
  vy: number;
  vScale: number;
  vRot: number;
}

/** Faster oscillation reads as jitter rather than camera weight */
const MAX_SHAKE_HZ = 2.2;

const NEUTRAL_RIG: EvaluatedMotionRig = {
  dx: 0,
  dy: 0,
  scaleMul: 1,
  rotDeg: 0,
  anchorX: 0.5,
  anchorY: 0.5,
  vx: 0,
  vy: 0,
  vScale: 0,
  vRot: 0,
};

/** Steep Value-Graph Ease-Out (fast snap out of cut, silky flat settle) */
function valueEaseOut(t: number, power = 4.2): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - u, power);
}

/** Steep Value-Graph Ease-In (flat mid-clip, accelerating hard into next cut) */
function valueEaseIn(t: number, power = 3.8): number {
  const u = Math.max(0, Math.min(1, t));
  return Math.pow(u, power);
}

/** Smooth asymmetric wave easing negative peaks slightly softer (Gio AMV alternating bounce rule) */
function easedSwingWave(phase: number): number {
  const s = Math.sin(phase);
  // Ease negative troughs gently for organic bounce
  return s < 0 ? -Math.pow(-s, 1.28) : Math.pow(s, 0.92);
}

function sampleMotionRigRaw(
  rig: MotionRigSpec,
  localSec: number,
  durSec: number
): { dx: number; dy: number; scaleMul: number; rotDeg: number } {
  const u = Math.max(0, Math.min(1, localSec / Math.max(0.05, durSec)));
  const dir = rig.flowDir ?? 1;
  let dx = 0;
  let dy = 0;
  let scaleMul = 1;
  let rotDeg = 0;

  // --- NULL 1: Incoming Ease-Out from Cut (starts 1 frame = 0.033s BEFORE cut so zero dead frame!) ---
  const inDur = Math.min(durSec * 0.65, Math.max(0.14, rig.inDurSec ?? 0.36));
  const inT = (localSec + 0.033) / inDur;
  if (rig.inPreset !== "none" && inT < 1) {
    const rem = 1 - valueEaseOut(inT, 4.4);
    if (rig.inPreset === "zoom-in-settle") {
      scaleMul *= 1 + rem * 0.42;
      rotDeg += rem * 2.4 * dir;
    } else if (rig.inPreset === "zoom-out-settle") {
      scaleMul *= 1 - rem * 0.24;
      rotDeg -= rem * 2.2 * dir;
    } else if (rig.inPreset === "slide-left") {
      dx += rem * 0.19;
      rotDeg += rem * 3.2;
    } else if (rig.inPreset === "slide-right") {
      dx -= rem * 0.19;
      rotDeg -= rem * 3.2;
    } else if (rig.inPreset === "slide-up") {
      dy += rem * 0.16;
      scaleMul *= 1 + rem * 0.14;
    } else if (rig.inPreset === "fisheye-pop") {
      scaleMul *= 1 + rem * 0.68;
    }
  }

  // --- NULL 2: Outgoing Ease-In toward Next Cut (accelerates seamlessly into next clip!) ---
  const outDur = Math.min(durSec * 0.55, Math.max(0.14, rig.outDurSec ?? 0.30));
  const timeBeforeEnd = durSec - localSec;
  if (rig.outPreset !== "none" && timeBeforeEnd < outDur) {
    const outP = valueEaseIn(1 - timeBeforeEnd / outDur, 3.8);
    if (rig.outPreset === "zoom-out-suction") {
      scaleMul *= 1 - outP * 0.32;
      rotDeg -= outP * 2.5 * dir;
    } else if (rig.outPreset === "zoom-in-push") {
      scaleMul *= 1 + outP * 0.36;
      rotDeg += outP * 2.2 * dir;
    } else if (rig.outPreset === "slide-left") {
      dx -= outP * 0.18;
      rotDeg -= outP * 3.0;
    } else if (rig.outPreset === "slide-right") {
      dx += outP * 0.18;
      rotDeg += outP * 3.0;
    } else if (rig.outPreset === "slide-up") {
      dy -= outP * 0.15;
    }
  }

  // --- NULL 3: Secondary Continuous Scale Drift + Circular X/Y Position Shake + Flow-Matched Swing ---
  // Secondary scale (Gio AMV: e.g. 1.07 -> 1.00 across clip so frame never feels dead or stiff)
  const secAmt = rig.secondaryScale ?? 0;
  if (Math.abs(secAmt) > 0.001) {
    scaleMul *= 1 + secAmt * (1 - valueEaseOut(u, 1.8));
  }

  // Circular / Elliptical X/Y Position Shake (Gio AMV & Wizzy AE Midpoint Offset Trick):
  // X matches entry direction with 4-frame (~0.133s) impact onset; Y is 90 deg phase-shifted to beat midpoints!
  const circAmt = rig.circularShake ?? 0;
  if (circAmt > 0.001) {
    const decay = Math.exp(-localSec * 2.6) * (1 - 0.55 * u);
    const omega = Math.min(MAX_SHAKE_HZ, rig.swingFreqHz ?? 1.75) * Math.PI * 2;
    const tShift = Math.max(0, localSec - 0.04);
    // X peaks first in entry direction; Y peaks at exact midpoint (PI/2 offset) and inverted -> elliptical path!
    const xOrbit = Math.sin(tShift * omega) * dir;
    const yOrbit = -Math.cos(tShift * omega) * 0.72;
    dx += xOrbit * circAmt * 0.028 * decay;
    dy += yOrbit * circAmt * 0.024 * decay;
  }

  // Flow-Matched Dynamic Swing (Mello + Gio AMV alternating damped rotation: +deg -> -deg -> +deg -> 0)
  const swingDeg = rig.swingDeg ?? 0;
  if (swingDeg > 0.01) {
    const decay = Math.exp(-localSec * 1.45) * (1 - 0.35 * u);
    const omega = Math.min(MAX_SHAKE_HZ, rig.swingFreqHz ?? 1.15) * Math.PI * 2;
    rotDeg += easedSwingWave(localSec * omega + 0.35) * swingDeg * dir * decay;
  }

  return { dx, dy, scaleMul: Math.max(0.25, scaleMul), rotDeg };
}

/**
 * Evaluate the complete 3-Null AMV Motion Rig at `playheadUs` plus its exact instantaneous
 * derivative velocity vector `(vx, vy, vScale, vRot)` for velocity-linked GPU motion blur.
 */
export function evaluateMotionRig(
  seg: VideoSegment,
  playheadUs: number
): EvaluatedMotionRig {
  const rig = seg.motionRig;
  if (!rig) return NEUTRAL_RIG;

  const durSec = Math.max(0.05, seg.targetRange.durationUs / US_PER_SEC);
  const localSec = Math.max(0, Math.min(durSec, (playheadUs - seg.targetRange.startUs) / US_PER_SEC));
  const dt = 0.016; // ~half-frame centered finite difference

  const cur = sampleMotionRigRaw(rig, localSec, durSec);
  const prev = sampleMotionRigRaw(rig, Math.max(0, localSec - dt), durSec);
  const next = sampleMotionRigRaw(rig, Math.min(durSec, localSec + dt), durSec);
  const span = Math.max(0.008, Math.min(durSec, localSec + dt) - Math.max(0, localSec - dt));

  const blurGain = rig.velocityBlur ?? 1.0;

  return {
    dx: cur.dx,
    dy: cur.dy,
    scaleMul: cur.scaleMul,
    rotDeg: cur.rotDeg,
    anchorX: rig.anchorX ?? 0.5,
    anchorY: rig.anchorY ?? 0.5,
    vx: ((next.dx - prev.dx) / span) * blurGain,
    vy: ((next.dy - prev.dy) / span) * blurGain,
    vScale: ((next.scaleMul - prev.scaleMul) / span) * blurGain,
    vRot: (((next.rotDeg - prev.rotDeg) * Math.PI) / 180 / span) * blurGain,
  };
}
