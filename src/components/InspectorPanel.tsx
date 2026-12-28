"use client";

import { useState } from "react";
import { VOICE_EFFECT_OPTIONS } from "@/engine/audioEngine";
import { runClientImageMatte, runClientVideoMatte } from "@/engine/clientMatting";
import { SPEED_CURVE_LABELS } from "@/engine/overlays";
import { resolveSpeedGraph, SPEED_GRAPH_PRESETS } from "@/engine/speedCurves";
import {
  createDefaultCrop,
  formatTimecode,
  US_PER_SEC,
  type AspectRatio,
  type CaptionStylePreset,
  type ClipAnimInKind,
  type ClipAnimOutKind,
  type HslChannelId,
} from "@/engine/types";
import { useEditorStore, type VideoInspectorTabId } from "@/store/useEditorStore";
import { FontPicker } from "./inspector/FontControls";
import { BeatDipControls, BeatDipPanel } from "./inspector/BeatDipControls";
import { SliderRow, undoable } from "./inspector/controls";
import { ScreenControls } from "./inspector/AdControls";
import { FollowControls, followPatch } from "./inspector/FollowControls";
import { CutMovesNote, HitMovesNote, LandOnBeat } from "./inspector/MusicMoves";
import { BehindTextField, defaultPathMask, PathMaskControls } from "./inspector/RotoControls";
import { SpeedGraphEditor } from "./inspector/SpeedGraphEditor";
import { StickerControls } from "./inspector/StickerControls";
import { TransitionControls } from "./inspector/TransitionControls";
import { TwixtorBakeButton } from "./inspector/TwixtorBakeButton";
import { mediaRuntime } from "./mediaRuntime";

const HSL_CHANNELS: Array<{ id: HslChannelId; label: string; swatch: string }> = [
  { id: "red", label: "Red", swatch: "#e53935" },
  { id: "orange", label: "Orange", swatch: "#fb8c00" },
  { id: "yellow", label: "Yellow", swatch: "#fdd835" },
  { id: "green", label: "Green", swatch: "#43a047" },
  { id: "cyan", label: "Cyan", swatch: "#00acc1" },
  { id: "blue", label: "Blue", swatch: "#1e88e5" },
  { id: "purple", label: "Purple", swatch: "#8e24aa" },
  { id: "magenta", label: "Magenta", swatch: "#d81b60" },
];

const ANIM_IN_LIST: Array<{ id: ClipAnimInKind; label: string }> = [
  { id: "none", label: "None" },
  { id: "xenoz-slam", label: "Xenoz Slam" },
  { id: "eye-pullback", label: "Eye Pullback" },
  { id: "fade-in", label: "Fade In" },
  { id: "zoom-in", label: "Zoom In" },
  { id: "slide-up", label: "Slide Up" },
  { id: "slide-left", label: "Slide Left" },
  { id: "pop-bounce", label: "Pop Bounce" },
  { id: "spin-in", label: "Spin In" },
];

const ANIM_OUT_LIST: Array<{ id: ClipAnimOutKind; label: string }> = [
  { id: "none", label: "None" },
  { id: "fade-out", label: "Fade Out" },
  { id: "zoom-out", label: "Zoom Out" },
  { id: "slide-down", label: "Slide Down" },
  { id: "slide-right", label: "Slide Right" },
];

export function InspectorPanel() {
  const [activeHsl, setActiveHsl] = useState<HslChannelId>("red");
  const [audioSubTab, setAudioSubTab] = useState<"basic" | "voice">("basic");
  const [extractMsg, setExtractMsg] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [mattingBusy, setMattingBusy] = useState(false);
  const [mattingStatus, setMattingStatus] = useState<string | null>(null);

  const draft = useEditorStore((s) =>
    s.shadowProposal && s.previewingShadow ? s.shadowProposal.draft : s.draft
  );
  const selection = useEditorStore((s) => s.selection);
  const inspectorTab = useEditorStore((s) => s.inspectorTab);

  const setInspectorTab = useEditorStore((s) => s.setInspectorTab);
  const setProjectName = useEditorStore((s) => s.setProjectName);
  const setAspectRatio = useEditorStore((s) => s.setAspectRatio);
  const updateSegment = useEditorStore((s) => s.updateSegment);
  const toggleSegmentTrack = useEditorStore((s) => s.toggleSegmentTrack);
  const toggleKeyframeAtPlayhead = useEditorStore((s) => s.toggleKeyframeAtPlayhead);
  const clearKeyframes = useEditorStore((s) => s.clearKeyframes);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const duplicateSegment = useEditorStore((s) => s.duplicateSegment);
  const moveSegmentOrder = useEditorStore((s) => s.moveSegmentOrder);
  const deleteSegment = useEditorStore((s) => s.deleteSegment);

  const updateColorGrade = useEditorStore((s) => s.updateColorGrade);
  const updateColorWheels = useEditorStore((s) => s.updateColorWheels);
  const updateHslChannel = useEditorStore((s) => s.updateHslChannel);
  const updateChromaKey = useEditorStore((s) => s.updateChromaKey);
  const resetGrading = useEditorStore((s) => s.resetGrading);

  const updateEffect = useEditorStore((s) => s.updateEffect);
  const removeEffect = useEditorStore((s) => s.removeEffect);
  const reorderEffect = useEditorStore((s) => s.reorderEffect);

  const updateSticker = useEditorStore((s) => s.updateSticker);
  const deleteSticker = useEditorStore((s) => s.deleteSticker);

  const updateAudioSettings = useEditorStore((s) => s.updateAudioSettings);
  const updateAudioSegment = useEditorStore((s) => s.updateAudioSegment);
  const duplicateAudioSegment = useEditorStore((s) => s.duplicateAudioSegment);
  const deleteAudioSegment = useEditorStore((s) => s.deleteAudioSegment);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const syncCutsToBeats = useEditorStore((s) => s.syncCutsToBeats);

  const updateCaptionText = useEditorStore((s) => s.updateCaptionText);
  const updateCaptionProps = useEditorStore((s) => s.updateCaptionProps);
  const deleteCaption = useEditorStore((s) => s.deleteCaption);

  const selectedVideo =
    selection?.type === "video"
      ? draft.videoSegments.find((s) => s.id === selection.id) ?? null
      : null;
  const sameTrackVideos = selectedVideo
    ? draft.videoSegments
        .filter((s) => s.trackIndex === selectedVideo.trackIndex)
        .sort((a, b) => a.targetRange.startUs - b.targetRange.startUs)
    : [];
  const selectedVideoIdx = selectedVideo
    ? sameTrackVideos.findIndex((s) => s.id === selectedVideo.id)
    : -1;
  const selectedVideoMat = selectedVideo
    ? draft.materials.videos.find((m) => m.id === selectedVideo.materialId) ?? null
    : null;

  const selectedEffect =
    selection?.type === "effect" ? draft.effects.find((e) => e.id === selection.id) ?? null : null;
  const selectedSticker =
    selection?.type === "sticker" ? draft.stickers.find((s) => s.id === selection.id) ?? null : null;
  const selectedCaption =
    selection?.type === "caption" ? draft.captions.find((c) => c.id === selection.id) ?? null : null;
  const selectedAudioSeg =
    selection?.type === "audio"
      ? draft.audioSegments.find((a) => a.id === selection.id) ?? null
      : null;
  const selectedAudioMat = selectedAudioSeg
    ? draft.materials.audios.find((a) => a.id === selectedAudioSeg.materialId) ?? null
    : null;

  const updateWheelAxis = (wheel: "lift" | "gamma" | "gain", axis: 0 | 1 | 2, val: number) => {
    const next: [number, number, number] = [...draft.colorWheels[wheel]] as [number, number, number];
    next[axis] = val;
    updateColorWheels({ [wheel]: next });
  };

  // The store rebuilds words from text, so carry accents over by position
  const editCaptionText = (text: string) => {
    if (!selectedCaption) return;
    const accents = selectedCaption.words.map((w) => w.accent);
    updateCaptionText(selectedCaption.id, text);
    if (!accents.some(Boolean)) return;
    const next = useEditorStore.getState().draft.captions.find((c) => c.id === selectedCaption.id);
    if (next) updateCaptionProps(next.id, { words: next.words.map((w, i) => ({ ...w, accent: accents[i] })) });
  };

  // CASE 1: No selection -> Project Details
  if (!selectedVideo && !selectedEffect && !selectedSticker && !selectedCaption && !selectedAudioSeg) {
    const activeAudio = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
    const isEmpty =
      draft.videoSegments.length === 0 &&
      draft.audioSegments.length === 0 &&
      draft.effects.length === 0 &&
      draft.captions.length === 0 &&
      draft.stickers.length === 0 &&
      draft.markers.length === 0;
    return (
      <aside aria-label="Project Details Inspector" className="flex flex-col bg-surface w-full min-h-0">
        <div className="px-4 py-3 border-b border-hairline">
          <h2 className="text-xs font-semibold text-ink">Project</h2>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          <div className="space-y-1.5">
            <label htmlFor="proj-name-input" className="text-muted block">Project Name</label>
            <input id="proj-name-input" type="text" value={draft.name} onChange={(e) => setProjectName(e.target.value)} className="w-full px-2.5 py-1.5 rounded bg-field border border-hairline text-ink text-xs" />
          </div>
          <dl className="space-y-2.5 pt-2 border-t border-hairline">
            <div className="flex items-center justify-between">
              <dt className="text-muted">Aspect Ratio</dt>
              <dd className="flex gap-1">
                {(["16:9", "9:16", "1:1"] as AspectRatio[]).map((r) => (
                  <button key={r} type="button" onClick={() => setAspectRatio(r)} aria-pressed={draft.aspectRatio === r} className={`px-2 py-0.5 rounded font-mono text-[11px] border ${draft.aspectRatio === r ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"}`}>
                    {r}
                  </button>
                ))}
              </dd>
            </div>
            {!isEmpty && (
              <>
                <div className="flex items-center justify-between"><dt className="text-muted">Frame Rate</dt><dd className="font-mono text-ink">{draft.fps} fps</dd></div>
                <div className="flex items-center justify-between"><dt className="text-muted">Duration</dt><dd className="font-mono text-ink">{formatTimecode(draft.durationUs, draft.fps)}</dd></div>
                <div className="flex items-center justify-between"><dt className="text-muted">Timeline Clips</dt><dd className="font-mono text-ink">{draft.videoSegments.length}</dd></div>
                <div className="flex items-center justify-between"><dt className="text-muted">Active Song</dt><dd className="font-mono text-ink">{activeAudio ? `${activeAudio.beatMap.bpm.toFixed(1)} BPM` : "None"}</dd></div>
                <div className="flex items-center justify-between"><dt className="text-muted">GPU Effects</dt><dd className="font-mono text-ink">{draft.effects.length}</dd></div>
                <div className="flex items-center justify-between"><dt className="text-muted">Markers</dt><dd className="font-mono text-ink">{draft.markers.length}</dd></div>
              </>
            )}
          </dl>
          {!isEmpty && (
            <>
              <BeatDipPanel draft={draft} />
              <p className="text-[11px] text-muted pt-3 border-t border-hairline leading-relaxed">
                Click any clip, overlay, sticker, effect, caption, or audio track on the timeline to edit its properties here.
              </p>
            </>
          )}
        </div>
      </aside>
    );
  }

  // CASE 2: Sticker selected
  if (selectedSticker) {
    return (
      <aside aria-label="Sticker Inspector" className="flex flex-col bg-surface w-full min-h-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-hairline">
          <h2 className="text-xs font-semibold text-ink truncate">{selectedSticker.name}</h2>
          <button type="button" onClick={() => deleteSticker(selectedSticker.id)} className="px-2 py-1 rounded border border-red-brand/60 text-[11px] text-red-text hover:bg-red-cta hover:text-white">
            Delete Sticker
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="st-lbl" className="text-xs text-muted">Label Text</label>
            <input id="st-lbl" type="text" value={selectedSticker.labelText} onChange={(e) => updateSticker(selectedSticker.id, { labelText: e.target.value })} className="w-full px-2.5 py-1.5 rounded bg-field border border-hairline text-xs text-ink" />
          </div>
          <StickerControls st={selectedSticker} draft={draft} />
          <SliderRow id="st-sc" recordUndo label="Scale" value={selectedSticker.scale} min={0.3} max={2.4} display={`${Math.round(selectedSticker.scale * 100)}%`} onChange={(scale) => updateSticker(selectedSticker.id, { scale })} />
          <SliderRow id="st-op" recordUndo label="Opacity" value={selectedSticker.opacity} min={0} max={1} display={`${Math.round(selectedSticker.opacity * 100)}%`} onChange={(opacity) => updateSticker(selectedSticker.id, { opacity })} />
          <FollowControls kind="sticker" follow={selectedSticker.follow} onChange={(follow) => updateSticker(selectedSticker.id, { follow })} />
        </div>
      </aside>
    );
  }

  // CASE 3: Effect selected
  if (selectedEffect) {
    const sorted = [...draft.effects].sort((a, b) => a.zOrder - b.zOrder);
    const idx = sorted.findIndex((e) => e.id === selectedEffect.id);
    return (
      <aside aria-label="Effect Inspector" className="flex flex-col bg-surface w-full min-h-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-hairline">
          <h2 className="text-xs font-semibold text-ink truncate">{selectedEffect.name}</h2>
          <button type="button" onClick={() => removeEffect(selectedEffect.id)} className="px-2 py-1 rounded border border-red-brand/60 text-[11px] text-red-text hover:bg-red-cta hover:text-white">
            Delete Effect
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
            <span className="text-ink">Effect Enabled</span>
            <input type="checkbox" checked={selectedEffect.enabled} onChange={(e) => updateEffect(selectedEffect.id, { enabled: e.target.checked })} />
          </label>
          <SliderRow id="sel-fx-int" recordUndo label="Intensity" value={selectedEffect.intensity} min={0} max={1} onChange={(intensity) => updateEffect(selectedEffect.id, { intensity })} />
          {selectedEffect.strength && (
            <div className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
              <span className="text-muted">Strength follows a curve</span>
              <button type="button" onClick={() => updateEffect(selectedEffect.id, { strength: undefined })} className="px-2 py-1 rounded border border-hairline text-[11px] text-ink">Make constant</button>
            </div>
          )}
          <SliderRow id="sel-fx-spd" recordUndo label="Speed" value={selectedEffect.speed} min={0.1} max={2} onChange={(speed) => updateEffect(selectedEffect.id, { speed })} />
          <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
            <span className="text-muted">Sync Strength to Song Beats</span>
            <input type="checkbox" checked={selectedEffect.beatReactive} onChange={(e) => updateEffect(selectedEffect.id, { beatReactive: e.target.checked })} />
          </label>
          {selectedEffect.kind === "beat-dip" && <BeatDipControls fx={selectedEffect} draft={draft} />}
          <FollowControls kind="effect" follow={selectedEffect.follow} onChange={(follow) => updateEffect(selectedEffect.id, { follow })} />
          <div className="flex gap-2 pt-2 border-t border-hairline">
            <button type="button" disabled={idx <= 0} onClick={() => reorderEffect(selectedEffect.id, -1)} className="flex-1 py-1.5 rounded border border-hairline bg-field text-xs text-ink disabled:opacity-35">Move Earlier</button>
            <button type="button" disabled={idx >= sorted.length - 1} onClick={() => reorderEffect(selectedEffect.id, 1)} className="flex-1 py-1.5 rounded border border-hairline bg-field text-xs text-ink disabled:opacity-35">Move Later</button>
          </div>
        </div>
      </aside>
    );
  }

  // CASE 4: Caption selected
  if (selectedCaption) {
    return (
      <aside aria-label="Caption Inspector" className="flex flex-col bg-surface w-full min-h-0">
        <div className="flex items-center justify-between px-4 py-3 border-b border-hairline">
          <h2 className="text-xs font-semibold text-ink">Text & Captions</h2>
          <button type="button" onClick={() => deleteCaption(selectedCaption.id)} className="px-2 py-1 rounded border border-red-brand/60 text-[11px] text-red-text hover:bg-red-cta hover:text-white">
            Delete Text
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="sel-cap-txt" className="text-xs text-muted">Caption Words</label>
            <input id="sel-cap-txt" type="text" value={selectedCaption.words.map((w) => w.text).join(" ")} onChange={(e) => editCaptionText(e.target.value)} className="w-full px-2.5 py-2 rounded bg-field border border-hairline text-xs text-ink" />
          </div>
          {selectedCaption.words.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted">Accent Words</p>
              <div className="flex flex-wrap gap-1">
                {selectedCaption.words.map((w, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={Boolean(w.accent)}
                    onClick={() =>
                      undoable(() =>
                        updateCaptionProps(selectedCaption.id, {
                          words: selectedCaption.words.map((x, n) => (n === i ? { ...x, accent: !x.accent } : x)),
                        })
                      )
                    }
                    className={`px-2 py-1 rounded border text-[11px] ${w.accent ? "border-red-brand bg-red-cta text-white" : "border-hairline bg-field text-muted hover:text-ink"}`}
                  >
                    {w.text}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <label htmlFor="sel-cap-style" className="text-xs text-muted">Animation Preset</label>
            <select id="sel-cap-style" value={selectedCaption.style} onChange={(e) => updateCaptionProps(selectedCaption.id, { style: e.target.value as CaptionStylePreset })} className="w-full px-2.5 py-1.5 rounded bg-field border border-hairline text-xs text-ink">
              <option value="zyper-cinematic">Zyper Cinematic</option>
              <option value="metal-3d">3D Metal Title</option>
              <option value="soft-serif">Soft Serif Subtitle</option>
              <option value="impact-condensed">Impact Condensed</option>
              <option value="xenoz-stretch">Xenoz Stretch Slam</option>
              <option value="xenoz-sweep">Xenoz L-&gt;R Target Sweep</option>
              <option value="xenoz-marquee">Xenoz Cyan Light-Sweep</option>
              <option value="voiceframe-blur">Voiceframe Blur-Rise</option>
              <option value="molob-whisper">Molob Whisper Subtitle</option>
              <option value="talk-clean">Talk: Clean</option>
              <option value="talk-bold">Talk: Bold</option>
              <option value="talk-bar">Talk: Bar</option>
              <option value="gothic-crimson">Gothic Crimson Keyword</option>
              <option value="winter-script">Winter Frost Script</option>
              <option value="zyper-bento">Zyper Bento Poster Lockup</option>
              <option value="rztrc-arc">Rztrc Curved Arc Path</option>
              <option value="rztrc-box">Rztrc Editorial Cursor Box</option>
              <option value="rztrc-pop">Rztrc Pop Kinetic Lyrics</option>
              <option value="rztrc-constellation">Rztrc Constellation Display</option>
              <option value="rztrc-credit">Rztrc Editorial Credit Card</option>
              <option value="script-vertical">Script Vertical Stack</option>
              <option value="punch-yellow">Punch Yellow</option>
              <option value="crimson-cinema">Crimson Cinema Bar</option>
              <option value="editorial-serif">Editorial Serif</option>
              <option value="neon-box">Crimson Box</option>
            </select>
          </div>
          {(selectedCaption.style === "metal-3d" || selectedCaption.style === "pop-letters") && (
            <FontPicker value={selectedCaption.font} onChange={(font) => undoable(() => updateCaptionProps(selectedCaption.id, { font }))} />
          )}
          <div className="space-y-1.5">
            <p className="text-xs text-muted">Alignment (Negative Space)</p>
            <div className="grid grid-cols-3 gap-1">
              {(["left", "center", "right"] as const).map((al) => (
                <button
                  key={al}
                  type="button"
                  aria-pressed={(selectedCaption.align ?? "center") === al}
                  onClick={() => updateCaptionProps(selectedCaption.id, { align: al })}
                  className={`py-1 rounded border text-[11px] uppercase font-mono ${
                    (selectedCaption.align ?? "center") === al
                      ? "border-red-brand bg-elevated text-ink"
                      : "border-hairline bg-field text-muted hover:text-ink"
                  }`}
                >
                  {al}
                </button>
              ))}
            </div>
          </div>
          <SliderRow id="sel-cap-size" recordUndo label="Font Size" value={selectedCaption.fontSizePx} min={24} max={96} step={1} display={`${selectedCaption.fontSizePx}px`} onChange={(fontSizePx) => updateCaptionProps(selectedCaption.id, { fontSizePx })} />
          <SliderRow id="sel-cap-x" recordUndo label="Horizontal Position" value={selectedCaption.xPercent ?? 50} min={5} max={95} step={1} display={`${selectedCaption.xPercent ?? 50}%`} onChange={(xPercent) => updateCaptionProps(selectedCaption.id, { xPercent })} />
          <SliderRow id="sel-cap-y" recordUndo label="Vertical Position" value={selectedCaption.yPercent} min={12} max={92} step={1} display={`${selectedCaption.yPercent}%`} onChange={(yPercent) => updateCaptionProps(selectedCaption.id, { yPercent })} />
          <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
            <span className="text-ink">Place Text Behind Dark Subject</span>
            <input
              type="checkbox"
              checked={Boolean(selectedCaption.behindSubject)}
              onChange={(e) =>
                updateCaptionProps(selectedCaption.id, { behindSubject: e.target.checked })
              }
            />
          </label>
          <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
            <span className="text-ink">Move With The Clip&apos;s Camera</span>
            <input
              type="checkbox"
              checked={Boolean(selectedCaption.inScene)}
              onChange={(e) => updateCaptionProps(selectedCaption.id, { inScene: e.target.checked || undefined })}
            />
          </label>
          <FollowControls kind="text" follow={selectedCaption.follow} onChange={(follow) => updateCaptionProps(selectedCaption.id, { follow })} />
        </div>
      </aside>
    );
  }

  // CASE 5: Audio Clip selected (Full CapCut Audio Inspector: Basic + Voice FX)
  if (selectedAudioSeg) {
    const panLabel =
      Math.abs(selectedAudioSeg.pan) < 0.03
        ? "Center"
        : selectedAudioSeg.pan < 0
          ? `L ${Math.round(Math.abs(selectedAudioSeg.pan) * 100)}%`
          : `R ${Math.round(selectedAudioSeg.pan * 100)}%`;

    return (
      <aside aria-label="Audio Clip Inspector" className="flex flex-col bg-surface w-full min-h-0">
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-hairline">
          <h2 className="text-xs font-semibold text-ink truncate">
            {selectedAudioMat?.name ?? "Audio Clip"}
          </h2>
          <button
            type="button"
            onClick={() => deleteAudioSegment(selectedAudioSeg.id)}
            className="px-2 py-0.5 rounded border border-red-brand/60 text-[11px] text-red-text hover:bg-red-cta hover:text-white shrink-0"
          >
            Delete
          </button>
        </div>

        {/* Audio Quick Actions */}
        <div className="grid grid-cols-3 gap-1 px-3 py-2 border-b border-hairline bg-field">
          <button
            type="button"
            onClick={splitAtPlayhead}
            title="Split audio clip at playhead (S)"
            className="py-1 rounded border border-hairline bg-surface text-[11px] text-ink hover:border-muted"
          >
            Split
          </button>
          <button
            type="button"
            onClick={() => duplicateAudioSegment(selectedAudioSeg.id)}
            title="Duplicate audio clip (Ctrl+D)"
            className="py-1 rounded border border-hairline bg-surface text-[11px] text-ink hover:border-muted"
          >
            Dup
          </button>
          <button
            type="button"
            onClick={() =>
              updateAudioSegment(selectedAudioSeg.id, { muted: !selectedAudioSeg.muted })
            }
            aria-pressed={selectedAudioSeg.muted}
            className={`py-1 rounded border text-[11px] ${
              selectedAudioSeg.muted
                ? "border-red-brand bg-red-cta text-white"
                : "border-hairline bg-surface text-ink hover:border-muted"
            }`}
          >
            {selectedAudioSeg.muted ? "Unmute" : "Mute"}
          </button>
        </div>

        {/* Basic vs Voice FX Sub-Tabs */}
        <div role="tablist" aria-label="Audio inspector sections" className="grid grid-cols-2 border-b border-hairline bg-field">
          <button
            role="tab"
            type="button"
            aria-selected={audioSubTab === "basic"}
            onClick={() => setAudioSubTab("basic")}
            className={`py-2 text-[11px] font-medium border-b-2 ${
              audioSubTab === "basic"
                ? "border-red-brand text-ink bg-surface"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            Basic & EQ
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={audioSubTab === "voice"}
            onClick={() => setAudioSubTab("voice")}
            className={`py-2 text-[11px] font-medium border-b-2 ${
              audioSubTab === "voice"
                ? "border-red-brand text-ink bg-surface"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            Voice FX
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          {audioSubTab === "basic" ? (
            <>
              <div className="p-2.5 rounded bg-field border border-hairline font-mono text-[10.5px] text-muted space-y-1">
                <p className="text-ink">
                  Start {(selectedAudioSeg.targetRange.startUs / US_PER_SEC).toFixed(2)}s | Dur{" "}
                  {(selectedAudioSeg.targetRange.durationUs / US_PER_SEC).toFixed(2)}s
                </p>
                {selectedAudioMat && (
                  <p>
                    {selectedAudioMat.beatMap.bpm.toFixed(1)} BPM | {selectedAudioMat.beatMap.beatsUs.length}{" "}
                    beats
                  </p>
                )}
              </div>

              <SliderRow
                id="aud-seg-vol"
                label="Volume"
                value={selectedAudioSeg.volume}
                min={0}
                max={2}
                display={`${Math.round(selectedAudioSeg.volume * 100)}%`}
                onChange={(volume) => updateAudioSegment(selectedAudioSeg.id, { volume })}
              />
              <SliderRow
                id="aud-seg-fi"
                label="Fade In"
                value={selectedAudioSeg.fadeInUs / US_PER_SEC}
                min={0}
                max={5}
                step={0.1}
                display={`${(selectedAudioSeg.fadeInUs / US_PER_SEC).toFixed(1)}s`}
                onChange={(sec) =>
                  updateAudioSegment(selectedAudioSeg.id, { fadeInUs: Math.round(sec * US_PER_SEC) })
                }
              />
              <SliderRow
                id="aud-seg-fo"
                label="Fade Out"
                value={selectedAudioSeg.fadeOutUs / US_PER_SEC}
                min={0}
                max={5}
                step={0.1}
                display={`${(selectedAudioSeg.fadeOutUs / US_PER_SEC).toFixed(1)}s`}
                onChange={(sec) =>
                  updateAudioSegment(selectedAudioSeg.id, { fadeOutUs: Math.round(sec * US_PER_SEC) })
                }
              />
              <SliderRow
                id="aud-seg-voice"
                label="Quieter Under Voice"
                value={selectedAudioSeg.underVoiceDb ?? 0}
                min={0}
                max={18}
                step={0.5}
                display={selectedAudioSeg.underVoiceDb ? `-${selectedAudioSeg.underVoiceDb} dB` : "Off"}
                onChange={(underVoiceDb) => updateAudioSegment(selectedAudioSeg.id, { underVoiceDb: underVoiceDb || undefined })}
              />
              <SliderRow
                id="aud-seg-spd"
                label="Audio Speed"
                value={selectedAudioSeg.speed}
                min={0.5}
                max={2}
                step={0.05}
                display={`${selectedAudioSeg.speed.toFixed(2)}x`}
                onChange={(speed) => updateAudioSegment(selectedAudioSeg.id, { speed })}
              />
              <SliderRow
                id="aud-seg-pitch"
                label="Pitch Shift"
                value={selectedAudioSeg.pitchSemitones}
                min={-12}
                max={12}
                step={1}
                display={`${selectedAudioSeg.pitchSemitones > 0 ? "+" : ""}${selectedAudioSeg.pitchSemitones} st`}
                onChange={(pitchSemitones) =>
                  updateAudioSegment(selectedAudioSeg.id, { pitchSemitones })
                }
              />
              <SliderRow
                id="aud-seg-pan"
                label="Stereo Balance"
                value={selectedAudioSeg.pan}
                min={-1}
                max={1}
                step={0.05}
                display={panLabel}
                onChange={(pan) => updateAudioSegment(selectedAudioSeg.id, { pan })}
              />

              <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
                <span className="text-ink">Noise Reduction (Rumble & Hiss)</span>
                <input
                  type="checkbox"
                  checked={selectedAudioSeg.noiseReduction}
                  onChange={(e) =>
                    updateAudioSegment(selectedAudioSeg.id, { noiseReduction: e.target.checked })
                  }
                />
              </label>

              <div className="pt-2 border-t border-hairline space-y-3">
                <p className="font-mono text-[10px] uppercase text-muted">Clip 3-Band EQ</p>
                <SliderRow
                  id="aud-bass"
                  label="Bass (180 Hz)"
                  value={selectedAudioSeg.bassDb}
                  min={-12}
                  max={12}
                  step={0.5}
                  display={`${selectedAudioSeg.bassDb > 0 ? "+" : ""}${selectedAudioSeg.bassDb} dB`}
                  onChange={(bassDb) => updateAudioSegment(selectedAudioSeg.id, { bassDb })}
                />
                <SliderRow
                  id="aud-mid"
                  label="Mid (1.1 kHz)"
                  value={selectedAudioSeg.midDb}
                  min={-12}
                  max={12}
                  step={0.5}
                  display={`${selectedAudioSeg.midDb > 0 ? "+" : ""}${selectedAudioSeg.midDb} dB`}
                  onChange={(midDb) => updateAudioSegment(selectedAudioSeg.id, { midDb })}
                />
                <SliderRow
                  id="aud-hi"
                  label="Treble (5.5 kHz)"
                  value={selectedAudioSeg.trebleDb}
                  min={-12}
                  max={12}
                  step={0.5}
                  display={`${selectedAudioSeg.trebleDb > 0 ? "+" : ""}${selectedAudioSeg.trebleDb} dB`}
                  onChange={(trebleDb) => updateAudioSegment(selectedAudioSeg.id, { trebleDb })}
                />
              </div>

              <div className="pt-2 border-t border-hairline space-y-2.5">
                <SliderRow
                  id="aud-master"
                  label="Whole Video Level"
                  value={draft.audioSettings.gainDb ?? 0}
                  min={-24}
                  max={24}
                  step={0.5}
                  display={`${(draft.audioSettings.gainDb ?? 0) > 0 ? "+" : ""}${draft.audioSettings.gainDb ?? 0} dB`}
                  onChange={(gainDb) => updateAudioSettings({ gainDb: gainDb || undefined })}
                />
                <label className="flex items-center justify-between text-xs text-muted">
                  <span>Master Loudness Limiter (-2 dB)</span>
                  <input
                    type="checkbox"
                    checked={draft.audioSettings.limiterEnabled}
                    onChange={(e) => updateAudioSettings({ limiterEnabled: e.target.checked })}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => syncCutsToBeats("whip-pan")}
                  className="w-full py-2 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand"
                >
                  Auto-Snap Video Cuts to Beats
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <p className="font-mono text-[10px] uppercase text-muted">
                Voice Changers & Audio Filters ({VOICE_EFFECT_OPTIONS.length})
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {VOICE_EFFECT_OPTIONS.map((fx) => {
                  const active = selectedAudioSeg.voiceEffect === fx.id;
                  return (
                    <button
                      key={fx.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        updateAudioSegment(selectedAudioSeg.id, { voiceEffect: fx.id })
                      }
                      className={`p-2 rounded border text-left transition-colors ${
                        active
                          ? "border-red-brand bg-elevated text-ink"
                          : "border-hairline bg-field text-muted hover:text-ink"
                      }`}
                    >
                      <p className="text-xs font-semibold text-ink">{fx.label}</p>
                      <p className="text-[10px] text-muted mt-0.5 leading-tight">{fx.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>
    );
  }

  // CASE 6: Video Clip selected (Video / Anim / Speed / Crop / Audio / Color / Wheels / HSL / Key)
  const videoTabs: Array<{ id: VideoInspectorTabId; label: string }> = [
    { id: "basic", label: "Video" },
    { id: "anim", label: "Anim" },
    { id: "speed", label: "Speed" },
    { id: "crop", label: "Crop" },
    { id: "audio", label: "Audio" },
    { id: "adjust", label: "Color" },
    { id: "wheels", label: "Wheels" },
    { id: "hsl", label: "HSL" },
    { id: "cutout", label: "Mask" },
  ];
  const hslBand = draft.hsl[activeHsl];

  return (
    <aside aria-label="Selected Video Clip Inspector" className="flex flex-col bg-surface w-full min-h-0">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-hairline">
        <h2 className="text-xs font-semibold text-ink truncate">
          {selectedVideoMat?.name ?? "Clip"}
          {selectedVideo?.trackIndex === 1 ? " (PIP)" : ""}
        </h2>
        <button type="button" onClick={() => selectedVideo && deleteSegment(selectedVideo.id)} className="px-2 py-1 rounded border border-red-brand/60 text-[11px] text-red-text hover:bg-red-cta hover:text-white shrink-0">
          Delete Clip
        </button>
      </div>

      <div role="tablist" aria-label="Clip properties" className="flex flex-wrap gap-1 px-3 py-2 border-b border-hairline">
        {videoTabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={inspectorTab === t.id}
            onClick={() => setInspectorTab(t.id)}
            className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
              inspectorTab === t.id ? "bg-elevated text-ink" : "text-muted hover:text-ink hover:bg-field"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {inspectorTab === "basic" && selectedVideo && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" onClick={splitAtPlayhead} className="py-1.5 rounded border border-hairline bg-field text-xs text-ink hover:border-muted">Split (S)</button>
              <button type="button" onClick={() => duplicateSegment(selectedVideo.id)} className="py-1.5 rounded border border-hairline bg-field text-xs text-ink hover:border-muted">Duplicate</button>
              <button type="button" disabled={selectedVideoIdx <= 0} onClick={() => moveSegmentOrder(selectedVideo.id, -1)} className="py-1.5 rounded border border-hairline bg-field text-xs text-ink hover:border-muted disabled:opacity-35">Move Left</button>
              <button type="button" disabled={selectedVideoIdx >= sameTrackVideos.length - 1} onClick={() => moveSegmentOrder(selectedVideo.id, 1)} className="py-1.5 rounded border border-hairline bg-field text-xs text-ink hover:border-muted disabled:opacity-35">Move Right</button>
            </div>

            {/* Overlay PIP Track Switcher + Keyframe Diamond */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => toggleSegmentTrack(selectedVideo.id)}
                className="py-1.5 rounded border border-hairline bg-elevated text-[11px] text-ink hover:border-red-brand"
              >
                {selectedVideo.trackIndex === 0 ? "Move to Overlay" : "Move to Main"}
              </button>
              <button
                type="button"
                onClick={() => toggleKeyframeAtPlayhead(selectedVideo.id)}
                className="py-1.5 rounded border border-amber-400/60 bg-field text-[11px] text-amber-300 hover:bg-elevated"
              >
                + Keyframe ({selectedVideo.keyframes.length})
              </button>
            </div>
            {selectedVideo.keyframes.length > 0 && (
              <div className="flex items-center justify-between px-2 py-1 rounded bg-field border border-hairline text-[10px] font-mono text-muted">
                <span>{selectedVideo.keyframes.length} {selectedVideo.keyframes.length === 1 ? "keyframe" : "keyframes"}, drag them on the timeline</span>
                <button type="button" onClick={() => clearKeyframes(selectedVideo.id)} className="text-red-text hover:underline">
                  Clear
                </button>
              </div>
            )}
            <HitMovesNote seg={selectedVideo} draft={draft} />
            <CutMovesNote seg={selectedVideo} />

            <div className="grid grid-cols-3 gap-1.5">
              <button type="button" aria-pressed={selectedVideo.flipH} onClick={() => updateSegment(selectedVideo.id, { flipH: !selectedVideo.flipH })} className={`py-1.5 rounded border text-[11px] ${selectedVideo.flipH ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"}`}>Flip H</button>
              <button type="button" aria-pressed={selectedVideo.flipV} onClick={() => updateSegment(selectedVideo.id, { flipV: !selectedVideo.flipV })} className={`py-1.5 rounded border text-[11px] ${selectedVideo.flipV ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"}`}>Flip V</button>
              <button type="button" onClick={() => updateSegment(selectedVideo.id, { rotationDeg: ((selectedVideo.rotationDeg + 90 + 180) % 360) - 180 })} className="py-1.5 rounded border border-hairline bg-field text-[11px] text-muted hover:text-ink">Rotate 90</button>
            </div>

            <div className="pt-3 border-t border-hairline space-y-3">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase text-muted">Transform</p>
                <button type="button" onClick={() => updateSegment(selectedVideo.id, { scale: 1, xOffset: 0, yOffset: 0, rotationDeg: 0, opacity: 1, flipH: false, flipV: false })} className="text-[10px] font-mono text-muted hover:text-ink underline">Reset</button>
              </div>
              <SliderRow id="clip-scale" recordUndo label="Scale" value={selectedVideo.scale} min={0.2} max={2.5} display={`${Math.round(selectedVideo.scale * 100)}%`} onChange={(scale) => updateSegment(selectedVideo.id, { scale })} />
              <SliderRow id="clip-x" recordUndo label="Position X" value={selectedVideo.xOffset} min={-0.5} max={0.5} display={`${Math.round(selectedVideo.xOffset * 100)}%`} onChange={(xOffset) => updateSegment(selectedVideo.id, { xOffset })} />
              <SliderRow id="clip-y" recordUndo label="Position Y" value={selectedVideo.yOffset} min={-0.5} max={0.5} display={`${Math.round(selectedVideo.yOffset * 100)}%`} onChange={(yOffset) => updateSegment(selectedVideo.id, { yOffset })} />
              <SliderRow id="clip-rot" recordUndo label="Rotation" value={selectedVideo.rotationDeg} min={-180} max={180} step={1} display={`${selectedVideo.rotationDeg} deg`} onChange={(rotationDeg) => updateSegment(selectedVideo.id, { rotationDeg })} />
              <SliderRow id="clip-op" recordUndo label="Opacity" value={selectedVideo.opacity} min={0} max={1} display={`${Math.round(selectedVideo.opacity * 100)}%`} onChange={(opacity) => updateSegment(selectedVideo.id, { opacity })} />
              {selectedVideo.trackIndex === 0 && (
                <>
                  <SliderRow id="clip-mblur" recordUndo label="Camera motion blur" value={selectedVideo.motionBlur ?? 0} min={0} max={1.5} display={`${Math.round((selectedVideo.motionBlur ?? 0) * 100)}%`} onChange={(motionBlur) => updateSegment(selectedVideo.id, { motionBlur })} />
                  <button type="button" aria-pressed={!!selectedVideo.mirrorEdges} onClick={() => updateSegment(selectedVideo.id, { mirrorEdges: !selectedVideo.mirrorEdges })} className={`w-full py-1.5 rounded border text-[11px] ${selectedVideo.mirrorEdges ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"}`}>Mirror edges</button>
                  <button type="button" aria-pressed={!!selectedVideo.colorsFirst} title="Blur and streaks mix the finished colours. Best with a strong look" onClick={() => updateSegment(selectedVideo.id, { colorsFirst: !selectedVideo.colorsFirst })} className={`w-full py-1.5 rounded border text-[11px] ${selectedVideo.colorsFirst ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"}`}>Colours before blur</button>
                </>
              )}
            </div>

            <ScreenControls seg={selectedVideo} />

            <FollowControls kind="clip" follow={selectedVideo.follow} onChange={(follow) => updateSegment(selectedVideo.id, followPatch(selectedVideo, follow))} />

            {selectedVideo.trackIndex === 0 && selectedVideoIdx > 0 && <TransitionControls seg={selectedVideo} />}

            <div className="pt-2 border-t border-hairline font-mono text-[11px] text-muted">
              Start: {(selectedVideo.targetRange.startUs / US_PER_SEC).toFixed(2)}s | Dur: {(selectedVideo.targetRange.durationUs / US_PER_SEC).toFixed(2)}s
            </div>
          </>
        )}

        {inspectorTab === "anim" && selectedVideo && (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="font-mono text-[10px] uppercase text-muted">In Animation</p>
              <div className="grid grid-cols-2 gap-1.5">
                {ANIM_IN_LIST.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    aria-pressed={selectedVideo.animIn === a.id}
                    onClick={() => updateSegment(selectedVideo.id, { animIn: a.id })}
                    className={`py-1.5 px-2 rounded border text-xs ${
                      selectedVideo.animIn === a.id ? "border-red-brand bg-elevated text-ink font-medium" : "border-hairline bg-field text-muted hover:text-ink"
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <SliderRow id="anim-in-dur" recordUndo label="In Duration" value={selectedVideo.animInUs / US_PER_SEC} min={0.15} max={2} step={0.05} display={`${(selectedVideo.animInUs / US_PER_SEC).toFixed(2)}s`} onChange={(s) => updateSegment(selectedVideo.id, { animInUs: Math.round(s * US_PER_SEC) })} />
            </div>

            <div className="pt-3 border-t border-hairline space-y-2">
              <p className="font-mono text-[10px] uppercase text-muted">Out Animation</p>
              <div className="grid grid-cols-2 gap-1.5">
                {ANIM_OUT_LIST.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    aria-pressed={selectedVideo.animOut === a.id}
                    onClick={() => updateSegment(selectedVideo.id, { animOut: a.id })}
                    className={`py-1.5 px-2 rounded border text-xs ${
                      selectedVideo.animOut === a.id ? "border-red-brand bg-elevated text-ink font-medium" : "border-hairline bg-field text-muted hover:text-ink"
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
              <SliderRow id="anim-out-dur" recordUndo label="Out Duration" value={selectedVideo.animOutUs / US_PER_SEC} min={0.15} max={2} step={0.05} display={`${(selectedVideo.animOutUs / US_PER_SEC).toFixed(2)}s`} onChange={(s) => updateSegment(selectedVideo.id, { animOutUs: Math.round(s * US_PER_SEC) })} />
            </div>

            {/* Dual-Null AMV Motion Rig + Circular X/Y Shake + Flow-Matched Swing + Velocity Blur */}
            <div className="pt-3 border-t border-hairline space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase text-muted">Dual-Null Motion Rig</p>
                {selectedVideo.motionRig && (
                  <button
                    type="button"
                    onClick={() => updateSegment(selectedVideo.id, { motionRig: undefined })}
                    className="text-[10px] font-mono text-muted hover:text-ink underline"
                  >
                    Reset Rig
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="space-y-1">
                  <label htmlFor="rig-in" className="text-[11px] text-muted">Null 1 (In)</label>
                  <select
                    id="rig-in"
                    value={selectedVideo.motionRig?.inPreset ?? "none"}
                    onChange={(e) =>
                      updateSegment(selectedVideo.id, {
                        motionRig: {
                          outPreset: "none",
                          ...selectedVideo.motionRig,
                          inPreset: e.target.value as NonNullable<typeof selectedVideo.motionRig>["inPreset"],
                        },
                      })
                    }
                    className="w-full px-1.5 py-1 rounded bg-field border border-hairline text-[11px] text-ink"
                  >
                    <option value="none">None</option>
                    <option value="zoom-in-settle">Zoom In Settle</option>
                    <option value="zoom-out-settle">Zoom Out Settle</option>
                    <option value="slide-left">Slide Left</option>
                    <option value="slide-right">Slide Right</option>
                    <option value="slide-up">Slide Up</option>
                    <option value="fisheye-pop">Fisheye Pop</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="rig-out" className="text-[11px] text-muted">Null 2 (Out)</label>
                  <select
                    id="rig-out"
                    value={selectedVideo.motionRig?.outPreset ?? "none"}
                    onChange={(e) =>
                      updateSegment(selectedVideo.id, {
                        motionRig: {
                          inPreset: "none",
                          ...selectedVideo.motionRig,
                          outPreset: e.target.value as NonNullable<typeof selectedVideo.motionRig>["outPreset"],
                        },
                      })
                    }
                    className="w-full px-1.5 py-1 rounded bg-field border border-hairline text-[11px] text-ink"
                  >
                    <option value="none">None</option>
                    <option value="zoom-out-suction">Zoom Out Suction</option>
                    <option value="zoom-in-push">Zoom In Push</option>
                    <option value="slide-left">Slide Left</option>
                    <option value="slide-right">Slide Right</option>
                    <option value="slide-up">Slide Up</option>
                  </select>
                </div>
              </div>
              <SliderRow
                id="rig-circ"
recordUndo
                label="Circular X/Y Shake"
                value={selectedVideo.motionRig?.circularShake ?? 0}
                min={0}
                max={1}
                onChange={(circularShake) =>
                  updateSegment(selectedVideo.id, {
                    motionRig: {
                      inPreset: selectedVideo.motionRig?.inPreset ?? "none",
                      outPreset: selectedVideo.motionRig?.outPreset ?? "none",
                      ...selectedVideo.motionRig,
                      circularShake,
                    },
                  })
                }
              />
              <SliderRow
                id="rig-swing"
recordUndo
                label="Flow Swing (deg)"
                value={selectedVideo.motionRig?.swingDeg ?? 0}
                min={0}
                max={8}
                step={0.2}
                display={`${(selectedVideo.motionRig?.swingDeg ?? 0).toFixed(1)} deg`}
                onChange={(swingDeg) =>
                  updateSegment(selectedVideo.id, {
                    motionRig: {
                      inPreset: selectedVideo.motionRig?.inPreset ?? "none",
                      outPreset: selectedVideo.motionRig?.outPreset ?? "none",
                      ...selectedVideo.motionRig,
                      swingDeg,
                    },
                  })
                }
              />
              <SliderRow
                id="rig-vblur"
recordUndo
                label="Velocity Blur"
                value={selectedVideo.motionRig?.velocityBlur ?? 1}
                min={0}
                max={2}
                step={0.05}
                display={`${(selectedVideo.motionRig?.velocityBlur ?? 1).toFixed(2)}x`}
                onChange={(velocityBlur) =>
                  updateSegment(selectedVideo.id, {
                    motionRig: {
                      inPreset: selectedVideo.motionRig?.inPreset ?? "none",
                      outPreset: selectedVideo.motionRig?.outPreset ?? "none",
                      ...selectedVideo.motionRig,
                      velocityBlur,
                    },
                  })
                }
              />
            </div>
          </div>
        )}

        {inspectorTab === "speed" && selectedVideo && (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="font-mono text-[10px] uppercase text-muted">Normal Speed</p>
              <SliderRow id="clip-spd" recordUndo label="Playback Rate" value={selectedVideo.speed} min={0.25} max={4} step={0.05} display={`${selectedVideo.speed.toFixed(2)}x`} onChange={(speed) => updateSegment(selectedVideo.id, { speed })} />
            </div>

            {selectedVideoMat?.kind !== "image" && <LandOnBeat seg={selectedVideo} draft={draft} />}

            <div className="pt-3 border-t border-hairline space-y-2">
              <p className="font-mono text-[10px] uppercase text-muted">Speed Graph</p>
              <SpeedGraphEditor key={selectedVideo.id} seg={selectedVideo} />
            </div>

            <div className="pt-3 border-t border-hairline space-y-2">
              <p className="font-mono text-[10px] uppercase text-muted">Speed Curves (CapCut Style)</p>
              <div className="grid grid-cols-2 gap-1.5">
                {SPEED_CURVE_LABELS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={selectedVideo.speedCurve === c.id}
                    onClick={() =>
                      undoable(() =>
                        updateSegment(selectedVideo.id, {
                          speedCurve: c.id,
                          // "custom" starts from whatever curve is playing now
                          ...(c.id === "custom" && {
                            speedGraph: selectedVideo.speedGraph ?? resolveSpeedGraph(selectedVideo) ?? SPEED_GRAPH_PRESETS.none,
                          }),
                        })
                      )
                    }
                    className={`p-2 rounded border text-left ${
                      selectedVideo.speedCurve === c.id ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"
                    }`}
                  >
                    <p className="text-xs font-semibold text-ink">{c.label}</p>
                    <p className="text-[10px] text-muted mt-0.5 leading-tight">{c.desc}</p>
                  </button>
                ))}
              </div>
            </div>
            {selectedVideoMat?.kind === "video" && <TwixtorBakeButton segmentId={selectedVideo.id} />}
          </div>
        )}

        {inspectorTab === "crop" && selectedVideo && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] uppercase text-muted">Frame Fit & Crop</p>
              <button type="button" onClick={() => updateSegment(selectedVideo.id, { crop: createDefaultCrop(), fitMode: "contain" })} className="text-[10px] font-mono text-muted hover:text-ink underline">Reset Crop</button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(["contain", "cover"] as const).map((mode) => (
                <button key={mode} type="button" aria-pressed={selectedVideo.fitMode === mode} onClick={() => updateSegment(selectedVideo.id, { fitMode: mode })} className={`py-1.5 rounded border text-xs ${selectedVideo.fitMode === mode ? "border-red-brand bg-elevated text-ink font-medium" : "border-hairline bg-field text-muted hover:text-ink"}`}>
                  {mode === "contain" ? "Fit Frame" : "Fill Frame"}
                </button>
              ))}
            </div>
            <SliderRow id="crop-top" recordUndo label="Crop Top" value={selectedVideo.crop.top} min={0} max={0.45} display={`${Math.round(selectedVideo.crop.top * 100)}%`} onChange={(top) => updateSegment(selectedVideo.id, { crop: { ...selectedVideo.crop, top } })} />
            <SliderRow id="crop-bot" recordUndo label="Crop Bottom" value={selectedVideo.crop.bottom} min={0} max={0.45} display={`${Math.round(selectedVideo.crop.bottom * 100)}%`} onChange={(bottom) => updateSegment(selectedVideo.id, { crop: { ...selectedVideo.crop, bottom } })} />
            <SliderRow id="crop-left" recordUndo label="Crop Left" value={selectedVideo.crop.left} min={0} max={0.45} display={`${Math.round(selectedVideo.crop.left * 100)}%`} onChange={(left) => updateSegment(selectedVideo.id, { crop: { ...selectedVideo.crop, left } })} />
            <SliderRow id="crop-right" recordUndo label="Crop Right" value={selectedVideo.crop.right} min={0} max={0.45} display={`${Math.round(selectedVideo.crop.right * 100)}%`} onChange={(right) => updateSegment(selectedVideo.id, { crop: { ...selectedVideo.crop, right } })} />
          </div>
        )}

        {inspectorTab === "audio" && selectedVideo && (
          <div className="space-y-4">
            <p className="font-mono text-[10px] uppercase text-muted">Original Clip Audio</p>
            <SliderRow id="clip-vol" recordUndo label="Clip Volume" value={selectedVideo.volume} min={0} max={1} display={`${Math.round(selectedVideo.volume * 100)}%`} onChange={(volume) => updateSegment(selectedVideo.id, { volume })} />
            <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
              <span className="text-ink">Mute Clip Audio</span>
              <input type="checkbox" checked={selectedVideo.muted} onChange={(e) => updateSegment(selectedVideo.id, { muted: e.target.checked })} />
            </label>

            <div className="pt-3 border-t border-hairline space-y-2">
              <p className="font-mono text-[10px] uppercase text-muted">Detach Audio (CapCut Style)</p>
              <button
                type="button"
                disabled={extracting || selectedVideoMat?.kind !== "video"}
                onClick={async () => {
                  if (!selectedVideoMat || selectedVideoMat.kind !== "video") return;
                  setExtractMsg(null);
                  setExtracting(true);
                  try {
                    const newId = `audio-ext-${Date.now()}`;
                    const { durationUs, beatMap } = await mediaRuntime.extractAudioFromVideo(
                      selectedVideoMat.id,
                      newId
                    );
                    detachAudio(selectedVideo.id, {
                      id: newId,
                      name: `${selectedVideoMat.name} (Audio)`,
                      kind: "extracted",
                      durationUs,
                      beatMap,
                    });
                  } catch (err) {
                    setExtractMsg(
                      err instanceof Error ? err.message : "Could not extract audio from video."
                    );
                  } finally {
                    setExtracting(false);
                  }
                }}
                className="w-full py-2 rounded border border-hairline bg-field text-xs text-ink hover:border-red-brand disabled:opacity-40"
              >
                {extracting ? "Extracting Audio..." : "Extract Audio to Track"}
              </button>
              {selectedVideoMat?.kind !== "video" && (
                <p className="text-[10px] text-muted">
                  Import a video file with sound to detach its audio onto the Audio track for trimming, splitting, and Voice FX.
                </p>
              )}
              {extractMsg && <p className="text-[11px] text-ink">{extractMsg}</p>}
            </div>
          </div>
        )}

        {inspectorTab === "adjust" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] uppercase text-muted">Color & Film Grade</p>
              <button type="button" onClick={resetGrading} className="text-[11px] font-mono text-muted hover:text-ink underline">Reset</button>
            </div>
            <SliderRow id="sl-temp" label="Temperature" value={draft.colorGrade.temperature} min={-1} max={1} onChange={(temperature) => updateColorGrade({ temperature })} />
            <SliderRow id="sl-tint" label="Tint" value={draft.colorGrade.tint} min={-1} max={1} onChange={(tint) => updateColorGrade({ tint })} />
            <SliderRow id="sl-bright" label="Brightness" value={draft.colorGrade.brightness} min={-1} max={1} onChange={(brightness) => updateColorGrade({ brightness })} />
            <SliderRow id="sl-contrast" label="Contrast" value={draft.colorGrade.contrast} min={-1} max={1} onChange={(contrast) => updateColorGrade({ contrast })} />
            <SliderRow id="sl-sat" label="Saturation" value={draft.colorGrade.saturation} min={-1} max={1} onChange={(saturation) => updateColorGrade({ saturation })} />
            <SliderRow id="sl-hi" label="Highlights" value={draft.colorGrade.highlights} min={-1} max={1} onChange={(highlights) => updateColorGrade({ highlights })} />
            <SliderRow id="sl-sh" label="Shadows" value={draft.colorGrade.shadows} min={-1} max={1} onChange={(shadows) => updateColorGrade({ shadows })} />
            <SliderRow id="sl-fade" label="Matte Fade" value={draft.colorGrade.fade} min={0} max={1} onChange={(fade) => updateColorGrade({ fade })} />
            <SliderRow id="sl-vig" label="Vignette" value={draft.colorGrade.vignette} min={0} max={1} onChange={(vignette) => updateColorGrade({ vignette })} />
            <SliderRow id="sl-grain" label="Film Grain" value={draft.colorGrade.grain} min={0} max={1} onChange={(grain) => updateColorGrade({ grain })} />
          </div>
        )}

        {inspectorTab === "wheels" && (
          <div className="space-y-3">
            {([
              { key: "lift", title: "Lift (Shadows)", min: -0.35, max: 0.35 },
              { key: "gamma", title: "Gamma (Midtones)", min: 0.5, max: 1.6 },
              { key: "gain", title: "Gain (Highlights)", min: 0.5, max: 1.6 },
            ] as const).map((w) => (
              <div key={w.key} className="p-2.5 rounded bg-field border border-hairline space-y-2">
                <p className="text-[11px] font-mono uppercase text-ink">{w.title}</p>
                <SliderRow id={`w-${w.key}-r`} label="Red" value={draft.colorWheels[w.key][0]} min={w.min} max={w.max} onChange={(v) => updateWheelAxis(w.key, 0, v)} />
                <SliderRow id={`w-${w.key}-g`} label="Green" value={draft.colorWheels[w.key][1]} min={w.min} max={w.max} onChange={(v) => updateWheelAxis(w.key, 1, v)} />
                <SliderRow id={`w-${w.key}-b`} label="Blue" value={draft.colorWheels[w.key][2]} min={w.min} max={w.max} onChange={(v) => updateWheelAxis(w.key, 2, v)} />
              </div>
            ))}
            <SliderRow id="w-luma" label="LumaMix" value={draft.colorWheels.lumaMix} min={0} max={1} onChange={(lumaMix) => updateColorWheels({ lumaMix })} />
          </div>
        )}

        {inspectorTab === "hsl" && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-1.5">
              {HSL_CHANNELS.map((ch) => (
                <button key={ch.id} type="button" onClick={() => setActiveHsl(ch.id)} aria-pressed={activeHsl === ch.id} className={`flex items-center gap-1 px-1.5 py-1 rounded border text-[11px] ${activeHsl === ch.id ? "border-ink bg-elevated text-ink font-medium" : "border-hairline bg-field text-muted hover:text-ink"}`}>
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ch.swatch }} aria-hidden="true" />
                  <span className="truncate">{ch.label}</span>
                </button>
              ))}
            </div>
            <div className="p-3 rounded bg-field border border-hairline space-y-2.5">
              <p className="text-xs font-semibold text-ink capitalize">{activeHsl} Band</p>
              <SliderRow id="hsl-h" label="Hue" value={hslBand.hue} min={-30} max={30} step={0.5} display={`${hslBand.hue.toFixed(1)} deg`} onChange={(hue) => updateHslChannel(activeHsl, { hue })} />
              <SliderRow id="hsl-s" label="Saturation" value={hslBand.saturation} min={-1} max={1} onChange={(saturation) => updateHslChannel(activeHsl, { saturation })} />
              <SliderRow id="hsl-l" label="Luminance" value={hslBand.luminance} min={-1} max={1} onChange={(luminance) => updateHslChannel(activeHsl, { luminance })} />
            </div>
          </div>
        )}

        {inspectorTab === "cutout" && (
          <div className="space-y-4">
            {selectedVideo && (
              <div className="space-y-2.5 pb-3 border-b border-hairline">
                <p className="font-mono text-[10px] uppercase text-muted">Subject Cutout & Masking</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: "none", label: "No Mask" },
                      { id: "dark-void-key", label: "Dark Void Key" },
                      { id: "ai-matte", label: "AI Rotoscope" },
                      { id: "ellipse", label: "Soft Oval" },
                      { id: "path", label: "Path Shape" },
                    ] as const
                  ).map((m) => {
                    const active = (selectedVideo.mask?.kind ?? "none") === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          undoable(() => updateSegment(selectedVideo.id, {
                            mask:
                              m.id === "none"
                                ? undefined
                                : m.id === "path"
                                ? defaultPathMask(selectedVideo.mask)
                                : {
                                    kind: m.id,
                                    matteMaterialId: selectedVideo.mask?.matteMaterialId,
                                    bgMode: selectedVideo.mask?.bgMode ?? "emerald-studio",
                                    rimGlow: selectedVideo.mask?.rimGlow ?? 0.55,
                                    rimColor: selectedVideo.mask?.rimColor ?? "#54fce2",
                                    feather: selectedVideo.mask?.feather ?? 0.35,
                                    stickersBehindSubject: selectedVideo.mask?.stickersBehindSubject ?? false,
                                  },
                          }))
                        }
                        className={`py-1.5 px-2 rounded border text-xs ${
                          active
                            ? "border-red-brand bg-elevated text-ink font-medium"
                            : "border-hairline bg-field text-muted hover:text-ink"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
                {selectedVideo.mask && selectedVideo.mask.kind !== "none" && (
                  <div className="space-y-2.5 pt-1">
                    {selectedVideo.mask.kind === "ai-matte" && (() => {
                      const mid = selectedVideo.mask.matteMaterialId;
                      const isGenerated = mediaRuntime.isGeneratedMatte(mid);
                      const isPresetVideo = Boolean(
                        mid && !isGenerated && draft.materials.videos.some((v) => v.id === mid)
                      );
                      const canGenerate =
                        selectedVideoMat?.kind === "video" || selectedVideoMat?.kind === "image";

                      return (
                        <div className="p-2.5 rounded bg-field border border-hairline space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[10px] border ${
                                isGenerated
                                  ? "border-emerald-400/50 bg-emerald-500/10 text-emerald-300"
                                  : isPresetVideo
                                    ? "border-hairline bg-elevated text-muted"
                                    : "border-amber-400/50 bg-amber-500/10 text-amber-200"
                              }`}
                            >
                              {isGenerated
                                ? "Browser IS-Net ONNX Matte Ready"
                                : isPresetVideo
                                  ? "Preset Pre-Rendered Matte"
                                  : "No Matte Generated Yet"}
                            </span>
                          </div>
                          {canGenerate && (
                            <button
                              type="button"
                              disabled={mattingBusy}
                              onClick={async () => {
                                if (!selectedVideoMat || !selectedVideo.mask) return;
                                setMattingBusy(true);
                                setMattingStatus("Preparing client AI matting...");
                                try {
                                  const matteId = `ai-matte-${selectedVideo.id}-${Date.now()}`;
                                  if (selectedVideoMat.kind === "image") {
                                    const img = mediaRuntime.getImageElement(selectedVideoMat.id);
                                    if (!img) throw new Error("Image element is not loaded.");
                                    const canvas = await runClientImageMatte(
                                      img,
                                      img.naturalWidth || 1280,
                                      img.naturalHeight || 720,
                                      (msg) => setMattingStatus(msg)
                                    );
                                    mediaRuntime.registerGeneratedMatte(matteId, {
                                      startSec: 0,
                                      fps: 1,
                                      frames: [canvas],
                                    });
                                  } else {
                                    const startSec = selectedVideo.sourceRange.startUs / US_PER_SEC;
                                    const durSec = selectedVideo.sourceRange.durationUs / US_PER_SEC;
                                    const result = await runClientVideoMatte(
                                      selectedVideoMat.id,
                                      startSec,
                                      durSec,
                                      10,
                                      (matId, tSec) => mediaRuntime.seekVideoExact(matId, tSec),
                                      (msg) => setMattingStatus(msg)
                                    );
                                    mediaRuntime.registerGeneratedMatte(matteId, result);
                                  }
                                  updateSegment(selectedVideo.id, {
                                    mask: {
                                      ...selectedVideo.mask,
                                      kind: "ai-matte",
                                      matteMaterialId: matteId,
                                    },
                                  });
                                  setMattingStatus(
                                    isGenerated
                                      ? "Regenerated client IS-Net alpha matte."
                                      : "Client IS-Net alpha matte ready and attached."
                                  );
                                } catch (err) {
                                  setMattingStatus(
                                    err instanceof Error
                                      ? err.message
                                      : "Client AI matting failed."
                                  );
                                } finally {
                                  setMattingBusy(false);
                                }
                              }}
                              className="w-full py-1.5 px-2 rounded border border-red-brand/60 bg-surface text-xs text-ink hover:bg-red-cta hover:text-white disabled:opacity-50 transition-colors"
                            >
                              {mattingBusy
                                ? "Generating Matte..."
                                : isGenerated
                                  ? "Regenerate AI Matte (In-Browser)"
                                  : "Generate AI Matte (In-Browser)"}
                            </button>
                          )}
                          {mattingStatus && (
                            <p className="font-mono text-[10px] text-muted leading-snug">
                              {mattingStatus}
                            </p>
                          )}
                        </div>
                      );
                    })()}
                    {selectedVideo.mask.kind === "path" && <PathMaskControls seg={selectedVideo} />}
                    <div className="space-y-1">
                      <label htmlFor="mask-bg-sel" className="text-xs text-muted">Background Replacement</label>
                      <select
                        id="mask-bg-sel"
                        value={selectedVideo.mask.bgMode}
                        onChange={(e) =>
                          updateSegment(selectedVideo.id, {
                            mask: {
                              ...selectedVideo.mask!,
                              bgMode: e.target.value as NonNullable<typeof selectedVideo.mask>["bgMode"],
                            },
                          })
                        }
                        className="w-full px-2 py-1.5 rounded bg-field border border-hairline text-xs text-ink"
                      >
                        <option value="emerald-studio">Emerald Backlit Studio</option>
                        <option value="feet-stage">Dual-Zone Lit Floor Stage</option>
                        <option value="starfield-indigo">Starfield Indigo Void</option>
                        <option value="dim-bg">Dimmed Soft Original BG</option>
                        <option value="original">Original Background</option>
                      </select>
                    </div>
                    <SliderRow
                      id="mask-rim"
recordUndo
                      label="Rim Aura Glow"
                      value={selectedVideo.mask.rimGlow}
                      min={0}
                      max={1}
                      onChange={(rimGlow) =>
                        updateSegment(selectedVideo.id, {
                          mask: { ...selectedVideo.mask!, rimGlow },
                        })
                      }
                    />
                    {selectedVideo.mask.rimGlow > 0 && (
                      <SliderRow
                        id="mask-reach"
                        recordUndo
                        label="Glow Reach"
                        value={selectedVideo.mask.rimReach ?? 0}
                        min={0}
                        max={80}
                        onChange={(reach) => updateSegment(selectedVideo.id, { mask: { ...selectedVideo.mask!, rimReach: reach >= 1 ? reach : undefined } })}
                      />
                    )}
                    <SliderRow
                      id="mask-feather"
recordUndo
                      label="Edge Feather"
                      value={selectedVideo.mask.feather}
                      min={0}
                      max={1}
                      onChange={(feather) =>
                        updateSegment(selectedVideo.id, {
                          mask: { ...selectedVideo.mask!, feather },
                        })
                      }
                    />
                    <label className="flex items-center justify-between p-2 rounded bg-field border border-hairline text-xs">
                      <span className="text-ink">Tuck Stickers Behind Subject</span>
                      <input
                        type="checkbox"
                        checked={Boolean(selectedVideo.mask.stickersBehindSubject)}
                        onChange={(e) =>
                          updateSegment(selectedVideo.id, {
                            mask: { ...selectedVideo.mask!, stickersBehindSubject: e.target.checked },
                          })
                        }
                      />
                    </label>
                    <p className="text-[10px] text-muted leading-snug">
                      Dark Void Key and Soft Oval run instantly on GPU/Canvas without downloading an AI model.
                    </p>
                  </div>
                )}
                <BehindTextField key={selectedVideo.id} seg={selectedVideo} />
              </div>
            )}
            <div className="space-y-3">
              <label className="flex items-center justify-between p-2.5 rounded bg-field border border-hairline text-xs">
                <span className="font-semibold text-ink">Chroma Key (Green Screen)</span>
                <input type="checkbox" checked={draft.chromaKey.enabled} onChange={(e) => updateChromaKey({ enabled: e.target.checked })} />
              </label>
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="ck-col" className="text-muted">Key Color</label>
              <input
                id="ck-col"
                type="color"
                value={`#${draft.chromaKey.keyColor.map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`}
                onChange={(e) => {
                  const hex = e.target.value.replace("#", "");
                  updateChromaKey({
                    keyColor: [
                      parseInt(hex.slice(0, 2), 16) / 255,
                      parseInt(hex.slice(2, 4), 16) / 255,
                      parseInt(hex.slice(4, 6), 16) / 255,
                    ],
                  });
                }}
                className="w-10 h-7 bg-transparent border border-hairline rounded"
              />
            </div>
            <SliderRow id="ck-sim" label="Similarity" value={draft.chromaKey.similarity} min={0.05} max={0.75} onChange={(similarity) => updateChromaKey({ similarity })} />
            <SliderRow id="ck-sm" label="Smoothness" value={draft.chromaKey.smoothness} min={0.02} max={0.45} onChange={(smoothness) => updateChromaKey({ smoothness })} />
              <SliderRow id="ck-sp" label="Spill Suppress" value={draft.chromaKey.spillSuppression} min={0} max={1} onChange={(spillSuppression) => updateChromaKey({ spillSuppression })} />
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
