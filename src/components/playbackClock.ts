"use client";

/**
 * High-frequency playback clock decoupled from React state.
 * During playback, the 60fps loop pushes playhead updates directly to lightweight
 * DOM subscribers (playhead needle transform + timecode text) without triggering
 * 60 React re-renders per second across the entire timeline.
 */

type TimeListener = (timeUs: number) => void;

class PlaybackClock {
  private timeUs = 0;
  private listeners = new Set<TimeListener>();

  public getTimeUs(): number {
    return this.timeUs;
  }

  public setTimeUs(us: number): void {
    const next = Math.max(0, Math.round(us));
    if (next === this.timeUs) return;
    this.timeUs = next;
    for (const fn of this.listeners) {
      fn(next);
    }
  }

  public subscribe(fn: TimeListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}

export const playbackClock = new PlaybackClock();
