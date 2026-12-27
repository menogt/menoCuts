"use client";

import { MIN_SONG_SEC } from "@/engine/audioEngine";
import { planSync, type SyncOptions, type SyncPlan } from "@/engine/musicSync";
import type { DraftDocument } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { scanFootage, type FootageParts } from "./footageScan";
import { mediaRuntime } from "./mediaRuntime";
import { analyzeSong } from "./songAnalysis";

type Materials = DraftDocument["materials"];

/** Facts about the media are no edit: no undo step and no new revision. What undo brings back knows them too */
export function learn(change: (materials: Materials) => Materials): void {
  const taught = (draft: DraftDocument) => ({ ...draft, materials: change(draft.materials) });
  useEditorStore.setState(({ draft, past, future }) => ({ draft: taught(draft), past: past.map(taught), future: future.map(taught) }));
}

/** Finds the drums and sections of a song that was analysed by an older version. Does nothing when its sound is not loaded */
export async function ensureMusic(audioId?: string): Promise<void> {
  const { draft } = useEditorStore.getState();
  const id = audioId ?? draft.activeAudioId;
  const song = draft.materials.audios.find((a) => a.id === id);
  if (!song || song.beatMap.music) return;
  mediaRuntime.ensureBuffersForDraft(draft);
  const buffer = mediaRuntime.audioGraph.getBuffer(song.id);
  if (!buffer || buffer.duration < MIN_SONG_SEC) return;
  const map = await analyzeSong(buffer, song.beatMap.gear);
  // Another project may be open by now
  if (mediaRuntime.audioGraph.getBuffer(song.id) !== buffer) return;
  learn((m) => ({
    ...m,
    audios: m.audios.map((a) => (a.id === song.id && !a.beatMap.music ? { ...a, beatMap: { ...map, gear: a.beatMap.gear } } : a)),
  }));
}

let scanning: Promise<unknown> = Promise.resolve();

/**
 * Finds the cuts and the movement in the footage of V1, or in the footage of the media bin while V1 is empty.
 * What is known already is not read again. `onProgress` gets 0..1
 */
export function ensureFootage(onProgress?: (share: number) => void, signal = new AbortController().signal, parts?: FootageParts): Promise<void> {
  // One after the other, so that two callers never read the same file twice
  const work = scanning.then(async () => {
    const { draft } = useEditorStore.getState();
    const urls = new Map(draft.materials.videos.map((v) => [v.id, mediaRuntime.mediaUrl(v.id)]));
    const found = await scanFootage(draft, signal, onProgress, parts);
    const isSame = (id: string) => mediaRuntime.mediaUrl(id) === urls.get(id);
    if (found.size) learn((m) => ({ ...m, videos: m.videos.map((v) => (found.has(v.id) && isSame(v.id) ? { ...v, ...found.get(v.id) } : v)) }));
  });
  scanning = work.catch(() => {});
  return work;
}

/** Everything the plan needs to know, then the plan */
export async function prepareSync(options: SyncOptions, signal?: AbortSignal, onProgress?: (share: number) => void): Promise<SyncPlan> {
  await Promise.all([ensureMusic(), ensureFootage(onProgress, signal)]);
  signal?.throwIfAborted();
  return planSync(useEditorStore.getState().draft, options);
}
