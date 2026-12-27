"use client";

import { create } from "zustand";
import { applyEditOps, buildBeatSyncedSegments, EFFECT_CATALOG } from "@/engine/aiDirector";
import { autoAspectRatio, type FormatChoice } from "@/engine/aspect";
import { createBuiltInLuts } from "@/engine/colorMath";
import type { SyncPlan } from "@/engine/musicSync";
import { STICKER_CATALOG } from "@/engine/overlays";
import { tableIds } from "@/engine/projectFile";
import { resolveSpeedGraph, splitSpeedGraph } from "@/engine/speedCurves";
import {
  createDefaultAudioSegment,
  createDefaultAudioSettings,
  createDefaultChromaKey,
  createDefaultColorGrade,
  createDefaultColorWheels,
  createDefaultHsl,
  createDefaultSegmentFields,
  createDefaultTrackControls,
  createEmptyDraft,
  US_PER_SEC,
  type AspectRatio,
  type AudioMaterial,
  type AudioSegment,
  type AudioTrackSettings,
  type BeatMap,
  type CaptionStylePreset,
  type ChromaKeyParams,
  type ColorGradeParams,
  type ColorWheelsParams,
  type DraftDocument,
  type EffectInstance,
  type EffectKind,
  type HslAdjustment,
  type HslChannelId,
  type KineticCaptionClip,
  type LutPreset,
  type SelectionTarget,
  type ShadowDraftProposal,
  type StickerKind,
  type StickerOverlay,
  type TrackKey,
  type TransitionKind,
  type VideoMaterial,
  type VideoSegment,
} from "@/engine/types";
import { playbackClock } from "@/components/playbackClock";

function createDemoBeatMap(): BeatMap {
  const bpm = 124;
  const periodUs = Math.round((60 / bpm) * US_PER_SEC);
  const durationUs = 12 * US_PER_SEC;
  const beatsUs: number[] = [];
  const downbeatsUs: number[] = [];
  for (let i = 0; i * periodUs < durationUs; i++) {
    const t = i * periodUs;
    beatsUs.push(t);
    if (i % 4 === 0) downbeatsUs.push(t);
  }
  const energyCurve: number[] = [];
  for (let i = 0; i < 64; i++) {
    const tSec = (i / 64) * 12;
    const dropBoost = tSec >= 3.85 ? 0.85 : 0.42;
    energyCurve.push(Math.min(1, dropBoost + 0.14 * Math.sin(i * 1.1)));
  }
  const waveformPeaks: number[] = [];
  for (let i = 0; i < 160; i++) {
    const tSec = (i / 160) * 12;
    const beatPhase = (tSec / (60 / bpm)) % 1;
    const hit = Math.exp(-beatPhase * 6);
    const dropScale = tSec >= 3.85 ? 1.0 : 0.56;
    waveformPeaks.push(Math.min(1, (0.22 + 0.78 * hit) * dropScale));
  }
  return {
    bpm,
    beatsUs,
    downbeatsUs,
    dropUs: downbeatsUs[2] ?? 3_870_000,
    energyCurve,
    waveformPeaks,
    gear: 4,
  };
}

function buildDemoDraft(thumbs: [string, string, string]): DraftDocument {
  const durationUs = 12 * US_PER_SEC;
  const videos: VideoMaterial[] = [
    { id: "demo-0", name: "Coastal Dusk Trails", kind: "demo-scene", demoSceneIndex: 0, thumbnailUrl: thumbs[0], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#c85a32" },
    { id: "demo-1", name: "Studio Key Portrait", kind: "demo-scene", demoSceneIndex: 1, thumbnailUrl: thumbs[1], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#2e7b9e" },
    { id: "demo-2", name: "Kinetic Brand Grid", kind: "demo-scene", demoSceneIndex: 2, thumbnailUrl: thumbs[2], durationUs: 10 * US_PER_SEC, width: 1280, height: 720, accentHex: "#d91618" },
  ];

  const demoAudio: AudioMaterial = {
    id: "audio-demo-124",
    name: "Meno Pulse 124 BPM (Demo)",
    kind: "demo-synth",
    durationUs,
    beatMap: createDemoBeatMap(),
  };

  const captions: KineticCaptionClip[] = [
    {
      id: "cap-0",
      startUs: 300_000,
      durationUs: 3_400_000,
      style: "punch-yellow",
      yPercent: 82,
      fontSizePx: 42,
      words: [
        { text: "CUT", startUs: 300_000, endUs: 1_100_000 },
        { text: "AND", startUs: 1_100_000, endUs: 1_900_000 },
        { text: "GRADE", startUs: 1_900_000, endUs: 2_600_000 },
        { text: "LIVE", startUs: 2_600_000, endUs: 3_700_000 },
      ],
    },
    {
      id: "cap-1",
      startUs: 3_900_000,
      durationUs: 3_600_000,
      style: "punch-yellow",
      yPercent: 82,
      fontSizePx: 42,
      words: [
        { text: "SYNC", startUs: 3_900_000, endUs: 4_750_000 },
        { text: "EVERY", startUs: 4_750_000, endUs: 5_600_000 },
        { text: "CUT", startUs: 5_600_000, endUs: 6_450_000 },
        { text: "TO", startUs: 6_450_000, endUs: 6_900_000 },
        { text: "BEATS", startUs: 6_900_000, endUs: 7_500_000 },
      ],
    },
    {
      id: "cap-2",
      startUs: 7_800_000,
      durationUs: 3_800_000,
      style: "punch-yellow",
      yPercent: 82,
      fontSizePx: 42,
      words: [
        { text: "18", startUs: 7_800_000, endUs: 8_700_000 },
        { text: "REAL-TIME", startUs: 8_700_000, endUs: 9_800_000 },
        { text: "GPU", startUs: 9_800_000, endUs: 10_600_000 },
        { text: "EFFECTS", startUs: 10_600_000, endUs: 11_600_000 },
      ],
    },
  ];

  return {
    id: "meno-cut-demo",
    name: "Demo Studio Edit",
    revision: 1,
    fps: 30,
    aspectRatio: "16:9",
    durationUs,
    materials: { videos, audios: [demoAudio] },
    videoSegments: [
      {
        id: "seg-0",
        materialId: "demo-0",
        sourceRange: { startUs: 0, durationUs: 4 * US_PER_SEC },
        targetRange: { startUs: 0, durationUs: 4 * US_PER_SEC },
        speed: 1,
        transitionIn: { kind: "none", durationUs: 0 },
        ...createDefaultSegmentFields(0),
      },
      {
        id: "seg-1",
        materialId: "demo-1",
        sourceRange: { startUs: 0, durationUs: 4 * US_PER_SEC },
        targetRange: { startUs: 4 * US_PER_SEC, durationUs: 4 * US_PER_SEC },
        speed: 1,
        transitionIn: { kind: "whip-pan", durationUs: 400_000 },
        ...createDefaultSegmentFields(0),
      },
      {
        id: "seg-2",
        materialId: "demo-2",
        sourceRange: { startUs: 0, durationUs: 4 * US_PER_SEC },
        targetRange: { startUs: 8 * US_PER_SEC, durationUs: 4 * US_PER_SEC },
        speed: 1,
        transitionIn: { kind: "zoom-burst", durationUs: 400_000 },
        ...createDefaultSegmentFields(0),
      },
    ],
    activeAudioId: demoAudio.id,
    audioSegments: [
      createDefaultAudioSegment("aud-seg-demo-0", demoAudio.id, durationUs, 0),
    ],
    audioSettings: createDefaultAudioSettings(),
    colorGrade: createDefaultColorGrade(),
    colorWheels: createDefaultColorWheels(),
    hsl: createDefaultHsl(),
    chromaKey: createDefaultChromaKey(),
    effects: [],
    stickers: [],
    captions,
    markers: [
      { id: "mk-drop", timeUs: 3_870_000, label: "Beat Drop", color: "#fe1f20" },
    ],
    trackControls: createDefaultTrackControls(),
  };
}

function cloneDraft(d: DraftDocument): DraftDocument {
  return JSON.parse(JSON.stringify(d)) as DraftDocument;
}

/** The colour tables after a cut, with times that count from it. What came before it is over, unless it just fades into the next table */
function tablesFrom(keys: NonNullable<VideoSegment["lutKeys"]>): NonNullable<VideoSegment["lutKeys"]> {
  const [first, ...rest] = keys.slice(Math.max(0, keys.findLastIndex((k) => k.offsetUs <= 0)));
  const fades = rest.length > 0 && rest[0].lutId !== first.lutId;
  return [fades ? first : { ...first, offsetUs: Math.max(0, first.offsetUs) }, ...rest];
}

/** One clip cut in two. Everything in it that has a time stays at its moment, so the picture goes on as if there was no cut */
export function cutClip(seg: VideoSegment, cutUs: number, rightId: string): [VideoSegment, VideoSegment] {
  const { sourceRange: source, targetRange: target, mask, motionRig, cornerPin } = seg;
  const graph = resolveSpeedGraph(seg);
  const cut = graph && splitSpeedGraph(graph, cutUs / target.durationUs);
  const usedUs = Math.round(cut ? source.durationUs * cut.share : cutUs * seg.speed);
  const half = (startUs: number, durationUs: number, onTimeline: VideoSegment["targetRange"], speedGraph?: VideoSegment["speedGraph"]): VideoSegment => ({
    ...seg,
    sourceRange: { startUs, durationUs },
    targetRange: onTimeline,
    ...(speedGraph && { speedCurve: "custom" as const, speedGraph, speed: durationUs / onTimeline.durationUs }),
  });
  const left = half(source.startUs, usedUs, { startUs: target.startUs, durationUs: cutUs }, cut?.before);
  const right = half(
    source.startUs + usedUs, Math.max(cut ? 1 : 100_000, source.durationUs - usedUs),
    { startUs: target.startUs + cutUs, durationUs: target.durationUs - cutUs }, cut?.after
  );
  // The clip still comes in once and goes out once
  left.animOut = "none";
  right.animIn = "none";
  right.transitionIn = { kind: "none", durationUs: 0 };
  delete left.cutOut;
  delete right.cutIn;
  right.id = rightId;
  // All camera keys stay in both halves, because the movement at the cut comes from the keys on both sides of it
  const later = <T extends { offsetUs: number }>(k: T): T => ({ ...k, offsetUs: k.offsetUs - cutUs });
  const cutSec = cutUs / US_PER_SEC;
  right.keyframes = seg.keyframes.map(later);
  if (seg.lutKeys?.length) right.lutKeys = tablesFrom(seg.lutKeys.map(later));
  if (cornerPin) right.cornerPin = { ...cornerPin, keys: cornerPin.keys.map((k) => ({ ...k, at: k.at - cutSec })) };
  if (seg.screen) right.screen = { ...seg.screen, keys: seg.screen.keys.map((k) => ({ ...k, at: k.at - cutSec })) };
  if (mask) {
    // matteOffsetSec counts from the time in the source file, and that goes on by itself
    right.mask = { ...mask };
    if (mask.pathKeyframes) right.mask.pathKeyframes = mask.pathKeyframes.map(later);
    if (mask.revealOriginalAtSec !== undefined) right.mask.revealOriginalAtSec = mask.revealOriginalAtSec - cutSec;
  }
  if (motionRig) {
    // Its shake and drift fade out from the start of a clip, so they belong to the first half
    left.motionRig = { ...motionRig, outPreset: "none" };
    right.motionRig = { ...motionRig, inPreset: "none", secondaryScale: 0, circularShake: 0, swingDeg: 0 };
  }
  return [left, right];
}

function normalizeTrackList(segs: VideoSegment[], ripple: boolean): VideoSegment[] {
  const sorted = [...segs].sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
  let cursor = 0;
  return sorted.map((seg, i) => {
    const dur = Math.max(250_000, Math.round(seg.targetRange.durationUs));
    const startUs = ripple ? cursor : Math.max(cursor, Math.max(0, Math.round(seg.targetRange.startUs)));
    cursor = startUs + dur;
    return {
      ...seg,
      targetRange: { startUs, durationUs: dur },
      transitionIn: i === 0 || seg.trackIndex === 1 ? { kind: "none", durationUs: 0 } : seg.transitionIn,
    };
  });
}

function normalizeTimeline(draft: DraftDocument, ripple: boolean): DraftDocument {
  const v1 = normalizeTrackList(
    draft.videoSegments.filter((s) => s.trackIndex === 0),
    ripple
  );
  const v2 = normalizeTrackList(
    draft.videoSegments.filter((s) => s.trackIndex === 1),
    false
  );
  draft.videoSegments = [...v1, ...v2];

  const videoEnd = draft.videoSegments.reduce(
    (m, s) => Math.max(m, s.targetRange.startUs + s.targetRange.durationUs),
    0
  );
  const audioEnd = draft.audioSegments.reduce(
    (m, a) => Math.max(m, a.targetRange.startUs + a.targetRange.durationUs),
    0
  );
  const capEnd = draft.captions.reduce((m, c) => Math.max(m, c.startUs + c.durationUs), 0);
  const fxEnd = draft.effects.reduce((m, e) => Math.max(m, e.startUs + e.durationUs), 0);
  const stEnd = draft.stickers.reduce((m, s) => Math.max(m, s.startUs + s.durationUs), 0);
  draft.durationUs = Math.max(videoEnd, audioEnd, capEnd, fxEnd, stEnd);
  return draft;
}

export type LeftTabId =
  | "media"
  | "audio"
  | "text"
  | "stickers"
  | "effects"
  | "transitions"
  | "filters";
export type VideoInspectorTabId =
  | "basic"
  | "anim"
  | "speed"
  | "crop"
  | "audio"
  | "adjust"
  | "wheels"
  | "hsl"
  | "cutout";
export type TimelineToolId = "select" | "blade";

interface EditorState {
  draft: DraftDocument;
  past: DraftDocument[];
  future: DraftDocument[];
  luts: LutPreset[];
  shadowProposal: ShadowDraftProposal | null;
  previewingShadow: boolean;
  aiDrawerOpen: boolean;

  currentTimeUs: number;
  isPlaying: boolean;
  selection: SelectionTarget;
  leftTab: LeftTabId;
  inspectorTab: VideoInspectorTabId;
  activeTool: TimelineToolId;
  timelineZoom: number;
  snapEnabled: boolean;
  rippleEnabled: boolean;
  compareSplitEnabled: boolean;
  compareSplitX: number;
  formatPinned: boolean;
  statusNotice: string | null;

  getActiveDraft: () => DraftDocument;

  setCurrentTimeUs: (us: number) => void;
  setIsPlaying: (playing: boolean) => void;
  togglePlaying: () => void;
  setSelection: (sel: SelectionTarget) => void;
  setLeftTab: (tab: LeftTabId) => void;
  setInspectorTab: (tab: VideoInspectorTabId) => void;
  setActiveTool: (tool: TimelineToolId) => void;
  setTimelineZoom: (zoom: number) => void;
  toggleSnap: () => void;
  toggleRipple: () => void;
  setCompareSplitEnabled: (enabled: boolean) => void;
  setCompareSplitX: (x: number) => void;
  toggleSwitch: (name: "captionsEnabled" | "motionBlurEnabled") => void;
  setAiDrawerOpen: (open: boolean) => void;
  setStatusNotice: (msg: string | null) => void;

  snapshotHistory: () => void;
  commitDraftMutation: (mutator: (d: DraftDocument) => DraftDocument, recordHistory?: boolean) => void;
  undo: () => void;
  redo: () => void;

  setProjectName: (name: string) => void;
  /** Opens a saved project. Its undo history starts empty */
  openDraft: (draft: DraftDocument, playheadUs?: number) => void;
  loadDemoProject: (thumbs: [string, string, string]) => void;
  loadCustomDraft: (nextDraft: DraftDocument, notice?: string) => void;
  clearTimeline: () => void;
  closeGaps: () => void;
  setAspectRatio: (ratio: AspectRatio) => void;

  // Track controls (Mute / Hide / Lock)
  toggleTrackFlag: (track: TrackKey, flag: "hidden" | "muted" | "locked") => void;

  // Timeline Markers
  addMarkerAtPlayhead: (label?: string) => void;
  deleteMarker: (id: string) => void;

  // Media bin + clip operations (V1 Main & V2 Overlay)
  addVideoMaterial: (mat: VideoMaterial, autoAddToTimeline?: boolean, format?: FormatChoice | false) => void;
  removeVideoMaterial: (materialId: string) => void;
  appendVideoToTimeline: (materialId: string, trackIndex?: 0 | 1) => void;
  toggleSegmentTrack: (segmentId: string) => void;
  insertFreezeFrame: (mat: VideoMaterial) => void;
  updateSegment: (segmentId: string, patch: Partial<VideoSegment>) => void;
  moveSegmentTo: (segmentId: string, newStartUs: number) => void;
  trimSegmentEdge: (segmentId: string, edge: "left" | "right", newEdgeUs: number) => void;
  splitAtPlayhead: () => void;
  splitSegmentAt: (segmentId: string, splitUs: number) => void;
  trimLeftAtPlayhead: () => void;
  trimRightAtPlayhead: () => void;
  duplicateSegment: (segmentId: string) => void;
  moveSegmentOrder: (segmentId: string, dir: -1 | 1) => void;
  deleteSegment: (segmentId: string) => void;
  deleteSelection: () => void;
  setSegmentTransition: (segmentId: string, kind: TransitionKind, durationUs?: number) => void;
  applyTransitionToAll: (kind: TransitionKind) => void;
  syncCutsToBeats: (transition?: TransitionKind) => void;

  // Transform Keyframes
  toggleKeyframeAtPlayhead: (segmentId: string) => void;
  clearKeyframes: (segmentId: string) => void;
  moveKeyframe: (segmentId: string, keyId: string, offsetUs: number) => void;

  // Audio (Multi-Clip Segments + Beat Grid)
  addAudioMaterial: (audio: AudioMaterial, startUs?: number, explicitFormat?: AspectRatio) => void;
  /** Moves a clip's sound to the audio track: same place, same part, same volume. The clip goes silent */
  detachAudio: (segmentId: string, audio: AudioMaterial) => void;
  removeAudioMaterial: (audioId: string) => void;
  appendAudioToTimeline: (audioId: string, startUs?: number) => void;
  updateAudioSegment: (segmentId: string, patch: Partial<AudioSegment>) => void;
  moveAudioSegmentTo: (segmentId: string, newStartUs: number) => void;
  trimAudioSegmentEdge: (segmentId: string, edge: "left" | "right", newEdgeUs: number) => void;
  splitAudioSegmentAt: (segmentId: string, splitUs: number) => void;
  duplicateAudioSegment: (segmentId: string) => void;
  deleteAudioSegment: (segmentId: string) => void;
  setActiveAudio: (audioId: string | null) => void;
  setBeatGear: (gear: 1 | 2 | 4) => void;
  /** One undo step. `change` is one of the functions in beatEdit.ts */
  correctBeats: (audioId: string, change: (map: BeatMap) => BeatMap, notice: string) => void;
  /** Puts an edit made by planSync on the timeline, as one undo step */
  applySyncPlan: (plan: SyncPlan) => void;
  updateAudioSettings: (patch: Partial<AudioTrackSettings>) => void;

  // Grading & LUTs
  updateColorGrade: (patch: Partial<ColorGradeParams>) => void;
  updateColorWheels: (patch: Partial<ColorWheelsParams>) => void;
  updateHslChannel: (channel: HslChannelId, patch: Partial<HslAdjustment>) => void;
  updateChromaKey: (patch: Partial<ChromaKeyParams>) => void;
  resetGrading: () => void;
  /** Makes a colour table available; a second one with the same name replaces the first */
  registerLut: (lut: LutPreset) => void;
  addCustomLut: (lut: LutPreset) => void;

  // Effects
  addEffect: (kind: EffectKind) => void;
  updateEffect: (id: string, patch: Partial<EffectInstance>) => void;
  moveEffectTo: (id: string, newStartUs: number) => void;
  trimEffectEdge: (id: string, edge: "left" | "right", newEdgeUs: number) => void;
  removeEffect: (id: string) => void;
  reorderEffect: (id: string, dir: -1 | 1) => void;

  // Stickers / Overlays
  addSticker: (kind: StickerKind) => void;
  updateSticker: (id: string, patch: Partial<StickerOverlay>) => void;
  moveStickerTo: (id: string, newStartUs: number) => void;
  trimStickerEdge: (id: string, edge: "left" | "right", newEdgeUs: number) => void;
  deleteSticker: (id: string) => void;

  // Captions
  addCaptionAtPlayhead: (text?: string) => void;
  setCaptionsStyle: (style: CaptionStylePreset) => void;
  updateCaptionText: (id: string, text: string) => void;
  updateCaptionProps: (id: string, patch: Partial<KineticCaptionClip>) => void;
  moveCaptionTo: (id: string, newStartUs: number) => void;
  trimCaptionEdge: (id: string, edge: "left" | "right", newEdgeUs: number) => void;
  deleteCaption: (id: string) => void;

  // Shadow Draft
  stageShadowProposal: (proposal: ShadowDraftProposal) => void;
  setPreviewingShadow: (val: boolean) => void;
  commitShadowProposal: () => { ok: boolean; error?: string };
  discardShadowProposal: () => void;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  draft: createEmptyDraft(),
  past: [],
  future: [],
  luts: createBuiltInLuts(),
  shadowProposal: null,
  previewingShadow: false,
  aiDrawerOpen: false,

  currentTimeUs: 0,
  isPlaying: false,
  selection: null,
  leftTab: "media",
  inspectorTab: "basic",
  activeTool: "select",
  timelineZoom: 1,
  snapEnabled: true,
  rippleEnabled: false,
  compareSplitEnabled: false,
  compareSplitX: 0.5,
  formatPinned: false,
  statusNotice: null,

  getActiveDraft: () => {
    const s = get();
    return s.shadowProposal && s.previewingShadow ? s.shadowProposal.draft : s.draft;
  },

  setCurrentTimeUs: (us) => {
    const dur = get().getActiveDraft().durationUs;
    const clamped = Math.max(0, Math.min(dur, Math.round(us)));
    playbackClock.setTimeUs(clamped);
    set({ currentTimeUs: clamped });
  },

  setIsPlaying: (isPlaying) => {
    const s = get();
    if (isPlaying && s.getActiveDraft().durationUs <= 0) return;
    if (!isPlaying) {
      set({ isPlaying: false, currentTimeUs: playbackClock.getTimeUs() });
      return;
    }
    set({ isPlaying: true });
  },

  togglePlaying: () => {
    const s = get();
    if (!s.isPlaying && s.getActiveDraft().durationUs <= 0) {
      set({ statusNotice: "Add a video, photo, or song to play." });
      return;
    }
    s.setIsPlaying(!s.isPlaying);
  },

  setSelection: (selection) => set({ selection }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setActiveTool: (activeTool) => set({ activeTool }),
  setTimelineZoom: (z) => set({ timelineZoom: Math.max(0.5, Math.min(24, z)) }),
  toggleSnap: () => set((s) => ({ snapEnabled: !s.snapEnabled })),
  toggleRipple: () =>
    set((s) => {
      const nextRipple = !s.rippleEnabled;
      if (nextRipple) {
        const nextDraft = normalizeTimeline(cloneDraft(s.draft), true);
        nextDraft.revision = s.draft.revision + 1;
        return {
          rippleEnabled: true,
          draft: nextDraft,
          statusNotice: "Main Track Magnet ON: V1 clips snap together cleanly.",
        };
      }
      return {
        rippleEnabled: false,
        statusNotice: "Free Move ON: position clips anywhere on the timeline.",
      };
    }),
  setCompareSplitEnabled: (compareSplitEnabled) => set({ compareSplitEnabled }),
  setCompareSplitX: (x) => set({ compareSplitX: Math.max(0.05, Math.min(0.95, x)) }),
  toggleSwitch: (name) => get().commitDraftMutation((d) => ({ ...d, [name]: d[name] === false ? undefined : false }), false),
  setAiDrawerOpen: (aiDrawerOpen) => set({ aiDrawerOpen }),
  setStatusNotice: (statusNotice) => set({ statusNotice }),

  snapshotHistory: () => {
    set((s) => ({ past: [...s.past.slice(-39), cloneDraft(s.draft)], future: [] }));
  },

  commitDraftMutation: (mutator, recordHistory = true) => {
    set((s) => {
      const prev = cloneDraft(s.draft);
      const next = mutator(cloneDraft(s.draft));
      // The timeline would draw an endless project for ever, and it would be saved like that
      if (!Number.isFinite(next.durationUs)) return { statusNotice: "That change was not made: the edit would have no end." };
      next.revision = s.draft.revision + 1;
      const clampedPlayhead = Math.min(playbackClock.getTimeUs(), next.durationUs);
      playbackClock.setTimeUs(clampedPlayhead);
      return {
        draft: next,
        currentTimeUs: clampedPlayhead,
        isPlaying: next.durationUs <= 0 ? false : s.isPlaying,
        past: recordHistory ? [...s.past.slice(-39), prev] : s.past,
        future: recordHistory ? [] : s.future,
      };
    });
  },

  undo: () => {
    set((s) => {
      if (s.past.length === 0) return s;
      const previous = s.past[s.past.length - 1];
      const clamped = Math.min(playbackClock.getTimeUs(), previous.durationUs);
      playbackClock.setTimeUs(clamped);
      return {
        draft: previous,
        past: s.past.slice(0, -1),
        future: [cloneDraft(s.draft), ...s.future.slice(0, 39)],
        currentTimeUs: clamped,
        statusNotice: `Undo (rev #${previous.revision})`,
      };
    });
  },

  redo: () => {
    set((s) => {
      if (s.future.length === 0) return s;
      const next = s.future[0];
      const clamped = Math.min(playbackClock.getTimeUs(), next.durationUs);
      playbackClock.setTimeUs(clamped);
      return {
        draft: next,
        past: [...s.past, cloneDraft(s.draft)],
        future: s.future.slice(1),
        currentTimeUs: clamped,
        statusNotice: `Redo (rev #${next.revision})`,
      };
    });
  },

  setProjectName: (name) =>
    get().commitDraftMutation((d) => ({ ...d, name: name.trim() || "Untitled Project" }), false),

  openDraft: (draft, playheadUs = 0) => {
    const at = Math.max(0, Math.min(playheadUs, draft.durationUs));
    playbackClock.setTimeUs(at);
    set({ draft, past: [], future: [], currentTimeUs: at, isPlaying: false, selection: null, shadowProposal: null, previewingShadow: false, formatPinned: false });
  },

  loadDemoProject: (thumbs) => {
    const demo = { ...buildDemoDraft(thumbs), id: createEmptyDraft().id };
    playbackClock.setTimeUs(0);
    set((s) => ({
      past: [...s.past.slice(-39), cloneDraft(s.draft)],
      future: [],
      draft: demo,
      currentTimeUs: 0,
      isPlaying: false,
      selection: { type: "video", id: "seg-0" },
      shadowProposal: null,
      previewingShadow: false,
      formatPinned: false,
      statusNotice: "Loaded 3-clip demo sequence with 124 BPM beat track.",
    }));
  },

  loadCustomDraft: (nextDraft, notice) => {
    // Every load is a project of its own, so it never replaces an earlier saved copy
    const normalized = { ...normalizeTimeline(cloneDraft(nextDraft), false), id: createEmptyDraft().id };
    playbackClock.setTimeUs(0);
    set((s) => ({
      past: [...s.past.slice(-39), cloneDraft(s.draft)],
      future: [],
      draft: normalized,
      currentTimeUs: 0,
      isPlaying: false,
      selection: normalized.videoSegments[0]
        ? { type: "video", id: normalized.videoSegments[0].id }
        : null,
      shadowProposal: null,
      previewingShadow: false,
      formatPinned: false,
      statusNotice: notice ?? `Loaded "${normalized.name}".`,
    }));
  },

  clearTimeline: () => {
    playbackClock.setTimeUs(0);
    get().commitDraftMutation((d) => {
      d.videoSegments = [];
      d.audioSegments = [];
      d.activeAudioId = null;
      d.effects = [];
      d.stickers = [];
      d.captions = [];
      d.markers = [];
      return normalizeTimeline(d, false);
    });
    set({ selection: null, isPlaying: false, currentTimeUs: 0, statusNotice: "Cleared timeline." });
  },

  closeGaps: () => {
    get().commitDraftMutation((d) => normalizeTimeline(d, true));
    set({ statusNotice: "Closed all gaps on Main Track." });
  },

  setAspectRatio: (aspectRatio) => {
    set({ formatPinned: true });
    get().commitDraftMutation((d) => ({ ...d, aspectRatio }));
  },

  toggleTrackFlag: (track, flag) => {
    get().commitDraftMutation((d) => {
      d.trackControls[track] = {
        ...d.trackControls[track],
        [flag]: !d.trackControls[track][flag],
      };
      return d;
    }, false);
  },

  addMarkerAtPlayhead: (label) => {
    const t = playbackClock.getTimeUs();
    get().commitDraftMutation((d) => {
      d.markers.push({
        id: `mk-${Date.now()}`,
        timeUs: t,
        label: label || `M${d.markers.length + 1}`,
        color: "#fe1f20",
      });
      return d;
    });
    set({ statusNotice: "Added timeline marker (M)." });
  },

  deleteMarker: (id) => {
    get().commitDraftMutation((d) => ({
      ...d,
      markers: d.markers.filter((m) => m.id !== id),
    }));
  },

  addVideoMaterial: (mat, autoAddToTimeline = true, format) => {
    if (!Number.isFinite(mat.durationUs)) return set({ statusNotice: `"${mat.name}" was not added: it does not say how long it is.` });
    let addedSegId: string | null = null;
    let pinFormat = false;
    get().commitDraftMutation((d) => {
      if (format !== false && d.videoSegments.length === 0 && d.materials.videos.length === 0) {
        if (format && format !== "auto") {
          d.aspectRatio = format;
          pinFormat = true;
        } else if (!get().formatPinned) {
          d.aspectRatio = autoAspectRatio(mat.width, mat.height);
        }
      }
      d.materials.videos.push(mat);
      if (autoAddToTimeline) {
        const v1End = d.videoSegments
          .filter((s) => s.trackIndex === 0)
          .reduce((m, s) => Math.max(m, s.targetRange.startUs + s.targetRange.durationUs), 0);
        const clipDur = mat.durationUs;
        const segId = `seg-${Date.now()}-${Math.floor(Math.random() * 999)}`;
        addedSegId = segId;
        d.videoSegments.push({
          id: segId,
          materialId: mat.id,
          sourceRange: { startUs: 0, durationUs: clipDur },
          targetRange: { startUs: v1End, durationUs: clipDur },
          speed: 1,
          transitionIn: { kind: "none", durationUs: 0 },
          ...createDefaultSegmentFields(0),
        });
      }
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (pinFormat) set({ formatPinned: true });
    if (addedSegId) {
      set({ selection: { type: "video", id: addedSegId }, statusNotice: `Added "${mat.name}" to timeline.` });
    }
  },

  removeVideoMaterial: (materialId) => {
    get().commitDraftMutation((d) => {
      d.materials.videos = d.materials.videos.filter((v) => v.id !== materialId);
      d.videoSegments = d.videoSegments.filter((s) => s.materialId !== materialId);
      d.stickers = d.stickers.filter((s) => s.materialId !== materialId);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set((s) => ({
      selection:
        s.selection?.type === "video" &&
        !s.draft.videoSegments.some((seg) => seg.id === s.selection?.id)
          ? null
          : s.selection,
      statusNotice: "Deleted media from bin and timeline.",
    }));
  },

  appendVideoToTimeline: (materialId, trackIndex = 0) => {
    const tk: TrackKey = trackIndex === 1 ? "v2" : "v1";
    if (get().draft.trackControls[tk].locked) {
      set({ statusNotice: `${tk.toUpperCase()} track is locked.` });
      return;
    }
    let newSegId: string | null = null;
    get().commitDraftMutation((d) => {
      const mat = d.materials.videos.find((v) => v.id === materialId);
      if (!mat) return d;
      const startAt =
        trackIndex === 1
          ? playbackClock.getTimeUs()
          : d.videoSegments
              .filter((s) => s.trackIndex === 0)
              .reduce((m, s) => Math.max(m, s.targetRange.startUs + s.targetRange.durationUs), 0);
      const clipDur = trackIndex === 1 ? Math.min(mat.durationUs, 4 * US_PER_SEC) : mat.durationUs;
      newSegId = `seg-${Date.now()}-${Math.floor(Math.random() * 999)}`;
      d.videoSegments.push({
        id: newSegId,
        materialId: mat.id,
        sourceRange: { startUs: 0, durationUs: clipDur },
        targetRange: { startUs: startAt, durationUs: clipDur },
        speed: 1,
        transitionIn: { kind: "none", durationUs: 0 },
        ...createDefaultSegmentFields(trackIndex),
      });
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (newSegId) {
      set({
        selection: { type: "video", id: newSegId },
        statusNotice: trackIndex === 1 ? "Added PIP overlay to V2 track." : "Added clip to Main track.",
      });
    }
  },

  toggleSegmentTrack: (segmentId) => {
    get().commitDraftMutation((d) => {
      d.videoSegments = d.videoSegments.map((s) => {
        if (s.id !== segmentId) return s;
        const nextTrack: 0 | 1 = s.trackIndex === 0 ? 1 : 0;
        return {
          ...s,
          trackIndex: nextTrack,
          scale: nextTrack === 1 && s.scale === 1 ? 0.55 : nextTrack === 0 && s.scale === 0.55 ? 1 : s.scale,
          xOffset: nextTrack === 1 && s.xOffset === 0 ? 0.22 : nextTrack === 0 ? 0 : s.xOffset,
          yOffset: nextTrack === 1 && s.yOffset === 0 ? -0.18 : nextTrack === 0 ? 0 : s.yOffset,
        };
      });
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set({ statusNotice: "Switched clip between V1 Main and V2 Overlay (PIP)." });
  },

  insertFreezeFrame: (mat) => {
    const t = playbackClock.getTimeUs();
    let segId = "";
    get().commitDraftMutation((d) => {
      d.materials.videos.push(mat);
      const freezeDur = 3 * US_PER_SEC;
      segId = `seg-freeze-${Date.now()}`;
      d.videoSegments = d.videoSegments.map((s) =>
        s.trackIndex === 0 && s.targetRange.startUs >= t
          ? { ...s, targetRange: { ...s.targetRange, startUs: s.targetRange.startUs + freezeDur } }
          : s
      );
      const endOfPrev = d.videoSegments
        .filter((s) => s.trackIndex === 0 && s.targetRange.startUs < t)
        .reduce((m, s) => Math.max(m, s.targetRange.startUs + s.targetRange.durationUs), t);
      d.videoSegments.push({
        id: segId,
        materialId: mat.id,
        sourceRange: { startUs: 0, durationUs: freezeDur },
        targetRange: { startUs: endOfPrev, durationUs: freezeDur },
        speed: 1,
        transitionIn: { kind: "none", durationUs: 0 },
        ...createDefaultSegmentFields(0),
      });
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (segId) set({ selection: { type: "video", id: segId }, statusNotice: "Inserted 3s Freeze Frame." });
  },

  updateSegment: (segmentId, patch) => {
    get().commitDraftMutation(
      (d) => {
        d.videoSegments = d.videoSegments.map((s) => {
          if (s.id !== segmentId) return s;
          const next = { ...s, ...patch };
          if (typeof patch.speed === "number" && patch.speed > 0) {
            next.targetRange = {
              ...next.targetRange,
              durationUs: Math.max(250_000, Math.round(next.sourceRange.durationUs / patch.speed)),
            };
          }
          return next;
        });
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  moveSegmentTo: (segmentId, newStartUs) => {
    const cur = get().draft.videoSegments.find((s) => s.id === segmentId);
    if (!cur) return;
    const tk: TrackKey = cur.trackIndex === 1 ? "v2" : "v1";
    if (get().draft.trackControls[tk].locked) return;

    get().commitDraftMutation(
      (d) => {
        const idx = d.videoSegments.findIndex((s) => s.id === segmentId);
        if (idx < 0) return d;
        const moving = d.videoSegments[idx];
        const dur = moving.targetRange.durationUs;
        let desiredStart = Math.max(0, Math.round(newStartUs));

        const sameTrackOthers = d.videoSegments
          .filter((s) => s.id !== segmentId && s.trackIndex === moving.trackIndex)
          .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
        const otherTrackSegs = d.videoSegments.filter((s) => s.trackIndex !== moving.trackIndex);

        if (moving.trackIndex === 0 && get().rippleEnabled) {
          const center = desiredStart + dur * 0.5;
          let insertIdx = sameTrackOthers.length;
          for (let i = 0; i < sameTrackOthers.length; i++) {
            const oCenter =
              sameTrackOthers[i].targetRange.startUs + sameTrackOthers[i].targetRange.durationUs * 0.5;
            if (center < oCenter) {
              insertIdx = i;
              break;
            }
          }
          sameTrackOthers.splice(insertIdx, 0, moving);
          d.videoSegments = [...sameTrackOthers, ...otherTrackSegs];
          return normalizeTimeline(d, true);
        }

        const center = desiredStart + dur * 0.5;
        let overlap: VideoSegment | null = null;
        for (const o of sameTrackOthers) {
          if (desiredStart < o.targetRange.startUs + o.targetRange.durationUs && desiredStart + dur > o.targetRange.startUs) {
            overlap = o;
            break;
          }
        }
        if (overlap) {
          const oMid = overlap.targetRange.startUs + overlap.targetRange.durationUs * 0.5;
          desiredStart =
            center < oMid
              ? Math.max(0, overlap.targetRange.startUs - dur)
              : overlap.targetRange.startUs + overlap.targetRange.durationUs;
        }

        const updated: VideoSegment = { ...moving, targetRange: { startUs: desiredStart, durationUs: dur } };
        d.videoSegments = [...sameTrackOthers, updated, ...otherTrackSegs];
        return normalizeTimeline(d, false);
      },
      false
    );
  },

  trimSegmentEdge: (segmentId, edge, newEdgeUs) => {
    const cur = get().draft.videoSegments.find((s) => s.id === segmentId);
    if (!cur) return;
    const tk: TrackKey = cur.trackIndex === 1 ? "v2" : "v1";
    if (get().draft.trackControls[tk].locked) return;

    get().commitDraftMutation(
      (d) => {
        const sameTrack = d.videoSegments
          .filter((s) => s.trackIndex === cur.trackIndex)
          .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
        const otherTrack = d.videoSegments.filter((s) => s.trackIndex !== cur.trackIndex);

        const idx = sameTrack.findIndex((s) => s.id === segmentId);
        if (idx < 0) return d;
        const seg = sameTrack[idx];
        const mat = d.materials.videos.find((m) => m.id === seg.materialId);
        const isUnlimited = mat?.kind === "image" || mat?.kind === "demo-scene";
        const maxSrcDur = isUnlimited ? 120 * US_PER_SEC : mat?.durationUs ?? 60 * US_PER_SEC;
        const minDurUs = 250_000;

        const prevEnd =
          idx > 0 ? sameTrack[idx - 1].targetRange.startUs + sameTrack[idx - 1].targetRange.durationUs : 0;
        const nextStart =
          idx < sameTrack.length - 1 ? sameTrack[idx + 1].targetRange.startUs : Number.MAX_SAFE_INTEGER;

        const origStart = seg.targetRange.startUs;
        const origEnd = origStart + seg.targetRange.durationUs;
        const useRipple = seg.trackIndex === 0 && get().rippleEnabled;

        if (edge === "right") {
          const maxBySrc = origStart + Math.floor((maxSrcDur - seg.sourceRange.startUs) / Math.max(0.1, seg.speed));
          const maxRight = useRipple ? maxBySrc : Math.min(maxBySrc, nextStart);
          const clampedEnd = Math.max(origStart + minDurUs, Math.min(maxRight, Math.round(newEdgeUs)));
          const newDur = clampedEnd - origStart;
          sameTrack[idx] = {
            ...seg,
            sourceRange: { ...seg.sourceRange, durationUs: Math.max(minDurUs, Math.round(newDur * seg.speed)) },
            targetRange: { startUs: origStart, durationUs: newDur },
          };
        } else {
          const maxExtendLeft = Math.floor(seg.sourceRange.startUs / Math.max(0.1, seg.speed));
          const minLeft = Math.max(useRipple ? 0 : prevEnd, origStart - maxExtendLeft);
          const clampedStart = Math.max(minLeft, Math.min(origEnd - minDurUs, Math.round(newEdgeUs)));
          const deltaStart = clampedStart - origStart;
          const newDur = origEnd - clampedStart;
          sameTrack[idx] = {
            ...seg,
            sourceRange: {
              startUs: Math.max(0, seg.sourceRange.startUs + Math.round(deltaStart * seg.speed)),
              durationUs: Math.max(minDurUs, Math.round(newDur * seg.speed)),
            },
            targetRange: { startUs: clampedStart, durationUs: newDur },
          };
        }

        d.videoSegments = [...sameTrack, ...otherTrack];
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  splitSegmentAt: (segmentId, splitUs) => {
    const cur = get().draft.videoSegments.find((s) => s.id === segmentId);
    if (!cur) return;
    const tk: TrackKey = cur.trackIndex === 1 ? "v2" : "v1";
    if (get().draft.trackControls[tk].locked) {
      set({ statusNotice: `${tk.toUpperCase()} track is locked.` });
      return;
    }

    let rightId: string | null = null;
    let didSplit = false;
    get().commitDraftMutation((d) => {
      const idx = d.videoSegments.findIndex((s) => s.id === segmentId);
      if (idx < 0) return d;
      const seg = d.videoSegments[idx];
      const relUs = splitUs - seg.targetRange.startUs;
      if (relUs < 150_000 || relUs > seg.targetRange.durationUs - 150_000) return d;

      rightId = `seg-split-${Date.now()}-${Math.floor(Math.random() * 999)}`;
      d.videoSegments.splice(idx, 1, ...cutClip(seg, relUs, rightId));
      didSplit = true;
      return normalizeTimeline(d, get().rippleEnabled);
    });

    if (didSplit && rightId) set({ selection: { type: "video", id: rightId }, statusNotice: "Split clip." });
    else set({ statusNotice: "Move the playhead inside a clip to split it." });
  },

  splitAtPlayhead: () => {
    const s = get();
    const t = playbackClock.getTimeUs();
    // If an audio clip is selected and spans the playhead, split that audio clip
    if (s.selection?.type === "audio") {
      const selAud = s.draft.audioSegments.find(
        (a) =>
          a.id === s.selection?.id &&
          t > a.targetRange.startUs + 150_000 &&
          t < a.targetRange.startUs + a.targetRange.durationUs - 150_000
      );
      if (selAud) {
        s.splitAudioSegmentAt(selAud.id, t);
        return;
      }
    }
    // Prefer currently selected video clip if under playhead, otherwise any video clip under playhead
    const selSeg =
      s.selection?.type === "video"
        ? s.draft.videoSegments.find(
            (x) =>
              x.id === s.selection?.id &&
              t > x.targetRange.startUs + 150_000 &&
              t < x.targetRange.startUs + x.targetRange.durationUs - 150_000
          )
        : null;
    const seg =
      selSeg ??
      s.draft.videoSegments.find(
        (x) =>
          t > x.targetRange.startUs + 150_000 &&
          t < x.targetRange.startUs + x.targetRange.durationUs - 150_000
      );
    if (seg) {
      s.splitSegmentAt(seg.id, t);
      return;
    }
    // Fallback: split audio clip under playhead if no video clip is there
    const aud = s.draft.audioSegments.find(
      (a) =>
        t > a.targetRange.startUs + 150_000 &&
        t < a.targetRange.startUs + a.targetRange.durationUs - 150_000
    );
    if (aud) {
      s.splitAudioSegmentAt(aud.id, t);
      return;
    }
    set({ statusNotice: "Move the playhead inside a video or audio clip to split." });
  },

  trimLeftAtPlayhead: () => {
    const t = playbackClock.getTimeUs();
    const s = get();
    if (s.selection?.type === "audio") {
      const aud = s.draft.audioSegments.find(
        (a) =>
          a.id === s.selection?.id &&
          t > a.targetRange.startUs + 150_000 &&
          t < a.targetRange.startUs + a.targetRange.durationUs - 150_000
      );
      if (aud) {
        s.snapshotHistory();
        s.trimAudioSegmentEdge(aud.id, "left", t);
        set({ statusNotice: "Trimmed audio clip start to playhead." });
        return;
      }
    }
    const seg = s.draft.videoSegments.find(
      (x) => t > x.targetRange.startUs + 150_000 && t < x.targetRange.startUs + x.targetRange.durationUs - 150_000
    );
    if (!seg) {
      set({ statusNotice: "Place playhead inside a clip to trim left (Q)." });
      return;
    }
    s.snapshotHistory();
    s.trimSegmentEdge(seg.id, "left", t);
    set({ statusNotice: "Trimmed clip start to playhead." });
  },

  trimRightAtPlayhead: () => {
    const t = playbackClock.getTimeUs();
    const s = get();
    if (s.selection?.type === "audio") {
      const aud = s.draft.audioSegments.find(
        (a) =>
          a.id === s.selection?.id &&
          t > a.targetRange.startUs + 150_000 &&
          t < a.targetRange.startUs + a.targetRange.durationUs - 150_000
      );
      if (aud) {
        s.snapshotHistory();
        s.trimAudioSegmentEdge(aud.id, "right", t);
        set({ statusNotice: "Trimmed audio clip end to playhead." });
        return;
      }
    }
    const seg = s.draft.videoSegments.find(
      (x) => t > x.targetRange.startUs + 150_000 && t < x.targetRange.startUs + x.targetRange.durationUs - 150_000
    );
    if (!seg) {
      set({ statusNotice: "Place playhead inside a clip to trim right (W)." });
      return;
    }
    s.snapshotHistory();
    s.trimSegmentEdge(seg.id, "right", t);
    set({ statusNotice: "Trimmed clip end to playhead." });
  },

  duplicateSegment: (segmentId) => {
    let dupId: string | null = null;
    get().commitDraftMutation((d) => {
      const idx = d.videoSegments.findIndex((s) => s.id === segmentId);
      if (idx < 0) return d;
      const orig = d.videoSegments[idx];
      const copy = JSON.parse(JSON.stringify(orig)) as VideoSegment;
      dupId = `seg-dup-${Date.now()}`;
      copy.id = dupId;
      delete copy.cutIn;
      delete copy.cutOut;
      copy.targetRange.startUs = orig.targetRange.startUs + orig.targetRange.durationUs;
      d.videoSegments.splice(idx + 1, 0, copy);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (dupId) set({ selection: { type: "video", id: dupId }, statusNotice: "Duplicated clip." });
  },

  moveSegmentOrder: (segmentId, dir) => {
    get().commitDraftMutation((d) => {
      const targetSeg = d.videoSegments.find((s) => s.id === segmentId);
      if (!targetSeg) return d;
      const sameTrack = d.videoSegments
        .filter((s) => s.trackIndex === targetSeg.trackIndex)
        .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs);
      const otherTrack = d.videoSegments.filter((s) => s.trackIndex !== targetSeg.trackIndex);
      const idx = sameTrack.findIndex((s) => s.id === segmentId);
      const swap = idx + dir;
      if (idx < 0 || swap < 0 || swap >= sameTrack.length) return d;
      const tmp = sameTrack[idx];
      sameTrack[idx] = sameTrack[swap];
      sameTrack[swap] = tmp;
      let cursor = Math.min(sameTrack[0].targetRange.startUs, sameTrack[1]?.targetRange.startUs ?? 0);
      const packed = sameTrack.map((seg, i) => {
        const next: VideoSegment = {
          ...seg,
          targetRange: { startUs: cursor, durationUs: seg.targetRange.durationUs },
          transitionIn: i === 0 || seg.trackIndex === 1 ? { kind: "none", durationUs: 0 } : seg.transitionIn,
        };
        cursor += seg.targetRange.durationUs;
        return next;
      });
      d.videoSegments = [...packed, ...otherTrack];
      return normalizeTimeline(d, false);
    });
  },

  deleteSegment: (segmentId) => {
    const cur = get().draft.videoSegments.find((s) => s.id === segmentId);
    if (cur && get().draft.trackControls[cur.trackIndex === 1 ? "v2" : "v1"].locked) {
      set({ statusNotice: "Track is locked. Unlock it to delete clips." });
      return;
    }
    get().commitDraftMutation((d) => {
      d.videoSegments = d.videoSegments.filter((s) => s.id !== segmentId);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set((s) => ({
      selection:
        s.selection?.type === "video" && s.selection.id === segmentId
          ? s.draft.videoSegments[0]
            ? { type: "video", id: s.draft.videoSegments[0].id }
            : null
          : s.selection,
      statusNotice: "Deleted clip.",
    }));
  },

  deleteSelection: () => {
    const s = get();
    if (!s.selection) {
      set({ statusNotice: "Select a clip, overlay, sticker, effect, caption, or audio first." });
      return;
    }
    if (s.selection.type === "video") s.deleteSegment(s.selection.id);
    else if (s.selection.type === "effect") s.removeEffect(s.selection.id);
    else if (s.selection.type === "sticker") s.deleteSticker(s.selection.id);
    else if (s.selection.type === "caption") s.deleteCaption(s.selection.id);
    else if (s.selection.type === "audio") s.deleteAudioSegment(s.selection.id);
  },

  setSegmentTransition: (segmentId, kind, durationUs = 380_000) => {
    get().commitDraftMutation((d) => {
      d.videoSegments = d.videoSegments.map((s) =>
        s.id === segmentId
          ? { ...s, transitionIn: { kind, durationUs: kind === "none" ? 0 : durationUs } }
          : s
      );
      return d;
    });
  },

  applyTransitionToAll: (kind) => {
    get().commitDraftMutation((d) => {
      d.videoSegments = d.videoSegments.map((s, i) =>
        i === 0 || s.trackIndex !== 0
          ? s
          : { ...s, transitionIn: { kind, durationUs: kind === "none" ? 0 : 380_000 } }
      );
      return d;
    });
    set({ statusNotice: `Applied ${kind} transition to all cuts.` });
  },

  syncCutsToBeats: (transition = "whip-pan") => {
    const s = get();
    if (!s.draft.activeAudioId || s.draft.materials.videos.length === 0) {
      set({ statusNotice: "Add a video clip and an audio track to snap cuts to beats." });
      return;
    }
    get().commitDraftMutation((d) => normalizeTimeline(buildBeatSyncedSegments(d, transition), true));
    set({ statusNotice: `Snapped cuts to song beat grid (${transition}).` });
  },

  toggleKeyframeAtPlayhead: (segmentId) => {
    const t = playbackClock.getTimeUs();
    let msg = "";
    get().commitDraftMutation((d) => {
      d.videoSegments = d.videoSegments.map((s) => {
        if (s.id !== segmentId) return s;
        const offsetUs = Math.max(0, Math.min(s.targetRange.durationUs, t - s.targetRange.startUs));
        const existing = s.keyframes.find((k) => Math.abs(k.offsetUs - offsetUs) < 120_000);
        if (existing) {
          msg = "Removed keyframe at playhead.";
          return { ...s, keyframes: s.keyframes.filter((k) => k.id !== existing.id) };
        }
        msg = "Added transform keyframe at playhead.";
        return {
          ...s,
          keyframes: [
            ...s.keyframes,
            {
              id: `kf-${Date.now()}`,
              offsetUs,
              scale: s.scale,
              xOffset: s.xOffset,
              yOffset: s.yOffset,
              rotationDeg: s.rotationDeg,
              opacity: s.opacity,
            },
          ].sort((a, b) => a.offsetUs - b.offsetUs),
        };
      });
      return d;
    });
    if (msg) set({ statusNotice: msg });
  },

  moveKeyframe: (segmentId, keyId, offsetUs) =>
    get().commitDraftMutation(
      (d) => ({
        ...d,
        videoSegments: d.videoSegments.map((s) => {
          if (s.id !== segmentId) return s;
          const at = Math.round(Math.max(0, Math.min(s.targetRange.durationUs, offsetUs)));
          return { ...s, keyframes: s.keyframes.map((k) => (k.id === keyId ? { ...k, offsetUs: at } : k)).sort((a, b) => a.offsetUs - b.offsetUs) };
        }),
      }),
      false
    ),

  clearKeyframes: (segmentId) => {
    get().commitDraftMutation((d) => {
      d.videoSegments = d.videoSegments.map((s) =>
        s.id === segmentId ? { ...s, keyframes: [] } : s
      );
      return d;
    });
    set({ statusNotice: "Cleared all keyframes on clip." });
  },

  addAudioMaterial: (audio, startUs, explicitFormat) => {
    let segId = "";
    let pinFormat = false;
    get().commitDraftMutation((d) => {
      if (explicitFormat && d.videoSegments.length === 0 && d.materials.videos.length === 0 && d.audioSegments.length === 0) {
        d.aspectRatio = explicitFormat;
        pinFormat = true;
      }
      if (!d.materials.audios.some((a) => a.id === audio.id)) {
        d.materials.audios.push(audio);
      }
      if (!d.activeAudioId || audio.kind === "uploaded" || audio.kind === "demo-synth") {
        d.activeAudioId = audio.id;
      }
      const placeAt = startUs !== undefined ? Math.max(0, Math.round(startUs)) : playbackClock.getTimeUs();
      segId = `aud-seg-${Date.now()}-${Math.floor(Math.random() * 999)}`;
      const seg = createDefaultAudioSegment(segId, audio.id, audio.durationUs, placeAt);
      if (audio.kind === "sfx") {
        seg.fadeInUs = 0;
        seg.fadeOutUs = 50_000;
        seg.volume = 0.95;
      }
      d.audioSegments.push(seg);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (pinFormat) set({ formatPinned: true });
    set({
      selection: segId ? { type: "audio", id: segId } : null,
      statusNotice:
        audio.kind === "sfx"
          ? `Added SFX "${audio.name}" at playhead.`
          : `Added "${audio.name}" (${audio.beatMap.bpm} BPM).`,
    });
  },

  detachAudio: (segmentId, audio) => {
    let id = "";
    get().commitDraftMutation((d) => {
      const clip = d.videoSegments.find((s) => s.id === segmentId);
      if (!clip) return d;
      d.materials.audios.push(audio);
      d.activeAudioId ??= audio.id;
      const speed = Math.max(0.5, Math.min(2, clip.sourceRange.durationUs / clip.targetRange.durationUs));
      const durationUs = Math.min(clip.targetRange.durationUs, Math.round(clip.sourceRange.durationUs / speed));
      id = `aud-seg-${Date.now()}-${Math.floor(Math.random() * 999)}`;
      d.audioSegments.push({
        ...createDefaultAudioSegment(id, audio.id, durationUs, clip.targetRange.startUs),
        sourceRange: { startUs: clip.sourceRange.startUs, durationUs: Math.round(durationUs * speed) },
        speed,
        volume: clip.volume ?? 1,
        fadeInUs: 0,
        fadeOutUs: 0,
      });
      clip.muted = true;
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (id) set({ selection: { type: "audio", id }, statusNotice: "The clip's sound is now on the audio track." });
  },

  removeAudioMaterial: (audioId) => {
    get().commitDraftMutation((d) => {
      d.materials.audios = d.materials.audios.filter((a) => a.id !== audioId);
      d.audioSegments = d.audioSegments.filter((s) => s.materialId !== audioId);
      if (d.activeAudioId === audioId) d.activeAudioId = d.materials.audios[0]?.id ?? null;
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set({ selection: null, statusNotice: "Deleted audio from library and timeline." });
  },

  appendAudioToTimeline: (audioId, startUs) => {
    if (get().draft.trackControls.audio.locked) {
      set({ statusNotice: "Audio track is locked. Unlock it to add audio." });
      return;
    }
    let segId = "";
    get().commitDraftMutation((d) => {
      const mat = d.materials.audios.find((a) => a.id === audioId);
      if (!mat) return d;
      if (!d.activeAudioId) d.activeAudioId = mat.id;
      const placeAt =
        startUs !== undefined
          ? Math.max(0, Math.round(startUs))
          : playbackClock.getTimeUs();
      segId = `aud-seg-${Date.now()}-${Math.floor(Math.random() * 999)}`;
      const seg = createDefaultAudioSegment(segId, mat.id, mat.durationUs, placeAt);
      if (mat.kind === "sfx") {
        seg.fadeInUs = 0;
        seg.fadeOutUs = 50_000;
      }
      d.audioSegments.push(seg);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (segId) {
      set({ selection: { type: "audio", id: segId }, statusNotice: "Added audio clip to timeline." });
    }
  },

  updateAudioSegment: (segmentId, patch) => {
    if (get().draft.trackControls.audio.locked) return;
    get().commitDraftMutation((d) => {
      d.audioSegments = d.audioSegments.map((seg) => {
        if (seg.id !== segmentId) return seg;
        const next: AudioSegment = { ...seg, ...patch };
        if (patch.speed !== undefined) {
          const safeSpeed = Math.max(0.5, Math.min(2.0, patch.speed));
          next.speed = safeSpeed;
          next.targetRange = {
            startUs: seg.targetRange.startUs,
            durationUs: Math.max(200_000, Math.round(seg.sourceRange.durationUs / safeSpeed)),
          };
        }
        return next;
      });
      return normalizeTimeline(d, get().rippleEnabled);
    }, false);
  },

  moveAudioSegmentTo: (segmentId, newStartUs) => {
    if (get().draft.trackControls.audio.locked) return;
    get().commitDraftMutation((d) => {
      d.audioSegments = d.audioSegments.map((seg) =>
        seg.id === segmentId
          ? { ...seg, targetRange: { ...seg.targetRange, startUs: Math.max(0, Math.round(newStartUs)) } }
          : seg
      );
      return normalizeTimeline(d, get().rippleEnabled);
    }, false);
  },

  trimAudioSegmentEdge: (segmentId, edge, newEdgeUs) => {
    if (get().draft.trackControls.audio.locked) return;
    get().commitDraftMutation((d) => {
      d.audioSegments = d.audioSegments.map((seg) => {
        if (seg.id !== segmentId) return seg;
        const mat = d.materials.audios.find((m) => m.id === seg.materialId);
        const maxSourceUs = mat ? mat.durationUs : seg.sourceRange.startUs + seg.sourceRange.durationUs;
        const speed = Math.max(0.5, seg.speed || 1);
        const minTargetUs = 200_000;
        const oldStart = seg.targetRange.startUs;
        const oldEnd = oldStart + seg.targetRange.durationUs;

        if (edge === "left") {
          const minAllowedStart = Math.max(0, oldStart - Math.round(seg.sourceRange.startUs / speed));
          const clampedStart = Math.max(minAllowedStart, Math.min(oldEnd - minTargetUs, Math.round(newEdgeUs)));
          const deltaTarget = clampedStart - oldStart;
          const newSourceStart = Math.max(0, seg.sourceRange.startUs + Math.round(deltaTarget * speed));
          const newTargetDur = oldEnd - clampedStart;
          const newSourceDur = Math.max(100_000, Math.round(newTargetDur * speed));
          return {
            ...seg,
            sourceRange: { startUs: newSourceStart, durationUs: Math.min(maxSourceUs - newSourceStart, newSourceDur) },
            targetRange: { startUs: clampedStart, durationUs: newTargetDur },
          };
        } else {
          const maxTargetDur = Math.max(minTargetUs, Math.round((maxSourceUs - seg.sourceRange.startUs) / speed));
          const clampedEnd = Math.max(oldStart + minTargetUs, Math.min(oldStart + maxTargetDur, Math.round(newEdgeUs)));
          const newTargetDur = clampedEnd - oldStart;
          return {
            ...seg,
            sourceRange: { ...seg.sourceRange, durationUs: Math.min(maxSourceUs - seg.sourceRange.startUs, Math.round(newTargetDur * speed)) },
            targetRange: { startUs: oldStart, durationUs: newTargetDur },
          };
        }
      });
      return normalizeTimeline(d, get().rippleEnabled);
    }, false);
  },

  splitAudioSegmentAt: (segmentId, splitUs) => {
    if (get().draft.trackControls.audio.locked) {
      set({ statusNotice: "Audio track is locked. Unlock it to split." });
      return;
    }
    let rightId: string | null = null;
    let didSplit = false;
    get().commitDraftMutation((d) => {
      const idx = d.audioSegments.findIndex((s) => s.id === segmentId);
      if (idx < 0) return d;
      const seg = d.audioSegments[idx];
      const leftTargetDur = splitUs - seg.targetRange.startUs;
      const rightTargetDur = seg.targetRange.durationUs - leftTargetDur;
      if (leftTargetDur < 150_000 || rightTargetDur < 150_000) return d;

      const speed = Math.max(0.5, seg.speed || 1);
      const leftSrcDur = Math.round(leftTargetDur * speed);
      const rightSrcDur = Math.max(100_000, seg.sourceRange.durationUs - leftSrcDur);
      rightId = `aud-seg-${Date.now()}-${Math.floor(Math.random() * 999)}`;

      const leftSeg: AudioSegment = {
        ...seg,
        sourceRange: { startUs: seg.sourceRange.startUs, durationUs: leftSrcDur },
        targetRange: { startUs: seg.targetRange.startUs, durationUs: leftTargetDur },
        fadeOutUs: 0,
      };
      const rightSeg: AudioSegment = {
        ...seg,
        id: rightId,
        sourceRange: { startUs: seg.sourceRange.startUs + leftSrcDur, durationUs: rightSrcDur },
        targetRange: { startUs: splitUs, durationUs: rightTargetDur },
        fadeInUs: 0,
      };
      d.audioSegments.splice(idx, 1, leftSeg, rightSeg);
      didSplit = true;
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (didSplit && rightId) {
      set({ selection: { type: "audio", id: rightId }, statusNotice: "Split audio clip." });
    } else {
      set({ statusNotice: "Move the playhead inside the audio clip to split it." });
    }
  },

  duplicateAudioSegment: (segmentId) => {
    if (get().draft.trackControls.audio.locked) return;
    let dupId: string | null = null;
    get().commitDraftMutation((d) => {
      const orig = d.audioSegments.find((s) => s.id === segmentId);
      if (!orig) return d;
      dupId = `aud-dup-${Date.now()}`;
      const copy: AudioSegment = {
        ...orig,
        id: dupId,
        sourceRange: { ...orig.sourceRange },
        targetRange: {
          startUs: orig.targetRange.startUs + orig.targetRange.durationUs,
          durationUs: orig.targetRange.durationUs,
        },
      };
      d.audioSegments.push(copy);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    if (dupId) set({ selection: { type: "audio", id: dupId }, statusNotice: "Duplicated audio clip." });
  },

  deleteAudioSegment: (segmentId) => {
    if (get().draft.trackControls.audio.locked) {
      set({ statusNotice: "Audio track is locked. Unlock it to delete audio." });
      return;
    }
    get().commitDraftMutation((d) => {
      d.audioSegments = d.audioSegments.filter((s) => s.id !== segmentId);
      if (d.audioSegments.length === 0) d.activeAudioId = null;
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set((s) => ({
      selection:
        s.selection?.type === "audio" && s.selection.id === segmentId ? null : s.selection,
      statusNotice: "Deleted audio clip.",
    }));
  },

  setActiveAudio: (audioId) => {
    get().commitDraftMutation((d) => {
      d.activeAudioId = audioId;
      if (audioId === null) {
        d.audioSegments = [];
      } else if (!d.audioSegments.some((s) => s.materialId === audioId)) {
        const mat = d.materials.audios.find((a) => a.id === audioId);
        if (mat) {
          d.audioSegments.push(
            createDefaultAudioSegment(`aud-seg-${Date.now()}`, mat.id, mat.durationUs, 0)
          );
        }
      }
      return normalizeTimeline(d, get().rippleEnabled);
    });
  },

  setBeatGear: (gear) =>
    get().commitDraftMutation((d) => {
      d.materials.audios = d.materials.audios.map((a) =>
        a.id === d.activeAudioId ? { ...a, beatMap: { ...a.beatMap, gear } } : a
      );
      return d;
    }),

  correctBeats: (audioId, change, notice) => {
    const map = get().draft.materials.audios.find((a) => a.id === audioId)?.beatMap;
    if (!map) return set({ statusNotice: "That song is not in this project." });
    const beatMap = change(map);
    if (beatMap === map) return set({ statusNotice: "The beats stay as they are." });
    get().commitDraftMutation((d) => {
      d.materials.audios = d.materials.audios.map((a) => (a.id === audioId ? { ...a, beatMap } : a));
      return d;
    });
    set({ statusNotice: notice });
  },

  applySyncPlan: (plan) => {
    const { draft } = get();
    if (plan.draft.id !== draft.id || plan.draft.revision !== draft.revision) {
      return set({ statusNotice: "The edit changed since this plan was made. Make the plan again." });
    }
    set({ shadowProposal: null, previewingShadow: false, statusNotice: plan.summary });
    // What was learned about the media since the plan was made stays
    get().commitDraftMutation((d) => ({ ...plan.draft, materials: d.materials }));
  },

  updateAudioSettings: (patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, audioSettings: { ...d.audioSettings, ...patch } }),
      false
    ),

  updateColorGrade: (patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, colorGrade: { ...d.colorGrade, ...patch } }),
      false
    ),

  updateColorWheels: (patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, colorWheels: { ...d.colorWheels, ...patch } }),
      false
    ),

  updateHslChannel: (channel, patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, hsl: { ...d.hsl, [channel]: { ...d.hsl[channel], ...patch } } }),
      false
    ),

  updateChromaKey: (patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, chromaKey: { ...d.chromaKey, ...patch } }),
      false
    ),

  resetGrading: () =>
    get().commitDraftMutation((d) => ({
      ...d,
      colorGrade: createDefaultColorGrade(),
      colorWheels: createDefaultColorWheels(),
      hsl: createDefaultHsl(),
      chromaKey: createDefaultChromaKey(),
    })),

  registerLut: (lut) => set((s) => ({ luts: [...s.luts.filter((l) => l.id !== lut.id), lut] })),

  addCustomLut: (lut) => {
    // A table the edit names already was missing. It goes back where it was, not over the whole picture
    const back = !get().luts.some((l) => l.id === lut.id) && tableIds(get().draft).includes(lut.id);
    get().registerLut(lut);
    get().commitDraftMutation((d) => (back ? d : { ...d, colorGrade: { ...d.colorGrade, lutId: lut.id, lutIntensity: 0.85 } }), !back);
  },

  addEffect: (kind) => {
    if (get().draft.trackControls.effects.locked) {
      set({ statusNotice: "Effects track is locked." });
      return;
    }
    const meta = EFFECT_CATALOG.find((e) => e.kind === kind);
    if (!meta) return;
    let newId = "";
    const startAt = playbackClock.getTimeUs();
    get().commitDraftMutation((d) => {
      newId = `fx-${kind}-${Date.now()}`;
      const dur =
        kind === "beat-dip"
          ? 133_000 // A dip is a four-frame hit, not a sustained look
          : Math.max(3 * US_PER_SEC, Math.min(6 * US_PER_SEC, d.durationUs - startAt || 4 * US_PER_SEC));
      d.effects.push({
        id: newId,
        kind,
        name: meta.name,
        enabled: true,
        zOrder: 8100 + d.effects.length * 10,
        beatReactive: meta.defaultBeatReactive,
        intensity: meta.defaultIntensity,
        speed: meta.defaultSpeed,
        startUs: Math.max(0, startAt),
        durationUs: dur,
      });
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set({ selection: { type: "effect", id: newId }, statusNotice: `Added ${meta.name} effect.` });
  },

  updateEffect: (id, patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, effects: d.effects.map((e) => (e.id === id ? { ...e, ...patch } : e)) }),
      false
    ),

  moveEffectTo: (id, newStartUs) => {
    if (get().draft.trackControls.effects.locked) return;
    get().commitDraftMutation(
      (d) => {
        d.effects = d.effects.map((e) =>
          e.id === id ? { ...e, startUs: Math.max(0, Math.round(newStartUs)) } : e
        );
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  trimEffectEdge: (id, edge, newEdgeUs) => {
    if (get().draft.trackControls.effects.locked) return;
    get().commitDraftMutation(
      (d) => {
        d.effects = d.effects.map((e) => {
          if (e.id !== id) return e;
          const end = e.startUs + e.durationUs;
          if (edge === "right") return { ...e, durationUs: Math.max(300_000, Math.round(newEdgeUs) - e.startUs) };
          const clampedStart = Math.max(0, Math.min(end - 300_000, Math.round(newEdgeUs)));
          return { ...e, startUs: clampedStart, durationUs: end - clampedStart };
        });
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  removeEffect: (id) => {
    if (get().draft.trackControls.effects.locked) return;
    get().commitDraftMutation((d) => {
      d.effects = d.effects.filter((e) => e.id !== id);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set((s) => ({
      selection: s.selection?.type === "effect" && s.selection.id === id ? null : s.selection,
      statusNotice: "Deleted effect.",
    }));
  },

  reorderEffect: (id, dir) =>
    get().commitDraftMutation((d) => {
      const sorted = [...d.effects].sort((a, b) => a.zOrder - b.zOrder);
      const idx = sorted.findIndex((e) => e.id === id);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return d;
      const tmp = sorted[idx];
      sorted[idx] = sorted[swapIdx];
      sorted[swapIdx] = tmp;
      d.effects = sorted.map((fx, i) => ({ ...fx, zOrder: 8100 + i * 10 }));
      return d;
    }),

  addSticker: (kind) => {
    if (get().draft.trackControls.stickers.locked) {
      set({ statusNotice: "Stickers track is locked." });
      return;
    }
    const meta = STICKER_CATALOG.find((s) => s.kind === kind);
    if (!meta) return;
    const startUs = playbackClock.getTimeUs();
    const id = `st-${kind}-${Date.now()}`;
    get().commitDraftMutation((d) => {
      d.stickers.push({
        id,
        kind,
        name: meta.name,
        startUs,
        durationUs: Math.max(3 * US_PER_SEC, Math.min(6 * US_PER_SEC, d.durationUs - startUs || 4 * US_PER_SEC)),
        xPercent: meta.defaultX,
        yPercent: meta.defaultY,
        scale: meta.defaultScale,
        opacity: 1,
        labelText: meta.defaultLabel,
      });
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set({ selection: { type: "sticker", id }, statusNotice: `Added ${meta.name} overlay.` });
  },

  updateSticker: (id, patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, stickers: d.stickers.map((s) => (s.id === id ? { ...s, ...patch } : s)) }),
      false
    ),

  moveStickerTo: (id, newStartUs) => {
    if (get().draft.trackControls.stickers.locked) return;
    get().commitDraftMutation(
      (d) => {
        d.stickers = d.stickers.map((s) =>
          s.id === id ? { ...s, startUs: Math.max(0, Math.round(newStartUs)) } : s
        );
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  trimStickerEdge: (id, edge, newEdgeUs) => {
    if (get().draft.trackControls.stickers.locked) return;
    get().commitDraftMutation(
      (d) => {
        d.stickers = d.stickers.map((s) => {
          if (s.id !== id) return s;
          const end = s.startUs + s.durationUs;
          if (edge === "right") return { ...s, durationUs: Math.max(300_000, Math.round(newEdgeUs) - s.startUs) };
          const clampedStart = Math.max(0, Math.min(end - 300_000, Math.round(newEdgeUs)));
          return { ...s, startUs: clampedStart, durationUs: end - clampedStart };
        });
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  deleteSticker: (id) => {
    if (get().draft.trackControls.stickers.locked) return;
    get().commitDraftMutation((d) => {
      d.stickers = d.stickers.filter((s) => s.id !== id);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set((s) => ({
      selection: s.selection?.type === "sticker" && s.selection.id === id ? null : s.selection,
      statusNotice: "Deleted sticker.",
    }));
  },

  addCaptionAtPlayhead: (text = "YOUR KINETIC TITLE") => {
    if (get().draft.trackControls.text.locked) {
      set({ statusNotice: "Text track is locked." });
      return;
    }
    const startUs = playbackClock.getTimeUs();
    const durationUs = 3 * US_PER_SEC;
    const raw = text.trim().split(/\s+/).filter(Boolean);
    const wordDur = Math.floor(durationUs / Math.max(1, raw.length));
    const id = `cap-${Date.now()}`;
    get().commitDraftMutation((d) => {
      d.captions.push({
        id,
        startUs,
        durationUs,
        style: d.captions[0]?.style ?? "punch-yellow",
        yPercent: 82,
        fontSizePx: 42,
        words: raw.map((w, i) => ({
          text: w,
          startUs: startUs + i * wordDur,
          endUs: startUs + (i + 1) * wordDur,
        })),
      });
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set({ selection: { type: "caption", id }, statusNotice: "Added kinetic caption." });
  },

  setCaptionsStyle: (style) =>
    get().commitDraftMutation((d) => ({ ...d, captions: d.captions.map((c) => ({ ...c, style })) })),

  updateCaptionText: (id, text) =>
    get().commitDraftMutation((d) => {
      d.captions = d.captions.map((c) => {
        if (c.id !== id) return c;
        const raw = text.trim().split(/\s+/).filter(Boolean);
        if (raw.length === 0) return { ...c, words: [] };
        const wDur = Math.floor(c.durationUs / raw.length);
        return {
          ...c,
          words: raw.map((w, i) => ({
            text: w,
            startUs: c.startUs + i * wDur,
            endUs: c.startUs + (i + 1) * wDur,
            ...(c.words[i]?.accent ? { accent: true } : {}),
          })),
        };
      });
      return d;
    }),

  updateCaptionProps: (id, patch) =>
    get().commitDraftMutation(
      (d) => ({ ...d, captions: d.captions.map((c) => (c.id === id ? { ...c, ...patch } : c)) }),
      false
    ),

  moveCaptionTo: (id, newStartUs) => {
    if (get().draft.trackControls.text.locked) return;
    get().commitDraftMutation(
      (d) => {
        d.captions = d.captions.map((c) => {
          if (c.id !== id) return c;
          const clamped = Math.max(0, Math.round(newStartUs));
          const delta = clamped - c.startUs;
          return { ...c, startUs: clamped, words: c.words.map((w) => ({ ...w, startUs: w.startUs + delta, endUs: w.endUs + delta })) };
        });
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  trimCaptionEdge: (id, edge, newEdgeUs) => {
    if (get().draft.trackControls.text.locked) return;
    get().commitDraftMutation(
      (d) => {
        d.captions = d.captions.map((c) => {
          if (c.id !== id) return c;
          const end = c.startUs + c.durationUs;
          const nextStart = edge === "left" ? Math.max(0, Math.min(end - 400_000, Math.round(newEdgeUs))) : c.startUs;
          const nextDur = edge === "right" ? Math.max(400_000, Math.round(newEdgeUs) - c.startUs) : end - nextStart;
          const wDur = Math.floor(nextDur / Math.max(1, c.words.length));
          return {
            ...c,
            startUs: nextStart,
            durationUs: nextDur,
            words: c.words.map((w, i) => ({ ...w, startUs: nextStart + i * wDur, endUs: nextStart + (i + 1) * wDur })),
          };
        });
        return normalizeTimeline(d, get().rippleEnabled);
      },
      false
    );
  },

  deleteCaption: (id) => {
    if (get().draft.trackControls.text.locked) return;
    get().commitDraftMutation((d) => {
      d.captions = d.captions.filter((c) => c.id !== id);
      return normalizeTimeline(d, get().rippleEnabled);
    });
    set((s) => ({
      selection: s.selection?.type === "caption" && s.selection.id === id ? null : s.selection,
      statusNotice: "Deleted caption.",
    }));
  },

  stageShadowProposal: (proposal) =>
    set({
      shadowProposal: proposal,
      previewingShadow: true,
      statusNotice: "This is a preview. Apply it or discard it.",
    }),

  setPreviewingShadow: (previewingShadow) => set({ previewingShadow }),

  commitShadowProposal: () => {
    const s = get();
    if (!s.shadowProposal) return { ok: false, error: "No Shadow Draft is staged." };
    // Without steps to repeat, only the edit it was made from can take it
    if (!s.shadowProposal.ops.length && s.shadowProposal.baseRevision !== s.draft.revision) {
      const error = "The edit changed since this proposal was made. Make it again.";
      set({ statusNotice: error });
      return { ok: false, error };
    }
    const committed =
      s.shadowProposal.baseRevision === s.draft.revision
        ? cloneDraft(s.shadowProposal.draft)
        : applyEditOps(s.draft, s.shadowProposal.ops);
    // What was learned about the media since the proposal was made stays
    committed.materials = s.draft.materials;
    committed.revision = s.draft.revision + 1;
    set({
      past: [...s.past.slice(-39), cloneDraft(s.draft)],
      future: [],
      draft: normalizeTimeline(committed, s.rippleEnabled),
      shadowProposal: null,
      previewingShadow: false,
      statusNotice: `Committed AI Pilot plan to rev #${committed.revision}.`,
    });
    return { ok: true };
  },

  discardShadowProposal: () =>
    set({ shadowProposal: null, previewingShadow: false, statusNotice: "Discarded. Your timeline is unchanged." }),
}));
