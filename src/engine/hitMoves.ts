import { EFFECT_CATALOG } from "./aiDirectorCatalog";
import { keyedAt } from "./overlays";
import { spline } from "./spline";
import type { HitKind } from "./musicSync";
import { US_PER_SEC, type DraftDocument, type EffectInstance, type EffectKind, type HitOffset, type TransformKeyframe, type VideoSegment } from "./types";

/**
 * Hit moves: short camera moves and effects that land on a hit. They are written as normal
 * keyframes and effects, so a person can change them, and they can be taken off again.
 */

export interface Hit {
  atUs: number;
  kind: HitKind;
  /** 0..1 */
  strength: number;
  seed: number;
}

export const HIT_ID = "hitmove-";
const MOVED = ["scale", "xOffset", "yOffset", "rotationDeg", "bend", "stretch"] as const;

export const frameOf = (draft: DraftDocument, us: number) => Math.round((us * draft.fps) / US_PER_SEC);
/** Rounded down, like every place on the timeline, so the picture of this frame is never a hair too early for it */
export const frameUs = (draft: DraftDocument, frame: number) => Math.floor((frame * US_PER_SEC) / draft.fps);
export const onFrameUs = (draft: DraftDocument, us: number) => frameUs(draft, frameOf(draft, us));

/** Repeatable random numbers 0..1 (mulberry32) */
export function randomFrom(seed: number, salt = 0): () => number {
  let a = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rows of [seconds after the hit, scale, x, y, turn, bend, stretch], as shares of the full move */
type Curve = number[][];

function punch(strength: number): Curve {
  const fall = [[0, 1], [0.07, 0.6], [0.17, 0.25], [0.32, 0.06], [0.5, 0]];
  return fall.map(([at, v]) => [at, 0.17 * strength * v, 0, 0, 0, -0.16 * strength * v, 0]);
}

/** Position, turn and zoom each swing in their own way, like three nulls with a shake of their own */
function shake(strength: number, seed: number): Curve {
  const random = randomFrom(seed, 77);
  const about = (v: number) => v * (0.8 + 0.4 * random());
  const angle = random() * 2 * Math.PI;
  const side = random() < 0.5 ? -1 : 1;
  const times = [0, 0.07, 0.15, 0.27, 0.43, 0.65];
  const place = [1, -0.62, 0.34, -0.17, 0.06, 0];
  const across = [0.35, 0.5, -0.42, 0.16, -0.07, 0];
  const turn = [1, 0.3, -0.46, -0.12, 0.13, 0];
  const zoom = [1, 0.72, 0.3, 0.2, 0.07, 0];
  return times.map((at, i) => {
    const [p, q] = [about(place[i]) * 0.045, about(across[i]) * 0.045];
    return [
      at,
      0.1 * strength * zoom[i],
      strength * (Math.cos(angle) * p - Math.sin(angle) * q),
      strength * (Math.sin(angle) * p + Math.cos(angle) * q) * 1.4,
      side * 4.5 * strength * about(turn[i]),
      -0.12 * strength * zoom[i],
      0.05 * strength * place[i],
    ];
  });
}

const atRest = (key: TransformKeyframe) => MOVED.every((field) => Math.abs(key.hit?.[field] ?? 0) < 1e-6);

/** The keys of the moves that begin at a moment `starts` accepts. A move goes on until the camera is at rest again */
function movingKeys(seg: VideoSegment, starts: (offsetUs: number) => boolean): Set<TransformKeyframe> {
  const chosen = new Set<TransformKeyframe>();
  let taken: boolean | null = null;
  for (const key of [...seg.keyframes].sort((a, b) => a.offsetUs - b.offsetUs)) {
    if (atRest(key)) taken = null;
    else if ((taken ??= starts(key.offsetUs))) chosen.add(key);
  }
  return chosen;
}

/** The camera without hit moves, or without the ones that begin at a moment `starts` accepts */
function plainCamera(seg: VideoSegment, starts: (offsetUs: number) => boolean = () => true): VideoSegment {
  if (!hasHitMoves(seg)) return seg;
  const chosen = movingKeys(seg, starts);
  // Keys at rest hold the camera's own path for the moves that stay
  const all = seg.keyframes.every((key) => atRest(key) || chosen.has(key));
  if (!all && !chosen.size) return seg;
  const keyframes = seg.keyframes.flatMap((key): TransformKeyframe[] => {
    if (!key.hit || !(all || chosen.has(key))) return [key];
    if (key.id.startsWith(HIT_ID)) return [];
    const { hit, ...own } = key;
    for (const field of MOVED) if (hit[field]) own[field] = tidy((own[field] ?? 0) - hit[field]);
    return [own];
  });
  const plain = { ...seg, keyframes };
  if (!all) return plain;
  const { eased, mirrorEdges, motionBlur } = seg.forHits ?? {};
  if (eased) plain.keyframeInterpolation = "ease";
  if (mirrorEdges && seg.mirrorEdges !== undefined) delete plain.mirrorEdges;
  if (motionBlur && seg.motionBlur === HIT_BLUR) delete plain.motionBlur;
  if (!keyframes.length) delete plain.keyframeInterpolation;
  delete plain.forHits;
  return plain;
}

export const hasHitMoves = (seg: VideoSegment) => seg.keyframes.some((k) => k.hit);

const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

/** Times that keep the shape of an eased move when a spline runs through it */
function easedStops(keys: TransformKeyframe[]): number[] {
  const at = keys.map((k) => k.offsetUs).sort((a, b) => a - b);
  return at.slice(1).flatMap((to, i) => (to - at[i] > 150_000 ? [0.25, 0.5, 0.75].map((t) => Math.round(at[i] + (to - at[i]) * t)) : []));
}

const HIT_BLUR = 0.5;
const FRAME_SHAPE = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 };

function fillsFrame(draft: DraftDocument, seg: VideoSegment): boolean {
  const material = draft.materials.videos.find((m) => m.id === seg.materialId);
  if (seg.fitMode === "cover" || !material) return true;
  const { left, right, top, bottom } = seg.crop;
  const shape = (material.width * (1 - left - right)) / Math.max(1, material.height * (1 - top - bottom));
  return Math.abs(shape / FRAME_SHAPE[draft.aspectRatio] - 1) < 0.02;
}

function moveCamera(draft: DraftDocument, seg: VideoSegment, hits: Hit[]): VideoSegment {
  const plain = plainCamera(seg);
  const eased = plain.keyframeInterpolation !== "spline" && plain.keyframes.length > 1;
  const first = frameOf(draft, seg.targetRange.startUs);
  const startUs = seg.targetRange.startUs;
  const curves = hits.map((hit) => {
    const frame = frameOf(draft, hit.atUs);
    const curve = hit.kind === "punch" ? punch(hit.strength) : shake(hit.strength, hit.seed);
    // On whole frames, so the full move is seen on the frame of the hit
    const rows = curve.map(([at, ...values]) => [frameUs(draft, frame + Math.round(at * draft.fps)) - startUs, ...values]);
    const still = [frameUs(draft, frame - 1) - startUs, ...MOVED.map(() => 0)];
    return frame > first ? [still, ...rows] : rows;
  }).map((rows) => rows.filter((row, i) => i === 0 || row[0] > rows[i - 1][0]));

  const own = new Map(plain.keyframes.map((k) => [k.offsetUs, k]));
  const stops = [...own.keys(), ...seg.keyframes.map((k) => k.offsetUs), ...(eased ? easedStops(plain.keyframes) : []), ...curves.flatMap((rows) => rows.map((r) => r[0]))];
  const keyframes = [...new Set(stops)].sort((a, b) => a - b).map((offsetUs): TransformKeyframe => {
    const [base, now] = [keyedAt(plain, offsetUs), keyedAt(seg, offsetUs)];
    const added = curves.map((rows) => (offsetUs < rows[0][0] ? MOVED.map(() => 0) : spline(rows, offsetUs)));
    const hit: HitOffset = {};
    MOVED.forEach((field, i) => {
      const sum = added.reduce((s, values) => s + values[i], 0) * (field === "scale" ? base.scale : 1);
      hit[field] = tidy(now[field] - base[field] + sum);
    });
    const { scale, xOffset, yOffset, rotationDeg, opacity, bend, stretch, bow, bowX, blur, luma } = base;
    const key = { id: `${HIT_ID}${offsetUs}`, offsetUs, scale, xOffset, yOffset, rotationDeg, opacity, bend, stretch, bow, bowX, blur, luma, ...own.get(offsetUs), hit };
    for (const field of MOVED) key[field] = tidy(base[field] + (hit[field] ?? 0));
    return key;
  });
  const [needsEdges, needsBlur] = [seg.mirrorEdges === undefined, seg.motionBlur === undefined && !seg.window];
  return {
    ...seg,
    keyframes,
    keyframeInterpolation: "spline",
    // Black bars stay black: a mirror picture is only for clips that fill the frame
    ...(needsEdges && { mirrorEdges: fillsFrame(draft, seg) }),
    ...(needsBlur && { motionBlur: HIT_BLUR }),
    forHits: { ...seg.forHits, ...(eased && { eased }), ...(needsEdges && { mirrorEdges: true }), ...(needsBlur && { motionBlur: true }) },
  };
}

function effect(draft: DraftDocument, kind: EffectKind, frame: number, frames: number, intensity: number, strength?: EffectInstance["strength"]): EffectInstance {
  const startUs = frameUs(draft, frame);
  return {
    id: `${HIT_ID}${kind}-${frame}`, kind, name: EFFECT_CATALOG.find((e) => e.kind === kind)?.name ?? kind, enabled: true, zOrder: 9000,
    beatReactive: false, intensity: tidy(Math.min(1, intensity)), speed: 1, startUs, durationUs: frameUs(draft, frame + frames) - startUs, ...(strength && { strength }),
  };
}

function effectsOf(draft: DraftDocument, { atUs, kind, strength }: Hit): EffectInstance[] {
  const frame = frameOf(draft, atUs);
  const frames = (sec: number) => Math.max(2, Math.round(sec * draft.fps));
  if (kind === "flash") return [effect(draft, "hit-flash", frame, frames(0.2), 0.25 + 0.5 * strength)];
  if (kind === "split") {
    return [effect(draft, "rgb-prism", frame, frames(0.3), 0.35 + 0.65 * strength, [{ atUs: 0, value: 1 }, { atUs: 90_000, value: 0.5 }, { atUs: 300_000, value: 0 }])];
  }
  if (kind !== "glitch") return [];
  const tear = effect(draft, "frame-tear", frame, 1, 0.4 + 0.6 * strength);
  return strength >= 0.75 ? [tear, effect(draft, "frame-invert", frame + 1, 1, 0.8)] : [tear];
}

/** The V1 clip a camera move at this time would go to. Clips on a card or with a camera rig have no camera of their own */
function movable(draft: DraftDocument, atUs: number): VideoSegment | undefined {
  const us = onFrameUs(draft, atUs);
  return draft.videoSegments.find(
    (s) => s.trackIndex === 0 && !s.cornerPin && !s.screen && !s.motionRig && us >= s.targetRange.startUs && us < s.targetRange.startUs + s.targetRange.durationUs
  );
}

const usesCamera = (hit: Hit) => hit.kind === "punch" || hit.kind === "shake";

/** Whether there is something for this hit to move */
export const canHit = (draft: DraftDocument, hit: Hit) => !usesCamera(hit) || Boolean(movable(draft, hit.atUs));

/** Puts hit moves on the timeline as normal keyframes and effects. Each lands on the frame nearest to its time */
export function addHits(draft: DraftDocument, hits: Hit[]): DraftDocument {
  const byClip = Map.groupBy(hits.filter(usesCamera), (h) => movable(draft, h.atUs)?.id);
  const made = new Map(hits.flatMap((h) => effectsOf(draft, h)).map((fx) => [fx.id, fx]));
  return {
    ...draft,
    videoSegments: draft.videoSegments.map((seg) => {
      const mine = byClip.get(seg.id);
      return mine ? moveCamera(draft, seg, mine) : seg;
    }),
    effects: [...draft.effects.filter((fx) => !made.has(fx.id)), ...made.values()],
  };
}

/** Takes every hit move off again and gives the cameras back as they were. With times: the moves that begin from one up to the other */
export function removeHits(draft: DraftDocument, fromUs = 0, toUs = Infinity): DraftDocument {
  const inside = (us: number) => us >= fromUs && us < toUs;
  return {
    ...draft,
    videoSegments: draft.videoSegments.map((seg) => plainCamera(seg, (offsetUs) => inside(seg.targetRange.startUs + offsetUs))),
    effects: draft.effects.filter((fx) => !fx.id.startsWith(HIT_ID) || !inside(fx.startUs)),
  };
}
