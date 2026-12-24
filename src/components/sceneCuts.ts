import type { DraftDocument, SceneCuts } from "@/engine/types";
import { scanFootage, usedRange } from "./footageScan";

/** The assistant waits for this, so it does not look through a whole film */
const MAX_SCAN_US = 120_000_000;

/** Find the hard cuts hidden inside the footage V1 uses, for clips that have not been scanned yet. */
export async function scanSceneCuts(draft: DraftDocument, signal: AbortSignal): Promise<Map<string, SceneCuts>> {
  let budgetUs = MAX_SCAN_US;
  const open = draft.materials.videos.filter((material) => {
    const [range, known] = [usedRange(draft, material), material.sceneCuts];
    if (!range || (known && known.startUs <= range.startUs && known.endUs >= range.endUs)) return false;
    budgetUs -= range.endUs - range.startUs;
    return budgetUs >= 0;
  });
  if (!open.length) return new Map();
  const found = await scanFootage(draft, signal, undefined, Object.fromEntries(open.map((m) => [m.id, usedRange(draft, m)!])));
  return new Map([...found].map(([id, { sceneCuts }]) => [id, sceneCuts]));
}
