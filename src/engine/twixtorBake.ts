import { mediaRuntime } from "@/components/mediaRuntime";
import { useEditorStore } from "@/store/useEditorStore";
import { US_PER_SEC } from "./types";

/** Extra source kept on both sides so transitions still have live handles after a bake */
const HANDLE_SEC = 0.5;
const MAX_RANGE_SEC = 12;

export function isTwixtorBakeAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)
  );
}

/** Replace a clip's source range with a motion-interpolated 120 fps version, as one undo step. */
export async function bakeSegmentTwixtor(
  segmentId: string,
  onProgress?: (label: string) => void
): Promise<{ ok: boolean; error?: string }> {
  if (!isTwixtorBakeAvailable()) return { ok: false, error: "Twixtor bake only runs on localhost." };
  const { draft } = useEditorStore.getState();
  const seg = draft.videoSegments.find((s) => s.id === segmentId);
  const mat = draft.materials.videos.find((m) => m.id === seg?.materialId);
  if (!seg || mat?.kind !== "video" || !mat.objectUrl) {
    return { ok: false, error: "Select an imported video clip to bake." };
  }

  const srcStartSec = seg.sourceRange.startUs / US_PER_SEC;
  const srcEndSec = srcStartSec + seg.sourceRange.durationUs / US_PER_SEC;
  const startSec = Math.max(0, srcStartSec - HANDLE_SEC);
  const durSec = Math.min(mat.durationUs / US_PER_SEC, srcEndSec + HANDLE_SEC) - startSec;
  if (durSec > MAX_RANGE_SEC) {
    return { ok: false, error: "Clip uses more than 11 seconds of source. Split it, then bake each part." };
  }

  const bakedId = `twixtor-${segmentId}-${Date.now()}`;
  let registered = false;
  const drop = (error: string) => {
    if (registered) mediaRuntime.disposeMedia(bakedId);
    return { ok: false, error };
  };
  try {
    onProgress?.("Reading clip...");
    const source = await fetch(mat.objectUrl);
    if (!source.ok) return drop("Could not read the clip's video file.");
    const body = await source.blob();

    onProgress?.(`Interpolating ${durSec.toFixed(1)}s to 120 fps. This can take a few minutes...`);
    const res = await fetch(`/api/twixtor-bake?start=${startSec}&dur=${durSec}`, { method: "POST", body });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      return drop(json?.error ?? "Twixtor bake failed.");
    }

    onProgress?.("Loading baked clip...");
    const objectUrl = URL.createObjectURL(await res.blob());
    const info = await mediaRuntime.registerVideoElement(bakedId, objectUrl);
    registered = true;

    // The bake can take minutes, so make sure the clip is still what we sent
    const cur = useEditorStore.getState().draft.videoSegments.find((s) => s.id === segmentId);
    if (
      !cur ||
      cur.materialId !== seg.materialId ||
      cur.sourceRange.startUs !== seg.sourceRange.startUs ||
      cur.sourceRange.durationUs !== seg.sourceRange.durationUs
    ) {
      return drop("The clip changed during the bake. Bake it again.");
    }

    useEditorStore.getState().commitDraftMutation((d) => {
      d.materials.videos.push({ ...mat, ...info, id: bakedId, name: `${mat.name} (120 fps)`, objectUrl });
      d.videoSegments = d.videoSegments.map((s) =>
        s.id !== segmentId
          ? s
          : {
              ...s,
              materialId: bakedId,
              sourceRange: { ...s.sourceRange, startUs: Math.round((srcStartSec - startSec) * US_PER_SEC) },
              // Clip time is re-based, so shift the matte lookup by the same amount
              mask: s.mask?.matteMaterialId
                ? { ...s.mask, matteOffsetSec: (s.mask.matteOffsetSec ?? 0) + startSec }
                : s.mask,
            }
      );
      return d;
    });
    return { ok: true };
  } catch {
    return drop("Twixtor bake failed. Check that the dev server is running.");
  }
}
