/**
 * menoCuts MCP server: lets Claude Code, Codex, Antigravity or any other MCP client edit video
 * in a real menoCuts window. See mcp/README.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readProjectFile } from "../src/engine/projectFile";
import { Editor } from "./editor";
import { findCuts, frames, localFile, videoLength } from "./footage";
import { GUIDE } from "./guide";
import { findMedia, placeFor, placeOf } from "./project";
import { describeMedia, EditError } from "./timeline";
import { createToolbox, pickTimes, text, timesShape } from "./tools";

const isFontFile = (file: string) => /\.(otf|ttf|woff2?)$/i.test(file);
const editor = new Editor();
const { tools, tool, startJob } = createToolbox(editor, (file, times) => frames(localFile(file), times));

/** An imported file's path, or a path given directly */
async function footagePath(source: string): Promise<string> {
  if (path.isAbsolute(source)) return localFile(source);
  const media = describeMedia(await editor.draft()).filter((m) => m.id === source || [source, source.replace(/\.[a-z0-9]{2,4}$/i, "")].some((n) => m.name.toLowerCase() === n.toLowerCase()));
  const file = media.length === 1 ? editor.fileOf(media[0].id) : undefined;
  if (!file) throw new EditError(`"${source}" is neither an imported file nor a full path`);
  return file;
}

tool("import_media", "Import video, image, audio, font (.otf, .ttf, .woff2) and colour table (.cube) files from this computer. Nothing is placed on the timeline.",
  { paths: z.array(z.string()).min(1).max(20).describe("Full paths") },
  async ({ paths }) => {
    const files = paths.map(localFile);
    const fonts: string[] = [];
    const luts: string[] = [];
    const failed: string[] = [];
    for (const file of files) {
      try {
        if (isFontFile(file)) fonts.push(await editor.importFont(file));
        else if (/\.cube$/i.test(file)) luts.push(await editor.importLut(file));
        else await editor.importFile(file);
      } catch (err) {
        if (!(err instanceof EditError)) throw err;
        failed.push(`${path.basename(file)}: ${err.message}`);
      }
    }
    if (failed.length === files.length) throw new EditError(failed.join(" | "));
    return [text({ media: describeMedia(await editor.draft()), ...(fonts.length ? { fonts_added: fonts } : {}), ...(luts.length ? { luts_added: luts } : {}), ...(failed.length ? { not_imported: failed } : {}) })];
  });

/** The hosted server says `media`, this one said `source` first. Both work */
const footageShape = {
  media: z.string().optional().describe("Media name, media id or full path"),
  source: z.string().optional().describe("Older name of `media`"),
};
function named(media?: string, source?: string): string {
  const name = media ?? source;
  if (!name) throw new EditError("Give `media`: a media name, media id or full path");
  return name;
}

/** Longer stretches run into the time limit of ffmpeg on big files */
const MOST_SEC = 240;

tool("find_cuts", "Find the hard cuts inside a video file, such as raw footage or a reference edit, up to 240 s a call. Whip pans and flashes can show up as cuts.",
  {
    ...footageShape,
    from: z.number().min(0).optional(), to: z.number().min(0).optional(),
    sensitivity: z.number().min(0.05).max(0.9).optional().describe("Lower finds more. Default 0.25"),
  },
  async ({ media, source, from = 0, to, sensitivity = 0.25 }) => {
    const file = await footagePath(named(media, source));
    const length = await videoLength(file);
    const end = Math.min(to ?? length, length, from + MOST_SEC);
    if (end <= from) throw new EditError(`The video is only ${length} s long`);
    return [text({ length, searched: [from, end], cuts: await findCuts(file, from, end, sensitivity) })];
  }, { readOnly: true });

tool("view_footage", "Look at frames of a video file as a labelled contact sheet.",
  { ...footageShape, ...timesShape },
  async ({ media, source, ...pick }) => {
    const file = await footagePath(named(media, source));
    const times = pickTimes(pick, await videoLength(file));
    const images = await frames(file, times);
    const { image } = await editor.sheet(times.map((t, i) => ({ label: `${t.toFixed(2)}s`, image: images[i] })), Math.min(4, times.length));
    return [{ type: "image", data: image, mimeType: "image/jpeg" }];
  }, { readOnly: true });

function outputFile(file: string, ext: string, overwrite: boolean): string {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== ext) throw new EditError(`Give a full path ending in ${ext}`);
  if (existsSync(file) && !overwrite) throw new EditError(`${file} already exists. Choose another name, or pass overwrite: true if it may be replaced`);
  mkdirSync(path.dirname(file), { recursive: true });
  return path.normalize(file);
}

tool("export_video", "Export the finished MP4, then use wait_for_job. Takes from about the length of the video to several times that.",
  {
    path: z.string().describe("Full path ending in .mp4"),
    resolution: z.enum(["720p", "1080p"]).optional().describe("Default 1080p"),
    fps: z.enum(["30", "60"]).optional().describe("Default 30"),
    overwrite: z.boolean().optional(),
  },
  async ({ path: target, resolution = "1080p", fps = "30", overwrite = false }) => {
    const file = outputFile(target, ".mp4", overwrite);
    if (!(await editor.draft()).durationUs) throw new EditError("The timeline is empty");
    startJob("Export", async (state) => {
      const missing = await editor.export(file, resolution, fps, state);
      return `Saved ${file} (${(await videoLength(file)).toFixed(2)} s)${missing ? `. ${missing}` : ""}`;
    });
    return [text("Started. Call wait_for_job")];
  });

tool("save_project", "Save the whole edit to a project file. A person can open the same file in the editor (project name > Open file). Media stays outside: keep the files, or put them beside the project file and move the folder as one.",
  {
    path: z.string().describe("Full path ending in .json"),
    overwrite: z.boolean().optional(),
    share: z.boolean().optional().describe("Leave out where files are on this computer. For passing the project on; media is then found by name and content"),
  },
  async ({ path: target, overwrite = false, share = false }) => {
    const file = outputFile(target, ".json", overwrite);
    const project = await editor.save();
    const place = (m: { path?: string }) => ({ ...m, path: m.path && !share ? placeFor(m.path, file) : undefined });
    writeFileSync(file, JSON.stringify({ ...project, media: project.media.map(place), fonts: project.fonts.map(place) } as typeof project, null, 1));
    const unknown = project.media.filter((m) => !m.path && !m.data);
    return [text({ saved: file, ...(unknown.length && !share ? { check: [`Not imported by an agent, so put these beside the project file: ${unknown.map((m) => m.file).join(", ")}`] } : {}) })];
  });

tool("open_project", "Open a project file made by save_project or saved by a person in the editor. It replaces the open project and cannot be undone, so save_project first if that one matters.",
  {
    path: z.string(),
    media_folder: z.string().optional().describe("Also look here for media that is not where it was. The project file's own folder is always searched"),
  },
  async ({ path: target, media_folder }) => {
    const file = localFile(target);
    let read: ReturnType<typeof readProjectFile>;
    try {
      read = readProjectFile(readFileSync(file, "utf8"));
    } catch (err) {
      throw new EditError(err instanceof Error ? err.message : "That file is not a menoCuts project");
    }
    const { project, notes } = read;
    const found = await findMedia(project, file, media_folder && localFile(media_folder));
    const local = <T extends { path?: string }>(list: T[], fits: (file: string) => boolean) =>
      list.map((item) => ({ ...item, path: [placeOf(item.path, file)].find((p) => p && fits(p)) ?? undefined }));
    const more = await editor.show(
      { ...project, fonts: local(project.fonts, isFontFile), luts: local(project.luts, (f) => /\.cube$/i.test(f)) },
      found.places
    );
    const check = [...notes, ...more, ...(found.changed.length ? [`Not the same file as when the project was saved, so look at its clips: ${found.changed.join(", ")}`] : [])];
    return [text({ opened: project.draft.name, ...(check.length ? { check } : {}) })];
  });

const stop = () => void editor.close().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.stdin.on("close", stop);

const server = new McpServer({ name: "menocuts", version: "0.1.0" }, { instructions: GUIDE });
for (const { name, description, shape, readOnly, run } of tools) {
  server.registerTool(name, { description, inputSchema: z.object(shape).strict(), annotations: { readOnlyHint: readOnly, openWorldHint: false } }, run as never);
}
void server.connect(new StdioServerTransport());
