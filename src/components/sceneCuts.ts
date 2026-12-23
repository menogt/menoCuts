import { lumaSignature, meanDiff } from "@/engine/clientMatting";
import { US_PER_SEC, type DraftDocument, type SceneCuts } from "@/engine/types";
import { mediaRuntime } from "./mediaRuntime";

const SCAN_FPS = 10;
const CUT_CHANGE = 0.12;
/** Scanning is one seek per sample, so very long selections are left alone */
const MAX_SCAN_SEC = 40;

/** Find the hard cuts hidden inside the footage V1 uses, for clips that have not been scanned yet. */
export async function scanSceneCuts(draft: DraftDocument, signal: AbortSignal): Promise<Map<string, SceneCuts>> {
  const found = new Map<string, SceneCuts>();
  const canvas = document.createElement("canvas");
  let budgetSec = MAX_SCAN_SEC;

  for (const material of draft.materials.videos) {
    if (material.kind !== "video") continue;
    const used = draft.videoSegments.filter((s) => s.trackIndex === 0 && s.materialId === material.id);
    if (!used.length) continue;
    const startUs = Math.min(...used.map((s) => s.sourceRange.startUs));
    const endUs = Math.min(material.durationUs, Math.max(...used.map((s) => s.sourceRange.startUs + s.sourceRange.durationUs)));
    const known = material.sceneCuts;
    if (known && known.startUs <= startUs && known.endUs >= endUs) continue;
    const lengthSec = (endUs - startUs) / US_PER_SEC;
    if (lengthSec > budgetSec) continue;
    budgetSec -= lengthSec;

    const at = async (us: number) => {
      if (signal.aborted) throw new DOMException("Scan canceled.", "AbortError");
      const frame = await mediaRuntime.seekVideoExact(material.id, us / US_PER_SEC).catch(() => null);
      return frame && lumaSignature(frame.source, canvas);
    };
    const step = US_PER_SEC / SCAN_FPS;
    const cutsUs: number[] = [];
    let lastUs = startUs;
    let last = await at(startUs);
    for (let us = startUs + step; us < endUs; us += step) {
      const sig = await at(us);
      if (!sig) continue;
      if (last && meanDiff(last, sig) > CUT_CHANGE) {
        // Narrow the cut down to about one frame
        let [lo, hi, loSig, hiSig] = [lastUs, us, last, sig];
        for (let i = 0; i < 2; i++) {
          const mid = (lo + hi) / 2;
          const midSig = await at(mid);
          if (!midSig) break;
          if (meanDiff(loSig, midSig) > meanDiff(midSig, hiSig)) [hi, hiSig] = [mid, midSig];
          else [lo, loSig] = [mid, midSig];
        }
        cutsUs.push(Math.round((lo + hi) / 2));
      }
      last = sig;
      lastUs = us;
    }
    found.set(material.id, { startUs, endUs, cutsUs });
  }
  return found;
}
