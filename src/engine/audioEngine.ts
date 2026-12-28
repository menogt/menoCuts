import { CARVE, dbToGain, duckAt, duckPoints, type VoiceSpan } from "./voiceDuck";
import { limitPeaks } from "./limiter";
import { analyzeMusic, type MusicMap } from "./musicMap";
import { packMusic } from "./musicFollow";
import {
  US_PER_SEC,
  type AudioSegment,
  type AudioTrackSettings,
  type AudioVoiceEffect,
  type BeatMap,
  type SfxKind,
} from "./types";

/**
 * Clean-room Multi-Clip Web Audio DSP Graph + Beat Detector + Procedural SFX Library.
 * Supports independent trimmable/splittable AudioSegments with live per-clip
 * Fade In/Out, Speed, Pitch, Stereo Pan, Noise Reduction, 3-Band EQ, and 8 Voice FX.
 */

/** Finished sound at 48 kHz and where it starts in the mix */
export interface PlacedSound {
  startSec: number;
  buffer: AudioBuffer;
}

export interface SfxCatalogItem {
  kind: SfxKind;
  name: string;
  category: string;
  durationSec: number;
  description: string;
}

export const SFX_CATALOG: SfxCatalogItem[] = [
  { kind: "whoosh", name: "Cinema Whoosh", category: "Transition", durationSec: 0.9, description: "Sweeping filtered air transition" },
  { kind: "riser", name: "Tension Riser", category: "Build", durationSec: 2.2, description: "Ascending pitch build into a drop" },
  { kind: "impact", name: "Sub Cinema Boom", category: "Impact", durationSec: 1.5, description: "Deep 50 Hz punch hit with tail" },
  { kind: "pop", name: "UI Bubble Pop", category: "UI", durationSec: 0.35, description: "Crisp pop for captions & stickers" },
  { kind: "glitch", name: "Digital Glitch", category: "Tech", durationSec: 0.6, description: "Stuttered bit-burst static hit" },
  { kind: "shutter", name: "Camera Shutter", category: "Camera", durationSec: 0.4, description: "Mechanical DSLR click for freeze frames" },
  { kind: "ding", name: "Studio Bell Ding", category: "UI", durationSec: 1.1, description: "Clean harmonic accent chime" },
  { kind: "vinyl-stop", name: "Tape Brake Stop", category: "Retro", durationSec: 1.0, description: "Turntable power-down pitch drop" },
  { kind: "click", name: "Mouse Click", category: "UI", durationSec: 0.14, description: "Short click for buttons and pointers" },
  { kind: "typing", name: "Keyboard Typing", category: "UI", durationSec: 2.4, description: "Soft keys, uneven like a person. Trim it to the text" },
];

export const VOICE_EFFECT_OPTIONS: Array<{
  id: AudioVoiceEffect;
  label: string;
  desc: string;
}> = [
  { id: "none", label: "Original", desc: "Natural unprocessed sound" },
  { id: "chipmunk", label: "Chipmunk", desc: "+7 semitones bright vocal" },
  { id: "deep", label: "Deep Voice", desc: "-5 semitones heavy bass" },
  { id: "radio", label: "Lo-Fi Radio", desc: "Bandpass AM broadcast tone" },
  { id: "megaphone", label: "Megaphone", desc: "Focused horn midrange grit" },
  { id: "echo", label: "Echo Hall", desc: "Slapback delay ambience" },
  { id: "robot", label: "Robot Mod", desc: "Ring-modulated metallic synth" },
  { id: "vinyl", label: "Vinyl Warm", desc: "Soft high-cut analog warmth" },
];

/** Synthesize crisp procedural CapCut-style Sound Effects into real AudioBuffers */
export function synthesizeSfxBuffer(ctx: BaseAudioContext, kind: SfxKind): AudioBuffer {
  const sr = ctx.sampleRate || 44100;
  const spec = SFX_CATALOG.find((s) => s.kind === kind) ?? SFX_CATALOG[0];
  const len = Math.max(1024, Math.floor(sr * spec.durationSec));
  const buf = ctx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);

  let lp = 0;
  let lp2 = 0;
  let phase = 0;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const u = i / len;
    const hash = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
    const noise = (hash - Math.floor(hash)) * 2 - 1;
    let sL = 0;
    let sR = 0;

    if (kind === "whoosh") {
      const env = Math.sin(Math.PI * u) * Math.pow(1 - Math.abs(u - 0.45), 1.4);
      const cutoff = 0.04 + 0.32 * Math.sin(Math.PI * u);
      lp += cutoff * (noise - lp);
      lp2 += cutoff * (lp - lp2);
      const pan = Math.sin((u - 0.5) * Math.PI);
      sL = lp2 * env * (0.9 - pan * 0.35) * 1.4;
      sR = lp2 * env * (0.9 + pan * 0.35) * 1.4;
    } else if (kind === "riser") {
      const freq = 90 + Math.pow(u, 2.3) * 1450;
      phase += (2 * Math.PI * freq) / sr;
      const env = Math.pow(u, 1.8) * (u > 0.94 ? (1 - u) / 0.06 : 1);
      const saw = ((phase / Math.PI) % 2) - 1;
      lp += (0.04 + 0.3 * u) * (noise * 0.45 + saw * 0.55 - lp);
      sL = lp * env * 0.95;
      sR = (lp * 0.9 + Math.sin(phase * 1.005) * 0.15) * env * 0.95;
    } else if (kind === "impact") {
      const env = Math.exp(-t * 3.1);
      const freq = 38 + 130 * Math.exp(-t * 16);
      phase += (2 * Math.PI * freq) / sr;
      const crack = noise * Math.exp(-t * 28) * 0.45;
      const body = Math.sin(phase) * env * 0.95;
      sL = Math.tanh((body + crack) * 1.25);
      sR = Math.tanh((body + crack * 0.85) * 1.25);
    } else if (kind === "pop") {
      const env = Math.exp(-t * 22);
      const freq = 260 + 620 * Math.min(1, t * 18);
      phase += (2 * Math.PI * freq) / sr;
      const val = Math.sin(phase) * env * 0.92;
      sL = val;
      sR = val;
    } else if (kind === "glitch") {
      const gate = Math.sin(t * 95) > -0.15 ? 1 : 0.1;
      const stepFreq = 180 + (Math.floor(t * 24) % 5) * 320;
      const sq = Math.sin(2 * Math.PI * stepFreq * t) > 0 ? 0.55 : -0.55;
      const env = Math.exp(-t * 4.5) * gate;
      sL = (sq * 0.55 + noise * 0.45) * env;
      sR = (sq * 0.4 + noise * 0.6) * env;
    } else if (kind === "shutter") {
      const click1 = Math.exp(-Math.pow((t - 0.02) / 0.012, 2));
      const click2 = Math.exp(-Math.pow((t - 0.095) / 0.015, 2)) * 0.72;
      const val = (noise * 0.75 + Math.sin(2 * Math.PI * 1900 * t) * 0.25) * (click1 + click2);
      sL = val;
      sR = val * 0.95;
    } else if (kind === "ding") {
      const env = Math.exp(-t * 3.8);
      const val =
        (Math.sin(2 * Math.PI * 1046.5 * t) * 0.65 +
          Math.sin(2 * Math.PI * 2093 * t) * 0.28 +
          Math.sin(2 * Math.PI * 3136 * t) * 0.12) *
        env;
      sL = val;
      sR = val;
    } else if (kind === "click" || kind === "typing") {
      // Keys fall about 13 times a second, never quite evenly or equally loud
      const slot = kind === "click" ? 0 : Math.floor(t * 13);
      const wobble = Math.abs(Math.sin(slot * 91.7 + 1.3));
      const since = kind === "click" ? t - 0.004 : t - (slot + wobble * 0.45) / 13;
      const down = since > 0 ? Math.exp(-since * 420) : 0;
      const up = since > 0.045 ? Math.exp(-(since - 0.045) * 520) * 0.45 : 0;
      const loud = kind === "click" ? 0.85 : 0.3 + 0.35 * wobble;
      const val = ((noise * 0.6 + Math.sin(2 * Math.PI * (1500 + wobble * 900) * t) * 0.4) * (down + up) + Math.sin(2 * Math.PI * 190 * t) * down * 0.5) * loud;
      sL = val;
      sR = val * 0.92;
    } else {
      // vinyl-stop
      const freq = Math.max(18, 420 * Math.pow(1 - u, 2.2));
      phase += (2 * Math.PI * freq) / sr;
      const env = Math.pow(1 - u, 0.7);
      const val = (Math.sin(phase) * 0.65 + Math.sin(phase * 1.5) * 0.25 + noise * 0.08) * env;
      sL = val;
      sR = val;
    }

    L[i] = Math.max(-1, Math.min(1, sL));
    R[i] = Math.max(-1, Math.min(1, sR));
  }
  return buf;
}

/**
 * Synthesize a punchy 12-second 124 BPM electronic demo track into a real AudioBuffer
 * with a crisp intro, rhythmic build, and unmistakable beat drops at 3.87s and 7.74s.
 */
export function synthesizeDemoTrack(ctx: BaseAudioContext): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const durationSec = 12;
  const length = Math.floor(sampleRate * durationSec);
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  const bpm = 124;
  const beatDur = 60 / bpm;
  const bassNotes = [55, 55, 65.41, 49.0];

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const beatFloat = t / beatDur;
    const beatIdx = Math.floor(beatFloat);
    const beatPhase = beatFloat - beatIdx;
    const barIdx = Math.floor(beatIdx / 4);
    const inDrop = barIdx >= 2;

    const kickEnv = Math.exp(-beatPhase * 15);
    const kickFreq = 46 + 115 * Math.exp(-beatPhase * 28);
    const kick =
      Math.sin(2 * Math.PI * kickFreq * beatPhase * beatDur) * kickEnv * (inDrop ? 0.62 : 0.34);

    let snare = 0;
    if (inDrop && beatIdx % 2 === 1) {
      const sEnv = Math.exp(-beatPhase * 22);
      const pseudoNoise = Math.sin(i * 12.9898) * 43758.5453;
      const white = (pseudoNoise - Math.floor(pseudoNoise)) * 2 - 1;
      snare = white * sEnv * 0.22;
    }

    const eighthPhase = (beatFloat * 2) % 1;
    const hatEnv = Math.exp(-eighthPhase * 42);
    const hatHash = Math.sin(i * 78.233) * 19341.123;
    const hat = ((hatHash - Math.floor(hatHash)) * 2 - 1) * hatEnv * (inDrop ? 0.09 : 0.045);

    const rootFreq = bassNotes[barIdx % bassNotes.length];
    const bassEnv = 0.5 + 0.5 * Math.exp(-beatPhase * 5);
    const bass =
      (Math.sin(2 * Math.PI * rootFreq * t) * 0.65 +
        Math.sin(2 * Math.PI * rootFreq * 2 * t) * 0.22) *
      bassEnv *
      (inDrop ? 0.32 : 0.18);

    const padFreq = rootFreq * 4;
    const padL =
      (Math.sin(2 * Math.PI * padFreq * t) + 0.5 * Math.sin(2 * Math.PI * padFreq * 1.2 * t)) *
      0.08 *
      (inDrop ? 1.15 : 0.7);
    const padR =
      (Math.sin(2 * Math.PI * padFreq * 1.003 * t) +
        0.5 * Math.sin(2 * Math.PI * padFreq * 1.5 * t)) *
      0.08 *
      (inDrop ? 1.15 : 0.7);

    left[i] = Math.tanh(kick + snare + hat + bass + padL);
    right[i] = Math.tanh(kick + snare * 0.92 + hat * 1.1 + bass + padR);
  }

  return buffer;
}

const PEAKS = 160;
const ENERGY_STEPS = 64;
/** Shorter sounds are effects, not songs */
export const MIN_SONG_SEC = 2.5;

/** What the music map is made from: both channels in one */
export function monoOf(buffer: AudioBuffer): Float32Array {
  const [a, b] = [buffer.getChannelData(0), buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null];
  if (!b) return a;
  const mono = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) mono[i] = (a[i] + b[i]) / 2;
  return mono;
}

/** The beat map of a sound. `found` is its music map, or null for a short sound */
export function beatMapOf(mono: Float32Array, found: MusicMap | null, gear: 1 | 2 | 4 = 1): BeatMap {
  const step = Math.max(1, Math.floor(mono.length / PEAKS));
  const peaks = Array.from({ length: PEAKS }, (_, i) => {
    let top = 0;
    for (let j = i * step; j < Math.min(mono.length, (i + 1) * step); j += Math.max(1, Math.min(8, step >> 2))) top = Math.max(top, Math.abs(mono[j]));
    return top;
  });
  const loudest = Math.max(1e-4, ...peaks);
  const waveformPeaks = peaks.map((v) => Math.min(1, v / loudest));
  if (!found) return { bpm: 120, beatsUs: [0], downbeatsUs: [0], dropUs: 0, energyCurve: waveformPeaks.slice(0, ENERGY_STEPS), waveformPeaks, gear };
  const { loud } = found.curves;
  const energyCurve = Array.from({ length: ENERGY_STEPS }, (_, i) => {
    const part = loud.subarray(Math.floor((i / ENERGY_STEPS) * loud.length), Math.max(1, Math.floor(((i + 1) / ENERGY_STEPS) * loud.length)));
    return part.length ? Math.round((part.reduce((sum, v) => sum + v, 0) / part.length / 255) * 1000) / 1000 : 0;
  });
  return {
    bpm: found.bpm, beatsUs: found.beatsUs, downbeatsUs: found.downbeatsUs, dropUs: found.dropsUs[0] ?? 0,
    energyCurve, waveformPeaks, gear, music: packMusic(found),
  };
}

/** Beats, drums and loudness of a sound, worked out on the spot. A whole song belongs in songAnalysis.ts, which does not block the page */
export function analyzeAudioBeats(buffer: AudioBuffer, gear: 1 | 2 | 4 = 1): BeatMap {
  const mono = monoOf(buffer);
  return beatMapOf(mono, buffer.duration < MIN_SONG_SEC ? null : analyzeMusic(mono, buffer.sampleRate), gear);
}

/** Compute smooth decaying beat impulse [0..1] at the current playhead time */
export function computeBeatPulse(timeUs: number, beatMap: BeatMap | null): number {
  if (!beatMap || beatMap.beatsUs.length === 0) return 0;
  const list =
    beatMap.gear === 4
      ? beatMap.downbeatsUs
      : beatMap.gear === 2
        ? beatMap.beatsUs.filter((_, i) => i % 2 === 0)
        : beatMap.beatsUs;

  let lo = 0;
  let hi = list.length - 1;
  let prevBeat = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] <= timeUs) {
      prevBeat = list[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (prevBeat < 0) return 0;
  const dtSec = (timeUs - prevBeat) / US_PER_SEC;
  if (dtSec > 0.35) return 0;
  return Math.exp(-dtSec * 12.0);
}

interface ActiveVoiceChain {
  segmentId: string;
  materialId: string;
  voiceEffect: AudioVoiceEffect;
  source: AudioBufferSourceNode;
  hpFilter: BiquadFilterNode;
  lowEq: BiquadFilterNode;
  midEq: BiquadFilterNode;
  highEq: BiquadFilterNode;
  fxFilter: BiquadFilterNode;
  panner: StereoPannerNode;
  gain: GainNode;
  /** Room for a voice: a dent where the voice lives, and less of everything */
  carve: BiquadFilterNode;
  duck: GainNode;
  extraNodes: AudioNode[];
  startedAtCtxSec: number;
  startedAtTimelineUs: number;
  lastSpeed: number;
}

/** Does nothing until its two gains are moved */
function roomForVoice(ctx: BaseAudioContext): [BiquadFilterNode, GainNode] {
  const carve = ctx.createBiquadFilter();
  carve.type = "peaking";
  carve.frequency.value = CARVE.hz;
  carve.Q.value = CARVE.q;
  carve.gain.value = 0;
  return [carve, ctx.createGain()];
}

/**
 * Multi-Clip Real-Time Web Audio Engine:
 * Per-clip chain: BufferSource -> NoiseCut HP -> 3-Band EQ -> VoiceFX -> StereoPanner -> ClipGain
 * Master bus: Limiter Compressor -> MasterGain -> Speakers + MediaStream Export
 */
export class StudioAudioGraph {
  private ctx: AudioContext | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private level: GainNode | null = null;
  private masterGain: GainNode | null = null;

  private buffers = new Map<string, AudioBuffer>();
  private activeChains = new Map<string, ActiveVoiceChain>();

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -2;
      this.limiter.knee.value = 6;
      this.limiter.ratio.value = 12;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.12;

      this.masterGain = this.ctx.createGain();

      this.level = this.ctx.createGain();
      this.level.connect(this.limiter);
      this.limiter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  public registerBuffer(id: string, buf: AudioBuffer): void {
    this.buffers.set(id, buf);
  }

  public getBuffer(id: string): AudioBuffer | undefined {
    return this.buffers.get(id);
  }

  public dropBuffer(id: string): void {
    this.buffers.delete(id);
  }

  private disposeChain(chain: ActiveVoiceChain): void {
    try {
      chain.source.stop();
      chain.source.disconnect();
    } catch {
      // Ignore already-stopped source
    }
    for (const n of chain.extraNodes) {
      try {
        if ("stop" in n && typeof (n as OscillatorNode).stop === "function") {
          (n as OscillatorNode).stop();
        }
        n.disconnect();
      } catch {
        // Ignore
      }
    }
    try {
      chain.hpFilter.disconnect();
      chain.lowEq.disconnect();
      chain.midEq.disconnect();
      chain.highEq.disconnect();
      chain.fxFilter.disconnect();
      chain.panner.disconnect();
      chain.gain.disconnect();
      chain.carve.disconnect();
      chain.duck.disconnect();
    } catch {
      // Ignore
    }
  }

  private computePlaybackParams(seg: AudioSegment): { rate: number; detuneCents: number } {
    let extraSemitones = 0;
    if (seg.voiceEffect === "chipmunk") extraSemitones = 7;
    else if (seg.voiceEffect === "deep") extraSemitones = -5;
    const rate = Math.max(0.5, Math.min(2.0, seg.speed || 1));
    const detuneCents = (seg.pitchSemitones + extraSemitones) * 100;
    return { rate, detuneCents };
  }

  private startSegmentChain(
    seg: AudioSegment,
    playheadUs: number,
    masterSettings: AudioTrackSettings
  ): void {
    const buf = this.buffers.get(seg.materialId);
    if (!buf) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();

    const intoTargetUs = Math.max(0, playheadUs - seg.targetRange.startUs);
    const remainingTargetSec = Math.max(0.02, (seg.targetRange.durationUs - intoTargetUs) / US_PER_SEC);
    const { rate, detuneCents } = this.computePlaybackParams(seg);
    const sourceOffsetSec = Math.max(
      0,
      Math.min(buf.duration - 0.02, (seg.sourceRange.startUs + intoTargetUs * rate) / US_PER_SEC)
    );

    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.playbackRate.value = rate;
    if (source.detune) source.detune.value = detuneCents;

    const hpFilter = ctx.createBiquadFilter();
    hpFilter.type = "highpass";
    hpFilter.frequency.value = seg.noiseReduction ? 95 : 20;

    const lowEq = ctx.createBiquadFilter();
    lowEq.type = "lowshelf";
    lowEq.frequency.value = 180;
    lowEq.gain.value = seg.bassDb + masterSettings.bassDb + (seg.voiceEffect === "deep" ? 5 : 0);

    const midEq = ctx.createBiquadFilter();
    midEq.type = "peaking";
    midEq.frequency.value = 1100;
    midEq.Q.value = 0.9;
    midEq.gain.value = seg.midDb + masterSettings.midDb;

    const highEq = ctx.createBiquadFilter();
    highEq.type = "highshelf";
    highEq.frequency.value = 5500;
    highEq.gain.value =
      seg.trebleDb +
      masterSettings.trebleDb +
      (seg.noiseReduction ? -3 : 0) +
      (seg.voiceEffect === "vinyl" ? -7 : 0);

    const fxFilter = ctx.createBiquadFilter();
    if (seg.voiceEffect === "radio") {
      fxFilter.type = "bandpass";
      fxFilter.frequency.value = 1400;
      fxFilter.Q.value = 1.4;
    } else if (seg.voiceEffect === "megaphone") {
      fxFilter.type = "bandpass";
      fxFilter.frequency.value = 1750;
      fxFilter.Q.value = 2.6;
    } else if (seg.voiceEffect === "vinyl") {
      fxFilter.type = "lowpass";
      fxFilter.frequency.value = 4200;
    } else {
      fxFilter.type = "allpass";
    }

    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, seg.pan));

    const gain = ctx.createGain();
    gain.gain.value = 0;

    const extraNodes: AudioNode[] = [];
    source.connect(hpFilter);
    hpFilter.connect(lowEq);
    lowEq.connect(midEq);
    midEq.connect(highEq);
    highEq.connect(fxFilter);

    if (seg.voiceEffect === "echo") {
      const delay = ctx.createDelay(1.0);
      delay.delayTime.value = 0.24;
      const fb = ctx.createGain();
      fb.gain.value = 0.36;
      const wet = ctx.createGain();
      wet.gain.value = 0.45;
      fxFilter.connect(panner);
      fxFilter.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(wet);
      wet.connect(panner);
      extraNodes.push(delay, fb, wet);
    } else if (seg.voiceEffect === "robot") {
      const amGain = ctx.createGain();
      amGain.gain.value = 0.55;
      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 46;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 0.45;
      lfo.connect(lfoDepth);
      lfoDepth.connect(amGain.gain);
      lfo.start();
      fxFilter.connect(amGain);
      amGain.connect(panner);
      extraNodes.push(amGain, lfo, lfoDepth);
    } else {
      fxFilter.connect(panner);
    }

    panner.connect(gain);
    const [carve, duck] = roomForVoice(ctx);
    gain.connect(carve).connect(duck).connect(this.level!);

    const maxPlaySec = Math.max(0.02, Math.min(remainingTargetSec, (buf.duration - sourceOffsetSec) / rate));
    source.start(0, sourceOffsetSec, maxPlaySec * rate);

    const chain: ActiveVoiceChain = {
      segmentId: seg.id,
      materialId: seg.materialId,
      voiceEffect: seg.voiceEffect,
      source,
      hpFilter,
      lowEq,
      midEq,
      highEq,
      fxFilter,
      panner,
      gain,
      carve,
      duck,
      extraNodes,
      startedAtCtxSec: ctx.currentTime,
      startedAtTimelineUs: playheadUs,
      lastSpeed: rate,
    };
    this.activeChains.set(seg.id, chain);
  }

  /**
   * Synchronize all AudioSegments with the current timeline playhead.
   * Called each frame during playback so trimming, moving, splitting, fades, EQ, pan, and voice FX stay live.
   */
  public syncSegments(
    segments: AudioSegment[],
    playheadUs: number,
    isPlaying: boolean,
    trackMuted: boolean,
    masterSettings: AudioTrackSettings,
    voice: VoiceSpan[] = []
  ): void {
    if (!isPlaying || trackMuted || masterSettings.muted) {
      if (this.activeChains.size > 0) this.stop();
      return;
    }

    const ctx = this.ensureContext();
    if (ctx.state === "suspended") void ctx.resume();
    const now = ctx.currentTime;

    if (this.limiter && this.masterGain) {
      this.limiter.ratio.setTargetAtTime(masterSettings.limiterEnabled ? 12 : 1, now, 0.02);
      this.masterGain.gain.setTargetAtTime(1, now, 0.015);
      this.level!.gain.setTargetAtTime(dbToGain(masterSettings.gainDb ?? 0), now, 0.02);
    }

    const activeIds = new Set<string>();
    for (const seg of segments) {
      if (seg.muted) continue;
      const segEnd = seg.targetRange.startUs + seg.targetRange.durationUs;
      if (playheadUs < seg.targetRange.startUs || playheadUs >= segEnd) continue;

      activeIds.add(seg.id);
      let chain = this.activeChains.get(seg.id);
      const { rate, detuneCents } = this.computePlaybackParams(seg);

      // Restart chain if not active, voiceEffect topology changed, speed changed, or timeline jumped >280ms
      const expectedUs = chain
        ? chain.startedAtTimelineUs + (now - chain.startedAtCtxSec) * US_PER_SEC
        : -1;
      const driftUs = chain ? Math.abs(expectedUs - playheadUs) : Infinity;
      const needsRestart =
        !chain ||
        chain.materialId !== seg.materialId ||
        chain.voiceEffect !== seg.voiceEffect ||
        Math.abs(chain.lastSpeed - rate) > 0.01 ||
        driftUs > 280_000;

      if (needsRestart) {
        if (chain) {
          this.disposeChain(chain);
          this.activeChains.delete(seg.id);
        }
        this.startSegmentChain(seg, playheadUs, masterSettings);
        chain = this.activeChains.get(seg.id);
      }

      if (chain) {
        if (chain.source.detune) {
          chain.source.detune.setTargetAtTime(detuneCents, now, 0.02);
        }
        chain.hpFilter.frequency.setTargetAtTime(seg.noiseReduction ? 95 : 20, now, 0.02);
        chain.lowEq.gain.setTargetAtTime(
          seg.bassDb + masterSettings.bassDb + (seg.voiceEffect === "deep" ? 5 : 0),
          now,
          0.02
        );
        chain.midEq.gain.setTargetAtTime(seg.midDb + masterSettings.midDb, now, 0.02);
        chain.highEq.gain.setTargetAtTime(
          seg.trebleDb +
            masterSettings.trebleDb +
            (seg.noiseReduction ? -3 : 0) +
            (seg.voiceEffect === "vinyl" ? -7 : 0),
          now,
          0.02
        );
        chain.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, seg.pan)), now, 0.02);

        // Compute per-clip Fade In & Fade Out envelope
        const intoUs = playheadUs - seg.targetRange.startUs;
        const remUs = segEnd - playheadUs;
        let env = 1;
        if (seg.fadeInUs > 0 && intoUs < seg.fadeInUs) {
          env *= Math.max(0, intoUs / seg.fadeInUs);
        }
        if (seg.fadeOutUs > 0 && remUs < seg.fadeOutUs) {
          env *= Math.max(0, remUs / seg.fadeOutUs);
        }
        const gainVal = Math.max(0, Math.min(2, seg.volume * env));
        chain.gain.gain.setTargetAtTime(gainVal, now, 0.015);
        const down = seg.underVoiceDb ? duckAt(voice, playheadUs) : 0;
        chain.duck.gain.setTargetAtTime(dbToGain(-(seg.underVoiceDb ?? 0) * down), now, 0.02);
        chain.carve.gain.setTargetAtTime(CARVE.db * down, now, 0.02);
      }
    }

    // Stop any chains no longer under the playhead
    for (const [id, chain] of this.activeChains.entries()) {
      if (!activeIds.has(id)) {
        this.disposeChain(chain);
        this.activeChains.delete(id);
      }
    }
  }

  public stop(): void {
    for (const chain of this.activeChains.values()) {
      this.disposeChain(chain);
    }
    this.activeChains.clear();
  }

  public isPlaying(): boolean {
    return this.activeChains.size > 0;
  }

  /** Decoded songs are big, so they go when their project closes */
  public closeProject(): void {
    this.stop();
    this.buffers.clear();
  }

  /**
   * Render all AudioSegments with exact trim, fades, speed, pitch, pan, 3-band EQ,
   * Voice FX, noise reduction, and master limiter into a stereo 48 kHz AudioBuffer
   * (used by WebCodecs browser MP4 export and WAV encoding), with the video clips' own sound.
   */
  public async renderOfflineAudioBuffer(
    segments: AudioSegment[],
    totalDurationUs: number,
    trackMuted: boolean,
    masterSettings: AudioTrackSettings,
    clipSounds: PlacedSound[] = [],
    voice: VoiceSpan[] = []
  ): Promise<AudioBuffer> {
    const sampleRate = 48000;
    const durationSec = Math.max(0.5, totalDurationUs / US_PER_SEC);
    const totalSamples = Math.ceil(durationSec * sampleRate);
    const offCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

    const limiter = offCtx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 6;
    limiter.ratio.value = masterSettings.limiterEnabled ? 12 : 1;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.12;
    limiter.connect(offCtx.destination);
    // Once an overall level is set, the finished sound goes through limitPeaks instead. Older projects sound as they did
    const levelled = masterSettings.gainDb !== undefined;
    const level = offCtx.createGain();
    level.connect(levelled ? offCtx.destination : limiter);

    if (!trackMuted && !masterSettings.muted) {
      for (const seg of segments) {
        if (seg.muted) continue;
        const buf = this.buffers.get(seg.materialId);
        if (!buf) continue;

        const startSec = Math.max(0, seg.targetRange.startUs / US_PER_SEC);
        const durSec = Math.max(0.02, seg.targetRange.durationUs / US_PER_SEC);
        if (startSec >= durationSec) continue;

        const { rate, detuneCents } = this.computePlaybackParams(seg);
        const srcOffsetSec = Math.max(0, Math.min(buf.duration - 0.02, seg.sourceRange.startUs / US_PER_SEC));
        const maxSrcDur = Math.max(0.02, Math.min(durSec * rate, buf.duration - srcOffsetSec));

        const src = offCtx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;
        if (src.detune) src.detune.value = detuneCents;

        const hp = offCtx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = seg.noiseReduction ? 95 : 20;

        const lowEq = offCtx.createBiquadFilter();
        lowEq.type = "lowshelf";
        lowEq.frequency.value = 180;
        lowEq.gain.value = seg.bassDb + masterSettings.bassDb + (seg.voiceEffect === "deep" ? 5 : 0);

        const midEq = offCtx.createBiquadFilter();
        midEq.type = "peaking";
        midEq.frequency.value = 1100;
        midEq.Q.value = 0.9;
        midEq.gain.value = seg.midDb + masterSettings.midDb;

        const highEq = offCtx.createBiquadFilter();
        highEq.type = "highshelf";
        highEq.frequency.value = 5500;
        highEq.gain.value =
          seg.trebleDb +
          masterSettings.trebleDb +
          (seg.noiseReduction ? -3 : 0) +
          (seg.voiceEffect === "vinyl" ? -7 : 0);

        const fxFilter = offCtx.createBiquadFilter();
        if (seg.voiceEffect === "radio") {
          fxFilter.type = "bandpass";
          fxFilter.frequency.value = 1400;
          fxFilter.Q.value = 1.4;
        } else if (seg.voiceEffect === "megaphone") {
          fxFilter.type = "bandpass";
          fxFilter.frequency.value = 1750;
          fxFilter.Q.value = 2.6;
        } else if (seg.voiceEffect === "vinyl") {
          fxFilter.type = "lowpass";
          fxFilter.frequency.value = 4200;
        } else {
          fxFilter.type = "allpass";
        }

        const panner = offCtx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, seg.pan));

        const gain = offCtx.createGain();
        const peakVol = Math.max(0, Math.min(2, seg.volume));
        const fiSec = Math.min(durSec * 0.45, seg.fadeInUs / US_PER_SEC);
        const foSec = Math.min(durSec * 0.45, seg.fadeOutUs / US_PER_SEC);
        const endSec = Math.min(durationSec, startSec + durSec);

        if (fiSec > 0.005) {
          gain.gain.setValueAtTime(0, startSec);
          gain.gain.linearRampToValueAtTime(peakVol, startSec + fiSec);
        } else {
          gain.gain.setValueAtTime(peakVol, startSec);
        }
        if (foSec > 0.005 && endSec - foSec > startSec + fiSec) {
          gain.gain.setValueAtTime(peakVol, endSec - foSec);
          gain.gain.linearRampToValueAtTime(0, endSec);
        }

        src.connect(hp);
        hp.connect(lowEq);
        lowEq.connect(midEq);
        midEq.connect(highEq);
        highEq.connect(fxFilter);
        if (seg.voiceEffect === "echo") {
          const delay = offCtx.createDelay(1.0);
          delay.delayTime.value = 0.24;
          const fb = offCtx.createGain();
          fb.gain.value = 0.36;
          const wet = offCtx.createGain();
          wet.gain.value = 0.45;
          fxFilter.connect(panner);
          fxFilter.connect(delay);
          delay.connect(fb);
          fb.connect(delay);
          delay.connect(wet);
          wet.connect(panner);
        } else {
          fxFilter.connect(panner);
        }
        panner.connect(gain);
        if (seg.underVoiceDb && voice.length) {
          const [carve, duck] = roomForVoice(offCtx);
          const endUs = Math.min(totalDurationUs, seg.targetRange.startUs + seg.targetRange.durationUs);
          duckPoints(voice, Math.max(0, seg.targetRange.startUs), endUs).forEach((us, i) => {
            const down = duckAt(voice, us);
            const [amount, dent] = [dbToGain(-seg.underVoiceDb! * down), CARVE.db * down];
            if (i) {
              // Even steps in decibels sound even
              duck.gain.exponentialRampToValueAtTime(amount, us / US_PER_SEC);
              carve.gain.linearRampToValueAtTime(dent, us / US_PER_SEC);
            } else {
              duck.gain.setValueAtTime(amount, us / US_PER_SEC);
              carve.gain.setValueAtTime(dent, us / US_PER_SEC);
            }
          });
          gain.connect(carve).connect(duck).connect(level);
        } else gain.connect(level);

        src.start(startSec, srcOffsetSec, maxSrcDur);
      }
    }

    // As in the preview, the audio track's mute and EQ don't reach the clips. Only the limiter does
    for (const { startSec, buffer } of clipSounds) {
      const src = offCtx.createBufferSource();
      src.buffer = buffer;
      src.connect(level);
      src.start(startSec);
    }

    const mix = await offCtx.startRendering();
    if (levelled) {
      const channels = Array.from({ length: mix.numberOfChannels }, (_, c) => mix.getChannelData(c));
      const gain = masterSettings.gainDb ?? 0;
      if (masterSettings.limiterEnabled) limitPeaks(channels, sampleRate, gain);
      else if (gain) for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= dbToGain(gain);
    }
    return mix;
  }
}

/** Lossless 16-bit file for the local FFmpeg export */
export function encodeAudioBufferToWav(buffer: AudioBuffer): Blob {
  const numCh = Math.min(2, buffer.numberOfChannels);
  const sr = buffer.sampleRate;
  const len = buffer.length;
  const dataSize = len * numCh * 2;
  const ab = new ArrayBuffer(44 + dataSize);
  const view = new DataView(ab);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * numCh * 2, true);
  view.setUint16(32, numCh * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const ch0 = buffer.getChannelData(0);
  const ch1 = numCh > 1 ? buffer.getChannelData(1) : ch0;
  let offset = 44;
  for (let i = 0; i < len; i++) {
    const s0 = Math.max(-1, Math.min(1, ch0[i]));
    view.setInt16(offset, s0 < 0 ? s0 * 0x8000 : s0 * 0x7fff, true);
    offset += 2;
    if (numCh > 1) {
      const s1 = Math.max(-1, Math.min(1, ch1[i]));
      view.setInt16(offset, s1 < 0 ? s1 * 0x8000 : s1 * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([ab], { type: "audio/wav" });
}
