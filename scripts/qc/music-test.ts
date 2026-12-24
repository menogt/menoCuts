/**
 * Tests of the music map against sounds whose beats are known exactly, then against real edits.
 *
 *   tsx music-test.ts                 everything
 *   tsx music-test.ts clicks loop     only those parts
 *
 * Parts: clicks tempo loop drop real marks same limits speed users
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { analyzeAudioBeats } from "../../src/engine/audioEngine";
import { analyzeMusic, type HitBand, type MusicMap } from "../../src/engine/musicMap";

const APP = "G:/meno pixels studio";
const only = process.argv.slice(2);
const part = (name: string) => only.length === 0 || only.includes(name);
let failures = 0;
const check = (ok: boolean, label: string, measured: string) => {
  if (!ok) failures++;
  console.log(`${ok ? "pass" : "FAIL"}  ${label}: ${measured}`);
};

/* ------------------------------------------------------------------ instruments */

/** Seeded, so every run hears the same noise */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

interface Song {
  x: Float32Array;
  sr: number;
  truth: { at: number; band: HitBand }[];
}
const song = (seconds: number, sr = 44100): Song => ({ x: new Float32Array(Math.round(seconds * sr)), sr, truth: [] });

/** Adds a sound that starts exactly at `at`, also between two samples */
function add(s: Song, at: number, length: number, wave: (t: number) => number): void {
  for (let i = Math.max(0, Math.ceil(at * s.sr)); i < Math.min(s.x.length, (at + length) * s.sr); i++) s.x[i] += wave(i / s.sr - at);
}

/** Second-order Butterworth over a finished buffer */
function filtered(x: Float32Array, sr: number, kind: "low" | "high", hz: number): Float32Array {
  const w = (2 * Math.PI * hz) / sr;
  const alpha = Math.sin(w) / Math.SQRT2;
  const c = Math.cos(w);
  const b1 = kind === "low" ? 1 - c : -(1 + c);
  const out = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (Math.abs(b1) / 2 * x[i] + b1 * x1 + Math.abs(b1) / 2 * x2 + 2 * c * y1 - (1 - alpha) * y2) / (1 + alpha);
    x2 = x1; x1 = x[i];
    y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

const click = (s: Song, at: number) => {
  s.truth.push({ at, band: "kick" });
  add(s, at, 0.08, (t) => 0.8 * Math.exp(-t / 0.02) * Math.sin(2 * Math.PI * 70 * t));
};
const kick = (s: Song, at: number, level = 0.8) => {
  s.truth.push({ at, band: "kick" });
  // Pitch falls from 150 to 50 Hz like a drum machine
  add(s, at, 0.25, (t) => level * Math.exp(-t / 0.07) * Math.sin(2 * Math.PI * (50 * t + 100 * 0.03 * (1 - Math.exp(-t / 0.03)))));
};
let seeds = 1;
const noise = (s: Song, at: number, length: number, level: number, decay: number, low: number, high: number) => {
  const r = random(seeds++);
  let n: Float32Array = Float32Array.from({ length: Math.round(length * s.sr) }, () => r());
  n = filtered(filtered(n, s.sr, "high", low), s.sr, "high", low);
  if (high < s.sr / 2) n = filtered(filtered(n, s.sr, "low", high), s.sr, "low", high);
  add(s, at, length, (t) => level * Math.exp(-t / decay) * (n[Math.round(t * s.sr)] ?? 0));
};
const snare = (s: Song, at: number, level = 1) => {
  s.truth.push({ at, band: "snare" });
  noise(s, at, 0.2, 0.5 * level, 0.055, 1500, 7500);
  add(s, at, 0.15, (t) => 0.3 * level * Math.exp(-t / 0.04) * Math.sin(2 * Math.PI * 190 * t));
};
const hat = (s: Song, at: number, level = 1) => {
  s.truth.push({ at, band: "hat" });
  noise(s, at, 0.08, 0.25 * level, 0.018, 7500, 30000);
};
/** A held note with a soft start, so it is not a drum */
const tone = (s: Song, at: number, length: number, hz: number, level: number, attack = 0.03) =>
  add(s, at, length, (t) => level * Math.min(1, t / attack, (length - t) / 0.05) * Math.sin(2 * Math.PI * hz * t));

const CHORDS = [[220, 261.6, 329.6], [174.6, 220, 261.6], [261.6, 329.6, 392], [196, 246.9, 293.7]];
const ROOTS = [55, 43.65, 65.4, 49];

/** Kick on 1 and 3, snare on 2 and 4, hats on eighths, a bass between the beats and a pad under it */
function drumLoop(bpm: number, seconds: number, first: number, sr = 44100): Song {
  const s = song(seconds, sr);
  const beat = 60 / bpm;
  for (let n = 0; first + n * beat < seconds - 0.4; n++) {
    const at = first + n * beat;
    const bar = Math.floor(n / 4);
    if (n % 2 === 0) kick(s, at);
    else snare(s, at);
    hat(s, at);
    hat(s, at + beat / 2);
    tone(s, at + beat / 2, beat * 0.45, ROOTS[bar % 4] * (n % 4 === 3 ? 1.5 : 1), 0.22);
    if (n % 4 === 0) for (const hz of CHORDS[bar % 4]) tone(s, at, beat * 4, hz, 0.05, 0.08);
  }
  return s;
}

/** Quiet part, build-up with a snare roll and a short gap, then the drop */
function dropSong(bpm: number, first: number): { s: Song; drop: number } {
  const beat = 60 / bpm;
  const bar = beat * 4;
  const drop = first + bar * 16;
  const s = song(drop + bar * 12);
  for (let b = 0; b < 28; b++) {
    const at = first + b * bar;
    for (const hz of CHORDS[b % 4]) tone(s, at, bar, hz, 0.04, 0.1);
    for (let n = 0; n < 4; n++) {
      const t = at + n * beat;
      if (b < 8) hat(s, t + beat / 2, 0.4);
      else if (b < 16) {
        const steps = b < 12 ? 1 : b < 14 ? 2 : 4;
        for (let k = 0; k < steps; k++) if (b < 15 || n < 3) snare(s, t + (k * beat) / steps, 0.25 + (0.4 * (b - 8)) / 8);
      } else {
        kick(s, t, 0.9);
        if (n % 2 === 1) snare(s, t);
        hat(s, t + beat / 2);
        tone(s, t + beat / 2, beat * 0.45, ROOTS[b % 4], 0.3);
      }
    }
  }
  return { s, drop };
}

/* ------------------------------------------------------------------ scoring */

const analyse = (s: Song) => analyzeMusic(s.x, s.sr);
const seconds = (list: number[]) => list.map((u) => u / 1e6);
const nearest = (list: number[], t: number) => list.reduce((best, v) => Math.min(best, Math.abs(v - t)), Infinity);
const worst = (truth: number[], found: number[]) => Math.max(0, ...truth.map((t) => nearest(found, t)));
const ms = (s: number) => (Number.isFinite(s) ? `${(s * 1000).toFixed(1)} ms` : "none");

/** Share of true hits found within 10 ms in the right band, and share of reported hits that are not there */
function hitScore(s: Song, map: MusicMap) {
  const result = { found: 0, invented: 0, total: s.truth.length, bands: "" };
  const bands: string[] = [];
  for (const band of ["kick", "snare", "hat"] as const) {
    const truth = s.truth.filter((h) => h.band === band).map((h) => h.at);
    const got = map.hits.filter((h) => h.band === band).map((h) => h.atUs / 1e6);
    const found = truth.filter((t) => nearest(got, t) <= 0.01).length;
    const invented = got.filter((t) => nearest(truth, t) > 0.01).length;
    result.found += found;
    result.invented += invented;
    bands.push(`${band} ${found}/${truth.length}${invented ? ` +${invented} invented` : ""}`);
  }
  result.bands = bands.join(", ");
  return { recall: result.found / Math.max(1, result.total), invented: result.invented / Math.max(1, map.hits.length), bands: result.bands };
}

/* ------------------------------------------------------------------ 1 and 2: tempo */

if (part("clicks")) {
  console.log("\n# 1. click tracks, 90 s, targets: bpm ±0.05, every beat within 10 ms");
  for (const bpm of [92.5, 100, 107.3, 120, 124.6, 128, 139.4, 150, 174]) {
    const s = song(90);
    for (let t = 0.31; t < 89.8; t += 60 / bpm) click(s, t);
    const map = analyse(s);
    const truth = s.truth.map((h) => h.at);
    const beats = seconds(map.beatsUs);
    const error = worst(truth, beats);
    const extra = worst(beats, truth);
    const end = worst(truth.filter((t) => t > 80), beats);
    check(Math.abs(map.bpm - bpm) <= 0.05 && error <= 0.01 && extra <= 0.01 && map.steady, `${bpm} BPM`,
      `bpm ${map.bpm}, worst beat ${ms(error)} (last 10 s ${ms(end)}), worst extra beat ${ms(extra)}, steady ${map.steady}, hits ${map.hits.filter((h) => h.band === "kick").length}/${truth.length} kick, ${map.hits.filter((h) => h.band !== "kick").length} other`);
  }
}

if (part("tempo")) {
  console.log("\n# 2. tempo 120 -> 126, targets: every beat within 25 ms, steady false");
  const cases: [string, (t: number) => number][] = [
    ["step at 45 s", (t) => (t < 45 ? 120 : 126)],
    ["ramp over 90 s", (t) => 120 + (6 * t) / 90],
  ];
  for (const [name, bpmAt] of cases) {
    const s = song(90);
    for (let t = 0.4; t < 89.8; t += 60 / bpmAt(t)) click(s, t);
    const map = analyse(s);
    const truth = s.truth.map((h) => h.at);
    const beats = seconds(map.beatsUs);
    check(worst(truth, beats) <= 0.025 && worst(beats, truth) <= 0.025 && !map.steady, `clicks, ${name}`,
      `worst beat ${ms(worst(truth, beats))}, extra ${ms(worst(beats, truth))}, steady ${map.steady}, bpm ${map.bpm}`);
    const drums = song(90);
    const at: number[] = [];
    for (let t = 0.4, n = 0; t < 89.5; t += 60 / bpmAt(t), n++) {
      at.push(t);
      if (n % 2 === 0) kick(drums, t);
      else snare(drums, t);
      hat(drums, t);
      hat(drums, t + 30 / bpmAt(t));
    }
    const other = analyse(drums);
    const found = seconds(other.beatsUs);
    check(worst(at, found) <= 0.025 && worst(found, at) <= 0.025 && !other.steady, `drums, ${name}`,
      `worst beat ${ms(worst(at, found))}, extra ${ms(worst(found, at))}, steady ${other.steady}, bpm ${other.bpm}`);
  }
}

/* ------------------------------------------------------------------ 3: drum loop */

if (part("loop")) {
  console.log("\n# 3. drum loop, targets: >=95 % of hits within 10 ms in the right band, <5 % invented, downbeats on the ones");
  for (const [bpm, first] of [[120, 0.25], [96, 0.6], [140, 0.11]]) {
    const s = drumLoop(bpm, 60, first);
    const map = analyse(s);
    const score = hitScore(s, map);
    check(score.recall >= 0.95 && score.invented < 0.05, `${bpm} BPM hits`,
      `found ${(score.recall * 100).toFixed(1)} %, invented ${(score.invented * 100).toFixed(1)} % (${score.bands})`);
    const ones: number[] = [];
    for (let t = first; t < 59.6; t += 240 / bpm) ones.push(t);
    const down = seconds(map.downbeatsUs);
    check(worst(ones, down) <= 0.01 && worst(down, ones) <= 0.01 && Math.abs(map.bpm - bpm) <= 0.05, `${bpm} BPM downbeats`,
      `bpm ${map.bpm}, worst downbeat ${ms(worst(ones, down))}, extra ${ms(worst(down, ones))}`);
  }
}

/* ------------------------------------------------------------------ 4: drop */

if (part("drop")) {
  console.log("\n# 4. quiet, build-up, drop, target: first drop within 33 ms");
  for (const [bpm, first] of [[128, 0.2], [100, 0.55], [150, 0.05]]) {
    const { s, drop } = dropSong(bpm, first);
    const map = analyse(s);
    const off = map.dropsUs.length ? Math.abs(map.dropsUs[0] / 1e6 - drop) : Infinity;
    check(off <= 1 / 30, `${bpm} BPM, drop at ${drop.toFixed(3)} s`,
      `off by ${ms(off)}, ${map.dropsUs.length} drop(s), sections ${map.sections.map((x) => `${(x.startUs / 1e6).toFixed(1)}:${x.energy.toFixed(2)}`).join(" ")}`);
  }
}

/* ------------------------------------------------------------------ 5: real edits */

function decode(file: string, rate: number): Float32Array {
  const run = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"], { maxBuffer: 1 << 29 });
  if (run.status !== 0) throw new Error(run.stderr.toString());
  const bytes = run.stdout;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

interface Project {
  draft: {
    fps: number;
    videoSegments: { trackIndex: number; targetRange: Record<string, number> }[];
    audioSegments: { materialId: string; sourceRange: Record<string, number>; targetRange: Record<string, number>; speed: number }[];
  };
  files: Record<string, string>;
}
const startOf = (r: Record<string, number>) => r.startUs ?? r.start;

/** Cut times of a finished project, in the time of its song */
function projectCuts(file: string): { cuts: number[]; audio: string } {
  const project = JSON.parse(readFileSync(file, "utf8")) as Project;
  const sound = project.draft.audioSegments[0];
  const shift = startOf(sound.sourceRange) / 1e6 - startOf(sound.targetRange) / 1e6;
  const starts = project.draft.videoSegments.filter((v) => v.trackIndex === 0).map((v) => startOf(v.targetRange) / 1e6);
  return { cuts: [...new Set(starts)].filter((t) => t > 0.001).map((t) => t + shift), audio: project.files[sound.materialId] };
}

/** Share of cuts within one frame of any of the marks */
const onMarks = (cuts: number[], marks: number[]) => cuts.filter((c) => nearest(marks, c) <= 1 / 30).length / cuts.length;

/** The same cuts, all shifted together by random amounts */
function chance(cuts: number[], marks: number[], length: number): number {
  const r = random(7);
  let sum = 0;
  for (let k = 0; k < 2000; k++) {
    const shift = 0.5 + ((r() + 1) / 2) * (length - 1);
    sum += onMarks(cuts.map((c) => (c + shift) % length), marks);
  }
  return sum / 2000;
}

/** The one constant shift of the cuts, within 150 ms, that fits the marks best */
function bestShift(cuts: number[], marks: number[]): { share: number; shift: number } {
  let best = { share: 0, shift: 0 };
  for (let ms = -150; ms <= 150; ms += 10) {
    const share = onMarks(cuts.map((c) => c + ms / 1000), marks);
    if (share > best.share) best = { share, shift: ms };
  }
  return best;
}

if (part("real")) {
  console.log("\n# 5. real edits: share of cuts within 33 ms of a beat or a strong hit (strength >= 0.5)");
  const hero = [68, 200, 266, 324, 375, 443, 456, 470, 483, 496, 511, 524, 538, 553, 580, 592, 606, 661, 674, 688, 701, 714, 729, 742, 756, 771, 798, 810, 824, 879];
  const heroSong = `${APP}/exports/hero-x-media/song.wav`;
  const sets: { name: string; audio: string; cuts: number[] }[] = [{ name: "hero-x", audio: heroSong, cuts: hero.map((f) => f / 30) }];
  for (const [name, file] of [["demon slayer", "demon-slayer-where-have-you-been-MENO"], ["nanami v3", "nanami-cicatrici-MENO-v3"]]) {
    const path = `${APP}/exports/${file}.json`;
    if (existsSync(path)) sets.push({ name, ...projectCuts(path) });
  }
  sets.push({ name: "apothecary (no cut list)", audio: `${APP}/public/rztrc-assets/rztrc_audio.mp3`, cuts: [] });

  for (const set of sets) {
    if (!existsSync(set.audio)) {
      console.log(`${set.name}: song missing, ${set.audio}`);
      continue;
    }
    const x = decode(set.audio, 44100);
    const length = x.length / 44100;
    const t0 = performance.now();
    const map = analyzeMusic(x, 44100);
    const took = (performance.now() - t0) / 1000;
    console.log(`${set.name}: ${length.toFixed(1)} s in ${took.toFixed(2)} s, bpm ${map.bpm}, steady ${map.steady}, ${map.beatsUs.length} beats, ${map.hits.length} hits, ${map.sections.length} sections, drops ${seconds(map.dropsUs).map((t) => t.toFixed(3)).join(" ") || "none"}`);
    if (!set.cuts.length) continue;
    const old = analyzeAudioBeats({ getChannelData: () => x, numberOfChannels: 1, sampleRate: 44100, duration: length, length: x.length } as unknown as AudioBuffer, 1);
    const cuts = set.cuts.filter((c) => c < length);
    const strong = map.hits.filter((h) => h.strength >= 0.5).map((h) => h.atUs / 1e6);
    const rows: [string, number[]][] = [
      ["old beats", seconds(old.beatsUs)],
      ["new beats", seconds(map.beatsUs)],
      ["new strong hits", strong],
      ["new beats or strong hits", [...seconds(map.beatsUs), ...strong]],
      ["new beats or any hit", [...seconds(map.beatsUs), ...map.hits.map((h) => h.atUs / 1e6)]],
    ];
    for (const [label, marks] of rows) {
      console.log(`   ${label.padEnd(26)} ${(onMarks(cuts, marks) * 100).toFixed(0).padStart(3)} %   chance ${(chance(cuts, marks, length) * 100).toFixed(0).padStart(3)} %   (${marks.length} marks, ${cuts.length} cuts)`);
    }
    // Some edits lead the music by a fixed amount; chance gets the same freedom to shift
    for (const [label, marks] of [["old beats", seconds(old.beatsUs)], ["new beats", seconds(map.beatsUs)]] as [string, number[]][]) {
      const best = bestShift(cuts, marks);
      const r = random(11);
      let by = 0;
      for (let k = 0; k < 100; k++) {
        const shift = 0.5 + ((r() + 1) / 2) * (length - 1);
        by += bestShift(cuts.map((c) => (c + shift) % length), marks).share;
      }
      console.log(`   ${label.padEnd(26)} ${(best.share * 100).toFixed(0).padStart(3)} %   chance ${by.toFixed(0).padStart(3)} %   with all cuts moved by ${best.shift} ms`);
    }
    if (set.name === "hero-x") console.log(`   drop target 14.767 / 22.033 s; bpm old ${old.bpm}`);
  }
}

const bytes = (map: MusicMap) =>
  Buffer.concat([
    Buffer.from(JSON.stringify({ ...map, curves: null })),
    ...[map.curves.loud, map.curves.low, map.curves.mid, map.curves.high].map((c) => Buffer.from(c)),
  ]);

/* ------------------------------------------------------------------ beats marked by eye */

/** What the fields mean stands at the top of music-marks.json */
interface MarkedSong {
  name: string;
  file: string;
  bpm: number;
  octave: "sure" | "open";
  drops: number[];
  stretches: { from: number; to: number; beats: number[]; counted: number[]; bars: number[]; kicks: number[]; snares: number[]; sparse?: boolean }[];
}

if (part("marks")) {
  console.log("\n# beats marked by eye: 95 % within 30 ms, no others between them, strongest drop within 33 ms, same map twice");
  const { songs } = JSON.parse(readFileSync(new URL("./music-marks.json", import.meta.url), "utf8")) as { songs: MarkedSong[] };
  for (const s of songs) {
    const file = `${APP}/${s.file}`;
    if (!existsSync(file)) {
      console.log(`skip  ${s.name}: ${s.file} is not here`);
      continue;
    }
    const x = decode(file, 44100);
    const map = analyzeMusic(x, 44100);
    const beats = seconds(map.beatsUs);
    const on = (marks: number[], found: number[]) => marks.filter((t) => nearest(found, t) <= 0.03).length;
    const all = (key: "beats" | "counted" | "bars" | "kicks" | "snares") => s.stretches.flatMap((g) => g[key]);
    const band = (name: HitBand) => map.hits.filter((h) => h.band === name).map((h) => h.atUs / 1e6);
    const errors = all("beats").map((t) => nearest(beats, t)).filter((e) => e <= 0.03).sort((a, b) => a - b);
    const found = errors.length / all("beats").length;
    // Beats the map adds inside a stretch are as wrong as beats it misses
    let mapped = 0;
    let wrong = 0;
    for (const g of s.stretches) {
      if (g.sparse) continue;
      const inside = beats.filter((t) => t >= g.from && t < g.to);
      mapped += inside.length;
      wrong += inside.length - on(inside, [...g.beats, ...g.counted]);
    }
    const goal = 0.95;
    const drop = s.drops.length ? Math.abs((map.dropsUs[0] ?? Infinity) / 1e6 - s.drops[0]) : 0;
    const tempo = Math.min(...(s.octave === "open" ? [0.5, 1, 2] : [1]).map((k) => Math.abs(map.bpm / (s.bpm * k) - 1)));
    check(found >= goal && wrong <= mapped * (1 - goal) && drop <= 1 / 30 && tempo < 0.01, s.name,
      `${errors.length}/${all("beats").length} beats (${(found * 100).toFixed(1)} %${found < 0.95 ? ", UNDER THE GOAL OF 95 %" : ""}), median error ${ms(errors[errors.length >> 1])}, ${wrong} of ${mapped} mapped beats wrong, counted beats ${on(all("counted"), beats)}/${all("counted").length}, `
      + `bpm ${map.bpm} (marked ${s.bpm}), steady ${map.steady}, drop ${s.drops.length ? `off by ${ms(drop)}` : "not marked"}, bars ${on(all("bars"), seconds(map.downbeatsUs))}/${all("bars").length}, kicks ${on(all("kicks"), band("kick"))}/${all("kicks").length}, snares ${on(all("snares"), band("snare"))}/${all("snares").length}`);
    check(bytes(map).equals(bytes(analyzeMusic(x, 44100))), `${s.name}, same map twice`, `${bytes(map).length} bytes`);
  }
}

/* ------------------------------------------------------------------ 6, limits, speed */

if (part("same")) {
  console.log("\n# 6. same input twice");
  const s = drumLoop(128, 40, 0.3, 48000);
  const a = bytes(analyse(s));
  const b = bytes(analyse(s));
  check(a.equals(b), "same bytes", `${a.length} bytes, equal ${a.equals(b)}`);
}

if (part("limits")) {
  console.log("\n# limits: silence, noise, 1 s, empty, stereo mixed down: valid and empty, no crash");
  const r = random(99);
  const cases: [string, Float32Array, boolean][] = [
    ["silence 20 s", new Float32Array(44100 * 20), true],
    ["white noise 20 s", Float32Array.from({ length: 44100 * 20 }, () => 0.3 * r()), true],
    ["1 s sound", drumLoop(120, 1, 0.1).x, false],
    ["empty", new Float32Array(0), true],
    ["NaN and Infinity", Float32Array.from({ length: 44100 }, (_, i) => (i % 100 ? NaN : Infinity)), true],
  ];
  for (const [name, x, empty] of cases) {
    const map = analyzeMusic(x, 44100);
    const valid = map.curves.loud.length === Math.ceil(Math.floor(x.length / 2) / 220.5) && map.hits.every((h) => h.atUs >= 0 && h.strength >= 0 && h.strength <= 1);
    check(valid && (!empty || (map.beatsUs.length === 0 && map.dropsUs.length === 0)), name,
      `bpm ${map.bpm}, ${map.beatsUs.length} beats, ${map.hits.length} hits, ${map.dropsUs.length} drops`);
  }
  const left = drumLoop(120, 30, 0.25);
  const mono = Float32Array.from(left.x, (v, i) => (v + left.x[i] * 0.6) / 2);
  const map = analyzeMusic(mono, 44100);
  check(Math.abs(map.bpm - 120) <= 0.05, "stereo averaged to mono", `bpm ${map.bpm}`);
}

if (part("speed")) {
  console.log("\n# speed, targets: 3 min < 3 s, 10 min < 10 s");
  for (const [minutes, limit, sr] of [[3, 3, 44100], [3, 3, 48000], [10, 10, 44100]]) {
    const s = drumLoop(124, minutes * 60, 0.2, sr);
    const t0 = performance.now();
    analyse(s);
    const took = (performance.now() - t0) / 1000;
    check(took < limit, `${minutes} min at ${sr} Hz`, `${took.toFixed(2)} s`);
  }
}

/* ------------------------------------------------------------------ things real users have */

if (part("users")) {
  console.log("\n# beyond the specification (targets: bpm ±0.05, beats within 15 ms)");
  const report = (name: string, s: Song, bpm: number, first: number, from = 0, one = first, perBar = 4) => {
    const map = analyse(s);
    const truth: number[] = [];
    for (let t = first; t < s.x.length / s.sr - 0.4; t += 60 / bpm) if (t >= from) truth.push(t);
    const beats = seconds(map.beatsUs);
    const error = worst(truth, beats);
    const score = hitScore(s, map);
    const down = seconds(map.downbeatsUs).filter((t) => t >= from);
    const ones = down.filter((t) => { const bar = (60 * perBar) / bpm; const n = (t - one) / bar; return Math.abs(n - Math.round(n)) * bar < 0.02; }).length;
    check(Math.abs(map.bpm - bpm) <= 0.05 && error <= 0.015, name,
      `bpm ${map.bpm}, worst beat ${ms(error)}, hits ${(score.recall * 100).toFixed(0)} % / invented ${(score.invented * 100).toFixed(0)} %, downbeats on ones ${ones}/${down.length}`);
    return map;
  };
  const build = (bpm: number, length: number, first: number, beatOf: (s: Song, at: number, n: number, beat: number) => void, sr = 44100) => {
    const s = song(length, sr);
    const beat = 60 / bpm;
    for (let n = 0; first + n * beat < length - 0.4; n++) {
      if (n % 4 === 0) for (const hz of CHORDS[(n / 4) % 4]) tone(s, first + n * beat, beat * 4, hz, 0.05, 0.08);
      beatOf(s, first + n * beat, n, beat);
    }
    return s;
  };
  const backbeat = (s: Song, at: number, n: number) => (n % 2 === 0 ? kick(s, at) : snare(s, at));

  // 24 s of pad before the drums
  const intro = build(122, 90, 0.2, (s, at, n, beat) => {
    if (at < 24) return;
    backbeat(s, at, n);
    hat(s, at + beat / 2);
  });
  report("long quiet intro (drums from 24 s)", intro, 122, 0.2, 24.2);

  const whole = drumLoop(126, 70, 0.2);
  const cutAt = 0.2 + 5.5 * (60 / 126) + 0.07;
  const middle: Song = { x: whole.x.slice(Math.round(cutAt * 44100)), sr: 44100, truth: whole.truth.filter((h) => h.at >= cutAt).map((h) => ({ at: h.at - cutAt, band: h.band })) };
  // Beat 6 is the first whole beat; the ones are beats 8, 12, ...
  report("starts in the middle of a beat", middle, 126, 0.2 + 6 * (60 / 126) - cutAt, 0, 0.2 + 8 * (60 / 126) - cutAt);

  report("swing hats (2:1)", build(96, 60, 0.3, (s, at, n, beat) => { backbeat(s, at, n); hat(s, at); hat(s, at + (beat * 2) / 3, 0.7); }), 96, 0.3);
  report("triplet hats", build(100, 60, 0.3, (s, at, n, beat) => { backbeat(s, at, n); for (let k = 0; k < 3; k++) hat(s, at + (beat * k) / 3, k ? 0.6 : 1); }), 100, 0.3);
  report("trap: half-time at 140, 8th hats", build(140, 60, 0.3, (s, at, n, beat) => {
    if (n % 4 === 0) kick(s, at);
    if (n % 4 === 2) snare(s, at);
    hat(s, at);
    hat(s, at + beat / 2);
  }), 140, 0.3);
  report("double-tempo hats (16ths) at 90", build(90, 60, 0.3, (s, at, n, beat) => { backbeat(s, at, n); for (let k = 0; k < 4; k++) hat(s, at + (beat * k) / 4, k ? 0.6 : 1); }), 90, 0.3);
  report("four on the floor at 174", build(174, 60, 0.3, (s, at, n, beat) => { kick(s, at); if (n % 2) snare(s, at); hat(s, at + beat / 2); }), 174, 0.3);
  report("ballad at 72", build(72, 80, 0.3, (s, at, n, beat) => { backbeat(s, at, n); hat(s, at); hat(s, at + beat / 2); }), 72, 0.3);
  report("waltz, 3/4 at 108", (() => {
    const s = song(60);
    const beat = 60 / 108;
    for (let n = 0; 0.3 + n * beat < 59.5; n++) {
      const at = 0.3 + n * beat;
      if (n % 3 === 0) { kick(s, at); for (const hz of CHORDS[(n / 3) % 4]) tone(s, at, beat * 3, hz, 0.06, 0.08); }
      else snare(s, at, 0.5);
    }
    return s;
  })(), 108, 0.3, 0, 0.3, 3);

  // Found in real songs: more kicks between the beats than on them, only the snares tell
  report("kicks mostly off the beat at 90", build(90, 60, 0.3, (s, at, n, beat) => {
    if (n % 4 === 0) kick(s, at);
    if (n % 4 === 1 || n % 4 === 2) kick(s, at + beat / 2);
    if (n % 2 === 1) snare(s, at);
    hat(s, at);
    hat(s, at + beat / 2);
  }), 90, 0.3);
  report("kicks every three eighths at 150", build(150, 60, 0.3, (s, at, n, beat) => {
    for (const eighth of [0, 1]) {
      const k = (n * 2 + eighth) % 32;
      if (k % 3 === 0 && k % 16 < 12) kick(s, at + (eighth * beat) / 2);
      hat(s, at + (eighth * beat) / 2);
    }
    if (n % 4 === 2) snare(s, at);
  }), 150, 0.3);

  // A song cut into pieces for a video: every eight beats the next beat comes 0.2 s early
  const pieces = song(60);
  const cut: number[] = [];
  for (let t = 0.3, n = 0; t < 59.5; n++, t += n % 8 === 0 ? 60 / 110 - 0.2 : 60 / 110) {
    cut.push(t);
    if (n % 2 === 0) kick(pieces, t);
    else snare(pieces, t);
    hat(pieces, t);
  }
  const jumps = analyse(pieces);
  const caught = cut.filter((t) => nearest(seconds(jumps.beatsUs), t) <= 0.03).length / cut.length;
  check(caught >= 0.95 && !jumps.steady, "song cut into pieces", `${(caught * 100).toFixed(1)} % of the beats within 30 ms, steady ${jumps.steady}, bpm ${jumps.bpm}`);

  const a = drumLoop(128, 45, 0.3, 44100);
  const b = drumLoop(128, 45, 0.3, 48000);
  seeds = 1;
  const low = analyse(a);
  const high = analyse(b);
  const beatGap = worst(seconds(low.beatsUs), seconds(high.beatsUs));
  const hitGap = worst(seconds(low.hits.map((h) => h.atUs)), seconds(high.hits.map((h) => h.atUs)));
  check(low.bpm === high.bpm && low.beatsUs.length === high.beatsUs.length && beatGap < 0.002, "44.1 kHz vs 48 kHz",
    `bpm ${low.bpm} / ${high.bpm}, beats ${low.beatsUs.length} / ${high.beatsUs.length} apart ${ms(beatGap)}, hits ${low.hits.length} / ${high.hits.length} worst ${ms(hitGap)}`);

  const loud = drumLoop(128, 45, 0.3);
  report("very quiet (-60 dB)", { ...loud, x: loud.x.map((v) => v * 0.001) }, 128, 0.3);
  report("16 bit at -54 dB", { ...loud, x: loud.x.map((v) => Math.round(v * 0.002 * 32768) / 32768) }, 128, 0.3);
  report("clipped (+18 dB)", { ...loud, x: loud.x.map((v) => Math.max(-1, Math.min(1, v * 8))) }, 128, 0.3);
  const r = random(5);
  report("noisy recording (-30 dB hiss)", { ...loud, x: loud.x.map((v) => v + 0.03 * r()) }, 128, 0.3);
  report("syncopated kick (1, 2-and, 3)", build(92, 70, 0.3, (s, at, n, beat) => {
    if (n % 4 === 0 || n % 4 === 2) kick(s, at);
    if (n % 4 === 1) kick(s, at + beat / 2);
    if (n % 4 === 1 || n % 4 === 3) snare(s, at);
    hat(s, at);
    hat(s, at + beat / 2);
  }), 92, 0.3);
}

console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) process.exitCode = 1;
