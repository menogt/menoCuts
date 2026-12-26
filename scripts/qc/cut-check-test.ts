/**
 * Tests for Stage 2 cut check (browser-free):
 * - Synthetic edits: jittery, smooth (with 1-3 frames early cuts & cut moves), late cuts, dead drop
 * - Calibration against our three real remakes in exports/ (read-only) so good remakes do not fail
 *   npx tsx scripts/qc/cut-check-test.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { analyzeCuts, cutSheetCells, pickCutsToShow } from "@/engine/cutCheck";
import { applyCutMoves } from "@/engine/cutMoves";
import { addHits } from "@/engine/hitMoves";
import { readProjectFile, toBase64 } from "@/engine/projectFile";
import {
  createDefaultAudioSegment,
  createDefaultSegmentFields,
  createEmptyDraft,
  US_PER_SEC,
  type DraftDocument,
  type MusicHit,
  type TransformKeyframe,
  type VideoSegment,
} from "@/engine/types";

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const sec = (s: number) => Math.round(s * US_PER_SEC);

function makeSongEdit(cutTimesSec: number[], fps = 30): DraftDocument {
  const durSec = 16;
  const beatsUs = Array.from({ length: 32 }, (_, i) => sec(i * 0.5));
  const dropUs = sec(8);
  const hits: MusicHit[] = beatsUs.map((atUs, i) => ({
    atUs,
    band: i % 2 === 0 ? "kick" : "snare",
    strength: atUs >= dropUs ? 0.95 : 0.4,
  }));
  const curve = toBase64(new Uint8Array(1600).fill(100));
  const edges = [0, ...cutTimesSec, durSec];
  const segs: VideoSegment[] = edges.slice(0, -1).map((start, i) => {
    const duration = edges[i + 1] - start;
    return {
      ...createDefaultSegmentFields(0),
      id: `c${i}`,
      materialId: "vid",
      speed: 1,
      fitMode: "cover",
      transitionIn: { kind: "none", durationUs: 0 },
      sourceRange: { startUs: sec(i * 2), durationUs: sec(duration) },
      targetRange: { startUs: sec(start), durationUs: sec(duration) },
    };
  });
  return {
    ...createEmptyDraft(),
    id: "cut-check-test",
    fps,
    durationUs: sec(durSec),
    activeAudioId: "song",
    audioSegments: [createDefaultAudioSegment("a1", "song", sec(durSec), 0)],
    videoSegments: segs,
    materials: {
      videos: [{ id: "vid", name: "vid", kind: "video", durationUs: sec(60), width: 1920, height: 1080, accentHex: "#000000" }],
      audios: [
        {
          id: "song",
          name: "Song",
          kind: "uploaded",
          durationUs: sec(durSec),
          beatMap: {
            bpm: 120,
            beatsUs,
            downbeatsUs: beatsUs.filter((_, i) => i % 4 === 0),
            dropUs,
            energyCurve: [],
            waveformPeaks: [],
            gear: 1,
            music: {
              steady: true,
              hits,
              dropsUs: [dropUs],
              sections: [
                { startUs: 0, endUs: dropUs, energy: 0.3 },
                { startUs: dropUs, endUs: sec(durSec), energy: 1 },
              ],
              curves: { stepMs: 10, loud: curve, low: curve, mid: curve, high: curve },
            },
          },
        },
      ],
    },
  };
}

// 1. Smooth edit: cuts 2 frames BEFORE beats (good per guide!), cut moves on drop and strong cuts, plain cuts in quiet part
{
  const early2f = (s: number) => s - 2 / 30;
  // 8 cuts: quiet cuts at 2s, 3.5s, 5s, 6.5s (plain hard cuts); drop at 8s; loud cuts at 10s, 12s, 14s
  const base = makeSongEdit([2, 3.5, 5, 6.5, 8, 10, 12, 14].map(early2f));
  const { draft } = applyCutMoves(base, [
    { atSec: early2f(8), kind: "drop-slam", strength: 0.85 },
    { atSec: early2f(10), kind: "slide", direction: "left", strength: 0.7 },
    { atSec: early2f(12), kind: "zoom-through", direction: "in", strength: 0.7 },
  ]);
  const withHit = addHits(draft, [{ atUs: sec(early2f(14)), kind: "punch", strength: 0.8, seed: 2 }]);
  const report = analyzeCuts(withHit);

  check("smooth edit has low jitter (< 6/s)", report.jitter_per_sec < 6, report.jitter_per_sec);
  check("smooth edit with 2-frame early cuts and plain quiet cuts has 0 warnings", report.findings.length === 0, report.findings);
  check(
    "cut kinds are labelled accurately (plain, cut move, hit)",
    report.cuts[0].kind === "plain" &&
      report.cuts[4].kind === "cut move" &&
      report.cuts[5].kind === "cut move" &&
      report.cuts[7].kind === "hit",
    report.cuts.map((c) => [c.at, c.kind])
  );
  check(
    "slide and zoom-through cuts move in the same direction with clear speed on both sides",
    report.cuts[5].same_direction === true &&
      report.cuts[5].speed_before > 0.02 &&
      report.cuts[5].speed_after > 0.02 &&
      report.cuts[6].same_direction === true,
    [report.cuts[5], report.cuts[6]]
  );
  check(
    "early cuts report relation=early and ~2 frames",
    report.cuts.every((c) => c.beat?.relation === "early" && Math.abs(c.beat.frames - 2) <= 0.3),
    report.cuts.map((c) => c.beat)
  );
}

// 2. Jittery edit: rapid back-and-forth keyframes every 1-2 frames
{
  const jittery = makeSongEdit([4, 8, 12]);
  for (const seg of jittery.videoSegments) {
    const keys: TransformKeyframe[] = [];
    const frames = Math.floor((seg.targetRange.durationUs / US_PER_SEC) * 30);
    for (let f = 0; f < frames; f += 2) {
      const sign = (f / 2) % 2 === 0 ? 1 : -1;
      keys.push({
        id: `${seg.id}-k${f}`,
        offsetUs: Math.round((f / 30) * US_PER_SEC),
        scale: 1.05 + sign * 0.04,
        xOffset: sign * 0.03,
        yOffset: -sign * 0.025,
        rotationDeg: sign * 3,
        opacity: 1,
      });
    }
    seg.keyframes = keys;
    seg.keyframeInterpolation = "spline";
  }
  const report = analyzeCuts(jittery);
  check("jittery edit measures high jitter (> 20/s)", report.jitter_per_sec > 20, report.jitter_per_sec);
  check("jittery edit reports a jitter finding first", /jittery/.test(report.findings[0]?.message ?? ""), report.findings);
}

// 3. Late cuts edit: cuts landing 3 frames AFTER beats
{
  const late3f = (s: number) => s + 3 / 30;
  const lateEdit = makeSongEdit([2, 4, 6, 8, 10, 12, 14].map(late3f));
  // Add a transition on the 2s cut to confirm transitions are classified as "transition"
  lateEdit.videoSegments[1].transitionIn = { kind: "whip-pan", durationUs: 300_000 };
  const report = analyzeCuts(lateEdit);
  const lateFindings = report.findings.filter((f) => /after the/.test(f.message));
  check("late cuts are flagged in plain words", lateFindings.length >= 5, report.findings);
  check("transition cut is classified as transition", report.cuts[0].kind === "transition", report.cuts[0]);
  check(
    "late non-transition cuts report relation=late and ~3 frames",
    report.cuts.slice(1).every((c) => c.beat?.relation === "late" && Math.abs(c.beat.frames - 3) <= 0.3),
    report.cuts.slice(1).map((c) => c.beat)
  );
  // Dead drop check (8s cut is on drop with nothing moving)
  check(
    "dead drop cut is flagged when nothing moves on either side",
    report.findings.some((f) => /drop/.test(f.message) && /nothing moves/.test(f.message)),
    report.findings
  );
  // Default sheet selection picks at most 6 cuts, 8 labelled cells per cut (4 before, 4 after)
  const chosen = pickCutsToShow(report);
  const cells = cutSheetCells(lateEdit, chosen);
  check(
    "default pick chooses 6 weakest cuts with 48 labelled sheet cells (8 per row)",
    chosen.length === 6 && cells.length === 48 && cells[0].label.endsWith("-4f") && cells[4].label.endsWith("cut"),
    { chosen: chosen.length, cells: cells.slice(0, 8) }
  );
  // Explicit times list picks matching cuts and refuses >8
  const manual = pickCutsToShow(report, [late3f(8), late3f(12)]);
  check("explicit times selects exact cuts", manual.length === 2 && Math.abs(manual[0].at - late3f(8)) < 0.05, manual);
  let over8Err = "";
  try {
    pickCutsToShow(report, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  } catch (e) {
    over8Err = (e as Error).message;
  }
  check("more than 8 times is refused", /At most 8/.test(over8Err), over8Err);
}

// 4. Calibration on our three real remakes in exports/ (read-only): good remakes must NOT get many warnings
const root = path.resolve(__dirname, "../..");
const remakes = [
  "exports/madara-nemesis-MENO.json",
  "exports/demon-slayer-where-have-you-been-MENO.json",
  "exports/to-be-hero-x-MENO.json",
];
for (const rel of remakes) {
  const full = path.join(root, rel);
  if (!existsSync(full)) {
    check(`${rel} exists for calibration`, false, "missing file");
    continue;
  }
  const { project } = readProjectFile(readFileSync(full, "utf8"));
  const report = analyzeCuts(project.draft);
  console.log(
    `     remake ${path.basename(rel)}: cuts=${report.total_cuts}, jitter=${report.jitter_per_sec}/s, findings=${report.findings.length}`
  );
  check(
    `remake ${path.basename(rel)} has low jitter and very few warnings (<= 3)`,
    report.jitter_per_sec < 10 && report.findings.length <= 3,
    { jitter: report.jitter_per_sec, findings: report.findings }
  );
}

console.log(failures ? `${failures} failed` : "all cut check tests passed");
process.exit(failures ? 1 : 0);
