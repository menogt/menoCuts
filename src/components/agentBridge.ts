"use client";

import { addBeat, barStartsAt, doubleBeats, foundBeats, halveBeats, moveBeat, nearestBeat, removeBeat, shiftBeats } from "@/engine/beatEdit";
import { runClientImageMatte, runClientVideoMatte } from "@/engine/clientMatting";
import { parseCubeLut } from "@/engine/colorMath";
import { addedFonts, addFont } from "@/engine/fonts";
import { readProjectFile, toBase64, type ProjectFile } from "@/engine/projectFile";
import { US_PER_SEC, type BeatMap, type DraftDocument, type SfxKind } from "@/engine/types";
import type { SoundReading } from "@/engine/soundCheck";
import { useEditorStore } from "@/store/useEditorStore";
import { importMediaFiles } from "./fileImporter";
import type { FootageParts } from "./footageScan";
import { mediaRuntime } from "./mediaRuntime";
import { ensureFootage, ensureMusic } from "./musicActions";
import { ensureFaces, ensureSpeech, fixWords, type HearOptions } from "./talkScan";
import { currentProjectFile, presentProjectFile, useProjects } from "./projectStore";

/** What each correction does, with times of the song in microseconds. "at" stands for the beat nearest to it */
const BEAT_ACTIONS = {
  shift: (map: BeatMap, at: number) => shiftBeats(map, at),
  double: (map: BeatMap) => doubleBeats(map),
  halve: (map: BeatMap) => halveBeats(map),
  move: (map: BeatMap, at: number, to: number) => moveBeat(map, nearestBeat(map, at), to),
  add: (map: BeatMap, at: number) => addBeat(map, at),
  remove: (map: BeatMap, at: number) => removeBeat(map, nearestBeat(map, at)),
  bar: (map: BeatMap, at: number) => barStartsAt(map, nearestBeat(map, at)),
  reset: (map: BeatMap) => foundBeats(map),
};
export type BeatAction = keyof typeof BEAT_ACTIONS;

/**
 * What the menoCuts MCP server (see mcp/) needs from the page. It works on the open project,
 * so every agent edit shows up in the editor and in its undo history.
 */
export interface AgentBridge {
  version: 6;
  /** Text shown while a cutout is being made */
  progress: string;
  getDraft: () => DraftDocument;
  /** Fails when the project changed since `baseRevision`, so an agent cannot overwrite a person's edit */
  commit: (draft: DraftDocument, baseRevision: number, notice: string) => { ok: boolean; revision: number };
  undo: () => boolean;
  importFiles: (files: FileList) => Promise<{ videoIds: string[]; audioIds: string[]; errors: string[] }>;
  /** Adds a font file to this browser and returns the name to use for it */
  addFont: (file: File) => Promise<string>;
  fonts: () => string[];
  /** Adds a .cube colour table for this session and returns the id to use for it */
  addLut: (file: File) => Promise<string>;
  luts: () => string[];
  /** Puts built-in sound effects into the media list */
  addSfx: (kinds: SfxKind[]) => void;
  makeCutout: (segmentId: string) => Promise<string>;
  hasGeneratedMatte: (id: string) => boolean;
  /** Finds the drums and sections of a song from an older project, the song of the edit without an id */
  ensureMusic: (audioId?: string) => Promise<void>;
  /** Finds the cuts and the movement in the footage of the main track, or in the files named */
  ensureFootage: (parts?: FootageParts) => Promise<void>;
  /** `at` picks the nearest beat, for shift it is the amount. `to` is for move. Fails when nothing changes */
  correctBeats: (audioId: string, action: BeatAction, at?: number, to?: number) => Promise<void>;
  /** Writes down what is said in a video. Nothing leaves this computer */
  hearSpeech: (mediaId: string, options: HearOptions) => Promise<void>;
  findFaces: (mediaId: string) => Promise<void>;
  fixWords: (mediaId: string, fixes: Array<{ heard: string; right: string }>) => number;
  /** Small pictures of footage, null where there is none. They are only measured and never shown */
  footagePixels: (mediaId: string, times: number[]) => Promise<Array<{ width: number; height: number; data: string } | null>>;
  /** The finished sound of a project with the media that is open here */
  measureSound: (draft: DraftDocument, target?: number) => Promise<SoundReading>;
  loudestMoment: (mediaId: string, from: number, to: number) => number | null;
  /** The whole edit; the MCP server adds where the files are */
  saveProject: () => Promise<ProjectFile>;
  /** Replaces the open project. `order` says which of the files belongs to which media item */
  openProject: (project: ProjectFile, files: FileList, order: Record<string, number>) => Promise<string[]>;
}

/** For the agent and for the person who watches */
const tell = (text: string) => {
  bridge.progress = text;
  useEditorStore.getState().setStatusNotice(text);
};

export const bridge: AgentBridge = {
  version: 6,
  progress: "",
  getDraft: () => useEditorStore.getState().draft,

  commit: (draft, baseRevision, notice) => {
    const store = useEditorStore.getState();
    if (store.draft.revision !== baseRevision) return { ok: false, revision: store.draft.revision };
    if (store.shadowProposal) store.discardShadowProposal();
    // Media entries hold URLs that only this page can use, so they are never taken from the server
    store.commitDraftMutation((d) => ({ ...draft, materials: d.materials }));
    store.setStatusNotice(notice);
    return { ok: true, revision: useEditorStore.getState().draft.revision };
  },

  undo: () => {
    const { past, undo } = useEditorStore.getState();
    if (past.length) undo();
    return past.length > 0;
  },

  importFiles: async (files) => {
    const before = useEditorStore.getState().draft;
    const known = new Set([...before.materials.videos, ...before.materials.audios].map((m) => m.id));
    const { errors } = await importMediaFiles(files, { autoAddToTimeline: false, autoFormat: false });
    // The importer drops every song at the playhead; an agent places sound itself
    useEditorStore.getState().commitDraftMutation((d) => {
      d.audioSegments = d.audioSegments.filter((s) => known.has(s.materialId));
      const ends = [...d.videoSegments, ...d.audioSegments].map((s) => s.targetRange.startUs + s.targetRange.durationUs);
      const others = [...d.captions, ...d.effects, ...d.stickers].map((s) => s.startUs + s.durationUs);
      d.durationUs = Math.max(0, ...ends, ...others);
      return d;
    }, false);
    const { materials } = useEditorStore.getState().draft;
    const fresh = (list: Array<{ id: string }>) => list.map((m) => m.id).filter((id) => !known.has(id));
    return { videoIds: fresh(materials.videos), audioIds: fresh(materials.audios), errors };
  },

  addFont,
  fonts: addedFonts,

  addLut: async (file) => {
    const lut = parseCubeLut(file.name, await file.text());
    useEditorStore.getState().registerLut(lut);
    return lut.id;
  },
  luts: () => useEditorStore.getState().luts.map((l) => l.id),

  addSfx: (kinds) => {
    const known = new Set(useEditorStore.getState().draft.materials.audios.map((a) => a.id));
    const fresh = [...new Set(kinds)].map((kind) => mediaRuntime.ensureSfxBuffer(kind)).filter((s) => !known.has(s.id));
    if (!fresh.length) return;
    useEditorStore.getState().commitDraftMutation((d) => {
      d.materials.audios.push(...fresh.map((s) => ({ ...s, kind: "sfx" as const })));
      return d;
    }, false);
  },

  makeCutout: async (segmentId) => {
    const { draft } = useEditorStore.getState();
    const seg = draft.videoSegments.find((s) => s.id === segmentId);
    const material = draft.materials.videos.find((m) => m.id === seg?.materialId);
    if (!seg || !material) throw new Error(`No video clip has the id ${segmentId}.`);
    const report = (text: string) => {
      bridge.progress = text;
      useEditorStore.getState().setStatusNotice(text);
    };
    const matteId = `ai-matte-${seg.id}-${Date.now()}`;
    const { startUs, durationUs } = seg.sourceRange;
    const model = material.faces?.some((f) => f.atUs > startUs - US_PER_SEC && f.atUs < startUs + durationUs + US_PER_SEC) ? "person" : "any";
    if (material.kind === "image") {
      const img = mediaRuntime.getImageElement(material.id);
      if (!img) throw new Error("The image is not loaded.");
      const canvas = await runClientImageMatte(img, img.naturalWidth || 1280, img.naturalHeight || 720, report);
      mediaRuntime.registerGeneratedMatte(matteId, { startSec: 0, fps: 1, frames: [canvas] });
    } else {
      const matte = await runClientVideoMatte(
        material.id,
        seg.sourceRange.startUs / US_PER_SEC,
        seg.sourceRange.durationUs / US_PER_SEC,
        10,
        (id, sec) => mediaRuntime.seekVideoExact(id, sec),
        report,
        { model }
      );
      mediaRuntime.registerGeneratedMatte(matteId, matte);
    }
    return matteId;
  },

  hasGeneratedMatte: (id) => mediaRuntime.isGeneratedMatte(id),

  ensureMusic,

  ensureFootage: (parts) => {
    const report = (share: number) => (bridge.progress = `Looking through the footage: ${Math.round(share * 100)} %`);
    return ensureFootage(report, undefined, parts).finally(() => (bridge.progress = ""));
  },

  correctBeats: async (audioId, action, at = NaN, to = NaN) => {
    // The drums first, because the beats are found anew with them
    await ensureMusic(audioId);
    const songOf = () => useEditorStore.getState().draft.materials.audios.find((a) => a.id === audioId);
    const before = songOf();
    if (!before) throw new Error(`No song has the id ${audioId}.`);
    useEditorStore.getState().correctBeats(audioId, (map) => BEAT_ACTIONS[action](map, at, to), "Agent corrected the beats");
    if (songOf()?.beatMap === before.beatMap) throw new Error("The beats stay as they are: that change is not possible or changes nothing.");
  },

  hearSpeech: (mediaId, options) => ensureSpeech(mediaId, tell, options).finally(() => (bridge.progress = "")),
  findFaces: (mediaId) => ensureFaces(mediaId, tell).finally(() => (bridge.progress = "")),
  fixWords,

  footagePixels: async (mediaId, times) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const out: Array<{ width: number; height: number; data: string } | null> = [];
    for (const t of times) {
      const image = mediaRuntime.getImageElement(mediaId);
      const frame = image ? { source: image, width: image.naturalWidth, height: image.naturalHeight } : await mediaRuntime.seekVideoExact(mediaId, t);
      if (!frame) {
        out.push(null);
        continue;
      }
      const [width, height] = frame.width >= frame.height ? [96, Math.max(1, Math.round((96 * frame.height) / frame.width))] : [Math.max(1, Math.round((96 * frame.width) / frame.height)), 96];
      Object.assign(canvas, { width, height });
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(frame.source, 0, 0, width, height);
      const { data } = ctx.getImageData(0, 0, width, height);
      const rgb = new Uint8Array(width * height * 3);
      for (let i = 0, k = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) rgb[k++] = data[i + c];
      out.push({ width, height, data: toBase64(rgb) });
    }
    return out;
  },
  measureSound: (draft, target) => mediaRuntime.measureSound(draft, target),
  loudestMoment: (mediaId, from, to) => mediaRuntime.loudestMoment(mediaId, from, to),

  saveProject: currentProjectFile,

  openProject: async (content, files, order) => {
    const { project, notes } = readProjectFile(content);
    const { cutouts, fonts, tables } = await presentProjectFile(project, async (m) => (m.id in order ? files[order[m.id]] : undefined));
    const { missing } = useProjects.getState();
    useEditorStore.getState().setStatusNotice(`Agent opened "${project.draft.name}"`);
    return [
      ...notes,
      ...(missing.length ? [`Not found or not readable, their clips stay empty: ${missing.map((m) => m.file).join(", ")}`] : []),
      ...(project.draft.captionsEnabled === false ? ["All texts are switched off in this project (the CC button in the editor), so none of them shows"] : []),
      ...(cutouts.length ? [`These clips need make_cutouts again: ${cutouts.join(", ")}`] : []),
      ...(fonts.length ? [`Import these fonts, until then their titles use the standard one: ${fonts.join(", ")}`] : []),
      ...(tables.length ? [`Import the .cube files of these colour tables, until then the colours are not right: ${tables.join(", ")}`] : []),
    ];
  },
};

/** Only on this computer, or in a browser the MCP server opened */
export function installAgentBridge(): () => void {
  const w = window as unknown as Record<string, unknown>;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  if (!local && w.__MENOCUTS_AGENT__ !== true) return () => {};
  w.menoCutsAgent = bridge;
  return () => delete w.menoCutsAgent;
}
