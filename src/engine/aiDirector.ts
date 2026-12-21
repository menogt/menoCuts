import { STICKER_CATALOG } from "./overlays";
import {
  createDefaultSegmentFields,
  US_PER_SEC,
  type CaptionStylePreset,
  type ColorGradeParams,
  type DraftDocument,
  type EditOp,
  type EffectInstance,
  type EffectKind,
  type ShadowDraftProposal,
  type SpeedCurvePreset,
  type StickerKind,
  type TransitionKind,
} from "./types";

/**
 * Full 18-Effect CapCut-Class GPU Catalog + Shadow-Draft AI Director Engine.
 */

export const EFFECT_CATALOG: Array<{
  kind: EffectKind;
  name: string;
  category: "AMV" | "Trending" | "Retro" | "Lens" | "Nightclub" | "Glitch" | "Distortion";
  description: string;
  defaultIntensity: number;
  defaultSpeed: number;
  defaultBeatReactive: boolean;
}> = [
  { kind: "deep-glow", name: "Deep Glow + Ink Sharpen", category: "AMV", description: "Pre-glow anime ink unsharp mask + high-threshold exponential cyan bloom.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "optics-warp", name: "Optics Warp + Chroma", category: "AMV", description: "AE Optics Compensation barrel lens warp + mirrored tile + edge RGB split.", defaultIntensity: 0.65, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "s-shake", name: "S_Shake Drift + Hit", category: "AMV", description: "Continuous smooth camera drift + damped beat impulse shake with mirrored edges.", defaultIntensity: 0.52, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "selective-emissive", name: "Selective Emissive Glow", category: "AMV", description: "Molob/Neptun dark ambient crush isolating blazing eyes & cursed energy.", defaultIntensity: 0.75, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "ghost-echo", name: "Ghost Scale Echo", category: "AMV", description: "Xenoz Montagem / Molob translucent cyan-magenta clone trail on beats.", defaultIntensity: 0.62, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "radial-godrays", name: "Radial God-Rays", category: "AMV", description: "12-tap volumetric light-scattering bursts from bright cores and domains.", defaultIntensity: 0.68, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "saber-plasma", name: "Saber Plasma Border", category: "AMV", description: "Neptun animated electric neon plasma border pulsing along top & bottom edges.", defaultIntensity: 0.78, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "mosaic-bass", name: "Mosaic Bass Glitch", category: "AMV", description: "Xenoz Montagem macroblock mosaic + horizontal smear triggered on kick hits.", defaultIntensity: 0.65, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "shattered-glass", name: "Shattered Glass", category: "AMV", description: "script spiderweb Voronoi fracture refraction with specular seams and RGB glint.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "curved-letterbox", name: "Curved Barrel Matte", category: "AMV", description: "script/Zyper curved anamorphic barrel letterbox bars with lens vignette.", defaultIntensity: 0.85, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "halftone-glow", name: "Pop Halftone Glow", category: "AMV", description: "rztrc bioluminescent mint bloom with luminance-masked comic halftone dots.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "rztrc-cards", name: "3D Starfield Cards", category: "AMV", description: "rztrc stacked 3D perspective panoramic cards with cyan/magenta borders over starry void.", defaultIntensity: 0.85, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "circular-shake", name: "Circular X/Y + Swing", category: "AMV", description: "Gio/Wizzy/Rztrc 2D elliptical X/Y shake + damped rotation swing + velocity blur.", defaultIntensity: 0.55, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "warp-bend-shake", name: "Warp Bend Shake", category: "AMV", description: "Gio AMV alternating +15/-5 warp bend bounce with automatic 110% edge crop.", defaultIntensity: 0.58, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "warp-puddle", name: "S_WarpPuddle Shake", category: "AMV", description: "Koki liquid sine-wave puddle warp (Freq 1.0) decaying smoothly on beat impact.", defaultIntensity: 0.55, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "beat-zoom", name: "Beat Zoom Punch", category: "Trending", description: "Rhythmic lens punch-in with radial chromatic split synced to beats.", defaultIntensity: 0.72, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "radial-blur", name: "Action Zoom Blur", category: "Trending", description: "8-tap radial speed blur pulling toward the center.", defaultIntensity: 0.6, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "camera-shake", name: "Handheld Shake", category: "Trending", description: "Organic layered sine camera trauma with subtle roll.", defaultIntensity: 0.45, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "halation-bloom", name: "35mm Halation Glow", category: "Lens", description: "Warm cinema highlight halation bloom around bright edges.", defaultIntensity: 0.58, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "lens-blur", name: "Dreamy Soft Blur", category: "Lens", description: "Gaussian optical soft-focus blur for dreamy openers.", defaultIntensity: 0.55, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "rgb-prism", name: "RGB Lens Prism", category: "Lens", description: "Optical chromatic edge dispersion radiating from center.", defaultIntensity: 0.55, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "fisheye-lens", name: "Fisheye Wide", category: "Lens", description: "Skate/music-video spherical wide-angle lens warp.", defaultIntensity: 0.65, defaultSpeed: 0.5, defaultBeatReactive: false },
  { kind: "crt-scan", name: "CRT TV Scan", category: "Retro", description: "Barrel curvature, scanlines, and rolling sync bar.", defaultIntensity: 0.62, defaultSpeed: 0.9, defaultBeatReactive: false },
  { kind: "vhs-tape", name: "90s VHS Tape", category: "Retro", description: "Tracking snow band, tape jitter, and chroma bleed.", defaultIntensity: 0.68, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "old-film", name: "Old Film Projector", category: "Retro", description: "Sepia gate flicker, vertical scratches, and film dust.", defaultIntensity: 0.7, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "flash-strobe", name: "Club Flash Strobe", category: "Nightclub", description: "High-energy exposure flash pulsed on every beat.", defaultIntensity: 0.65, defaultSpeed: 1.1, defaultBeatReactive: true },
  { kind: "neon-edge", name: "Neon Edge Outline", category: "Nightclub", description: "Sobel glowing crimson-cyan outline around subject silhouettes.", defaultIntensity: 0.75, defaultSpeed: 1.0, defaultBeatReactive: true },
  { kind: "glitch-shift", name: "Glitch Slice Shift", category: "Glitch", description: "Quantized horizontal scan-slice displacement and RGB tear.", defaultIntensity: 0.65, defaultSpeed: 1.1, defaultBeatReactive: true },
  { kind: "pixel-mosaic", name: "Retro Pixelate", category: "Glitch", description: "Blocky 8-bit mosaic quantization across the frame.", defaultIntensity: 0.55, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "thermal-vision", name: "Thermal Infrared", category: "Glitch", description: "False-color heat-vision infrared spectrum.", defaultIntensity: 0.85, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "mirror-split", name: "4-Way Mirror", category: "Distortion", description: "Symmetric 4-quadrant kaleidoscope reflection.", defaultIntensity: 0.9, defaultSpeed: 0.8, defaultBeatReactive: false },
  { kind: "water-ripple", name: "Dreamy Wave Ripple", category: "Distortion", description: "Animated fluid sine-wave surface distortion.", defaultIntensity: 0.55, defaultSpeed: 1.0, defaultBeatReactive: false },
  { kind: "comic-halftone", name: "Comic Halftone", category: "Distortion", description: "Posterized pop-art halftone dot screen.", defaultIntensity: 0.75, defaultSpeed: 0.6, defaultBeatReactive: false },
];

function cloneDraft(d: DraftDocument): DraftDocument {
  return JSON.parse(JSON.stringify(d)) as DraftDocument;
}

export function buildBeatSyncedSegments(
  draft: DraftDocument,
  transition: TransitionKind,
  gearOverride?: 1 | 2 | 4
): DraftDocument {
  const next = cloneDraft(draft);
  const audio = next.materials.audios.find((a) => a.id === next.activeAudioId);
  if (!audio || next.materials.videos.length === 0) return next;

  const gear = gearOverride ?? audio.beatMap.gear;
  const grid =
    gear === 4
      ? audio.beatMap.downbeatsUs
      : gear === 2
        ? audio.beatMap.beatsUs.filter((_, i) => i % 2 === 0)
        : audio.beatMap.beatsUs;

  const cutPoints: number[] = [0];
  for (const t of grid) {
    if (t > 650_000 && t < next.durationUs - 500_000) {
      if (t - cutPoints[cutPoints.length - 1] >= 800_000) {
        cutPoints.push(t);
      }
    }
  }
  cutPoints.push(next.durationUs);

  const vids = next.materials.videos;
  const transDur = transition === "none" ? 0 : Math.min(350_000, Math.round(0.32 * US_PER_SEC));

  // Keep any V2 overlay segments untouched; replace V1 main segments
  const overlays = next.videoSegments.filter((s) => s.trackIndex === 1);
  const mainSegs = [];
  for (let i = 0; i < cutPoints.length - 1; i++) {
    const startUs = cutPoints[i];
    const durationUs = cutPoints[i + 1] - startUs;
    const mat = vids[i % vids.length];
    const srcStart =
      (i * 1_200_000) % Math.max(1_000_000, mat.durationUs - Math.min(durationUs, mat.durationUs));
    mainSegs.push({
      id: `seg-beat-${i}-${Date.now()}`,
      materialId: mat.id,
      sourceRange: { startUs: srcStart, durationUs: Math.min(durationUs, mat.durationUs) },
      targetRange: { startUs, durationUs },
      speed: 1,
      transitionIn: {
        kind: i === 0 ? "none" : transition,
        durationUs: i === 0 ? 0 : transDur,
      },
      ...createDefaultSegmentFields(0),
    });
  }

  next.videoSegments = [...mainSegs, ...overlays];
  return next;
}

export function applyEditOps(baseDraft: DraftDocument, ops: EditOp[]): DraftDocument {
  let draft = cloneDraft(baseDraft);

  for (const item of ops) {
    switch (item.op) {
      case "set_color_grade": {
        draft.colorGrade = { ...draft.colorGrade, ...(item.payload as Partial<ColorGradeParams>) };
        break;
      }
      case "set_lut": {
        const lutId = String(item.payload.lutId ?? "none");
        const lutIntensity =
          typeof item.payload.lutIntensity === "number" ? item.payload.lutIntensity : 0.85;
        draft.colorGrade = { ...draft.colorGrade, lutId, lutIntensity };
        break;
      }
      case "set_wheels": {
        draft.colorWheels = {
          ...draft.colorWheels,
          ...(item.payload as Partial<DraftDocument["colorWheels"]>),
        };
        break;
      }
      case "clear_effects": {
        draft.effects = [];
        break;
      }
      case "add_effect": {
        const kind = item.payload.kind as EffectKind;
        const meta = EFFECT_CATALOG.find((e) => e.kind === kind);
        if (meta) {
          const exists = draft.effects.find((e) => e.kind === kind);
          const nextFx: EffectInstance = {
            id: exists?.id ?? `fx-${kind}-${Date.now()}-${Math.floor(Math.random() * 999)}`,
            kind,
            name: meta.name,
            enabled: true,
            zOrder: 8100 + draft.effects.length * 10,
            beatReactive:
              typeof item.payload.beatReactive === "boolean"
                ? item.payload.beatReactive
                : meta.defaultBeatReactive,
            intensity:
              typeof item.payload.intensity === "number"
                ? item.payload.intensity
                : meta.defaultIntensity,
            speed: typeof item.payload.speed === "number" ? item.payload.speed : meta.defaultSpeed,
            startUs: typeof item.payload.startUs === "number" ? item.payload.startUs : 0,
            durationUs:
              typeof item.payload.durationUs === "number"
                ? item.payload.durationUs
                : Math.max(4 * US_PER_SEC, draft.durationUs),
          };
          draft.effects = exists
            ? draft.effects.map((e) => (e.id === exists.id ? nextFx : e))
            : [...draft.effects, nextFx];
        }
        break;
      }
      case "add_sticker": {
        const kind = item.payload.kind as StickerKind;
        const meta = STICKER_CATALOG.find((s) => s.kind === kind);
        if (meta) {
          draft.stickers.push({
            id: `st-${kind}-${Date.now()}`,
            kind,
            name: meta.name,
            startUs: 0,
            durationUs: Math.max(4 * US_PER_SEC, draft.durationUs),
            xPercent: meta.defaultX,
            yPercent: meta.defaultY,
            scale: meta.defaultScale,
            opacity: 1,
            labelText: String(item.payload.labelText ?? meta.defaultLabel),
          });
        }
        break;
      }
      case "set_speed_curve": {
        const curve = (item.payload.curve as SpeedCurvePreset) || "montage";
        draft.videoSegments = draft.videoSegments.map((s) =>
          s.trackIndex === 0 ? { ...s, speedCurve: curve } : s
        );
        break;
      }
      case "sync_cuts_to_beats": {
        const transition = (item.payload.transition as TransitionKind) || "whip-pan";
        const gear = item.payload.gear as 1 | 2 | 4 | undefined;
        draft = buildBeatSyncedSegments(draft, transition, gear);
        break;
      }
      case "set_transitions": {
        const kind = (item.payload.kind as TransitionKind) || "cross-dissolve";
        const durationUs =
          typeof item.payload.durationUs === "number" ? item.payload.durationUs : 380_000;
        draft.videoSegments = draft.videoSegments.map((seg, i) =>
          i === 0 || seg.trackIndex !== 0 ? seg : { ...seg, transitionIn: { kind, durationUs } }
        );
        break;
      }
      case "set_audio_eq": {
        draft.audioSettings = {
          ...draft.audioSettings,
          ...(item.payload as Partial<DraftDocument["audioSettings"]>),
        };
        break;
      }
      case "set_captions_style": {
        const style = (item.payload.style as CaptionStylePreset) || "punch-yellow";
        draft.captions = draft.captions.map((c) => ({ ...c, style }));
        break;
      }
      case "generate_captions": {
        const style = (item.payload.style as CaptionStylePreset) || "punch-yellow";
        const lines = (item.payload.lines as string[]) || [
          "CUT ON EVERY DROP",
          "GRADED IN REAL TIME",
          "BUILT FOR MENO PIXELS",
        ];
        const segDur = Math.floor(Math.max(3 * US_PER_SEC, draft.durationUs) / Math.max(1, lines.length));
        draft.captions = lines.map((line, lineIdx) => {
          const startUs = lineIdx * segDur + 150_000;
          const durUs = Math.max(800_000, segDur - 300_000);
          const rawWords = line.trim().split(/\s+/);
          const wordDur = Math.floor(durUs / Math.max(1, rawWords.length));
          return {
            id: `cap-ai-${lineIdx}-${Date.now()}`,
            startUs,
            durationUs: durUs,
            style,
            yPercent: 80,
            fontSizePx: 44,
            words: rawWords.map((text, wi) => ({
              text,
              startUs: startUs + wi * wordDur,
              endUs: startUs + (wi + 1) * wordDur,
            })),
          };
        });
        break;
      }
    }
  }

  return draft;
}

export function compilePromptLocally(prompt: string, baseDraft: DraftDocument): ShadowDraftProposal {
  const q = prompt.toLowerCase();
  const ops: EditOp[] = [];
  const reasons: string[] = [];

  if (/molob|bloody.?mary|dark.?cinema|sukuna/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Molob Dark Cinema 3D LUT (92%)", payload: { lutId: "molob-noir", lutIntensity: 0.92 } },
      { op: "set_color_grade", summary: "Dark cinema exposure & heavy 0.42 vignette", payload: { contrast: 0.22, vignette: 0.42, shadows: -0.14 } },
      { op: "add_effect", summary: "Add Selective Emissive Glow (blazing eyes in dark)", payload: { kind: "selective-emissive", intensity: 0.78, beatReactive: true } },
      { op: "add_effect", summary: "Add Radial God-Rays volumetric bursts", payload: { kind: "radial-godrays", intensity: 0.55, beatReactive: true } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Molob Double-Exposure Ghost dissolves", payload: { transition: "double-ghost", gear: 4 } },
      { op: "set_captions_style", summary: "Set Molob Whisper lowercase cinema captions", payload: { style: "molob-whisper" } }
    );
    reasons.push("Molob 24fps Dark Cinema stack");
  } else if (/neptun|my.?eyes|cobalt/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Neptun Nocturne Cobalt 3D LUT (90%)", payload: { lutId: "neptun-cobalt", lutIntensity: 0.9 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen", payload: { kind: "deep-glow", intensity: 0.75, beatReactive: true } },
      { op: "add_effect", summary: "Add Saber Plasma neon border", payload: { kind: "saber-plasma", intensity: 0.72, beatReactive: true } },
      { op: "add_sticker", summary: "Add Multi-Depth Snow Bokeh particles", payload: { kind: "snow-bokeh" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Neptun Anamorphic Laser Streak flares", payload: { transition: "anamorphic-streak", gear: 2 } },
      { op: "set_captions_style", summary: "Set cyan L->R sweep captions", payload: { style: "xenoz-sweep" } }
    );
    reasons.push("Neptun Nocturne MY EYES stack");
  } else if (/blubz|ichigo|bleach|molten/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Blubz Molten Teal 3D LUT (90%)", payload: { lutId: "blubz-molten", lutIntensity: 0.9 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen", payload: { kind: "deep-glow", intensity: 0.82, beatReactive: true } },
      { op: "add_effect", summary: "Add Radial God-Rays", payload: { kind: "radial-godrays", intensity: 0.65, beatReactive: true } },
      { op: "add_sticker", summary: "Add Molten Ember Sparks particles", payload: { kind: "ember-sparks" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Eye Zoom Punch transitions", payload: { transition: "eye-zoom-punch", gear: 2 } },
      { op: "set_speed_curve", summary: "Apply Xenoz Velocity curves", payload: { curve: "xenoz-twixtor" } }
    );
    reasons.push("Blubz Molten Teal Bleach stack");
  } else if (/marin|winter|snow|frost/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Choperis Winter Season Swap LUT (95%)", payload: { lutId: "winter-frost", lutIntensity: 0.95 } },
      { op: "add_effect", summary: "Add 35mm Halation Dream Glow", payload: { kind: "halation-bloom", intensity: 0.68 } },
      { op: "add_sticker", summary: "Add Multi-Depth Snow Bokeh", payload: { kind: "snow-bokeh" } },
      { op: "add_sticker", summary: "Add Live Audio Waveform interlude", payload: { kind: "audio-wave" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with 3D Tunnel Mirror Warp", payload: { transition: "tunnel-warp", gear: 4 } },
      { op: "set_captions_style", summary: "Set Winter Frost Script captions", payload: { style: "winter-script" } }
    );
    reasons.push("Choperis Marin Winter Season-Swap stack");
  } else if (/zyper|to.?be.?hero|steel.?gold/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Zyper Steel & Gold 3D LUT (90%)", payload: { lutId: "zyper-steel", lutIntensity: 0.9 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen", payload: { kind: "deep-glow", intensity: 0.72, beatReactive: true } },
      { op: "add_sticker", summary: "Add Point Star Optical Flare", payload: { kind: "optical-flare", labelText: "SNAP" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Zyper Pinch-Stretch Lens Warp", payload: { transition: "pinch-warp", gear: 2 } },
      { op: "set_captions_style", summary: "Set Zyper Bento Editorial Poster typography", payload: { style: "zyper-bento" } }
    );
    reasons.push("Zyper Steel & Gold editorial poster stack");
  } else if (/rztrc|apothecary|maomao|emerald|mint/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Rztrc Bioluminescent Mint LUT (92%)", payload: { lutId: "rztrc-emerald", lutIntensity: 0.92 } },
      { op: "add_effect", summary: "Add Pop Halftone Glow", payload: { kind: "halftone-glow", intensity: 0.74, beatReactive: true } },
      { op: "add_sticker", summary: "Add Trim-Path Gesture Arcs", payload: { kind: "gesture-arcs" } },
      { op: "add_sticker", summary: "Add Luminous Mint Bokeh Orbs", payload: { kind: "bokeh-orbs" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with Bokeh Light-Leak Orb Wipe", payload: { transition: "bokeh-wipe", gear: 4 } },
      { op: "set_captions_style", summary: "Set Rztrc Curved Arc typography", payload: { style: "rztrc-arc" } }
    );
    reasons.push("rztrc Apothecary bioluminescent emerald editorial stack");
  } else if (/script|shatter|filmstrip|dossier/.test(q)) {
    ops.push(
      { op: "add_effect", summary: "Add Curved Barrel Cinema Matte", payload: { kind: "curved-letterbox", intensity: 0.85 } },
      { op: "add_effect", summary: "Add Shattered Glass Refraction", payload: { kind: "shattered-glass", intensity: 0.65, beatReactive: true } },
      { op: "add_sticker", summary: "Add 3D HUD Dossier Callout", payload: { kind: "hud-callout", labelText: "SATORU GOJO" } },
      { op: "sync_cuts_to_beats", summary: "Sync cuts with 35mm Film-Strip Vertical Scroll", payload: { transition: "film-strip-scroll", gear: 4 } },
      { op: "set_captions_style", summary: "Set Script Vertical Stack typography", payload: { style: "script-vertical" } }
    );
    reasons.push("script multi-anime showcase stack");
  } else if (/xenoz|solo.?leveling|montagem|amv|anime.?edit/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Xenoz Obsidian Cyan 3D LUT (90%)", payload: { lutId: "xenoz-obsidian", lutIntensity: 0.9 } },
      { op: "set_color_grade", summary: "Obsidian contrast (+0.16), vignette (0.26)", payload: { contrast: 0.16, vignette: 0.26, highlights: 0.06, shadows: -0.06 } },
      { op: "add_effect", summary: "Add Deep Glow + Ink Sharpen (beat-reactive)", payload: { kind: "deep-glow", intensity: 0.72, beatReactive: true } },
      { op: "add_effect", summary: "Add S_Shake Drift + Beat Impulse", payload: { kind: "s-shake", intensity: 0.5, beatReactive: true } },
      { op: "add_effect", summary: "Add Optics Warp + Edge Chroma", payload: { kind: "optics-warp", intensity: 0.58, beatReactive: true } },
      { op: "sync_cuts_to_beats", summary: "Beat-lock cuts with Xenoz Tile Zoom Warp transitions", payload: { transition: "tile-zoom-warp", gear: 2 } },
      { op: "set_speed_curve", summary: "Apply Xenoz Velocity (fast-slow-fast Twixtor) curves", payload: { curve: "xenoz-twixtor" } },
      { op: "set_captions_style", summary: "Switch typography to Xenoz Stretch Slam", payload: { style: "xenoz-stretch" } }
    );
    reasons.push("Full Xenoz AMV pipeline (Obsidian Cyan LUT, Deep Glow, S_Shake, Optics Warp, Tile Zoom Warp, Xenoz Velocity, Stretch Slam text)");
  } else if (/teal|orange|cinema|blockbuster|movie|moody/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Teal & Ember 3D LUT (85%)", payload: { lutId: "teal-orange", lutIntensity: 0.85 } },
      { op: "set_color_grade", summary: "Boost contrast (+0.22), lift shadows (+0.12), vignette (0.32)", payload: { contrast: 0.22, shadows: 0.12, highlights: -0.1, vignette: 0.32 } }
    );
    if (/cinema|movie/.test(q)) {
      ops.push({ op: "add_sticker", summary: "Add 2.35:1 Cinema Letterbox Bars", payload: { kind: "cinema-bars" } });
    }
    reasons.push("Teal & Ember cinema look");
  } else if (/vhs|90s|camcorder|tape/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply 70s Kodachrome 3D LUT (78%)", payload: { lutId: "vintage-70s", lutIntensity: 0.78 } },
      { op: "add_effect", summary: "Add 90s VHS Tape pass", payload: { kind: "vhs-tape", intensity: 0.72, speed: 1.0 } },
      { op: "add_sticker", summary: "Add REC Camera Frame overlay", payload: { kind: "rec-frame" } }
    );
    reasons.push("90s VHS camcorder pack with REC overlay");
  } else if (/warm|kodak|film|35mm|vintage|retro|analog/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Warm 2383 Print 3D LUT (82%)", payload: { lutId: "kodak-warm", lutIntensity: 0.82 } },
      { op: "set_color_grade", summary: "Warm temp (+0.25), matte fade (0.18), grain (0.42)", payload: { temperature: 0.25, fade: 0.18, grain: 0.42, contrast: 0.14 } }
    );
    reasons.push("Warm 2383 film look");
  } else if (/noir|black.?and.?white|mono|b&w/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Tri-X Noir 3D LUT (100%)", payload: { lutId: "noir-mono", lutIntensity: 1.0 } },
      { op: "set_color_grade", summary: "High contrast (+0.32), film grain (0.38)", payload: { contrast: 0.32, grain: 0.38, vignette: 0.38 } }
    );
    reasons.push("Tri-X monochrome look");
  } else if (/neon|tokyo|cyber|night|club|hype|music video/.test(q)) {
    ops.push(
      { op: "set_lut", summary: "Apply Midnight Neon 3D LUT (88%)", payload: { lutId: "tokyo-night", lutIntensity: 0.88 } },
      { op: "set_color_grade", summary: "Cool temp (-0.18), punchy saturation (+0.22), contrast (+0.25)", payload: { temperature: -0.18, saturation: 0.22, contrast: 0.25, vignette: 0.28 } }
    );
    reasons.push("Midnight Neon LUT");
  } else if (/golden|sunset|travel/.test(q)) {
    ops.push({ op: "set_lut", summary: "Apply Golden Sunset 3D LUT (85%)", payload: { lutId: "golden-hour", lutIntensity: 0.85 } });
    reasons.push("Golden Sunset grade");
  }

  if (/crt|tv|scan/.test(q)) ops.push({ op: "add_effect", summary: "Add CRT TV Scan pass", payload: { kind: "crt-scan", intensity: 0.65, speed: 1.0 } });
  if (/zoom|punch|beat|drop|hype|sync|rhythm/.test(q)) ops.push({ op: "add_effect", summary: "Add Beat Zoom Punch", payload: { kind: "beat-zoom", intensity: 0.75, beatReactive: true } });
  if (/bloom|halation|glow|dream|film|35mm|warm/.test(q)) ops.push({ op: "add_effect", summary: "Add 35mm Halation Glow", payload: { kind: "halation-bloom", intensity: 0.62 } });
  if (/glitch|cyber|tear|rgb/.test(q)) ops.push({ op: "add_effect", summary: "Add Glitch Slice Shift", payload: { kind: "glitch-shift", intensity: 0.68, beatReactive: true } });
  if (/strobe|club|flash/.test(q)) ops.push({ op: "add_effect", summary: "Add Club Flash Strobe", payload: { kind: "flash-strobe", intensity: 0.6, beatReactive: true } });
  if (/outline|edge/.test(q)) ops.push({ op: "add_effect", summary: "Add Neon Edge Outline", payload: { kind: "neon-edge", intensity: 0.75, beatReactive: true } });
  if (/shake|handheld|action/.test(q)) ops.push({ op: "add_effect", summary: "Add Handheld Shake", payload: { kind: "camera-shake", intensity: 0.48, beatReactive: true } });
  if (/blur|speed/.test(q)) ops.push({ op: "add_effect", summary: "Add Action Zoom Blur", payload: { kind: "radial-blur", intensity: 0.55, beatReactive: true } });
  if (/old film|projector|sepia/.test(q)) ops.push({ op: "add_effect", summary: "Add Old Film Projector", payload: { kind: "old-film", intensity: 0.7 } });
  if (/fisheye/.test(q)) ops.push({ op: "add_effect", summary: "Add Fisheye Wide lens", payload: { kind: "fisheye-lens", intensity: 0.65 } });
  if (/mirror|kaleidoscope/.test(q)) ops.push({ op: "add_effect", summary: "Add 4-Way Mirror", payload: { kind: "mirror-split", intensity: 0.9 } });
  if (/thermal|heat/.test(q)) ops.push({ op: "add_effect", summary: "Add Thermal Infrared", payload: { kind: "thermal-vision", intensity: 0.85 } });
  if (/montage|hero|bullet|slow.?mo|ramp/.test(q)) {
    ops.push({ op: "set_speed_curve", summary: "Apply Montage speed curve across main clips", payload: { curve: /hero|slow/.test(q) ? "hero" : "montage" } });
  }

  if (/beat|drop|sync|fast|cut|montage|rhythm|hype/.test(q)) {
    const trans: TransitionKind = /glitch/.test(q)
      ? "glitch-wipe"
      : /spin/.test(q)
        ? "spin-blur"
        : /flash/.test(q)
          ? "flash-cut"
          : /zoom/.test(q)
            ? "zoom-burst"
            : "whip-pan";
    ops.push({
      op: "sync_cuts_to_beats",
      summary: `Snap cuts to beat grid with ${trans} transitions`,
      payload: { transition: trans, gear: /fast|rapid|hype/.test(q) ? 2 : 4 },
    });
    reasons.push(`beat-locked cuts (${trans})`);
  }

  if (/bass|punch|club|hype|drop/.test(q)) {
    ops.push({ op: "set_audio_eq", summary: "Boost bass (+5 dB), highs (+2 dB), limiter ON", payload: { bassDb: 5, trebleDb: 2, limiterEnabled: true } });
  }

  if (/caption|subtitle|text|lyric|pop|tiktok|reel/.test(q)) {
    const style: CaptionStylePreset = /crimson|red|cinema/.test(q)
      ? "crimson-cinema"
      : /serif|editorial/.test(q)
        ? "editorial-serif"
        : /neon|box|cyber/.test(q)
          ? "neon-box"
          : "punch-yellow";
    ops.push({ op: "set_captions_style", summary: `Set kinetic captions to ${style}`, payload: { style } });
  }

  if (ops.length === 0) {
    ops.push(
      { op: "set_lut", summary: "Apply Meno Crimson 3D LUT (80%)", payload: { lutId: "crimson-studio", lutIntensity: 0.8 } },
      { op: "add_effect", summary: "Add Beat Zoom Punch", payload: { kind: "beat-zoom", intensity: 0.65, beatReactive: true } },
      { op: "sync_cuts_to_beats", summary: "Align cuts to downbeats with zoom-burst", payload: { transition: "zoom-burst", gear: 4 } }
    );
    reasons.push("studio grade + beat zoom + downbeat sync");
  }

  return {
    id: `shadow-preview-${Date.now()}`,
    prompt,
    baseRevision: baseDraft.revision,
    source: "local-compiler",
    rationale: `Staged ${ops.length} timeline ops (${reasons.join(", ")}) in Shadow Draft.`,
    ops,
    draft: applyEditOps(baseDraft, ops),
  };
}
