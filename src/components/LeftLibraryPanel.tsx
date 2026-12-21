"use client";

import { useState, type ChangeEvent, type DragEvent } from "react";
import { EFFECT_CATALOG } from "@/engine/aiDirector";
import { SFX_CATALOG } from "@/engine/audioEngine";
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
import { importMediaFiles, triggerLoadDemoProject } from "./fileImporter";
import { mediaRuntime } from "./mediaRuntime";

const TRANSITION_CARDS: Array<{ kind: TransitionKind; name: string; cat: string; desc: string }> = [
  { kind: "tile-zoom-warp", name: "Tile Zoom Warp", cat: "AMV", desc: "Xenoz 3x3 mirrored zoom-out into Optics barrel warp." },
  { kind: "eye-zoom-punch", name: "Eye Zoom Punch", cat: "AMV", desc: "2.1x eye slam cut pulling back with radial blur." },
  { kind: "whip-whiteout", name: "Whip Whiteout", cat: "AMV", desc: "Pre-dip into 180px horizontal white/cyan smear." },
  { kind: "bleach-impact", name: "Bleach Impact", cat: "AMV", desc: "Silver bleach-bypass hold exploding into bloom." },
  { kind: "beat-blackout", name: "Blackout Drop", cat: "AMV", desc: "Heavy defocus into crisp 4-frame black drop." },
  { kind: "anamorphic-streak", name: "Anamorphic Streak", cat: "AMV", desc: "Neptun magenta/amber horizontal laser flare cut." },
  { kind: "film-burn", name: "Warm Film Burn", cat: "AMV", desc: "Neptun tangerine bokeh burn + soft defocus." },
  { kind: "pip-box-zoom", name: "PiP Box Zoom", cat: "AMV", desc: "Kakashi/Itachi center framed zoom-box reveal." },
  { kind: "tunnel-warp", name: "3D Tunnel Warp", cat: "AMV", desc: "Marin mirror-hallway warp into white-cyan flash." },
  { kind: "double-ghost", name: "Double Ghost", cat: "AMV", desc: "Molob double-exposure translucent ghost dissolve." },
  { kind: "film-strip-scroll", name: "35mm Film Scroll", cat: "AMV", desc: "script stacked film-strip vertical scroll with sprockets." },
  { kind: "bokeh-wipe", name: "Bokeh Orb Wipe", cat: "AMV", desc: "rztrc zoom-out bokeh defocus + vertical cobalt leak." },
  { kind: "pinch-warp", name: "Pinch Lens Warp", cat: "AMV", desc: "Zyper pinch-stretch non-linear warp with RGB split." },
  { kind: "starburst-tunnel", name: "Starburst Tunnel", cat: "AMV", desc: "rztrc radial warp needles + feathered oval face zoom." },
  { kind: "bokeh-defocus", name: "Bokeh Defocus", cat: "AMV", desc: "16-tap optical camera bokeh blur + cobalt bridge." },
  { kind: "silky-whip", name: "Silky Whip Pan", cat: "AMV", desc: "16-sample smooth motion-blur whip + mint mist veil." },
  { kind: "fisheye-suction", name: "Fisheye Suction", cat: "AMV", desc: "Lynt Edits dual-null zoom + fisheye -100 suction bridge." },
  { kind: "bloom-whip", name: "Emerald Bloom Whip", cat: "AMV", desc: "rztrc diagonal whip into white-emerald radial bloom." },
  { kind: "cross-dissolve", name: "Mix Dissolve", cat: "Basic", desc: "Smooth linear crossfade." },
  { kind: "dip-black", name: "Black Fade", cat: "Basic", desc: "Classic dip through black." },
  { kind: "whip-pan", name: "Whip Pan", cat: "Camera", desc: "Fast slide with 5-tap blur." },
  { kind: "zoom-burst", name: "Pull In Zoom", cat: "Camera", desc: "Kinetic punch zoom burst." },
  { kind: "spin-blur", name: "Spin Swirl", cat: "Camera", desc: "Rotational swirl cut." },
  { kind: "slide-up", name: "Slide Up", cat: "Slide", desc: "Vertical push reveal." },
  { kind: "iris-circle", name: "Iris Circle", cat: "Mask", desc: "Circular aperture wipe." },
  { kind: "glitch-wipe", name: "Glitch Wipe", cat: "Glitch", desc: "Horizontal scan tear." },
  { kind: "flash-cut", name: "White Flash", cat: "Light", desc: "Warm strobe flash cut." },
  { kind: "none", name: "Hard Cut", cat: "Basic", desc: "Remove transition." },
];

const CAPTION_STYLES: Array<{ id: CaptionStylePreset; label: string; desc: string }> = [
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
  const cls = "w-3.5 h-3.5 shrink-0";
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

export function LeftLibraryPanel() {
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
  const syncCutsToBeats = useEditorStore((s) => s.syncCutsToBeats);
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
    { id: "transitions", label: "Trans." },
    { id: "filters", label: "Filters" },
  ];

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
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

  const lutCats = ["All", ...Array.from(new Set(luts.map((l) => l.category)))];
  const filteredLuts = luts.filter((l) => filterCat === "All" || l.category === filterCat);

  return (
    <aside
      aria-label="CapCut-Style Media, Audio, Text, Stickers, Effects, Transitions, and Filters"
      className="flex flex-col bg-surface border-r border-hairline w-full lg:w-[360px] shrink-0 min-h-0"
    >
      {/* 7-Tab CapCut Icon+Label Strip */}
      <div
        role="tablist"
        aria-label="Asset categories"
        className="grid grid-cols-7 border-b border-hairline bg-void px-0.5"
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
              className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[9.5px] font-medium transition-colors border-b-2 ${
                active
                  ? "border-red-brand text-ink bg-surface"
                  : "border-transparent text-muted hover:text-ink"
              }`}
            >
              <TabIcon id={tab.id} />
              <span className="truncate max-w-full">{tab.label}</span>
            </button>
          );
        })}
      </div>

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

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {leftTab === "media" && (
          <>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              className={`rounded border border-dashed p-4 text-center transition-colors ${
                dragOver ? "border-red-brand bg-elevated" : "border-hairline bg-void hover:border-muted/60"
              }`}
            >
              <label className="flex flex-col items-center justify-center gap-2 cursor-pointer">
                <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand transition-colors">
                  + Import
                </span>
                <span className="text-xs text-muted leading-snug">
                  Drag and drop videos, photos, and audio files here
                </span>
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
              <div className="pt-2 space-y-2.5">
                <p className="text-[11px] text-center text-muted">
                  No media yet? Start with sample footage
                </p>
                <button
                  type="button"
                  onClick={triggerLoadDemoProject}
                  className="w-full p-3 rounded border border-hairline bg-void hover:border-muted/70 hover:bg-elevated text-left transition-colors space-y-1"
                >
                  <p className="text-xs font-semibold text-ink">Load Demo Project</p>
                  <p className="text-[11px] text-muted">
                    3 animated cinema clips + 124 BPM beat track + kinetic captions
                  </p>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span className="font-mono uppercase">Imported ({draft.materials.videos.length})</span>
                  <span className="text-[10px]">+ Main | PIP Overlay | x Del</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {draft.materials.videos.map((v) => (
                    <div
                      key={v.id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData("application/x-meno-material", v.id)}
                      className="rounded border border-hairline bg-void overflow-hidden hover:border-muted/70 transition-colors"
                    >
                      <div className="relative aspect-video bg-elevated overflow-hidden">
                        {v.thumbnailUrl ? (
                          <img src={v.thumbnailUrl} alt={v.name} width={240} height={135} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[10px] font-mono text-muted" style={{ backgroundColor: v.accentHex }}>
                            {v.kind.toUpperCase()}
                          </div>
                        )}
                        <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-void/85 font-mono text-[9px] text-ink">
                          {(v.durationUs / US_PER_SEC).toFixed(1)}s
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            mediaRuntime.disposeMedia(v.id);
                            removeVideoMaterial(v.id);
                          }}
                          aria-label={`Delete ${v.name}`}
                          title="Delete from project"
                          className="absolute top-1 right-1 w-5 h-5 rounded bg-void/90 border border-hairline text-[11px] font-mono text-muted hover:text-red-text hover:border-red-brand flex items-center justify-center"
                        >
                          x
                        </button>
                        <div className="absolute bottom-1 right-1 flex gap-1">
                          <button
                            type="button"
                            onClick={() => appendVideoToTimeline(v.id, 1)}
                            aria-label={`Add ${v.name} as V2 PIP overlay`}
                            title="Add as V2 Overlay (PIP)"
                            className="px-1.5 h-5 rounded bg-void/90 border border-hairline text-[9px] font-mono text-ink hover:border-red-brand flex items-center justify-center"
                          >
                            PIP
                          </button>
                          <button
                            type="button"
                            onClick={() => appendVideoToTimeline(v.id, 0)}
                            aria-label={`Add ${v.name} to main track`}
                            title="Add to V1 Main Track"
                            className="w-5 h-5 rounded bg-red-cta text-white text-xs font-bold hover:bg-red-brand flex items-center justify-center"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div className="px-2 py-1">
                        <p className="text-[11px] font-medium text-ink truncate" title={v.name}>{v.name}</p>
                      </div>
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
                      : "border-hairline bg-void text-ink hover:border-red-brand"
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
              <div className="p-3.5 rounded border border-dashed border-hairline bg-void text-center space-y-2">
                <p className="text-xs text-muted">
                  Upload MP3/WAV music, record a voiceover, or drop built-in sound effects below.
                </p>
                <button
                  type="button"
                  onClick={triggerLoadDemoProject}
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
                        active ? "border-red-brand bg-elevated" : "border-hairline bg-void"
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
                            {(aud.durationUs / US_PER_SEC).toFixed(1)}s | {aud.beatMap.bpm} BPM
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
              <div className="p-2.5 rounded bg-void border border-hairline space-y-2">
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
                <button
                  type="button"
                  onClick={() => syncCutsToBeats("whip-pan")}
                  className="w-full py-1.5 rounded bg-red-cta text-white text-xs font-semibold hover:bg-red-brand"
                >
                  Auto-Snap Video Cuts to Beats
                </button>
              </div>
            )}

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
                    className="p-2 rounded border border-hairline bg-void hover:border-red-brand text-left transition-colors"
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
                  <button key={st.id} type="button" onClick={() => setCaptionsStyle(st.id)} aria-pressed={active} className={`p-2 rounded border text-left ${active ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-void text-muted hover:text-ink"}`}>
                    <p className="text-xs font-semibold text-ink">{st.label}</p>
                    <p className="text-[10px] text-muted mt-0.5">{st.desc}</p>
                  </button>
                );
              })}
            </div>
            {draft.captions.length === 0 ? (
              <p className="text-xs text-muted p-3 rounded bg-void border border-hairline">
                No captions on timeline. Click "+ Add Text" to insert an animated caption at the playhead.
              </p>
            ) : (
              <div className="space-y-2 pt-2 border-t border-hairline">
                {draft.captions.map((cap, idx) => (
                  <div key={cap.id} className="p-2 rounded bg-void border border-hairline space-y-1.5">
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
                  className="text-left p-2.5 rounded border border-hairline bg-void hover:border-red-brand hover:bg-elevated transition-colors space-y-1"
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
                className="w-full px-2.5 py-1.5 rounded bg-void border border-hairline text-xs text-ink placeholder:text-muted/70"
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
                        : "border-hairline bg-void text-muted hover:text-ink"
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
                      isActive ? "border-red-brand bg-elevated" : "border-hairline bg-void hover:border-muted/70"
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
              <h2 className="text-xs font-semibold text-ink">Cut Transitions ({TRANSITION_CARDS.length})</h2>
              <p className="text-[11px] text-muted">
                Click any transition to apply to the selected cut (or all cuts).
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {TRANSITION_CARDS.map((tr) => (
                <button
                  key={tr.kind}
                  type="button"
                  onClick={() => applyTransitionCard(tr.kind)}
                  className="text-left p-2.5 rounded border border-hairline bg-void hover:border-red-brand hover:bg-elevated transition-colors space-y-1"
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
                    filterCat === cat ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-void text-muted"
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
                      active ? "border-red-brand bg-elevated text-ink" : "border-hairline bg-void text-ink hover:border-muted/60"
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
    </aside>
  );
}
