import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudio, createAudioCore, respectSilentMode } from '../src/audio';
import { SHAPES, duck, envelopeCurve } from '../src/audio/engine';
import { MediaBank, MEDIA_URLS, type MediaName } from '../src/audio/media';
import { LOOP_LENGTH } from '../src/audio/music';
import type { PlayerState, SimEvent, TargetState } from '../src/sim/types';

class FakeParam {
  static calls = 0;
  value = 0;
  last = 0;
  holds = 0;
  private track(value: number): void { FakeParam.calls += 1; this.value = value; this.last = value; }
  setValueAtTime(value: number): void { this.track(value); }
  linearRampToValueAtTime(value: number): void { this.track(value); }
  exponentialRampToValueAtTime(value: number): void { this.track(value); }
  setTargetAtTime(value: number): void { this.track(value); }
  setValueCurveAtTime(curve: Float32Array): void { this.track(curve[curve.length - 1]); }
  cancelScheduledValues(): void { FakeParam.calls += 1; }
  cancelAndHoldAtTime(): void { this.holds += 1; FakeParam.calls += 1; }
}

class FakeNode {
  static disconnected = 0;
  connected = 0;
  connect(): FakeNode { this.connected += 1; return this; }
  disconnect(): void { FakeNode.disconnected += 1; }
}

class FakeSource extends FakeNode {
  onended: (() => void) | null = null;
  buffer: FakeBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  frequency = new FakeParam();
  detune = new FakeParam();
  playbackRate = new FakeParam();
  type: OscillatorType = 'sine';
  started: number | null = null;
  startOffset: number | null = null;
  stoppedAt: number | null = null;
  constructor(readonly context: FakeAudioContext) { super(); }
  start(when = 0, offset = 0): void { this.started = when; this.startOffset = offset; }
  stops: Array<{ when: number; now: number }> = [];
  stop(when = 0): void { this.stoppedAt = when; this.stops.push({ when, now: this.context.currentTime }); }
  finish(): void { this.onended?.(); }
}

class FakeGain extends FakeNode { gain = new FakeParam(); }
class FakeFilter extends FakeNode { frequency = new FakeParam(); Q = new FakeParam(); type: BiquadFilterType = 'lowpass'; }
class FakeCompressor extends FakeNode {
  threshold = new FakeParam(); knee = new FakeParam(); ratio = new FakeParam(); attack = new FakeParam(); release = new FakeParam();
}
class FakePanner extends FakeNode { pan = new FakeParam(); }
class FakeShaper extends FakeNode { curve: Float32Array | null = null; oversample: OverSampleType = 'none'; }
class FakeBuffer {
  readonly duration: number;
  constructor(readonly length: number, readonly sampleRate: number) { this.duration = length / sampleRate; }
  getChannelData(): Float32Array { return new Float32Array(this.length); }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  currentTime = 0;
  sampleRate = 44_100;
  destination = new FakeNode();
  sources: FakeSource[] = [];
  panners: FakePanner[] = [];
  buffers: FakeBuffer[] = [];
  resumes = 0;
  suspends = 0;
  state: string | undefined = undefined;
  private listeners: Array<() => void> = [];

  constructor() { FakeAudioContext.instances.push(this); }
  createGain(): FakeGain { return new FakeGain(); }
  createDynamicsCompressor(): FakeCompressor { return new FakeCompressor(); }
  createOscillator(): FakeSource { const source = new FakeSource(this); this.sources.push(source); return source; }
  createBufferSource(): FakeSource { const source = new FakeSource(this); this.sources.push(source); return source; }
  createBiquadFilter(): FakeFilter { return new FakeFilter(); }
  createStereoPanner(): FakePanner { const panner = new FakePanner(); this.panners.push(panner); return panner; }
  createWaveShaper(): FakeShaper { return new FakeShaper(); }
  createBuffer(_channels: number, length: number, rate: number): FakeBuffer {
    const buffer = new FakeBuffer(length, rate);
    this.buffers.push(buffer);
    return buffer;
  }
  decodeAudioData(data: ArrayBuffer): Promise<FakeBuffer> {
    const buffer = new FakeBuffer(Math.max(44_100, data.byteLength * 100), this.sampleRate);
    this.buffers.push(buffer);
    return Promise.resolve(buffer);
  }
  resume(): Promise<void> {
    this.resumes += 1;
    if (this.state !== undefined) this.setState('running');
    return Promise.resolve();
  }
  suspend(): Promise<void> { this.suspends += 1; return Promise.resolve(); }
  addEventListener(_type: string, fn: () => void): void { this.listeners.push(fn); }
  setState(state: string): void {
    this.state = state;
    for (const fn of this.listeners) fn();
  }
}

/** A context that is already running, as a real one is when created inside a press. */
class RunningAudioContext extends FakeAudioContext {
  constructor() { super(); this.state = 'running'; }
}

const savedAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
const install = (ctor: unknown): void => { (globalThis as { AudioContext?: unknown }).AudioContext = ctor; };
const pose = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0 };
const makePlayer = (): PlayerState => ({
  pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0,
  mode: 'ground', speed: 0, modeTime: 0, swingTime: -1, swingSide: 1, chain: 0, chainHeat: 0, festival: 0, riding: -1, dizzy: 0, perch: -1, swing: 0, flipPitch: 0, flipRoll: 0, coasting: -1,
});
const player = makePlayer();
const hit = (id: number, kind: 'puffball' | 'tree' | 'boulder' | 'crystal' | 'floater' = 'puffball'): SimEvent => ({
  type: 'hit', pos: { x: 1, y: 0, z: 2 }, dir: { x: 0, y: 0, z: 1 }, id,
  kind, broke: true, chain: 1, heat: 0.2,
});
const gong = (index: number): SimEvent => ({ type: 'gong', pos: { x: 0, y: 0, z: 5 }, id: 90 + index, index, firstTime: true, litCount: 1 });
const asContext = (fake: FakeAudioContext): BaseAudioContext => fake as unknown as BaseAudioContext;
const recordedBuffers = (): Partial<Record<MediaName, AudioBuffer>> => {
  const loop = (seconds: number): AudioBuffer => new FakeBuffer(seconds * 44_100, 44_100) as unknown as AudioBuffer;
  return {
    funk: loop(60), highlife: loop(72), soar: loop(62), brass: loop(25),
    capybara1: loop(0.5), capybara2: loop(0.55), leopard1: loop(0.5), leopard2: loop(0.55),
    dragon1: loop(0.65), dragon2: loop(0.7), fire1: loop(0.9), fire2: loop(0.95),
  };
};
const allUrls = (url: string): Record<MediaName, string> => Object.fromEntries(
  (Object.keys(MEDIA_URLS) as MediaName[]).map(name => [name, url]),
) as Record<MediaName, string>;

afterEach(() => {
  FakeAudioContext.instances = [];
  FakeNode.disconnected = 0;
  FakeParam.calls = 0;
  if (savedAudioContext === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext;
  else install(savedAudioContext);
});

describe('audio', () => {
  it('unlocks idempotently without OfflineAudioContext', () => {
    expect((globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext).toBeUndefined();
    install(FakeAudioContext);
    const audio = createAudio();
    audio.unlock();
    audio.unlock();
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(FakeAudioContext.instances[0].resumes).toBe(2);
    expect(audio.state.unlocked).toBe(true);
  });

  it('plays a silent sample of at least 100 ms inside the press, and does nothing more once running', () => {
    install(FakeAudioContext);
    const audio = createAudio();
    audio.unlock();
    const ctx = FakeAudioContext.instances[0];
    const silent = ctx.sources.find((s) => s.buffer && s.buffer.duration >= 0.1 && s.buffer.duration < 0.2);
    expect(silent?.started).not.toBeNull();
    ctx.setState('running');
    const sources = ctx.sources.length;
    const resumes = ctx.resumes;
    audio.unlock();
    audio.unlock();
    expect(ctx.sources.length).toBe(sources);
    expect(ctx.resumes).toBe(resumes);
  });

  it('does nothing safely when Web Audio is absent', () => {
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    const audio = createAudio();
    expect(() => {
      audio.unlock();
      audio.handle([hit(1)], pose);
      audio.handle([hit(1)], pose, player);
      audio.update(player, [] as TargetState[], 1 / 60);
      audio.setLevels(Number.NaN, Infinity);
      audio.suspend();
      audio.resume();
    }).not.toThrow();
    expect(audio.state.available).toBe(false);
  });

  it('caps voices and disconnects completed node graphs', () => {
    install(FakeAudioContext);
    const audio = createAudio();
    audio.unlock();
    audio.handle(Array.from({ length: 12 }, (_, id) => hit(id)), pose);
    expect(audio.state.activeVoices).toBeLessThanOrEqual(24);
    for (const source of FakeAudioContext.instances[0].sources) source.finish();
    expect(audio.state.activeVoices).toBe(0);
    expect(FakeNode.disconnected).toBeGreaterThan(0);
  });

  it('never exceeds 24 voices and fades stolen ones instead of cutting them', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    const kinds = ['puffball', 'tree', 'boulder', 'crystal', 'floater'] as const;
    for (let i = 0; i < 80; i += 1) {
      core.handle(i % 8 === 0 ? [gong(i % 5)] : [hit(i, kinds[i % 5])], pose, player);
      expect(core.pool.count).toBeLessThanOrEqual(24);
      ctx.currentTime += 0.01;
    }
    // Stolen voices are stopped a second time, after a fade of about 20 ms, never at once.
    const stolen = ctx.sources.filter((s) => s.stops.length > 1);
    expect(stolen.length).toBeGreaterThan(0);
    for (const s of stolen) {
      const last = s.stops[s.stops.length - 1];
      expect(last.when - last.now).toBeGreaterThanOrEqual(0.015);
      expect(last.when - last.now).toBeLessThan(0.05);
    }
  });

  it('reuses envelope curves and holds the current ducking value', () => {
    const a = envelopeCurve(SHAPES.knock, 0.5001, 0.2);
    const b = envelopeCurve(SHAPES.knock, 0.5002, 0.2);
    expect(a).toBe(b);
    const param = new FakeParam();
    param.value = 0.73;
    duck(param as unknown as AudioParam, 2, 0.3);
    expect(param.holds).toBe(1);
    expect(param.last).toBe(1);
  });

  it('uses an ambient audio session when the platform provides one', () => {
    const host = { navigator: { audioSession: { type: 'playback' } } };
    respectSilentMode(host as unknown as typeof globalThis);
    expect(host.navigator.audioSession.type).toBe('ambient');
  });

  it('clamps levels', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    expect(core.setLevels(-2, 4)).toEqual({ sound: 0, music: 1 });
    expect((core.buses.sound.gain as unknown as FakeParam).last).toBe(0);
    expect((core.buses.music.gain as unknown as FakeParam).last).toBe(1);
    expect(core.setLevels(Number.NaN, 0.25)).toEqual({ sound: 0, music: 0.25 });
  });

  it('clamps levels and stops new scheduling while suspended', () => {
    install(FakeAudioContext);
    const audio = createAudio();
    audio.unlock();
    audio.setLevels(-2, 4);
    audio.handle([hit(1)], pose);
    const beforeSuspend = FakeAudioContext.instances[0].sources.length;
    audio.suspend();
    audio.handle([hit(2)], pose);
    audio.update(player, [], 1 / 60);
    expect(FakeAudioContext.instances[0].sources).toHaveLength(beforeSuspend);
    expect(audio.state.suspended).toBe(true);
  });

  it('brings the flutter of the cape back after a pause in mid glide, and only then', () => {
    install(RunningAudioContext);
    const flutters = (): number => FakeAudioContext.instances[0].sources.filter(s => s.loop && s.buffer !== null).length;
    const flying = { ...makePlayer(), mode: 'glide' as const, speed: 20 };
    for (const [after, extra] of [[flying, 1], [{ ...flying, coasting: 40 }, 1], [makePlayer(), 0]] as const) {
      FakeAudioContext.instances = [];
      const audio = createAudio();
      audio.unlock();
      audio.handle([{ type: 'glideOpen', pos: { x: 0, y: 0, z: 0 } }], pose, flying);
      // The wind starts here, so that only the cape can add a loop later.
      for (let i = 0; i < 30; i += 1) audio.update(flying, [], 1 / 60);
      audio.suspend();
      const before = flutters();
      audio.resume();
      audio.update(after, [], 1 / 60);
      audio.update(after, [], 1 / 60);
      expect(flutters() - before).toBe(extra);
    }
  });

  it('a press during pause does not unpause sound or restart the music', () => {
    install(RunningAudioContext);
    const audio = createAudio();
    audio.unlock();
    audio.suspend();
    const ctx = FakeAudioContext.instances[0];
    ctx.setState('suspended');
    const before = ctx.sources.length;
    audio.unlock();
    ctx.currentTime += 1;
    audio.update(player, [], 1 / 60);
    audio.handle([hit(3)], pose);
    expect(audio.state.suspended).toBe(true);
    // Only the silent unlock sample may have been added.
    expect(ctx.sources.slice(before).every((s) => s.buffer !== null && s.buffer.duration <= 0.2)).toBe(true);
  });

  it('drops sound while iOS has interrupted the context, and the next press brings it back', () => {
    install(RunningAudioContext);
    const audio = createAudio();
    audio.unlock();
    const ctx = FakeAudioContext.instances[0];
    audio.update(player, [], 1 / 60);
    ctx.setState('interrupted');
    expect(audio.state.blocked).toBe(true);
    const before = ctx.sources.length;
    audio.handle([hit(4)], pose);
    audio.update(player, [], 1 / 60);
    expect(ctx.sources.length).toBe(before);

    audio.unlock();
    expect(ctx.resumes).toBe(1);
    expect(audio.state.blocked).toBe(false);
    expect(audio.state.suspended).toBe(false);
    const afterUnlock = ctx.sources.length;
    audio.handle([hit(5)], pose);
    expect(ctx.sources.length).toBeGreaterThan(afterUnlock);
  });

  it('pans the whoosh by swingSide', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    const whoosh: SimEvent = { type: 'whoosh', pos: { x: 0, y: 0, z: 0 } };
    core.handle([whoosh], pose, { ...makePlayer(), swingSide: 1 });
    const right = ctx.panners[ctx.panners.length - 1].pan.last;
    core.handle([whoosh], pose, { ...makePlayer(), swingSide: -1 });
    const left = ctx.panners[ctx.panners.length - 1].pan.last;
    expect(right).toBeCloseTo(0.65);
    expect(left).toBeCloseTo(-0.65);
  });

  it('keeps the wind out of the voice pool, and silent and torn down at rest', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    const flying = { ...makePlayer(), speed: 30, mode: 'glide' as const };
    for (let i = 0; i < 30; i += 1) { core.update(flying, [], 1 / 60); ctx.currentTime += 1 / 60; }
    expect(core.wind.active).toBe(true);
    for (let i = 0; i < 60; i += 1) core.handle([hit(100 + i), gong(i % 5)], pose, flying);
    core.update(flying, [], 1 / 60);
    expect(core.wind.active).toBe(true);
    for (let i = 0; i < 90; i += 1) { core.update(makePlayer(), [], 1 / 60); ctx.currentTime += 1 / 60; }
    expect(core.wind.active).toBe(false);
  });

  it('changes the wind at a control rate, not every frame', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    core.music.stop();
    const flying = { ...makePlayer(), mode: 'glide' as const };
    FakeParam.calls = 0;
    for (let i = 0; i < 600; i += 1) {
      flying.speed = 20 + 20 * Math.sin(i / 60);
      flying.pitch = Math.sin(i / 90);
      core.update(flying, [], 1 / 60);
      ctx.currentTime += 1 / 60;
    }
    // Ten seconds at 60 frames: at most 15 updates a second across a handful of parameters.
    expect(FakeParam.calls).toBeGreaterThan(0);
    expect(FakeParam.calls).toBeLessThan(1200);
  });

  it('never schedules music in the past, even after a hitch', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    core.music.start();
    const busy = { ...makePlayer(), chainHeat: 1, festival: 10 };
    for (let i = 0; i < 400; i += 1) {
      const before = ctx.sources.length;
      core.update(busy, [], 1 / 60);
      for (const s of ctx.sources.slice(before)) expect(s.started ?? 0).toBeGreaterThanOrEqual(ctx.currentTime);
      ctx.currentTime += i % 50 === 49 ? 0.2 : 1 / 60;
      for (const s of ctx.sources) if (s.stoppedAt !== null && s.stoppedAt < ctx.currentTime) s.finish();
    }
    expect(core.music.liveNotes).toBeLessThan(40);
  });

  it('hums unlit gongs every 5 s within 110 m, staggered, and stays quiet beyond', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    core.music.stop();
    const target = (id: number, index: number, z: number): TargetState => ({
      def: { id, kind: 'gong', pos: { x: 0, y: 0, z }, radius: 1, height: 2, scale: 1, yaw: 0, gongIndex: index },
      hitsLeft: 1, alive: true, sinceHit: 99, hitDir: { x: 0, y: 0, z: 1 }, grow: 1, regrowIn: 0, lit: false,
    });
    const near = [target(1, 0, 20), target(2, 1, 40)];
    const far = [target(3, 2, 200)];
    core.handle([], pose, null);
    const starts: number[] = [];
    for (let i = 0; i < 60 * 12; i += 1) {
      const before = ctx.sources.length;
      core.update(makePlayer(), [...near, ...far], 1 / 60);
      if (ctx.sources.length > before) starts.push(ctx.currentTime);
      ctx.currentTime += 1 / 60;
    }
    // Gong 0 at 1, 6 and 11 s; gong 1 at 2 and 7 s; the far one never.
    expect(starts.length).toBe(5);
    expect(starts[1] - starts[0]).toBeCloseTo(1, 1);
    expect(starts[2] - starts[0]).toBeCloseTo(5, 1);
  });

  it('adds scenery, friend and fire voices while rate-limiting animal takes', () => {
    const ctx = new FakeAudioContext();
    const buffers = recordedBuffers();
    const core = createAudioCore(asContext(ctx), { media: { buffers } });
    const pos = { x: 0, y: 0, z: 2 };
    core.handle([
      { type: 'clonk', pos, dir: { x: 0, y: 0, z: -1 }, surface: 'trunk', id: 4 },
      { type: 'clonk', pos, dir: { x: 0, y: 0, z: -1 }, surface: 'mushroom', id: 1 },
      { type: 'clonk', pos, dir: { x: 0, y: 0, z: -1 }, surface: 'rock', id: -1 },
      { type: 'friend', action: 'bop', pos, id: 0, kind: 'capybara' },
      { type: 'friend', action: 'join', pos, id: 1, kind: 'capybara' },
      { type: 'friend', action: 'pounce', pos, id: 5, kind: 'leopard' },
      { type: 'friend', action: 'arrive', pos, id: 5, kind: 'leopard' },
      { type: 'friend', action: 'mount', pos, id: 8, kind: 'dragon' },
      { type: 'friend', action: 'dismount', pos, id: 8, kind: 'dragon' },
      { type: 'fire', pos, dir: { x: 0, y: 0, z: 1 }, range: 26, id: 8 },
    ], pose, makePlayer());
    const capy1 = buffers.capybara1 as unknown as FakeBuffer;
    const capy2 = buffers.capybara2 as unknown as FakeBuffer;
    const fire1 = buffers.fire1 as unknown as FakeBuffer;
    const capyTakes = ctx.sources.filter(source => source.buffer === capy1 || source.buffer === capy2);
    expect(capyTakes).toHaveLength(1);
    expect(capyTakes[0]!.playbackRate.last).toBeGreaterThanOrEqual(0.92);
    expect(capyTakes[0]!.playbackRate.last).toBeLessThanOrEqual(1.1);
    expect(ctx.sources.some(source => source.buffer === fire1)).toBe(true);

    ctx.currentTime = 0.51;
    core.handle([{ type: 'friend', action: 'join', pos, id: 1, kind: 'capybara' }], pose, makePlayer());
    const later = ctx.sources.filter(source => source.buffer === capy1 || source.buffer === capy2);
    expect(later).toHaveLength(2);
    expect(later[0]!.buffer).not.toBe(later[1]!.buffer);
  });

  it('routes every toy, perch, trick and coaster event through positioned limited voices', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    const pos = { x: 12, y: 4, z: 8 };
    const toy = (kind: 'drum' | 'bellflower' | 'jelly' | 'melon' | 'lantern' | 'popcorn' | 'cloud' | 'puffer', action: 'whack' | 'fire' | 'bounce' | 'pop' | 'finale', id: number): SimEvent => ({
      type: 'toy', action, kind, variant: id % 5, pos, dir: { x: 0, y: 0, z: 1 }, id, strength: 0.8,
    });
    const events: SimEvent[] = [
      toy('drum', 'whack', 1), toy('bellflower', 'whack', 2), toy('jelly', 'whack', 3),
      toy('melon', 'whack', 4), toy('melon', 'bounce', 5), toy('lantern', 'whack', 6), toy('lantern', 'fire', 7),
      toy('popcorn', 'whack', 8), toy('popcorn', 'fire', 9), toy('popcorn', 'pop', 10),
      toy('cloud', 'whack', 11), toy('cloud', 'fire', 12), toy('puffer', 'whack', 13), toy('puffer', 'fire', 14),
      toy('drum', 'finale', 15),
      { type: 'perch', action: 'grab', pos, id: 2 }, { type: 'perch', action: 'hang', pos, id: 2 },
      { type: 'trick', trick: 'roll', side: 1, pos }, { type: 'trick', trick: 'loop', side: -1, pos },
      { type: 'trick', trick: 'plunge', side: 1, pos },
      { type: 'coaster', action: 'board', pos }, { type: 'coaster', action: 'crest', pos },
      { type: 'coaster', action: 'drop', pos }, { type: 'coaster', action: 'finish', pos },
    ];
    core.handle(events, pose, makePlayer());
    expect(ctx.sources.length).toBeGreaterThan(35);
    expect(core.pool.count).toBeLessThanOrEqual(24);
    expect(ctx.panners.length).toBeGreaterThan(0);
    expect(ctx.panners.every(panner => Number.isFinite(panner.pan.last) && Math.abs(panner.pan.last) <= 1)).toBe(true);
    expect(ctx.panners.some(panner => panner.pan.last < 0)).toBe(true);
  });

  it('keeps increasing wind to the coaster cap at 48 m/s', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx));
    const flying = { ...makePlayer(), mode: 'glide' as const, speed: 40 };
    core.update(flying, [], 0.1);
    const at40 = (core.wind as unknown as { sent: { level: number } }).sent.level;
    flying.speed = 48;
    ctx.currentTime += 0.1;
    core.update(flying, [], 0.1);
    const at48 = (core.wind as unknown as { sent: { level: number } }).sent.level;
    expect(at48).toBeGreaterThan(at40);
    expect(at48).toBeCloseTo(0.24, 4);
  });

  it('crossfades to soar only after a sustained glide and waits before returning', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx), { media: { buffers: recordedBuffers() } });
    const flying = { ...makePlayer(), mode: 'glide' as const };
    core.music.start();
    core.update(flying, [], 0);
    expect(core.music.debug.selected).toBe('funk');
    const funk = ctx.sources.at(-1)!;
    expect(funk.loopStart).toBeCloseTo(0.15, 9);
    expect(funk.loopEnd).toBeCloseTo(0.15 + LOOP_LENGTH.funk, 7);
    expect(funk.startOffset).toBeCloseTo(0.15, 9);

    ctx.currentTime = 1.19;
    core.update(flying, [], 1.19);
    expect(core.music.debug.selected).toBe('funk');
    ctx.currentTime = 1.21;
    core.update(flying, [], 0.02);
    expect(core.music.debug.selected).toBe('soar');

    const hopping = { ...makePlayer(), mode: 'air' as const };
    ctx.currentTime = 2;
    core.update(hopping, [], 0.1);
    ctx.currentTime = 3.99;
    core.update(hopping, [], 0.1);
    expect(core.music.debug.selected).toBe('soar');
    ctx.currentTime = 4.01;
    core.update(hopping, [], 0.02);
    expect(core.music.debug.selected).toBe('funk');
  });

  it('turns a fade round from the level it has reached, without a jump', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx), { media: { buffers: recordedBuffers() } });
    const flying = { ...makePlayer(), mode: 'glide' as const };
    const walking = makePlayer();
    core.music.start();
    core.update(walking, [], 0);
    ctx.currentTime = 10;
    core.update(flying, [], 0.1);
    ctx.currentTime = 11.3;
    core.update(flying, [], 0.1);
    expect(core.music.debug.selected).toBe('soar');
    ctx.currentTime = 11.4;
    core.update(walking, [], 0.1);
    const tracks = (core.music as unknown as { tracks: Map<string, { gain: { gain: FakeParam } }> }).tracks;
    const funk = tracks.get('funk')!.gain.gain;
    const starts: number[] = [];
    const set = funk.setValueAtTime.bind(funk);
    funk.setValueAtTime = value => { starts.push(value); set(value); };
    ctx.currentTime = 13.41;
    core.update(walking, [], 0.1);
    expect(core.music.debug.selected).toBe('funk');
    expect(starts[0]).toBeGreaterThan(0.01);
    expect(starts[0]).toBeLessThan(0.15);
  });

  it('does not treat an ordinary hop as sky music', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx), { media: { buffers: recordedBuffers() } });
    const hopping = { ...makePlayer(), mode: 'air' as const };
    core.music.start();
    core.update(hopping, [], 0);
    ctx.currentTime = 12;
    core.update(hopping, [], 0.1);
    expect(core.music.debug.selected).toBe('funk');
  });

  it('starts brass from the beginning on a festival rise and returns when it ends', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx), { media: { buffers: recordedBuffers() } });
    const festive = { ...makePlayer(), festival: 25 };
    core.music.start();
    core.update(makePlayer(), [], 0);
    ctx.currentTime = 3;
    core.update(festive, [], 0.1);
    expect(core.music.debug.selected).toBe('brass');
    const brass = ctx.sources.at(-1)!;
    expect(brass.loop).toBe(false);
    expect(brass.startOffset).toBe(0);
    brass.finish();
    ctx.currentTime = 3.1;
    core.update(festive, [], 0.1);
    expect(core.music.debug.selected).toBe('funk');
  });

  it('skips a failed file once and keeps the ordered loading queue moving', async () => {
    const ctx = new FakeAudioContext();
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const value = String(url);
      calls.push(value);
      return {
        ok: value !== 'bad-funk', status: value === 'bad-funk' ? 404 : 200,
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as Response;
    });
    const urls = { ...allUrls('clip'), funk: 'bad-funk', soar: 'good-soar', brass: 'good-brass', highlife: 'good-highlife' };
    const bank = new MediaBank(asContext(ctx), { urls, fetch: fetcher as typeof fetch });
    bank.start();
    await bank.settled();
    expect(calls.slice(0, 4)).toEqual(['bad-funk', 'good-soar', 'good-brass', 'good-highlife']);
    expect(bank.state('funk')).toBe('failed');
    expect(bank.state('soar')).toBe('ready');
    expect(bank.state('highlife')).toBe('compressed');
    await bank.decode('funk');
    expect(calls.filter(url => url === 'bad-funk')).toHaveLength(1);
  });

  it('decodes data URLs in slices without ever calling fetch', async () => {
    const ctx = new FakeAudioContext();
    const fetcher = vi.fn();
    let clock = 0;
    const yields = vi.fn(async () => undefined);
    const payload = btoa(String.fromCharCode(...new Uint8Array(96_000)));
    const bank = new MediaBank(asContext(ctx), {
      urls: allUrls(`data:audio/mpeg;base64,${payload}`),
      fetch: fetcher as typeof fetch,
      now: () => { clock += 3.2; return clock; },
      yieldTask: yields,
    });
    bank.start();
    await bank.settled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(yields).toHaveBeenCalled();
    expect(bank.state('funk')).toBe('ready');
    expect(bank.state('highlife')).toBe('compressed');
  });

  it('keeps highlife compressed until two funk loops, then drops the old decoded ground loop', async () => {
    const ctx = new FakeAudioContext();
    const tiny = 'data:audio/mpeg;base64,AQIDBA==';
    const core = createAudioCore(asContext(ctx), { media: { urls: allUrls(tiny), fetch: vi.fn() as unknown as typeof fetch } });
    core.music.start();
    await core.media.settled();
    core.update(makePlayer(), [], 0);
    expect(core.media.snapshot('highlife').decoded).toBe(false);

    ctx.currentTime = LOOP_LENGTH.funk * 2 + 0.01;
    core.update(makePlayer(), [], 0.1);
    await Promise.resolve();
    await Promise.resolve();
    expect(core.media.snapshot('highlife').decoded).toBe(true);

    ctx.currentTime = LOOP_LENGTH.funk * 3 - 0.05;
    core.update(makePlayer(), [], 0.1);
    expect(core.music.debug.selected).toBe('highlife');
    ctx.currentTime = LOOP_LENGTH.funk * 3 + 2.6;
    core.update(makePlayer(), [], 0.1);
    expect(core.media.snapshot('funk').decoded).toBe(false);
    expect(core.media.snapshot('funk').compressedBytes).toBeGreaterThan(0);
    expect(core.music.debug.decoded).toEqual(expect.arrayContaining(['highlife', 'soar', 'brass']));
    expect(core.music.debug.decoded).not.toContain('funk');
  });

  it('lets a silent ground loop go when its turn passes during a long glide', async () => {
    const ctx = new FakeAudioContext();
    const tiny = 'data:audio/mpeg;base64,AQIDBA==';
    const core = createAudioCore(asContext(ctx), { media: { urls: allUrls(tiny), fetch: vi.fn() as unknown as typeof fetch } });
    core.music.start();
    await core.media.settled();
    const run = async (from: number, to: number, mode: 'ground' | 'glide'): Promise<void> => {
      for (let t = from; t < to; t += 0.25) {
        ctx.currentTime = t;
        core.update({ ...makePlayer(), mode, modeTime: t - from }, [], 0.25);
        await Promise.resolve();
        await Promise.resolve();
        if (mode === 'glide' && t > from + 3) expect(core.music.debug.selected).toBe('soar');
      }
    };
    await run(0, 10, 'ground');
    await run(10, LOOP_LENGTH.funk * 3 + 5, 'glide');
    expect(core.music.debug.ground).toBe('highlife');
    expect(core.media.snapshot('funk').decoded).toBe(false);
    expect(core.media.snapshot('highlife').decoded).toBe(true);
  });

  it('preserves loop position across stop and resume', () => {
    const ctx = new FakeAudioContext();
    const core = createAudioCore(asContext(ctx), { media: { buffers: recordedBuffers() } });
    core.music.start();
    core.update(makePlayer(), [], 0);
    ctx.currentTime = 10;
    core.music.stop();
    ctx.currentTime = 30;
    core.music.start();
    core.update(makePlayer(), [], 0);
    const resumed = ctx.sources.at(-1)!;
    expect(resumed.startOffset).toBeCloseTo(10.15, 7);
  });
});
