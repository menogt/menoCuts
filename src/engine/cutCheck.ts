import { frameGeometry, hasCutMoves } from "./cutMoves";
import { frameUs, HIT_ID } from "./hitMoves";
import { evaluateMotionRig } from "./motionRig";
import { followedCamera } from "./musicFollow";
import { timelineMusic } from "./musicSync";
import { evaluateSegmentTransform } from "./overlays";
import { US_PER_SEC, type DraftDocument, type VideoSegment } from "./types";

/**
 * Browser-free measurement of cut timing, camera continuity across cuts, and whole-edit jitter.
 * Used by the read-only `check_cuts` MCP tool and calibrated against our clean remakes.
 */

export type CutKind = "plain" | "cut move" | "transition" | "hit";

export interface CutBeatOffset {
  /** Absolute distance in frames (rounded to 0.1) */
  frames: number;
  /** Signed frames: negative = early (before beat/hit), positive = late (after beat/hit) */
  signed_frames: number;
  relation: "on" | "early" | "late";
  target: "drop" | "beat" | "kick" | "snare" | "hat";
}

export interface CutMetrics {
  at: number;
  atUs: number;
  left_id: string;
  right_id: string;
  kind: CutKind;
  beat?: CutBeatOffset;
  /** Camera speed just before the cut (per 30fps-frame equivalent) */
  speed_before: number;
  /** Camera speed just after the cut (per 30fps-frame equivalent) */
  speed_after: number;
  /** True when both sides move in the same direction, false when opposite, null when one/both are still */
  same_direction: boolean | null;
  /** Internal priority score used to pick the 6 cuts most likely to be weak */
  weakness: number;
}

export interface CutFinding {
  weight: number;
  at?: number;
  message: string;
}

export interface CutCheckReport {
  total_cuts: number;
  jitter_per_sec: number;
  findings: CutFinding[];
  cuts: CutMetrics[];
}

export interface CutSheetCellSpec {
  label: string;
  timeSec: number;
}

const JITTER_EPS = 0.01;
const JITTER_WARN_RATE = 12;
const MOVE_MIN = 0.015;
const STRONG_MOVE_MIN = 0.03;
const REAL_SHOT_US = 150_000;
const TOUCH_TOL_US = 2000;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const secStr = (us: number) => (us / US_PER_SEC).toFixed(2).replace(/\.?0+$/, (m) => (m.startsWith(".") ? ".0" : ""));

interface PoseVec {
  x: number;
  y: number;
  s: number;
  r: number;
  b: number;
}

function poseOf(draft: DraftDocument, seg: VideoSegment, us: number, fps: number): PoseVec {
  const t = followedCamera(draft, seg, evaluateSegmentTransform(seg, us, fps, frameGeometry(draft, seg)), us);
  const rig = evaluateMotionRig(seg, us);
  return {
    x: t.xOffset + (rig?.dx ?? 0),
    y: t.yOffset + (rig?.dy ?? 0),
    s: Math.log(Math.max(0.05, t.scale * (rig?.scaleMul ?? 1))),
    r: (t.rotationDeg + (rig?.rotDeg ?? 0)) / 90,
    b: t.blur / 40,
  };
}

/** Whole-edit camera jitter: direction changes per second at 30 Hz, ignoring tiny movements <= JITTER_EPS */
function measureJitter(draft: DraftDocument, v1: VideoSegment[], fps: number): number {
  const stepUs = US_PER_SEC / 30;
  let flips = 0;
  let activeSec = 0;
  for (const seg of v1) {
    const startUs = seg.targetRange.startUs;
    const endUs = startUs + seg.targetRange.durationUs;
    activeSec += seg.targetRange.durationUs / US_PER_SEC;
    const lastSign = { x: 0, y: 0, s: 0, r: 0 };
    let prev: PoseVec | null = null;
    for (let us = startUs; us < endUs - 1000; us += stepUs) {
      const cur = poseOf(draft, seg, Math.round(us), fps);
      if (prev) {
        for (const k of ["x", "y", "s", "r"] as const) {
          const dv = cur[k] - prev[k];
          if (Math.abs(dv) > JITTER_EPS) {
            const sgn = dv > 0 ? 1 : -1;
            if (lastSign[k] && lastSign[k] !== sgn) flips++;
            lastSign[k] = sgn;
          }
        }
      }
      prev = cur;
    }
  }
  const durSec = Math.max(0.5, activeSec || draft.durationUs / US_PER_SEC);
  return r1(flips / durSec);
}

function hasHitAtCut(draft: DraftDocument, right: VideoSegment, cutUs: number, dtUs: number): boolean {
  if (right.keyframes.some((k) => k.hit && Math.abs(k.offsetUs) <= 2.5 * dtUs)) return true;
  return draft.effects.some((fx) => fx.id.startsWith(HIT_ID) && Math.abs(fx.startUs - cutUs) <= 2.5 * dtUs);
}

function cutKindOf(draft: DraftDocument, left: VideoSegment, right: VideoSegment, cutUs: number, dtUs: number): CutKind {
  if (right.transitionIn.kind !== "none") return "transition";
  if (hasCutMoves(left) && left.cutOut) return "cut move";
  if (hasCutMoves(right) && right.cutIn) return "cut move";
  if (hasHitAtCut(draft, right, cutUs, dtUs)) return "hit";
  return "plain";
}

function hasAccentCovering(draft: DraftDocument, cutUs: number, dtUs: number): boolean {
  return draft.effects.some(
    (e) =>
      e.enabled !== false &&
      e.durationUs <= 1.2 * US_PER_SEC &&
      e.startUs <= cutUs + 2 * dtUs &&
      e.startUs + e.durationUs >= cutUs - dtUs
  );
}

/** Measure every V1 cut and whole-edit jitter without a browser */
export function analyzeCuts(draft: DraftDocument): CutCheckReport {
  const fps = Math.max(1, draft.fps || 30);
  const dtUs = US_PER_SEC / fps;
  const v1 = draft.videoSegments
    .filter((s) => s.trackIndex === 0)
    .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);

  const jitter = measureJitter(draft, v1, fps);
  const findings: CutFinding[] = [];
  if (jitter > JITTER_WARN_RATE) {
    findings.push({
      weight: jitter > 25 ? 10 : 7,
      message: `The camera is jittery (${jitter.toFixed(1)} direction changes a second). Use fewer keyframes and smooth curves.`,
    });
  }

  const music = draft.audioSegments.length ? timelineMusic(draft) : null;
  const targets: Array<{ atUs: number; kind: CutBeatOffset["target"]; strength: number }> = [];
  if (music) {
    for (const d of music.dropsUs) targets.push({ atUs: d, kind: "drop", strength: 1 });
    for (const b of music.beatsUs) targets.push({ atUs: b, kind: "beat", strength: 0.6 });
    for (const h of music.hits) {
      if (h.strength >= 0.5) targets.push({ atUs: h.atUs, kind: h.band, strength: h.strength });
    }
  }

  // Convert a 2-frame delta at the project's fps into a 30fps-equivalent per-frame speed
  const speedScale = fps / 30;
  const cuts: CutMetrics[] = [];

  for (let i = 1; i < v1.length; i++) {
    const left = v1[i - 1];
    const right = v1[i];
    const cutUs = right.targetRange.startUs;
    const gapUs = cutUs - (left.targetRange.startUs + left.targetRange.durationUs);
    if (gapUs > TOUCH_TOL_US) continue;

    const fCut = Math.round((cutUs * fps) / US_PER_SEC);
    const lEnd = Math.max(left.targetRange.startUs, frameUs(draft, fCut - 1));
    const lStart = Math.max(left.targetRange.startUs, frameUs(draft, fCut - 3));
    const rStart = right.targetRange.startUs;
    const rEnd = Math.min(right.targetRange.startUs + right.targetRange.durationUs - 1, frameUs(draft, fCut + 2));

    const lSpan = Math.max(1, (lEnd - lStart) / dtUs);
    const rSpan = Math.max(1, (rEnd - rStart) / dtUs);
    const pL0 = poseOf(draft, left, lStart, fps);
    const pL1 = poseOf(draft, left, lEnd, fps);
    const pR0 = poseOf(draft, right, rStart, fps);
    const pR1 = poseOf(draft, right, rEnd, fps);

    const vL = {
      x: ((pL1.x - pL0.x) / lSpan) * speedScale,
      y: ((pL1.y - pL0.y) / lSpan) * speedScale,
      s: ((pL1.s - pL0.s) / lSpan) * speedScale,
      r: ((pL1.r - pL0.r) / lSpan) * speedScale,
      b: ((pL1.b - pL0.b) / lSpan) * speedScale,
    };
    const vR = {
      x: ((pR1.x - pR0.x) / rSpan) * speedScale,
      y: ((pR1.y - pR0.y) / rSpan) * speedScale,
      s: ((pR1.s - pR0.s) / rSpan) * speedScale,
      r: ((pR1.r - pR0.r) / rSpan) * speedScale,
      b: ((pR1.b - pR0.b) / rSpan) * speedScale,
    };

    const spdBefore = Math.hypot(vL.x, vL.y, vL.s, vL.r, vL.b);
    const spdAfter = Math.hypot(vR.x, vR.y, vR.s, vR.r, vR.b);
    const camL = Math.hypot(vL.x, vL.y, vL.s, vL.r);
    const camR = Math.hypot(vR.x, vR.y, vR.s, vR.r);
    const dot = vL.x * vR.x + vL.y * vR.y + vL.s * vR.s + vL.r * vR.r;
    const sameDirection = camL >= MOVE_MIN && camR >= MOVE_MIN ? dot > 0 : null;
    const cos = camL >= MOVE_MIN && camR >= MOVE_MIN ? dot / (camL * camR) : null;

    let beat: CutBeatOffset | undefined;
    if (targets.length) {
      let best = targets[0];
      let bestDiff = Infinity;
      for (const t of targets) {
        const diff = (cutUs - t.atUs) / dtUs;
        if (Math.abs(diff) < Math.abs(bestDiff)) {
          bestDiff = diff;
          best = t;
        }
      }
      beat = {
        frames: r1(Math.abs(bestDiff)),
        signed_frames: r1(bestDiff),
        relation: Math.abs(bestDiff) < 0.5 ? "on" : bestDiff < 0 ? "early" : "late",
        target: best.kind,
      };
    }

    const kind = cutKindOf(draft, left, right, cutUs, dtUs);
    const realShots = left.targetRange.durationUs >= REAL_SHOT_US && right.targetRange.durationUs >= REAL_SHOT_US;
    let weakness = 0;

    // 1. Late cuts (2..3.5 frames after a beat/hit on non-transition real shots; 1..3 frames early is good, >=4f is a musical subdivision)
    if (beat && realShots && kind !== "transition" && beat.signed_frames >= 2 && beat.signed_frames <= 3.5) {
      const w = beat.signed_frames >= 2.5 ? 8 : 6;
      weakness = Math.max(weakness, w + beat.signed_frames * 0.2);
      const rounded = Math.round(beat.frames);
      findings.push({
        weight: w,
        at: r3(cutUs / US_PER_SEC),
        message: `The cut at ${secStr(cutUs)} s lands ${rounded} frame${rounded === 1 ? "" : "s"} after the ${beat.target}.`,
      });
    }

    // 2. Weak plain cut: ONLY when it falls on the drop or a strong drum hit and nothing moves on either side
    if (music && realShots && kind === "plain" && !hasAccentCovering(draft, cutUs, dtUs) && spdBefore < MOVE_MIN && spdAfter < MOVE_MIN) {
      const onDrop = music.dropsUs.some((dr) => Math.abs(cutUs - dr) <= 4 * dtUs);
      const strongDrum = music.hits.find((h) => h.band !== "hat" && h.strength >= 0.85 && Math.abs(cutUs - h.atUs) <= 3.5 * dtUs);
      if (onDrop) {
        weakness = Math.max(weakness, 9);
        findings.push({
          weight: 9,
          at: r3(cutUs / US_PER_SEC),
          message: `The cut at ${secStr(cutUs)} s falls on the drop and nothing moves on either side.`,
        });
      } else if (strongDrum) {
        weakness = Math.max(weakness, 7);
        findings.push({
          weight: 7,
          at: r3(cutUs / US_PER_SEC),
          message: `The cut at ${secStr(cutUs)} s falls on a strong ${strongDrum.band} hit and nothing moves on either side.`,
        });
      }
    }

    // 3. Camera strongly reverses direction across the cut
    if (realShots && kind !== "transition" && cos !== null && cos < -0.5 && camL >= STRONG_MOVE_MIN && camR >= STRONG_MOVE_MIN) {
      weakness = Math.max(weakness, 5);
      findings.push({
        weight: 5,
        at: r3(cutUs / US_PER_SEC),
        message: `The camera reverses direction across the cut at ${secStr(cutUs)} s.`,
      });
    }

    // Tie-breaker weakness for picking default cuts when there are fewer than 6 flagged cuts:
    // prefer one-sided cuts or cuts near strong beats/hits with low motion
    if (weakness === 0) {
      const oneSided = (spdBefore < MOVE_MIN && spdAfter >= MOVE_MIN) || (spdBefore >= MOVE_MIN && spdAfter < MOVE_MIN);
      const nearStrong = music
        ? music.dropsUs.some((dr) => Math.abs(cutUs - dr) <= 4 * dtUs) ||
          music.hits.some((h) => h.band !== "hat" && h.strength >= 0.65 && Math.abs(cutUs - h.atUs) <= 3.5 * dtUs)
        : false;
      weakness = (nearStrong ? 2 : 0) + (oneSided ? 1 : 0) + Math.max(0, 0.5 - (spdBefore + spdAfter));
    }

    cuts.push({
      at: r3(cutUs / US_PER_SEC),
      atUs: cutUs,
      left_id: left.id,
      right_id: right.id,
      kind,
      ...(beat ? { beat } : {}),
      speed_before: r3(spdBefore),
      speed_after: r3(spdAfter),
      same_direction: sameDirection,
      weakness: r3(weakness),
    });
  }

  findings.sort((a, b) => b.weight - a.weight || (a.at ?? -1) - (b.at ?? -1));
  return { total_cuts: cuts.length, jitter_per_sec: jitter, findings, cuts };
}

/** Pick up to 8 requested cuts by time, or the 6 cuts most likely to be weak by default */
export function pickCutsToShow(report: CutCheckReport, times?: number[]): CutMetrics[] {
  if (!report.cuts.length) return [];
  if (times?.length) {
    if (times.length > 8) throw new Error("At most 8 cuts can be checked in one call.");
    const picked: CutMetrics[] = [];
    const seen = new Set<number>();
    for (const t of times) {
      const reqUs = Math.round(t * US_PER_SEC);
      const best = report.cuts
        .map((c) => ({ c, dist: Math.abs(c.atUs - reqUs) }))
        .sort((a, b) => a.dist - b.dist)[0];
      if (!best || best.dist > 500_000) {
        const near = report.cuts
          .slice()
          .sort((a, b) => Math.abs(a.atUs - reqUs) - Math.abs(b.atUs - reqUs))
          .slice(0, 4)
          .map((c) => `${c.at}s`);
        throw new Error(`No touching V1 cut near ${t} s. Nearest cuts: ${near.join(", ")}.`);
      }
      if (!seen.has(best.c.atUs)) {
        seen.add(best.c.atUs);
        picked.push(best.c);
      }
    }
    return picked;
  }
  return [...report.cuts]
    .sort((a, b) => b.weakness - a.weakness || a.atUs - b.atUs)
    .slice(0, 6);
}

/** Build 8 labelled contact-sheet cells per cut: 4 frames before (-4..-1) and 4 frames after (0..+3) */
export function cutSheetCells(draft: DraftDocument, chosen: CutMetrics[]): CutSheetCellSpec[] {
  const fps = Math.max(1, draft.fps || 30);
  const lastFrame = Math.max(0, Math.floor((Math.max(0, draft.durationUs - 1) * fps) / US_PER_SEC));
  const cells: CutSheetCellSpec[] = [];
  for (const cut of chosen) {
    const fCut = Math.round((cut.atUs * fps) / US_PER_SEC);
    for (let offset = -4; offset <= 3; offset++) {
      const f = Math.max(0, Math.min(lastFrame, fCut + offset));
      const label =
        offset === -4
          ? `${cut.at.toFixed(2)}s -4f`
          : offset === 0
            ? `${cut.at.toFixed(2)}s cut`
            : offset < 0
              ? `${offset}f`
              : `+${offset}f`;
      cells.push({ label, timeSec: frameUs(draft, f) / US_PER_SEC });
    }
  }
  return cells;
}
