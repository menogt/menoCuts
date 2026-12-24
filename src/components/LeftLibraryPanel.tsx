"use client";

import { useState, type ChangeEvent, type DragEvent } from "react";
import { EFFECT_CATALOG } from "@/engine/aiDirector";
import { SFX_CATALOG } from "@/engine/audioEngine";
import { TRANSITION_CATALOG } from "@/engine/catalog";
import { parseCubeLut } from "@/engine/colorMath";
import { STICKER_CATALOG } from "@/engine/overlays";
import {
  formatTimecode,
  US_PER_SEC,
  type CaptionStylePreset,
  type SfxKind,
  type TransitionKind,
} from "@/engine/types";
import { useEditorStore, type LeftTabId } from "@/store/useEditorStore";
import { FontControls } from "./inspector/FontControls";
import { BeatCorrection } from "./inspector/BeatCorrection";
import { BeatDipPanel } from "./inspector/BeatDipControls";
import { importMediaFiles, triggerLoadDemoProject } from "./fileImporter";
import { mayLeave, takeProjectFile } from "./projectStore";
import { Icon } from "./icons";
import { mediaRuntime } from "./mediaRuntime";
import { MusicSyncPanel } from "./MusicSyncPanel";

const CAPTION_STYLES: Array<{ id: CaptionStylePreset; label: string; desc: string }> = [
  { id: "zyper-cinematic", label: "Zyper Cinematic", desc: "Cinematic title with accent words" },
  { id: "metal-3d", label: "3D Metal", desc: "Solid letters that swing in and turn" },
  { id: "soft-serif", label: "Soft Serif", desc: "Film subtitle, letters drift into focus" },
  { id: "impact-condensed", label: "Impact Condensed", desc: "Heavy condensed uppercase punch" },
  { id: "xenoz-stretch", label: "Xenoz Stretch", desc: "Cyan/chrome italic X/Y stretch slam" },
  { id: "xenoz-sweep", label: "Xenoz Sweep", desc: "L->R wipe white & electric cyan stack" },
  { id: "xenoz-marquee", label: "Xenoz Marquee", desc: "Heavy title with cyan letter light-sweep" },
  { id: "voiceframe-blur", label: "Voiceframe Blur", desc: "Word-timed blur-rise + pop emphasis" },
  { id: "molob-whisper", label: "Molob Whisper", desc: "Tiny lowercase A24 dark-cinema subtitle" },
  { id: "gothic-crimson", label: "Gothic Crimson", desc: "Serif + glowing crimson punch keywords" },
  { id: "winter-script", label: "Winter Script", desc: "Calligraphic frost-glow italic cursive" },
  { id: "zyper-bento", label: "Zyper Bento", desc: "Stacked white words + 2x crimson hero word" },
  { id: "rztrc-arc", label: "Rztrc Curved Arc", desc: "Circular orbiting arc text with mint glow" },
  { id: "rztrc-box", label: "Rztrc Cursor Box", desc: "Matte dark badges + blinking mint cursor" },
  { id: "rztrc-pop", label: "Rztrc Pop Lyrics", desc: "Thick-stroke neon pink/mint staggered pop" },
  { id: "rztrc-constellation", label: "Constellation", desc: "Hollow star-node outline display (Retro)" },
  { id: "rztrc-credit", label: "Rztrc Credit Card", desc: "Jade-black glow outro with expanding rule" },
  { id: "script-vertical", label: "Vertical Stack", desc: "Vertical column graphic accent text" },
  { id: "punch-yellow", label: "Punch Yellow", desc: "Bold creator word highlight" },
  { id: "crimson-cinema", label: "Crimson Bar", desc: "Dark cinema bar with red word focus" },
  { id: "editorial-serif", label: "Editorial Serif", desc: "Warm serif word lift" },
  { id: "neon-box", label: "Crimson Box", desc: "Boxed highlight on active word" },
];

const EFFECT_CATS = ["All", "AMV", "Trending", "Retro", "Lens", "Nightclub", "Glitch", "Distortion"] as const;

function TabIcon({ id }: { id: LeftTabId }) {
  const cls = "w-[18px] h-[18px] shrink-0";
  switch (id) {
    case "media":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "audio":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M9 18V6l11-2v12" />
          <circle cx="6.5" cy="18" r="2.5" />
          <circle cx="17.5" cy="16" r="2.5" />
        </svg>
      );
    case "text":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M5 6h14M12 6v13M8.5 19h7" />
        </svg>
      );
    case "stickers":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M4 12a8 8 0 1116 0v3l-5 5H7a3 3 0 01-3-3v-5z" />
          <path d="M15 20v-4a1 1 0 011-1h4" />
        </svg>
      );
    case "effects":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2" />
        </svg>
      );
    case "transitions":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M4 6l8 6-8 6V6zM20 6l-8 6 8 6V6z" />
        </svg>
      );
    case "filters":
      return (
        <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="9.5" cy="10" r="5" />
          <circle cx="14.5" cy="14" r="5" />
        </svg>
      );
  }
}

const clipLength = (us: number) => {
  const sec = Math.max(1, Math.round(us / US_PER_SEC));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
};

export function LeftLibraryPanel() {
  const [mediaSearch, setMediaSearch] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [effectCat, setEffectCat] = useState<(typeof EFFECT_CATS)[number]>("All");
  const [effectSearch, setEffectSearch] = useState("");
  const [filterCat, setFilterCat] = useState<string>("All");
  const [recordingMic, setRecordingMic] = useState(false);

  const draft = useEditorStore((s) =>
    s.shadowProposal && s.previewingShadow ? s.shadowProposal.draft : s.draft
  );
  const luts = useEditorStore((s) => s.luts);
  const leftTab = useEditorStore((s) => s.leftTab);
  const selection = useEditorStore((s) => s.selection);

  const setLeftTab = useEditorStore((s) => s.setLeftTab);
  const appendVideoToTimeline = useEditorStore((s) => s.appendVideoToTimeline);
  const removeVideoMaterial = useEditorStore((s) => s.removeVideoMaterial);
  const addAudioMaterial = useEditorStore((s) => s.addAudioMaterial);
  const appendAudioToTimeline = useEditorStore((s) => s.appendAudioToTimeline);
  const setActiveAudio = useEditorStore((s) => s.setActiveAudio);
  const removeAudioMaterial = useEditorStore((s) => s.removeAudioMaterial);
  const setBeatGear = useEditorStore((s) => s.setBeatGear);
  const addEffect = useEditorStore((s) => s.addEffect);
  const addSticker = useEditorStore((s) => s.addSticker);
  const setSegmentTransition = useEditorStore((s) => s.setSegmentTransition);
  const applyTransitionToAll = useEditorStore((s) => s.applyTransitionToAll);
  const updateColorGrade = useEditorStore((s) => s.updateColorGrade);
  const addCustomLut = useEditorStore((s) => s.addCustomLut);
  const addCaptionAtPlayhead = useEditorStore((s) => s.addCaptionAtPlayhead);
  const setCaptionsStyle = useEditorStore((s) => s.setCaptionsStyle);
  const updateCaptionText = useEditorStore((s) => s.updateCaptionText);
  const deleteCaption = useEditorStore((s) => s.deleteCaption);
  const setSelection = useEditorStore((s) => s.setSelection);
  const setStatusNotice = useEditorStore((s) => s.setStatusNotice);

  const activeAudio = draft.materials.audios.find((a) => a.id === draft.activeAudioId) ?? null;

  const tabs: Array<{ id: LeftTabId; label: string }> = [
    { id: "media", label: "Media" },
    { id: "audio", label: "Audio" },
    { id: "text", label: "Text" },
    { id: "stickers", label: "Stickers" },
    { id: "effects", label: "Effects" },
    { id: "transitions", label: "Transitions" },
    { id: "filters", label: "Filters" },
  ];

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0 || takeProjectFile(files)) return;
    setErrorMsg(null);
    setBusyMsg(`Importing ${files.length} file${files.length > 1 ? "s" : ""}...`);
    const { errors } = await importMediaFiles(files, { autoAddToTimeline: true });
    setBusyMsg(null);
    if (errors.length > 0) setErrorMsg(errors.join(" | "));
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleFiles(e.dataTransfer.files);
    }
  };

  const handleCubeUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErrorMsg(null);
    setBusyMsg("Parsing 3D .cube LUT...");
    try {
      const text = await file.text();
      addCustomLut(parseCubeLut(file.name, text));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to parse .cube file.");
    } finally {
      setBusyMsg(null);
    }
  };

  const handleAddSfx = (kind: SfxKind) => {
    setErrorMsg(null);
    try {
      const sfx = mediaRuntime.ensureSfxBuffer(kind);
      addAudioMaterial({
        id: sfx.id,
        name: sfx.name,
        kind: "sfx",
        durationUs: sfx.durationUs,
        beatMap: sfx.beatMap,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not synthesize sound effect.");
    }
  };

  const toggleVoiceover = async () => {
    setErrorMsg(null);
    if (!recordingMic) {
      try {
        await mediaRuntime.startVoiceoverRecording();
        setRecordingMic(true);
        setStatusNotice("Recording microphone voiceover... click Stop Rec when finished.");
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Microphone access denied.");
      }
    } else {
      setRecordingMic(false);
      setBusyMsg("Processing voiceover...");
      try {
        const id = `vo-${Date.now()}`;
        const { durationUs, beatMap } = await mediaRuntime.stopVoiceoverRecording(id);
        addAudioMaterial({
          id,
          name: `Voiceover ${draft.materials.audios.filter((a) => a.kind === "voiceover").length + 1}`,
          kind: "voiceover",
          durationUs,
          beatMap,
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to save voiceover.");
      } finally {
        setBusyMsg(null);
      }
    }
  };

  const applyTransitionCard = (kind: TransitionKind) => {
    const v1 = draft.videoSegments.filter((s) => s.trackIndex === 0);
    if (selection?.type === "video") {
      const idx = v1.findIndex((s) => s.id === selection.id);
      if (idx > 0) {
        setSegmentTransition(selection.id, kind);
        setStatusNotice(`Applied ${kind} to selected cut.`);
        return;
      }
    }
    if (v1.length < 2) {
      setStatusNotice("Add or split at least 2 clips on Main Track to use transitions.");
      return;
    }
    applyTransitionToAll(kind);
  };

  const filteredEffects = EFFECT_CATALOG.filter((fx) => {
    const catOk = effectCat === "All" || fx.category === effectCat;
    const qOk =
      !effectSearch.trim() ||
      fx.name.toLowerCase().includes(effectSearch.toLowerCase()) ||
      fx.description.toLowerCase().includes(effectSearch.toLowerCase());
    return catOk && qOk;
  });

  const foundVideos = draft.materials.videos.filter((v) => v.name.toLowerCase().includes(mediaSearch.trim().toLowerCase()));

  const lutCats = ["All", ...Array.from(new Set(luts.map((l) => l.category)))];
  const filteredLuts = luts.filter((l) => filterCat === "All" || l.category === filterCat);

  return (
    <aside
      aria-label="Media and effects"
      className="flex flex-col lg:flex-row bg-surface border-r border-hairline w-full shrink-0 min-h-0"
    >
      <div
        role="tablist"
        aria-label="Asset categories"
        className="grid grid-cols-7 lg:flex lg:flex-col lg:w-[74px] shrink-0 lg:gap-1 lg:overflow-y-auto lg:border-r border-b lg:border-b-0 border-hairline bg-rail p-1.5"
      >
        {tabs.map((tab) => {
          const active = leftTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => setLeftTab(tab.id)}
              className={`flex flex-col items-center justify-center gap-1 py-2 rounded-lg text-[10px] font-medium transition-colors ${
                active ? "bg-elevated text-ink" : "text-muted hover:text-ink hover:bg-field"
              }`}
            >
              <TabIcon id={tab.id} />
              <span className="truncate max-w-full">{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col flex-1 lg:flex-none lg:w-[290px] min-w-0 min-h-0">
      {busyMsg && (
        <div role="status" className="px-3 py-2 bg-elevated border-b border-hairline text-xs text-ink">
          {busyMsg}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="px-3 py-2 bg-void border-b border-red-brand/60 text-xs text-red-text flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-muted hover:text-ink font-mono px-1" aria-label="Dismiss error">
            x
          </button>
        </div>
      )}

      <div
        className={`flex-1 overflow-y-auto p-3 space-y-3 ${dragOver ? "bg-elevated ring-2 ring-inset ring-red-brand" : ""}`}
        onDragOver={(e) => {
          if (leftTab !== "media" || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => leftTab === "media" && onDrop(e)}
      >
        {leftTab === "media" && (
          <>
            <div className="flex gap-2">
              <label className="relative flex-1 min-w-0">
                <span className="sr-only">Search clips</span>
                <Icon name="search" className="absolute left-2.5 top-2 w-4 h-4 text-muted pointer-events-none" />
                <input
                  type="search"
                  value={mediaSearch}
                  onChange={(e) => setMediaSearch(e.target.value)}
                  placeholder="Search clips..."
                  className="w-full h-8 pl-8 pr-2 rounded border border-hairline bg-field text-xs text-ink placeholder:text-muted"
                />
              </label>
              <label className="shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded border border-hairline bg-elevated text-xs font-semibold text-ink hover:border-muted/60 focus-within:outline-2 focus-within:outline-red-text">
                <Icon name="plus" className="w-3.5 h-3.5" />
                Import
                <input
                  type="file"
                  multiple
                  accept="video/*,image/*,audio/*"
                  onChange={(e) => {
                    if (e.target.files) void handleFiles(e.target.files);
                    e.target.value = "";
                  }}
                  className="sr-only"
                />
              </label>
            </div>

            {draft.materials.videos.length === 0 ? (
              <>
                <div className="rounded-lg border border-dashed border-muted/30 px-4 py-10 text-center space-y-1.5">
                  <p className="text-sm font-semibold text-ink">Drop your clips here</p>
                  <p className="text-xs text-muted leading-relaxed">Videos, photos and a song. They stay on this computer.</p>
                </div>
                <button
                  type="button"
                  onClick={() => mayLeave() && triggerLoadDemoProject()}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded border border-hairline bg-field hover:bg-elevated text-left"
                >
                  <span>
                    <span className="block text-xs font-medium text-ink">Load Demo Project</span>
                    <span className="block text-[11px] text-muted">Three clips, a beat and captions to play with</span>
                  </span>
                  <Icon name="arrow" className="w-3.5 h-3.5 text-muted" />
                </button>
              </>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <h2 className="font-medium text-ink">Project media</h2>
                  <span className="font-mono text-[11px] text-muted">
                    {draft.materials.videos.length} clip{draft.materials.videos.length === 1 ? "" : "s"}
                  </span>
                </div>
                {foundVideos.length === 0 && <p className="py-6 text-center text-xs text-muted">No clip has that name.</p>}
                <div className="grid grid-cols-2 gap-x-2.5 gap-y-3">
                  {foundVideos.map((v) => (
                    <div
                      key={v.id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData("application/x-meno-material", v.id)}
                      className="group min-w-0"
                    >
                      <div className="relative aspect-video rounded overflow-hidden bg-elevated ring-1 ring-hairline group-hover:ring-muted/60">
                        {v.thumbnailUrl ? (
                          <img src={v.thumbnailUrl} alt={v.name} width={240} height={135} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[10px] font-mono text-muted" style={{ backgroundColor: v.accentHex }}>
                            {v.kind.toUpperCase()}
                          </div>
                        )}
                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded-sm bg-black/75 font-mono text-[10px] text-white">
                          {clipLength(v.durationUs)}
                        </span>
                        <div className="absolute inset-x-1 top-1 flex gap-1 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => appendVideoToTimeline(v.id, 0)}
                            aria-label={`Add ${v.name} to main track`}
                            title="Add to the main track"
                            className="w-6 h-6 rounded bg-red-cta text-white hover:bg-red-brand flex items-center justify-center"
                          >
                            <Icon name="plus" className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => appendVideoToTimeline(v.id, 1)}
                            aria-label={`Add ${v.name} as V2 PIP overlay`}
                            title="Add on top, as an overlay"
                            className="h-6 px-1.5 rounded bg-black/75 text-[10px] font-medium text-white hover:bg-overlay"
                          >
                            Overlay
                          </button>
                          <button
                            type="button"
                            // Its media stays loaded until the project closes, so undo brings the clips back
                            onClick={() => removeVideoMaterial(v.id)}
                            aria-label={`Delete ${v.name}`}
                            title="Delete from project"
                            className="ml-auto w-6 h-6 rounded bg-black/75 text-white hover:bg-red-cta flex items-center justify-center"
                          >
                            <Icon name="close" className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-muted truncate" title={v.name}>{v.name}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {leftTab === "audio" && (
          <>
            <div className="flex items-center justify-between gap-1.5">
              <h2 className="text-xs font-semibold text-ink">Songs, SFX & Mic</h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void toggleVoiceover()}
                  className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
                    recordingMic
                      ? "border-red-brand bg-red-cta text-white"
                      : "border-hairline bg-field text-ink hover:border-red-brand"
                  }`}
                >
                  {recordingMic ? "Stop Rec" : "Record Mic"}
                </button>
                <label className="px-2.5 py-1 rounded bg-red-cta text-white text-[11px] font-semibold hover:bg-red-brand cursor-pointer">
                  + Upload
                  <input
                    type="file"
                    accept="audio/*"
                    onChange={(e) => {
                      if (e.target.files) void handleFiles(e.target.files);
                      e.target.value = "";
                    }}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            {draft.materials.audios.length === 0 ? (
              <div className="p-3.5 rounded border border-dashed border-hairline bg-field text-center space-y-2">
                <p className="text-xs text-muted">
                  Upload MP3/WAV music, record a voiceover, or drop built-in sound effects below.
                </p>
                <button
                  type="button"
                  onClick={() => mayLeave() && triggerLoadDemoProject()}
                  className="px-3 py-1.5 rounded border border-hairline bg-surface text-xs text-ink hover:border-muted"
                >
                  Load Demo 124 BPM Track
                </button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <p className="font-mono text-[10px] uppercase text-muted">
                  Project Audio ({draft.materials.audios.length})
                </p>
                {draft.materials.audios.map((aud) => {
                  const active = aud.id === draft.activeAudioId;
                  return (
                    <div
                      key={aud.id}
                      className={`p-2 rounded border ${
                        active ? "border-red-brand bg-elevated" : "border-hairline bg-field"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveAudio(aud.id);
                            const existingSeg = draft.audioSegments.find(
                              (s) => s.materialId === aud.id
                            );
                            if (existingSeg) setSelection({ type: "audio", id: existingSeg.id });
                          }}
                          className="text-left min-w-0 flex-1"
                        >
                          <p className="text-xs font-semibold text-ink truncate">{aud.name}</p>
                          <p className="font-mono text-[10px] text-muted mt-0.5">
                            {(aud.durationUs / US_PER_SEC).toFixed(1)}s | {aud.beatMap.bpm.toFixed(1)} BPM
                            {aud.kind !== "uploaded" && aud.kind !== "demo-synth"
                              ? ` | ${aud.kind.toUpperCase()}`
                              : ""}
                          </p>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => appendAudioToTimeline(aud.id)}
                            title="Add clip at playhead"
                            className="px-1.5 py-0.5 rounded bg-red-cta text-white text-[10px] font-bold hover:bg-red-brand"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => removeAudioMaterial(aud.id)}
                            aria-label={`Delete audio ${aud.name}`}
                            className="px-1.5 py-0.5 rounded border border-hairline text-[10px] font-mono text-muted hover:text-red-text"
                          >
                            x
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {activeAudio && (
              <div className="p-2.5 rounded bg-field border border-hairline space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted">Beat Density</span>
                  <div className="flex gap-1">
                    {(
                      [
                        { g: 1, label: "1x" },
                        { g: 2, label: "1/2" },
                        { g: 4, label: "Bar" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.g}
                        type="button"
                        onClick={() => setBeatGear(opt.g)}
                        aria-pressed={activeAudio.beatMap.gear === opt.g}
                        className={`px-2 py-0.5 text-[11px] font-mono rounded border ${
                          activeAudio.beatMap.gear === opt.g
                            ? "border-red-brand bg-elevated text-ink"
                            : "border-hairline text-muted hover:text-ink"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <BeatCorrection audio={activeAudio} />
              </div>
            )}

            <MusicSyncPanel />

            {/* CapCut-Style Built-In Sound Effects */}
            <div className="pt-2 border-t border-hairline space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-ink">
                  Sound Effects ({SFX_CATALOG.length})
                </h3>
                <span className="text-[10px] text-muted">Adds at playhead</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {SFX_CATALOG.map((sfx) => (
                  <button
                    key={sfx.kind}
                    type="button"
                    onClick={() => handleAddSfx(sfx.kind)}
                    className="p-2 rounded border border-hairline bg-field hover:border-red-brand text-left transition-colors"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <p className="text-[11px] font-semibold text-ink truncate">{sfx.name}</p>
                      <span className="font-mono text-[9px] text-muted shrink-0">
                        {sfx.durationSec.toFixed(1)}s
                      </span>
                    </div>
                    <p className="text-[10px] text-muted mt-0.5 leading-snug">{sfx.description}</p>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {leftTab === "text" && (
          <>
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-ink">Kinetic Captions</h2>
              <button type="button" onClick={() => addCaptionAtPlayhead("NEW KINETIC CAPTION")} className="px-2.5 py-1 rounded bg-red-cta text-white text-[11px] font-semibold hover:bg-red-brand">
                + Add Text
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {CAPTION_STYLES.map((st) => {
                const active = draft.captions[0]?.style === st.id;
                return (
                  <button key={st.id} type="button" onClick={() => setCaptionsStyle(st.id)} aria-pressed={active} className={`p-2 rounded border text-left ${active ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted hover:text-ink"}`}>
                    <p className="text-xs font-semibold text-ink">{st.label}</p>
                    <p className="text-[10px] text-muted mt-0.5">{st.desc}</p>
                  </button>
                );
              })}
            </div>
            <FontControls />
            {draft.captions.length === 0 ? (
              <p className="text-xs text-muted p-3 rounded bg-field border border-hairline">
                No captions on timeline. Click "+ Add Text" to insert an animated caption at the playhead.
              </p>
            ) : (
              <div className="space-y-2 pt-2 border-t border-hairline">
                {draft.captions.map((cap, idx) => (
                  <div key={cap.id} className="p-2 rounded bg-field border border-hairline space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-mono text-muted">
                      <span>Cue #{idx + 1} ({formatTimecode(cap.startUs, draft.fps)})</span>
                      <button type="button" onClick={() => deleteCaption(cap.id)} aria-label={`Delete caption ${idx + 1}`} className="text-muted hover:text-red-text">
                        Del
                      </button>
                    </div>
                    <input type="text" value={cap.words.map((w) => w.text).join(" ")} onFocus={() => setSelection({ type: "caption", id: cap.id })} onChange={(e) => updateCaptionText(cap.id, e.target.value)} className="w-full px-2 py-1 rounded bg-surface border border-hairline text-xs text-ink" />
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {leftTab === "stickers" && (
          <>
            <div className="space-y-1">
              <h2 className="text-xs font-semibold text-ink">Stickers & Framing Overlays</h2>
              <p className="text-[11px] text-muted">
                Camera frames, cinema letterbox bars, badges, and animated callouts.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {STICKER_CATALOG.map((st) => (
                <button
                  key={st.kind}
                  type="button"
                  onClick={() => addSticker(st.kind)}
                  className="text-left p-2.5 rounded border border-hairline bg-field hover:border-red-brand hover:bg-elevated transition-colors space-y-1"
                >
                  <p className="text-xs font-semibold text-ink">{st.name}</p>
                  <p className="font-mono text-[9px] uppercase text-muted">{st.category}</p>
                  <span className="block text-[10px] text-red-text">+ Add Overlay</span>
                </button>
              ))}
            </div>
          </>
        )}

        {leftTab === "effects" && (
          <>
            <BeatDipPanel draft={draft} />
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-ink">Video Effects ({EFFECT_CATALOG.length})</h2>
              </div>
              <input
                type="search"
                value={effectSearch}
                onChange={(e) => setEffectSearch(e.target.value)}
                placeholder="Search effects (VHS, glitch, blur, neon...)"
                aria-label="Search video effects"
                className="w-full px-2.5 py-1.5 rounded bg-field border border-hairline text-xs text-ink placeholder:text-muted/70"
              />
              <div className="flex flex-wrap gap-1" role="group" aria-label="Effect categories">
                {EFFECT_CATS.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={effectCat === cat}
                    onClick={() => setEffectCat(cat)}
                    className={`px-2 py-0.5 rounded text-[10px] font-medium border ${
                      effectCat === cat
                        ? "border-red-brand bg-elevated text-ink"
                        : "border-hairline bg-field text-muted hover:text-ink"
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {filteredEffects.map((fx) => {
                const isActive = draft.effects.some((e) => e.kind === fx.kind && e.enabled);
                return (
                  <button
                    key={fx.kind}
                    type="button"
                    onClick={() => addEffect(fx.kind)}
                    className={`text-left p-2.5 rounded border transition-colors flex flex-col justify-between gap-1.5 ${
                      isActive ? "border-red-brand bg-elevated" : "border-hairline bg-field hover:border-muted/70"
                    }`}
                  >
                    <div>
                      <p className="text-xs font-semibold text-ink leading-tight">{fx.name}</p>
                      <p className="font-mono text-[9px] uppercase text-muted mt-0.5">
                        {fx.category}
                        {fx.defaultBeatReactive ? " / Beat" : ""}
                      </p>
                    </div>
                    <p className="text-[10px] text-muted leading-snug line-clamp-2">{fx.description}</p>
                    <span className="text-[10px] font-medium text-red-text">+ Add Pass</span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {leftTab === "transitions" && (
          <>
            <div className="space-y-1">
              <h2 className="text-xs font-semibold text-ink">Cut Transitions ({TRANSITION_CATALOG.length})</h2>
              <p className="text-[11px] text-muted">
                Click any transition to apply to the selected cut (or all cuts).
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {TRANSITION_CATALOG.map((tr) => (
                <button
                  key={tr.kind}
                  type="button"
                  onClick={() => applyTransitionCard(tr.kind)}
                  className="text-left p-2.5 rounded border border-hairline bg-field hover:border-red-brand hover:bg-elevated transition-colors space-y-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-xs font-semibold text-ink truncate">{tr.name}</p>
                    <span className="font-mono text-[9px] text-muted uppercase">{tr.cat}</span>
                  </div>
                  <p className="text-[10px] text-muted leading-snug">{tr.desc}</p>
                </button>
              ))}
            </div>
          </>
        )}

        {leftTab === "filters" && (
          <>
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-ink">3D LUT Filters ({luts.length})</h2>
              <label className="px-2 py-1 rounded border border-hairline bg-elevated text-[11px] font-mono text-ink hover:border-muted">
                + .cube
                <input type="file" accept=".cube,.txt" onChange={handleCubeUpload} className="sr-only" />
              </label>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <label htmlFor="lut-str" className="text-muted">Strength</label>
                <span className="font-mono text-[11px] text-ink">
                  {Math.round(draft.colorGrade.lutIntensity * 100)}%
                </span>
              </div>
              <input
                id="lut-str"
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={draft.colorGrade.lutIntensity}
                onChange={(e) => updateColorGrade({ lutIntensity: parseFloat(e.target.value) })}
                className="w-full studio-range"
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {lutCats.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={filterCat === cat}
                  onClick={() => setFilterCat(cat)}
                  className={`px-2 py-0.5 rounded text-[10px] border ${
                    filterCat === cat ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-muted"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {filteredLuts.map((lut) => {
                const active = draft.colorGrade.lutId === lut.id;
                return (
                  <button
                    key={lut.id}
                    type="button"
                    onClick={() => updateColorGrade({ lutId: lut.id })}
                    aria-pressed={active}
                    className={`text-left p-2.5 rounded border transition-colors ${
                      active ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-field text-ink hover:border-muted/60"
                    }`}
                  >
                    <p className="text-xs font-semibold truncate">{lut.name}</p>
                    <p className="font-mono text-[9px] uppercase text-muted mt-0.5">{lut.category}</p>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
      </div>
    </aside>
  );
}
