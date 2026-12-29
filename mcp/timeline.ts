/**
 * The timeline as agents see it: seconds, media names and plain field names. Pure functions
 * that turn those into the editor's own document and back.
 */
import { z } from "zod";
import { EFFECT_CATALOG } from "../src/engine/aiDirectorCatalog";
import {
  CAPTION_STYLES,
  EFFECT_KINDS,
  MASK_BG_MODES,
  RIG_IN_PRESETS,
  RIG_OUT_PRESETS,
  SPEED_CURVES,
  STICKER_KINDS,
  TRANSITION_CATALOG,
  TRANSITION_KINDS,
} from "../src/engine/catalog";
import { SFX_CATALOG } from "../src/engine/audioEngine";
import { STICKER_CATALOG } from "../src/engine/overlays";
import { AD_RECIPE } from "./adRecipe";
import { TALK_RECIPE } from "./talk";
import { TALK_LINE } from "../src/engine/speech";
import { UI_CARD_LOOKS } from "../src/engine/uiCards";
import { TECHNIQUES } from "./guide";
import { endUs } from "../src/engine/aiDirectorGrid";
import { applyCutMoves, CUT_MOVE_DIRECTIONS, CUT_MOVE_KINDS, type CutMoveResult } from "../src/engine/cutMoves";
import { addHits, canHit, hasHitMoves, HIT_ID, onFrameUs, removeHits } from "../src/engine/hitMoves";
import { landOn, momentsOf, shotAround } from "../src/engine/landing";
import { activeBeatMap, FOLLOW_VALUES, MUSIC_PARTS } from "../src/engine/musicFollow";
import { CUT_MODES, DEFAULT_SYNC, HIT_KINDS, PACES, timelineMusic, type SyncOptions, type SyncPlan } from "../src/engine/musicSync";
import { createBuiltInLuts } from "../src/engine/colorMath";
import { MAX_GRAPH_KEYS, sanitizeSpeedGraph, SPEED_GRAPH_PRESETS } from "../src/engine/speedCurves";
import {
  createDefaultAudioSegment,
  createDefaultSegmentFields,
  US_PER_SEC,
  type AudioMaterial,
  type CaptionStylePreset,
  type ClipMaskBgMode,
  type DraftDocument,
  type KineticCaptionClip,
  type MusicFollow,
  type MusicHit,
  type ScreenPose,
  type SfxKind,
  type TransformKeyframe,
  type VideoMaterial,
  type VideoSegment,
} from "../src/engine/types";

type FootageParts = Record<string, { startUs: number; endUs: number }>;

/** A mistake the agent can fix; the message says how */
export class EditError extends Error {}

const us = (sec: number) => Math.round(sec * US_PER_SEC);
/**
 * A place on the timeline. Agents send 11.867 for the frame at 11.8667, which would start one
 * frame late, so times within 1 ms of a 24, 30 or 60 fps frame move onto it.
 */
export const onFrame = (sec: number) => {
  const tick = Math.round(sec * 120);
  return Math.abs(sec - tick / 120) <= 0.001 ? Math.floor((tick * US_PER_SEC) / 120) : us(sec);
};
const endAfter = (startUs: number, durationUs: number) => onFrame((startUs + durationUs) / US_PER_SEC) - startUs;
const sec = (t: number) => Math.round(t / 1000) / 1000;
const names = <T extends string>(list: readonly T[]) => z.enum(list as unknown as [T, ...T[]]);
const time = z.number().min(0).max(3600);
const unit = z.number().min(0).max(1);
const signed = z.number().min(-1).max(1);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "use a #rrggbb colour");
const id = z.string().min(1).max(120);
// Schemas stay plain (no unions, nulls or tuples): some models' tool formats reject those
const pair = z.array(z.number().min(-200).max(200)).length(2);

export const gradeSchema = z
  .object({
    brightness: signed, contrast: signed, saturation: signed, temperature: signed, tint: signed,
    highlights: signed, shadows: signed, whites: signed, blacks: signed, fade: unit, vignette: unit, grain: unit,
  })
  .partial()
  .strict();

const FOLLOW_WORDS = {
  clip: "zoom 0.08 = 8 % closer on a full hit (up to 1), shake up to 1, turn in degrees (up to 45), x and y as parts of the frame (up to 0.5), bend up to 1, blur up to 40",
  effect: "strength 1 = only there on the hits, 0.5 = half of it stays between them",
  text: "size 0.1 = 10 % bigger on a full hit (up to 1)",
  sticker: "size 0.1 = 10 % bigger on a full hit (up to 1); strength 1 = only there on the hits",
} satisfies Record<FollowKind, string>;
type FollowKind = keyof typeof FOLLOW_VALUES;
const followSchema = (kind: FollowKind) => {
  const most = Math.max(...Object.values(FOLLOW_VALUES[kind]));
  return z
    .array(
      z.object({
        value: names(Object.keys(FOLLOW_VALUES[kind])), part: names(MUSIC_PARTS), amount: z.number().min(-most).max(most),
        release: z.number().min(0.03).max(5).optional().describe("Seconds a hit takes to die away. Not for loud, low, mid, high"),
      }).strict()
    )
    .max(8).optional()
    .describe(`Moves with the song by itself, on top of everything else. part: a drum (kick, snare, hat), beat, bar, or how loud the song (loud) or its low, mid or high sounds are. amount: ${FOLLOW_WORDS[kind]}. Replaces the item's list; [] removes it`);
};
type FollowInput = { value: string; part: MusicFollow["part"]; amount: number; release?: number };

const quad = z.array(z.number()).length(8);

export const clipSchema = z
  .object({
    id: id.optional().describe("An existing id changes that clip and keeps every setting you leave out. A new id adds a clip under your own name for it"),
    media: z.string().optional().describe("Media id or name from import_media. Required for a new clip"),
    track: z.enum(["V1", "V2"]).optional().describe("V1 is the main picture, V2 sits on top. Default V1"),
    start: time.optional().describe("Timeline start in seconds. Required for a new clip"),
    duration: z.number().min(0.03).max(3600).optional().describe("Length on the timeline in seconds. Required for a new clip"),
    source_start: time.optional().describe("Where in the footage the clip begins, in seconds. Default 0"),
    source_duration: z.number().min(0.001).max(3600).optional().describe("How much footage plays during the clip. Default: duration x speed"),
    speed: z.number().min(0.05).max(16).optional().describe("Average speed; another way to give source_duration"),
    speed_curve: names(SPEED_CURVES).optional().describe("Ramp preset, or 'custom' with speed_keys"),
    speed_keys: z
      .array(z.object({ u: unit, rate: z.number().min(0.02).max(8) }).strict())
      .min(2).max(MAX_GRAPH_KEYS).optional()
      .describe("Custom ramp. u = position along the clip on the timeline, 0..1. rate = relative speed there; speed eases from key to key, two keys at the same u make a jump. Only the ratio between rates matters: source_duration sets the total footage used"),
    fit: z.enum(["cover", "contain"]).optional().describe("Default cover on V1"),
    scale: z.number().min(0.05).max(12).optional().describe("1 = fills the frame"),
    x: z.number().min(-4).max(4).optional().describe("Horizontal shift as a fraction of frame width, right is positive"),
    y: z.number().min(-4).max(4).optional().describe("Vertical shift as a fraction of frame height, down is positive"),
    rotation: z.number().min(-720).max(720).optional().describe("Degrees"),
    opacity: unit.optional(),
    flip_h: z.boolean().optional(),
    flip_v: z.boolean().optional(),
    crop: z.object({ top: unit, right: unit, bottom: unit, left: unit }).partial().strict().optional().describe("Share cut off each side, for example the footage's own black bars. mirror_edges starts at the cropped edge"),
    keyframes: z
      .array(
        z.object({
          at: z.number().min(-3600).max(3600).describe("Seconds after the clip starts. Up to 0.5 s before it or after its end is fine: a transition still shows the clip there, and the camera keeps moving"),
          scale: z.number().min(0.05).max(12).optional(),
          x: z.number().min(-4).max(4).optional(),
          y: z.number().min(-4).max(4).optional(),
          rotation: z.number().min(-720).max(720).optional(),
          opacity: unit.optional(),
          bend: z.number().min(-2).max(2).optional().describe("Lens bend, 0 = flat, -0.4 = edges bulge out, 0.4 = pinch. V1 clips need mirror_edges or motion_blur"),
          stretch: z.number().min(-0.6).max(0.6).optional().describe("Squash and stretch: 0.07 = 7 % taller and that much narrower, -0.07 = flatter and wider. V1 clips need mirror_edges or motion_blur, also for bow"),
          bow: z.number().min(-1).max(1).optional().describe("Arc through the picture: 0.15 = the sides curl up, -0.15 = they hang down"),
          bow_x: z.number().min(-1).max(1).optional().describe("The same arc on its side: 0.15 = top and bottom lean to the left"),
          blur: z.number().min(0).max(200).optional().describe("Defocus: lens radius in px at 720p on the picture at scale 1, 0 = sharp, 8 = soft, 40 = unreadable. A clip at scale 2 looks twice as soft, so divide by the scale. V1 clips need mirror_edges or motion_blur"),
          luma: unit.optional().describe("V2: only what is brighter than this shows, 0 = everything. Going from 1 to 0 in about 0.2 s draws a character in from the light on its edges"),
        }).strict()
      )
      .max(200).optional()
      .describe("Camera move. Replaces the clip's keyframes; [] removes them. Fields left out use the clip's own value"),
    luma_soft: z.number().min(0.05).max(1).optional().describe("How wide the edge of the luma keys is. Default 0.55 = a soft veil, 0.2 = the light on hands and edges appears first and stays crisp"),
    keyframe_flow: z.enum(["ease", "spline"]).optional().describe("ease settles on each key; spline moves through them without stopping"),
    mirror_edges: z.boolean().optional().describe("Fill outside the picture with its mirror image, so rotation and shake never show black corners. V1 clips"),
    motion_blur: z.number().min(0).max(1.5).optional().describe("Real blur along the keyframed camera move: the part of a frame the shutter is open. 0.5 = film look, 1 = heavy. Clips without card or motion; a V1 clip with a cutout only on its own background (original, dim-bg)"),
    colors_first: z.boolean().optional().describe("Colours before the camera: blur keys and motion_blur mix the finished colours, as in After Effects. Use it with a strong lut or lut_keys, otherwise soft edges get dark or coloured rims. V1 clips with mirror_edges or motion_blur, not during a transition"),
    nest: z
      .object({
        x: unit, y: unit, ratio: z.number().min(0.05).max(0.95).optional(), copies: z.number().int().min(1).max(12).optional().describe("Default 6"),
        depths: z.array(z.number().min(-20).max(20)).min(1).max(12).optional().describe("Instead of ratio and copies, a real tunnel: how far each copy stands behind the clip's own place, nearest first. 1 = as far as the camera is away at scale 1, negative = in front, so [-0.5, -0.25, 0, 0.25, 0.5, 0.75] is an even tunnel. Raising `scale` flies through the copies"),
        turn: z.number().min(-180).max(180).optional(),
      })
      .strict().optional()
      .describe("V2 cutout: copies of the picture inside each other around the point x, y (0..1 of the picture), each `ratio` times the size of the one before, larger ones in front. Shrink the clip with keyframes and the zoom never ends: a hand through a hand, an eye in an eye"),
    transition: z
      .object({
        kind: names(TRANSITION_KINDS),
        duration: z.number().min(0).max(2).optional().describe("Default 0.34"),
        center_x: unit, center_y: unit, angle: z.number().min(-360).max(360), feather: unit, prism: unit,
      })
      .partial({ center_x: true, center_y: true, angle: true, feather: true, prism: true })
      .strict().optional()
      .describe("How the clip before turns into this one, centred on the cut. V1 only"),
    motion: z
      .object({
        in: names(RIG_IN_PRESETS), out: names(RIG_OUT_PRESETS), in_duration: z.number().min(0.05).max(3),
        out_duration: z.number().min(0.05).max(3), anchor_x: unit, anchor_y: unit, drift: z.number().min(-0.5).max(0.5),
        shake: unit, swing: z.number().min(0).max(10), swing_hz: z.number().min(0.1).max(8), blur: z.number().min(0).max(2),
      })
      .partial().strict().optional()
      .describe("Ready-made camera rig on top of the keyframes"),
    cutout: z
      .object({
        background: names(MASK_BG_MODES), matte: z.string().describe("Media id or name of a white-on-black matte video in step with the footage"),
        rim_glow: z.number().min(0).max(3).describe("Light around the outline. 1 = soft halo, 2 to 3 = burning outline"), rim_color: hex,
        rim_reach: z.number().min(1).max(120).describe("One wide soft glow that reaches this far, px at 720p, 30 to 50 = light behind the character. Without it the light is a thin bright edge"),
        feather: unit, defocus: z.number().min(0).max(40),
        reveal_original_at: time.describe("Seconds after the clip starts when the real background returns"),
        overlays_behind: z.boolean().describe("Stickers go behind the character"),
      })
      .partial().strict().optional()
      .describe("Lift the character off the background. Without `matte`, call make_cutouts afterwards"),
    card: z
      .object({ border: z.number().min(0).max(40).optional(), keys: z.array(z.object({ at: time, quad }).strict()).min(1).max(60) })
      .strict().optional()
      .describe("Pin the picture to four moving corners as a glowing 3D card. quad = x,y of top left, top right, bottom right, bottom left, 0..1"),
    screen: z
      .object({
        look: z.enum(["phone", "window", "card"]).describe("phone = upright phone, window = app window for a screen recording, card = plain picture with round corners"),
        ratio: z.number().min(0.1).max(10).optional().describe("Width / height. Default: phone shape, or the footage's own"),
        backdrop: z.array(hex).length(2).optional().describe("V1 only: [soft light, base colour] behind it, for example [\"#ffffff\", \"#e9ebf2\"] or [\"#3a0d14\", \"#07080c\"]. Default black"),
        shadow: unit.optional(),
        edge: hex.optional().describe("Bright line where the screen is cut off by show"),
        keys: z
          .array(
            z.object({
              at: z.number().min(-3600).max(3600).describe("Seconds after the clip starts"),
              x: z.number().min(-300).max(400), y: z.number().min(-300).max(400), scale: z.number().min(0.05).max(12),
              turn: z.number().min(-85).max(85), tilt: z.number().min(-85).max(85), roll: z.number().min(-360).max(360),
              look_at: pair.describe("The point of the screen, 0..1 from its left and top, that sits at x, y. [0.5, 0.9] with scale 2.2 flies to the bottom of an app"),
              show: pair.describe("The part of the screen that is there, 0..1 from left to right. Before and after: V1 the plain clip, V2 the finished one with the same keys and show [0, 0] to [0, 1]"),
              ease: z.enum(["smooth", "snap", "linear"]).describe("How it gets here. smooth (default) eases in and out, snap shoots and settles"),
            }).partial({ x: true, y: true, scale: true, turn: true, tilt: true, roll: true, look_at: true, ease: true, show: true }).strict()
          )
          .min(1).max(60)
          .describe("The flight. x, y in percent of the frame (default 50), scale 1 = as large as fits (default 0.8), turn, tilt, roll in degrees (default 0). A field left out keeps the value of the key before. Fast moves blur by themselves"),
      })
      .strict().optional()
      .describe("The clip plays on a floating 3D phone, app window or card with a shadow: for ads and app demos. Replaces scale, x, y and keyframes of the clip, except opacity"),
    land: z.object({ moment: time.describe("Second of the footage, see find_moments"), at: time.describe("Timeline second, inside the clip") }).strict().optional()
      .describe("Gives the clip a speed ramp, fast then slow, that shows this moment of the footage exactly on a beat. The clip keeps its place and length. Set it again after changing the clip's time, footage or speed"),
    follow: followSchema("clip"),
    grade: gradeSchema.optional().describe("Colour for this clip instead of the project's"),
    lut: z.string().max(120).optional().describe("Colour table: one from list_options, or an added .cube file. A V2 clip without its own grade or lut takes the V1 clip's"),
    lut_keys: z.array(z.object({ at: z.number().min(-600).max(600).describe("Seconds after the clip starts"), lut: z.string().max(120) }).strict()).max(40).optional()
      .describe("Colour tables over time instead of one lut, each fading into the next: a hard, dark look on the cut that settles into the clip's normal one within 0.1 to 0.3 s. Two at the same moment switch at once. [] removes them"),
    window: quad.optional().describe("Split screen: show the clip only inside these corners, x,y of top left, top right, bottom right, bottom left, 0..1. The camera moves inside it. Works with mirror_edges, not with motion_blur or blur keys"),
    remove: z.array(z.enum(["motion", "cutout", "card", "grade", "lut", "window", "nest", "speed_curve", "transition", "screen"])).max(10).optional().describe("Take these off the clip"),
    volume: z.number().min(0).max(2).optional().describe("The clip's own sound. Default 0"),
  })
  .strict();
export type ClipInput = z.infer<typeof clipSchema>;

const wallPlace = z
  .object({
    corners: z.array(z.array(z.number().min(-200).max(300)).length(9)).min(1).max(60).describe("[seconds after the line starts, x, y of the top left corner of the letter's front, x, y top right, x, y bottom right, x, y bottom left], in percent of the frame. One entry stands still, more entries move it smoothly"),
    depth: pair.optional().describe("Where the back edge lies from the front edge, [x, y] in percent of the frame. 0.5 to 2 looks solid"),
    face: z.array(z.object({ at: time, color: hex }).strict()).min(1).max(40).optional().describe("Colour of the front over time: let a light wander from letter to letter"),
  })
  .strict();
const frameNumbers = z.array(z.number().int().min(0).max(300)).max(40);
const slamMove = z
  .object({
    from: pair.describe("Width and height in the first frame, as parts of the final size. [1.8, 1] shoots together from the sides, [0.8, 2.2] is squashed into place from above"),
    pivot: pair.describe("The point of the word that stays still, 0..1 from its left and its top. Default the middle"),
    settle: z.number().min(0.03).max(3).describe("Seconds until it stands still. Default 0.4"),
    hide: frameNumbers.describe("Frames without the word, 30 per second, 0 = its first: single missing frames make it blink"),
    flash: frameNumbers.describe("Frames in which the whole word is red"),
    wave: z.object({ amount: z.number().min(0).max(2), period: z.number().min(0.05).max(5), peak: z.number().min(-2).max(2), scale: pair }).strict()
      .describe("Glitch of the first frame: rows shifted sideways by a sine (amount, period and the height of its peak in letter heights), and the word's size in that frame"),
    smear: z.boolean().describe("Motion blur on the first frame"),
    type: z.number().min(0.01).max(1).describe("Seconds per character: letters fade in one by one and nothing moves. For long captions"),
    fade: z.number().min(0.03).max(5).describe("Seconds of fading at the end"),
    dim: pair.describe("[brightness at the start, seconds until it is full]"),
    shadow: z.enum(["hard", "soft"]),
  })
  .partial().strict();
const popLine = z
  .object({
    text: z.string().min(1).max(80),
    at: time.describe("Seconds after the text starts"),
    x: z.number().min(-50).max(150), y: z.number().min(-50).max(150),
    size: z.number().min(8).max(500).describe("px at 720p"),
    look: z.enum(["glow", "neon", "sticker", "block", "wire", "chrome", "tube", "metal3d", "emblem3d", "wall3d", "cinema", "ice", "slam"]).describe("slam = a whole word that snaps into its size on a hit, see `slam` (use a condensed font), wall3d = solid letters standing on a wall in any perspective, see `places`; use it with in_scene and behind_subject, cinema = film title or subtitle whose letters fade in left to right (use a serif font), ice = condensed cyan-white title with a glow, letters appear in random order, emblem3d = solid gold letters that fall into place, light wanders over them until one stays lit, sticker = dark outline, block = black slabs, wire = star points, chrome = dark metal, tube = purple serif neon, metal3d = solid 3D letters that swing in and turn"),
    font: z.string().max(80).describe("An added font. Add .otf, .ttf or .woff2 files with import_media"),
    places: z.array(wallPlace).min(1).max(40).describe("wall3d: one place for the whole word, or one for every letter that is not a space (for a curved wall, or light that differs from letter to letter)"),
    sides: z.array(hex).length(3).describe("wall3d: colours of the dark sides, of the sides facing down, and of the thin bright edge"),
    soft: z.number().min(0).max(40).describe("wall3d: how far out of focus the letters are, px at 720p"),
    corners: z.array(z.number().min(-200).max(300)).length(8).describe("slam: x, y of the word's top left, top right, bottom right, bottom left corner in percent of the frame, for a word in slight perspective. Without it the word stands straight at x, y"),
    slam: slamMove.describe("slam: how the word comes and goes"),
    swing: z.number().min(0).max(2).describe("metal3d, emblem3d: how much it swings and turns. Default 1, 0 = still"),
    grow: z.number().min(0.2).max(4), drift: pair.describe("Movement over the text's life, [x, y] in percent of the frame"),
    colors: z.string().max(80).regex(/^[wgtpbsr]*$/).describe("One letter per character: w white, g green, t teal, p pink, b blue, s sky, r red"),
    tilt: z.number().min(-180).max(180), wobble: unit, stagger: z.number().min(0).max(1),
    arcRadius: z.number().min(20).max(2000).describe("Curve the line around a circle at x,y"),
    underline: pair.describe("Light bar under the line, [from, to] as 0..1 of its width"),
  })
  .partial({ grow: true, drift: true, colors: true, tilt: true, wobble: true, stagger: true, arcRadius: true, underline: true, font: true, swing: true, places: true, sides: true, soft: true, corners: true, slam: true })
  .strict();

export const textSchema = z
  .object({
    id: id.optional(),
    text: z.string().min(1).max(300).optional(),
    start: time.optional(),
    duration: z.number().min(0.03).max(3600).optional().describe("One frame is 0.033"),
    style: names(CAPTION_STYLES).optional().describe("pop-letters animates letter by letter and also takes `lines`"),
    x: z.number().min(0).max(100).optional().describe("Percent of the frame"),
    y: z.number().min(0).max(100).optional().describe("Percent of the frame"),
    size: z.number().min(8).max(500).optional().describe("px at 720p"),
    align: z.enum(["left", "center", "right"]).optional(),
    font: z.string().max(80).optional().describe("An added font, for metal-3d and pop-letters"),
    accents: z.array(z.string()).max(20).optional().describe("Words drawn in the accent colour"),
    word_times: z.array(time).max(60).optional().describe("Start of each word in seconds after the text starts. Default: evenly spread"),
    behind_subject: z.boolean().optional().describe("Needs a cutout on the clip below"),
    in_scene: z.boolean().optional().describe("The text stands in the V1 shot: x, y and size count on the clip's picture, and it moves, zooms, turns and blurs with the clip's camera, in the clip's colours. With behind_subject it is a title on the wall behind the character"),
    follow: followSchema("text"),
    lines: z.array(popLine).max(12).optional().describe("Exact layout for pop-letters. [] goes back to automatic layout"),
  })
  .strict();
export type TextInput = z.infer<typeof textSchema>;

export const effectSchema = z
  .object({
    id: id.optional(), kind: names(EFFECT_KINDS).optional(), start: time.optional(),
    duration: z.number().min(0.03).max(3600).optional(), intensity: unit.optional(),
    speed: z.number().min(0.1).max(3).optional(), on_beat: z.boolean().optional().describe("Pulse with the music"),
    strength: z
      .array(z.object({ at: time, value: unit }).strict())
      .max(60).optional()
      .describe("Strength over time: seconds after its start and the share of intensity, straight lines between. One effect can pulse on every hit. fade-black with it is a dimmer, 1 = black. [] removes it"),
    follow: followSchema("effect"),
    before_colors: z.boolean().optional().describe("true = works on V1's picture before its colour grade and table, so the colours sit on top of the effect. Default: over everything except stickers and text"),
  })
  .strict();
export type EffectInput = z.infer<typeof effectSchema>;

export const stickerSchema = z
  .object({
    id: id.optional(), kind: names(STICKER_KINDS).optional(), start: time.optional(),
    duration: z.number().min(0.03).max(3600).optional(),
    x: z.number().min(-50).max(150).optional(), y: z.number().min(-50).max(150).optional(),
    scale: z.number().min(0.05).max(6).optional(), opacity: unit.optional(),
    label: z.string().max(80).optional().describe("Words on the sticker. For light-fx it picks the look, see list_options"),
    layer: z.enum(["top", "behind-subject"]).optional(), color: hex.optional(),
    media: z.string().optional().describe("picture: an imported image, such as a cut-out PNG or a logo. It lies on top of everything, bars included, and scale 1 makes it as high as the frame"),
    in_scene: z.boolean().optional().describe("Stands in the V1 shot and moves, zooms and blurs with the clip's camera, like dust in the air of the room"),
    follow: followSchema("sticker"),
    ui: z
      .object({
        look: names(UI_CARD_LOOKS).describe("The looks from word on are hand-made ones for talking videos, and add_moments sets them up for you. tasks = big list that writes itself, turns, ticks off and rolls up. timeline = a clean editor timeline on which clips land one by one"),
        theme: z.enum(["light", "dark"]).describe("Default: prompt light, chat dark. headline: light = dark letters for a light background"),
        lines: z.array(z.object({ text: z.string().min(1).max(120), at: time, done: time.optional().describe("tasks: second at which the tick comes. Default when the next line starts") }).strict()).min(1).max(20)
          .describe("chat: messages, headline: lines, each with its second after the sticker starts. A chat message ending in ✓ draws a tick, one ending in ... shows waiting dots. In a headline *words between stars* get the accent colour"),
        keep: z.number().int().min(1).max(8).describe("chat and tasks: lines that stay on screen. Default 3 and 2"),
        width: z.number().min(200).max(1200).describe("prompt and timeline: px at 720p. Default 780 and 1040"),
        command: z.string().max(40).describe("prompt: words before the label in the accent colour"),
        footer: z.string().max(60).describe("prompt: small words at the bottom"),
        type: pair.describe("prompt: seconds at which typing starts and ends"),
        press: time.describe("prompt: second at which the button is pressed"),
        count: z.object({ from: z.number(), to: z.number(), start: time.optional(), end: time.optional(), prefix: z.string().max(8).optional(), suffix: z.string().max(12).optional() }).strict()
          .describe("counter: the number runs from start to end and lands with a punch"),
        clicks: z.array(time).max(40).describe("pointer: seconds of its clicks"),
        cuts: z.array(unit).min(2).max(200).describe("timeline: where clips meet, 0..1 of its length, from 0 to 1. `media` of the sticker is one picture with a frame per clip side by side"),
        land: pair.describe("timeline: the clips land one after another between these seconds"),
        play: pair.describe("timeline: the playhead crosses it between these seconds"),
        levels: z.array(unit).max(400).describe("timeline: loudness of the song from start to end, 0..1"),
        layers: z.array(z.object({ text: z.string().max(40), at: time, from: unit.optional(), to: unit.optional(), color: hex.optional() }).strict()).max(6)
          .describe("timeline: bars over the clips, each grows in at its second"),
      })
      .partial({ theme: true, lines: true, keep: true, width: true, command: true, footer: true, type: true, press: true, count: true, clicks: true, cuts: true, land: true, play: true, levels: true, layers: true })
      .strict().optional()
      .describe("ui-card only. `label` is the text of a prompt, badge or headline, the title over a counter, the name on a pointer. `color` is the accent, `path` moves it (x, y, scale)"),
    snap_open_at: time.optional().describe("cinema-bars: timeline second at which the bars open"),
    path: z
      .array(z.object({ at: time, x: z.number(), y: z.number(), scale: z.number().min(0).max(60), bend: z.number().min(-2).max(2).optional() }).strict())
      .max(60).optional().describe("light-fx, picture and ui-card: motion path, seconds after the start and percent of the frame. bend curves the bars look like a clip's lens bend"),
  })
  .strict();
export type StickerInput = z.infer<typeof stickerSchema>;

export const soundSchema = z
  .object({
    id: id.optional(), media: z.string().optional().describe("Media name or id, or a built-in sound effect such as sfx:whoosh, see list_options sounds"), start: time.optional(), source_start: time.optional(),
    duration: z.number().min(0.03).max(3600).optional(), volume: z.number().min(0).max(2).optional(),
    fade_in: z.number().min(0).max(30).optional(), fade_out: z.number().min(0).max(30).optional(),
    speed: z.number().min(0.5).max(2).optional(),
    under_voice: z.number().min(0).max(24).optional().describe("Decibels this sound goes down by itself while somebody speaks. 3 to 6 is not noticed, 0 = off. mix_sound sets it for songs"),
    peak_at: time.optional().describe("Instead of start, for effects: the timeline second its loudest moment lands on. A whoosh peaks on the cut, an impact on the hit"),
  })
  .strict();
export type SoundInput = z.infer<typeof soundSchema>;

function imageNamed(draft: DraftDocument, key: string): string {
  const found = findMedia(draft.materials.videos, key);
  if (found.kind !== "image") throw new EditError(`A picture sticker needs an image, and "${found.name}" is a video. Put videos on V2`);
  return found.id;
}

function findMedia<T extends { id: string; name: string }>(list: T[], key: string): T {
  const hits = list.filter((m) => m.id === key);
  // Imported files lose their ending, so "coin.png" and even its full path mean "coin"
  const short = key.split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{2,4}$/i, "");
  for (const name of [key, short]) if (!hits.length) hits.push(...list.filter((m) => m.name.toLowerCase() === name.toLowerCase()));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new EditError(`Two media files are named "${key}". Use the id: ${hits.map((m) => m.id).join(", ")}`);
  const known = list.map((m) => `"${m.name}" (${m.id})`).join(", ");
  throw new EditError(`No media called "${key}". ${known ? `Imported: ${known}` : "Nothing is imported yet; call import_media first"}.`);
}

/** The item to change, or undefined when a new one is being added, with or without an id of the caller's own */
function existing<T extends { id: string }>(draft: DraftDocument, list: T[], id: string | undefined, what: string, isNew: boolean, needs: string): T | undefined {
  if (!id) return undefined;
  const old = list.find((x) => x.id === id);
  if (old) return old;
  if (!isNew) throw new EditError(`No ${what} has the id "${id}". To add one under that id, give ${needs}`);
  if (ITEM_LISTS.some((k) => (draft[k] as Array<{ id: string }>).some((x) => x.id === id))) throw new EditError(`The id "${id}" is already used by something that is not a ${what}`);
  return undefined;
}
const ITEM_LISTS = ["videoSegments", "captions", "effects", "stickers", "audioSegments"] as const;

function noRepeats(inputs: Array<{ id?: string }>) {
  const ids = inputs.flatMap((i) => i.id ?? []);
  const twice = ids.find((x, i) => ids.indexOf(x) !== i);
  if (twice) throw new EditError(`The id "${twice}" is in this call twice. Nothing was changed`);
  // Ids made up for the other items of this call must not meet these
  for (const x of ids) counter = Math.max(counter, Number(/-(\d{1,9})$/.exec(x)?.[1] ?? 0));
}

let counter = 0;
function newId(prefix: string, taken: Array<{ id: string }>): string {
  let next: string;
  do next = `${prefix}-${++counter}`;
  while (taken.some((t) => t.id === next));
  return next;
}

const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new EditError(`${what}.`);
  return value;
};

/** The `follow` field of any item, ready to be spread into it */
function followed(kind: FollowKind, list: FollowInput[] | undefined, label: string): { follow?: MusicFollow[] } {
  if (!list) return {};
  if (!list.length) return { follow: undefined };
  const most: Partial<Record<string, number>> = FOLLOW_VALUES[kind];
  return {
    follow: list.map(({ value, part, amount, release }) => {
      const limit = most[value]!;
      const least = value === "strength" ? 0 : -limit;
      if (amount < least || amount > limit) throw new EditError(`${label}: follow ${value} takes an amount from ${least} to ${limit}, not ${amount}`);
      return { value: value as MusicFollow["value"], part, amount, ...(release ? { releaseUs: us(release) } : {}) };
    }),
  };
}

const describeKey = (k: TransformKeyframe) => ({ at: sec(k.offsetUs), scale: round(k.scale), x: round(k.xOffset), y: round(k.yOffset), rotation: round(k.rotationDeg), opacity: round(k.opacity), ...(k.bend ? { bend: round(k.bend) } : {}), ...(k.stretch ? { stretch: round(k.stretch) } : {}), ...(k.bow ? { bow: round(k.bow) } : {}), ...(k.bowX ? { bow_x: round(k.bowX) } : {}), ...(k.blur ? { blur: round(k.blur) } : {}), ...(k.luma ? { luma: round(k.luma) } : {}) });
/** What decides which footage a clip shows when */
const timingOf = (s: VideoSegment) => JSON.stringify([s.materialId, s.targetRange, s.sourceRange, s.speedCurve, s.speedGraph]);

function buildClip(draft: DraftDocument, input: ClipInput): VideoSegment {
  const isNew = input.media !== undefined && input.start !== undefined && input.duration !== undefined;
  const old = existing(draft, draft.videoSegments, input.id, "clip", isNew, "media, start and duration");
  const label = old ? `Clip ${old.id}` : `New clip at ${input.start ?? "?"} s`;
  const trackIndex: 0 | 1 = input.track ? (input.track === "V2" ? 1 : 0) : (old?.trackIndex ?? 0);
  const material = findMedia(draft.materials.videos, input.media ?? need(old?.materialId, `${label}: media is missing`));

  const startUs = input.start !== undefined ? onFrame(input.start) : need(old?.targetRange.startUs, `${label}: start is missing`);
  const durationUs = endAfter(startUs, input.duration !== undefined ? us(input.duration) : need(old?.targetRange.durationUs, `${label}: duration is missing`));
  const oldSpeed = old ? old.sourceRange.durationUs / old.targetRange.durationUs : 1;
  const srcStart = input.source_start !== undefined ? us(input.source_start) : (old?.sourceRange.startUs ?? 0);
  const srcDur =
    input.source_duration !== undefined ? us(input.source_duration) : Math.round(durationUs * (input.speed ?? oldSpeed));
  // A frame of slack: probed lengths and real lengths differ by a hair
  if (material.kind === "video" && srcStart + srcDur > material.durationUs + 40_000) {
    throw new EditError(
      `${label} needs footage from ${sec(srcStart)} to ${sec(srcStart + srcDur)} s, but "${material.name}" is ${sec(material.durationUs)} s long. Lower source_start, source_duration or speed`
    );
  }

  const seg: VideoSegment = old
    ? structuredClone(old)
    : {
        id: input.id ?? newId("clip", draft.videoSegments),
        materialId: material.id,
        sourceRange: { startUs: 0, durationUs: 0 },
        targetRange: { startUs: 0, durationUs: 0 },
        speed: 1,
        transitionIn: { kind: "none", durationUs: 0 },
        ...createDefaultSegmentFields(trackIndex),
        scale: 1, xOffset: 0, yOffset: 0, fitMode: "cover", muted: true, wholeFootage: true,
      };
  Object.assign(seg, {
    materialId: material.id,
    trackIndex,
    targetRange: { startUs, durationUs },
    sourceRange: { startUs: srcStart, durationUs: srcDur },
    speed: srcDur / durationUs,
  });
  Object.assign(
    seg,
    defined({
      fitMode: input.fit, scale: input.scale, xOffset: input.x, yOffset: input.y, rotationDeg: input.rotation,
      opacity: input.opacity, flipH: input.flip_h, flipV: input.flip_v, keyframeInterpolation: input.keyframe_flow,
      mirrorEdges: input.mirror_edges, motionBlur: input.motion_blur, colorsFirst: input.colors_first,
    })
  );
  if (input.crop) seg.crop = { ...seg.crop, ...input.crop };
  if (input.volume !== undefined) Object.assign(seg, { volume: input.volume, muted: input.volume === 0 });

  if (input.speed_keys) {
    const graph = sanitizeSpeedGraph(input.speed_keys);
    if (!graph) throw new EditError(`${label}: speed_keys needs at least two different positions`);
    Object.assign(seg, { speedCurve: "custom", speedGraph: graph });
  } else if (input.speed_curve === "custom") {
    if (!seg.speedGraph) throw new EditError(`${label}: speed_curve "custom" needs speed_keys`);
    seg.speedCurve = "custom";
  } else if (input.speed_curve) {
    seg.speedCurve = input.speed_curve;
    delete seg.speedGraph;
  }

  if (input.keyframes) {
    // A clip cut in two keeps the camera keys of the whole clip, and those may come back
    const known = seg.keyframes.map((k) => k.offsetUs);
    // A key sent back unchanged stays part of its hit move, so the move can still be taken off
    const ofHits = new Map(seg.keyframes.filter((k) => k.hit).map((k) => [JSON.stringify(describeKey(k)), k]));
    const far = (at: number) => (at < -501_000 || at > durationUs + 501_000) && !known.some((k) => Math.abs(k - at) < 2_000);
    seg.keyframes = [...input.keyframes]
      .sort((a, b) => a.at - b.at)
      .map((k, i): TransformKeyframe => {
        if (far(us(k.at))) throw new EditError(`${label}: a keyframe at ${k.at} s is ${k.at < 0 ? "before the clip starts" : `after the clip ends (${sec(durationUs)} s)`}`);
        const key: TransformKeyframe = {
          id: `${seg.id}-k${i}`,
          offsetUs: us(k.at),
          scale: k.scale ?? seg.scale,
          xOffset: k.x ?? seg.xOffset,
          yOffset: k.y ?? seg.yOffset,
          rotationDeg: k.rotation ?? seg.rotationDeg,
          opacity: k.opacity ?? seg.opacity,
          ...(k.bend ? { bend: k.bend } : {}),
          ...(k.stretch ? { stretch: k.stretch } : {}),
          ...(k.bow ? { bow: k.bow } : {}),
          ...(k.bow_x ? { bowX: k.bow_x } : {}),
          ...(k.blur ? { blur: k.blur } : {}),
          ...(k.luma ? { luma: k.luma } : {}),
        };
        const same = ofHits.get(JSON.stringify(describeKey(key)));
        return same ? { ...same, id: same.id.startsWith(HIT_ID) ? same.id : key.id } : key;
      });
  }
  // Hit moves made this clip's keys flow; without them, or when told so, it eases again
  if (seg.forHits?.eased && (input.keyframe_flow === "ease" || !hasHitMoves(seg))) {
    delete seg.forHits.eased;
    seg.keyframeInterpolation = input.keyframe_flow ?? "ease";
  }
  if (input.transition) {
    const { kind, duration, center_x, center_y, angle, feather, prism } = input.transition;
    if (trackIndex === 1 && kind !== "none") throw new EditError(`${label}: transitions work on V1 only. Fade V2 clips with opacity keyframes`);
    const params = defined({ centerX: center_x, centerY: center_y, angleDeg: angle, feather, prism });
    seg.transitionIn = {
      kind,
      durationUs: kind === "none" ? 0 : us(duration ?? 0.34),
      ...(Object.keys(params).length ? { params } : {}),
    };
  }
  for (const part of input.remove ?? []) {
    if (part === "transition") seg.transitionIn = { kind: "none", durationUs: 0 };
    else if (part === "speed_curve") {
      seg.speedCurve = "none";
      delete seg.speedGraph;
    } else if (part === "lut") {
      delete seg.lutOverride;
      delete seg.lutKeys;
    } else delete seg[({ motion: "motionRig", cutout: "mask", card: "cornerPin", grade: "gradeOverride", window: "window", nest: "nest", screen: "screen" } as const)[part]];
  }
  if (input.nest) {
    if (trackIndex === 0) throw new EditError(`${label}: nest works on V2, over a V1 clip that shows between the copies`);
    const { x, y, ratio, copies, depths, turn } = input.nest;
    if ((ratio === undefined) === (depths === undefined)) throw new EditError(`${label}: nest takes either ratio or depths`);
    seg.nest = { x, y, ratio: ratio ?? 1, copies: depths?.length ?? copies ?? 6, ...(depths ? { depths } : {}), ...(turn ? { turnDeg: turn } : {}) };
  }
  if (input.motion) {
    const m = input.motion;
    seg.motionRig = {
      ...(seg.motionRig ?? { inPreset: "none", outPreset: "none" }),
      ...defined({
        inPreset: m.in, outPreset: m.out, inDurSec: m.in_duration, outDurSec: m.out_duration, anchorX: m.anchor_x, anchorY: m.anchor_y,
        secondaryScale: m.drift, circularShake: m.shake, swingDeg: m.swing, swingFreqHz: m.swing_hz, velocityBlur: m.blur,
      }),
    };
  }
  if (input.cutout) {
    const c = input.cutout;
    seg.mask = {
      ...(seg.mask ?? { bgMode: "dim-bg", rimGlow: 0.5, rimColor: "#54fce2", feather: 0.2 }),
      kind: "ai-matte",
      ...defined({
        bgMode: c.background, rimGlow: c.rim_glow, rimColor: c.rim_color, rimReach: c.rim_reach, feather: c.feather, defocus: c.defocus,
        revealOriginalAtSec: c.reveal_original_at, stickersBehindSubject: c.overlays_behind,
        matteMaterialId: c.matte === undefined ? undefined : findMedia(draft.materials.videos, c.matte).id,
      }),
    };
  }
  if (input.card) {
    seg.cornerPin = {
      border: input.card.border ?? seg.cornerPin?.border ?? 8,
      keys: [...input.card.keys].sort((a, b) => a.at - b.at) as NonNullable<VideoSegment["cornerPin"]>["keys"],
    };
  }
  if (input.screen) {
    const { look, ratio, backdrop, shadow, edge, keys } = input.screen;
    if (backdrop && trackIndex === 1) throw new EditError(`${label}: a backdrop works on V1 only, V2 shows V1 behind it`);
    if (seg.cornerPin) throw new EditError(`${label}: use screen or card, not both. remove: ["card"] takes the old one off`);
    let last: ScreenPose = { at: 0, x: 50, y: 50, scale: 0.8, turn: 0, tilt: 0, roll: 0, lookX: 0.5, lookY: 0.5 };
    seg.screen = {
      look, ...defined({ ratio, shadow, edge, backdrop: backdrop as [string, string] | undefined }),
      keys: [...keys].sort((a, b) => a.at - b.at).map(({ look_at, ease, show, ...k }) => {
        const { ease: _, ...before } = last;
        return (last = { ...before, ...k, ...(look_at ? { lookX: look_at[0], lookY: look_at[1] } : {}), ...(show ? { left: show[0], right: show[1] } : {}), ...(ease ? { ease } : {}) });
      }),
    };
  }
  if (input.luma_soft !== undefined) seg.lumaSoft = input.luma_soft;
  if (input.grade) seg.gradeOverride = input.grade;
  if (input.lut && input.lut_keys?.length) throw new EditError(`${label}: use lut or lut_keys, not both`);
  if (input.lut) seg.lutOverride = input.lut;
  if (input.lut || input.lut_keys) delete seg.lutKeys;
  if (input.lut_keys?.length) {
    delete seg.lutOverride;
    seg.lutKeys = [...input.lut_keys].sort((a, b) => a.at - b.at).map((k) => ({ offsetUs: us(k.at), lutId: k.lut }));
  }
  if (input.window) seg.window = input.window as NonNullable<VideoSegment["window"]>;
  Object.assign(seg, followed("clip", input.follow, label));
  if (old && timingOf(old) !== timingOf(seg)) delete seg.land;
  return seg;
}

function landed(draft: DraftDocument, seg: VideoSegment, { moment, at }: NonNullable<ClipInput["land"]>): VideoSegment {
  const material = draft.materials.videos.find((m) => m.id === seg.materialId)!;
  try {
    return landOn(seg, material, { sourceUs: us(moment), atUs: onFrame(at) });
  } catch (err) {
    throw new EditError(`Clip ${seg.id}: ${err instanceof Error ? err.message : err}`);
  }
}

/** Footage of the clips that get a `land`; its shots have to be known first */
export function footageToLand(draft: DraftDocument, inputs: ClipInput[]): FootageParts {
  const of = (c: ClipInput) => (c.media ? findMedia(draft.materials.videos, c.media).id : draft.videoSegments.find((s) => s.id === c.id)?.materialId);
  const parts: FootageParts = {};
  for (const c of inputs) {
    const media = c.land && of(c);
    if (!c.land || !media) continue;
    const [startUs, endUs] = [us(c.land.moment - 10), us(c.land.moment + 10)];
    const known = parts[media];
    parts[media] = { startUs: Math.max(0, Math.min(startUs, known?.startUs ?? startUs)), endUs: Math.max(endUs, known?.endUs ?? endUs) };
  }
  return parts;
}

/** Update by id or add; `replace` starts from an empty list */
function upsert<T extends { id: string }>(list: T[], items: T[]): T[] {
  const byId = new Map(list.map((x) => [x.id, x]));
  for (const x of items) byId.set(x.id, x);
  return [...byId.values()];
}

/** Just under one frame at 60 fps */
const SLIVER_US = 16_000;

export function setClips(draft: DraftDocument, inputs: ClipInput[], replace: boolean): DraftDocument {
  noRepeats(inputs);
  const next = structuredClone(draft);
  const built: VideoSegment[] = [];
  const nameOf = (s: VideoSegment) => {
    const n = built.findIndex((b) => b.id === s.id);
    return n < 0 ? s.id : `${inputs[n].id ?? "a new clip"} (number ${n + 1} in this call)`;
  };
  for (const input of inputs) {
    const seg = buildClip(next, input);
    built.push(seg);
    next.videoSegments = upsert(next.videoSegments, [seg]);
  }
  if (replace) next.videoSegments = upsert([], built);
  next.videoSegments.sort((a, b) => a.trackIndex - b.trackIndex || a.targetRange.startUs - b.targetRange.startUs);
  for (const track of [0, 1] as const) {
    const list = next.videoSegments.filter((s) => s.trackIndex === track);
    list.forEach((s, i) => {
      const prev = list[i - 1];
      if (!prev) return;
      const overlap = prev.targetRange.startUs + prev.targetRange.durationUs - s.targetRange.startUs;
      if (overlap > 2000) {
        throw new EditError(
          `Clips overlap by ${sec(overlap)} s on V${track + 1} at ${sec(s.targetRange.startUs)} s: ${nameOf(prev)} and ${nameOf(s)}. Nothing was changed. Shorten or move one of them, or start over with replace_all: true (files a person drops in are on V1 already)`
        );
      }
      // Rounded seconds must not leave a sliver of overlap, or a gap too short to see that still exports as a black frame
      if (overlap > -SLIVER_US) prev.targetRange.durationUs -= overlap;
    });
    if (list[0]) list[0].transitionIn = { kind: "none", durationUs: 0 };
  }
  // Last, because the ramp counts on the clip's final length
  const landing = new Map(inputs.flatMap((c, i) => (c.land ? [[built[i].id, c.land] as const] : [])));
  next.videoSegments = next.videoSegments.map((s) => (landing.has(s.id) ? landed(next, s, landing.get(s.id)!) : s));
  return finish(next);
}

export function setTexts(draft: DraftDocument, inputs: TextInput[], replace: boolean): DraftDocument {
  noRepeats(inputs);
  const next = structuredClone(draft);
  const built = inputs.map((t, i): KineticCaptionClip => {
    const isNew = (t.text !== undefined || Boolean(t.lines?.length)) && t.start !== undefined && t.duration !== undefined;
    const old = existing(next, next.captions, t.id, "text", isNew, "text or lines, start and duration");
    const label = old ? `Text ${old.id}` : `New text ${i + 1}`;
    const startUs = t.start !== undefined ? onFrame(t.start) : need(old?.startUs, `${label}: start is missing`);
    const durationUs = endAfter(startUs, t.duration !== undefined ? us(t.duration) : need(old?.durationUs, `${label}: duration is missing`));
    const text = t.text ?? (t.lines?.length ? t.lines.map((l) => l.text).join(" ") : undefined) ?? old?.words.map((w) => w.text).join(" ");
    const tokens = need(text, `${label}: text is missing`).trim().split(/\s+/);
    const same = old && old.words.length === tokens.length ? old.words : undefined;
    const accents = t.accents?.map((a) => a.toLowerCase()) ?? old?.words.filter((w) => w.accent).map((w) => w.text.toLowerCase()) ?? [];
    const step = Math.min(durationUs / tokens.length, 320_000);
    const words = tokens.map((w, k) => {
      const offset = t.word_times?.[k] !== undefined ? us(t.word_times[k]) : same ? same[k].startUs - old!.startUs : Math.round(k * step);
      return { text: w, startUs: startUs + Math.min(offset, durationUs), endUs: startUs + durationUs, ...(accents.includes(w.toLowerCase()) ? { accent: true } : {}) };
    });
    const clip: KineticCaptionClip = {
      ...(old ?? { id: t.id ?? newId("text", next.captions), style: "zyper-cinematic", xPercent: 50, yPercent: 72, align: "center", fontSizePx: 72 }),
      startUs, durationUs, words,
      ...defined({ style: t.style, xPercent: t.x, yPercent: t.y, fontSizePx: t.size, align: t.align, font: t.font, behindSubject: t.behind_subject, inScene: t.in_scene }),
      ...followed("text", t.follow, label),
    };
    for (const line of t.lines ?? []) {
      const letters = line.text.replaceAll(" ", "").length;
      const places = line.places?.length ?? 1;
      if (places !== 1 && places !== letters) throw new EditError(`"${line.text}" has ${letters} letters but ${places} places. Give one place for the whole word, or one per letter`);
      if (line.places && line.look !== "wall3d") throw new EditError(`"${line.text}": places need the look "wall3d"`);
    }
    if (t.lines ? !t.lines.length : t.text !== undefined) delete clip.pop;
    else if (t.lines) Object.assign(clip, { pop: t.lines, style: "pop-letters" });
    return clip;
  });
  next.captions = upsert(replace ? [] : next.captions, built).sort((a, b) => a.startUs - b.startUs);
  return finish(next);
}

export function setOverlays(draft: DraftDocument, effects: EffectInput[], stickers: StickerInput[], replace: boolean): DraftDocument {
  noRepeats([...effects, ...stickers]);
  const next = structuredClone(draft);
  const end = Math.max(us(1), next.durationUs);
  const fx = effects.map((e) => {
    const old = existing(next, next.effects, e.id, "effect", e.kind !== undefined, "its kind");
    const kind = e.kind ?? need(old?.kind, "An effect has no kind");
    const meta = EFFECT_CATALOG.find((c) => c.kind === kind)!;
    const startUs = e.start !== undefined ? onFrame(e.start) : (old?.startUs ?? 0);
    return {
      ...(old ?? {
        id: e.id ?? newId("fx", next.effects), enabled: true, zOrder: 100 + counter,
        intensity: meta.defaultIntensity, speed: meta.defaultSpeed, beatReactive: meta.defaultBeatReactive,
      }),
      kind, name: meta.name, startUs,
      durationUs: e.duration !== undefined ? endAfter(startUs, us(e.duration)) : (old?.durationUs ?? Math.max(30_000, end - startUs)),
      ...defined({ intensity: e.intensity, speed: e.speed, beatReactive: e.on_beat, underGrade: e.before_colors }),
      ...(e.strength && { strength: e.strength.length ? e.strength.map((k) => ({ atUs: us(k.at), value: k.value })).sort((a, b) => a.atUs - b.atUs) : undefined }),
      ...followed("effect", e.follow, `Effect ${old?.id ?? kind}`),
    } as DraftDocument["effects"][number];
  });
  const st = stickers.map((s) => {
    const old = existing(next, next.stickers, s.id, "sticker", s.kind !== undefined, "its kind");
    const kind = s.kind ?? need(old?.kind, "A sticker has no kind");
    const meta = STICKER_CATALOG.find((c) => c.kind === kind)!;
    const startUs = s.start !== undefined ? onFrame(s.start) : (old?.startUs ?? 0);
    if (s.ui && kind !== "ui-card") throw new EditError(`Sticker ${old?.id ?? kind}: ui is for the kind "ui-card"`);
    if (kind === "ui-card" && !s.ui && !old?.ui) throw new EditError('A ui-card needs `ui`, at least { "look": "badge" }');
    return {
      ...(old ?? {
        id: s.id ?? newId("sticker", next.stickers), xPercent: meta.defaultX, yPercent: meta.defaultY,
        scale: meta.defaultScale, opacity: 1, labelText: kind === "ui-card" ? "" : meta.defaultLabel,
        ...(kind === "behind-text" ? { layer: "behind-subject" } : {}),
      }),
      kind, name: meta.name, startUs,
      durationUs: s.duration !== undefined ? endAfter(startUs, us(s.duration)) : (old?.durationUs ?? Math.max(30_000, end - startUs)),
      ...defined({
        xPercent: s.x, yPercent: s.y, scale: s.scale, opacity: s.opacity, labelText: s.label, layer: s.layer, colorHex: s.color,
        path: s.path, ui: s.ui, inScene: s.in_scene, materialId: s.media === undefined ? undefined : imageNamed(next, s.media), snapOpenAtUs: s.snap_open_at === undefined ? undefined : us(s.snap_open_at),
      }),
      ...followed("sticker", s.follow, `Sticker ${old?.id ?? kind}`),
    } as DraftDocument["stickers"][number];
  });
  next.effects = upsert(replace ? [] : next.effects, fx);
  next.stickers = upsert(replace ? [] : next.stickers, st).sort((a, b) => a.startUs - b.startUs);
  return finish(next);
}

/** Built-in sound effects are named "sfx:whoosh" and need no file */
export function builtInSounds(sounds: SoundInput[]): SfxKind[] {
  return sounds.flatMap((s) => {
    if (!s.media?.startsWith("sfx:")) return [];
    const found = SFX_CATALOG.find((x) => x.kind === s.media!.slice(4));
    if (!found) throw new EditError(`No sound effect called "${s.media}". Use one of: ${SFX_CATALOG.map((x) => `sfx:${x.kind}`).join(", ")}`);
    return [found.kind];
  });
}

/** Turns peak_at into a start. A sound that would have to begin before the video loses its first part */
export async function onItsPeak(draft: DraftDocument, input: SoundInput, loudest: (mediaId: string, from: number, to: number) => Promise<number | null>): Promise<SoundInput> {
  const { peak_at, ...sound } = input;
  if (peak_at === undefined) return sound;
  if (sound.start !== undefined) throw new EditError("Give a sound either start or peak_at");
  const old = draft.audioSegments.find((s) => s.id === sound.id);
  const material = findMedia(draft.materials.audios, sound.media?.replace(/^sfx:/, "audio-sfx-") ?? need(old?.materialId, "A new sound needs media"));
  const from = sound.source_start ?? (old ? old.sourceRange.startUs / US_PER_SEC : 0);
  const speed = sound.speed ?? old?.speed ?? 1;
  const length = sound.duration ?? (old ? old.targetRange.durationUs / US_PER_SEC : Infinity);
  const peak = await loudest(material.id, from, Math.min(material.durationUs / US_PER_SEC, from + length * speed));
  if (peak === null) throw new EditError(`"${material.name}" is not loaded, so its loudest moment is not known. Use start`);
  const start = peak_at - (peak - from) / speed;
  if (start >= 0) return { ...sound, start: sec(us(start)) };
  const late = -start * speed;
  return { ...sound, start: 0, source_start: sec(us(from + late)), ...(sound.duration ? { duration: Math.max(0.03, sec(us(sound.duration + start))) } : {}) };
}

export function setSounds(draft: DraftDocument, inputs: SoundInput[], replace: boolean): DraftDocument {
  noRepeats(inputs);
  const next = structuredClone(draft);
  const built = inputs.map((a) => {
    const old = existing(next, next.audioSegments, a.id, "sound", a.media !== undefined, "its media");
    const material = findMedia(next.materials.audios, a.media?.replace(/^sfx:/, "audio-sfx-") ?? need(old?.materialId, "A new sound needs media"));
    const seg = old ?? createDefaultAudioSegment(a.id ?? newId("sound", next.audioSegments), material.id, material.durationUs, 0);
    const from = a.source_start !== undefined ? us(a.source_start) : seg.sourceRange.startUs;
    const speed = a.speed ?? (old?.materialId === material.id ? old.speed : 1);
    const left = Math.round((material.durationUs - from) / speed);
    if (left <= 0) throw new EditError(`source_start is past the end of "${material.name}" (${sec(material.durationUs)} s)`);
    const wanted = a.duration !== undefined ? us(a.duration) : old ? seg.targetRange.durationUs : left;
    if (wanted > left + 40_000) throw new EditError(`"${material.name}" has only ${sec(left)} s left after ${sec(from)} s`);
    const durationUs = Math.min(wanted, left);
    if (material.kind !== "sfx" && material.kind !== "voiceover") next.activeAudioId = material.id;
    return {
      ...seg, materialId: material.id, speed,
      sourceRange: { startUs: from, durationUs: Math.round(durationUs * speed) },
      targetRange: { startUs: a.start !== undefined ? us(a.start) : seg.targetRange.startUs, durationUs },
      ...defined({ volume: a.volume, fadeInUs: a.fade_in === undefined ? undefined : us(a.fade_in), fadeOutUs: a.fade_out === undefined ? undefined : us(a.fade_out), underVoiceDb: a.under_voice }),
    };
  });
  next.audioSegments = upsert(replace ? [] : next.audioSegments, built);
  return finish(next);
}

export function deleteItems(draft: DraftDocument, ids: string[]): DraftDocument {
  const next = structuredClone(draft);
  const lists = ITEM_LISTS;
  const known = new Set(lists.flatMap((k) => (next[k] as Array<{ id: string }>).map((x) => x.id)));
  const missing = ids.filter((i) => !known.has(i));
  if (missing.length) throw new EditError(`Nothing was deleted: no item has the id ${missing.join(", ")}`);
  for (const k of lists) (next[k] as Array<{ id: string }>) = (next[k] as Array<{ id: string }>).filter((x) => !ids.includes(x.id));
  return finish(next);
}

export function finish(draft: DraftDocument): DraftDocument {
  const ends = [...draft.videoSegments, ...draft.audioSegments].map((s) => s.targetRange.startUs + s.targetRange.durationUs);
  const others = [...draft.captions, ...draft.effects, ...draft.stickers].map((s) => s.startUs + s.durationUs);
  draft.durationUs = Math.max(0, ...ends, ...others);
  return draft;
}

export const followsMusic = (draft: DraftDocument) =>
  [draft.videoSegments, draft.captions, draft.effects, draft.stickers].some((list) => (list as Array<{ follow?: MusicFollow[] }>).some((x) => x.follow?.length));

/** The first hard cut of the footage inside this stretch. The scan can be a frame off, so the very ends do not count */
export const cutInside = (material: VideoMaterial | undefined, fromUs: number, toUs: number) =>
  material?.sceneCuts?.cutsUs.find((t) => t > fromUs + 60_000 && t < toUs - 60_000);

/** Things that are allowed but usually mistakes */
export function warnings(draft: DraftDocument, hasMatte: (id: string) => boolean): string[] {
  const out: string[] = [];
  const v1 = draft.videoSegments.filter((s) => s.trackIndex === 0);
  let cursor = 0;
  for (const s of v1) {
    if (s.targetRange.startUs > cursor) out.push(`Black gap on V1 from ${sec(cursor)} to ${sec(s.targetRange.startUs)} s`);
    cursor = s.targetRange.startUs + s.targetRange.durationUs;
  }
  if (v1.length && draft.durationUs - cursor > 100_000) out.push(`V1 ends at ${sec(cursor)} s but the project runs to ${sec(draft.durationUs)} s, so the end is black`);
  const bare = draft.videoSegments.filter((s) => s.mask?.kind === "ai-matte" && !(s.mask.matteMaterialId && hasMatte(s.mask.matteMaterialId)));
  if (bare.length) out.push(`Cutout set but no matte yet: ${bare.map((s) => s.id).join(", ")}. Call make_cutouts`);
  const moves = ["bend", "blur", "shake", "turn", "x", "y"];
  const open = v1.filter((s) => !s.mirrorEdges && !s.motionBlur && s.follow?.some((f) => moves.includes(f.value)));
  if (open.length) out.push(`These clips follow the music without mirror_edges or motion_blur, so black edges can show and bend and blur do nothing: ${open.map((s) => s.id).join(", ")}`);
  const crossing = draft.videoSegments.flatMap((s) => {
    const cut = cutInside(draft.materials.videos.find((m) => m.id === s.materialId), s.sourceRange.startUs, s.sourceRange.startUs + s.sourceRange.durationUs);
    return cut === undefined ? [] : [`${s.id} (footage cut at ${sec(cut)} s)`];
  });
  if (crossing.length) out.push(`These clips run over a cut in the footage, so another shot shows up inside them: ${crossing.slice(0, 6).join(", ")}${crossing.length > 6 ? ` and ${crossing.length - 6} more` : ""}. Change source_start or source_duration, unless it is meant`);
  if (followsMusic(draft) && !activeBeatMap(draft)) out.push("Something follows the music, but the project has no song. Place one with set_project");
  // A song the person dropped in lies on the timeline already, and the agent's own one comes on top
  const songs = draft.audioSegments.filter((a) => !a.muted && a.volume > 0.2 && a.targetRange.durationUs > 8 * US_PER_SEC);
  const doubled = songs.flatMap((a, i) => songs.slice(i + 1).filter((b) => {
    const both = Math.min(a.targetRange.startUs + a.targetRange.durationUs, b.targetRange.startUs + b.targetRange.durationUs) - Math.max(a.targetRange.startUs, b.targetRange.startUs);
    return a.materialId === b.materialId && both > US_PER_SEC;
  }).map((b) => `${a.id} and ${b.id}`));
  if (doubled.length) out.push(`The same song plays twice at once: ${doubled.join("; ")}. Delete one, or set the sounds again with replace_sounds: true`);
  return out;
}

const trim = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== false && !(Array.isArray(v) && !v.length)));
const round = (n: number) => Math.round(n * 1000) / 1000;

const describeFollow = (list: MusicFollow[] | undefined, full: boolean) =>
  list?.map((f) => (full ? { value: f.value, part: f.part, amount: f.amount, ...(f.releaseUs ? { release: sec(f.releaseUs) } : {}) } : `${f.value} on ${f.part}`));

/** One clip in the same words set_clips takes. `full` adds keyframes, speed keys and card corners */
function describeClip(draft: DraftDocument, s: VideoSegment, full: boolean) {
  const media = draft.materials.videos.find((m) => m.id === s.materialId);
  const unique = draft.materials.videos.filter((m) => m.name === media?.name).length === 1;
  const matte = draft.materials.videos.find((m) => m.id === s.mask?.matteMaterialId);
  const p = s.transitionIn.params;
  return trim({
    id: s.id, media: unique ? media?.name : s.materialId, track: `V${s.trackIndex + 1}`,
    start: sec(s.targetRange.startUs), duration: sec(s.targetRange.durationUs),
    source_start: sec(s.sourceRange.startUs), source_duration: sec(s.sourceRange.durationUs),
    speed_curve: s.speedCurve === "none" ? undefined : s.speedCurve,
    speed_keys: full ? s.speedGraph?.map((k) => ({ u: round(k.u), rate: round(k.rate) })) : undefined,
    fit: s.fitMode === "cover" ? undefined : s.fitMode,
    scale: s.scale === 1 ? undefined : round(s.scale), x: round(s.xOffset) || undefined, y: round(s.yOffset) || undefined,
    rotation: round(s.rotationDeg) || undefined, opacity: s.opacity === 1 ? undefined : s.opacity,
    flip_h: s.flipH, flip_v: s.flipV,
    crop: Object.values(s.crop).some(Boolean) ? s.crop : undefined,
    keyframes: full
      ? s.keyframes.map(describeKey)
      : s.keyframes.length ? `${s.keyframes.length} keys` : undefined,
    keyframe_flow: s.keyframes.length ? s.keyframeInterpolation : undefined, luma_soft: s.lumaSoft,
    mirror_edges: s.mirrorEdges || undefined, motion_blur: s.motionBlur || undefined, colors_first: s.colorsFirst || undefined,
    nest: s.nest && trim({ x: s.nest.x, y: s.nest.y, ...(s.nest.depths ? { depths: s.nest.depths } : { ratio: s.nest.ratio, copies: s.nest.copies }), turn: s.nest.turnDeg }),
    transition: s.transitionIn.kind === "none" ? undefined
      : trim({ kind: s.transitionIn.kind, duration: sec(s.transitionIn.durationUs), center_x: p?.centerX, center_y: p?.centerY, angle: p?.angleDeg, feather: p?.feather, prism: p?.prism }),
    cut_in: s.cutIn && trim({ kind: s.cutIn.kind, direction: s.cutIn.direction, strength: round(s.cutIn.strength), focus: s.cutIn.focus && [round(s.cutIn.focus.x), round(s.cutIn.focus.y)] }),
    cut_out: s.cutOut && trim({ kind: s.cutOut.kind, direction: s.cutOut.direction, strength: round(s.cutOut.strength), focus: s.cutOut.focus && [round(s.cutOut.focus.x), round(s.cutOut.focus.y)] }),
    motion: s.motionRig && trim({
      in: s.motionRig.inPreset, out: s.motionRig.outPreset, in_duration: s.motionRig.inDurSec, out_duration: s.motionRig.outDurSec,
      anchor_x: s.motionRig.anchorX, anchor_y: s.motionRig.anchorY, drift: s.motionRig.secondaryScale, shake: s.motionRig.circularShake,
      swing: s.motionRig.swingDeg, swing_hz: s.motionRig.swingFreqHz, blur: s.motionRig.velocityBlur,
    }),
    cutout: s.mask?.kind === "ai-matte"
      ? trim({ background: s.mask.bgMode, matte: matte?.name, rim_glow: s.mask.rimGlow, rim_color: s.mask.rimColor, rim_reach: s.mask.rimReach, feather: s.mask.feather, defocus: s.mask.defocus, reveal_original_at: s.mask.revealOriginalAtSec, overlays_behind: s.mask.stickersBehindSubject })
      : undefined,
    screen: s.screen && (full
      ? { ...s.screen, keys: s.screen.keys.map(({ lookX, lookY, left, right, ...k }) => ({ ...k, look_at: [lookX, lookY], ...(left === undefined && right === undefined ? {} : { show: [left ?? 0, right ?? 1] }) })) }
      : `${s.screen.look}, ${s.screen.keys.length} keys`),
    card: s.cornerPin && (full ? s.cornerPin : `${s.cornerPin.keys.length} keys`),
    grade: s.gradeOverride, lut: s.lutOverride === "none" ? undefined : s.lutOverride, window: s.window,
    lut_keys: s.lutKeys && (full ? s.lutKeys.map((k) => ({ at: sec(k.offsetUs), lut: k.lutId })) : `${s.lutKeys.length} keys`),
    land: s.land && (full ? { moment: sec(s.land.sourceUs), at: sec(s.land.atUs) } : `at ${sec(s.land.atUs)}`),
    follow: describeFollow(s.follow, full),
    volume: s.muted ? undefined : s.volume,
  });
}

export function describeProject(draft: DraftDocument, ids?: string[]) {
  const pick = <T extends { id: string }>(list: T[]) => (ids ? list.filter((x) => ids.includes(x.id)) : list);
  const full = Boolean(ids);
  const song = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  const { plan, shots: seen = [] } = draft.director ?? {};
  const items = {
    clips: pick(draft.videoSegments).map((s) => describeClip(draft, s, full)),
    // The captions of a talk follow its words by themselves, so they are not listed one by one
    talk_captions: !ids && draft.talk ? { style: draft.talk.style, lines: draft.captions.filter((c) => c.id.startsWith(TALK_LINE)).length, keywords: draft.talk.keywords, y: draft.talk.yPercent } : undefined,
    texts: pick(draft.captions).filter((c) => full || !draft.talk || !c.id.startsWith(TALK_LINE)).map((c) => trim({
      id: c.id, text: c.words.map((w) => w.text).join(" "), start: sec(c.startUs), duration: sec(c.durationUs), style: c.style,
      x: c.xPercent, y: c.yPercent, size: c.fontSizePx, font: c.font, align: c.align, behind_subject: c.behindSubject, in_scene: c.inScene,
      accents: c.words.filter((w) => w.accent).map((w) => w.text), lines: full ? c.pop : undefined, follow: describeFollow(c.follow, full),
      word_times: full ? c.words.map((w) => sec(w.startUs - c.startUs)) : undefined,
    })),
    effects: pick(draft.effects).map((e) => ({ id: e.id, kind: e.kind, start: sec(e.startUs), duration: sec(e.durationUs), intensity: round(e.intensity), speed: e.speed, on_beat: e.beatReactive, before_colors: e.underGrade || undefined, follow: describeFollow(e.follow, full), ...(e.strength && { strength: e.strength.map((k) => ({ at: sec(k.atUs), value: round(k.value) })) }) })),
    stickers: pick(draft.stickers).map((s) => trim({ id: s.id, kind: s.kind, label: s.labelText, start: sec(s.startUs), duration: sec(s.durationUs), x: s.xPercent, y: s.yPercent, scale: s.scale, opacity: s.opacity, layer: s.layer, in_scene: s.inScene, media: s.materialId, color: s.colorHex, path: full ? s.path : undefined, ui: s.ui && (full ? s.ui : s.ui.look), follow: describeFollow(s.follow, full), snap_open_at: s.snapOpenAtUs === undefined ? undefined : sec(s.snapOpenAtUs) })),
    sounds: pick(draft.audioSegments).map((a) => ({ id: a.id, media: draft.materials.audios.find((m) => m.id === a.materialId)?.name, start: sec(a.targetRange.startUs), duration: sec(a.targetRange.durationUs), source_start: sec(a.sourceRange.startUs), speed: a.speed === 1 ? undefined : a.speed, volume: a.volume, fade_in: sec(a.fadeInUs), fade_out: sec(a.fadeOutUs), under_voice: a.underVoiceDb || undefined })),
  };
  if (ids) return items;
  const { lutId, lutIntensity, ...grade } = draft.colorGrade;
  return {
    name: draft.name, aspect: draft.aspectRatio, fps: draft.fps, duration: sec(draft.durationUs),
    grade: trim(Object.fromEntries(Object.entries(grade).map(([k, v]) => [k, v || undefined]))),
    lut: lutId === "none" ? undefined : { id: lutId, strength: lutIntensity },
    song: song && { media: song.name, bpm: song.beatMap.bpm },
    idea: plan?.idea, shots_noted: seen.length || undefined,
    media: describeMedia(draft),
    ...items,
  };
}

export function describeMedia(draft: DraftDocument) {
  return [
    ...draft.materials.videos.map((m) => ({ id: m.id, name: m.name, type: m.kind, duration: m.kind === "image" ? undefined : sec(m.durationUs), size: `${m.width}x${m.height}`, words: m.speech?.words.length })),
    ...draft.materials.audios.map((m) => ({ id: m.id, name: m.name, type: "audio", duration: sec(m.durationUs), bpm: m.beatMap.bpm })),
  ];
}

/** The song a tool works on: the one named, or the one in use */
export function songOf(draft: DraftDocument, media?: string): AudioMaterial {
  const { audios } = draft.materials;
  const song = media ? findMedia(audios, media) : audios.find((a) => a.id === draft.activeAudioId) ?? audios[0];
  if (!song) throw new EditError("No song is imported yet. Call import_media with an audio file");
  return song;
}

const span = (from = 0, to = Infinity) => {
  if (to <= from) throw new EditError(`There is nothing between ${from} and ${to} s`);
  return { from, to };
};
const hundredth = (n: number) => Math.round(n * 100) / 100;

export const HIT_LISTS = ["strong", "all", "none"] as const;
const STRONG = 0.5;
/** More would fill an agent's memory without helping it */
const MOST_BEATS = 600;
const MOST_HITS = 150;

/** What the song does, in timeline seconds when it is placed, otherwise in song seconds */
export function describeBeats(draft: DraftDocument, media?: string, opts: { from?: number; to?: number; hits?: (typeof HIT_LISTS)[number] } = {}) {
  const { from, to } = span(opts.from, opts.to);
  const song = songOf(draft, media);
  const { bpm, energyCurve, music } = song.beatMap;
  const speeds = [...new Set(draft.audioSegments.filter((a) => a.materialId === song.id).map((a) => a.speed || 1))];
  const placed = speeds.length > 0;
  const heard = timelineMusic({ ...draft, activeAudioId: song.id })!;
  const notes: string[] = [];
  const asked = (t: number) => t >= from && t <= to;
  const times = (list: number[]) => list.map(sec).filter(asked);

  const beats = times(heard.beatsUs);
  if (beats.length > MOST_BEATS) notes.push(`beats: the first ${MOST_BEATS} of ${beats.length}. Give from and to for the others`);
  if (!heard.beatsUs.length) notes.push("No steady beat was found. Work with the hits");
  const sections = heard.sections
    .map((s) => ({ from: sec(s.startUs), to: sec(s.endUs), energy: hundredth(s.energy) }))
    .filter((s) => s.to > from && s.from < to);
  const drum = (band: MusicHit["band"]) => {
    const list = heard.hits
      .filter((h) => h.band === band && (opts.hits === "all" || h.strength >= STRONG))
      .map((h) => [sec(h.atUs), hundredth(h.strength)])
      .filter(([at]) => asked(at));
    if (list.length <= MOST_HITS) return list;
    notes.push(`${band}: the ${MOST_HITS} strongest of ${list.length}. A shorter from and to gives them all`);
    return list.sort((a, b) => b[1] - a[1]).slice(0, MOST_HITS).sort((a, b) => a[0] - b[0]);
  };
  const drums = !music || opts.hits === "none" ? {} : { hits: { kick: drum("kick"), snare: drum("snare"), ...(opts.hits === "all" ? { hat: drum("hat") } : {}) } };
  if (!music) notes.push("No drums and sections: this sound is very short, or its file is missing");

  const count = Math.min(40, Math.max(1, Math.round(song.durationUs / US_PER_SEC)));
  const energy = Array.from({ length: count }, (_, i) => {
    const part = energyCurve.slice(Math.floor((i / count) * energyCurve.length), Math.max(1, Math.floor(((i + 1) / count) * energyCurve.length)));
    return part.length ? hundredth(part.reduce((a, b) => a + b, 0) / part.length) : 0;
  });
  return {
    // The tempo as it is heard, like the times
    song: song.name, bpm: speeds.length === 1 ? round(bpm * speeds[0]) : bpm, steady: music?.steady, times_are: placed ? "timeline seconds" : "song seconds (the song is not on the timeline yet)",
    bars: times(heard.barsUs), beats: beats.slice(0, MOST_BEATS),
    drops: times(heard.dropsUs),
    sections, ...drums,
    energy_over_whole_song: energy,
    ...(notes.length ? { notes } : {}),
  };
}

export const BEAT_FIXES = ["shift", "double", "halve", "move", "add", "remove", "bar_starts_here", "reset"] as const;
export interface BeatFix {
  action: (typeof BEAT_FIXES)[number];
  at?: number;
  to?: number;
  by?: number;
}
const FIX_NEEDS: Partial<Record<BeatFix["action"], Array<"at" | "to" | "by">>> = { shift: ["by"], move: ["at", "to"], add: ["at"], remove: ["at"], bar_starts_here: ["at"] };

/** A beat correction in the song's own microseconds, as the editor takes it */
export function beatFix(draft: DraftDocument, song: AudioMaterial, fix: BeatFix) {
  const { action, at, to, by } = fix;
  const missing = FIX_NEEDS[action]?.filter((key) => fix[key] === undefined) ?? [];
  if (missing.length) throw new EditError(`${action} needs ${missing.join(" and ")}`);
  const clips = draft.audioSegments.filter((a) => a.materialId === song.id);
  // Agents send rounded seconds, so a beat on the edge of a clip may lie a hair outside it
  const plays = (t: number) => clips.findLast((c) => t >= c.targetRange.startUs - 1000 && t <= endUs(c.targetRange) + 1000);
  const clip = at === undefined ? clips[0] : plays(us(at));
  if (at !== undefined && clips.length && !clip) throw new EditError(`"${song.name}" does not play at ${at} s`);
  const speed = clip?.speed || 1;
  const inSong = (t: number | undefined) =>
    t === undefined ? undefined : clip ? Math.round(clip.sourceRange.startUs + (us(t) - clip.targetRange.startUs) * speed) : us(t);
  if (action === "shift") return { action, at: Math.round(us(by!) * speed), to: undefined };
  return { action: action === "bar_starts_here" ? ("bar" as const) : action, at: inSong(at), to: inSong(to) };
}

export function footageNamed(draft: DraftDocument, media: string): VideoMaterial {
  const material = findMedia(draft.materials.videos, media);
  if (material.kind === "image") throw new EditError(`"${material.name}" is a picture and has no movement`);
  return material;
}

/** Moments of a video to land on a beat. Needs the footage scanned */
const MOST_FOOTAGE_SEC = 600;
/** The stretch find_moments looks through in one go */
export const footagePart = ({ from = 0, to = Infinity }: { from?: number; to?: number }) => ({ startUs: us(from), endUs: us(Math.min(to, from + MOST_FOOTAGE_SEC)) });

export function describeMoments(draft: DraftDocument, media: string, opts: { from?: number; to?: number; count?: number } = {}) {
  const material = footageNamed(draft, media);
  if (!material.movement) throw new EditError(`"${material.name}" could not be scanned. Look at it with view_footage instead`);
  const { from, to } = span(opts.from, Math.min(opts.to ?? Infinity, material.durationUs / US_PER_SEC));
  const found = momentsOf(material, us(from), us(to));
  const cut = to - from > MOST_FOOTAGE_SEC + 1;
  const moments = found.slice(0, opts.count ?? 12).map((m) => {
    const shot = shotAround(material, m.sourceUs);
    return { at: sec(m.sourceUs), strength: hundredth(m.strength), ...(shot ? { shot: [sec(shot.startUs), sec(shot.endUs)] } : {}) };
  });
  return {
    media: material.name, times_are: "footage seconds, strongest first", moments,
    ...(cut ? { searched: `only ${from} to ${from + MOST_FOOTAGE_SEC} s. Use from for the rest` } : {}),
    ...(moments.length ? {} : { note: "No movement here peaks and stops. Try another stretch, or choose by eye with view_footage" }),
  };
}

export const syncShape = {
  seed: z.number().int().min(0).max(999_999).optional().describe("Another number gives another edit, the same number the same one. Default 1"),
  cuts: names(CUT_MODES).optional().describe("new = cut the footage again to the song (default), move = pull the cuts that are there onto the nearest beats, keep = leave them"),
  ramps: z.boolean().optional().describe("Speed ramps whose slow moment lands on a beat. Default true"),
  hits: z.array(names(HIT_KINDS)).max(HIT_KINDS.length).optional().describe("Hit moves that may be used. Default all, [] = none"),
  pace: names(PACES).optional().describe("How often it cuts. Default normal"),
  strength: unit.optional().describe("How hard the hits are. Default 0.6"),
};
export const syncOptions = (input: Partial<SyncOptions>): SyncOptions => ({ ...DEFAULT_SYNC, ...input });

const MOST_STEPS = 80;
/** The plan without its edit, for an agent to read */
export function describePlan({ options, steps, summary, notes }: SyncPlan) {
  const left = steps.length - MOST_STEPS;
  return {
    summary, options,
    steps: steps.slice(0, MOST_STEPS).map((s) => ({ at: sec(s.atUs), what: s.what, text: s.text })),
    notes: [...notes, ...(left > 0 ? [`${left} more steps are not listed`] : [])],
    next: "Nothing is changed yet. To carry this out, call sync_to_audio with the same arguments and apply: true",
  };
}

export const hitSchema = z
  .object({
    at: time.describe("Timeline second"),
    kind: names(HIT_KINDS).describe("punch = quick zoom in that settles, shake = camera shake, flash = light, split = colours come apart, glitch = one torn frame"),
    strength: unit.optional().describe("Default 0.6"),
    seed: z.number().int().min(0).max(999_999).optional().describe("Another number shakes another way. Default 1"),
  })
  .strict();
export type HitInput = z.infer<typeof hitSchema>;

export function changeHits(draft: DraftDocument, hits: HitInput[], remove?: { from?: number; to?: number }): DraftDocument {
  if (!hits.length && !remove) throw new EditError("Give hits, remove or both");
  const late = hits.filter((h) => us(h.at) >= draft.durationUs);
  if (late.length) throw new EditError(`The project ends at ${sec(draft.durationUs)} s, so there can be no hit at ${late.map((h) => h.at).join(", ")} s`);
  const { from, to } = span(remove?.from, remove?.to);
  // Hits lie on frames, so the stretch does too
  const clean = remove ? removeHits(draft, onFrameUs(draft, onFrame(from)), to === Infinity ? to : onFrameUs(draft, onFrame(to))) : draft;
  return finish(addHits(clean, hits.map(hitOf)));
}
const hitOf = (h: HitInput) => ({ atUs: onFrame(h.at), kind: h.kind, strength: h.strength ?? DEFAULT_SYNC.strength, seed: h.seed ?? 1 });

/** Hits that would change nothing, because no camera is there */
export const missedHits = (draft: DraftDocument, hits: HitInput[]) => hits.filter((h) => !canHit(draft, hitOf(h))).map(({ at, kind }) => ({ at, kind }));

export const cutMoveSchema = z
  .object({
    at: time.describe("Timeline second of the V1 cut (matched to the nearest touching cut within 2 frames)"),
    kind: names(CUT_MOVE_KINDS).describe("slide, zoom-through, spin, drop-slam, or soft-focus"),
    direction: names(CUT_MOVE_DIRECTIONS).optional().describe("slide: left/right/up/down; zoom-through: in/out; spin: left/right; omit for drop-slam and soft-focus"),
    strength: unit.optional().describe("0..1, default 0.6"),
  })
  .strict();
export type CutMoveInput = z.infer<typeof cutMoveSchema>;

export function changeCutMoves(draft: DraftDocument, cuts: CutMoveInput[], remove?: { from?: number; to?: number }): CutMoveResult {
  if (!cuts.length && !remove) throw new EditError("Give cuts, remove or both");
  const range = remove ? span(remove.from, remove.to) : undefined;
  try {
    const res = applyCutMoves(
      draft,
      cuts.map((c) => ({ atSec: c.at, kind: c.kind, direction: c.direction, strength: c.strength })),
      range && { fromUs: onFrame(range.from), toUs: range.to === Infinity ? Infinity : onFrame(range.to) }
    );
    return { ...res, draft: finish(res.draft) };
  } catch (err) {
    throw new EditError(err instanceof Error ? err.message : String(err));
  }
}

const LIGHT_FX = {
  "wall-star:<deg>": "hollow star painted on the wall under it, keeping the wall's texture and shadows. Use layer behind-subject and a path that follows the wall; scale 1 = 100 px radius at 720p",
  "dust:<seed>:<size>:<mix>": "glowing dust at three depths; size 0.5 = fine specks, scale = how many. mix 1 = small ones and big soft ones, 0.2 = all about the same size, like sparks in the air. Takes a color", line: "light trail that draws itself across the frame",
  "swoosh:<from>:<to>:<rx>:<ry>": "crescent of light round an ellipse (degrees, px at 720p)", burst: "star streaks flying out of the centre",
  halftone: "dot screen that dissolves after a cut", "eye-streak": "thin horizontal lens streak", "prism-orb": "soft white ball with a rainbow rim",
  bars: "letterbox. scale 1 = 2.6 % of the frame height; animate it with path, where scale 0 = open and bend curves it with a lens hit",
  "warp:<seed>:<size>:<soft>": "stars rushing past the camera out of x, y. In path, scale is the distance flown: 0 to 1 passes every star once, and the streaks grow with the speed. soft 0 to 2 puts the near ones out of focus; takes color",
 "edge-line": "glowing line that opens along the top and bottom edge of the frame, then fades; takes color", "plate:<w>:<h>:<deg>:<glow>": "glowing white slab, one or two frames before a word lands (px at 720p; glow 0 = clean edges)",
  "glow:<radius>": "soft light around x, y that falls off with the radius (px at 720p), for a glowing eye, a lamp or a glint; takes color, follows path",
  "title-glow:<off>": "black card with a soft teal light behind a title", night: "deep navy blacks; use layer behind-subject",
};

const TEXT_STYLES: Record<CaptionStylePreset, string> = {
  "zyper-cinematic": "cinematic title with accent words", "impact-condensed": "heavy condensed uppercase", "metal-3d": "solid 3D metal title: swings in, letters keep turning and catching light", "soft-serif": "film subtitle, letters drift into focus, closing mark glows teal",
  "xenoz-stretch": "cyan and chrome italic that slams in stretched", "xenoz-sweep": "white and electric cyan stack wiped in left to right",
  "xenoz-marquee": "heavy title with a cyan light sweeping over the letters", "voiceframe-blur": "each word rises out of a blur on its time",
  "talk-clean": "captions of speech: white words as they are said, accents in a gold serif", "talk-bold": "captions of speech: huge condensed words that pop", "talk-bar": "captions of speech on a black bar, the spoken word in red",
  "molob-whisper": "tiny lowercase film subtitle", "gothic-crimson": "serif with glowing crimson keywords", "winter-script": "frosty italic handwriting",
  "zyper-bento": "stacked white words and one crimson word twice as big", "rztrc-arc": "words on a circling arc with a mint glow",
  "rztrc-box": "dark badges with a blinking mint cursor", "rztrc-pop": "thick pink and mint outlines popping in one by one",
  "rztrc-constellation": "hollow letters drawn with star points", "rztrc-credit": "dark green end card with a widening line",
  "script-vertical": "words in a vertical column", "punch-yellow": "bold with the spoken word in yellow",
  "crimson-cinema": "dark bar with the spoken word in red", "editorial-serif": "warm serif, words lift in", "neon-box": "box around the spoken word",
  "rztrc-v2-hero": "made for one rztrc edit: main title", "rztrc-v2-pill": "made for one rztrc edit: pill badge", "rztrc-v2-retro": "made for one rztrc edit: retro word",
  "rztrc-v2-orb-arc": "made for one rztrc edit: words round an orb", "rztrc-v2-hey": "made for one rztrc edit: greeting", "rztrc-v2-outro": "made for one rztrc edit: end card",
  "pop-letters": "letter by letter, laid out exactly with `lines`; the most control",
};
const BACKGROUNDS: Record<ClipMaskBgMode, string> = {
  original: "the real background, unchanged", "dim-bg": "the real background, darker and softer", transparent: "nothing: shows the track below (V2 over V1)",
  "emerald-studio": "dark teal studio lit from behind, drifting sparkles", "feet-stage": "black above a bright mint floor", "starfield-indigo": "indigo night with stars",
  "teal-bloom": "soft teal glow", "teal-bloom-dark": "the same, darker", "teal-stage": "black above a bright teal floor", "night-sky": "near-black blue with drifting stars",
};

export const OPTION_KINDS = ["transitions", "effects", "stickers", "light-fx", "text-styles", "speed-curves", "cutout-backgrounds", "motion", "luts", "sounds", "ad-recipe", "talk-recipe", "techniques"] as const;
export function listOptions(kind: (typeof OPTION_KINDS)[number]): unknown {
  switch (kind) {
    case "transitions": return TRANSITION_CATALOG.map((t) => `${t.kind}: ${t.desc}`);
    case "effects": return EFFECT_CATALOG.map((e) => `${e.kind}: ${e.description}`);
    case "stickers": return STICKER_CATALOG.map((s) => `${s.kind}: ${s.name} (${s.category})`);
    case "light-fx": return { use: 'sticker kind "light-fx"; the label picks the look', labels: LIGHT_FX };
    case "text-styles": return CAPTION_STYLES.map((s) => `${s}: ${TEXT_STYLES[s]}`);
    case "speed-curves": return SPEED_CURVES.map((c) => (c === "custom" ? "custom: your own speed_keys" : `${c}: ${SPEED_GRAPH_PRESETS[c].map((k) => `${k.rate}x at ${k.u}`).join(", ")}`));
    case "cutout-backgrounds": return MASK_BG_MODES.map((b) => `${b}: ${BACKGROUNDS[b]}`);
    case "motion": return { in: RIG_IN_PRESETS, out: RIG_OUT_PRESETS };
    case "sounds": return SFX_CATALOG.map((s) => `sfx:${s.kind}: ${s.description}, ${s.durationSec} s`);
    case "ad-recipe": return AD_RECIPE;
    case "talk-recipe": return TALK_RECIPE;
    case "techniques": return TECHNIQUES.split("\n").map((line) => line.slice(2));
    case "luts": return createBuiltInLuts().map((l) => `${l.id}: ${l.description}`);
  }
}
