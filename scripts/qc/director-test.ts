/**
 * The director tools without a browser: shot names, notes, blueprints on a song, the plan and the critic.
 *   npx tsx scripts/qc/director-test.ts
 */
import { repairDraft } from "@/engine/projectFile";
import { toBase64 } from "@/engine/projectFile";
import { createDefaultAudioSegment, createEmptyDraft, US_PER_SEC, type DraftDocument } from "@/engine/types";
import { BLUEPRINTS } from "../../mcp/blueprints";
import { blockAt, describeNotes, fitBlueprint, isScanned, noteShots, planEdit, reviewEdit, shotPage, shotsIn, type PlanInput } from "../../mcp/director";
import { setClips, setOverlays, warnings } from "../../mcp/timeline";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}
function refusal(run: () => unknown): string {
  try {
    run();
    return "";
  } catch (err) {
    return String(err);
  }
}
const sec = (s: number) => Math.round(s * US_PER_SEC);

/** 30 shots of 4 s and a song of 60 s that is quiet for 20 s; the beats are `beat` seconds apart */
function project(beat = 0.5, placed = true, drops = [sec(20)]): DraftDocument {
  const beatsUs = Array.from({ length: Math.floor(60 / beat) }, (_, i) => sec(i * beat));
  const curve = toBase64(new Uint8Array(6000).fill(100));
  const draft: DraftDocument = {
    ...createEmptyDraft(), activeAudioId: "song", durationUs: sec(60),
    materials: {
      videos: [
        { id: "film", name: "film", kind: "video", durationUs: sec(120), width: 1920, height: 1080, accentHex: "#000000", sceneCuts: { startUs: 0, endUs: sec(120), cutsUs: Array.from({ length: 29 }, (_, i) => sec((i + 1) * 4)) }, movement: { startUs: 0, stepUs: Math.round(US_PER_SEC / 15), values: toBase64(new Uint8Array(1800).fill(51)) } },
        { id: "new", name: "new", kind: "video", durationUs: sec(20), width: 1920, height: 1080, accentHex: "#000000" },
      ],
      audios: [{
        id: "song", name: "tune", kind: "uploaded", durationUs: sec(60),
        beatMap: {
          bpm: 60 / beat, beatsUs, downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0), dropUs: sec(20), energyCurve: [], waveformPeaks: [], gear: 1,
          music: { steady: true, hits: [], dropsUs: drops, curves: { stepMs: 10, loud: curve, low: curve, mid: curve, high: curve }, sections: [{ startUs: 0, endUs: sec(20), energy: 0.2 }, { startUs: sec(20), endUs: sec(60), energy: 1 }] },
        },
      }],
    },
  };
  if (placed) draft.audioSegments = [createDefaultAudioSegment("s", "song", sec(60), 0)];
  return draft;
}
const film = (d: DraftDocument) => shotsIn(d, d.materials.videos[0]);

/* Shots and notes */
const base = project();
const page = shotPage(base, "film");
check("shots have names, 20 on a page, and the page says where to go on", page.cells.length === 20 && page.cells[1].label === "A4.0" && JSON.stringify(page.text).includes("from 80.0"), page.text);
check("the last page says so", JSON.stringify(shotPage(base, "film", 80.045).text).includes("last shots") && shotPage(base, "film", 80.045).cells.length === 10);
check("movement is a share", film(base)[3].movement === 0.2, film(base)[3].movement);
check("footage is searched in blocks", blockAt(599).startUs === 0 && blockAt(601).startUs === sec(600) && isScanned(base.materials.videos[0], blockAt(0)) && !isScanned(base.materials.videos[1], blockAt(0)));
check("unscanned footage is refused in plain words", /could not be scanned/.test(refusal(() => shotPage(base, "new"))));

const sizes = ["wide", "half", "close"] as const;
const noted = noteShots(base, film(base).map((s, i) => ({ shot: s.id, who: i % 2 ? "girl" : "dragon", size: sizes[i % 3], strength: i === 9 ? 5 : 3 })));
check("notes are kept", noted.director?.shots.length === 30 && describeNotes(noted)[0].startsWith(film(base)[9].id));
const again = noteShots(noted, [{ shot: film(base)[2].id.toLowerCase(), feeling: "fear" }]);
check("a second note adds to the first", again.director!.shots.length === 30 && again.director!.shots[2].feeling === "fear" && again.director!.shots[2].size === "close");
check("an unknown shot is refused", /No shot is called/.test(refusal(() => noteShots(base, [{ shot: "B1.0", strength: 2 }]))));

/* Blueprints */
for (const { id } of BLUEPRINTS) {
  for (const beat of [0.25, 0.5, 0.92]) {
    const fit = fitBlueprint(project(beat), { blueprint: id });
    const slots = fit.slots;
    const whole = slots.every((s, i) => i === 0 || Math.abs(slots[i - 1].at + slots[i - 1].duration - s.at) < 0.003 || Math.abs(s.at - fit.drop_at) < 0.003);
    const ends = Math.abs(slots.at(-1)!.at + slots.at(-1)!.duration - 60) < 0.01;
    check(`${id} on beats of ${beat} s: no holes, starts with the song, turns on the drop, ends with it`, whole && ends && slots[0].at === 0 && Math.abs(fit.drop_at - 20) < 0.5 && slots.some((s) => s.at === fit.drop_at) && slots.every((s) => s.duration > 0.1), slots.map((s) => [s.at, s.duration]));
  }
}
const loose = fitBlueprint(project(0.5, false), { blueprint: "duel", length: 30 });
check("a song that is not placed yet gets the part around its drop", "put_it_in_with" in loose.song && loose.song.put_it_in_with?.source_start === 8 && loose.drop_at === 12 && loose.slots.at(-1)!.at + loose.slots.at(-1)!.duration === 30, loose.song);
check("without a drop the step up in loudness is the turn", fitBlueprint(project(0.5, true, []), { blueprint: "duel" }).drop_at === 20);
check("a drop outside the edit is refused", /has to lie inside/.test(refusal(() => fitBlueprint(base, { blueprint: "duel", drop: 70 }))));
check("a drop near the start still works", fitBlueprint(base, { blueprint: "reckoning", drop: 1 }).slots.length > 3);

/* Plan and critic */
const id = (i: number) => film(base)[i].id;
const step = (at: number, duration: number, i: number, job = `job ${at}`) => ({ at, duration, shot: id(i), job });
const good: PlanInput = {
  idea: "A girl loses the dragon she raised", lead: "girl",
  shots: [step(0, 4, 1), step(4, 4, 3), step(8, 4, 5), step(12, 4, 7), step(16, 4, 11), step(20, 2, 9), step(22, 1, 13), step(23, 1, 12), step(24, 2, 15), step(26, 0.5, 14), step(26.5, 3.5, 17)],
};
const fine = planEdit(noted, good);
check("a sound plan scores high", fine.answer.plan_score >= 90, fine.answer);
const bad = planEdit(noted, { idea: good.idea, lead: "girl", shots: [step(0, 1, 9, "cool"), step(1, 1, 0, "cool"), step(2, 1, 9, "cool"), step(3, 1, 0, "cool"), step(4, 16.4, 2, "cool"), step(20.4, 1, 4, "cool")] });
const told = JSON.stringify(bad.answer.fix_first);
check("a weak plan scores low and says why", bad.answer.plan_score < 60 && /No cut lands on the drop/.test(told) && /same footage/.test(told) && /has only/.test(told) && /meant to be about/.test(told) && /same job/.test(told), bad.answer);
check("a shot cannot start outside itself", /cannot start at/.test(refusal(() => planEdit(noted, { ...good, shots: [{ ...step(0, 1, 1), from: 90 }, step(1, 1, 2), step(2, 1, 3)] }))));

const cut = setClips({ ...noted, director: fine.planned.director, durationUs: sec(30), audioSegments: [createDefaultAudioSegment("s", "song", sec(30), 0)] }, fine.clips, true);
check("the plan becomes clips that stay inside their shots", cut.videoSegments.length === 11 && !JSON.stringify(reviewEdit(cut).answer).includes("runs over a cut"));
check("the idea survives the cutting", cut.director?.plan?.idea === good.idea && cut.director.plan.dropUs === sec(20));
const plain = reviewEdit(cut);
check("the critic misses only the hit", plain.answer.fix_first.length === 1 && /no force/.test(plain.answer.fix_first[0].problem), plain.answer.fix_first);
const film0 = (start: number, i: number) => ({ media: "film", start, duration: 2, source_start: i * 4 + 1, source_duration: 2 });
const row = (...order: number[]) => JSON.stringify(reviewEdit(setClips(cut, order.map((i, n) => film0(n * 2, i)), true)).answer);
check("a shot that comes back once, much later, is an echo", !/same footage/.test(row(1, 3, 5, 7, 11, 2, 9, 13, 1)) && /"echoes":1/.test(row(1, 3, 5, 7, 11, 2, 9, 13, 1)));
check("a shot that comes back soon, or again and again, is a repeat", /same footage/.test(row(1, 3, 1, 7, 11, 2, 9)) && /same footage/.test(row(1, 3, 5, 7, 11, 1, 9, 13, 15, 17, 1)));
check("more than three echoes are repeats", (row(1, 3, 5, 7, 11, 2, 1, 3, 5, 7).match(/same footage/g) ?? []).length === 1);
const over = warnings(setClips(cut, [{ media: "film", start: 0, duration: 2, source_start: 3, source_duration: 2 }], true), () => true);
check("set_clips warns when a clip runs over a cut in the footage", over.some((w) => /run over a cut/.test(w) && w.includes("cut at 4 s")) && !warnings(cut, () => true).some((w) => /run over a cut/.test(w)), over);
const loud = setOverlays(cut, Array.from({ length: 40 }, (_, i) => ({ kind: "hit-flash" as const, start: 1 + i * 0.7, duration: 0.2 })), [], false);
check("accents before the drop are found", /accents before the drop/.test(JSON.stringify(reviewEdit(loud).answer)));
check("an effect all over the edit is no accent", reviewEdit(setOverlays(cut, [{ kind: "halation-bloom", start: 0, duration: 30 }], [], false)).answer.measured.accents === 0);
const pieces = (length: number) => setClips(cut, [0, 1, 2, 3].map((i) => ({ ...film0(i * 2, i), duration: i === 1 ? length : 2 })), true);
const says = (d: DraftDocument) => JSON.stringify(reviewEdit(d).answer);
check("one black frame between two shots is found", /single black frame/.test(says(pieces(1.96))) && !/single black frame/.test(says(pieces(2))), says(pieces(1.96)));
const scrap = setClips(cut, [film0(0, 0), { ...film0(2, 1), duration: 0.07 }, film0(2.07, 2)], true);
check("what a trim left behind is found", /on screen for only 2 frame/.test(says(scrap)), says(scrap));
const above = (second: number) => setClips(pieces(2), [{ ...film0(1, 4), track: "V2" as const, duration: 1.5 }, { ...film0(second, 5), track: "V2" as const, duration: 1.5 }], false);
check("the clip below peeping out between two covers is found", /peeps out/.test(says(above(2.6))) && !/peeps out/.test(says(above(2.5))), says(above(2.6)));
check("an empty timeline is refused", /no cut on V1/.test(refusal(() => reviewEdit(base))));

/* The project file */
check("notes and idea are saved", repairDraft(JSON.parse(JSON.stringify(cut))).draft.director?.shots.length === 30);
const broken = repairDraft({ ...JSON.parse(JSON.stringify(cut)), director: { shots: [{ mediaId: 5 }] } });
check("damaged notes are left out and the edit still opens", broken.draft.director === undefined && broken.draft.videoSegments.length === 11 && broken.notes.length === 1, broken.notes);

console.log(failures ? `${failures} failed` : "all director checks passed");
process.exit(failures ? 1 : 0);
