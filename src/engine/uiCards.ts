/**
 * "ui-card" stickers: the pieces of an app that product videos show in front of the footage. A prompt that types
 * itself, chat messages, a counting number, a headline, a badge and a mouse pointer. Sizes are px at 720p.
 */
import { stickerPose } from "./lightFx";
import type { StickerOverlay, UiCard } from "./types";

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const out3 = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const back = (t: number) => {
  const u = clamp01(t) - 1;
  return 1 + 2.4 * u * u * u + 1.4 * u * u;
};

const UI = "'Inter Tight', 'Plus Jakarta Sans', system-ui, sans-serif";
/** Wide and heavy, for numbers and headlines */
const WIDE = "Archivo, 'Inter Tight', 'Arial Black', sans-serif";
export const UI_CARD_FONTS = [`600 40px 'Inter Tight'`, `500 40px 'Inter Tight'`, `900 expanded 40px Archivo`];
const ACCENT = "#fe2f30";

const THEMES = {
  light: { box: "#ffffff", ink: "#14161c", soft: "#7d8494", line: "rgba(10, 14, 24, 0.08)", shadow: "rgba(20, 24, 40, 0.28)" },
  dark: { box: "rgba(17, 19, 26, 0.86)", ink: "#f6f7fa", soft: "#9aa2b3", line: "rgba(255, 255, 255, 0.16)", shadow: "rgba(0, 0, 0, 0.5)" },
};

const channels = (hex: string) => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.replace(/./g, "$&$&") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0);
};
const fade = (hex: string, alpha: number) => `rgba(${channels(hex).join(", ")}, ${alpha})`;
const lighter = (hex: string, t: number) => `rgb(${channels(hex).map((c) => Math.round(c + (255 - c) * t)).join(", ")})`;
const inkOn = (hex: string) => {
  const [r, g, b] = channels(hex);
  return r * 0.3 + g * 0.59 + b * 0.11 > 150 ? "#101218" : "#ffffff";
};

interface Scene {
  ctx: CanvasRenderingContext2D;
  st: StickerOverlay;
  ui: UiCard;
  sec: number;
  life: number;
  /** Room in px at 720p, so nothing is wider than an upright frame */
  room: number;
  accent: string;
  picture?: HTMLImageElement;
}

function box(ctx: CanvasRenderingContext2D, theme: (typeof THEMES)["light"], x: number, y: number, w: number, h: number, r: number): void {
  ctx.save();
  ctx.shadowColor = theme.shadow;
  ctx.shadowBlur = 44;
  ctx.shadowOffsetY = 16;
  ctx.fillStyle = theme.box;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.stroke();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1];
    if (last !== undefined && ctx.measureText(`${last} ${word}`).width <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

function drawPrompt({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const theme = THEMES[ui.theme ?? "light"];
  const width = Math.min(ui.width ?? 780, room);
  const pad = 28;
  ctx.font = `500 32px ${UI}`;
  const command = ui.command ? `${ui.command} ` : "";
  const full = command + st.labelText;
  const lines = wrap(ctx, full, width - pad * 2);
  const height = pad + lines.length * 43 + 70;
  const [left, top] = [-width / 2, -height / 2];
  const [start, stop] = ui.type ?? [0.3, Math.min(life * 0.65, 0.3 + full.length / 26)];
  const press = ui.press ?? stop + 0.25;
  // A person does not type evenly
  const share = clamp01((sec - start) / Math.max(0.01, stop - start));
  const typed = Math.round(full.length * clamp01(share + (share > 0 && share < 1 ? Math.sin(share * 23) * 0.012 : 0)));
  const sent = sec - press;

  if (sent > 0) {
    const glow = clamp01(sent / 0.12) * (1 - clamp01((sent - 0.15) / 0.9));
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 90 * glow;
    ctx.fillStyle = fade(accent, 0.9 * glow);
    ctx.beginPath();
    ctx.roundRect(left - 3, top - 3, width + 6, height + 6, 33);
    ctx.fill();
    ctx.restore();
  }
  box(ctx, theme, left, top, width, height, 30);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  let gone = 0;
  let caret: [number, number] = [left + pad, top + pad + 20];
  for (const [i, line] of lines.entries()) {
    const shown = line.slice(0, Math.max(0, typed - gone));
    const y = top + pad + 20 + i * 43;
    // The command keeps its colour in the first line only, commands are short
    const special = i === 0 ? shown.slice(0, command.length) : "";
    ctx.font = `500 32px ${UI}`;
    ctx.fillStyle = accent;
    ctx.fillText(special, left + pad, y);
    const after = left + pad + ctx.measureText(special).width;
    ctx.fillStyle = theme.ink;
    ctx.fillText(shown.slice(special.length), after, y);
    if (typed >= gone) caret = [after + ctx.measureText(shown.slice(special.length)).width + 3, y];
    gone += line.length + 1;
  }
  if (sent < 0 && (share > 0 && share < 1 ? true : Math.floor(sec * 2.4) % 2 === 0)) {
    ctx.fillStyle = accent;
    ctx.fillRect(caret[0], caret[1] - 18, 3, 36);
  }
  ctx.font = `500 19px ${UI}`;
  ctx.fillStyle = theme.soft;
  ctx.fillText(ui.footer ?? "", left + pad, top + height - 38);

  const squeeze = sent > -0.08 && sent < 0.16 ? 0.84 : 1;
  const [bx, by] = [left + width - pad - 21, top + height - 40];
  if (sent > 0 && sent < 0.6) {
    ctx.strokeStyle = fade(accent, 0.8 * (1 - sent / 0.6));
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(bx, by, 24 + 60 * out3(sent / 0.6), 0, 7);
    ctx.stroke();
  }
  ctx.fillStyle = share > 0 ? accent : fade(accent, 0.45);
  ctx.beginPath();
  ctx.arc(bx, by, 24 * squeeze, 0, 7);
  ctx.fill();
  ctx.strokeStyle = inkOn(accent);
  ctx.lineWidth = 3.4;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(bx, by + 9);
  ctx.lineTo(bx, by - 9);
  ctx.moveTo(bx - 7.5, by - 2);
  ctx.lineTo(bx, by - 9.5);
  ctx.lineTo(bx + 7.5, by - 2);
  ctx.stroke();
}

function drawChat({ ctx, st, ui, sec, room, accent }: Scene): void {
  const theme = THEMES[ui.theme ?? "dark"];
  const lines = ui.lines?.length ? ui.lines : [{ text: st.labelText, at: 0 }];
  const [size, high, gap] = [25, 54, 12];
  ctx.font = `600 ${size}px ${UI}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const come = (i: number) => (lines[i] ? out3((sec - lines[i].at) / 0.32) : 0);
  for (const [i, { text, at }] of lines.entries()) {
    const here = come(i);
    if (here <= 0) continue;
    // Every later message pushes this one up, and only the last few stay
    const above = lines.slice(i + 1).reduce((sum, _, n) => sum + come(i + 1 + n), 0);
    const old = 1 - clamp01(above - (ui.keep ?? 3) + 1);
    if (old <= 0) continue;
    const waits = /(\.\.\.|…)$/.test(text) && above === 0;
    const plain = text.replace(/(\.\.\.|…)$/, "");
    const done = /\s*✓$/.test(plain);
    const words = plain.replace(/\s*✓$/, "");
    const wide = Math.min(room, ctx.measureText(words).width + 46 + (done ? 32 : 0) + (waits ? 30 : 0) + 34);
    const y = -above * (high + gap) + (1 - here) * 34;
    ctx.save();
    ctx.globalAlpha *= here * old * (above > 0 ? 0.55 + 0.45 * (1 - clamp01(above)) : 1);
    ctx.translate(0, y);
    const grow = 0.86 + 0.14 * back((sec - at) / 0.34);
    ctx.scale(grow, grow);
    box(ctx, theme, -wide / 2, -high / 2, wide, high, 18);
    ctx.fillStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(-wide / 2 + 26, 0, 6.5, 0, 7);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = theme.ink;
    ctx.fillText(words, -wide / 2 + 46, 1, wide - 60);
    const end = wide / 2 - 34;
    if (done) {
      const drawn = out3((sec - at - 0.25) / 0.3);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3.6;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.setLineDash([32 * drawn, 100]);
      ctx.beginPath();
      ctx.moveTo(end - 9, 1);
      ctx.lineTo(end - 1, 8);
      ctx.lineTo(end + 13, -8);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (waits)
      for (let n = 0; n < 3; n++) {
        ctx.fillStyle = theme.soft;
        ctx.beginPath();
        ctx.arc(end - 10 + n * 11, 4 - 5 * Math.max(0, Math.sin(sec * 7 - n * 0.8)), 3, 0, 7);
        ctx.fill();
      }
    ctx.restore();
  }
}

/** Heavy letters that shoot in or out sideways leave a smear */
function wideText(ctx: CanvasRenderingContext2D, text: string, y: number, shift: number, smear: number): void {
  const copies = Math.max(1, Math.min(18, Math.round(Math.abs(smear) / 9)));
  const alpha = ctx.globalAlpha;
  for (let i = 0; i < copies; i++) {
    ctx.globalAlpha = copies === 1 ? alpha : (alpha * 1.7) / copies;
    ctx.fillText(text, shift + smear * (copies === 1 ? 0 : i / (copies - 1) - 0.5), y);
  }
  ctx.globalAlpha = alpha;
}

function shrinkToFit(ctx: CanvasRenderingContext2D, texts: string[], font: (px: number) => string, px: number, room: number): number {
  ctx.font = font(px);
  const widest = Math.max(1, ...texts.map((t) => ctx.measureText(t).width));
  return widest > room ? (px * room) / widest : px;
}

const heavy = (px: number) => `900 expanded ${px}px ${WIDE}`;

function drawCounter({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const { from = 0, to = 100, start = 0.1, end = Math.max(0.6, life * 0.6), prefix = "", suffix = "" } = ui.count ?? {};
  const share = clamp01((sec - start) / Math.max(0.01, end - start));
  const value = from + (to - from) * inOut(share);
  const write = (v: number) => `${prefix}${Math.round(v).toLocaleString("en-US")}${suffix}`;
  const size = shrinkToFit(ctx, [write(from), write(to)], heavy, 210, room);
  const landed = sec - end;
  const punch = 1 + (landed > 0 ? 0.13 * Math.exp(-landed * 9) * Math.cos(landed * 16) : 0);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.save();
  ctx.scale(punch, punch);
  ctx.font = heavy(size);
  const paint = ctx.createLinearGradient(0, -size * 0.4, 0, size * 0.45);
  paint.addColorStop(0, lighter(accent, 0.45));
  paint.addColorStop(1, accent);
  ctx.fillStyle = paint;
  ctx.shadowColor = fade(accent, 0.55);
  ctx.shadowBlur = 50;
  // Digits race by, so they are smeared downwards while they count fast
  const speed = share > 0 && share < 1 ? Math.min(1, Math.abs(to - from) / 40) * (1 - Math.abs(share * 2 - 1)) : 0;
  const alpha = ctx.globalAlpha;
  for (let i = 0; i < (speed > 0.1 ? 5 : 1); i++) {
    ctx.globalAlpha = speed > 0.1 ? alpha * 0.36 : alpha;
    ctx.fillText(write(value), 0, speed > 0.1 ? (i - 2) * size * 0.035 * speed : 0);
  }
  ctx.restore();
  if (!st.labelText) return;
  ctx.font = `800 expanded 27px ${WIDE}`;
  const wide = ctx.measureText(st.labelText).width + 48;
  ctx.fillStyle = lighter(accent, 0.2);
  ctx.beginPath();
  ctx.roundRect(-wide / 2, -size * 0.5 - 62, wide, 48, 15);
  ctx.fill();
  ctx.fillStyle = inkOn(accent);
  ctx.fillText(st.labelText, 0, -size * 0.5 - 37);
}

function drawHeadline({ ctx, st, ui, sec, life, room, accent }: Scene): void {
  const lines = ui.lines?.length ? ui.lines : st.labelText.split("\n").map((text, i) => ({ text, at: i * 0.12 }));
  const clean = lines.map((l) => l.text.replace(/\*/g, ""));
  const size = shrinkToFit(ctx, clean, heavy, 96, room);
  const step = size * 1.08;
  ctx.font = heavy(size);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const [i, { text, at }] of lines.entries()) {
    if (sec < at) continue;
    const side = i % 2 ? 1 : -1;
    const travel = room * 0.9;
    const arrive = (t: number) => (1 - (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp01(t)))) * travel * side;
    const depart = (t: number) => -Math.pow(clamp01(t), 3) * travel * 1.3 * side;
    const place = (t: number) => arrive((t - at) / 0.42) + depart((t - (life - 0.24)) / 0.24);
    const shift = place(sec);
    const smear = (place(sec + 1 / 100) - place(sec - 1 / 100)) * 0.9;
    const y = (i - (lines.length - 1) / 2) * step;
    // Words between stars get the accent colour
    const parts = text.split("*");
    let x = -ctx.measureText(clean[i]).width / 2;
    for (const [n, part] of parts.entries()) {
      if (n % 2) {
        const paint = ctx.createLinearGradient(x, 0, x + ctx.measureText(part).width, 0);
        paint.addColorStop(0, accent);
        paint.addColorStop(1, lighter(accent, 0.38));
        ctx.fillStyle = paint;
      } else ctx.fillStyle = ui.theme === "light" ? "#101218" : "#ffffff";
      wideText(ctx, part, y, x + shift, smear);
      x += ctx.measureText(part).width;
    }
  }
}

function drawBadge({ ctx, st, sec, accent, room }: Scene): void {
  if (!st.labelText) return;
  const font = (px: number) => `800 italic expanded ${px}px ${WIDE}`;
  const size = shrinkToFit(ctx, [st.labelText], font, 40, room - 60);
  ctx.font = font(size);
  const [wide, high] = [ctx.measureText(st.labelText).width + size * 1.3, size * 1.62];
  const pop = back(sec / 0.32);
  ctx.scale(pop, pop);
  ctx.transform(1, 0, -0.12, 1, 0, 0);
  ctx.fillStyle = accent;
  ctx.shadowColor = fade(accent, 0.6);
  ctx.shadowBlur = 34;
  ctx.beginPath();
  ctx.roundRect(-wide / 2, -high / 2, wide, high, 10);
  ctx.fill();
  ctx.shadowBlur = 0;
  // A light runs over it once
  const shine = clamp01((sec - 0.35) / 0.6);
  if (shine > 0 && shine < 1) {
    ctx.save();
    ctx.clip();
    const x = -wide / 2 + wide * shine * 1.3;
    const band = ctx.createLinearGradient(x - 70, 0, x, 0);
    band.addColorStop(0, "rgba(255, 255, 255, 0)");
    band.addColorStop(0.5, "rgba(255, 255, 255, 0.55)");
    band.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = band;
    ctx.fillRect(-wide / 2, -high / 2, wide, high);
    ctx.restore();
  }
  ctx.transform(1, 0, 0.12, 1, 0, 0);
  ctx.fillStyle = inkOn(accent);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(st.labelText, 0, size * 0.04);
}

function drawPointer({ ctx, st, ui, sec, accent }: Scene): void {
  const click = (ui.clicks ?? []).map((at) => sec - at).find((d) => d > -0.09 && d < 0.55);
  if (click !== undefined && click > 0) {
    ctx.strokeStyle = fade(accent, 1 - click / 0.55);
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, 8 + 46 * out3(click / 0.55), 0, 7);
    ctx.stroke();
  }
  const push = click !== undefined && click < 0.1 ? 0.82 : 1;
  ctx.scale(push, push);
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 5;
  ctx.beginPath();
  for (const [x, y] of [[0, 0], [0, 38], [9.5, 29.5], [16.5, 45], [23, 42], [16, 27], [29, 27]]) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.lineJoin = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = st.labelText ? accent : "#0c0e13";
  ctx.fill();
  ctx.restore();
  if (!st.labelText) return;
  ctx.font = `600 20px ${UI}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const wide = ctx.measureText(st.labelText).width + 26;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.roundRect(26, 40, wide, 34, 10);
  ctx.fill();
  ctx.fillStyle = inkOn(accent);
  ctx.fillText(st.labelText, 39, 58);
}

/** A list that works itself off: each line writes itself, turns while it is worked on, gets its tick and rolls up */
function drawTasks({ ctx, ui, sec, life, room, accent }: Scene): void {
  const lines = ui.lines ?? [];
  const light = ui.theme !== "dark";
  const [ink, soft] = light ? ["#101218", "#9aa1b0"] : ["#ffffff", "rgba(255, 255, 255, 0.55)"];
  const font = (px: number) => `600 ${px}px ${UI}`;
  const icon = 62;
  const size = shrinkToFit(ctx, lines.map((l) => l.text), font, 50, room - icon);
  ctx.font = font(size);
  const left = -(Math.max(1, ...lines.map((l) => ctx.measureText(l.text).width)) + icon) / 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const come = (i: number) => (lines[i] ? inOut(clamp01((sec - lines[i].at) / 0.34)) : 0);
  const alpha = ctx.globalAlpha;
  for (const [i, { text, at, done = lines[i + 1]?.at ?? life }] of lines.entries()) {
    const here = clamp01((sec - at) / 0.16);
    if (here <= 0) continue;
    const above = lines.slice(i + 1).reduce((sum, _, n) => sum + come(i + 1 + n), 0);
    const stays = 1 - clamp01(above - (ui.keep ?? 2) + 1);
    if (stays <= 0) continue;
    const age = clamp01(above);
    ctx.save();
    ctx.globalAlpha = alpha * here * stays;
    ctx.translate(left, -above * size * 1.5 + (1 - out3((sec - at) / 0.34)) * size * 0.25);
    // Turning ring, then a filled circle with a tick
    const [cx, r] = [size * 0.42, size * 0.4];
    const ticked = back((sec - done) / 0.3);
    if (sec < done) {
      ctx.strokeStyle = soft;
      ctx.globalAlpha *= 0.35;
      ctx.lineWidth = size * 0.085;
      ctx.beginPath();
      ctx.arc(cx, 0, r, 0, 7);
      ctx.stroke();
      ctx.globalAlpha = alpha * here * stays;
      ctx.strokeStyle = accent;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx, 0, r, sec * 9, sec * 9 + 1.7);
      ctx.stroke();
    } else {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(cx, 0, Math.max(0, r * 1.12 * ticked), 0, 7);
      ctx.fill();
      ctx.strokeStyle = inkOn(accent);
      ctx.lineWidth = size * 0.1;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.setLineDash([size * out3((sec - done - 0.05) / 0.22), size * 2]);
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.48, r * 0.04);
      ctx.lineTo(cx - r * 0.1, r * 0.42);
      ctx.lineTo(cx + r * 0.52, -r * 0.36);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // The letters come out of the accent colour, the newest ones last
    ctx.font = font(size);
    let x = icon;
    const pace = Math.min(0.026, 0.55 / Math.max(1, text.length));
    for (const [n, letter] of [...text].entries()) {
      const t = clamp01((sec - at - 0.08 - n * pace) / 0.2);
      if (t > 0) {
        ctx.globalAlpha = alpha * here * stays * t * (1 - 0.45 * age);
        ctx.fillStyle = age > 0.5 ? soft : ink;
        ctx.fillText(letter, x, 0);
        if (t < 1) {
          ctx.globalAlpha *= 1 - t * t;
          ctx.fillStyle = accent;
          ctx.fillText(letter, x, 0);
        }
      }
      x += ctx.measureText(letter).width;
    }
    ctx.restore();
  }
}

/** An editor's timeline with everything but the essence left out: pictures, layers, the song and a playhead */
function drawTimeline({ ctx, ui, sec, room, accent, picture }: Scene): void {
  const wide = Math.min(ui.width ?? 1040, room);
  const light = ui.theme === "light";
  const cuts = ui.cuts?.length ? ui.cuts : [0, 1];
  const layers = ui.layers ?? [];
  const [clipHigh, waveHigh, bar, gap] = [80, 30, 17, 5];
  const top = -(clipHigh + waveHigh + gap + layers.length * (bar + gap)) / 2;
  const clipTop = top + layers.length * (bar + gap);
  const count = cuts.length - 1;
  const [first, last] = ui.land ?? [0, 0.6];
  const rise = 0.26;
  const at = (i: number) => first + ((last - first) * i) / Math.max(1, count - 1);
  const place = (share: number) => -wide / 2 + share * wide;

  // The song
  const levels = ui.levels ?? [];
  const heard = out3((sec - 0.05) / 0.7);
  for (const [i, level] of levels.entries()) {
    const share = i / levels.length;
    if (share > heard) break;
    const high = Math.max(2, level * waveHigh);
    ctx.fillStyle = light ? "rgba(16, 18, 24, 0.3)" : "rgba(255, 255, 255, 0.32)";
    ctx.fillRect(place(share), clipTop + clipHigh + gap + (waveHigh - high) / 2, Math.max(1, (wide / levels.length) * 0.62), high);
  }

  for (let i = 0; i < count; i++) {
    const t = clamp01((sec - at(i)) / rise);
    if (t <= 0) continue;
    const [x, x2] = [place(cuts[i]) + 1.2, place(cuts[i + 1]) - 1.2];
    const w = Math.max(1, x2 - x);
    const y = clipTop - (1 - back(t)) * 46;
    const hot = 1 - clamp01((sec - at(i) - 0.1) / 0.5);
    ctx.save();
    ctx.globalAlpha *= clamp01(t * 3);
    ctx.beginPath();
    ctx.roundRect(x, y, w, clipHigh, Math.min(8, w / 3));
    ctx.fillStyle = light ? "#c9cedb" : "#2a3040";
    ctx.shadowColor = accent;
    ctx.shadowBlur = 46 * hot;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.clip();
    if (picture) {
      // The picture holds one frame per clip, side by side
      const cell = picture.naturalWidth / count;
      const share = Math.min(1, w / clipHigh / (cell / picture.naturalHeight));
      ctx.drawImage(picture, i * cell + (cell * (1 - share)) / 2, 0, cell * share, picture.naturalHeight, x, y, w, clipHigh);
    }
    ctx.globalAlpha *= hot * hot * 0.85;
    ctx.fillStyle = hot > 0.6 ? lighter(accent, (hot - 0.6) * 2.2) : accent;
    ctx.fillRect(x, y, w, clipHigh);
    ctx.restore();
  }

  for (const [i, { text, at: when, from = 0, to = 1, color = accent }] of layers.entries()) {
    const t = out3((sec - when) / 0.5);
    if (t <= 0) continue;
    const y = clipTop - (i + 1) * (bar + gap);
    const w = Math.max(6, (to - from) * wide * t);
    const hot = 1 - clamp01((sec - when) / 0.8);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(place(from), y, w, bar, 6);
    ctx.fillStyle = hot > 0 ? lighter(color, hot * 0.6) : color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 8 + 40 * hot;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.clip();
    ctx.font = `600 13px ${UI}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = inkOn(color);
    ctx.fillText(text, place(from) + 9, y + bar / 2 + 1);
    ctx.restore();
  }

  if (ui.play && sec >= ui.play[0]) {
    const x = place(clamp01((sec - ui.play[0]) / Math.max(0.01, ui.play[1] - ui.play[0])));
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 18;
    ctx.fillStyle = light ? "#101218" : "#ffffff";
    ctx.fillRect(x - 1.5, top - 12, 3, -2 * top + 18);
    ctx.beginPath();
    ctx.roundRect(x - 8, top - 22, 16, 14, 5);
    ctx.fill();
    ctx.restore();
  }
}

const LOOKS: Record<UiCard["look"], (scene: Scene) => void> = {
  prompt: drawPrompt, chat: drawChat, counter: drawCounter, headline: drawHeadline, badge: drawBadge, pointer: drawPointer, tasks: drawTasks, timeline: drawTimeline,
};
export const UI_CARD_LOOKS = Object.keys(LOOKS) as Array<UiCard["look"]>;

export function drawUiCard(ctx: CanvasRenderingContext2D, st: StickerOverlay, sec: number, w: number, h: number, picture?: HTMLImageElement): void {
  const ui: UiCard = st.ui ?? { look: "badge" };
  const life = st.durationUs / 1e6;
  // A hand speeds up and slows down on its way
  const leg = ui.look === "pointer" ? (st.path ?? []).findIndex((k) => k.at > sec) : -1;
  const [a, b] = leg > 0 ? [st.path![leg - 1].at, st.path![leg].at] : [0, 0];
  const pose = stickerPose(st, leg > 0 ? a + (b - a) * inOut((sec - a) / Math.max(1e-6, b - a)) : sec);
  // An upright frame is high but not wide
  const unit = Math.min(h / 720, w / 600);
  // The prompt and the pointer come and go softly, the others bring their own entrance
  const soft = ui.look === "prompt" || ui.look === "pointer" || ui.look === "counter" || ui.look === "timeline";
  const here = soft ? out3(sec / 0.3) : 1;
  const leave = ui.look === "headline" ? 1 : 1 - clamp01((sec - (life - 0.2)) / 0.2);
  if (here <= 0 || leave <= 0) return;
  ctx.save();
  ctx.globalAlpha *= here * leave;
  ctx.translate((pose.x / 100) * w, (pose.y / 100) * h);
  const grow = unit * pose.scale * (soft ? 0.9 + 0.1 * here : 1) * (0.94 + 0.06 * leave);
  ctx.scale(grow, grow);
  LOOKS[ui.look]({ ctx, st, ui, sec, life, room: (w * 0.9) / (unit * Math.max(0.05, pose.scale)), accent: st.colorHex ?? ACCENT, picture });
  ctx.restore();
}
