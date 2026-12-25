"use client";

import {
  memo,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { TRANSITION_CATALOG } from "@/engine/catalog";
import { moveBeat, nearestBeat } from "@/engine/beatEdit";
import { resolveSpeedGraph, sampleSpeedGraph } from "@/engine/speedCurves";
import {
  formatTimecode,
  US_PER_SEC,
  type BeatMap,
  type TrackKey,
  type VideoSegment,
} from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { importMediaFiles } from "./fileImporter";
import { takeProjectFile } from "./projectStore";
import { Icon, type IconName } from "./icons";
import { mediaRuntime } from "./mediaRuntime";
import { playbackClock } from "./playbackClock";
import { correctSong, timelineBeatsUs } from "./timelineBeats";

interface ContextMenuState {
  x: number;
  y: number;
  kind: "video" | "audio";
  segmentId: string;
  trackIndex?: 0 | 1;
  muted?: boolean;
}

/** Velocity silhouette drawn across a clip; log scale so slow-motion holds stay visible */
function SpeedShape({ seg }: { seg: VideoSegment }) {
  const graph = resolveSpeedGraph(seg);
  if (!graph) return null;
  const ratio = seg.sourceRange.durationUs / Math.max(1, seg.targetRange.durationUs);
  const points = Array.from({ length: 41 }, (_, i) => {
    const speed = sampleSpeedGraph(graph, i / 40).rate * ratio;
    const y = 1 - (Math.log(Math.max(0.05, Math.min(8, speed))) - Math.log(0.05)) / Math.log(160);
    return `${i * 2.5},${(y * 100).toFixed(1)}`;
  }).join(" ");
  return (
    <svg data-speed-shape viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-0 w-full h-full">
      <polygon points={`0,100 ${points} 100,100`} fill="rgba(84,252,226,0.14)" />
      <polyline points={points} fill="none" stroke="#54fce2" strokeWidth={1.5} vectorEffect="non-scaling-stroke" opacity={0.75} />
    </svg>
  );
}

interface SongMarksProps {
  clipId: string;
  audioId: string;
  map: BeatMap;
  /** The part of the song that the clip plays */
  startUs: number;
  lengthUs: number;
  editable: boolean;
}

/** Beats closer together than this cannot be picked up one by one */
const MIN_BEAT_PX = 14;

const sameTimes = (a: number[] = [], b: number[] = []) => a.length === b.length && a.every((v, i) => v === b[i]);
const sectionValues = (map: BeatMap) => map.music?.sections.flatMap((s) => [s.startUs, s.endUs, s.energy]);

/** Every edit copies the whole project, so the marks are compared by what they say */
const sameMarks = (a: SongMarksProps, b: SongMarksProps) =>
  a.clipId === b.clipId && a.audioId === b.audioId && a.startUs === b.startUs && a.lengthUs === b.lengthUs && a.editable === b.editable &&
  a.map.bpm === b.map.bpm && a.map.dropUs === b.map.dropUs &&
  sameTimes(a.map.beatsUs, b.map.beatsUs) && sameTimes(a.map.downbeatsUs, b.map.downbeatsUs) &&
  sameTimes(a.map.music?.dropsUs, b.map.music?.dropsUs) && sameTimes(sectionValues(a.map), sectionValues(b.map));

/** What the song does, drawn over its clip: energy of the sections, beats, bars and drops. A beat can be dragged once there is room */
const SongMarks = memo(function SongMarks({ clipId, audioId, map, startUs, lengthUs, editable }: SongMarksProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [roomy, setRoomy] = useState(false);
  const [drag, setDrag] = useState<{ index: number; us: number } | null>(null);
  const beatUs = map.bpm > 0 ? (60 / map.bpm) * US_PER_SEC : 0;

  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setRoomy((el.clientWidth * beatUs) / lengthUs >= MIN_BEAT_PX));
    watch.observe(el);
    return () => watch.disconnect();
  }, [beatUs, lengthUs]);

  const endUs = startUs + lengthUs;
  const inside = (us: number) => us >= startUs && us <= endUs;
  const pct = (us: number) => ((us - startUs) / lengthUs) * 100;
  const lines = (times: number[]) => times.filter(inside).map((us) => `M${pct(us).toFixed(4)} 0V1`).join("");
  const bars = new Set(map.downbeatsUs);
  const beats = map.beatsUs.map((us, i) => (drag?.index === i ? drag.us : us));
  const isBar = (_: number, i: number) => bars.has(map.beatsUs[i]);
  const drops = (map.music?.dropsUs ?? map.beatsUs.filter((us) => Math.abs(us - map.dropUs) < 40_000)).filter(inside);

  const startBeatDrag = (e: PointerEvent<HTMLDivElement>, index: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const fromX = e.clientX;
    const fromUs = map.beatsUs[index];
    const usPerPx = lengthUs / Math.max(1, layerRef.current?.getBoundingClientRect().width ?? 1);
    const lowest = Math.max(startUs, (map.beatsUs[index - 1] ?? -1) + 1);
    const highest = Math.min(endUs, (map.beatsUs[index + 1] ?? Infinity) - 1);
    let toUs: number | null = null;

    const onMove = (ev: globalThis.PointerEvent) => {
      if (toUs === null && Math.abs(ev.clientX - fromX) < 3) return;
      toUs = Math.round(Math.max(lowest, Math.min(highest, fromUs + (ev.clientX - fromX) * usPerPx)));
      setDrag({ index, us: toUs });
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", stop);
      setDrag(null);
    };
    const onUp = () => {
      stop();
      const store = useEditorStore.getState();
      if (toUs !== null) {
        const us = toUs;
        void correctSong(audioId, (m) => moveBeat(m, nearestBeat(m, fromUs), us), "Moved a beat.");
        return;
      }
      // A click puts the playhead right on the beat
      const clip = store.getActiveDraft().audioSegments.find((s) => s.id === clipId);
      if (clip) store.setCurrentTimeUs(clip.targetRange.startUs + (fromUs - clip.sourceRange.startUs) / (clip.speed || 1));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", stop);
  };

  return (
    <div ref={layerRef} data-song-marks className="pointer-events-none absolute inset-0">
      {map.music?.sections
        .filter((s) => s.endUs > startUs && s.startUs < endUs)
        .map((s) => (
          <span
            key={s.startUs}
            data-section-energy={s.energy.toFixed(2)}
            style={{ left: `${pct(Math.max(startUs, s.startUs))}%`, width: `${pct(Math.min(endUs, s.endUs)) - pct(Math.max(startUs, s.startUs))}%`, opacity: 0.1 + 0.5 * s.energy }}
            className="absolute top-0 h-[3px] bg-ink border-r border-void"
          />
        ))}
      <svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" shapeRendering="crispEdges" className="absolute inset-0 w-full h-full">
        <path d={lines(beats.filter((us, i) => !isBar(us, i)))} stroke="currentColor" vectorEffect="non-scaling-stroke" className="text-muted/15" />
        <path d={lines(beats.filter(isBar))} stroke="currentColor" vectorEffect="non-scaling-stroke" className="text-ink/35" />
      </svg>
      {drops.map((us) => (
        <div key={us} title="Drop" data-song-drop={us} style={{ left: `${pct(us)}%` }} className="pointer-events-auto absolute top-0 bottom-0 w-1 -ml-0.5 bg-red-brand" />
      ))}
      {roomy &&
        editable &&
        beats.map(
          (us, i) =>
            inside(us) && (
              <div
                key={i}
                data-beat-handle={i}
                title="Drag to move this beat"
                onPointerDown={(e) => startBeatDrag(e, i)}
                style={{ left: `${pct(us)}%` }}
                className={`pointer-events-auto absolute bottom-0 h-3.5 w-2 -ml-1 rounded-xs cursor-ew-resize hover:bg-red-brand ${drag?.index === i ? "bg-red-brand" : "bg-ink/10"}`}
              />
            )
        )}
    </div>
  );
}, sameMarks);

const TOOL =
  "w-7 h-7 inline-flex items-center justify-center rounded text-muted enabled:hover:text-ink enabled:hover:bg-elevated disabled:opacity-35";
const RULE = "w-px h-4 mx-1.5 bg-hairline";

export function TimelinePanel() {
  const trackAreaRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);

  const [dragOverTimeline, setDragOverTimeline] = useState(false);
  const [areaWidth, setAreaWidth] = useState(1000);
  const [snapGuidePct, setSnapGuidePct] = useState<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  const draft = useEditorStore((s) =>
    s.shadowProposal && s.previewingShadow ? s.shadowProposal.draft : s.draft
  );
  const selection = useEditorStore((s) => s.selection);
  const activeTool = useEditorStore((s) => s.activeTool);
  const timelineZoom = useEditorStore((s) => s.timelineZoom);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const rippleEnabled = useEditorStore((s) => s.rippleEnabled);
  const pastCount = useEditorStore((s) => s.past.length);
  const futureCount = useEditorStore((s) => s.future.length);

  const setCurrentTimeUs = useEditorStore((s) => s.setCurrentTimeUs);
  const setSelection = useEditorStore((s) => s.setSelection);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const setTimelineZoom = useEditorStore((s) => s.setTimelineZoom);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const toggleRipple = useEditorStore((s) => s.toggleRipple);
  const closeGaps = useEditorStore((s) => s.closeGaps);
  const snapshotHistory = useEditorStore((s) => s.snapshotHistory);
  const appendVideoToTimeline = useEditorStore((s) => s.appendVideoToTimeline);
  const insertFreezeFrame = useEditorStore((s) => s.insertFreezeFrame);
  const moveSegmentTo = useEditorStore((s) => s.moveSegmentTo);
  const trimSegmentEdge = useEditorStore((s) => s.trimSegmentEdge);
  const toggleSegmentTrack = useEditorStore((s) => s.toggleSegmentTrack);
  const moveEffectTo = useEditorStore((s) => s.moveEffectTo);
  const trimEffectEdge = useEditorStore((s) => s.trimEffectEdge);
  const moveStickerTo = useEditorStore((s) => s.moveStickerTo);
  const trimStickerEdge = useEditorStore((s) => s.trimStickerEdge);
  const moveCaptionTo = useEditorStore((s) => s.moveCaptionTo);
  const trimCaptionEdge = useEditorStore((s) => s.trimCaptionEdge);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const splitSegmentAt = useEditorStore((s) => s.splitSegmentAt);
  const trimLeftAtPlayhead = useEditorStore((s) => s.trimLeftAtPlayhead);
  const trimRightAtPlayhead = useEditorStore((s) => s.trimRightAtPlayhead);
  const duplicateSegment = useEditorStore((s) => s.duplicateSegment);
  const moveSegmentOrder = useEditorStore((s) => s.moveSegmentOrder);
  const deleteSegment = useEditorStore((s) => s.deleteSegment);
  const deleteSelection = useEditorStore((s) => s.deleteSelection);
  const removeEffect = useEditorStore((s) => s.removeEffect);
  const deleteSticker = useEditorStore((s) => s.deleteSticker);
  const deleteCaption = useEditorStore((s) => s.deleteCaption);
  const moveAudioSegmentTo = useEditorStore((s) => s.moveAudioSegmentTo);
  const trimAudioSegmentEdge = useEditorStore((s) => s.trimAudioSegmentEdge);
  const splitAudioSegmentAt = useEditorStore((s) => s.splitAudioSegmentAt);
  const duplicateAudioSegment = useEditorStore((s) => s.duplicateAudioSegment);
  const deleteAudioSegment = useEditorStore((s) => s.deleteAudioSegment);
  const updateAudioSegment = useEditorStore((s) => s.updateAudioSegment);
  const syncCutsToBeats = useEditorStore((s) => s.syncCutsToBeats);
  const addMarkerAtPlayhead = useEditorStore((s) => s.addMarkerAtPlayhead);
  const deleteMarker = useEditorStore((s) => s.deleteMarker);
  const toggleTrackFlag = useEditorStore((s) => s.toggleTrackFlag);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);

  const v2Segments = draft.videoSegments.filter((s) => s.trackIndex === 1);
  const v1Segments = draft.videoSegments.filter((s) => s.trackIndex === 0);

  const isEmpty =
    draft.videoSegments.length === 0 &&
    draft.audioSegments.length === 0 &&
    draft.captions.length === 0 &&
    draft.stickers.length === 0 &&
    draft.effects.length === 0;

  useEffect(() => {
    const el = trackAreaRef.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setAreaWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, [isEmpty]);

  const displayDurationUs = Math.max(draft.durationUs + 3 * US_PER_SEC, 12 * US_PER_SEC);

  // Zero-re-render playhead needle subscription to playbackClock
  useEffect(() => {
    const syncNeedle = (us: number) => {
      if (playheadRef.current) {
        const pct = Math.max(0, Math.min(100, (us / displayDurationUs) * 100));
        playheadRef.current.style.left = `${pct}%`;
      }
    };
    syncNeedle(playbackClock.getTimeUs());
    return playbackClock.subscribe(syncNeedle);
  }, [displayDurationUs]);

  const clientXToUs = (clientX: number): number => {
    const el = trackAreaRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(ratio * displayDurationUs);
  };

  /** Snap a timestamp to playhead, 0s, markers, downbeats, or neighboring clip edges */
  const applyMagneticSnap = (
    rawUs: number,
    ignoreId: string,
    trackWidth: number
  ): { us: number; snappedPct: number | null } => {
    if (!useEditorStore.getState().snapEnabled) return { us: rawUs, snappedPct: null };
    const thresholdUs = Math.round((10 / Math.max(200, trackWidth)) * displayDurationUs);
    const targets: number[] = [0, playbackClock.getTimeUs()];
    const curDraft = useEditorStore.getState().draft;
    for (const seg of curDraft.videoSegments) {
      if (seg.id === ignoreId) continue;
      targets.push(seg.targetRange.startUs, seg.targetRange.startUs + seg.targetRange.durationUs);
    }
    for (const audSeg of curDraft.audioSegments) {
      if (audSeg.id === ignoreId) continue;
      targets.push(
        audSeg.targetRange.startUs,
        audSeg.targetRange.startUs + audSeg.targetRange.durationUs
      );
    }
    for (const mk of curDraft.markers) targets.push(mk.timeUs);
    // The song's own clip takes its bars along, so it cannot snap to them
    const isSong = curDraft.audioSegments.some((s) => s.id === ignoreId && s.materialId === curDraft.activeAudioId);
    if (!isSong) targets.push(...timelineBeatsUs(curDraft, "downbeats"));

    let best = rawUs;
    let bestDiff = thresholdUs + 1;
    let snapped = false;
    for (const t of targets) {
      const diff = Math.abs(t - rawUs);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = t;
        snapped = true;
      }
    }
    return {
      us: best,
      snappedPct: snapped ? (best / displayDurationUs) * 100 : null,
    };
  };

  const handleRulerDown = (e: PointerEvent<HTMLDivElement>) => {
    setCtxMenu(null);
    scrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setCurrentTimeUs(clientXToUs(e.clientX));
  };

  const handleRulerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    setCurrentTimeUs(clientXToUs(e.clientX));
  };

  const handleRulerUp = () => {
    scrubbingRef.current = false;
  };

  const isTrackLockedForKind = (
    kind: "video" | "effect" | "sticker" | "caption" | "audio",
    trackIndex?: 0 | 1
  ): boolean => {
    const tc = useEditorStore.getState().draft.trackControls;
    if (kind === "video") return trackIndex === 1 ? tc.v2.locked : tc.v1.locked;
    if (kind === "effect") return tc.effects.locked;
    if (kind === "sticker") return tc.stickers.locked;
    if (kind === "audio") return tc.audio.locked;
    return tc.text.locked;
  };

  /** Smoothly drag a video, audio, effect, sticker, or caption clip horizontally */
  const startClipDrag = (
    e: PointerEvent<HTMLDivElement>,
    kind: "video" | "effect" | "sticker" | "caption" | "audio",
    id: string,
    initialStartUs: number,
    trackIndex?: 0 | 1
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setCtxMenu(null);

    if (isTrackLockedForKind(kind, trackIndex)) {
      setSelection({ type: kind, id });
      return;
    }

    const startClientX = e.clientX;
    const trackWidth = trackAreaRef.current?.getBoundingClientRect().width || 800;

    if (activeTool === "blade") {
      if (kind === "video") {
        splitSegmentAt(id, clientXToUs(e.clientX));
        return;
      }
      if (kind === "audio") {
        splitAudioSegmentAt(id, clientXToUs(e.clientX));
        return;
      }
    }

    setSelection({ type: kind, id });
    let moved = false;
    let savedUndo = false;

    const onMove = (ev: globalThis.PointerEvent) => {
      const dx = ev.clientX - startClientX;
      if (!moved && Math.abs(dx) < 5) return;
      moved = true;
      if (!savedUndo) {
        snapshotHistory();
        savedUndo = true;
      }
      const deltaUs = Math.round((dx / Math.max(1, trackWidth)) * displayDurationUs);
      const rawStart = Math.max(0, initialStartUs + deltaUs);
      const { us, snappedPct } = applyMagneticSnap(rawStart, id, trackWidth);
      setSnapGuidePct(snappedPct);

      if (kind === "video") moveSegmentTo(id, us);
      else if (kind === "audio") moveAudioSegmentTo(id, us);
      else if (kind === "effect") moveEffectTo(id, us);
      else if (kind === "sticker") moveStickerTo(id, us);
      else moveCaptionTo(id, us);
    };

    const onUp = (ev: globalThis.PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setSnapGuidePct(null);
      if (!moved) {
        setCurrentTimeUs(clientXToUs(ev.clientX));
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** Smooth 1-to-1 Left/Right Edge Trimming (opposite edge stays pinned) */
  const startEdgeTrim = (
    e: PointerEvent<HTMLDivElement>,
    kind: "video" | "effect" | "sticker" | "caption" | "audio",
    id: string,
    edge: "left" | "right",
    trackIndex?: 0 | 1
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setCtxMenu(null);
    if (isTrackLockedForKind(kind, trackIndex)) return;

    setSelection({ type: kind, id });
    snapshotHistory();

    const trackWidth = trackAreaRef.current?.getBoundingClientRect().width || 800;

    const onMove = (ev: globalThis.PointerEvent) => {
      const rawUs = clientXToUs(ev.clientX);
      const { us, snappedPct } = applyMagneticSnap(rawUs, id, trackWidth);
      setSnapGuidePct(snappedPct);
      if (kind === "video") trimSegmentEdge(id, edge, us);
      else if (kind === "audio") trimAudioSegmentEdge(id, edge, us);
      else if (kind === "effect") trimEffectEdge(id, edge, us);
      else if (kind === "sticker") trimStickerEdge(id, edge, us);
      else trimCaptionEdge(id, edge, us);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setSnapGuidePct(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleFreezeFrame = async () => {
    const id = `freeze-${Date.now()}`;
    const snap = await mediaRuntime.captureFreezeFrame(id);
    if (!snap) return;
    insertFreezeFrame({
      id,
      name: `Freeze ${formatTimecode(playbackClock.getTimeUs(), draft.fps)}`,
      kind: "image",
      objectUrl: snap.objectUrl,
      thumbnailUrl: snap.thumbnailUrl,
      durationUs: 3 * US_PER_SEC,
      width: snap.width,
      height: snap.height,
      accentHex: "#373e51",
    });
  };

  const handleTimelineDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverTimeline(false);
    const matId = e.dataTransfer.getData("application/x-meno-material");
    if (matId) {
      appendVideoToTimeline(matId, 0);
      return;
    }
    if (e.dataTransfer.files.length > 0 && !takeProjectFile(e.dataTransfer.files)) {
      void importMediaFiles(e.dataTransfer.files, { autoAddToTimeline: true }).then(({ errors }) => {
        if (errors.length) useEditorStore.getState().setStatusNotice(errors.join(" | "));
      });
    }
  };

  const handleWheelZoom = (e: WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setTimelineZoom(timelineZoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    }
  };

  const renderTrackHeader = (
    trackKey: TrackKey,
    label: string,
    heightClass: string,
    bar: string,
    options?: { allowHide?: boolean; allowMute?: boolean }
  ) => {
    const state = draft.trackControls[trackKey];
    const flag = (which: "hidden" | "muted" | "locked", icon: IconName, does: string, name: string) => (
      <button
        type="button"
        aria-pressed={state[which]}
        aria-label={`Toggle ${name} ${label} track`}
        title={`${does} ${label}`}
        onClick={() => toggleTrackFlag(trackKey, which)}
        className={`w-5 h-6 inline-flex items-center justify-center rounded ${
          state[which] ? "text-red-text" : "text-muted/70 hover:text-ink"
        }`}
      >
        <Icon name={icon} className="w-3.5 h-3.5" />
      </button>
    );
    return (
      <div className={`${heightClass} pl-2 pr-1 flex items-center gap-1.5 border-b border-hairline`}>
        <span aria-hidden="true" className={`w-[3px] h-4 rounded-full shrink-0 ${bar}`} />
        <span className="flex-1 truncate text-[11px] font-medium text-ink">{label}</span>
        <span className="flex shrink-0">
          {options?.allowHide !== false &&
            flag("hidden", state.hidden ? "eyeOff" : "eye", state.hidden ? "Show" : "Hide", "hide")}
          {options?.allowMute && flag("muted", state.muted ? "soundOff" : "sound", state.muted ? "Unmute" : "Mute", "mute")}
          {flag("locked", state.locked ? "lock" : "unlock", state.locked ? "Unlock" : "Lock", "lock")}
        </span>
      </div>
    );
  };

  const renderVideoClip = (seg: VideoSegment, index: number, isPip: boolean) => {
    const mat = draft.materials.videos.find((v) => v.id === seg.materialId);
    const leftPct = (seg.targetRange.startUs / displayDurationUs) * 100;
    const widthPct = (seg.targetRange.durationUs / displayDurationUs) * 100;
    const isSelected = selection?.type === "video" && selection.id === seg.id;
    const trackLocked = isPip ? draft.trackControls.v2.locked : draft.trackControls.v1.locked;

    return (
      <div
        key={seg.id}
        data-start-us={seg.targetRange.startUs}
        data-duration-us={seg.targetRange.durationUs}
        data-transition={seg.transitionIn.kind}
        data-transition-us={seg.transitionIn.durationUs}
        data-mask={seg.mask?.kind ?? "none"}
        data-fade-in-us={seg.animIn === "fade-in" ? seg.animInUs : 0}
        data-fade-out-us={seg.animOut === "fade-out" ? seg.animOutUs : 0}
        role="button"
        tabIndex={0}
        aria-label={`${isPip ? "PIP overlay clip" : "Video clip"} ${mat?.name ?? index + 1}`}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) =>
          startClipDrag(e, "video", seg.id, seg.targetRange.startUs, seg.trackIndex)
        }
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setSelection({ type: "video", id: seg.id });
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setSelection({ type: "video", id: seg.id });
          setCtxMenu({
            x: e.clientX,
            y: e.clientY,
            kind: "video",
            segmentId: seg.id,
            trackIndex: seg.trackIndex,
          });
        }}
        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
        className={`@container group absolute top-1 bottom-1 rounded border overflow-hidden transition-colors ${
          trackLocked
            ? "cursor-not-allowed"
            : activeTool === "blade"
              ? "cursor-crosshair"
              : "cursor-grab active:cursor-grabbing"
        } ${
          isSelected
            ? "border-white ring-1 ring-white z-10"
            : isPip
              ? "border-overlay-edge/80 hover:border-overlay-edge"
              : "border-white/15 hover:border-white/40"
        } ${isPip ? "bg-overlay" : "bg-elevated"}`}
      >
        {mat?.thumbnailUrl && (
          <div
            className={`pointer-events-none absolute inset-0 bg-repeat-x bg-left ${isPip ? "opacity-35" : "opacity-75"}`}
            style={{
              backgroundImage: `url(${mat.thumbnailUrl})`,
              backgroundSize: "auto 100%",
            }}
          />
        )}

        <SpeedShape seg={seg} />

        {/* Left Trim Handle */}
        <div
          data-trim-handle="left"
          onPointerDown={(e) => startEdgeTrim(e, "video", seg.id, "left", seg.trackIndex)}
          title="Drag to trim clip start"
          className={`absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
            isSelected
              ? "bg-white text-void"
              : "text-white opacity-0 group-hover:opacity-100 group-hover:bg-black/50 hover:bg-white hover:text-void"
          }`}
        >
          <span className="w-0.5 h-5 bg-current rounded-full opacity-90" />
        </div>

        {/* Clip Body Label + Badges + Direct Delete x */}
        <div className={`relative z-10 h-full ${isSelected ? "px-3.5" : "px-1.5 group-hover:px-3.5"} flex flex-col justify-between py-1 pointer-events-none`}>
          <div className="flex items-center justify-between gap-1">
            <span className="min-w-0 shrink-[2] px-1 rounded-sm bg-black/65 text-[11px] font-medium text-ink truncate">
              {mat?.name ?? `Clip ${index + 1}`}
            </span>
            <div className="flex min-w-0 items-center gap-1 pointer-events-auto">
              {seg.transitionIn.kind !== "none" && !isPip && (
                <span
                  title={`Transition in: ${TRANSITION_CATALOG.find((t) => t.kind === seg.transitionIn.kind)?.name ?? seg.transitionIn.kind}`}
                  className="hidden @[120px]:block min-w-0 truncate text-[10px] px-1 rounded-sm bg-black/65 text-ink"
                >
                  {TRANSITION_CATALOG.find((t) => t.kind === seg.transitionIn.kind)?.name ?? seg.transitionIn.kind}
                </span>
              )}
              {seg.mask && seg.mask.kind !== "none" && (
                <span title={`Subject mask: ${seg.mask.kind}`} className="shrink-0 font-mono text-[9px] px-1 rounded bg-void/90 text-emerald-300">
                  {seg.mask.kind === "ai-matte" || seg.mask.kind === "dark-void-key" ? "ROTO" : "MASK"}
                </span>
              )}
              {seg.animIn !== "none" && (
                <span className="min-w-0 shrink-[8] truncate font-mono text-[9px] px-1 rounded bg-void/90 text-ink/85">
                  {seg.animIn}
                </span>
              )}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  deleteSegment(seg.id);
                }}
                aria-label={`Delete clip ${mat?.name ?? index + 1}`}
                title="Delete clip"
                className="hidden group-hover:flex group-focus-within:flex shrink-0 w-4 h-4 rounded-sm bg-black/75 text-white hover:bg-red-cta items-center justify-center"
              >
                <Icon name="close" className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1">
            <span className="px-1 rounded-sm bg-black/65 font-mono text-[10px] text-ink/90 truncate">
              {(seg.targetRange.durationUs / US_PER_SEC).toFixed(2)}s
              {seg.speedCurve !== "none"
                ? ` [${seg.speedCurve}]`
                : seg.speed !== 1
                  ? ` (${seg.speed.toFixed(1)}x)`
                  : ""}
              {seg.muted ? " [Muted]" : ""}
            </span>
            {seg.keyframes.length > 0 && (
              <span className="px-1 rounded-sm bg-black/65 font-mono text-[10px] text-amber-300">
                KF:{seg.keyframes.length}
              </span>
            )}
          </div>
        </div>

        {/* Golden Keyframe Diamonds along bottom edge */}
        {seg.keyframes.map((kf) => {
          const kfPct = Math.max(
            4,
            Math.min(96, (kf.offsetUs / Math.max(1, seg.targetRange.durationUs)) * 100)
          );
          return (
            <span
              key={kf.id}
              data-keyframe-diamond={kf.id}
              title={`Keyframe at ${(kf.offsetUs / US_PER_SEC).toFixed(2)}s`}
              style={{ left: `${kfPct}%` }}
              className="pointer-events-none absolute bottom-1 -ml-1 w-2 h-2 bg-amber-300 border border-void rotate-45 z-20"
            />
          );
        })}

        {/* Right Trim Handle */}
        <div
          data-trim-handle="right"
          onPointerDown={(e) => startEdgeTrim(e, "video", seg.id, "right", seg.trackIndex)}
          title="Drag to trim clip end"
          className={`absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
            isSelected
              ? "bg-white text-void"
              : "text-white opacity-0 group-hover:opacity-100 group-hover:bg-black/50 hover:bg-white hover:text-void"
          }`}
        >
          <span className="w-0.5 h-5 bg-current rounded-full opacity-90" />
        </div>
      </div>
    );
  };

  const song = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  // The first beat of every bar, thinned out when they would touch
  const bars = timelineBeatsUs(draft, "downbeats").filter((us) => us <= displayDurationUs);
  const barStep = Math.max(1, Math.ceil(bars.length / (60 * Math.max(1, timelineZoom))));
  const barTimes = bars.filter((_, i) => i % barStep === 0);

  const selectedName = (() => {
    if (!selection) return "";
    const { type, id } = selection;
    if (type === "video") {
      const seg = draft.videoSegments.find((s) => s.id === id);
      return draft.materials.videos.find((v) => v.id === seg?.materialId)?.name ?? "";
    }
    if (type === "audio") {
      const seg = draft.audioSegments.find((s) => s.id === id);
      return draft.materials.audios.find((a) => a.id === seg?.materialId)?.name ?? "";
    }
    if (type === "effect") return draft.effects.find((f) => f.id === id)?.name ?? "";
    if (type === "sticker") return draft.stickers.find((t) => t.id === id)?.name ?? "";
    return draft.captions.find((c) => c.id === id)?.words.map((w) => w.text).join(" ") ?? "";
  })();

  const totalSecs = Math.ceil(displayDurationUs / US_PER_SEC);
  const tickStep = [1, 2, 5, 10, 15, 30, 60, 120].find((step) => (step / Math.max(1, totalSecs)) * areaWidth >= 60) ?? 300;
  const rulerTicks: number[] = [];
  for (let s = 0; s <= totalSecs; s += tickStep) rulerTicks.push(s);

  return (
    <section
      aria-label="Timeline"
      onClick={() => setCtxMenu(null)}
      onWheel={handleWheelZoom}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOverTimeline(true);
      }}
      onDragLeave={() => setDragOverTimeline(false)}
      onDrop={handleTimelineDrop}
      className={`bg-surface border-t shrink-0 flex flex-col transition-colors ${
        dragOverTimeline ? "border-red-brand" : "border-hairline"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 py-1.5 border-b border-hairline">
        <div className="flex flex-wrap items-center gap-0.5">
          <button
            type="button"
            onClick={() => setActiveTool("select")}
            aria-pressed={activeTool === "select"}
            aria-label="Select tool"
            title="Select, move and trim (V)"
            className={`${TOOL} ${activeTool === "select" ? "bg-elevated text-ink" : ""}`}
          >
            <Icon name="select" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool("blade")}
            aria-pressed={activeTool === "blade"}
            aria-label="Blade tool"
            title="Blade: click a clip to cut it there (B)"
            className={`${TOOL} ${activeTool === "blade" ? "bg-red-cta text-white hover:bg-red-cta hover:text-white" : ""}`}
          >
            <Icon name="blade" />
          </button>
          <span aria-hidden="true" className={RULE} />
          <button type="button" disabled={pastCount === 0} onClick={undo} aria-label="Undo" title="Undo (Ctrl+Z)" className={TOOL}>
            <Icon name="undo" />
          </button>
          <button type="button" disabled={futureCount === 0} onClick={redo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)" className={TOOL}>
            <Icon name="redo" />
          </button>
          <span aria-hidden="true" className={RULE} />
          <button type="button" onClick={splitAtPlayhead} aria-label="Split" title="Split at the playhead (S or Ctrl+B)" className={TOOL}>
            <Icon name="split" />
          </button>
          <button type="button" onClick={trimLeftAtPlayhead} aria-label="Trim left" title="Trim the start to the playhead (Q)" className={`${TOOL} max-sm:hidden`}>
            <Icon name="trimLeft" />
          </button>
          <button type="button" onClick={trimRightAtPlayhead} aria-label="Trim right" title="Trim the end to the playhead (W)" className={`${TOOL} max-sm:hidden`}>
            <Icon name="trimRight" />
          </button>
          <button
            type="button"
            disabled={selection?.type !== "video" && selection?.type !== "audio"}
            onClick={() => {
              if (selection?.type === "video") duplicateSegment(selection.id);
              else if (selection?.type === "audio") duplicateAudioSegment(selection.id);
            }}
            aria-label="Duplicate"
            title="Duplicate the selected clip (Ctrl+D)"
            className={`${TOOL} max-md:hidden`}
          >
            <Icon name="copy" />
          </button>
          <button
            type="button"
            disabled={draft.videoSegments.length === 0}
            onClick={() => void handleFreezeFrame()}
            aria-label="Freeze"
            title="Freeze this frame for 3 seconds"
            className={`${TOOL} max-lg:hidden`}
          >
            <Icon name="freeze" />
          </button>
          <button type="button" onClick={() => addMarkerAtPlayhead()} aria-label="Marker" title="Marker at the playhead (M)" className={TOOL}>
            <Icon name="marker" />
          </button>
          <button
            type="button"
            disabled={!selection}
            onClick={deleteSelection}
            aria-label="Delete"
            title="Delete the selected item (Delete)"
            className={`${TOOL} enabled:hover:bg-red-cta enabled:hover:text-white`}
          >
            <Icon name="trash" />
          </button>
          <button
            type="button"
            onClick={() => syncCutsToBeats("whip-pan")}
            title="Move the cuts onto the beats of the song"
            className="ml-2 h-7 px-3 inline-flex items-center gap-1.5 rounded-full border border-red-brand/50 bg-red-brand/10 text-[11px] font-semibold text-ink hover:bg-red-cta transition-colors"
          >
            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-red-brand" />
            Beat Snap
          </button>
          <span className="hidden xl:block ml-2 max-w-72 truncate font-mono text-[11px] text-muted">
            {activeTool === "blade" ? "Blade" : "Select"}
            {selectedName && ` · ${selectedName}`}
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          {!rippleEnabled && v1Segments.length > 1 && (
            <button type="button" onClick={closeGaps} aria-label="Close gaps" title="Close all empty gaps between clips" className={`${TOOL} max-xl:hidden`}>
              <Icon name="gaps" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleSnap}
            aria-pressed={snapEnabled}
            aria-label="Snap"
            title={`Snap to clips, beats, markers and the playhead: ${snapEnabled ? "on" : "off"}`}
            className={`${TOOL} ${snapEnabled ? "bg-elevated text-ink" : ""}`}
          >
            <Icon name="magnet" />
          </button>
          <button
            type="button"
            onClick={toggleRipple}
            aria-pressed={rippleEnabled}
            aria-label="Keep clips together"
            title={rippleEnabled ? "Clips stay together, gaps close by themselves. Click for free placement" : "Clips stay where you put them. Click to keep them together"}
            className={`${TOOL} ${rippleEnabled ? "bg-elevated text-ink" : ""}`}
          >
            <Icon name="ripple" />
          </button>
          <span aria-hidden="true" className={RULE} />
          <button type="button" onClick={() => setTimelineZoom(timelineZoom / 1.25)} aria-label="Zoom out timeline" className={TOOL}>
            <Icon name="minus" className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={-1}
            max={Math.log2(24)}
            step="any"
            value={Math.log2(timelineZoom)}
            onChange={(e) => setTimelineZoom(2 ** parseFloat(e.target.value))}
            aria-label="Timeline zoom level"
            className="w-16 sm:w-24 studio-range"
          />
          <button type="button" onClick={() => setTimelineZoom(timelineZoom * 1.25)} aria-label="Zoom in timeline" className={TOOL}>
            <Icon name="plus" className="w-3.5 h-3.5" />
          </button>
          <span className="hidden sm:block w-11 text-right font-mono text-[11px] text-muted tabular-nums">{Math.round(timelineZoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setTimelineZoom(1)}
            title="Show the whole edit"
            className="ml-1.5 h-7 px-2.5 rounded bg-field text-[11px] font-semibold text-ink hover:bg-elevated"
          >
            Fit
          </button>
        </div>
      </div>

      {/* Empty Timeline State */}
      {isEmpty ? (
        <div className={`relative h-44 p-3 bg-rail space-y-2 ${dragOverTimeline ? "ring-2 ring-inset ring-red-brand" : ""}`}>
          {[["h-7", "bg-caption/60", "8%", "24%"], ["h-14", "bg-field", "0%", "62%"], ["h-10", "bg-sound/70", "0%", "82%"]].map(([height, colour, left, width]) => (
            <div key={colour} aria-hidden="true" className={`${height} rounded-md bg-surface/50`}>
              <div className={`h-full rounded-md ${colour}`} style={{ marginLeft: left, width }} />
            </div>
          ))}
          <p className="absolute inset-0 flex items-center justify-center text-xs text-ink">
            <span className="px-3 py-1.5 rounded-full bg-elevated">Drop clips or a song here to start</span>
          </p>
        </div>
      ) : (
        <div className="flex overflow-x-auto bg-rail max-h-72 lg:max-h-[40vh] overflow-y-auto">
          <div className="w-32 sm:w-40 shrink-0 border-r border-hairline bg-surface select-none">
            <div className="h-8 px-2 flex items-center justify-between border-b border-hairline font-mono text-[10px] text-muted">
              <span>{song ? `${Math.round(song.beatMap.bpm)} BPM` : "No song"}</span>
              <span>{draft.fps} fps</span>
            </div>
            {draft.captions.length > 0 && renderTrackHeader("text", "Captions", "h-10", "bg-caption-edge")}
            {draft.stickers.length > 0 && renderTrackHeader("stickers", "Stickers", "h-10", "bg-sticker-edge")}
            {v2Segments.length > 0 && renderTrackHeader("v2", "Overlay", "h-12", "bg-overlay-edge", { allowMute: true })}
            {draft.effects.length > 0 && renderTrackHeader("effects", "Effects", "h-10", "bg-fx-edge")}
            {renderTrackHeader("v1", "Main", "h-[72px]", "bg-white", { allowMute: true })}
            {renderTrackHeader("audio", "Audio", "h-14", "bg-sound-edge", { allowHide: false, allowMute: true })}
          </div>

          {/* Scrollable & Zoomable Tracks */}
          <div className="flex-1 overflow-x-auto">
            <div
              ref={trackAreaRef}
              style={{ width: `${Math.round(timelineZoom * 100)}%`, minWidth: "100%" }}
              className={`relative select-none ${activeTool === "blade" ? "cursor-crosshair" : ""}`}
            >
              {/* Scrub Ruler + Clickable Timeline Markers */}
              <div
                onPointerDown={handleRulerDown}
                onPointerMove={handleRulerMove}
                onPointerUp={handleRulerUp}
                className="relative h-8 border-b border-hairline cursor-ew-resize"
              >
                {rulerTicks.map((sec) => {
                  const leftPct = (sec / Math.max(1, displayDurationUs / US_PER_SEC)) * 100;
                  if (leftPct > 100) return null;
                  return (
                    <div
                      key={sec}
                      className="absolute top-0 bottom-0 border-l border-hairline pl-1.5 pt-0.5 font-mono text-[10px] text-muted"
                      style={{ left: `${leftPct}%` }}
                    >
                      {formatTimecode(sec * US_PER_SEC, draft.fps).slice(0, 5)}
                    </div>
                  );
                })}

                {barTimes.map((us) => (
                  <span
                    key={us}
                    aria-hidden="true"
                    className="pointer-events-none absolute bottom-1 w-1 h-1 -ml-0.5 rounded-full bg-red-brand"
                    style={{ left: `${(us / displayDurationUs) * 100}%` }}
                  />
                ))}

                {/* Marker Flags */}
                {draft.effects
                  .filter((fx) => fx.kind === "beat-dip" && fx.enabled)
                  .map((fx) => (
                    <button
                      type="button"
                      key={fx.id}
                      data-beat-dip
                      data-start-us={fx.startUs}
                      data-duration-us={fx.durationUs}
                      aria-label={`Beat dip at ${(fx.startUs / US_PER_SEC).toFixed(2)} seconds`}
                      title={`Beat dip at ${(fx.startUs / US_PER_SEC).toFixed(2)}s`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelection({ type: "effect", id: fx.id });
                      }}
                      onClick={() => setSelection({ type: "effect", id: fx.id })}
                      className={`absolute bottom-0 h-2.5 border-t-2 ${selection?.id === fx.id ? "bg-red-brand border-white" : "bg-black border-amber-300"}`}
                      style={{
                        left: `${(fx.startUs / displayDurationUs) * 100}%`,
                        width: `max(5px, ${(fx.durationUs / displayDurationUs) * 100}%)`,
                      }}
                    />
                  ))}
                {draft.markers.map((mk) => {
                  const leftPct = Math.max(0, Math.min(99, (mk.timeUs / displayDurationUs) * 100));
                  return (
                    <div
                      key={mk.id}
                      data-timeline-marker={mk.id}
                      style={{ left: `${leftPct}%` }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCurrentTimeUs(mk.timeUs);
                      }}
                      title={`${mk.label} (${formatTimecode(mk.timeUs, draft.fps)})`}
                      className="absolute top-0.5 z-20 -ml-1.5 flex items-center gap-0.5 px-1 py-0.5 rounded-xs bg-red-cta text-white font-mono text-[9px] leading-none cursor-pointer shadow"
                    >
                      <span>{mk.label}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteMarker(mk.id);
                        }}
                        aria-label={`Delete marker ${mk.label}`}
                        className="ml-0.5 text-white/80 hover:text-white"
                      >
                        x
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* TEXT / CAPTIONS TRACK */}
              {draft.captions.length > 0 && (
                <div
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setSelection(null);
                  }}
                  className={`relative h-10 border-b border-hairline transition-opacity ${
                    draft.trackControls.text.hidden ? "opacity-40" : ""
                  }`}
                >
                  {draft.captions.map((cap) => {
                    const leftPct = (cap.startUs / displayDurationUs) * 100;
                    const widthPct = (cap.durationUs / displayDurationUs) * 100;
                    const sel = selection?.type === "caption" && selection.id === cap.id;
                    return (
                      <div
                        key={cap.id}
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => startClipDrag(e, "caption", cap.id, cap.startUs)}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`@container group absolute top-1 bottom-1 px-3 flex items-center justify-between gap-1 rounded border text-[11px] font-medium ${
                          draft.trackControls.text.locked
                            ? "cursor-not-allowed"
                            : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-white ring-1 ring-white bg-caption text-white z-10"
                            : "border-caption-edge/70 bg-caption text-ink hover:border-caption-edge"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "caption", cap.id, "left")}
                          className="absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize hover:bg-white/70"
                        />
                        <span className="min-w-0 flex-1 truncate pointer-events-none">
                          {cap.words.map((w) => w.text).join(" ")}
                        </span>
                        <span className="hidden @[100px]:block @[100px]:group-hover:hidden ml-1 shrink-0 font-mono text-[10px] text-ink/70 pointer-events-none">{(cap.durationUs / US_PER_SEC).toFixed(1)}s</span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCaption(cap.id);
                          }}
                          aria-label="Delete caption"
                          className="hidden group-hover:block group-focus-within:block relative z-10 ml-1 text-ink/70 hover:text-white"
                        >
                          <Icon name="close" className="w-3 h-3" />
                        </button>
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "caption", cap.id, "right")}
                          className="absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize hover:bg-white/70"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* STICKERS TRACK */}
              {draft.stickers.length > 0 && (
                <div
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setSelection(null);
                  }}
                  className={`relative h-10 border-b border-hairline transition-opacity ${
                    draft.trackControls.stickers.hidden ? "opacity-40" : ""
                  }`}
                >
                  {draft.stickers.map((st) => {
                    const leftPct = (st.startUs / displayDurationUs) * 100;
                    const widthPct = (st.durationUs / displayDurationUs) * 100;
                    const sel = selection?.type === "sticker" && selection.id === st.id;
                    return (
                      <div
                        key={st.id}
                        data-sticker={st.kind}
                        data-start-us={st.startUs}
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => startClipDrag(e, "sticker", st.id, st.startUs)}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`@container group absolute top-1 bottom-1 px-3 flex items-center justify-between gap-1 rounded border text-[11px] font-medium ${
                          draft.trackControls.stickers.locked
                            ? "cursor-not-allowed"
                            : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-white ring-1 ring-white bg-sticker text-white z-10"
                            : "border-sticker-edge/70 bg-sticker text-ink hover:border-sticker-edge"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "sticker", st.id, "left")}
                          className="absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize hover:bg-white/70"
                        />
                        <span className="min-w-0 flex-1 truncate pointer-events-none">{st.name}</span>
                        <span className="hidden @[100px]:block @[100px]:group-hover:hidden ml-1 shrink-0 font-mono text-[10px] text-ink/70 pointer-events-none">{(st.durationUs / US_PER_SEC).toFixed(1)}s</span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSticker(st.id);
                          }}
                          aria-label={`Delete sticker ${st.name}`}
                          className="hidden group-hover:block group-focus-within:block relative z-10 ml-1 text-ink/70 hover:text-white"
                        >
                          <Icon name="close" className="w-3 h-3" />
                        </button>
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "sticker", st.id, "right")}
                          className="absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize hover:bg-white/70"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* V2 PIP OVERLAY TRACK */}
              {v2Segments.length > 0 && (
                <div
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setSelection(null);
                  }}
                  className={`relative h-12 border-b border-hairline transition-opacity ${
                    draft.trackControls.v2.hidden ? "opacity-40" : ""
                  }`}
                >
                  {v2Segments.map((seg, i) => renderVideoClip(seg, i, true))}
                </div>
              )}

              {/* EFFECTS TRACK */}
              {draft.effects.length > 0 && (
                <div
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setSelection(null);
                  }}
                  className={`relative h-10 border-b border-hairline transition-opacity ${
                    draft.trackControls.effects.hidden ? "opacity-40" : ""
                  }`}
                >
                  {draft.effects.filter((fx) => fx.kind !== "beat-dip").map((fx) => {
                    const leftPct = (fx.startUs / displayDurationUs) * 100;
                    const widthPct = (fx.durationUs / displayDurationUs) * 100;
                    const sel = selection?.type === "effect" && selection.id === fx.id;
                    return (
                      <div
                        key={fx.id}
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => startClipDrag(e, "effect", fx.id, fx.startUs)}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`@container group absolute top-1 bottom-1 rounded border flex items-center justify-between px-3 text-[11px] font-medium ${
                          draft.trackControls.effects.locked
                            ? "cursor-not-allowed"
                            : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-white ring-1 ring-white bg-fx text-white z-10"
                            : "border-fx-edge/70 bg-fx text-ink hover:border-fx-edge"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "effect", fx.id, "left")}
                          className="absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize hover:bg-white/70"
                        />
                        <span className="min-w-0 flex-1 truncate pointer-events-none">
                          {fx.name}
                          {fx.beatReactive ? " [Beat]" : ""}
                        </span>
                        <span className="hidden @[100px]:block @[100px]:group-hover:hidden ml-1 shrink-0 font-mono text-[10px] text-ink/70 pointer-events-none">{(fx.durationUs / US_PER_SEC).toFixed(1)}s</span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeEffect(fx.id);
                          }}
                          aria-label={`Delete effect ${fx.name}`}
                          className="hidden group-hover:block group-focus-within:block relative z-10 ml-1 text-ink/70 hover:text-white"
                        >
                          <Icon name="close" className="w-3 h-3" />
                        </button>
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "effect", fx.id, "right")}
                          className="absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize hover:bg-white/70"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* V1 MAIN VIDEO TRACK */}
              <div
                onClick={(e) => {
                  if (e.target === e.currentTarget) setSelection(null);
                }}
                className={`relative h-[72px] border-b border-hairline transition-opacity ${
                  draft.trackControls.v1.hidden ? "opacity-40" : ""
                }`}
              >
                {v1Segments.map((seg, i) => renderVideoClip(seg, i, false))}
                {draft.effects
                  .filter((fx) => fx.kind === "beat-dip" && fx.enabled)
                  .map((fx) => (
                    <span
                      key={fx.id}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 z-30 bg-black/80 border-x border-amber-300/60"
                      style={{
                        left: `${(fx.startUs / displayDurationUs) * 100}%`,
                        width: `max(2px, ${(fx.durationUs / displayDurationUs) * 100}%)`,
                      }}
                    />
                  ))}
              </div>

              {/* AUDIO TRACK: Multi-Clip Drag, Trim, Split, Sliced Waveform, Fade Ramps & Beat Ticks */}
              <div
                onClick={(e) => {
                  if (e.target === e.currentTarget) setSelection(null);
                }}
                className={`relative h-14 overflow-hidden transition-opacity ${
                  draft.trackControls.audio.muted ? "opacity-40" : ""
                }`}
              >
                {draft.audioSegments.length > 0 ? (
                  draft.audioSegments.map((audSeg, idx) => {
                    const mat = draft.materials.audios.find((a) => a.id === audSeg.materialId);
                    const leftPct = (audSeg.targetRange.startUs / displayDurationUs) * 100;
                    const widthPct = (audSeg.targetRange.durationUs / displayDurationUs) * 100;
                    const sel = selection?.type === "audio" && selection.id === audSeg.id;
                    const locked = draft.trackControls.audio.locked;

                    // Slice waveform peaks to match trimmed sourceRange
                    const peaks = mat?.beatMap.waveformPeaks ?? [];
                    const totalMatDur = Math.max(1, mat?.durationUs ?? audSeg.sourceRange.durationUs);
                    const startIdx = Math.floor(
                      (audSeg.sourceRange.startUs / totalMatDur) * peaks.length
                    );
                    const endIdx = Math.max(
                      startIdx + 4,
                      Math.min(
                        peaks.length,
                        Math.ceil(
                          ((audSeg.sourceRange.startUs + audSeg.sourceRange.durationUs) /
                            totalMatDur) *
                            peaks.length
                        )
                      )
                    );
                    const visiblePeaks = peaks.slice(startIdx, endIdx);
                    const fadeInPct = Math.min(
                      45,
                      (audSeg.fadeInUs / Math.max(1, audSeg.targetRange.durationUs)) * 100
                    );
                    const fadeOutPct = Math.min(
                      45,
                      (audSeg.fadeOutUs / Math.max(1, audSeg.targetRange.durationUs)) * 100
                    );

                    return (
                      <div
                        key={audSeg.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`Audio clip ${mat?.name ?? idx + 1}`}
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) =>
                          startClipDrag(e, "audio", audSeg.id, audSeg.targetRange.startUs)
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelection({ type: "audio", id: audSeg.id });
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelection({ type: "audio", id: audSeg.id });
                          setCtxMenu({
                            x: e.clientX,
                            y: e.clientY,
                            kind: "audio",
                            segmentId: audSeg.id,
                            muted: audSeg.muted,
                          });
                        }}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`@container group absolute top-1 bottom-1 rounded border overflow-hidden transition-colors ${
                          locked
                            ? "cursor-not-allowed"
                            : activeTool === "blade"
                              ? "cursor-crosshair"
                              : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-white ring-1 ring-white bg-sound z-10"
                            : "border-sound-edge/50 bg-sound hover:border-sound-edge"
                        } ${audSeg.muted ? "opacity-50" : ""}`}
                      >
                        {/* Sliced Waveform Bars */}
                        <div className="pointer-events-none absolute inset-0 flex items-center gap-px px-3 opacity-80">
                          {visiblePeaks.map((pk, pIdx) => (
                            <div
                              key={pIdx}
                              className={`flex-1 rounded-xs ${
                                mat?.kind === "sfx" ? "bg-amber-400/70" : "bg-sound-edge/55"
                              }`}
                              style={{ height: `${Math.max(8, Math.round(pk * 78))}%` }}
                            />
                          ))}
                        </div>

                        {/* Sections, beats and drops inside the trimmed source range */}
                        {mat && mat.kind !== "sfx" && (
                          <SongMarks
                            clipId={audSeg.id}
                            audioId={mat.id}
                            map={mat.beatMap}
                            startUs={audSeg.sourceRange.startUs}
                            lengthUs={Math.max(1, audSeg.sourceRange.durationUs)}
                            editable={!locked && activeTool === "select"}
                          />
                        )}

                        {/* Visual Fade In & Fade Out Curtains */}
                        {fadeInPct > 1 && (
                          <div
                            style={{ width: `${fadeInPct}%` }}
                            className="pointer-events-none absolute top-0 bottom-0 left-0 bg-gradient-to-r from-void/85 to-transparent"
                          />
                        )}
                        {fadeOutPct > 1 && (
                          <div
                            style={{ width: `${fadeOutPct}%` }}
                            className="pointer-events-none absolute top-0 bottom-0 right-0 bg-gradient-to-l from-void/85 to-transparent"
                          />
                        )}

                        {/* Left Audio Trim Handle */}
                        <div
                          data-audio-trim-handle="left"
                          onPointerDown={(e) => startEdgeTrim(e, "audio", audSeg.id, "left")}
                          title="Drag to trim audio start"
                          className={`absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
                            sel
                              ? "bg-white text-void"
                              : "text-white opacity-0 group-hover:opacity-100 group-hover:bg-black/50 hover:bg-white hover:text-void"
                          }`}
                        >
                          <span className="w-0.5 h-4 bg-current rounded-full opacity-90" />
                        </div>

                        {/* Label + Badges + Direct Delete x */}
                        <div className={`relative z-10 h-full ${sel ? "px-3.5" : "px-1.5 group-hover:px-3.5"} py-1 flex flex-col justify-between pointer-events-none`}>
                          <div className="flex items-center justify-between gap-1">
                            <span className="px-1 rounded-sm bg-black/65 text-[11px] font-medium text-ink truncate">
                              {mat?.name ?? `Audio ${idx + 1}`}
                            </span>
                            <button
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteAudioSegment(audSeg.id);
                              }}
                              aria-label={`Delete audio clip ${mat?.name ?? idx + 1}`}
                              title="Delete audio clip"
                              className="pointer-events-auto hidden group-hover:flex group-focus-within:flex w-4 h-4 rounded-sm bg-black/75 text-white hover:bg-red-cta items-center justify-center shrink-0"
                            >
                              <Icon name="close" className="w-2.5 h-2.5" />
                            </button>
                          </div>
                          <span className="w-fit max-w-full px-1 rounded-sm bg-black/65 font-mono text-[10px] text-ink/90 truncate">
                            {(audSeg.targetRange.durationUs / US_PER_SEC).toFixed(2)}s
                            {audSeg.speed !== 1 ? ` (${audSeg.speed.toFixed(1)}x)` : ""}
                            {audSeg.pitchSemitones !== 0
                              ? ` [${audSeg.pitchSemitones > 0 ? "+" : ""}${audSeg.pitchSemitones}st]`
                              : ""}
                            {audSeg.voiceEffect !== "none" ? ` [${audSeg.voiceEffect}]` : ""}
                            {audSeg.muted ? " [Muted]" : ""}
                          </span>
                        </div>

                        {/* Right Audio Trim Handle */}
                        <div
                          data-audio-trim-handle="right"
                          onPointerDown={(e) => startEdgeTrim(e, "audio", audSeg.id, "right")}
                          title="Drag to trim audio end"
                          className={`absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
                            sel
                              ? "bg-white text-void"
                              : "text-white opacity-0 group-hover:opacity-100 group-hover:bg-black/50 hover:bg-white hover:text-void"
                          }`}
                        >
                          <span className="w-0.5 h-4 bg-current rounded-full opacity-90" />
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="h-full flex items-center px-3 text-[11px] text-muted/70">
                    Drop an audio file here or open the Audio tab for songs, SFX, and voiceover.
                  </div>
                )}
              </div>

              {/* Magnetic Snap Guide Line */}
              {snapGuidePct !== null && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-px bg-ink/80 z-25"
                  style={{ left: `${snapGuidePct}%` }}
                />
              )}

              {/* Zero-Jank Crimson Playhead Needle */}
              <div
                ref={playheadRef}
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-red-brand z-30"
                style={{ left: "0%" }}
              >
                <div className="w-2.5 h-3 -ml-[4.5px] rounded-b-full rounded-t-xs bg-red-brand" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Right-Click Clip Context Menu (Video & Audio) */}
      {ctxMenu && (
        <div
          role="menu"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 190),
            top: Math.max(8, ctxMenu.y - 170),
          }}
          className="fixed z-50 w-48 rounded-lg border border-hairline bg-surface shadow-xl py-1 text-xs"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              splitAtPlayhead();
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-ink hover:bg-elevated"
          >
            Split at Playhead (S)
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (ctxMenu.kind === "audio") duplicateAudioSegment(ctxMenu.segmentId);
              else duplicateSegment(ctxMenu.segmentId);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-ink hover:bg-elevated"
          >
            Duplicate Clip
          </button>
          {ctxMenu.kind === "video" ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  toggleSegmentTrack(ctxMenu.segmentId);
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left text-ink hover:bg-elevated"
              >
                {ctxMenu.trackIndex === 0 ? "Move to Overlay" : "Move to Main"}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  moveSegmentOrder(ctxMenu.segmentId, -1);
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left text-ink hover:bg-elevated"
              >
                Move Left
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  moveSegmentOrder(ctxMenu.segmentId, 1);
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left text-ink hover:bg-elevated"
              >
                Move Right
              </button>
            </>
          ) : (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                updateAudioSegment(ctxMenu.segmentId, { muted: !ctxMenu.muted });
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-ink hover:bg-elevated"
            >
              {ctxMenu.muted ? "Unmute Audio Clip" : "Mute Audio Clip"}
            </button>
          )}
          <div className="my-1 border-t border-hairline" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (ctxMenu.kind === "audio") deleteAudioSegment(ctxMenu.segmentId);
              else deleteSegment(ctxMenu.segmentId);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-red-text hover:bg-red-cta hover:text-white"
          >
            Delete Clip (Del)
          </button>
        </div>
      )}
    </section>
  );
}
