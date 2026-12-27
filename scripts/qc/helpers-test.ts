/**
 * Undo of a deleted project, copies, names on Home, the signal of a finished export, and safe zones.
 *   npx tsx scripts/qc/helpers-test.ts --out dir [--url http://localhost:3120]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/helpers");
const url = opts.url ?? "http://localhost:3120";
mkdirSync(out, { recursive: true });
let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: out });
const file = (name: string) => path.join(out, name);

type Draft = { id: string; name: string; videoSegments: unknown[] };
type Win = Window & { __menoCutsStore: { getState: () => { draft: Draft; splitAtPlayhead: () => void; setCurrentTimeUs: (us: number) => void } }; __notes: number; __away: boolean };
const draftOf = (page: Page) => page.evaluate(() => {
  const { id, name, videoSegments } = (window as unknown as Win).__menoCutsStore.getState().draft;
  return { id, name, clips: videoSegments.length };
});
/** Changes the browser's database, or counts what is on a shelf */
const stored = (page: Page, shelf: string, ageDays = 0) => page.evaluate(([shelf, age]) => new Promise<Array<{ name?: string; deletedAt?: number }>>((ok, fail) => {
  const open = indexedDB.open("menocuts-projects");
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction(shelf as string, "readwrite");
    const all = tx.objectStore(shelf as string).getAll();
    all.onsuccess = () => {
      if (age) for (const r of all.result) if (r.deletedAt) tx.objectStore(shelf as string).put({ ...r, deletedAt: r.deletedAt - (age as number) * 86_400_000 });
    };
    tx.oncomplete = () => {
      open.result.close();
      ok(all.result.map((r) => ({ name: r.name, deletedAt: r.deletedAt })));
    };
  };
}), [shelf, ageDays] as const);

async function main() {
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2", "-pix_fmt", "yuv420p", "wide.mp4");
  ffmpeg("-f", "lavfi", "-i", "smptebars=s=360x640:r=30:d=1", "-pix_fmt", "yuv420p", "tall.mp4");
  for (const [name, seed] of [["big1.mp4", 1], ["big2.mp4", 2]] as const)
    ffmpeg("-f", "lavfi", "-i", `color=c=gray:s=640x360:r=30:d=1,noise=alls=100:allf=t:all_seed=${seed}`, "-c:v", "libx264", "-qp", "9", "-pix_fmt", "yuv420p", name);

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  context.setDefaultTimeout(30_000);
  // Counts the notes of the chime, and can act as if the person were in another window
  await context.addInitScript(() => {
    const w = window as unknown as Win;
    w.__notes = 0;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...a) {
      w.__notes++;
      return start.apply(this, a);
    };
    const focus = document.hasFocus.bind(document);
    document.hasFocus = () => !w.__away && focus();
  });
  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const home = page.locator('div[aria-label="Home"]');
  const toast = page.locator('div[role="status"] p').filter({ hasText: /\S/ });
  const settled = async () => {
    await page.waitForFunction(() => "__menoCutsStore" in window);
    await page.locator('div[aria-hidden="true"].fixed.inset-0.bg-void').waitFor({ state: "detached" });
    await page.waitForTimeout(200);
    await page.getByText(/^Opening /).waitFor({ state: "hidden" });
  };
  const goHome = async () => {
    await page.getByRole("button", { name: "Back to Home" }).click();
    await home.waitFor();
  };
  const bring = async (name: string) => {
    const before = (await draftOf(page)).id;
    await home.locator("input[type=file][multiple]").first().setInputFiles(file(name));
    await home.waitFor({ state: "hidden" });
    await page.waitForFunction((id) => {
      const { draft } = (window as unknown as Win).__menoCutsStore.getState();
      return draft.videoSegments.length === 1 && (draft.id !== id || !id);
    }, "");
    return before;
  };
  const more = async (name: string, action: string) => {
    await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
    await page.getByRole("button", { name: action, exact: true }).click();
  };
  const openCard = async (name: string) => {
    await home.getByRole("button", { name: new RegExp(`^${name}\\b(?! copy)`) }).first().click();
    await home.waitFor({ state: "hidden" });
    await settled();
  };
  const menu = async () => {
    await page.locator('header button[aria-haspopup="dialog"]').first().click();
    return page.getByRole("dialog", { name: "Projects" });
  };

  await page.goto(url, { waitUntil: "domcontentloaded" });
  await home.waitFor();
  await settled();

  // ---- names ----
  await bring("wide.mp4");
  await goHome();
  await more("Untitled Project", "Rename");
  await page.getByLabel("New name").fill("First cut");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "More for First cut" }).waitFor();
  check("the open project gets a new name on Home", (await draftOf(page)).name === "First cut" && (await stored(page, "projects"))[0].name === "First cut");

  // ---- a copy ----
  const files = (await stored(page, "files")).length;
  await more("First cut", "Duplicate");
  await toast.filter({ hasText: '"First cut copy" is made.' }).waitFor();
  await more("First cut copy", "Rename");
  await page.getByLabel("New name").fill("Second try");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.screenshot({ path: file("home.png") });
  await openCard("Second try");
  const second = await draftOf(page);
  await page.evaluate(() => {
    const s = (window as unknown as Win).__menoCutsStore.getState();
    s.setCurrentTimeUs(1e6);
    s.splitAtPlayhead();
  });
  const cut = (await draftOf(page)).clips;
  await goHome();
  await openCard("First cut");
  const first = await draftOf(page);
  const missing = await page.getByText(/media files? (is|are) missing/).isVisible();
  check("a copy has its own edit and name, and shares the files", second.name === "Second try" && cut === 2 && first.clips === 1 && first.id !== second.id && !missing && (await stored(page, "files")).length === files, { second, cut, first, missing });

  await (await menu()).getByRole("button", { name: "Duplicate" }).click();
  await toast.filter({ hasText: "This is the copy now" }).waitFor();
  await settled();
  const inCopy = await draftOf(page);
  check("Duplicate in the editor goes on in the copy", inCopy.name === "First cut copy" && inCopy.id !== first.id && inCopy.clips === 1, inCopy);

  // ---- delete and undo ----
  await goHome();
  await more("Second try", "Delete");
  await page.getByRole("button", { name: "More for Second try" }).waitFor({ state: "detached" });
  await page.screenshot({ path: file("deleted.png") });
  await toast.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "More for Second try" }).waitFor();
  await openCard("Second try");
  check("Undo brings a deleted project back with its cuts", (await draftOf(page)).clips === 2, await draftOf(page));

  // The open one, right after a change
  await page.evaluate(() => {
    const s = (window as unknown as Win).__menoCutsStore.getState();
    s.setCurrentTimeUs(1.5e6);
    s.splitAtPlayhead();
  });
  const list = await menu();
  const erase = list.getByRole("button", { name: "Delete project Second try" });
  await erase.click();
  await erase.click();
  await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 0);
  await toast.getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 3, undefined, { timeout: 15_000 }).catch(() => {});
  await settled();
  check("Undo in the editor opens it again, with the change made a moment before", (await draftOf(page)).clips === 3, await draftOf(page));

  await goHome();
  await more("Second try", "Delete");
  await page.getByText("Recently deleted (1)").click();
  await page.getByRole("button", { name: "Restore Second try" }).click();
  await page.getByRole("button", { name: "More for Second try" }).waitFor();
  await more("Second try", "Delete");
  await page.getByText("Recently deleted (1)").waitFor();
  const inBin = (await stored(page, "projects")).length;
  await page.reload({ waitUntil: "domcontentloaded" });
  await home.waitFor();
  await settled();
  const hidden = !(await page.getByRole("button", { name: "More for Second try" }).isVisible());
  await page.getByText("Recently deleted (1)").click();
  await page.getByRole("button", { name: "Delete Second try for good" }).click();
  await page.getByText(/^Recently deleted/).waitFor({ state: "detached" });
  check("Recently deleted restores, survives a reload, and deletes for good", hidden && inBin === 3 && (await stored(page, "projects")).length === 2, { hidden, inBin });

  // ---- the days are over ----
  await bring("tall.mp4");
  await goHome();
  await more("Untitled Project", "Delete");
  await toast.getByRole("button", { name: "Undo" }).waitFor();
  const withTall = (await stored(page, "files")).length;
  await stored(page, "projects", 6);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("Recently deleted (1)").waitFor();
  await stored(page, "projects", 2);
  await page.reload({ waitUntil: "domcontentloaded" });
  await home.waitFor();
  await page.waitForTimeout(1500);
  check("after 7 days a deleted project and its files are gone, not before", (await stored(page, "projects")).length === 2 && withTall === 2 && (await stored(page, "files")).length === 1, { withTall, now: await stored(page, "projects") });

  // ---- safe zones ----
  await settled();
  await bring("tall.mp4");
  const pick = page.getByLabel("Safe zone");
  const zone = page.getByTestId("safe-zone");
  const before = await zone.isVisible();
  await pick.selectOption("tiktok");
  await zone.waitFor();
  await page.screenshot({ path: file("zone-tiktok.png") });
  await pick.selectOption("shorts");
  const shows = await zone.innerText();
  await page.getByLabel("Picture format").selectOption("16:9");
  const wideHas = (await zone.isVisible()) || (await pick.isVisible());
  await page.getByLabel("Picture format").selectOption("9:16");
  check("safe zones show for upright videos only, when asked", !before && /Shorts/.test(shows) && !wideHas && (await zone.isVisible()), { before, shows, wideHas });

  // ---- the export says when it is ready ----
  const title = await page.title();
  const run = async (away: boolean) => {
    await page.getByRole("button", { name: "Export", exact: true }).first().click();
    await page.getByRole("button", { name: "720p", exact: true }).click();
    await page.evaluate((away) => Object.assign(window, { __away: away, __notes: 0 }), away);
    await page.getByRole("button", { name: "Start Export" }).click();
    const during = await page.waitForFunction(() => / % - Exporting$/.test(document.title)).then(() => true, () => false);
    const link = page.getByRole("link", { name: /Download Video/ });
    await link.waitFor({ timeout: 120_000 });
    const [video] = await Promise.all([page.waitForEvent("download"), link.click()]);
    await video.saveAs(file("export.mp4"));
    const end = { during, title: await page.title(), notes: await page.evaluate(() => (window as unknown as Win).__notes) };
    return end;
  };
  const gone = await run(true);
  await page.evaluate(() => {
    (window as unknown as Win).__away = false;
    window.dispatchEvent(new Event("focus"));
  });
  const after = await page.title();
  check("an export tells its progress in the tab, then plays two notes and says it is ready", gone.during && gone.title === "✓ Video ready" && gone.notes === 2 && after === title, { gone, after, title });
  await page.getByLabel(/^Play a sound/).uncheck();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  const quiet = await run(true);
  check("the sound can be turned off", quiet.title === "✓ Video ready" && quiet.notes === 0, quiet);
  const corner = execFileSync("ffmpeg", ["-v", "error", "-i", file("export.mp4"), "-vf", "crop=20:20:2:640,scale=1:1", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  const plain = execFileSync("ffmpeg", ["-v", "error", "-i", file("tall.mp4"), "-vf", "crop=10:10:1:320,scale=1:1", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  check("the safe zone is not in the exported video", [...corner].every((v, i) => Math.abs(v - plain[i]) < 25), [[...corner], [...plain]]);
  await page.close();

  // ---- a full disk: what was deleted makes room ----
  const small = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  small.setDefaultTimeout(30_000);
  const tab = await small.newPage();
  tab.on("pageerror", (e) => errors.push(e.message));
  const cdp = await small.newCDPSession(tab);
  await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(url).origin, quotaSize: Number(opts.quota ?? 20_000_000) });
  const tabHome = tab.locator('div[aria-label="Home"]');
  const add = async (name: string) => {
    await tabHome.locator("input[type=file][multiple]").first().setInputFiles(file(name));
    await tabHome.waitFor({ state: "hidden" });
    return tab.getByText(/^(Saved|Not saved)$/).first().waitFor().then(() => tab.locator('header button[aria-haspopup="dialog"]').first().innerText());
  };
  await tab.goto(url, { waitUntil: "domcontentloaded" });
  await tabHome.waitFor();
  await tab.waitForTimeout(800);
  const one = await add("big1.mp4");
  await tab.getByRole("button", { name: "Back to Home" }).click();
  await tab.getByRole("button", { name: "More for Untitled Project" }).click();
  await tab.getByRole("button", { name: "Delete", exact: true }).click();
  await tab.getByText("Recently deleted (1)").waitFor();
  const two = await add("big2.mp4");
  const kept = [(await stored(tab, "projects")).length, (await stored(tab, "files")).length];
  check("on a full disk a deleted project makes room for the new one", /\bSaved/.test(one) && /\bSaved/.test(two) && kept.join() === "1,1", { one, two, kept });

  // ---- a phone ----
  await tab.setViewportSize({ width: 390, height: 844 });
  await tab.waitForTimeout(400);
  await tab.screenshot({ path: file("phone-editor.png") });
  await tab.getByRole("button", { name: "Back to Home" }).click();
  await tab.getByRole("button", { name: "More for Untitled Project" }).click();
  await tab.screenshot({ path: file("phone-home.png") });
  const wide = await tab.evaluate(() => document.documentElement.scrollWidth);
  check("nothing sticks out on a phone", wide <= 390, wide);

  check("no errors on any page", errors.length === 0, errors);
  await browser.close();
  console.log(failures ? `${failures} helper check(s) failed` : "all helper checks passed");
  process.exitCode = failures ? 1 : 0;
}
main().catch((err) => {
  console.log(`FAIL stopped: ${err instanceof Error ? err.stack : err}`);
  process.exit(1);
});
