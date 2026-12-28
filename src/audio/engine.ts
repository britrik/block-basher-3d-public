/**
 * Mixing, voice management and shared resources. Everything here accepts any BaseAudioContext,
 * so the same graph renders in a live AudioContext and in an OfflineAudioContext for measurement.
 */
export type Ctx = BaseAudioContext;

export interface AudioLevels {
  sound: number;
  music: number;
}

export interface AudioRuntimeState {
  available: boolean;
  unlocked: boolean;
  /** The game has paused sound. */
  suspended: boolean;
  /** The context is suspended or interrupted by the system and needs a press to come back. */
  blocked: boolean;
  activeVoices: number;
}

export const clampLevel = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

export const disconnect = (node: AudioNode | undefined | null): void => {
  try { node?.disconnect(); } catch { /* Already disconnected. */ }
};

export const connect = (from: AudioNode, to: AudioNode | AudioParam): void => {
  try { from.connect(to as AudioNode); } catch { /* A partial implementation may refuse a connection. */ }
};

/** setValueAtTime that never throws. */
export const setAt = (p: AudioParam | undefined, value: number, time: number): void => {
  if (!p || !Number.isFinite(value)) return;
  try { p.setValueAtTime(value, time); } catch { /* Sound stays optional. */ }
};

export const rampAt = (p: AudioParam | undefined, value: number, time: number): void => {
  if (!p || !Number.isFinite(value)) return;
  try { p.linearRampToValueAtTime(value, time); } catch { /* Sound stays optional. */ }
};

/** Exponential ramp for pitch; values are kept clear of zero. */
export const expAt = (p: AudioParam | undefined, value: number, time: number): void => {
  if (!p || !Number.isFinite(value)) return;
  const safe = Math.max(1e-4, value);
  try {
    if (typeof p.exponentialRampToValueAtTime === 'function') p.exponentialRampToValueAtTime(safe, time);
    else p.linearRampToValueAtTime(safe, time);
  } catch { /* Sound stays optional. */ }
};

/**
 * Moves a long-lived parameter to a new value without letting its timeline grow:
 * cancel what is pending, pin the current value, then one ramp.
 */
export const retarget = (p: AudioParam | undefined, value: number, now: number, seconds: number): void => {
  if (!p || !Number.isFinite(value)) return;
  try {
    const current = Number.isFinite(p.value) ? p.value : value;
    if (typeof p.cancelScheduledValues === 'function') p.cancelScheduledValues(now);
    p.setValueAtTime(current, now);
    p.linearRampToValueAtTime(value, now + Math.max(0.005, seconds));
  } catch { /* Sound stays optional. */ }
};

/** Smoothly chases a value for control-rate updates; one pending event at most. */
export const chase = (p: AudioParam | undefined, value: number, now: number, timeConstant: number): void => {
  if (!p || !Number.isFinite(value)) return;
  try {
    if (typeof p.cancelScheduledValues === 'function') p.cancelScheduledValues(now);
    if (typeof p.setTargetAtTime === 'function') p.setTargetAtTime(value, now, timeConstant);
    else p.setValueAtTime(value, now);
  } catch { /* Sound stays optional. */ }
};

/** Deterministic variation, so a session never settles into an audible repeating random pattern. */
export class AudioRng {
  private value: number;

  constructor(seed = 0x9e3779b9) {
    this.value = (seed >>> 0) || 1;
  }

  next(): number {
    this.value ^= this.value << 13;
    this.value ^= this.value >>> 17;
    this.value ^= this.value << 5;
    return ((this.value >>> 0) & 0xfffffff) / 0x10000000;
  }

  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }

  int(n: number): number {
    return Math.min(n - 1, Math.floor(this.next() * n));
  }
}

// ---------------------------------------------------------------------------------------------
// Envelopes and curves. Built once and cached; each call copies with its own peak.

export interface EnvelopeShape {
  /** Share of the fast component, 0..1. */
  fast: number;
  /** Time constants of the fast and slow decays, seconds. */
  fastTau: number;
  slowTau: number;
  /** Attack time in seconds, linear. */
  attack: number;
}

const ENVELOPE_POINTS = 256;
const unitEnvelopes = new Map<string, Float32Array<ArrayBuffer>>();
const scaledEnvelopes = new WeakMap<Float32Array<ArrayBuffer>, Map<number, Float32Array<ArrayBuffer>>>();

/** A percussive gain curve that starts at 0, peaks after the attack and reaches exactly 0 at the end. */
export const unitEnvelope = (shape: EnvelopeShape, duration: number): Float32Array<ArrayBuffer> => {
  const key = `${shape.fast}|${shape.fastTau}|${shape.slowTau}|${shape.attack}|${duration}`;
  const cached = unitEnvelopes.get(key);
  if (cached) return cached;
  const points = duration > 1 ? ENVELOPE_POINTS * 4 : ENVELOPE_POINTS;
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i += 1) {
    const t = (i / (points - 1)) * duration;
    let value: number;
    if (t < shape.attack) {
      value = t / shape.attack;
    } else {
      const d = t - shape.attack;
      value = shape.fast * Math.exp(-d / shape.fastTau) + (1 - shape.fast) * Math.exp(-d / shape.slowTau);
    }
    // A short closing window guarantees a click-free end at exactly zero.
    const tail = 1 - (t / duration) ** 6;
    curve[i] = Math.max(0, value * tail);
  }
  curve[points - 1] = 0;
  unitEnvelopes.set(key, curve);
  return curve;
};

/** Returns a cached, perceptually quantised envelope curve for a peak level. */
export const envelopeCurve = (shape: EnvelopeShape, peak: number, duration: number): Float32Array<ArrayBuffer> => {
  const unit = unitEnvelope(shape, duration);
  const quantisedPeak = Math.max(0, Math.round(peak * 1024) / 1024);
  let byPeak = scaledEnvelopes.get(unit);
  if (!byPeak) {
    byPeak = new Map();
    scaledEnvelopes.set(unit, byPeak);
  }
  const cached = byPeak.get(quantisedPeak);
  if (cached) return cached;
  const curve = new Float32Array(unit.length);
  for (let i = 0; i < unit.length; i += 1) curve[i] = unit[i] * quantisedPeak;
  byPeak.set(quantisedPeak, curve);
  return curve;
};

/** Applies an envelope to a gain parameter from `time`, scaled to `peak`. */
export const envelope = (p: AudioParam, shape: EnvelopeShape, peak: number, time: number, duration: number): void => {
  const curve = envelopeCurve(shape, peak, duration);
  try {
    p.setValueAtTime(0, time);
    if (typeof p.setValueCurveAtTime === 'function') {
      p.setValueCurveAtTime(curve, time + 1e-4, duration);
    } else {
      p.linearRampToValueAtTime(peak, time + shape.attack);
      p.linearRampToValueAtTime(0, time + duration);
    }
  } catch {
    try { p.setValueAtTime(0, time + duration); } catch { /* Sound stays optional. */ }
  }
};

export const SHAPES = {
  /** Big soft drum: full at 4 ms, about 40% by 40 ms, gone at the end. */
  body: { fast: 0.55, fastTau: 0.022, slowTau: 0.075, attack: 0.004 },
  knock: { fast: 0.7, fastTau: 0.012, slowTau: 0.05, attack: 0.002 },
  grain: { fast: 0.8, fastTau: 0.008, slowTau: 0.03, attack: 0.002 },
  ring: { fast: 0.35, fastTau: 0.08, slowTau: 0.55, attack: 0.002 },
  gong: { fast: 0.55, fastTau: 0.12, slowTau: 1.5, attack: 0.004 },
  slam: { fast: 0.3, fastTau: 0.05, slowTau: 0.28, attack: 0.004 },
  soft: { fast: 0.2, fastTau: 0.05, slowTau: 0.16, attack: 0.012 },
} satisfies Record<string, EnvelopeShape>;

const DRIVE_MAX = 4.4;
let driveCurve: Float32Array<ArrayBuffer> | null = null;

/** One cached tanh curve; drive is set by the gain in front of it. */
export const getDriveCurve = (): Float32Array<ArrayBuffer> => {
  if (driveCurve) return driveCurve;
  const n = 4096;
  driveCurve = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;
    driveCurve[i] = Math.tanh(DRIVE_MAX * x);
  }
  return driveCurve;
};

/** Gain before the shared curve, and the make-up that keeps the peak unchanged, for a drive amount. */
export const driveGains = (drive: number): { input: number; output: number } => {
  const d = Math.max(0.2, Math.min(DRIVE_MAX, drive));
  return { input: d / DRIVE_MAX, output: 1 / Math.tanh(d) };
};

const CLIP_KNEE = 0.8;
const CLIP_CEILING = 0.965;
let clipCurve: Float32Array<ArrayBuffer> | null = null;

/** Linear to 0.8, then a smooth knee to the ceiling. Fed at half level, so it has 6 dB of headroom. */
const getClipCurve = (): Float32Array<ArrayBuffer> => {
  if (clipCurve) return clipCurve;
  const n = 8192;
  clipCurve = new Float32Array(n);
  const room = CLIP_CEILING - CLIP_KNEE;
  for (let i = 0; i < n; i += 1) {
    const u = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(u);
    const y = a <= CLIP_KNEE ? a : CLIP_KNEE + room * Math.tanh((a - CLIP_KNEE) / room);
    clipCurve[i] = Math.sign(u) * y;
  }
  return clipCurve;
};

// ---------------------------------------------------------------------------------------------
// Shared buffers, built once per context.

export interface Buffers {
  /** 2 s of white noise. */
  white: AudioBuffer;
  /** 2 s of softer, darker noise for gravel, dirt and rumble. */
  brown: AudioBuffer;
  /** 100 ms of silence, for unlocking on iOS. */
  silence: AudioBuffer;
}

const bufferCache = new WeakMap<object, Buffers | null>();

export const getBuffers = (context: Ctx): Buffers | null => {
  if (bufferCache.has(context)) return bufferCache.get(context) ?? null;
  let result: Buffers | null = null;
  try {
    const rate = context.sampleRate || 48_000;
    const length = Math.floor(rate * 2);
    const white = context.createBuffer(1, length, rate);
    const brown = context.createBuffer(1, length, rate);
    const silence = context.createBuffer(1, Math.floor(rate * 0.1), rate);
    const w = white.getChannelData(0);
    const b = brown.getChannelData(0);
    const rng = new AudioRng(0x51ab1e);
    let last = 0;
    let peak = 1e-6;
    for (let i = 0; i < length; i += 1) {
      const r = rng.next() * 2 - 1;
      w[i] = r;
      last = last * 0.985 + r * 0.15;
      b[i] = last;
      peak = Math.max(peak, Math.abs(last));
    }
    for (let i = 0; i < length; i += 1) b[i] /= peak;
    result = { white, brown, silence };
  } catch {
    result = null;
  }
  bufferCache.set(context, result);
  return result;
};

// ---------------------------------------------------------------------------------------------
// Voices: one voice is one sound event with all its layers, sharing one output and one panner.

/** Seconds of buffer, even from a partial implementation. */
export const bufferSeconds = (buffer: AudioBuffer | null | undefined): number =>
  buffer ? (Number.isFinite(buffer.duration) ? buffer.duration : buffer.length / (buffer.sampleRate || 48_000)) || 0 : 0;

export class Voice {
  readonly input: GainNode;
  private readonly out: AudioNode;
  private readonly nodes: AudioNode[] = [];
  private sources: AudioScheduledSourceNode[] = [];
  private endedCount = 0;
  endsAt: number;
  done = false;
  released = false;

  constructor(
    private readonly context: Ctx,
    private readonly owner: VoicePool,
    destination: AudioNode,
    pan: number,
    readonly startsAt: number,
    readonly loudness: number,
    private readonly decay: number,
    panTo?: { pan: number; at: number },
  ) {
    this.input = context.createGain();
    this.endsAt = startsAt;
    const creator = context as Ctx & { createStereoPanner?: () => StereoPannerNode };
    if ((pan !== 0 || panTo) && typeof creator.createStereoPanner === 'function') {
      const panner = creator.createStereoPanner();
      setAt(panner.pan, Math.max(-1, Math.min(1, pan)), startsAt);
      if (panTo) rampAt(panner.pan, Math.max(-1, Math.min(1, panTo.pan)), panTo.at);
      connect(this.input, panner);
      connect(panner, destination);
      this.out = panner;
    } else {
      connect(this.input, destination);
      this.out = this.input;
    }
  }

  /** Registers a node to disconnect when the voice finishes. */
  keep<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

    /** Starts a source and ties the voice's lifetime to it. */
  play(source: AudioScheduledSourceNode, start: number, stop: number, offset?: number): void {
    this.nodes.push(source);
    this.sources.push(source);
    this.endsAt = Math.max(this.endsAt, stop);
    source.onended = () => {
      this.endedCount += 1;
      if (this.endedCount >= this.sources.length) this.finish();
    };
    try {
      if (offset !== undefined) (source as AudioBufferSourceNode).start(start, offset);
      else source.start(start);
      source.stop(stop);
    } catch {
      this.endedCount += 1;
      if (this.endedCount >= this.sources.length) this.finish();
    }
  }

  /** Estimated loudness now, for quietest-first stealing. */
  level(now: number): number {
    const t = Math.max(0, now - this.startsAt);
    return this.loudness * Math.exp(-t / Math.max(0.02, this.decay));
  }

  /** Fades out in about 20 ms, then stops. Used when the voice is stolen. */
  release(now: number): void {
    if (this.released || this.done) return;
    this.released = true;
    retarget(this.input.gain, 0, now, 0.018);
    const stopAt = now + 0.025;
    for (const source of this.sources) {
      try { source.stop(stopAt); } catch { /* Already stopped. */ }
    }
    this.endsAt = Math.min(this.endsAt, stopAt);
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    for (const node of this.nodes) disconnect(node);
    disconnect(this.input);
    if (this.out !== this.input) disconnect(this.out);
    this.sources = [];
    this.owner.forget(this);
  }
}

/** At most `maxVoices` sounding at once; the quietest is faded out to make room. */
export class VoicePool {
  private readonly active: Voice[] = [];
  private readonly dying: Voice[] = [];

  constructor(
    private readonly context: Ctx,
    readonly maxVoices = 24,
  ) {}

  get count(): number {
    this.prune();
    return this.active.length;
  }

  /** Voices still connected, including ones fading after being stolen. */
  get live(): number {
    return this.active.length + this.dying.length;
  }

  begin(
    destination: AudioNode,
    options: { at: number; pan?: number; loudness: number; decay: number; panTo?: { pan: number; at: number } },
  ): Voice {
    this.prune();
    const now = this.context.currentTime;
    while (this.active.length >= this.maxVoices) this.stealQuietest(now);
    const voice = new Voice(this.context, this, destination, options.pan ?? 0, options.at, options.loudness, options.decay, options.panTo);
    this.active.push(voice);
    return voice;
  }

  /** Fallback for implementations that never fire onended. */
  prune(): void {
    const now = this.context.currentTime;
    for (let i = this.active.length - 1; i >= 0; i -= 1) {
      const voice = this.active[i];
      if (now > voice.endsAt + 0.25) voice.finish();
    }
    for (let i = this.dying.length - 1; i >= 0; i -= 1) {
      const voice = this.dying[i];
      if (now > voice.endsAt + 0.25) voice.finish();
    }
  }

  forget(voice: Voice): void {
    let index = this.active.indexOf(voice);
    if (index >= 0) this.active.splice(index, 1);
    index = this.dying.indexOf(voice);
    if (index >= 0) this.dying.splice(index, 1);
  }

  clear(): void {
    const now = this.context.currentTime;
    while (this.active.length > 0) {
      const voice = this.active[this.active.length - 1];
      voice.release(now);
      voice.finish();
    }
    while (this.dying.length > 0) this.dying[this.dying.length - 1].finish();
  }

  private stealQuietest(now: number): void {
    let victim = -1;
    let quietest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.active.length; i += 1) {
      const level = this.active[i].level(now);
      if (level < quietest) {
        quietest = level;
        victim = i;
      }
    }
    if (victim < 0) return;
    const [voice] = this.active.splice(victim, 1);
    voice.release(now);
    this.dying.push(voice);
  }
}

// ---------------------------------------------------------------------------------------------
// Mixer.

/**
 * sound ----------------------------\
 * music -> music duck ---------------> glue compressor -> limiter -> master -> soft clip -> out
 */
export class AudioBuses {
  readonly sound: GainNode;
  readonly music: GainNode;
  readonly musicDuck: GainNode;
  readonly glue: DynamicsCompressorNode;
  readonly limiter: DynamicsCompressorNode;
  readonly master: GainNode;
  private readonly clipIn: GainNode;
  private readonly clip: WaveShaperNode | null;
  private levels: AudioLevels = { sound: 0.7, music: 0.5 };

  constructor(readonly context: Ctx, destination: AudioNode = context.destination) {
    const now = context.currentTime;
    this.sound = context.createGain();
    this.music = context.createGain();
    this.musicDuck = context.createGain();
    this.glue = context.createDynamicsCompressor();
    this.limiter = context.createDynamicsCompressor();
    this.master = context.createGain();
    this.clipIn = context.createGain();

    setAt(this.glue.threshold, -14, now);
    setAt(this.glue.knee, 10, now);
    setAt(this.glue.ratio, 3, now);
    setAt(this.glue.attack, 0.004, now);
    // Compressors start clamped and release into their resting state; a very short release at first
    // means the first sound after unlock is not swallowed.
    setAt(this.glue.release, 0.002, now);
    setAt(this.glue.release, 0.22, now + 0.06);

    setAt(this.limiter.threshold, -3, now);
    setAt(this.limiter.knee, 0, now);
    setAt(this.limiter.ratio, 20, now);
    setAt(this.limiter.attack, 0.001, now);
    setAt(this.limiter.release, 0.002, now);
    setAt(this.limiter.release, 0.15, now + 0.06);

    setAt(this.master.gain, 0.8, now);
    setAt(this.clipIn.gain, 0.5, now);
    setAt(this.musicDuck.gain, 1, now);

    connect(this.sound, this.glue);
    connect(this.music, this.musicDuck);
    connect(this.musicDuck, this.glue);
    connect(this.glue, this.limiter);
    connect(this.limiter, this.master);

    let clip: WaveShaperNode | null = null;
    if (typeof context.createWaveShaper === 'function') {
      try {
        clip = context.createWaveShaper();
        clip.curve = getClipCurve();
        clip.oversample = '2x';
      } catch {
        clip = null;
      }
    }
    this.clip = clip;
    if (clip) {
      connect(this.master, this.clipIn);
      connect(this.clipIn, clip);
      connect(clip, destination);
    } else {
      connect(this.master, destination);
    }
    this.setLevels(this.levels.sound, this.levels.music);
  }

  get current(): AudioLevels {
    return this.levels;
  }

  setLevels(sound: number, music: number): AudioLevels {
    this.levels = { sound: clampLevel(sound), music: clampLevel(music) };
    const now = this.context.currentTime;
    retarget(this.sound.gain, this.levels.sound, now, 0.03);
    retarget(this.music.gain, this.levels.music, now, 0.03);
    return this.levels;
  }

  /** A brief dip of the music under a slam. A multiplier of its own, so levels never fight it. */
  duckMusic(now: number, depth = 0.3): void {
    duck(this.musicDuck.gain, now, depth);
  }

  /** Fades everything out or in, for pausing. */
  fadeMaster(on: boolean, seconds: number): void {
    retarget(this.master.gain, on ? 0.8 : 0, this.context.currentTime, seconds);
  }

  dispose(): void {
    for (const node of [this.sound, this.music, this.musicDuck, this.glue, this.limiter, this.master, this.clipIn, this.clip]) {
      disconnect(node);
    }
  }
}

/** Down in 20 ms, held, back by 250 ms. */
export const duck = (p: AudioParam, now: number, depth: number): void => {
  try {
    const hold = (p as AudioParam & { cancelAndHoldAtTime?: (time: number) => AudioParam }).cancelAndHoldAtTime;
    if (typeof hold === 'function') hold.call(p, now);
    else {
      const current = p.value;
      if (typeof p.cancelScheduledValues === 'function') p.cancelScheduledValues(now);
      p.setValueAtTime(current, now);
    }
    p.linearRampToValueAtTime(depth, now + 0.02);
    p.setValueAtTime(depth, now + 0.12);
    p.linearRampToValueAtTime(1, now + 0.25);
  } catch { /* Sound stays optional. */ }
};
