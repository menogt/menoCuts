/**
 * Correcting beats, the store actions around the music, and finding cuts and movement in frames. Needs no browser.
 *   npx tsx scripts/qc/beat-test.ts
 */
import { FootageReader, HEIGHT, WIDTH, type FootageFacts } from "@/components/footageScan";
import { addBeat, barStartsAt, doubleBeats, foundBeats, halveBeats, isCorrected, moveBeat, nearestBeat, removeBeat, shiftBeats } from "@/engine/beatEdit";
import { DEFAULT_SYNC, type SyncPlan } from "@/engine/musicSync";
import { fromBase64 } from "@/engine/projectFile";
import { createEmptyDraft, type BeatMap, type DraftDocument, type ShadowDraftProposal } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 400)}`}`);
}

// ---- beats ----

/** 120 bpm from 0.1 s to the end of a song of 20 s, bars of four from the third beat on, the drop on the fourth bar */
function song(): BeatMap {
  const beatsUs = Array.from({ length: 40 }, (_, i) => 100_000 + i * 500_000);
  const downbeatsUs = beatsUs.filter((_, i) => i % 4 === 2);
  return {
    bpm: 120, beatsUs, downbeatsUs, dropUs: downbeatsUs[3], energyCurve: [], waveformPeaks: [], gear: 2,
    music: {
      steady: true, hits: [], sections: [{ startUs: 0, endUs: 20_000_000, energy: 1 }] as NonNullable<BeatMap["music"]>["sections"], dropsUs: [downbeatsUs[3]],
      curves: { stepMs: 10, loud: "", low: "", mid: "", high: "" },
    },
  };
}

function problem(map: BeatMap): string {
  const { beatsUs, downbeatsUs, dropUs } = map;
  const inOrder = (list: number[]) => list.every((t, i) => Number.isInteger(t) && t >= 0 && (i === 0 || t > list[i - 1]));
  if (!inOrder(beatsUs)) return "beats are not in order";
  if (!inOrder(downbeatsUs)) return "downbeats are not in order";
  if (!downbeatsUs.every((t) => beatsUs.includes(t))) return "a downbeat is no beat";
  if (downbeatsUs.length && !downbeatsUs.includes(dropUs)) return "the drop is on no downbeat";
  return map.gear === 2 ? "" : "the gear changed";
}

const same = (a: BeatMap, b: BeatMap) => ["bpm", "beatsUs", "downbeatsUs", "dropUs"].every((k) => JSON.stringify(a[k as keyof BeatMap]) === JSON.stringify(b[k as keyof BeatMap]));

function beats() {
  const map = song();
  const before = JSON.stringify(map);
  const last = map.beatsUs.length - 1;
  const changes: Record<string, BeatMap> = {
    later: shiftBeats(map, 20_000), earlier: shiftBeats(map, -130_000), "a beat later": shiftBeats(map, 500_000), "far earlier": shiftBeats(map, -7_777_777.7),
    double: doubleBeats(map), half: halveBeats(map), move: moveBeat(map, 6, 3_150_000.4), "move the drop": moveBeat(map, 14, map.dropUs + 30_000),
    "move past a neighbour": moveBeat(map, 6, 9e9), "move below zero": moveBeat(map, 0, -5), add: addBeat(map, 333_333), "remove a beat": removeBeat(map, 5),
    "remove a downbeat": removeBeat(map, 6), "remove the last": removeBeat(map, last), bar: barStartsAt(map, 5), "half of a changed one": halveBeats(removeBeat(map, 8)),
  };
  for (const [name, next] of Object.entries(changes)) {
    check(`${name}: beats, bars and drop fit together`, problem(next) === "", problem(next));
    check(`${name}: the first analysis is kept and comes back`, isCorrected(next) && same(foundBeats(next), map) && !isCorrected(foundBeats(next)));
  }
  check("no change touches the map it was given", JSON.stringify(map) === before);

  const { later, earlier, double, half } = changes;
  check("later: all beats and the drop move", later.beatsUs[0] === 120_000 && later.dropUs === map.dropUs + 20_000 && later.bpm === 120, later);
  check("earlier and back again loses no beat", same(shiftBeats(earlier, 130_000), map), shiftBeats(earlier, 130_000));
  check("a beat later fills the start and stays inside the song", changes["a beat later"].beatsUs[0] === 100_000 && changes["a beat later"].beatsUs.at(-1)! < 20_000_000, changes["a beat later"].beatsUs);
  const quiet = { ...map, beatsUs: map.beatsUs.slice(10, 30), downbeatsUs: map.downbeatsUs.slice(2, 7) };
  check("beats that start late in the song are not filled up", shiftBeats(quiet, 500_000).beatsUs.length === 20);
  check("double: twice the tempo, a bar still has four beats", double.bpm === 240 && double.beatsUs.length === 80 && double.downbeatsUs[1] - double.downbeatsUs[0] === 1_000_000, double);
  check("double and half again is the same", same(halveBeats(double), map), halveBeats(double));
  check("half: half the tempo, the drop stays, a bar has four beats", half.bpm === 60 && half.dropUs === map.dropUs && half.downbeatsUs[1] - half.downbeatsUs[0] === 4_000_000, half);
  let many = map;
  for (let i = 0; i < 20; i++) many = doubleBeats(many);
  check("doubling has an end", many.bpm <= 400, many.bpm);
  check("move: stays between its neighbours", changes["move past a neighbour"].beatsUs[6] < map.beatsUs[7] && changes["move past a neighbour"].beatsUs.length === 40);
  check("move: a downbeat stays one", changes.move.downbeatsUs[1] === 3_150_000 && changes.move.bpm === 120, changes.move.downbeatsUs);
  check("move: the drop goes with its beat", changes["move the drop"].dropUs === map.dropUs + 30_000);
  check("remove: the bar starts at the next beat", changes["remove a downbeat"].downbeatsUs[1] === map.beatsUs[7], changes["remove a downbeat"].downbeatsUs);
  check("bar: the beat starts a bar and bars keep their length", changes.bar.downbeatsUs.join() === map.beatsUs.filter((_, i) => i % 4 === 1).join(), changes.bar.downbeatsUs);
  check("what cannot be done changes nothing", [
    shiftBeats(map, 0), shiftBeats(map, NaN), shiftBeats(map, 1e12), moveBeat(map, -1, 5), moveBeat(map, 99, 5), moveBeat(map, 3, NaN), addBeat(map, 100_004), addBeat(map, -1), addBeat(map, NaN),
    addBeat(map, 21_000_000), removeBeat(map, 40), removeBeat(map, nearestBeat(map, NaN)), barStartsAt(map, 2), foundBeats(map),
  ].every((next) => next === map));
  check("nearest beat", nearestBeat(map, 340_000) === 0 && nearestBeat(map, 360_000) === 1 && nearestBeat(map, 0) === 0 && nearestBeat(map, 9e9) === last);

  const old = { ...song(), music: undefined };
  check("a map from an older version can be corrected", problem(shiftBeats(old, 40_000)) === "" && !isCorrected(shiftBeats(old, 40_000)));
  const silent: BeatMap = { ...song(), bpm: 0, beatsUs: [], downbeatsUs: [], dropUs: 0 };
  check("a song without beats", nearestBeat(silent, 5) === -1 && [shiftBeats(silent, 9), doubleBeats(silent), halveBeats(silent), removeBeat(silent, 0)].every((m) => m === silent));
  const first = addBeat(silent, 700_000);
  check("the first beat of a song starts a bar", first.beatsUs.join() === "700000" && first.downbeatsUs.join() === "700000" && addBeat(first, 1_200_000).bpm === 120, first);
}

// ---- store ----

function store() {
  const editor = useEditorStore.getState;
  const draft: DraftDocument = { ...createEmptyDraft(), revision: 7, activeAudioId: "song" };
  draft.materials.audios = [{ id: "song", name: "Song", kind: "uploaded", durationUs: 20_000_000, beatMap: song() }];
  editor().openDraft(draft);
  const mapNow = () => editor().draft.materials.audios[0].beatMap;

  editor().correctBeats("song", doubleBeats, "Doubled");
  check("correcting beats is one undo step with a notice", mapNow().bpm === 240 && editor().past.length === 1 && editor().statusNotice === "Doubled");
  editor().undo();
  check("undo brings the beats back", same(mapNow(), song()) && editor().past.length === 0);
  editor().correctBeats("song", (m) => removeBeat(m, 99), "Removed");
  editor().correctBeats("nothing", doubleBeats, "Doubled");
  check("a correction that changes nothing is no undo step", editor().past.length === 0 && editor().draft.revision === 7 && editor().statusNotice !== "Doubled");

  const planFor = (from: DraftDocument): SyncPlan => ({ options: DEFAULT_SYNC, draft: { ...from, name: "Planned" }, steps: [], summary: "12 cuts", notes: [] });
  const plan = planFor(editor().draft);
  editor().setProjectName("Mine");
  editor().applySyncPlan(plan);
  check("a plan for an older edit is refused", editor().draft.name === "Mine" && editor().past.length === 0 && /changed/.test(editor().statusNotice ?? ""), editor().statusNotice);
  editor().applySyncPlan(planFor({ ...editor().draft, id: "another" }));
  check("a plan for another project is refused", editor().draft.name === "Mine" && editor().past.length === 0);
  const good = planFor(editor().draft);
  good.draft = { ...good.draft, materials: { videos: [], audios: [] } };
  editor().applySyncPlan(good);
  check("a plan is one undo step and leaves the media alone", editor().draft.name === "Planned" && editor().past.length === 1 && editor().statusNotice === "12 cuts" && editor().draft.materials.audios.length === 1);
  editor().undo();

  const proposal = (): ShadowDraftProposal => ({
    id: "p", prompt: "", baseRevision: editor().draft.revision, source: "local-compiler", rationale: "", ops: [], draft: { ...editor().draft, name: "Proposed" },
  });
  editor().stageShadowProposal(proposal());
  editor().setProjectName("Mine again");
  const { revision } = editor().draft;
  const refused = editor().commitShadowProposal();
  check("an old proposal without steps is refused", !refused.ok && editor().statusNotice === refused.error && editor().draft.revision === revision && editor().past.length === 0, refused);
  editor().stageShadowProposal(proposal());
  check("a proposal without steps for this edit is taken", editor().commitShadowProposal().ok && editor().draft.name === "Proposed" && editor().past.length === 1);
}

// ---- footage ----

type Picture = (x: number, y: number) => number;

/** Soft random shapes that go on for ever, another picture for every seed */
const scene = (seed: number): Picture => (x, y) => {
  const at = (i: number, j: number) => {
    const n = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453;
    return n - Math.floor(n);
  };
  const [u, v] = [x / 9, y / 9];
  const [i, j, f, g] = [Math.floor(u), Math.floor(v), u - Math.floor(u), v - Math.floor(v)];
  return 20 + 200 * ((at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - g) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * g);
};
const moved = (p: Picture, dx: number, dy = 0): Picture => (x, y) => p(x + dx, y + dy);
const brighter = (p: Picture, light: number): Picture => (x, y) => p(x, y) * (1 - light) + 255 * light;
/** What a fast camera leaves on one frame */
const smeared = (p: Picture, dx: number): Picture => (x, y) => [0, 0.25, 0.5, 0.75, 1].reduce((sum, s) => sum + p(x + dx * s, y) / 5, 0);

function read(pictures: Picture[], fps = 24): FootageFacts & { bytes: Uint8Array } {
  const reader = new FootageReader();
  pictures.forEach((p, n) => {
    const luma = Uint8Array.from({ length: WIDTH * HEIGHT }, (_, i) => Math.max(0, Math.min(255, p(i % WIDTH, Math.floor(i / WIDTH)) + ((n * 7 + i * 13) % 5 === 0 ? 1 : 0))));
    reader.add({ atUs: Math.ceil((n / fps) * 1e6), luma });
  });
  const facts = reader.finish({ startUs: 0, endUs: Math.round((pictures.length / fps) * 1e6) });
  return { ...facts, bytes: fromBase64(facts.movement.values)! };
}
const hold = (p: Picture, n: number) => Array.from({ length: n }, () => p);
const times = (n: number, make: (i: number) => Picture) => Array.from({ length: n }, (_, i) => make(i));

function footage() {
  const [a, b, c] = [scene(1), scene(2), scene(3)];
  const cutsOf = (pictures: Picture[], fps = 24) => read(pictures, fps).sceneCuts.cutsUs.map((us) => (us / 1e6) * fps).map((n) => Math.round(n * 100) / 100);
  const expect = (name: string, pictures: Picture[], frames: number[], fps = 24) => check(name, cutsOf(pictures, fps).join() === frames.join(), cutsOf(pictures, fps));

  const cut = read([...hold(a, 20), ...hold(b, 20)]);
  expect("a cut is found on its frame", [...hold(a, 20), ...hold(b, 20)], [20]);
  check("a cut is no movement", Math.max(...cut.bytes) <= 6, [...cut.bytes]);
  check("a cut's time shows the new shot", cut.sceneCuts.cutsUs[0] >= (20 / 24) * 1e6 && cut.sceneCuts.cutsUs[0] < (20 / 24) * 1e6 + 2);
  expect("cuts at 60 frames a second", [...hold(a, 40), ...hold(b, 40), ...hold(c, 40)], [40, 80], 60);
  const bars = (p: Picture): Picture => (x, y) => (y < 5 || y >= 31 ? 0 : p(x, y));
  expect("a cut between black bars", [...hold(bars(a), 20), ...hold(bars(b), 20)], [20]);
  expect("a cut from black", [...hold(() => 0, 20), ...hold(a, 20)], [20]);
  expect("a cut into fast action", [...hold(a, 20), ...times(12, (i) => moved(b, i * 7, (i % 3) * 6))], [20]);
  expect("a white flash is no cut", [...hold(a, 20), () => 255, () => 255, ...hold(a, 20)], []);
  expect("a flash that dies away is no cut", [...hold(a, 20), ...times(10, (i) => brighter(a, 0.95 - i * 0.1)), ...hold(a, 20)], []);
  expect("lights that go on are no cut", [...hold(a, 20), ...hold(brighter(a, 0.5), 20)], []);
  expect("a flash on a cut is one cut", [...hold(a, 20), () => 255, ...hold(b, 20)], [20]);
  expect("lightning is no cut", [...hold(a, 20), ...times(12, (i) => (i % 2 ? a : brighter(a, 0.9))), ...hold(a, 20)], []);
  expect("a slow pan is no cut", times(48, (i) => moved(a, i * 0.8)), []);
  expect("a whip pan is no cut", [...hold(a, 20), ...times(8, (i) => moved(a, (i + 1) * 20)), ...hold(moved(a, 160), 20)], []);
  const path = (i: number) => 220 * (1 - Math.cos((Math.PI * i) / 8)) / 2;
  expect("a smeared whip pan is no cut", [...hold(a, 20), ...times(8, (i) => smeared(moved(a, path(i)), path(i + 1) - path(i))), ...hold(moved(a, 220), 20)], []);

  const black: Picture = () => 0;
  const frame = (n: number) => Math.ceil((n / 24) * 1e6);
  const blankOf = (pictures: Picture[]) => read(pictures).sceneCuts;
  const gap = blankOf([...hold(a, 20), ...hold(black, 12), ...hold(b, 20)]);
  check("a black gap is blank and both its edges are cuts", gap.cutsUs.join() === [frame(20), frame(32)].join() && JSON.stringify(gap.blank) === JSON.stringify([{ startUs: frame(20), durationUs: frame(32) - frame(20) }]), gap);
  const fades = blankOf([...hold(a, 20), ...times(12, (i) => (x, y) => a(x, y) * (1 - i / 12)), ...hold(black, 12), ...times(12, (i) => (x, y) => b(x, y) * (i / 12)), ...hold(b, 20)]);
  const [fadeStart, fadeEnd] = [fades.blank?.[0].startUs ?? 0, (fades.blank?.[0].startUs ?? 0) + (fades.blank?.[0].durationUs ?? 0)];
  check("a fade to black and back is blank in the middle, with two cuts", fades.blank?.length === 1 && fades.cutsUs.join() === [fadeStart, fadeEnd].join() && Math.abs(fadeStart - frame(32)) <= 2 * frame(1) && Math.abs(fadeEnd - frame(44)) <= 2 * frame(1), fades);
  const dark: Picture = (x, y) => 4 + a(x, y) / 14;
  check("a dark shot that can be read is not blank", !("blank" in blankOf([...hold(a, 20), ...hold(dark, 20)])), blankOf(hold(dark, 20)));
  check("a white or grey stretch is blank too", blankOf([...hold(a, 20), ...hold(() => 253, 12), ...hold(b, 20), ...hold(() => 120, 12), ...hold(a, 20)]).blank?.length === 2);
  const ends = blankOf([...hold(black, 12), ...hold(a, 20), ...hold(black, 12)]);
  check("a blank start and end have no edge there", ends.cutsUs.join() === [frame(12), frame(32)].join() && ends.blank?.length === 2 && ends.blank[0].startUs === 0 && ends.blank[1].startUs + ends.blank[1].durationUs === ends.endUs, ends);
  check("a short flash is not blank", !("blank" in blankOf([...hold(a, 20), () => 255, () => 255, ...hold(a, 20)])));
  check("a blink inside a black gap does not part it", blankOf([...hold(a, 20), ...hold(black, 8), b, ...hold(black, 8), ...hold(b, 20)]).blank?.length === 1);

  // The same movement, drawn on ones, twos and threes, then a rest
  const drawn = (on: number) => read([...times(48, (i) => moved(a, Math.floor(i / on) * on * 0.8)), ...hold(moved(a, 48 * 0.8), 24)]);
  const [ones, twos, threes] = [1, 2, 3].map(drawn);
  const mean = (bytes: Uint8Array) => bytes.slice(3, 27).reduce((sum, v) => sum + v, 0) / 24;
  check("held drawings leave no holes in a movement", [ones, twos, threes].every(({ bytes }) => Math.min(...bytes.slice(3, 27)) > mean(bytes) * 0.5), [...threes.bytes]);
  check("held drawings count the same movement", Math.abs(mean(twos.bytes) / mean(ones.bytes) - 1) < 0.25 && Math.abs(mean(threes.bytes) / mean(ones.bytes) - 1) < 0.35, [ones, twos, threes].map(({ bytes }) => mean(bytes)));
  check("a rest is seen where it begins", threes.bytes[28] > threes.bytes[31] * 2 && Math.max(...threes.bytes.slice(31)) <= 6, [...threes.bytes.slice(26)]);
  const at = (fps: number) => read(times(fps * 2, (i) => moved(a, (i / fps) * 20)), fps);
  check("the frame rate does not change the movement", Math.abs(mean(at(24).bytes) / mean(at(60).bytes) - 1) < 0.25, [mean(at(24).bytes), mean(at(60).bytes)]);
  check("a step is a fifteenth of a second, or a frame if that is longer", at(60).movement.stepUs === 66_667 && at(10).movement.stepUs === 100_000, at(10).movement.stepUs);
  const whip = read([...hold(a, 24), ...times(8, (i) => moved(a, (i + 1) * 20)), ...hold(moved(a, 160), 24)]);
  check("a whip pan is about as fast as it gets, a rest is nothing", Math.max(...whip.bytes) > 180 && whip.bytes[5] <= 6 && whip.bytes.at(-3)! <= 6, [...whip.bytes]);
  check("no frames, one frame", read([]).sceneCuts.cutsUs.length === 0 && read([a]).bytes.every((v) => v === 0));
}

beats();
store();
footage();
console.log(failures ? `${failures} beat check(s) failed` : "all beat checks passed");
process.exitCode = failures ? 1 : 0;
