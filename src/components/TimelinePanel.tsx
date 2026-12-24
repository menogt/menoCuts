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
import { importMediaFiles, triggerLoadDemoProject } from "./fileImporter";
import { mayLeave, takeProjectFile } from "./projectStore";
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

export function TimelinePanel() {
  const trackAreaRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);

  const [dragOverTimeline, setDragOverTimeline] = useState(false);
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
    options?: { allowHide?: boolean; allowMute?: boolean; accent?: boolean }
  ) => {
    const state = draft.trackControls[trackKey];
    return (
      <div
        className={`${heightClass} px-2 flex flex-col justify-center gap-1 border-b border-hairline`}
      >
        <div className="flex items-center justify-between gap-1">
          <span
            className={`truncate font-mono text-[10px] ${
              options?.accent ? "text-ink font-semibold" : "text-muted"
            }`}
          >
            {label}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {options?.allowHide !== false && (
            <button
              type="button"
              aria-pressed={state.hidden}
              aria-label={`Toggle hide ${label} track`}
              title={state.hidden ? `Show ${label}` : `Hide ${label}`}
              onClick={() => toggleTrackFlag(trackKey, "hidden")}
              className={`px-1 py-0.5 rounded text-[9px] font-mono border leading-none ${
                state.hidden
                  ? "border-red-brand bg-red-cta text-white"
                  : "border-hairline bg-surface text-muted hover:text-ink"
              }`}
            >
              H
            </button>
          )}
          {options?.allowMute && (
            <button
              type="button"
              aria-pressed={state.muted}
              aria-label={`Toggle mute ${label} track`}
              title={state.muted ? `Unmute ${label}` : `Mute ${label}`}
              onClick={() => toggleTrackFlag(trackKey, "muted")}
              className={`px-1 py-0.5 rounded text-[9px] font-mono border leading-none ${
                state.muted
                  ? "border-red-brand bg-red-cta text-white"
                  : "border-hairline bg-surface text-muted hover:text-ink"
              }`}
            >
              M
            </button>
          )}
          <button
            type="button"
            aria-pressed={state.locked}
            aria-label={`Toggle lock ${label} track`}
            title={state.locked ? `Unlock ${label}` : `Lock ${label}`}
            onClick={() => toggleTrackFlag(trackKey, "locked")}
            className={`px-1 py-0.5 rounded text-[9px] font-mono border leading-none ${
              state.locked
                ? "border-red-brand bg-elevated text-red-text"
                : "border-hairline bg-surface text-muted hover:text-ink"
            }`}
          >
            L
          </button>
        </div>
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
        className={`group absolute top-1 bottom-1 rounded-sm border overflow-hidden transition-colors ${
          trackLocked
            ? "cursor-not-allowed"
            : activeTool === "blade"
              ? "cursor-crosshair"
              : "cursor-grab active:cursor-grabbing"
        } ${
          isSelected
            ? "border-red-brand bg-elevated z-10"
            : isPip
              ? "border-slate-brand/80 bg-void hover:border-muted/80"
              : "border-hairline bg-void hover:border-muted/70"
        }`}
      >
        {mat?.thumbnailUrl && (
          <div
            className="pointer-events-none absolute inset-0 opacity-35 bg-repeat-x bg-center"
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
          className={`absolute top-0 bottom-0 left-0 w-3 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
            isSelected
              ? "bg-red-brand text-white"
              : "bg-slate-brand/60 text-ink/70 hover:bg-red-brand hover:text-white"
          }`}
        >
          <span className="w-0.5 h-5 bg-current rounded-full opacity-90" />
        </div>

        {/* Clip Body Label + Badges + Direct Delete x */}
        <div className="relative z-10 h-full px-4 flex flex-col justify-between py-1 pointer-events-none">
          <div className="flex items-center justify-between gap-1">
            <span className="min-w-0 shrink-[2] text-[11px] font-medium text-ink truncate drop-shadow">
              {isPip ? "[PIP] " : ""}
              {mat?.name ?? `Clip ${index + 1}`}
            </span>
            <div className="flex min-w-0 items-center gap-1 pointer-events-auto">
              {seg.transitionIn.kind !== "none" && !isPip && (
                <span
                  title={`Transition in: ${TRANSITION_CATALOG.find((t) => t.kind === seg.transitionIn.kind)?.name ?? seg.transitionIn.kind}`}
                  className="min-w-0 truncate font-mono text-[9px] uppercase px-1 rounded bg-void/90 text-red-text"
                >
                  {seg.transitionIn.kind}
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
                className="shrink-0 w-4 h-4 rounded bg-void/90 text-[10px] font-mono text-muted hover:text-white hover:bg-red-cta flex items-center justify-center"
              >
                x
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1">
            <span className="font-mono text-[9px] text-muted truncate">
              {(seg.targetRange.durationUs / US_PER_SEC).toFixed(2)}s
              {seg.speedCurve !== "none"
                ? ` [${seg.speedCurve}]`
                : seg.speed !== 1
                  ? ` (${seg.speed.toFixed(1)}x)`
                  : ""}
              {seg.muted ? " [Muted]" : ""}
            </span>
            {seg.keyframes.length > 0 && (
              <span className="font-mono text-[9px] text-amber-300">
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
          className={`absolute top-0 bottom-0 right-0 w-3 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
            isSelected
              ? "bg-red-brand text-white"
              : "bg-slate-brand/60 text-ink/70 hover:bg-red-brand hover:text-white"
          }`}
        >
          <span className="w-0.5 h-5 bg-current rounded-full opacity-90" />
        </div>
      </div>
    );
  };

  const totalSecs = Math.ceil(displayDurationUs / US_PER_SEC);
  const tickStep = totalSecs > 45 ? 5 : totalSecs > 20 ? 2 : 1;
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
      {/* CapCut-Style Timeline Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-hairline bg-void">
        {/* Left Editing Tools */}
        <div className="flex flex-wrap items-center gap-1">
          <div className="flex items-center rounded border border-hairline bg-surface p-0.5 mr-1">
            <button
              type="button"
              onClick={() => setActiveTool("select")}
              aria-pressed={activeTool === "select"}
              title="Select / Move / Trim Tool (V)"
              className={`px-2 py-1 text-[11px] rounded-sm font-medium ${
                activeTool === "select" ? "bg-elevated text-ink" : "text-muted hover:text-ink"
              }`}
            >
              Select (V)
            </button>
            <button
              type="button"
              onClick={() => setActiveTool("blade")}
              aria-pressed={activeTool === "blade"}
              title="Blade Split Tool (B): click anywhere on a clip to split"
              className={`px-2 py-1 text-[11px] rounded-sm font-medium ${
                activeTool === "blade" ? "bg-red-cta text-white" : "text-muted hover:text-ink"
              }`}
            >
              Blade (B)
            </button>
          </div>

          <button
            type="button"
            disabled={pastCount === 0}
            onClick={undo}
            title="Undo (Ctrl+Z)"
            className="px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink disabled:opacity-35"
          >
            Undo
          </button>
          <button
            type="button"
            disabled={futureCount === 0}
            onClick={redo}
            title="Redo (Ctrl+Shift+Z)"
            className="px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink disabled:opacity-35 mr-1"
          >
            Redo
          </button>

          <button
            type="button"
            onClick={splitAtPlayhead}
            title="Split clip at playhead (S or Ctrl+B)"
            className="px-2.5 py-1 rounded border border-hairline bg-surface text-xs text-ink hover:border-muted"
          >
            Split (S)
          </button>
          <button
            type="button"
            onClick={trimLeftAtPlayhead}
            title="Trim clip start to playhead (Q)"
            className="hidden sm:inline-block px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink"
          >
            Trim L (Q)
          </button>
          <button
            type="button"
            onClick={trimRightAtPlayhead}
            title="Trim clip end to playhead (W)"
            className="hidden sm:inline-block px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink"
          >
            Trim R (W)
          </button>
          <button
            type="button"
            disabled={!selection}
            onClick={deleteSelection}
            title="Delete selected item (Delete / Backspace)"
            className="px-2.5 py-1 rounded border border-red-brand/50 bg-surface text-xs text-red-text hover:bg-red-cta hover:text-white disabled:opacity-35 transition-colors"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={() => addMarkerAtPlayhead()}
            title="Drop a timeline marker at the playhead (M)"
            className="px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink"
          >
            Marker (M)
          </button>
          <button
            type="button"
            disabled={selection?.type !== "video" && selection?.type !== "audio"}
            onClick={() => {
              if (selection?.type === "video") duplicateSegment(selection.id);
              else if (selection?.type === "audio") duplicateAudioSegment(selection.id);
            }}
            title="Duplicate selected video or audio clip (Ctrl+D)"
            className="hidden md:inline-block px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink disabled:opacity-35"
          >
            Duplicate
          </button>
          <button
            type="button"
            disabled={draft.videoSegments.length === 0}
            onClick={() => void handleFreezeFrame()}
            title="Capture current frame and insert a 3s Freeze Frame"
            className="hidden lg:inline-block px-2 py-1 rounded border border-hairline bg-surface text-xs text-muted hover:text-ink disabled:opacity-35"
          >
            Freeze
          </button>
          <button
            type="button"
            onClick={() => syncCutsToBeats("whip-pan")}
            title="Snap video cuts to detected song beats"
            className="px-2.5 py-1 rounded border border-hairline bg-elevated text-xs text-ink hover:border-red-brand"
          >
            Beat Snap
          </button>
        </div>

        {/* Right Snap, Ripple & Zoom Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleSnap}
            aria-pressed={snapEnabled}
            title="Toggle magnetic snapping to playhead, markers, clip edges, and downbeats"
            className={`px-2 py-1 rounded border text-[11px] font-mono ${
              snapEnabled
                ? "border-muted/60 bg-elevated text-ink"
                : "border-hairline bg-surface text-muted"
            }`}
          >
            Snap
          </button>
          <button
            type="button"
            onClick={toggleRipple}
            aria-pressed={rippleEnabled}
            title="Toggle Magnetic Ripple (auto-close gaps) vs Free Track Positioning"
            className={`px-2 py-1 rounded border text-[11px] font-mono ${
              rippleEnabled
                ? "border-red-brand bg-elevated text-ink"
                : "border-hairline bg-surface text-muted"
            }`}
          >
            {rippleEnabled ? "Magnet ON" : "Free Move"}
          </button>
          {!rippleEnabled && v1Segments.length > 1 && (
            <button
              type="button"
              onClick={closeGaps}
              title="Close all empty gaps between video clips"
              className="hidden xl:inline-block px-2 py-1 rounded border border-hairline bg-surface text-[11px] font-mono text-muted hover:text-ink"
            >
              Close Gaps
            </button>
          )}

          <div className="flex items-center gap-1 ml-1 pl-1.5 border-l border-hairline">
            <button
              type="button"
              onClick={() => setTimelineZoom(timelineZoom / 1.25)}
              aria-label="Zoom out timeline"
              className="w-6 h-6 rounded border border-hairline bg-surface text-xs font-mono text-muted hover:text-ink"
            >
              -
            </button>
            <input
              type="range"
              min={-1}
              max={Math.log2(24)}
              step="any"
              value={Math.log2(timelineZoom)}
              onChange={(e) => setTimelineZoom(2 ** parseFloat(e.target.value))}
              aria-label="Timeline zoom level"
              className="w-16 sm:w-20 studio-range"
            />
            <button
              type="button"
              onClick={() => setTimelineZoom(timelineZoom * 1.25)}
              aria-label="Zoom in timeline"
              className="w-6 h-6 rounded border border-hairline bg-surface text-xs font-mono text-muted hover:text-ink"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => setTimelineZoom(1)}
              className="px-1.5 py-0.5 rounded border border-hairline bg-surface text-[10px] font-mono text-muted hover:text-ink"
            >
              Fit
            </button>
          </div>
        </div>
      </div>

      {/* Empty Timeline State */}
      {isEmpty ? (
        <div className="h-44 flex flex-col items-center justify-center gap-3 p-4 bg-void">
          <div className="w-full max-w-2xl h-20 rounded border border-dashed border-hairline bg-surface/60 flex flex-col sm:flex-row items-center justify-center gap-3 px-4">
            <span className="text-xs text-muted">
              Drag material here and start to create
            </span>
            <span className="hidden sm:inline text-hairline">|</span>
            <button
              type="button"
              onClick={() => mayLeave() && triggerLoadDemoProject()}
              className="px-3 py-1 rounded border border-hairline bg-elevated text-xs text-ink hover:border-red-brand transition-colors"
            >
              Load Demo Clips
            </button>
          </div>
        </div>
      ) : (
        <div className="flex overflow-x-auto bg-void max-h-64 overflow-y-auto">
          {/* Track Headers with CapCut Hide (H) / Mute (M) / Lock (L) Controls */}
          <div className="w-24 sm:w-28 shrink-0 border-r border-hairline bg-void select-none">
            <div className="h-6 px-2 flex items-center justify-between border-b border-hairline font-mono text-[10px] text-muted">
              <span>TIME</span>
              {draft.markers.length > 0 && (
                <span className="text-[9px] text-red-text">M:{draft.markers.length}</span>
              )}
            </div>
            {v2Segments.length > 0 &&
              renderTrackHeader("v2", "V2 PIP", "h-12", { allowMute: true, accent: true })}
            {draft.effects.length > 0 && renderTrackHeader("effects", "EFFECTS", "h-10")}
            {draft.stickers.length > 0 && renderTrackHeader("stickers", "STICKERS", "h-10")}
            {draft.captions.length > 0 && renderTrackHeader("text", "TEXT", "h-10")}
            {renderTrackHeader("v1", "V1 MAIN", "h-16", { allowMute: true, accent: true })}
            {renderTrackHeader("audio", "AUDIO", "h-14", { allowHide: false, allowMute: true })}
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
                className="relative h-6 border-b border-hairline bg-void cursor-ew-resize"
              >
                {rulerTicks.map((sec) => {
                  const leftPct = (sec / Math.max(1, displayDurationUs / US_PER_SEC)) * 100;
                  if (leftPct > 100) return null;
                  return (
                    <div
                      key={sec}
                      className="absolute top-0 bottom-0 border-l border-hairline pl-1 pt-0.5 font-mono text-[10px] text-muted"
                      style={{ left: `${leftPct}%` }}
                    >
                      {formatTimecode(sec * US_PER_SEC, draft.fps).slice(0, 5)}
                    </div>
                  );
                })}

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

              {/* V2 PIP OVERLAY TRACK */}
              {v2Segments.length > 0 && (
                <div
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setSelection(null);
                  }}
                  className={`relative h-12 border-b border-hairline bg-surface/40 transition-opacity ${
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
                  className={`relative h-10 border-b border-hairline bg-void/70 transition-opacity ${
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
                        className={`absolute top-1 bottom-1 rounded-sm border flex items-center justify-between px-3 text-[10px] font-mono ${
                          draft.trackControls.effects.locked
                            ? "cursor-not-allowed"
                            : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-red-brand bg-elevated text-ink z-10"
                            : "border-hairline bg-surface text-muted hover:text-ink"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "effect", fx.id, "left")}
                          className="absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize hover:bg-red-brand/70"
                        />
                        <span className="truncate pointer-events-none">
                          {fx.name}
                          {fx.beatReactive ? " [Beat]" : ""}
                        </span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeEffect(fx.id);
                          }}
                          aria-label={`Delete effect ${fx.name}`}
                          className="text-muted hover:text-red-text ml-1"
                        >
                          x
                        </button>
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "effect", fx.id, "right")}
                          className="absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize hover:bg-red-brand/70"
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
                  className={`relative h-10 border-b border-hairline bg-surface/35 transition-opacity ${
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
                        className={`absolute top-1 bottom-1 px-3 flex items-center justify-between gap-1 rounded-sm border text-[10px] font-mono ${
                          draft.trackControls.stickers.locked
                            ? "cursor-not-allowed"
                            : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-red-brand bg-elevated text-ink z-10"
                            : "border-hairline bg-void text-ink/90 hover:border-muted/60"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "sticker", st.id, "left")}
                          className="absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize hover:bg-red-brand/70"
                        />
                        <span className="truncate pointer-events-none">{st.name}</span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSticker(st.id);
                          }}
                          aria-label={`Delete sticker ${st.name}`}
                          className="text-muted hover:text-red-text ml-1"
                        >
                          x
                        </button>
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "sticker", st.id, "right")}
                          className="absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize hover:bg-red-brand/70"
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* TEXT / CAPTIONS TRACK */}
              {draft.captions.length > 0 && (
                <div
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setSelection(null);
                  }}
                  className={`relative h-10 border-b border-hairline bg-surface/50 transition-opacity ${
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
                        className={`absolute top-1 bottom-1 px-3 flex items-center justify-between gap-1 rounded-sm border text-[10px] ${
                          draft.trackControls.text.locked
                            ? "cursor-not-allowed"
                            : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-red-brand bg-elevated text-ink z-10"
                            : "border-hairline bg-void text-ink/90 hover:border-muted/60"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "caption", cap.id, "left")}
                          className="absolute top-0 bottom-0 left-0 w-2.5 cursor-ew-resize hover:bg-red-brand/70"
                        />
                        <span className="truncate pointer-events-none">
                          {cap.words.map((w) => w.text).join(" ")}
                        </span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCaption(cap.id);
                          }}
                          aria-label="Delete caption"
                          className="text-muted hover:text-red-text font-mono"
                        >
                          x
                        </button>
                        <div
                          onPointerDown={(e) => startEdgeTrim(e, "caption", cap.id, "right")}
                          className="absolute top-0 bottom-0 right-0 w-2.5 cursor-ew-resize hover:bg-red-brand/70"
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
                className={`relative h-16 border-b border-hairline bg-surface/60 transition-opacity ${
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
                className={`relative h-14 bg-void overflow-hidden transition-opacity ${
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
                        className={`group absolute top-1 bottom-1 rounded-sm border overflow-hidden transition-colors ${
                          locked
                            ? "cursor-not-allowed"
                            : activeTool === "blade"
                              ? "cursor-crosshair"
                              : "cursor-grab active:cursor-grabbing"
                        } ${
                          sel
                            ? "border-red-brand bg-elevated/80 z-10"
                            : "border-hairline bg-surface/80 hover:border-muted/70"
                        } ${audSeg.muted ? "opacity-50" : ""}`}
                      >
                        {/* Sliced Waveform Bars */}
                        <div className="pointer-events-none absolute inset-0 flex items-center gap-px px-3 opacity-80">
                          {visiblePeaks.map((pk, pIdx) => (
                            <div
                              key={pIdx}
                              className={`flex-1 rounded-xs ${
                                mat?.kind === "sfx" ? "bg-amber-400/70" : "bg-slate-brand"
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
                          className={`absolute top-0 bottom-0 left-0 w-3 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
                            sel
                              ? "bg-red-brand text-white"
                              : "bg-slate-brand/60 text-ink/70 hover:bg-red-brand hover:text-white"
                          }`}
                        >
                          <span className="w-0.5 h-4 bg-current rounded-full opacity-90" />
                        </div>

                        {/* Label + Badges + Direct Delete x */}
                        <div className="relative z-10 h-full px-4 py-1 flex flex-col justify-between pointer-events-none">
                          <div className="flex items-center justify-between gap-1">
                            <span className="px-1 rounded bg-void/85 font-mono text-[10px] text-ink truncate">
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
                              className="pointer-events-auto w-4 h-4 rounded bg-void/90 text-[10px] font-mono text-muted hover:text-white hover:bg-red-cta flex items-center justify-center shrink-0"
                            >
                              x
                            </button>
                          </div>
                          <span className="font-mono text-[9px] text-muted truncate">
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
                          className={`absolute top-0 bottom-0 right-0 w-3 cursor-ew-resize z-20 flex items-center justify-center transition-colors ${
                            sel
                              ? "bg-red-brand text-white"
                              : "bg-slate-brand/60 text-ink/70 hover:bg-red-brand hover:text-white"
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
                className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-red-brand z-30"
                style={{ left: "0%" }}
              >
                <div className="w-2.5 h-2.5 -ml-1 bg-red-brand rotate-45 -mt-1" />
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
          className="fixed z-50 w-48 rounded border border-hairline bg-surface shadow-xl py-1 text-xs"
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
                {ctxMenu.trackIndex === 0 ? "Move to V2 PIP Overlay" : "Move to V1 Main Track"}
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
