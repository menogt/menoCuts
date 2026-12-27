/**
 * "ui-card" looks for videos in which somebody talks: things a person could have drawn, taped or stamped onto the
 * picture. Ink, paper and one accent colour, square corners. Sizes are px at 720p, 0,0 is the middle of the card.
 */
import { back, clamp01, heavy, inkOn, inOut, out3, shrinkToFit, UI, wrap, type Scene } from "./cardKit";
import type { UiCardLook } from "./types";

const INK = "#0a0a0c";
const PAPER = "#eceeed";
const HAND = "'Caveat Brush', 'Segoe Print', cursive";
const hand = (px: number) => `400 ${px}px ${HAND}`;

type Ctx = CanvasRenderingContext2D;
type Point = [number, number];

/** Always the same "random" number for the same place, so that a drawing does not flicker */
const chance = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const seedOf = (text: string) => [...text].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 9973, 7);

/** A line drawn by hand up to `share` of its way: a little uneven, with a dry edge */
function sketch(ctx: Ctx, points: Point[], share: number, width: number, color: string): void {
  if (share <= 0 || points.length < 2) return;
  const last = (points.length - 1) * clamp01(share);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = ctx.lineJoin = "round";
  for (const [pass, size] of [[0, 1], [1, 0.45]]) {
    ctx.lineWidth = width * size;
    ctx.globalAlpha *= pass ? 0.7 : 1;
    const off = pass ? width * 0.42 : 0;
    ctx.beginPath();
    for (let i = 0; i <= Math.ceil(last); i++) {
      const at = Math.min(i, last);
      const [a, b] = [points[Math.floor(at)], points[Math.min(points.length - 1, Math.floor(at) + 1)]];
      const t = at - Math.floor(at);
      ctx.lineTo(a[0] + (b[0] - a[0]) * t + off * (chance(i + pass * 50) - 0.3), a[1] + (b[1] - a[1]) * t + off * (chance(i + 9) - 0.2));
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Points along a line that is not quite straight */
function stroke(from: Point, to: Point, sway: number, seed: number, count = 14): Point[] {
  return Array.from({ length: count + 1 }, (_, i): Point => {
    const t = i / count;
    const off = (chance(seed + i) - 0.5) * sway * 0.5 + Math.sin(t * Math.PI) * sway * (chance(seed) - 0.5);
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t + off];
  });
}

const tick = (x: number, y: number, size: number): Point[] => [[x - size * 0.5, y], [x - size * 0.3, y + size * 0.2], [x - size * 0.12, y + size * 0.42], [x + size * 0.15, y - size * 0.05], [x + size * 0.42, y - size * 0.45], [x + size * 0.7, y - size * 0.8]];

function sheet(ctx: Ctx, x: number, y: number, w: number, h: number, color = PAPER): void {
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.42)";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.fill();
  ctx.restore();
}

/** A strip with torn ends */
function strip(ctx: Ctx, x: number, y: number, w: number, h: number, color: string, seed: number): void {
  const teeth = 7;
  ctx.beginPath();
  for (let i = 0; i <= teeth; i++) ctx.lineTo(x + chance(seed + i) * 9 * (i % 2 ? 1 : 0.35), y + (h * i) / teeth);
  for (let i = teeth; i >= 0; i--) ctx.lineTo(x + w - chance(seed + 40 + i) * 9 * (i % 2 ? 1 : 0.35), y + (h * i) / teeth);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

const middle = (ctx: Ctx, align: CanvasTextAlign = "center") => {
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
};

/** One huge word whose letters rise one after another. Made to stand behind a head, so it is tall */
function drawWord({ ctx, st, sec, room }: Scene): void {
  const text = st.labelText;
  const size = shrinkToFit(ctx, [text], heavy, 230, room * 1.04);
  const tall = Math.min(1.7, Math.max(1.15, 190 / size));
  ctx.font = heavy(size);
  middle(ctx, "left");
  ctx.scale(1, tall);
  ctx.fillStyle = st.colorHex ?? PAPER;
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 24;
  let x = -ctx.measureText(text).width / 2;
  const alpha = ctx.globalAlpha;
  for (const [i, letter] of [...text].entries()) {
    const t = clamp01((sec - i * Math.min(0.035, 0.25 / text.length)) / 0.3);
    if (t > 0) {
      ctx.globalAlpha = alpha * clamp01(t * 3);
      ctx.fillText(letter, x, (1 - back(t)) * size * 0.42);
    }
    x += ctx.measureText(letter).width;
  }
}

/** Written by hand with a thick crayon, then underlined */
function drawCrayon({ ctx, st, sec, room, accent }: Scene): void {
  const lines = st.labelText.split("\n");
  const size = shrinkToFit(ctx, lines, hand, 104, room);
  ctx.font = hand(size);
  middle(ctx, "left");
  const seed = seedOf(st.labelText);
  const letters = lines.join("").length;
  const pace = Math.min(0.05, 0.7 / Math.max(1, letters));
  let n = 0;
  const alpha = ctx.globalAlpha;
  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 10;
  let wide = 0;
  for (const [row, line] of lines.entries()) {
    const width = ctx.measureText(line).width;
    wide = Math.max(wide, width);
    let x = -width / 2;
    const y = (row - (lines.length - 1) / 2) * size * 0.92;
    for (const letter of line) {
      const t = clamp01((sec - n * pace) / 0.1);
      const step = ctx.measureText(letter).width;
      if (t > 0) {
        ctx.save();
        ctx.globalAlpha = alpha * t;
        ctx.translate(x + step / 2, y + (chance(seed + n) - 0.5) * size * 0.07);
        ctx.rotate((chance(seed + n + 60) - 0.5) * 0.12);
        ctx.fillStyle = accent;
        ctx.fillText(letter, -step / 2, 0);
        ctx.restore();
      }
      x += step;
      n++;
    }
  }
  const under = (sec - letters * pace - 0.05) / 0.22;
  const y = (lines.length / 2) * size * 0.92 + size * 0.02;
  sketch(ctx, stroke([-wide * 0.48, y + 4], [wide * 0.5, y - 6], 12, seed), under, size * 0.075, accent);
}

/** The first line gets struck through, then the second one takes its place under it */
function drawStrike({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const [first, second] = ui.lines?.length ? ui.lines : [{ text: st.labelText, at: 0 }];
  const size = shrinkToFit(ctx, [first.text], heavy, 92, room);
  const cut = first.done ?? (second ? second.at - 0.3 : life * 0.4);
  const struck = clamp01((sec - cut) / 0.18);
  const y = second ? -size * 0.6 : 0;
  middle(ctx);
  ctx.save();
  const came = back((sec - first.at) / 0.26);
  ctx.translate(0, y);
  ctx.scale(came, came);
  ctx.font = heavy(size);
  const wide = ctx.measureText(first.text).width;
  ctx.globalAlpha *= 1 - 0.45 * struck;
  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = 18;
  ctx.fillStyle = PAPER;
  ctx.fillText(first.text, 0, 0);
  ctx.restore();
  sketch(ctx, stroke([-wide / 2 - 14, y + 8], [wide / 2 + 16, y - 6], 16, seedOf(first.text)), struck, size * 0.13, accent);
  if (!second || sec < second.at) return;
  const big = shrinkToFit(ctx, [second.text], heavy, 116, room);
  const pop = back((sec - second.at) / 0.28);
  ctx.save();
  ctx.translate(0, size * 0.1 + big * 0.55);
  ctx.scale(pop, pop);
  ctx.font = heavy(big);
  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = 18;
  ctx.fillStyle = accent;
  ctx.fillText(second.text, 0, 0);
  ctx.restore();
}

/** A strip of tape with words on it, slapped on */
function drawTape({ ctx, st, sec, room }: Scene): void {
  const size = shrinkToFit(ctx, [st.labelText], heavy, 50, room - 50);
  ctx.font = heavy(size);
  const [w, h] = [ctx.measureText(st.labelText).width + size * 1.1, size * 1.62];
  const t = out3(sec / 0.16);
  ctx.globalAlpha *= clamp01(sec / 0.05);
  ctx.scale(1.35 - 0.35 * t, 1.35 - 0.35 * t);
  const color = st.colorHex ?? PAPER;
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 6;
  strip(ctx, -w / 2, -h / 2, w, h, color, seedOf(st.labelText));
  ctx.restore();
  middle(ctx);
  ctx.fillStyle = inkOn(color) === "#ffffff" ? PAPER : INK;
  ctx.fillText(st.labelText, 0, size * 0.05);
}

/** Comes down hard and shakes once */
function drawStamp({ ctx, st, sec, room, accent }: Scene): void {
  const text = st.labelText.toUpperCase();
  const size = shrinkToFit(ctx, [text], heavy, 84, room - 70);
  ctx.font = heavy(size);
  const [w, h] = [ctx.measureText(text).width + size * 0.8, size * 1.5];
  const t = clamp01(sec / 0.1);
  const after = Math.max(0, sec - 0.1);
  const scale = 1 + 1.5 * (1 - t) * (1 - t) - 0.06 * Math.exp(-after * 20) * (t < 1 ? 0 : 1);
  ctx.globalAlpha *= clamp01(sec / 0.06) * 0.95;
  ctx.translate(after > 0 ? 7 * Math.exp(-after * 16) * Math.sin(after * 90) : 0, 0);
  ctx.scale(scale, scale);
  ctx.strokeStyle = ctx.fillStyle = accent;
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 8;
  ctx.lineWidth = size * 0.1;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.lineWidth = size * 0.025;
  ctx.strokeRect(-w / 2 + size * 0.13, -h / 2 + size * 0.13, w - size * 0.26, h - size * 0.26);
  middle(ctx);
  ctx.fillText(text, 0, size * 0.05);
}

/** Lines in solid boxes that wipe in. *Words between stars* stand on the accent colour */
function drawTitle({ ctx, st, ui, sec, room, accent }: Scene): void {
  const lines = ui.lines?.length ? ui.lines : wrap(sized(ctx, `800 52px ${UI}`), st.labelText, Math.min(room, 560) - 40).map((text, i) => ({ text, at: i * 0.1 }));
  const font = (px: number) => `800 ${px}px ${UI}`;
  const clean = lines.map((l) => l.text.replaceAll("*", ""));
  const size = shrinkToFit(ctx, clean, font, 56, room - 40);
  ctx.font = font(size);
  const [high, pad] = [size * 1.34, size * 0.34];
  middle(ctx, "left");
  const light = ui.theme === "light";
  for (const [i, { text, at }] of lines.entries()) {
    const t = out3((sec - at) / 0.3);
    if (t <= 0) continue;
    const wide = ctx.measureText(clean[i]).width + pad * 2;
    const [left, top] = [-wide / 2, (i - lines.length / 2) * high];
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top - 1, wide * t, high + 2);
    ctx.clip();
    ctx.fillStyle = light ? PAPER : INK;
    ctx.fillRect(left, top, wide, high + 1);
    let x = left + pad;
    for (const [n, part] of text.split("*").entries()) {
      const w = ctx.measureText(part).width;
      if (n % 2 && part) {
        ctx.fillStyle = accent;
        ctx.fillRect(x - size * 0.12, top + size * 0.1, w + size * 0.24, high - size * 0.2);
        ctx.fillStyle = inkOn(accent);
      } else ctx.fillStyle = light ? INK : PAPER;
      ctx.fillText(part, x, top + high / 2 + size * 0.03);
      x += w;
    }
    ctx.restore();
  }
}

const sized = (ctx: Ctx, font: string) => {
  ctx.font = font;
  return ctx;
};

/** A sheet of paper taped to the picture. Every line comes when it is said and gets its tick */
function drawChecklist({ ctx, st, ui, sec, room, accent }: Scene): void {
  const items = ui.lines ?? [];
  const font = (px: number) => `600 ${px}px ${UI}`;
  const w = Math.min(ui.width ?? 470, room);
  const size = shrinkToFit(ctx, items.map((l) => l.text), font, 35, w - 110);
  const [row, head] = [size * 1.62, st.labelText ? 74 : 24];
  const h = head + items.length * row + 22;
  const t = back(sec / 0.34);
  ctx.globalAlpha *= clamp01(sec / 0.1);
  ctx.translate(0, (1 - t) * 60);
  ctx.rotate(-0.018 - (1 - t) * 0.05);
  sheet(ctx, -w / 2, -h / 2, w, h);
  ctx.save();
  ctx.translate(0, -h / 2);
  ctx.rotate(0.05);
  ctx.globalAlpha *= 0.88;
  strip(ctx, -58, -17, 116, 34, "#d2cdb8", 3);
  ctx.restore();
  middle(ctx, "left");
  if (st.labelText) {
    ctx.font = heavy(shrinkToFit(ctx, [st.labelText], heavy, 30, w - 56));
    ctx.fillStyle = INK;
    ctx.fillText(st.labelText, -w / 2 + 28, -h / 2 + 46);
  }
  for (const [i, { text, at, done = at + 0.35 }] of items.entries()) {
    const here = out3((sec - at) / 0.22);
    const y = -h / 2 + head + (i + 0.5) * row;
    ctx.save();
    ctx.globalAlpha *= 0.16 + 0.84 * here;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.6;
    ctx.strokeRect(-w / 2 + 30, y - size * 0.36, size * 0.72, size * 0.72);
    ctx.globalAlpha *= here;
    ctx.font = font(size);
    ctx.fillStyle = INK;
    ctx.fillText(text, -w / 2 + 30 + size * 1.15 + (1 - here) * 16, y + 1);
    ctx.restore();
    sketch(ctx, tick(-w / 2 + 30 + size * 0.34, y, size * 0.85), (sec - done) / 0.18, size * 0.16, accent);
  }
}

/** Messages that come in one under the other. A line that starts with ">" is one's own */
function drawMessages({ ctx, st, ui, sec, room, accent }: Scene): void {
  const all = ui.lines?.length ? ui.lines : [{ text: st.labelText, at: 0 }];
  const w = Math.min(room, 500);
  ctx.font = `600 29px ${UI}`;
  const blocks = all.map(({ text, at }) => {
    const own = text.startsWith(">");
    const rows = wrap(ctx, own ? text.slice(1).trim() : text, w * 0.74);
    return { own, at, rows, high: rows.length * 36 + 26, wide: Math.max(...rows.map((r) => ctx.measureText(r).width)) + 38 };
  });
  const total = blocks.reduce((sum, b) => sum + b.high + 11, -11);
  let y = -total / 2;
  middle(ctx, "left");
  for (const { own, at, rows, high, wide } of blocks) {
    const t = clamp01((sec - at) / 0.26);
    if (t > 0) {
      ctx.save();
      const x = own ? w / 2 : -w / 2;
      ctx.translate(x, y + high);
      ctx.scale(0.6 + 0.4 * back(t), 0.6 + 0.4 * back(t));
      ctx.globalAlpha *= clamp01(t * 3);
      const left = own ? -wide : 0;
      ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
      ctx.shadowBlur = 20;
      ctx.shadowOffsetY = 8;
      ctx.fillStyle = own ? accent : PAPER;
      ctx.beginPath();
      // The corner next to the sender stays sharp
      ctx.roundRect(left, -high, wide, high, own ? [16, 16, 2, 16] : [16, 16, 16, 2]);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.fillStyle = own ? inkOn(accent) : INK;
      rows.forEach((row, i) => ctx.fillText(row, left + 19, -high + 13 + 18 + i * 36));
      ctx.restore();
    }
    y += high + 11;
  }
}

/** A line that draws itself over squared paper, with its number at the tip */
function drawChart({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const values = ui.values && ui.values.length > 1 ? ui.values : [1, 2, 1.8, 3.4, 5];
  const { from = 0, to = values[values.length - 1], start = 0.25, end = Math.min(life * 0.6, 1.8), prefix = "", suffix = "" } = ui.count ?? {};
  const [w, h] = [Math.min(ui.width ?? 500, room), 290];
  const t = back(sec / 0.32);
  ctx.globalAlpha *= clamp01(sec / 0.1);
  ctx.translate(0, (1 - t) * 50);
  sheet(ctx, -w / 2, -h / 2, w, h);
  ctx.strokeStyle = "rgba(10, 10, 12, 0.1)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = -w / 2 + 25; x < w / 2; x += 25) ctx.rect(x, -h / 2, 0, h);
  for (let y = -h / 2 + 25; y < h / 2; y += 25) ctx.rect(-w / 2, y, w, 0);
  ctx.stroke();
  const [low, high] = [Math.min(...values, 0), Math.max(...values)];
  const place = (i: number): Point => [-w / 2 + 34 + (i / (values.length - 1)) * (w - 100), h / 2 - 32 - ((values[i] - low) / Math.max(1e-6, high - low)) * (h - 135)];
  const points = values.flatMap((_, i): Point[] => {
    if (i === values.length - 1) return [place(i)];
    const [a, b] = [place(i), place(i + 1)];
    return Array.from({ length: 6 }, (_, n): Point => [a[0] + ((b[0] - a[0]) * n) / 6, a[1] + ((b[1] - a[1]) * n) / 6 + (chance(i * 6 + n) - 0.5) * 2.5]);
  });
  const share = inOut(clamp01((sec - start) / Math.max(0.01, end - start)));
  sketch(ctx, points, share, 8, accent);
  const tip = points[Math.round(share * (points.length - 1))];
  if (share > 0) {
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 9 + (share >= 1 ? 5 * Math.exp(-(sec - end) * 6) : 0), 0, 7);
    ctx.fill();
  }
  middle(ctx, "left");
  ctx.fillStyle = INK;
  const number = `${prefix}${Math.round(from + (to - from) * share).toLocaleString("en-US")}${suffix}`;
  ctx.font = heavy(shrinkToFit(ctx, [`${prefix}${Math.round(to).toLocaleString("en-US")}${suffix}`], heavy, 62, w * 0.6));
  ctx.fillText(number, -w / 2 + 28, -h / 2 + 54);
  if (!st.labelText) return;
  ctx.font = `600 ${shrinkToFit(ctx, [st.labelText], (px) => `600 ${px}px ${UI}`, 23, w - 60)}px ${UI}`;
  ctx.fillStyle = "rgba(10, 10, 12, 0.62)";
  ctx.fillText(st.labelText, -w / 2 + 30, -h / 2 + 98);
}

/** Two sides: the first is crossed out when the second comes */
function drawVersus({ ctx, ui, sec, room, accent }: Scene): void {
  const [a, b] = ui.lines ?? [];
  if (!a || !b) return;
  const total = Math.min(room, 620);
  const [w, gap, h] = [(total - 14) / 2, 14, 210];
  const side = (text: string, at: number, x: number, color: string, ink: string, from: number) => {
    const t = out3((sec - at) / 0.28);
    if (t <= 0) return;
    ctx.save();
    ctx.globalAlpha *= clamp01(t * 2);
    ctx.translate(x + from * (1 - t) * 90, 0);
    sheet(ctx, 0, -h / 2, w, h, color);
    const font = (px: number) => `800 ${px}px ${UI}`;
    const size = shrinkToFit(ctx, text.split(" "), font, 40, w - 36);
    ctx.font = font(size);
    const rows = wrap(ctx, text, w - 34);
    middle(ctx);
    ctx.fillStyle = ink;
    rows.forEach((row, i) => ctx.fillText(row, w / 2, (i - (rows.length - 1) / 2) * size * 1.12));
    ctx.restore();
  };
  side(a.text, a.at, -total / 2, PAPER, INK, -1);
  side(b.text, b.at, -total / 2 + w + gap, accent, inkOn(accent), 1);
  const crossed = (sec - (a.done ?? b.at + 0.1)) / 0.14;
  sketch(ctx, stroke([-total / 2 + 24, -h / 2 + 30], [-total / 2 + w - 22, h / 2 - 28], 8, 4), crossed, 9, INK);
  sketch(ctx, stroke([-total / 2 + w - 26, -h / 2 + 26], [-total / 2 + 26, h / 2 - 32], 8, 8), crossed - 1, 9, INK);
}

/** The comment field of an app: a word gets typed and sent */
function drawComment({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const text = st.labelText;
  const w = Math.min(room, 500);
  const [start, stop] = ui.type ?? [0.35, Math.min(life * 0.55, 0.35 + text.length * 0.09)];
  const press = ui.press ?? stop + 0.25;
  const typed = Math.round(text.length * clamp01((sec - start) / Math.max(0.01, stop - start)));
  const sent = sec - press;
  const come = out3(sec / 0.28);
  ctx.globalAlpha *= come;
  ctx.translate(0, (1 - come) * 40);
  const field = (y: number, write: (x: number, y: number) => void) => {
    sheet(ctx, -w / 2, y - 38, w, 76, "#ffffff");
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(-w / 2 + 40, y, 20, 0, 7);
    ctx.fill();
    write(-w / 2 + 76, y);
  };
  middle(ctx, "left");
  if (sent > 0) {
    const up = back(sent / 0.3);
    ctx.save();
    ctx.globalAlpha *= clamp01(sent / 0.12);
    field(-92 * up, (x, y) => {
      ctx.fillStyle = INK;
      ctx.font = `800 30px ${UI}`;
      ctx.fillText(text, x, y - 9, w - 100);
      ctx.fillStyle = "rgba(10, 10, 12, 0.5)";
      ctx.font = `500 18px ${UI}`;
      ctx.fillText("just now", x, y + 18);
    });
    ctx.restore();
  }
  field(0, (x, y) => {
    const shown = sent > 0 ? "" : text.slice(0, typed);
    ctx.font = `600 28px ${UI}`;
    ctx.fillStyle = shown ? INK : "rgba(10, 10, 12, 0.42)";
    ctx.fillText(shown || ui.footer || "Add a comment...", x, y + 1, w - 170);
    if (shown && (sec * 2.2) % 1 < 0.6) ctx.fillRect(x + Math.min(w - 170, ctx.measureText(shown).width) + 3, y - 16, 3, 32);
    const push = Math.abs(sent) < 0.09 ? 0.85 : 1;
    ctx.font = `800 ${24 * push}px ${UI}`;
    ctx.fillStyle = typed ? accent : "rgba(10, 10, 12, 0.3)";
    middle(ctx, "right");
    ctx.fillText("Post", w / 2 - 24, y + 1);
    middle(ctx, "left");
  });
}

/** A name with its Follow button, and a hand that presses it */
function drawFollow({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const press = ui.press ?? Math.min(1.1, life * 0.5);
  const t = back(sec / 0.32);
  ctx.globalAlpha *= clamp01(sec / 0.1);
  ctx.translate(0, (1 - t) * 40);
  const button = 170;
  const name = shrinkToFit(ctx, [st.labelText || " "], (px) => `800 ${px}px ${UI}`, 32, Math.min(room, 560) - button - 130);
  ctx.font = `800 ${name}px ${UI}`;
  const w = ctx.measureText(st.labelText).width + button + 126;
  sheet(ctx, -w / 2, -45, w, 90);
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(-w / 2 + 46, 0, 25, 0, 7);
  ctx.fill();
  middle(ctx);
  ctx.fillStyle = PAPER;
  ctx.font = heavy(24);
  ctx.fillText((st.labelText.replace(/^@/, "")[0] ?? "").toUpperCase(), -w / 2 + 46, 1);
  middle(ctx, "left");
  ctx.fillStyle = INK;
  ctx.font = `800 ${name}px ${UI}`;
  ctx.fillText(st.labelText, -w / 2 + 86, 1);
  const done = sec >= press;
  const push = 1 - 0.12 * Math.exp(-Math.pow((sec - press) / 0.06, 2));
  ctx.save();
  ctx.translate(w / 2 - 20 - button / 2, 0);
  ctx.scale(push, push);
  ctx.fillStyle = done ? INK : accent;
  ctx.beginPath();
  ctx.roundRect(-button / 2, -28, button, 56, 4);
  ctx.fill();
  middle(ctx);
  ctx.font = `800 25px ${UI}`;
  ctx.fillStyle = done ? PAPER : inkOn(accent);
  ctx.fillText(done ? "Following" : "Follow", 0, 1);
  ctx.restore();
  // The hand comes from below, presses and goes again
  const way = sec < press ? 1 - inOut(clamp01((sec - press + 0.6) / 0.55)) : inOut(clamp01((sec - press - 0.25) / 0.5));
  ctx.globalAlpha *= 1 - way * way;
  ctx.translate(w / 2 - 62, 12 + way * 120);
  ctx.beginPath();
  for (const [x, y] of [[0, 0], [0, 38], [9.5, 29.5], [16.5, 45], [23, 42], [16, 27], [29, 27]]) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = INK;
  ctx.fill();
}

/** A printed picture that falls onto the video, with a line written under it */
function drawPhoto({ ctx, st, ui, sec, room, picture }: Scene): void {
  const w = Math.min(ui.width ?? 400, room);
  const ratio = picture ? picture.naturalHeight / Math.max(1, picture.naturalWidth) : 0.66;
  const inside = w - 28;
  const high = Math.min(inside * ratio, 520);
  const foot = st.labelText ? 66 : 14;
  const h = high + 14 + foot;
  const t = back(sec / 0.36);
  ctx.globalAlpha *= clamp01(sec / 0.08);
  ctx.translate(0, (t - 1) * 150);
  ctx.rotate((1 - t) * 0.16);
  ctx.scale(1.18 - 0.18 * t, 1.18 - 0.18 * t);
  sheet(ctx, -w / 2, -h / 2, w, h, "#fbfbf9");
  if (picture) ctx.drawImage(picture, -inside / 2, -h / 2 + 14, inside, high);
  else {
    ctx.fillStyle = "rgba(10, 10, 12, 0.12)";
    ctx.fillRect(-inside / 2, -h / 2 + 14, inside, high);
  }
  if (!st.labelText) return;
  ctx.font = hand(shrinkToFit(ctx, [st.labelText], hand, 40, inside - 20));
  middle(ctx);
  ctx.fillStyle = INK;
  ctx.fillText(st.labelText, 0, h / 2 - 34);
}

/** 3, 2, 1 with a circle that closes round each number */
function drawCountdown({ ctx, ui, sec, life, accent }: Scene): void {
  const from = Math.max(1, Math.round(ui.count?.from ?? 3));
  const each = life / from;
  const n = Math.min(from - 1, Math.floor(sec / each));
  const t = sec - n * each;
  const size = 1.45 - 0.45 * out3(t / 0.18);
  middle(ctx);
  ctx.save();
  ctx.scale(size, size);
  ctx.font = heavy(170);
  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 20;
  ctx.fillStyle = PAPER;
  ctx.fillText(String(from - n), 0, 8);
  ctx.restore();
  sketch(ctx, ring(140, 140, n * 17 + 3, 1), clamp01(t / (each * 0.85)), 11, accent);
}

/** Names on tags with a line that runs from one to the next */
function drawNames({ ctx, ui, sec, room, accent }: Scene): void {
  const items = ui.lines ?? [];
  if (!items.length) return;
  const font = (px: number) => `800 ${px}px ${UI}`;
  // Side by side while they fit, otherwise under each other
  ctx.font = font(36);
  const widths = items.map((l) => ctx.measureText(l.text).width + 52);
  const wide = widths.reduce((sum, w) => sum + w + 54, -54);
  const beside = wide <= room;
  let x = -wide / 2;
  const spots = items.map((_, i): Point => {
    if (!beside) return [0, (i - (items.length - 1) / 2) * 122];
    const spot: Point = [x + widths[i] / 2, 0];
    x += widths[i] + 54;
    return spot;
  });
  for (let i = 1; i < items.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const [from, to]: [Point, Point] = beside ? [[a[0] + widths[i - 1] / 2 + 5, 0], [b[0] - widths[i] / 2 - 5, 0]] : [[0, a[1] + 39], [0, b[1] - 39]];
    sketch(ctx, Array.from({ length: 5 }, (_, n): Point => [from[0] + ((to[0] - from[0]) * n) / 4, from[1] + ((to[1] - from[1]) * n) / 4]), (sec - items[i].at + 0.05) / 0.2, 8, accent);
  }
  middle(ctx);
  for (const [i, { text, at }] of items.entries()) {
    const t = back((sec - at) / 0.28);
    if (sec < at) continue;
    ctx.save();
    ctx.translate(...spots[i]);
    ctx.scale(t, t);
    const last = i === items.length - 1;
    sheet(ctx, -widths[i] / 2, -37, widths[i], 74, last ? accent : PAPER);
    ctx.font = font(36);
    ctx.fillStyle = last ? inkOn(accent) : INK;
    ctx.fillText(text, 0, 2);
    ctx.restore();
  }
}

/** A round line that passes its own start, as a hand draws it */
const ring = (rx: number, ry: number, seed: number, turns = 1.12): Point[] =>
  Array.from({ length: 49 }, (_, i): Point => {
    const a = -2.1 + (i / 48) * Math.PI * 2 * turns;
    const r = 1 + 0.05 * Math.sin(a * 2 + seed) + (i / 48) * 0.05;
    return [Math.cos(a) * rx * r, Math.sin(a) * ry * r];
  });

function drawCircle({ ctx, st, ui, sec, frame, accent }: Scene): void {
  const [w, h] = ui.size ?? [40, 30];
  const [rx, ry] = [(frame[0] * w) / 200, (frame[1] * h) / 200];
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 8;
  sketch(ctx, ring(rx, ry, seedOf(st.labelText)), sec / 0.42, 10, accent);
  if (!st.labelText || sec < 0.35) return;
  // Written above the circle, with an arrow down to it
  const size = shrinkToFit(ctx, [st.labelText], hand, 62, frame[0] * 0.8);
  ctx.font = hand(size);
  middle(ctx);
  ctx.save();
  ctx.globalAlpha *= clamp01((sec - 0.35) / 0.12);
  ctx.fillStyle = accent;
  ctx.fillText(st.labelText, 0, -ry - 74);
  ctx.restore();
  const tip: Point = [6, -ry - 6];
  sketch(ctx, stroke([-4, -ry - 44], tip, 4, 5, 6), (sec - 0.45) / 0.12, 7, accent);
  sketch(ctx, [[tip[0] - 13, tip[1] - 15], tip, [tip[0] + 14, tip[1] - 14]], (sec - 0.55) / 0.08, 7, accent);
}

/** Corners that snap round something */
function drawBrackets({ ctx, st, ui, sec, frame, accent }: Scene): void {
  const [w, h] = ui.size ?? [40, 30];
  const t = out3(sec / 0.22);
  const [x, y] = [((frame[0] * w) / 200) * (1.5 - 0.5 * t), ((frame[1] * h) / 200) * (1.5 - 0.5 * t)];
  const arm = Math.min(x, y) * 0.34;
  ctx.globalAlpha *= clamp01(sec / 0.08);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 6;
  ctx.lineCap = "butt";
  ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
  ctx.shadowBlur = 8;
  ctx.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    ctx.moveTo(sx * (x - arm), sy * y);
    ctx.lineTo(sx * x, sy * y);
    ctx.lineTo(sx * x, sy * (y - arm));
  }
  ctx.stroke();
  if (!st.labelText) return;
  ctx.shadowBlur = 0;
  ctx.font = `800 23px ${UI}`;
  middle(ctx, "left");
  const shown = st.labelText.slice(0, Math.floor((sec - 0.18) * 40));
  if (!shown) return;
  ctx.fillStyle = accent;
  ctx.fillRect(-x - 3, -y - 46, ctx.measureText(shown).width + 24, 36);
  ctx.fillStyle = inkOn(accent);
  ctx.fillText(shown, -x + 9, -y - 27);
}

export const TALK_LOOKS = {
  word: drawWord, crayon: drawCrayon, strike: drawStrike, tape: drawTape, stamp: drawStamp, title: drawTitle, checklist: drawChecklist, messages: drawMessages, chart: drawChart,
  versus: drawVersus, comment: drawComment, follow: drawFollow, photo: drawPhoto, countdown: drawCountdown, names: drawNames, circle: drawCircle, brackets: drawBrackets,
} satisfies Partial<Record<UiCardLook, (scene: Scene) => void>>;
