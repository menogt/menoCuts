"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { playbackClock } from "@/components/playbackClock";
import {
  MAX_GRAPH_RATE,
  MIN_GRAPH_RATE,
  resolveSpeedGraph,
  sampleSpeedGraph,
  SPEED_GRAPH_PRESETS,
} from "@/engine/speedCurves";
import type { SpeedGraphKey, VideoSegment } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass, fieldClass, useUndoStep } from "./controls";

const W = 280;
const H = 160;
const PAD = { l: 30, r: 10, t: 10, b: 18 };
const Y_MIN = 0.02;
const MAX_KEYS = 16;
const SMOOTH: [number, number, number, number] = [0.4, 0, 0.6, 1];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round = (v: number) => Math.round(v * 1000) / 1000;
const fmt = (x: number) => `${x >= 10 ? x.toFixed(1) : x.toFixed(2)}x`;

/** Actual playback multiplier of key `i`, given the clip's source-per-target ratio */
function actualAt(keys: SpeedGraphKey[], i: number, srcPerTarget: number): number {
  return sampleSpeedGraph(keys, keys[i].u).rate * srcPerTarget;
}

/**
 * Relative rate that makes key `i` play at `target`x. The integral is normalised, so changing one
 * key moves the mean; bisect instead of scaling.
 */
function solveRate(keys: SpeedGraphKey[], i: number, target: number, srcPerTarget: number): number {
  let lo = Math.log(MIN_GRAPH_RATE);
  let hi = Math.log(MAX_GRAPH_RATE);
  const trial = keys.map((k) => ({ ...k }));
  for (let n = 0; n < 16; n++) {
    const mid = (lo + hi) / 2;
    trial[i].rate = Math.exp(mid);
    if (actualAt(trial, i, srcPerTarget) < target) lo = mid;
    else hi = mid;
  }
  return round(Math.exp((lo + hi) / 2));
}

type Grab = { kind: "key" | "out" | "in"; index: number };

export function SpeedGraphEditor({ seg }: { seg: VideoSegment }) {
  const updateSegment = useEditorStore((s) => s.updateSegment);
  const [selected, setSelected] = useState(0);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const headRef = useRef<SVGLineElement | null>(null);
  const grab = useRef<Grab | null>(null);
  const downAt = useRef<[number, number]>([0, 0]);
  const undo = useUndoStep();

  const durUs = Math.max(1, seg.targetRange.durationUs);
  const graph = resolveSpeedGraph(seg);
  const flat = !graph;
  const srcPerTarget = flat ? Math.max(0.05, seg.speed || 1) : seg.sourceRange.durationUs / durUs;
  const keys: SpeedGraphKey[] = graph ?? SPEED_GRAPH_PRESETS.none;
  const sel = Math.min(selected, keys.length - 1);

  const samples = Array.from({ length: 141 }, (_, i) => sampleSpeedGraph(keys, i / 140).rate * srcPerTarget);
  const yMax = Math.max(8, ...samples) * 1.15;
  const logMin = Math.log(Y_MIN);
  const logSpan = Math.log(yMax) - logMin;
  const px = (u: number) => PAD.l + u * (W - PAD.l - PAD.r);
  const py = (v: number) => H - PAD.b - ((Math.log(clamp(v, Y_MIN, yMax)) - logMin) / logSpan) * (H - PAD.t - PAD.b);
  // Relative key units -> actual multiplier
  const factor = actualAt(keys, 0, srcPerTarget) / keys[0].rate;

  useEffect(() => {
    const sync = (us: number) => {
      const u = (us - seg.targetRange.startUs) / durUs;
      const line = headRef.current;
      if (!line) return;
      line.style.display = u < 0 || u > 1 ? "none" : "";
      line.setAttribute("transform", `translate(${PAD.l + clamp(u, 0, 1) * (W - PAD.l - PAD.r)} 0)`);
    };
    sync(playbackClock.getTimeUs());
    return playbackClock.subscribe(sync);
  }, [seg.targetRange.startUs, durUs]);

  const commit = (next: SpeedGraphKey[]) => {
    undo.record();
    updateSegment(seg.id, { speedCurve: "custom", speedGraph: next });
  };

  const setKey = (i: number, u: number, speed: number | null) => {
    const next = keys.map((k) => ({ ...k }));
    if (i > 0 && i < keys.length - 1) next[i].u = round(clamp(u, keys[i - 1].u + 0.02, keys[i + 1].u - 0.02));
    if (speed !== null) next[i].rate = solveRate(next, i, speed, srcPerTarget);
    commit(next);
  };

  /** `seg i` runs from key i to i+1; point 0 is its outgoing handle, point 1 its incoming one */
  const setHandle = (i: number, point: 0 | 1, x: number, y: number | null) => {
    const next = keys.map((k) => ({ ...k }));
    const ease = [...(next[i].ease ?? SMOOTH)] as [number, number, number, number];
    ease[point * 2] = round(clamp(x, 0, 1));
    if (y !== null) ease[point * 2 + 1] = round(clamp(y, 0, 1));
    next[i].ease = ease;
    commit(next);
  };

  const addKey = (u: number) => {
    if (keys.length >= MAX_KEYS) return;
    const i = keys.findIndex((k, n) => n < keys.length - 1 && u > k.u + 0.02 && u < keys[n + 1].u - 0.02);
    if (i < 0) return;
    const next = keys.map((k) => ({ ...k }));
    next.splice(i + 1, 0, {
      u: round(u),
      rate: round(clamp(sampleSpeedGraph(keys, u).rate * srcPerTarget / factor, MIN_GRAPH_RATE, MAX_GRAPH_RATE)),
      ease: next[i].ease ?? SMOOTH,
    });
    undo.arm();
    commit(next);
    setSelected(i + 1);
  };

  const removeKey = (i: number) => {
    if (i <= 0 || i >= keys.length - 1) return;
    undo.arm();
    commit(keys.filter((_, n) => n !== i));
    setSelected(i - 1);
  };

  const addAfter = (i: number) => {
    const a = Math.min(i, keys.length - 2);
    addKey((keys[a].u + keys[a + 1].u) / 2);
  };

  const toGraph = (e: PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const y = ((e.clientY - r.top) / r.height) * H;
    return {
      u: (x - PAD.l) / (W - PAD.l - PAD.r),
      speed: Math.exp(logMin + ((H - PAD.b - y) / (H - PAD.t - PAD.b)) * logSpan),
    };
  };

  const start = (e: PointerEvent<SVGElement>, g: Grab) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.focus();
    if (g.kind === "key") setSelected(g.index);
    grab.current = g;
    downAt.current = [e.clientX, e.clientY];
    undo.arm();
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const move = (e: PointerEvent) => {
    const g = grab.current;
    if (!g) return;
    // A click that only selects must not turn a preset into a custom graph
    if (Math.hypot(e.clientX - downAt.current[0], e.clientY - downAt.current[1]) < 3) return;
    downAt.current = [-999, -999];
    const { u, speed } = toGraph(e);
    if (g.kind === "key") return setKey(g.index, u, speed);
    const i = g.kind === "out" ? g.index : g.index - 1;
    const a = keys[i];
    const b = keys[i + 1];
    const delta = b.rate - a.rate;
    // Ease y is undefined on a flat span
    const y = Math.abs(delta) < 1e-3 ? null : (speed / factor - a.rate) / delta;
    setHandle(i, g.kind === "out" ? 0 : 1, (u - a.u) / (b.u - a.u), y);
  };

  const onKey = (e: KeyboardEvent, g: Grab) => {
    const big = e.shiftKey;
    const du = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    const dv = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
    if (du || dv) {
      // Keep arrows off the window shortcuts and the panel scroll
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) undo.arm();
      if (g.kind === "key") {
        const speed = dv ? actualAt(keys, g.index, srcPerTarget) * (big ? 1.5 : 1.1) ** dv : null;
        setKey(g.index, keys[g.index].u + du * (big ? 0.05 : 0.01), speed);
      } else {
        const i = g.kind === "out" ? g.index : g.index - 1;
        const p = g.kind === "out" ? 0 : 1;
        const ease = keys[i].ease ?? SMOOTH;
        const step = big ? 0.2 : 0.05;
        const rising = keys[i + 1].rate >= keys[i].rate ? 1 : -1;
        setHandle(i, p, ease[p * 2] + du * step, ease[p * 2 + 1] + dv * step * rising);
      }
    } else if (g.kind === "key" && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      e.stopPropagation();
      removeKey(g.index);
    } else if (g.kind === "key" && e.key === "Enter") {
      e.preventDefault();
      addAfter(g.index);
    }
  };

  const handles = ([["out", sel], ["in", sel]] as const)
    .filter(([kind, i]) => (kind === "out" ? i < keys.length - 1 : i > 0))
    .map(([kind, i]) => {
      const s = kind === "out" ? i : i - 1;
      const a = keys[s];
      const b = keys[s + 1];
      const ease = a.ease ?? SMOOTH;
      const p = kind === "out" ? 0 : 1;
      return {
        kind,
        x: px(a.u + ease[p * 2] * (b.u - a.u)),
        y: py((a.rate + (b.rate - a.rate) * ease[p * 2 + 1]) * factor),
      };
    });

  const grid = [0.1, 0.25, 1, 4, 16, 64].filter((v) => v < yMax);
  const speedNow = actualAt(keys, sel, srcPerTarget);
  const line = samples.map((v, i) => `${i ? "L" : "M"} ${px(i / 140).toFixed(1)} ${py(v).toFixed(1)}`).join(" ");

  return (
    <div className="space-y-2">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label="Speed graph. Arrows move the focused key, Shift for bigger steps, Enter adds, Delete removes."
        onPointerMove={move}
        onPointerUp={() => (grab.current = null)}
        onPointerCancel={() => (grab.current = null)}
        onDoubleClick={(e) => addKey(toGraph(e as unknown as PointerEvent).u)}
        className="block w-full max-w-md mx-auto rounded border border-hairline bg-field touch-none select-none"
      >
        {grid.map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={py(v)} y2={py(v)} stroke={v === 1 ? "#666" : "#2a2a2e"} strokeDasharray={v === 1 ? "3 3" : undefined} />
            <text x={PAD.l - 3} y={py(v) + 3} textAnchor="end" fontSize={8} fill="#8a8a93">
              {v}x
            </text>
          </g>
        ))}
        {[0, 0.5, 1].map((u) => (
          <text key={u} x={px(u)} y={H - 6} textAnchor={u === 0 ? "start" : u === 1 ? "end" : "middle"} fontSize={8} fill="#8a8a93">
            {((u * durUs) / 1e6).toFixed(2)}s
          </text>
        ))}
        <line ref={headRef} x1={0} x2={0} y1={PAD.t} y2={H - PAD.b} stroke="#fcd34d" strokeWidth={1} />
        <path d={`${line} L ${px(1)} ${H - PAD.b} L ${px(0)} ${H - PAD.b} Z`} fill="rgba(229,57,53,0.14)" />
        <path data-testid="speed-curve" d={line} fill="none" stroke="#ff5a52" strokeWidth={1.8} />
        {handles.map((h) => (
          <g key={h.kind}>
            <line x1={px(keys[sel].u)} y1={py(keys[sel].rate * factor)} x2={h.x} y2={h.y} stroke="#54fce2" strokeWidth={1} />
            <circle
              cx={h.x}
              cy={h.y}
              r={4}
              fill="#54fce2"
              tabIndex={0}
              role="button"
              aria-label={`${h.kind === "out" ? "Outgoing" : "Incoming"} bezier handle of key ${sel + 1}`}
              data-handle={h.kind}
              className="cursor-move"
              onPointerDown={(e) => start(e, { kind: h.kind, index: sel })}
              onKeyDown={(e) => onKey(e, { kind: h.kind, index: sel })}
            />
          </g>
        ))}
        {keys.map((k, i) => (
          <rect
            key={i}
            x={px(k.u) - 4.5}
            y={py(k.rate * factor) - 4.5}
            width={9}
            height={9}
            transform={`rotate(45 ${px(k.u)} ${py(k.rate * factor)})`}
            fill={i === sel ? "#e53935" : "#fff"}
            stroke={i === sel ? "#fff" : "#000"}
            tabIndex={0}
            role="button"
            aria-label={`Speed key ${i + 1} of ${keys.length}: ${fmt(actualAt(keys, i, srcPerTarget))} at ${((k.u * durUs) / 1e6).toFixed(2)} seconds`}
            data-key={i}
            className="cursor-move"
            onFocus={() => setSelected(i)}
            onPointerDown={(e) => start(e, { kind: "key", index: i })}
            onKeyDown={(e) => onKey(e, { kind: "key", index: i })}
          />
        ))}
      </svg>

      <div className="flex items-center justify-between font-mono text-[10px] text-muted">
        <span>
          Key {sel + 1}/{keys.length}
        </span>
        <span data-testid="speed-readout" className="text-ink">
          {fmt(speedNow)} at {((keys[sel].u * durUs) / 1e6).toFixed(2)}s
        </span>
        <span>
          {fmt(Math.min(...samples))} - {fmt(Math.max(...samples))}
        </span>
      </div>

      <div className="grid grid-cols-[1fr_auto_auto] gap-1">
        <input
          key={`${sel}-${speedNow.toFixed(2)}`}
          type="number"
          step={0.05}
          min={0.02}
          aria-label="Speed of selected key"
          defaultValue={speedNow.toFixed(2)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const v = parseFloat(e.target.value);
            if (!Number.isFinite(v) || v <= 0 || v.toFixed(2) === speedNow.toFixed(2)) return;
            undo.arm();
            setKey(sel, keys[sel].u, v);
          }}
          className={fieldClass}
        />
        <button type="button" className={buttonClass} disabled={keys.length >= MAX_KEYS} onClick={() => addAfter(sel)}>
          Add key
        </button>
        <button type="button" className={buttonClass} disabled={sel <= 0 || sel >= keys.length - 1} onClick={() => removeKey(sel)}>
          Remove
        </button>
      </div>
    </div>
  );
}
