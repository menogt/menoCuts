/**
 * Home screen, entry/reload routing, shortcuts, auto-format (incl. phone rotation), and resilience.
 *   npx tsx scripts/qc/home-test.ts --out dir [--url http://localhost:3120]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import type { DraftDocument } from "../../src/engine/types";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/home");
const url = opts.url ?? "http://localhost:3120";
mkdirSync(out, { recursive: true });

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(detail)?.slice(0, 500)}`}`);
}

const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { cwd: out });
const inOut = (f: string) => path.join(out, f);

function makeMedia() {
  // Wide 16:9 video
  ffmpeg("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=1.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "wide.mp4");
  // Second visually distinct video
  ffmpeg("-f", "lavfi", "-i", "smptebars=s=640x360:r=30:d=1.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "bars.mp4");
  // Tall portrait photo (9:16)
  ffmpeg("-f", "lavfi", "-i", "gradients=s=360x640:d=1", "-frames:v", "1", "tall.png");
  // Square photo (1:1)
  ffmpeg("-f", "lavfi", "-i", "gradients=s=480x480:d=1", "-frames:v", "1", "square.png");
  // Phone video: coded landscape 640x360 with 90-degree display rotation metadata -> displayed portrait 360x640
  ffmpeg("-display_rotation:v:0", "90", "-f", "lavfi", "-i", "color=c=0x2a6f97:s=640x360:r=30:d=1.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "phone-rotated.mp4");
}

interface Store {
  getState: () => {
    draft: DraftDocument;
    isPlaying: boolean;
    setProjectName: (name: string) => void;
    setSelection: (sel: { type: "video"; id: string } | null) => void;
    commitDraftMutation: (change: (d: DraftDocument) => DraftDocument) => void;
  };
}
type Win = Window & { __menoCutsStore: Store; __menoCutsStepFrame: (us: number) => Promise<unknown>; __menoCutsReleaseStep: () => void };

const homeVisible = (page: Page) => page.locator('div[aria-label="Home"]').isVisible();
const waitSettled = async (page: Page) => {
  await page.waitForFunction(() => "__menoCutsStore" in window && "__menoCutsStepFrame" in window);
  await page.waitForTimeout(200);
  await page.getByText(/^Opening /).waitFor({ state: "hidden" });
};

const saved = (page: Page) =>
  page.getByRole("button", { name: /Saved/ }).or(page.getByText("Saved", { exact: true })).first().waitFor({ timeout: 20_000 });

const countProjects = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((ok, fail) => {
        const req = indexedDB.open("menocuts-projects");
        req.onerror = () => fail(req.error);
        req.onsuccess = () => {
          if (!req.result.objectStoreNames.contains("projects")) {
            req.result.close();
            return ok(0);
          }
          const c = req.result.transaction("projects").objectStore("projects").count();
          c.onsuccess = () => {
            req.result.close();
            ok(c.result);
          };
        };
      })
  );

const draftOf = (page: Page) => page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().draft);

const frames = (page: Page, seconds: number[]) =>
  page.evaluate(async (times) => {
    const w = window as unknown as Win;
    const preview = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Live video preview canvas"]')!;
    const all: number[][] = [];
    for (const t of times) {
      await w.__menoCutsStepFrame(Math.round(t * 1e6));
      const c = Object.assign(document.createElement("canvas"), { width: 64, height: 36 });
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(preview, 0, 0, 64, 36);
      all.push([...g.getImageData(0, 0, 64, 36).data]);
    }
    w.__menoCutsReleaseStep();
    return all;
  }, seconds);

const difference = (a: number[][], b: number[][]) => {
  let sum = 0;
  a.forEach((f, i) => f.forEach((v, k) => (sum += Math.abs(v - b[i][k]))));
  return Math.round((sum / (a.length * a[0].length * 255)) * 10_000) / 100;
};

const importOnHome = (page: Page, files: string[]) =>
  page.locator('div[aria-label="Home"] input[type=file][multiple]').first().setInputFiles(files.map(inOut));

async function main() {
  makeMedia();
  const profiles: string[] = [];
  const errors: string[] = [];

  const openBrowser = async (): Promise<BrowserContext> => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "menocuts-home-qc-"));
    profiles.push(dir);
    const ctx = await chromium.launchPersistentContext(dir, {
      channel: "chrome",
      headless: true,
      viewport: { width: 1440, height: 860 },
      acceptDownloads: true,
    });
    ctx.setDefaultTimeout(45_000);
    return ctx;
  };

  let context = await openBrowser();
  try {
    // ---- 1. First visit, no saved projects + no empty project saved ----
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`p1: ${e.message}`));
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await waitSettled(page);

    const hasContinueEmpty = await page.getByRole("region", { name: "Continue editing" }).isVisible();
    const hasGridEmpty = await page.getByRole("region", { name: "Your projects" }).isVisible();
    const connectCount = await page.getByRole("button", { name: "Connect AI" }).count();
    check("first visit with no projects shows Home without Continue or Your projects", (await homeVisible(page)) && !hasContinueEmpty && !hasGridEmpty && connectCount === 1, {
      home: await homeVisible(page),
      hasContinueEmpty,
      hasGridEmpty,
      connectCount,
    });

    // Picking formats and leaving Home without adding media saves nothing
    await page.getByRole("button", { name: "9:16", exact: true }).click();
    await page.getByRole("button", { name: "1:1", exact: true }).click();
    await page.getByRole("button", { name: "Auto", exact: true }).click();
    await page.waitForTimeout(900);
    check("picking formats on Home saves no empty project", (await countProjects(page)) === 0, await countProjects(page));

    // ---- 2. Auto format: wide, tall, square, rotated phone video, explicit choice, non-empty unchanged ----
    // 2a. Wide video -> 16:9
    await importOnHome(page, ["wide.mp4"]);
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 1);
    const wideRatio = (await draftOf(page)).aspectRatio;
    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().setProjectName("Wide Project"));
    await saved(page);
    const wideFrames = await frames(page, [0.4]);

    // 2b. Go to Home via logo -> drop tall photo -> 9:16 AND leaves Wide Project untouched behind Home!
    const wideId = (await draftOf(page)).id;
    await page.getByRole("button", { name: "Back to Home" }).click();
    await page.locator('div[aria-label="Home"]').waitFor();
    await importOnHome(page, ["tall.png"]);
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await page.waitForFunction((oldId) => {
      const d = (window as unknown as Win).__menoCutsStore.getState().draft;
      return d.id !== oldId && d.videoSegments.length === 1;
    }, wideId);
    const tallDraft = await draftOf(page);
    // Adding a wide clip to a non-empty 9:16 project must NOT change its aspect ratio
    await page.locator('input[type=file][multiple][accept="video/*,image/*,audio/*"]').first().setInputFiles(inOut("wide.mp4"));
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 2);
    const stillTallRatio = (await draftOf(page)).aspectRatio;
    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().setProjectName("Tall Project"));
    await saved(page);

    // 2c. Square photo -> 1:1
    await page.getByRole("button", { name: "Back to Home" }).click();
    await page.locator('div[aria-label="Home"]').waitFor();
    await importOnHome(page, ["square.png"]);
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.materials.videos.some((m) => m.name === "square"));
    const squareRatio = (await draftOf(page)).aspectRatio;

    // 2d. Rotated phone video (640x360 with 90deg rotation) -> 9:16
    await page.getByRole("button", { name: "Back to Home" }).click();
    await page.locator('div[aria-label="Home"]').waitFor();
    await importOnHome(page, ["phone-rotated.mp4"]);
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.materials.videos.some((m) => m.name === "phone-rotated"));
    const rotatedRatio = (await draftOf(page)).aspectRatio;

    // 2e. Explicit format choice (1:1) on Home wins over wide video
    await page.getByRole("button", { name: "Back to Home" }).click();
    await page.locator('div[aria-label="Home"]').waitFor();
    await page.getByRole("button", { name: "1:1", exact: true }).click();
    await importOnHome(page, ["wide.mp4"]);
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.materials.videos.some((m) => m.name === "wide"));
    const pinnedRatio = (await draftOf(page)).aspectRatio;

    check("auto format handles wide, tall, square, rotated phone video, non-empty guard, and explicit choice",
      wideRatio === "16:9" && tallDraft.aspectRatio === "9:16" && stillTallRatio === "9:16" && squareRatio === "1:1" && rotatedRatio === "9:16" && pinnedRatio === "1:1",
      { wideRatio, tallRatio: tallDraft.aspectRatio, stillTallRatio, squareRatio, rotatedRatio, pinnedRatio }
    );

    // ---- 3. Dropping clips on Home left Wide Project unchanged ----
    await page.getByRole("button", { name: "Back to Home" }).click();
    await page.locator('div[aria-label="Home"]').waitFor();
    await page.getByRole("button", { name: /Wide Project/ }).first().click();
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await waitSettled(page);
    const wideReopened = await draftOf(page);
    const wideDiff = difference(wideFrames, await frames(page, [0.4]));
    check("dropping clips on Home while Wide Project was open left Wide Project unchanged",
      wideReopened.id === wideId && wideReopened.videoSegments.length === 1 && wideDiff < 0.5,
      { idMatch: wideReopened.id === wideId, clips: wideReopened.videoSegments.length, wideDiff }
    );

    // ---- 4. Logo to Home and back keeps a change made 1 second before + shortcuts blocked on Home ----
    await page.evaluate(() => {
      const s = (window as unknown as Win).__menoCutsStore.getState();
      s.setProjectName("Wide Just Edited");
      s.setSelection({ type: "video", id: s.draft.videoSegments[0].id });
    });
    const revBeforeHome = (await draftOf(page)).revision;
    await page.getByRole("button", { name: "Back to Home" }).click();
    await page.locator('div[aria-label="Home"]').waitFor();
    const showsEditedName = await page.getByRole("region", { name: "Continue editing" }).getByText("Wide Just Edited").isVisible();
    // Try editing shortcuts while Home is open — none may affect the project behind Home
    await page.keyboard.press("Space");
    await page.keyboard.press("Delete");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("s");
    await page.keyboard.press("m");
    await page.keyboard.press("Control+d");
    await page.waitForTimeout(200);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    const afterReturn = await page.evaluate(() => {
      const s = (window as unknown as Win).__menoCutsStore.getState();
      return { name: s.draft.name, clips: s.draft.videoSegments.length, markers: s.draft.markers.length, rev: s.draft.revision, playing: s.isPlaying };
    });
    check("logo goes to Home and back without losing a recent edit, and shortcuts do nothing on Home",
      showsEditedName && afterReturn.name === "Wide Just Edited" && afterReturn.clips === 1 && afterReturn.markers === 0 && afterReturn.rev === revBeforeHome && !afterReturn.playing,
      { showsEditedName, afterReturn, revBeforeHome }
    );

    // ---- 5. Page reload (F5) in same tab goes straight back to that project without showing Home ----
    await page.addInitScript(() => {
      (window as unknown as { __sawHome?: boolean }).__sawHome = false;
      new MutationObserver(() => {
        if (document.querySelector('div[aria-label="Home"]')) (window as unknown as { __sawHome?: boolean }).__sawHome = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitSettled(page);
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.name === "Wide Just Edited");
    const sawHomeOnReload = await page.evaluate(() => (window as unknown as { __sawHome?: boolean }).__sawHome === true);
    check("page reload (F5) reopens the open project directly without flickering Home",
      !(await homeVisible(page)) && !sawHomeOnReload && (await draftOf(page)).name === "Wide Just Edited",
      { home: await homeVisible(page), sawHomeOnReload, name: (await draftOf(page)).name }
    );

    // ---- 6. New visit in second tab with saved projects: Home shown, Continue shows locked state calmly ----
    const tab2 = await context.newPage();
    tab2.on("pageerror", (e) => errors.push(`tab2: ${e.message}`));
    await tab2.goto(url, { waitUntil: "domcontentloaded" });
    await tab2.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await waitSettled(tab2);
    const tab2Clips = (await draftOf(tab2)).videoSegments.length;
    const lockedLabel = await tab2.getByRole("region", { name: "Continue editing" }).getByText("Open in another tab").first().isVisible();
    check("new visit with saved projects opens Home (does not auto-load) and calmly marks project open in another tab",
      (await homeVisible(tab2)) && tab2Clips === 0 && lockedLabel,
      { home: await homeVisible(tab2), tab2Clips, lockedLabel }
    );

    // Close tab1 so Wide Just Edited is unlocked; refresh tab2 -> Continue opens the project opened last with same frames
    await page.close();
    await tab2.waitForTimeout(300);
    await tab2.reload({ waitUntil: "domcontentloaded" });
    await tab2.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await waitSettled(tab2);
    const continueText = await tab2.getByRole("region", { name: "Continue editing" }).innerText();
    await tab2.getByRole("button", { name: "Continue", exact: true }).click();
    await tab2.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await waitSettled(tab2);
    const reopenedDiff = difference(wideFrames, await frames(tab2, [0.4]));
    check("Continue opens the project opened last and shows the same frames",
      continueText.includes("Wide Just Edited") && (await draftOf(tab2)).name === "Wide Just Edited" && reopenedDiff < 0.5,
      { continueText: continueText.slice(0, 120), name: (await draftOf(tab2)).name, reopenedDiff }
    );

    // ---- 7. Crash protection: project that failed to open last time stays closed and says so on Continue ----
    const crashedId = (await draftOf(tab2)).id;
    await tab2.evaluate((id) => localStorage.setItem("menocuts-opening", id), crashedId);
    await tab2.reload({ waitUntil: "domcontentloaded" });
    await tab2.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await waitSettled(tab2);
    const stayedClosed = (await draftOf(tab2)).videoSegments.length === 0;
    const crashNote = await tab2.getByText(/^"Wide Just Edited" did not open last time/).isVisible();
    await tab2.getByRole("button", { name: "Continue", exact: true }).click();
    await tab2.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await waitSettled(tab2);
    check("project that failed to open last time does not open by itself, warns on Continue, and opens when clicked",
      stayedClosed && crashNote && (await draftOf(tab2)).id === crashedId,
      { stayedClosed, crashNote, reopenedId: (await draftOf(tab2)).id }
    );

    // ---- 8. Damaged project record in IndexedDB does not break Home or hide valid projects ----
    await tab2.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok, fail) => {
        const req = indexedDB.open("menocuts-projects");
        req.onsuccess = () => ok(req.result);
        req.onerror = () => fail(req.error);
      });
      const tx = db.transaction("projects", "readwrite");
      tx.objectStore("projects").put({ id: "damaged-1", name: 12345, savedAt: "bad", draft: "corrupted" });
      tx.objectStore("projects").put({ id: "damaged-2", name: "", savedAt: NaN, draft: { videoSegments: 99, materials: null } });
      await new Promise<void>((ok, fail) => {
        tx.oncomplete = () => ok();
        tx.onabort = () => fail(tx.error);
      });
      db.close();
      sessionStorage.clear();
    });
    await tab2.reload({ waitUntil: "domcontentloaded" });
    await tab2.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await waitSettled(tab2);
    const stillShowsValid = (await tab2.getByText("Wide Just Edited").isVisible()) && (await tab2.getByText("Tall Project").isVisible());
    check("damaged project records do not break Home or hide valid projects", stillShowsValid, { stillShowsValid });
    await tab2.close();

    // ---- 9. ?pack=emerald opens editor directly, never Home ----
    const packPage = await context.newPage();
    packPage.on("pageerror", (e) => errors.push(`pack: ${e.message}`));
    await packPage.goto(`${url}/?pack=emerald`, { waitUntil: "domcontentloaded" });
    await waitSettled(packPage);
    await packPage.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length > 0);
    check("?pack=emerald opens the editor directly without Home", !(await homeVisible(packPage)));
    await packPage.close();

    // ---- 10. Automated window (__MENOCUTS_AGENT__) opens editor directly, never Home ----
    const agentPage = await context.newPage();
    agentPage.on("pageerror", (e) => errors.push(`agent: ${e.message}`));
    await agentPage.addInitScript("window.__MENOCUTS_AGENT__ = true;");
    await agentPage.goto(url, { waitUntil: "domcontentloaded" });
    await waitSettled(agentPage);
    check("automated window (__MENOCUTS_AGENT__) opens the editor directly, never Home", !(await homeVisible(agentPage)));
    await agentPage.close();

    // ---- 11. An AI starting work through Connect AI while Home is open reveals the editor ----
    const aiPage = await context.newPage();
    aiPage.on("pageerror", (e) => errors.push(`ai: ${e.message}`));
    const aiTrigger = { send: () => {} };
    await aiPage.routeWebSocket(/\/editor$/, (ws) => {
      aiTrigger.send = () => {
        ws.send(JSON.stringify({ id: "req-1", name: "get_project", args: {} }));
      };
    });
    await aiPage.goto(url, { waitUntil: "domcontentloaded" });
    await aiPage.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await aiPage.getByRole("button", { name: "Connect AI" }).click();
    await aiPage.getByRole("button", { name: "Turn on" }).click();
    await aiPage.getByText("Ready. Waiting for your AI").waitFor({ timeout: 15_000 });
    await aiPage.keyboard.press("Escape");
    const wasOnHome = await homeVisible(aiPage);
    aiTrigger.send();
    await aiPage.locator('div[aria-label="Home"]').waitFor({ state: "hidden", timeout: 10_000 });
    check("an AI starting work through Connect AI while Home is open switches to the editor", wasOnHome && !(await homeVisible(aiPage)), {
      wasOnHome,
      homeAfter: await homeVisible(aiPage),
    });
    await aiPage.close();

    // ---- 12. Empty editor cleanup check: no repeated Load Demo / drop box, no zero stats ----
    await context.close();
    context = await openBrowser();
    const cleanPage = await context.newPage();
    cleanPage.on("pageerror", (e) => errors.push(`clean: ${e.message}`));
    await cleanPage.goto(url, { waitUntil: "domcontentloaded" });
    await cleanPage.getByRole("heading", { name: "What are we making today?" }).waitFor();
    // Enter editor via demo, then New -> empty editor
    await cleanPage.getByRole("button", { name: /^Try the demo/ }).click();
    await cleanPage.locator('div[aria-label="Home"]').waitFor({ state: "hidden" });
    await cleanPage.locator('header button[aria-haspopup="dialog"]').first().click();
    await cleanPage.getByRole("button", { name: "New", exact: true }).click();
    await waitSettled(cleanPage);
    const hasSecondDemo = await cleanPage.getByText("Load Demo Project").isVisible();
    const hasLeftDrop = await cleanPage.getByText("Drop your clips here").isVisible();
    const hasTimelineDrop = await cleanPage.getByText("Drop clips or a song here to start").isVisible();
    const hasZeroClips = await cleanPage.getByRole("complementary", { name: "Project Details Inspector" }).getByText("Timeline Clips").isVisible();
    const hasFormat = await cleanPage.getByRole("complementary", { name: "Project Details Inspector" }).getByText("Aspect Ratio").isVisible();
    check("empty editor removes duplicate demo/drop boxes and zero stats while keeping project name and format",
      !hasSecondDemo && !hasLeftDrop && !hasTimelineDrop && !hasZeroClips && hasFormat,
      { hasSecondDemo, hasLeftDrop, hasTimelineDrop, hasZeroClips, hasFormat }
    );
    await cleanPage.close();

    // ---- 13. Blocked browser storage still shows Home cleanly without project section ----
    const noStoragePage = await context.newPage();
    noStoragePage.on("pageerror", (e) => errors.push(`nostorage: ${e.message}`));
    await noStoragePage.addInitScript(() => {
      Object.defineProperty(window, "indexedDB", {
        get() {
          throw new DOMException("Storage disabled", "SecurityError");
        },
      });
    });
    await noStoragePage.goto(url, { waitUntil: "domcontentloaded" });
    await noStoragePage.getByRole("heading", { name: "What are we making today?" }).waitFor();
    await waitSettled(noStoragePage);
    const noStorageOk =
      (await homeVisible(noStoragePage)) &&
      !(await noStoragePage.getByRole("region", { name: "Continue editing" }).isVisible()) &&
      !(await noStoragePage.getByRole("region", { name: "Your projects" }).isVisible());
    check("blocked browser storage still opens Home cleanly without a project section", noStorageOk);
    await noStoragePage.close();

    // ---- 14. The browser's Back button: editor -> Home -> out of the site, and Forward ----
    const backPage = await context.newPage();
    backPage.on("pageerror", (e) => errors.push(`back: ${e.message}`));
    const home = backPage.locator('div[aria-label="Home"]');
    const back = () => backPage.evaluate(() => window.history.back());
    await backPage.goto(url, { waitUntil: "domcontentloaded" });
    await home.waitFor();
    await waitSettled(backPage);
    await importOnHome(backPage, ["tall.png"]);
    await home.waitFor({ state: "hidden" });
    await backPage.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 1);
    const backId = (await draftOf(backPage)).id;
    await back();
    const wentHome = await home.waitFor({ timeout: 10_000 }).then(() => true, () => false);
    await backPage.evaluate(() => window.history.forward());
    const cameBack = await home.waitFor({ state: "hidden", timeout: 10_000 }).then(() => true, () => false);
    check("the browser's Back goes from the editor to Home, and Forward returns to the same edit", wentHome && cameBack && (await draftOf(backPage)).id === backId, { wentHome, cameBack });

    // ---- 15. An upright 1080p export is 1080 x 1920, and neither Back nor closing the tab throws a running one away ----
    await backPage.getByRole("button", { name: "Export", exact: true }).first().click();
    const told = await backPage.getByText("1080 x 1920 @ 30 fps").isVisible();
    await backPage.getByRole("button", { name: "Start Export" }).click();
    await backPage.getByText(/^Encoding frame/).waitFor({ timeout: 30_000 });
    await back();
    await backPage.waitForTimeout(800);
    const stayed = !(await home.isVisible()) && (await backPage.evaluate(() => history.state?.menoCuts === "editor"));
    const warned = await backPage.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    const link = backPage.getByRole("link", { name: /Download Video/ });
    await link.waitFor({ timeout: 180_000 });
    const calm = await backPage.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    const [video] = await Promise.all([backPage.waitForEvent("download"), link.click()]);
    await video.saveAs(inOut("upright.mp4"));
    const size = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", inOut("upright.mp4")]).toString().trim();
    check("an upright 1080p export is 1080 x 1920, as the window says", told && size === "1080,1920", { told, size });
    check("a running export is not lost with Back, and the browser asks before the tab closes", stayed && warned && calm, { stayed, warned, calm });

    // The button on the page takes the step back, so Back on Home leaves the site at once
    await backPage.getByRole("button", { name: "Close", exact: true }).click();
    await backPage.getByRole("button", { name: "Back to Home" }).click();
    await home.waitFor();
    await backPage.waitForFunction(() => history.state?.menoCuts !== "editor");
    await Promise.all([backPage.waitForURL("about:blank", { timeout: 10_000 }).catch(() => {}), back().catch(() => {})]);
    check("after the Back button on the page, the browser's Back leaves the site", backPage.url() === "about:blank", backPage.url());
    await backPage.close();

    check("no errors on any page", errors.length === 0, errors);
  } finally {
    await context.close().catch(() => {});
    for (const dir of profiles) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(failures ? `${failures} home check(s) failed` : "all home checks passed");
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  console.log(`FAIL stopped: ${err instanceof Error ? err.stack : err}`);
  process.exitCode = 1;
});
