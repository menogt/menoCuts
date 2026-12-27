/**
 * Saving and opening projects in a real browser: autosave, reload, project files, missing media.
 *   npx tsx scripts/qc/project-test.ts --out dir [--url http://localhost:3120]
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { Editor } from "../../mcp/editor";
import { findMedia } from "../../mcp/project";
import { readProjectFile, type ProjectFile } from "../../src/engine/projectFile";
import type { DraftDocument } from "../../src/engine/types";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/project");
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
  const video = (source: string, tone: number, file: string) =>
    ffmpeg("-f", "lavfi", "-i", `${source}=s=640x360:r=30:d=1.5`, "-f", "lavfi", "-i", `sine=f=${tone}:r=48000:d=1.5`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file);
  video("testsrc2", 440, "a.mp4");
  video("smptebars", 880, "b.mp4");
  ffmpeg("-f", "lavfi", "-i", "sine=f=220:r=48000:d=4", "-af", "volume=0.05", "song.wav");
  ffmpeg("-f", "lavfi", "-i", "gradients=s=320x180:d=1", "-frames:v", "1", "picture.png");
  // Two cameras, and both call their first file the same
  for (const camera of ["red", "blue"]) {
    mkdirSync(inOut(camera), { recursive: true });
    ffmpeg("-f", "lavfi", "-i", `color=${camera}:s=640x360:r=30:d=1`, "-c:v", "libx264", "-pix_fmt", "yuv420p", `${camera}/C0001.mp4`);
  }
  // A strong look, so a lost colour table shows in the picture
  const rows = Array.from({ length: 125 }, (_, i) => [1 - (i % 5) / 4, (Math.floor(i / 5) % 5) / 8, Math.floor(i / 25) / 4].join(" "));
  writeFileSync(inOut("Test look.cube"), `LUT_3D_SIZE 5\n${rows.join("\n")}\n`);
}

interface Store {
  setState: (change: object) => void;
  getState: () => {
    draft: DraftDocument;
    statusNotice: string | null;
    undo: () => void;
    clearTimeline: () => void;
    splitAtPlayhead: () => void;
    setCurrentTimeUs: (us: number) => void;
    setProjectName: (name: string) => void;
    removeVideoMaterial: (id: string) => void;
    commitDraftMutation: (change: (d: DraftDocument) => DraftDocument) => void;
  };
}
type Win = Window & { __menoCutsStore: Store; __menoCutsStepFrame: (us: number) => Promise<unknown>; __menoCutsReleaseStep: () => void };

const ready = async (page: Page) => {
  await page.waitForFunction(() => "__menoCutsStore" in window && "__menoCutsStepFrame" in window);
  // First the storage is looked at behind an empty page, then an overlay shows while a project is opening
  await page.locator('div[aria-hidden="true"].fixed.inset-0.bg-void').waitFor({ state: "detached" });
  await page.waitForTimeout(150);
  await page.getByText(/^Opening /).waitFor({ state: "hidden" });
};
const visit = async (context: BrowserContext) => {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await ready(page);
  return page;
};
const reload = async (page: Page) => {
  await page.reload({ waitUntil: "domcontentloaded" });
  await ready(page);
};
const saved = (page: Page) => page.getByRole("button", { name: /Saved ▼|Saved$/ }).or(page.getByText("Saved", { exact: true })).first().waitFor({ timeout: 20_000 });

/** The edit without what changes with every page */
const edit = (page: Page) =>
  page.evaluate(() => {
    const { revision: _r, id: _i, materials, ...rest } = (window as unknown as Win).__menoCutsStore.getState().draft;
    const media = [...materials.videos, ...materials.audios].map((m) => [m.id, m.name, m.durationUs]).sort();
    return JSON.stringify([rest, media]);
  });

/** Name of the open edit and how many clips it has */
const now = (page: Page) =>
  page.evaluate(() => {
    const { draft } = (window as unknown as Win).__menoCutsStore.getState();
    return `${draft.name}: ${draft.videoSegments.length}`;
  });
const clips = (page: Page, n: number) =>
  page.waitForFunction((n) => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === n, n).catch(() => {});

/** Small copies of finished frames */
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
      const text = preview.nextElementSibling;
      if (text instanceof HTMLCanvasElement) g.drawImage(text, 0, 0, 64, 36);
      all.push([...g.getImageData(0, 0, 64, 36).data]);
    }
    w.__menoCutsReleaseStep();
    return all;
  }, seconds);

/** How often the preview draws in one second */
const draws = (page: Page) =>
  page.evaluate(async () => {
    const gl = WebGL2RenderingContext.prototype;
    const draw = gl.drawArrays;
    let n = 0;
    gl.drawArrays = function (...args) {
      n++;
      return draw.apply(this, args);
    };
    await new Promise((done) => setTimeout(done, 1000));
    gl.drawArrays = draw;
    return n;
  });

/** 0 = same, 100 = opposite */
const difference = (a: number[][], b: number[][]) => {
  let sum = 0;
  a.forEach((f, i) => f.forEach((v, k) => (sum += Math.abs(v - b[i][k]))));
  return Math.round((sum / (a.length * a[0].length * 255)) * 10_000) / 100;
};

/** Mean brightness, 0 = black, 255 = white */
const light = (frame: number[]) => Math.round(frame.reduce((sum, v, i) => (i % 4 < 3 ? sum + v : sum), 0) / (frame.length * 0.75));

const importInto = (page: Page, files: string[]) =>
  page.locator('input[type=file][multiple][accept="video/*,image/*,audio/*"]').first().setInputFiles(files.map(inOut));
const count = (page: Page, shelf: string) =>
  page.evaluate(
    (name) =>
      new Promise<number>((ok, fail) => {
        const open = indexedDB.open("menocuts-projects");
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const request = open.result.transaction(name).objectStore(name).count();
          request.onsuccess = () => {
            open.result.close();
            ok(request.result);
          };
        };
      }),
    shelf
  );
const openMenu = async (page: Page) => {
  const menu = page.getByRole("dialog", { name: "Projects" });
  if (!(await menu.isVisible())) await page.locator('header button[aria-haspopup="dialog"]').first().click();
  await menu.waitFor();
  return menu;
};

async function main() {
  makeMedia();
  const profiles: string[] = [];
  const browser = async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "menocuts-qc-"));
    profiles.push(dir);
    const opened = await chromium.launchPersistentContext(dir, { channel: "chrome", headless: true, viewport: { width: 1440, height: 860 }, acceptDownloads: true });
    // Long, because a slow graphics card can keep a new page waiting for 20 s while it closes the videos of the page before
    opened.setDefaultTimeout(60_000);
    return opened;
  };
  let context = await browser();
  try {
    // ---- autosave and reload ----
    const page = await visit(context);
    const times = [0.7, 2.2, 3.5];
    check("an untouched window saves nothing", (await count(page, "projects")) === 0);
    await importInto(page, ["a.mp4", "b.mp4", "song.wav", "picture.png"]);
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.materials.videos.length === 3);
    await page.getByRole("tab", { name: "Filters", exact: true }).click();
    await page.locator('input[type=file][accept*=".cube"]').setInputFiles(inOut("Test look.cube"));
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.colorGrade.lutId.startsWith("cube:"));
    await page.evaluate(() =>
      (window as unknown as Win).__menoCutsStore.getState().commitDraftMutation((d) => {
        d.videoSegments[0].scale = 1.3;
        d.videoSegments[0].rotationDeg = 7;
        d.videoSegments[2].targetRange.durationUs = d.videoSegments[2].sourceRange.durationUs = 1e6;
        d.durationUs = 4e6;
        d.captions.push({ id: "t1", startUs: 0, durationUs: 2e6, style: "punch-yellow", yPercent: 50, fontSizePx: 60, words: [{ text: "SAVED", startUs: 0, endUs: 2e6 }] } as (typeof d.captions)[number]);
        return d;
      })
    );
    await saved(page);
    const [before, look] = [await edit(page), await frames(page, times)];
    await reload(page);
    check("a reload brings the same edit back", (await edit(page)) === before, [before.slice(0, 300), (await edit(page)).slice(0, 300)]);
    const again = difference(look, await frames(page, times));
    check("a reload shows the same frames", again < 0.5, again);
    // The note about the opened project goes away by itself, and that is a change too
    await page.waitForFunction(() => !(window as unknown as Win).__menoCutsStore.getState().statusNotice);
    await page.waitForTimeout(2000);
    const resting = await draws(page);
    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.setState({}));
    const awake = await draws(page);
    check("the preview rests while nothing changes and wakes with a change", resting > 0 && resting * 2 < awake, [resting, awake]);
    check("each media file is stored once", (await count(page, "files")) === 4 && (await count(page, "luts")) === 1, [await count(page, "files"), await count(page, "luts")]);

    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().setProjectName("Changed just before closing"));
    await reload(page);
    const kept = difference(look, await frames(page, times));
    check("an edit made just before closing is kept, colour table included", (await edit(page)).includes("Changed just before closing") && kept < 0.5, kept);

    // ---- a second tab ----
    const second = await visit(context);
    check("a second tab does not touch the open project", (await second.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length)) === 0);
    await second.close();

    // ---- deleting media can be undone ----
    await page.evaluate(() => {
      const s = (window as unknown as Win).__menoCutsStore.getState();
      s.removeVideoMaterial(s.draft.materials.videos[0].id);
    });
    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().undo());
    const undone = difference(look, await frames(page, times));
    check("undo brings deleted media back", undone < 0.5, undone);

    // ---- the project file ----
    const menu = await openMenu(page);
    const [download] = await Promise.all([page.waitForEvent("download"), menu.getByRole("button", { name: "Save file" }).click()]);
    const file = inOut("shared.menocuts.json");
    await download.saveAs(file);
    const content = readFileSync(file, "utf8");
    check("the project file has the project's name", download.suggestedFilename() === "Changed just before closing.menocuts.json", download.suggestedFilename());
    check("the project file holds no page addresses, previews or places", !/blob:|data:image|"path"/.test(content) && content.includes('"file": "a.mp4"'));

    // ---- earlier versions ----
    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().clearTimeline());
    await page.waitForTimeout(900);
    await saved(page);
    await reload(page);
    const cleared = await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length);
    const versions = await openMenu(page);
    await versions.getByText(/^Earlier versions/).click();
    await versions.locator("details li button").first().click();
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 3, undefined, { timeout: 15_000 }).catch(() => {});
    await ready(page);
    const back = difference(look, await frames(page, times));
    check("a cleared timeline can be brought back after a reload", cleared === 0 && back < 0.5, [cleared, back]);

    // ---- a new project, then the file in the same browser ----
    await (await openMenu(page)).getByRole("button", { name: "New", exact: true }).click();
    await page.waitForFunction(() => !(window as unknown as Win).__menoCutsStore.getState().draft.materials.videos.length);
    writeFileSync(inOut("broken.json"), '{"hello": 1}');
    await (await openMenu(page)).locator('input[type=file][accept*=".json"]').setInputFiles(inOut("broken.json"));
    await page.getByText("This is not a menoCuts project file.").waitFor();
    check("a file that is no project says so", true);
    await (await openMenu(page)).locator('input[type=file][accept*=".json"]').setInputFiles(file);
    await page.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length === 3, undefined, { timeout: 15_000 }).catch(() => {});
    await ready(page);
    const same = difference(look, await frames(page, times));
    check("a project file finds media this browser already has", same < 0.5 && !(await page.getByText(/files are missing/).isVisible()), same);
    await saved(page);
    const list = await openMenu(page);
    await list.locator("ul").first().locator("li").nth(1).waitFor({ timeout: 5000 }).catch(() => {});
    check("both projects are listed", (await list.locator("ul").first().locator("li").count()) === 2, await list.innerText());
    await list.getByRole("button", { name: /^Delete project/ }).last().click();
    await list.getByRole("button", { name: /^Delete project/ }).last().click();
    await page.waitForTimeout(600);
    // It stays for some days, off the lists
    check("a project can be deleted, shared files stay", (await (await openMenu(page)).getByRole("button", { name: /^Delete project/ }).count()) === 1 && (await count(page, "projects")) === 2 && (await count(page, "files")) === 4, [await count(page, "projects"), await count(page, "files")]);

    // ---- the project's name ----
    await (await openMenu(page)).getByLabel("Project name").fill("Typed name");
    await page.getByRole("region", { name: "Player" }).click({ position: { x: 5, y: 5 } });
    check("a name typed in the menu is kept when clicking outside", (await now(page)) === "Typed name: 3", await now(page));

    // ---- what is easily forgotten ----
    await page.evaluate(() => {
      const s = (window as unknown as Win).__menoCutsStore.getState();
      s.commitDraftMutation((d) => {
        d.colorGrade.lutId = "none";
        d.videoSegments[1].lutOverride = "cube:Test look";
        return d;
      });
      s.setCurrentTimeUs(0.7e6);
    });
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Freeze", exact: true }).click();
    await clips(page, 4);
    await page.getByRole("button", { name: "CC", exact: true }).click();
    await saved(page);
    // The place of the text, the freeze frame, and the clip with the table
    const spots = [0.7, 3, 5];
    const special = await frames(page, spots);
    await reload(page);
    const [found, quiet] = [difference(special, await frames(page, spots)), await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().draft.captionsEnabled)];
    check("a freeze frame, a table on one clip and CC off come back after a reload", found < 0.5 && quiet === false && light(special[1]) > 20, [found, quiet, special.map(light)]);

    // ---- a project the page died on ----
    await page.evaluate(() => localStorage.setItem("menocuts-opening", (window as unknown as Win).__menoCutsStore.getState().draft.id));
    await reload(page);
    const [closed, said] = [await now(page), await page.getByText(/^"Typed name" did not open last time/).isVisible()];
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await clips(page, 4);
    await ready(page);
    const opened = difference(special, await frames(page, spots));
    check("a project that did not open last time stays closed and says so, and Continue opens it", closed === "Untitled Project: 0" && said && opened < 0.5, [closed, said, opened]);

    // ---- a picture that cannot be drawn ----
    let told = 0;
    page.on("console", (m) => m.text().includes("could not draw this picture") && told++);
    await page.evaluate(() =>
      (window as unknown as Win).__menoCutsStore.getState().commitDraftMutation((d) => {
        for (const s of d.videoSegments) s.cornerPin = {} as typeof s.cornerPin;
        return d;
      })
    );
    const notice = await page.getByText(/cannot be drawn/).waitFor({ timeout: 5000 }).then(() => true, () => false);
    await page.waitForTimeout(1000);
    await page.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().undo());
    const going = await draws(page);
    check("a picture that cannot be drawn is told once, and after undo the preview goes on", notice && told === 1 && going > 0, [notice, told, going]);

    // ---- cutting a clip ----
    await page.evaluate(() =>
      (window as unknown as Win).__menoCutsStore.getState().commitDraftMutation((d) => {
        d.videoSegments = [{
          ...d.videoSegments[0],
          targetRange: { startUs: 0, durationUs: 3e6 },
          speedCurve: "slam-coast",
          keyframeInterpolation: "spline",
          keyframes: [[0, 1.2, 0, 0], [0.8, 1.7, 0.15, 9], [1.6, 1.2, -0.15, -9], [2.4, 1.6, 0.1, 6], [3, 1.2, 0, 0]].map(([sec, scale, xOffset, rotationDeg]) => ({ id: `k${sec}`, offsetUs: sec * 1e6, scale, xOffset, yOffset: 0, rotationDeg, opacity: 1 })),
          lutKeys: [{ offsetUs: 0.6e6, lutId: "none" }, { offsetUs: 2.4e6, lutId: "cube:Test look" }],
        }];
        return d;
      })
    );
    const moments = [0.5, 1.19, 1.21, 1.99, 2.01, 2.7];
    const whole = await frames(page, moments);
    await page.evaluate(() => {
      const s = (window as unknown as Win).__menoCutsStore.getState();
      for (const cut of [1.2e6, 2e6]) {
        s.setCurrentTimeUs(cut);
        s.splitAtPlayhead();
      }
    });
    const pieces = await frames(page, moments);
    const moved = moments.map((_, i) => difference([whole[i]], [pieces[i]]));
    check("a clip cut twice shows the same frames as before", (await now(page)) === "Typed name: 3" && Math.max(...moved) < 0.5, [await now(page), moved]);

    // ---- two tabs with a project each, and one that was deleted before ----
    const tab = await visit(context);
    await importInto(tab, ["red/C0001.mp4", "blue/C0001.mp4"]);
    await clips(tab, 2);
    await saved(tab);
    const erase = (await openMenu(tab)).getByRole("button", { name: "Delete project Typed name" });
    await erase.click();
    await erase.click();
    const spared = await tab.getByText("That project is open in another tab, so it was not deleted.").waitFor({ timeout: 5000 }).then(() => true, () => false);
    await page.bringToFront();
    await reload(page);
    await tab.bringToFront();
    await reload(tab);
    const both = [await now(page), await now(tab), await count(tab, "projects")];
    check("a project that is open in another tab is not deleted, and each tab reloads its own", spared && both.join() === "Typed name: 3,Untitled Project: 2,3", [spared, ...both]);
    await page.close();

    // ---- two files with the same name, for the other computer ----
    const cameras = await frames(tab, [0.5, 1.5]);
    const names = await openMenu(tab);
    const [twins] = await Promise.all([tab.waitForEvent("download"), names.getByRole("button", { name: "Save file" }).click()]);
    await twins.saveAs(inOut("twins.menocuts.json"));

    // ---- a recording made in a browser ----
    await (await openMenu(tab)).getByRole("button", { name: "New", exact: true }).click();
    await clips(tab, 0);
    const taken = await tab.evaluate(async () => {
      const c = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
      const g = c.getContext("2d")!;
      const paint = setInterval(() => {
        g.fillStyle = `hsl(${Math.round(performance.now() / 4)} 90% 60%)`;
        g.fillRect(0, 0, 320, 180);
      }, 25);
      const parts: Blob[] = [];
      const recorder = new MediaRecorder(c.captureStream(), { mimeType: "video/webm" });
      recorder.ondataavailable = (e) => void parts.push(e.data);
      recorder.start();
      const from = performance.now();
      await new Promise((done) => setTimeout(done, 1200));
      const sec = (performance.now() - from) / 1000;
      await new Promise((done) => {
        recorder.onstop = done;
        recorder.stop();
      });
      clearInterval(paint);
      return { sec, bytes: [...new Uint8Array(await new Blob(parts).arrayBuffer())] };
    });
    writeFileSync(inOut("recorded.webm"), Buffer.from(taken.bytes));
    await importInto(tab, ["recorded.webm"]);
    await clips(tab, 1);
    const long = await tab.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().draft.durationUs / 1e6);
    const [end] = await frames(tab, [Math.max(0, long - 0.08)]);
    check("a recording from a browser has its real length, and a picture at its end", Math.abs(long - taken.sec) < 0.15 && light(end) > 60, [long, taken.sec, light(end)]);

    // ---- a style pack in the address ----
    await tab.goto(`${url}/?pack=emerald`, { waitUntil: "domcontentloaded" });
    await ready(tab);
    await tab.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length > 0);
    const packed = tab.url();
    await tab.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().setProjectName("My pack"));
    await saved(tab);
    const address = tab.url();
    await reload(tab);
    check("a style pack leaves the address once a change is stored, so a reload brings the change back", packed.includes("pack=") && !address.includes("pack=") && /^My pack: [1-9]/.test(await now(tab)), [packed, address, await now(tab)]);
    await context.close();

    // ---- the file on another computer ----
    context = await browser();
    // A small disk, set first because the browser remembers its free space for a while
    const disk = await context.newCDPSession(context.pages()[0]);
    await disk.send("Storage.overrideQuotaForOrigin", { origin: new URL(url).origin, quotaSize: 3_000_000 });
    const other = await visit(context);
    await other.locator('input[type=file][accept*=".json"]').first().setInputFiles(file);
    await other.getByText("4 media files are missing:").waitFor({ timeout: 15_000 });
    await other.getByRole("button", { name: "Export", exact: true }).first().click();
    await other.getByRole("button", { name: "Start Export" }).click();
    const refused = await other.getByRole("alert").filter({ hasText: /Missing media/ }).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    check("export waits for missing media instead of making black clips", refused);
    await other.keyboard.press("Escape");
    copyFileSync(inOut("a.mp4"), inOut("renamed clip.mp4"));
    const chooser = other.locator('section[aria-label="About this project"] input[type=file]');
    await chooser.setInputFiles(["renamed clip.mp4", "song.wav"].map(inOut));
    await other.getByText("2 media files are missing:").waitFor({ timeout: 15_000 });
    await chooser.setInputFiles(["b.mp4", "picture.png"].map(inOut));
    await other.getByText(/media files? (is|are) missing/).waitFor({ state: "hidden", timeout: 15_000 });
    const far = difference(look, await frames(other, times));
    check("media is found by content, also under a new name", far < 0.5, far);

    // ---- the sound survives all of it ----
    await saved(other);
    await reload(other);
    await other.getByRole("button", { name: "Export", exact: true }).first().click();
    await other.getByRole("button", { name: /Master HD MP4/ }).click();
    const [start, cancel] = [other.getByRole("button", { name: "Start Export" }), other.getByRole("button", { name: "Cancel", exact: true })];
    await start.click();
    await other.getByText(/^Encoding frame/).waitFor({ timeout: 30_000 });
    await other.keyboard.press("Escape");
    await other.waitForTimeout(200);
    const stays = await cancel.isVisible();
    await cancel.click();
    const stopped = await start.waitFor({ timeout: 5000 }).then(() => true, () => false);
    check("Escape does not close a running export, and Cancel stops it", stays && stopped, [stays, stopped]);
    await start.click();
    const link = other.getByRole("link", { name: /Download Video/ });
    await link.waitFor({ timeout: 120_000 });
    const [video] = await Promise.all([other.waitForEvent("download"), link.click()]);
    await video.saveAs(inOut("restored.mp4"));
    const level = (from: number, tone: number) => {
      const log = execFileSync("bash", ["-c", `ffmpeg -hide_banner -ss ${from} -t 0.9 -i restored.mp4 -af bandpass=f=${tone}:width_type=h:w=40,volumedetect -f null - 2>&1 | grep -o "mean_volume: [-0-9.]*"`], { cwd: out }).toString();
      return Number(log.split(" ")[1]);
    };
    const [clipA, clipB, song] = [level(0.3, 440), level(1.8, 880), level(3, 220)];
    check("a restored project exports with its clips' sound", clipA > -30 && clipB > -30 && song > -65, [clipA, clipB, song]);
    await other.keyboard.press("Escape");

    // ---- no room ----
    ffmpeg("-f", "lavfi", "-i", "nullsrc=s=640x360:r=30:d=2,geq=random(1)*255:128:128", "-c:v", "libx264", "-qp", "6", "-pix_fmt", "yuv420p", "big.mp4");
    await importInto(other, ["big.mp4"]);
    await other.getByText("Not saved", { exact: true }).waitFor({ timeout: 20_000 });
    const full = await (await openMenu(other)).innerText();
    check("says when a file does not fit in the browser", /no room for big\.mp4/.test(full), full);

    // ---- no room for the edit either ----
    await disk.send("Storage.overrideQuotaForOrigin", { origin: new URL(url).origin, quotaSize: 1 });
    // Tries the large file again, so the browser looks at its free space now
    await other.keyboard.press("Control+s");
    await other.evaluate(() => (window as unknown as Win).__menoCutsStore.getState().setProjectName("Newest name"));
    const warned = await (await openMenu(other)).getByText(/so the edit is not saved/).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    let question = "";
    other.once("dialog", (d) => {
      question = d.message();
      void d.dismiss();
    });
    await (await openMenu(other)).getByRole("button", { name: "New", exact: true }).click();
    await ready(other);
    const stayed = await now(other);
    await disk.send("Storage.overrideQuotaForOrigin", { origin: new URL(url).origin, quotaSize: 3_000_000 });
    await other.keyboard.press("Control+s");
    await other.getByText(/^The edit is saved, but/).first().waitFor({ timeout: 10_000 }).catch(() => {});
    await reload(other);
    check("the edit itself is still saved, and the file is asked for", await other.getByText("A media file is missing:").isVisible());
    check(
      "an edit that cannot be saved says so, asks before it is left, and is saved once there is room",
      warned && /not saved/.test(question) && stayed === "Newest name: 4" && (await now(other)) === stayed,
      [warned, question, stayed, await now(other)]
    );

    // ---- again and again ----
    let slowest = 0;
    for (let i = 0; i < 12; i++) {
      const from = Date.now();
      await reload(other);
      await other.waitForFunction(() => (window as unknown as Win).__menoCutsStore.getState().draft.videoSegments.length > 0);
      slowest = Math.max(slowest, Date.now() - from);
    }
    check("twelve reloads in a row all bring the project back", slowest < 6000, slowest);

    // ---- two files with the same name ----
    await (await openMenu(other)).locator('input[type=file][accept*=".json"]').setInputFiles(inOut("twins.menocuts.json"));
    await other.getByText("2 media files are missing:").waitFor({ timeout: 15_000 });
    await chooser.setInputFiles(["blue/C0001.mp4", "red/C0001.mp4"].map(inOut));
    await other.getByText(/media files? (is|are) missing/).waitFor({ state: "hidden", timeout: 15_000 });
    const apart = difference(cameras, await frames(other, [0.5, 1.5]));
    check("two files with the same name each go to their own clip", apart < 0.5, apart);
    await context.close();

    // ---- the same file for an agent, and back ----
    process.env.MENOCUTS_HEADLESS = "1";
    process.env.MENOCUTS_URL = url;
    const agent = new Editor();
    try {
      const { project } = readProjectFile(content);
      const notes = await agent.show(project, (await findMedia(project, file)).places);
      const seen = difference(look, await frames((agent as unknown as { page: Page }).page, times));
      check("an agent opens a person's project file and sees the same frames", !notes.length && seen < 0.5, [notes, seen]);
      const plain = ({ draft, media, luts }: ProjectFile) => JSON.stringify([{ ...draft, id: "", revision: 0 }, media.map((m) => ({ ...m, path: undefined })), luts]);
      const returned = await agent.save();
      check("the agent's file holds the same project", plain(returned) === plain(project), [plain(returned).slice(0, 200), plain(project).slice(0, 200)]);
    } finally {
      await agent.close();
    }
  } finally {
    await context.close().catch(() => {});
    for (const dir of profiles) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(failures ? `${failures} project check(s) failed` : "all project checks passed");
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  console.log(`FAIL stopped: ${err instanceof Error ? err.stack : err}`);
  process.exitCode = 1;
});
