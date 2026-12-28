/**
 * The last thing the finished sound goes through once an overall level was set. It looks a few milliseconds ahead, so it
 * is already down when a loud moment comes: nothing gets above the ceiling, and nothing is cut off square.
 */
import { measureLoudness, SILENCE } from "./loudness";

/** Highest sample, in dB. A little below the -1 dB the apps ask for, because peaks also hide between two samples */
export const CEILING_DB = -1.5;
/** More than this pressed out of the loudest moment is heard as pumping */
const MOST_PRESSED_DB = 9;
const AHEAD_SEC = 0.005;
const RELEASE_SEC = 0.09;

/** Changes the channels in place */
export function limitPeaks(channels: Float32Array[], rate: number, gainDb = 0): void {
  const n = channels[0]?.length ?? 0;
  const [gain, ceiling] = [10 ** (gainDb / 20), 10 ** (CEILING_DB / 20)];
  const ahead = Math.max(2, Math.round(AHEAD_SEC * rate));
  const release = 1 - Math.exp(-1 / (RELEASE_SEC * rate));
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let top = 0;
    for (const c of channels) top = Math.max(top, Math.abs(c[i]));
    need[i] = top * gain > ceiling ? ceiling / (top * gain) : 1;
  }
  // The smallest value of the next `ahead` samples, then an average over as many: it arrives exactly in time
  const line = new Int32Array(ahead + 1);
  let [head, size] = [0, 0];
  const push = (i: number) => {
    while (size && need[line[(head + size - 1) % line.length]] >= need[i]) size--;
    line[(head + size++) % line.length] = i;
  };
  for (let i = 0; i < Math.min(ahead - 1, n); i++) push(i);
  // A video can begin on a hit. Then it is down from the first sample on
  let now = need.subarray(0, ahead).reduce((least, v) => Math.min(least, v), 1);
  const past = new Float64Array(ahead).fill(now);
  let sum = ahead * now;
  for (let i = 0; i < n; i++) {
    if (i + ahead - 1 < n) push(i + ahead - 1);
    while (line[head] < i) {
      head = (head + 1) % line.length;
      size--;
    }
    now = Math.min(need[line[head]], now + (1 - now) * release);
    sum += now - past[i % ahead];
    past[i % ahead] = now;
    const by = gain * Math.min(1, sum / ahead);
    for (const c of channels) c[i] *= by;
  }
}

/** The level at which a mix without any limiter comes out as loud as wanted, in dB */
export function findLevel(channels: Float32Array[], rate: number, target: number): number {
  const raw = measureLoudness(channels, rate);
  if (raw.overall <= SILENCE + 1) return 0;
  const most = Math.min(30, CEILING_DB + MOST_PRESSED_DB - raw.peakDb);
  let level = Math.min(most, target - raw.overall);
  for (let i = 0; i < 4 && level + raw.peakDb > CEILING_DB; i++) {
    const tried = channels.map((c) => c.slice());
    limitPeaks(tried, rate, level);
    const off = target - measureLoudness(tried, rate).overall;
    if (Math.abs(off) < 0.15) break;
    level = Math.min(most, level + off);
  }
  return Math.round(Math.max(-30, level) * 10) / 10;
}
