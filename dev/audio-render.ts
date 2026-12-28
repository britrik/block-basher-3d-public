/**
 * Renders the game's real sound code into OfflineAudioContexts and measures it.
 * Driven headless by dev/audio-render.mjs; open dev/audio-render.html under `npm run dev` to listen.
 */
import { createAudioCore, type AudioCore } from '../src/audio';
import { MediaBank, MEDIA_URLS, type MediaName } from '../src/audio/media';
import type { PlayerState, SimEvent, TargetKind, TargetState, ToyKind, Vec3 } from '../src/sim/types';

const SR = 48_000;
const HERE: Vec3 = { x: 0, y: 4, z: 0 };
const POSE = { pos: { x: 0, y: 4, z: 0 }, yaw: 0, pitch: 0, bank: 0 };

// -----------------------------------------------------------------------------------------------
// Instrumentation: live nodes and automation events, counted at the Web Audio prototypes.

interface Tracker {
  ctx: BaseAudioContext | null;
  live: Set<AudioNode>;
  params: Map<AudioNode, AudioParam[]>;
  owner: WeakMap<AudioParam, AudioNode>;
  events: Map<AudioParam, number[]>;
  calls: number;
}

const tracker: Tracker = { ctx: null, live: new Set(), params: new Map(), owner: new WeakMap(), events: new Map(), calls: 0 };
const PARAM_NAMES = ['gain', 'frequency', 'detune', 'Q', 'pan', 'offset', 'threshold', 'knee', 'ratio', 'attack', 'release', 'playbackRate', 'delayTime'];
let installed = false;

const install = (): void => {
  if (installed) return;
  installed = true;
  const proto = BaseAudioContext.prototype as unknown as Record<string, (...args: unknown[]) => AudioNode>;
  for (const name of Object.getOwnPropertyNames(BaseAudioContext.prototype)) {
    if (!name.startsWith('create') || name === 'createBuffer' || name === 'createPeriodicWave') continue;
    const original = proto[name];
    if (typeof original !== 'function') continue;
    proto[name] = function (this: BaseAudioContext, ...args: unknown[]): AudioNode {
      const node = original.apply(this, args);
      if (tracker.ctx === this && node instanceof AudioNode) {
        tracker.live.add(node);
        const list: AudioParam[] = [];
        for (const p of PARAM_NAMES) {
          const value = (node as unknown as Record<string, unknown>)[p];
          if (value instanceof AudioParam) {
            list.push(value);
            tracker.owner.set(value, node);
          }
        }
        tracker.params.set(node, list);
      }
      return node;
    };
  }
  const disconnect = AudioNode.prototype.disconnect as (...args: unknown[]) => void;
  AudioNode.prototype.disconnect = function (this: AudioNode, ...args: unknown[]): void {
    if (args.length === 0 && tracker.live.has(this)) {
      tracker.live.delete(this);
      for (const p of tracker.params.get(this) ?? []) tracker.events.delete(p);
      tracker.params.delete(this);
    }
    disconnect.apply(this, args);
  } as typeof AudioNode.prototype.disconnect;

  const record = (p: AudioParam, time: number): void => {
    if (!tracker.owner.has(p)) return;
    const owner = tracker.owner.get(p);
    if (!owner || !tracker.live.has(owner)) return;
    tracker.calls += 1;
    let list = tracker.events.get(p);
    if (!list) { list = []; tracker.events.set(p, list); }
    list.push(time);
  };
  const ap = AudioParam.prototype as unknown as Record<string, (...args: number[]) => AudioParam>;
  const wrap = (name: string, timeOf: (args: unknown[]) => number): void => {
    const original = ap[name];
    ap[name] = function (this: AudioParam, ...args: number[]): AudioParam {
      record(this, timeOf(args));
      return original.apply(this, args);
    };
  };
  wrap('setValueAtTime', (a) => a[1] as number);
  wrap('linearRampToValueAtTime', (a) => a[1] as number);
  wrap('exponentialRampToValueAtTime', (a) => a[1] as number);
  wrap('setTargetAtTime', (a) => a[1] as number);
  wrap('setValueCurveAtTime', (a) => (a[1] as number) + (a[2] as number));
  for (const name of ['cancelScheduledValues', 'cancelAndHoldAtTime']) {
    const original = ap[name];
    if (typeof original !== 'function') continue;
    ap[name] = function (this: AudioParam, ...args: number[]): AudioParam {
      const list = tracker.events.get(this);
      if (list) {
        const t = args[0];
        for (let i = list.length - 1; i >= 0; i -= 1) if (list[i] >= t) list.splice(i, 1);
      }
      return original.apply(this, args);
    };
  }
  const descriptor = Object.getOwnPropertyDescriptor(AudioParam.prototype, 'value');
  if (descriptor?.set && descriptor.get) {
    const set = descriptor.set;
    Object.defineProperty(AudioParam.prototype, 'value', {
      configurable: true,
      get: descriptor.get,
      set(this: AudioParam, v: number) {
        const owner = tracker.owner.get(this);
        if (owner) record(this, owner.context.currentTime);
        set.call(this, v);
      },
    });
  }
};

/** Events an implementation that drops elapsed events must still hold: pending ones plus one per parameter. */
const retainedEvents = (now: number): number => {
  let total = 0;
  for (const list of tracker.events.values()) {
    let past = false;
    for (const t of list) {
      if (t > now) total += 1;
      else past = true;
    }
    if (past) total += 1;
  }
  return total;
};

// -----------------------------------------------------------------------------------------------
// Rendering.

const makePlayer = (): PlayerState => ({
  pos: { ...HERE }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, mode: 'ground', speed: 0, modeTime: 0,
  swingTime: -1, swingSide: 1, chain: 0, chainHeat: 0, festival: 0, riding: -1,
  dizzy: 0, perch: -1, swing: 0, flipPitch: 0, flipRoll: 0, coasting: -1,
});

interface Rendered {
  left: Float32Array;
  right: Float32Array;
  core: AudioCore;
  ms: number;
}

let preloadedMedia: Partial<Record<MediaName, AudioBuffer>> | undefined;

const preloadRecordedMedia = async (): Promise<Partial<Record<MediaName, AudioBuffer>>> => {
  const context = new AudioContext();
  const bank = new MediaBank(context);
  bank.start();
  await bank.settled();
  await bank.decode('highlife');
  const buffers: Partial<Record<MediaName, AudioBuffer>> = {};
  for (const name of Object.keys(MEDIA_URLS) as MediaName[]) {
    const buffer = bank.get(name);
    if (buffer) buffers[name] = buffer;
  }
  await context.close();
  return buffers;
};

const render = async (
  seconds: number,
  start: (core: AudioCore) => void,
  frame?: { fps: number; tick: (core: AudioCore, t: number, dt: number, index: number) => void },
  tracked = false,
): Promise<Rendered> => {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  if (tracked) {
    tracker.ctx = ctx;
    tracker.live.clear();
    tracker.params.clear();
    tracker.events.clear();
    tracker.calls = 0;
  }
  const core = createAudioCore(ctx, { levels: { sound: 0.7, music: 0.5 }, media: { buffers: preloadedMedia } });
  start(core);
  if (frame) {
    const dt = 1 / frame.fps;
    const frames = Math.floor(seconds * frame.fps);
    const quantum = 128 / SR;
    const at = (i: number): number => Math.round((i * dt) / quantum) * quantum;
    const schedule = (i: number): void => {
      void ctx.suspend(at(i)).then(() => {
        frame.tick(core, at(i), dt, i);
        if (i + 1 < frames) schedule(i + 1);
        void ctx.resume();
      });
    };
    frame.tick(core, 0, dt, 0);
    if (frames > 1) schedule(1);
  }
  const t0 = performance.now();
  const buffer = await ctx.startRendering();
  const ms = performance.now() - t0;
  if (tracked) tracker.ctx = null;
  return { left: buffer.getChannelData(0), right: buffer.getChannelData(1), core, ms };
};

// -----------------------------------------------------------------------------------------------
// Analysis.

const nextPow2 = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

const fft = (re: Float64Array, im: Float64Array): void => {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
};

const mono = (r: Rendered): Float32Array => {
  const out = new Float32Array(r.left.length);
  for (let i = 0; i < out.length; i += 1) out[i] = (r.left[i] + r.right[i]) / 2;
  return out;
};

const peakOf = (r: Rendered, from = 0, to = r.left.length): number => {
  let p = 0;
  for (let i = from; i < to; i += 1) p = Math.max(p, Math.abs(r.left[i]), Math.abs(r.right[i]));
  return p;
};

const rmsOf = (r: Rendered, t0: number, t1: number): number => {
  const a = Math.max(0, Math.floor(t0 * SR));
  const b = Math.min(r.left.length, Math.floor(t1 * SR));
  let sum = 0;
  for (let i = a; i < b; i += 1) sum += (r.left[i] ** 2 + r.right[i] ** 2) / 2;
  return b > a ? Math.sqrt(sum / (b - a)) : 0;
};

/** Short-term loudness: the loudest 50 ms. */
const maxRms50 = (r: Rendered, t0 = 0, t1 = r.left.length / SR): number => {
  let best = 0;
  for (let t = t0; t + 0.05 <= t1; t += 0.005) best = Math.max(best, rmsOf(r, t, t + 0.05));
  return best;
};

const durationOf = (r: Rendered): number => {
  for (let i = r.left.length - 1; i >= 0; i -= 1) {
    if (Math.abs(r.left[i]) > 0.001 || Math.abs(r.right[i]) > 0.001) return (i + 1) / SR;
  }
  return 0;
};

const bandFraction = (signal: Float32Array, t0: number, t1: number, cutoff: number): number => {
  const a = Math.floor(t0 * SR);
  const b = Math.min(signal.length, Math.floor(t1 * SR));
  const n = nextPow2(b - a);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = a; i < b; i += 1) re[i - a] = signal[i];
  fft(re, im);
  let low = 0;
  let total = 0;
  for (let k = 1; k < n / 2; k += 1) {
    const power = re[k] ** 2 + im[k] ** 2;
    total += power;
    if ((k * SR) / n < cutoff) low += power;
  }
  return total > 0 ? low / total : 0;
};

const centroidAt = (signal: Float32Array, t: number): number => {
  const n = 1024;
  const start = Math.max(0, Math.min(signal.length - n, Math.floor(t * SR) - n / 2));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i += 1) re[i] = signal[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft(re, im);
  let weighted = 0;
  let total = 0;
  for (let k = 1; k < n / 2; k += 1) {
    const magnitude = Math.hypot(re[k], im[k]);
    weighted += magnitude * ((k * SR) / n);
    total += magnitude;
  }
  return total > 1e-9 ? weighted / total : 0;
};

/** Zero-crossing pitch of the low band, for the slam's fall. */
const pitchTrack = (signal: Float32Array, seconds: number): Array<{ t: number; f: number; level: number }> => {
  const lowpassed = Float32Array.from(signal);
  const w = (2 * Math.PI * 160) / SR;
  const alpha = Math.sin(w) / (2 * 0.707);
  const cos = Math.cos(w);
  const b0 = (1 - cos) / 2 / (1 + alpha);
  const b1 = (1 - cos) / (1 + alpha);
  const a1 = (-2 * cos) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  for (let pass = 0; pass < 2; pass += 1) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < lowpassed.length; i += 1) {
      const x = lowpassed[i];
      const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      lowpassed[i] = y;
    }
  }
  const out: Array<{ t: number; f: number; level: number }> = [];
  let last = -1;
  const end = Math.min(lowpassed.length, Math.floor(seconds * SR));
  for (let i = 1; i < end; i += 1) {
    if (lowpassed[i - 1] < 0 && lowpassed[i] >= 0) {
      const exact = i - lowpassed[i] / (lowpassed[i] - lowpassed[i - 1]);
      if (last >= 0) {
        let level = 0;
        for (let j = Math.floor(last); j < i; j += 1) level = Math.max(level, Math.abs(lowpassed[j]));
        out.push({ t: (last + exact) / 2 / SR, f: SR / (exact - last), level });
      }
      last = exact;
    }
  }
  return out;
};

const db = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/** Longest run of samples with |x| above a level, in ms. */
const longestRun = (r: Rendered, test: (x: number, prev: number) => boolean): number => {
  let best = 0;
  for (const ch of [r.left, r.right]) {
    let run = 0;
    for (let i = 1; i < ch.length; i += 1) {
      run = test(ch[i], ch[i - 1]) ? run + 1 : 0;
      best = Math.max(best, run);
    }
  }
  return (best / SR) * 1000;
};

export interface SoundReport {
  name: string;
  /** Seconds from the call to the first sample above -60 dBFS: scheduling lead plus mix-bus look-ahead. */
  latency: number;
  peak: number;
  loud: number;
  rms: number[];
  centroid: [number, number, number];
  below120: number;
  below150early: number;
  duration: number;
}

const RMS_WINDOWS: Array<[number, number]> = [[0, 0.025], [0.025, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 0.4], [0.4, 0.8], [0.8, 1.6], [1.6, 3.2]];

const onsetOf = (r: Rendered): number => {
  for (let i = 0; i < r.left.length; i += 1) {
    if (Math.abs(r.left[i]) > 0.001 || Math.abs(r.right[i]) > 0.001) return i / SR;
  }
  return 0;
};

/** Everything is measured from the sound's onset. */
const report = (name: string, whole: Rendered): SoundReport => {
  const latency = onsetOf(whole);
  const r = slice(whole, latency);
  const m = mono(r);
  const duration = durationOf(r);
  return {
    name,
    latency,
    peak: peakOf(r),
    loud: maxRms50(r),
    rms: RMS_WINDOWS.map(([a, b]) => rmsOf(r, a, b)),
    centroid: [centroidAt(m, 0.01), centroidAt(m, 0.05), centroidAt(m, 0.15)],
    below120: bandFraction(m, 0, Math.max(0.05, duration), 120),
    below150early: bandFraction(m, 0, 0.12, 150),
    duration,
  };
};

// -----------------------------------------------------------------------------------------------
// The sounds.

const hit = (kind: TargetKind, options: Partial<{ broke: boolean; heat: number; chain: number; id: number }> = {}): SimEvent => ({
  type: 'hit', pos: { x: 1.5, y: 4, z: 2 }, dir: { x: 0, y: 0, z: 1 }, id: options.id ?? 1, kind,
  broke: options.broke ?? false, chain: options.chain ?? 1, heat: options.heat ?? 0,
});

const toy = (kind: ToyKind, action: 'whack' | 'fire' | 'bounce' | 'pop' | 'finale', variant = 0, strength = 1): SimEvent => ({
  type: 'toy', action, kind, variant, pos: { x: 1.5, y: 4, z: 2 }, dir: { x: 0, y: 0, z: 1 }, id: 700 + variant, strength,
});

const SOUNDS: Array<{ name: string; seconds: number; events: () => SimEvent[]; player?: Partial<PlayerState> }> = [
  { name: 'tree hit', seconds: 1.5, events: () => [hit('tree')] },
  { name: 'tree break', seconds: 1.5, events: () => [hit('tree', { broke: true })] },
  { name: 'boulder hit', seconds: 1.5, events: () => [hit('boulder')] },
  { name: 'boulder break', seconds: 1.5, events: () => [hit('boulder', { broke: true })] },
  { name: 'crystal hit', seconds: 2.5, events: () => [hit('crystal', { broke: true })] },
  { name: 'puffball hit', seconds: 1.2, events: () => [hit('puffball', { broke: true })] },
  { name: 'floater hit', seconds: 1.2, events: () => [hit('floater', { broke: true, chain: 3 })] },
  { name: 'tree hit, heat 1', seconds: 1.5, events: () => [hit('tree', { heat: 1, chain: 10 })] },
  { name: 'gong', seconds: 6, events: () => [{ type: 'gong', pos: { x: 0, y: 6, z: 4 }, id: 9, index: 2, firstTime: true, litCount: 1 }] },
  { name: 'whoosh', seconds: 0.6, events: () => [{ type: 'whoosh', pos: HERE }], player: { swingSide: 1 } },
  { name: 'cape open', seconds: 0.6, events: () => [{ type: 'glideOpen', pos: HERE }], player: { mode: 'glide', speed: 15 } },
  { name: 'slam', seconds: 2, events: () => [{ type: 'slam', pos: HERE, radius: 10, impact: 42 }] },
  { name: 'bounce', seconds: 1, events: () => [{ type: 'bounce', pos: HERE, impact: 20 }] },
  { name: 'rescue', seconds: 2.2, events: () => [{ type: 'rescue', pos: HERE }] },
  { name: 'land', seconds: 1, events: () => [{ type: 'land', pos: HERE, impact: 18 }] },
  { name: 'bonk', seconds: 2.4, events: () => [{ type: 'bonk', pos: HERE, dir: { x: 0, y: 0, z: -1 }, strength: 1, id: 7 }] },
  { name: 'trunk clonk', seconds: 0.8, events: () => [{ type: 'clonk', pos: HERE, dir: { x: 0, y: 0, z: -1 }, surface: 'trunk', id: 7 }] },
  { name: 'mushroom clonk', seconds: 0.8, events: () => [{ type: 'clonk', pos: HERE, dir: { x: 0, y: 0, z: -1 }, surface: 'mushroom', id: 2 }] },
  { name: 'rock clonk', seconds: 0.6, events: () => [{ type: 'clonk', pos: HERE, dir: { x: 0, y: 0, z: -1 }, surface: 'rock', id: -1 }] },
  { name: 'friend bop', seconds: 1, events: () => [{ type: 'friend', action: 'bop', pos: HERE, id: 0, kind: 'capybara' }] },
  { name: 'friend bounce', seconds: 1, events: () => [{ type: 'friend', action: 'bounce', pos: HERE, id: 0, kind: 'capybara' }] },
  { name: 'leopard pounce', seconds: 0.7, events: () => [{ type: 'friend', action: 'pounce', pos: HERE, id: 5, kind: 'leopard' }] },
  { name: 'leopard thump', seconds: 0.7, events: () => [{ type: 'friend', action: 'arrive', pos: HERE, id: 5, kind: 'leopard' }] },
  { name: 'dragon mount', seconds: 1, events: () => [{ type: 'friend', action: 'mount', pos: HERE, id: 8, kind: 'dragon' }] },
  { name: 'dragon dismount', seconds: 0.7, events: () => [{ type: 'friend', action: 'dismount', pos: HERE, id: 8, kind: 'dragon' }] },
  { name: 'dragon fire', seconds: 1.3, events: () => [{ type: 'fire', pos: HERE, dir: { x: 0, y: 0, z: 1 }, range: 26, id: 8 }] },
  { name: 'log drum', seconds: 1.4, events: () => [toy('drum', 'whack', 2)] },
  { name: 'bellflower', seconds: 2.2, events: () => [toy('bellflower', 'whack', 3)] },
  { name: 'jelly boing', seconds: 1.2, events: () => [toy('jelly', 'whack')] },
  { name: 'melon bonk', seconds: 1, events: () => [toy('melon', 'whack')] },
  { name: 'melon bounce', seconds: 0.8, events: () => [toy('melon', 'bounce', 0, 0.45)] },
  { name: 'lantern bop', seconds: 0.7, events: () => [toy('lantern', 'whack')] },
  { name: 'lantern light', seconds: 1.2, events: () => [toy('lantern', 'fire')] },
  { name: 'corn maraca', seconds: 0.9, events: () => [toy('popcorn', 'whack')] },
  { name: 'corn swell', seconds: 0.9, events: () => [toy('popcorn', 'fire')] },
  { name: 'corn pop', seconds: 0.5, events: () => [toy('popcorn', 'pop', 1, 0.7)] },
  { name: 'cloud squeak and rain', seconds: 3.5, events: () => [toy('cloud', 'whack')] },
  { name: 'cloud giggle', seconds: 1.2, events: () => [toy('cloud', 'fire')] },
  { name: 'puffer raspberry', seconds: 2.8, events: () => [toy('puffer', 'whack')] },
  { name: 'puffer hiccup', seconds: 0.8, events: () => [toy('puffer', 'fire')] },
  { name: 'toy finale', seconds: 1.6, events: () => [toy('drum', 'finale')] },
  { name: 'perch leaves', seconds: 1, events: () => [{ type: 'perch', action: 'grab', pos: HERE, id: 1 }] },
  { name: 'perch creak', seconds: 1, events: () => [{ type: 'perch', action: 'hang', pos: HERE, id: 1 }] },
  { name: 'trick roll', seconds: 1.1, events: () => [{ type: 'trick', trick: 'roll', side: 1, pos: HERE }] },
  { name: 'trick loop', seconds: 1.7, events: () => [{ type: 'trick', trick: 'loop', side: -1, pos: HERE }] },
  { name: 'trick plunge', seconds: 1.5, events: () => [{ type: 'trick', trick: 'plunge', side: 1, pos: HERE }] },
  { name: 'coaster board', seconds: 1.5, events: () => [{ type: 'coaster', action: 'board', pos: HERE }] },
  { name: 'coaster crest', seconds: 1.8, events: () => [{ type: 'coaster', action: 'crest', pos: HERE }] },
  { name: 'coaster drop', seconds: 3.2, events: () => [{ type: 'coaster', action: 'drop', pos: HERE }] },
  { name: 'coaster leave', seconds: 0.8, events: () => [{ type: 'coaster', action: 'leave', pos: HERE }] },
  { name: 'coaster finish', seconds: 1.8, events: () => [{ type: 'coaster', action: 'finish', pos: HERE }] },
];

/** The mix bus compressors settle about 150 ms after a context starts; play into a settled bus, as in the game. */
const SETTLE = 0.5;

const slice = (r: Rendered, from: number): Rendered => ({
  ...r, left: r.left.subarray(Math.floor(from * SR)), right: r.right.subarray(Math.floor(from * SR)),
});

/** Runs `play` once at SETTLE seconds and returns the audio from then on. */
const renderSettled = async (seconds: number, play: (core: AudioCore) => void): Promise<Rendered> => {
  let done = false;
  const r = await render(SETTLE + seconds, (core) => core.media.start(), {
    fps: 4,
    tick: (core, t) => {
      if (!done && t >= SETTLE - 1e-6) { done = true; play(core); }
    },
  });
  return slice(r, SETTLE);
};

const renderSound = async (s: (typeof SOUNDS)[number]): Promise<{ report: SoundReport; rendered: Rendered }> => {
  const player = { ...makePlayer(), ...(s.player ?? {}) };
  const rendered = await renderSettled(s.seconds, (core) => core.handle(s.events(), POSE, player));
  return { report: report(s.name, rendered), rendered };
};


const gongTarget = (id: number, index: number, pos: Vec3): TargetState => ({
  def: { id, kind: 'gong', pos, radius: 1.5, height: 3, scale: 1, yaw: 0, gongIndex: index },
  hitsLeft: 1, alive: true, sinceHit: 99, hitDir: { x: 0, y: 0, z: 1 }, grow: 1, regrowIn: 0, lit: false,
});

// -----------------------------------------------------------------------------------------------

export interface Check { name: string; measured: string; target: string; pass: boolean }

export interface RapidRepeatReport {
  rms: number;
  peak: number;
  limiterReduction: number;
}

export interface Results {
  sounds: SoundReport[];
  extra: SoundReport[];
  checks: Check[];
  notes: string[];
  rapidRepeat: RapidRepeatReport;
  renderMs: number;
}

export const runAll = async (): Promise<Results> => {
  install();
  preloadedMedia = await preloadRecordedMedia();
  const started = performance.now();
  const checks: Check[] = [];
  const notes: string[] = [];
  const add = (name: string, measured: string, target: string, pass: boolean): void => { checks.push({ name, measured, target, pass }); };
  const f2 = (x: number): string => x.toFixed(2);
  const pc = (x: number): string => `${(x * 100).toFixed(0)}%`;

  const singles = await Promise.all(SOUNDS.map(renderSound));
  const byName = new Map(singles.map((s) => [s.report.name, s]));
  const get = (name: string): { report: SoundReport; rendered: Rendered } => byName.get(name)!;

  // Ten seconds holding whack, with contact on alternate swings.
  const rapidPlayer = makePlayer();
  let rapidSwing = 0;
  let nextRapidSwing = 0.5;
  let reductionTotal = 0;
  let reductionSamples = 0;
  const rapidRendered = await render(10, () => undefined, {
    fps: 60,
    tick: (core, t) => {
      if (t + 1e-6 >= nextRapidSwing) {
        rapidPlayer.swingSide = rapidPlayer.swingSide === 1 ? -1 : 1;
        const events: SimEvent[] = [{ type: 'whoosh', pos: HERE }];
        if (rapidSwing % 2 === 0) events.push(hit('puffball', { broke: true, id: 3000 + rapidSwing }));
        core.handle(events, POSE, rapidPlayer);
        rapidSwing += 1;
        nextRapidSwing += 0.45;
      }
      if (t >= 1) {
        reductionTotal += Math.max(0, -core.buses.limiter.reduction);
        reductionSamples += 1;
      }
    },
  });
  const rapidRepeat: RapidRepeatReport = {
    rms: rmsOf(rapidRendered, 1, 10),
    peak: peakOf(rapidRendered),
    limiterReduction: reductionSamples > 0 ? reductionTotal / reductionSamples : 0,
  };
  notes.push(`rapid held whack: RMS ${db(rapidRepeat.rms).toFixed(1)} dBFS, peak ${rapidRepeat.peak.toFixed(2)}, limiter reduction ${rapidRepeat.limiterReduction.toFixed(2)} dB average`);

  // 1. Weight and level of a tree or boulder hit.
  for (const name of ['tree hit', 'tree break', 'boulder hit', 'boulder break']) {
    const r = get(name).report;
    add(`${name}: energy < 150 Hz, first 120 ms`, pc(r.below150early), '>= 35%', r.below150early >= 0.35);
    add(`${name}: peak`, f2(r.peak), '0.35 .. 0.8', r.peak >= 0.35 && r.peak <= 0.8);
  }
  const cold = get('tree hit').report;
  const hot = get('tree hit, heat 1').report;
  add('heat 1 vs 0: peak change (weight, not loudness)', `${(db(hot.peak) - db(cold.peak)).toFixed(1)} dB`, 'within +-2 dB',
    Math.abs(db(hot.peak) - db(cold.peak)) <= 2);
  add('heat 1 vs 0: energy < 120 Hz', `${pc(cold.below120)} -> ${pc(hot.below120)}`, 'rises', hot.below120 > cold.below120);

  const featureNames = SOUNDS.slice(26).map(sound => sound.name);
  const featureReports = featureNames.map(name => get(name).report);
  add('new voices: audible peak and safe headroom', `${f2(Math.min(...featureReports.map(r => r.peak)))} .. ${f2(Math.max(...featureReports.map(r => r.peak)))}`,
    '0.01 .. 0.65', featureReports.every(r => r.peak >= 0.01 && r.peak <= 0.65));
  const contactNames = ['log drum', 'bellflower', 'jelly boing', 'melon bonk', 'lantern bop', 'corn maraca',
    'cloud squeak and rain', 'puffer raspberry', 'puffer hiccup', 'coaster drop'];
  const contactRatios = contactNames.map(name => get(name).report.loud / cold.loud);
  add('new contacts: loudest 50 ms vs tree hit', `${pc(Math.min(...contactRatios))} .. ${pc(Math.max(...contactRatios))}`,
    '12% .. 100%', contactRatios.every(ratio => ratio >= 0.12 && ratio <= 1));
  add('long voices keep their comic timing', `rain ${get('cloud squeak and rain').report.duration.toFixed(2)} s, raspberry ${get('puffer raspberry').report.duration.toFixed(2)} s, drop ${get('coaster drop').report.duration.toFixed(2)} s`,
    'rain >= 2 s, raspberry >= 2 s, drop >= 2.3 s', get('cloud squeak and rain').report.duration >= 2
      && get('puffer raspberry').report.duration >= 2 && get('coaster drop').report.duration >= 2.3);

  // 2. Whoosh.
  const whoosh = get('whoosh');
  const ratio = whoosh.report.loud / cold.loud;
  add('whoosh: loudest 50 ms RMS vs tree hit', pc(ratio), '>= 25%', ratio >= 0.25);
  const wm = mono(slice(whoosh.rendered, whoosh.report.latency));
  const track: number[] = [];
  for (let t = 0.01; t <= 0.19; t += 0.01) track.push(centroidAt(wm, t));
  const top = track.indexOf(Math.max(...track));
  const [c10, c50, c150] = whoosh.report.centroid;
  add('whoosh: centroid 10 / 50 / 150 ms', `${c10.toFixed(0)} / ${c50.toFixed(0)} / ${c150.toFixed(0)} Hz (top at ${(top + 1) * 10} ms)`,
    'rises then falls', c50 > c10 * 1.25 && c150 < c50 / 1.25 && top > 1 && top < track.length - 2);

  // 3. Slam.
  const slam = get('slam');
  const pitch = pitchTrack(mono(slice(slam.rendered, slam.report.latency)), 1.2);
  const maxLevel = Math.max(...pitch.map((p) => p.level));
  const audible = pitch.filter((p) => p.level > maxLevel * 0.1);
  const lowest = Math.min(...audible.map((p) => p.f));
  const reached = audible.find((p) => p.f <= lowest * 1.05);
  const at = reached ? reached.t : 0;
  add('slam: time to lowest pitch', `${at.toFixed(2)} s (${lowest.toFixed(0)} Hz)`, '0.4 .. 0.6 s', at >= 0.4 && at <= 0.6);
  const others = singles.filter((s) => s.report.name !== 'slam');
  const loudestOther = others.reduce((a, b) => (b.report.loud > a.report.loud ? b : a));
  const peakOther = others.reduce((a, b) => (b.report.peak > a.report.peak ? b : a));
  add('slam: loudest 50 ms RMS vs next loudest', `${f2(slam.report.loud)} vs ${f2(loudestOther.report.loud)} (${loudestOther.report.name})`,
    'biggest', slam.report.loud > loudestOther.report.loud);
  add('slam: peak vs next highest', `${f2(slam.report.peak)} vs ${f2(peakOther.report.peak)} (${peakOther.report.name})`,
    'biggest', slam.report.peak >= peakOther.report.peak);

  // 4. Ten breaks plus a slam at full heat.
  const kinds: TargetKind[] = ['tree', 'boulder', 'crystal', 'puffball', 'floater'];
  const pile = await renderSettled(2.5, (core) => core.handle([
    ...Array.from({ length: 10 }, (_, i) => hit(kinds[i % 5], { broke: true, heat: 1, chain: 10, id: 100 + i })),
    { type: 'slam', pos: HERE, radius: 10, impact: 45 },
  ], POSE, { ...makePlayer(), chainHeat: 1 }));
  const pilePeak = peakOf(pile);
  const hotRun = longestRun(pile, (x) => Math.abs(x) > 0.9);
  const flatRun = longestRun(pile, (x, prev) => Math.abs(x) > 0.5 && Math.abs(x - prev) < 0.0005);
  add('10 breaks + slam, heat 1: peak', f2(pilePeak), '<= 0.98', pilePeak <= 0.98);
  add('10 breaks + slam: longest run above 0.9 / flat top', `${hotRun.toFixed(1)} / ${flatRun.toFixed(1)} ms`, '<= 5 ms each', hotRun <= 5 && flatRun <= 5);
  const extra = [report('10 breaks + slam, heat 1', pile)];
  const hum = await render(7, () => undefined, {
    fps: 60,
    tick: (core, _t, dt) => {
      core.handle([], POSE, null);
      core.update(makePlayer(), [gongTarget(7, 1, { x: 18, y: 4, z: 24 })], dt);
    },
  });
  extra.push(report('gong hum at 30 m (7 s)', hum));

  // 5. Wind.
  const windAt = async (speed: number, dive = 0): Promise<number> => {
    const p = makePlayer();
    p.speed = speed; p.mode = dive ? 'glide' : 'air'; p.pitch = -dive;
    const r = await render(2.5, () => undefined, { fps: 60, tick: (core, _t, dt) => core.update(p, [], dt) });
    return rmsOf(r, 1.2, 2.5);
  };
  const flyer = makePlayer();
  const [w6, w20, w48, w48dive] = await Promise.all([windAt(6), windAt(20), windAt(48), windAt(48, 0.9)]);
  notes.push(`wind RMS re tree hit (loudest 50 ms): 6 m/s ${db(w6 / cold.loud).toFixed(1)} dB, 20 m/s ${db(w20 / cold.loud).toFixed(1)} dB, `
    + `48 m/s ${db(w48 / cold.loud).toFixed(1)} dB, 48 m/s dive ${db(w48dive / cold.loud).toFixed(1)} dB`);
  add('wind: 48 m/s against a tree hit', `${db(w48 / cold.loud).toFixed(1)} dB`, '-14 .. -3 dB, clear but under hits',
    db(w48 / cold.loud) >= -14 && db(w48 / cold.loud) <= -3);

  const survive = async (withEvents: boolean): Promise<{ r: Rendered; active: boolean }> => {
    const p = makePlayer();
    p.speed = 30; p.mode = 'glide';
    let fired = 0;
    const r = await render(10, () => undefined, {
      fps: 60,
      tick: (core, t, dt) => {
        if (withEvents) {
          const events: SimEvent[] = [];
          if (t >= 1 && fired === 0) {
            for (let i = 0; i < 5; i += 1) events.push({ type: 'gong', pos: { x: i * 3 - 6, y: 5, z: 6 }, id: 50 + i, index: i, firstTime: true, litCount: i + 1 });
            fired = 1;
          }
          // 60 hits between 1 s and 3 s.
          while (withEvents && fired >= 1 && fired <= 60 && t >= 1 + (fired - 1) / 30) {
            events.push(hit(kinds[fired % 5], { broke: fired % 3 === 0, heat: 1, chain: 10, id: 200 + fired }));
            fired += 1;
          }
          if (events.length) core.handle(events, POSE, p);
        }
        core.update(p, [], dt);
      },
    });
    return { r, active: r.core.wind.active };
  };
  const [plain, busy] = await Promise.all([survive(false), survive(true)]);
  const ref = rmsOf(plain.r, 8.5, 10);
  const after = rmsOf(busy.r, 8.5, 10);
  add('wind after 5 gongs + 60 hits (8.5..10 s)', `${db(after / ref).toFixed(2)} dB vs alone`, 'within 1 dB, still running',
    Math.abs(db(after / ref)) <= 1 && busy.active);

  const rest = await render(6, () => undefined, {
    fps: 60,
    tick: (core, t, dt) => {
      flyer.speed = t < 2 ? 30 : 0; flyer.mode = t < 2 ? 'glide' : 'ground';
      core.update(flyer, [], dt);
    },
  });
  const restRms = rmsOf(rest, 4, 6);
  const neverMoved = await render(2, () => undefined, { fps: 60, tick: (core, _t, dt) => core.update(makePlayer(), [], dt) });
  add('wind at rest (2 s after stopping) / never moved', `${restRms === 0 ? 'digital silence' : `${db(restRms).toFixed(0)} dBFS`} / ${peakOf(neverMoved) === 0 ? 'digital silence' : f2(peakOf(neverMoved))}`,
    'silent', restRms < 1e-6 && peakOf(neverMoved) === 0 && !rest.core.wind.active);

  // 6. Recorded music: all masters share -16 LUFS, with mode changes handled by Music.
  const musicAt = async (mode: 'ground' | 'sky' | 'festival', heat = 0): Promise<{ rms: number; loud: number; below5k: number; selected: string | null }> => {
    const p = makePlayer();
    p.chainHeat = heat;
    if (mode === 'sky') p.mode = 'glide';
    const r = await render(12, (core) => core.music.start(), {
      fps: 60,
      tick: (core, t, dt) => {
        p.festival = mode === 'festival' && t >= 2 ? 20 : 0;
        core.update(p, [], dt);
      },
    });
    return {
      rms: rmsOf(r, 4, 12),
      loud: maxRms50(r, 4, 12),
      below5k: bandFraction(mono(r), 4, 12, 5000),
      selected: r.core.music.debug.selected,
    };
  };
  const music = await Promise.all([musicAt('ground'), musicAt('sky'), musicAt('festival'), musicAt('ground', 1)]);
  const labels = ['funk', 'soar', 'brass', 'funk heat 1'];
  add('recorded music modes selected', music.slice(0, 3).map(m => m.selected ?? 'silent').join(' / '),
    'funk / soar / brass', music[0].selected === 'funk' && music[1].selected === 'soar' && music[2].selected === 'brass');
  add('ground low-pass opens with chain heat', `${pc(music[0].below5k)} -> ${pc(music[3].below5k)} energy below 5 kHz`,
    'falls or stays within 1%', music[3].below5k <= music[0].below5k + 0.01);
  const hitKinds = ['tree hit', 'boulder hit', 'crystal hit', 'puffball hit', 'floater hit'];
  const hitLoudness = hitKinds.map(name => get(name).report.loud).sort((a, b) => a - b);
  const typicalHit = hitLoudness[Math.floor(hitLoudness.length / 2)]!;
  const headroom = music.slice(0, 3).map(m => db(typicalHit) - db(m.loud));
  add('recorded music under a typical hit', headroom.map((h, i) => `${labels[i]} ${h.toFixed(1)}`).join(', ') + ' dB',
    'about 12 dB (8 .. 16)', headroom.every(h => h >= 8 && h <= 16));
  notes.push(`recorded music RMS: ${music.map((m, i) => `${labels[i]} ${db(m.rms).toFixed(1)} dBFS`).join(', ')}`);

  // Mix bus transfer, for tuning: a 150 Hz burst at several levels into the sound bus.
  const transfer = await Promise.all([0.1, 0.3, 0.6, 1, 2].map(async (amplitude) => {
    const r = await renderSettled(0.4, (core) => {
      const c = core.context;
      const osc = c.createOscillator();
      osc.frequency.value = 150;
      const g = c.createGain();
      g.gain.value = amplitude / core.buses.current.sound;
      osc.connect(g); g.connect(core.buses.sound);
      osc.start(c.currentTime); osc.stop(c.currentTime + 0.3);
    });
    return `${amplitude} -> ${peakOf(r, 0, Math.floor(0.02 * SR)).toFixed(2)} at 20 ms, ${peakOf(r, Math.floor(0.25 * SR), Math.floor(0.3 * SR)).toFixed(2)} held`;
  }));
  notes.push(`mix bus, 150 Hz into the sound bus: ${transfer.join('; ')}`);
  const wake = await Promise.all([0, 0.02, 0.05, 0.1, 0.2, 0.4].map(async (start) => {
    const r = await render(start + 0.4, (core) => {
      const c = core.context;
      const osc = c.createOscillator();
      osc.frequency.value = 150;
      const g = c.createGain();
      g.gain.value = 0.3 / core.buses.current.sound;
      osc.connect(g); g.connect(core.buses.sound);
      osc.start(start); osc.stop(start + 0.3);
    });
    return `${start * 1000} ms: ${peakOf(r, Math.floor(start * SR), Math.floor((start + 0.02) * SR)).toFixed(2)}`;
  }));
  notes.push(`mix bus wake-up, first 20 ms of a 0.3 tone starting at: ${wake.join(', ')}`);

  // 7. A minute of busy play.
  const busyPlay = await busyMinute();
  add('busy minute: live nodes (max / at 30 s / at 60 s / after 8 s quiet)', busyPlay.nodes, busyPlay.nodeTarget, busyPlay.nodePass);
  add('busy minute: retained automation events (max / 30 s / 60 s / quiet)', busyPlay.events, busyPlay.eventTarget, busyPlay.eventPass);
  notes.push(busyPlay.note);

  return { sounds: singles.map((s) => s.report), extra, checks, notes, rapidRepeat, renderMs: performance.now() - started };
};

const busyMinute = async (): Promise<{ nodes: string; events: string; nodeTarget: string; eventTarget: string; nodePass: boolean; eventPass: boolean; note: string }> => {
  const rng = (() => { let s = 12345; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; })();
  const p = makePlayer();
  const gongs = [gongTarget(1, 0, { x: 20, y: 4, z: 30 }), gongTarget(2, 1, { x: -60, y: 4, z: 10 }), gongTarget(3, 3, { x: 5, y: 40, z: 90 })];
  const kinds: TargetKind[] = ['puffball', 'tree', 'boulder', 'crystal', 'floater'];
  const samples: Array<{ t: number; nodes: number; events: number; voices: number; notes: number }> = [];
  let nextSwing = 0.3;
  let nextSecond = 1;
  let gliding = false;
  let maxVoices = 0;
  let id = 1000;
  const seconds = 68;
  const r = await render(seconds, (core) => core.music.start(), {
    fps: 60,
    tick: (core, t, dt) => {
      const events: SimEvent[] = [];
      const play = t < 60;
      // Movement through the minute: run, fly, slam, festival, fall and rescue, then rest.
      if (t < 10) { p.speed = 11 + p.chainHeat * 5; p.mode = 'ground'; }
      else if (t < 25) {
        if (!gliding) { events.push({ type: 'glideOpen', pos: p.pos }); gliding = true; }
        p.mode = 'glide'; p.speed = 28 + 17 * Math.sin(t * 0.9); p.pitch = Math.sin(t * 0.9) < -0.3 ? -0.9 : 0.1; p.bank = Math.sin(t * 0.4);
      } else if (t < 30) {
        if (gliding) { events.push({ type: 'glideClose', pos: p.pos }, { type: 'slam', pos: p.pos, radius: 9, impact: 38 }); gliding = false; }
        p.mode = 'ground'; p.speed = 12; p.pitch = 0;
        if (Math.abs(t - 27) < dt / 2) events.push({ type: 'bounce', pos: p.pos, impact: 18 });
        if (Math.abs(t - 28.6) < dt / 2) events.push({ type: 'land', pos: p.pos, impact: 16 });
      } else if (t < 55) {
        p.mode = 'ground'; p.speed = 14;
        if (Math.abs(t - 30) < dt / 2) {
          for (let i = 0; i < 5; i += 1) events.push({ type: 'gong', pos: { x: i * 10, y: 4, z: 20 }, id: 500 + i, index: i, firstTime: true, litCount: i + 1 });
          events.push({ type: 'allGongs', pos: p.pos });
          p.festival = 25;
        }
        if (Math.abs(t - 42) < dt / 2) events.push({ type: 'slam', pos: p.pos, radius: 10, impact: 44 });
      } else if (t < 60) {
        if (Math.abs(t - 55) < dt / 2) events.push({ type: 'rescue', pos: p.pos });
        p.mode = 'rescue'; p.speed = 30;
        if (Math.abs(t - 58.6) < dt / 2) events.push({ type: 'land', pos: p.pos, impact: 20 });
      } else {
        p.mode = 'ground'; p.speed = 0;
      }
      if (p.festival > 0) p.festival = Math.max(0, p.festival - dt);
      // Swinging and hitting, holding the button most of the time.
      if (play && t >= nextSwing) {
        p.swingSide = p.swingSide === 1 ? -1 : 1;
        events.push({ type: 'whoosh', pos: p.pos });
        const targets = rng() < 0.75 ? 1 + Math.floor(rng() * (p.festival > 0 ? 4 : 2)) : 0;
        for (let i = 0; i < targets; i += 1) {
          p.chain += 1;
          events.push({
            type: 'hit', pos: { x: p.pos.x + rng() * 3 - 1.5, y: p.pos.y, z: p.pos.z + 2 }, dir: { x: 0, y: 0, z: 1 },
            id: id++, kind: kinds[Math.floor(rng() * kinds.length)], broke: rng() < 0.6, chain: p.chain, heat: p.chainHeat,
          });
        }
        nextSwing = t + (rng() < 0.85 ? 0.45 : 1.5);
      }
      const target = play ? Math.min(1, p.chain / 10) : 0;
      p.chainHeat += (target - p.chainHeat) * Math.min(1, dt * 0.5);
      if (!play) p.chain = 0;
      if (events.length) core.handle(events, POSE, p);
      core.update(p, p.festival > 0 ? [] : gongs, dt);
      maxVoices = Math.max(maxVoices, core.pool.count);
      if (t >= nextSecond) {
        samples.push({ t, nodes: tracker.live.size, events: retainedEvents(core.context.currentTime), voices: core.pool.live, notes: core.music.liveNotes });
        nextSecond += 1;
      }
    },
  }, true);
  const at = (s: number) => samples.reduce((a, b) => (Math.abs(b.t - s) < Math.abs(a.t - s) ? b : a));
  const maxNodes = Math.max(...samples.map((s) => s.nodes));
  const maxEvents = Math.max(...samples.map((s) => s.events));
  const firstHalf = Math.max(...samples.filter((s) => s.t <= 30).map((s) => s.events));
  const secondHalf = Math.max(...samples.filter((s) => s.t > 30 && s.t <= 60).map((s) => s.events));
  const end = at(67);
  const nodeBound = 1100;
  const eventBound = 2500;
  return {
    nodes: `${maxNodes} / ${at(30).nodes} / ${at(60).nodes} / ${end.nodes}`,
    events: `${maxEvents} / ${at(30).events} / ${at(60).events} / ${end.events}`,
    nodeTarget: `max <= ${nodeBound}; quiet <= 150`,
    eventTarget: `max <= ${eventBound}; no growth`,
    nodePass: maxNodes <= nodeBound && end.nodes <= 150,
    eventPass: maxEvents <= eventBound && secondHalf <= Math.max(firstHalf * 1.5, firstHalf + 200) && end.events <= 600,
    note: `busy minute: ${tracker.calls} automation calls in all; max ${maxVoices} voices at once; rendered 68 s in ${(r.ms / 1000).toFixed(1)} s; peak ${peakOf(r).toFixed(2)}`,
  };
};

// -----------------------------------------------------------------------------------------------
// Listening page: buttons play each sound live through the same code.

if (typeof document !== 'undefined' && document.querySelector('#sounds')) {
  const list = document.querySelector('#sounds')!;
  let live: { ctx: AudioContext; core: AudioCore } | null = null;
  const ensure = (): { ctx: AudioContext; core: AudioCore } => {
    if (!live) {
      const ctx = new AudioContext();
      live = { ctx, core: createAudioCore(ctx) };
    }
    void live.ctx.resume();
    return live;
  };
  for (const s of SOUNDS) {
    const button = document.createElement('button');
    button.textContent = s.name;
    button.addEventListener('click', () => {
      const { core } = ensure();
      core.handle(s.events(), POSE, { ...makePlayer(), ...(s.player ?? {}) });
    });
    list.append(button);
  }
  const music = document.createElement('button');
  music.textContent = 'music: festival for 20 s';
  music.addEventListener('click', () => {
    const { core } = ensure();
    const p = { ...makePlayer(), chainHeat: 1, festival: 20 };
    core.music.start();
    const timer = setInterval(() => core.update(p, [], 1 / 30), 33);
    setTimeout(() => { clearInterval(timer); core.music.stop(); }, 20_000);
  });
  list.append(music);
}
