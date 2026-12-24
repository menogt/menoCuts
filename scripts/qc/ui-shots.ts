/**
 * Pictures of the editor in the states people see it in, at desktop, laptop and phone size.
 *   npx tsx scripts/qc/ui-shots.ts --out dir [--url http://localhost:3120]
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { parseArgs } from "./args";

const opts = parseArgs();
const out = path.resolve(opts.out ?? "qc-out/ui");
const url = opts.url ?? "http://localhost:3120";
mkdirSync(out, { recursive: true });

/** Buttons and fields that stick out of the window or have no name */
const problems = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) found.push(`page is ${document.documentElement.scrollWidth} wide in ${innerWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>("header button, header a, [aria-label=Player] button, [aria-label=Player] select, main button")) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const name = el.getAttribute("aria-label") || el.textContent?.trim();
      if (!name) found.push(`no name: ${el.outerHTML.slice(0, 80)}`);
      else if (el.closest("header, [aria-label=Player]") && (r.left < 0 || r.right > innerWidth + 1)) found.push(`outside: ${name}`);
    }
    return found;
  });

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const sizes = { desktop: [1600, 900], laptop: [1280, 720], phone: [390, 844] } as const;
  await Promise.all(
    Object.entries(sizes).map(async ([size, [width, height]]) => {
      const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
      page.on("pageerror", (e) => console.log(`${size} ERROR ${e.message}`));
      const shot = async (name: string) => {
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(out, `${size}-${name}.png`) });
        for (const p of await problems(page)) console.log(`${size} ${name}: ${p}`);
      };
      const phone = size === "phone";
      const pane = (name: string) => page.getByRole("navigation").getByRole("button", { name }).click();
      await page.goto(url);
      await page.waitForTimeout(1500);
      await shot("1-empty");
      if (phone) await pane("Media & FX");
      if (phone) await shot("1b-media");
      await page.getByRole("button", { name: /^Load Demo Project/ }).click();
      await page.waitForTimeout(2500);
      if (phone) await pane("Player");
      await shot("2-demo");
      await page.getByRole("button", { name: /^Video clip/ }).nth(1).click();
      if (phone) await pane("Details");
      await shot("3-clip");
      if (phone) await pane("AI Pilot");
      else await page.getByRole("button", { name: "AI Pilot" }).click();
      await shot("4-ai");
      if (phone) await pane("Player");
      if (!phone) {
        await page.locator("#ai-pilot-input").fill("Sync cuts to the beat, warm film look");
        await page.locator("#ai-pilot-input").press("Enter");
        await page.getByRole("region", { name: "AI Pilot" }).getByRole("button", { name: "Apply" }).waitFor({ timeout: 20_000 }).catch(() => console.log(`${size}: no plan came`));
        await shot("5-plan");
        await page.getByRole("tab", { name: "Inspector" }).click();
        await page.getByRole("button", { name: "Templates" }).click();
        await shot("6-templates");
        await page.keyboard.press("Escape");
        for (const tab of ["Audio", "Text", "Effects", "Transitions", "Filters", "Stickers"]) {
          await page.getByRole("tab", { name: tab, exact: true }).first().click();
          await shot(`tab-${tab.toLowerCase()}`);
        }
      }
      await page.getByRole("button", { name: "Connect AI" }).click();
      await shot("7-connect");
      await page.keyboard.press("Escape");
      await page.locator('header button[aria-haspopup="dialog"]').first().click();
      await shot("8-projects");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Export", exact: true }).first().click();
      await shot("9-export");
    })
  );
  await browser.close();
  console.log("done");
}
void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
