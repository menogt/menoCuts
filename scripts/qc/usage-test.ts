/**
 * Counting and feedback, from the editor to the team's page. Needs the relay (menopixels-mcp, npm run dev) with
 * STATS_KEY="local-test-password" in .dev.vars, and a build made with NEXT_PUBLIC_MCP_URL=http://localhost:8788.
 *   npx tsx scripts/qc/usage-test.ts --out dir [--url http://localhost:3120]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { withoutNames } from "../../src/components/usage";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/usage");
const app = opts.url ?? "http://localhost:3120";
const relay = "http://localhost:8788";
const auth = (password: string) => ({ Authorization: `Basic ${btoa(`meno:${password}`)}` });
const key = auth("local-test-password");
mkdirSync(out, { recursive: true });
let failures = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${(JSON.stringify(detail) ?? "").slice(0, 700)}`}`);
}
const mark = `t${Date.now().toString(36)}`;
const page$ = async () => (await fetch(`${relay}/stats?days=1`, { headers: key })).text();
/** What the page says about visits from one source */
const rowsOf = (html: string, source: string) => html.split("<tr>").filter((r) => r.includes(`<td>${source}<br>`));

async function editor(context: BrowserContext, query: string): Promise<{ page: Page; sent: Array<{ url: string; body: string }> }> {
  await context.addInitScript("globalThis.__name = (f) => f");
  const page = await context.newPage();
  const sent: Array<{ url: string; body: string }> = [];
  page.on("request", (r) => r.url().startsWith(relay) && r.method() === "POST" && sent.push({ url: r.url(), body: r.postData() ?? "" }));
  await page.goto(`${app}/${query}`);
  await page.waitForFunction(() => "__menoCutsStore" in window);
  await page.waitForTimeout(900);
  return { page, sent };
}

async function main() {
  check("file names, addresses and quoted names stay at home", withoutNames('Could not read "Anna and me.mp4" at blob:http://x/1') === "Could not read (name) at (address)" && withoutNames("Holiday with Anna.mov is damaged") === "(file) is damaged");
  check("words of our own code are kept", withoutNames("TypeError: Cannot read properties of undefined (reading 'length')").endsWith("(reading length)") && withoutNames("a.map is not a function") === "a.map is not a function");

  const nothing = await fetch(`${relay}/stats`);
  check("the page needs the password", nothing.status === 401 && !(await nothing.text()).includes("menoCuts:"));
  check("a wrong password is refused", (await fetch(`${relay}/stats`, { headers: auth("local-test-passwore") })).status === 401);
  const stranger = await fetch(`${relay}/step`, { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" });
  check("other websites cannot send steps", stranger.status === 403);
  const post = (where: string, body: unknown) => fetch(`${relay}/${where}`, { method: "POST", headers: { Origin: app }, body: JSON.stringify(body) }).then((r) => r.status);
  check("unknown steps and visits are refused", (await post("step", { visit: "abcdefabcdef", step: "hack" })) === 400 && (await post("step", { visit: "abcdefabcdef", step: "clip" })) === 400);

  const clip = path.join(out, "Secret holiday.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-pix_fmt", "yuv420p", clip]);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const { page, sent } = await editor(context, `?from=${mark}`);
    const home = page.locator('div[aria-label="Home"]');
    await home.locator("input[type=file][multiple]").first().setInputFiles(clip);
    await home.waitFor({ state: "hidden" });
    await page.waitForFunction(() => (window as any).__menoCutsStore.getState().draft.videoSegments.length > 0);
    await page.evaluate(() => {
      const s = (window as any).__menoCutsStore.getState();
      for (let i = 0; i < 6; i++) s.commitDraftMutation((d: any) => ({ ...d, videoSegments: d.videoSegments.map((v: any) => ({ ...v, opacity: 0.9 - i / 100 })) }));
      setTimeout(() => { throw new Error('broken on "Secret holiday.mp4"'); });
    });
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("button", { name: "Start Export" }).click();
    await page.getByText(/Render complete/).waitFor({ timeout: 60_000 });
    await page.screenshot({ path: path.join(out, "export-done.png") });
    await page.getByRole("button", { name: "Tell us" }).click();
    const form = page.getByRole("dialog", { name: "How is menoCuts for you?" });
    await form.getByRole("button", { name: "So-so" }).click();
    await form.getByLabel("Your message").fill(`<b>${mark}</b> the export was slow`);
    await form.getByLabel("Link to your video").fill("instagram.com/p/abc");
    await form.getByLabel("How to reach you").fill("@tester");
    await page.screenshot({ path: path.join(out, "feedback.png") });
    const clipsBefore = await page.evaluate(() => (window as any).__menoCutsStore.getState().draft.videoSegments.length);
    await form.getByLabel("Your message").press("s");
    check("typing does not use the editor's shortcuts", clipsBefore === await page.evaluate(() => (window as any).__menoCutsStore.getState().draft.videoSegments.length));
    await form.getByLabel(/Send my project too/).check();
    await form.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("dialog", { name: "Thank you" }).waitFor({ timeout: 10_000 });
    const steps = sent.filter((s) => s.url.endsWith("/step"));
    const names = steps.map((s) => JSON.parse(s.body).step);
    check("the way to the video is counted", ["open", "clip", "edit", "error", "export", "exported"].every((s) => names.filter((n) => n === s).length === 1), names);
    check("no step holds a file name", steps.length > 5 && !steps.some((s) => /secret|holiday/i.test(s.body)), steps.map((s) => s.body));
    const letter = JSON.parse(sent.find((s) => s.url.endsWith("/feedback"))!.body);
    check("the project comes along without media", letter.project?.includes("menocuts-project") && !/"data":|"path":/.test(letter.project), letter.project?.slice(0, 300));

    // Another tab comes to the front
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(1200);

    // The switch, in the same browser
    await page.getByRole("dialog", { name: "Thank you" }).getByLabel(/Count my visit/).uncheck();
    const off = await editor(context, "?from=nobody");
    check("who switched it off is not counted", off.sent.length === 0, off.sent);

    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0" });
    const small = await editor(phone, `?from=${mark}p`);
    await small.page.locator('div[aria-label="Home"]').getByRole("button", { name: "Feedback" }).click();
    await small.page.getByRole("dialog", { name: "How is menoCuts for you?" }).waitFor();
    await small.page.waitForTimeout(500);
    await small.page.screenshot({ path: path.join(out, "feedback-phone.png") });

    const html = await page$();
    const [row] = rowsOf(html, mark);
    check("the page tells the story of the visit", Boolean(row) && /added a clip/.test(row) && /edited/.test(row) && /got the video/.test(row), row);
    check("and how much was done", /<small>[6-9] changes/.test(row ?? ""), row);
    check("it knows a phone inside Instagram", /iphone<br><small>inside instagram/.test(rowsOf(html, `${mark}p`)[0] ?? ""), rowsOf(html, `${mark}p`));
    check("feedback is shown, and nothing in it is run as a page", html.includes(`&#60;b&#62;${mark}&#60;/b&#62;`) && !html.includes(`<b>${mark}</b>`) && html.includes("https://instagram.com/p/abc"));
    const ids = [...html.matchAll(/name="id" value="(\d+)"/g)].map((m) => Number(m[1]));
    const id = Math.max(...ids);
    const project = await fetch(`${relay}/stats/project/${id}`, { headers: key });
    check("the project can be downloaded, with the password only", project.status === 200 && (await project.text()) === letter.project && (await fetch(`${relay}/stats/project/${id}`)).status === 401);
    const act = (origin: string) => fetch(`${relay}/stats/letter?days=1`, { method: "POST", redirect: "manual", headers: { ...key, Origin: origin, "Content-Type": "application/x-www-form-urlencoded" }, body: `id=${id}&action=delete` }).then((r) => r.status);
    check("another website cannot delete feedback", (await act("https://evil.example")) === 403);

    const seen = await browser.newContext({ viewport: { width: 1100, height: 900 }, extraHTTPHeaders: key });
    const view = await seen.newPage();
    await view.goto(`${relay}/stats?days=1`);
    check("the page is readable on a phone", await (async () => {
      await view.setViewportSize({ width: 390, height: 800 });
      const wide = await view.evaluate(() => document.documentElement.scrollWidth);
      await view.setViewportSize({ width: 1100, height: 900 });
      return wide <= 390;
    })());
    await view.screenshot({ path: path.join(out, "stats.png"), fullPage: true });
    await view.locator(".letter").first().getByRole("button", { name: "Delete" }).click();
    await view.waitForURL(/stats\?days=1/);
    check("the team can delete feedback", !(await page$()).includes(`&#60;b&#62;${mark}`));
  } finally {
    await browser.close();
  }
  console.log(failures ? `${failures} failed` : "all ok");
  process.exitCode = failures ? 1 : 0;
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
