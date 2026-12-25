/**
 * Tests of the timeline as a person uses it: selecting, the playhead, zooming, keyframes, pictures along the clips.
 *   npx tsx scripts/qc/timeline-test.ts [--out dir] [--url http://localhost:3120] [--video file.mp4]
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/timeline");
mkdirSync(out, { recursive: true });

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} ${detail}`);
};

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  page.on("pageerror", (e) => check("no error on the page", false, e.message));
  await page.goto(opts.url ?? "http://localhost:3120");
  if (opts.video) await page.locator('input[type="file"][multiple]').first().setInputFiles(opts.video);
  else await page.getByRole("button", { name: /^Load Demo Project/ }).click();
  const clips = page.getByRole("button", { name: /^Video clip/ });
  await clips.first().waitFor({ timeout: 20_000 });

  const grip = page.locator("[data-playhead]");
  const share = () => grip.evaluate((el) => parseFloat(el.parentElement!.style.left));
  const middle = async (l: ReturnType<typeof page.locator>) => {
    const b = (await l.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const drag = async (from: { x: number; y: number }, dx: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx / 2, from.y, { steps: 4 });
    await page.mouse.move(from.x + dx, from.y, { steps: 4 });
  };

  await page.waitForFunction(() => {
    const cells = [...document.querySelectorAll<HTMLElement>("[data-film-strip] span")];
    return new Set(cells.map((c) => c.style.backgroundImage)).size >= 3;
  }, null, { timeout: 20_000 }).then(() => check("clips show different moments of the footage", true), () => check("clips show different moments of the footage", false));

  const before = await share();
  const last = clips.last();
  await last.click();
  check("selecting a clip leaves the playhead alone", (await share()) === before, `${before} -> ${await share()}`);
  check("the clip is selected", (await last.getAttribute("class"))!.includes("is-on"));

  await drag(await middle(grip), 300);
  const tag = await page.locator("[data-playhead] + span").evaluate((el) => [getComputedStyle(el).opacity, el.textContent]);
  await page.mouse.up();
  const dragged = await share();
  check("the playhead can be dragged", dragged > before + 5, `${before} -> ${dragged}`);
  check("its time shows while dragging", !!tag[1] && Number(tag[0]) > 0, tag);

  // Two keyframes on the clip under the playhead
  const under = await page.evaluate((x) => {
    const all = [...document.querySelectorAll('[aria-label^="Video clip"]')];
    return all.findIndex((c) => { const r = c.getBoundingClientRect(); return r.left < x && r.right > x; });
  }, (await middle(grip)).x);
  await clips.nth(under).click();
  await page.keyboard.press("k");
  let keys = page.locator("[data-keyframe-diamond]");
  if (!(await keys.count())) await page.getByRole("button", { name: /keyframe/i }).first().click();
  check("a keyframe is set", (await keys.count()) === 1, await keys.count());
  if (await keys.count()) {
    const at = () => keys.first().evaluate((el) => el.style.left);
    const from = await at();
    await drag(await middle(keys.first()), -40);
    await page.mouse.up();
    const to = await at();
    check("a keyframe can be dragged", from !== to, `${from} -> ${to}`);
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(150);
    check("and undone in one step", (await at()) === from, await at());
  }

  // Zoom around the mouse
  const target = await middle(clips.last());
  const spot = () => clips.last().evaluate((el, x) => { const r = el.getBoundingClientRect(); return (x - r.left) / r.width; }, target.x);
  const held = await spot();
  await page.mouse.move(target.x, target.y);
  await page.keyboard.down("Control");
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(40); }
  await page.keyboard.up("Control");
  await page.waitForTimeout(200);
  const after = await spot();
  check("zooming holds the place under the mouse", Math.abs(after - held) < 0.03, `${held.toFixed(3)} -> ${after.toFixed(3)}`);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, "zoomed.png") });

  // Playing: the view follows, but not once someone scrolled away
  const view = () => page.locator("[data-playhead]").evaluate((el) => {
    const v = el.closest(".overflow-x-auto")!;
    const x = el.getBoundingClientRect().left + 11 - v.getBoundingClientRect().left;
    return { left: v.scrollLeft, seen: x >= -1 && x <= v.clientWidth };
  });
  check("the playhead is out of view after zooming", !(await view()).seen);
  await page.locator("body").press("Space");
  await page.waitForTimeout(500);
  check("playing brings it into view", (await view()).seen);
  await page.locator("[data-playhead]").evaluate((el) => { const v = el.closest(".overflow-x-auto")!; v.scrollLeft = v.scrollWidth; });
  const away = (await view()).left;
  await page.waitForTimeout(700);
  check("scrolling away while it plays is respected", (await view()).left === away && !(await view()).seen);
  await page.locator("body").press("Space");

  const height = () => clips.first().evaluate((el) => el.getBoundingClientRect().height);
  const h1 = await height();
  await page.getByRole("button", { name: "Track height" }).click();
  await page.waitForTimeout(300);
  const h2 = await height();
  check("tracks can be made taller", h2 > h1 + 20, `${h1} -> ${h2}`);
  await page.screenshot({ path: path.join(out, "tall.png") });

  await browser.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}
void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
