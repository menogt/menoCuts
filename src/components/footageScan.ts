"use client";

import { Input, MATROSKA, MP4, QTFF, UrlSource, VideoSampleSink, WEBM } from "mediabunny";
import { footageMaterials } from "@/engine/aiDirectorRecut";
import { lumaSignature, meanDiff } from "@/engine/clientMatting";
import { fromBase64, toBase64 } from "@/engine/projectFile";
import { US_PER_SEC, type DraftDocument, type FootageMovement, type SceneCuts, type VideoMaterial } from "@/engine/types";
import { mediaRuntime } from "./mediaRuntime";

/**
 * Finds the hard cuts and the movement in footage. Every file is decoded once, in order and very small,
 * and neighbouring frames are compared.
 */

export interface FootageFacts {
  sceneCuts: SceneCuts;
  movement: FootageMovement;
}

interface Range {
  startUs: number;
  endUs: number;
}

/** A frame as brightness, 0..255, WIDTH x HEIGHT values */
export interface SmallFrame {
  atUs: number;
  luma: Uint8Array;
}

/** What changed between two moments: the mean difference in brightness, 0..255 */
interface Change {
  fromUs: number;
  toUs: number;
  amount: number;
}

export const WIDTH = 64;
export const HEIGHT = 36;
/** Frames drawn below each other before they are read, because reading back from the graphics card takes longer than decoding */
const AT_ONCE = 32;
const MAX_FILE_US = 600 * US_PER_SEC;

/** Two frames of the same shot rarely differ more */
const CUT_CHANGE = 18;
/** A flash is over and the same picture is back within this time */
const FLASH_US = 210_000;
/** Pictures that match this well, whatever their brightness, are the same */
const SAME_LOOK = 0.8;
/** How far a camera may move between two frames, in pixels of the small frame */
const MAX_SLIDE = 28;
/** Less change than this between two frames is noise on a drawing that is held */
const HELD_CHANGE = 1;
/** Animation holds a drawing for up to three frames. A longer rest is a real one */
const LONGEST_HOLD_US = 130_000;
/** Brightness of a frame without a picture spreads no further than this. Even a very dark shot has more */
const FLAT_SPREAD = 2;
const SHORTEST_BLANK_US = 150_000;
const STEP_US = Math.round(US_PER_SEC / 15);
/** This much change in every fifteenth of a second is a byte of 255 */
const FASTEST = 60;

const difference = (a: Uint8Array, b: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};

/** One tone all over, whatever the tone */
function isFlat(luma: Uint8Array): boolean {
  let [sum, squares] = [0, 0];
  for (const v of luma) {
    sum += v;
    squares += v * v;
  }
  return squares / luma.length - (sum / luma.length) ** 2 <= FLAT_SPREAD ** 2;
}

/** Black bars must not make two shots look alike */
const DARK = 10;

/** 1 = b, moved by dx and dy, shows the same as a, also when it is brighter or has less contrast. 0 without any structure */
function likeness(a: Uint8Array, b: Uint8Array, dx = 0, dy = 0): number {
  let [n, sa, sb, saa, sbb, sab] = [0, 0, 0, 0, 0, 0];
  for (let y = Math.max(0, -dy); y < Math.min(HEIGHT, HEIGHT - dy); y++) {
    for (let x = Math.max(0, -dx); x < Math.min(WIDTH, WIDTH - dx); x++) {
      const [p, q] = [a[y * WIDTH + x], b[(y + dy) * WIDTH + x + dx]];
      if (p < DARK && q < DARK) continue;
      n++;
      sa += p;
      sb += q;
      saa += p * p;
      sbb += q * q;
      sab += p * q;
    }
  }
  const spread = (saa - (sa * sa) / n) * (sbb - (sb * sb) / n);
  return spread > n * n ? (sab - (sa * sb) / n) / Math.sqrt(spread) : 0;
}

/** True when b is a after a move of the camera. Every second place will do, because the pictures are soft */
function hasSlid(a: Uint8Array, b: Uint8Array): boolean {
  for (let dy = -HEIGHT / 2; dy <= HEIGHT / 2; dy += 2) {
    for (let dx = -MAX_SLIDE; dx <= MAX_SLIDE; dx += 2) {
      if (likeness(a, b, dx, dy) > SAME_LOOK) return true;
    }
  }
  return false;
}

/** Reads frames in order and keeps only the few it still needs */
export class FootageReader {
  private readonly cutsUs: number[] = [];
  private readonly changes: Change[] = [];
  private frames: SmallFrame[] = [];
  /** How much each of `frames` differs from the one before it */
  private jumps: number[] = [];
  private readonly gapsUs: number[] = [];
  /** Index in `frames` of the next one to judge */
  private next = 1;
  /** When the picture last changed */
  private changedUs = 0;
  /** Runs of flat frames. A run ends with the first frame that shows something */
  private readonly flat: Range[] = [];

  get hasFrames(): boolean {
    return this.frames.length > 0;
  }

  add(frame: SmallFrame): void {
    const last = this.frames.at(-1);
    if (last && frame.atUs <= last.atUs) return;
    if (!last) this.changedUs = frame.atUs;
    const run = this.flat.at(-1);
    if (run?.endUs === Infinity) {
      if (!isFlat(frame.luma)) run.endUs = frame.atUs;
    } else if (isFlat(frame.luma)) {
      this.flat.push({ startUs: last ? frame.atUs : -Infinity, endUs: Infinity });
    }
    this.frames.push(frame);
    this.jumps.push(last ? difference(last.luma, frame.luma) : 0);
    if (last) this.gapsUs.push(frame.atUs - last.atUs);
    while (this.next < this.frames.length && frame.atUs - this.frames[this.next].atUs > FLASH_US) this.judge();
    const old = this.frames.findIndex((f) => f.atUs >= this.frames[this.next - 1].atUs - FLASH_US);
    this.frames.splice(0, old);
    this.jumps.splice(0, old);
    this.next -= old;
  }

  /** `startUs` and `endUs` are the range that was read */
  finish({ startUs, endUs }: Range): FootageFacts {
    while (this.next < this.frames.length) this.judge();
    const frameUs = this.gapsUs.sort((a, b) => a - b)[this.gapsUs.length >> 1] ?? 0;
    const blank = this.blanks(frameUs * 2.5);
    // A picture may fade away, so the edges are cuts of their own and count more than a cut found next to them
    const edges = blank.flatMap((b) => [b.startUs, b.endUs]).filter((t) => t > startUs && t < endUs);
    const cutsUs = [...this.cutsUs.filter((t) => !edges.some((e) => Math.abs(e - t) < frameUs * 2.5)), ...edges].sort((a, b) => a - b);
    const ranges = blank.map((b) => ({ startUs: Math.max(startUs, b.startUs), durationUs: Math.min(endUs, b.endUs) - Math.max(startUs, b.startUs) }));
    return { sceneCuts: { startUs, endUs, cutsUs, ...(ranges.length && { blank: ranges }) }, movement: movementOf(this.changes, { startUs, endUs }, frameUs) };
  }

  /** Stretches that are long enough. A frame or two of something between two of them does not part them */
  private blanks(gapUs: number): Range[] {
    const joined: Range[] = [];
    for (const run of this.flat) {
      const last = joined.at(-1);
      if (last && run.startUs - last.endUs < gapUs) last.endUs = run.endUs;
      else joined.push({ ...run });
    }
    return joined.filter((b) => b.endUs - b.startUs >= SHORTEST_BLANK_US);
  }

  private judge(): void {
    const at = this.next++;
    const [fromUs, toUs, amount] = [this.frames[at - 1].atUs, this.frames[at].atUs, this.jumps[at]];
    if (this.isCut(at)) {
      // A flash on a cut changes the picture twice, but it is one cut
      if (toUs - (this.cutsUs.at(-1) ?? -Infinity) > FLASH_US / 2) this.cutsUs.push(toUs);
      this.changedUs = toUs;
    } else if (amount < HELD_CHANGE) {
      this.changes.push({ fromUs, toUs, amount });
    } else {
      // The movement to a new drawing went on while the one before was held
      this.changes.push({ fromUs: Math.min(fromUs, Math.max(this.changedUs, toUs - LONGEST_HOLD_US)), toUs, amount });
      this.changedUs = toUs;
    }
  }

  /**
   * A cut changes the picture once and for good. A flash comes back, a camera only moves the picture, and in
   * fast action every frame is new. A cut next to fast action has a calm side.
   */
  private isCut(at: number): boolean {
    const { frames, jumps } = this;
    const jump = jumps[at];
    if (jump < CUT_CHANGE) return false;
    const [a, b] = [frames[at - 1], frames[at]];
    const most = (from: number, to: number) =>
      Math.max(0, ...jumps.slice(from, to).filter((_, i) => Math.abs(frames[from + i].atUs - b.atUs) <= LONGEST_HOLD_US));
    const [earlier, later] = [most(0, at), most(at + 1, jumps.length)];
    const calm = Math.min(earlier, later) <= jump * 0.25;
    if (Math.max(earlier, later) > jump * (calm ? 1.6 : 0.6)) return false;
    const before = frames.slice(0, at).filter((f) => f.atUs >= a.atUs - FLASH_US);
    const after = frames.slice(at).filter((f) => f.atUs <= b.atUs + FLASH_US);
    const small = Math.min(CUT_CHANGE, jump * 0.35);
    if (before.some((x) => after.some((y) => difference(x.luma, y.luma) < small || likeness(x.luma, y.luma) > SAME_LOOK))) return false;
    return !hasSlid(a.luma, b.luma);
  }
}

/** Adds up the changes in every step. A byte stands for the speed of the change, whatever the length of a step */
function movementOf(changes: Change[], { startUs, endUs }: Range, frameUs: number): FootageMovement {
  const stepUs = Math.max(STEP_US, Math.round(frameUs));
  const sums = new Float64Array(Math.max(1, Math.ceil((endUs - startUs) / stepUs)));
  for (const { fromUs, toUs, amount } of changes) {
    const last = Math.min(sums.length - 1, Math.floor((toUs - startUs) / stepUs));
    for (let i = Math.max(0, Math.floor((fromUs - startUs) / stepUs)); i <= last; i++) {
      const from = startUs + i * stepUs;
      sums[i] += amount * Math.max(0, Math.min(toUs, from + stepUs) - Math.max(fromUs, from)) / (toUs - fromUs);
    }
  }
  const scale = (255 / FASTEST) * (STEP_US / stepUs);
  return { startUs, stepUs, values: toBase64(Uint8Array.from(sums, (sum) => Math.min(255, Math.round(sum * scale)))) };
}

async function decodeFile(url: string, range: Range, signal: AbortSignal, onProgress: (share: number) => void): Promise<FootageFacts> {
  const input = new Input({
    // Without this a dead URL is asked again for ever
    source: new UrlSource(url, { getRetryDelay: () => null }),
    formats: [MP4, QTFF, WEBM, MATROSKA],
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error("No decoder for this video.");
    const canvas = new OffscreenCanvas(WIDTH, HEIGHT * AT_ONCE);
    const ctx = canvas.getContext("2d", { willReadFrequently: false });
    if (!ctx) throw new Error("No canvas to read the frames with.");
    // Otherwise single pixels of a large frame are picked, and they flicker
    ctx.imageSmoothingQuality = "medium";
    const reader = new FootageReader();
    let drawn: number[] = [];
    const readDrawn = () => {
      if (!drawn.length) return;
      const luma = lumaOf(ctx.getImageData(0, 0, WIDTH, HEIGHT * drawn.length).data);
      drawn.forEach((atUs, i) => reader.add({ atUs, luma: luma.slice(i * WIDTH * HEIGHT, (i + 1) * WIDTH * HEIGHT) }));
      onProgress((drawn[drawn.length - 1] - range.startUs) / (range.endUs - range.startUs));
      drawn = [];
    };
    for await (const sample of new VideoSampleSink(track).samples(range.startUs / US_PER_SEC, range.endUs / US_PER_SEC)) {
      sample.draw(ctx, 0, HEIGHT * drawn.length, WIDTH, HEIGHT);
      // Rounded up, so that a seek to this time shows this frame and not the one before
      drawn.push(Math.ceil(sample.timestamp * US_PER_SEC));
      sample.close();
      signal.throwIfAborted();
      if (drawn.length === AT_ONCE) readDrawn();
    }
    readDrawn();
    if (!reader.hasFrames) throw new Error("No frame came out of the decoder.");
    return reader.finish(range);
  } finally {
    input.dispose();
  }
}

function lumaOf(rgba: Uint8ClampedArray): Uint8Array {
  const luma = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < luma.length; i++) luma[i] = Math.round(0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2]);
  return luma;
}

const SEEKS_PER_SEC = 10;
const SEEK_CUT_CHANGE = 0.12;
/** One seek for every sample is slow, so longer footage is left alone */
const MAX_SEEK_US = 40 * US_PER_SEC;

/** For files that only the browser's own player can read */
async function seekFile(id: string, range: Range, signal: AbortSignal, onProgress: (share: number) => void): Promise<FootageFacts | null> {
  const { startUs, endUs } = range;
  if (endUs - startUs > MAX_SEEK_US) return null;
  const canvas = document.createElement("canvas");
  const at = async (us: number) => {
    signal.throwIfAborted();
    const frame = await mediaRuntime.seekVideoExact(id, us / US_PER_SEC).catch(() => null);
    return frame && lumaSignature(frame.source, canvas);
  };
  const step = US_PER_SEC / SEEKS_PER_SEC;
  const cutsUs: number[] = [];
  const changes: Change[] = [];
  let lastUs = startUs;
  let last = await at(startUs);
  for (let us = startUs + step; us < endUs; us += step) {
    const sig = await at(us);
    if (!sig) continue;
    const change = last ? meanDiff(last, sig) : 0;
    if (last && change > SEEK_CUT_CHANGE) {
      // Narrow the cut down to about one frame
      let [lo, hi, loSig, hiSig] = [lastUs, us, last, sig];
      for (let i = 0; i < 2; i++) {
        const mid = (lo + hi) / 2;
        const midSig = await at(mid);
        if (!midSig) break;
        if (meanDiff(loSig, midSig) > meanDiff(midSig, hiSig)) [hi, hiSig] = [mid, midSig];
        else [lo, loSig] = [mid, midSig];
      }
      cutsUs.push(Math.round((lo + hi) / 2));
    } else {
      changes.push({ fromUs: lastUs, toUs: us, amount: change * 255 });
    }
    last = sig;
    lastUs = us;
    onProgress((us - startUs) / (endUs - startUs));
  }
  return last && { sceneCuts: { startUs, endUs, cutsUs }, movement: movementOf(changes, range, step) };
}

/** The part of a file that the clips on V1 show, from the first to the last moment */
export function usedRange(draft: DraftDocument, material: VideoMaterial): Range | null {
  const used = draft.videoSegments.filter((s) => s.trackIndex === 0 && s.materialId === material.id).map((s) => s.sourceRange);
  if (!used.length || material.kind !== "video") return null;
  return {
    startUs: Math.max(0, Math.min(...used.map((r) => r.startUs))),
    endUs: Math.min(material.durationUs, Math.max(...used.map((r) => r.startUs + r.durationUs))),
  };
}

const isWithin = (range: Range, startUs: number, endUs: number) => startUs <= range.startUs && endUs >= range.endUs;

function covers({ sceneCuts, movement }: Partial<FootageFacts>, range: Range): boolean {
  if (!sceneCuts || !movement || !isWithin(range, sceneCuts.startUs, sceneCuts.endUs)) return false;
  return isWithin(range, movement.startUs, movement.startUs + movement.stepUs * (fromBase64(movement.values)?.length ?? 0));
}

/** Whether two stretches are worth reading as one */
const isNear = (a: Range, b: Range) => a.startUs - b.endUs < 60 * US_PER_SEC && b.startUs - a.endUs < 60 * US_PER_SEC;

/** Stretches of footage by the id of their file */
export type FootageParts = Record<string, { startUs: number; endUs: number }>;

/** What was found, by the address of the file. An edit that undo brings back may not know it any more */
const scanned = new Map<string, FootageFacts>();

/**
 * Cuts and movement of the footage on V1, or of the files in the media bin while V1 is empty, or of the `parts` given by file.
 * Only files with something new are in the answer. `onProgress` gets 0..1
 */
export async function scanFootage(
  draft: DraftDocument, signal: AbortSignal, onProgress?: (share: number) => void, parts?: FootageParts
): Promise<Map<string, FootageFacts>> {
  const onV1 = draft.materials.videos.filter((m) => usedRange(draft, m));
  const isV1Empty = !draft.videoSegments.some((s) => s.trackIndex === 0);
  const wanted = parts ? draft.materials.videos.filter((m) => parts[m.id]) : isV1Empty ? footageMaterials(draft) : onV1;
  const found = new Map<string, FootageFacts>();
  const jobs: Array<{ material: VideoMaterial; url: string; range: Range }> = [];
  for (const material of wanted) {
    const url = mediaRuntime.mediaUrl(material.id);
    const part = parts?.[material.id];
    const range = part
      ? { startUs: Math.max(0, part.startUs), endUs: Math.min(material.durationUs, part.endUs, part.startUs + MAX_FILE_US) }
      : (usedRange(draft, material) ?? { startUs: 0, endUs: Math.min(material.durationUs, MAX_FILE_US) });
    if (material.kind !== "video" || !url || range.endUs <= range.startUs || covers(material, range)) continue;
    const known = scanned.get(url);
    if (known && covers(known, range)) found.set(material.id, known);
    else jobs.push({ material, url, range: known && isNear(known.sceneCuts, range) ? { startUs: Math.min(range.startUs, known.sceneCuts.startUs), endUs: Math.max(range.endUs, known.sceneCuts.endUs) } : range });
  }

  const total = jobs.reduce((sum, { range }) => sum + range.endUs - range.startUs, 0);
  let done = 0;
  for (const { material, url, range } of jobs) {
    const length = range.endUs - range.startUs;
    const report = (share: number) => onProgress?.((done + Math.max(0, Math.min(1, share)) * length) / total);
    const facts = await decodeFile(url, range, signal, report).catch((err) => {
      signal.throwIfAborted();
      console.warn(`"${material.name}" is read by seeking, because it could not be decoded:`, err);
      return seekFile(material.id, range, signal, report);
    });
    if (facts) {
      scanned.set(url, facts);
      found.set(material.id, facts);
    }
    done += length;
  }
  return found;
}
