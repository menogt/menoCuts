import type { ColorGradeParams, LutPreset } from "./types";

/**
 * Standard published color science math precomputed on CPU per frame,
 * keeping GPU fragment shaders lean and deterministic.
 *
 * - White balance: CIE 1960 UCS Planckian locus + Bradford chromatic adaptation matrix
 * - Contrast: C1-continuous normalized sigmoid around 0.435 pivot
 * - Shadows / Highlights: polynomial-weighted gamma exponents
 * - 3D LUTs: Procedural 17x17x17 cinema LUTs + standard Adobe .cube parser
 */

type Mat3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];
type Vec3 = [number, number, number];

// Standard Bradford cone response & sRGB <-> XYZ (D65) matrices
const BRADFORD_FWD: Mat3 = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];

const BRADFORD_INV: Mat3 = [
  [0.9869929, -0.1470543, 0.1599627],
  [0.4323053, 0.5183603, 0.0492912],
  [-0.0085287, 0.0400428, 0.9684867],
];

const SRGB_TO_XYZ: Mat3 = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];

const XYZ_TO_SRGB: Mat3 = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];

function mulMat3Vec3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

function mulMat3Mat3(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c];
    }
  }
  return out;
}

/** Approximate CIE D-illuminant xy chromaticity for Kelvin temperature [2500..12000] */
function kelvinTintToXYZ(kelvin: number, tintOffset: number): Vec3 {
  const t = Math.max(2500, Math.min(12000, kelvin));
  let x: number;
  if (t <= 7000) {
    x = -4.607e9 / (t * t * t) + 2.9678e6 / (t * t) + 0.09911e3 / t + 0.244063;
  } else {
    x = -2.0064e9 / (t * t * t) + 1.9018e6 / (t * t) + 0.24748e3 / t + 0.23704;
  }
  let y = -3.0 * x * x + 2.87 * x - 0.275;
  // Tint shifts perpendicular to the Planckian locus (green <-> magenta)
  y = Math.max(0.05, Math.min(0.85, y - tintOffset * 0.045));
  return [x / y, 1.0, (1.0 - x - y) / y];
}

export interface ComputedColorUniforms {
  wbRowR: Vec3;
  wbRowG: Vec3;
  wbRowB: Vec3;
  brightnessExp: number;
  contrastGain: number;
  shadowExp: number;
  highlightExp: number;
  bwSlope: number;
  bwBias: number;
}

/** Compute Bradford white balance 3x3 matrix and tone curve coefficients */
export function computeColorUniforms(grade: ColorGradeParams): ComputedColorUniforms {
  // White Balance via Bradford Chromatic Adaptation
  const targetK = 6500 - grade.temperature * 2400;
  const srcXYZ = kelvinTintToXYZ(6500, 0);
  const dstXYZ = kelvinTintToXYZ(targetK, grade.tint);
  const srcCone = mulMat3Vec3(BRADFORD_FWD, srcXYZ);
  const dstCone = mulMat3Vec3(BRADFORD_FWD, dstXYZ);

  const diag: Mat3 = [
    [dstCone[0] / Math.max(1e-5, srcCone[0]), 0, 0],
    [0, dstCone[1] / Math.max(1e-5, srcCone[1]), 0],
    [0, 0, dstCone[2] / Math.max(1e-5, srcCone[2])],
  ];
  const adapt = mulMat3Mat3(
    XYZ_TO_SRGB,
    mulMat3Mat3(BRADFORD_INV, mulMat3Mat3(diag, mulMat3Mat3(BRADFORD_FWD, SRGB_TO_XYZ)))
  );

  // Brightness rotated gamma
  const b = grade.brightness;
  const brightnessExp = b >= 0 ? 1.0 + b * 1.9 : 1.0 / (1.0 - b * 1.4);

  // Contrast gain
  const contrastGain = grade.contrast >= 0 ? 1.0 + grade.contrast * 0.85 : 1.0 + grade.contrast * 0.55;

  // Shadow & highlight polynomial exponents
  const s = grade.shadows;
  const shadowExp = Math.max(0.45, Math.min(1.85, 1.0 - 0.52 * s + 0.16 * s * s));
  const h = grade.highlights;
  const highlightExp = Math.max(0.45, Math.min(1.85, 1.0 + 0.52 * h + 0.16 * h * h));

  // Blacks & Whites linear endpoints
  const maxRange = 0.45;
  const xw = grade.whites >= 0 ? 1.0 - grade.whites * maxRange : 1.0;
  const yw = grade.whites >= 0 ? 1.0 : 1.0 + grade.whites * maxRange;
  const xb = grade.blacks >= 0 ? 0.0 : -grade.blacks * maxRange;
  const yb = grade.blacks >= 0 ? grade.blacks * maxRange : 0.0;
  const bwSlope = (yw - yb) / Math.max(0.01, xw - xb);
  const bwBias = yb - bwSlope * xb;

  return {
    wbRowR: adapt[0],
    wbRowG: adapt[1],
    wbRowB: adapt[2],
    brightnessExp,
    contrastGain,
    shadowExp,
    highlightExp,
    bwSlope,
    bwBias,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Generate a 17x17x17 RGBA8 3D LUT from a clean-room color transform */
function buildProceduralLut(
  size: number,
  fn: (r: number, g: number, b: number) => [number, number, number]
): Uint8Array {
  const data = new Uint8Array(size * size * size * 4);
  let idx = 0;
  for (let b = 0; b < size; b++) {
    const bf = b / (size - 1);
    for (let g = 0; g < size; g++) {
      const gf = g / (size - 1);
      for (let r = 0; r < size; r++) {
        const rf = r / (size - 1);
        const [or, og, ob] = fn(rf, gf, bf);
        data[idx++] = Math.round(clamp01(or) * 255);
        data[idx++] = Math.round(clamp01(og) * 255);
        data[idx++] = Math.round(clamp01(ob) * 255);
        data[idx++] = 255;
      }
    }
  }
  return data;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The colour table `us` into a clip and, while it fades, the next one with how far that has come in */
export function tablesAt(keys: Array<{ offsetUs: number; lutId: string }>, us: number): { lutId: string; nextLutId?: string; lutMix?: number } {
  const next = keys.findIndex((k) => k.offsetUs > us);
  const a = keys[next < 0 ? keys.length - 1 : Math.max(0, next - 1)];
  const b = keys[Math.max(0, next)];
  if (next < 1 || a.lutId === b.lutId) return { lutId: a.lutId };
  return { lutId: a.lutId, nextLutId: b.lutId, lutMix: (us - a.offsetUs) / (b.offsetUs - a.offsetUs) };
}

interface Mood {
  /** Colours the dark, middle and bright parts lean towards */
  dark: string;
  middle: string;
  bright: string;
  /** How far they lean, 0 to 1 */
  lean: number;
  saturation: number;
  /** Below 0 softer, above 0 harder */
  contrast: number;
  /** What black becomes, 0 to 0.1 */
  black: number;
}

/** A look made from three colours, the way a colourist sets the wheels for a mood */
function moodTable(size: number, mood: Mood): Uint8Array {
  const luma = ([r, g, b]: Vec3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Only the hue counts: the brightness of the picture must not follow the brightness of the colour
  const tint = (hex: string): Vec3 => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Vec3;
    const y = luma(c);
    const far = Math.max(...c.map((v) => Math.abs(v - y)), 0.001);
    return c.map((v) => ((v - y) / far) * Math.min(1, far * 6)) as Vec3;
  };
  const [dark, middle, bright] = [mood.dark, mood.middle, mood.bright].map(tint);
  return buildProceduralLut(size, (r, g, b) => {
    const y = luma([r, g, b]);
    const low = (1 - y) ** 3 * Math.min(1, y * 6);
    const high = y ** 2 * Math.min(1, (1 - y) * 6);
    const mid = 4 * y * (1 - y);
    return [r, g, b].map((v, i) => {
      const colour = y + (v - y) * mood.saturation;
      const curve = colour + mood.contrast * Math.sin(2 * Math.PI * (clamp01(colour) - 0.5)) * 0.16;
      const leaned = curve + mood.lean * (dark[i] * low * 0.22 + middle[i] * mid * 0.13 + bright[i] * high * 0.2);
      return mood.black + leaned * (1 - mood.black);
    }) as Vec3;
  });
}

const MOODS: Array<[id: string, name: string, description: string, Mood]> = [
  ["mood-cozy", "Cozy Winter", "Candle light and fairy lights: warm, soft, close. For Christmas, friends and quiet love.", { dark: "#2A1E17", middle: "#B07A4A", bright: "#F5D29A", lean: 0.7, saturation: 0.95, contrast: 0.1, black: 0.03 }],
  ["mood-nostalgia", "Golden Memory", "Late sun and faded film. For looking back, endings and growing up.", { dark: "#3D3226", middle: "#C99A63", bright: "#F8DFB8", lean: 0.75, saturation: 0.8, contrast: -0.3, black: 0.06 }],
  ["mood-heartbreak", "Rainy Heartbreak", "Cold, quiet and pale. For rain, goodbyes and being alone.", { dark: "#142230", middle: "#4B6175", bright: "#B8C7D4", lean: 0.8, saturation: 0.68, contrast: 0, black: 0.025 }],
  ["mood-adrenaline", "Adrenaline", "Hard blacks, strong colour, cool shadows. For fights, drops and speed.", { dark: "#0E1F33", middle: "#C46D3B", bright: "#F2F6FA", lean: 0.55, saturation: 1.22, contrast: 0.75, black: 0 }],
  ["mood-dream", "Daydream", "Airy pastel with violet shadows. For magic, first love and floating scenes.", { dark: "#2A233D", middle: "#8A7FA8", bright: "#F6EAF7", lean: 0.7, saturation: 0.88, contrast: -0.45, black: 0.08 }],
  ["mood-shadow", "Deep Shadow", "Almost no colour, light falls out of the dark. For villains, secrets and dread.", { dark: "#0A0B0D", middle: "#2D3134", bright: "#C9C0B1", lean: 0.6, saturation: 0.42, contrast: 0.9, black: 0 }],
];

/** Clean-room cinema LUT catalog generated mathematically on startup */
export function createBuiltInLuts(): LutPreset[] {
  const S = 17;
  return [
    {
      id: "none",
      name: "Neutral Rec.709",
      category: "Base",
      description: "Identity pass-through color space.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => [r, g, b]),
    },
    {
      id: "teal-orange",
      name: "Teal & Ember",
      category: "Cinema",
      description: "Cool cyan shadows with warm amber skin highlights.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const shadowW = Math.pow(1 - luma, 1.7);
        const highW = Math.pow(luma, 1.35);
        const nr = r * (1 + 0.14 * highW) - 0.1 * shadowW;
        const ng = g + 0.04 * shadowW + 0.02 * highW;
        const nb = b + 0.16 * shadowW - 0.12 * highW;
        // Subtle film S-curve
        const curve = (v: number) => clamp01(v + 0.06 * Math.sin(Math.PI * (v - 0.5)) * (1 - Math.abs(v - 0.5)));
        return [curve(nr), curve(ng), curve(nb)];
      }),
    },
    {
      id: "kodak-warm",
      name: "Warm 2383 Print",
      category: "Film",
      description: "Golden midtones, lifted matte blacks, rich crimson reds.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const lift = 0.035;
        const nr = lift + (1 - lift) * Math.pow(r, 0.93) + 0.04 * (1 - luma) * 0.4;
        const ng = lift + (1 - lift) * Math.pow(g, 0.98);
        const nb = lift * 0.8 + (1 - lift) * Math.pow(b, 1.09) - 0.03 * luma;
        return [nr, ng, nb];
      }),
    },
    {
      id: "tokyo-night",
      name: "Midnight Neon",
      category: "Urban",
      description: "Deep indigo blacks with electric magenta-cyan separation.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const nr = Math.pow(r, 1.08) + 0.08 * Math.max(0, r - g);
        const ng = Math.pow(g, 1.04) + 0.06 * (1 - luma) * b;
        const nb = Math.pow(b, 0.88) + 0.09 * (1 - luma);
        return [nr, ng, nb];
      }),
    },
    {
      id: "bleach-bypass",
      name: "Silver Bleach",
      category: "Cinema",
      description: "Desaturated high-contrast metallic film stock.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const dr = mix(luma, r, 0.48);
        const dg = mix(luma, g, 0.48);
        const db = mix(luma, b, 0.52);
        const sCurve = (v: number) => clamp01((v - 0.5) * 1.28 + 0.5);
        return [sCurve(dr), sCurve(dg), sCurve(db) + 0.015];
      }),
    },
    {
      id: "noir-mono",
      name: "Tri-X Noir",
      category: "Monochrome",
      description: "Crisp red-filtered monochrome with deep ink blacks.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const mono = 0.34 * r + 0.54 * g + 0.12 * b;
        const c = clamp01(Math.pow(mono, 1.15) * 1.06 - 0.02);
        return [c * 1.01, c, c * 0.97];
      }),
    },
    {
      id: "pastel-vlog",
      name: "Airy Fuji",
      category: "Creator",
      description: "Clean lifted highlights, fresh emerald greens, soft contrast.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const nr = 0.04 + r * 0.94 + 0.02 * (1 - b);
        const ng = 0.05 + g * 0.95;
        const nb = 0.06 + b * 0.92;
        return [nr, ng, nb];
      }),
    },
    {
      id: "crimson-studio",
      name: "Meno Crimson",
      category: "Studio",
      description: "Deep obsidian shadows with vivid crimson accents.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const redBoost = Math.max(0, r - Math.max(g, b)) * 0.45;
        const nr = Math.pow(r, 1.04) + redBoost;
        const ng = mix(luma, g, 0.75) * 0.95;
        const nb = mix(luma, b, 0.8) * 0.97 + 0.025 * (1 - luma);
        return [nr, ng, nb];
      }),
    },
    {
      id: "cyber-teal",
      name: "Cyber Mint",
      category: "Urban",
      description: "Electric mint-cyan highlights with deep plum shadows.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const nr = r * 0.92 + 0.14 * (1 - luma) * Math.max(0, r - g);
        const ng = Math.pow(g, 0.91) + 0.07 * luma;
        const nb = Math.pow(b, 0.89) + 0.1 * (1 - luma);
        return [nr, ng, nb];
      }),
    },
    {
      id: "golden-hour",
      name: "Golden Sunset",
      category: "Creator",
      description: "Rich amber warmth with creamy highlights for travel reels.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const nr = Math.pow(r, 0.88) + 0.06 * luma;
        const ng = Math.pow(g, 0.95) + 0.02 * luma;
        const nb = Math.pow(b, 1.15) * 0.92;
        return [nr, ng, nb];
      }),
    },
    {
      id: "emerald-mood",
      name: "Moody Emerald",
      category: "Cinema",
      description: "Dark forest greens, subdued yellows, and dramatic shadow depth.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const nr = Math.pow(r, 1.14) * 0.9;
        const ng = mix(luma, g, 0.85) + 0.05 * (1 - luma);
        const nb = Math.pow(b, 1.06) + 0.03 * (1 - luma);
        return [nr, ng, nb];
      }),
    },
    {
      id: "vintage-70s",
      name: "70s Kodachrome",
      category: "Film",
      description: "Warm faded nostalgia with lifted shadows and muted blues.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const nr = 0.06 + r * 0.92 + 0.03 * g;
        const ng = 0.05 + g * 0.89;
        const nb = 0.08 + b * 0.76;
        return [nr, ng, nb];
      }),
    },
    {
      id: "xenoz-obsidian",
      name: "Xenoz Obsidian Cyan",
      category: "AMV",
      description: "Crushed obsidian blacks, electric glacial cyan highlights, and burnt ember fire.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const isBlueish = Math.max(0, b - Math.max(r, g * 0.85));
        const isYellowFire = Math.max(0, Math.min(r, g) - b);
        const sc = (v: number) => clamp01((v - 0.5) * 1.24 + 0.5 - (1 - v) * 0.05);
        let nr = sc(r);
        let ng = sc(g);
        let nb = sc(b);
        const midDesat = luma < 0.72 ? 0.22 : 0.04;
        nr = mix(nr, luma, midDesat);
        ng = mix(ng, luma, midDesat);
        nb = mix(nb, luma, midDesat);
        // Shift royal cobalt/purple -> electric cyan
        ng = clamp01(ng + isBlueish * 0.42);
        nr = clamp01(nr - isBlueish * 0.14);
        nb = clamp01(nb + isBlueish * 0.12);
        // Shift canary yellow fire -> burnt amber/crimson
        nr = clamp01(nr + isYellowFire * 0.22);
        ng = clamp01(ng - isYellowFire * 0.14);
        // Cool obsidian shadow tint
        nr = clamp01(nr * 0.94);
        ng = clamp01(ng * 1.01 + (1 - luma) * 0.015);
        nb = clamp01(nb * 1.06 + (1 - luma) * 0.03);
        return [nr, ng, nb];
      }),
    },
    {
      id: "molob-noir",
      name: "Molob Dark Cinema",
      category: "AMV",
      description: "Moody -0.5 EV overcast steel noir protecting glowing crimson, cyan, and violet energy.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const maxC = Math.max(r, g, b);
        const sat = maxC > 1e-4 ? (maxC - Math.min(r, g, b)) / maxC : 0;
        // Protect high-chroma crimson, cyan, and violet cursed energy; cool & darken ambient concrete/daylight
        const isEnergy = sat > 0.42 && (r > g * 1.35 || b > r * 1.35 || (b > 0.55 && g > 0.45));
        const darkMul = isEnergy ? 1.02 : 0.72;
        const desatAmt = isEnergy ? 0.0 : 0.46;
        let nr = mix(luma, r, 1 - desatAmt) * darkMul;
        let ng = mix(luma, g, 1 - desatAmt) * darkMul;
        let nb = mix(luma, b, 1 - desatAmt) * darkMul;
        // Steel-blue shadow tint + deep obsidian crush
        const crush = (v: number) => clamp01(Math.pow(clamp01(v), 1.18));
        nr = crush(nr * 0.94);
        ng = crush(ng * 0.99);
        nb = crush(nb * 1.09 + (1 - luma) * 0.025);
        return [nr, ng, nb];
      }),
    },
    {
      id: "blubz-molten",
      name: "Blubz Molten Teal",
      category: "AMV",
      description: "Crimson pushed into molten amber-gold cores against deep saturated teal skies.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const isRedAura = Math.max(0, r - Math.max(g, b));
        const isSky = Math.max(0, 1 - Math.abs(r - b) * 3) * (1 - isRedAura);
        let nr = clamp01((r - 0.5) * 1.28 + 0.5);
        let ng = clamp01((g - 0.5) * 1.24 + 0.5);
        let nb = clamp01((b - 0.5) * 1.24 + 0.5);
        // Push red aura warmer into molten orange/gold core
        ng = clamp01(ng + isRedAura * 0.36);
        nr = clamp01(nr + isRedAura * 0.18);
        // Push neutral grays/skies toward deep teal
        nr = clamp01(nr - isSky * 0.16);
        ng = clamp01(ng + isSky * 0.08);
        nb = clamp01(nb + isSky * 0.22);
        // Crushed black floor
        const floor = luma < 0.16 ? luma / 0.16 : 1;
        return [nr * floor, ng * floor, nb * floor];
      }),
    },
    {
      id: "neptun-cobalt",
      name: "Neptun Nocturne Cobalt",
      category: "AMV",
      description: "Deep obsidian voids, electric royal cobalt midtones, and icy cyan highlights.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const nr = clamp01(Math.pow(r, 1.22) * 0.86);
        const ng = clamp01(Math.pow(g, 1.06) * 0.96 + Math.max(0, b - r) * 0.18);
        const nb = clamp01(Math.pow(b, 0.84) * 1.18 + (1 - luma) * 0.04);
        return [nr, ng, nb];
      }),
    },
    {
      id: "winter-frost",
      name: "Choperis Winter Swap",
      category: "AMV",
      description: "Shifts green summer foliage into icy frost-white snow while protecting warm skin tones.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        // Detect green/yellow-green foliage while leaving peach/pink skin untouched
        const foliage = clamp01((g - Math.max(r * 0.92, b * 1.02)) * 3.8);
        const snowR = clamp01(luma * 1.18 + 0.08);
        const snowG = clamp01(luma * 1.24 + 0.12);
        const snowB = clamp01(luma * 1.32 + 0.18);
        let nr = mix(r, snowR, foliage * 0.92);
        let ng = mix(g, snowG, foliage * 0.92);
        let nb = mix(b, snowB, foliage * 0.92);
        // Overall crisp cool winter highlight lift
        nr = clamp01(nr * 0.96 + 0.02);
        ng = clamp01(ng * 1.01 + 0.03);
        nb = clamp01(nb * 1.08 + 0.05);
        return [nr, ng, nb];
      }),
    },
    {
      id: "rztrc-emerald",
      name: "Rztrc Bioluminescent Mint",
      category: "AMV",
      description: "Deep jade-teal shadows and electric mint highlights with warm porcelain skin protection.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        // Detect warm skin/peach/pink blush tones so they stay clean and porcelain
        const skinMask = clamp01((r - b) * 2.8) * clamp01((r - g * 0.86) * 3.2) * (luma > 0.35 ? 1 : 0.3);
        // Emerald-jade push for shadows/midtones/cool environment
        const jadeR = clamp01(Math.pow(r, 1.24) * 0.72);
        const jadeG = clamp01(Math.pow(g, 0.88) * 1.14 + (1 - luma) * 0.05);
        const jadeB = clamp01(Math.pow(b, 0.92) * 1.08 + (1 - luma) * 0.045);
        // Crisp luminous porcelain skin
        const skinR = clamp01(r * 1.04 + 0.02);
        const skinG = clamp01(g * 1.01 + 0.01);
        const skinB = clamp01(b * 0.98 + 0.01);
        return [
          mix(jadeR, skinR, skinMask),
          mix(jadeG, skinG, skinMask),
          mix(jadeB, skinB, skinMask),
        ];
      }),
    },
    {
      id: "rztrc-indigo",
      name: "Rztrc Midnight Indigo",
      category: "AMV",
      description: "Starry cobalt-indigo night palette with warm amber-gold rim and rainbow prism pop.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const skinMask = clamp01((r - b) * 2.5) * clamp01((r - g * 0.85) * 2.8) * (luma > 0.35 ? 1 : 0.25);
        const warmGold = clamp01((Math.min(r, g) - b) * 3.0);
        const indR = clamp01(Math.pow(r, 1.18) * 0.8 + warmGold * 0.24);
        const indG = clamp01(Math.pow(g, 1.06) * 0.94 + warmGold * 0.14);
        const indB = clamp01(Math.pow(b, 0.82) * 1.24 + (1 - luma) * 0.06);
        return [
          mix(indR, clamp01(r * 1.04 + 0.02), skinMask),
          mix(indG, clamp01(g * 1.01 + 0.01), skinMask),
          mix(indB, clamp01(b * 1.03 + 0.02), skinMask),
        ];
      }),
    },
    {
      id: "zyper-steel",
      name: "Zyper Steel & Gold",
      category: "AMV",
      description: "Unifies purple skies into midnight steel-teal with luminous amber-gold and crimson accents.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        // Shift muddy purple/violet toward midnight steel-blue
        const isPurple = clamp01((Math.min(r, b) - g) * 3.5);
        // Boost warm gold/amber highlights
        const isGold = clamp01((Math.min(r, g) - b) * 3.0);
        const isCrimson = clamp01((r - Math.max(g, b)) * 3.2);
        let nr = clamp01((r - 0.5) * 1.18 + 0.5);
        let ng = clamp01((g - 0.5) * 1.14 + 0.5);
        let nb = clamp01((b - 0.5) * 1.16 + 0.5);
        // Purple -> steel navy
        nr = clamp01(nr - isPurple * 0.22);
        ng = clamp01(ng + isPurple * 0.08);
        nb = clamp01(nb + isPurple * 0.14);
        // Gold & crimson pop
        nr = clamp01(nr + isGold * 0.16 + isCrimson * 0.14);
        ng = clamp01(ng + isGold * 0.1);
        // Steel-teal shadow bias
        const sw = Math.pow(1 - luma, 1.5);
        nr = clamp01(nr - sw * 0.07);
        ng = clamp01(ng + sw * 0.02);
        nb = clamp01(nb + sw * 0.09);
        return [nr, ng, nb];
      }),
    },
    {
      id: "zyper-filmic",
      name: "Zyper Filmic",
      category: "AMV",
      description: "True black, neutral whites, filmic contrast with restrained teal shadows and warm skin.",
      size: S,
      data: buildProceduralLut(S, (r, g, b) => {
        // Per-channel S-curve pinned at 0 and 1
        const curve = (v: number) => mix(v, v * v * (3 - 2 * v), 0.55);
        const nr = curve(r);
        const ng = curve(g);
        const nb = curve(b);
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        // Tints are gated on chroma so greys (and the LUT cells beside the grey axis) stay neutral
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        const gate = clamp01((chroma - 0.07) / 0.18);
        const skin = gate * clamp01((r - g) * 5) * clamp01((g - b) * 5 + 0.4);
        const teal = gate * (1 - skin) * clamp01(luma / 0.2) * clamp01((0.6 - luma) / 0.35);
        return [
          nr - 0.045 * teal + 0.025 * skin * (1 - r),
          ng + 0.012 * teal + 0.005 * skin * (1 - g),
          nb + 0.035 * teal - 0.02 * skin * b,
        ];
      }),
    },
    ...MOODS.map(([id, name, description, mood]) => ({ id, name, category: "Mood", description, size: S, data: moodTable(S, mood) })),
  ];
}

/** Parse standard Adobe .cube 3D LUT text files uploaded by the user */
export function parseCubeLut(name: string, text: string): LutPreset {
  const lines = text.split(/\r?\n/);
  let size = 0;
  const triples: number[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.toUpperCase().startsWith("LUT_3D_SIZE")) {
      size = parseInt(line.split(/\s+/)[1] || "0", 10);
      continue;
    }
    if (/^[A-Z_]+/.test(line)) continue;
    const parts = line.split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every((n) => !Number.isNaN(n))) {
      triples.push(parts[0], parts[1], parts[2]);
    }
  }

  if (size < 2 || triples.length < size * size * size * 3) {
    throw new Error(`Invalid .cube file: expected LUT_3D_SIZE >= 2 with ${size ** 3} entries.`);
  }

  const data = new Uint8Array(size * size * size * 4);
  for (let i = 0; i < size * size * size; i++) {
    data[i * 4] = Math.round(clamp01(triples[i * 3]) * 255);
    data[i * 4 + 1] = Math.round(clamp01(triples[i * 3 + 1]) * 255);
    data[i * 4 + 2] = Math.round(clamp01(triples[i * 3 + 2]) * 255);
    data[i * 4 + 3] = 255;
  }

  return {
    // Named after the file, so a saved project finds it again
    id: `cube:${name.replace(/\.cube$/i, "")}`,
    name: name.replace(/\.cube$/i, ""),
    category: "Custom .cube",
    description: `${size}x${size}x${size} uploaded 3D LUT.`,
    size,
    data,
  };
}
