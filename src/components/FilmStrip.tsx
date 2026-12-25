"use client";

import { memo, useEffect, useMemo, useSyncExternalStore } from "react";
import { evaluateSpeedCurve } from "@/engine/speedCurves";
import { US_PER_SEC, type VideoMaterial, type VideoSegment } from "@/engine/types";
import { askForShots, shotAt, stripOf, watchStrips } from "./clipShots";

const MOST_CELLS = 40;

interface FilmStripProps {
  seg: VideoSegment;
  material: VideoMaterial;
  widthPx: number;
  heightPx: number;
}

/** What of a clip decides its pictures. Every edit copies the whole project, so this is compared by value */
const sameStrip = (a: FilmStripProps, b: FilmStripProps) =>
  a.material.id === b.material.id && a.material.thumbnailUrl === b.material.thumbnailUrl && a.heightPx === b.heightPx && Math.abs(a.widthPx - b.widthPx) < 1 &&
  a.seg.speed === b.seg.speed && a.seg.speedCurve === b.seg.speedCurve && a.seg.targetRange.durationUs === b.seg.targetRange.durationUs &&
  a.seg.sourceRange.startUs === b.seg.sourceRange.startUs && a.seg.sourceRange.durationUs === b.seg.sourceRange.durationUs &&
  JSON.stringify(a.seg.speedGraph) === JSON.stringify(b.seg.speedGraph);

/** The footage of a clip as it goes by, so a moment can be found on the timeline by looking */
export const FilmStrip = memo(function FilmStrip({ seg, material, widthPx, heightPx }: FilmStripProps) {
  const strip = stripOf(material);
  useSyncExternalStore(watchStrips, () => strip.version, () => 0);
  const natural = Math.max(24, (heightPx * (material.width || 16)) / (material.height || 9));
  const count = Math.max(1, Math.min(MOST_CELLS, Math.ceil(widthPx / natural)));
  // Cells keep the shape of the picture and the last one is cut off, until there are too many of them
  const cell = Math.max(natural, widthPx / count);

  const slots = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const share = Math.min(0.999, ((i + 0.5) * cell) / Math.max(1, widthPx));
        const { sourceSec } = evaluateSpeedCurve(seg, seg.targetRange.startUs + share * seg.targetRange.durationUs);
        return Math.round(Math.max(0, Math.min(material.durationUs / US_PER_SEC, sourceSec)) / strip.step);
      }),
    [seg, material.durationUs, strip, count, cell, widthPx]
  );
  useEffect(() => askForShots(material, slots), [material, slots]);

  return (
    <div aria-hidden="true" data-film-strip className="pointer-events-none absolute inset-0 flex overflow-hidden">
      {slots.map((slot, i) => {
        const shot = shotAt(strip, slot) ?? material.thumbnailUrl;
        return <span key={i} className="shrink-0 h-full bg-repeat-x bg-left" style={{ width: cell, backgroundImage: shot && `url(${shot})`, backgroundSize: "auto 100%" }} />;
      })}
    </div>
  );
}, sameStrip);
