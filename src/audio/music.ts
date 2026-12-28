import type { PlayerState } from '../sim/types';
import { chase, connect, disconnect, setAt, type AudioBuses, type Ctx } from './engine';
import { MediaBank, type MediaName } from './media';

export type MusicTrack = 'funk' | 'highlife' | 'soar' | 'brass';
type LoopTrack = Exclude<MusicTrack, 'brass'>;

export const LOOP_LENGTH: Readonly<Record<LoopTrack, number>> = {
  funk: 55.38435,
  highlife: 69.81782,
  soar: 60,
};

const LOOP_PAD = 0.15;
const FADE_IN = 1.8;
const FADE_OUT = 2.5;
const BRASS_IN = 0.25;
const RETURN_WINDOW = 20;
const HEAT_CONTROL_INTERVAL = 1 / 15;
/** The masters are -16 LUFS. This puts a normal passage about 12 dB below a typical hit. */
const MUSIC_LEVEL = 0.16;

const FADE_POINTS = 64;

interface TrackState {
  readonly name: MusicTrack;
  readonly gain: GainNode;
  readonly filter: BiquadFilterNode | null;
  source: AudioBufferSourceNode | null;
  generation: number;
  sourceAt: number;
  offset: number;
  savedAt: number;
  silentAt: number;
  releaseAt: number;
  dropAfterFade: boolean;
  preserved: boolean;
  fadeFrom: number;
  fadeTo: number;
  fadeAt: number;
  fadeFor: number;
}

export interface MusicDebugState {
  selected: MusicTrack | null;
  ground: 'funk' | 'highlife';
  running: boolean;
  glideFor: number;
  decoded: MusicTrack[];
  sources: MusicTrack[];
}

/** Recorded loop transport, mode selection, crossfades and decoded-buffer lifetime. */
export class Music {
  private readonly tracks = new Map<MusicTrack, TrackState>();
  private selected: MusicTrack | null = null;
  private ground: 'funk' | 'highlife' = 'funk';
  private running = false;
  private glideAt = Number.POSITIVE_INFINITY;
  private leftGlideAt = Number.NEGATIVE_INFINITY;
  private skyLatched = false;
  private festivalWas = false;
  private brassFinished = false;
  private groundEpoch = Number.NaN;
  private groundDecodeAsked = false;
  private groundSwitchAt = Number.POSITIVE_INFINITY;
  private sinceHeatControl = HEAT_CONTROL_INTERVAL;
  private sentHeat = -1;
  private lastUpdate = 0;

  constructor(
    private readonly context: Ctx,
    buses: AudioBuses,
    private readonly media: MediaBank,
  ) {
    const now = context.currentTime;
    for (const name of ['funk', 'highlife', 'soar', 'brass'] as const) {
      const gain = context.createGain();
      setAt(gain.gain, 0, now);
      let filter: BiquadFilterNode | null = null;
      if (name === 'funk' || name === 'highlife') {
        filter = context.createBiquadFilter();
        filter.type = 'lowpass';
        setAt(filter.frequency, 5000, now);
        setAt(filter.Q, 0.5, now);
        connect(filter, gain);
      }
      connect(gain, buses.music);
      this.tracks.set(name, {
        name, gain, filter, source: null, generation: 0, sourceAt: now, offset: 0,
        savedAt: now, silentAt: Number.NEGATIVE_INFINITY, releaseAt: Number.POSITIVE_INFINITY,
        dropAfterFade: false, preserved: false, fadeFrom: 0, fadeTo: 0, fadeAt: now, fadeFor: 0,
      });
    }
  }

  /** Loading begins here. In the live game this is called only after an audio-unlock gesture. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastUpdate = this.context.currentTime;
    this.media.start();
    if (this.selected) this.ensureSource(this.tracks.get(this.selected)!, this.context.currentTime);
  }

  /** Stops sources while remembering every transport position for pause, suspend and interruption. */
  stop(): void {
    if (!this.running) return;
    const now = this.context.currentTime;
    this.running = false;
    for (const track of this.tracks.values()) this.stopSource(track, now, true);
  }

  get isRunning(): boolean { return this.running; }
  /** Kept for the old diagnostics API. Recorded music has no note voices. */
  get liveNotes(): number { return 0; }

  get debug(): MusicDebugState {
    const decoded: MusicTrack[] = [];
    const sources: MusicTrack[] = [];
    for (const name of ['funk', 'highlife', 'soar', 'brass'] as const) {
      if (this.media.get(name)) decoded.push(name);
      if (this.tracks.get(name)?.source) sources.push(name);
    }
    const now = this.context.currentTime;
    return {
      selected: this.selected,
      ground: this.ground,
      running: this.running,
      glideFor: Number.isFinite(this.glideAt) ? Math.max(0, now - this.glideAt) : 0,
      decoded,
      sources,
    };
  }

  update(player: Pick<PlayerState, 'mode' | 'riding' | 'chainHeat' | 'festival'>): void {
    if (!this.running) return;
    const now = this.context.currentTime;
    const dt = Math.max(0, Math.min(0.25, now - this.lastUpdate));
    this.lastUpdate = now;
    this.cleanup(now);
    this.updateHeat(player.chainHeat, now, dt);
    this.updateGround(now);

    const inSky = player.mode === 'glide' || player.riding >= 0;
    if (inSky) {
      if (!Number.isFinite(this.glideAt)) this.glideAt = now;
      if (now - this.glideAt >= 1.2) this.skyLatched = true;
    } else if (Number.isFinite(this.glideAt)) {
      this.glideAt = Number.POSITIVE_INFINITY;
      this.leftGlideAt = now;
    }

    const festival = player.festival > 0;
    if (festival && !this.festivalWas) {
      this.brassFinished = false;
      if (this.media.get('brass')) this.select('brass', now, BRASS_IN);
    }
    this.festivalWas = festival;

    if (festival && !this.brassFinished && this.selected === 'brass') return;
    if (festival && !this.brassFinished && this.media.get('brass')) {
      this.select('brass', now, BRASS_IN);
      return;
    }

    const wanted = this.baseTrack(now);
    if (wanted && this.media.get(wanted)) this.select(wanted, now, FADE_IN);
  }

  dispose(): void {
    const now = this.context.currentTime;
    for (const track of this.tracks.values()) {
      this.stopSource(track, now, false);
      disconnect(track.filter);
      disconnect(track.gain);
    }
  }

  private baseTrack(now: number): MusicTrack | null {
    const skyReady = Number.isFinite(this.glideAt) && now - this.glideAt >= 1.2;
    const skyHeld = !Number.isFinite(this.glideAt) && now - this.leftGlideAt < 2 && this.skyLatched;
    if (!Number.isFinite(this.glideAt) && now - this.leftGlideAt >= 2) this.skyLatched = false;
    if ((skyReady || skyHeld) && this.media.state('soar') !== 'failed') return 'soar';
    if (this.media.get(this.ground)) return this.ground;
    const other = this.ground === 'funk' ? 'highlife' : 'funk';
    if (this.media.get(other)) {
      this.ground = other;
      this.groundEpoch = now;
      return other;
    }
    if (this.media.state('funk') === 'failed' && this.media.state('highlife') === 'compressed') {
      void this.media.decode('highlife');
    }
    return null;
  }

  private updateGround(now: number): void {
    if (!Number.isFinite(this.groundEpoch) && this.selected === this.ground) this.groundEpoch = now;
    if (!this.media.get(this.ground)) return;
    if (!Number.isFinite(this.groundEpoch)) this.groundEpoch = now;
    const length = LOOP_LENGTH[this.ground];
    const played = Math.max(0, now - this.groundEpoch);
    const other = this.ground === 'funk' ? 'highlife' : 'funk';

    if (played >= length * 2 && !this.groundDecodeAsked) {
      this.groundDecodeAsked = true;
      void this.media.decode(other);
    }
    if (!this.media.get(other) || played < length * 2) return;
    if (!Number.isFinite(this.groundSwitchAt)) {
      const boundary = this.groundEpoch + Math.max(2, Math.ceil(played / length)) * length;
      this.groundSwitchAt = boundary <= now + 0.01 ? boundary + length : boundary;
    }
    if (now + 0.12 < this.groundSwitchAt) return;

    const outgoing = this.ground;
    const at = this.groundSwitchAt;
    this.ground = other;
    this.groundEpoch = at;
    this.groundDecodeAsked = false;
    this.groundSwitchAt = Number.POSITIVE_INFINITY;
    const old = this.tracks.get(outgoing)!;
    old.dropAfterFade = true;
    // In the sky or a festival the change is silent: he lands to the other tune.
    if (this.selected === outgoing) this.select(other, at, FADE_IN);
  }

  private select(name: MusicTrack, at: number, fadeIn: number): void {
    if (this.selected === name) {
      const track = this.tracks.get(name)!;
      if (!track.source) this.ensureSource(track, at);
      return;
    }
    const incoming = this.tracks.get(name)!;
    if (!this.media.get(name) || !this.ensureSource(incoming, at)) return;

    const outgoing = this.selected ? this.tracks.get(this.selected)! : null;
    this.selected = name;
    incoming.releaseAt = Number.POSITIVE_INFINITY;
    incoming.dropAfterFade = false;
    this.fade(incoming, true, at, fadeIn);
    if (outgoing?.source) {
      this.fade(outgoing, false, at, FADE_OUT);
      outgoing.silentAt = at + FADE_OUT;
      outgoing.releaseAt = outgoing.dropAfterFade ? at + FADE_OUT : at + FADE_OUT + RETURN_WINDOW;
    }
  }

  private ensureSource(track: TrackState, at: number): boolean {
    if (track.source) return true;
    const buffer = this.media.get(track.name as MediaName);
    if (!buffer) return false;
    try {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      const loop = track.name !== 'brass';
      source.loop = loop;
      if (loop) {
        const length = LOOP_LENGTH[track.name as LoopTrack];
        source.loopStart = LOOP_PAD;
        source.loopEnd = LOOP_PAD + length;
        track.offset = this.resumeOffset(track, at, length);
      } else {
        track.offset = track.preserved ? track.offset : 0;
        track.preserved = false;
      }
      connect(source, track.filter ?? track.gain);
      const generation = ++track.generation;
      source.onended = () => {
        if (generation !== track.generation) return;
        track.source = null;
        disconnect(source);
        if (track.name === 'brass') {
          this.brassFinished = true;
          if (this.selected === 'brass') this.selected = null;
        }
      };
      source.start(at, loop ? LOOP_PAD + track.offset : track.offset);
      track.source = source;
      track.sourceAt = at;
      track.savedAt = at;
      return true;
    } catch {
      disconnect(sourceOrNull(track));
      track.source = null;
      return false;
    }
  }

  private resumeOffset(track: TrackState, now: number, length: number): number {
    if (track.preserved) {
      track.preserved = false;
      return ((track.offset % length) + length) % length;
    }
    if (now - track.silentAt > RETURN_WINDOW) return 0;
    return ((track.offset % length) + length) % length;
  }

  private stopSource(track: TrackState, now: number, preserve: boolean): void {
    const source = track.source;
    if (!source) return;
    if (preserve) {
      if (track.name === 'brass') track.offset = Math.max(0, track.offset + Math.max(0, now - track.sourceAt));
      else {
        const length = LOOP_LENGTH[track.name];
        track.offset = (track.offset + Math.max(0, now - track.sourceAt)) % length;
      }
      track.savedAt = now;
      track.preserved = true;
    }
    track.generation += 1;
    try { source.stop(now); } catch { /* Already ended. */ }
    disconnect(source);
    track.source = null;
  }

  private cleanup(now: number): void {
    for (const track of this.tracks.values()) {
      // Already silent when its turn passed (after a long glide): nothing left to fade, so let it go now.
      if (track.dropAfterFade && !track.source && track.name !== this.selected && track.name !== 'soar' && track.name !== 'brass') {
        this.media.release(track.name);
        track.dropAfterFade = false;
      }
      if (!track.source || now < track.releaseAt || track.name === this.selected) continue;
      this.stopSource(track, now, false);
      track.releaseAt = Number.POSITIVE_INFINITY;
      if (track.dropAfterFade && (track.name === 'funk' || track.name === 'highlife')) {
        this.media.release(track.name);
        track.dropAfterFade = false;
      }
    }
  }

  private updateHeat(value: number, now: number, dt: number): void {
    this.sinceHeatControl += dt;
    if (this.sinceHeatControl < HEAT_CONTROL_INTERVAL) return;
    this.sinceHeatControl = 0;
    const heat = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    if (Math.abs(heat - this.sentHeat) < 0.015) return;
    this.sentHeat = heat;
    const cutoff = 5000 * 4 ** heat;
    for (const name of ['funk', 'highlife'] as const) {
      const filter = this.tracks.get(name)?.filter;
      if (filter) chase(filter.frequency, cutoff, now, 0.18);
    }
  }

  /** Fades from whatever the gain is at that moment, so a change of mind mid-fade never jumps. */
  private fade(track: TrackState, up: boolean, at: number, seconds: number): void {
    const from = this.levelAt(track, at);
    const to = up ? MUSIC_LEVEL : 0;
    track.fadeFrom = from;
    track.fadeTo = to;
    track.fadeAt = at;
    track.fadeFor = seconds;
    const param = track.gain.gain;
    try {
      param.cancelScheduledValues(at);
      param.setValueAtTime(from, at);
      if (typeof param.setValueCurveAtTime === 'function') {
        const curve = new Float32Array(FADE_POINTS);
        for (let i = 0; i < FADE_POINTS; i += 1) curve[i] = fadeLevel(from, to, i / (FADE_POINTS - 1));
        param.setValueCurveAtTime(curve, at + 1e-4, seconds);
      } else {
        param.linearRampToValueAtTime(to, at + seconds);
      }
      param.setValueAtTime(to, at + seconds + 1e-3);
    } catch { /* Recorded music is optional. */ }
  }

  private levelAt(track: TrackState, time: number): number {
    if (track.fadeFor <= 0) return track.fadeTo;
    return fadeLevel(track.fadeFrom, track.fadeTo, Math.max(0, Math.min(1, (time - track.fadeAt) / track.fadeFor)));
  }
}

/** Equal power: a sine up, a cosine down. */
const fadeLevel = (from: number, to: number, t: number): number => (
  to >= from
    ? from + (to - from) * Math.sin(t * Math.PI * 0.5)
    : to + (from - to) * Math.cos(t * Math.PI * 0.5)
);

const sourceOrNull = (track: TrackState): AudioNode | null => track.source;
