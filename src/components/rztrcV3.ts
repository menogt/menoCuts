"use client";

import { getDisplayFontFamily } from "@/engine/captions";
import {
  createDefaultAudioSegment,
  createDefaultAudioSettings,
  createDefaultChromaKey,
  createDefaultColorGrade,
  createDefaultColorWheels,
  createDefaultHsl,
  createDefaultSegmentFields,
  createDefaultTrackControls,
  US_PER_SEC,
  type ClipMaskSpec,
  type ColorGradeParams,
  type CornerPin,
  type EffectInstance,
  type KineticCaptionClip,
  type PopLine,
  type SpeedGraphKey,
  type StickerOverlay,
  type TransitionKind,
  type TransitionParams,
  type VideoMaterial,
  type VideoSegment,
} from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { mediaRuntime } from "./mediaRuntime";

/**
 * Apothecary Diaries rztrc study, V3. Camera and speed come from tracking the reference edit
 * against the raw footage, subjects are real cutouts on a backlit teal set, and lyrics land
 * letter by letter.
 */

const us = (sec: number) => Math.round(sec * US_PER_SEC);
/** The edit is one 13.6 s pass played twice with different lyrics */
const PASS_SEC = 13.6;
const OUTRO_SEC = 27.17;

/** Timeline sec, source sec, scale, x, y, rotation */
type Track = [number, number, number, number, number, number];

interface Shot {
  from: number;
  to: number;
  trans?: [TransitionKind, number, TransitionParams?];
  mask?: Partial<ClipMaskSpec> & Pick<ClipMaskSpec, "bgMode">;
  grade?: Partial<ColorGradeParams>;
  track: Track[];
}

const RIM = { rimColor: "#7dfff0", feather: 0.1 };

/** The raw's skin is yellow; the reference pulls these shots towards rose */
const ROSE = { tint: 0.09, temperature: -0.03, shadows: 0.16 };

const SHOTS: Shot[] = [
  {
    from: 0,
    to: 0.65,
    trans: ["silk-leak", 0.12, { prism: 0 }],
    mask: { bgMode: "teal-bloom", rimGlow: 0.95 },
    track: [
      [0, 0, 1, 0, 0, 0],
      [0.2, 0.2, 1.005, -0.004, 0.003, -0.2],
      // Skips the two source frames with jewellery sparkles over the fingers
      [0.35, 0.345, 0.99, 0.002, 0.004, 0.3],
      [0.39, 0.45, 0.99, 0.002, 0.004, 0.3],
      [0.5, 0.5, 0.995, -0.003, 0.012, 0.1],
      [0.567, 0.575, 1, -0.006, 0.06, 0],
      [0.6, 0.61, 1, -0.006, 0.05, 0],
      [0.65, 0.63, 1.04, -0.02, 0.2, 0],
    ],
  },
  {
    from: 0.65,
    to: 2.55,
    trans: ["silk-leak", 0.24, { prism: 0 }],
    mask: { bgMode: "teal-bloom", rimGlow: 0.9 },
    track: [
      // The ribbon crosses the lens as she drops into frame
      [0.65, 0.72, 1.5, 0.05, 0.2, 5],
      [0.7, 0.78, 1.42, 0.02, 0.12, 4],
      [0.767, 0.86, 1.12, -0.01, -0.02, 2.5],
      [0.8, 0.95, 1.05, -0.02, -0.01, 1.8],
      [0.88, 1.01, 1.034, -0.024, 0.004, 1.2],
      [1.0, 1.08, 1.012, -0.016, 0.009, 0.2],
      [1.2, 1.267, 1.024, -0.011, 0.001, -0.4],
      [1.3, 1.367, 1.042, -0.024, -0.014, -0.3],
      [1.4, 1.46, 1.097, -0.07, -0.038, 0.32],
      [1.5, 1.53, 1.182, -0.134, -0.047, 1.15],
      [1.6, 1.58, 1.237, -0.172, -0.042, 1.1],
      [1.8, 1.68, 1.317, -0.212, -0.03, 0.3],
      [2.0, 1.8, 1.462, -0.296, 0.007, -2.9],
      [2.2, 1.9, 1.511, -0.345, 0.032, -3],
      [2.4, 1.98, 1.535, -0.351, 0.042, -2.6],
      [2.47, 2.01, 1.57, -0.32, 0.12, -1],
      [2.55, 2.05, 1.66, -0.24, 0.62, 3],
    ],
  },
  {
    from: 2.55,
    to: 3.0,
    grade: ROSE,
    trans: ["silk-leak", 0.3, { prism: 0 }],
    mask: { bgMode: "teal-bloom-dark", rimGlow: 0.85 },
    track: [
      [2.55, 2.667, 1.12, -0.08, 0.16, 9],
      [2.7, 2.72, 1.01, -0.018, 0.03, 3],
      [2.8, 2.81, 1.025, -0.01, 0.01, 1.1],
      [2.9, 2.933, 1.066, -0.015, 0.006, 1],
      [3.0, 3.04, 1.12, -0.06, 0, 0.6],
    ],
  },
  {
    from: 3.0,
    to: 3.48,
    grade: ROSE,
    trans: ["silk-leak", 0.22, { prism: 0 }],
    mask: { bgMode: "teal-bloom-dark", rimGlow: 0.8 },
    track: [
      [3.0, 3.54, 0.98, 0.07, -0.03, -1],
      [3.1, 3.62, 0.99, 0.04, -0.025, -0.5],
      [3.2, 3.74, 1.031, 0.016, -0.009, 0.1],
      [3.3, 3.83, 1.057, 0, 0, -0.1],
      [3.48, 3.95, 1.11, -0.045, 0.012, -0.4],
    ],
  },
  {
    from: 3.48,
    to: 4.28,
    trans: ["light-streaks", 0.4, { prism: 1, angleDeg: 4 }],
    mask: { bgMode: "teal-stage", rimGlow: 0.6 },
    track: [
      [3.48, 4.07, 1.15, 0.19, 0.077, 0],
      [3.7, 4.09, 1.073, 0.094, 0.048, 0.22],
      [3.8, 4.13, 1.03, 0.022, 0.018, 0.35],
      [3.9, 4.2, 1.046, -0.008, 0.011, 0.5],
      [4.0, 4.3, 1.133, -0.047, 0.01, 0.33],
      [4.1, 4.367, 1.237, -0.084, 0.003, -0.29],
      [4.28, 4.45, 1.42, -0.16, -0.01, -1],
    ],
  },
  {
    from: 4.28,
    to: 4.95,
    trans: ["silk-leak", 0.15, { prism: 0 }],
    mask: { bgMode: "teal-bloom-dark", rimGlow: 0.55, revealOriginalAtSec: 0.2 },
    track: [
      [4.28, 4.76, 1.36, -0.09, -0.14, 4],
      [4.4, 4.82, 1.2, -0.04, -0.09, 3],
      [4.5, 4.9, 1.155, -0.016, -0.052, 2.4],
      [4.6, 5.067, 1.138, 0.011, 0.011, 2.2],
      [4.7, 5.18, 1.133, 0.02, 0.042, 1.7],
      [4.8, 5.23, 1.146, 0.005, 0.056, 0.7],
      [4.95, 5.26, 1.19, -0.02, 0.065, 0.2],
    ],
  },
  {
    from: 4.95,
    to: 5.97,
    trans: ["light-streaks", 0.3, { prism: 0, angleDeg: 3 }],
    track: [
      [4.95, 5.4, 1.11, 0.045, -0.035, 0],
      [5.1, 5.6, 1.09, 0.044, -0.02, 0],
      [5.2, 5.78, 1.09, 0.026, -0.007, -0.3],
      [5.3, 5.97, 1.098, 0.014, 0.003, -0.8],
      [5.4, 6.14, 1.125, 0.018, 0.015, -1.4],
      [5.5, 6.24, 1.223, 0.052, 0.022, -0.7],
      [5.6, 6.27, 1.406, 0.104, 0.022, -0.6],
      [5.7, 6.285, 1.51, 0.13, 0.026, -2.9],
      [5.8, 6.295, 1.536, 0.14, 0.024, -3.6],
      [5.97, 6.31, 1.42, 0.12, 0.045, -1],
    ],
  },
  // One shot in the reference: a hold on the dress, then a push past the hands to the orb
  {
    from: 7.68,
    to: 9.4,
    trans: ["indigo-defocus-v2", 0.24],
    grade: { tint: 0.09, temperature: 0.02 },
    mask: { bgMode: "night-sky", rimGlow: 0 },
    track: [
      [7.68, 9.04, 1.2, 0, 0.09, 0],
      [7.9, 9.2, 1.16, -0.01, 0.075, 0],
      [8.1, 9.5, 1.05, -0.006, 0.02, 0.2],
      [8.3, 9.72, 1.03, -0.001, 0.006, 0.4],
      [8.4, 9.81, 1.03, -0.001, 0.002, 0.1],
      [8.5, 9.88, 1.045, 0.003, -0.014, -0.8],
      [8.6, 9.94, 1.16, 0.056, -0.062, -2.2],
      [8.7, 10.03, 1.42, 0.18, -0.142, -2.6],
      [8.8, 10.17, 1.6, 0.27, -0.2, -1.9],
      [8.9, 10.27, 1.68, 0.315, -0.22, -0.9],
      [9.0, 10.35, 1.7, 0.32, -0.219, -0.2],
      [9.1, 10.41, 1.67, 0.3, -0.203, 0.3],
      [9.2, 10.47, 1.62, 0.25, -0.178, 0.4],
      [9.3, 10.54, 1.5, 0.14, -0.12, 1],
      [9.4, 10.58, 1.4, 0.08, -0.09, 1.3],
    ],
  },
  // The reaching hand and the dancer are continuous too
  {
    from: 9.4,
    to: 11.07,
    trans: ["silk-leak", 0.2, { prism: 1 }],
    track: [
      [9.4, 10.77, 1.22, 0.07, -0.072, 0.6],
      [9.6, 10.9, 1.1, 0.03, -0.04, 0],
      [9.8, 11.09, 1.07, -0.02, -0.02, 0.4],
      [9.9, 11.18, 1.07, -0.03, -0.014, 0.6],
      [10.0, 11.25, 1.065, -0.03, -0.007, 0.3],
      [10.2, 11.46, 1.065, -0.03, -0.001, -0.3],
      [10.4, 11.68, 1.08, -0.036, 0.013, -0.5],
      [10.5, 11.78, 1.1, -0.046, 0.034, -0.6],
      [10.6, 11.88, 1.23, -0.1, 0.06, 0],
      [10.7, 11.95, 1.377, -0.144, 0.066, 0.8],
      [10.8, 12.01, 1.432, -0.16, 0.067, 0.5],
      [10.9, 12.07, 1.44, -0.166, 0.081, -0.5],
      [11.07, 12.14, 1.26, -0.115, 0.1, -1.5],
    ],
  },
  {
    from: 11.07,
    to: 11.72,
    trans: ["silk-leak", 0.24, { prism: 1, angleDeg: 180 }],
    track: [
      // The raw cuts to the courtyard at 12.4
      [11.07, 12.42, 1.7, 0.015, -0.22, -2.2],
      [11.1, 12.43, 1.45, 0.01, -0.13, -1.8],
      [11.17, 12.44, 1.16, 0, -0.05, -1],
      [11.3, 12.46, 1.08, 0, -0.018, -0.5],
      [11.72, 12.66, 1.06, 0, 0, 0],
    ],
  },
  {
    from: 11.72,
    to: 13.57,
    mask: { bgMode: "teal-bloom", rimGlow: 0.7 },
    track: [
      [11.72, 13.16, 0.003, 0, 0, 0],
      [11.8, 13.18, 0.012, 0, 0, 0],
      [11.85, 13.2, 0.04, 0.004, 0, 0],
      [11.9, 13.22, 0.14, 0.008, 0, 0],
      [12.0, 13.267, 0.514, 0.013, -0.006, 0.4],
      [12.1, 13.333, 0.969, 0.009, -0.006, 0.4],
      [12.2, 13.43, 1.152, 0.009, 0.004, 0.5],
      [12.4, 13.57, 1.247, 0.007, 0.026, 1.2],
      [12.5, 13.67, 1.263, 0.005, 0.028, 1.8],
      [12.6, 13.8, 1.262, 0.007, 0.023, 1.3],
      [12.7, 13.95, 1.219, 0.01, 0.018, 0.5],
      [12.8, 14.08, 1.12, 0.003, 0.026, -0.6],
      [12.9, 14.2, 1.075, -0.003, 0.029, -0.4],
      [13.1, 14.45, 1.059, -0.015, 0.016, -0.1],
      [13.4, 14.68, 1.067, -0.003, -0.009, -0.1],
      [13.57, 14.75, 1.24, 0.03, 0.02, 1],
    ],
  },
];

function speedGraph(track: Track[]): SpeedGraphKey[] {
  const a = track[0][0];
  const span = track[track.length - 1][0] - a;
  const rate = (i: number) => (track[i + 1][1] - track[i][1]) / (track[i + 1][0] - track[i][0]);
  return track.map(([t], i) => ({
    u: (t - a) / span,
    rate: i === 0 ? rate(0) : i === track.length - 1 ? rate(i - 1) : (rate(i - 1) + rate(i)) / 2,
    ease: [0, 0, 1, 1],
  }));
}

/** Per-letter colours are one code per character: w white, g green, t teal, p pink, b blue, s sky */
type Lyric = { from: number; to: number; lines: PopLine[] };

const LYRICS: Lyric[] = [
  // Pass 1
  {
    from: 0.72,
    to: 1.98,
    lines: [
      { text: "My name is", at: 0, x: 82, y: 45, size: 66, look: "glow", colors: "wwwwtwgwww", drift: [-9, -7], grow: 1.3, wobble: 0.5 },
      { text: "PINK", at: 0.38, x: 87, y: 56, size: 112, look: "neon", colors: "pppp", drift: [-10, -2], grow: 1.25, wobble: 0.15 },
    ],
  },
  {
    from: 1.33,
    to: 2.2,
    lines: [
      { text: "and I’m", at: 0, x: 69, y: 68, size: 112, look: "glow", colors: "wwgwwww", tilt: 6, drift: [-21, 28], sizes: [0.9, 0.9, 1.12, 1, 1.12, 1, 1.02], stagger: 0.04 },
    ],
  },
  {
    from: 1.84,
    to: 2.44,
    lines: [{ text: "really", at: 0, x: 60, y: 23, size: 128, look: "sticker", drift: [-4, 2], tilt: -4, stagger: 0.03 }],
  },
  {
    from: 2.03,
    to: 2.5,
    lines: [
      { text: "glad", at: 0, x: 66, y: 43, size: 210, look: "sticker", colors: "tttt", drift: [-2, 4], tilt: -3, stagger: 0.045 },
      { text: "to", at: 0.22, x: 82, y: 67, size: 285, look: "sticker", drift: [0, 5], stagger: 0.05, wobble: 0.3 },
    ],
  },
  {
    from: 4.0,
    to: 4.36,
    lines: [{ text: "you’re", at: 0, x: 66, y: 59, size: 152, look: "glow", colors: "wwtggw", drift: [1, 6], stagger: 0.018 }],
  },
  {
    from: 5.53,
    to: 5.94,
    lines: [
      { text: "by", at: 0, x: 18.5, y: 37, size: 158, look: "block", colors: "ww", wobble: 0.1, drift: [1, 2] },
      { text: "人々", at: 0.17, x: 35.5, y: 36, size: 58, look: "block", colors: "tt", wobble: 0, drift: [1, 2] },
      { text: "some", at: 0.22, x: 45, y: 56.5, size: 152, look: "block", colors: "gwwg", wobble: 0.4, underline: [0.54, 0.74], drift: [1, 2] },
    ],
  },
  { from: 6.0, to: 6.86, lines: [{ text: "Retro", at: 0, x: 49, y: 30, size: 246, look: "wire", drift: [0, -5], grow: 1.12 }] },
  {
    from: 8.7,
    to: 9.32,
    lines: [{ text: "Is this illegal?", at: 0, x: 41.6, y: 90, size: 70, look: "glow", colors: "wwwwwwwwbbbbssss", arcRadius: 238, tilt: -26, wobble: 0.15, stagger: 0.012, grow: 1 }],
  },
  {
    from: 10.6,
    to: 10.95,
    lines: [{ text: "Hey!", at: 0, x: 70, y: 46, size: 196, look: "glow", colors: "bwwb", sizes: [1, 0.96, 0.96, 1.05], stagger: 0.03 }],
  },
  // Pass 2
  {
    from: 14.32,
    to: 15.58,
    lines: [
      { text: "I’ve suffered", at: 0, x: 81, y: 45, size: 64, look: "glow", colors: "ggggwwwwwggww", drift: [-10.5, -8], grow: 1.28, wobble: 0.5 },
      { text: "QUITE", at: 0.36, x: 83, y: 56, size: 108, look: "neon", colors: "ttttt", drift: [-8, -2], grow: 1.25, wobble: 0.15 },
    ],
  },
  {
    from: 14.86,
    to: 15.66,
    lines: [
      { text: "a few", at: 0, x: 71, y: 65, size: 112, look: "glow", colors: "wwgww", tilt: 8, drift: [-17, 30], stagger: 0.07 },
      { text: "times", at: 0.34, x: 77, y: 77, size: 74, look: "glow", colors: "wwgww", tilt: 11, drift: [-17, 30], stagger: 0.035, wobble: 1 },
    ],
  },
  {
    from: 15.54,
    to: 16.12,
    lines: [
      { text: "with", at: 0, x: 65, y: 41, size: 218, look: "sticker", colors: "tttt", tilt: -3, drift: [0, 3], stagger: 0.04 },
      { text: "paranoia", at: 0.12, x: 71, y: 56, size: 96, look: "sticker", tilt: 2, drift: [0, 3], wobble: 1, stagger: 0.03 },
    ],
  },
  {
    from: 17.56,
    to: 17.97,
    lines: [
      { text: "Oh", at: 0, x: 60, y: 66, size: 112, look: "glow", colors: "ww", drift: [1, 6] },
      { text: "what’s", at: 0.05, x: 73, y: 76, size: 122, look: "glow", colors: "wwgtww", drift: [1, 6], stagger: 0.018 },
    ],
  },
  {
    from: 19.02,
    to: 19.6,
    lines: [
      { text: "I", at: 0, x: 11, y: 37, size: 158, look: "block", colors: "w", wobble: 0, drift: [1, 2] },
      { text: "人々", at: 0.2, x: 22, y: 36, size: 58, look: "block", colors: "tt", wobble: 0, drift: [1, 2] },
      { text: "should", at: 0.24, x: 39, y: 56.5, size: 144, look: "block", colors: "gwwggg", wobble: 0.4, underline: [0.72, 0.84], drift: [1, 2] },
    ],
  },
  { from: 19.6, to: 20.46, lines: [{ text: "Retro", at: 0, x: 49, y: 30, size: 246, look: "wire", drift: [0, -5], grow: 1.12 }] },
  {
    from: 22.3,
    to: 22.92,
    lines: [{ text: "here’s twenty for ya", at: 0, x: 41.6, y: 90, size: 62, look: "glow", colors: "wwwwwwwsssbbbwwwwwww", arcRadius: 236, tilt: -10, wobble: 0.15, stagger: 0.01, grow: 1 }],
  },
  {
    from: 24.2,
    to: 24.55,
    lines: [{ text: "Hey!", at: 0, x: 70, y: 46, size: 196, look: "glow", colors: "bwwb", sizes: [1, 0.96, 0.96, 1.05], stagger: 0.03 }],
  },
  {
    from: 27.27,
    to: 28.88,
    lines: [
      { text: "Edited by:", at: 0, x: 47.6, y: 45, size: 62, look: "glow", colors: "wwttwwwwww", wobble: 0.2, stagger: 0.02, underline: [0.18, 0.34], grow: 1.05 },
      { text: "MENO", at: 0.34, x: 55, y: 54.8, size: 66, look: "glow", colors: "wwww", wobble: 0.2, stagger: 0.05, grow: 1.05 },
    ],
  },
];

type Fx = Partial<Pick<StickerOverlay, "xPercent" | "yPercent" | "scale" | "opacity" | "layer" | "path" | "kind">> & {
  from: number;
  to: number;
  look: string;
};

const PASS_FX: Fx[] = [
  // Light travelling round the wrists
  { from: 0.06, to: 0.62, look: "swoosh:70:400:330:215", xPercent: 48, yPercent: 57, layer: "behind-subject" },
  { from: 0.66, to: 2.58, look: "dust:1", opacity: 0.95 },
  { from: 0.66, to: 1.02, look: "halftone", opacity: 0.9 },
  { from: 1.55, to: 2.62, look: "line" },
  { from: 2.52, to: 3.46, look: "dust:12", scale: 0.5 },
  { from: 2.6, to: 3.42, look: "bars" },
  { from: 3.52, to: 4.3, look: "dust:3", scale: 0.6 },
  { from: 3.6, to: 3.86, look: "halftone" },
  { from: 4.04, to: 4.28, look: "swoosh:62:-50:315:140", xPercent: 66, yPercent: 60 },
  { from: 4.28, to: 5.0, look: "dust:4", scale: 0.5 },
  { from: 4.33, to: 4.84, look: "LIKE_V3", kind: "cursor-like", xPercent: 66.5, yPercent: 33, scale: 1.45 },
  { from: 5.0, to: 5.95, look: "dust:5", scale: 0.6 },
  { from: 9.3, to: 11.07, look: "night", layer: "behind-subject" },
  { from: 7.78, to: 8.1, look: "halftone", opacity: 0.6 },
  {
    from: 8.62,
    to: 9.76,
    look: "prism-orb",
    path: [
      { at: 0, x: 4, y: 88, scale: 1.7 },
      { at: 0.08, x: 21, y: 87, scale: 1.75 },
      { at: 0.18, x: 35, y: 87, scale: 1.9 },
      { at: 0.28, x: 41.5, y: 89, scale: 2 },
      { at: 0.48, x: 41.6, y: 90, scale: 2.02 },
      { at: 0.58, x: 46, y: 86, scale: 1.9 },
      { at: 0.68, x: 58, y: 73, scale: 1.7 },
      { at: 0.78, x: 74, y: 57, scale: 1.42 },
      { at: 0.88, x: 71, y: 47, scale: 1.2 },
      { at: 0.98, x: 68, y: 46, scale: 1.1 },
      { at: 1.08, x: 67, y: 43, scale: 0.98 },
      { at: 1.14, x: 67, y: 42, scale: 0.2 },
    ],
  },
  // Scan bar and slab that flash the word on and off
  { from: 10.56, to: 10.62, look: "plate:1400:182", xPercent: 50, yPercent: 25 },
  { from: 10.62, to: 10.685, look: "plate:1400:44", xPercent: 50, yPercent: 67 },
  { from: 10.955, to: 11.02, look: "plate:450:262:-1.2", xPercent: 67, yPercent: 50 },
  { from: 10.62, to: 10.86, look: "swoosh:-70:-250:195:195", xPercent: 60, yPercent: 46 },
  { from: 10.78, to: 11.04, look: "swoosh:115:20:190:150", xPercent: 60, yPercent: 50 },
  { from: 11.06, to: 11.32, look: "halftone", opacity: 0.5 },
  { from: 11.55, to: 12.22, look: "burst", layer: "behind-subject" },
  { from: 11.95, to: 13.58, look: "dust:6", scale: 0.35 },
  { from: 12.82, to: 13.52, look: "eye-streak", xPercent: 43, yPercent: 22 },
];

/** Seconds, x, y, scale */
const HAIR_PASS = [
  [0, -0.62, -0.08, 2.1],
  [0.1, -0.94, -0.02, 2.4],
  [0.3, -1.06, 0.02, 2.6],
  [0.4, -1.3, 0.12, 2.8],
];

/** Card corners read off the reference */
const CARD: CornerPin["keys"] = [
  { at: 0, quad: [0.1042, 0.5111, 0.8833, 0.5111, 0.9083, 0.9333, 0.0833, 0.9333] },
  { at: 0.13, quad: [0.125, 0.5222, 0.8667, 0.5222, 0.8875, 0.9185, 0.1042, 0.9148] },
  { at: 0.33, quad: [0.125, 0.5148, 0.85, 0.5148, 0.8708, 0.9, 0.1083, 0.9] },
  { at: 0.43, quad: [0.0833, 0.4519, 0.9104, 0.4815, 0.9313, 0.9185, 0.0521, 0.9] },
  { at: 0.53, quad: [0.0604, 0.4259, 0.9417, 0.4593, 0.9667, 0.9259, 0.0292, 0.8889] },
  { at: 0.63, quad: [0.0625, 0.4296, 0.9458, 0.4481, 0.9708, 0.9185, 0.0313, 0.8926] },
  { at: 0.73, quad: [0.0833, 0.4556, 0.9125, 0.4593, 0.9396, 0.9, 0.0563, 0.9037] },
  { at: 0.83, quad: [0.1292, 0.5222, 0.8417, 0.4963, 0.8646, 0.8704, 0.1187, 0.9] },
  { at: 0.9, quad: [0.15, 0.5444, 0.825, 0.5111, 0.8458, 0.8704, 0.1396, 0.9] },
];
const CARD_LOW: CornerPin["keys"] = [
  { at: 0, quad: [0.15, 0.5481, 0.8229, 0.5111, 0.8438, 0.8704, 0.1396, 0.9] },
  { at: 0.13, quad: [0.1667, 0.5593, 0.825, 0.5296, 0.8458, 0.8704, 0.1563, 0.9] },
  { at: 0.23, quad: [0.1708, 0.5667, 0.8417, 0.5481, 0.8625, 0.9148, 0.1583, 0.9333] },
  { at: 0.33, quad: [0.1333, 0.6333, 0.8875, 0.6185, 0.9125, 1, 0.1167, 1.0037] },
  { at: 0.43, quad: [0.0896, 0.6852, 0.9229, 0.6926, 0.9417, 1.0741, 0.0792, 1.0667] },
  { at: 0.53, quad: [0.0708, 0.7111, 0.9354, 0.7259, 0.9542, 1.1111, 0.0583, 1.0926] },
  { at: 0.63, quad: [0.0708, 0.7074, 0.9313, 0.7037, 0.95, 1.0963, 0.0583, 1.0889] },
  { at: 0.81, quad: [0.1083, 0.6519, 0.8833, 0.6444, 0.9042, 1.0148, 0.0958, 1.0222] },
];
const CARD_TOP: CornerPin["keys"] = [
  { at: 0, quad: [0.0833, 0.1111, 0.875, 0.0593, 0.825, 0.3778, 0.1458, 0.4296] },
  { at: 0.03, quad: [0.1083, 0.1037, 0.8521, 0.0667, 0.8042, 0.4, 0.1646, 0.437] },
  { at: 0.13, quad: [0.1333, 0.0815, 0.8479, 0.0481, 0.8187, 0.4667, 0.175, 0.4926] },
  { at: 0.23, quad: [0.1375, 0.0741, 0.8625, 0.0481, 0.8375, 0.4963, 0.1792, 0.5259] },
  { at: 0.33, quad: [0.0958, 0.0704, 0.9187, 0.0481, 0.8875, 0.5741, 0.1375, 0.5815] },
  { at: 0.43, quad: [0.0583, 0.0667, 0.9604, 0.063, 0.925, 0.637, 0.0979, 0.6296] },
  { at: 0.53, quad: [0.0375, 0.0741, 0.975, 0.0778, 0.9313, 0.6815, 0.0771, 0.663] },
  { at: 0.63, quad: [0.0354, 0.0704, 0.9729, 0.0556, 0.9292, 0.6815, 0.075, 0.663] },
  { at: 0.81, quad: [0.0792, 0.0667, 0.9042, 0.0556, 0.875, 0.6, 0.1125, 0.6037] },
];

export async function triggerLoadRztrcV3Project(): Promise<void> {
  const { turn } = mediaRuntime;
  const store = useEditorStore.getState();
  store.setStatusNotice("Loading Apothecary Diaries by MENO...");
  const display = getDisplayFontFamily().split(",")[0].trim();
  await document.fonts.load(`800 64px ${display}`).catch(() => []);

  const loadVideo = async (id: string, name: string, url: string, accentHex: string): Promise<VideoMaterial> => {
    const meta = await mediaRuntime.registerVideoElement(id, url);
    return {
      id,
      name,
      kind: "video",
      objectUrl: url,
      thumbnailUrl: meta.thumbnailUrl,
      durationUs: meta.durationUs,
      width: meta.width,
      height: meta.height,
      accentHex,
    };
  };
  const RAW = "rztrc-v3-raw";
  const LIPS = "rztrc-v3-lips";
  const MATTE = "rztrc-v3-matte";
  const rawUrl = "/rztrc-assets/apothecary_raw_1080.mp4";
  const videos = await Promise.all([
    loadVideo(RAW, "Apothecary Diaries (1080p raw)", rawUrl, "#32ff9a"),
    loadVideo(LIPS, "Apothecary Diaries (top card)", rawUrl, "#62fce3"),
    loadVideo(MATTE, "Subject matte", "/rztrc-assets/apothecary_subject_matte.mp4", "#50fce2"),
  ]);

  const audId = "audio-rztrc-v3";
  const res = await fetch("/rztrc-assets/rztrc_audio.mp3");
  if (!res.ok) throw new Error("Missing audio track (/rztrc-assets/rztrc_audio.mp3).");
  const { durationUs: audioUs, beatMap } = await mediaRuntime.loadUploadedAudio(
    audId,
    new File([await res.blob()], "PinkPantheress - Illegal.mp3", { type: "audio/mpeg" })
  );
  const totalUs = Math.max(us(31.07), Math.min(us(31.2), audioUs));

  const segments: VideoSegment[] = [];
  const stickers: StickerOverlay[] = [];
  const effects: EffectInstance[] = [];
  const base = (id: string, materialId: string, from: number, to: number, src: number, srcTo: number, track: 0 | 1 = 0) => ({
    id,
    materialId,
    sourceRange: { startUs: us(src), durationUs: us(srcTo - src) },
    targetRange: { startUs: us(from), durationUs: us(to) - us(from) },
    speed: 1,
    transitionIn: { kind: "none" as TransitionKind, durationUs: 0 },
    ...createDefaultSegmentFields(track),
    muted: true,
    fitMode: "cover" as const,
    scale: 1,
    xOffset: 0,
    yOffset: 0,
    lutOverride: "none",
  });

  for (const pass of [0, 1]) {
    const o = pass * PASS_SEC;
    SHOTS.forEach((shot, i) => {
      const first = shot.track[0];
      const last = shot.track[shot.track.length - 1];
      // The second pass starts where the first one's last shot ends
      const from = pass === 1 && i === 0 ? 13.57 : o + shot.from;
      const to = pass === 1 && i === SHOTS.length - 1 ? OUTRO_SEC : o + shot.to;
      const id = `rz3-p${pass + 1}-${i + 1}`;
      segments.push({
        ...base(id, RAW, from, to, first[1], last[1]),
        transitionIn:
          shot.trans && !(pass === 0 && i === 0)
            ? { kind: shot.trans[0], durationUs: us(shot.trans[1]), params: shot.trans[2] }
            : { kind: "none", durationUs: 0 },
        gradeOverride: shot.grade,
        speedCurve: "custom",
        speedGraph: speedGraph(shot.track),
        keyframeInterpolation: "spline",
        keyframes: shot.track.map(([t, , scale, xOffset, yOffset, rotationDeg], k) => ({
          id: `${id}-k${k}`,
          offsetUs: Math.max(0, us(o + t) - us(from)),
          scale,
          xOffset,
          yOffset,
          rotationDeg,
          opacity: 1,
        })),
        mask: shot.mask
          ? { kind: "ai-matte", matteMaterialId: MATTE, rimGlow: 0.8, ...RIM, ...shot.mask }
          : undefined,
      });
    });

    // Jinshi's hair sweeps past the lens, out of focus, as the camera lands on Maomao
    segments.push({
      ...base(`rz3-p${pass + 1}-hair`, LIPS, o + 3.0, o + 3.4, 2.95, 3.2, 1),
      keyframeInterpolation: "spline",
      keyframes: HAIR_PASS.map(([at, xOffset, yOffset, scale], k) => ({
        id: `rz3-p${pass + 1}-hair-k${k}`,
        offsetUs: us(at),
        scale,
        xOffset,
        yOffset,
        rotationDeg: 0,
        opacity: 1,
      })),
      mask: { kind: "ai-matte", matteMaterialId: MATTE, bgMode: "transparent", rimGlow: 0.9, defocus: 13, ...RIM },
    });

    // Star-field cards: the courtyard, then the singing lips hinged above it
    segments.push(
      {
        ...base(`rz3-p${pass + 1}-card`, RAW, o + 5.97, o + 6.87, 6.4, 7.0),
        crop: { top: 0.33, right: 0, bottom: 0.1, left: 0 },
        cornerPin: { keys: CARD, border: 8 },
        transitionIn: { kind: "indigo-defocus-v2", durationUs: us(0.24) },
      },
      {
        ...base(`rz3-p${pass + 1}-card2`, RAW, o + 6.87, o + 7.68, 7.0, 7.5),
        crop: { top: 0.33, right: 0, bottom: 0.1, left: 0 },
        cornerPin: { keys: CARD_LOW, border: 8 },
      },
      {
        ...base(`rz3-p${pass + 1}-lips`, LIPS, o + 6.87, o + 7.68, 8.2, 8.97, 1),
        crop: { top: 0.19, right: 0, bottom: 0.19, left: 0 },
        cornerPin: { keys: CARD_TOP, border: 8 },
      }
    );
    PASS_FX.forEach((fx, i) =>
      stickers.push({
        id: `rz3-st-${pass}-${i}`,
        kind: fx.kind ?? "light-fx",
        name: fx.look.split(":")[0],
        startUs: us(o + fx.from),
        durationUs: us(fx.to - fx.from),
        xPercent: fx.xPercent ?? 50,
        yPercent: fx.yPercent ?? 50,
        scale: fx.scale ?? 1,
        opacity: fx.opacity ?? 1,
        labelText: fx.look,
        layer: fx.layer,
        path: fx.path,
      })
    );
  }
  segments.push({
    ...base("rz3-outro", RAW, OUTRO_SEC, totalUs / US_PER_SEC, 14.92, 15.5),
    transitionIn: { kind: "dip-black", durationUs: us(0.2) },
    opacity: 0,
  });
  stickers.push(
    {
      id: "rz3-st-outro", kind: "light-fx", name: "title-glow", startUs: us(OUTRO_SEC + 0.09), durationUs: totalUs - us(OUTRO_SEC + 0.09),
      xPercent: 50, yPercent: 49, scale: 1, opacity: 1, labelText: `title-glow:${(28.88 - OUTRO_SEC - 0.09).toFixed(2)}`,
    },
    {
      id: "rz3-st-outro-plate", kind: "light-fx", name: "plate", startUs: us(27.27), durationUs: us(0.07),
      xPercent: 43, yPercent: 45, scale: 1, opacity: 1, labelText: "plate:220:78",
    }
  );
  segments.sort((a, b) => a.trackIndex - b.trackIndex || a.targetRange.startUs - b.targetRange.startUs);

  const glow = (id: string, kind: EffectInstance["kind"], name: string, intensity: number, zOrder: number) =>
    effects.push({
      id, kind, name, intensity, zOrder, enabled: true, speed: 1, beatReactive: false, startUs: 0, durationUs: us(OUTRO_SEC),
    });
  glow("rz3-fx-glow", "deep-glow", "Deep Glow", 0.14, 1);
  glow("rz3-fx-prism", "rgb-prism", "Edge Chromatic Split", 0.08, 2);

  const captions: KineticCaptionClip[] = LYRICS.map((l, i) => ({
    id: `rz3-cap-${i}`,
    startUs: us(l.from),
    durationUs: us(l.to - l.from),
    style: "pop-letters",
    xPercent: l.lines[0].x,
    yPercent: l.lines[0].y,
    align: "center",
    fontSizePx: l.lines[0].size,
    pop: l.lines,
    words: l.lines.map((line) => ({ text: line.text, startUs: us(l.from + line.at), endUs: us(l.to) })),
  }));

  const audio = createDefaultAudioSegment("rz3-aud", audId, totalUs, 0);
  Object.assign(audio, { volume: 0.96, fadeInUs: 40_000, fadeOutUs: 850_000 });

  if (mediaRuntime.turn !== turn) return;
  store.loadCustomDraft(
    {
      id: "apothecary-diaries-rztrc-v3",
      name: "Apothecary Diaries by MENO",
      revision: 1,
      fps: 30,
      aspectRatio: "16:9",
      durationUs: totalUs,
      materials: {
        videos,
        audios: [{ id: audId, name: "PinkPantheress - Illegal", kind: "uploaded", durationUs: audioUs, beatMap: { ...beatMap, gear: 1 } }],
      },
      videoSegments: segments,
      audioSegments: [audio],
      activeAudioId: audId,
      audioSettings: createDefaultAudioSettings(),
      colorGrade: { ...createDefaultColorGrade(), contrast: -0.03, shadows: 0.1, saturation: 0.02, vignette: 0.08 },
      colorWheels: createDefaultColorWheels(),
      hsl: createDefaultHsl(),
      chromaKey: createDefaultChromaKey(),
      effects,
      stickers,
      captions,
      markers: [],
      trackControls: createDefaultTrackControls(),
    },
    `Loaded Apothecary Diaries by MENO (${segments.length} clips).`
  );
}
