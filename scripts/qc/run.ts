/**
 * Full gate: engine tests and detector self-test in parallel, then render, then sheet.
 *   npx tsx scripts/qc/run.ts --url <project url> --out <dir> [--prompt "..."]
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { parseArgs } from "./args";
import { renderPassed, runRender } from "./render";
import { runSheet } from "./sheet";

const here = path.dirname(path.resolve(process.argv[1]));

const stage = (script: string) =>
  new Promise<boolean>((resolve) => {
    const child = execFile(process.execPath, ["--import", "tsx", path.join(here, script)], { maxBuffer: 1 << 26, timeout: 300_000 }, (err, stdout, stderr) => {
      console.log(`--- ${script}\n${stdout}${stderr}`.trimEnd());
      resolve(!err);
    });
    // ffmpeg blocks on an inherited open stdin pipe
    child.stdin?.end();
  });

async function main() {
  const opts = parseArgs();
  const out = path.resolve(opts.out ?? "qc-out");
  const checks = Promise.all([stage("engine-tests.ts"), stage("detect-selftest.ts")]);
  const render = await runRender({ ...opts, out });
  console.log(`--- render\nconsole_errors=${render.consoleErrors.length} page_errors=${render.pageErrors.length} webgl_errors=${render.webgl.errors.length}${render.failure ? "\nFAIL " + render.failure : ""}`);
  let clean = false;
  if (render.video) {
    const { findings } = runSheet({ ...opts, video: render.video, out, report: path.join(out, "render-report.json") });
    clean = findings.length === 0;
    console.log(`--- sheet\n${findings.map((f) => `FAIL ${f.kind} ${f.startSec}s ${f.detail}`).join("\n") || "no faults detected"}`);
  }
  const passed = (await checks).every(Boolean) && renderPassed(render) && clean;
  console.log(passed ? "QC PASSED" : "QC FAILED");
  process.exitCode = passed ? 0 : 1;
}

void main();
