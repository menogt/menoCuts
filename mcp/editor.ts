/** Drives a real menoCuts tab in Chrome through the page's agent bridge. */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import type { AgentBridge } from "../src/components/agentBridge";
import { readProjectFile, type ProjectFile, type ProjectLut, type ProjectMedia } from "../src/engine/projectFile";
import type { DraftDocument } from "../src/engine/types";
import { EditError } from "./timeline";

const LOCAL = "http://localhost:3120";
const HOSTED = "https://menocuts.vercel.app";
/** Its own Chrome profile, so the 44 MB cutout model is downloaded once. The person's Chrome is never touched */
const PROFILE = path.join(os.homedir(), ".menocuts", "agent-chrome");

type PageWindow = Window & {
  menoCutsAgent: AgentBridge;
  __menoCutsStepFrame: (us: number) => Promise<unknown>;
  __menoCutsReleaseStep: () => void;
};

export interface Sheet {
  /** base64 JPEG */
  image: string;
  /** 0 = same picture, 100 = opposite; only with a reference */
  differences: Array<number | null>;
}

/** The edit and where its files are, kept so a closed window does not lose it */
interface Remembered {
  format: "menocuts-agent-project";
  draft: DraftDocument;
  /** Media id -> file on this computer */
  files: Record<string, string>;
  /** Font name -> file on this computer */
  fonts: Record<string, string>;
  /** Colour table id -> .cube file on this computer */
  luts: Record<string, string>;
}

async function answers(url: string): Promise<boolean> {
  return fetch(url, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
}

export class Editor {
  private browser: BrowserContext | null = null;
  private page: Page | null = null;
  private files = new Map<string, string>();
  private fontFiles = new Map<string, string>();
  private lutFiles = new Map<string, string>();
  /** Colour tables and media that came inside a project file */
  private tables: ProjectLut[] = [];
  private inside: ProjectMedia[] = [];
  private last: Remembered | null = null;
  url = "";

  private async open(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    await this.close();
    this.url = process.env.MENOCUTS_URL || ((await answers(LOCAL)) ? LOCAL : HOSTED);
    const options = {
      channel: "chrome",
      headless: process.env.MENOCUTS_HEADLESS === "1",
      viewport: { width: 1440, height: 860 },
      acceptDownloads: true,
    };
    try {
      // A second agent at the same time finds the profile in use and gets a temporary one
      this.browser = await chromium.launchPersistentContext(PROFILE, options).catch(() => chromium.launchPersistentContext("", options));
    } catch (err) {
      throw new EditError(`Google Chrome could not be started: ${err instanceof Error ? err.message.split("\n")[0] : err}`);
    }
    const page = this.browser.pages()[0] ?? (await this.browser.newPage());
    // tsx wraps functions sent to the page in a __name() helper
    await page.addInitScript("window.__MENOCUTS_AGENT__ = true; window.__name = (f) => f;");
    try {
      await page.goto(this.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForFunction(() => (window as unknown as Partial<PageWindow>).menoCutsAgent?.version === 3, undefined, { timeout: 20_000 });
    } catch {
      await this.close();
      throw new EditError(
        `${this.url} did not open as a menoCuts build that fits this server. Start this version locally (npm run build, then npm run start -- -p 3120) or set MENOCUTS_URL to a site that runs it`
      );
    }
    this.page = page;
    if (this.last) {
      const saved = this.last;
      this.last = null;
      const { project } = readProjectFile({ ...saved, version: 1 });
      await this.show({ ...project, media: [...project.media, ...this.inside], luts: [...project.luts, ...this.tables] }, new Map(Object.entries(saved.files).filter(([, file]) => existsSync(file))));
    }
    return page;
  }

  async close(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    this.page = null;
    await browser?.close().catch(() => {});
  }

  async draft(): Promise<DraftDocument> {
    const page = await this.open();
    const draft = await page.evaluate(() => {
      const d = (window as unknown as PageWindow).menoCutsAgent.getDraft();
      // Thumbnails are big and of no use here
      return { ...d, materials: { ...d.materials, videos: d.materials.videos.map((m) => ({ ...m, thumbnailUrl: undefined })) } };
    });
    this.last = { format: "menocuts-agent-project", draft, files: Object.fromEntries(this.files), fonts: Object.fromEntries(this.fontFiles), luts: Object.fromEntries(this.lutFiles) };
    return draft;
  }

  /** Read, change and write back in one go. Retries when a person edits at the same moment. */
  async change(edit: (draft: DraftDocument) => DraftDocument, notice: string): Promise<DraftDocument> {
    const page = await this.open();
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await this.draft();
      const next = edit(before);
      const done = await page.evaluate(
        ([d, revision, text]) => (window as unknown as PageWindow).menoCutsAgent.commit(d, revision, text),
        [next, before.revision, notice] as const
      );
      if (done.ok) return this.draft();
    }
    throw new EditError("The project keeps changing while this edit is applied. Try again when nobody is editing");
  }

  async undo(): Promise<boolean> {
    const page = await this.open();
    return page.evaluate(() => (window as unknown as PageWindow).menoCutsAgent.undo());
  }

  async importFile(file: string): Promise<string> {
    const page = await this.open();
    const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file" }));
    await input.asElement()!.setInputFiles(file);
    const result = await page.evaluate((el) => (window as unknown as PageWindow).menoCutsAgent.importFiles((el as HTMLInputElement).files!), input);
    await input.dispose();
    const id = result.videoIds[0] ?? result.audioIds[0];
    if (!id) throw new EditError(result.errors[0] ?? `${path.basename(file)} could not be imported`);
    this.files.set(id, file);
    return id;
  }

  private async addOne(file: string, kind: "addFont" | "addLut"): Promise<string> {
    const page = await this.open();
    const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file" }));
    await input.asElement()!.setInputFiles(file);
    const result = await page.evaluate(
      ([el, add]) => (window as unknown as PageWindow).menoCutsAgent[add]((el as HTMLInputElement).files![0]).then((name) => ({ name, error: "" }), (e: Error) => ({ name: "", error: e.message })),
      [input, kind] as const
    );
    await input.dispose();
    if (!result.name) throw new EditError(result.error);
    return result.name;
  }

  /** Returns the name to use for the font */
  async importFont(file: string): Promise<string> {
    const name = await this.addOne(file, "addFont");
    this.fontFiles.set(name, file);
    return name;
  }

  /** Returns the id to use for the colour table */
  async importLut(file: string): Promise<string> {
    const id = await this.addOne(file, "addLut");
    this.lutFiles.set(id, file);
    return id;
  }

  async luts(): Promise<string[]> {
    const page = await this.open();
    return page.evaluate(() => (window as unknown as PageWindow).menoCutsAgent.luts());
  }

  async fonts(): Promise<string[]> {
    const page = await this.open();
    return page.evaluate(() => (window as unknown as PageWindow).menoCutsAgent.fonts());
  }

  fileOf(id: string): string | undefined {
    return this.files.get(id);
  }

  async mattes(draft: DraftDocument): Promise<Set<string>> {
    const page = await this.open();
    const ids = [...new Set(draft.videoSegments.flatMap((s) => s.mask?.matteMaterialId ?? []))];
    const made = await page.evaluate((list) => list.filter((id) => (window as unknown as PageWindow).menoCutsAgent.hasGeneratedMatte(id)), ids);
    return new Set([...made, ...draft.materials.videos.map((m) => m.id)]);
  }

  /** Contact sheet of finished frames, each beside its reference frame when there is one */
  async sheet(cells: Array<{ label: string; timeSec?: number; image?: string | null; reference?: string | null }>, columns: number): Promise<Sheet> {
    const page = await this.open();
    return page.evaluate(
      async ({ cells, columns }) => {
        const w = window as unknown as PageWindow;
        const load = (b64: string) =>
          new Promise<HTMLImageElement>((ok, fail) => {
            const img = new Image();
            img.onload = () => ok(img);
            img.onerror = () => fail(new Error("A frame could not be decoded"));
            img.src = `data:image/jpeg;base64,${b64}`;
          });
        const canvasOf = (width: number, height: number) => {
          const c = document.createElement("canvas");
          c.width = width;
          c.height = height;
          return { c, g: c.getContext("2d", { willReadFrequently: true })! };
        };
        const preview = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Live video preview canvas"]');
        const shots: Array<{ label: string; main: CanvasImageSource | null; ref: CanvasImageSource | null; ratio: number }> = [];
        const differences: Array<number | null> = [];
        try {
          for (const cell of cells) {
            let main: CanvasImageSource | null = null;
            let ratio = 16 / 9;
            if (cell.timeSec !== undefined) {
              if (!preview) throw new Error("The preview is not available");
              await w.__menoCutsStepFrame(Math.round(cell.timeSec * 1e6));
              const { c, g } = canvasOf(preview.width, preview.height);
              g.drawImage(preview, 0, 0);
              const text = preview.nextElementSibling;
              if (text instanceof HTMLCanvasElement) g.drawImage(text, 0, 0, c.width, c.height);
              main = c;
              ratio = c.width / c.height;
            } else if (cell.image) {
              const img = await load(cell.image);
              main = img;
              ratio = img.width / img.height;
            }
            const ref = cell.reference ? await load(cell.reference) : null;
            let diff: number | null = null;
            if (main && ref) {
              const sample = (src: CanvasImageSource) => {
                const { g } = canvasOf(64, 36);
                g.imageSmoothingQuality = "high";
                g.drawImage(src, 0, 0, 64, 36);
                return g.getImageData(0, 0, 64, 36).data;
              };
              const a = sample(main);
              const b = sample(ref);
              let sum = 0;
              for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i] - b[i]);
              diff = Math.round((sum / (64 * 36 * 3 * 255)) * 1000) / 10;
            }
            differences.push(diff);
            shots.push({ label: diff === null ? cell.label : `${cell.label}  diff ${diff}`, main, ref, ratio });
          }
        } finally {
          w.__menoCutsReleaseStep();
        }
        const paired = shots.some((s) => s.ref);
        const perRow = columns * (paired ? 2 : 1);
        const cw = Math.min(720, Math.floor(1600 / perRow));
        const ch = Math.round(cw / (shots[0]?.ratio ?? 16 / 9));
        const bar = 22;
        const { c, g } = canvasOf(cw * perRow, Math.ceil(shots.length / columns) * (ch + bar));
        g.fillStyle = "#101418";
        g.fillRect(0, 0, c.width, c.height);
        g.font = "14px monospace";
        shots.forEach((s, i) => {
          const x = (i % columns) * cw * (paired ? 2 : 1);
          const y = Math.floor(i / columns) * (ch + bar);
          g.fillStyle = "#ffffff";
          g.fillText(s.label, x + 6, y + 16);
          if (paired) g.fillText("reference", x + cw + 6, y + 16);
          if (s.main) g.drawImage(s.main, x, y + bar, cw - 2, ch);
          if (s.ref) g.drawImage(s.ref, x + cw, y + bar, cw - 2, ch);
        });
        return { image: c.toDataURL("image/jpeg", 0.85).split(",")[1], differences };
      },
      { cells, columns }
    );
  }

  /** Passes on what the page says about its long work */
  private async watched<T>(page: Page, onProgress: (text: string) => void, work: Promise<T>): Promise<T> {
    const timer = setInterval(() => {
      page.evaluate(() => (window as unknown as PageWindow).menoCutsAgent.progress).then((text) => text && onProgress(text), () => {});
    }, 1000);
    return work.finally(() => clearInterval(timer));
  }

  async makeCutout(clipId: string, onProgress: (text: string) => void): Promise<string> {
    const page = await this.open();
    return this.watched(page, onProgress, page.evaluate((id) => (window as unknown as PageWindow).menoCutsAgent.makeCutout(id), clipId));
  }

  /** Finds the drums, sections and loudness of a song that has none yet */
  async ensureMusic(audioId: string): Promise<void> {
    const page = await this.open();
    await page.evaluate((id) => (window as unknown as PageWindow).menoCutsAgent.ensureMusic(id), audioId);
  }

  /** Finds the cuts and the movement in footage that was not scanned yet. Default: everything V1 shows */
  async ensureFootage(onProgress: (text: string) => void, parts?: Parameters<AgentBridge["ensureFootage"]>[0]): Promise<void> {
    const page = await this.open();
    await this.watched(page, onProgress, page.evaluate((wanted) => (window as unknown as PageWindow).menoCutsAgent.ensureFootage(wanted), parts));
  }

  /** Times in microseconds of the song */
  async correctBeats(audioId: string, action: Parameters<AgentBridge["correctBeats"]>[1], at?: number, to?: number): Promise<void> {
    const page = await this.open();
    await page.evaluate(([id, what, a, b]) => (window as unknown as PageWindow).menoCutsAgent.correctBeats(id, what, a, b), [audioId, action, at, to] as const);
  }

  /** Runs the app's own Export dialog. Returns what is missing from the video, if anything */
  async export(file: string, res: "720p" | "1080p", fps: "30" | "60", signal: { progress: string }): Promise<string | null> {
    const page = await this.open();
    await page.getByRole("button", { name: "Export", exact: true }).first().click();
    await page.getByRole("button", { name: /Master HD MP4/ }).click();
    await page.getByRole("button", { name: res, exact: true }).click();
    await page.getByRole("button", { name: fps, exact: true }).click();
    await page.getByRole("button", { name: "Start Export" }).click();
    const link = page.getByRole("link", { name: /Download Video/ });
    const dialog = page.getByRole("dialog", { name: "Export Video" });
    const failed = dialog.getByRole("alert").filter({ hasText: /\S/ });
    const status = page.getByText(/^Encoding frame/).first();
    const end = Date.now() + 60 * 60_000;
    while (!(await link.isVisible()) && !(await failed.first().isVisible())) {
      if (Date.now() > end) throw new EditError("The export took more than an hour and was given up");
      signal.progress = (await status.textContent({ timeout: 500 }).catch(() => null)) ?? signal.progress;
      await page.waitForTimeout(700);
    }
    // The dialog has to go after a failure too, or it covers the button for the next export
    const close = () => page.getByRole("button", { name: "Close", exact: true }).last().click({ timeout: 5_000 }).catch(() => {});
    if (!(await link.isVisible())) {
      const reason = await failed.first().textContent();
      await close();
      throw new EditError(`Export failed: ${reason}`);
    }
    const note = dialog.getByTestId("export-warning");
    const missing = (await note.isVisible()) ? await note.textContent() : null;
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    await download.saveAs(file);
    await close();
    return missing;
  }

  /** The whole edit, with where its files are on this computer when an agent brought them in */
  async save(): Promise<ProjectFile> {
    const page = await this.open();
    const project = await page.evaluate(() => (window as unknown as PageWindow).menoCutsAgent.saveProject());
    return {
      ...project,
      media: project.media.map((m) => ({ ...m, path: this.files.get(m.id) })),
      fonts: project.fonts.map((f) => ({ ...f, path: this.fontFiles.get(f.name) })),
    };
  }

  /** Replaces the open project. `places` says where each media item is on this computer */
  async show(project: ProjectFile, places: Map<string, string>): Promise<string[]> {
    const page = await this.open();
    const notes: string[] = [];
    const bring = async (what: string, list: Array<{ name: string; path?: string }>, add: (file: string) => Promise<string>) => {
      for (const { name, path: file } of list) if (file) await add(file).catch(() => notes.push(`${what} ${name} could not be read from ${file}`));
    };
    await bring("Font", project.fonts, (file) => this.importFont(file));
    await bring("Colour table", project.luts, (file) => this.importLut(file));
    const files = [...new Set(places.values())];
    const order = Object.fromEntries([...places].map(([id, file]) => [id, files.indexOf(file)]));
    const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file", multiple: true }));
    await input.asElement()!.setInputFiles(files);
    const more = await page.evaluate(
      ([el, p, which]) => (window as unknown as PageWindow).menoCutsAgent.openProject(p, (el as HTMLInputElement).files!, which),
      [input, project, order] as const
    );
    await input.dispose();
    this.files = new Map(places);
    this.tables = project.luts.filter((l) => l.data && !l.path);
    this.inside = project.media.filter((m) => m.data);
    await this.draft();
    return [...notes, ...more];
  }
}
