"use client";

import { z } from "zod";
import { exportSize } from "@/engine/aspect";
import { exportBrowserMp4 } from "@/engine/browserMp4Export";
import { US_PER_SEC, type DraftDocument } from "@/engine/types";
import { contactSheet } from "../../mcp/contactSheet";
import { EditError, footageNamed, footagePart } from "../../mcp/timeline";
import { createToolbox, pickTimes, text, timesShape, type EditorPort, type ToolSpec } from "../../mcp/tools";
import { bridge } from "./agentBridge";
import { exportEnded, exportMoved, exportStarted } from "./exportSignal";
import { mediaRuntime } from "./mediaRuntime";
import { playbackClock } from "./playbackClock";
import { exportProblem, useProjects } from "./projectStore";
import { useEditorStore } from "@/store/useEditorStore";

/**
 * The tools of the MCP server, run by this tab for an agent that reaches it over the internet.
 * Files never leave the computer: the agent only gets text and small pictures of frames.
 */

/** Runs work that reports through `bridge.progress` */
async function watched<T>(onProgress: (text: string) => void, work: Promise<T>): Promise<T> {
  const timer = setInterval(() => bridge.progress && onProgress(bridge.progress), 1000);
  return work.finally(() => clearInterval(timer));
}

const port: EditorPort = {
  draft: async () => {
    const d = bridge.getDraft();
    return { ...d, materials: { ...d.materials, videos: d.materials.videos.map((m) => ({ ...m, thumbnailUrl: undefined })) } };
  },
  change: async (edit, notice) => {
    const before = bridge.getDraft();
    if (!bridge.commit(edit(before), before.revision, notice).ok) throw new EditError("The project changed while this edit was applied. Try again");
    return bridge.getDraft();
  },
  undo: async () => bridge.undo(),
  luts: async () => bridge.luts(),
  fonts: async () => bridge.fonts(),
  addSfx: async (kinds) => bridge.addSfx(kinds),
  mattes: async (draft: DraftDocument) => {
    const ids = draft.videoSegments.flatMap((s) => s.mask?.matteMaterialId ?? []);
    return new Set([...ids.filter((id) => bridge.hasGeneratedMatte(id)), ...draft.materials.videos.map((m) => m.id)]);
  },
  sheet: async (cells, columns) => {
    // The person's playhead stays where it was
    const at = playbackClock.getTimeUs();
    useEditorStore.getState().setIsPlaying(false);
    try {
      return await contactSheet({ cells, columns });
    } finally {
      playbackClock.setTimeUs(at);
    }
  },
  footageFrames: async (id, times) => {
    const images: Array<string | null> = [];
    for (const t of times) images.push(await frameOf(id, t));
    return images;
  },
  makeCutout: (id, onProgress) => watched(onProgress, bridge.makeCutout(id)),
  ensureMusic: (id) => bridge.ensureMusic(id),
  ensureFootage: (onProgress, parts) => watched(onProgress, bridge.ensureFootage(parts)),
  correctBeats: (id, action, at, to) => bridge.correctBeats(id, action, at, to),
  hearSpeech: (id, options, onProgress) => watched(onProgress, bridge.hearSpeech(id, options)),
  findFaces: (id, onProgress) => watched(onProgress, bridge.findFaces(id)),
  fixWords: async (id, fixes) => bridge.fixWords(id, fixes),
  footagePixels: (id, times) => bridge.footagePixels(id, times),
  measureSound: (draft, target) => bridge.measureSound(draft, target),
  loudestMoment: async (id, from, to) => bridge.loudestMoment(id, from, to),
};

async function frameOf(id: string, sec: number): Promise<string | null> {
  const frame = await mediaRuntime.seekVideoExact(id, sec);
  if (!frame) return null;
  const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: Math.round((640 * frame.height) / frame.width) });
  canvas.getContext("2d")!.drawImage(frame.source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
}

export function remoteTools(): ToolSpec[] {
  const { tools, tool, startJob } = createToolbox(port);

  tool("find_cuts", "Find the hard cuts inside imported footage, in seconds of the footage. The first call for a video scans it, which can take a minute.",
    { media: z.string().describe("Media name or id"), from: z.number().min(0).optional(), to: z.number().min(0).optional() },
    async ({ media, from = 0, to }) => {
      const { id, name, durationUs } = footageNamed(await port.draft(), media);
      await port.ensureFootage(() => {}, { [id]: footagePart({ from, to }) });
      const cuts = footageNamed(await port.draft(), id).sceneCuts?.cutsUs;
      if (!cuts) throw new EditError(`"${name}" could not be scanned. Look at it with view_footage instead`);
      const end = Math.min(to ?? Infinity, durationUs / US_PER_SEC);
      return [text({ media: name, length: durationUs / US_PER_SEC, cuts: cuts.map((us) => Math.round(us / 1000) / 1000).filter((t) => t >= from && t <= end) })];
    }, { readOnly: true });

  tool("view_footage", "Look at frames of imported footage as a labelled contact sheet.",
    { media: z.string().describe("Media name or id"), ...timesShape },
    async ({ media, ...pick }) => {
      const { id, durationUs } = footageNamed(await port.draft(), media);
      const times = pickTimes(pick, durationUs / US_PER_SEC);
      const cells = [];
      for (const t of times) cells.push({ label: `${t.toFixed(2)}s`, image: await frameOf(id, t) });
      const { image } = await port.sheet(cells, Math.min(4, times.length));
      return [{ type: "image", data: image, mimeType: "image/jpeg" }];
    }, { readOnly: true });

  tool("export_video", "Export the finished MP4 into the person's Downloads folder, then use wait_for_job. Takes from about the length of the video to several times that, and the editor window has to stay open.",
    {
      resolution: z.enum(["720p", "1080p"]).optional().describe("Default 1080p"),
      fps: z.enum(["30", "60"]).optional().describe("Default 30"),
    },
    async ({ resolution = "1080p", fps = "30" }) => {
      const draft = useEditorStore.getState().draft;
      const problem = draft.durationUs ? exportProblem() : "The timeline is empty";
      if (problem) throw new EditError(problem);
      if (mediaRuntime.isOfflineExportActive()) throw new EditError("The person is exporting a video right now. Try again when it is done");
      startJob("Export", async (state) => {
        const { width, height } = exportSize(draft.aspectRatio, resolution);
        const at = playbackClock.getTimeUs();
        useEditorStore.getState().setIsPlaying(false);
        mediaRuntime.pauseAllVideos();
        mediaRuntime.audioGraph.stop();
        mediaRuntime.setOfflineExportActive(true);
        useProjects.setState({ exporting: true });
        exportStarted();
        let ready = false;
        let why = "";
        try {
          mediaRuntime.ensureBuffersForDraft(draft);
          const signal = new AbortController().signal;
          const { blob, warning } = await exportBrowserMp4({
            draft, width, height, fps: Number(fps) as 30 | 60, signal,
            renderFrame: (us, w, h) => mediaRuntime.renderExactOfflineFrame(us, w, h),
            renderAudioBuffer: (onProgress) => mediaRuntime.renderSound(draft, signal, onProgress),
            onProgress: (percent, label) => {
              state.progress = label;
              exportMoved(percent);
            },
          });
          const name = `${draft.name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "menoCuts"}.mp4`;
          const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
          ready = true;
          return `Exported "${name}" (${width} x ${height}, ${(blob.size / 1024 / 1024).toFixed(1)} MB) to the person's Downloads folder${warning ? `. ${warning}` : ""}`;
        } catch (err) {
          why = err instanceof Error ? err.message : "";
          throw err;
        } finally {
          mediaRuntime.setOfflineExportActive(false);
          useProjects.setState({ exporting: false });
          exportEnded(ready ? "ready" : "failed", why);
          playbackClock.setTimeUs(at);
        }
      });
      return [text("Started. Call wait_for_job")];
    });

  return tools;
}

/** Checks the arguments like the MCP server on a computer does, then runs the tool */
export function remoteRunner() {
  const tools = new Map(remoteTools().map((t) => [t.name, t]));
  return async (name: string, args: unknown): ReturnType<ToolSpec["run"]> => {
    const tool = tools.get(name);
    if (!tool) return { content: [text(`This editor has no tool called ${name}. Ask the person to reload the editor`)], isError: true };
    const checked = z.object(tool.shape).strict().safeParse(args ?? {});
    if (!checked.success) return { content: [text(`Wrong arguments: ${z.prettifyError(checked.error).slice(0, 4000)}`)], isError: true };
    return tool.run(checked.data as Record<string, unknown>);
  };
}
