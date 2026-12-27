"use client";

import { useState } from "react";
import { ensureFootage } from "@/components/musicActions";
import { playbackClock } from "@/components/playbackClock";
import { nearestUs, timelineBeatsUs } from "@/components/timelineBeats";
import { hasCutMoves } from "@/engine/cutMoves";
import { hasHitMoves, HIT_ID, removeHits } from "@/engine/hitMoves";
import { landOn, momentsOf, shotAround } from "@/engine/landing";
import { evaluateSpeedCurve } from "@/engine/speedCurves";
import { US_PER_SEC, type DraftDocument, type VideoMaterial, type VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass } from "./controls";

/** Where in the clip the moment should land: late enough for a run-up, early enough to enjoy the slow part */
const LAND_AT = 0.45;
/** Footage around the clip that is looked at for a ramp */
const AROUND_US = 3 * US_PER_SEC;

const endOf = (seg: VideoSegment) => seg.targetRange.startUs + seg.targetRange.durationUs;

/** Hit effects have a track of their own, so they belong to the V1 clip they play over */
const hitEffectsOver = (draft: DraftDocument, seg: VideoSegment) =>
  seg.trackIndex === 0
    ? draft.effects.filter((fx) => fx.id.startsWith(HIT_ID) && fx.startUs >= seg.targetRange.startUs && fx.startUs < endOf(seg))
    : [];

/** Only this clip goes in, because its keys can reach past its end and the next clip begins at the same time */
function withoutHits(draft: DraftDocument, segId: string): DraftDocument {
  const seg = draft.videoSegments.find((s) => s.id === segId);
  if (!seg) return draft;
  const over = hitEffectsOver(draft, seg);
  const [plain] = removeHits({ ...draft, videoSegments: [seg] }).videoSegments;
  return {
    ...draft,
    videoSegments: draft.videoSegments.map((s) => (s.id === segId ? plain : s)),
    effects: draft.effects.filter((fx) => !over.includes(fx)),
  };
}

export function HitMovesNote({ seg, draft }: { seg: VideoSegment; draft: DraftDocument }) {
  if (!hasHitMoves(seg) && !hitEffectsOver(draft, seg).length) return null;
  return (
    <div className="flex items-center justify-between gap-2 p-2.5 rounded bg-field border border-hairline text-xs">
      <span className="text-muted">This clip has hit moves</span>
      <button
        type="button"
        onClick={() => {
          const store = useEditorStore.getState();
          store.commitDraftMutation((d) => withoutHits(d, seg.id));
          store.setStatusNotice("Removed the hit moves.");
        }}
        className="px-2 py-1 rounded border border-hairline text-[11px] text-ink hover:border-red-brand"
      >
        Remove hit moves
      </button>
    </div>
  );
}

export function CutMovesNote({ seg }: { seg: VideoSegment }) {
  if (seg.trackIndex !== 0 || !hasCutMoves(seg)) return null;
  return (
    <div className="flex items-center justify-between gap-2 p-2.5 rounded bg-field border border-hairline text-xs">
      <span className="text-muted">This clip has cut moves</span>
      <button
        type="button"
        onClick={() => {
          const store = useEditorStore.getState();
          store.commitDraftMutation((d) => ({
            ...d,
            videoSegments: d.videoSegments.map((s) => {
              if (s.id !== seg.id) return s;
              const next = { ...s };
              delete next.cutIn;
              delete next.cutOut;
              return next;
            }),
          }));
          store.setStatusNotice("Removed the cut moves.");
        }}
        className="px-2 py-1 rounded border border-hairline text-[11px] text-ink hover:border-red-brand"
      >
        Remove cut moves
      </button>
    </div>
  );
}

/** Lands the first of the moments that fits on the beat nearest to the middle of the clip */
function landFirst(segId: string, momentsFor: (seg: VideoSegment, material: VideoMaterial) => number[]) {
  const store = useEditorStore.getState();
  const { draft } = store;
  const seg = draft.videoSegments.find((s) => s.id === segId);
  const material = draft.materials.videos.find((m) => m.id === seg?.materialId);
  if (!seg || !material) return;
  const inside = timelineBeatsUs(draft).filter((t) => t >= seg.targetRange.startUs && t < endOf(seg));
  const atUs = nearestUs(inside, seg.targetRange.startUs + seg.targetRange.durationUs * LAND_AT);
  if (atUs === null) throw new Error("No beat of the song falls into this clip.");
  let reason: unknown = new Error("No clear moment was found in this shot. Put the playhead on one and use that picture.");
  for (const [i, sourceUs] of momentsFor(seg, material).entries()) {
    try {
      const landed = landOn(seg, material, { sourceUs, atUs });
      store.commitDraftMutation((d) => ({ ...d, videoSegments: d.videoSegments.map((s) => (s.id === segId ? landed : s)) }));
      return store.setStatusNotice(`The moment lands on the beat at ${(atUs / US_PER_SEC).toFixed(2)}s.`);
    } catch (err) {
      // The strongest moment says best why it does not work
      if (i === 0) reason = err;
    }
  }
  throw reason;
}

function bestMoments(seg: VideoSegment, material: VideoMaterial): number[] {
  const { startUs, durationUs } = seg.sourceRange;
  const shot = shotAround(material, startUs + durationUs / 2) ?? { startUs, endUs: startUs + durationUs };
  return momentsOf(material, shot.startUs, shot.endUs).map((m) => m.sourceUs);
}

function pictureAtPlayhead(seg: VideoSegment): number[] {
  const t = playbackClock.getTimeUs();
  if (t < seg.targetRange.startUs || t >= endOf(seg)) throw new Error("Put the playhead on this clip first.");
  return [Math.round(evaluateSpeedCurve(seg, t).sourceSec * US_PER_SEC)];
}

/** False once the clip was moved or its speed changed */
const stillLands = ({ land, ...seg }: VideoSegment) =>
  land && Math.abs(evaluateSpeedCurve(seg, land.atUs).sourceSec * US_PER_SEC - land.sourceUs) < 50_000;

export function LandOnBeat({ seg, draft }: { seg: VideoSegment; draft: DraftDocument }) {
  const [busy, setBusy] = useState(false);
  const hasSong = draft.materials.audios.some((a) => a.id === draft.activeAudioId);
  const say = (err: unknown) => useEditorStore.getState().setStatusNotice(err instanceof Error ? err.message : "The moment could not be put on the beat.");

  const landBest = async () => {
    setBusy(true);
    try {
      const { startUs, durationUs } = seg.sourceRange;
      await ensureFootage(undefined, undefined, { [seg.materialId]: { startUs: startUs - AROUND_US, endUs: startUs + durationUs + AROUND_US } });
      landFirst(seg.id, bestMoments);
    } catch (err) {
      say(err);
    } finally {
      setBusy(false);
    }
  };
  const landPicture = () => {
    try {
      landFirst(seg.id, pictureAtPlayhead);
    } catch (err) {
      say(err);
    }
  };

  return (
    <div className="pt-3 border-t border-hairline space-y-1.5">
      <p className="font-mono text-[10px] uppercase text-muted">Land on the beat</p>
      <button type="button" className={`${buttonClass} w-full`} disabled={busy || !hasSong} onClick={() => void landBest()}>
        {busy ? "Looking at the footage..." : "Land on the beat"}
      </button>
      <button type="button" className={`${buttonClass} w-full`} disabled={busy || !hasSong} onClick={landPicture}>
        Use the picture at the playhead as the moment
      </button>
      <p className="text-[10px] text-muted leading-snug">
        {!hasSong
          ? "Add a song first."
          : seg.land && stillLands(seg)
            ? `A moment lands on ${(seg.land.atUs / US_PER_SEC).toFixed(2)}s.`
            : "Fast before the moment, slow from the beat on. The clip keeps its place and length."}
      </p>
    </div>
  );
}
