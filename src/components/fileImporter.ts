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
  type AudioMaterial,
  type AudioSegment,
  type DraftDocument,
  type EffectInstance,
  type KineticCaptionClip,
  type StickerOverlay,
  type TransitionKind,
  type VideoMaterial,
  type VideoSegment,
} from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { mediaRuntime } from "./mediaRuntime";

/**
 * Shared multi-file importer used by both the Media "+ Import" dropzone
 * and dropping files directly onto the Timeline (CapCut-style).
 */
export async function importMediaFiles(
  files: FileList | File[],
  options: { autoAddToTimeline?: boolean } = { autoAddToTimeline: true }
): Promise<{ importedCount: number; errors: string[] }> {
  const list = Array.from(files);
  const errors: string[] = [];
  let importedCount = 0;

  const store = useEditorStore.getState();

  for (const file of list) {
    try {
      if (file.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(file.name)) {
        const id = `audio-up-${Date.now()}-${Math.floor(Math.random() * 999)}`;
        const { durationUs, beatMap } = await mediaRuntime.loadUploadedAudio(id, file);
        store.addAudioMaterial({
          id,
          name: file.name.replace(/\.[^.]+$/, ""),
          kind: "uploaded",
          durationUs,
          beatMap,
        });
        importedCount++;
      } else if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
        const id = `img-up-${Date.now()}-${Math.floor(Math.random() * 999)}`;
        const objectUrl = URL.createObjectURL(file);
        const { width, height, thumbnailUrl } = await mediaRuntime.registerImageElement(id, objectUrl);
        store.addVideoMaterial(
          {
            id,
            name: file.name.replace(/\.[^.]+$/, ""),
            kind: "image",
            objectUrl,
            thumbnailUrl,
            durationUs: 5 * US_PER_SEC,
            width,
            height,
            accentHex: "#373e51",
          },
          options.autoAddToTimeline ?? true
        );
        importedCount++;
      } else if (file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|mkv)$/i.test(file.name)) {
        const id = `vid-up-${Date.now()}-${Math.floor(Math.random() * 999)}`;
        const objectUrl = URL.createObjectURL(file);
        const { durationUs, width, height, thumbnailUrl } = await mediaRuntime.registerVideoElement(
          id,
          objectUrl
        );
        store.addVideoMaterial(
          {
            id,
            name: file.name.replace(/\.[^.]+$/, ""),
            kind: "video",
            objectUrl,
            thumbnailUrl,
            durationUs,
            width,
            height,
            accentHex: "#373e51",
          },
          options.autoAddToTimeline ?? true
        );
        importedCount++;
      } else {
        errors.push(`Unsupported file type: ${file.name}`);
      }
    } catch (err) {
      errors.push(
        `${file.name}: ${err instanceof Error ? err.message : "could not be decoded"}`
      );
    }
  }

  return { importedCount, errors };
}

export function triggerLoadDemoProject(): void {
  const thumbs: [string, string, string] = [
    mediaRuntime.generateDemoThumbnail(0),
    mediaRuntime.generateDemoThumbnail(1),
    mediaRuntime.generateDemoThumbnail(2),
  ];
  useEditorStore.getState().loadDemoProject(thumbs);
}

interface DmcManifestEntry {
  file: string;
  name: string;
  timestampSec: number;
  durationSec: number;
}

/**
 * Load the 1-minute Devil May Cry S02E08 AMV project directly into Meno Cut:
 * - 10 extracted high-action S02E08 clips
 * - Max Brhon - Cyberpunk (60s NCS track) with live beat analysis
 * - Beat-synced 26-cut montage, GPU transitions, Studio Crimson LUT, beat-reactive FX,
 *   2.35:1 cinema bars, kinetic titles, and layered SFX risers/impacts
 */
export async function triggerLoadDmcAmvProject(): Promise<void> {
  const store = useEditorStore.getState();
  store.setStatusNotice("Loading Devil May Cry S02E08 clips and 60s Cyberpunk track...");

  const manifestRes = await fetch("/amv-assets/dmc_manifest.json");
  if (!manifestRes.ok) {
    throw new Error("DMC AMV assets not found in /amv-assets/dmc_manifest.json");
  }
  const manifest = (await manifestRes.json()) as DmcManifestEntry[];

  // 1. Register all 10 real DMC S02E08 MP4 clips in MediaRuntime
  const videos: VideoMaterial[] = [];
  for (let i = 0; i < manifest.length; i++) {
    const item = manifest[i];
    const id = `dmc-vid-${i + 1}`;
    const url = `/amv-assets/${item.file}`;
    const meta = await mediaRuntime.registerVideoElement(id, url);
    videos.push({
      id,
      name: item.name,
      kind: "video",
      objectUrl: url,
      thumbnailUrl: meta.thumbnailUrl,
      durationUs: meta.durationUs,
      width: meta.width,
      height: meta.height,
      accentHex: "#d91618",
    });
  }

  // 2. Fetch & decode the 60s NCS Cyberpunk track
  const audioId = "audio-dmc-cyberpunk-60s";
  const audioRes = await fetch("/amv-assets/max_brhon_cyberpunk_60s.mp3");
  if (!audioRes.ok) throw new Error("Missing 60s Cyberpunk track.");
  const audioBlob = await audioRes.blob();
  const audioFile = new File([audioBlob], "Max Brhon - Cyberpunk (60s).mp3", { type: "audio/mpeg" });
  const { durationUs: audioDurUs, beatMap } = await mediaRuntime.loadUploadedAudio(audioId, audioFile);

  const mainAudioMat: AudioMaterial = {
    id: audioId,
    name: "Max Brhon - Cyberpunk (60s NCS)",
    kind: "uploaded",
    durationUs: audioDurUs,
    beatMap: { ...beatMap, gear: 2 },
  };

  // Prepare layered CapCut SFX buffers
  const sfxRiser = mediaRuntime.ensureSfxBuffer("riser");
  const sfxImpact = mediaRuntime.ensureSfxBuffer("impact");
  const sfxWhoosh = mediaRuntime.ensureSfxBuffer("whoosh");
  const sfxGlitch = mediaRuntime.ensureSfxBuffer("glitch");

  const audios: AudioMaterial[] = [
    mainAudioMat,
    { id: sfxRiser.id, name: sfxRiser.name, kind: "sfx", durationUs: sfxRiser.durationUs, beatMap: sfxRiser.beatMap },
    { id: sfxImpact.id, name: sfxImpact.name, kind: "sfx", durationUs: sfxImpact.durationUs, beatMap: sfxImpact.beatMap },
    { id: sfxWhoosh.id, name: sfxWhoosh.name, kind: "sfx", durationUs: sfxWhoosh.durationUs, beatMap: sfxWhoosh.beatMap },
    { id: sfxGlitch.id, name: sfxGlitch.name, kind: "sfx", durationUs: sfxGlitch.durationUs, beatMap: sfxGlitch.beatMap },
  ];

  // 3. Choreograph a 60-second AMV cut grid aligned to detected song beats/downbeats
  const totalTargetUs = Math.min(60 * US_PER_SEC, audioDurUs);
  const beatList = beatMap.downbeatsUs.length >= 12 ? beatMap.downbeatsUs : beatMap.beatsUs;

  // Build paced cut boundaries: atmospheric 3.2s-4s intro (0..14s), punchy 1.6s-2.4s combat drops (14..52s), dramatic finale (52..60s)
  const cutPoints: number[] = [0];
  let cursor = 0;
  const pickNextBeat = (minGapUs: number): number => {
    const found = beatList.find((b) => b >= cursor + minGapUs && b <= totalTargetUs - 1_200_000);
    return found ?? Math.min(totalTargetUs, cursor + minGapUs);
  };

  while (cursor < totalTargetUs - 1_400_000) {
    let minGap = 2_200_000;
    if (cursor < 13 * US_PER_SEC) minGap = 3_100_000; // cinematic build
    else if (cursor < 28 * US_PER_SEC) minGap = 1_750_000; // drop 1 rapid sakuga
    else if (cursor < 38 * US_PER_SEC) minGap = 2_300_000; // mid bridge tension
    else if (cursor < 53 * US_PER_SEC) minGap = 1_600_000; // drop 2 blitz
    else minGap = 3_200_000; // finale closer

    const next = pickNextBeat(minGap);
    if (next <= cursor + 400_000) break;
    cutPoints.push(next);
    cursor = next;
  }
  cutPoints.push(totalTargetUs);

  const transitions: TransitionKind[] = [
    "whip-pan",
    "zoom-burst",
    "flash-cut",
    "glitch-wipe",
    "spin-blur",
    "whip-pan",
    "slide-up",
    "flash-cut",
  ];

  const videoSegments: VideoSegment[] = [];
  for (let i = 0; i < cutPoints.length - 1; i++) {
    const startUs = cutPoints[i];
    const durUs = cutPoints[i + 1] - startUs;
    const mat = videos[i % videos.length];
    // Vary source start offset when revisiting clips so every cut shows fresh action frames
    const visitNum = Math.floor(i / videos.length);
    const maxStart = Math.max(0, mat.durationUs - durUs - 200_000);
    const srcStart = Math.min(maxStart, visitNum * 2_200_000 + (i % 3) * 350_000);
    const isDropZone = startUs >= 13 * US_PER_SEC && startUs < 53 * US_PER_SEC;
    const trKind: TransitionKind =
      i === 0 ? "none" : startUs < 13 * US_PER_SEC ? "cross-dissolve" : transitions[i % transitions.length];

    const seg: VideoSegment = {
      id: `dmc-seg-${i}`,
      materialId: mat.id,
      sourceRange: { startUs: srcStart, durationUs: Math.min(mat.durationUs - srcStart, durUs) },
      targetRange: { startUs, durationUs: durUs },
      speed: 1,
      transitionIn: { kind: trKind, durationUs: trKind === "none" ? 0 : isDropZone ? 280_000 : 420_000 },
      ...createDefaultSegmentFields(0),
      fitMode: "cover",
      muted: true,
      speedCurve: isDropZone && i % 4 === 0 ? "montage" : i === cutPoints.length - 2 ? "hero" : "none",
      animIn: i === 0 ? "fade-in" : isDropZone && i % 3 === 1 ? "zoom-in" : "none",
      animInUs: i === 0 ? 900_000 : 280_000,
      animOut: i === cutPoints.length - 2 ? "fade-out" : "none",
      animOutUs: i === cutPoints.length - 2 ? 1_400_000 : 350_000,
    };
    videoSegments.push(seg);
  }

  // 4. Layered Multi-Clip Audio: Main Cyberpunk 60s track + timed Risers, Impacts & Whooshes
  const mainMusicSeg = createDefaultAudioSegment("dmc-aud-main", audioId, totalTargetUs, 0);
  mainMusicSeg.volume = 0.92;
  mainMusicSeg.fadeInUs = 400_000;
  mainMusicSeg.fadeOutUs = 2_200_000;
  mainMusicSeg.bassDb = 2.5;
  mainMusicSeg.trebleDb = 1.5;

  const makeSfxSeg = (
    id: string,
    matId: string,
    durUs: number,
    startUs: number,
    vol = 0.65
  ): AudioSegment => {
    const s = createDefaultAudioSegment(id, matId, durUs, Math.max(0, startUs));
    s.volume = vol;
    s.fadeInUs = 0;
    s.fadeOutUs = 80_000;
    return s;
  };

  const drop1Us = cutPoints.find((t) => t >= 13 * US_PER_SEC) ?? 13_500_000;
  const drop2Us = cutPoints.find((t) => t >= 37 * US_PER_SEC) ?? 38_000_000;

  const audioSegments: AudioSegment[] = [
    mainMusicSeg,
    makeSfxSeg("dmc-sfx-riser-1", sfxRiser.id, sfxRiser.durationUs, drop1Us - sfxRiser.durationUs, 0.52),
    makeSfxSeg("dmc-sfx-boom-1", sfxImpact.id, sfxImpact.durationUs, drop1Us, 0.68),
    makeSfxSeg("dmc-sfx-whoosh-1", sfxWhoosh.id, sfxWhoosh.durationUs, Math.min(totalTargetUs - 2_000_000, drop1Us + 7_500_000), 0.55),
    makeSfxSeg("dmc-sfx-glitch-1", sfxGlitch.id, sfxGlitch.durationUs, drop2Us - 1_200_000, 0.5),
    makeSfxSeg("dmc-sfx-boom-2", sfxImpact.id, sfxImpact.durationUs, drop2Us, 0.7),
  ];

  // 5. Timed Beat-Reactive GPU Effects across the 60s AMV
  const effects: EffectInstance[] = [
    {
      id: "dmc-fx-bloom",
      kind: "halation-bloom",
      name: "Halation Bloom",
      enabled: true,
      intensity: 0.42,
      speed: 1,
      beatReactive: true,
      zOrder: 0,
      startUs: 0,
      durationUs: totalTargetUs,
    },
    {
      id: "dmc-fx-beatzoom-1",
      kind: "beat-zoom",
      name: "Beat Pulse Zoom",
      enabled: true,
      intensity: 0.48,
      speed: 1,
      beatReactive: true,
      zOrder: 1,
      startUs: drop1Us,
      durationUs: 15 * US_PER_SEC,
    },
    {
      id: "dmc-fx-prism",
      kind: "rgb-prism",
      name: "RGB Prism Split",
      enabled: true,
      intensity: 0.45,
      speed: 1.1,
      beatReactive: true,
      zOrder: 2,
      startUs: drop1Us + 4 * US_PER_SEC,
      durationUs: 10 * US_PER_SEC,
    },
    {
      id: "dmc-fx-shake",
      kind: "camera-shake",
      name: "Camera Shake",
      enabled: true,
      intensity: 0.42,
      speed: 1.25,
      beatReactive: true,
      zOrder: 3,
      startUs: drop2Us,
      durationUs: 14 * US_PER_SEC,
    },
    {
      id: "dmc-fx-glitch",
      kind: "glitch-shift",
      name: "Glitch Scan Shift",
      enabled: true,
      intensity: 0.5,
      speed: 1.4,
      beatReactive: true,
      zOrder: 4,
      startUs: drop2Us + 5 * US_PER_SEC,
      durationUs: 5 * US_PER_SEC,
    },
    {
      id: "dmc-fx-radial",
      kind: "radial-blur",
      name: "Radial Spin Blur",
      enabled: true,
      intensity: 0.44,
      speed: 1.1,
      beatReactive: true,
      zOrder: 5,
      startUs: totalTargetUs - 7 * US_PER_SEC,
      durationUs: 5 * US_PER_SEC,
    },
  ];

  // 6. Kinetic Titles & Stabs
  const captions: KineticCaptionClip[] = [
    {
      id: "dmc-cap-intro",
      startUs: 1_200_000,
      durationUs: 3_600_000,
      style: "crimson-cinema",
      yPercent: 80,
      fontSizePx: 46,
      words: [
        { text: "DEVIL", startUs: 1_200_000, endUs: 2_200_000 },
        { text: "MAY", startUs: 2_200_000, endUs: 3_100_000 },
        { text: "CRY", startUs: 3_100_000, endUs: 4_800_000 },
      ],
    },
    {
      id: "dmc-cap-drop1",
      startUs: drop1Us,
      durationUs: 2_400_000,
      style: "neon-box",
      yPercent: 82,
      fontSizePx: 44,
      words: [
        { text: "PULL", startUs: drop1Us, endUs: drop1Us + 700_000 },
        { text: "THE", startUs: drop1Us + 700_000, endUs: drop1Us + 1_300_000 },
        { text: "TRIGGER", startUs: drop1Us + 1_300_000, endUs: drop1Us + 2_400_000 },
      ],
    },
    {
      id: "dmc-cap-drop2",
      startUs: drop2Us,
      durationUs: 2_400_000,
      style: "crimson-cinema",
      yPercent: 82,
      fontSizePx: 46,
      words: [
        { text: "NO", startUs: drop2Us, endUs: drop2Us + 900_000 },
        { text: "MERCY", startUs: drop2Us + 900_000, endUs: drop2Us + 2_400_000 },
      ],
    },
    {
      id: "dmc-cap-outro",
      startUs: totalTargetUs - 4_200_000,
      durationUs: 3_600_000,
      style: "editorial-serif",
      yPercent: 80,
      fontSizePx: 38,
      words: [
        { text: "MENO", startUs: totalTargetUs - 4_200_000, endUs: totalTargetUs - 2_800_000 },
        { text: "CUT", startUs: totalTargetUs - 2_800_000, endUs: totalTargetUs - 1_700_000 },
        { text: "AMV", startUs: totalTargetUs - 1_700_000, endUs: totalTargetUs - 600_000 },
      ],
    },
  ];

  // 7. Full-Length 2.35:1 Cinema Letterbox Sticker
  const colorGrade = {
    ...createDefaultColorGrade(),
    contrast: 0.16,
    saturation: 0.14,
    shadows: -0.08,
    highlights: 0.08,
    vignette: 0.24,
    grain: 0.08,
    lutId: "crimson-studio",
    lutIntensity: 0.72,
  };

  const draft: DraftDocument = {
    id: "dmc-s02e08-amv-60s",
    name: "Devil May Cry S02E08 AMV (60s)",
    revision: 1,
    fps: 30,
    aspectRatio: "16:9",
    durationUs: totalTargetUs,
    materials: { videos, audios },
    videoSegments,
    audioSegments,
    activeAudioId: audioId,
    audioSettings: createDefaultAudioSettings(),
    colorGrade,
    colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(),
    effects,
    stickers: [
      {
        id: "dmc-cinema-bars",
        kind: "cinema-bars",
        name: "2.35:1 Cinema Bars",
        startUs: 0,
        durationUs: totalTargetUs,
        xPercent: 50,
        yPercent: 50,
        scale: 1,
        opacity: 0.92,
        labelText: "2.35:1",
      },
    ],
    captions,
    markers: [
      { id: "mk-dmc-1", timeUs: 1_200_000, label: "Title", color: "#fe1f20" },
      { id: "mk-dmc-2", timeUs: drop1Us, label: "Drop 1", color: "#fe1f20" },
      { id: "mk-dmc-3", timeUs: drop2Us, label: "Drop 2", color: "#fe1f20" },
      { id: "mk-dmc-4", timeUs: totalTargetUs - 4_200_000, label: "Outro", color: "#fe1f20" },
    ],
    trackControls: createDefaultTrackControls(),
  };

  store.loadCustomDraft(
    draft,
    `Loaded 60s Devil May Cry S02E08 AMV (${videoSegments.length} beat-synced cuts, ${beatMap.bpm} BPM).`
  );
}

/**
 * Load the Solo Leveling Xenoz Remake project directly into Meno Cut using the user's raw
 * remake clips + Quick! audio, demonstrating every Xenoz transition, Deep Glow, S_Shake,
 * Optics Warp, Obsidian Cyan LUT, Xenoz Velocity curve, and Stretch-Slam / Marquee text effect.
 */
export async function triggerLoadXenozRemakeProject(): Promise<void> {
  const store = useEditorStore.getState();
  store.setStatusNotice("Loading Solo Leveling raw remake clips & Xenoz AMV stack...");

  const vidId = "xenoz-solo-raw";
  const vidUrl = "/xenoz-assets/solo_remake_raw.mp4";
  const vidMeta = await mediaRuntime.registerVideoElement(vidId, vidUrl);

  const videoMat: VideoMaterial = {
    id: vidId,
    name: "Solo Leveling Remake Clips (Raw)",
    kind: "video",
    objectUrl: vidUrl,
    thumbnailUrl: vidMeta.thumbnailUrl,
    durationUs: vidMeta.durationUs,
    width: vidMeta.width,
    height: vidMeta.height,
    accentHex: "#35dcff",
  };

  const audId = "audio-xenoz-quick";
  const audRes = await fetch("/xenoz-assets/quick_audio.mp3");
  if (!audRes.ok) throw new Error("Missing Xenoz audio track.");
  const audBlob = await audRes.blob();
  const audFile = new File([audBlob], "Scrapin Tha Corner (Quick AMV).mp3", { type: "audio/mpeg" });
  const { durationUs: audDurUs, beatMap } = await mediaRuntime.loadUploadedAudio(audId, audFile);

  const audioMat: AudioMaterial = {
    id: audId,
    name: "Scrapin Tha Corner (Quick AMV)",
    kind: "uploaded",
    durationUs: audDurUs,
    beatMap: { ...beatMap, gear: 1 },
  };

  // Exact choreographed Xenoz cut schedule mapping raw remake clips (0..12.47s) to the 20.0s double-pass edit
  const cutRecipe: Array<{
    startSec: number;
    endSec: number;
    srcStartSec: number;
    srcDurSec: number;
    trans: TransitionKind;
    transMs: number;
    curve: VideoSegment["speedCurve"];
    animIn: VideoSegment["animIn"];
  }> = [
    // Intro atmospheric hold + glowing eyes build
    { startSec: 0.0, endSec: 5.25, srcStartSec: 0.1, srcDurSec: 5.2, trans: "none", transMs: 0, curve: "slam-coast", animIn: "fade-in" },
    // Pass 1 (5.25s -> 11.95s): GOLD THANGS -> Igris -> SCRAPIN UP -> Eye Zoom -> NEVER RIDE -> XENOZ -> Bleach Fire -> KEEP IT -> Blackout -> Dagger
    { startSec: 5.25, endSec: 5.85, srcStartSec: 5.3, srcDurSec: 0.75, trans: "whip-whiteout", transMs: 220, curve: "xenoz-twixtor", animIn: "xenoz-slam" },
    { startSec: 5.85, endSec: 6.38, srcStartSec: 6.15, srcDurSec: 0.65, trans: "whip-whiteout", transMs: 220, curve: "xenoz-twixtor", animIn: "none" },
    { startSec: 6.38, endSec: 6.98, srcStartSec: 6.95, srcDurSec: 0.65, trans: "eye-zoom-punch", transMs: 250, curve: "slam-coast", animIn: "eye-pullback" },
    { startSec: 6.98, endSec: 7.90, srcStartSec: 7.65, srcDurSec: 1.1, trans: "tile-zoom-warp", transMs: 240, curve: "xenoz-twixtor", animIn: "none" },
    { startSec: 7.90, endSec: 8.74, srcStartSec: 8.98, srcDurSec: 0.6, trans: "tile-zoom-warp", transMs: 240, curve: "xenoz-twixtor", animIn: "xenoz-slam" },
    { startSec: 8.74, endSec: 9.56, srcStartSec: 9.58, srcDurSec: 0.62, trans: "bleach-impact", transMs: 280, curve: "xenoz-twixtor", animIn: "none" },
    { startSec: 9.56, endSec: 10.65, srcStartSec: 10.22, srcDurSec: 0.62, trans: "whip-whiteout", transMs: 210, curve: "slam-coast", animIn: "none" },
    { startSec: 10.65, endSec: 11.95, srcStartSec: 10.85, srcDurSec: 1.4, trans: "beat-blackout", transMs: 260, curve: "xenoz-twixtor", animIn: "xenoz-slam" },
    // Pass 2 (11.95s -> 18.60s): Escalated double-time repeat + finisher
    { startSec: 11.95, endSec: 12.60, srcStartSec: 5.35, srcDurSec: 0.72, trans: "whip-whiteout", transMs: 210, curve: "xenoz-twixtor", animIn: "xenoz-slam" },
    { startSec: 12.60, endSec: 13.38, srcStartSec: 6.20, srcDurSec: 0.68, trans: "eye-zoom-punch", transMs: 240, curve: "xenoz-twixtor", animIn: "eye-pullback" },
    { startSec: 13.38, endSec: 14.30, srcStartSec: 7.68, srcDurSec: 1.05, trans: "tile-zoom-warp", transMs: 240, curve: "xenoz-twixtor", animIn: "none" },
    { startSec: 14.30, endSec: 15.14, srcStartSec: 8.98, srcDurSec: 0.6, trans: "tile-zoom-warp", transMs: 240, curve: "xenoz-twixtor", animIn: "xenoz-slam" },
    { startSec: 15.14, endSec: 15.96, srcStartSec: 9.60, srcDurSec: 0.6, trans: "bleach-impact", transMs: 280, curve: "xenoz-twixtor", animIn: "none" },
    { startSec: 15.96, endSec: 17.35, srcStartSec: 10.22, srcDurSec: 0.62, trans: "whip-whiteout", transMs: 200, curve: "slam-coast", animIn: "none" },
    { startSec: 17.35, endSec: 18.48, srcStartSec: 11.15, srcDurSec: 1.15, trans: "beat-blackout", transMs: 250, curve: "xenoz-twixtor", animIn: "xenoz-slam" },
    { startSec: 18.48, endSec: 20.05, srcStartSec: 11.90, srcDurSec: 0.50, trans: "dip-black", transMs: 180, curve: "hero", animIn: "none" },
  ];

  const videoSegments: VideoSegment[] = cutRecipe.map((c, i) => ({
    id: `xz-seg-${i}`,
    materialId: vidId,
    sourceRange: {
      startUs: Math.round(c.srcStartSec * US_PER_SEC),
      durationUs: Math.round(c.srcDurSec * US_PER_SEC),
    },
    targetRange: {
      startUs: Math.round(c.startSec * US_PER_SEC),
      durationUs: Math.round((c.endSec - c.startSec) * US_PER_SEC),
    },
    speed: 1,
    transitionIn: { kind: c.trans, durationUs: c.transMs * 1000 },
    ...createDefaultSegmentFields(0),
    fitMode: "cover",
    muted: true,
    speedCurve: c.curve,
    animIn: c.animIn,
    animInUs: i === 0 ? 700_000 : 240_000,
    animOut: i === cutRecipe.length - 1 ? "fade-out" : "none",
    animOutUs: i === cutRecipe.length - 1 ? 800_000 : 250_000,
  }));

  const totalUs = Math.min(audDurUs, 20 * US_PER_SEC);
  const mainAudioSeg = createDefaultAudioSegment("xz-aud-main", audId, totalUs, 0);
  mainAudioSeg.volume = 0.95;
  mainAudioSeg.fadeInUs = 100_000;
  mainAudioSeg.fadeOutUs = 500_000;
  mainAudioSeg.bassDb = 3;

  const mkCap = (
    id: string,
    startSec: number,
    endSec: number,
    words: string[],
    style: KineticCaptionClip["style"],
    xPercent: number,
    yPercent: number,
    align: "left" | "center" | "right",
    fontSizePx: number,
    behindSubject = false
  ): KineticCaptionClip => {
    const startUs = Math.round(startSec * US_PER_SEC);
    const durUs = Math.round((endSec - startSec) * US_PER_SEC);
    const step = Math.floor(durUs / Math.max(1, words.length));
    return {
      id,
      startUs,
      durationUs: durUs,
      style,
      xPercent,
      yPercent,
      align,
      behindSubject,
      fontSizePx,
      words: words.map((text, wi) => ({
        text,
        startUs: startUs + wi * Math.min(step, 180_000),
        endUs: startUs + (wi + 1) * step,
      })),
    };
  };

  const captions: KineticCaptionClip[] = [
    mkCap("xz-cap-1", 3.1, 4.9, ["TO", "THE", "NEXT", "TARGET.."], "xenoz-sweep", 7, 50, "left", 42),
    mkCap("xz-cap-2", 5.25, 5.85, ["GOLD", "THANGS"], "xenoz-stretch", 7, 56, "left", 52),
    mkCap("xz-cap-3", 6.1, 6.75, ["SCRAPIN'", "UP"], "xenoz-stretch", 93, 45, "right", 52),
    mkCap("xz-cap-4", 7.85, 8.65, ["NEVER RIDE", "WITHOUT", "IT."], "xenoz-stretch", 50, 58, "center", 48),
    mkCap("xz-cap-5", 8.74, 9.52, ["XENOZ"], "xenoz-marquee", 50, 72, "center", 80, true),
    mkCap("xz-cap-6", 9.65, 10.55, ["KEEP", "IT"], "xenoz-stretch", 50, 74, "center", 56),
    // Pass 2 escalated cues (bigger stretch + occluded marquee)
    mkCap("xz-cap-7", 11.95, 12.6, ["GOLD", "THANGS"], "xenoz-stretch", 7, 56, "left", 58),
    mkCap("xz-cap-8", 12.75, 13.35, ["SCRAPIN'", "UP"], "xenoz-stretch", 93, 45, "right", 56),
    mkCap("xz-cap-9", 13.6, 14.28, ["NEVER", "WITHOUT", "IT."], "xenoz-stretch", 50, 56, "center", 62),
    mkCap("xz-cap-10", 14.3, 15.1, ["XENOZ"], "xenoz-marquee", 50, 72, "center", 84, true),
    mkCap("xz-cap-11", 16.0, 17.2, ["KEEP", "IT"], "xenoz-stretch", 50, 74, "center", 60),
  ];

  const effects: EffectInstance[] = [
    {
      id: "xz-fx-deepglow",
      kind: "deep-glow",
      name: "Deep Glow + Ink Sharpen",
      enabled: true,
      intensity: 0.72,
      speed: 1,
      beatReactive: true,
      zOrder: 0,
      startUs: 0,
      durationUs: totalUs,
    },
    {
      id: "xz-fx-sshake",
      kind: "s-shake",
      name: "S_Shake Drift + Hit",
      enabled: true,
      intensity: 0.48,
      speed: 1,
      beatReactive: true,
      zOrder: 1,
      startUs: 0,
      durationUs: totalUs,
    },
    {
      id: "xz-fx-optics",
      kind: "optics-warp",
      name: "Optics Warp + Chroma",
      enabled: true,
      intensity: 0.52,
      speed: 1,
      beatReactive: true,
      zOrder: 2,
      startUs: 5_250_000,
      durationUs: 13_300_000,
    },
  ];

  const draft: DraftDocument = {
    id: "xenoz-solo-leveling-remake",
    name: "Solo Leveling Xenoz AMV Remake",
    revision: 1,
    fps: 30,
    aspectRatio: "16:9",
    durationUs: totalUs,
    materials: { videos: [videoMat], audios: [audioMat] },
    videoSegments,
    audioSegments: [mainAudioSeg],
    activeAudioId: audId,
    audioSettings: createDefaultAudioSettings(),
    colorGrade: {
      ...createDefaultColorGrade(),
      contrast: 0.14,
      highlights: 0.06,
      shadows: -0.06,
      vignette: 0.24,
      lutId: "xenoz-obsidian",
      lutIntensity: 0.9,
    },
    colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(),
    effects,
    stickers: [
      {
        id: "xz-chrome-star-outro",
        kind: "chrome-star",
        name: "Xenoz Chrome Star",
        startUs: 18_480_000,
        durationUs: 1_570_000,
        xPercent: 50,
        yPercent: 50,
        scale: 1,
        opacity: 1,
        labelText: "OUTRO",
      },
    ],
    captions,
    markers: [
      { id: "mk-xz-1", timeUs: 3_250_000, label: "Target Sweep", color: "#35dcff" },
      { id: "mk-xz-2", timeUs: 5_250_000, label: "Gold Thangs", color: "#fe1f20" },
      { id: "mk-xz-3", timeUs: 8_740_000, label: "XENOZ Warp", color: "#fe1f20" },
      { id: "mk-xz-4", timeUs: 11_950_000, label: "Pass 2", color: "#fe1f20" },
    ],
    trackControls: createDefaultTrackControls(),
  };

  store.loadCustomDraft(
    draft,
    `Loaded Solo Leveling Xenoz Remake (${videoSegments.length} cuts, Obsidian Cyan LUT, Deep Glow, S_Shake, Optics Warp).`
  );
}

/**
 * Load the full 31.07s Apothecary Diaries rztrc Remake ("PinkPantheress - Illegal"):
 * - Exact 2-pass visual architecture (0.00-13.60s + 13.60-27.20s) + editorial jade-black outro (27.20-31.07s)
 * - Per-clip Dual-Palette 3D LUT switching: Palette A (Rztrc Emerald) <-> Palette B (Rztrc Midnight Indigo)
 * - Bespoke motion-graphics setpieces:
 *   1) Subject-offset negative-space framing + rztrc-pop kinetic typography (selective pink/mint hero words + exit flicker)
 *   2) Interactive glowing thumbs-up + sweeping vector mouse cursor click (cursor-like)
 *   3) Split kanji editorial matte boxes ("by 人々 some" / "I 人々 should")
 *   4) 3D Starfield Dual Panoramic Cards (rztrc-cards) + "Retro" twinkling constellation dot-outline header
 *   5) Curved orbital path text ("Is this illegal?" / "here's twenty for ya")
 *   6) Giant luminous bokeh orb wipe -> Starburst hyperspace tunnel zoom-through -> Horizontal cyan eye flare glint
 */
export async function triggerLoadRztrcRemakeProject(): Promise<void> {
  const store = useEditorStore.getState();
  store.setStatusNotice("Loading Apothecary Diaries study timeline & kinetic display stack...");

  // Ensure SIL OFL Inter Tight display font is decoded before the first Canvas2D frame renders
  if (typeof document !== "undefined" && "fonts" in document) {
    const disp = getDisplayFontFamily().split(",")[0].trim();
    await Promise.all([
      document.fonts.load(`500 64px ${disp}`),
      document.fonts.load(`700 64px ${disp}`),
      document.fonts.ready,
    ]).catch(() => {});
  }

  const vidId = "rztrc-apothecary-raw";
  const vidIdB = "rztrc-apothecary-raw-b";
  const matteId = "rztrc-apothecary-matte";
  const vidUrl = "/rztrc-assets/apothecary_raw.mp4";
  const matteUrl = "/rztrc-assets/apothecary_matte.mp4";
  const [vidMeta, vidMetaB, matteMeta] = await Promise.all([
    mediaRuntime.registerVideoElement(vidId, vidUrl),
    mediaRuntime.registerVideoElement(vidIdB, vidUrl),
    mediaRuntime.registerVideoElement(matteId, matteUrl),
  ]);

  const videoMat: VideoMaterial = {
    id: vidId,
    name: "Apothecary Diaries (Raw Main)",
    kind: "video",
    objectUrl: vidUrl,
    thumbnailUrl: vidMeta.thumbnailUrl,
    durationUs: vidMeta.durationUs,
    width: vidMeta.width,
    height: vidMeta.height,
    accentHex: "#32ff9a",
  };

  const videoMatB: VideoMaterial = {
    id: vidIdB,
    name: "Apothecary Diaries (Dual-Card B)",
    kind: "video",
    objectUrl: vidUrl,
    thumbnailUrl: vidMetaB.thumbnailUrl,
    durationUs: vidMetaB.durationUs,
    width: vidMetaB.width,
    height: vidMetaB.height,
    accentHex: "#62fce3",
  };

  const matteMat: VideoMaterial = {
    id: matteId,
    name: "Apothecary Diaries (AI Alpha Matte)",
    kind: "video",
    objectUrl: matteUrl,
    thumbnailUrl: matteMeta.thumbnailUrl,
    durationUs: matteMeta.durationUs,
    width: matteMeta.width,
    height: matteMeta.height,
    accentHex: "#50fce2",
  };

  const audId = "audio-rztrc-illegal";
  const audRes = await fetch("/rztrc-assets/rztrc_audio.mp3");
  if (!audRes.ok) throw new Error("Missing rztrc audio track (/rztrc-assets/rztrc_audio.mp3).");
  const audBlob = await audRes.blob();
  const audFile = new File([audBlob], "PinkPantheress - Illegal (rztrc Edit).mp3", {
    type: "audio/mpeg",
  });
  const { durationUs: audDurUs, beatMap } = await mediaRuntime.loadUploadedAudio(audId, audFile);

  const audioMat: AudioMaterial = {
    id: audId,
    name: "PinkPantheress - Illegal (rztrc)",
    kind: "uploaded",
    durationUs: audDurUs,
    beatMap: { ...beatMap, gear: 1 },
  };

  type RztrcShot = {
    startSec: number;
    endSec: number;
    srcStartSec: number;
    srcDurSec: number;
    lut: "rztrc-emerald" | "rztrc-indigo";
    trans: TransitionKind;
    transMs: number;
    curve: VideoSegment["speedCurve"];
    animIn: VideoSegment["animIn"];
    scale?: number;
    xOffset?: number;
    yOffset?: number;
    driftScaleTo?: number;
    driftXTo?: number;
    mask?: VideoSegment["mask"];
    motionRig?: VideoSegment["motionRig"];
  };

  // Frame-exact 15-shot pass recipe (0.00s -> 13.60s) with:
  // - TRUE CENTERED AE TRANSITIONS ([cut - half, cut + half]) so every beat hit lands at exact cut time (progress = 0.5)
  // - Precision masking ONLY where clean & necessary: zero-hole dark-void keying on Shots 1-2 (Hands & Bust over emerald studio),
  //   clean unmangled raw anime plates on Shots 3-7 & 13 (zero floor/wall leaks, zero sticker halos, zero sleeve holes!),
  //   and feathered oval face emergence inside the Starburst Tunnel!
  // - Exact rztrc transition choreography per cut: Bloom Whip (T1/T2), Crisp Streak Whip (T3/T4/T5), Cobalt Bokeh Defocus (T6), Bokeh Wipe (T7), Starburst Tunnel (T8)
  const passRecipe: RztrcShot[] = [
    // 1. Maomao crossed hands on emerald studio (src 0.00..0.54 held with hero curve so hands NEVER vanish early at 0.64s!)
    {
      startSec: 0.0,
      endSec: 0.77,
      srcStartSec: 0.0,
      srcDurSec: 0.54,
      lut: "rztrc-emerald",
      trans: "none",
      transMs: 0,
      curve: "hero",
      animIn: "none",
      scale: 1.06,
      driftScaleTo: 1.13,
      mask: { kind: "dark-void-key", bgMode: "emerald-studio", rimGlow: 0.25, rimColor: "#50fce2", feather: 0.3 },
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.04, swingDeg: 1.2, velocityBlur: 0.85 },
    },
    // 2. Maomao bust ("my name is / pink") — zero-hole dark-void-key over continuous emerald studio + centered Bloom Whip (260ms)
    {
      startSec: 0.77,
      endSec: 2.53,
      srcStartSec: 0.72,
      srcDurSec: 1.8,
      lut: "rztrc-emerald",
      trans: "bloom-whip",
      transMs: 260,
      curve: "hero",
      animIn: "none",
      scale: 1.22,
      xOffset: -0.09,
      driftScaleTo: 1.27,
      driftXTo: -0.1,
      mask: { kind: "dark-void-key", bgMode: "emerald-studio", rimGlow: 0.18, rimColor: "#54fce2", feather: 0.28 },
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.38, anchorY: 0.44, flowDir: 1, secondaryScale: 0.04, circularShake: 0.18, swingDeg: 1.4, swingFreqHz: 0.95, velocityBlur: 0.8 },
    },
    // 3. Jinshi CU — clean graded raw plate (zero wall-slab leak, zero 2.5x zoom crop) entered via centered Emerald Bloom Whip (260ms)
    {
      startSec: 2.53,
      endSec: 3.07,
      srcStartSec: 2.53,
      srcDurSec: 0.82,
      lut: "rztrc-emerald",
      trans: "bloom-whip",
      transMs: 260,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.06,
      driftScaleTo: 1.12,
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.52, anchorY: 0.44, flowDir: -1, secondaryScale: 0.05, circularShake: 0.22, swingDeg: 1.6, swingFreqHz: 1.1, velocityBlur: 0.85 },
    },
    // 4. Maomao freckles CU — clean full framing (zero chopped eye, zero double-ghost) entered via centered Crisp Streak Whip (220ms)
    {
      startSec: 3.07,
      endSec: 3.73,
      srcStartSec: 3.4,
      srcDurSec: 0.55,
      lut: "rztrc-emerald",
      trans: "silky-whip",
      transMs: 220,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.06,
      driftScaleTo: 1.12,
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.5, anchorY: 0.42, flowDir: 1, secondaryScale: 0.04, circularShake: 0.2, swingDeg: 1.4, swingFreqHz: 1.1, velocityBlur: 0.8 },
    },
    // 5. Walking courtyard feet ("you're") — clean graded raw plate (zero pasted stone floor triangle or sticker rim!)
    {
      startSec: 3.73,
      endSec: 4.43,
      srcStartSec: 3.97,
      srcDurSec: 0.71,
      lut: "rztrc-emerald",
      trans: "silky-whip",
      transMs: 240,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.08,
      driftScaleTo: 1.14,
      motionRig: { inPreset: "none", outPreset: "none", flowDir: -1, secondaryScale: 0.05, circularShake: 0.18, swingDeg: 1.3, swingFreqHz: 1.05, velocityBlur: 0.8 },
    },
    // 6. Jinshi courtyard + 👍 click — clean natural graded palace courtyard (zero muddy cutout halo or brightness jump!)
    {
      startSec: 4.43,
      endSec: 5.0,
      srcStartSec: 4.7,
      srcDurSec: 0.58,
      lut: "rztrc-emerald",
      trans: "silky-whip",
      transMs: 220,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.14,
      xOffset: -0.05,
      driftScaleTo: 1.18,
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.04, circularShake: 0.2, swingDeg: 1.5, swingFreqHz: 1.15, velocityBlur: 0.8 },
    },
    // 7. Maomao green robe ("by 人々 some") — clean graded raw courtyard (zero double-edge neon halo!) entered via crisp horizontal streak slash (220ms)
    {
      startSec: 5.0,
      endSec: 6.03,
      srcStartSec: 5.3,
      srcDurSec: 1.05,
      lut: "rztrc-emerald",
      trans: "silky-whip",
      transMs: 220,
      curve: "hero",
      animIn: "none",
      scale: 1.2,
      xOffset: 0.08,
      driftScaleTo: 1.25,
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.58, anchorY: 0.44, flowDir: -1, secondaryScale: 0.04, circularShake: 0.16, swingDeg: 1.2, swingFreqHz: 1.0, velocityBlur: 0.75 },
    },
    // 8. Wide courtyard inside SINGLE crisp 3D Starfield Card + giant "retro" constellation — entered via CENTERED 280ms Cobalt Bokeh Defocus (Maomao blurs 5.89->6.03s, wide courtyard snaps clean inside 3D card at 6.03s!)
    { startSec: 6.03, endSec: 6.9, srcStartSec: 6.4, srcDurSec: 1.5, lut: "rztrc-indigo", trans: "bokeh-defocus", transMs: 280, curve: "hero", animIn: "none", scale: 1.02, driftScaleTo: 1.05 },
    // 9. Dual-Stack 3D Cards (pixel-locked neutral rig so V1 bottom & V2 top align cleanly to card borders)
    { startSec: 6.9, endSec: 7.53, srcStartSec: 6.95, srcDurSec: 0.95, lut: "rztrc-indigo", trans: "none", transMs: 0, curve: "slam-coast", animIn: "none", scale: 1.0, yOffset: 0.25 },
    // 10. Starry midnight-blue dress, clasped hands — centered 260ms optical bokeh defocus out of 3D cards
    {
      startSec: 7.53,
      endSec: 8.67,
      srcStartSec: 9.03,
      srcDurSec: 1.07,
      lut: "rztrc-indigo",
      trans: "bokeh-defocus",
      transMs: 260,
      curve: "hero",
      animIn: "none",
      scale: 1.06,
      driftScaleTo: 1.11,
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.05, circularShake: 0.2, swingDeg: 1.4, swingFreqHz: 0.9, velocityBlur: 0.75 },
    },
    // 11. Starry dress hold + Kinetic Display curved arc ("is this illegal?" / "here's twenty for ya")
    {
      startSec: 8.67,
      endSec: 9.33,
      srcStartSec: 10.1,
      srcDurSec: 0.57,
      lut: "rztrc-indigo",
      trans: "double-ghost",
      transMs: 240,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.12,
      xOffset: 0.04,
      driftScaleTo: 1.16,
      motionRig: { inPreset: "none", outPreset: "none", flowDir: -1, secondaryScale: 0.04, circularShake: 0.2, swingDeg: 1.5, swingFreqHz: 1.0, velocityBlur: 0.75 },
    },
    // 12. Silhouetted hand reaching toward glowing iridescent orb
    {
      startSec: 9.33,
      endSec: 9.97,
      srcStartSec: 10.67,
      srcDurSec: 0.6,
      lut: "rztrc-indigo",
      trans: "double-ghost",
      transMs: 240,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.08,
      driftScaleTo: 1.13,
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.04, circularShake: 0.22, swingDeg: 1.6, swingFreqHz: 1.05, velocityBlur: 0.8 },
    },
    // 13. Red/pink dance outfit under native starry night sky (zero sleeve holes!) entered via centered Emerald-Cobalt Bloom Whip (240ms)
    {
      startSec: 9.97,
      endSec: 10.97,
      srcStartSec: 11.27,
      srcDurSec: 1.11,
      lut: "rztrc-indigo",
      trans: "double-ghost",
      transMs: 240,
      curve: "hero",
      animIn: "none",
      scale: 1.14,
      xOffset: -0.05,
      driftScaleTo: 1.19,
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.46, anchorY: 0.42, flowDir: -1, secondaryScale: 0.05, circularShake: 0.24, swingDeg: 1.8, swingFreqHz: 1.05, velocityBlur: 0.85 },
    },
    // 14. Wide palace wall under blue firefly dome -> centered 280ms smooth zoom-out bokeh pillar!
    {
      startSec: 10.97,
      endSec: 11.63,
      srcStartSec: 12.4,
      srcDurSec: 0.58,
      lut: "rztrc-indigo",
      trans: "bokeh-wipe",
      transMs: 280,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.06,
      driftScaleTo: 1.13,
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.04, swingDeg: 1.2, velocityBlur: 0.8 },
    },
    // 15. Centered 440ms Starburst Hyperspace Tunnel (11.41s->11.85s) -> feathered oval face -> petal close-up + razor cyan eye beam!
    {
      startSec: 11.63,
      endSec: 13.6,
      srcStartSec: 13.0,
      srcDurSec: 1.88,
      lut: "rztrc-emerald",
      trans: "starburst-tunnel",
      transMs: 440,
      curve: "hero",
      animIn: "none",
      scale: 1.04,
      driftScaleTo: 1.1,
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.5, anchorY: 0.3, flowDir: 1, secondaryScale: 0.05, circularShake: 0.18, swingDeg: 1.1, swingFreqHz: 0.85, velocityBlur: 0.75 },
    },
  ];

  const videoSegments: VideoSegment[] = [];
  const buildPass = (passIdx: number, offsetSec: number) => {
    passRecipe.forEach((c, idx) => {
      const startSec = offsetSec + c.startSec;
      const endSec = offsetSec + c.endSec;
      const durUs = Math.round((endSec - startSec) * US_PER_SEC);
      const transKind: TransitionKind =
        passIdx === 1 && idx === 0 ? "bloom-whip" : c.trans;
      const transMs = passIdx === 1 && idx === 0 ? 260 : c.transMs;
      const baseScale = c.scale ?? 1;
      const baseX = c.xOffset ?? 0;
      const baseY = c.yOffset ?? 0;

      const keyframes =
        c.driftScaleTo !== undefined || c.driftXTo !== undefined
          ? [
              {
                id: `rz-kf-${passIdx}-${idx}-0`,
                offsetUs: 0,
                scale: baseScale,
                xOffset: baseX,
                yOffset: baseY,
                rotationDeg: 0,
                opacity: 1,
              },
              {
                id: `rz-kf-${passIdx}-${idx}-1`,
                offsetUs: durUs,
                scale: c.driftScaleTo ?? baseScale,
                xOffset: c.driftXTo ?? baseX,
                yOffset: baseY,
                rotationDeg: 0,
                opacity: 1,
              },
            ]
          : [];

      const isDualStackBottom = idx === 8;
      videoSegments.push({
        id: `rz-seg-p${passIdx + 1}-${idx + 1}`,
        materialId: vidId,
        sourceRange: {
          startUs: Math.round(c.srcStartSec * US_PER_SEC),
          durationUs: Math.round(c.srcDurSec * US_PER_SEC),
        },
        targetRange: {
          startUs: Math.round(startSec * US_PER_SEC),
          durationUs: durUs,
        },
        speed: 1,
        transitionIn: { kind: transKind, durationUs: transMs * 1000 },
        ...createDefaultSegmentFields(0),
        fitMode: isDualStackBottom ? "contain" : "cover",
        crop: isDualStackBottom
          ? { top: 0.25, right: 0, bottom: 0.25, left: 0 }
          : { top: 0, right: 0, bottom: 0, left: 0 },
        muted: true,
        scale: baseScale,
        xOffset: baseX,
        yOffset: baseY,
        keyframes,
        lutOverride: c.lut,
        mask: c.mask ? { ...c.mask } : undefined,
        motionRig: c.motionRig ? { ...c.motionRig } : undefined,
        speedCurve: c.curve,
        animIn: passIdx === 0 && idx === 0 ? "fade-in" : c.animIn,
        animInUs: passIdx === 0 && idx === 0 ? 320_000 : 220_000,
        animOut: "none",
        animOutUs: 220_000,
      });

      // Add V2 (trackIndex: 1) Top-Half independent source clip (Maomao lips & white-drop gold earrings ECU) for Dual-Stack 3D Cards!
      if (isDualStackBottom) {
        videoSegments.push({
          id: `rz-seg-p${passIdx + 1}-v2-lips`,
          materialId: vidIdB,
          sourceRange: {
            startUs: Math.round(8.16 * US_PER_SEC),
            durationUs: Math.round(0.84 * US_PER_SEC),
          },
          targetRange: {
            startUs: Math.round(startSec * US_PER_SEC),
            durationUs: durUs,
          },
          speed: 1,
          transitionIn: { kind: "none", durationUs: 0 },
          ...createDefaultSegmentFields(1),
          fitMode: "contain",
          crop: { top: 0.25, right: 0, bottom: 0.25, left: 0 },
          muted: true,
          scale: 1.0,
          xOffset: 0,
          yOffset: -0.25,
          keyframes: [],
          lutOverride: "rztrc-indigo",
          speedCurve: "slam-coast",
          animIn: "none",
          animInUs: 0,
          animOut: "none",
          animOutUs: 0,
        });
      }
    });
  };

  buildPass(0, 0);
  buildPass(1, 13.6);

  // 16. Editorial Outro Tail (27.20s -> 31.07s) matching exact audio tail
  const totalSec = Math.max(31.07, Math.min(31.2, audDurUs / US_PER_SEC));
  const totalUs = Math.round(totalSec * US_PER_SEC);
  const outroStartUs = Math.round(27.2 * US_PER_SEC);
  videoSegments.push({
    id: "rz-seg-outro",
    materialId: vidId,
    sourceRange: {
      startUs: Math.round(14.92 * US_PER_SEC),
      durationUs: Math.round(0.68 * US_PER_SEC),
    },
    targetRange: {
      startUs: outroStartUs,
      durationUs: Math.max(1_000_000, totalUs - outroStartUs),
    },
    speed: 0.25,
    transitionIn: { kind: "dip-black", durationUs: 240_000 },
    ...createDefaultSegmentFields(0),
    fitMode: "cover",
    muted: true,
    opacity: 0.08,
    lutOverride: "rztrc-emerald",
    speedCurve: "none",
    animIn: "none",
    animInUs: 200_000,
    animOut: "fade-out",
    animOutUs: 1_200_000,
  });

  // Main audio track ("PinkPantheress - Illegal")
  const mainAudioSeg = createDefaultAudioSegment("rz-aud-main", audId, totalUs, 0);
  mainAudioSeg.volume = 0.96;
  mainAudioSeg.fadeInUs = 80_000;
  mainAudioSeg.fadeOutUs = 850_000;
  mainAudioSeg.bassDb = 2.0;
  mainAudioSeg.trebleDb = 1.5;

  const mkCap = (
    id: string,
    startSec: number,
    endSec: number,
    words: string[],
    style: KineticCaptionClip["style"],
    xPercent: number,
    yPercent: number,
    align: "left" | "center" | "right",
    fontSizePx: number
  ): KineticCaptionClip => {
    const startUs = Math.round(startSec * US_PER_SEC);
    const durUs = Math.round((endSec - startSec) * US_PER_SEC);
    const step = Math.floor(durUs / Math.max(1, words.length));
    return {
      id,
      startUs,
      durationUs: durUs,
      style,
      xPercent,
      yPercent,
      align,
      fontSizePx,
      words: words.map((text, wi) => ({
        text,
        startUs: startUs + wi * Math.min(step, 150_000),
        endUs: startUs + (wi + 1) * step,
      })),
    };
  };

  // Frame-exact Pass 1 + Pass 2 Lyrics + Editorial Outro Plate (lowercase Inter Tight display + 5-frame stepped reveal)
  const captions: KineticCaptionClip[] = [
    // Pass 1 (0.00s -> 13.60s)
    mkCap("rz-p1-1", 0.78, 1.54, ["my name is", "pink"], "rztrc-pop", 74, 50, "center", 60),
    mkCap("rz-p1-2", 1.54, 2.02, ["and i'm", "really"], "rztrc-pop", 73, 50, "center", 58),
    mkCap("rz-p1-3", 2.02, 2.52, ["glad to", "meet"], "rztrc-pop", 73, 50, "center", 60),
    mkCap("rz-p1-4", 3.94, 4.43, ["you're"], "rztrc-pop", 50, 52, "center", 82),
    mkCap("rz-p1-5", 5.18, 6.02, ["by", "人々", "some"], "rztrc-box", 9, 48, "left", 66),
    mkCap("rz-p1-6", 6.03, 6.9, ["retro"], "rztrc-constellation", 50, 21, "center", 132),
    mkCap("rz-p1-7", 8.67, 9.33, ["is", "this", "illegal?"], "rztrc-arc", 28, 66, "center", 44),
    mkCap("rz-p1-8", 10.46, 10.97, ["hey!"], "rztrc-pop", 74, 50, "center", 86),

    // Pass 2 (13.60s -> 27.20s)
    mkCap("rz-p2-1", 14.38, 15.1, ["i've suffered", "quite"], "rztrc-pop", 74, 50, "center", 56),
    mkCap("rz-p2-2", 15.1, 15.64, ["a few", "times"], "rztrc-pop", 73, 50, "center", 58),
    mkCap("rz-p2-3", 15.64, 16.13, ["with", "paranoia"], "rztrc-pop", 73, 50, "center", 56),
    mkCap("rz-p2-4", 17.54, 18.03, ["oh", "what's"], "rztrc-pop", 50, 52, "center", 76),
    mkCap("rz-p2-5", 18.78, 19.62, ["i", "人々", "should"], "rztrc-box", 9, 48, "left", 66),
    mkCap("rz-p2-6", 19.63, 20.5, ["retro"], "rztrc-constellation", 50, 21, "center", 132),
    mkCap("rz-p2-7", 22.27, 22.93, ["here's", "twenty", "for", "ya"], "rztrc-arc", 28, 66, "center", 40),
    mkCap("rz-p2-8", 24.06, 24.57, ["hey!"], "rztrc-pop", 74, 50, "center", 86),

    // Outro Editorial Credit Card (27.20s -> 30.85s)
    mkCap("rz-outro-credit", 27.2, 30.85, ["edited", "by:", "meno", "cut", "·", "@rztrc", "style"], "rztrc-credit", 50, 48, "center", 38),
  ];

  // GPU Effects Stack: Balanced Bloom (zero skin blowout!) + Single-Card -> Dual-Clip 3D Starfield Cards
  const effects: EffectInstance[] = [
    {
      id: "rz-fx-halftone",
      kind: "halftone-glow",
      name: "Pop Halftone Glow",
      enabled: true,
      intensity: 0.17,
      speed: 1,
      beatReactive: true,
      zOrder: 0,
      startUs: 0,
      durationUs: outroStartUs,
    },
    {
      id: "rz-fx-deepglow",
      kind: "deep-glow",
      name: "Deep Glow + Ink Sharpen",
      enabled: true,
      intensity: 0.21,
      speed: 1,
      beatReactive: true,
      zOrder: 1,
      startUs: 0,
      durationUs: outroStartUs,
    },
    {
      id: "rz-fx-circshake",
      kind: "circular-shake",
      name: "Circular X/Y + Swing (2D)",
      enabled: true,
      intensity: 0.08,
      speed: 0.55,
      beatReactive: false,
      zOrder: 9,
      startUs: 0,
      durationUs: outroStartUs,
    },
    {
      id: "rz-fx-puddle-p1",
      kind: "warp-puddle",
      name: "S_WarpPuddle Starry (P1)",
      enabled: true,
      intensity: 0.14,
      speed: 0.72,
      beatReactive: true,
      zOrder: 7,
      startUs: Math.round(7.53 * US_PER_SEC),
      durationUs: Math.round(4.1 * US_PER_SEC),
    },
    {
      id: "rz-fx-puddle-p2",
      kind: "warp-puddle",
      name: "S_WarpPuddle Starry (P2)",
      enabled: true,
      intensity: 0.16,
      speed: 0.78,
      beatReactive: true,
      zOrder: 8,
      startUs: Math.round(21.13 * US_PER_SEC),
      durationUs: Math.round(4.1 * US_PER_SEC),
    },
    // Pass 1: 1 crisp panoramic card under giant "Retro" (6.03-6.90s), then Dual-Clip stacked cards (6.90-7.53s)
    {
      id: "rz-fx-cards-p1-single",
      kind: "rztrc-cards",
      name: "3D Starfield Card (P1 Retro)",
      enabled: true,
      intensity: 0.62,
      speed: 0.9,
      beatReactive: false,
      zOrder: 3,
      startUs: Math.round(6.03 * US_PER_SEC),
      durationUs: Math.round(0.87 * US_PER_SEC),
    },
    {
      id: "rz-fx-cards-p1-dual",
      kind: "rztrc-cards",
      name: "3D Stacked Dual Cards (P1)",
      enabled: true,
      intensity: 0.95,
      speed: 1.0,
      beatReactive: true,
      zOrder: 4,
      startUs: Math.round(6.9 * US_PER_SEC),
      durationUs: Math.round(0.63 * US_PER_SEC),
    },
    // Pass 2: 1 crisp panoramic card under giant "Retro" (19.63-20.50s), then Dual-Clip stacked cards (20.50-21.13s)
    {
      id: "rz-fx-cards-p2-single",
      kind: "rztrc-cards",
      name: "3D Starfield Card (P2 Retro)",
      enabled: true,
      intensity: 0.62,
      speed: 0.95,
      beatReactive: false,
      zOrder: 5,
      startUs: Math.round(19.63 * US_PER_SEC),
      durationUs: Math.round(0.87 * US_PER_SEC),
    },
    {
      id: "rz-fx-cards-p2-dual",
      kind: "rztrc-cards",
      name: "3D Stacked Dual Cards (P2)",
      enabled: true,
      intensity: 0.96,
      speed: 1.1,
      beatReactive: true,
      zOrder: 6,
      startUs: Math.round(20.5 * US_PER_SEC),
      durationUs: Math.round(0.63 * US_PER_SEC),
    },
  ];

  // Motion Overlays: Subtle Bokeh Orbs + Trim-Path Gesture Arcs + Large Hero Cursor Thumbs-Up + Razor Cyan Eye Beam
  const stickers = [
    {
      id: "rz-st-bokeh-1",
      kind: "bokeh-orbs" as const,
      name: "Mint Bokeh Orbs (P1A)",
      startUs: 0,
      durationUs: Math.round(6.03 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.86,
      opacity: 0.28,
      labelText: "BOKEH",
    },
    {
      id: "rz-st-bokeh-2",
      kind: "bokeh-orbs" as const,
      name: "Mint Bokeh Orbs (P1B)",
      startUs: Math.round(7.53 * US_PER_SEC),
      durationUs: Math.round(6.07 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.88,
      opacity: 0.3,
      labelText: "BOKEH",
    },
    {
      id: "rz-st-bokeh-3",
      kind: "bokeh-orbs" as const,
      name: "Mint Bokeh Orbs (P2A)",
      startUs: Math.round(13.6 * US_PER_SEC),
      durationUs: Math.round(6.03 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.88,
      opacity: 0.28,
      labelText: "BOKEH",
    },
    {
      id: "rz-st-bokeh-4",
      kind: "bokeh-orbs" as const,
      name: "Mint Bokeh Orbs (P2B)",
      startUs: Math.round(21.13 * US_PER_SEC),
      durationUs: Math.round(6.07 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.9,
      opacity: 0.3,
      labelText: "BOKEH",
    },
    // Trim-path gesture arcs orbiting opening hands & starry arm raise
    {
      id: "rz-st-arcs-p1a",
      kind: "gesture-arcs" as const,
      name: "Hand Flourish Arcs (P1)",
      startUs: 0,
      durationUs: Math.round(0.82 * US_PER_SEC),
      xPercent: 50,
      yPercent: 54,
      scale: 0.95,
      opacity: 0.9,
      labelText: "ARCS",
    },
    {
      id: "rz-st-arcs-p1b",
      kind: "gesture-arcs" as const,
      name: "Dance Gesture Arcs (P1)",
      startUs: Math.round(9.97 * US_PER_SEC),
      durationUs: Math.round(1.0 * US_PER_SEC),
      xPercent: 46,
      yPercent: 46,
      scale: 1.08,
      opacity: 0.92,
      labelText: "ARCS",
    },
    {
      id: "rz-st-arcs-p2a",
      kind: "gesture-arcs" as const,
      name: "Hand Flourish Arcs (P2)",
      startUs: Math.round(13.6 * US_PER_SEC),
      durationUs: Math.round(0.82 * US_PER_SEC),
      xPercent: 50,
      yPercent: 54,
      scale: 0.98,
      opacity: 0.9,
      labelText: "ARCS",
    },
    {
      id: "rz-st-arcs-p2b",
      kind: "gesture-arcs" as const,
      name: "Dance Gesture Arcs (P2)",
      startUs: Math.round(23.57 * US_PER_SEC),
      durationUs: Math.round(1.0 * US_PER_SEC),
      xPercent: 46,
      yPercent: 46,
      scale: 1.1,
      opacity: 0.94,
      labelText: "ARCS",
    },
    // Large hero glowing white thumbs-up badge (~22% frame height) + sweeping mouse cursor tap
    {
      id: "rz-st-cursor-p1",
      kind: "cursor-like" as const,
      name: "Cursor Thumbs-Up (P1)",
      startUs: Math.round(4.43 * US_PER_SEC),
      durationUs: Math.round(0.57 * US_PER_SEC),
      xPercent: 72,
      yPercent: 50,
      scale: 2.2,
      opacity: 1,
      labelText: "LIKE",
    },
    {
      id: "rz-st-cursor-p2",
      kind: "cursor-like" as const,
      name: "Cursor Thumbs-Up (P2)",
      startUs: Math.round(18.03 * US_PER_SEC),
      durationUs: Math.round(0.57 * US_PER_SEC),
      xPercent: 72,
      yPercent: 50,
      scale: 2.25,
      opacity: 1,
      labelText: "LIKE",
    },
    // Earring sparkle inside top 3D card + razor-thin full-width cyan eye flare across Maomao's EYES (y=26%)!
    {
      id: "rz-st-flare-ear-p1",
      kind: "optical-flare" as const,
      name: "Earring Glint (P1)",
      startUs: Math.round(6.96 * US_PER_SEC),
      durationUs: Math.round(0.52 * US_PER_SEC),
      xPercent: 39,
      yPercent: 31,
      scale: 0.72,
      opacity: 0.84,
      labelText: "GLINT",
    },
    {
      id: "rz-st-flare-eye-p1",
      kind: "optical-flare" as const,
      name: "Cyan Eye Flare (P1)",
      startUs: Math.round(12.74 * US_PER_SEC),
      durationUs: Math.round(0.84 * US_PER_SEC),
      xPercent: 49,
      yPercent: 26,
      scale: 1.18,
      opacity: 0.96,
      labelText: "EYE",
    },
    {
      id: "rz-st-flare-ear-p2",
      kind: "optical-flare" as const,
      name: "Earring Glint (P2)",
      startUs: Math.round(20.56 * US_PER_SEC),
      durationUs: Math.round(0.52 * US_PER_SEC),
      xPercent: 39,
      yPercent: 31,
      scale: 0.74,
      opacity: 0.86,
      labelText: "GLINT",
    },
    {
      id: "rz-st-flare-eye-p2",
      kind: "optical-flare" as const,
      name: "Cyan Eye Flare (P2)",
      startUs: Math.round(26.34 * US_PER_SEC),
      durationUs: Math.round(0.84 * US_PER_SEC),
      xPercent: 49,
      yPercent: 26,
      scale: 1.22,
      opacity: 0.98,
      labelText: "EYE",
    },
  ];

  const draft: DraftDocument = {
    id: "apothecary-diaries-rztrc-remake",
    name: "Apothecary Diaries rztrc Remake",
    revision: 1,
    fps: 30,
    aspectRatio: "16:9",
    durationUs: totalUs,
    materials: { videos: [videoMat, videoMatB, matteMat], audios: [audioMat] },
    videoSegments,
    audioSegments: [mainAudioSeg],
    activeAudioId: audId,
    audioSettings: createDefaultAudioSettings(),
    colorGrade: {
      ...createDefaultColorGrade(),
      contrast: 0.08,
      saturation: 0.14,
      highlights: -0.08,
      shadows: -0.02,
      vignette: 0.16,
      lutId: "rztrc-emerald",
      lutIntensity: 0.88,
    },
    colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(),
    effects,
    stickers,
    captions,
    markers: [
      { id: "mk-rz-1", timeUs: Math.round(0.8 * US_PER_SEC), label: "Pink", color: "#ff63c3" },
      { id: "mk-rz-2", timeUs: Math.round(4.43 * US_PER_SEC), label: "Cursor Click", color: "#32ff9a" },
      { id: "mk-rz-3", timeUs: Math.round(6.03 * US_PER_SEC), label: "Retro 3D", color: "#62fce3" },
      { id: "mk-rz-4", timeUs: Math.round(11.63 * US_PER_SEC), label: "Starburst", color: "#35dcff" },
      { id: "mk-rz-5", timeUs: Math.round(13.6 * US_PER_SEC), label: "Pass 2", color: "#ff63c3" },
      { id: "mk-rz-6", timeUs: outroStartUs, label: "Outro", color: "#32ff9a" },
    ],
    trackControls: createDefaultTrackControls(),
  };

  store.loadCustomDraft(
    draft,
    `Loaded Apothecary Diaries rztrc Remake (${videoSegments.length} cuts, Dual Emerald/Indigo LUTs, 3D Starfield Cards, Cursor Click, Starburst Tunnel).`
  );
}

/**
 * Isolated V2 1:1 Frame-Matched Remake (`?amv=rztrc-v2`):
 * Duplicates the rztrc project without touching V1 (`?amv=rztrc`), incorporating every
 * forensic frame-by-frame fix from the 40-frame ORIG vs BASE audit:
 * - Exact raw source timestamps (clean face on Shot 2, open singing lips on Shot 9, reaching hand + orb on Shot 12)
 * - Smooth keyframed AE camera moves (Shot 2 1.14x -> 1.74x pan-left, Shot 11 1.62x upper-right, Shot 13 1.38x push-in, Shot 15 -6.5 deg CCW tilt)
 * - Dedicated V2 shaders: -10.5 deg (\) Plasma Whip (3.56s/17.16s), Horizontal Laser Whip (5.00s/18.60s), Cobalt Dark Bokeh Dip (5.98s),
 *   3D Trapezoid & Zooming Hinged Dual Cards (6.03-7.62s), Organic 3D Starburst Particle Rays + Emerald God-Ray Emergence (11.63s/25.23s)
 * - Optical Feet Stage Relighting, Hollow Outlined Drifting Thumbs-Up, Iridescent Pastel Orb + Orb-Hugging Arc Text, and zero-flash-box V2 Typography
 */
export async function triggerLoadRztrcV2Project(): Promise<void> {
  const store = useEditorStore.getState();
  store.setStatusNotice("Loading Apothecary Diaries rztrc Remake V2 (1:1 Frame-Matched)...");

  if (typeof document !== "undefined" && "fonts" in document) {
    const disp = getDisplayFontFamily().split(",")[0].trim();
    await Promise.all([
      document.fonts.load(`500 64px ${disp}`),
      document.fonts.load(`700 64px ${disp}`),
      document.fonts.load(`800 64px ${disp}`),
      document.fonts.ready,
    ]).catch(() => {});
  }

  const vidId = "rztrc-v2-apothecary-raw";
  const vidIdB = "rztrc-v2-apothecary-raw-b";
  const matteId = "rztrc-v2-apothecary-matte";
  const vidUrl = "/rztrc-assets/apothecary_raw.mp4";
  const matteUrl = "/rztrc-assets/apothecary_matte.mp4";
  const [vidMeta, vidMetaB, matteMeta] = await Promise.all([
    mediaRuntime.registerVideoElement(vidId, vidUrl),
    mediaRuntime.registerVideoElement(vidIdB, vidUrl),
    mediaRuntime.registerVideoElement(matteId, matteUrl),
  ]);

  const videoMat: VideoMaterial = {
    id: vidId,
    name: "Apothecary Diaries (Raw Main V2)",
    kind: "video",
    objectUrl: vidUrl,
    thumbnailUrl: vidMeta.thumbnailUrl,
    durationUs: vidMeta.durationUs,
    width: vidMeta.width,
    height: vidMeta.height,
    accentHex: "#32ff9a",
  };

  const videoMatB: VideoMaterial = {
    id: vidIdB,
    name: "Apothecary Diaries (Dual-Card Singing Lips V2)",
    kind: "video",
    objectUrl: vidUrl,
    thumbnailUrl: vidMetaB.thumbnailUrl,
    durationUs: vidMetaB.durationUs,
    width: vidMetaB.width,
    height: vidMetaB.height,
    accentHex: "#62fce3",
  };

  const matteMat: VideoMaterial = {
    id: matteId,
    name: "Apothecary Diaries (AI Alpha Matte V2)",
    kind: "video",
    objectUrl: matteUrl,
    thumbnailUrl: matteMeta.thumbnailUrl,
    durationUs: matteMeta.durationUs,
    width: matteMeta.width,
    height: matteMeta.height,
    accentHex: "#50fce2",
  };

  const audId = "audio-rztrc-v2-illegal";
  const audRes = await fetch("/rztrc-assets/rztrc_audio.mp3");
  if (!audRes.ok) throw new Error("Missing rztrc audio track (/rztrc-assets/rztrc_audio.mp3).");
  const audBlob = await audRes.blob();
  const audFile = new File([audBlob], "PinkPantheress - Illegal (rztrc V2).mp3", {
    type: "audio/mpeg",
  });
  const { durationUs: audDurUs, beatMap } = await mediaRuntime.loadUploadedAudio(audId, audFile);

  const audioMat: AudioMaterial = {
    id: audId,
    name: "PinkPantheress - Illegal (rztrc V2)",
    kind: "uploaded",
    durationUs: audDurUs,
    beatMap: { ...beatMap, gear: 1 },
  };

  type KfPoint = {
    atFrac: number;
    scale: number;
    xOffset?: number;
    yOffset?: number;
    rotationDeg?: number;
  };

  type RztrcV2Shot = {
    startSec: number;
    endSec: number;
    srcStartSec: number;
    srcDurSec: number;
    lut: "rztrc-emerald" | "rztrc-indigo";
    trans: TransitionKind;
    transMs: number;
    curve: VideoSegment["speedCurve"];
    animIn: VideoSegment["animIn"];
    scale?: number;
    xOffset?: number;
    yOffset?: number;
    kfs?: KfPoint[];
    mask?: VideoSegment["mask"];
    motionRig?: VideoSegment["motionRig"];
  };

  const passRecipe: RztrcV2Shot[] = [
    // 1. Crossed hands opening on luminous emerald studio + crisp cyan wrist glow arc
    {
      startSec: 0.0,
      endSec: 0.77,
      srcStartSec: 0.0,
      srcDurSec: 0.56,
      lut: "rztrc-emerald",
      trans: "none",
      transMs: 0,
      curve: "hero",
      animIn: "none",
      scale: 1.08,
      kfs: [
        { atFrac: 0, scale: 1.08, yOffset: 0.01 },
        { atFrac: 1, scale: 1.15, yOffset: 0.0 },
      ],
      mask: { kind: "dark-void-key", bgMode: "emerald-studio", rimGlow: 0.52, rimColor: "#50fce2", feather: 0.3 },
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.03, swingDeg: 0.9, velocityBlur: 0.75 },
    },
    // 2. Smiling Maomao bust: clean raw 0.90..2.44s (no ribbon blur at 1.15s/14.70s!) + smooth 1.14x -> 2.04x push-in & pan-left!
    {
      startSec: 0.77,
      endSec: 2.53,
      srcStartSec: 0.90,
      srcDurSec: 1.54,
      lut: "rztrc-emerald",
      trans: "bloom-whip",
      transMs: 260,
      curve: "none",
      animIn: "none",
      scale: 1.14,
      kfs: [
        { atFrac: 0.0, scale: 1.14, xOffset: -0.01, yOffset: 0.0 },
        { atFrac: 0.52, scale: 1.44, xOffset: -0.16, yOffset: 0.04 },
        { atFrac: 1.0, scale: 2.04, xOffset: -0.34, yOffset: 0.10 },
      ],
      mask: { kind: "dark-void-key", bgMode: "emerald-studio", rimGlow: 0.24, rimColor: "#54fce2", feather: 0.28 },
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.38, anchorY: 0.44, flowDir: 1, secondaryScale: 0.02, circularShake: 0.1, swingDeg: 0.9, swingFreqHz: 0.9, velocityBlur: 0.75 },
    },
    // 3. Jinshi CU
    {
      startSec: 2.53,
      endSec: 3.07,
      srcStartSec: 2.53,
      srcDurSec: 0.82,
      lut: "rztrc-emerald",
      trans: "bloom-whip",
      transMs: 260,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.08,
      kfs: [
        { atFrac: 0, scale: 1.08 },
        { atFrac: 1, scale: 1.14 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.52, anchorY: 0.44, flowDir: -1, secondaryScale: 0.03, circularShake: 0.11, swingDeg: 1.0, swingFreqHz: 1.05, velocityBlur: 0.75 },
    },
    // 4. Maomao freckles CU (entered via clean soft double-ghost hair sweep — zero green horizontal stripes at 3.08s!)
    {
      startSec: 3.07,
      endSec: 3.56,
      srcStartSec: 3.40,
      srcDurSec: 0.48,
      lut: "rztrc-emerald",
      trans: "double-ghost",
      transMs: 240,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.06,
      kfs: [
        { atFrac: 0, scale: 1.06 },
        { atFrac: 1, scale: 1.12 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.5, anchorY: 0.42, flowDir: 1, secondaryScale: 0.03, circularShake: 0.1, swingDeg: 0.9, swingFreqHz: 1.05, velocityBlur: 0.75 },
    },
    // 5. Walking courtyard feet ("you're"): entered via 420ms -10.5 deg (\) Plasma Whip + optical feet-lighting stage!
    {
      startSec: 3.56,
      endSec: 4.43,
      srcStartSec: 3.97,
      srcDurSec: 0.72,
      lut: "rztrc-emerald",
      trans: "plasma-whip-v2",
      transMs: 420,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.08,
      kfs: [
        { atFrac: 0, scale: 1.08 },
        { atFrac: 1, scale: 1.14 },
      ],
      mask: { kind: "feet-lighting", bgMode: "original", rimGlow: 0, rimColor: "#54fce2", feather: 0.3 },
      motionRig: { inPreset: "none", outPreset: "none", flowDir: -1, secondaryScale: 0.03, circularShake: 0.09, swingDeg: 0.8, swingFreqHz: 1.0, velocityBlur: 0.75 },
    },
    // 6. Jinshi courtyard + drifting hollow outlined Thumbs-Up click (srcStartSec 4.76 ensures 100% Jinshi at 4.43s/4.45s!)
    {
      startSec: 4.43,
      endSec: 5.0,
      srcStartSec: 4.76,
      srcDurSec: 0.50,
      lut: "rztrc-emerald",
      trans: "bloom-whip",
      transMs: 140,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.18,
      xOffset: -0.05,
      kfs: [
        { atFrac: 0, scale: 1.18, xOffset: -0.05 },
        { atFrac: 1, scale: 1.24, xOffset: -0.05 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.03, circularShake: 0.1, swingDeg: 0.9, swingFreqHz: 1.1, velocityBlur: 0.75 },
    },
    // 7. Maomao green robe: entered via 360ms Horizontal White/Peach/Mint Laser Whip (4.82-5.18s) + dark cursor pill
    {
      startSec: 5.0,
      endSec: 6.03,
      srcStartSec: 5.30,
      srcDurSec: 1.02,
      lut: "rztrc-emerald",
      trans: "laser-whip-v2",
      transMs: 360,
      curve: "hero",
      animIn: "none",
      scale: 1.22,
      xOffset: 0.08,
      kfs: [
        { atFrac: 0, scale: 1.22, xOffset: 0.08 },
        { atFrac: 1, scale: 1.28, xOffset: 0.08 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.58, anchorY: 0.44, flowDir: -1, secondaryScale: 0.03, circularShake: 0.09, swingDeg: 0.8, swingFreqHz: 1.0, velocityBlur: 0.7 },
    },
    // 8. Single 3D Trapezoid Starfield Card + wide hollow neon "Retro" (entered via 420ms pitch-dark cobalt bokeh dip at 5.98s)
    {
      startSec: 6.03,
      endSec: 6.9,
      srcStartSec: 6.40,
      srcDurSec: 1.45,
      lut: "rztrc-indigo",
      trans: "indigo-defocus-v2",
      transMs: 420,
      curve: "hero",
      animIn: "none",
      scale: 1.02,
      kfs: [
        { atFrac: 0, scale: 1.02 },
        { atFrac: 1, scale: 1.05 },
      ],
    },
    // 9. Dual Hinged 3D Cards held through 7.62s (with open singing lips on V2 top track!)
    {
      startSec: 6.9,
      endSec: 7.62,
      srcStartSec: 6.95,
      srcDurSec: 0.90,
      lut: "rztrc-indigo",
      trans: "none",
      transMs: 0,
      curve: "hero",
      animIn: "none",
      scale: 1.0,
      yOffset: 0.25,
    },
    // 10. Starry midnight-blue dress, clasped hands
    {
      startSec: 7.62,
      endSec: 8.67,
      srcStartSec: 9.06,
      srcDurSec: 0.86,
      lut: "rztrc-indigo",
      trans: "indigo-defocus-v2",
      transMs: 220,
      curve: "hero",
      animIn: "none",
      scale: 1.18,
      kfs: [
        { atFrac: 0, scale: 1.18, yOffset: 0.02 },
        { atFrac: 1, scale: 1.25, yOffset: 0.02 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.03, circularShake: 0.1, swingDeg: 0.9, swingFreqHz: 0.9, velocityBlur: 0.7 },
    },
    // 11. Starry dress zoomed 1.88x into hands/sleeve on right (yOffset -0.08 crops head above top!) + large pastel orb + curved text!
    {
      startSec: 8.67,
      endSec: 9.33,
      srcStartSec: 9.96,
      srcDurSec: 0.58,
      lut: "rztrc-indigo",
      trans: "double-ghost",
      transMs: 220,
      curve: "hero",
      animIn: "none",
      scale: 1.86,
      xOffset: 0.24,
      yOffset: -0.08,
      kfs: [
        { atFrac: 0, scale: 1.84, xOffset: 0.23, yOffset: -0.08 },
        { atFrac: 1, scale: 1.94, xOffset: 0.25, yOffset: -0.09 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", flowDir: -1, secondaryScale: 0.02, circularShake: 0.09, swingDeg: 0.8, swingFreqHz: 0.95, velocityBlur: 0.7 },
    },
    // 12. Silhouetted left hand reaching right up beside floating blurry iridescent holographic orb (exact raw 10.74..11.04s!)
    {
      startSec: 9.33,
      endSec: 9.97,
      srcStartSec: 10.74,
      srcDurSec: 0.30,
      lut: "rztrc-indigo",
      trans: "double-ghost",
      transMs: 200,
      curve: "hero",
      animIn: "none",
      scale: 1.12,
      kfs: [
        { atFrac: 0, scale: 1.10, xOffset: 0.02, yOffset: -0.02 },
        { atFrac: 1, scale: 1.16, xOffset: 0.02, yOffset: -0.02 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.03, circularShake: 0.1, swingDeg: 0.9, swingFreqHz: 1.0, velocityBlur: 0.75 },
    },
    // 13. Red/pink dance outfit under starry sky + smooth push-in to 1.52x + white circular C-arc + "Hey!" / "Hey"
    {
      startSec: 9.97,
      endSec: 10.97,
      srcStartSec: 11.24,
      srcDurSec: 1.04,
      lut: "rztrc-indigo",
      trans: "double-ghost",
      transMs: 220,
      curve: "hero",
      animIn: "none",
      scale: 1.08,
      kfs: [
        { atFrac: 0.0, scale: 1.08, xOffset: -0.02, yOffset: 0.0 },
        { atFrac: 0.42, scale: 1.16, xOffset: -0.04, yOffset: 0.04 },
        { atFrac: 1.0, scale: 1.54, xOffset: -0.08, yOffset: 0.15 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.46, anchorY: 0.42, flowDir: -1, secondaryScale: 0.03, circularShake: 0.11, swingDeg: 1.0, swingFreqHz: 1.0, velocityBlur: 0.75 },
    },
    // 14. Wide palace wall under blue firefly dome (holds until 11.88s so 11.65s shows blue dome + 3D cyan particle streaks!)
    {
      startSec: 10.97,
      endSec: 11.88,
      srcStartSec: 12.40,
      srcDurSec: 0.58,
      lut: "rztrc-indigo",
      trans: "bokeh-wipe",
      transMs: 260,
      curve: "slam-coast",
      animIn: "none",
      scale: 1.05,
      kfs: [
        { atFrac: 0, scale: 1.05 },
        { atFrac: 1, scale: 1.12 },
      ],
      motionRig: { inPreset: "none", outPreset: "none", flowDir: 1, secondaryScale: 0.03, swingDeg: 0.8, velocityBlur: 0.75 },
    },
    // 15. 760ms Organic 3D Starburst Particle Streaks (11.50-12.26s) -> Volumetric Emerald God-Ray Face Emergence + -6.5 deg CCW tilt!
    {
      startSec: 11.88,
      endSec: 13.6,
      srcStartSec: 13.14,
      srcDurSec: 1.66,
      lut: "rztrc-emerald",
      trans: "starburst-v2",
      transMs: 760,
      curve: "hero",
      animIn: "none",
      scale: 1.06,
      kfs: [
        { atFrac: 0.0, scale: 1.06, xOffset: 0.0, yOffset: 0.0, rotationDeg: 0.0 },
        { atFrac: 0.36, scale: 1.10, xOffset: 0.0, yOffset: 0.01, rotationDeg: -1.5 },
        { atFrac: 1.0, scale: 1.18, xOffset: 0.01, yOffset: 0.02, rotationDeg: -6.5 },
      ],
      mask: { kind: "feet-lighting", bgMode: "emerald-studio", rimGlow: 0.18, rimColor: "#48f5d8", feather: 0.35 },
      motionRig: { inPreset: "none", outPreset: "none", anchorX: 0.5, anchorY: 0.34, flowDir: 1, secondaryScale: 0.02, circularShake: 0.09, swingDeg: 0.7, swingFreqHz: 0.85, velocityBlur: 0.7 },
    },
  ];

  const videoSegments: VideoSegment[] = [];
  const buildPass = (passIdx: number, offsetSec: number) => {
    passRecipe.forEach((c, idx) => {
      const startSec = offsetSec + c.startSec;
      const endSec = offsetSec + c.endSec;
      const durUs = Math.round((endSec - startSec) * US_PER_SEC);
      const transKind: TransitionKind =
        passIdx === 1 && idx === 0 ? "bloom-whip" : c.trans;
      const transMs = passIdx === 1 && idx === 0 ? 260 : c.transMs;
      const baseScale = c.scale ?? 1;
      const baseX = c.xOffset ?? 0;
      const baseY = c.yOffset ?? 0;

      const keyframes = (c.kfs ?? []).map((kp, ki) => ({
        id: `rz2-kf-${passIdx}-${idx}-${ki}`,
        offsetUs: Math.round(kp.atFrac * durUs),
        scale: kp.scale,
        xOffset: kp.xOffset ?? baseX,
        yOffset: kp.yOffset ?? baseY,
        rotationDeg: kp.rotationDeg ?? 0,
        opacity: 1,
      }));

      const isDualStackBottom = idx === 8;
      videoSegments.push({
        id: `rz2-seg-p${passIdx + 1}-${idx + 1}`,
        materialId: vidId,
        sourceRange: {
          startUs: Math.round(c.srcStartSec * US_PER_SEC),
          durationUs: Math.round(c.srcDurSec * US_PER_SEC),
        },
        targetRange: {
          startUs: Math.round(startSec * US_PER_SEC),
          durationUs: durUs,
        },
        speed: 1,
        transitionIn: { kind: transKind, durationUs: transMs * 1000 },
        ...createDefaultSegmentFields(0),
        fitMode: isDualStackBottom ? "contain" : "cover",
        crop: isDualStackBottom
          ? { top: 0.25, right: 0, bottom: 0.25, left: 0 }
          : { top: 0, right: 0, bottom: 0, left: 0 },
        muted: true,
        scale: baseScale,
        xOffset: baseX,
        yOffset: baseY,
        keyframes,
        lutOverride: c.lut,
        mask: c.mask ? { ...c.mask } : undefined,
        motionRig: c.motionRig ? { ...c.motionRig } : undefined,
        speedCurve: c.curve,
        animIn: passIdx === 0 && idx === 0 ? "fade-in" : c.animIn,
        animInUs: passIdx === 0 && idx === 0 ? 280_000 : 220_000,
        animOut: "none",
        animOutUs: 220_000,
      });

      // V2 Top-Half independent source clip: open singing lips & white-drop gold earring ECU (RAW 8.58..9.00s!)
      if (isDualStackBottom) {
        videoSegments.push({
          id: `rz2-seg-p${passIdx + 1}-v2-lips`,
          materialId: vidIdB,
          sourceRange: {
            startUs: Math.round(8.58 * US_PER_SEC),
            durationUs: Math.round(0.42 * US_PER_SEC),
          },
          targetRange: {
            startUs: Math.round(startSec * US_PER_SEC),
            durationUs: durUs,
          },
          speed: 1,
          transitionIn: { kind: "none", durationUs: 0 },
          ...createDefaultSegmentFields(1),
          fitMode: "contain",
          crop: { top: 0.25, right: 0, bottom: 0.25, left: 0 },
          muted: true,
          scale: 1.0,
          xOffset: 0,
          yOffset: -0.25,
          keyframes: [],
          lutOverride: "rztrc-indigo",
          speedCurve: "hero",
          animIn: "none",
          animInUs: 0,
          animOut: "none",
          animOutUs: 0,
        });
      }
    });
  };

  buildPass(0, 0);
  buildPass(1, 13.6);

  // 16. Pure Black Outro Tail (27.20s -> 31.07s)
  const totalSec = Math.max(31.07, Math.min(31.2, audDurUs / US_PER_SEC));
  const totalUs = Math.round(totalSec * US_PER_SEC);
  const outroStartUs = Math.round(27.2 * US_PER_SEC);
  videoSegments.push({
    id: "rz2-seg-outro",
    materialId: vidId,
    sourceRange: {
      startUs: Math.round(14.92 * US_PER_SEC),
      durationUs: Math.round(0.68 * US_PER_SEC),
    },
    targetRange: {
      startUs: outroStartUs,
      durationUs: Math.max(1_000_000, totalUs - outroStartUs),
    },
    speed: 0.25,
    transitionIn: { kind: "dip-black", durationUs: 260_000 },
    ...createDefaultSegmentFields(0),
    fitMode: "cover",
    muted: true,
    opacity: 0.0,
    lutOverride: "rztrc-emerald",
    speedCurve: "none",
    animIn: "none",
    animInUs: 200_000,
    animOut: "fade-out",
    animOutUs: 1_000_000,
  });

  const mainAudioSeg = createDefaultAudioSegment("rz2-aud-main", audId, totalUs, 0);
  mainAudioSeg.volume = 0.96;
  mainAudioSeg.fadeInUs = 80_000;
  mainAudioSeg.fadeOutUs = 850_000;
  mainAudioSeg.bassDb = 2.0;
  mainAudioSeg.trebleDb = 1.5;

  const mkCapStaggered = (
    id: string,
    startSec: number,
    endSec: number,
    wordsWithOffsets: Array<[string, number]>,
    style: KineticCaptionClip["style"],
    xPercent: number,
    yPercent: number,
    align: "left" | "center" | "right",
    fontSizePx: number
  ): KineticCaptionClip => {
    const startUs = Math.round(startSec * US_PER_SEC);
    const endUs = Math.round(endSec * US_PER_SEC);
    return {
      id,
      startUs,
      durationUs: endUs - startUs,
      style,
      xPercent,
      yPercent,
      align,
      fontSizePx,
      words: wordsWithOffsets.map(([text, relSec]) => ({
        text,
        startUs: startUs + Math.round(relSec * US_PER_SEC),
        endUs,
      })),
    };
  };

  const captions: KineticCaptionClip[] = [
    // Pass 1 (0.00s -> 13.60s)
    mkCapStaggered(
      "rz2-p1-1",
      0.86,
      1.92,
      [
        ["My name is", 0.0],
        ["PINK", 0.18],
        ["and I'm", 0.68],
      ],
      "rztrc-v2-hero",
      73,
      49,
      "center",
      90
    ),
    mkCapStaggered(
      "rz2-p1-2",
      1.92,
      2.51,
      [
        ["really", 0.0],
        ["glad", 0.08],
        ["to", 0.16],
      ],
      "rztrc-v2-hero",
      71,
      46,
      "center",
      116
    ),
    mkCapStaggered("rz2-p1-3", 3.92, 4.42, [["you're", 0.0]], "rztrc-v2-hero", 55, 65, "center", 118),
    mkCapStaggered(
      "rz2-p1-4",
      5.40,
      5.88,
      [
        ["by", 0.0],
        ["some", 0.22],
      ],
      "rztrc-v2-pill",
      16,
      36,
      "center",
      50
    ),
    mkCapStaggered("rz2-p1-5", 6.03, 6.9, [["Retro", 0.0]], "rztrc-v2-retro", 50, 25, "center", 164),
    mkCapStaggered(
      "rz2-p1-6",
      8.67,
      9.33,
      [
        ["is", 0.0],
        ["this", 0.05],
        ["illegal?", 0.1],
      ],
      "rztrc-v2-orb-arc",
      41,
      88,
      "center",
      50
    ),
    mkCapStaggered("rz2-p1-7", 10.48, 10.97, [["Hey!", 0.0]], "rztrc-v2-hey", 74, 41, "center", 162),

    // Pass 2 (13.60s -> 27.20s)
    mkCapStaggered(
      "rz2-p2-1",
      14.42,
      15.12,
      [
        ["I've suffered", 0.0],
        ["quite", 0.16],
      ],
      "rztrc-v2-hero",
      75,
      53,
      "center",
      78
    ),
    mkCapStaggered(
      "rz2-p2-2",
      15.12,
      15.64,
      [
        ["a few", 0.0],
        ["times", 0.12],
      ],
      "rztrc-v2-hero",
      73,
      50,
      "center",
      90
    ),
    mkCapStaggered(
      "rz2-p2-3",
      15.64,
      16.12,
      [
        ["with", 0.0],
        ["PARANOIA", 0.1],
      ],
      "rztrc-v2-hero",
      72,
      50,
      "center",
      84
    ),
    mkCapStaggered("rz2-p2-4", 17.52, 18.02, [["oh what's", 0.0]], "rztrc-v2-hero", 54, 65, "center", 104),
    mkCapStaggered(
      "rz2-p2-5",
      19.00,
      19.48,
      [
        ["I", 0.0],
        ["should", 0.22],
      ],
      "rztrc-v2-pill",
      18,
      36,
      "center",
      50
    ),
    mkCapStaggered("rz2-p2-6", 19.63, 20.5, [["Retro", 0.0]], "rztrc-v2-retro", 50, 25, "center", 164),
    mkCapStaggered(
      "rz2-p2-7",
      22.27,
      22.93,
      [
        ["here's", 0.0],
        ["twenty", 0.04],
        ["for", 0.08],
        ["ya", 0.12],
      ],
      "rztrc-v2-orb-arc",
      41,
      88,
      "center",
      48
    ),
    mkCapStaggered("rz2-p2-8", 24.08, 24.57, [["Hey", 0.0]], "rztrc-v2-hey", 71, 41, "center", 168),

    // Pure Black + Mint-Bloom Two-Line Outro ("Edited by:" + underline + "@rztrc")
    mkCapStaggered(
      "rz2-outro",
      27.22,
      30.9,
      [
        ["Edited by:", 0.0],
        ["@rztrc", 0.12],
      ],
      "rztrc-v2-outro",
      50,
      50,
      "center",
      56
    ),
  ];

  const effects: EffectInstance[] = [
    {
      id: "rz2-fx-halftone",
      kind: "halftone-glow",
      name: "Pop Halftone Glow",
      enabled: true,
      intensity: 0.16,
      speed: 1,
      beatReactive: true,
      zOrder: 0,
      startUs: 0,
      durationUs: outroStartUs,
    },
    {
      id: "rz2-fx-deepglow",
      kind: "deep-glow",
      name: "Deep Glow + Ink Sharpen",
      enabled: true,
      intensity: 0.22,
      speed: 1,
      beatReactive: true,
      zOrder: 1,
      startUs: 0,
      durationUs: outroStartUs,
    },
    {
      id: "rz2-fx-circshake",
      kind: "circular-shake",
      name: "Subtle 2D Circular Float",
      enabled: true,
      intensity: 0.07,
      speed: 0.52,
      beatReactive: false,
      zOrder: 9,
      startUs: 0,
      durationUs: outroStartUs,
    },
    {
      id: "rz2-fx-puddle-p1",
      kind: "warp-puddle",
      name: "S_WarpPuddle Starry (P1)",
      enabled: true,
      intensity: 0.1,
      speed: 0.7,
      beatReactive: true,
      zOrder: 7,
      startUs: Math.round(7.62 * US_PER_SEC),
      durationUs: Math.round(4.01 * US_PER_SEC),
    },
    {
      id: "rz2-fx-puddle-p2",
      kind: "warp-puddle",
      name: "S_WarpPuddle Starry (P2)",
      enabled: true,
      intensity: 0.11,
      speed: 0.72,
      beatReactive: true,
      zOrder: 8,
      startUs: Math.round(21.22 * US_PER_SEC),
      durationUs: Math.round(4.01 * US_PER_SEC),
    },
    // Pass 1 V2 3D Starfield Cards: single trapezoid (6.03-6.90s) -> dual hinged zooming cards (6.90-7.62s)
    {
      id: "rz2-fx-cards-p1-single",
      kind: "rztrc-cards-v2",
      name: "3D Trapezoid Card V2 (P1)",
      enabled: true,
      intensity: 0.62,
      speed: 0.9,
      beatReactive: false,
      zOrder: 3,
      startUs: Math.round(6.03 * US_PER_SEC),
      durationUs: Math.round(0.87 * US_PER_SEC),
    },
    {
      id: "rz2-fx-cards-p1-dual",
      kind: "rztrc-cards-v2",
      name: "3D Hinged Dual Cards V2 (P1)",
      enabled: true,
      intensity: 0.95,
      speed: 1.0,
      beatReactive: true,
      zOrder: 4,
      startUs: Math.round(6.9 * US_PER_SEC),
      durationUs: Math.round(0.72 * US_PER_SEC),
    },
    // Pass 2 V2 3D Starfield Cards: single trapezoid (19.63-20.50s) -> dual hinged zooming cards (20.50-21.22s)
    {
      id: "rz2-fx-cards-p2-single",
      kind: "rztrc-cards-v2",
      name: "3D Trapezoid Card V2 (P2)",
      enabled: true,
      intensity: 0.62,
      speed: 0.95,
      beatReactive: false,
      zOrder: 5,
      startUs: Math.round(19.63 * US_PER_SEC),
      durationUs: Math.round(0.87 * US_PER_SEC),
    },
    {
      id: "rz2-fx-cards-p2-dual",
      kind: "rztrc-cards-v2",
      name: "3D Hinged Dual Cards V2 (P2)",
      enabled: true,
      intensity: 0.96,
      speed: 1.05,
      beatReactive: true,
      zOrder: 6,
      startUs: Math.round(20.5 * US_PER_SEC),
      durationUs: Math.round(0.72 * US_PER_SEC),
    },
  ];

  const stickers: StickerOverlay[] = [
    // Subtle mint bokeh dust across Act 1 & Act 2 emerald studio sections
    {
      id: "rz2-st-bokeh-1",
      kind: "bokeh-orbs",
      name: "Mint Bokeh Orbs (P1A)",
      startUs: 0,
      durationUs: Math.round(3.45 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.84,
      opacity: 0.28,
      labelText: "BOKEH",
    },
    {
      id: "rz2-st-bokeh-2",
      kind: "bokeh-orbs",
      name: "Mint Bokeh Orbs (P1 Finale)",
      startUs: Math.round(12.0 * US_PER_SEC),
      durationUs: Math.round(1.6 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.9,
      opacity: 0.34,
      labelText: "BOKEH",
    },
    {
      id: "rz2-st-bokeh-3",
      kind: "bokeh-orbs",
      name: "Mint Bokeh Orbs (P2A)",
      startUs: Math.round(13.6 * US_PER_SEC),
      durationUs: Math.round(3.45 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.84,
      opacity: 0.28,
      labelText: "BOKEH",
    },
    {
      id: "rz2-st-bokeh-4",
      kind: "bokeh-orbs",
      name: "Mint Bokeh Orbs (P2 Finale)",
      startUs: Math.round(25.6 * US_PER_SEC),
      durationUs: Math.round(1.6 * US_PER_SEC),
      xPercent: 50,
      yPercent: 50,
      scale: 0.9,
      opacity: 0.34,
      labelText: "BOKEH",
    },
    // Crisp cyan glowing wrist C-arc on Shot 1 Hands (ORIG 00.35s)
    {
      id: "rz2-st-wrist-p1",
      kind: "iridescent-orb",
      name: "Cyan Wrist Glow Arc (P1)",
      startUs: 0,
      durationUs: Math.round(0.75 * US_PER_SEC),
      xPercent: 55,
      yPercent: 50,
      scale: 1.08,
      opacity: 0.98,
      labelText: "WRIST_ARC",
    },
    {
      id: "rz2-st-wrist-p2",
      kind: "iridescent-orb",
      name: "Cyan Wrist Glow Arc (P2)",
      startUs: Math.round(13.6 * US_PER_SEC),
      durationUs: Math.round(0.75 * US_PER_SEC),
      xPercent: 55,
      yPercent: 50,
      scale: 1.08,
      opacity: 0.98,
      labelText: "WRIST_ARC",
    },
    // Subtle trim-path sweeping accent lines across Shot 2 bust
    {
      id: "rz2-st-arcs-p1",
      kind: "gesture-arcs",
      name: "Bust Trim-Path Arcs (P1)",
      startUs: Math.round(1.15 * US_PER_SEC),
      durationUs: Math.round(1.35 * US_PER_SEC),
      xPercent: 56,
      yPercent: 64,
      scale: 1.15,
      opacity: 0.72,
      labelText: "ARCS",
    },
    {
      id: "rz2-st-arcs-p2",
      kind: "gesture-arcs",
      name: "Bust Trim-Path Arcs (P2)",
      startUs: Math.round(14.75 * US_PER_SEC),
      durationUs: Math.round(1.35 * US_PER_SEC),
      xPercent: 56,
      yPercent: 64,
      scale: 1.15,
      opacity: 0.72,
      labelText: "ARCS",
    },
    // Hollow dark-outlined Thumbs-Up circle drifting (66%, 39%) -> (72%, 55%) and exiting BEFORE 4.82s laser whip!
    {
      id: "rz2-st-like-p1",
      kind: "cursor-like",
      name: "Hollow Outlined Thumbs-Up (P1)",
      startUs: Math.round(4.43 * US_PER_SEC),
      durationUs: Math.round(0.39 * US_PER_SEC),
      xPercent: 66,
      yPercent: 39,
      scale: 1.05,
      opacity: 1,
      labelText: "LIKE_V2",
    },
    {
      id: "rz2-st-like-p2",
      kind: "cursor-like",
      name: "Hollow Outlined Thumbs-Up (P2)",
      startUs: Math.round(18.03 * US_PER_SEC),
      durationUs: Math.round(0.39 * US_PER_SEC),
      xPercent: 66,
      yPercent: 39,
      scale: 1.05,
      opacity: 1,
      labelText: "LIKE_V2",
    },
    // Large luminous iridescent pastel holographic orb on Shot 11 ("is this illegal?" / "here's twenty for ya")
    {
      id: "rz2-st-orb-p1",
      kind: "iridescent-orb",
      name: "Iridescent Pastel Orb (P1)",
      startUs: Math.round(8.67 * US_PER_SEC),
      durationUs: Math.round(0.66 * US_PER_SEC),
      xPercent: 41,
      yPercent: 88,
      scale: 1.12,
      opacity: 0.98,
      labelText: "ORB",
    },
    {
      id: "rz2-st-orb-p2",
      kind: "iridescent-orb",
      name: "Iridescent Pastel Orb (P2)",
      startUs: Math.round(22.27 * US_PER_SEC),
      durationUs: Math.round(0.66 * US_PER_SEC),
      xPercent: 41,
      yPercent: 88,
      scale: 1.12,
      opacity: 0.98,
      labelText: "ORB",
    },
    // Crisp white circular C-arc cleanly framing "Hey!" (10.72s) and "Hey" (24.30s)
    {
      id: "rz2-st-heyarc-p1",
      kind: "iridescent-orb",
      name: "Hey Circular Trim-Arc (P1)",
      startUs: Math.round(10.46 * US_PER_SEC),
      durationUs: Math.round(0.51 * US_PER_SEC),
      xPercent: 72,
      yPercent: 41,
      scale: 1.06,
      opacity: 0.98,
      labelText: "HEY_ARC_1",
    },
    {
      id: "rz2-st-heyarc-p2",
      kind: "iridescent-orb",
      name: "Hey Circular Trim-Arc (P2)",
      startUs: Math.round(24.06 * US_PER_SEC),
      durationUs: Math.round(0.51 * US_PER_SEC),
      xPercent: 66,
      yPercent: 44,
      scale: 1.08,
      opacity: 0.98,
      labelText: "HEY_ARC_2",
    },
  ];

  const draft: DraftDocument = {
    id: "apothecary-diaries-rztrc-remake-v2",
    name: "Apothecary Diaries rztrc Remake V2",
    revision: 1,
    fps: 30,
    aspectRatio: "16:9",
    durationUs: totalUs,
    materials: { videos: [videoMat, videoMatB, matteMat], audios: [audioMat] },
    videoSegments,
    audioSegments: [mainAudioSeg],
    activeAudioId: audId,
    audioSettings: createDefaultAudioSettings(),
    colorGrade: {
      ...createDefaultColorGrade(),
      contrast: 0.09,
      saturation: 0.14,
      highlights: -0.06,
      shadows: -0.02,
      vignette: 0.16,
      lutId: "rztrc-emerald",
      lutIntensity: 0.86,
    },
    colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(),
    effects,
    stickers,
    captions,
    markers: [
      { id: "mk-rz2-1", timeUs: Math.round(0.86 * US_PER_SEC), label: "PINK", color: "#ff58c4" },
      { id: "mk-rz2-2", timeUs: Math.round(3.56 * US_PER_SEC), label: "Plasma Whip", color: "#32ff9a" },
      { id: "mk-rz2-3", timeUs: Math.round(5.0 * US_PER_SEC), label: "Laser Whip", color: "#ff9b7a" },
      { id: "mk-rz2-4", timeUs: Math.round(6.03 * US_PER_SEC), label: "Retro 3D", color: "#6ec6ff" },
      { id: "mk-rz2-5", timeUs: Math.round(8.67 * US_PER_SEC), label: "Pastel Orb", color: "#7ce8ff" },
      { id: "mk-rz2-6", timeUs: Math.round(11.63 * US_PER_SEC), label: "Starburst Rays", color: "#48f5d8" },
      { id: "mk-rz2-7", timeUs: outroStartUs, label: "Outro", color: "#45f0d0" },
    ],
    trackControls: createDefaultTrackControls(),
  };

  store.loadCustomDraft(
    draft,
    `Loaded Apothecary Diaries rztrc Remake V2 (${videoSegments.length} cuts, 1:1 Frame-Matched Shaders, Keyframes & Typography).`
  );
}

/**
 * Royalty-free procedural Style Pack 1: "Emerald Glow Pop"
 * Showcases cut-centered bloom/silky/bokeh transitions, 3D starfield card,
 * Dual-Null circular shakes with velocity blur, bokeh orbs, and stepped Inter Tight typography
 * using 100% original procedural demo visuals and synthesized 124 BPM audio.
 */
export async function triggerLoadEmeraldPopPack(): Promise<void> {
  const store = useEditorStore.getState();
  if (typeof document !== "undefined" && "fonts" in document) {
    const disp = getDisplayFontFamily().split(",")[0].trim();
    await Promise.all([
      document.fonts.load(`500 64px ${disp}`),
      document.fonts.load(`700 64px ${disp}`),
      document.fonts.ready,
    ]).catch(() => {});
  }

  mediaRuntime.ensureDemoAudio();
  const thumbs: [string, string, string] = [
    mediaRuntime.generateDemoThumbnail(0),
    mediaRuntime.generateDemoThumbnail(1),
    mediaRuntime.generateDemoThumbnail(2),
  ];
  const videos: VideoMaterial[] = [
    { id: "pack-em-0", name: "Coastal Horizon (Synth)", kind: "demo-scene", demoSceneIndex: 0, thumbnailUrl: thumbs[0], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#32ff9a" },
    { id: "pack-em-1", name: "Key-Light Portrait (Synth)", kind: "demo-scene", demoSceneIndex: 1, thumbnailUrl: thumbs[1], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#54fce2" },
    { id: "pack-em-2", name: "Kinetic Brand Grid (Synth)", kind: "demo-scene", demoSceneIndex: 2, thumbnailUrl: thumbs[2], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#62fce3" },
  ];

  const totalUs = 12 * US_PER_SEC;
  const bpm = 124;
  const periodUs = Math.round((60 / bpm) * US_PER_SEC);
  const beatsUs: number[] = [];
  const downbeatsUs: number[] = [];
  for (let i = 0; i * periodUs < totalUs; i++) {
    const t = i * periodUs;
    beatsUs.push(t);
    if (i % 4 === 0) downbeatsUs.push(t);
  }
  const waveformPeaks = Array.from({ length: 160 }, (_, i) => {
    const tSec = (i / 160) * 12;
    const hit = Math.exp(-((tSec / (60 / bpm)) % 1) * 6);
    return Math.min(1, (0.24 + 0.76 * hit) * (tSec >= 3.85 ? 1 : 0.6));
  });
  const audioMat: AudioMaterial = {
    id: "audio-demo-124",
    name: "Meno Pulse 124 BPM (Royalty-Free)",
    kind: "demo-synth",
    durationUs: totalUs,
    beatMap: {
      bpm,
      beatsUs,
      downbeatsUs,
      dropUs: 3_870_000,
      energyCurve: waveformPeaks.slice(0, 64),
      waveformPeaks,
      gear: 2,
    },
  };

  const cuts: Array<{
    start: number;
    end: number;
    matId: string;
    lut: string;
    trans: TransitionKind;
    transMs: number;
    scale: number;
    driftTo: number;
  }> = [
    { start: 0, end: 2.4, matId: "pack-em-0", lut: "rztrc-emerald", trans: "none", transMs: 0, scale: 1.06, driftTo: 1.14 },
    { start: 2.4, end: 4.4, matId: "pack-em-1", lut: "rztrc-emerald", trans: "bloom-whip", transMs: 280, scale: 1.1, driftTo: 1.18 },
    { start: 4.4, end: 6.2, matId: "pack-em-2", lut: "rztrc-emerald", trans: "silky-whip", transMs: 240, scale: 1.08, driftTo: 1.15 },
    { start: 6.2, end: 8.6, matId: "pack-em-0", lut: "rztrc-indigo", trans: "bokeh-defocus", transMs: 300, scale: 1.03, driftTo: 1.07 },
    { start: 8.6, end: 10.4, matId: "pack-em-1", lut: "rztrc-indigo", trans: "double-ghost", transMs: 240, scale: 1.1, driftTo: 1.18 },
    { start: 10.4, end: 12.0, matId: "pack-em-2", lut: "rztrc-emerald", trans: "starburst-tunnel", transMs: 420, scale: 1.04, driftTo: 1.12 },
  ];

  const videoSegments: VideoSegment[] = cuts.map((c, idx) => {
    const startUs = Math.round(c.start * US_PER_SEC);
    const durUs = Math.round((c.end - c.start) * US_PER_SEC);
    return {
      id: `em-seg-${idx + 1}`,
      materialId: c.matId,
      sourceRange: { startUs: idx * 500_000, durationUs: durUs },
      targetRange: { startUs, durationUs: durUs },
      speed: 1,
      transitionIn: { kind: c.trans, durationUs: c.transMs * 1000 },
      ...createDefaultSegmentFields(0),
      fitMode: "cover",
      muted: true,
      scale: c.scale,
      keyframes: [
        { id: `em-kf-${idx}-0`, offsetUs: 0, scale: c.scale, xOffset: 0, yOffset: 0, rotationDeg: 0, opacity: 1 },
        { id: `em-kf-${idx}-1`, offsetUs: durUs, scale: c.driftTo, xOffset: 0, yOffset: 0, rotationDeg: 0, opacity: 1 },
      ],
      lutOverride: c.lut,
      motionRig: {
        inPreset: "none",
        outPreset: "none",
        flowDir: idx % 2 === 0 ? 1 : -1,
        secondaryScale: 0.05,
        circularShake: 0.22,
        swingDeg: 1.5,
        swingFreqHz: 1.05,
        velocityBlur: 0.85,
      },
      speedCurve: idx === 0 ? "hero" : "slam-coast",
      animIn: idx === 0 ? "fade-in" : "none",
      animInUs: idx === 0 ? 320_000 : 200_000,
      animOut: idx === cuts.length - 1 ? "fade-out" : "none",
      animOutUs: 450_000,
    };
  });

  const audioSeg = createDefaultAudioSegment("em-aud-main", "audio-demo-124", totalUs, 0);
  audioSeg.volume = 0.92;
  audioSeg.fadeOutUs = 600_000;

  const mkCap = (id: string, sSec: number, eSec: number, words: string[], style: KineticCaptionClip["style"], x: number, y: number, size: number): KineticCaptionClip => {
    const startUs = Math.round(sSec * US_PER_SEC);
    const durUs = Math.round((eSec - sSec) * US_PER_SEC);
    const step = Math.floor(durUs / Math.max(1, words.length));
    return {
      id,
      startUs,
      durationUs: durUs,
      style,
      xPercent: x,
      yPercent: y,
      align: "center",
      fontSizePx: size,
      words: words.map((text, wi) => ({ text, startUs: startUs + wi * step, endUs: startUs + (wi + 1) * step })),
    };
  };

  const effects: EffectInstance[] = [
    { id: "em-fx-halo", kind: "halftone-glow", name: "Emerald Halftone Glow", enabled: true, intensity: 0.18, speed: 1, beatReactive: true, zOrder: 0, startUs: 0, durationUs: totalUs },
    { id: "em-fx-glow", kind: "deep-glow", name: "Deep Glow", enabled: true, intensity: 0.22, speed: 1, beatReactive: true, zOrder: 1, startUs: 0, durationUs: totalUs },
    { id: "em-fx-cards", kind: "rztrc-cards", name: "3D Starfield Card", enabled: true, intensity: 0.62, speed: 0.9, beatReactive: true, zOrder: 2, startUs: 6_200_000, durationUs: 2_400_000 },
    { id: "em-fx-shake", kind: "circular-shake", name: "Circular X/Y + Swing", enabled: true, intensity: 0.1, speed: 0.7, beatReactive: true, zOrder: 3, startUs: 0, durationUs: totalUs },
  ];

  store.loadCustomDraft(
    {
      id: "style-pack-emerald-glow-pop",
      name: "Emerald Glow Pop",
      revision: 1,
      fps: 30,
      aspectRatio: "16:9",
      durationUs: totalUs,
      materials: { videos, audios: [audioMat] },
      videoSegments,
      audioSegments: [audioSeg],
      activeAudioId: "audio-demo-124",
      audioSettings: createDefaultAudioSettings(),
      colorGrade: {
        ...createDefaultColorGrade(),
        contrast: 0.1,
        saturation: 0.16,
        vignette: 0.16,
        lutId: "rztrc-emerald",
        lutIntensity: 0.88,
      },
      colorWheels: createDefaultColorWheels(),
      hsl: createDefaultHsl(),
      chromaKey: createDefaultChromaKey(),
      effects,
      stickers: [
        { id: "em-st-bokeh", kind: "bokeh-orbs", name: "Mint Bokeh Orbs", startUs: 0, durationUs: totalUs, xPercent: 50, yPercent: 50, scale: 0.9, opacity: 0.34, labelText: "BOKEH" },
      ],
      captions: [
        mkCap("em-cap-1", 0.5, 2.2, ["emerald", "glow"], "rztrc-pop", 50, 50, 68),
        mkCap("em-cap-2", 2.7, 4.2, ["zero", "plugins"], "rztrc-pop", 72, 50, 62),
        mkCap("em-cap-3", 6.25, 8.5, ["browser gpu"], "rztrc-constellation", 50, 22, 112),
        mkCap("em-cap-4", 8.8, 10.2, ["edited", "in", "menocuts"], "rztrc-arc", 50, 68, 42),
      ],
      markers: [
        { id: "mk-em-1", timeUs: 2_400_000, label: "Bloom Whip", color: "#32ff9a" },
        { id: "mk-em-2", timeUs: 6_200_000, label: "3D Card", color: "#62fce3" },
        { id: "mk-em-3", timeUs: 10_400_000, label: "Starburst", color: "#35dcff" },
      ],
      trackControls: createDefaultTrackControls(),
    },
    "Loaded Emerald Glow Pop Style Pack (100% royalty-free procedural demo & 124 BPM audio)."
  );
}

/**
 * Royalty-free procedural Style Pack 2: "Obsidian Velocity"
 * Showcases Twixtor speed curves, tile-zoom/eye-zoom/fisheye-suction transitions,
 * Deep Glow, Optics Warp, S_Shake, and kinetic stretch titles with zero copyrighted assets.
 */
export async function triggerLoadObsidianVelocityPack(): Promise<void> {
  const store = useEditorStore.getState();
  mediaRuntime.ensureDemoAudio();
  const thumbs: [string, string, string] = [
    mediaRuntime.generateDemoThumbnail(2),
    mediaRuntime.generateDemoThumbnail(0),
    mediaRuntime.generateDemoThumbnail(1),
  ];
  const videos: VideoMaterial[] = [
    { id: "pack-ob-0", name: "Kinetic Brand Grid (Synth)", kind: "demo-scene", demoSceneIndex: 2, thumbnailUrl: thumbs[0], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#35dcff" },
    { id: "pack-ob-1", name: "Coastal Horizon (Synth)", kind: "demo-scene", demoSceneIndex: 0, thumbnailUrl: thumbs[1], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#0ea5e9" },
    { id: "pack-ob-2", name: "Key-Light Portrait (Synth)", kind: "demo-scene", demoSceneIndex: 1, thumbnailUrl: thumbs[2], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#fe1f20" },
  ];

  const totalUs = 12 * US_PER_SEC;
  const bpm = 124;
  const periodUs = Math.round((60 / bpm) * US_PER_SEC);
  const beatsUs: number[] = [];
  const downbeatsUs: number[] = [];
  for (let i = 0; i * periodUs < totalUs; i++) {
    const t = i * periodUs;
    beatsUs.push(t);
    if (i % 4 === 0) downbeatsUs.push(t);
  }
  const waveformPeaks = Array.from({ length: 160 }, (_, i) => {
    const tSec = (i / 160) * 12;
    const hit = Math.exp(-((tSec / (60 / bpm)) % 1) * 6);
    return Math.min(1, (0.24 + 0.76 * hit) * (tSec >= 3.85 ? 1 : 0.6));
  });
  const audioMat: AudioMaterial = {
    id: "audio-demo-124",
    name: "Meno Pulse 124 BPM (Royalty-Free)",
    kind: "demo-synth",
    durationUs: totalUs,
    beatMap: {
      bpm,
      beatsUs,
      downbeatsUs,
      dropUs: 3_870_000,
      energyCurve: waveformPeaks.slice(0, 64),
      waveformPeaks,
      gear: 4,
    },
  };

  const cuts: Array<{
    start: number;
    end: number;
    matId: string;
    trans: TransitionKind;
    transMs: number;
    curve: VideoSegment["speedCurve"];
  }> = [
    { start: 0, end: 1.94, matId: "pack-ob-0", trans: "none", transMs: 0, curve: "xenoz-twixtor" },
    { start: 1.94, end: 3.87, matId: "pack-ob-1", trans: "tile-zoom-warp", transMs: 280, curve: "bullet" },
    { start: 3.87, end: 5.81, matId: "pack-ob-2", trans: "eye-zoom-punch", transMs: 320, curve: "slam-coast" },
    { start: 5.81, end: 7.74, matId: "pack-ob-0", trans: "fisheye-suction", transMs: 300, curve: "xenoz-twixtor" },
    { start: 7.74, end: 9.68, matId: "pack-ob-1", trans: "whip-whiteout", transMs: 260, curve: "hero" },
    { start: 9.68, end: 12.0, matId: "pack-ob-2", trans: "tunnel-warp", transMs: 360, curve: "slam-coast" },
  ];

  const videoSegments: VideoSegment[] = cuts.map((c, idx) => {
    const startUs = Math.round(c.start * US_PER_SEC);
    const durUs = Math.round((c.end - c.start) * US_PER_SEC);
    return {
      id: `ob-seg-${idx + 1}`,
      materialId: c.matId,
      sourceRange: { startUs: idx * 450_000, durationUs: durUs },
      targetRange: { startUs, durationUs: durUs },
      speed: 1,
      transitionIn: { kind: c.trans, durationUs: c.transMs * 1000 },
      ...createDefaultSegmentFields(0),
      fitMode: "cover",
      muted: true,
      scale: 1.06,
      keyframes: [],
      lutOverride: "xenoz-obsidian",
      motionRig: {
        inPreset: idx === 0 ? "none" : "zoom-in-settle",
        outPreset: idx === cuts.length - 1 ? "none" : "zoom-in-push",
        flowDir: idx % 2 === 0 ? 1 : -1,
        secondaryScale: 0.06,
        circularShake: 0.28,
        swingDeg: 2.0,
        swingFreqHz: 1.25,
        velocityBlur: 0.95,
      },
      speedCurve: c.curve,
      animIn: idx === 0 ? "fade-in" : "xenoz-slam",
      animInUs: idx === 0 ? 280_000 : 200_000,
      animOut: idx === cuts.length - 1 ? "fade-out" : "none",
      animOutUs: 450_000,
    };
  });

  const audioSeg = createDefaultAudioSegment("ob-aud-main", "audio-demo-124", totalUs, 0);
  audioSeg.volume = 0.95;
  audioSeg.bassDb = 2.0;
  audioSeg.fadeOutUs = 600_000;

  const mkTitle = (id: string, sSec: number, eSec: number, words: string[], style: KineticCaptionClip["style"]): KineticCaptionClip => {
    const startUs = Math.round(sSec * US_PER_SEC);
    const durUs = Math.round((eSec - sSec) * US_PER_SEC);
    const step = Math.floor(durUs / Math.max(1, words.length));
    return {
      id,
      startUs,
      durationUs: durUs,
      style,
      xPercent: 50,
      yPercent: 50,
      align: "center",
      fontSizePx: 86,
      words: words.map((text, wi) => ({ text, startUs: startUs + wi * Math.min(step, 160_000), endUs: startUs + (wi + 1) * step })),
    };
  };

  store.loadCustomDraft(
    {
      id: "style-pack-obsidian-velocity",
      name: "Obsidian Velocity",
      revision: 1,
      fps: 30,
      aspectRatio: "16:9",
      durationUs: totalUs,
      materials: { videos, audios: [audioMat] },
      videoSegments,
      audioSegments: [audioSeg],
      activeAudioId: "audio-demo-124",
      audioSettings: createDefaultAudioSettings(),
      colorGrade: {
        ...createDefaultColorGrade(),
        contrast: 0.16,
        saturation: 0.12,
        shadows: -0.06,
        vignette: 0.24,
        lutId: "xenoz-obsidian",
        lutIntensity: 0.9,
      },
      colorWheels: createDefaultColorWheels(),
      hsl: createDefaultHsl(),
      chromaKey: createDefaultChromaKey(),
      effects: [
        { id: "ob-fx-glow", kind: "deep-glow", name: "Deep Glow", enabled: true, intensity: 0.34, speed: 1, beatReactive: true, zOrder: 0, startUs: 0, durationUs: totalUs },
        { id: "ob-fx-optics", kind: "optics-warp", name: "Optics Warp", enabled: true, intensity: 0.28, speed: 1, beatReactive: true, zOrder: 1, startUs: 3_870_000, durationUs: 5_800_000 },
        { id: "ob-fx-sshake", kind: "s-shake", name: "S_Shake Impact", enabled: true, intensity: 0.22, speed: 1, beatReactive: true, zOrder: 2, startUs: 3_870_000, durationUs: 8_130_000 },
      ],
      stickers: [
        { id: "ob-st-star", kind: "chrome-star", name: "Chrome Starburst", startUs: 9_800_000, durationUs: 2_100_000, xPercent: 50, yPercent: 50, scale: 1, opacity: 0.95, labelText: "OUTRO" },
      ],
      captions: [
        mkTitle("ob-cap-1", 0.35, 1.85, ["OBSIDIAN", "VELOCITY"], "xenoz-stretch"),
        mkTitle("ob-cap-2", 3.9, 5.65, ["BEAT", "LOCKED"], "xenoz-stretch"),
      ],
      markers: [
        { id: "mk-ob-1", timeUs: 3_870_000, label: "Drop Hit", color: "#fe1f20" },
        { id: "mk-ob-2", timeUs: 5_810_000, label: "Fisheye Suction", color: "#35dcff" },
        { id: "mk-ob-3", timeUs: 9_680_000, label: "Tunnel Warp", color: "#0ea5e9" },
      ],
      trackControls: createDefaultTrackControls(),
    },
    "Loaded Obsidian Velocity Style Pack (100% royalty-free procedural demo & 124 BPM audio)."
  );
}
