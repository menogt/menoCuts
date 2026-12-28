/**
 * How loud sound is to an ear, after the broadcast standard ITU-R BS.1770: the highs count more, the deep lows less,
 * and silence does not pull the average down. LUFS are decibels of that loudness, 0 = as loud as a file can be.
 */

const BLOCK_SEC = 0.4;
const STEP_SEC = 0.1;
const SHORT_BLOCKS = 27; // 3 s of blocks that start 0.1 s apart
export const SILENCE = -70;

/** b0 b1 b2 a1 a2 */
type Biquad = [number, number, number, number, number];

/** The two filters of the standard, for any sample rate */
function weighting(rate: number): [Biquad, Biquad] {
  const shelf = (): Biquad => {
    const [f, q, gain] = [1681.974450955533, 0.7071752369554196, 3.999843853973347];
    const k = Math.tan((Math.PI * f) / rate);
    const vh = 10 ** (gain / 20);
    const vb = vh ** 0.4996667741545416;
    const a0 = 1 + k / q + k * k;
    return [(vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  };
  const pass = (): Biquad => {
    const [f, q] = [38.13547087602444, 0.5003270373238773];
    const k = Math.tan((Math.PI * f) / rate);
    const a0 = 1 + k / q + k * k;
    return [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  };
  return [shelf(), pass()];
}

const toDb = (power: number) => (power > 0 ? Math.max(SILENCE, -0.691 + 10 * Math.log10(power)) : SILENCE);

export interface Loudness {
  /** The whole thing in LUFS */
  overall: number;
  /** Loudness of 0.4 s, one value every 0.1 s */
  blocks: Float32Array;
  /** Highest point between the samples too, in dB below full scale. Above 0 it distorts */
  peakDb: number;
  /** Seconds in which samples stand at full scale one after the other */
  clippedAt: number[];
}

/** Average with silence, and what is far quieter than the rest, left out */
export function gated(blocks: ArrayLike<number>): number {
  const power = (db: number) => 10 ** ((db + 0.691) / 10);
  const over = (limit: number) => {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i] <= limit) continue;
      sum += power(blocks[i]);
      n++;
    }
    return n ? toDb(sum / n) : SILENCE;
  };
  const rough = over(SILENCE);
  return rough <= SILENCE ? SILENCE : over(rough - 10);
}

/** Between two samples a wave can be higher than both: four points for each sample, from the 12 around it */
const TAPS = 12;
const BETWEEN = [1, 2, 3].map((quarter) =>
  Float64Array.from({ length: TAPS }, (_, i) => {
    const x = i - (TAPS / 2 - 1) - quarter / 4;
    const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    return sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS / 2 + 0.5)));
  })
);

export function measureLoudness(channels: Float32Array[], rate: number): Loudness {
  const length = channels[0]?.length ?? 0;
  const step = Math.round(STEP_SEC * rate);
  const steps = Math.floor(length / step);
  const energy = new Float64Array(steps);
  const clipped = new Set<number>();
  let peak = 0;
  const [one, two] = weighting(rate);

  for (const x of channels) {
    let [a1, a2, b1, b2] = [0, 0, 0, 0];
    let full = 0;
    for (let i = 0; i < length; i++) {
      const v = x[i];
      // Direct form II, both filters
      const m = v - one[3] * a1 - one[4] * a2;
      const y = one[0] * m + one[1] * a1 + one[2] * a2;
      a2 = a1;
      a1 = m;
      const n = y - two[3] * b1 - two[4] * b2;
      const z = two[0] * n + two[1] * b1 + two[2] * b2;
      b2 = b1;
      b1 = n;
      const s = Math.floor(i / step);
      if (s < steps) energy[s] += z * z;

      const loud = Math.abs(v);
      if (loud > peak) peak = loud;
      full = loud >= 0.999 ? full + 1 : 0;
      if (full === 3) clipped.add(Math.floor((i / rate) * 10) / 10);
      // Only near the top can a point in between be the highest
      if (loud > peak * 0.7 && i >= TAPS && i < length - TAPS) {
        for (const taps of BETWEEN) {
          let sum = 0;
          for (let t = 0; t < TAPS; t++) sum += x[i + t - (TAPS / 2 - 1)] * taps[t];
          if (Math.abs(sum) > peak) peak = Math.abs(sum);
        }
      }
    }
  }

  const span = Math.round(BLOCK_SEC / STEP_SEC);
  const blocks = new Float32Array(Math.max(0, steps - span + 1));
  for (let i = 0; i < blocks.length; i++) {
    let sum = 0;
    for (let k = 0; k < span; k++) sum += energy[i + k];
    blocks[i] = toDb(sum / (span * step));
  }
  return {
    overall: gated(blocks),
    blocks,
    peakDb: peak > 0 ? 20 * Math.log10(peak) : SILENCE,
    clippedAt: [...clipped].sort((a, b) => a - b),
  };
}

/** Loudness of the 3 s around each block, without a gate */
export function shortTerm(blocks: Float32Array): Float32Array {
  const power = (db: number) => (db <= SILENCE ? 0 : 10 ** ((db + 0.691) / 10));
  const out = new Float32Array(blocks.length);
  const half = SHORT_BLOCKS >> 1;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < Math.min(half, blocks.length); i++) {
    sum += power(blocks[i]);
    n++;
  }
  for (let i = 0; i < blocks.length; i++) {
    if (i + half < blocks.length) {
      sum += power(blocks[i + half]);
      n++;
    }
    if (i - half - 1 >= 0) {
      sum -= power(blocks[i - half - 1]);
      n--;
    }
    out[i] = toDb(Math.max(0, sum) / n);
  }
  return out;
}

/** Loudness between two seconds */
export function loudnessBetween(l: Loudness, fromSec: number, toSec: number): number {
  const from = Math.max(0, Math.round(fromSec / STEP_SEC));
  return gated(l.blocks.subarray(from, Math.max(from + 1, Math.round((toSec - BLOCK_SEC) / STEP_SEC) + 1)));
}
