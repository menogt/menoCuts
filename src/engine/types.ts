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
  | "circular-shake"
  | "rztrc-cards-v2"
  | "beat-dip"
  | "hit-flash"
  | "hit-blur"
  | "rush-blur"
  | "floor-shade"
  | "frame-tear"
  | "frame-invert"
  | "frame-burst"
  | "frame-smear"
  | "cold-flash"
  | "warp-hit"
  | "warp-rush"
  | "shard-burst"
  | "ink-reveal"
  | "ink-close"
  | "heat-reveal"
  | "line-glow"
  | "fade-black"
  | "whip-out"
  | "blood-rush"
  | "channel-slip"
  | "edge-blur"
  | "row-shred"
  | "dot-lattice"
  | "tape-bleed";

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
  /** Share of `intensity` over time, counted from the start. For fade-black it is how black the picture is */
  strength?: Array<{ atUs: number; value: number }>;
  /** Works on V1's picture before the colour grade and its table, so the colours sit on top of the effect */
  underGrade?: boolean;
  follow?: MusicFollow[];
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
  | "bloom-whip"
  | "silk-leak"
  | "light-streaks"
  | "plasma-whip-v2"
  | "laser-whip-v2"
  | "starburst-v2"
  | "indigo-defocus-v2"
  | "mask-iris-dive"
  | "mask-iris-close"
  | "mask-slash-wipe"
  | "mask-path-reveal"
  | "mask-luma-matte"
  | "mask-foreground-wipe";

/** Vertex of a closed cubic-bezier mask path. Coordinates are 0..1 frame space, y down. */
export interface MaskPathPoint {
  x: number;
  y: number;
  /** Bezier handles as offsets from the vertex (omit both for a hard polygon corner) */
  inX?: number;
  inY?: number;
  outX?: number;
  outY?: number;
}

export interface TransitionParams {
  /** Focal centre for iris / path transitions, 0..1, y down */
  centerX?: number;
  centerY?: number;
  /** Wipe travel direction in degrees (0 = left to right, 90 = top to bottom) */
  angleDeg?: number;
  /** Matte edge softness 0..1 */
  feather?: number;
  /** Chromatic edge prism strength 0..1 */
  prism?: number;
  /** Closed shape used by mask-path-reveal (3..16 vertices) */
  path?: MaskPathPoint[];
}

export interface TransitionSpec {
  kind: TransitionKind;
  durationUs: number;
  params?: TransitionParams;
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
  | "slam-coast"
  | "custom";

/**
 * One keyframe of an AE-style speed graph. `rate` is relative velocity (> 0), so the
 * integrated time remap is strictly monotone by construction. `ease` is the
 * cubic-bezier [x1, y1, x2, y2] (each 0..1) used from this key to the next one.
 */
export interface SpeedGraphKey {
  u: number;
  rate: number;
  ease?: [number, number, number, number];
}

/** Corners clockwise from the top left as [x, y] fractions of the frame, keyed in seconds after the clip starts */
export interface CornerPin {
  keys: Array<{ at: number; quad: [number, number, number, number, number, number, number, number] }>;
  /** Frame width in px at 720p */
  border: number;
}

/** Where a floating screen is. x and y are percent of the frame, angles are degrees */
export interface ScreenPose {
  /** Seconds after the clip starts */
  at: number;
  x: number;
  y: number;
  /** 1 = as large as fits into the frame */
  scale: number;
  /** Turned like a door, tilted like a lid, rolled like a wheel */
  turn: number;
  tilt: number;
  roll: number;
  /** The point of the screen that sits at x, y: 0..1 from its left and its top */
  lookX: number;
  lookY: number;
  /** The part of the screen that is there, 0..1 from its left. Default all of it */
  left?: number;
  right?: number;
  /** How it gets here from the key before */
  ease?: "smooth" | "snap" | "linear";
}

/** The clip plays on a device that floats in space */
export interface ScreenFrame {
  look: "phone" | "window" | "card";
  /** Width divided by height. Default: a phone, or the shape of the footage */
  ratio?: number;
  /** Light and base colour behind it, main track only. Without it the background is black */
  backdrop?: [string, string];
  /** 0..1 */
  shadow?: number;
  /** Colour of the bright line where a screen with left or right is cut off */
  edge?: string;
  keys: ScreenPose[];
}

export interface TransformKeyframe {
  id: string;
  /** Offset in microseconds relative to segment start */
  offsetUs: number;
  scale: number;
  xOffset: number;
  yOffset: number;
  rotationDeg: number;
  opacity: number;
  /** Lens bend, 0 = flat. Below 0 the edges bulge outwards, above 0 they pinch in */
  bend?: number;
  /** Squash and stretch: 0.1 = 10 % taller and that much narrower, -0.1 = flatter and wider */
  stretch?: number;
  /** Arc through the picture: 0.15 = the sides curl up, -0.15 = they hang down */
  bow?: number;
  /** The same arc on its side: 0.15 = top and bottom lean to the left */
  bowX?: number;
  /** Defocus as a lens radius in px at 720p, 0 = sharp */
  blur?: number;
  /** V2: only what is brighter than this shows, 0 = everything. Falling from 1 to 0 draws the picture in from its highlights */
  luma?: number;
  /** What a hit move added to this key, so the move can be taken off again */
  hit?: HitOffset;
}

export type HitOffset = Partial<Record<"scale" | "xOffset" | "yOffset" | "rotationDeg" | "bend" | "stretch", number>>;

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
  | "light-fx"
  | "picture"
  | "optical-flare"
  | "bokeh-orbs"
  | "cursor-like"
  | "iridescent-orb"
  | "behind-text"
  | "ui-card";

/** Compositing depth: "behind-subject" items are drawn under the rotoscoped foreground. */
export type OverlayLayer = "top" | "behind-subject";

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
  /** Defaults to "top" */
  layer?: OverlayLayer;
  /** picture: the image shown, as high as the frame at scale 1 */
  materialId?: string;
  /** Stands in the V1 shot: placed on the clip's picture, it moves, zooms and blurs with the clip's camera */
  inScene?: boolean;
  /** light-fx and picture: motion path in seconds after the start, percent of the frame. `bend` curves the "bars" look like a lens */
  path?: Array<{ at: number; x: number; y: number; scale: number; bend?: number }>;
  /** cinema-bars: absolute timeline time at which the bars snap open */
  snapOpenAtUs?: number;
  /** Optional tint for flares / behind-text */
  colorHex?: string;
  follow?: MusicFollow[];
  /** ui-card: which piece of an app it is and what happens on it */
  ui?: UiCard;
}

export type UiCardLook =
  | "prompt" | "chat" | "counter" | "headline" | "badge" | "pointer" | "tasks" | "timeline"
  // Drawn in talkCards.ts, for videos in which somebody talks
  | "word" | "crayon" | "strike" | "tape" | "stamp" | "title" | "checklist" | "messages" | "chart" | "versus" | "comment" | "follow" | "photo"
  | "countdown" | "names" | "circle" | "brackets";

/** A piece of an app in front of the footage. Times are seconds after the sticker starts */
export interface UiCard {
  look: UiCardLook;
  theme?: "light" | "dark";
  /** chat: messages, headline: lines. Words between *stars* get the accent colour */
  lines?: Array<{ text: string; at: number; /** tasks: the moment it is ticked off */ done?: number }>;
  /** chat: how many messages stay on screen */
  keep?: number;
  /** prompt: px at 720p */
  width?: number;
  /** prompt: coloured words before the text, such as a command */
  command?: string;
  /** prompt: small words at the bottom */
  footer?: string;
  /** prompt: typing starts and ends */
  type?: [number, number];
  /** prompt: the button is pressed */
  press?: number;
  count?: { from: number; to: number; start?: number; end?: number; prefix?: string; suffix?: string };
  /** pointer: moments of its clicks */
  clicks?: number[];
  /** timeline: where the clips meet, 0..1 of its length, from the first start to the last end */
  cuts?: number[];
  /** timeline: the clips land one after another between these moments */
  land?: [number, number];
  /** timeline: the playhead runs across between these moments */
  play?: [number, number];
  /** timeline: how loud the song is from start to end, 0..1 */
  levels?: number[];
  /** timeline: bars over the clips that grow in, each 0..1 long */
  layers?: Array<{ text: string; at: number; from?: number; to?: number; color?: string }>;
  /** chart: heights of the line from left to right, in any unit */
  values?: number[];
  /** circle and brackets: width and height in percent of the frame */
  size?: [number, number];
  /** Degrees it leans */
  tilt?: number;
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

/** Hard cuts found inside a source file, within the scanned range */
export interface SceneCuts {
  startUs: number;
  endUs: number;
  cutsUs: number[];
  /** Stretches without a picture, such as black. Their edges are in `cutsUs` too */
  blank?: TimeRangeUs[];
}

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
  sceneCuts?: SceneCuts;
  movement?: FootageMovement;
  /** What is said in the footage, and where nobody says anything */
  speech?: Speech;
  /** Where the biggest face is, from time to time */
  faces?: FaceSpot[];
}

export interface SpokenWord {
  text: string;
  /** Time in the footage */
  startUs: number;
  endUs: number;
}

export interface Speech {
  /** Two letters, such as "en" */
  language: string;
  words: SpokenWord[];
  /** Quiet stretches of the footage, from and to */
  pausesUs: number[][];
}

/** Middle and size of a face as parts of the footage, 0..1 from its left and top */
export interface FaceSpot {
  atUs: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How the words of a talking video are written under it. The captions are made from this again after every change */
export interface TalkCaptions {
  style: CaptionStylePreset;
  /** Words in the accent colour, lower case */
  keywords: string[];
  mostWords: number;
  yPercent: number;
  fontSizePx: number;
}

/** How much the picture changes from step to step, a byte each as base64. Hard cuts count as no movement */
export interface FootageMovement {
  startUs: number;
  stepUs: number;
  values: string;
}

export interface BeatMap {
  bpm: number;
  beatsUs: number[];
  downbeatsUs: number[];
  dropUs: number;
  energyCurve: number[];
  waveformPeaks: number[];
  gear: 1 | 2 | 4;
  /** Drums, sections, drops and loudness. Sounds analysed by an older version, and very short ones, have none */
  music?: MusicData;
}

/** The rest of a song's music map, in song time like the beats */
export interface MusicData {
  /** One tempo fits the whole song */
  steady: boolean;
  /** In time order */
  hits: MusicHit[];
  /** In time order, from the start to the end of the song */
  sections: MusicSection[];
  /** Strongest first */
  dropsUs: number[];
  /** A byte (0..255) for every step, as base64 */
  curves: { stepMs: number } & Record<"loud" | "low" | "mid" | "high", string>;
  /** The beats as they were found, kept once a person has moved some */
  found?: { bpm: number; beatsUs: number[]; downbeatsUs: number[]; dropUs: number };
}

export interface MusicHit {
  /** Where the attack starts */
  atUs: number;
  band: "kick" | "snare" | "hat";
  /** 0..1 against the loudest hits of the same band */
  strength: number;
}

export interface MusicSection {
  startUs: number;
  endUs: number;
  /** 0..1 against the loudest section */
  energy: number;
}

/** What a value can follow: a drum, the beat, the bar, or how loud the whole song or a part of it is */
export type MusicPart = "kick" | "snare" | "hat" | "beat" | "bar" | "loud" | "low" | "mid" | "high";

export type FollowValue = "strength" | "zoom" | "shake" | "turn" | "x" | "y" | "bend" | "blur" | "size";

/**
 * One value that follows the music. Effects: strength. Clips: zoom, shake, turn, x, y, bend, blur. Text: size.
 * Stickers: size and strength.
 */
export interface MusicFollow {
  value: FollowValue;
  part: MusicPart;
  /**
   * What the music adds at full level: zoom and size 0.1 = 10 % bigger, turn in degrees, x and y as shares of the
   * frame, bend and blur as in a keyframe, shake 0..1. For strength it is how much hangs on the music, 1 = nothing without it
   */
  amount: number;
  /** How long a hit takes to die away. Not used for loud, low, mid and high */
  releaseUs?: number;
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
  | "vinyl-stop"
  | "click"
  | "typing";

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
  /** Decibels this sound goes down while somebody speaks (voiceDuck.ts) */
  underVoiceDb?: number;
}

export interface AudioTrackSettings {
  /** Decibels added to everything that is heard, before the limiter */
  gainDb?: number;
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

export type ClipMaskKind =
  | "none"
  | "dark-void-key"
  | "ai-matte"
  | "ellipse"
  | "rounded-rect"
  | "feet-lighting"
  | "path";

export interface MaskPathKeyframe {
  offsetUs: number;
  points: MaskPathPoint[];
}

export type ClipMaskBgMode =
  | "original"
  | "emerald-studio"
  | "feet-stage"
  | "starfield-indigo"
  | "dim-bg"
  /** Backlit teal set with a light rim painted onto the subject */
  | "teal-bloom"
  | "teal-bloom-dark"
  | "teal-stage"
  /** Navy night with drifting stars */
  | "night-sky"
  /** Nothing: the cutout sits over whatever is below its track */
  | "transparent";

export interface ClipMaskSpec {
  kind: ClipMaskKind;
  /** Video material ID carrying a synced grayscale alpha matte (white=subject, black=bg) */
  matteMaterialId?: string;
  /** Matte time minus clip source time in seconds. Set when a bake re-bases the clip source. */
  matteOffsetSec?: number;
  /** Synthetic or styled background composited behind the masked subject */
  bgMode: ClipMaskBgMode;
  /** dim-bg: how much light the room keeps, 0 to 1. Default 0.76 */
  light?: number;
  /** Optional local clip offset (sec) where background smoothly reveals the original footage */
  revealOriginalAtSec?: number;
  /** Silhouette rim-glow strength hugging cutout edges (0..1) */
  rimGlow: number;
  /** How far the light reaches in px at 720p, as one wide soft glow. Without it: a thin bright edge */
  rimReach?: number;
  /** Lens blur on the cutout in px at 720p, for foreground passes */
  defocus?: number;
  /** Silhouette rim-glow hex color */
  rimColor: string;
  /** Edge feather amount (0..1) */
  feather: number;
  /** Layer interactive stickers (e.g. thumbs-up badge) behind the rotoscoped subject foreground */
  stickersBehindSubject?: boolean;
  /** "path" masks: keyframes with equal vertex counts, interpolated over clip-local time */
  pathKeyframes?: MaskPathKeyframe[];
  invert?: boolean;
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

export interface ClipNest {
  /** The point every copy shares, 0..1 of the picture */
  x: number;
  y: number;
  /** Size of each copy in the one before it */
  ratio: number;
  copies: number;
  /**
   * Instead of `ratio`: how far behind the clip's own place each copy stands, nearest first.
   * 1 = as far as the camera is away at scale 1, negative = in front
   */
  depths?: number[];
  /** Degrees each copy is turned against the one before */
  turnDeg?: number;
}

export type CutMoveKind = "slide" | "zoom-through" | "spin" | "drop-slam" | "soft-focus";
export type CutMoveDirection = "left" | "right" | "up" | "down" | "in" | "out";

/** Camera move tied to a clip's start or end cut, evaluated live on top of keyframes */
export interface CutMove {
  kind: CutMoveKind;
  /** 0..1 */
  strength: number;
  direction?: CutMoveDirection;
  /** Point in the footage (0..1 from top left) to keep still during zooms and spins */
  focus?: { x: number; y: number };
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
  /** Speed graph used when speedCurve === "custom" */
  speedGraph?: SpeedGraphKey[];
  transitionIn: TransitionSpec;
  animIn: ClipAnimInKind;
  animInUs: number;
  animOut: ClipAnimOutKind;
  animOutUs: number;
  keyframes: TransformKeyframe[];
  /** Move this clip makes in its first frames */
  cutIn?: CutMove;
  /** Move this clip makes in its last frames */
  cutOut?: CutMove;
  /** A moment of a talking video that changed this clip, and how the clip was before */
  moment?: { id: string; before: Partial<VideoSegment> };
  /** Four-corner warp onto a framed card over a night sky (the sky only under the main track) */
  cornerPin?: CornerPin;
  /** Plays on a floating phone, window or card */
  screen?: ScreenFrame;
  /** "ease" (default) settles on every key; "spline" flows through them, for dense or tracked keys */
  keyframeInterpolation?: "ease" | "spline";
  /** What hit moves switched on, so it goes away with them. `eased` = the keys eased before */
  forHits?: { eased?: true; mirrorEdges?: true; motionBlur?: true };
  /** Outside the picture shows its mirror image instead of black (Motion Tile, mirror edges) */
  mirrorEdges?: boolean;
  /** The camera reaches all of the footage before edges are mirrored. Clips saved without it keep the look they had: cut to the frame first, then moved */
  wholeFootage?: true;
  /** Blur along the clip's own camera move, as the part of a frame the shutter stays open (0..1.5) */
  motionBlur?: number;
  /** V1: the colours come before the camera, so blur and streaks mix finished colours. Without it the table works on the blurred picture */
  colorsFirst?: boolean;
  /** V2: the cutout repeats inside itself around a fixed point, so a zoom never ends */
  nest?: ClipNest;
  /** Show the clip only inside these four corners (x,y pairs from the top left, 0..1), for split screens */
  window?: [number, number, number, number, number, number, number, number];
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
  /** How wide the edge of a `luma` key is, 0.05 = hard, 0.55 without it */
  lumaSoft?: number;
  /** Colour tables over time instead of one: each fades into the next, so a hard look on a hit can settle */
  lutKeys?: Array<{ offsetUs: number; lutId: string }>;
  /** Colour settings that replace the project grade while this clip is the main picture */
  gradeOverride?: Partial<ColorGradeParams>;
  /** Optional subject rotoscope / shape mask & background replacement */
  mask?: ClipMaskSpec;
  /** Optional Dual-Null AMV Motion Rig (Null 1 In, Null 2 Out, Null 3 Swing/Circular Shake + Velocity Blur) */
  motionRig?: MotionRigSpec;
  follow?: MusicFollow[];
  /** The moment of the footage that lands on a beat, both in microseconds */
  land?: { sourceUs: number; atUs: number };
  /** The stretch of footage "Sync to music" may take this clip's picture from, so cutting again starts from the same footage */
  footage?: { startUs: number; endUs: number };
}

export interface CaptionWord {
  text: string;
  /** Rendered in the style's accent colour */
  accent?: boolean;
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
  | "talk-clean"
  | "talk-bold"
  | "talk-bar"
  | "gothic-crimson"
  | "winter-script"
  | "zyper-bento"
  | "rztrc-arc"
  | "rztrc-box"
  | "script-vertical"
  | "rztrc-pop"
  | "rztrc-constellation"
  | "rztrc-credit"
  | "rztrc-v2-hero"
  | "rztrc-v2-pill"
  | "rztrc-v2-retro"
  | "rztrc-v2-orb-arc"
  | "rztrc-v2-hey"
  | "rztrc-v2-outro"
  | "zyper-cinematic"
  | "soft-serif"
  | "metal-3d"
  | "impact-condensed"
  | "pop-letters";

/** One line of a "pop-letters" lockup. Positions are percent of the frame, sizes px at 720p. */
/** wall3d: where a letter, or the whole word, stands in the picture and how its light changes */
export interface WallPlace {
  /** [seconds, then x and y of the top left, top right, bottom right and bottom left corner in percent of the frame], one or more over time */
  corners: number[][];
  /** Where the back edge lies from the front edge, [x, y] in percent of the frame */
  depth?: [number, number];
  /** Colour of the front over time */
  face?: Array<{ at: number; color: string }>;
}

/** How a "slam" word snaps into its place and leaves it. Frames are 1/30 s, 0 = the word's first */
export interface SlamMove {
  /** Width and height in the first frame, as parts of the final size */
  from?: [number, number];
  /** The point of the word that stays still, 0..1 from its left and its top */
  pivot?: [number, number];
  /** Seconds until it stands still */
  settle?: number;
  /** Frames in which it is not drawn */
  hide?: number[];
  /** Frames in which all of it is red */
  flash?: number[];
  /** Glitch of the first frame: rows shifted sideways by a sine, in letter heights, and the size in that frame */
  wave?: { amount: number; period: number; peak: number; scale: [number, number] };
  /** Motion blur on the first frame */
  smear?: boolean;
  /** Seconds per character: the letters fade in from left to right and nothing moves */
  type?: number;
  /** Seconds of fading at the end */
  fade?: number;
  /** Brightness at the start and seconds until it is full, for a word that comes up out of black with the picture */
  dim?: [number, number];
  shadow?: "hard" | "soft";
}

export interface PopLine {
  text: string;
  /** Seconds after the clip starts */
  at: number;
  x: number;
  y: number;
  size: number;
  look: "glow" | "neon" | "sticker" | "block" | "wire" | "chrome" | "tube" | "metal3d" | "emblem3d" | "wall3d" | "cinema" | "ice" | "slam";
  /** wall3d: one place for the whole word, or one for every letter that is not a space */
  places?: WallPlace[];
  /** wall3d: colours of the sides in the dark, of the sides facing down, and of the thin bright edge */
  sides?: [string, string, string];
  /** wall3d: how far out of focus the letters are, px at 720p */
  soft?: number;
  /** slam: x, y of the word's top left, top right, bottom right and bottom left corner in percent of the frame. Without it the word stands straight at x, y */
  corners?: number[];
  slam?: SlamMove;
  /** Name of an added font (see fonts.ts); the look's own font without it */
  font?: string;
  /** metal3d and emblem3d: how far the title swings and its letters turn. 1 by default, 0 = still */
  swing?: number;
  /** Growth over the clip; 1.07 by default */
  grow?: number;
  /** Movement over the clip in percent of the frame, speeding up like a camera move */
  drift?: [number, number];
  /** One code per character: w white, g green, t teal, p pink, b blue, s sky, r red */
  colors?: string;
  tilt?: number;
  /** 0..1 random variation in size, tilt and height between letters */
  wobble?: number;
  /** Per-letter overrides */
  sizes?: number[];
  tilts?: number[];
  rise?: number[];
  stagger?: number;
  /** Stand the letters on a circle of this radius around (x, y) */
  arcRadius?: number;
  /** Start and end of a light bar under the line, as fractions of its width */
  underline?: [number, number];
}

export interface KineticCaptionClip {
  /** Hand-made layout for the "pop-letters" style; without it one is made from the words */
  pop?: PopLine[];
  id: string;
  startUs: number;
  durationUs: number;
  words: CaptionWord[];
  style: CaptionStylePreset;
  xPercent?: number;
  yPercent: number;
  align?: "left" | "center" | "right";
  behindSubject?: boolean;
  /** Stands in the V1 shot: x, y and size count on the clip's picture, and it moves, zooms and blurs with the clip's camera */
  inScene?: boolean;
  /** Name of an added font, for the styles that take one (3D metal, pop letters) */
  font?: string;
  fontSizePx: number;
  follow?: MusicFollow[];
}

export interface LutPreset {
  id: string;
  name: string;
  category: string;
  description: string;
  size: number;
  data?: Uint8Array;
}

/** What an agent saw in one shot of the footage */
export interface ShotNote {
  mediaId: string;
  startUs: number;
  endUs: number;
  who?: string;
  size?: "wide" | "half" | "close" | "detail";
  feeling?: string;
  about?: string;
  moves?: "left" | "right" | "in" | "out" | "still";
  /** 1 = filler, 5 = the pictures people remember */
  strength?: number;
  /** Place of the face or main subject in the footage, 0..1 from top left */
  focus?: { x: number; y: number };
}

/** The idea behind an edit, kept with it so that a later look can be measured against it */
export interface DirectorNotes {
  shots: ShotNote[];
  plan?: { idea: string; lead?: string; blueprint?: string; dropUs?: number };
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
  /** The CC and MB switches of the preview. The export follows them too; absent = on */
  captionsEnabled?: boolean;
  motionBlurEnabled?: boolean;
  director?: DirectorNotes;
  talk?: TalkCaptions;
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
    | "set_speed_curve"
    | "set_motion_rig"
    | "apply_roto_mask"
    | "add_kinetic_caption"
    | "add_beat_fx"
    | "auto_edit_amv";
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

export function createEmptyDraft(): DraftDocument {
  return {
    // Two projects made in the same millisecond must not share a place in the browser's storage
    id: `meno-cut-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    name: "Untitled Project",
    revision: 1,
    fps: 30,
    aspectRatio: "16:9",
    durationUs: 0,
    materials: { videos: [], audios: [] },
    videoSegments: [],
    audioSegments: [],
    activeAudioId: null,
    audioSettings: createDefaultAudioSettings(),
    colorGrade: createDefaultColorGrade(),
    colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(),
    effects: [],
    stickers: [],
    captions: [],
    markers: [],
    trackControls: createDefaultTrackControls(),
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
