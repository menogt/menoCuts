/**
 * Tests for Stage 1 cut moves: curves, same-direction motion, shutter slope past clip end,
 * add/remove identity, hit-move isolation, split/short/gap/transition/limits, project repair,
 * and 24 / 30 / 60 fps support.
 *   npx tsx scripts/qc/cut-moves-test.ts
 */
import {
  applyCutMoves,
  CUT_MOVE_BLUR,
  CUT_MOVE_KINDS,
  cutMoveMirror,
  cutMoveMotionBlur,
  evaluateCutMoves,
  focusScreenPos,
  frameGeometry,
  hasCutMoves,
  keepFootageInView,
  KIND_DIRECTIONS,
  removeCutMoves,
  type CutMoveRequest,
} from "@/engine/cutMoves";
import { addHits, frameUs, hasHitMoves, removeHits } from "@/engine/hitMoves";
import { evaluateSegmentTransform, keyedAt } from "@/engine/overlays";
import { repairDraft, toBase64 } from "@/engine/projectFile";
import {
  createDefaultAudioSegment,
  createDefaultSegmentFields,
  createEmptyDraft,
  US_PER_SEC,
  type CutMoveDirection,
  type CutMoveKind,
  type DraftDocument,
  type VideoMaterial,
  type VideoSegment,
} from "@/engine/types";
import { cutClip } from "@/engine/cutClip";
import { describeNotes, noteShots, reviewEdit } from "../../mcp/director";
import { changeCutMoves, describeProject } from "../../mcp/timeline";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}
function refusal(fn: () => unknown): string {
  try {
    fn();
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const sec = (s: number) => Math.round(s * US_PER_SEC);

function makeMaterial(id = "vid", w = 1920, h = 1080): VideoMaterial {
  return {
    id,
    name: id,
    kind: "video",
    durationUs: sec(120),
    width: w,
    height: h,
    accentHex: "#000000",
  };
}

function makeClip(id: string, startSec: number, durSec: number, materialId = "vid"): VideoSegment {
  return {
    ...createDefaultSegmentFields(0),
    id,
    materialId,
    speed: 1,
    fitMode: "cover",
    transitionIn: { kind: "none", durationUs: 0 },
    sourceRange: { startUs: sec(startSec), durationUs: sec(durSec) },
    targetRange: { startUs: sec(startSec), durationUs: sec(durSec) },
  };
}

function makeDraft(count: number, durSec = 2, fps = 30, aspect: DraftDocument["aspectRatio"] = "16:9"): DraftDocument {
  const segs = Array.from({ length: count }, (_, i) => makeClip(`c${i}`, i * durSec, durSec));
  return {
    ...createEmptyDraft(),
    id: "cut-moves-test",
    fps,
    aspectRatio: aspect,
    durationUs: sec(count * durSec),
    materials: { videos: [makeMaterial()], audios: [] },
    videoSegments: segs,
  };
}

function magnitude(seg: VideoSegment, atUs: number, fps: number): number {
  const t = evaluateSegmentTransform(seg, atUs, fps);
  return (
    Math.abs(Math.log(t.scale)) +
    Math.abs(t.xOffset) +
    Math.abs(t.yOffset) +
    Math.abs(t.rotationDeg) / 20 +
    Math.abs(t.bend) +
    Math.abs(t.blur) / 20
  );
}

const defaultDir = (kind: CutMoveKind): CutMoveDirection | undefined => KIND_DIRECTIONS[kind][0];

// 1. Every kind across 24, 30, 60 fps: strongest on last frame of old clip & first frame of new clip,
//    rest 12 frames away (at 30 fps; and 0.4 s away at all fps), and post-end slope continues the move.
for (const fps of [24, 30, 60]) {
  for (const kind of CUT_MOVE_KINDS) {
    const base = makeDraft(6, 2, fps);
    const direction = defaultDir(kind);
    const { draft } = applyCutMoves(base, [{ atSec: 2, kind, direction, strength: 1 }]);
    const left = draft.videoSegments[0];
    const right = draft.videoSegments[1];
    const cutFrame = Math.round(2 * fps);
    const lastFrameUs = frameUs(draft, cutFrame - 1);
    const firstFrameUs = frameUs(draft, cutFrame);

    // Sample 15 frames into the end of left clip and 15 frames into start of right clip
    const leftMags = Array.from({ length: 15 }, (_, i) => magnitude(left, frameUs(draft, cutFrame - 15 + i), fps));
    const rightMags = Array.from({ length: 15 }, (_, i) => magnitude(right, frameUs(draft, cutFrame + i), fps));
    const leftMax = Math.max(...leftMags);
    const rightMax = Math.max(...rightMags);
    check(
      `${fps}fps ${kind}: strongest on last frame of old clip & first frame of new clip`,
      leftMax > 0.01 &&
        Math.abs(leftMags[leftMags.length - 1] - leftMax) < 1e-6 &&
        rightMax > 0.01 &&
        Math.abs(rightMags[0] - rightMax) < 1e-6,
      { leftLast: leftMags[leftMags.length - 1], leftMax, rightFirst: rightMags[0], rightMax }
    );

    // Rest check: 12 frames away at 30 fps (= 0.4 s at all fps; also exact 12 frames at 24 & 30 fps)
    const restOffsetUs = Math.max(Math.round((12 * US_PER_SEC) / 30), Math.round((12 * US_PER_SEC) / fps));
    const leftRest = magnitude(left, firstFrameUs - restOffsetUs, fps);
    const rightRest = magnitude(right, firstFrameUs + restOffsetUs, fps);
    check(
      `${fps}fps ${kind}: at rest away from cut`,
      leftRest < 1e-9 && rightRest < 1e-9,
      { leftRest, rightRest }
    );

    // Trap 1: pose just after the last frame continues the move in the same direction (never stops or jumps back)
    const prevFrameUs = frameUs(draft, cutFrame - 2);
    const afterEndUs = lastFrameUs + Math.round((1.2 * US_PER_SEC) / fps);
    const pPrev = evaluateSegmentTransform(left, prevFrameUs, fps);
    const pLast = evaluateSegmentTransform(left, lastFrameUs, fps);
    const pAfter = evaluateSegmentTransform(left, afterEndUs, fps);
    const continues =
      kind === "slide"
        ? Math.sign(pAfter.xOffset - pLast.xOffset) === Math.sign(pLast.xOffset - pPrev.xOffset) &&
          Math.abs(pAfter.xOffset - pLast.xOffset) > 0.05
        : kind === "spin"
          ? Math.sign(pAfter.rotationDeg - pLast.rotationDeg) === Math.sign(pLast.rotationDeg - pPrev.rotationDeg) &&
            Math.abs(pAfter.rotationDeg - pLast.rotationDeg) > 1
          : Math.sign(Math.log(pAfter.scale) - Math.log(pLast.scale)) === Math.sign(Math.log(pLast.scale) - Math.log(pPrev.scale)) &&
            Math.abs(Math.log(pAfter.scale) - Math.log(pLast.scale)) > 0.01;
    check(`${fps}fps ${kind}: exit slope continues past clip end (trap 1)`, continues, {
      prev: [pPrev.scale, pPrev.xOffset, pPrev.rotationDeg],
      last: [pLast.scale, pLast.xOffset, pLast.rotationDeg],
      after: [pAfter.scale, pAfter.xOffset, pAfter.rotationDeg],
    });
  }
}

// Strict 12-frames-away check at 30 fps for every kind
{
  const base = makeDraft(6, 2, 30);
  for (const kind of CUT_MOVE_KINDS) {
    const { draft } = applyCutMoves(base, [{ atSec: 2, kind, direction: defaultDir(kind), strength: 1 }]);
    const cutFrame = 60;
    const before12 = magnitude(draft.videoSegments[0], frameUs(draft, cutFrame - 12), 30);
    const after12 = magnitude(draft.videoSegments[1], frameUs(draft, cutFrame + 12), 30);
    check(`30fps ${kind}: exact rest at +-12 frames`, before12 === 0 && after12 === 0, { before12, after12 });
  }
}

// 2. Same-direction rule across the cut for every direction of slide, zoom-through, and spin
{
  const base = makeDraft(6, 2, 30);
  const dt = Math.round(US_PER_SEC / 30);
  const cutUs = sec(2);
  const lastUs = cutUs - dt;

  for (const dir of KIND_DIRECTIONS.slide) {
    const { draft } = applyCutMoves(base, [{ atSec: 2, kind: "slide", direction: dir, strength: 0.8 }]);
    const [l, r] = draft.videoSegments;
    const lVelX = evaluateSegmentTransform(l, lastUs, 30).xOffset - evaluateSegmentTransform(l, lastUs - dt, 30).xOffset;
    const lVelY = evaluateSegmentTransform(l, lastUs, 30).yOffset - evaluateSegmentTransform(l, lastUs - dt, 30).yOffset;
    const rVelX = evaluateSegmentTransform(r, cutUs + dt, 30).xOffset - evaluateSegmentTransform(r, cutUs, 30).xOffset;
    const rVelY = evaluateSegmentTransform(r, cutUs + dt, 30).yOffset - evaluateSegmentTransform(r, cutUs, 30).yOffset;
    const ok =
      dir === "left"
        ? lVelX < -0.01 && rVelX < -0.01
        : dir === "right"
          ? lVelX > 0.01 && rVelX > 0.01
          : dir === "up"
            ? lVelY < -0.01 && rVelY < -0.01
            : lVelY > 0.01 && rVelY > 0.01;
    check(`slide ${dir}: both sides move in the same direction`, ok, { lVelX, lVelY, rVelX, rVelY });
  }

  for (const dir of KIND_DIRECTIONS["zoom-through"]) {
    const { draft } = applyCutMoves(base, [{ atSec: 2, kind: "zoom-through", direction: dir, strength: 0.8 }]);
    const [l, r] = draft.videoSegments;
    const lVel = Math.log(evaluateSegmentTransform(l, lastUs, 30).scale) - Math.log(evaluateSegmentTransform(l, lastUs - dt, 30).scale);
    const rVel = Math.log(evaluateSegmentTransform(r, cutUs + dt, 30).scale) - Math.log(evaluateSegmentTransform(r, cutUs, 30).scale);
    const ok = dir === "in" ? lVel > 0.01 && rVel > 0.01 : lVel < -0.01 && rVel < -0.01;
    check(`zoom-through ${dir}: both sides zoom in the same direction`, ok, { lVel, rVel });
  }

  for (const dir of KIND_DIRECTIONS.spin) {
    const { draft } = applyCutMoves(base, [{ atSec: 2, kind: "spin", direction: dir, strength: 0.8 }]);
    const [l, r] = draft.videoSegments;
    const lVel = evaluateSegmentTransform(l, lastUs, 30).rotationDeg - evaluateSegmentTransform(l, lastUs - dt, 30).rotationDeg;
    const rVel = evaluateSegmentTransform(r, cutUs + dt, 30).rotationDeg - evaluateSegmentTransform(r, cutUs, 30).rotationDeg;
    const ok = dir === "right" ? lVel > 0.5 && rVel > 0.5 : lVel < -0.5 && rVel < -0.5;
    check(`spin ${dir}: both sides rotate in the same direction`, ok, { lVel, rVel });
  }

  // Drop-slam: shrinks slightly leaving, lands big/high/turned/bent with one small rebound arriving
  {
    const { draft } = applyCutMoves(base, [{ atSec: 2, kind: "drop-slam", strength: 1 }]);
    const [l, r] = draft.videoSegments;
    const lLast = evaluateSegmentTransform(l, lastUs, 30);
    const rFirst = evaluateSegmentTransform(r, cutUs, 30);
    const rRebound = evaluateSegmentTransform(r, cutUs + 6 * dt, 30);
    check(
      "drop-slam: shrinks leaving, lands at 1.5x / -0.08 y / 4 deg / -0.3 bend with small rebound",
      lLast.scale < 0.9 &&
        Math.abs(rFirst.scale - 1.5) < 0.01 &&
        Math.abs(rFirst.yOffset + 0.08) < 0.005 &&
        Math.abs(rFirst.rotationDeg - 4) < 0.1 &&
        Math.abs(rFirst.bend + 0.3) < 0.01 &&
        rRebound.scale < 0.99 &&
        rRebound.yOffset > 0.002,
      { lLast: lLast.scale, rFirst, rRebound }
    );
  }
}

// 3. Adding and then removing gives back an identical project (and never touches keyedAt or mirrorEdges/motionBlur)
{
  const base = makeDraft(6, 2, 30);
  const { draft: added } = applyCutMoves(base, [
    { atSec: 2, kind: "slide", direction: "left", strength: 0.7 },
    { atSec: 6, kind: "drop-slam", strength: 0.9 },
  ]);
  check(
    "cut moves never write keyframes, mirrorEdges, or motionBlur into clips",
    added.videoSegments.every((s) => s.keyframes.length === 0 && s.mirrorEdges === undefined && s.motionBlur === undefined)
  );
  check(
    "keyedAt ignores cut moves",
    keyedAt(added.videoSegments[1], 0).xOffset === 0 && evaluateSegmentTransform(added.videoSegments[1], sec(2), 30).xOffset > 0.2
  );
  const { draft: back } = removeCutMoves(added);
  check("add then remove gives back an identical project", JSON.stringify(back) === JSON.stringify(base));
}

// 4. addHits then removeHits on a clip with cut moves leaves cut moves and user's keyframes unchanged
{
  const base = makeDraft(6, 2, 30);
  base.videoSegments[1].keyframes = [
    { id: "u1", offsetUs: 0, scale: 1.05, xOffset: 0.02, yOffset: 0, rotationDeg: 1, opacity: 1 },
    { id: "u2", offsetUs: sec(1.5), scale: 1.15, xOffset: -0.01, yOffset: 0, rotationDeg: -1, opacity: 1 },
  ];
  const { draft: withCut } = applyCutMoves(base, [{ atSec: 2, kind: "zoom-through", direction: "in", strength: 0.8 }]);
  const withHits = addHits(withCut, [
    { atUs: sec(2.5), kind: "punch", strength: 0.8, seed: 3 },
    { atUs: sec(3.0), kind: "shake", strength: 0.7, seed: 7 },
  ]);
  check("addHits works alongside cut moves", hasHitMoves(withHits.videoSegments[1]) && hasCutMoves(withHits.videoSegments[1]));
  const afterRemoveHits = removeHits(withHits);
  const origKeys = base.videoSegments[1].keyframes;
  const backKeys = afterRemoveHits.videoSegments[1].keyframes;
  const keysMatch =
    backKeys.length === origKeys.length &&
    backKeys.every(
      (k, i) =>
        k.id === origKeys[i].id &&
        k.offsetUs === origKeys[i].offsetUs &&
        Math.abs(k.scale - origKeys[i].scale) < 1e-5 &&
        Math.abs(k.xOffset - origKeys[i].xOffset) < 1e-5 &&
        Math.abs(k.yOffset - origKeys[i].yOffset) < 1e-5 &&
        Math.abs(k.rotationDeg - origKeys[i].rotationDeg) < 1e-5 &&
        Math.abs(k.opacity - origKeys[i].opacity) < 1e-5 &&
        (k.bend ?? 0) === 0 &&
        (k.blur ?? 0) === 0
    );
  check(
    "addHits then removeHits leaves cut moves and user keyframes unchanged",
    JSON.stringify(afterRemoveHits.videoSegments[1].cutIn) === JSON.stringify(withCut.videoSegments[1].cutIn) &&
      keysMatch &&
      afterRemoveHits.videoSegments[1].mirrorEdges === undefined &&
      afterRemoveHits.videoSegments[1].motionBlur === undefined,
    { cutIn: afterRemoveHits.videoSegments[1].cutIn, keys: backKeys }
  );
}

// 5. Render helpers: fill-frame mirroring (trap 3) and default 0.9 blur vs user override (trap 2)
{
  const tall = makeDraft(4, 2, 30, "9:16");
  tall.videoSegments[0].fitMode = "contain"; // 16:9 inside 9:16 -> black bars!
  tall.videoSegments[1].fitMode = "cover"; // fills frame!
  const { draft } = applyCutMoves(tall, [{ atSec: 2, kind: "slide", direction: "right", strength: 0.8 }]);
  check(
    "black bars stay unmirrored while fill-frame clips mirror (trap 3)",
    cutMoveMirror(draft, draft.videoSegments[0]) === false && cutMoveMirror(draft, draft.videoSegments[1]) === true
  );
  check(
    "default motion blur is 0.9 during cut move, and user setting wins (trap 2)",
    cutMoveMotionBlur(draft.videoSegments[1], sec(2), 30) === CUT_MOVE_BLUR &&
      cutMoveMotionBlur({ ...draft.videoSegments[1], motionBlur: 0.25 }, sec(2), 30) === 0.25 &&
      cutMoveMotionBlur({ ...draft.videoSegments[1], motionBlur: 0 }, sec(2), 30) === 0
  );
}

// 6. Splitting, very short clips, gaps, transitions, unsupported clips, limits, warnings
{
  const base = makeDraft(10, 2, 30);
  const { draft } = applyCutMoves(base, [
    { atSec: 2, kind: "slide", direction: "left" },
    { atSec: 4, kind: "spin", direction: "right" },
  ]);
  const [leftHalf, rightHalf] = cutClip(draft.videoSegments[1], sec(1), "c1-right");
  check(
    "splitting keeps cutIn on left, cutOut on right, and adds nothing at the split",
    leftHalf.cutIn?.kind === "slide" && !leftHalf.cutOut && !rightHalf.cutIn && rightHalf.cutOut?.kind === "spin",
    { left: [leftHalf.cutIn, leftHalf.cutOut], right: [rightHalf.cutIn, rightHalf.cutOut] }
  );

  // Very short clip (5 frames = 0.167 s) with both cutIn and cutOut: curves must never overlap
  const shortSeg = makeClip("short", 1, 5 / 30);
  shortSeg.cutIn = { kind: "zoom-through", direction: "in", strength: 1 };
  shortSeg.cutOut = { kind: "slide", direction: "left", strength: 1 };
  let overlapped = false;
  for (let i = 0; i <= 50; i++) {
    const t = shortSeg.targetRange.startUs + Math.round((i / 50) * shortSeg.targetRange.durationUs);
    const d = evaluateCutMoves(shortSeg, t, 30);
    if (Math.abs(Math.log(d.scaleMul)) > 1e-6 && Math.abs(d.xOffset) > 1e-6) overlapped = true;
  }
  const atStart = evaluateCutMoves(shortSeg, shortSeg.targetRange.startUs, 30);
  const atLast = evaluateCutMoves(shortSeg, shortSeg.targetRange.startUs + Math.round((4 / 30) * US_PER_SEC), 30);
  check(
    "very short clip shortens curves so arriving and leaving never overlap",
    !overlapped && Math.abs(atStart.scaleMul - 1 / 1.5) < 0.01 && Math.abs(atLast.xOffset + 0.35) < 0.02,
    { overlapped, atStart, atLast }
  );

  // Gaps refused
  const gapped = makeDraft(4, 2, 30);
  gapped.videoSegments[1].targetRange.startUs += sec(0.5);
  check("gaps are refused", /gap/.test(refusal(() => applyCutMoves(gapped, [{ atSec: 2.5, kind: "slide", direction: "left" }]))));

  // Transitions refused
  const trans = makeDraft(4, 2, 30);
  trans.videoSegments[1].transitionIn = { kind: "whip-pan", durationUs: 340_000 };
  check(
    "cuts with a transition are refused",
    /transition/.test(refusal(() => applyCutMoves(trans, [{ atSec: 2, kind: "slide", direction: "left" }])))
  );

  // Unsupported clip kinds refused
  for (const field of ["cornerPin", "screen", "window", "motionRig"] as const) {
    const bad = makeDraft(4, 2, 30);
    if (field === "cornerPin") bad.videoSegments[0].cornerPin = { border: 8, keys: [{ at: 0, quad: [0, 0, 1, 0, 1, 1, 0, 1] }] };
    if (field === "screen") bad.videoSegments[0].screen = { look: "phone", keys: [{ at: 0, x: 50, y: 50, scale: 1, turn: 0, tilt: 0, roll: 0, lookX: 0.5, lookY: 0.5 }] };
    if (field === "window") bad.videoSegments[1].window = [0, 0, 1, 0, 1, 1, 0, 1];
    if (field === "motionRig") bad.videoSegments[1].motionRig = { inPreset: "zoom-in-settle", outPreset: "none" };
    check(`refuses clips with ${field}`, refusal(() => applyCutMoves(bad, [{ atSec: 2, kind: "slide", direction: "left" }])) !== "");
  }

  // 40% limit: 11 clips = 10 cuts -> 4 allowed, 5 refused
  const ten = makeDraft(11, 2, 30);
  const fourCuts: CutMoveRequest[] = [
    { atSec: 2, kind: "slide", direction: "left" },
    { atSec: 6, kind: "zoom-through", direction: "in" },
    { atSec: 10, kind: "spin", direction: "right" },
    { atSec: 14, kind: "soft-focus" },
  ];
  check("40% of cuts is allowed (4 of 10)", applyCutMoves(ten, fourCuts).added === 4);
  check(
    "more than 40% of cuts is refused (5 of 10)",
    /take out/.test(refusal(() => applyCutMoves(ten, [...fourCuts, { atSec: 18, kind: "slide", direction: "right" }])))
  );

  // Drop-slam limit: at most 2 per 30 seconds
  const longEdit = makeDraft(25, 2, 30);
  check(
    "2 drop-slams within 30s and a 3rd after 30s are allowed",
    applyCutMoves(longEdit, [
      { atSec: 4, kind: "drop-slam" },
      { atSec: 18, kind: "drop-slam" },
      { atSec: 36, kind: "drop-slam" },
    ]).added === 3
  );
  check(
    "3 drop-slams within 30s are refused",
    /drop-slam.*take out/.test(
      refusal(() =>
        applyCutMoves(longEdit, [
          { atSec: 4, kind: "drop-slam" },
          { atSec: 18, kind: "drop-slam" },
          { atSec: 30, kind: "drop-slam" },
        ])
      )
    )
  );

  // Neighbouring repeat warns without refusing
  const rep = applyCutMoves(ten, [
    { atSec: 2, kind: "slide", direction: "left" },
    { atSec: 4, kind: "slide", direction: "left" },
  ]);
  check("repeating kind and direction on neighbouring cuts warns without refusing", rep.added === 2 && rep.warnings.length === 1, rep.warnings);

  // Nearest cut within 2 frames matches; >2 frames refused
  check("matches cut within 2 frames", applyCutMoves(ten, [{ atSec: 2 + 1.5 / 30, kind: "soft-focus" }]).added === 1);
  check("refuses time more than 2 frames from any cut", /within 2 frames/.test(refusal(() => applyCutMoves(ten, [{ atSec: 2.3, kind: "soft-focus" }]))));
}

// 7. Saving and opening keeps valid cut moves, drops broken ones without damaging the project
{
  const base = makeDraft(6, 2, 30);
  const { draft } = applyCutMoves(base, [{ atSec: 2, kind: "spin", direction: "left", strength: 0.75 }]);
  const saved = JSON.parse(JSON.stringify(draft));
  const { draft: opened, notes } = repairDraft(saved);
  check(
    "saving and opening keeps valid cut moves",
    notes.length === 0 &&
      JSON.stringify(opened.videoSegments[0].cutOut) === JSON.stringify(draft.videoSegments[0].cutOut) &&
      JSON.stringify(opened.videoSegments[1].cutIn) === JSON.stringify(draft.videoSegments[1].cutIn),
    notes
  );

  const damaged = JSON.parse(JSON.stringify(draft));
  damaged.videoSegments[0].cutOut = { kind: "spin", strength: 0.75 }; // missing direction
  damaged.videoSegments[1].cutIn = { kind: "warp-bogus", strength: 2 };
  const repaired = repairDraft(damaged);
  check(
    "broken cut moves are dropped without damaging the project",
    repaired.draft.videoSegments.length === 6 &&
      repaired.draft.videoSegments[0].cutOut === undefined &&
      repaired.draft.videoSegments[1].cutIn === undefined &&
      repaired.notes.length > 0,
    repaired.notes
  );
}

// 8. MCP timeline wrapper: get_project shows cut moves, review_edit counts cut move on drop as force
{
  const beatsUs = Array.from({ length: 24 }, (_, i) => sec(i * 0.5));
  const curve = toBase64(new Uint8Array(1200).fill(100));
  const base: DraftDocument = {
    ...makeDraft(6, 2, 30),
    activeAudioId: "song",
    audioSegments: [createDefaultAudioSegment("a1", "song", sec(12), 0)],
    materials: {
      videos: [makeMaterial()],
      audios: [
        {
          id: "song",
          name: "Song",
          kind: "uploaded",
          durationUs: sec(12),
          beatMap: {
            bpm: 120,
            beatsUs,
            downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0),
            dropUs: sec(6),
            energyCurve: [],
            waveformPeaks: [],
            gear: 1,
            music: {
              steady: true,
              hits: [],
              dropsUs: [sec(6)],
              sections: [
                { startUs: 0, endUs: sec(6), energy: 0.25 },
                { startUs: sec(6), endUs: sec(12), energy: 1 },
              ],
              curves: { stepMs: 10, loud: curve, low: curve, mid: curve, high: curve },
            },
          },
        },
      ],
    },
  };
  const beforeReview = reviewEdit(base);
  const { draft: withDropMove } = changeCutMoves(base, [{ at: 6, kind: "drop-slam", strength: 0.8 }]);
  const afterReview = reviewEdit(withDropMove);
  const desc = describeProject(withDropMove);
  const clipOut = desc.clips[2].cut_out as { kind?: string } | undefined;
  const clipIn = desc.clips[3].cut_in as { kind?: string } | undefined;
  check(
    "get_project exposes cut_in and cut_out",
    clipOut?.kind === "drop-slam" && clipIn?.kind === "drop-slam",
    desc.clips.slice(2, 4)
  );
  check(
    "review_edit counts a cut move at the drop as force",
    beforeReview.answer.fix_first.some((p) => /no force/.test(p.problem)) &&
      !afterReview.answer.fix_first.some((p) => /no force/.test(p.problem)),
    { before: beforeReview.answer.fix_first, after: afterReview.answer.fix_first }
  );
}

// 9. Stage 3: subject focus from note_shots copied into cut moves and kept within 1% of frame during zoom-through & spin
{
  const focus = { x: 0.3, y: 0.35 };
  const otherFocus = { x: 0.72, y: 0.28 };
  const base = makeDraft(6, 2, 30, "16:9");
  // Give the material scene cuts so noteShots can name shots A0.0, A2.0, A4.0, ...
  base.materials.videos[0].sceneCuts = {
    startUs: 0,
    endUs: sec(120),
    cutsUs: [sec(2), sec(4), sec(6), sec(8), sec(10)],
  };
  const noted = noteShots(base, [
    { shot: "A0.0", who: "hero", size: "close", focus },
    { shot: "A2.0", who: "rival", size: "half", focus: otherFocus },
  ]);
  check("note_shots stores and describes focus", noted.director?.shots[0]?.focus?.x === 0.3 && describeNotes(noted).some((l) => l.includes("focus (0.30, 0.35)")), describeNotes(noted));

  const { draft: focused } = applyCutMoves(noted, [{ atSec: 2, kind: "zoom-through", direction: "in", strength: 1 }]);
  check(
    "add_cut_moves copies each side's shot focus into cutOut and cutIn",
    focused.videoSegments[0].cutOut?.focus?.x === 0.3 &&
      focused.videoSegments[0].cutOut?.focus?.y === 0.35 &&
      focused.videoSegments[1].cutIn?.focus?.x === 0.72 &&
      focused.videoSegments[1].cutIn?.focus?.y === 0.28,
    [focused.videoSegments[0].cutOut, focused.videoSegments[1].cutIn]
  );

  // Rendering does not depend on notes once focus is stored in the cut move
  const withoutNotes: DraftDocument = { ...focused, director: undefined };
  const frame0 = frameGeometry(withoutNotes, withoutNotes.videoSegments[0]);
  const poseWithNotes = evaluateSegmentTransform(focused.videoSegments[0], sec(2) - Math.round(US_PER_SEC / 30), 30, frame0);
  const poseWithoutNotes = evaluateSegmentTransform(withoutNotes.videoSegments[0], sec(2) - Math.round(US_PER_SEC / 30), 30, frame0);
  check("rendering focus does not depend on director notes", JSON.stringify(poseWithNotes) === JSON.stringify(poseWithoutNotes));

  // Verify focus point (0.3, 0.35) stays within 1% of the frame across all frames during zoom-through and spin,
  // including flipH, crop, 9:16 cover/contain, base scale, position and rotation
  const setups: Array<{ label: string; aspect: DraftDocument["aspectRatio"]; patch: Partial<VideoSegment> }> = [
    { label: "plain 16:9", aspect: "16:9", patch: {} },
    { label: "flipH", aspect: "16:9", patch: { flipH: true } },
    { label: "crop", aspect: "16:9", patch: { crop: { left: 0.1, right: 0.15, top: 0.05, bottom: 0.1 } } },
    {
      label: "flipH + crop + scale + pos + rot (16:9)",
      aspect: "16:9",
      patch: { flipH: true, crop: { left: 0.12, right: 0.08, top: 0.06, bottom: 0.14 }, scale: 1.25, xOffset: 0.06, yOffset: -0.05, rotationDeg: 7 },
    },
    {
      label: "flipH + crop + cover (9:16)",
      aspect: "9:16",
      patch: { flipH: true, fitMode: "cover", crop: { left: 0.08, right: 0.08, top: 0.04, bottom: 0.04 }, scale: 1.1, xOffset: -0.04, yOffset: 0.03 },
    },
    {
      label: "flipH + crop + contain (9:16)",
      aspect: "9:16",
      patch: { flipH: true, fitMode: "contain", crop: { left: 0.05, right: 0.05, top: 0.05, bottom: 0.05 } },
    },
  ];

  const cases: Array<{ kind: CutMoveKind; direction: CutMoveDirection }> = [
    { kind: "zoom-through", direction: "in" },
    { kind: "zoom-through", direction: "out" },
    { kind: "spin", direction: "left" },
    { kind: "spin", direction: "right" },
  ];

  for (const setup of setups) {
    for (const c of cases) {
      const d = makeDraft(4, 2, 30, setup.aspect);
      d.videoSegments[0] = { ...d.videoSegments[0], ...setup.patch, cutOut: { kind: c.kind, direction: c.direction, strength: 1, focus } };
      d.videoSegments[1] = { ...d.videoSegments[1], ...setup.patch, cutIn: { kind: c.kind, direction: c.direction, strength: 1, focus } };

      const left = d.videoSegments[0];
      const right = d.videoSegments[1];
      const fLeft = frameGeometry(d, left);
      const fRight = frameGeometry(d, right);
      // Rest position of focus (0.3, 0.35) on screen (15 frames away from the cut)
      const restLeft = focusScreenPos(left, evaluateSegmentTransform(left, sec(1), 30, fLeft), focus, fLeft);
      const restRight = focusScreenPos(right, evaluateSegmentTransform(right, sec(3), 30, fRight), focus, fRight);

      let maxDrift = 0;
      for (let f = 50; f < 60; f++) {
        const p = focusScreenPos(left, evaluateSegmentTransform(left, frameUs(d, f), 30, fLeft), focus, fLeft);
        maxDrift = Math.max(maxDrift, Math.hypot(p[0] - restLeft[0], p[1] - restLeft[1]));
      }
      for (let f = 60; f < 72; f++) {
        const p = focusScreenPos(right, evaluateSegmentTransform(right, frameUs(d, f), 30, fRight), focus, fRight);
        maxDrift = Math.max(maxDrift, Math.hypot(p[0] - restRight[0], p[1] - restRight[1]));
      }
      check(
        `focus (0.3, 0.35) stays within 1% during ${c.kind} ${c.direction} [${setup.label}]`,
        maxDrift < 0.01,
        `maxDrift=${(maxDrift * 100).toFixed(4)}%`
      );
    }
  }

  // Without focus, middle (0.5, 0.5) stays at rest (zero extra x/y shift)
  const plainZoom = makeDraft(4, 2, 30, "16:9");
  plainZoom.videoSegments[1].cutIn = { kind: "zoom-through", direction: "in", strength: 1 };
  const tCenter = evaluateSegmentTransform(plainZoom.videoSegments[1], sec(2), 30, frameGeometry(plainZoom, plainZoom.videoSegments[1]));
  check("without focus, zoom-through pivots around the middle", Math.abs(tCenter.xOffset) < 1e-9 && Math.abs(tCenter.yOffset) < 1e-9, tCenter);

  // Saving/repairing keeps valid focus on shot notes and cut moves, and drops broken focus
  const saved = JSON.parse(JSON.stringify(focused));
  const reopened = repairDraft(saved);
  check(
    "repairDraft keeps valid focus on shot notes and cut moves",
    reopened.notes.length === 0 &&
      reopened.draft.director?.shots[0]?.focus?.x === 0.3 &&
      reopened.draft.videoSegments[0].cutOut?.focus?.y === 0.35,
    reopened.notes
  );
  const badFocus = JSON.parse(JSON.stringify(focused));
  badFocus.director.shots[0].focus = { x: 2, y: -1 };
  badFocus.videoSegments[0].cutOut.focus = { x: "bad", y: 0.5 };
  const fixed = repairDraft(badFocus);
  check(
    "repairDraft drops broken focus without losing the shot note or clip",
    fixed.draft.director?.shots.length === 2 &&
      fixed.draft.director.shots[0].focus === undefined &&
      fixed.draft.videoSegments[0].cutOut === undefined,
    fixed.notes
  );
}

{
  const before = createEmptyDraft();
  before.videoSegments = [makeClip("plain", 0, 1), { ...makeClip("blurred", 1, 1), motionBlur: 0.5 }, makeClip("still", 2, 1)];
  const after = structuredClone(before);
  after.videoSegments[0].mirrorEdges = true;
  after.videoSegments[1].scale = 1.2;
  keepFootageInView(before, after);
  check("only a clip that gets its first blur, mirror or hit starts to reach all of its footage", after.videoSegments.map((s) => String(s.wholeFootage)).join() === "true,undefined,undefined", after.videoSegments.map((s) => String(s.wholeFootage)).join());
}
console.log(failures ? `${failures} failed` : "all cut moves checks passed");
process.exit(failures ? 1 : 0);
