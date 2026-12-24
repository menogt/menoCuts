"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { MaskPathPoint } from "@/engine/types";
import { buttonClass, useUndoStep } from "./controls";

const K = 0.2761; // circle handle length for a radius-0.5 four-point bezier

export const PATH_SHAPES: Record<"Box" | "Oval" | "Diamond", MaskPathPoint[]> = {
  Box: [
    { x: 0.2, y: 0.15 },
    { x: 0.8, y: 0.15 },
    { x: 0.8, y: 0.85 },
    { x: 0.2, y: 0.85 },
  ],
  Oval: [
    { x: 0.5, y: 0.1, inX: -K * 0.6, inY: 0, outX: K * 0.6, outY: 0 },
    { x: 0.8, y: 0.5, inX: 0, inY: -K * 0.8, outX: 0, outY: K * 0.8 },
    { x: 0.5, y: 0.9, inX: K * 0.6, inY: 0, outX: -K * 0.6, outY: 0 },
    { x: 0.2, y: 0.5, inX: 0, inY: K * 0.8, outX: 0, outY: -K * 0.8 },
  ],
  Diamond: [
    { x: 0.5, y: 0.08 },
    { x: 0.86, y: 0.5 },
    { x: 0.5, y: 0.92 },
    { x: 0.14, y: 0.5 },
  ],
};

const round = (v: number) => Math.round(v * 1000) / 1000;
const unit = (v: number) => Math.max(0, Math.min(1, v));

export function pathD(points: MaskPathPoint[], w: number, h: number): string {
  const p = (x: number, y: number) => `${(x * w).toFixed(2)} ${(y * h).toFixed(2)}`;
  let d = `M ${p(points[0].x, points[0].y)}`;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    d += ` C ${p(a.x + (a.outX ?? 0), a.y + (a.outY ?? 0))} ${p(b.x + (b.inX ?? 0), b.y + (b.inY ?? 0))} ${p(b.x, b.y)}`;
  }
  return `${d} Z`;
}

/** Split the edge after vertex `i` at its bezier midpoint */
export function insertVertex(points: MaskPathPoint[], i: number): MaskPathPoint[] {
  const a = points[i];
  const b = points[(i + 1) % points.length];
  const c1 = [a.x + (a.outX ?? 0), a.y + (a.outY ?? 0)];
  const c2 = [b.x + (b.inX ?? 0), b.y + (b.inY ?? 0)];
  const mid = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const ab = mid([a.x, a.y], c1);
  const bc = mid(c1, c2);
  const cd = mid(c2, [b.x, b.y]);
  const left = mid(ab, bc);
  const right = mid(bc, cd);
  const m = mid(left, right);
  const curved = [a.outX, a.outY, b.inX, b.inY].some((v) => v);
  const next = points.map((p) => ({ ...p }));
  const vertex: MaskPathPoint = { x: round(m[0]), y: round(m[1]) };
  if (curved) {
    Object.assign(vertex, {
      inX: round(left[0] - m[0]),
      inY: round(left[1] - m[1]),
      outX: round(right[0] - m[0]),
      outY: round(right[1] - m[1]),
    });
    Object.assign(next[i], { outX: round(ab[0] - a.x), outY: round(ab[1] - a.y) });
    Object.assign(next[(i + 1) % points.length], { inX: round(cd[0] - b.x), inY: round(cd[1] - b.y) });
  }
  next.splice(i + 1, 0, vertex);
  return next;
}

type Part = "point" | "in" | "out";

/**
 * Closed bezier shape editor. `onTopology` changes the vertex count, so the owner can apply it to
 * every keyframe.
 */
export function PathShapeEditor({
  points,
  aspect,
  imageUrl,
  onChange,
  onTopology,
}: {
  points: MaskPathPoint[];
  aspect: string;
  imageUrl?: string;
  onChange: (next: MaskPathPoint[]) => void;
  onTopology: (edit: (p: MaskPathPoint[]) => MaskPathPoint[]) => void;
}) {
  const [selected, setSelected] = useState(0);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const drag = useRef<{ index: number; part: Part } | null>(null);
  const undo = useUndoStep();
  const [aw, ah] = aspect.split(":").map(Number);
  const W = 100;
  const H = (100 * ah) / aw;
  const sel = Math.min(selected, points.length - 1);
  const smooth = [points[sel].inX, points[sel].inY, points[sel].outX, points[sel].outY].some((v) => v);

  const patch = (index: number, part: Part, x: number, y: number) => {
    undo.record();
    onChange(
      points.map((p, i) => {
        if (i !== index) return p;
        if (part === "point") return { ...p, x: round(unit(x)), y: round(unit(y)) };
        const dx = round(x - p.x);
        const dy = round(y - p.y);
        // Handles stay mirrored so the vertex remains smooth
        const sign = part === "in" ? 1 : -1;
        return { ...p, inX: sign * dx, inY: sign * dy, outX: -sign * dx, outY: -sign * dy };
      })
    );
  };

  const move = (e: PointerEvent) => {
    if (!drag.current || !svgRef.current) return;
    const r = svgRef.current.getBoundingClientRect();
    // viewBox has an 8% margin so vertices on the frame edge stay grabbable
    const x = (((e.clientX - r.left) / r.width) * (W + 16) - 8) / W;
    const y = (((e.clientY - r.top) / r.height) * (H + 16) - 8) / H;
    patch(drag.current.index, drag.current.part, x, y);
  };

  const start = (e: PointerEvent, index: number, part: Part) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as SVGElement).focus();
    setSelected(index);
    drag.current = { index, part };
    undo.arm();
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const remove = () => {
    if (points.length <= 3) return;
    undo.arm();
    undo.record();
    onTopology((p) => p.filter((_, i) => i !== sel));
    setSelected(Math.max(0, sel - 1));
  };

  const add = (after: number) => {
    if (points.length >= 16) return;
    undo.arm();
    undo.record();
    onTopology((p) => insertVertex(p, after));
    setSelected(after + 1);
  };

  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (d[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) undo.arm();
      patch(i, "point", points[i].x + d[e.key][0], points[i].y + d[e.key][1]);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      // Stop the window shortcut from deleting the clip
      e.preventDefault();
      e.stopPropagation();
      remove();
    } else if (e.key === "Enter") {
      e.preventDefault();
      add(i);
    }
  };

  const toggleSmooth = () => {
    const prev = points[(sel + points.length - 1) % points.length];
    const next = points[(sel + 1) % points.length];
    const hx = round((next.x - prev.x) / 6);
    const hy = round((next.y - prev.y) / 6);
    undo.arm();
    undo.record();
    onChange(
      points.map((p, i) =>
        i !== sel ? p : smooth ? { x: p.x, y: p.y } : { x: p.x, y: p.y, inX: -hx, inY: -hy, outX: hx, outY: hy }
      )
    );
  };

  const v = points[sel];
  return (
    <div className="space-y-1.5">
      <svg
        ref={svgRef}
        viewBox={`-8 -8 ${W + 16} ${H + 16}`}
        role="group"
        aria-label="Mask shape. Arrows move the focused point, Enter adds one, Delete removes it."
        onPointerMove={move}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        className="block mx-auto rounded border border-hairline bg-field touch-none select-none max-w-full"
        style={{ width: `${(220 * (W + 16)) / (H + 16)}px`, height: "auto" }}
      >
        <rect x={0} y={0} width={W} height={H} fill="#111" />
        {imageUrl && <image href={imageUrl} x={0} y={0} width={W} height={H} preserveAspectRatio="xMidYMid slice" opacity={0.7} />}
        <path d={pathD(points, W, H)} fill="rgba(229,57,53,0.22)" stroke="#fff" strokeWidth={0.6} />
        {points.map((p, i) => {
          const q = points[(i + 1) % points.length];
          const m = insertVertex(points, i)[i + 1];
          return points.length < 16 && Math.hypot(q.x - p.x, q.y - p.y) > 0.12 ? (
            <circle
              key={`m${i}`}
              cx={m.x * W}
              cy={m.y * H}
              r={1.4}
              fill="#000"
              stroke="#fff"
              strokeWidth={0.4}
              className="cursor-copy"
              onPointerDown={(e) => {
                e.stopPropagation();
                add(i);
              }}
            >
              <title>Add point</title>
            </circle>
          ) : null;
        })}
        {smooth &&
          (["in", "out"] as const).map((part) => {
            const hx = (v.x + ((part === "in" ? v.inX : v.outX) ?? 0)) * W;
            const hy = (v.y + ((part === "in" ? v.inY : v.outY) ?? 0)) * H;
            return (
              <g key={part}>
                <line x1={v.x * W} y1={v.y * H} x2={hx} y2={hy} stroke="#54fce2" strokeWidth={0.4} />
                <circle cx={hx} cy={hy} r={1.8} fill="#54fce2" className="cursor-move" onPointerDown={(e) => start(e, sel, part)} />
              </g>
            );
          })}
        {points.map((p, i) => (
          <circle
            key={i}
            cx={p.x * W}
            cy={p.y * H}
            r={2.6}
            fill={i === sel ? "#e53935" : "#fff"}
            stroke={i === sel ? "#fff" : "#000"}
            strokeWidth={0.6}
            tabIndex={0}
            role="button"
            aria-label={`Point ${i + 1} of ${points.length}`}
            data-vertex={i}
            className="cursor-move"
            onFocus={() => setSelected(i)}
            onPointerDown={(e) => start(e, i, "point")}
            onKeyDown={(e) => onKey(e, i)}
          />
        ))}
      </svg>
      <div className="grid grid-cols-3 gap-1">
        <button type="button" className={buttonClass} disabled={points.length >= 16} onClick={() => add(sel)}>
          Add point
        </button>
        <button type="button" className={buttonClass} disabled={points.length <= 3} onClick={remove}>
          Remove
        </button>
        <button type="button" className={buttonClass} aria-pressed={smooth} onClick={toggleSmooth}>
          {smooth ? "Corner" : "Smooth"}
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {(Object.keys(PATH_SHAPES) as Array<keyof typeof PATH_SHAPES>).map((name) => (
          <button
            key={name}
            type="button"
            className={buttonClass}
            onClick={() => {
              undo.arm();
              undo.record();
              onTopology(() => PATH_SHAPES[name].map((p) => ({ ...p })));
              setSelected(0);
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
