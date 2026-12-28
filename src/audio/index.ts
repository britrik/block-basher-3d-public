import type { Pose } from '../render/view';
import type { PlayerState, SimEvent, TargetState } from '../sim/types';
import { AudioBuses, VoicePool, clampLevel, getBuffers, type AudioLevels, type AudioRuntimeState, type Buffers, type Ctx } from './engine';
import { CapeFlutter, Wind } from './loops';
import { MediaBank, type MediaBankOptions } from './media';
import { Music } from './music';
import { Voices } from './voices';

export type { AudioLevels, AudioRuntimeState } from './engine';

export interface GameAudio {
  /** Call this synchronously from every trusted input gesture. Cheap when already running. */
  unlock(): void;
  /** `player` lets whooshes pan by swingSide. */
  handle(events: readonly SimEvent[], listener: Pose, player?: PlayerState): void;
  update(player: PlayerState, unlitGongs: readonly TargetState[], dt: number): void;
  setLevels(sound: number, music: number): void;
  /** Game pause: fades out and suspends the context. */
  suspend(): void;
  resume(): void;
  readonly state: AudioRuntimeState;
}

const HUM_RANGE = 110;
const HUM_PERIOD = 5;

/** The whole sound of the game on any BaseAudioContext, live or offline. */
export interface AudioCore {
  readonly context: Ctx;
  readonly buses: AudioBuses;
  readonly pool: VoicePool;
  readonly media: MediaBank;
  readonly voices: Voices;
  readonly music: Music;
  readonly wind: Wind;
  readonly cape: CapeFlutter;
  readonly buffers: Buffers | null;
  handle(events: readonly SimEvent[], listener: Pose | null, player?: PlayerState | null): void;
  update(player: PlayerState, unlitGongs: readonly TargetState[], dt: number): void;
  setLevels(sound: number, music: number): AudioLevels;
  dispose(): void;
}

export const createAudioCore = (
  context: Ctx,
  options: { destination?: AudioNode; levels?: AudioLevels; seed?: number; media?: MediaBankOptions } = {},
): AudioCore => {
  const buses = new AudioBuses(context, options.destination ?? context.destination);
  if (options.levels) buses.setLevels(options.levels.sound, options.levels.music);
  const pool = new VoicePool(context, 24);
  const buffers = getBuffers(context);
  const media = new MediaBank(context, options.media);
  const voices = new Voices(context, buses, pool, buffers, media);
  const music = new Music(context, buses, media);
  const wind = new Wind(context, buses, buffers);
  const cape = new CapeFlutter(context, buses, buffers);
  const nextHum = new Map<number, number>();
  let listener: Pose | null = null;

  return {
    context, buses, pool, media, voices, music, wind, cape, buffers,

    handle(events, nextListener, player): void {
      if (nextListener) {
        listener = nextListener;
        voices.setListener(nextListener);
      }
      for (const event of events) {
        switch (event.type) {
          case 'hit': voices.hit(event); break;
          case 'gong': voices.gong(event); break;
          case 'whoosh': voices.whoosh(event.pos, player); break;
          case 'glideOpen':
            voices.capeOpen(event.pos);
            cape.open(voices.panFor(event.pos));
            break;
          case 'glideClose':
            voices.capeClose(event.pos);
            cape.close();
            break;
          case 'slam':
            voices.slam(event);
            wind.duck(context.currentTime);
            break;
          case 'bounce': voices.bounce(event.pos); break;
          case 'clonk': voices.clonk(event); break;
          case 'bonk': voices.bonk(event); break;
          case 'friend': voices.friend(event); break;
          case 'fire': voices.fire(event); break;
          case 'perch': voices.perch(event); break;
          case 'trick': voices.trick(event); break;
          case 'coaster': voices.coaster(event); break;
          case 'toy': voices.toy(event); break;
          case 'rescue': voices.rescue(event.pos); break;
          case 'land': voices.land(event); break;
          case 'regrow': voices.resetTarget(event.id); break;
          case 'jump':
          case 'updraft':
          case 'allGongs':
          case 'festivalEnd':
            break;
        }
      }
    },

    update(player, unlitGongs, dt): void {
      const step = Number.isFinite(dt) ? Math.max(0, Math.min(0.25, dt)) : 0;
      pool.prune();
      wind.update(player, step);
      cape.update(player, step);
      voices.updateDragon(player);
      music.update(player);
      if (!listener) return;
      const now = context.currentTime;
      for (const gong of unlitGongs) {
        if (gong.def.kind !== 'gong' || gong.lit) continue;
        const id = gong.def.id;
        // Staggered by index so neighbouring gongs take turns.
        let due = nextHum.get(id) ?? now + 1 + Math.max(0, gong.def.gongIndex);
        if (now < due) {
          if (!nextHum.has(id)) nextHum.set(id, due);
          continue;
        }
        const p = gong.def.pos;
        const distance = Math.hypot(p.x - listener.pos.x, p.y - listener.pos.y, p.z - listener.pos.z);
        if (distance < HUM_RANGE) voices.gongHum(p, gong.def.gongIndex, distance);
        while (due <= now) due += HUM_PERIOD;
        nextHum.set(id, due);
      }
    },

    setLevels(sound, music): AudioLevels {
      return buses.setLevels(sound, music);
    },

    dispose(): void {
      music.stop();
      music.dispose();
      wind.dispose();
      cape.dispose();
      pool.clear();
      buses.dispose();
    },
  };
};

type AudioConstructor = new (options?: AudioContextOptions) => AudioContext;
type LiveState = AudioContextState | 'interrupted' | undefined;

/**
 * Web Audio is optional: without it every method is a safe no-op.
 * The context is created inside the first press, and any later press brings it back if the system
 * suspended or interrupted it (an iPhone call, Control Centre, the app going to the background).
 */
export const respectSilentMode = (host: typeof globalThis = globalThis): void => {
  const nav = (host as typeof globalThis & { navigator?: Navigator & { audioSession?: { type: string } } }).navigator;
  try {
    if (nav?.audioSession) nav.audioSession.type = 'ambient';
  } catch { /* The optional platform session stays at its default. */ }
};

export const createAudio = (): GameAudio => {
  respectSilentMode();
  let context: AudioContext | null = null;
  let core: AudioCore | null = null;
  let paused = false;
  let unlocked = false;
  let levels: AudioLevels = { sound: 0.7, music: 0.5 };
  let resumeAskedAt = Number.NEGATIVE_INFINITY;
  let pauseToken = 0;
  /** The cape was open when the game was paused, and nothing will say so again. */
  let capePaused = false;

  const host = globalThis as typeof globalThis & {
    AudioContext?: AudioConstructor;
    webkitAudioContext?: AudioConstructor;
  };
  const constructor = (): AudioConstructor | undefined => host.AudioContext ?? host.webkitAudioContext;
  const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const stateOf = (): LiveState => (context as { state?: LiveState } | null)?.state;
  const stalled = (): boolean => {
    const s = stateOf();
    return s === 'suspended' || s === 'interrupted';
  };
  /** True while sound can be scheduled: running, or just asked to resume inside a press. */
  const live = (): boolean => !!core && !paused && (!stalled() || clock() - resumeAskedAt < 1000);

  const onStateChange = (): void => {
    if (!core) return;
    const s = stateOf();
    if (s === 'running') {
      if (!paused) core.music.start();
    } else if (s === 'closed') {
      core.dispose();
      core = null;
      context = null;
    } else {
      // Nothing scheduled while the clock is frozen; the music picks up where it was.
      core.music.stop();
    }
  };

  const ensure = (): boolean => {
    if (core) return true;
    const Context = constructor();
    if (!Context) return false;
    try {
      let created: AudioContext;
      try { created = new Context({ latencyHint: 'interactive' }); } catch { created = new Context(); }
      context = created;
      core = createAudioCore(created, { levels });
      try { created.addEventListener?.('statechange', onStateChange); } catch { /* Optional. */ }
      if (!paused) core.music.start();
      return true;
    } catch {
      context = null;
      core = null;
      return false;
    }
  };

  const askResume = (): void => {
    if (!context) return;
    resumeAskedAt = clock();
    try {
      const promise = context.resume() as Promise<void> | undefined;
      promise?.then?.(onStateChange, () => undefined);
    } catch { /* A later press will try again. */ }
  };

  /** iOS only lets the context run once a sound has started inside the gesture. */
  const playSilence = (): void => {
    if (!context || !core?.buffers) return;
    try {
      const source = context.createBufferSource();
      source.buffer = core.buffers.silence;
      source.connect(context.destination);
      source.onended = () => { try { source.disconnect(); } catch { /* Done. */ } };
      source.start(0);
    } catch { /* Partial implementations. */ }
  };

  return {
    unlock(): void {
      if (!ensure() || !context) return;
      unlocked = true;
      if (stateOf() === 'running') return;
      askResume();
      playSilence();
    },

    handle(events, listener, player): void {
      if (!core) return;
      if (!live()) {
        for (const event of events) if (event.type === 'regrow') core.voices.resetTarget(event.id);
        return;
      }
      core.handle(events, listener, player ?? null);
    },

    update(player, unlitGongs, dt): void {
      if (!core || !live()) return;
      if (capePaused) {
        capePaused = false;
        if (player.mode === 'glide') core.cape.open(0);
      }
      core.update(player, unlitGongs, dt);
    },

    setLevels(sound, music): void {
      levels = { sound: clampLevel(sound), music: clampLevel(music) };
      core?.setLevels(levels.sound, levels.music);
    },

    suspend(): void {
      paused = true;
      if (!core || !context) return;
      core.music.stop();
      capePaused ||= core.cape.active;
      core.cape.close();
      core.buses.fadeMaster(false, 0.05);
      const token = ++pauseToken;
      const ctx = context;
      const later = (globalThis as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout;
      const stop = (): void => {
        if (token !== pauseToken || !paused) return;
        try { void ctx.suspend()?.catch?.(() => undefined); } catch { /* Optional. */ }
      };
      if (typeof later === 'function') later(stop, 80);
      else stop();
    },

    resume(): void {
      paused = false;
      pauseToken += 1;
      if (!core || !context) return;
      core.buses.fadeMaster(true, 0.08);
      if (stateOf() !== 'running') askResume();
      core.music.start();
    },

    get state(): AudioRuntimeState {
      return {
        available: Boolean(constructor()),
        unlocked,
        suspended: paused,
        blocked: !!core && !paused && stalled(),
        activeVoices: core?.pool.count ?? 0,
      };
    },
  };
};
