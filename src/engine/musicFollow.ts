import { fromBase64, toBase64 } from "./projectFile";
import type { MusicMap } from "./musicMap";
import {
  US_PER_SEC, type BeatMap, type DraftDocument, type FollowValue, type MusicData, type MusicFollow, type MusicHit,
  type MusicPart, type VideoSegment,
} from "./types";

/**
 * Values that follow the music. Preview and export both ask here, and the answer depends only on
 * the project and the time, so they always show the same.
 */

export const MUSIC_PARTS: readonly MusicPart[] = ["kick", "snare", "hat", "beat", "bar", "loud", "low", "mid", "high"];
const LEVELS = ["loud", "low", "mid", "high"] as const;

/** Which values each kind of item can move with the music, and the most `amount` can be */
export const FOLLOW_VALUES = {
  clip: { zoom: 1, shake: 1, turn: 45, x: 0.5, y: 0.5, bend: 1, blur: 40 },
  effect: { strength: 1 },
  text: { size: 1 },
  sticker: { size: 1, strength: 1 },
} as const satisfies Record<string, Partial<Record<FollowValue, number>>>;

/** How long a hit takes to die away when the project does not say */
const RELEASE_US: Record<MusicPart, number> = { kick: 260_000, snare: 300_000, hat: 120_000, beat: 300_000, bar: 700_000, loud: 0, low: 0, mid: 0, high: 0 };

/** The analysis as it is kept in a project */
export function packMusic({ steady, hits, sections, dropsUs, curves }: MusicMap): MusicData {
  const { stepMs, loud, low, mid, high } = curves;
  return { steady, hits, sections, dropsUs, curves: { stepMs, loud: toBase64(loud), low: toBase64(low), mid: toBase64(mid), high: toBase64(high) } };
}

/** The song's own time at a timeline time, or null while it does not play. Without a clip on the timeline the song starts at 0 */
export function songTimeUs(draft: DraftDocument, us: number): number | null {
  const clips = draft.audioSegments.filter((s) => s.materialId === draft.activeAudioId);
  if (!clips.length) return us;
  const clip = clips.findLast((s) => us >= s.targetRange.startUs && us < s.targetRange.startUs + s.targetRange.durationUs);
  return clip ? clip.sourceRange.startUs + (us - clip.targetRange.startUs) * (clip.speed || 1) : null;
}

export const activeBeatMap = (draft: DraftDocument): BeatMap | null =>
  draft.materials.audios.find((a) => a.id === draft.activeAudioId)?.beatMap ?? null;

interface Unpacked {
  drums: Record<MusicHit["band"], MusicHit[]>;
  curves: Record<(typeof LEVELS)[number], Uint8Array>;
}
const unpacked = new WeakMap<MusicData, Unpacked>();

function unpack(music: MusicData): Unpacked {
  const known = unpacked.get(music);
  if (known) return known;
  const of = (band: MusicHit["band"]) => music.hits.filter((h) => h.band === band);
  const curve = (key: (typeof LEVELS)[number]) => fromBase64(music.curves[key]) ?? new Uint8Array(0);
  const fresh = {
    drums: { kick: of("kick"), snare: of("snare"), hat: of("hat") },
    curves: { loud: curve("loud"), low: curve("low"), mid: curve("mid"), high: curve("high") },
  };
  unpacked.set(music, fresh);
  return fresh;
}

/** Index of the last entry at or before `us`, -1 without one */
export function lastBefore(count: number, at: (i: number) => number, us: number): number {
  let [lo, hi] = [0, count];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(mid) <= us) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** How strongly a part of the song sounds at a moment of the song, 0..1 */
export function songLevel(map: BeatMap, part: MusicPart, songUs: number, releaseUs = RELEASE_US[part]): number {
  if (part === "loud" || part === "low" || part === "mid" || part === "high") {
    if (!map.music || songUs < 0) return 0;
    const curve = unpack(map.music).curves[part];
    const x = songUs / 1000 / map.music.curves.stepMs;
    const i = Math.floor(x);
    if (i >= curve.length) return 0;
    const next = curve[Math.min(curve.length - 1, i + 1)];
    return (curve[i] + (next - curve[i]) * (x - i)) / 255;
  }
  const drums = part !== "beat" && part !== "bar" && map.music ? unpack(map.music).drums[part] : null;
  const times = part === "bar" ? map.downbeatsUs : map.beatsUs;
  const count = drums ? drums.length : times.length;
  const at = (i: number) => (drums ? drums[i].atUs : times[i]);
  let level = 0;
  // A quiet hit does not cut off a loud one that is still dying away
  for (let i = lastBefore(count, at, songUs); i >= 0 && songUs - at(i) < releaseUs; i--) {
    const left = 1 - (songUs - at(i)) / releaseUs;
    level = Math.max(level, (drums ? drums[i].strength : 1) * left * left);
  }
  return level;
}

/** Level of a part at a timeline time. A hit already counts on the frame that is nearest to it */
export function musicLevel(draft: DraftDocument, part: MusicPart, us: number, releaseUs?: number): number {
  const map = activeBeatMap(draft);
  const songUs = map && songTimeUs(draft, us + US_PER_SEC / Math.max(1, draft.fps) / 2);
  return map && songUs !== null && songUs !== undefined ? songLevel(map, part, songUs, releaseUs) : 0;
}

const listOf = (follow: MusicFollow[] | undefined, value: FollowValue) => follow?.filter((f) => f.value === value) ?? [];

/** What the music adds to one value of an item */
export function followed(draft: DraftDocument, follow: MusicFollow[] | undefined, value: FollowValue, us: number): number {
  return listOf(follow, value).reduce((sum, f) => sum + f.amount * musicLevel(draft, f.part, us, f.releaseUs), 0);
}

/** The share of an effect's or a sticker's strength that is left, 1 when it does not follow the music */
export function followedShare(draft: DraftDocument, follow: MusicFollow[] | undefined, us: number): number {
  return listOf(follow, "strength").reduce((share, f) => share * (1 - f.amount * (1 - musicLevel(draft, f.part, us, f.releaseUs))), 1);
}

const wave = (sec: number, hz: number, phase: number) => Math.sin(2 * Math.PI * (sec * hz + phase)) * 0.65 + Math.sin(2 * Math.PI * (sec * hz * 1.71 + phase * 2.3)) * 0.35;

/** A clip's camera with what the music adds. Position, turn and zoom of a shake each swing at a pace of their own */
export function followedCamera<T extends Record<"scale" | "xOffset" | "yOffset" | "rotationDeg" | "bend" | "blur", number>>(
  draft: DraftDocument, seg: VideoSegment, pose: T, us: number
): T {
  if (!seg.follow?.length) return pose;
  const add = (value: FollowValue) => followed(draft, seg.follow, value, us);
  const shake = add("shake");
  const sec = us / US_PER_SEC;
  return {
    ...pose,
    scale: Math.max(0.05, pose.scale * (1 + add("zoom") + shake * 0.05 * (1 + wave(sec, 4.1, 0.37)))),
    xOffset: pose.xOffset + add("x") + shake * 0.035 * wave(sec, 5.3, 0.11),
    yOffset: pose.yOffset + add("y") + shake * 0.045 * wave(sec, 6.1, 0.63),
    rotationDeg: pose.rotationDeg + add("turn") + shake * 3.5 * wave(sec, 3.7, 0.29),
    bend: pose.bend + add("bend"),
    blur: Math.max(0, pose.blur + add("blur")),
  };
}
