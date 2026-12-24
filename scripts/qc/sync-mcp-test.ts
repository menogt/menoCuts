/**
 * The music tools for agents without a browser: what get_beats says, how beats, moments, landings, follows and hits go in and out.
 *   npx tsx scripts/qc/sync-mcp-test.ts
 */
import { hasHitMoves } from "@/engine/hitMoves";
import { planSync } from "@/engine/musicSync";
import { toBase64 } from "@/engine/projectFile";
import { evaluateSpeedCurve } from "@/engine/speedCurves";
import { createDefaultAudioSegment, createEmptyDraft, US_PER_SEC, type DraftDocument, type MusicHit } from "@/engine/types";
import { z } from "zod";
import {
  beatFix, changeHits, clipSchema, describeBeats, describeMoments, describePlan, describeProject, effectSchema, footagePart, footageToLand, hitSchema, missedHits, setClips,
  setOverlays, setTexts, songOf, stickerSchema, syncOptions, syncShape, textSchema, warnings,
} from "../../mcp/timeline";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 400)}`}`);
}
/** The message of a refusal, or null when it went through */
function refusal(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (err) {
    return String(err);
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sec = (s: number) => Math.round(s * US_PER_SEC);

/** 120 beats a minute: kick on every beat, a strong snare on every second one, hats between */
function project(seconds = 60): DraftDocument {
  const beatsUs = Array.from({ length: seconds * 2 }, (_, i) => sec(i / 2));
  const hits = beatsUs.flatMap((atUs, i): MusicHit[] => [
    { atUs, band: "kick", strength: i % 4 ? 0.3 : 1 },
    ...(i % 2 ? [{ atUs, band: "snare" as const, strength: 0.5 + (i % 50) / 100 }] : []),
    { atUs: atUs + sec(0.25), band: "hat", strength: 0.9 },
  ]);
  const curve = toBase64(new Uint8Array(seconds * 100).fill(128));
  const values = new Uint8Array(20 * 15);
  for (const stop of [2, 7, 12]) values.fill(stop * 15, stop * 15 - 7, stop * 15);
  return {
    ...createEmptyDraft(), activeAudioId: "song",
    materials: {
      videos: [
        { id: "v1", name: "fight", kind: "video", durationUs: sec(20), width: 1920, height: 1080, accentHex: "#000000", sceneCuts: { startUs: 0, endUs: sec(20), cutsUs: [sec(5), sec(10)] }, movement: { startUs: 0, stepUs: Math.round(US_PER_SEC / 15), values: toBase64(values) } },
        { id: "v2", name: "new", kind: "video", durationUs: sec(20), width: 1920, height: 1080, accentHex: "#000000" },
        { id: "pic", name: "still", kind: "image", durationUs: sec(5), width: 800, height: 600, accentHex: "#000000" },
      ],
      audios: [{
        id: "song", name: "tune", kind: "uploaded", durationUs: sec(seconds),
        beatMap: {
          bpm: 120, beatsUs, downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0), dropUs: sec(20), energyCurve: Array(64).fill(0.5), waveformPeaks: [], gear: 1,
          music: {
            steady: true, hits, dropsUs: [sec(20), sec(8)], curves: { stepMs: 10, loud: curve, low: curve, mid: curve, high: curve },
            sections: [{ startUs: 0, endUs: sec(20), energy: 0.4 }, { startUs: sec(20), endUs: sec(seconds), energy: 1 }],
          },
        },
      }],
    },
  };
}
/** The song from second 4 on, starting at timeline second 3, at double speed, for 10 s */
function placed(draft: DraftDocument): DraftDocument {
  const clip = createDefaultAudioSegment("s1", "song", sec(10), sec(3));
  return { ...draft, audioSegments: [{ ...clip, speed: 2, sourceRange: { startUs: sec(4), durationUs: sec(20) } }], durationUs: sec(13) };
}

// ---- get_beats ----
const loose = describeBeats(project());
check("a song that is not placed is told in song seconds", /song seconds/.test(loose.times_are) && loose.beats[1] === 0.5 && same(loose.drops, [20, 8]), loose);
const moved = describeBeats(placed(project()));
check("trim, place and speed move the beats", moved.times_are === "timeline seconds" && same(moved.beats.slice(0, 3), [3, 3.25, 3.5]) && moved.beats.at(-1) === 12.75, moved.beats);
check("bars, drops and tempo move along, the strongest drop first", same(moved.bars.slice(0, 2), [3, 4]) && same(moved.drops, [11, 5]) && moved.bpm === 240, moved);
check("sections are cut to what plays", same(moved.sections, [{ from: 3, to: 11, energy: 0.4 }, { from: 11, to: 13, energy: 1 }]), moved.sections);
check("strong hits only, without hats", moved.hits?.kick.length === 10 && same(moved.hits.kick[0], [3, 1]) && !("hat" in moved.hits), moved.hits);
const twice = placed(project());
twice.audioSegments.push({ ...twice.audioSegments[0], id: "s2", speed: 1, sourceRange: { startUs: 0, durationUs: sec(5) }, targetRange: { startUs: sec(13), durationUs: sec(5) } });
check("every clip of the song counts", describeBeats(twice).beats.at(-1) === 17.5 && describeBeats(twice).beats.includes(3.25));
const part = describeBeats(placed(project()), undefined, { from: 5, to: 6, hits: "all" });
check("a part of the song", same(part.beats, [5, 5.25, 5.5, 5.75, 6]) && part.hits?.kick.length === 5 && "hat" in part.hits && part.sections.length === 1, part);
check("no hits when not wanted", !describeBeats(project(), undefined, { hits: "none" }).hits);
const long = describeBeats(project(600), undefined, { hits: "all" });
check("a long song stays small and says so", JSON.stringify(long).length < 16_000 && long.hits?.kick.length === 150 && long.beats.length === 600 && long.notes?.length === 4, [JSON.stringify(long).length, long.notes]);
check("the strongest hits stay, in time order", Boolean(long.hits?.kick.every((h, i, all) => h[1] === 1 && (!i || h[0] > all[i - 1][0]))));
check("from after to is refused", refusal(() => describeBeats(project(), undefined, { from: 5, to: 4 })) !== null);
const bare = project();
delete bare.materials.audios[0].beatMap.music;
check("a sound without music data still gives beats", describeBeats(bare).beats.length === 120 && !describeBeats(bare).hits && describeBeats(bare).notes?.length === 1);

// ---- fix_beats ----
const song = placed(project());
const fix = (f: Parameters<typeof beatFix>[2], draft = song) => beatFix(draft, songOf(draft), f);
check("timeline seconds become song time", same(fix({ action: "move", at: 3.5, to: 3.55 }), { action: "move", at: sec(5), to: sec(5.1) }), fix({ action: "move", at: 3.5, to: 3.55 }));
check("a shift follows the speed, not the place", fix({ action: "shift", by: -0.1 }).at === sec(-0.2));
check("bar_starts_here", same(fix({ action: "bar_starts_here", at: 4 }), { action: "bar", at: sec(6) }), fix({ action: "bar_starts_here", at: 4 }));
check("song seconds when it is not placed", fix({ action: "add", at: 7 }, project()).at === sec(7));
check("a missing value is named", /move needs to/.test(refusal(() => fix({ action: "move", at: 4 })) ?? ""));
check("a time without the song is refused", /does not play/.test(refusal(() => fix({ action: "remove", at: 1 })) ?? ""));

// ---- schemas ----
const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;
const follow = (value: string, amount: number, part = "kick") => ({ follow: [{ value, part, amount }] });
check("each kind of item takes its own values", accepts(clipSchema, follow("zoom", 0.1)) && accepts(textSchema, follow("size", 0.1)) && accepts(effectSchema, follow("strength", 1)) && accepts(stickerSchema, follow("strength", 1, "loud")));
check("and refuses the others", !accepts(clipSchema, follow("size", 0.1)) && !accepts(textSchema, follow("zoom", 0.1)) && !accepts(effectSchema, follow("size", 0.1)) && !accepts(stickerSchema, follow("blur", 1)));
check("unknown parts and fields are refused", !accepts(clipSchema, follow("zoom", 0.1, "bass")) && !accepts(clipSchema, { land: { moment: 1, at: 1, speed: 2 } }));
const syncSchema = z.object(syncShape).strict();
check("sync options", accepts(syncSchema, {}) && accepts(syncSchema, { seed: 4, cuts: "move", hits: [], pace: "fast", strength: 1, ramps: false }) && !accepts(syncSchema, { cuts: "old" }) && !accepts(syncSchema, { hits: ["bang"] }));
check("defaults fill the rest", same(syncOptions({ seed: 7 }), { ...syncOptions({}), seed: 7 }));
check("hits need a time and a known kind", accepts(hitSchema, { at: 1, kind: "punch" }) && !accepts(hitSchema, { kind: "punch" }) && !accepts(hitSchema, { at: 1, kind: "boom" }));
const formats = JSON.stringify([clipSchema, textSchema, effectSchema, stickerSchema, hitSchema, syncSchema].map((s) => z.toJSONSchema(s, { io: "input" })));
const odd = formats.match(/"(anyOf|oneOf|allOf|const|\$ref|prefixItems)":|"items":\[|"type":\[/g);
check("tool formats use only what every model accepts", !odd, odd);

// ---- land ----
const clip = { id: "c1", media: "fight", start: 3, duration: 2, source_start: 5.5 };
const cut = setClips(song, [clip], false);
const landed = setClips(cut, [{ id: "c1", land: { moment: 7, at: 4 } }], false);
const seg = landed.videoSegments[0];
const shown = evaluateSpeedCurve(seg, sec(4)).sourceSec;
check("the moment is on screen on its beat", Math.abs(shown - 7) < 0.005 && seg.targetRange.durationUs === sec(2), [shown, seg]);
check("land is read back", same((describeProject(landed, ["c1"]).clips[0] as { land?: unknown }).land, { moment: 7, at: 4 }));
check("land works in the call that adds the clip", Boolean(setClips(song, [{ ...clip, land: { moment: 7, at: 4 } }], false).videoSegments[0].land));
check("another look keeps the landing, another place ends it", Boolean(setClips(landed, [{ id: "c1", scale: 1.2, start: 3 }], false).videoSegments[0].land) && !setClips(landed, [{ id: "c1", start: 5 }], false).videoSegments[0].land);
check("a beat outside the clip is refused with its id", /Clip c1: .*not inside/.test(refusal(() => setClips(cut, [{ id: "c1", land: { moment: 7, at: 9 } }], false)) ?? ""));
check("only footage that lands is scanned", same(footageToLand(cut, [{ id: "c1", land: { moment: 7, at: 4 } }, { media: "new", start: 8, duration: 1 }]), { v1: { startUs: 0, endUs: sec(17) } }));
check("find_moments looks through the part that was asked for", same([footagePart({ from: 700, to: 720 }), footagePart({})], [{ startUs: sec(700), endUs: sec(720) }, { startUs: 0, endUs: sec(600) }]));

// ---- find_moments ----
const moments = describeMoments(song, "fight");
check("moments with their shots", moments.moments.length >= 3 && moments.moments.some((m) => Math.abs(m.at - 7) < 0.1 && m.shot![0] >= 5 && m.shot![1] <= 10), moments);
check("a part and a count", describeMoments(song, "fight", { count: 1 }).moments.length === 1 && describeMoments(song, "fight", { from: 5, to: 10 }).moments.every((m) => m.at >= 5 && m.at <= 10));
check("pictures and footage nobody scanned are refused", /picture/.test(refusal(() => describeMoments(song, "still")) ?? "") && /scanned/.test(refusal(() => describeMoments(song, "new")) ?? ""));

// ---- follow ----
const many = [{ value: "zoom", part: "kick" as const, amount: 0.1, release: 0.4 }, { value: "turn", part: "snare" as const, amount: -5 }];
const following = setOverlays(
  setTexts(setClips(cut, [{ id: "c1", follow: many }], false), [{ id: "t1", text: "hey", start: 3, duration: 1, follow: [{ value: "size", part: "loud", amount: 0.2 }] }], false),
  [{ id: "e1", kind: "deep-glow", follow: [{ value: "strength", part: "beat", amount: 1 }] }],
  [{ id: "p1", kind: "rec-frame", follow: [{ value: "size", part: "bar", amount: 0.1 }] }],
  false
);
check("release is stored in microseconds", following.videoSegments[0].follow?.[0].releaseUs === sec(0.4) && !("releaseUs" in following.videoSegments[0].follow[1]));
const told = describeProject(following, ["c1", "t1", "e1", "p1"]);
const lists = [told.clips, told.texts, told.effects, told.stickers].map((l) => (l[0] as { follow?: unknown[] }).follow);
check("follow is read back as it was given", same(lists[0], many) && lists.every((l) => l?.length), lists);
check("the short view only names it", same((describeProject(following).clips[0] as { follow?: unknown }).follow, ["zoom on kick", "turn on snare"]));
check("changing something else keeps it", setClips(following, [{ id: "c1", scale: 1.1 }], false).videoSegments[0].follow?.length === 2);
const removed = setOverlays(setTexts(setClips(following, [{ id: "c1", follow: [] }], false), [{ id: "t1", follow: [] }], false), [{ id: "e1", follow: [] }], [{ id: "p1", follow: [] }], false);
check("[] removes it", [removed.videoSegments, removed.captions, removed.effects, removed.stickers].every((l) => !l[0].follow));
check("too much is refused, and so is a negative strength", /from -1 to 1/.test(refusal(() => setClips(cut, [{ id: "c1", follow: [{ value: "zoom", part: "kick", amount: 3 }] }], false)) ?? "") && /from 0 to 1/.test(refusal(() => setOverlays(cut, [{ kind: "deep-glow", follow: [{ value: "strength", part: "kick", amount: -1 }] }], [], false)) ?? ""));
const warned = (draft: DraftDocument) => warnings(draft, () => true).join(" ");
check("a turning clip with open edges is a warning", /mirror_edges/.test(warned(following)) && !/mirror_edges/.test(warned(setClips(following, [{ id: "c1", mirror_edges: true }], false))));
check("so is following without a song", !/no song/.test(warned(following)) && /no song/.test(warned({ ...following, activeAudioId: null })));

// ---- add_hits ----
const hit = changeHits(cut, [{ at: 4, kind: "punch" }, { at: 4.5, kind: "flash", strength: 1 }], undefined);
check("hits become keyframes and effects", hasHitMoves(hit.videoSegments[0]) && hit.effects.length === 1 && hit.effects[0].startUs === sec(4.5), hit.effects);
const cleaned = changeHits(hit, [], {});
check("remove takes all of them off", !cleaned.videoSegments[0].keyframes.length && !cleaned.effects.length, cleaned.videoSegments[0]);
check("remove knows its part", changeHits(hit, [], { from: 4.2 }).effects.length === 0 && hasHitMoves(changeHits(hit, [], { from: 4.6 }).videoSegments[0]));
const keys = (describeProject(hit, ["c1"]).clips[0] as { keyframes: Array<{ at: number; scale: number }> }).keyframes;
const resent = setClips(hit, [{ id: "c1", keyframe_flow: "spline", keyframes: keys }], false);
check("keys that an agent sends back still belong to the hit", !changeHits(resent, [], {}).videoSegments[0].keyframes.length, resent.videoSegments[0].keyframes);
check("an agent's own keys are left alone", changeHits(setClips(hit, [{ id: "c1", keyframes: [{ at: 0, scale: 1.3 }] }], false), [], {}).videoSegments[0].keyframes.length === 1);
check("hits on no clip are named", same(missedHits(cut, [{ at: 4, kind: "punch" }, { at: 0.5, kind: "shake" }, { at: 0.5, kind: "flash" }]), [{ at: 0.5, kind: "shake" }]), missedHits(cut, [{ at: 0.5, kind: "shake" }]));
check("remove takes a time between two frames as its frame", changeHits(changeHits(cut, [{ at: 4.017, kind: "flash" }], undefined), [], { from: 4.017 }).effects.length === 0);
check("a hit after the end is refused", /ends at 13/.test(refusal(() => changeHits(cut, [{ at: 13, kind: "punch" }], undefined)) ?? ""));

// ---- sync_to_audio ----
const v1 = setClips(song, [{ media: "fight", start: 3, duration: 10, source_start: 0 }], false);
const plan = planSync(v1, syncOptions({ seed: 3 }));
const words = describePlan(plan);
check("the plan is told in seconds", plan.steps.length > 0 && words.steps.length === Math.min(80, plan.steps.length) && words.steps.every((s) => s.at >= 0 && s.at <= 13 && s.text), words);
const endless = describePlan({ ...plan, steps: Array(200).fill({ atUs: sec(4), what: "cut", text: "a cut" }) });
check("a long plan is capped and says so", endless.steps.length === 80 && /120 more/.test(endless.notes.join()), endless.notes);

console.log(failures ? `${failures} FAILED` : "all music tool checks passed");
process.exitCode = failures ? 1 : 0;
