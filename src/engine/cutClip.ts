import { resolveSpeedGraph, splitSpeedGraph } from "./speedCurves";
import { US_PER_SEC, type VideoSegment } from "./types";

/** The colour tables after a cut, with times that count from it. What came before it is over, unless it just fades into the next table */
function tablesFrom(keys: NonNullable<VideoSegment["lutKeys"]>): NonNullable<VideoSegment["lutKeys"]> {
  const [first, ...rest] = keys.slice(Math.max(0, keys.findLastIndex((k) => k.offsetUs <= 0)));
  const fades = rest.length > 0 && rest[0].lutId !== first.lutId;
  return [fades ? first : { ...first, offsetUs: Math.max(0, first.offsetUs) }, ...rest];
}

/** One clip cut in two. Everything in it that has a time stays at its moment, so the picture goes on as if there was no cut */
export function cutClip(seg: VideoSegment, cutUs: number, rightId: string): [VideoSegment, VideoSegment] {
  const { sourceRange: source, targetRange: target, mask, motionRig, cornerPin } = seg;
  const graph = resolveSpeedGraph(seg);
  const cut = graph && splitSpeedGraph(graph, cutUs / target.durationUs);
  const usedUs = Math.round(cut ? source.durationUs * cut.share : cutUs * seg.speed);
  const half = (startUs: number, durationUs: number, onTimeline: VideoSegment["targetRange"], speedGraph?: VideoSegment["speedGraph"]): VideoSegment => ({
    ...seg,
    sourceRange: { startUs, durationUs },
    targetRange: onTimeline,
    ...(speedGraph && { speedCurve: "custom" as const, speedGraph, speed: durationUs / onTimeline.durationUs }),
  });
  const left = half(source.startUs, usedUs, { startUs: target.startUs, durationUs: cutUs }, cut?.before);
  const right = half(
    source.startUs + usedUs, Math.max(cut ? 1 : 100_000, source.durationUs - usedUs),
    { startUs: target.startUs + cutUs, durationUs: target.durationUs - cutUs }, cut?.after
  );
  // The clip still comes in once and goes out once
  left.animOut = "none";
  right.animIn = "none";
  right.transitionIn = { kind: "none", durationUs: 0 };
  delete left.cutOut;
  delete right.cutIn;
  right.id = rightId;
  // All camera keys stay in both halves, because the movement at the cut comes from the keys on both sides of it
  const later = <T extends { offsetUs: number }>(k: T): T => ({ ...k, offsetUs: k.offsetUs - cutUs });
  const cutSec = cutUs / US_PER_SEC;
  right.keyframes = seg.keyframes.map(later);
  if (seg.lutKeys?.length) right.lutKeys = tablesFrom(seg.lutKeys.map(later));
  if (cornerPin) right.cornerPin = { ...cornerPin, keys: cornerPin.keys.map((k) => ({ ...k, at: k.at - cutSec })) };
  if (seg.screen) right.screen = { ...seg.screen, keys: seg.screen.keys.map((k) => ({ ...k, at: k.at - cutSec })) };
  if (mask) {
    // matteOffsetSec counts from the time in the source file, and that goes on by itself
    right.mask = { ...mask };
    if (mask.pathKeyframes) right.mask.pathKeyframes = mask.pathKeyframes.map(later);
    if (mask.revealOriginalAtSec !== undefined) right.mask.revealOriginalAtSec = mask.revealOriginalAtSec - cutSec;
  }
  if (motionRig) {
    // Its shake and drift fade out from the start of a clip, so they belong to the first half
    left.motionRig = { ...motionRig, outPreset: "none" };
    right.motionRig = { ...motionRig, inPreset: "none", secondaryScale: 0, circularShake: 0, swingDeg: 0 };
  }
  return [left, right];
}
