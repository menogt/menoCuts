/**
 * Talking videos without a browser: pauses, words on the timeline, taking stretches out, captions, faces and moments.
 *   npx tsx scripts/qc/talk-test.ts
 */
import { biggestFace, cropToFace, faceOnScreen } from "../../src/engine/faces";
import { repairDraft } from "../../src/engine/projectFile";
import { captionLines, correctWords, findPauses, findSaid, pausesOnTimeline, settled, speechPieces, takeOut, TALK_LINE, wordsOnTimeline } from "../../src/engine/speech";
import { createDefaultAudioSegment, createDefaultSegmentFields, createEmptyDraft, type DraftDocument, type VideoSegment } from "../../src/engine/types";
import { UI_CARD_LOOKS } from "../../src/engine/uiCards";
import { buildMoments, layCaptions, MOMENT_KINDS, removeMoments, setTalkCaptions, type MomentInput, type MomentName } from "../../mcp/talk";
import { describeProject, stickerSchema } from "../../mcp/timeline";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}
const S = 1_000_000;
const near = (a: number, b: number, by = 0.04) => Math.abs(a - b) <= by;
const fails = (work: () => unknown): string => {
  try {
    work();
    return "";
  } catch (err) {
    return (err as Error).message;
  }
};

/* ---- the sound ---- */
const rate = 16_000;
/** A voice (tone that swells) in the given stretches, over the noise of a room */
function voice(length: number, talks: Array<[number, number]>, noise: number): Float32Array {
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  return Float32Array.from({ length: length * rate }, (_, i) => {
    const t = i / rate;
    const on = talks.some(([a, b]) => t >= a && t < b);
    return noise * rnd() + (on ? 0.3 * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(t * 25)) : 0);
  });
}
for (const [room, noise] of [["a quiet room", 0.0005], ["a noisy room", 0.012]] as const) {
  const pauses = findPauses(voice(10, [[0.5, 3], [3.9, 6], [6.1, 9]], noise));
  check(`pauses are found in ${room}, and a gap of 0.1 s is none`, pauses.length === 3 && near(pauses[1][0], 3) && near(pauses[1][1], 3.9) && near(pauses[2][0], 9), pauses);
}
check("silence is one long pause", findPauses(new Float32Array(rate * 3)).length === 1);
const pieces = speechPieces(100, [[0, 2], [20, 21], [27, 27.6], [40, 60], [80, 81]]);
check("pieces for the model are short, cut in pauses and cover all talk", pieces.every(([a, b]) => b - a <= 28.01) && near(pieces[0][1], 27.3, 0.01) && pieces.every((p, i) => !i || p[0] >= pieces[i - 1][1] - 0.01), pieces);
check("a stretch in which nobody talks is not sent to the model", speechPieces(30, [[0, 30]]).length === 0);

/* ---- a talk ---- */
const SAID = "So what is a black hole? Well it is not a hole. It was a star that ran out of fuel, and then it fell in. Comment space and follow for more.".split(" ");
/** 0.3 s a word, after a full stop a pause of 1 s */
function talk(aspect: DraftDocument["aspectRatio"] = "9:16"): DraftDocument {
  const draft = createEmptyDraft();
  draft.aspectRatio = aspect;
  draft.fps = 30;
  let at = 1;
  const words = [];
  const pauses: number[][] = [[0, 1 * S]];
  for (const text of SAID) {
    words.push({ text, startUs: Math.round(at * S), endUs: Math.round((at + 0.28) * S) });
    at += 0.3;
    if (/[.?]$/.test(text)) {
      pauses.push([Math.round((at - 0.02) * S), Math.round((at + 1) * S)]);
      at += 1;
    }
  }
  const long = Math.ceil(at) * S;
  pauses[pauses.length - 1][1] = long;
  const faces = Array.from({ length: 12 }, (_, i) => ({ atUs: Math.round((i / 12) * long), x: 0.6 + (i % 2) * 0.01, y: 0.35, w: 0.12, h: 0.28 }));
  draft.materials.videos.push(
    { id: "v", name: "Talk", kind: "video", durationUs: long, width: 1280, height: 720, accentHex: "#333333", speech: { language: "en", words, pausesUs: pauses }, faces },
    { id: "b", name: "Stars", kind: "video", durationUs: 20 * S, width: 1920, height: 1080, accentHex: "#333333" },
    { id: "p", name: "Shot", kind: "image", durationUs: 5 * S, width: 800, height: 600, accentHex: "#333333" }
  );
  draft.videoSegments.push({
    id: "talk", materialId: "v", sourceRange: { startUs: 0, durationUs: long }, targetRange: { startUs: 0, durationUs: long }, speed: 1, transitionIn: { kind: "none", durationUs: 0 },
    ...createDefaultSegmentFields(0), scale: 1, xOffset: 0, yOffset: 0, fitMode: "cover", muted: false, volume: 1,
  } as VideoSegment);
  draft.durationUs = long;
  return draft;
}
const plain = talk();
const heard = wordsOnTimeline(plain);
check("every word is on the timeline once, at its time", heard.length === SAID.length && heard[0].startUs === 1 * S);
check("a silent clip says nothing", wordsOnTimeline({ ...plain, videoSegments: plain.videoSegments.map((s) => ({ ...s, muted: true })) }).length === 0);
check("a phrase is found whatever its signs and capitals", findSaid(heard, "BLACK hole")?.[0].text === "black" && findSaid(heard, "a hole", 3 * S)![0].startUs > 3 * S && findSaid(heard, "white hole") === null);
const lines = captionLines(heard, 4);
check("caption lines never run over a full stop, and leave no lonely a or the", lines.flat().length === SAID.length && lines.every((l) => l.length <= 5 && l.slice(0, -1).every((w) => !/[.?]$/.test(w.text))), lines.map((l) => l.map((w) => w.text).join(" ")));
const faster = structuredClone(plain);
faster.videoSegments[0].targetRange.durationUs /= 2;
faster.videoSegments[0].speed = 2;
check("words follow the speed of their clip", near(wordsOnTimeline(faster)[5].startUs / S, heard[5].startUs / 2 / S, 0.001));

/* ---- cutting ---- */
const spans = pausesOnTimeline(plain, 0.4, 0.16);
const { draft: tight, removedUs } = takeOut(plain, spans);
const main = tight.videoSegments.filter((s) => s.trackIndex === 0);
const onFrames = main.every((s) => near((s.targetRange.startUs * 30) / S, Math.round((s.targetRange.startUs * 30) / S), 0.001));
check("cutting pauses keeps every word and closes the gaps", wordsOnTimeline(tight).map((w) => w.text).join(" ") === SAID.join(" ") && main.every((s, i) => !i || s.targetRange.startUs === main[i - 1].targetRange.startUs + main[i - 1].targetRange.durationUs) && onFrames, main.map((s) => s.targetRange));
check("a breath stays", (() => {
  const w = wordsOnTimeline(tight);
  const gaps = w.slice(1).map((x, i) => (x.startUs - w[i].endUs) / S).filter((g) => g > 0.05);
  return gaps.length === 3 && gaps.every((g) => g > 0.1 && g < 0.26) && w[0].startUs / S < 0.2;
})(), wordsOnTimeline(tight).slice(0, 8));
check("what was cut is what is missing", near((plain.durationUs - tight.durationUs) / S, removedUs / S, 0.001) && removedUs > 3.5 * S, [removedUs, plain.durationUs, tight.durationUs]);
check("each clip still shows the footage of its own words", main.every((s) => near(s.sourceRange.durationUs / S, s.targetRange.durationUs / S, 0.002)));
check("ids stay different", new Set(tight.videoSegments.map((s) => s.id)).size === tight.videoSegments.length);
check("cutting twice finds nothing more", pausesOnTimeline(tight, 0.4, 0.16).length === 0, pausesOnTimeline(tight, 0.4, 0.16));

const loaded = talk();
loaded.materials.audios.push({ id: "song", name: "Song", kind: "uploaded", durationUs: 60 * S, beatMap: { bpm: 100, beatsUs: [], downbeatsUs: [], dropUs: 0, energyCurve: [], waveformPeaks: [], gear: 1 } } as unknown as DraftDocument["materials"]["audios"][number]);
loaded.audioSegments.push(createDefaultAudioSegment("music", "song", loaded.durationUs, 0));
loaded.stickers.push({ id: "s1", kind: "ui-card", name: "x", startUs: 5 * S, durationUs: 1 * S, xPercent: 50, yPercent: 50, scale: 1, opacity: 1, labelText: "x", ui: { look: "tape" } });
const moved = takeOut(loaded, [[1 * S, 2 * S], [5.5 * S, 5.8 * S]]).draft;
check("things over the talk move along and get shorter with it", moved.stickers[0].startUs === 4 * S && near(moved.stickers[0].durationUs / S, 0.7, 0.001), moved.stickers[0]);
check("music plays on and ends with the picture", moved.audioSegments.length === 1 && moved.audioSegments[0].targetRange.startUs === 0 && near(moved.audioSegments[0].targetRange.durationUs / S, moved.videoSegments.at(-1)!.targetRange.startUs / S + moved.videoSegments.at(-1)!.targetRange.durationUs / S, 0.01), moved.audioSegments[0].targetRange);
check("nothing to cut changes nothing", takeOut(loaded, []).removedUs === 0 && JSON.stringify(takeOut(loaded, []).draft) === JSON.stringify(loaded));
const sliver = takeOut(plain, [[2 * S, 3 * S], [3.05 * S, 4 * S]]).draft.videoSegments;
check("no splinter stays between two cuts", sliver.length === 2 && sliver.every((s) => s.targetRange.durationUs > 140_000), sliver.map((s) => s.targetRange));

/* ---- words and pauses ---- */
const word = (text: string, from: number, to: number) => ({ text, startUs: from * S, endUs: to * S });
const calm = settled([word("two", 1, 1.3), word("weeks", 1.62, 1.8), word("so", 2.7, 2.9), word("it", 2.95, 3.4)], [[1.5, 3]]);
check("a word that the model puts into a pause goes to the edge it is closer to", calm[1].endUs === 1.5 * S && calm[1].startUs >= calm[0].startUs && calm[2].startUs === 3 * S && calm.every((w, i) => w.endUs > w.startUs && (!i || w.startUs > calm[i - 1].startUs)), calm);

const over = settled([word("two", 1, 1.3), word("weeks", 1.3, 3), word("When", 3, 3.2)], [[1.6, 2.95]]);
check("a word that reaches over a pause ends where the pause begins", over[1].startUs === 1.3 * S && over[1].endUs === 1.6 * S && over[2].startUs === 3 * S, over);

/* ---- names ---- */
const fixed = correctWords(plain.materials.videos[0].speech!.words, [{ heard: "black hole", right: "Blackhole" }, { heard: "star", right: "big old star" }]);
check("wrong words are put right with their times and signs", fixed.changed === 2 && fixed.words.some((w) => w.text === "Blackhole?") && fixed.words.filter((w) => ["big", "old", "star"].includes(w.text)).length === 3 && fixed.words.every((w, i) => !i || w.startUs >= fixed.words[i - 1].startUs), fixed.words.map((w) => w.text));

/* ---- faces ---- */
const net = (stride: number) => (640 / stride) ** 2;
const out: Record<string, Float32Array> = {};
for (const s of [8, 16, 32]) Object.assign(out, { [`cls_${s}`]: new Float32Array(net(s)), [`obj_${s}`]: new Float32Array(net(s)), [`bbox_${s}`]: new Float32Array(net(s) * 4) });
const cell = 5 * 20 + 10;
out.cls_32[cell] = out.obj_32[cell] = 0.95;
out.bbox_32.set([0.5, 0.5, Math.log(4), Math.log(5)], cell * 4);
const spot = biggestFace(out, { width: 640, height: 360 })!;
check("the answer of the face model becomes a place in the picture", near(spot.x, (10.5 * 32) / 640) && near(spot.y, (5.5 * 32) / 360) && near(spot.w, 128 / 640) && near(spot.h, 160 / 360), spot);
check("no face, no place", biggestFace({ cls_8: new Float32Array(6400), obj_8: new Float32Array(6400), bbox_8: new Float32Array(25600) }, { width: 640, height: 640 }) === null);
const framed = talk();
framed.videoSegments[0].crop = cropToFace(framed, framed.videoSegments[0])!;
const seen = faceOnScreen(framed, framed.videoSegments[0], 0, 5 * S)!;
check("a wide video is cut round the face for an upright frame", near(seen.x, 0.5, 0.04) && seen.w > 0.3 && near(framed.videoSegments[0].crop.left + framed.videoSegments[0].crop.right, 1 - (9 / 16) / (16 / 9), 0.001), [seen, framed.videoSegments[0].crop]);
const far = talk();
far.materials.videos[0].faces = far.materials.videos[0].faces!.map((f) => ({ ...f, w: 0.05, h: 0.1 }));
const sharp = structuredClone(far);
Object.assign(sharp.materials.videos[0], { width: 3840, height: 2160 });
const tall = (d: DraftDocument) => (d.videoSegments[0].crop = cropToFace(d, d.videoSegments[0])!) && faceOnScreen(d, d.videoSegments[0], 0, 5 * S)!;
check("somebody far away comes closer, more so in a sharp recording", near(tall(far).h, 0.153, 0.005) && near(tall(sharp).h, 0.2, 0.005) && near(tall(sharp).y, 0.38, 0.02) && Object.values(sharp.videoSegments[0].crop).every((v) => v >= 0), [tall(far), tall(sharp), sharp.videoSegments[0].crop]);
check("footage of the right shape is not cut", cropToFace(talk("16:9"), talk("16:9").videoSegments[0]) === null);

/* ---- captions ---- */
const base = (() => {
  const d = takeOut(framed, pausesOnTimeline(framed, 0.4, 0.16)).draft;
  return setTalkCaptions(d, { keywords: ["Black hole", "star"] });
})();
const texts = base.captions;
check("captions say all of it, one line at a time", texts.flatMap((c) => c.words.map((w) => w.text)).join(" ") === SAID.join(" ") && texts.every((c, i) => !i || c.startUs >= texts[i - 1].startUs + texts[i - 1].durationUs), texts.length);
check("keywords stand out as whole phrases", texts.flatMap((c) => c.words).filter((w) => w.accent).map((w) => w.text).join(" ") === "black hole? star", texts.flatMap((c) => c.words).filter((w) => w.accent).map((w) => w.text));
check("captions sit under the face", texts[0].yPercent > (seen.y + seen.h / 2) * 100 && texts[0].yPercent <= 74, [texts[0].yPercent, seen]);
const recut = layCaptions(takeOut(base, [[0, wordsOnTimeline(base)[6].startUs - 50_000]]).draft);
check("captions follow a later cut", recut.captions.flatMap((c) => c.words.map((w) => w.text)).join(" ") === SAID.slice(6).join(" "));

/* ---- moments ---- */
const all: MomentInput[] = [
  { kind: "word-behind", on: "black hole", text: "BLACK HOLE" }, { kind: "crayon", at: 2, text: "really?" }, { kind: "strike", at: 2, items: [{ text: "a hole" }, { text: "a star" }] },
  { kind: "tape", at: 2, text: "a note" }, { kind: "stamp", on: "not", text: "no" }, { kind: "title", at: 0, text: "What is a *black hole*?" },
  { kind: "checklist", on: "It was", text: "How", items: [{ text: "Fuel", on: "fuel" }, { text: "Falls", on: "fell" }] }, { kind: "messages", at: 3, items: [{ text: "hey" }, { text: "> yes" }] },
  { kind: "chart", at: 3, number: { to: 90, suffix: " %" }, values: [1, 4, 9], text: "views" }, { kind: "number", at: 3, number: { to: 38 } }, { kind: "versus", at: 3, items: [{ text: "this" }, { text: "that" }] },
  { kind: "photo", at: 3, media: "Shot", text: "me" }, { kind: "names", at: 3, items: [{ text: "One" }, { text: "Two" }] }, { kind: "comment", on: "Comment", text: "SPACE" }, { kind: "follow", at: 6, text: "@meno" },
  { kind: "countdown", at: 3 }, { kind: "circle", at: 3, text: "me!" }, { kind: "brackets", at: 3 }, { kind: "punch-in", on: "star" }, { kind: "slow-push", at: 3 }, { kind: "spotlight", at: 3, text: "WOW" },
  { kind: "grey", at: 3 }, { kind: "paper", at: 3, text: "The idea" }, { kind: "split", at: 3, media: "Stars" }, { kind: "b-roll", at: 3, media: "Shot" },
];
check("every kind of moment is tried here", new Set(all.map((m) => m.kind)).size === Object.keys(MOMENT_KINDS).length, Object.keys(MOMENT_KINDS).filter((k) => !all.some((m) => m.kind === k)));
for (const m of all) {
  let detail: unknown;
  const ok = (() => {
    try {
      const built = buildMoments(base, [m]);
      const [id] = built.ids;
      const stickers = built.draft.stickers;
      const track = built.draft.videoSegments.filter((s) => s.trackIndex === 0).sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
      const whole = track.every((s, i) => !i || s.targetRange.startUs === track[i - 1].targetRange.startUs + track[i - 1].targetRange.durationUs);
      const same = wordsOnTimeline(built.draft).map((w) => w.text).join(" ") === SAID.join(" ");
      const inside = stickers.every((s) => s.xPercent >= 5 && s.xPercent <= 95 && s.yPercent >= 5 && s.yPercent <= 90 && s.startUs + s.durationUs <= base.durationUs);
      const saved = repairDraft(JSON.parse(JSON.stringify(built.draft)));
      const back = removeMoments(built.draft, [id]).draft;
      const clean = back.stickers.length === 0 && back.videoSegments.every((s) => s.trackIndex === 0 && !s.moment && !s.mask && !s.screen && s.keyframes.length === 0 && s.yOffset === 0);
      detail = { id, whole, same, inside, notes: saved.notes, clean, stickers: stickers.map((s) => [s.xPercent, s.yPercent, s.scale]) };
      return whole && same && inside && !saved.notes.length && clean && saved.draft.stickers.length === stickers.length && built.draft.durationUs === base.durationUs;
    } catch (err) {
      detail = (err as Error).stack;
      return false;
    }
  })();
  check(`${m.kind}: is built, survives saving and comes off without a trace`, ok, detail);
}
const spotOf = (m: MomentInput) => buildMoments(base, [m]).draft.stickers[0];
const face = faceOnScreen(base, base.videoSegments[0], 0, S)!;
check("cards stay under the chin", (["checklist", "tape", "stamp", "chart", "comment"] as MomentName[]).every((k) => spotOf(all.find((m) => m.kind === k)!).yPercent > (face.y + face.h / 2) * 100), face);
check("the word behind the head is at the hair and behind the person", spotOf(all[0]).layer === "behind-subject" && spotOf(all[0]).yPercent < face.y * 100 && buildMoments(base, [all[0]]).cutouts.length > 0);
const wide = setTalkCaptions(talk("16:9"), {});
const beside = buildMoments(wide, [{ kind: "tape", at: 2, text: "a note" }]).draft.stickers[0];
check("in a wide frame cards stand beside the person", beside.xPercent < 45, beside.xPercent);
const punched = buildMoments(base, [{ kind: "punch-in", on: "star" }]).draft.videoSegments.find((s) => s.moment)!;
const star = findSaid(wordsOnTimeline(base), "star")![0];
check("a punch-in starts with its word and keeps the face in place", near(punched.targetRange.startUs / S, star.startUs / S - 0.06, 0.13) && near(punched.keyframes.at(-1)!.scale, 1.28, 0.001) && (() => {
  const k = punched.keyframes.at(-1)!;
  return near(0.5 + k.xOffset + k.scale * (face.x - 0.5), face.x, 0.01) && near(0.5 + k.yOffset + k.scale * (face.y - 0.5), face.y, 0.01);
})(), punched.keyframes.at(-1));
const shared = buildMoments(base, [{ id: "a", kind: "word-behind", at: 2, text: "WOW" }, { id: "b", kind: "punch-in", at: 2.1 }]).draft;
check("two moments can share a stretch", shared.videoSegments.some((s) => s.mask && s.keyframes.length > 0));
const split2 = buildMoments(base, [{ kind: "spotlight", at: 2, duration: 2 }, { kind: "slow-push", at: 3, duration: 2 }]);
check("every piece of a cut clip gets its cutout", split2.cutouts.length === split2.draft.videoSegments.filter((s) => s.mask).length && split2.cutouts.length > 1, split2.cutouts);
const again = buildMoments(shared, [{ id: "a", kind: "tape", at: 4, text: "new" }]).draft;
check("the same id again replaces a moment", again.stickers.filter((s) => s.id === "talk-a").length === 1 && again.stickers[0].ui!.look === "tape");
const busy = layCaptions(buildMoments(base, [all[6]]).draft);
const list = busy.stickers[0];
check("captions make room for a card and come back after it", busy.captions.length < base.captions.length && busy.captions.length > 0 && busy.captions.every((c) => Math.min(c.startUs + c.durationUs, list.startUs + list.durationUs) - Math.max(c.startUs, list.startUs) <= 0) && busy.captions.every((c) => c.durationUs >= 350_000 || base.captions.some((b) => b.startUs === c.startUs && b.durationUs === c.durationUs)), [busy.captions.length, base.captions.length]);
const two = layCaptions(buildMoments(base, [{ kind: "split", at: 2, duration: 3, media: "Stars" }]).draft).captions;
check("captions stand on the seam between two pictures, and only then", two.some((c) => c.yPercent === 50) && two.some((c) => c.yPercent === base.talk!.yPercent) && two.length === base.captions.length, two.map((c) => c.yPercent));
const page = layCaptions(buildMoments(base, [{ kind: "paper", at: 2, duration: 3, text: "The idea" }]).draft).captions;
check("no white captions on white paper", page.length > 0 && page.every((c) => c.startUs + c.durationUs <= 2.13 * S || c.startUs >= 4.87 * S), page.map((c) => [c.startUs, c.durationUs]));
check("items of a checklist come when they are said", near(list.startUs / S + list.ui!.lines![0].at, findSaid(wordsOnTimeline(base), "fuel")![0].startUs / S - 0.06, 0.02), list.ui!.lines);
check("words that are not said are named", /"white hole" is not said/.test(fails(() => buildMoments(base, [{ kind: "tape", on: "white hole", text: "x" }]))));
check("what is missing is named", /needs `text`/.test(fails(() => buildMoments(base, [{ kind: "tape", at: 1 }]))) && /two `items`/.test(fails(() => buildMoments(base, [{ kind: "versus", at: 1 }]))) && /Shot, |Stars/.test(fails(() => buildMoments(base, [{ kind: "b-roll", at: 1, media: "nope" }]))));
check("moments that lie on each other are reported", buildMoments(base, [{ kind: "tape", at: 2, text: "a" }, { kind: "stamp", at: 2.3, text: "b" }]).notes.some((n) => /lie on each other/.test(n)));
const cutLater = takeOut(shared, [[0, 1 * S]]).draft;
check("moments move along when the talk is cut later", near(cutLater.stickers[0].startUs / S, shared.stickers[0].startUs / S - 1, 0.04));

/* ---- formats ---- */
check("an agent may use every look a project can hold", UI_CARD_LOOKS.every((look) => stickerSchema.safeParse({ kind: "ui-card", ui: { look } }).success));
const told = describeProject(base) as unknown as { talk_captions?: { lines: number }; texts: unknown[] };
check("the project names the captions once, not line by line", told.talk_captions?.lines === base.captions.length && told.texts.length === 0 && base.captions[0].id.startsWith(TALK_LINE), told.talk_captions);
const kept = repairDraft(JSON.parse(JSON.stringify(base))).draft;
check("words, faces and caption settings are saved with the project", kept.materials.videos[0].speech?.words.length === SAID.length && kept.materials.videos[0].faces?.length === 12 && kept.talk?.keywords.length === 2);
const broken = JSON.parse(JSON.stringify(base));
broken.materials.videos[0].speech.words[2] = { text: 5 };
broken.talk.style = "nope";
check("damaged words are left out and the rest opens", (() => {
  const r = repairDraft(broken);
  return !r.draft.materials.videos[0].speech && !r.draft.talk && r.draft.videoSegments.length === base.videoSegments.length;
})());

console.log(failures ? `${failures} talk check(s) failed` : "all talk checks passed");
process.exitCode = failures ? 1 : 0;
