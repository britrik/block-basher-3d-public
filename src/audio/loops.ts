import type { PlayerState } from '../sim/types';
import { chase, connect, disconnect, duck, retarget, setAt, type AudioBuses, type Buffers, type Ctx } from './engine';

/**
 * Held sounds live outside the voice pool, so stealing can never cut them.
 * Parameters change at a control rate of about 15 Hz and only when the change is audible,
 * and each change replaces what is pending, so no timeline grows during a long flight.
 */
const CONTROL_INTERVAL = 1 / 15;

const WIND_MIN_SPEED = 6;
const WIND_FULL_SPEED = 48;

interface WindChain {
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  bandL: BiquadFilterNode;
  bandR: BiquadFilterNode;
  rumble: GainNode;
  tremolo: GainNode;
  lfo: OscillatorNode;
  depth: GainNode;
  level: GainNode;
  duck: GainNode;
}

/** Looped noise through a bandpass whose frequency and gain follow speed, with a flutter in steep dives. */
export class Wind {
  private chain: WindChain | null = null;
  private sinceControl = CONTROL_INTERVAL;
  private silentFor = 0;
  private sent = { level: 0, frequency: 0, q: 0, rumble: 0, depth: 0, rate: 0 };

  constructor(
    private readonly context: Ctx,
    private readonly buses: AudioBuses,
    private readonly buffers: Buffers | null,
  ) {}

  get active(): boolean {
    return this.chain !== null;
  }

  update(player: PlayerState, dt: number): void {
    const speed = Number.isFinite(player.speed) ? Math.max(0, player.speed) : 0;
    const intensity = Math.max(0, Math.min(1, (speed - WIND_MIN_SPEED) / (WIND_FULL_SPEED - WIND_MIN_SPEED)));
    if (intensity <= 0 && !this.chain) return;
    if (!this.chain) {
      this.chain = this.build();
      if (!this.chain) return;
      this.sinceControl = CONTROL_INTERVAL;
    }

    if (intensity <= 0) {
      this.silentFor += dt;
      // Once it has faded out completely, take it down; at rest the wind is truly silent.
      if (this.silentFor > 0.8) {
        this.teardown();
        return;
      }
    } else {
      this.silentFor = 0;
    }

    this.sinceControl += dt;
    if (this.sinceControl < CONTROL_INTERVAL) return;
    this.sinceControl = 0;

    const c = this.chain;
    const now = this.context.currentTime;
    const level = 0.24 * intensity ** 1.3;
    const frequency = 250 + 1150 * intensity;
    const q = 0.9 + intensity * 1.3;
    const rumble = 0.8 * intensity ** 2;
    const steep = player.mode === 'glide' ? Math.max(0, Math.min(1, (-player.pitch - 0.45) / 0.4)) : 0;
    const depth = 0.45 * steep * Math.min(1, intensity * 1.5);
    const rate = 9 + 6 * intensity;

    const s = this.sent;
    if (changed(level, s.level, 0.04, 0.002)) { chase(c.level.gain, level, now, 0.1); s.level = level; }
    if (changed(frequency, s.frequency, 0.03, 1)) {
      chase(c.bandL.frequency, frequency, now, 0.12);
      chase(c.bandR.frequency, frequency * 1.17, now, 0.12);
      s.frequency = frequency;
    }
    if (changed(q, s.q, 0.05, 0.01)) { chase(c.bandL.Q, q, now, 0.2); chase(c.bandR.Q, q, now, 0.2); s.q = q; }
    if (changed(rumble, s.rumble, 0.05, 0.003)) { chase(c.rumble.gain, rumble, now, 0.15); s.rumble = rumble; }
    if (changed(depth, s.depth, 0.08, 0.01)) {
      // The tremolo swings around 1, so the flutter adds motion without losing level.
      chase(c.depth.gain, depth, now, 0.08);
      s.depth = depth;
    }
    if (changed(rate, s.rate, 0.05, 0.2)) { chase(c.lfo.frequency, rate, now, 0.2); s.rate = rate; }
  }

  /** The slam's 250 ms dip, on its own gain so the speed control never fights it. */
  duck(at: number): void {
    if (this.chain) duck(this.chain.duck.gain, at, 0.25);
  }

  dispose(): void {
    this.teardown();
  }

  private build(): WindChain | null {
    const b = this.buffers;
    if (!b) return null;
    const c = this.context;
    try {
      const now = c.currentTime;
      const air = c.createBufferSource();
      air.buffer = b.white;
      air.loop = true;
      const low = c.createBufferSource();
      low.buffer = b.brown;
      low.loop = true;
      const bandL = c.createBiquadFilter();
      const bandR = c.createBiquadFilter();
      bandL.type = 'bandpass';
      bandR.type = 'bandpass';
      setAt(bandL.frequency, 250, now);
      setAt(bandR.frequency, 290, now);
      const nodes: AudioNode[] = [air, low, bandL, bandR];
      const tremolo = c.createGain();
      const creator = c as Ctx & { createStereoPanner?: () => StereoPannerNode };
      if (typeof creator.createStereoPanner === 'function') {
        const panL = creator.createStereoPanner();
        const panR = creator.createStereoPanner();
        setAt(panL.pan, -0.45, now);
        setAt(panR.pan, 0.45, now);
        connect(air, bandL); connect(bandL, panL); connect(panL, tremolo);
        connect(air, bandR); connect(bandR, panR); connect(panR, tremolo);
        nodes.push(panL, panR);
      } else {
        connect(air, bandL); connect(bandL, tremolo);
        connect(air, bandR); connect(bandR, tremolo);
      }
      const lowpass = c.createBiquadFilter();
      lowpass.type = 'lowpass';
      setAt(lowpass.frequency, 160, now);
      const rumble = c.createGain();
      setAt(rumble.gain, 0, now);
      connect(low, lowpass); connect(lowpass, rumble); connect(rumble, tremolo);
      const lfo = c.createOscillator();
      setAt(lfo.frequency, 10, now);
      const depth = c.createGain();
      setAt(depth.gain, 0, now);
      setAt(tremolo.gain, 1, now);
      connect(lfo, depth); connect(depth, tremolo.gain);
      const level = c.createGain();
      setAt(level.gain, 0, now);
      const duckGain = c.createGain();
      setAt(duckGain.gain, 1, now);
      connect(tremolo, level); connect(level, duckGain); connect(duckGain, this.buses.sound);
      nodes.push(lowpass, rumble, lfo, depth, tremolo, level, duckGain);
      const offset = (now * 0.37) % 1.5;
      air.start(now, offset);
      low.start(now, (offset + 0.7) % 1.5);
      lfo.start(now);
      this.sent = { level: 0, frequency: 0, q: 0, rumble: 0, depth: 0, rate: 0 };
      this.silentFor = 0;
      return { nodes, sources: [air, low, lfo], bandL, bandR, rumble, tremolo, lfo, depth, level, duck: duckGain };
    } catch {
      return null;
    }
  }

  private teardown(): void {
    const c = this.chain;
    if (!c) return;
    this.chain = null;
    stopAndRelease(this.context, c.level.gain, c.sources, c.nodes, 0.03);
  }
}

interface CapeChain {
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  level: GainNode;
  panner: StereoPannerNode | null;
  lfo: OscillatorNode;
}

/** The held airy flutter of the open cape: bandpassed noise with a tremolo near 10 Hz. */
export class CapeFlutter {
  private chain: CapeChain | null = null;
  private sinceControl = 0;
  private openFor = 0;
  private sent = { level: 0, pan: 0, rate: 0 };

  constructor(
    private readonly context: Ctx,
    private readonly buses: AudioBuses,
    private readonly buffers: Buffers | null,
  ) {}

  get active(): boolean {
    return this.chain !== null;
  }

  open(pan: number): void {
    if (this.chain || !this.buffers) return;
    const c = this.context;
    try {
      const now = c.currentTime;
      const src = c.createBufferSource();
      src.buffer = this.buffers.white;
      src.loop = true;
      const band = c.createBiquadFilter();
      band.type = 'bandpass';
      setAt(band.frequency, 1100, now);
      setAt(band.Q, 0.8, now);
      const tremolo = c.createGain();
      setAt(tremolo.gain, 0.6, now);
      const lfo = c.createOscillator();
      setAt(lfo.frequency, 10, now);
      const depth = c.createGain();
      setAt(depth.gain, 0.4, now);
      connect(lfo, depth); connect(depth, tremolo.gain);
      const level = c.createGain();
      setAt(level.gain, 0, now);
      connect(src, band); connect(band, tremolo); connect(tremolo, level);
      const nodes: AudioNode[] = [src, band, tremolo, lfo, depth, level];
      let panner: StereoPannerNode | null = null;
      const creator = c as Ctx & { createStereoPanner?: () => StereoPannerNode };
      if (typeof creator.createStereoPanner === 'function') {
        panner = creator.createStereoPanner();
        setAt(panner.pan, clampPan(pan), now);
        connect(level, panner); connect(panner, this.buses.sound);
        nodes.push(panner);
      } else {
        connect(level, this.buses.sound);
      }
      src.start(now, (now * 0.61) % 1.5);
      lfo.start(now);
      retarget(level.gain, 0.05, now, 0.18);
      this.chain = { nodes, sources: [src, lfo], level, panner, lfo };
      this.sent = { level: 0.05, pan, rate: 10 };
      this.sinceControl = 0;
      this.openFor = 0;
    } catch {
      this.chain = null;
    }
  }

  close(): void {
    const c = this.chain;
    if (!c) return;
    this.chain = null;
    stopAndRelease(this.context, c.level.gain, c.sources, c.nodes, 0.04);
  }

  update(player: PlayerState, dt: number): void {
    const c = this.chain;
    if (!c) return;
    this.openFor += dt;
    if (player.mode !== 'glide' && this.openFor > 0.25) {
      this.close();
      return;
    }
    this.sinceControl += dt;
    if (this.sinceControl < CONTROL_INTERVAL) return;
    this.sinceControl = 0;
    const now = this.context.currentTime;
    const speed = Math.max(0, Math.min(45, player.speed || 0));
    const level = 0.035 + 0.05 * (speed / 45);
    const pan = clampPan((player.bank || 0) * 0.4);
    const rate = 9 + 5 * (speed / 45);
    const s = this.sent;
    if (changed(level, s.level, 0.06, 0.002)) { chase(c.level.gain, level, now, 0.12); s.level = level; }
    if (c.panner && changed(pan, s.pan, 0, 0.05)) { chase(c.panner.pan, pan, now, 0.15); s.pan = pan; }
    if (changed(rate, s.rate, 0.05, 0.2)) { chase(c.lfo.frequency, rate, now, 0.2); s.rate = rate; }
  }

  dispose(): void {
    this.close();
  }
}

const changed = (next: number, last: number, relative: number, absolute: number): boolean =>
  Math.abs(next - last) > Math.max(absolute, Math.abs(last) * relative);

const clampPan = (pan: number): number => (Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0);

/** Fades a held chain out, stops it, and disconnects everything once it has stopped. */
const stopAndRelease = (
  context: Ctx, level: AudioParam, sources: AudioScheduledSourceNode[], nodes: AudioNode[], fade: number,
): void => {
  const now = context.currentTime;
  retarget(level, 0, now, fade);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    for (const node of nodes) disconnect(node);
  };
  const first = sources[0];
  if (first) first.onended = release;
  for (const source of sources) {
    try { source.stop(now + fade + 0.01); } catch { release(); }
  }
  // Belt and braces where onended never arrives.
  const timer = (globalThis as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout;
  if (typeof timer === 'function' && !('startRendering' in context)) timer(release, (fade + 0.3) * 1000);
};
