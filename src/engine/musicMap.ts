/**
 * One deterministic analysis of a song: tempo, beats, bars, drum hits, sections, drops and
 * envelopes. Everything that snaps to the music reads this, so timing comes first.
 *
 * Pure TypeScript with no browser API and no dependency. Same samples in, same map out.
 */
import type { MusicHit, MusicSection } from "./types";

export type HitBand = MusicHit["band"];

export interface MusicCurves {
  stepMs: 10;
  /** 0..255 stands for 0..1 */
  loud: Uint8Array;
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export interface MusicMap {
  /** Beats per minute, 0 when the sound has no beat */
  bpm: number;
  /** True when one tempo fits the whole song; the beats are then an exact grid */
  steady: boolean;
  beatsUs: number[];
  /** First beat of every bar, 4/4 unless 3/4 clearly fits better */
  downbeatsUs: number[];
  hits: MusicHit[];
  /** In time order, from the start to the end of the sound, cut on bar lines */
  sections: MusicSection[];
  /** Strongest first */
  dropsUs: number[];
  curves: MusicCurves;
}

/** Working rate: hats reach 11 kHz and nothing above it helps the timing */
const RATE = 22050;
const FFT_SIZE = 1024;
const FRAME_SEC = 0.01;
/** Frames between the two spectra that are compared for an onset */
const FLUX_LAG = 2;
const CHROMA_EVERY = 5;
const MIN_BPM = 65;
const MAX_BPM = 200;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Value at a share of the sorted list, 0 for an empty one */
function quantile(values: ArrayLike<number>, q: number): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.round(q * (sorted.length - 1))];
}

const mean = (a: ArrayLike<number>, from: number, to: number) => {
  let sum = 0;
  const lo = Math.max(0, from);
  const hi = Math.min(a.length, to);
  for (let i = lo; i < hi; i++) sum += a[i];
  return hi > lo ? sum / (hi - lo) : 0;
};

/* ------------------------------------------------------------------ signal */

/** The input itself when it is clean, else a copy without NaN, Infinity and wild values */
function sanitize(x: Float32Array): Float32Array {
  for (let i = 0; i < x.length; i++) {
    if (!(x[i] >= -8 && x[i] <= 8)) return x.map((v) => (Number.isFinite(v) ? clamp(v, -8, 8) : 0));
  }
  return x;
}

/** 44.1 kHz to half: every other coefficient of this filter is zero, which makes it very cheap */
function halve(x: Float32Array): Float32Array {
  const reach = 15;
  const taps = new Float64Array((reach + 1) / 2);
  for (let k = 0; k < taps.length; k++) {
    const d = 2 * k + 1;
    const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / (reach + 1)) + 0.08 * Math.cos((2 * Math.PI * d) / (reach + 1));
    taps[k] = (Math.sin((Math.PI * d) / 2) / (Math.PI * d)) * w;
  }
  const scale = 0.5 / (2 * taps.reduce((a, b) => a + b, 0));
  for (let k = 0; k < taps.length; k++) taps[k] *= scale;
  const out = new Float32Array(Math.floor(x.length / 2));
  for (let i = 0; i < out.length; i++) {
    const at = 2 * i;
    let v = 0.5 * x[at];
    if (at >= reach && at + reach < x.length) {
      for (let k = 0; k < taps.length; k++) v += taps[k] * (x[at - 2 * k - 1] + x[at + 2 * k + 1]);
    } else {
      for (let k = 0; k < taps.length; k++) v += taps[k] * ((x[at - 2 * k - 1] ?? 0) + (x[at + 2 * k + 1] ?? 0));
    }
    out[i] = v;
  }
  return out;
}

/** Windowed-sinc resampling without delay: output sample i sits exactly at i / RATE seconds */
function resample(x: Float32Array, from: number): Float32Array {
  if (from === RATE) return x;
  if (from === 2 * RATE) return halve(x);
  const step = from / RATE;
  const cutoff = Math.min(1, RATE / from) * 0.92;
  const half = Math.ceil(6 / cutoff);
  const taps = 2 * half;
  const phases = 256;
  const table = new Float32Array((phases + 1) * taps);
  for (let p = 0; p <= phases; p++) {
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const d = k - half + 1 - p / phases;
      const a = Math.PI * d * cutoff;
      const sinc = d === 0 ? 1 : Math.sin(a) / a;
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
      table[p * taps + k] = sinc * w;
      sum += sinc * w;
    }
    for (let k = 0; k < taps; k++) table[p * taps + k] /= sum;
  }
  const out = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < out.length; i++) {
    const at = i * step;
    const base = Math.floor(at);
    const row = Math.round((at - base) * phases) * taps;
    const first = base - half + 1;
    const end = Math.min(taps, x.length - first);
    let v = 0;
    let k = first < 0 ? -first : 0;
    // Four at a time: this is the hottest loop for long songs
    for (; k + 3 < end; k += 4) {
      v += x[first + k] * table[row + k] + x[first + k + 1] * table[row + k + 1] + x[first + k + 2] * table[row + k + 2] + x[first + k + 3] * table[row + k + 3];
    }
    for (; k < end; k++) v += x[first + k] * table[row + k];
    out[i] = v;
  }
  return out;
}

/** In-place radix-2 FFT of a fixed size, tables computed once */
function makeFft(n: number) {
  const rev = new Uint16Array(n);
  for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | (i & 1 ? n >> 1 : 0);
  // Twiddles of every stage side by side, the stage of half size h starting at h
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let h = 1; h < n; h <<= 1) {
    for (let k = 0; k < h; k++) {
      cos[h + k] = Math.cos((Math.PI * k) / h);
      sin[h + k] = -Math.sin((Math.PI * k) / h);
    }
  }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    // The first two stages need no multiplication
    for (let a = 0; a < n; a += 4) {
      const r0 = re[a] + re[a + 1], r1 = re[a] - re[a + 1], r2 = re[a + 2] + re[a + 3], r3 = re[a + 2] - re[a + 3];
      const i0 = im[a] + im[a + 1], i1 = im[a] - im[a + 1], i2 = im[a + 2] + im[a + 3], i3 = im[a + 2] - im[a + 3];
      re[a] = r0 + r2; im[a] = i0 + i2;
      re[a + 1] = r1 + i3; im[a + 1] = i1 - r3;
      re[a + 2] = r0 - r2; im[a + 2] = i0 - i2;
      re[a + 3] = r1 - i3; im[a + 3] = i1 + r3;
    }
    for (let h = 4; h < n; h <<= 1) {
      for (let start = 0; start < n; start += h * 2) {
        for (let k = 0; k < h; k++) {
          const a = start + k;
          const b = a + h;
          const wr = cos[h + k];
          const wi = sin[h + k];
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  };
}

type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

function biquad(kind: "low" | "high", hz: number): Biquad {
  const w = (2 * Math.PI * hz) / RATE;
  const alpha = Math.sin(w) / Math.SQRT2;
  const c = Math.cos(w);
  const a0 = 1 + alpha;
  const b1 = kind === "low" ? 1 - c : -(1 + c);
  const b0 = Math.abs(b1) / 2;
  return [b0 / a0, b1 / a0, b0 / a0, (-2 * c) / a0, (1 - alpha) / a0];
}

/** One filter over the first n values; the state carries on into the next block */
function runBiquad(y: Float64Array, n: number, c: Biquad, state: Float64Array, backwards = false): void {
  const b0 = c[0], b1 = c[1], b2 = c[2], a1 = c[3], a2 = c[4];
  let x1 = state[0], x2 = state[1], y1 = state[2], y2 = state[3];
  for (let k = 0; k < n; k++) {
    const i = backwards ? n - 1 - k : k;
    const v = b0 * y[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = y[i];
    y2 = y1; y1 = Math.abs(v) < 1e-20 ? 0 : v;
    y[i] = v;
  }
  state[0] = x1; state[1] = x2; state[2] = y1; state[3] = y2;
}

/* ------------------------------------------------------------------ spectrum */

/** Detectors: kick, snare body, snare noise, hats, then the whole spectrum for noise-free loudness */
const LOW = 0, BODY = 1, NOISE = 2, HAT = 3;
const BAND_HZ: [number, number][] = [[30, 150], [150, 400], [2000, 6000], [6000, 11000]];

interface Spectrum {
  frames: number;
  /** Onset strength per band and frame */
  flux: Float32Array[];
  /** Linear power per bin, per band and frame */
  power: Float32Array[];
  /** 12 pitch classes per CHROMA_EVERY frames, for chord changes */
  chroma: Float32Array;
}

function analyseSpectrum(x: Float32Array, scale: number): Spectrum {
  const frames = Math.floor(x.length / (RATE * FRAME_SEC)) + 1;
  const fft = makeFft(FFT_SIZE);
  const window = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
  const bins = BAND_HZ.map(([lo, hi]) => [Math.ceil((lo * FFT_SIZE) / RATE), Math.floor((hi * FFT_SIZE) / RATE)]);
  const pitch = new Int8Array(FFT_SIZE / 2).fill(-1);
  for (let k = 1; k < FFT_SIZE / 2; k++) {
    const hz = (k * RATE) / FFT_SIZE;
    if (hz >= 100 && hz <= 2000) pitch[k] = ((Math.round(12 * Math.log2(hz / 440)) % 12) + 12) % 12;
  }
  const flux = BAND_HZ.map(() => new Float32Array(frames));
  const power = BAND_HZ.map(() => new Float32Array(frames));
  const chroma = new Float32Array(Math.ceil(frames / CHROMA_EVERY) * 12);
  const history = Array.from({ length: FLUX_LAG + 1 }, () => new Float64Array(FFT_SIZE / 2 + 1));
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const mags = new Float64Array(FFT_SIZE / 2 + 1);
  const gain = scale / (FFT_SIZE / 4);
  // Only the bins a band reads, with one neighbour each side; pitches join when a chroma column is due
  const used: number[] = [];
  const tonal: number[] = [];
  for (let k = 0; k <= FFT_SIZE / 2; k++) {
    if (bins.some(([lo, hi]) => k >= lo - 1 && k <= hi + 1)) used.push(k);
    else if ((pitch[k] ?? -1) >= 0) tonal.push(k);
  }
  // Two real frames share one complex FFT: one in the real part, the next in the imaginary part
  const start = (f: number) => Math.round(f * RATE * FRAME_SEC) - FFT_SIZE / 2;
  for (let f = 0; f < frames; f += 2) {
    const s0 = start(f);
    const s1 = start(f + 1);
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = s0 + i >= 0 && s0 + i < x.length ? x[s0 + i] * window[i] : 0;
      im[i] = s1 + i >= 0 && s1 + i < x.length ? x[s1 + i] * window[i] : 0;
    }
    fft(re, im);
    for (let side = 0; side < 2 && f + side < frames; side++) {
      const n = f + side;
      const column = n % CHROMA_EVERY === 0;
      const count = used.length + (column ? tonal.length : 0);
      for (let u = 0; u < count; u++) {
        const k = u < used.length ? used[u] : tonal[u - used.length];
        const j = (FFT_SIZE - k) % FFT_SIZE;
        const a = side === 0 ? re[k] + re[j] : im[k] + im[j];
        const b = side === 0 ? im[k] - im[j] : re[j] - re[k];
        mags[k] = 0.5 * Math.sqrt(a * a + b * b) * gain;
      }
      const now = history[n % history.length];
      const past = history[(n + 1) % history.length];
      for (let u = 0; u < used.length; u++) now[used[u]] = Math.log(1 + 100 * mags[used[u]]);
      for (let band = 0; band < bins.length; band++) {
        const [lo, hi] = bins[band];
        let rise = 0;
        let energy = 0;
        for (let k = lo; k <= hi; k++) {
          energy += mags[k] * mags[k];
          // SuperFlux: the maximum over neighbours keeps vibrato from counting as an onset
          let before = past[k];
          if (past[k - 1] > before) before = past[k - 1];
          if (past[k + 1] > before) before = past[k + 1];
          if (now[k] > before) rise += now[k] - before;
        }
        flux[band][n] = n >= FLUX_LAG ? rise / (hi - lo + 1) : now[lo] / 4;
        power[band][n] = energy / (hi - lo + 1);
      }
      if (column) {
        const at = (n / CHROMA_EVERY) * 12;
        for (let k = 1; k < FFT_SIZE / 2; k++) if (pitch[k] >= 0) chroma[at + pitch[k]] += mags[k];
      }
    }
  }
  return { frames, flux, power, chroma };
}

/* ------------------------------------------------------------------ hits */

interface Candidate {
  /** Seconds */
  at: number;
  /** Rise in linear power per bin */
  rise: number;
}

/** Local maxima of an onset curve that stand out of their surroundings and really add energy */
function pickPeaks(spec: Spectrum, band: number): { frame: number; rise: number }[] {
  const flux = spec.flux[band];
  const power = spec.power[band];
  const reference = quantile(flux, 0.99);
  const loudest = quantile(power, 0.99);
  const picked: { frame: number; rise: number }[] = [];
  for (let f = 0; f < spec.frames; f++) {
    const v = flux[f];
    if (v <= 0.08 * reference || v < 0.02) continue;
    let top = true;
    for (let g = Math.max(0, f - 3); g <= Math.min(spec.frames - 1, f + 3); g++) {
      if (flux[g] > v || (flux[g] === v && g < f)) { top = false; break; }
    }
    if (!top) continue;
    const around = flux.subarray(Math.max(0, f - 50), Math.min(spec.frames, f + 50));
    if (v < 1.5 * quantile(around, 0.5) + 0.08 * reference) continue;
    let after = 0;
    for (let g = f; g <= Math.min(spec.frames - 1, f + 4); g++) after = Math.max(after, power[g]);
    const before = f >= 3 ? Math.min(power[f - 2], power[f - 3]) : 0;
    if (after < before * 1.7 || after - before < loudest * 0.004) continue;
    picked.push({ frame: f, rise: after - before });
  }
  return picked;
}

/** Working buffers for one hit at a time, long enough for the longest window */
interface Scratch {
  y: Float64Array;
  energy: Float64Array;
  state: Float64Array;
}

interface Attack {
  /** Where it starts, in seconds */
  at: number;
  /** Share of the full level already reached 10 ms in: near 1 for a drum, low for a note that swells */
  sharp: number;
  /** Level left 120 ms later: near 0 for a drum, near 1 for a held note */
  held: number;
}

/** Filters a short stretch around a flux peak and measures where and how the attack really starts */
function attackOf(x: Float32Array, frame: number, filters: Biquad[], span: number, tail: number, scratch: Scratch): Attack {
  const centre = Math.round(frame * FRAME_SEC * RATE);
  const ms = RATE / 1000;
  const from = centre - Math.round(70 * ms);
  // The tail is how far past the attack is heard, to tell a held note from a drum
  const y = scratch.y.subarray(0, Math.round((130 + tail) * ms));
  for (let i = 0; i < y.length; i++) y[i] = from + i >= 0 && from + i < x.length ? x[from + i] : 0;
  for (const f of filters) {
    runBiquad(y, y.length, f, scratch.state.fill(0));
    runBiquad(y, y.length, f, scratch.state.fill(0), true);
  }
  for (let i = 0; i < y.length; i++) y[i] = Math.abs(y[i]);
  const peakOf = (a: number, b: number) => {
    let top = 0;
    for (let i = Math.max(0, a); i < Math.min(y.length, b); i++) if (y[i] > top) top = y[i];
    return top;
  };
  const energy = scratch.energy;
  for (let i = 0; i < y.length; i++) energy[i + 1] = energy[i] + y[i] * y[i];

  // The attack is where a short window ahead holds most more than the one behind
  const w = Math.round(span * ms);
  const lo = Math.max(w, Math.round(50 * ms));
  const hi = Math.min(y.length - w, Math.round(115 * ms));
  const riseAt = (i: number) => energy[i + w] - 2 * energy[i] + energy[i - w];
  let best = lo;
  for (let i = lo; i < hi; i++) if (riseAt(i) > riseAt(best)) best = i;
  // A clap or a snare can have two bursts, the second one louder: the first is the attack
  const enough = riseAt(best) * 0.5;
  for (let i = lo + 1; i < best; i++) {
    if (riseAt(i) >= enough && riseAt(i) >= riseAt(i - 1) && riseAt(i) > riseAt(i + 1)) best = i;
  }
  // Then walk to the first sample that leaves what was there before
  const before = peakOf(best - Math.round(30 * ms), best - Math.round(6 * ms));
  const peak = peakOf(best, best + Math.round(20 * ms));
  const threshold = before + 0.2 * Math.max(0, peak - before);
  let at = best - Math.round(6 * ms);
  while (at < best + Math.round(15 * ms) && y[at] <= threshold) at++;
  const level = (a: number, b: number) => Math.max(0, peakOf(at + Math.round(a * ms), at + Math.round(b * ms)) - before);
  const full = level(0, 60) || 1;
  return { at: Math.max(0, (from + at) / RATE), sharp: level(0, 10) / full, held: level(100, 140) / full };
}

/** Noise, hum and drones keep every band level; drums make at least one of them jump */
function isFlat(spec: Spectrum): boolean {
  return spec.power.every((power) => {
    const blocks = [];
    for (let f = 0; f + 10 <= power.length; f += 10) blocks.push(mean(power, f, f + 10));
    return quantile(blocks, 0.95) <= quantile(blocks, 0.1) * 4.5;
  });
}

interface Hit {
  at: number;
  band: HitBand;
  strength: number;
}

function findHits(x: Float32Array, spec: Spectrum): Hit[] {
  if (isFlat(spec)) return [];
  const filters = [
    [biquad("low", 220), biquad("high", 30)],
    [biquad("low", 500), biquad("high", 150)],
    [biquad("high", 2000), biquad("low", 6000)],
    [biquad("high", 7000)],
  ];
  const spans = [14, 10, 6, 5];
  const longest = Math.ceil(0.25 * RATE);
  const scratch = { y: new Float64Array(longest), energy: new Float64Array(longest + 1), state: new Float64Array(4) };
  const found = filters.map((f, band) => {
    const list: (Candidate & Attack & { frame: number })[] = [];
    for (const p of pickPeaks(spec, band)) {
      list.push({ ...attackOf(x, p.frame, f, spans[band], band === LOW ? 100 : 0, scratch), rise: p.rise, frame: p.frame });
    }
    return list;
  });
  // A kick can sweep down from a click to its bass in 50 ms: it starts where the sweep starts
  const before = (band: number, at: number, reach: number) => found[band].filter((c) => c.at < at && c.at >= at - reach).pop()?.at ?? at;
  for (const c of found[LOW]) c.at = before(NOISE, before(BODY, c.at, 0.06), 0.02);
  const loudRise = found.map((list) => quantile(list.map((c) => c.rise), 0.95));
  const near = (band: number, at: number, within: number) =>
    found[band].find((c) => Math.abs(c.at - at) <= within);
  /** Power of a band shortly after a hit against a little later: hats die much faster than snare noise */
  const decay = (band: number, frame: number) => {
    const p = spec.power[band];
    const early = mean(p, frame + 1, frame + 4);
    const late = mean(p, frame + 7, frame + 10);
    return early / (late + early * 0.01 + 1e-12);
  };

  const hits: Hit[] = [];
  const add = (band: HitBand, c: Candidate, ref: number, floor: number) => {
    const strength = Math.min(1, Math.sqrt(c.rise / (ref || 1)));
    if (strength >= floor) hits.push({ at: c.at, band, strength });
  };

  // Bass notes are weaker than kicks, and either swell or hold on: only a strong one may do that
  for (const c of found[LOW]) add("kick", c, loudRise[LOW], c.sharp < 0.5 || c.held > 0.75 ? 0.75 : 0.35);

  const snares: Candidate[] = [];
  for (const c of found[NOISE]) {
    const hat = near(HAT, c.at, 0.02);
    const kick = near(LOW, c.at, 0.02);
    // A hat leaks downwards with far less power per bin than it has up high
    if (hat && c.rise < hat.rise * 0.45 && !near(BODY, c.at, 0.025)) continue;
    // The click of a kick is a tiny part of the kick
    if (kick && c.rise < kick.rise * 0.0001) continue;
    snares.push(c);
  }
  const snareRef = quantile(snares.map((c) => c.rise), 0.95);
  const realSnares = snares.filter((c) => Math.sqrt(c.rise / (snareRef || 1)) >= 0.3);
  for (const c of realSnares) add("snare", c, snareRef, 0);

  const hidden: Candidate[] = [];
  for (const c of found[HAT]) {
    const snare = realSnares.find((s) => Math.abs(s.at - c.at) <= 0.02);
    const kick = near(LOW, c.at, 0.02);
    if (kick && c.rise < kick.rise * 0.000002) continue;
    // With a snare at the same moment, a hat shows as extra power up high or as a faster fall
    if (snare && c.rise < snare.rise * 1.15 && decay(HAT, c.frame) < decay(NOISE, c.frame) * 1.35) hidden.push(c);
    else add("hat", c, loudRise[HAT], 0.1);
  }
  // A snare can bury a hat completely; hats equally far before and after say it was played
  const hats = hits.filter((h) => h.band === "hat").map((h) => h.at);
  // The distances at which hats come back most often, in bins of 10 ms
  const often = new Map<number, number>();
  for (let n = 1; n <= 4; n++) {
    for (let i = n; i < hats.length; i++) {
      const bin = Math.round((hats[i] - hats[i - n]) * 100);
      if (bin > 0 && bin < 200) often.set(bin, (often.get(bin) ?? 0) + 1);
    }
  }
  const steps = [...often].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4).map(([bin]) => bin / 100);
  const has = (t: number) => hats.some((h) => Math.abs(h - t) <= 0.015);
  for (const c of hidden) if (steps.some((d) => has(c.at - d) && has(c.at + d))) add("hat", c, loudRise[HAT], 0.1);
  // Two flux peaks can lead to the same attack
  const last: Partial<Record<HitBand, Hit>> = {};
  const single: Hit[] = [];
  for (const h of hits.sort((a, b) => a.at - b.at || a.band.localeCompare(b.band))) {
    const previous = last[h.band];
    if (previous && h.at - previous.at < 0.05) previous.strength = Math.max(previous.strength, h.strength);
    else single.push((last[h.band] = h));
  }
  return single;
}

/* ------------------------------------------------------------------ tempo and beats */

/** What stands out of the 0.4 s around it */
function aboveAverage(curve: Float32Array): Float32Array {
  const sums = new Float64Array(curve.length + 1);
  for (let f = 0; f < curve.length; f++) sums[f + 1] = sums[f] + curve[f];
  return curve.map((v, f) => {
    const lo = Math.max(0, f - 20);
    const hi = Math.min(curve.length, f + 21);
    return Math.max(0, v - (sums[hi] - sums[lo]) / (hi - lo));
  });
}

/** One curve over all bands, its local average removed, for tempo and beat following */
function onsetCurve(spec: Spectrum): Float32Array {
  const weight = [1, 0.4, 1, 0.35];
  const curve = new Float32Array(spec.frames);
  spec.flux.forEach((flux, band) => {
    const ref = quantile(flux, 0.98);
    if (ref < 0.02) return;
    for (let f = 0; f < spec.frames; f++) curve[f] += (weight[band] * Math.min(2, flux[f] / ref));
  });
  return aboveAverage(curve);
}

/** How well every band repeats itself after each lag, 0 for no better than chance */
function selfSimilarity(spec: Spectrum, size: number): Float64Array {
  const total = new Float64Array(size);
  for (const flux of spec.flux) {
    const ref = quantile(flux, 0.98);
    if (ref < 0.02) continue;
    const level = aboveAverage(flux.map((v) => Math.min(2, v / ref)));
    const average = mean(level, 0, level.length);
    // Onsets jitter by a frame, so they are widened a little before being compared
    const wide = level.map((v, f) => 0.5 * v + 0.25 * ((level[f - 1] ?? average) + (level[f + 1] ?? average)) - average);
    let power = 0;
    for (const v of wide) power += v * v;
    for (let lag = 0; lag < size; lag++) {
      let sum = 0;
      for (let f = lag; f < wide.length; f++) sum += wide[f] * wide[f - lag];
      total[lag] += ((sum / (wide.length - lag)) * wide.length) / (power || 1);
    }
  }
  return total;
}

/** 1 when the loud snares keep the same place in the beat, near 0 when they wander through it */
function snareLock(hits: Hit[], period: number): number {
  const window = 8;
  let locked = 0;
  let all = 0;
  let re = 0, im = 0;
  let from = -Infinity;
  for (const h of hits) {
    if (h.band !== "snare") continue;
    if (h.at > from + window) {
      locked += Math.hypot(re, im);
      from = h.at;
      re = im = 0;
    }
    const w = h.strength ** 4;
    re += w * Math.cos((2 * Math.PI * h.at) / period);
    im += w * Math.sin((2 * Math.PI * h.at) / period);
    all += w;
  }
  return all > 0 ? (locked + Math.hypot(re, im)) / all : 0;
}

/** Beat period in frames: the pace at which beats and whole bars repeat, preferring tempos near 125 */
function beatPeriod(spec: Spectrum, hits: Hit[]): number {
  const shortest = Math.floor(60 / MAX_BPM / FRAME_SEC);
  const longest = Math.ceil(60 / MIN_BPM / FRAME_SEC);
  const size = Math.min(Math.floor(spec.frames * 0.6), longest * 8 + 8);
  const same = selfSimilarity(spec, size);
  const at = (lag: number) => Math.max(...[-0.5, 0, 0.5].map((d) => {
    const l = Math.floor(lag + d);
    return l >= 0 && l + 1 < size ? same[l] + (same[l + 1] - same[l]) * (lag + d - l) : 0;
  }));
  const scores: { period: number; score: number }[] = [];
  for (let period = shortest; period <= longest; period += 0.125) {
    const lags = [1, 2, 3, 4, 8].map((m) => m * period).filter((lag) => lag + 1 < size);
    const octaves = Math.log2(60 / (period * FRAME_SEC) / 125);
    const score = lags.reduce((sum, lag) => sum + at(lag), 0) / (lags.length || 1);
    scores.push({ period, score: score * Math.exp(-0.5 * (octaves / 0.7) ** 2) });
  }
  let best = { period: 0, score: 0 };
  scores.forEach((s, i) => {
    if (s.score <= 0 || (scores[i - 1]?.score ?? 0) > s.score || (scores[i + 1]?.score ?? 0) > s.score) return;
    // Hats alone cannot tell 100 from 150 BPM; snares belong on beats
    const score = s.score * (0.5 + 0.5 * snareLock(hits, s.period * FRAME_SEC));
    if (score > best.score) best = { period: s.period, score };
  });
  return best.period;
}

function hatsPerBeat(hits: Hit[], beat: number): number {
  const drums = hits.filter((h) => h.band !== "hat");
  const span = drums.length ? drums[drums.length - 1].at - drums[0].at : 0;
  return span > 0 ? (hits.filter((h) => h.band === "hat").length * beat) / span : 0;
}

/**
 * Half or double time: the autocorrelation cannot tell, the drums can. Kick and snare that come
 * evenly are the beat, except under 80 BPM with four hats between them, which is half-time.
 */
function fixOctave(period: number, hits: Hit[]): number {
  const drums: number[] = [];
  for (const h of hits) {
    if (h.band !== "hat" && h.strength >= 0.3 && !(h.at - drums[drums.length - 1] < 0.04)) drums.push(h.at);
  }
  const gaps = drums.slice(1).map((t, i) => t - drums[i]);
  const pulse = quantile(gaps, 0.5);
  if (gaps.filter((g) => Math.abs(g / pulse - 1) < 0.04).length < gaps.length * 0.6 || !gaps.length) return period;
  const factor = [0.5, 1, 2].find((k) => Math.abs(pulse / (period * k) - 1) < 0.04);
  if (factor === undefined) return period;
  const beat = period * factor;
  const bpm = 60 / beat;
  if (bpm < MIN_BPM || bpm > MAX_BPM) return period;
  return bpm < 80 && hatsPerBeat(hits, beat) >= 3.5 ? beat / 2 : beat;
}

interface Grid {
  /** Seconds per beat */
  period: number;
  /** Time of beat number 0 */
  phase: number;
}

const PULL: Record<HitBand, number> = { kick: 1, snare: 1, hat: 0.3 };

/** Where hits sit inside a repeating step: how much they agree (0..1) and their common offset in seconds */
function agreement(hits: Hit[], step: number): { share: number; offset: number } {
  let re = 0, im = 0, all = 0;
  for (const h of hits) {
    const w = PULL[h.band] * h.strength;
    const a = (2 * Math.PI * h.at) / step;
    re += w * Math.cos(a);
    im += w * Math.sin(a);
    all += w;
  }
  return { share: all > 0 ? Math.hypot(re, im) / all : 0, offset: (Math.atan2(im, re) / (2 * Math.PI)) * step };
}

/**
 * The tempo that lines up the most hits, or null when nothing does.
 * Many songs play as much between the beats as on them, so the hits are first lined up on half
 * beats; which half is the beat is decided afterwards.
 */
function fitGrid(hits: Hit[], roughPeriod: number): Grid | null {
  if (hits.length < 8) return null;
  const span = hits[hits.length - 1].at - hits[0].at;
  if (span < roughPeriod * 6) return null;
  const rough = 2 / roughPeriod;
  const tick = 0.1 / span;
  const reach = Math.ceil((rough * 0.025) / tick);
  let half: Grid = { period: 1 / rough, phase: 0 };
  let best = -1;
  for (let n = -reach; n <= reach; n++) {
    const period = 1 / (rough + n * tick);
    const { share, offset } = agreement(hits, period);
    if (share > best) { best = share; half = { period, phase: offset }; }
  }
  const start = half.period;

  // Least squares over the hits that sit on the grid, narrowing what counts as on it
  for (const window of [0.05, 0.03, 0.025, 0.025]) {
    let sw = 0, sn = 0, st = 0, snn = 0, snt = 0;
    for (const h of hits) {
      const n = Math.round((h.at - half.phase) / half.period);
      if (Math.abs(h.at - half.phase - n * half.period) > window) continue;
      const w = PULL[h.band] * h.strength;
      sw += w; sn += w * n; st += w * h.at; snn += w * n * n; snt += w * n * h.at;
    }
    const spread = sw * snn - sn * sn;
    if (spread <= 0) return null;
    const period = (sw * snt - sn * st) / spread;
    half = { period, phase: (st - period * sn) / sw };
  }
  // A fit that wandered off the tempo it started from has locked onto nothing
  if (!(Math.abs(half.period / start - 1) < 0.015)) return null;

  return { period: half.period * 2, phase: half.phase + (beatIsLater(hits, half) ? half.period : 0) };
}

/** Whether the odd steps of a half-beat grid are the beats: loud snares fall on beats, kicks often do not */
function beatIsLater(hits: Hit[], half: Grid): boolean {
  const lean = (band: HitBand, power: number) => {
    let even = 0, odd = 0;
    for (const h of hits) {
      if (h.band !== band) continue;
      const n = Math.round((h.at - half.phase) / half.period);
      if (Math.abs(h.at - half.phase - n * half.period) > 0.03) continue;
      if (n % 2 === 0) even += h.strength ** power;
      else odd += h.strength ** power;
    }
    return (odd - even) / (odd + even || 1);
  };
  return 2 * lean("snare", 4) + lean("kick", 2) + 0.2 * lean("hat", 2) > 0;
}

/** Snares on every fourth beat only: at half the pace they fall on two and four, which is how it is felt */
function slowDown(grid: Grid, hits: Hit[]): Grid {
  const slower = grid.period * 2;
  if (60 / slower < MIN_BPM || (60 / slower < 80 && hatsPerBeat(hits, slower) >= 3.5)) return grid;
  const share = [0, 0, 0, 0];
  let all = 0;
  let count = 0;
  for (const h of hits) {
    if (h.band !== "snare") continue;
    const n = Math.round((h.at - grid.phase) / grid.period);
    if (Math.abs(h.at - grid.phase - n * grid.period) > 0.03) continue;
    const w = h.strength ** 4;
    share[((n % 4) + 4) % 4] += w;
    all += w;
    if (w > 0.4) count++;
  }
  const top = share.indexOf(Math.max(...share));
  return count >= 6 && share[top] >= all * 0.6 ? { period: slower, phase: grid.phase + top * grid.period } : grid;
}

/** Ellis' dynamic programming: the chain of beats that collects the most onsets at an even pace */
function followBeats(onsets: Float32Array, hits: Hit[], period: number): number[] {
  const n = onsets.length;
  const score = new Float64Array(n);
  const link = new Int32Array(n).fill(-1);
  const near = Math.round(period * 0.6);
  const far = Math.round(period * 1.45);
  const penalty = new Float64Array(far + 1);
  // Songs cut for a video jump: a jump costs as much as missing one or two strong drums, no more
  for (let d = near; d <= far; d++) penalty[d] = Math.min(3, 60 * Math.log(d / period) ** 2);
  const ref = quantile(onsets, 0.98) || 1;
  const pull = Float32Array.from(onsets, (v) => v / ref);
  for (const h of hits) {
    if (h.band === "hat") continue;
    // The spectrum peaks a little after the attack
    const f = Math.round((h.at + 0.008) / FRAME_SEC);
    for (let d = -1; d <= 1; d++) if (f + d >= 0 && f + d < n) pull[f + d] += h.strength ** 2 / (d ? 2 : 1);
  }
  // A quiet part has its own loud and soft drums: the loud ones of every few seconds count 2
  const block = 200;
  const levels: number[] = [];
  for (let f = 0; f < n; f += block) levels.push(quantile(pull.subarray(Math.max(0, f - block / 2), f + block * 1.5), 0.97));
  const floor = 0.3 * Math.max(...levels);
  pull.forEach((v, f) => (pull[f] = (2 * v) / Math.max(floor, levels[Math.floor(f / block)], 1e-6)));
  for (let f = 0; f < n; f++) {
    let best = 0;
    for (let d = near; d <= far && d <= f; d++) {
      const v = score[f - d] - penalty[d];
      if (v > best) { best = v; link[f] = f - d; }
    }
    score[f] = pull[f] + best;
  }
  let end = n - 1;
  for (let f = Math.max(0, n - far); f < n; f++) if (score[f] > score[end]) end = f;
  const beats: number[] = [];
  for (let f = end; f >= 0; f = link[f]) beats.push(f);
  return beats.reverse();
}

/** How much drumming falls on these beats and halfway between them */
function caught(beats: number[], hits: Hit[]): number {
  let sum = 0;
  let i = 0;
  for (const h of hits) {
    while (i + 1 < beats.length && beats[i + 1] <= h.at) i++;
    const next = beats[i + 1] ?? beats[i];
    const off = Math.min(Math.abs(h.at - beats[i]), Math.abs(h.at - next), Math.abs(h.at - (beats[i] + next) / 2));
    sum += PULL[h.band] * h.strength * Math.max(0, 1 - off / 0.03);
  }
  return sum;
}

/** Followed beats moved onto the hits next to them; the others keep the average offset */
function snapBeats(frames: number[], hits: Hit[]): number[] {
  let i = 0;
  const offsets: number[] = [];
  const snapped = frames.map((f) => {
    const at = f * FRAME_SEC;
    while (i < hits.length && hits[i].at < at - 0.04) i++;
    let best: Hit | null = null;
    let bestScore = 0;
    for (let j = i; j < hits.length && hits[j].at <= at + 0.05; j++) {
      const score = PULL[hits[j].band] * hits[j].strength * (1 - Math.abs(hits[j].at - at - 0.008) * 12);
      if (score > bestScore) { bestScore = score; best = hits[j]; }
    }
    if (best) offsets.push(best.at - at);
    return best ? best.at : null;
  });
  const offset = quantile(offsets, 0.5);
  return snapped.map((t, k) => t ?? frames[k] * FRAME_SEC + offset);
}

/* ------------------------------------------------------------------ bars, sections, drops */

interface BeatFeatures {
  low: number;
  loud: number;
  high: number;
  chroma: number[];
}

function beatFeatures(spec: Spectrum, beats: number[]): BeatFeatures[] {
  return beats.map((at, i) => {
    const next = i + 1 < beats.length ? beats[i + 1] : at + (at - (beats[i - 1] ?? at - 0.5));
    const from = Math.max(0, Math.round(at / FRAME_SEC));
    const to = Math.max(from + 1, Math.min(spec.frames, Math.round(next / FRAME_SEC)));
    const amp = (band: number) => Math.sqrt(mean(spec.power[band], from, to));
    const chroma = new Array<number>(12).fill(0);
    // Skip the attack: drums there would hide the chord
    for (let c = Math.ceil((from + (to - from) * 0.2) / CHROMA_EVERY); c * CHROMA_EVERY < to; c++) {
      for (let k = 0; k < 12; k++) chroma[k] += spec.chroma[c * 12 + k] ?? 0;
    }
    const length = Math.hypot(...chroma) || 1;
    return {
      low: amp(LOW),
      loud: amp(LOW) + amp(BODY) + amp(NOISE) + amp(HAT),
      high: amp(NOISE) + amp(HAT),
      chroma: chroma.map((v) => v / length),
    };
  });
}

/** Which beats open a bar: where the kick is strong, the harmony changes and no snare falls */
function findBars(beats: number[], features: BeatFeatures[], hits: Hit[]): { meter: number; first: number } {
  const kick = new Float64Array(beats.length);
  const snare = new Float64Array(beats.length);
  let i = 0;
  for (const h of hits) {
    if (h.band === "hat") continue;
    while (i + 1 < beats.length && Math.abs(beats[i + 1] - h.at) <= Math.abs(beats[i] - h.at)) i++;
    if (Math.abs(beats[i] - h.at) >= 0.06) continue;
    if (h.band === "kick") kick[i] = Math.max(kick[i], h.strength);
    else snare[i] = Math.max(snare[i], h.strength ** 4);
  }
  const lowRef = quantile(features.map((f) => f.low), 0.95) || 1;
  // Two beats against the two before: a melody changes with every beat, a chord does not
  const change = features.map((_, k) => {
    if (k < 2 || k + 1 >= features.length) return 0;
    const two = (at: number) => features[at].chroma.map((v, c) => v + features[at + 1].chroma[c]);
    const before = two(k - 2);
    const after = two(k);
    return 1 - after.reduce((sum, v, c) => sum + v * before[c], 0) / (Math.hypot(...before) * Math.hypot(...after) || 1);
  });
  const changeRef = Math.max(0.05, quantile(change, 0.95));
  const accent = features.map((f, k) => kick[k] - snare[k] + 0.3 * Math.min(1, f.low / lowRef) + 1.5 * Math.min(1, change[k] / changeRef));
  const overall = mean(accent, 0, accent.length);
  const phase = (meter: number) => {
    let first = 0;
    let top = -Infinity;
    for (let p = 0; p < meter && p < beats.length; p++) {
      let sum = 0;
      let count = 0;
      for (let k = p; k < beats.length; k += meter, count++) sum += accent[k];
      // A song usually opens on a one
      const value = sum / count + (p === 0 ? 0.03 : 0);
      if (value > top) { top = value; first = p; }
    }
    return { meter, first, contrast: top - overall };
  };
  const four = phase(4);
  const three = phase(3);
  return three.contrast > four.contrast * 1.5 + 0.15 ? three : four;
}

function findSections(downbeats: number[], spec: Spectrum, duration: number): { startUs: number; endUs: number; energy: number }[] {
  const edges = [0, ...downbeats.filter((t) => t > 0.5 && t < duration - 0.5), duration];
  const bars = edges.slice(0, -1).map((from, i) => {
    const a = Math.round(from / FRAME_SEC);
    const b = Math.max(a + 1, Math.round(edges[i + 1] / FRAME_SEC));
    return spec.power.map((p) => Math.sqrt(mean(p, a, b)));
  });
  const refs = [0, 1, 2, 3].map((band) => quantile(bars.map((b) => b[band]), 0.95) || 1);
  const shape = (from: number, to: number) =>
    refs.map((ref, band) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += bars[i][band] / ref;
      return sum / (to - from);
    });
  const novelty = bars.map((_, i) => {
    if (i < 2 || i > bars.length - 2) return 0;
    const before = shape(Math.max(0, i - 4), i);
    const after = shape(i, Math.min(bars.length, i + 4));
    // The bar right at the edge counts too, so a change is placed on its own bar line
    const last = shape(i - 1, i);
    const first = shape(i, i + 1);
    return before.reduce((sum, v, k) => sum + Math.abs(after[k] - v) + 0.5 * Math.abs(first[k] - last[k]), 0) / 4;
  });
  const cuts: number[] = [];
  const order = novelty.map((_, i) => i).filter((i) => novelty[i] > 0.18).sort((a, b) => novelty[b] - novelty[a] || a - b);
  for (const i of order) if (cuts.every((c) => Math.abs(c - i) >= 4)) cuts.push(i);
  const bounds = [0, ...cuts.sort((a, b) => a - b), bars.length];
  const levels = bounds.slice(0, -1).map((from, i) => shape(from, bounds[i + 1]).reduce((a, b) => a + b, 0));
  const top = Math.max(...levels, 1e-9);
  return levels.map((level, i) => ({
    startUs: Math.round(edges[bounds[i]] * 1e6),
    endUs: Math.round(edges[bounds[i + 1]] * 1e6),
    energy: Math.round(Math.min(1, level / top) * 1000) / 1000,
  }));
}

/** Moments where loudness and bass jump after a quieter stretch; between beats only when the tempo wanders */
function findDrops(spec: Spectrum, beats: number[], downbeats: number[], hits: Hit[], steady: boolean): number[] {
  // Amplitude per frame, bass counted twice over
  const sums = new Float64Array(spec.frames + 1);
  for (let f = 0; f < spec.frames; f++) {
    const low = Math.sqrt(spec.power[LOW][f]);
    let loud = 0;
    for (const p of spec.power) loud += Math.sqrt(p[f]);
    sums[f + 1] = sums[f] + loud + low;
  }
  const level = (from: number, to: number) => {
    const a = clamp(Math.round(from / FRAME_SEC), 0, spec.frames);
    const b = clamp(Math.round(to / FRAME_SEC), 0, spec.frames);
    return b > a ? (sums[b] - sums[a]) / (b - a) : 0;
  };
  const seconds = [];
  for (let t = 0; t < spec.frames * FRAME_SEC; t++) seconds.push(level(t, t + 1));
  const ref = quantile(seconds, 0.95) || 1;
  const onDownbeat = new Set(downbeats);
  const strong = steady ? [] : hits.filter((h) => h.band === "kick" && h.strength > 0.6).map((h) => h.at);
  const candidates = [...new Set([...beats, ...strong])]
    .filter((t) => t > 2)
    .map((t) => {
      const after = level(t, t + 3);
      // A short break just before counts as the quiet stretch too
      const long = (after - Math.min(level(t - 6, t), level(t - 2, t))) / ref;
      // The short terms pin the jump to its own beat
      const short = (level(t, t + 0.4) - level(t - 0.4, t)) / ref;
      const bonus = onDownbeat.has(t) ? 1.08 : 1;
      return { t, jump: long, score: (long + 0.5 * Math.max(0, short)) * bonus };
    })
    .filter((c) => c.jump > 0.12)
    .sort((a, b) => b.score - a.score || a.t - b.t);
  const drops: number[] = [];
  for (const c of candidates) {
    if (drops.length >= 6) break;
    if (drops.some((d) => Math.abs(d - c.t) < 8)) continue;
    // A kick next to a beat is that beat
    const beat = beats.find((t) => Math.abs(t - c.t) < 0.06);
    drops.push(beat ?? c.t);
  }
  return drops;
}

/* ------------------------------------------------------------------ curves */

/** Envelopes for effects: 10 ms values, 5 ms attack, 80 ms release, scaled by the 98th percentile */
function makeCurves(x: Float32Array): MusicCurves {
  const step = RATE / 100;
  const count = Math.ceil(x.length / step);
  const block = new Float64Array(4096);
  const attack = Math.exp(-1 / (0.005 * RATE));
  const release = Math.exp(-1 / (0.08 * RATE));
  const curve = (filters: Biquad[]) => {
    const raw = new Float32Array(count);
    const states = filters.map(() => new Float64Array(4));
    let env = 0;
    let slot = 0;
    let edge = step;
    for (let from = 0; from < x.length; from += block.length) {
      const n = Math.min(block.length, x.length - from);
      for (let i = 0; i < n; i++) block[i] = x[from + i];
      for (let f = 0; f < filters.length; f++) runBiquad(block, n, filters[f], states[f]);
      for (let i = 0; i < n; i++) {
        const a = Math.abs(block[i]);
        env = a + (env - a) * (a > env ? attack : release);
        // A tail that decays for ever ends up in denormals, which are very slow
        if (env < 1e-9) env = 0;
        if (from + i >= edge) { slot++; edge += step; }
        if (env > raw[slot]) raw[slot] = env;
      }
    }
    // Under -60 dB there is nothing to follow, so silence stays flat
    const top = Math.max(quantile(raw, 0.98), 0.001);
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = Math.round(Math.min(1, raw[i] / top) * 255);
    return out;
  };
  return {
    stepMs: 10,
    loud: curve([]),
    low: curve([biquad("low", 150), biquad("high", 30)]),
    mid: curve([biquad("high", 300), biquad("low", 4000)]),
    high: curve([biquad("high", 6000)]),
  };
}

/* ------------------------------------------------------------------ the map */

/** Analyse mono samples. Stereo callers average the channels first. */
export function analyzeMusic(samples: Float32Array, sampleRate: number): MusicMap {
  if (!(sampleRate >= 3000)) throw new Error(`Unusable sample rate: ${sampleRate}`);
  const x = resample(sanitize(samples), sampleRate);
  const duration = samples.length / sampleRate;
  const map: MusicMap = {
    bpm: 0,
    steady: false,
    beatsUs: [],
    downbeatsUs: [],
    hits: [],
    sections: [],
    dropsUs: [],
    curves: makeCurves(x),
  };

  // Level by the loud parts, not by a single click, so quiet and loud recordings read alike
  const blocks = [];
  for (let i = 0; i < x.length; i += 512) {
    let top = 0;
    for (let j = i; j < Math.min(x.length, i + 512); j++) top = Math.max(top, Math.abs(x[j]));
    blocks.push(top);
  }
  const peak = quantile(blocks, 0.995) || quantile(blocks, 1);
  if (peak < 1e-4) return map;

  const spec = analyseSpectrum(x, 1 / peak);
  const hits = findHits(x, spec);
  const us = (t: number) => Math.round(t * 1e6);
  map.hits = hits.map((h) => ({ atUs: us(h.at), band: h.band, strength: Math.round(h.strength * 1000) / 1000 }));

  const onsets = onsetCurve(spec);
  const rough = hits.length >= 4 && duration >= 3 ? beatPeriod(spec, hits) * FRAME_SEC : 0;
  const period = rough > 0 ? fixOctave(rough, hits) / FRAME_SEC : 0;
  let beats: number[] = [];
  if (period > 0) {
    let audibleFrom = 0;
    let audibleTo = blocks.length - 1;
    while (audibleFrom < audibleTo && blocks[audibleFrom] < peak * 0.01) audibleFrom++;
    while (audibleTo > audibleFrom && blocks[audibleTo] < peak * 0.01) audibleTo--;
    const from = (audibleFrom * 512) / RATE - 0.04;
    const to = ((audibleTo + 1) * 512) / RATE;

    const fitted = fitGrid(hits, period * FRAME_SEC);
    const beatsOf = (grid: Grid) => {
      const list: number[] = [];
      for (let n = Math.ceil((from - grid.phase) / grid.period); ; n++) {
        const t = grid.phase + n * grid.period;
        if (t >= Math.min(to, duration - 0.02)) return list;
        if (t > -0.02) list.push(Math.max(0, t));
      }
    };
    // One tempo is right when beats that are free to move catch hardly more of the drums
    const free = followBeats(onsets, hits, period);
    if (fitted && caught(beatsOf(fitted), hits) >= 0.85 * caught(free.map((f) => f * FRAME_SEC), hits)) {
      const grid = slowDown(fitted, hits);
      map.steady = true;
      map.bpm = Math.round((60 / grid.period) * 1000) / 1000;
      beats = beatsOf(grid);
    } else {
      beats = snapBeats(free, hits).filter((t, i, all) => t >= from && t < to && (i === 0 || t > all[i - 1]));
      const gaps = beats.slice(1).map((t, i) => t - beats[i]);
      map.bpm = gaps.length ? Math.round((60 / quantile(gaps, 0.5)) * 1000) / 1000 : 0;
    }
  }

  let downbeats: number[] = [];
  if (beats.length) {
    const { meter, first } = findBars(beats, beatFeatures(spec, beats), hits);
    downbeats = beats.filter((_, i) => i >= first && (i - first) % meter === 0);
  }
  map.beatsUs = beats.map(us);
  map.downbeatsUs = downbeats.map(us);
  map.sections = findSections(downbeats, spec, duration);
  map.dropsUs = findDrops(spec, beats, downbeats, hits, map.steady).map(us);
  return map;
}
