"use client";

import { playbackClock } from "@/components/playbackClock";
import { correctSong } from "@/components/timelineBeats";
import { addBeat, barStartsAt, doubleBeats, foundBeats, halveBeats, isCorrected, nearestBeat, removeBeat, shiftBeats } from "@/engine/beatEdit";
import { songTimeUs } from "@/engine/musicFollow";
import { US_PER_SEC, type AudioMaterial, type BeatMap } from "@/engine/types";
import { useEditorStore } from "@/store/useEditorStore";
import { buttonClass } from "./controls";

const NUDGE_US = 10_000;

/** Puts right what the analysis of the active song got wrong. Every button is one undo step */
export function BeatCorrection({ audio }: { audio: AudioMaterial }) {
  const map = audio.beatMap;
  const none = map.beatsUs.length === 0;
  const tempo = map.music && (map.music.steady ? "steady tempo" : "tempo changes");

  /** Runs a change with the time of the song at the playhead */
  const here = (change: (map: BeatMap, songUs: number) => BeatMap, notice: string) => {
    const store = useEditorStore.getState();
    const songUs = songTimeUs(store.draft, playbackClock.getTimeUs());
    if (songUs === null || songUs > audio.durationUs) return store.setStatusNotice("Put the playhead where the song plays.");
    void correctSong(audio.id, (m) => change(m, Math.round(songUs)), notice);
  };
  const button = (label: string, run: () => void, disabled = none) => (
    <button key={label} type="button" className={buttonClass} disabled={disabled} onClick={run}>
      {label}
    </button>
  );

  return (
    <div role="group" aria-label="Correct the beats" className="pt-2 border-t border-hairline space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted">Correct the beats</span>
        <span className="font-mono text-[11px] text-ink">
          {none ? "No beats" : `${map.bpm.toFixed(1)} BPM`}
          {!none && tempo && <span className="text-muted"> | {tempo}</span>}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        {button("10 ms earlier", () => void correctSong(audio.id, (m) => shiftBeats(m, -NUDGE_US), "Moved the beats 10 ms earlier."))}
        {button("10 ms later", () => void correctSong(audio.id, (m) => shiftBeats(m, NUDGE_US), "Moved the beats 10 ms later."))}
        {button("Twice as many beats", () => void correctSong(audio.id, doubleBeats, "Twice as many beats."))}
        {button("Half as many beats", () => void correctSong(audio.id, halveBeats, "Half as many beats."))}
        {button("Bar starts here", () => here((m, us) => barStartsAt(m, nearestBeat(m, us)), "The bar starts at the beat nearest to the playhead."))}
        {button("Add beat here", () => here(addBeat, `Added a beat at ${(playbackClock.getTimeUs() / US_PER_SEC).toFixed(2)}s.`), false)}
        {button("Remove beat here", () => here((m, us) => removeBeat(m, nearestBeat(m, us)), "Removed the beat nearest to the playhead."))}
        {isCorrected(map) && button("Back to what was found", () => void correctSong(audio.id, foundBeats, "The beats are back as they were found."), false)}
      </div>
      <p className="text-[10px] text-muted leading-snug">"Here" is the playhead. Zoom in on the timeline to drag single beats.</p>
    </div>
  );
}
