"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useEditorStore } from "@/store/useEditorStore";
import { playSample, SAMPLE_HEIGHT, SAMPLE_WIDTH, samplePictures, showPoster, type Sample } from "./cardPreviews";
import { Icon } from "./icons";

interface SampleCardProps {
  sample: Sample;
  name: string;
  /** Shown as a tooltip */
  about: string;
  tag?: string;
  /** For choices that stay on, such as a look */
  pressed?: boolean;
  /** Marks a card that is in use without being a switch */
  used?: boolean;
  onClick: () => void;
}

/** A card in the library that shows what it does, and moves when you point at it */
export function SampleCard({ sample, name, about, tag, pressed, used, onClick }: SampleCardProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [moving, setMoving] = useState(false);
  const pictures = useEditorStore((s) => samplePictures(s.draft.materials.videos));
  const id = JSON.stringify(sample);
  const what = useMemo(() => JSON.parse(id) as Sample, [id]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let cancel = () => {};
    const seen = new IntersectionObserver(([entry]) => {
      cancel();
      if (entry.isIntersecting) cancel = showPoster(el, what, pictures);
    }, { rootMargin: "120px" });
    seen.observe(el);
    return () => {
      seen.disconnect();
      cancel();
    };
  }, [what, pictures]);

  useEffect(() => {
    if (!moving || !canvas.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    return playSample(canvas.current, what, pictures);
  }, [moving, what, pictures]);

  const on = pressed || used;
  return (
    <button
      type="button"
      title={about}
      aria-pressed={pressed}
      onClick={onClick}
      onPointerEnter={(e) => e.pointerType === "mouse" && setMoving(true)}
      onPointerLeave={() => setMoving(false)}
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && setMoving(true)}
      onBlur={() => setMoving(false)}
      className="group min-w-0 text-left"
    >
      <span className={`relative block aspect-video overflow-hidden rounded-lg bg-field ring-1 transition-shadow duration-150 ${on ? "ring-2 ring-red-brand" : "ring-hairline group-hover:ring-muted/60"}`}>
        <canvas ref={canvas} width={SAMPLE_WIDTH} height={SAMPLE_HEIGHT} aria-hidden="true" className="sample block w-full h-full" />
        {on && (
          <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-red-brand text-white inline-flex items-center justify-center">
            <Icon name="check" className="w-3 h-3" />
          </span>
        )}
      </span>
      <span className="mt-1.5 flex items-baseline justify-between gap-1.5">
        <span className={`truncate text-[11px] font-medium ${on ? "text-ink" : "text-ink/85 group-hover:text-ink"}`}>{name}</span>
        {tag && <span className="shrink-0 text-[10px] text-muted">{tag}</span>}
      </span>
    </button>
  );
}
