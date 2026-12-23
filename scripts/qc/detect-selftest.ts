/** Proves the detectors on synthetic clips with known faults. npx tsx scripts/qc/detect-selftest.ts */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detect, type DetectOptions, type Finding } from "./detect";

const dir = mkdtempSync(path.join(tmpdir(), "menocuts-qc-"));
const moving = "testsrc2=size=1280x720:rate=30:duration=2";

function make(name: string, filter: string, input = moving): string {
  const file = path.join(dir, `${name}.mp4`);
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", input, "-vf", filter, "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
  return file;
}

const kinds = (f: Finding[]) => [...new Set(f.map((x) => x.kind))].sort().join(",");
const blank = "drawbox=color=black:t=fill:enable='between(n,30,33)'";
const cases: Array<[name: string, file: () => string, expect: string, opts?: DetectOptions]> = [
  ["clean motion", () => make("clean", "null"), ""],
  ["left border", () => make("left", "crop=1240:720:0:0,pad=1280:720:40:0:black"), "black-border"],
  ["top edge only", () => make("top", "crop=1280:690:0:0,pad=1280:720:0:30:black"), "black-border"],
  ["letterbox is allowed", () => make("letterbox", "crop=1280:544,pad=1280:720:0:88:black"), ""],
  ["letterbox over dark ground is allowed", () => make("letterdark", "drawbox=x=0:y=520:w=1280:h=200:color=0x161616:t=fill,drawbox=x=0:y=0:w=1280:h=60:color=black:t=fill,drawbox=x=0:y=660:w=1280:h=60:color=black:t=fill"), ""],
  ["vignette is allowed", () => make("vignette", "vignette=angle=PI/2.4", "color=c=0x808080:s=1280x720:r=30:d=2,noise=alls=30:allf=t"), ""],
  ["emblem on black plate", () => make("plate", "drawbox=x=590:y=310:w=100:h=100:color=white:t=fill", "color=c=black:s=1280x720:r=30:d=2"), "", { expectStill: [[0, 2]] }],
  ["dark ground is not a border", () => make("ground", "drawbox=x=0:y=600:w=1280:h=120:color=black:t=fill,drawbox=x=100:y=640:w=300:h=6:color=red:t=fill"), ""],
  ["unexpected black frames", () => make("black", blank), "black-frame"],
  ["expected beat dip", () => make("dip", blank), "", { expectBlack: [[1.0, 1.133]] }],
  ["frozen run", () => make("frozen", "loop=loop=10:size=1:start=20,setpts=N/30/TB"), "frozen"],
  ["expected hold", () => make("hold", "loop=loop=10:size=1:start=20,setpts=N/30/TB"), "", { expectStill: [[0.6, 1.05]] }],
];

let failed = 0;
for (const [name, file, expect, opts] of cases) {
  const found = detect(file(), opts);
  const ok = kinds(found) === expect;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: expected [${expect}] got [${kinds(found)}]${ok ? "" : " " + JSON.stringify(found.slice(0, 3))}`);
}
rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} detector case(s) failed` : "all detector cases passed");
process.exitCode = failed ? 1 : 0;
