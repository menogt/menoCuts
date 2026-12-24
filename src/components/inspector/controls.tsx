"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useEditorStore } from "@/store/useEditorStore";

/**
 * One undo step per gesture, for store setters that do not record history themselves.
 * `arm` when a gesture starts, `record` before each change.
 */
export function useUndoStep() {
  const armed = useRef(true);
  return {
    arm: () => {
      armed.current = true;
    },
    record: () => {
      if (!armed.current) return;
      armed.current = false;
      useEditorStore.getState().snapshotHistory();
    },
  };
}

/** A single click-sized edit as its own undo step */
export function undoable(edit: () => void): void {
  useEditorStore.getState().snapshotHistory();
  edit();
}

export const chipClass = (active: boolean) =>
  `py-1.5 px-2 rounded border text-xs ${
    active ? "border-red-brand bg-elevated text-ink font-medium" : "border-hairline bg-field text-muted hover:text-ink"
  }`;

export const buttonClass =
  "py-1.5 px-2 rounded border border-hairline bg-field text-[11px] text-ink hover:border-red-brand disabled:opacity-40 disabled:hover:border-hairline";

export const fieldClass = "w-full px-2.5 py-1.5 rounded bg-field border border-hairline text-xs text-ink";

export function SliderRow({
  id,
  label,
  value,
  min,
  max,
  step = 0.01,
  display,
  onChange,
  recordUndo = false,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  display?: string;
  onChange: (v: number) => void;
  /** Set when onChange does not record history itself */
  recordUndo?: boolean;
}) {
  const undo = useUndoStep();
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <label htmlFor={id} className="text-muted">
          {label}
        </label>
        <span className="font-mono text-[11px] text-ink tabular-nums">{display ?? value.toFixed(2)}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={undo.arm}
        onKeyDown={(e) => {
          if (!e.repeat) undo.arm();
        }}
        onChange={(e) => {
          if (recordUndo) undo.record();
          onChange(parseFloat(e.target.value));
        }}
        className="w-full studio-range"
      />
    </div>
  );
}

const unit = (v: number) => Math.max(0, Math.min(1, v));

/** Click or drag to place a point over a frame; arrows nudge (Shift = 10%). x/y are 0..1, y down. */
export function XYPicker({
  label,
  x,
  y,
  aspect,
  imageUrl,
  onChange,
}: {
  label: string;
  x: number;
  y: number;
  aspect: string;
  imageUrl?: string;
  onChange: (x: number, y: number) => void;
}) {
  const undo = useUndoStep();
  const [aw, ah] = aspect.split(":").map(Number);

  const place = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const nx = Math.round(unit((e.clientX - r.left) / r.width) * 100) / 100;
    const ny = Math.round(unit((e.clientY - r.top) / r.height) * 100) / 100;
    if (nx === x && ny === y) return;
    undo.record();
    onChange(nx, ny);
  };

  const nudge = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = d[e.key];
    if (!move) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) undo.arm();
    undo.record();
    onChange(Math.round(unit(x + move[0]) * 100) / 100, Math.round(unit(y + move[1]) * 100) / 100);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted">{label}</span>
        <span className="font-mono text-[11px] text-ink tabular-nums">
          {Math.round(x * 100)}%, {Math.round(y * 100)}%
        </span>
      </div>
      <div
        role="application"
        aria-label={`${label}: ${Math.round(x * 100)}% across, ${Math.round(y * 100)}% down. Arrow keys move it.`}
        tabIndex={0}
        onKeyDown={nudge}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          undo.arm();
          place(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) place(e);
        }}
        className="relative mx-auto rounded border border-hairline bg-field bg-cover bg-center overflow-hidden cursor-crosshair touch-none select-none"
        style={{
          aspectRatio: `${aw} / ${ah}`,
          width: `min(100%, ${(180 * aw) / ah}px)`,
          backgroundImage: imageUrl ? `url(${imageUrl})` : undefined,
        }}
      >
        <span className="pointer-events-none absolute inset-y-0 w-px bg-white/40" style={{ left: `${x * 100}%` }} />
        <span className="pointer-events-none absolute inset-x-0 h-px bg-white/40" style={{ top: `${y * 100}%` }} />
        <span
          className="pointer-events-none absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-red-brand border-2 border-white"
          style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
        />
      </div>
    </div>
  );
}
