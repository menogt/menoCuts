import { cubicBezierEase } from "./speedCurves";
import type { PopLine, SlamMove } from "./types";
import { mapPoint, squareToQuad } from "./wallText";

/**
 * A whole word that slams in: it snaps into its size along one or both axes, can blink for single
 * frames and fades at the end. With `type` its letters come one after the other and nothing moves.
 */

const USUAL: SlamMove = { from: [1.4, 0.55], settle: 0.4, smear: true };
const INK: Record<string, string> = { w: "#fdfdfd", r: "#eb0d05" };
/** The word is drawn flat with capitals this high, then fitted into its corners */
const CAP = 256;
const PAD = 48;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

export interface SlamWord {
  line: PopLine;
  font: (px: number) => string;
  palette: Record<string, string>;
  /** Middle and font size in px, for a word without corners */
  x: number;
  y: number;
  size: number;
  /** Seconds since the word came, and until the text ends */
  age: number;
  left: number;
  width: number;
  height: number;
}

/** Width and height of the word in this frame; several when the frame shows a stretch of the move */
export function slamScales(move: SlamMove, age: number): Array<[number, number]> {
  const [wide, high] = move.from ?? [1, 1];
  const at = (sec: number): [number, number] => {
    const rest = 1 - cubicBezierEase([0.02, 0.8, 0, 1], sec / (move.settle ?? 0.4));
    return [1 + (wide - 1) * rest, 1 + (high - 1) * rest];
  };
  if (Math.floor(age * 30 + 0.01) > 0) return [at(age)];
  if (move.wave) return [move.wave.scale];
  // Half of the exposure shows the first pose, the rest the start of the move
  return move.smear ? [0, 0, 0, 0, 0.01, 0.03, 0.06, 0.1].map((frame) => at(frame / 30)) : [at(0)];
}

const layers: CanvasRenderingContext2D[] = [];
function layer(i: number, width: number, height: number): CanvasRenderingContext2D {
  const ctx = (layers[i] ??= document.createElement("canvas").getContext("2d")!);
  if (ctx.canvas.width !== width || ctx.canvas.height !== height) Object.assign(ctx.canvas, { width, height });
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

/** The first `count` letters. The text is always set as a whole, so the font's kerning counts */
function flatWord({ line, font, palette }: SlamWord, red: boolean, count: number) {
  const probe = layer(0, 8, 8);
  probe.font = font(1000);
  const capital = probe.measureText("H").actualBoundingBoxAscent / 1000;
  const chars = [...line.text];
  probe.font = font(CAP / capital);
  const ends = chars.map((_, i) => probe.measureText(chars.slice(0, i + 1).join("")).width);
  const width = Math.max(1, ends[ends.length - 1]);
  const ctx = layer(0, Math.ceil(width) + PAD * 2, CAP + PAD * 2);
  ctx.font = font(CAP / capital);
  ctx.textBaseline = "alphabetic";
  const edge = (i: number) => (i === 0 ? 0 : i === chars.length ? ctx.canvas.width : Math.round(PAD + ends[i - 1]));
  const ink = (i: number) => {
    const code = red ? "r" : (line.colors?.[i] ?? "w");
    return INK[code] ?? palette[code] ?? INK.w;
  };
  for (let from = 0, to = 0; from < Math.min(count, chars.length); from = to) {
    while (to < Math.min(count, chars.length) && ink(to) === ink(from)) to++;
    ctx.save();
    ctx.beginPath();
    ctx.rect(edge(from), 0, edge(to) - edge(from), ctx.canvas.height);
    ctx.clip();
    ctx.fillStyle = ink(from);
    ctx.fillText(line.text, PAD, PAD + CAP);
    ctx.restore();
  }
  return { canvas: ctx.canvas, width, ends, capital };
}

export function drawSlam(out: CanvasRenderingContext2D, slam: SlamWord): void {
  const { line, x, y, size, age, left, width, height } = slam;
  const move = line.slam ?? USUAL;
  const frame = Math.floor(age * 30 + 0.01);
  if (move.hide?.includes(frame)) return;
  const typed = move.type ? age / move.type : Infinity;
  const word = flatWord(slam, move.flash?.includes(frame) ?? false, Math.ceil(typed));

  const high = size * word.capital;
  const half = (word.width * high) / CAP / 2;
  const [l, r, t, b] = [x - half, x + half, y - high / 2, y + high / 2];
  const map = squareToQuad(line.corners?.map((v, i) => (v / 100) * (i % 2 ? height : width)) ?? [l, t, r, t, r, b, l, b]);
  const [pu, pv] = move.pivot ?? [0.5, 0.5];
  const scales = slamScales(move, age);
  const pick = layer(1, width, height);
  const sum = scales.length > 1 ? layer(2, width, height) : null;
  let top = 0;
  let tall = 1;
  for (const [sx, sy] of scales) {
    if (sum) pick.clearRect(0, 0, width, height);
    const at = (u: number, v: number) => mapPoint(map, pu + (u - pu) * sx, pv + (v - pv) * sy);
    const mid = pv + (0.5 - pv) * sy;
    const place = (px: number) => pu + ((px * (map[7] * mid + 1) - map[1] * mid - map[2]) / (map[0] - px * map[6]) - pu) / sx;
    const [mu, mv] = [PAD / word.width, PAD / CAP];
    const end = Math.min(width, at(1 + mu, 0.5)[0]);
    // Upright strips on whole pixels leave no seams; the sides of the corners are close to upright
    for (let px = Math.max(0, Math.floor(at(-mu, 0.5)[0])); px < end; px += 2) {
      const [from, to] = [place(px), place(px + 2)];
      const upper = at((from + to) / 2, -mv)[1];
      const lower = at((from + to) / 2, 1 + mv)[1];
      pick.drawImage(word.canvas, PAD + from * word.width, 0, (to - from) * word.width, word.canvas.height, px, upper, 2, lower - upper);
    }
    top = at(0.5, 0)[1];
    tall = at(0.5, 1)[1] - top;
    if (sum) {
      sum.globalCompositeOperation = "lighter";
      sum.globalAlpha = 1 / scales.length;
      sum.drawImage(pick.canvas, 0, 0);
    }
  }
  let picture = (sum ?? pick).canvas;
  if (frame === 0 && move.wave) {
    const { amount, period, peak } = move.wave;
    const wavy = layer(2, width, height);
    for (let row = Math.max(0, Math.floor(top - tall * 0.1)); row < Math.min(height, top + tall * 1.1); row++) {
      const shift = -amount * tall * Math.cos((2 * Math.PI * (row - top - peak * tall)) / (period * tall));
      wavy.drawImage(picture, 0, row, width, 1, shift, row, width, 1);
    }
    picture = wavy.canvas;
  }

  const k = height / 1080;
  const soft = move.shadow === "soft";
  const done = layer(3, width, height);
  done.save();
  done.shadowColor = soft ? "rgba(3, 10, 12, 0.9)" : "rgba(3, 10, 12, 0.97)";
  done.shadowOffsetX = (soft ? 1.5 : 4.6) * k;
  done.shadowOffsetY = (soft ? 2 : 5) * k;
  done.shadowBlur = (soft ? 6 : 2.8) * k;
  done.drawImage(picture, 0, 0);
  done.restore();
  const light = move.dim ? move.dim[0] + (1 - move.dim[0]) * clamp01(age / move.dim[1]) : 1;
  if (light < 1) {
    done.globalCompositeOperation = "source-atop";
    done.fillStyle = `rgba(0, 0, 0, ${(1 - light).toFixed(3)})`;
    done.fillRect(0, 0, width, height);
  }

  out.save();
  if (line.tilt) {
    out.translate(x, y);
    out.rotate((line.tilt * Math.PI) / 180);
    out.translate(-x, -y);
  }
  // Word and shadow fade as one picture
  if (move.fade) out.globalAlpha *= 1 - (1 - clamp01(left / move.fade)) ** 1.6;
  if (typed < word.ends.length) {
    // The newest letter fades in together with its shadow
    const newest = Math.floor(typed);
    const cut = Math.round(mapPoint(map, newest ? word.ends[newest - 1] / word.width : -PAD / word.width, 0.5)[0]);
    if (newest) out.drawImage(done.canvas, 0, 0, cut, height, 0, 0, cut, height);
    out.globalAlpha *= typed - newest;
    out.drawImage(done.canvas, cut, 0, width - cut, height, cut, 0, width - cut, height);
  } else out.drawImage(done.canvas, 0, 0);
  out.restore();
}
