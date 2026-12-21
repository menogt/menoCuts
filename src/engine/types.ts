/**
 * Microsecond-precision Timeline IR & Effect Package types.
 * Clean-room CapCut-class architecture: separated Materials registry,
 * Main (V1) + Overlay PIP (V2) tracks, Keyframes, Speed Curves, Clip Animations,
 * Motion Stickers, Timeline Markers, Track Locks/Mute/Hide, and Shadow-Draft AI.
 */

export const US_PER_SEC = 1_000_000;

export type AspectRatio = "16:9" | "9:16" | "1:1";

export interface TimeRangeUs {
  startUs: number;
  durationUs: number;
}

export interface ColorGradeParams {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  fade: number;
  vignette: number;
  grain: number;
  lutId: string;
  lutIntensity: number;
}

export interface ColorWheelsParams {
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  lumaMix: number;
}

export type HslChannelId =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "cyan"
  | "blue"
  | "purple"
  | "magenta";

export interface HslAdjustment {
  hue: number;
  saturation: number;
  luminance: number;
}

export type HslParams = Record<HslChannelId, HslAdjustment>;

export interface ChromaKeyParams {
  enabled: boolean;
  keyColor: [number, number, number];
  similarity: number;
  smoothness: number;
  spillSuppression: number;
}

export type EffectKind =
  | "crt-scan"
  | "vhs-tape"
  | "beat-zoom"
  | "halation-bloom"
  | "camera-shake"
  | "glitch-shift"
  | "rgb-prism"
  | "lens-blur"
  | "pixel-mosaic"
  | "flash-strobe"
  | "neon-edge"
  | "mirror-split"
  | "fisheye-lens"
  | "old-film"
  | "thermal-vision"
  | "comic-halftone"
  | "water-ripple"
  | "radial-blur"
  | "deep-glow"
  | "optics-warp"
  | "s-shake"
  | "selective-emissive"
  | "ghost-echo"
  | "radial-godrays"
  | "saber-plasma"
  | "mosaic-bass"
  | "shattered-glass"
  | "curved-letterbox"
  | "halftone-glow"
  | "rztrc-cards"
  | "warp-bend-shake"
  | "warp-puddle"
  | "circular-shake";

export interface EffectInstance {
  id: string;
  kind: EffectKind;
  name: string;
  enabled: boolean;
  zOrder: number;
  beatReactive: boolean;
  intensity: number;
  speed: number;
  startUs: number;
  durationUs: number;
}

export type TransitionKind =
  | "none"
  | "cross-dissolve"
  | "whip-pan"
  | "zoom-burst"
  | "glitch-wipe"
  | "flash-cut"
  | "dip-black"
  | "spin-blur"
  | "slide-up"
  | "iris-circle"
  | "tile-zoom-warp"
  | "eye-zoom-punch"
  | "whip-whiteout"
  | "bleach-impact"
  | "beat-blackout"
  | "anamorphic-streak"
  | "film-burn"
  | "pip-box-zoom"
  | "tunnel-warp"
  | "double-ghost"
  | "film-strip-scroll"
  | "bokeh-wipe"
  | "pinch-warp"
  | "starburst-tunnel"
  | "bokeh-defocus"
  | "silky-whip"
  | "fisheye-suction"
  | "bloom-whip";

export interface TransitionSpec {
  kind: TransitionKind;
  durationUs: number;
}

export type ClipAnimInKind =
  | "none"
  | "fade-in"
  | "zoom-in"
  | "slide-up"
  | "slide-left"
  | "pop-bounce"
  | "spin-in"
  | "xenoz-slam"
  | "eye-pullback";

export type ClipAnimOutKind =
  | "none"
  | "fade-out"
  | "zoom-out"
  | "slide-down"
  | "slide-right";

export type SpeedCurvePreset =
  | "none"
  | "montage"
  | "hero"
  | "bullet"
  | "flash-in"
  | "flash-out"
  | "xenoz-twixtor"
  | "slam-coast";

export interface TransformKeyframe {
  id: string;
  /** Offset in microseconds relative to segment start */
  offsetUs: number;
  scale: number;
  xOffset: number;
  yOffset: number;
  rotationDeg: number;
  opacity: number;
}

export type StickerKind =
  | "rec-frame"
  | "cinema-bars"
  | "timecode-hud"
  | "live-badge"
  | "viewfinder"
  | "arrow-callout"
  | "starburst"
  | "subscribe-pill"
  | "chrome-star"
  | "snow-bokeh"
  | "ember-sparks"
  | "audio-wave"
  | "music-card"
  | "hud-callout"
  | "gesture-arcs"
  | "optical-flare"
  | "bokeh-orbs"
  | "cursor-like";

export interface StickerOverlay {
  id: string;
  kind: StickerKind;
  name: string;
  startUs: number;
  durationUs: number;
  xPercent: number; // 0..100
  yPercent: number; // 0..100
  scale: number; // 0.3..2.5
  opacity: number; // 0..1
  labelText: string;
}

export interface TimelineMarker {
  id: string;
  timeUs: number;
  label: string;
  color: string;
}

export type TrackKey = "v1" | "v2" | "effects" | "stickers" | "text" | "audio";

export interface TrackControlState {
  hidden: boolean;
  muted: boolean;
  locked: boolean;
}

export type TrackControlsMap = Record<TrackKey, TrackControlState>;

export type MediaSourceKind = "demo-scene" | "video" | "image";

export interface VideoMaterial {
  id: string;
  name: string;
  kind: MediaSourceKind;
  demoSceneIndex?: number;
  objectUrl?: string;
  thumbnailUrl?: string;
  durationUs: number;
  width: number;
  height: number;
  accentHex: string;
}

export interface BeatMap {
  bpm: number;
  beatsUs: number[];
  downbeatsUs: number[];
  dropUs: number;
  energyCurve: number[];
  waveformPeaks: number[];
  gear: 1 | 2 | 4;
}

export type AudioVoiceEffect =
  | "none"
  | "chipmunk"
  | "deep"
  | "radio"
  | "megaphone"
  | "echo"
  | "robot"
  | "vinyl";

export type SfxKind =
  | "whoosh"
  | "riser"
  | "impact"
  | "pop"
  | "glitch"
  | "shutter"
  | "ding"
  | "vinyl-stop";

export interface AudioMaterial {
  id: string;
  name: string;
  kind: "demo-synth" | "uploaded" | "sfx" | "voiceover" | "extracted";
  objectUrl?: string;
  durationUs: number;
  beatMap: BeatMap;
}

export interface AudioSegment {
  id: string;
  materialId: string;
  sourceRange: TimeRangeUs;
  targetRange: TimeRangeUs;
  volume: number; // 0..2
  fadeInUs: number;
  fadeOutUs: number;
  speed: number; // 0.5..2.0
  pitchSemitones: number; // -12..12
  pan: number; // -1..1
  bassDb: number; // -12..12
  midDb: number; // -12..12
  trebleDb: number; // -12..12
  voiceEffect: AudioVoiceEffect;
  noiseReduction: boolean;
  muted: boolean;
}

export interface AudioTrackSettings {
  volume: number;
  fadeInUs: number;
  fadeOutUs: number;
  bassDb: number;
  midDb: number;
  trebleDb: number;
  limiterEnabled: boolean;
  muted: boolean;
}

export interface CropInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type ClipMaskKind = "none" | "dark-void-key" | "ai-matte" | "ellipse" | "rounded-rect";

export type ClipMaskBgMode =
  | "original"
  | "emerald-studio"
  | "feet-stage"
  | "starfield-indigo"
  | "dim-bg";

export interface ClipMaskSpec {
  kind: ClipMaskKind;
  /** Video material ID carrying a synced grayscale alpha matte (white=subject, black=bg) */
  matteMaterialId?: string;
  /** Synthetic or styled background composited behind the masked subject */
  bgMode: ClipMaskBgMode;
  /** Optional local clip offset (sec) where background smoothly reveals the original footage */
  revealOriginalAtSec?: number;
  /** Silhouette rim-glow strength hugging cutout edges (0..1) */
  rimGlow: number;
  /** Silhouette rim-glow hex color */
  rimColor: string;
  /** Edge feather amount (0..1) */
  feather: number;
  /** Layer interactive stickers (e.g. thumbs-up badge) behind the rotoscoped subject foreground */
  stickersBehindSubject?: boolean;
}

export type MotionRigInPreset =
  | "none"
  | "zoom-in-settle"
  | "zoom-out-settle"
  | "slide-left"
  | "slide-right"
  | "slide-up"
  | "fisheye-pop";

export type MotionRigOutPreset =
  | "none"
  | "zoom-out-suction"
  | "zoom-in-push"
  | "slide-left"
  | "slide-right"
  | "slide-up";

export interface MotionRigSpec {
  /** Null 1: Incoming ease-out from cut (starts 1 frame early so zero dead frame) */
  inPreset: MotionRigInPreset;
  inDurSec?: number;
  /** Null 2: Outgoing ease-in accelerating smoothly into next cut */
  outPreset: MotionRigOutPreset;
  outDurSec?: number;
  /** Focal anchor point (0..1) for scale/rotation zooms (Gio AMV Method A) */
  anchorX?: number;
  anchorY?: number;
  /** Flow direction (+1 or -1) so Swing and Circular X/Y match clip momentum */
  flowDir?: 1 | -1;
  /** Null 3: Secondary continuous scale drift (e.g. 0.08 = 108% -> 100%) */
  secondaryScale?: number;
  /** Phase-quadrature Circular X/Y Position Shake amount (0..1) */
  circularShake?: number;
  /** Flow-matched alternating Rotation Swing peak degrees (0..10) */
  swingDeg?: number;
  /** Swing / circular shake frequency in Hz */
  swingFreqHz?: number;
  /** Velocity-linked GPU motion blur gain (0..2, default 1.0) */
  velocityBlur?: number;
}

export interface VideoSegment {
  id: string;
  materialId: string;
  /** 0 = Main Track (V1), 1 = Overlay / PIP Track (V2) */
  trackIndex: 0 | 1;
  sourceRange: TimeRangeUs;
  targetRange: TimeRangeUs;
  speed: number;
  speedCurve: SpeedCurvePreset;
  transitionIn: TransitionSpec;
  animIn: ClipAnimInKind;
  animInUs: number;
  animOut: ClipAnimOutKind;
  animOutUs: number;
  keyframes: TransformKeyframe[];
  opacity: number;
  scale: number;
  rotationDeg: number;
  xOffset: number;
  yOffset: number;
  flipH: boolean;
  flipV: boolean;
  fitMode: "contain" | "cover";
  crop: CropInsets;
  volume: number;
  muted: boolean;
  /** Optional per-clip 3D LUT override for dual-palette edits (e.g. rztrc Emerald <-> Indigo) */
  lutOverride?: string;
  /** Optional subject rotoscope / shape mask & background replacement */
  mask?: ClipMaskSpec;
  /** Optional Dual-Null AMV Motion Rig (Null 1 In, Null 2 Out, Null 3 Swing/Circular Shake + Velocity Blur) */
  motionRig?: MotionRigSpec;
}

export interface CaptionWord {
  text: string;
  startUs: number;
  endUs: number;
}

export type CaptionStylePreset =
  | "punch-yellow"
  | "crimson-cinema"
  | "editorial-serif"
  | "neon-box"
  | "xenoz-stretch"
  | "xenoz-sweep"
  | "xenoz-marquee"
  | "voiceframe-blur"
  | "molob-whisper"
  | "gothic-crimson"
  | "winter-script"
  | "zyper-bento"
  | "rztrc-arc"
  | "rztrc-box"
  | "script-vertical"
  | "rztrc-pop"
  | "rztrc-constellation"
  | "rztrc-credit";

export interface KineticCaptionClip {
  id: string;
  startUs: number;
  durationUs: number;
  words: CaptionWord[];
  style: CaptionStylePreset;
  xPercent?: number;
  yPercent: number;
  align?: "left" | "center" | "right";
  behindSubject?: boolean;
  fontSizePx: number;
}

export interface LutPreset {
  id: string;
  name: string;
  category: string;
  description: string;
  size: number;
  data?: Uint8Array;
}

export interface DraftDocument {
  id: string;
  name: string;
  revision: number;
  fps: number;
  aspectRatio: AspectRatio;
  durationUs: number;
  materials: {
    videos: VideoMaterial[];
    audios: AudioMaterial[];
  };
  videoSegments: VideoSegment[];
  audioSegments: AudioSegment[];
  activeAudioId: string | null;
  audioSettings: AudioTrackSettings;
  colorGrade: ColorGradeParams;
  colorWheels: ColorWheelsParams;
  hsl: HslParams;
  chromaKey: ChromaKeyParams;
  effects: EffectInstance[];
  stickers: StickerOverlay[];
  captions: KineticCaptionClip[];
  markers: TimelineMarker[];
  trackControls: TrackControlsMap;
}

export type SelectionTarget =
  | { type: "video"; id: string }
  | { type: "effect"; id: string }
  | { type: "sticker"; id: string }
  | { type: "caption"; id: string }
  | { type: "audio"; id: string }
  | null;

export interface EditOp {
  op:
    | "set_color_grade"
    | "set_lut"
    | "set_wheels"
    | "add_effect"
    | "clear_effects"
    | "sync_cuts_to_beats"
    | "set_transitions"
    | "set_audio_eq"
    | "set_captions_style"
    | "generate_captions"
    | "add_sticker"
    | "set_speed_curve";
  summary: string;
  payload: Record<string, unknown>;
}

export interface ShadowDraftProposal {
  id: string;
  prompt: string;
  baseRevision: number;
  source: "local-compiler" | "llm-api";
  rationale: string;
  ops: EditOp[];
  draft: DraftDocument;
}

export function createDefaultCrop(): CropInsets {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

export function createDefaultTrackControls(): TrackControlsMap {
  return {
    v1: { hidden: false, muted: false, locked: false },
    v2: { hidden: false, muted: false, locked: false },
    effects: { hidden: false, muted: false, locked: false },
    stickers: { hidden: false, muted: false, locked: false },
    text: { hidden: false, muted: false, locked: false },
    audio: { hidden: false, muted: false, locked: false },
  };
}

export function createDefaultSegmentFields(trackIndex: 0 | 1 = 0) {
  return {
    trackIndex,
    speedCurve: "none" as SpeedCurvePreset,
    animIn: "none" as ClipAnimInKind,
    animInUs: 450_000,
    animOut: "none" as ClipAnimOutKind,
    animOutUs: 450_000,
    keyframes: [] as TransformKeyframe[],
    opacity: 1,
    scale: trackIndex === 1 ? 0.55 : 1,
    rotationDeg: 0,
    xOffset: trackIndex === 1 ? 0.22 : 0,
    yOffset: trackIndex === 1 ? -0.18 : 0,
    flipH: false,
    flipV: false,
    fitMode: "contain" as const,
    crop: createDefaultCrop(),
    volume: 1,
    muted: false,
  };
}

export function createDefaultColorGrade(): ColorGradeParams {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    fade: 0,
    vignette: 0,
    grain: 0,
    lutId: "none",
    lutIntensity: 0.85,
  };
}

export function createDefaultColorWheels(): ColorWheelsParams {
  return {
    lift: [0, 0, 0],
    gamma: [1, 1, 1],
    gain: [1, 1, 1],
    lumaMix: 0.5,
  };
}

export function createDefaultHsl(): HslParams {
  return {
    red: { hue: 0, saturation: 0, luminance: 0 },
    orange: { hue: 0, saturation: 0, luminance: 0 },
    yellow: { hue: 0, saturation: 0, luminance: 0 },
    green: { hue: 0, saturation: 0, luminance: 0 },
    cyan: { hue: 0, saturation: 0, luminance: 0 },
    blue: { hue: 0, saturation: 0, luminance: 0 },
    purple: { hue: 0, saturation: 0, luminance: 0 },
    magenta: { hue: 0, saturation: 0, luminance: 0 },
  };
}

export function createDefaultChromaKey(): ChromaKeyParams {
  return {
    enabled: false,
    keyColor: [0.05, 0.72, 0.22],
    similarity: 0.35,
    smoothness: 0.14,
    spillSuppression: 0.5,
  };
}

export function createDefaultAudioSegment(
  id: string,
  materialId: string,
  durationUs: number,
  startUs = 0
): AudioSegment {
  return {
    id,
    materialId,
    sourceRange: { startUs: 0, durationUs },
    targetRange: { startUs, durationUs },
    volume: 0.85,
    fadeInUs: 250_000,
    fadeOutUs: 450_000,
    speed: 1,
    pitchSemitones: 0,
    pan: 0,
    bassDb: 0,
    midDb: 0,
    trebleDb: 0,
    voiceEffect: "none",
    noiseReduction: false,
    muted: false,
  };
}

export function createDefaultAudioSettings(): AudioTrackSettings {
  return {
    volume: 0.85,
    fadeInUs: 300_000,
    fadeOutUs: 800_000,
    bassDb: 0,
    midDb: 0,
    trebleDb: 0,
    limiterEnabled: true,
    muted: false,
  };
}

export function formatTimecode(us: number, fps = 30): string {
  const clamped = Math.max(0, Math.floor(us));
  const totalSec = Math.floor(clamped / US_PER_SEC);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const remUs = clamped - totalSec * US_PER_SEC;
  const frames = Math.floor((remUs / US_PER_SEC) * fps);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(frames).padStart(2, "0")}`;
}
