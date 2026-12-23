/**
 * Render a project through the app's own Export dialog and fail on any console, page or WebGL error.
 *   npx tsx scripts/qc/render.ts --url "http://localhost:3121/?pack=obsidian" --out dir [--prompt "..." [--matte true] [--bake true]]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { parseArgs } from "./args";

export interface RenderReport {
  url: string;
  video: string | null;
  clips: Array<{ startSec: number; durationSec: number; transition: string; transitionSec: number; mask: string; fadeInSec: number; fadeOutSec: number }>;
  stickers: Array<{ kind: string; startSec: number }>;
  dips: Array<{ startSec: number; durationSec: number }>;
  webgl: { contexts: number; draws: number; errors: string[] };
  consoleErrors: string[];
  pageErrors: string[];
  failure: string | null;
}

/** Runs before the page's scripts: wraps every WebGL context to record errors */
const WEBGL_PROBE = `(() => {
  window.__name = (f) => f; // tsx wraps functions passed to evaluate() in this helper
  const probe = window.__qcGl = { contexts: 0, draws: 0, errors: [] };
  const note = (m) => { if (probe.errors.length < 50) probe.errors.push(m); };
  const seen = new WeakSet();
  const wrap = (gl) => {
    seen.add(gl);
    probe.contexts++;
    const getError = gl.getError.bind(gl);
    gl.getError = () => { const e = getError(); if (e && e !== gl.CONTEXT_LOST_WEBGL) note("getError 0x" + e.toString(16)); return e; };
    for (const name of ["drawArrays", "drawElements"]) {
      const draw = gl[name].bind(gl);
      gl[name] = (...a) => { draw(...a); probe.draws++; const e = getError(); if (e) note(name + " 0x" + e.toString(16)); };
    }
    const compile = gl.compileShader.bind(gl);
    gl.compileShader = (s) => { compile(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) note("shader: " + gl.getShaderInfoLog(s)); };
    const link = gl.linkProgram.bind(gl);
    gl.linkProgram = (p) => { link(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) note("link: " + gl.getProgramInfoLog(p)); };
    gl.canvas.addEventListener?.("webglcontextlost", () => note("context lost"));
  };
  for (const C of [HTMLCanvasElement, window.OffscreenCanvas]) {
    if (!C) continue;
    const original = C.prototype.getContext;
    C.prototype.getContext = function (type, attrs) {
      const ctx = original.call(this, type, attrs);
      if (ctx && /webgl/.test(type) && !seen.has(ctx)) wrap(ctx);
      return ctx;
    };
  }
})()`;

async function readTimeline(page: Page) {
  return page.evaluate(() => {
    const sec = (el: Element, name: string) => Number(el.getAttribute(name)) / 1e6;
    const all = (selector: string) => [...document.querySelectorAll(selector)];
    return {
      clips: all("[data-transition]").map((el) => ({
        startSec: sec(el, "data-start-us"),
        durationSec: sec(el, "data-duration-us"),
        transition: el.getAttribute("data-transition")!,
        transitionSec: sec(el, "data-transition-us"),
        mask: el.getAttribute("data-mask")!,
        fadeInSec: sec(el, "data-fade-in-us"),
        fadeOutSec: sec(el, "data-fade-out-us"),
      })).sort((a, b) => a.startSec - b.startSec),
      stickers: all("[data-sticker]").map((el) => ({ kind: el.getAttribute("data-sticker")!, startSec: sec(el, "data-start-us") })),
      dips: all("[data-beat-dip]").map((el) => ({ startSec: sec(el, "data-start-us"), durationSec: sec(el, "data-duration-us") })),
    };
  });
}

export async function runRender(opts: Record<string, string>): Promise<RenderReport> {
  const url = opts.url ?? "http://localhost:3121/?pack=obsidian";
  const out = path.resolve(opts.out ?? "qc-out");
  const res = opts.res ?? "720p";
  const fps = opts.fps ?? "30";
  const timeout = Number(opts.timeout ?? 600) * 1000;
  mkdirSync(out, { recursive: true });

  const report: RenderReport = {
    url, video: null, clips: [], stickers: [], dips: [],
    webgl: { contexts: 0, draws: 0, errors: [] }, consoleErrors: [], pageErrors: [], failure: null,
  };
  const browser = await chromium.launch({ channel: "chrome", headless: opts.headed !== "true" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await page.addInitScript(WEBGL_PROBE);
    page.on("console", (m) => m.type() === "error" && report.consoleErrors.push(m.text()));
    page.on("pageerror", (e) => report.pageErrors.push(e.message));

    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^Video clip/ }).first().waitFor({ timeout: 120_000 });
    await page.waitForLoadState("networkidle").catch(() => {});

    // The probe must be able to see a fault, or a clean result means nothing
    const probeWorks = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const probe = (window as unknown as { __qcGl: { errors: string[]; contexts: number } }).__qcGl;
      if (!gl) return false;
      const before = probe.errors.length;
      gl.drawArrays(0x9999, 0, 1);
      const seen = probe.errors.length > before;
      probe.errors.length = before;
      probe.contexts--;
      return seen;
    });
    if (!probeWorks) throw new Error("WebGL error probe did not register a deliberate error.");

    if (opts.prompt) {
      await page.getByRole("button", { name: /AI Pilot/ }).last().click();
      await page.locator("#ai-pilot-input").fill(opts.prompt);
      await page.locator("#ai-pilot-input").press("Enter");
      const apply = page.getByRole("dialog", { name: /AI Pilot/ }).getByRole("button", { name: /^(Apply|Commit)$/ });
      await apply.click({ timeout: 180_000 });
      if (opts.matte === "true") {
        const drawer = page.getByRole("dialog", { name: /AI Pilot/ });
        const started = Date.now();
        await drawer.getByRole("button", { name: /^Run AI matting/ }).click({ timeout: 15_000 });
        const done = drawer.getByText(/^Matte ready for|failed/i).first();
        await done.waitFor({ timeout: Number(opts.matteTimeout ?? 600) * 1000 });
        const said = (await done.textContent()) ?? "";
        console.log(`matting: ${said} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
        if (!/^Matte ready for [1-9]/.test(said)) throw new Error(`Matting did not finish: ${said}`);
      }
      await page.getByRole("button", { name: "Close AI Pilot" }).click();
      if (opts.bake === "true") {
        const started = Date.now();
        await page.locator('[data-mask="ai-matte"]').first().click();
        await page.getByRole("tab", { name: "Speed", exact: true }).click();
        await page.getByRole("button", { name: /^Bake 120 fps/ }).click();
        const done = page.getByText(/^Baked to 120 fps|bake failed|bake only runs|changed during the bake|could not/i).first();
        await done.waitFor({ timeout: 1_200_000 });
        const said = (await done.textContent()) ?? "";
        console.log(`bake: ${said} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
        if (!said.startsWith("Baked")) throw new Error(`Bake did not finish: ${said}`);
      }
    }
    Object.assign(report, await readTimeline(page));
    await page.screenshot({ path: path.join(out, "editor.png") });

    await page.getByRole("button", { name: "Export", exact: true }).first().click();
    await page.getByRole("button", { name: /Master HD MP4/ }).click();
    await page.getByRole("button", { name: res, exact: true }).click();
    await page.getByRole("button", { name: fps, exact: true }).click();
    await page.getByRole("button", { name: "Start Export" }).click();

    const link = page.getByRole("link", { name: /Download Video/ });
    const failed = page.getByRole("alert").filter({ hasText: /\S/ });
    await link.or(failed).first().waitFor({ timeout });
    if (!(await link.count())) throw new Error(`Export failed: ${await failed.first().textContent()}`);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    report.video = path.join(out, "render.mp4");
    await download.saveAs(report.video);
    report.webgl = await page.evaluate(() => (window as unknown as { __qcGl: RenderReport["webgl"] }).__qcGl);
    if (!report.webgl.draws) throw new Error("No WebGL draws were observed, so errors could not have been caught.");
  } catch (err) {
    report.failure = err instanceof Error ? err.message : String(err);
  } finally {
    await browser.close();
  }
  writeFileSync(path.join(out, "render-report.json"), JSON.stringify(report, null, 2));
  return report;
}

export const renderPassed = (r: RenderReport) =>
  !r.failure && !r.consoleErrors.length && !r.pageErrors.length && !r.webgl.errors.length;

if (process.argv[1]?.endsWith("render.ts")) {
  void runRender(parseArgs()).then((r) => {
    console.log(`video: ${r.video ?? "none"}`);
    console.log(`console_errors=${r.consoleErrors.length} page_errors=${r.pageErrors.length} webgl_errors=${r.webgl.errors.length} (contexts=${r.webgl.contexts}, draws=${r.webgl.draws})`);
    for (const e of [...r.consoleErrors, ...r.pageErrors, ...r.webgl.errors].slice(0, 10)) console.log("  " + e.slice(0, 300));
    if (r.failure) console.log("FAIL " + r.failure);
    process.exitCode = renderPassed(r) ? 0 : 1;
  });
}
