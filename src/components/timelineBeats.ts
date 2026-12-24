import type { BeatMap, DraftDocument } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { ensureMusic } from "./musicActions";

/** One correction by hand. The drums come first, because an older song gets new beats with them and could not go back to the ones it had */
export async function correctSong(audioId: string, change: (map: BeatMap) => BeatMap, notice: string): Promise<void> {
  await ensureMusic(audioId).catch(() => {});
  useEditorStore.getState().correctBeats(audioId, change, notice);
}

/** Beat (or downbeat) times of the active song mapped onto the timeline, sorted. */
export function timelineBeatsUs(draft: DraftDocument, which: "beats" | "downbeats" = "beats"): number[] {
  const audio = draft.materials.audios.find((a) => a.id === draft.activeAudioId);
  if (!audio) return [];
  const beats = which === "beats" ? audio.beatMap.beatsUs : audio.beatMap.downbeatsUs;
  const clips = draft.audioSegments.filter((s) => s.materialId === audio.id);
  if (clips.length === 0) return beats.filter((b) => b <= draft.durationUs);
  const out: number[] = [];
  for (const clip of clips) {
    const speed = clip.speed || 1;
    for (const b of beats) {
      const offset = b - clip.sourceRange.startUs;
      if (offset < 0 || offset > clip.sourceRange.durationUs) continue;
      const t = clip.targetRange.startUs + offset / speed;
      if (t <= draft.durationUs) out.push(Math.round(t));
    }
  }
  return out.sort((a, b) => a - b);
}

export function nearestUs(times: number[], us: number): number | null {
  let best: number | null = null;
  for (const t of times) if (best === null || Math.abs(t - us) < Math.abs(best - us)) best = t;
  return best;
}
