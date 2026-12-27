/** Captions for people who talk to the camera. Every word comes when it is said, keywords stand out */
import { back, clamp01, heavy, out3, UI } from "./cardKit";
import type { KineticCaptionClip } from "./types";

const [INK, PAPER, RED] = ["#0a0a0c", "#ffffff", "#ff2d2e"];
const SERIF = "'Cormorant Garamond', Georgia, serif";

type TalkStyle = "talk-clean" | "talk-bold" | "talk-bar";

export function drawTalkCaption(ctx: CanvasRenderingContext2D, clip: KineticCaptionClip, style: TalkStyle, timeUs: number, width: number, height: number): void {
  const room = width * (style === "talk-bar" ? 0.8 : 0.86);
  const shown = clip.words.map((w) => ({ ...w, text: style === "talk-bold" ? w.text.toUpperCase().replace(/[.,;:]+$/, "") : w.text }));
  const fontOf = (accent: boolean | undefined, px: number) =>
    style === "talk-bold" ? heavy(px) : accent && style === "talk-clean" ? `italic 700 ${px * 1.24}px ${SERIF}` : `700 ${px}px ${UI}`;
  const measure = (px: number) =>
    shown.map((w) => {
      ctx.font = fontOf(w.accent, px);
      return ctx.measureText(w.text).width;
    });
  // An upright frame is narrow: two lines at most, then smaller
  let px = clip.fontSizePx * Math.min(height / 720, width / 600) * (style === "talk-bold" ? 1.35 : 1);
  let widths = measure(px);
  let rows: number[][] = [];
  for (let tries = 0; tries < 8; tries++) {
    const space = px * 0.27;
    rows = [[]];
    let used = 0;
    widths.forEach((w, i) => {
      if (used && used + space + w > room) {
        rows.push([]);
        used = 0;
      }
      rows[rows.length - 1].push(i);
      used += (used ? space : 0) + w;
    });
    if (rows.length <= 2 && Math.max(...widths) <= room) break;
    px *= 0.88;
    widths = measure(px);
  }
  const space = px * 0.27;
  const step = px * (style === "talk-bold" ? 1.08 : 1.24);
  const [cx, cy] = [((clip.xPercent ?? 50) / 100) * width, (clip.yPercent / 100) * height];
  const top = cy - ((rows.length - 1) * step) / 2;
  const leave = clamp01((clip.startUs + clip.durationUs - timeUs) / 90_000);

  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const [r, row] of rows.entries()) {
    const wide = row.reduce((sum, i) => sum + widths[i] + space, -space);
    let x = cx - wide / 2;
    const y = top + r * step;
    if (style === "talk-bar") {
      // The bar is there from the first word on, so it does not jump
      const open = out3((timeUs - clip.startUs) / 140_000);
      const pad = px * 0.42;
      ctx.globalAlpha = leave;
      ctx.fillStyle = INK;
      ctx.fillRect(x - pad, y - step / 2, (wide + pad * 2) * open, step + 1);
    }
    for (const i of row) {
      const word = shown[i];
      const age = (timeUs - word.startUs + 40_000) / 1e6;
      const next = shown[i + 1]?.startUs ?? clip.startUs + clip.durationUs;
      const speaking = timeUs >= word.startUs - 40_000 && timeUs < next - 40_000;
      const t = clamp01(age / (style === "talk-bold" ? 0.16 : 0.13));
      if (age > 0) {
        ctx.save();
        ctx.globalAlpha = leave * clamp01(t * 2.2);
        ctx.font = fontOf(word.accent, px);
        if (style === "talk-bold") {
          const size = 0.72 + 0.28 * back(t);
          ctx.translate(x + widths[i] / 2, y);
          ctx.scale(size, size);
          ctx.lineJoin = "round";
          ctx.lineWidth = px * 0.16;
          ctx.strokeStyle = INK;
          ctx.strokeText(word.text, -widths[i] / 2, 0);
          ctx.fillStyle = word.accent ? RED : PAPER;
          ctx.fillText(word.text, -widths[i] / 2, 0);
        } else {
          if (style === "talk-clean") {
            ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
            ctx.shadowBlur = px * 0.32;
            ctx.shadowOffsetY = px * 0.04;
          }
          ctx.fillStyle = style === "talk-bar" ? (speaking || word.accent ? RED : PAPER) : word.accent ? "#ffe08a" : PAPER;
          const rise = (1 - out3(t)) * px * 0.2;
          ctx.fillText(word.text, x, y + rise + px * 0.02);
          // A second time, because one soft shadow is lost on a bright shirt
          if (style === "talk-clean") ctx.fillText(word.text, x, y + rise + px * 0.02);
        }
        ctx.restore();
      }
      x += widths[i] + space;
    }
  }
  ctx.restore();
}
