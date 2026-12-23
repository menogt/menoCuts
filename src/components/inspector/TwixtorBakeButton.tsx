"use client";

import { useSyncExternalStore } from "react";
import { bakeSegmentTwixtor, isTwixtorBakeAvailable } from "@/engine/twixtorBake";
import { buttonClass } from "./controls";

interface BakeState {
  busy: boolean;
  label?: string;
  error?: string;
}

// Module level, so progress survives switching tabs or selection during a long bake
const bakes = new Map<string, BakeState>();
const listeners = new Set<() => void>();
const publish = (id: string, state: BakeState) => {
  bakes.set(id, state);
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

async function bake(id: string) {
  publish(id, { busy: true, label: "Starting..." });
  try {
    const res = await bakeSegmentTwixtor(id, (label) => publish(id, { busy: true, label }));
    publish(id, res.ok ? { busy: false, label: "Baked to 120 fps." } : { busy: false, error: res.error ?? "Bake failed." });
  } catch (err) {
    publish(id, { busy: false, error: err instanceof Error ? err.message : "Bake failed." });
  }
}

export function TwixtorBakeButton({ segmentId }: { segmentId: string }) {
  const state = useSyncExternalStore(subscribe, () => bakes.get(segmentId), () => undefined);
  if (!isTwixtorBakeAvailable()) return null;
  return (
    <div className="pt-3 border-t border-hairline space-y-1.5">
      <p className="font-mono text-[10px] uppercase text-muted">Twixtor Frames</p>
      <button type="button" className={`${buttonClass} w-full`} disabled={state?.busy} onClick={() => void bake(segmentId)}>
        {state?.busy ? "Baking..." : "Bake 120 fps slow motion"}
      </button>
      <p aria-live="polite" className={`text-[10px] leading-snug ${state?.error ? "text-red-text" : "text-muted"}`}>
        {state?.error ?? state?.label ?? "Interpolates real in-between frames with local FFmpeg."}
      </p>
    </div>
  );
}
