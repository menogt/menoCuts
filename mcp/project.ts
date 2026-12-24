/** Finds the media of a project file on this computer */
import { existsSync, openAsBlob, readdirSync, statSync, type Dirent } from "node:fs";
import path from "node:path";
import { matchMedia, mediaKindOf, mediaPrint, type ProjectFile, type ProjectMedia } from "../src/engine/projectFile";

const MAX_FILES = 5000;

/** Relative when the file lies beside or below the project file, so the whole folder can move */
export function placeFor(file: string, projectFile: string): string {
  const relative = path.relative(path.dirname(projectFile), file);
  return relative.startsWith("..") || path.isAbsolute(relative) ? file : relative.split(path.sep).join("/");
}

/** Project files get passed around: only local files are opened, never one on another computer */
export function placeOf(place: string | undefined, projectFile: string): string | null {
  if (!place || /^[\\/]{2}/.test(place)) return null;
  const file = path.resolve(path.dirname(projectFile), place);
  return existsSync(file) ? file : null;
}

function mediaIn(folder: string, depth: number, found: string[] = []): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    // A folder that may not be read
    return found;
  }
  for (const entry of entries) {
    if (found.length >= MAX_FILES) break;
    const file = path.join(folder, entry.name);
    if (entry.isFile() && mediaKindOf({ name: entry.name, type: "" })) found.push(file);
    else if (entry.isDirectory() && depth > 0 && !/^(\.|node_modules$)/.test(entry.name)) mediaIn(file, depth - 1, found);
  }
  return found;
}

export interface FoundMedia {
  /** Media id -> file on this computer */
  places: Map<string, string>;
  missing: ProjectMedia[];
  /** Files with the right name whose content differs from the one in the project */
  changed: string[];
}

export async function findMedia(project: ProjectFile, projectFile: string, folder?: string): Promise<FoundMedia> {
  const places = new Map<string, string>();
  const changed: string[] = [];
  const open = project.media.filter((m) => {
    // Made in the editor and stored in the project file itself
    if (m.data) return false;
    const file = placeOf(m.path, projectFile);
    if (!file || !mediaKindOf({ name: file, type: "" })) return true;
    places.set(m.id, file);
    if (m.size && statSync(file).size !== m.size) changed.push(file);
    return false;
  });
  if (open.length) {
    const near = [...(folder ? mediaIn(folder, 3) : []), ...mediaIn(path.dirname(projectFile), 2)];
    const names = new Set(open.map((m) => m.file.toLowerCase()));
    const sizes = new Set(open.map((m) => m.size).filter(Boolean));
    const files = [...new Set(near)].map((file) => ({ file, size: statSync(file).size })).filter((f) => names.has(path.basename(f.file).toLowerCase()) || sizes.has(f.size));
    const offered = [];
    for (const { file, size } of files) offered.push({ file: path.basename(file), size, print: await mediaPrint(await openAsBlob(file)) });
    for (const { id, index, same } of matchMedia(project.media, offered)) {
      if (!open.some((m) => m.id === id)) continue;
      places.set(id, files[index].file);
      if (!same) changed.push(files[index].file);
    }
  }
  return { places, missing: open.filter((m) => !places.has(m.id)), changed };
}
