/**
 * The promises of "Sync to music": the same seed gives the same edit, cuts and hits lie within half a
 * frame of the music map, and the chosen moment of a ramp is on screen on its beat.
 *   npx tsx scripts/qc/sync-test.ts
 */
import { addHits, canHit, frameUs, hasHitMoves, removeHits } from "@/engine/hitMoves";
import { landOn, momentsOf, shotAround, shotsOf } from "@/engine/landing";
import { followed, followedShare, musicLevel, songTimeUs } from "@/engine/musicFollow";
import { CUT_MODES, DEFAULT_SYNC, HIT_KINDS, PACES, planSync, timelineMusic, type SyncOptions } from "@/engine/musicSync";
import { evaluateSegmentTransform } from "@/engine/overlays";
import { repairDraft, toBase64 } from "@/engine/projectFile";
import { evaluateSpeedCurve } from "@/engine/speedCurves";
import { createDefaultAudioSegment, createDefaultSegmentFields, createEmptyDraft, US_PER_SEC, type BeatMap, type DraftDocument, type MusicHit, type VideoMaterial, type VideoSegment } from "@/engine/types";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ": " + detail : ""}`);
}
const sec = (v: number) => Math.round(v * US_PER_SEC);

/** 60 s at 127.3 beats a minute: quiet, building, loud from the drop at bar 9 on, quiet again */
function song(): BeatMap {
  const period = 60 / 127.3;
  const beatsUs = Array.from({ length: Math.floor(59 / period) }, (_, i) => sec(0.137 + i * period));
  const drop = beatsUs[32];
  const hits = beatsUs.flatMap((atUs, i): MusicHit[] => [
    { atUs: atUs + ((i * 7) % 5) * 1000, band: i % 2 ? "snare" : "kick", strength: atUs < drop ? 0.45 : 0.95 },
    { atUs: atUs + sec(period / 2), band: "hat", strength: 0.6 },
  ]);
  const curve = (f: (t: number) => number) => toBase64(Uint8Array.from({ length: 6000 }, (_, i) => Math.round(255 * f(i / 100))));
  return {
    bpm: 127.3, beatsUs, downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0), dropUs: drop, energyCurve: [], waveformPeaks: [], gear: 1,
    music: {
      steady: true, hits, dropsUs: [drop, beatsUs[80]],
      sections: [
        { startUs: 0, endUs: beatsUs[16], energy: 0.3 }, { startUs: beatsUs[16], endUs: drop, energy: 0.6 },
        { startUs: drop, endUs: beatsUs[104], energy: 1 }, { startUs: beatsUs[104], endUs: sec(60), energy: 0.25 },
      ],
      curves: { stepMs: 10, loud: curve((t) => (t < 30 ? t / 30 : 1)), low: curve(() => 0.5), mid: curve(() => 0), high: curve(() => 1) },
    },
  };
}

/** Footage with a hard cut every 2 to 5 s and a movement that stops in every shot */
function footage(id: string, seconds: number): VideoMaterial {
  const cutsUs: number[] = [];
  for (let t = 2.3, i = 0; t < seconds - 1; t += 2 + ((i++ * 13) % 7) * 0.5) cutsUs.push(sec(t));
  const values = new Uint8Array(seconds * 15);
  [0, ...cutsUs].forEach((c, i) => {
    const stop = Math.round((c / US_PER_SEC + 1.1) * 15);
    for (let k = stop - 7; k < stop; k++) if (k >= 0) values[k] = 80 + ((i * 37) % 150);
  });
  return {
    id, name: id, kind: "video", durationUs: sec(seconds), width: 1920, height: 1080, accentHex: "#000000",
    sceneCuts: { startUs: 0, endUs: sec(seconds), cutsUs }, movement: { startUs: 0, stepUs: Math.round(US_PER_SEC / 15), values: toBase64(values) },
  };
}

const clip = (id: string, material: string, at: number, length: number, from: number): VideoSegment => ({
  ...createDefaultSegmentFields(0), id, materialId: material, speed: 1, transitionIn: { kind: "none", durationUs: 0 },
  sourceRange: { startUs: sec(from), durationUs: sec(length) }, targetRange: { startUs: sec(at), durationUs: sec(length) },
});

function project(fps: number, segments: VideoSegment[], materials = [footage("a", 90), footage("b", 40)]): DraftDocument {
  const audio = createDefaultAudioSegment("s1", "song", sec(56), sec(2));
  audio.sourceRange = { startUs: sec(1.21), durationUs: sec(56) };
  return {
    ...createEmptyDraft(), id: "test", fps, activeAudioId: "song", videoSegments: segments, audioSegments: [audio], durationUs: sec(58),
    materials: { videos: materials, audios: [{ id: "song", name: "Song", kind: "uploaded", durationUs: sec(60), beatMap: song() }] },
  };
}

const raw = (fps: number) => project(fps, [clip("raw", "a", 0, 90, 0), clip("raw2", "b", 90, 40, 0)]);
const cutUp = (fps: number) =>
  project(fps, Array.from({ length: 12 }, (_, i) => clip(`c${i}`, i % 2 ? "a" : "b", i * 2.13, 2.13, i * 2.5 + 0.4)));

const off = (list: number[], t: number) => Math.min(...list.map((x) => Math.abs(x - t)));

// ---- every combination ----
const wrong: Record<string, string[]> = {};
const fail = (what: string, detail: string) => (wrong[what] ??= []).push(detail);
let runs = 0;
let ramps = 0;
let landings = 0;
for (const fps of [24, 25, 30, 60]) {
  for (const cuts of CUT_MODES) {
    const start = cuts === "new" ? raw(fps) : cutUp(fps);
    const before = JSON.stringify(start);
    const music = timelineMusic(start)!;
    const half = US_PER_SEC / fps / 2 + 1;
    for (const pace of PACES) {
      for (const seed of [1, 2, 99]) {
        const options: SyncOptions = { ...DEFAULT_SYNC, cuts, pace, seed, strength: seed === 2 ? 1 : 0.6 };
        const label = `${fps} fps ${cuts} ${pace} seed ${seed}`;
        const { draft, steps } = planSync(start, options);
        runs++;
        if (JSON.stringify(planSync(JSON.parse(before), options).draft) !== JSON.stringify(draft)) fail("same seed, same edit", label);
        if (JSON.stringify(start) !== before) fail("the project before stays as it was", label);
        const v1 = draft.videoSegments.filter((s) => s.trackIndex === 0).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
        v1.forEach((s, i) => {
          const next = v1[i + 1];
          const end = s.targetRange.startUs + s.targetRange.durationUs;
          if (next && cuts === "new" && end !== next.targetRange.startUs) fail("no gaps", `${label} at ${end}`);
          if (next && end > next.targetRange.startUs) fail("no overlaps", `${label} at ${end}`);
          if (!(s.targetRange.durationUs > sec(0.2))) fail("no slivers", `${label}: ${s.targetRange.durationUs}`);
          const moved = cuts === "new" || steps.some((x) => x.what !== "hit" && x.what !== "ramp" && x.atUs === s.targetRange.startUs);
          if (i > 0 && moved && off(music.beatsUs, s.targetRange.startUs) > half) fail("cuts within half a frame of a beat", `${label} at ${s.targetRange.startUs}`);
          const material = draft.materials.videos.find((m) => m.id === s.materialId)!;
          const [from, to] = [evaluateSpeedCurve(s, s.targetRange.startUs).sourceSec * 1e6, evaluateSpeedCurve(s, end).sourceSec * 1e6];
          if (from < -1 || to > material.durationUs + 1) fail("inside the footage", `${label} ${from} ${to}`);
          if (cuts === "new") {
            const shot = shotAround(material, (from + to) / 2)!;
            if (from < shot.startUs - 5 || to > shot.endUs + 5) fail("one shot per clip", `${label} ${s.id}: ${from}..${to} in ${shot.startUs}..${shot.endUs}`);
          }
          if (s.speedCurve === "custom" && s.land) {
            ramps++;
            const shown = evaluateSpeedCurve(s, s.land.atUs).sourceSec * 1e6;
            if (Math.abs(shown - s.land.sourceUs) > 1000) fail("the moment is on screen on the beat", `${label}: ${shown - s.land.sourceUs} us off`);
            if (off(music.beatsUs, s.land.atUs) > half) fail("ramps land on a beat", label);
            if (evaluateSpeedCurve(s, s.land.atUs).instantaneousRate > 0.7) fail("slow on the beat", label);
            landings++;
          }
        });
        for (const x of steps.filter((s) => s.what === "hit")) if (off(music.beatsUs, x.atUs) > half) fail("hits within half a frame of a beat", `${label} at ${x.atUs}`);
        if (new Set(draft.videoSegments.map((s) => s.id)).size !== draft.videoSegments.length) fail("ids are unique", label);
        if (cuts === "new") for (const d of music.dropsUs) if (!v1.some((s) => Math.abs(s.targetRange.startUs - d) <= half)) fail("a cut on every drop", `${label}: ${d}`);
        const { draft: read, notes } = repairDraft(JSON.parse(JSON.stringify(draft)));
        if (notes.length || JSON.stringify(read.videoSegments) !== JSON.stringify(draft.videoSegments) || JSON.stringify(read.materials) !== JSON.stringify(draft.materials)) fail("survives saving", `${label}: ${notes.join(" ")}`);
      }
    }
  }
}
for (const what of [
  "same seed, same edit", "the project before stays as it was", "no gaps", "no overlaps", "no slivers", "cuts within half a frame of a beat", "inside the footage", "one shot per clip",
  "the moment is on screen on the beat", "ramps land on a beat", "slow on the beat", "hits within half a frame of a beat", "ids are unique", "a cut on every drop", "survives saving",
]) check(`${what} (${runs} plans)`, !wrong[what], `${wrong[what]?.length} times, first ${wrong[what]?.[0]}`);
check("ramps were made", ramps > 100 && landings === ramps, `${ramps}`);

{
  const start = raw(30);
  const ids = (d: DraftDocument) => JSON.stringify(d.videoSegments.map((s) => [s.sourceRange, s.targetRange]));
  check("another seed gives another edit", ids(planSync(start, DEFAULT_SYNC).draft) !== ids(planSync(start, { ...DEFAULT_SYNC, seed: 2 }).draft));
  const count = (pace: SyncOptions["pace"]) => planSync(start, { ...DEFAULT_SYNC, pace }).draft.videoSegments.length;
  const [gap] = shotsOf(footage("a", 90)).slice(3);
  const holed = raw(30);
  holed.materials.videos[0].sceneCuts!.blank = [{ startUs: gap.startUs - 45_000, durationUs: gap.endUs - gap.startUs + 90_000 }];
  const shows = (d: DraftDocument) => planSync(d, DEFAULT_SYNC).draft.videoSegments.some((s) => s.materialId === "a" && s.sourceRange.startUs >= gap.startUs - 5 && s.sourceRange.startUs < gap.endUs);
  check("black gaps in the footage are not used", shows(start) && !shows(holed));
  check("a faster pace cuts more", count("calm") < count("normal") && count("normal") < count("fast"), `${count("calm")} ${count("normal")} ${count("fast")}`);
  const once = planSync(start, DEFAULT_SYNC).draft;
  const again = planSync(once, DEFAULT_SYNC).draft;
  check("syncing again starts from all the footage", new Set(again.videoSegments.map((s) => s.sourceRange.startUs)).size >= new Set(once.videoSegments.map((s) => s.sourceRange.startUs)).size * 0.8);
  check("syncing again does not pile up hits", Math.abs(again.effects.length - once.effects.length) <= 6, `${once.effects.length} then ${again.effects.length}`);
  const plain = planSync(start, { ...DEFAULT_SYNC, hits: [], ramps: false }).draft;
  check("without hits and ramps there are only cuts", !plain.effects.length && plain.videoSegments.every((s) => !s.keyframes.length && s.speedCurve === "none"));
  const says = (d: DraftDocument) => { try { planSync(d, DEFAULT_SYNC); return ""; } catch (e) { return (e as Error).message; } };
  check("says what is missing", /song/.test(says({ ...start, activeAudioId: null })) && /footage/.test(says({ ...start, videoSegments: [], materials: { ...start.materials, videos: [] } })));
}

// ---- what a person cut out, trimmed or built stays that way ----
{
  const parts = project(30, [clip("p1", "a", 0, 10, 0), clip("p2", "a", 10, 10, 50)]);
  const outside = (d: DraftDocument) => d.videoSegments.filter((s) => !(s.sourceRange.startUs + s.sourceRange.durationUs <= sec(10) + 5 || (s.sourceRange.startUs >= sec(50) - 5 && s.sourceRange.startUs + s.sourceRange.durationUs <= sec(60) + 5))).length;
  const once = planSync(parts, DEFAULT_SYNC).draft;
  const twice = planSync(once, { ...DEFAULT_SYNC, seed: 7 }).draft;
  check("footage that was cut out does not come back, also the second time", outside(once) === 0 && outside(twice) === 0, `${outside(once)} ${outside(twice)}`);

  const kept = planSync(cutUp(30), { ...DEFAULT_SYNC, cuts: "keep", strength: 1 }).draft;
  const trimmed = cutUp(30).videoSegments.every((s, i) => {
    const now = kept.videoSegments[i].sourceRange;
    return now.startUs >= s.sourceRange.startUs - 5 && now.startUs + now.durationUs <= s.sourceRange.startUs + s.sourceRange.durationUs + 5;
  });
  check("ramps stay inside the trim of a clip", trimmed);

  const take = footage("a", 120);
  take.sceneCuts = { startUs: 0, endUs: sec(120), cutsUs: [] };
  const still = { ...take, movement: { ...take.movement!, values: toBase64(new Uint8Array(1800)) } };
  const places = (m: VideoMaterial) => new Set(planSync(project(30, [clip("t", "a", 0, 58, 0)], [m]), DEFAULT_SYNC).draft.videoSegments.map((s) => Math.round(s.land!.sourceUs / 1e5))).size;
  check("one long take is shown at many moments", places(take) >= 10 && places(still) >= 10, `${places(take)} ${places(still)}`);

  const mask = { kind: "ai-matte" as const, bgMode: "teal-stage" as const, matteMaterialId: "made-1" };
  const cut = project(30, [{ ...clip("m", "a", 0, 58, 3), sourceRange: { startUs: sec(3), durationUs: sec(6) }, speed: 6 / 58, mask: mask as VideoSegment["mask"] }]);
  const first = planSync(cut, DEFAULT_SYNC);
  const wrongMatte = first.draft.videoSegments.filter((s) => s.mask?.matteMaterialId && (s.sourceRange.startUs < sec(3) - 5 || s.sourceRange.startUs + s.sourceRange.durationUs > sec(9) + 5));
  check("a cutout is only used on the footage it was made for", wrongMatte.length === 0 && first.draft.videoSegments.some((s) => s.mask?.matteMaterialId));

  const split = raw(30);
  split.videoSegments = [clip("s0", "a", 0, 10, 0), { ...clip("s1", "a", 10, 5, 20), yOffset: -0.25 }, clip("s2", "a", 15, 40, 30), { ...clip("v2", "b", 10, 5, 3), trackIndex: 1, yOffset: 0.25 }];
  const whole = planSync(split, DEFAULT_SYNC);
  check("split screens are taken apart before new cuts", whole.draft.videoSegments.every((s) => s.yOffset === 0 && s.trackIndex === 0) && whole.notes.some((n) => /Split/.test(n)));

  const layered = cutUp(30);
  layered.videoSegments.push({ ...clip("o1", "b", 1, 3.2, 5), trackIndex: 1 }, { ...clip("o2", "b", 4.26, 2, 9), trackIndex: 1 });
  const moved = planSync(layered, { ...DEFAULT_SYNC, cuts: "move" }).draft.videoSegments.filter((s) => s.trackIndex === 1).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  check("moving cuts never lays V2 clips over each other", moved[0].targetRange.startUs + moved[0].targetRange.durationUs <= moved[1].targetRange.startUs);

  const silent = { ...raw(30), audioSegments: [] };
  const placed = planSync(silent, DEFAULT_SYNC);
  check("a song that was not on the timeline is placed", placed.draft.audioSegments.length === 1 && placed.draft.audioSegments[0].targetRange.startUs === 0 && placed.notes.some((n) => /placed/.test(n)));
  const long = raw(30);
  long.audioSegments[0].sourceRange.durationUs = long.audioSegments[0].targetRange.durationUs = sec(15);
  check("says when the song is shorter than the edit", planSync(long, DEFAULT_SYNC).notes.some((n) => /song ends/.test(n)));
}

// ---- hit moves ----
for (const kind of HIT_KINDS) {
  const start = cutUp(30);
  const at = sec(3.337);
  const done = addHits(start, [{ atUs: at, kind, strength: 0.8, seed: 5 }]);
  const frame = frameUs(start, Math.round((at * 30) / 1e6));
  if (kind === "punch" || kind === "shake") {
    const seg = done.videoSegments.find((s) => hasHitMoves(s))!;
    const size = (us: number) => {
      const t = evaluateSegmentTransform(seg, us);
      return Math.abs(t.scale - 1) + Math.abs(t.xOffset) + Math.abs(t.yOffset) + Math.abs(t.rotationDeg) / 50;
    };
    const frames = Array.from({ length: 30 }, (_, i) => size(frameUs(start, Math.round((frame * 30) / 1e6) - 5 + i)));
    check(`${kind}: strongest on the frame of the hit, still before it and after it`, frames.indexOf(Math.max(...frames)) === 5 && frames[4] < 1e-6 && frames[29] < 1e-6, frames.map((f) => f.toFixed(3)).join(" "));
    check(`${kind}: few keys`, seg.keyframes.length <= 8, `${seg.keyframes.length}`);
  } else check(`${kind}: starts on the frame of the hit`, done.effects.some((e) => e.startUs === frame) && done.effects.every((e) => e.startUs >= frame));
  const cameras = (d: DraftDocument) => JSON.stringify(d.videoSegments.map((s) => [s.keyframes, s.keyframeInterpolation ?? "ease"]));
  const back = removeHits(done);
  check(`${kind}: comes off again, with all it switched on`, cameras(back) === cameras(start) && back.effects.length === 0 && back.videoSegments.every((s) => s.mirrorEdges === undefined && s.motionBlur === undefined && !s.forHits));
}
{
  const start = cutUp(30);
  const key = (id: string, at: number, scale: number) => ({ id, offsetUs: sec(at), scale, xOffset: 0.01, yOffset: 0, rotationDeg: 2, opacity: 1 });
  start.videoSegments[1].keyframes = [key("k1", 0, 1.1), key("k2", 1, 1.4), key("k3", 2, 1.2)];
  const seg = (d: DraftDocument) => d.videoSegments[1];
  const from = seg(start).targetRange.startUs;
  const first = addHits(start, [{ atUs: from + sec(1), kind: "shake", strength: 1, seed: 3 }]);
  const both = addHits(first, [{ atUs: from + sec(1.2), kind: "punch", strength: 1, seed: 4 }]);
  const far = evaluateSegmentTransform(seg(both), from + sec(0.5)).scale - evaluateSegmentTransform(seg(start), from + sec(0.5)).scale;
  check("a camera of its own goes on under the hits", Math.abs(far) < 0.01, `${far}`);
  const back = seg(removeHits(both));
  const same = back.keyframes.length === 3 && back.keyframes.every((k, i) => Math.abs(k.scale - [1.1, 1.4, 1.2][i]) < 1e-5 && Math.abs(k.rotationDeg - 2) < 1e-5 && k.id === `k${i + 1}`);
  check("two hits on top of it come off and leave it as it was", same && (back.keyframeInterpolation ?? "ease") === "ease", JSON.stringify(back.keyframes));
}

{
  const start = cutUp(30);
  const [from, end] = [start.videoSegments[1].targetRange.startUs, start.videoSegments[2].targetRange.startUs];
  const shakes = [from + sec(0.3), from + sec(1.9), end].map((atUs, i) => ({ atUs, kind: "shake" as const, strength: 1, seed: i }));
  const flash = { atUs: end, kind: "flash" as const, strength: 1, seed: 1 };
  const done = addHits(start, [...shakes, flash]);
  const cleared = removeHits(done, from, end);
  check("clearing one clip takes moves that reach past its end and leaves the next clip", !hasHitMoves(cleared.videoSegments[1]) && hasHitMoves(cleared.videoSegments[2]) && cleared.effects.length === 1);
  const one = removeHits(done, from, from + sec(1));
  const pose = (d: DraftDocument, us: number) => evaluateSegmentTransform(d.videoSegments[1], us);
  check("clearing a stretch leaves the later move whole", pose(one, from + sec(0.3)).scale === 1 && Math.abs(pose(one, from + sec(1.9)).scale - pose(done, from + sec(1.9)).scale) < 1e-6);
}

{
  const tall: DraftDocument = { ...cutUp(30), aspectRatio: "9:16" };
  const hit = { atUs: sec(3), kind: "shake" as const, strength: 1, seed: 1 };
  const edges = (fitMode: "contain" | "cover") => addHits({ ...tall, videoSegments: tall.videoSegments.map((s) => ({ ...s, fitMode })) }, [hit]).videoSegments.find(hasHitMoves)!.mirrorEdges;
  check("black bars stay black under a shake, a full picture gets mirrored edges", edges("contain") === false && edges("cover") === true);
  check("a camera hit with no clip is known to do nothing", !canHit(tall, { ...hit, atUs: sec(50) }) && canHit(tall, hit) && canHit(tall, { ...hit, atUs: sec(50), kind: "flash" }));
}

// ---- landing by hand ----
{
  const material = footage("a", 90);
  const seg = clip("x", "a", 4, 2, 10);
  const shot = shotAround(material, sec(10))!;
  const [moment] = momentsOf(material, shot.startUs, shot.endUs);
  check("a moment is where the movement stops", Boolean(moment) && Math.abs(moment.sourceUs - (material.sceneCuts!.cutsUs.findLast((c) => c <= sec(10))! + sec(1.1))) < sec(0.1), JSON.stringify(moment));
  let worst = 0;
  for (const at of [4, 4.2, 4.9, 5.5, 5.95]) {
    const done = landOn(seg, material, { sourceUs: moment.sourceUs, atUs: sec(at) });
    worst = Math.max(worst, Math.abs(evaluateSpeedCurve(done, sec(at)).sourceSec * 1e6 - moment.sourceUs));
  }
  check("lands wherever the beat is in the clip", worst < 1000, `${worst} us`);
  const error = (f: () => unknown) => { try { f(); return ""; } catch (e) { return (e as Error).message; } };
  check("a beat outside the clip is refused", error(() => landOn(seg, material, { sourceUs: moment.sourceUs, atUs: sec(9) })) !== "");
  check("too little footage is refused", error(() => landOn({ ...seg, targetRange: { startUs: 0, durationUs: sec(50) } }, material, { sourceUs: moment.sourceUs, atUs: sec(49) })).includes("too little"));
}

// ---- following the music ----
{
  const d = raw(30);
  const beat = timelineMusic(d)!.beatsUs[20];
  const frame = frameUs(d, Math.round((beat * 30) / 1e6));
  check("a moved and trimmed song is followed at its place", songTimeUs(d, sec(3)) === sec(2.21) && songTimeUs(d, sec(1)) === null);
  check("the beat is fullest on its frame", musicLevel(d, "beat", frame) > 0.75 && musicLevel(d, "beat", frame - 33_334) < 0.3 && musicLevel(d, "beat", frame + 150_000) < 0.4);
  check("loudness follows the curve", Math.abs(musicLevel(d, "loud", sec(10)) - (10 + 1 / 60 - 0.79) / 30) < 0.01, `${musicLevel(d, "loud", sec(10))}`);
  check("strength 1 is silent without the music", followedShare(d, [{ value: "strength", part: "beat", amount: 1 }], sec(1)) === 0 && followedShare(d, undefined, sec(1)) === 1);
  check("amounts add up", Math.abs(followed(d, [{ value: "zoom", part: "high", amount: 0.2 }, { value: "zoom", part: "low", amount: 0.1 }], "zoom", sec(5)) - 0.25) < 0.002);
}

console.log(failures ? `${failures} failed` : "all sync checks passed");
process.exit(failures ? 1 : 0);
