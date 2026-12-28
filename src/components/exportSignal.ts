"use client";

import { count } from "./usage";

/** Tells a person who went to another tab during an export how far it is and when it is ready: in the tab's title and with a sound */

const SOUND_OFF = "menocuts-quiet";
/** Somebody who watched a short export needs no sound */
const LONG_MS = 20_000;

let title = "";
let startedAt = 0;

export function chimeOn(): boolean {
  try {
    return localStorage.getItem(SOUND_OFF) !== "1";
  } catch {
    return true;
  }
}
export function setChime(on: boolean): void {
  try {
    if (on) localStorage.removeItem(SOUND_OFF);
    else localStorage.setItem(SOUND_OFF, "1");
  } catch {}
}

const looking = () => document.visibilityState === "visible" && document.hasFocus();

function restore(): void {
  if (!title || startedAt || !looking()) return;
  document.title = title;
  title = "";
  window.removeEventListener("focus", restore);
  document.removeEventListener("visibilitychange", restore);
}

export function exportStarted(): void {
  title ||= document.title;
  startedAt = Date.now();
  exportMoved(0);
  count("export", "", true);
}

export function exportMoved(percent: number): void {
  if (startedAt) document.title = `${Math.round(percent)} % - Exporting`;
}

export function exportEnded(how: "ready" | "failed" | "canceled", why = ""): void {
  if (!startedAt) return;
  count(how === "ready" ? "exported" : how === "failed" ? "export-failed" : "canceled", why, true);
  const long = Date.now() - startedAt > LONG_MS;
  startedAt = 0;
  // The title stays until the person comes back to this tab
  document.title = how === "ready" ? "✓ Video ready" : how === "failed" ? "Export failed" : title;
  if (how === "ready" && (long || !looking())) chime();
  window.addEventListener("focus", restore);
  document.addEventListener("visibilitychange", restore);
  restore();
}

/** Two soft notes */
function chime(): void {
  // The window an agent drives on a computer stays silent
  if (!chimeOn() || (window as unknown as Record<string, unknown>).__MENOCUTS_AGENT__ === true) return;
  try {
    const ctx = new AudioContext();
    [659.25, 987.77].forEach((hz, i) => {
      const at = ctx.currentTime + 0.05 + i * 0.16;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.14, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
      gain.connect(ctx.destination);
      const tone = new OscillatorNode(ctx, { frequency: hz });
      tone.connect(gain);
      tone.start(at);
      tone.stop(at + 0.75);
    });
    window.setTimeout(() => void ctx.close(), 1500);
  } catch {}
}
