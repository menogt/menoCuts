import { computeColorUniforms } from "./colorMath";
import type { ColorGradeParams } from "./types";

/**
 * What a colourist reads from the scopes, as numbers: how dark, how bright, how contrasty, how colourful a shot is and
 * which way its greys lean. And the way back: the slider settings that bring one shot to the numbers of another.
 * Pixels are red, green, blue from 0 to 1, one after the other.
 */

export type GradeSliders = Pick<ColorGradeParams, "brightness" | "contrast" | "saturation" | "temperature" | "tint" | "highlights" | "shadows" | "whites" | "blacks">;
export const NO_GRADE: GradeSliders = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 };
export const SLIDERS = Object.keys(NO_GRADE) as Array<keyof GradeSliders>;

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The same steps as the grade shader (GRADE in shaders.ts) up to the saturation, without wheels, tables and film effects */
export function gradePixels(pixels: Float32Array, grade: GradeSliders): Float32Array {
  const u = computeColorUniforms(grade as ColorGradeParams);
  const k = 1 + (u.contrastGain - 1) * 4.5;
  const s0 = 1 / (1 + Math.exp(k * 0.435));
  const s1 = 1 / (1 + Math.exp(-k * 0.565));
  const tone = (v: number) => {
    let c = 1 - Math.pow(1 - clamp(v), u.brightnessExp);
    c = clamp(u.contrastGain <= 1 ? u.contrastGain * (c - 0.435) + 0.435 : (1 / (1 + Math.exp(-k * (c - 0.435))) - s0) / Math.max(1e-4, s1 - s0));
    const i = 1 - c;
    c = clamp(1 - Math.pow(i, u.highlightExp) - (u.highlightExp - 1) * (i * i - i * i * i));
    c = clamp(Math.pow(c, u.shadowExp) + (u.shadowExp - 1) * (c * c - c * c * c));
    return clamp(c * u.bwSlope + u.bwBias);
  };
  // Working out the curve once is much faster than for every pixel
  const curve = Float32Array.from({ length: 513 }, (_, i) => tone(i / 512));
  const at = (v: number) => {
    const x = clamp(v) * 512;
    const i = Math.min(511, x | 0);
    return curve[i] + (curve[i + 1] - curve[i]) * (x - i);
  };
  const out = new Float32Array(pixels.length);
  const [wr, wg, wb] = [u.wbRowR, u.wbRowG, u.wbRowB];
  const sat = 1 + grade.saturation;
  for (let i = 0; i < pixels.length; i += 3) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const x = at(r * wr[0] + g * wr[1] + b * wr[2]);
    const y = at(r * wg[0] + g * wg[1] + b * wg[2]);
    const z = at(r * wb[0] + g * wb[1] + b * wb[2]);
    const l = 0.2126 * x + 0.7152 * y + 0.0722 * z;
    out[i] = clamp(l + (x - l) * sat);
    out[i + 1] = clamp(l + (y - l) * sat);
    out[i + 2] = clamp(l + (z - l) * sat);
  }
  return out;
}

/** Which way colours lean: warm above 0 = orange, below = blue. green above 0 = green, below = pink */
export interface Lean {
  warm: number;
  green: number;
  /** Part of the picture it was read from, 0..1 */
  share: number;
}

export interface ShotColor {
  /** Brightness that 2 %, 50 % and 98 % of the picture stay under, 0..1 */
  black: number;
  middle: number;
  white: number;
  /** Average distance between a pixel's strongest and weakest colour */
  color: number;
  all: Lean;
  /** Only what is nearly grey: there a lean is the light, not the thing itself */
  greys: Lean;
  /** What has the colour of skin, and how bright it is */
  skin: Lean & { bright: number };
  /** Part of the picture that is lost in black or in white */
  lostDark: number;
  lostBright: number;
}

/** Below this share a reading is chance */
export const ENOUGH_GREY = 0.06;
export const ENOUGH_SKIN = 0.04;

export function readColor(pixels: Float32Array): ShotColor {
  const count = pixels.length / 3;
  const steps = new Uint32Array(256);
  const sums = { all: [0, 0, 0], greys: [0, 0, 0], skin: [0, 0, 0, 0] };
  let color = 0;
  let dark = 0;
  let bright = 0;
  const add = (to: number[], r: number, g: number, b: number) => {
    to[0]++;
    to[1] += r - b;
    to[2] += g - (r + b) / 2;
  };
  for (let i = 0; i < pixels.length; i += 3) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
    steps[Math.min(255, Math.round(l * 255))]++;
    color += most - least;
    if (most < 0.012) dark++;
    if (least > 0.985) bright++;
    add(sums.all, r, g, b);
    if (l > 0.08 && l < 0.95 && most - least < 0.06 + 0.12 * l) add(sums.greys, r, g, b);
    if (r > g && g > b * 0.95 && l > 0.2 && l < 0.92) {
      const s = (r - b) / r;
      const hue = (g - b) / Math.max(1e-4, r - b);
      if (s > 0.12 && s < 0.68 && hue > 0.12 && hue < 0.72) {
        add(sums.skin, r, g, b);
        sums.skin[3] += l;
      }
    }
  }
  const under = (part: number) => {
    let seen = 0;
    for (let i = 0; i < 256; i++) if ((seen += steps[i]) >= count * part) return i / 255;
    return 1;
  };
  const lean = ([n, warm, green]: number[]): Lean => ({ warm: n ? warm / n : 0, green: n ? green / n : 0, share: count ? n / count : 0 });
  return {
    black: under(0.02), middle: under(0.5), white: under(0.98), color: count ? color / count : 0,
    all: lean(sums.all), greys: lean(sums.greys), skin: { ...lean(sums.skin), bright: sums.skin[0] ? sums.skin[3] / sums.skin[0] : 0 },
    lostDark: count ? dark / count : 0, lostBright: count ? bright / count : 0,
  };
}

/** The best thing to compare the light of two shots by */
export function leansOf(a: ShotColor, b: ShotColor): { by: "greys" | "skin" | "all"; a: Lean; b: Lean } {
  if (a.greys.share >= ENOUGH_GREY && b.greys.share >= ENOUGH_GREY) return { by: "greys", a: a.greys, b: b.greys };
  if (a.skin.share >= ENOUGH_SKIN && b.skin.share >= ENOUGH_SKIN) return { by: "skin", a: a.skin, b: b.skin };
  return { by: "all", a: a.all, b: b.all };
}

/** What a viewer would notice between two shots, largest first. Sizes are 1 where it begins to show */
export function differences(from: ShotColor, to: ShotColor): Array<{ size: number; words: string }> {
  const lean = leansOf(from, to);
  // The whole picture leans with what is in it, so that alone has to be much larger
  const doubt = lean.by === "all" ? 2.5 : 1;
  const rows: Array<[number, number, string, string]> = [
    [to.middle - from.middle, 0.1, "brighter", "darker"],
    [to.black - from.black, 0.05, "milkier in the blacks", "deeper in the blacks"],
    [to.white - from.white, 0.1, "brighter in the lights", "duller in the lights"],
    [lean.b.warm - lean.a.warm, 0.045 * doubt, "warmer", "colder"],
    [lean.b.green - lean.a.green, 0.03 * doubt, "greener", "pinker"],
    [to.color - from.color, 0.08, "more colourful", "greyer"],
  ];
  return rows
    .map(([by, shows, more, less]) => ({ size: Math.abs(by) / shows, words: by > 0 ? more : less }))
    .filter((d) => d.size >= 1)
    .sort((a, b) => b.size - a.size);
}

/** A shot whose middle is below this is taken as dark on purpose */
const DARK_SCENE = 0.3;

/** The numbers a clean, neutral picture has. Dark scenes stay dark: only the ends move, not the middle */
export function balancedTarget(now: ShotColor): ShotColor {
  const near = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
  const none = (l: Lean): Lean => ({ ...l, warm: 0, green: 0 });
  return {
    ...now,
    black: near(now.black, 0.02, 0.08),
    // A night shot has no bright lights to pull up, and a lamp in it does not make it a day
    white: now.white <= 0.55 ? now.white : now.middle < DARK_SCENE ? near(now.white, 0.6, 0.95) : near(now.white, 0.86, 0.95),
    greys: none(now.greys),
  };
}

export interface FitOptions {
  /** 0..1 of the way */
  strength?: number;
  /** Largest slider value it may use */
  most?: number;
  /** false: leave how colourful it is alone */
  color?: boolean;
  /** false: leave warm, cold, green and pink alone, for light that is meant to be coloured */
  light?: boolean;
}

function distance(now: ShotColor, target: ShotColor, balance: boolean, options: FitOptions): number {
  const square = (v: number, shows: number) => (v / shows) ** 2;
  let sum = square(now.black - target.black, 0.05) + square(now.middle - target.middle, !balance ? 0.1 : target.middle < DARK_SCENE ? 0.05 : 0.2) + square(now.white - target.white, 0.1);
  if (options.color !== false) sum += square(now.color - target.color, balance ? 0.12 : 0.08);
  if (options.light !== false) {
    const lean = balance ? { by: "greys", a: now.greys, b: target.greys } : leansOf(now, target);
    const doubt = lean.by === "all" ? 2.5 : 1;
    if (!balance || now.greys.share >= ENOUGH_GREY / 2) sum += square(lean.a.warm - lean.b.warm, 0.045 * doubt) + square(lean.a.green - lean.b.green, 0.03 * doubt);
  }
  // Light or dark that is lost cannot come back later
  return sum + square(Math.max(0, now.lostBright - target.lostBright), 0.02) + square(Math.max(0, now.lostDark - target.lostDark), 0.03);
}

/**
 * Finds the sliders that bring `pixels` to the target. `start` is what the shot has already.
 * Small settings win over large ones that are hardly better.
 */
export function fitGrade(pixels: Float32Array, target: ShotColor, balance: boolean, start: GradeSliders = NO_GRADE, options: FitOptions = {}): GradeSliders {
  const most = options.most ?? 0.6;
  const moving: Array<keyof GradeSliders> = ["brightness", "blacks", "whites", "contrast"];
  if (options.light !== false) moving.push("temperature", "tint");
  if (options.color !== false) moving.push("saturation");
  // The greys are picked once. Picked anew each time, a strong cast would hide them and pay off
  const cost = (g: GradeSliders) =>
    distance(readColor(gradePixels(pixels, g)), target, balance, options) + moving.reduce((sum, s) => sum + ((g[s] - start[s]) / 0.6) ** 2 * 0.35, 0);
  const best = { ...start };
  let now = cost(best);
  for (let step = 0.24; step >= 0.01; step /= 2) {
    for (let round = 0; round < 6; round++) {
      let better = false;
      for (const s of moving) {
        for (const by of [step, -step]) {
          const value = Math.max(-most, Math.min(most, best[s] + by));
          if (value === best[s]) continue;
          const tried = cost({ ...best, [s]: value });
          if (tried < now - 1e-6) {
            best[s] = value;
            now = tried;
            better = true;
            break;
          }
        }
      }
      if (!better) break;
    }
  }
  const strength = options.strength ?? 1;
  return Object.fromEntries(SLIDERS.map((s) => [s, Math.round((start[s] + (best[s] - start[s]) * strength) * 100) / 100])) as unknown as GradeSliders;
}
