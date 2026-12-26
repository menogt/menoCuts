import { spline } from "./spline";
import {
  US_PER_SEC,
  type CutMove,
  type CutMoveDirection,
  type CutMoveKind,
  type DraftDocument,
  type VideoSegment,
} from "./types";

const FRAME_SHAPE = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 };

/** Same rule as hitMoves.ts: only mirror edges when the picture fills the frame (never black bars) */
function fillsFrame(draft: DraftDocument, seg: VideoSegment): boolean {
  const material = draft.materials.videos.find((m) => m.id === seg.materialId);
  if (seg.fitMode === "cover" || !material) return true;
  const { left, right, top, bottom } = seg.crop;
  const shape = (material.width * (1 - left - right)) / Math.max(1, material.height * (1 - top - bottom));
  return Math.abs(shape / FRAME_SHAPE[draft.aspectRatio] - 1) < 0.02;
}

/**
 * Cut moves: camera moves on both sides of a V1 cut so the old shot rushes away and the new
 * shot arrives already moving the same way. Evaluated live on top of keyframes, never baked in.
 */

export const CUT_MOVE_KINDS = ["slide", "zoom-through", "spin", "drop-slam", "soft-focus"] as const;
export const CUT_MOVE_DIRECTIONS = ["left", "right", "up", "down", "in", "out"] as const;
export const CUT_MOVE_BLUR = 0.9;
export const DEFAULT_CUT_STRENGTH = 0.6;

/** Allowed directions for each kind; empty list means the kind takes no direction */
export const KIND_DIRECTIONS: Record<CutMoveKind, readonly CutMoveDirection[]> = {
  slide: ["left", "right", "up", "down"],
  "zoom-through": ["in", "out"],
  spin: ["left", "right"],
  "drop-slam": [],
  "soft-focus": [],
};

const f30 = (frame: number) => frame / 30;

/** Measured 30 fps curves stored in seconds (frame / 30). 0 = at rest, 1 = full move. */
const LEAVING_CURVE: number[][] = [
  [f30(-6), 0],
  [f30(-5), 0.03],
  [f30(-4), 0.07],
  [f30(-3), 0.13],
  [f30(-2), 0.24],
  [f30(-1), 0.55],
  [f30(0), 1],
];

const ARRIVING_ZOOM_CURVE: number[][] = [
  [f30(0), 1],
  [f30(1), 0.67],
  [f30(2), 0.48],
  [f30(3), 0.31],
  [f30(4), 0.21],
  [f30(5), 0.15],
  [f30(6), 0.11],
  [f30(7), 0.07],
  [f30(8), 0.03],
  [f30(9), 0],
];

const ARRIVING_TURN_CURVE: number[][] = [
  [f30(0), 1],
  [f30(1), 0.43],
  [f30(2), 0.05],
  [f30(3), 0],
];

/** Drop-slam lands at 1, drops through 0 into one small rebound, and settles by frame 10 */
const DROP_SLAM_ARRIVING_CURVE: number[][] = [
  [f30(0), 1],
  [f30(1), 0.67],
  [f30(2), 0.42],
  [f30(3), 0.22],
  [f30(4), 0.07],
  [f30(5), -0.05],
  [f30(6), -0.11],
  [f30(7), -0.09],
  [f30(8), -0.04],
  [f30(9), -0.01],
  [f30(10), 0],
];

/** Soft-focus blur rises over the last 4 frames (-3..0) and falls over 8 frames (0..7) */
const SOFT_FOCUS_LEAVING_CURVE: number[][] = [
  [f30(-3), 0],
  [f30(-2), 0.15],
  [f30(-1), 0.5],
  [f30(0), 1],
];

const SOFT_FOCUS_ARRIVING_CURVE: number[][] = [
  [f30(0), 1],
  [f30(1), 0.72],
  [f30(2), 0.5],
  [f30(3), 0.33],
  [f30(4), 0.2],
  [f30(5), 0.11],
  [f30(6), 0.04],
  [f30(7), 0],
];

function sampleCurve(curve: number[][], t: number, extrapolateRight = false): number {
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (t <= first[0]) return first[1];
  if (t >= last[0]) {
    if (!extrapolateRight) return last[1];
    const prev = curve[curve.length - 2];
    const slope = (last[1] - prev[1]) / Math.max(1e-6, last[0] - prev[0]);
    // Continue on the exit slope past the last frame so motion blur never drops or streaks back
    return last[1] + Math.min(0.15, t - last[0]) * slope;
  }
  return spline(curve, t)[0];
}

function naturalInSpan(kind: CutMoveKind): number {
  if (kind === "drop-slam") return f30(10);
  if (kind === "soft-focus") return f30(7);
  return f30(9);
}

function naturalOutSpan(kind: CutMoveKind): number {
  return kind === "soft-focus" ? f30(3) : f30(6);
}

/** Blend zooms by their logarithm so growing and shrinking feel equal */
const logZoom = (factor: number, weight: number) => Math.exp(Math.log(factor) * weight);

export interface CutMoveDelta {
  scaleMul: number;
  xOffset: number;
  yOffset: number;
  rotationDeg: number;
  bend: number;
  blur: number;
}

const REST: CutMoveDelta = { scaleMul: 1, xOffset: 0, yOffset: 0, rotationDeg: 0, bend: 0, blur: 0 };

/** Time spans for cutIn and cutOut, shortened proportionally on short clips so they never overlap */
function spansOf(seg: VideoSegment, fps: number) {
  const durSec = Math.max(0, seg.targetRange.durationUs / US_PER_SEC);
  const lastFrameSec = Math.max(0, durSec - 1 / Math.max(1, fps));
  const inNat = seg.cutIn ? naturalInSpan(seg.cutIn.kind) : 0;
  const outNat = seg.cutOut ? naturalOutSpan(seg.cutOut.kind) : 0;
  const total = inNat + outNat;
  if (total <= 0) return { lastFrameSec, inScale: 0, outScale: 0, inDur: 0, outDur: 0 };
  if (lastFrameSec <= 0) return { lastFrameSec: 0, inScale: 0, outScale: 0, inDur: 0, outDur: 0 };
  const fit = total > lastFrameSec ? lastFrameSec / total : 1;
  return {
    lastFrameSec,
    inScale: seg.cutIn ? fit : 0,
    outScale: seg.cutOut ? fit : 0,
    inDur: inNat * fit,
    outDur: outNat * fit,
  };
}

function slideDir(dir: CutMoveDirection | undefined): [number, number] {
  if (dir === "left") return [-1, 0];
  if (dir === "right") return [1, 0];
  if (dir === "up") return [0, -1];
  return [0, 1];
}

function evalIn(move: CutMove, tSec: number, scaleT: number): CutMoveDelta {
  const s = Math.max(0, Math.min(1, move.strength));
  if (s <= 0 || scaleT <= 0 || tSec < -1e-6) return REST;
  const t = Math.max(0, tSec) / scaleT;
  const span = naturalInSpan(move.kind);
  if (t >= span) return REST;

  if (move.kind === "slide") {
    const c = sampleCurve(ARRIVING_ZOOM_CURVE, t);
    const [dx, dy] = slideDir(move.direction);
    // Start on the opposite side and keep moving in the same direction into place
    return { ...REST, xOffset: -dx * 0.45 * s * c, yOffset: -dy * 0.45 * s * c };
  }
  if (move.kind === "zoom-through") {
    const c = sampleCurve(ARRIVING_ZOOM_CURVE, t);
    const factor = move.direction === "out" ? 1.5 : 1 / 1.5;
    return { ...REST, scaleMul: logZoom(factor, s * c) };
  }
  if (move.kind === "spin") {
    const cTurn = sampleCurve(ARRIVING_TURN_CURVE, t);
    const cZoom = sampleCurve(ARRIVING_ZOOM_CURVE, t);
    const sign = move.direction === "left" ? -1 : 1;
    // Start 18 deg behind and keep turning the same way to 0
    return { ...REST, rotationDeg: -sign * 18 * s * cTurn, scaleMul: logZoom(1.12, s * cZoom) };
  }
  if (move.kind === "drop-slam") {
    const c = sampleCurve(DROP_SLAM_ARRIVING_CURVE, t);
    return {
      ...REST,
      scaleMul: logZoom(1.5, s * c),
      yOffset: -0.08 * s * c,
      rotationDeg: 4 * s * c,
      bend: -0.3 * s * c,
    };
  }
  // soft-focus
  const c = sampleCurve(SOFT_FOCUS_ARRIVING_CURVE, t);
  return { ...REST, blur: 14 * s * c };
}

function evalOut(move: CutMove, dtFromLastSec: number, scaleT: number): CutMoveDelta {
  const s = Math.max(0, Math.min(1, move.strength));
  if (s <= 0 || scaleT <= 0) return REST;
  const span = naturalOutSpan(move.kind);
  // Keep extrapolated exit velocity finite even on tiny 2-frame clips
  const t = dtFromLastSec > 0 ? dtFromLastSec / Math.max(0.2, scaleT) : dtFromLastSec / scaleT;
  if (t <= -span) return REST;

  if (move.kind === "slide") {
    const c = sampleCurve(LEAVING_CURVE, t, true);
    const [dx, dy] = slideDir(move.direction);
    return { ...REST, xOffset: dx * 0.35 * s * c, yOffset: dy * 0.35 * s * c };
  }
  if (move.kind === "zoom-through") {
    const c = sampleCurve(LEAVING_CURVE, t, true);
    const factor = move.direction === "out" ? 1 / 1.35 : 1.35;
    return { ...REST, scaleMul: logZoom(factor, s * c) };
  }
  if (move.kind === "spin") {
    const c = sampleCurve(LEAVING_CURVE, t, true);
    const sign = move.direction === "left" ? -1 : 1;
    return { ...REST, rotationDeg: sign * 9 * s * c, scaleMul: logZoom(1.12, s * c) };
  }
  if (move.kind === "drop-slam") {
    const c = sampleCurve(LEAVING_CURVE, t, true);
    return { ...REST, scaleMul: logZoom(1 / 1.15, s * c) };
  }
  // soft-focus: blur stays smooth across shutter close while zoom continues on its slope
  const c = sampleCurve(SOFT_FOCUS_LEAVING_CURVE, t, true);
  return { ...REST, blur: 14 * s * Math.min(1.05, c), scaleMul: logZoom(1.05, s * c) };
}

export const hasCutMoves = (seg: VideoSegment | null | undefined): boolean => Boolean(seg && (seg.cutIn || seg.cutOut));

/** Live camera delta of cutIn and cutOut at playheadUs. Never writes keyframes. */
export function evaluateCutMoves(seg: VideoSegment, playheadUs: number, fps = 30): CutMoveDelta {
  if (!seg.cutIn && !seg.cutOut) return REST;
  const { lastFrameSec, inScale, outScale, inDur, outDur } = spansOf(seg, fps);
  const localSec = (playheadUs - seg.targetRange.startUs) / US_PER_SEC;
  if (seg.cutIn && localSec >= -1e-6 && localSec < inDur) {
    return evalIn(seg.cutIn, localSec, inScale);
  }
  if (seg.cutOut && localSec > lastFrameSec - outDur) {
    return evalOut(seg.cutOut, localSec - lastFrameSec, outScale);
  }
  return REST;
}

/**
 * Effective mirrorEdges at render time without mutating the clip.
 * User-set values always win; otherwise a clip with cut moves mirrors only when it fills the frame.
 */
export function cutMoveMirror(draft: DraftDocument, seg: VideoSegment | null): boolean | undefined {
  if (!seg) return undefined;
  if (seg.mirrorEdges !== undefined) return seg.mirrorEdges;
  if (hasCutMoves(seg)) return fillsFrame(draft, seg);
  return undefined;
}

/** Whether a cut move is active anywhere inside the shutter window starting at playUs */
function cutMoveActiveAt(seg: VideoSegment, playUs: number, fps: number): boolean {
  const { lastFrameSec, inDur, outDur } = spansOf(seg, fps);
  const localSec = (playUs - seg.targetRange.startUs) / US_PER_SEC;
  const windowSec = 1.5 / Math.max(1, fps);
  if (seg.cutIn && localSec < inDur && localSec + windowSec >= 0) return true;
  if (seg.cutOut && localSec + windowSec > lastFrameSec - outDur) return true;
  return false;
}

/**
 * Effective camera motion blur at render time without mutating the clip.
 * A value set by the person always wins; hit moves' default 0.5 yields to 0.9 during a cut move.
 */
export function cutMoveMotionBlur(seg: VideoSegment, playUs: number, fps: number): number {
  if (!hasCutMoves(seg)) return seg.motionBlur ?? 0;
  if (seg.motionBlur !== undefined && !seg.forHits?.motionBlur) return seg.motionBlur;
  if (cutMoveActiveAt(seg, playUs, fps)) return Math.max(seg.motionBlur ?? 0, CUT_MOVE_BLUR);
  return seg.motionBlur ?? 0;
}

/** Validate a stored CutMove object (used by projectFile.ts repairDraft) */
export function isValidCutMove(v: unknown): v is CutMove {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const obj = v as Record<string, unknown>;
  if (typeof obj.kind !== "string" || !(CUT_MOVE_KINDS as readonly string[]).includes(obj.kind)) return false;
  if (typeof obj.strength !== "number" || !Number.isFinite(obj.strength) || obj.strength < 0 || obj.strength > 1) return false;
  const allowed = KIND_DIRECTIONS[obj.kind as CutMoveKind];
  if (allowed.length) {
    if (typeof obj.direction !== "string" || !(allowed as readonly string[]).includes(obj.direction)) return false;
  } else if (obj.direction !== undefined && obj.direction !== null) {
    return false;
  }
  if (obj.focus !== undefined && obj.focus !== null) {
    if (typeof obj.focus !== "object" || Array.isArray(obj.focus)) return false;
    const f = obj.focus as Record<string, unknown>;
    if (typeof f.x !== "number" || typeof f.y !== "number" || !Number.isFinite(f.x) || !Number.isFinite(f.y)) return false;
    if (f.x < 0 || f.x > 1 || f.y < 0 || f.y > 1) return false;
  }
  return true;
}

/* ---------- Editing helpers (used by MCP and tests) ---------- */

export interface CutMoveRequest {
  atSec: number;
  kind: CutMoveKind;
  direction?: CutMoveDirection;
  strength?: number;
}

export interface CutMoveResult {
  draft: DraftDocument;
  added: number;
  removed: number;
  warnings: string[];
}

const secStr = (us: number) => `${Math.round(us / 1000) / 1000}`;

function v1Sorted(draft: DraftDocument): VideoSegment[] {
  return draft.videoSegments
    .filter((s) => s.trackIndex === 0)
    .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
}

const TOUCH_TOL_US = 2000;
const isTouching = (prev: VideoSegment, next: VideoSegment) =>
  Math.abs(prev.targetRange.startUs + prev.targetRange.durationUs - next.targetRange.startUs) <= TOUCH_TOL_US;

function unsupportedReason(seg: VideoSegment): string | null {
  if (seg.cornerPin) return `clip ${seg.id} is a 3D card`;
  if (seg.screen) return `clip ${seg.id} uses a floating screen`;
  if (seg.window) return `clip ${seg.id} uses a split-screen window`;
  if (seg.motionRig) return `clip ${seg.id} already uses a motion rig`;
  return null;
}

/** Remove cut moves on V1 cuts falling in [fromUs, toUs). Default removes all cut moves. */
export function removeCutMoves(draft: DraftDocument, fromUs = 0, toUs = Infinity): { draft: DraftDocument; removed: number } {
  const next = structuredClone(draft);
  const all = fromUs <= 0 && toUs === Infinity;
  let removed = 0;
  for (const seg of next.videoSegments) {
    if (seg.trackIndex !== 0) continue;
    const start = seg.targetRange.startUs;
    const end = start + seg.targetRange.durationUs;
    if (seg.cutIn && (all || (start >= fromUs - TOUCH_TOL_US && start < toUs))) {
      delete seg.cutIn;
      removed++;
    }
    if (seg.cutOut && (all || (end >= fromUs - TOUCH_TOL_US && end < toUs))) {
      delete seg.cutOut;
      removed++;
    }
  }
  return { draft: next, removed };
}

/**
 * Apply cut moves to touching V1 cuts. Validates transitions, gaps, unsupported clip types,
 * direction, the 40% cut limit, and the 2 drop-slam per 30s limit. Returns warnings for
 * repeated kind+direction on neighbouring cuts.
 */
export function applyCutMoves(
  draft: DraftDocument,
  cuts: CutMoveRequest[],
  remove?: { fromUs?: number; toUs?: number }
): CutMoveResult {
  const base = remove ? removeCutMoves(draft, remove.fromUs ?? 0, remove.toUs ?? Infinity) : { draft: structuredClone(draft), removed: 0 };
  const next = base.draft;
  if (!cuts.length) return { draft: next, added: 0, removed: base.removed, warnings: [] };

  const v1 = v1Sorted(next);
  if (v1.length < 2) throw new Error("A cut move needs at least two V1 clips that touch.");

  const tolUs = Math.round((2 * US_PER_SEC) / Math.max(1, next.fps)) + 1000;
  const pairs = v1.slice(1).map((right, i) => ({
    index: i,
    left: v1[i],
    right,
    cutUs: right.targetRange.startUs,
    touching: isTouching(v1[i], right),
  }));

  const seen = new Set<number>();
  for (const req of cuts) {
    const allowed = KIND_DIRECTIONS[req.kind];
    if (allowed.length) {
      if (!req.direction || !allowed.includes(req.direction)) {
        throw new Error(`Cut move "${req.kind}" at ${req.atSec} s needs direction: ${allowed.join(", ")}.`);
      }
    } else if (req.direction !== undefined) {
      throw new Error(`Cut move "${req.kind}" at ${req.atSec} s takes no direction.`);
    }
    const strength = req.strength ?? DEFAULT_CUT_STRENGTH;
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
      throw new Error(`Strength at ${req.atSec} s must be between 0 and 1.`);
    }

    const reqUs = Math.round(req.atSec * US_PER_SEC);
    const nearest = pairs
      .map((p) => ({ p, dist: Math.abs(p.cutUs - reqUs) }))
      .sort((a, b) => a.dist - b.dist)[0];

    if (!nearest || nearest.dist > tolUs) {
      // Check if they pointed at the end edge of a clip facing a black gap
      const gapEdge = pairs.find((p) => !p.touching && Math.abs(p.left.targetRange.startUs + p.left.targetRange.durationUs - reqUs) <= tolUs);
      if (gapEdge) {
        throw new Error(`There is a gap before clip ${gapEdge.right.id} at ${secStr(gapEdge.cutUs)} s. Cut moves need two V1 clips that touch.`);
      }
      const near = pairs
        .filter((p) => p.touching)
        .sort((a, b) => Math.abs(a.cutUs - reqUs) - Math.abs(b.cutUs - reqUs))
        .slice(0, 4)
        .map((p) => `${secStr(p.cutUs)}s`);
      throw new Error(`No V1 cut within 2 frames of ${req.atSec} s.${near.length ? ` Nearest cuts: ${near.join(", ")}.` : ""}`);
    }

    const { p } = nearest;
    if (!p.touching) {
      throw new Error(`There is a gap before clip ${p.right.id} at ${secStr(p.cutUs)} s. Cut moves need two V1 clips that touch.`);
    }
    if (seen.has(p.index)) {
      throw new Error(`Two cut moves in this call match the same cut at ${secStr(p.cutUs)} s.`);
    }
    seen.add(p.index);

    if (p.right.transitionIn.kind !== "none") {
      throw new Error(`Cut at ${secStr(p.cutUs)} s already has a "${p.right.transitionIn.kind}" transition. Remove the transition before adding a cut move.`);
    }
    const badLeft = unsupportedReason(p.left);
    if (badLeft) throw new Error(`Cannot put a cut move at ${secStr(p.cutUs)} s because ${badLeft}.`);
    const badRight = unsupportedReason(p.right);
    if (badRight) throw new Error(`Cannot put a cut move at ${secStr(p.cutUs)} s because ${badRight}.`);

    const move: CutMove = { kind: req.kind, strength, ...(req.direction ? { direction: req.direction } : {}) };
    p.left.cutOut = { ...move };
    p.right.cutIn = { ...move };
  }

  // Enforce limits over the whole V1 timeline
  const totalCuts = pairs.length;
  const activeCuts = pairs.filter((p) => p.touching && (p.left.cutOut || p.right.cutIn));
  const maxAllowed = totalCuts <= 2 ? 1 : Math.floor(totalCuts * 0.4);
  if (activeCuts.length > maxAllowed) {
    const pct = Math.round((activeCuts.length / totalCuts) * 100);
    const excess = activeCuts.length - maxAllowed;
    throw new Error(
      `Too many cut moves: ${activeCuts.length} of ${totalCuts} V1 cuts (${pct}%). Keep cut moves at or below 40% (aim for about 1 cut in 3): take out at least ${excess} cut move${excess > 1 ? "s" : ""} (at most ${maxAllowed} allowed).`
    );
  }

  const slams = activeCuts
    .filter((p) => (p.right.cutIn?.kind ?? p.left.cutOut?.kind) === "drop-slam")
    .map((p) => p.cutUs)
    .sort((a, b) => a - b);
  for (let i = 0; i + 2 < slams.length; i++) {
    if (slams[i + 2] - slams[i] < 30 * US_PER_SEC) {
      const times = [slams[i], slams[i + 1], slams[i + 2]].map((t) => `${secStr(t)}s`).join(", ");
      throw new Error(
        `Too many drop-slam cut moves: 3 within 30 seconds (${times}). Keep at most 2 drop-slam per 30 seconds: take out at least 1 of them.`
      );
    }
  }

  // Warn without refusing when two neighbouring cuts use the same kind and direction
  const warnings: string[] = [];
  for (let i = 1; i < pairs.length; i++) {
    const a = pairs[i - 1];
    const b = pairs[i];
    const moveA = a.right.cutIn ?? a.left.cutOut;
    const moveB = b.right.cutIn ?? b.left.cutOut;
    if (moveA && moveB && moveA.kind === moveB.kind && moveA.direction === moveB.direction) {
      const label = moveA.direction ? `${moveA.kind} ${moveA.direction}` : moveA.kind;
      warnings.push(`Neighbouring cuts at ${secStr(a.cutUs)} s and ${secStr(b.cutUs)} s both use ${label}. Vary the kind or direction.`);
    }
  }

  return { draft: next, added: cuts.length, removed: base.removed, warnings };
}
