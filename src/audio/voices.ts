import type { FriendKind, PlayerState, SimEvent, Vec3 } from '../sim/types';
import {
  AudioRng, SHAPES, bufferSeconds, connect, driveGains, envelope, expAt, getDriveCurve, setAt,
  type AudioBuses, type Buffers, type Ctx, type EnvelopeShape, type Voice, type VoicePool,
} from './engine';
import type { MediaBank, MediaName } from './media';

/** Scheduling a few milliseconds ahead keeps attacks whole without anyone hearing a delay. */
export const LEAD = 0.002;

/** D3 F#3 A3 B3 D4, by gong index. */
export const GONG_ROOTS = [146.83, 185.0, 220.0, 246.94, 293.66];
/** D major pentatonic from D5, for the floater tune. */
const FLOATER_NOTES = [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51, 1479.98];
const GONG_PARTIALS = [1, 1.52, 2.03, 2.72, 3.19, 3.98, 4.61, 5.43];
const GONG_AMPS = [1, 0.5, 0.62, 0.34, 0.28, 0.2, 0.14, 0.1];
const GLASS_PARTIALS = [1, 2.32, 4.25, 6.63, 9.38];

/** Every level in one place, tuned by measurement with dev/audio-render.mjs. */
const LEVEL = {
  body: 0.5,
  wood: 2.6,
  woodTone: 0.07,
  rustle: 0.05,
  creak: 0.09,
  snap: 0.16,
  clack: 2.2,
  clackTone: 0.1,
  gravel: 0.12,
  glass: 0.085,
  glassClick: 0.05,
  pomf: 0.16,
  air: 0.06,
  note: 0.13,
  debris: 0.07,
  gong: 0.06,
  hum: 0.05,
  whoosh: 0.95,
  crack: 0.22,
  fwump: 0.12,
  slam: 0.85,
  slamThwack: 0.22,
  dirt: 0.32,
  bounce: 0.2,
  rescue: 0.16,
  land: 0.4,
  clonk: 0.12,
  mushroom: 0.18,
  bonk: 0.34,
  quack: 0.3,
  stone: 0.11,
  friend: 0.13,
  pounce: 0.1,
  mount: 0.14,
  fire: 0.2,
  clip: 0.18,
  wing: 0.055,
  toy: 0.13,
  toyAir: 0.08,
  raspberry: 0.11,
  fanfare: 0.085,
  coaster: 0.11,
};

type Filter = { type: BiquadFilterType; frequency: number; q?: number; to?: number; over?: number };

export class Voices {
  private readonly rng = new AudioRng(0x7a11);
  private readonly heardTargets = new Set<number>();
  private lastPitch = 1;
  private side: 1 | -1 = 1;
  private listener: { pos: Vec3; yaw: number } | null = null;
  private readonly lastAnimal = new Map<FriendKind, number>();
  private readonly take = new Map<string, 0 | 1>();
  private nextWing = 0;

  constructor(
    private readonly context: Ctx,
    private readonly buses: AudioBuses,
    private readonly pool: VoicePool,
    private readonly buffers: Buffers | null,
    private readonly media: MediaBank,
  ) {}

  setListener(listener: { pos: Vec3; yaw: number }): void {
    this.listener = listener;
  }

  now(): number {
    return this.context.currentTime + LEAD;
  }

  resetTarget(id: number): void {
    this.heardTargets.delete(id);
  }

  // -------------------------------------------------------------------------------------------
  // Impacts: BODY + KNOCK + DEBRIS.

  hit(event: Extract<SimEvent, { type: 'hit' }>, at = this.now()): void {
    if (event.kind === 'gong') return;
    const pitch = this.impactPitch();
    const heat = clamp01(event.heat);
    const pan = this.panFor(event.pos);
    const broke = event.broke;
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: broke ? 1 : 0.85, decay: 0.18 });
    const first = !this.heardTargets.has(event.id);
    this.heardTargets.add(event.id);

    switch (event.kind) {
      case 'tree':
        this.body(v, at, pitch, heat, LEVEL.body);
        this.wood(v, at, pitch);
        this.grains(v, 'white', at + 0.01, 0.3, broke ? 12 : 8, LEVEL.rustle, [
          { type: 'highpass', frequency: 2400 }, { type: 'lowpass', frequency: 8000 },
        ]);
        if (first) this.creak(v, at + 0.03, pitch);
        if (broke) this.snap(v, at, pitch);
        break;
      case 'boulder':
        this.body(v, at, pitch * 0.9, heat, LEVEL.body * 1.05);
        this.clack(v, at, pitch);
        this.grains(v, 'brown', at + 0.008, broke ? 0.5 : 0.3, broke ? 16 : 10, LEVEL.gravel * (broke ? 1.2 : 1), [
          { type: 'highpass', frequency: 380 }, { type: 'lowpass', frequency: 2600 },
        ]);
        break;
      case 'crystal':
        this.body(v, at, pitch * 1.05, heat, LEVEL.body * 0.75);
        this.glass(v, at, pitch, broke);
        break;
      case 'puffball':
        this.body(v, at, pitch * 1.1, heat, LEVEL.body * 0.8);
        this.pomf(v, at, pitch, false, 0);
        break;
      case 'floater':
        this.body(v, at, pitch * 1.2, heat, LEVEL.body * 0.75);
        this.pomf(v, at, pitch, true, Math.max(0, event.chain - 1));
        break;
    }
    this.debris(v, at, pitch, broke);
  }

  gong(event: Extract<SimEvent, { type: 'gong' }>, at = this.now()): void {
    const root = GONG_ROOTS[((event.index % 5) + 5) % 5];
    const distance = this.distanceTo(event.pos);
    const near = 1 / (1 + distance / 40);
    const peak = LEVEL.gong * near * (event.firstTime ? 1 : 0.8);
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(event.pos), loudness: 1.1 * near, decay: 1.4 });
    for (let i = 0; i < GONG_PARTIALS.length; i += 1) {
      const frequency = root * GONG_PARTIALS[i];
      const duration = 5 / (1 + i * 0.35);
      this.tone(v, 'sine', frequency, at, duration, peak * GONG_AMPS[i], SHAPES.gong, { to: frequency * 0.997, over: duration });
      // Slow beating: a twin a fraction of a hertz away on the lower partials.
      if (i === 0 || i === 2) {
        this.tone(v, 'sine', frequency + (i === 0 ? 0.7 : 1.3), at, duration, peak * GONG_AMPS[i] * 0.6, SHAPES.gong);
      }
    }
    this.body(v, at, 0.75, 0, LEVEL.body * 0.45 * near);
  }

  /** A soft swell so unlit gongs can be found by ear. */
  gongHum(pos: Vec3, index: number, distance: number, at = this.now()): void {
    const fade = Math.max(0, 1 - distance / 110);
    const peak = LEVEL.hum * fade * fade;
    if (peak < 0.001) return;
    const root = GONG_ROOTS[((index % 5) + 5) % 5];
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(pos), loudness: peak, decay: 1 });
    const swell: EnvelopeShape = { fast: 0, fastTau: 0.1, slowTau: 0.55, attack: 0.35 };
    this.tone(v, 'sine', root, at, 2.2, peak, swell);
    this.tone(v, 'sine', root + 0.6, at, 2.2, peak * 0.5, swell);
    this.tone(v, 'sine', root * 2.03, at, 1.6, peak * 0.35, swell);
  }

  // -------------------------------------------------------------------------------------------
  // Movement.

  whoosh(_pos: Vec3, player?: PlayerState | null, at = this.now()): void {
    // The swipe travels towards swingSide; positive is the player's right.
    let side: number;
    if (player) side = player.swingSide;
    else {
      this.side = this.side === 1 ? -1 : 1;
      side = this.side;
    }
    const heat = player ? clamp01(player.chainHeat) : 0;
    const duration = 0.2;
    const v = this.pool.begin(this.buses.sound, {
      at, pan: -0.3 * side, panTo: { pan: 0.65 * side, at: at + duration }, loudness: 0.6, decay: 0.1,
    });
    const shape: EnvelopeShape = { fast: 0, fastTau: 0.02, slowTau: 0.05, attack: 0.06 };
    const sweep = (q: number): Filter => ({ type: 'bandpass', frequency: 350, q, to: 2000, over: 0.065 });
    const src = this.noise(v, 'white', at, duration, LEVEL.whoosh * (1 + heat * 0.15), shape, [sweep(1.1), sweep(1.1)]);
    if (src) {
      // Back down after the peak, so the swish rises then falls.
      for (const filter of src.filters) expAt(filter.frequency, 420, at + duration);
    }
  }

  capeOpen(pos: Vec3, at = this.now()): void {
    const pan = this.panFor(pos);
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 0.7, decay: 0.08 });
    // Fabric crack: two sharp grains a few milliseconds apart.
    this.noise(v, 'white', at, 0.05, LEVEL.crack, SHAPES.grain, [
      { type: 'highpass', frequency: 800 }, { type: 'lowpass', frequency: 4000 },
    ]);
    this.noise(v, 'white', at + 0.014, 0.06, LEVEL.crack * 0.7, SHAPES.grain, [
      { type: 'highpass', frequency: 1000 }, { type: 'lowpass', frequency: 4000 },
    ]);
    this.noise(v, 'brown', at, 0.14, LEVEL.fwump, SHAPES.soft, [
      { type: 'bandpass', frequency: 300, q: 0.9, to: 1100, over: 0.1 },
    ]);
  }

  capeClose(pos: Vec3, at = this.now()): void {
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(pos), loudness: 0.3, decay: 0.08 });
    this.noise(v, 'white', at, 0.16, LEVEL.fwump * 0.7, SHAPES.soft, [
      { type: 'bandpass', frequency: 1500, q: 0.8, to: 450, over: 0.15 },
    ]);
  }

  slam(event: Extract<SimEvent, { type: 'slam' }>, at = this.now()): void {
    const size = 0.8 + 0.2 * clamp01((event.impact - 22) / 20);
    const pan = this.panFor(event.pos) * 0.5;
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 2, decay: 0.5 });
    // The huge body: 90 Hz to 28 Hz over half a second, driven for harmonics small speakers can play.
    this.body(v, at, 1, 0.8, LEVEL.slam * size, { from: 90, to: 28, glide: 0.5, duration: 1.1, shape: SHAPES.slam, drive: 3.2 });
    this.body(v, at, 1, 0, LEVEL.slamThwack * size, { from: 200, to: 60, glide: 0.12, duration: 0.25 });
    // Dirt burst.
    this.grains(v, 'brown', at + 0.005, 0.45, 14, LEVEL.dirt * size, [
      { type: 'highpass', frequency: 220 }, { type: 'lowpass', frequency: 1800 },
    ]);
    this.noise(v, 'white', at, 0.12, LEVEL.dirt * 0.35 * size, SHAPES.knock, [
      { type: 'highpass', frequency: 1500 }, { type: 'lowpass', frequency: 6000 },
    ]);
    this.buses.duckMusic(at);
  }

  bounce(pos: Vec3, at = this.now()): void {
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(pos), loudness: 0.8, decay: 0.2 });
    const spring: EnvelopeShape = { fast: 0.15, fastTau: 0.05, slowTau: 0.2, attack: 0.006 };
    const osc = this.tone(v, 'triangle', 120, at, 0.42, LEVEL.bounce, spring, { to: 560, over: 0.34 }, [
      { type: 'lowpass', frequency: 2400, q: 0.7 },
    ]);
    this.wobble(v, osc, at, 13, 90, 0.42);
    const osc2 = this.tone(v, 'sine', 240, at, 0.36, LEVEL.bounce * 0.4, spring, { to: 1120, over: 0.3 });
    this.wobble(v, osc2, at, 13, 90, 0.36);
    this.body(v, at, 0.85, 0, LEVEL.body * 0.45);
  }

  rescue(pos: Vec3, at = this.now()): void {
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(pos) * 0.4, loudness: 0.7, decay: 0.8 });
    const whistle: EnvelopeShape = { fast: 0, fastTau: 0.1, slowTau: 0.9, attack: 0.07 };
    const duration = 1.6;
    const a = this.tone(v, 'sine', 440, at, duration, LEVEL.rescue, whistle, { to: 1320, over: 1.15 });
    this.wobble(v, a, at, 6, 30, duration, true);
    const b = this.tone(v, 'triangle', 660, at + 0.05, duration - 0.05, LEVEL.rescue * 0.3, whistle, { to: 1980, over: 1.1 }, [
      { type: 'lowpass', frequency: 3200 },
    ]);
    this.wobble(v, b, at, 6, 30, duration, true);
    this.noise(v, 'white', at, duration, LEVEL.rescue * 0.6, whistle, [
      { type: 'bandpass', frequency: 440, q: 7, to: 1320, over: 1.15 },
    ]);
  }

  land(event: Extract<SimEvent, { type: 'land' }>, at = this.now()): void {
    if (event.impact <= 5) return;
    const amount = clamp01((event.impact - 5) / 17);
    const v = this.pool.begin(this.buses.sound, { at, pan: 0, loudness: 0.3 + amount * 0.4, decay: 0.15 });
    this.body(v, at, 0.72, 0, LEVEL.land * (0.3 + amount * 0.7));
    this.grains(v, 'brown', at, 0.18, 5, LEVEL.dirt * 0.25 * amount, [
      { type: 'highpass', frequency: 300 }, { type: 'lowpass', frequency: 1800 },
    ]);
  }

  /** Solid scenery answers the stick without borrowing any of the existing target sounds. */
  clonk(event: Extract<SimEvent, { type: 'clonk' }>, at = this.now()): void {
    const pan = this.panFor(event.pos);
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 0.5, decay: 0.16 });
    if (event.surface === 'trunk') {
      const pitch = 0.86 + (((event.id * 1103515245) >>> 8) & 255) / 850;
      this.noise(v, 'white', at, 0.014, LEVEL.wood * 0.55, SHAPES.grain, [
        { type: 'bandpass', frequency: 290 * pitch, q: 13 },
      ], 0.13);
      this.tone(v, 'triangle', 245 * pitch, at, 0.13, LEVEL.clonk, SHAPES.knock,
        { to: 210 * pitch, over: 0.1 }, [{ type: 'lowpass', frequency: 1200 }]);
      this.grains(v, 'white', at + 0.015, 0.34, 8, LEVEL.rustle * 0.7, [
        { type: 'highpass', frequency: 2600 }, { type: 'lowpass', frequency: 7200 },
      ]);
    } else if (event.surface === 'mushroom') {
      const rubber: EnvelopeShape = { fast: 0.2, fastTau: 0.04, slowTau: 0.12, attack: 0.006 };
      const osc = this.tone(v, 'triangle', 170, at, 0.34, LEVEL.mushroom, rubber,
        { to: 390, over: 0.2 }, [{ type: 'lowpass', frequency: 1500, q: 0.8 }]);
      this.wobble(v, osc, at, 15, 65, 0.3);
      this.noise(v, 'white', at, 0.018, LEVEL.wood * 0.35, SHAPES.grain, [
        { type: 'bandpass', frequency: 520, q: 10 },
      ], 0.08);
    } else {
      this.noise(v, 'white', at, 0.012, LEVEL.clack * 0.45, SHAPES.grain, [
        { type: 'bandpass', frequency: 1650, q: 8 }, { type: 'highpass', frequency: 650 },
      ], 0.06);
      this.tone(v, 'triangle', 740, at, 0.07, LEVEL.stone, SHAPES.knock,
        { to: 610, over: 0.06 }, [{ type: 'highpass', frequency: 420 }]);
    }
  }

  /** Head against trunk: a hollow coconut knock, then the ducks that circle him have their say. */
  bonk(event: Extract<SimEvent, { type: 'bonk' }>, at = this.now()): void {
    const pan = this.panFor(event.pos);
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 0.8, decay: 0.2 });
    const size = 0.6 + 0.4 * event.strength;
    this.noise(v, 'white', at, 0.016, LEVEL.wood * 0.8 * size, SHAPES.grain, [
      { type: 'bandpass', frequency: 620, q: 9 },
    ], 0.12);
    this.tone(v, 'sine', 560, at, 0.24, LEVEL.bonk * size, SHAPES.knock, { to: 215, over: 0.1 });
    this.body(v, at, 0.8, 0, LEVEL.body * 0.35 * size);
    const quacks = event.strength > 0.4 ? [0.42, 0.6, 1.15, 1.75] : [0.42, 0.62, 1.3];
    quacks.forEach((delay, i) => this.quack(at + delay + this.rng.next() * 0.05, i % 2 ? 0.35 : -0.35, i));
  }

  /** A nasal little "wack": a buzzy tone squeezed through two resonances, falling at the end. */
  private quack(at: number, pan: number, index: number): void {
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 0.4, decay: 0.12 });
    const pitch = (1 + (this.rng.next() - 0.5) * 0.16) * (index % 2 ? 1.14 : 1);
    const shape: EnvelopeShape = { fast: 0.1, fastTau: 0.05, slowTau: 0.11, attack: 0.012 };
    const level = LEVEL.quack * (1 - 0.14 * index);
    this.tone(v, 'sawtooth', 390 * pitch, at, 0.17, level, shape, { to: 265 * pitch, over: 0.15 }, [
      { type: 'bandpass', frequency: 1250 * pitch, q: 3.2, to: 900 * pitch, over: 0.15 }, { type: 'lowpass', frequency: 3200 },
    ]);
    this.tone(v, 'sawtooth', 392 * pitch, at, 0.15, level * 0.35, shape, { to: 268 * pitch, over: 0.15 }, [
      { type: 'bandpass', frequency: 2500 * pitch, q: 5 },
    ]);
  }

  friend(event: Extract<SimEvent, { type: 'friend' }>, at = this.now()): void {
    const pan = this.panFor(event.pos);
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 0.55, decay: 0.22 });
    switch (event.action) {
      case 'bop': {
        const root = event.kind === 'capybara' ? 260 : event.kind === 'leopard' ? 330 : 210;
        this.tone(v, 'triangle', root, at, 0.2, LEVEL.friend, SHAPES.soft,
          { to: root * 1.35, over: 0.12 }, [{ type: 'lowpass', frequency: 1700 }]);
        this.playAnimalTake(v, event.kind, at);
        break;
      }
      case 'bounce': {
        const spring: EnvelopeShape = { fast: 0.1, fastTau: 0.05, slowTau: 0.2, attack: 0.008 };
        const osc = this.tone(v, 'triangle', 145, at, 0.46, LEVEL.friend * 1.15, spring,
          { to: 620, over: 0.36 }, [{ type: 'lowpass', frequency: 2200 }]);
        this.wobble(v, osc, at, 12, 75, 0.4);
        this.body(v, at, 0.75, 0, LEVEL.body * 0.3);
        break;
      }
      case 'join':
        this.playAnimalTake(v, event.kind, at);
        this.tone(v, 'sine', 520, at, 0.32, LEVEL.friend * 0.6, SHAPES.soft, { to: 780, over: 0.2 });
        break;
      case 'pounce':
        this.noise(v, 'white', at, 0.32, LEVEL.pounce, SHAPES.soft, [
          { type: 'bandpass', frequency: 320, q: 1, to: 1800, over: 0.2 },
        ]);
        break;
      case 'arrive':
        this.body(v, at, 0.8, 0, LEVEL.body * 0.55);
        this.grains(v, 'brown', at, 0.15, 4, LEVEL.dirt * 0.18, [
          { type: 'highpass', frequency: 320 }, { type: 'lowpass', frequency: 1600 },
        ]);
        break;
      case 'mount':
        this.body(v, at, 0.9, 0, LEVEL.mount);
        this.noise(v, 'white', at, 0.3, LEVEL.mount * 0.7, SHAPES.soft, [
          { type: 'bandpass', frequency: 420, q: 0.8, to: 1500, over: 0.22 },
        ]);
        this.playAnimalTake(v, 'dragon', at);
        break;
      case 'dismount':
        this.noise(v, 'white', at, 0.24, LEVEL.mount * 0.65, SHAPES.soft, [
          { type: 'bandpass', frequency: 1200, q: 0.8, to: 420, over: 0.2 },
        ]);
        this.tone(v, 'sine', 420, at, 0.22, LEVEL.mount * 0.45, SHAPES.soft, { to: 250, over: 0.18 });
        break;
      case 'leave':
        break;
    }
  }

  fire(event: Extract<SimEvent, { type: 'fire' }>, at = this.now()): void {
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(event.pos) * 0.5, loudness: 0.75, decay: 0.45 });
    this.body(v, at, 0.7, 0, LEVEL.fire, { from: 82, to: 38, glide: 0.28, duration: 0.72, shape: SHAPES.soft, drive: 2.2 });
    this.noise(v, 'brown', at + 0.01, 0.65, LEVEL.fire * 0.65, SHAPES.soft, [
      { type: 'lowpass', frequency: 1100 }, { type: 'bandpass', frequency: 180, q: 0.65, to: 520, over: 0.35 },
    ]);
    this.playTake(v, 'fire', ['fire1', 'fire2'], at, false);
  }

  /** Soft wing pulses stay outside simulation timing and stop immediately after dismount. */
  updateDragon(player: Pick<PlayerState, 'riding' | 'pitch'>): void {
    const now = this.context.currentTime;
    if (player.riding < 0) {
      this.nextWing = now;
      return;
    }
    if (now + 0.01 < this.nextWing) return;
    const at = Math.max(this.now(), this.nextWing);
    const level = Math.abs(player.pitch) < 0.13 ? 0.55 : 1;
    const v = this.pool.begin(this.buses.sound, { at, pan: 0, loudness: 0.18 * level, decay: 0.16 });
    this.noise(v, 'brown', at, 0.28, LEVEL.wing * level, SHAPES.soft, [
      { type: 'bandpass', frequency: 230, q: 0.7, to: 620, over: 0.18 },
    ]);
    this.tone(v, 'sine', 105, at, 0.2, LEVEL.wing * 0.6 * level, SHAPES.soft, { to: 72, over: 0.16 });
    this.nextWing = at + (player.pitch > 0.18 ? 0.54 : 0.68);
  }

  perch(event: Extract<SimEvent, { type: 'perch' }>, at = this.now()): void {
    const near = this.spatialLevel(event.pos);
    const v = this.pool.begin(this.buses.sound, { at, pan: this.panFor(event.pos), loudness: 0.45 * near, decay: 0.45 });
    if (event.action === 'hang' || event.action === 'drop') {
      const shape: EnvelopeShape = { fast: 0, fastTau: 0.08, slowTau: 0.2, attack: 0.035 };
      const root = event.action === 'drop' ? 135 : 175;
      const osc = this.tone(v, 'sawtooth', root, at, 0.48, LEVEL.creak * near, shape,
        { to: root * 0.58, over: 0.44 }, [{ type: 'lowpass', frequency: 850 }, { type: 'highpass', frequency: 120 }]);
      this.wobble(v, osc, at, 18, 35, 0.45);
      if (event.action === 'hang') {
        const hum = this.tone(v, 'sine', 112, at + 0.12, 1.15, LEVEL.hum * 0.55 * near, SHAPES.soft,
          { to: 105, over: 1.05 });
        this.wobble(v, hum, at + 0.12, 4.5, 18, 1.05);
      }
    }
    this.grains(v, 'white', at, event.action === 'grab' ? 0.55 : 0.32, event.action === 'grab' ? 13 : 8,
      LEVEL.rustle * 2 * near, [{ type: 'highpass', frequency: 2200 }, { type: 'lowpass', frequency: 8500 }]);
  }

  trick(event: Extract<SimEvent, { type: 'trick' }>, at = this.now()): void {
    const duration = event.trick === 'loop' ? 1.25 : event.trick === 'plunge' ? 1.05 : 0.68;
    const side = event.side;
    const near = this.spatialLevel(event.pos);
    const v = this.pool.begin(this.buses.sound, {
      at, pan: -0.75 * side, panTo: { pan: 0.75 * side, at: at + duration }, loudness: 0.65 * near, decay: 0.25,
    });
    const shape: EnvelopeShape = { fast: 0.05, fastTau: 0.05, slowTau: duration * 0.35, attack: 0.05 };
    const falling = event.trick === 'plunge';
    this.noise(v, 'white', at, duration, LEVEL.whoosh * 0.55 * near, shape, [
      { type: 'bandpass', frequency: falling ? 2600 : 420, q: 0.8, to: falling ? 280 : 2600, over: duration * 0.85 },
      { type: 'lowpass', frequency: 6000 },
    ]);
    if (event.trick === 'loop') this.tone(v, 'sine', 330, at, duration, LEVEL.toy * 0.35 * near, shape, { to: 660, over: duration * 0.65 });
  }

  coaster(event: Extract<SimEvent, { type: 'coaster' }>, at = this.now()): void {
    const near = this.spatialLevel(event.pos);
    const pan = this.panFor(event.pos) * 0.55;
    const v = this.pool.begin(this.buses.sound, { at, pan, loudness: 0.8 * near, decay: 0.8 });
    if (event.action === 'board') {
      const shimmer: EnvelopeShape = { fast: 0, fastTau: 0.08, slowTau: 0.45, attack: 0.14 };
      for (let i = 0; i < 4; i += 1) this.tone(v, 'sine', 440 * (1 + i * 0.26), at + i * 0.06, 0.9,
        LEVEL.coaster * near / (1 + i * 0.35), shimmer, { to: 880 * (1 + i * 0.26), over: 0.7 });
    } else if (event.action === 'crest') {
      const held: EnvelopeShape = { fast: 0, fastTau: 0.15, slowTau: 0.55, attack: 0.25 };
      const whoop = this.tone(v, 'sine', 310, at, 1.25, LEVEL.coaster * near, held, { to: 790, over: 1.15 });
      this.wobble(v, whoop, at, 5, 20, 1.2, true);
      this.noise(v, 'white', at, 1.05, LEVEL.toyAir * 0.3 * near, held, [{ type: 'highpass', frequency: 2500 }]);
    } else if (event.action === 'drop') {
      const long: EnvelopeShape = { fast: 0, fastTau: 0.16, slowTau: 0.75, attack: 0.07 };
      const whee = this.tone(v, 'sawtooth', 720, at, 2.6, LEVEL.coaster * 1.5 * near, long,
        { to: 310, over: 2.4 }, [{ type: 'bandpass', frequency: 1050, q: 2.3, to: 700, over: 2.3 }, { type: 'lowpass', frequency: 3600 }]);
      this.wobble(v, whee, at, 6.5, 42, 2.5);
      this.noise(v, 'white', at, 2.7, LEVEL.toyAir * 3 * near, long, [
        { type: 'bandpass', frequency: 500, q: 0.65, to: 2400, over: 1.6 }, { type: 'lowpass', frequency: 6500 },
      ]);
    } else if (event.action === 'finish') {
      this.fanfare(v, at, near);
      this.grains(v, 'white', at + 0.05, 1.2, 18, LEVEL.toyAir * near,
        [{ type: 'highpass', frequency: 900 }, { type: 'lowpass', frequency: 7000 }]);
      for (let i = 0; i < 5; i += 1) {
        const start = at + 0.08 + i * 0.09;
        const root = 260 + this.rng.next() * 190;
        this.tone(v, 'sawtooth', root, start, 0.48, LEVEL.coaster * 0.34 * near, SHAPES.soft,
          { to: root * 1.7, over: 0.34 }, [{ type: 'bandpass', frequency: 950 + i * 130, q: 2.1 }]);
      }
    } else if (event.action === 'leave') {
      this.noise(v, 'white', at, 0.28, LEVEL.toyAir * 0.45 * near, SHAPES.soft,
        [{ type: 'bandpass', frequency: 1600, q: 0.8, to: 500, over: 0.24 }]);
    }
  }

  toy(event: Extract<SimEvent, { type: 'toy' }>, at = this.now()): void {
    const near = this.spatialLevel(event.pos);
    const strength = Math.max(0.25, clamp01(event.strength));
    const v = this.pool.begin(this.buses.sound, {
      at, pan: this.panFor(event.pos), loudness: near * (event.action === 'finale' ? 0.9 : 0.5), decay: event.kind === 'puffer' ? 0.8 : 0.3,
    });
    if (event.action === 'finale') {
      this.fanfare(v, at, near);
      return;
    }
    const pentatonic = GONG_ROOTS[((event.variant % 5) + 5) % 5]!;
    switch (event.kind) {
      case 'drum': {
        const skin: EnvelopeShape = { fast: 0.22, fastTau: 0.045, slowTau: 0.34, attack: 0.004 };
        this.noise(v, 'white', at, 0.018, LEVEL.wood * 0.65 * near * strength, SHAPES.grain,
          [{ type: 'bandpass', frequency: pentatonic * 1.7, q: 9 }], 0.18);
        const drum = this.tone(v, 'triangle', pentatonic * 1.08, at, 0.72, LEVEL.toy * 1.2 * near * strength, skin,
          { to: pentatonic, over: 0.1 }, [{ type: 'lowpass', frequency: 1100 }]);
        this.wobble(v, drum, at, 17, 24, 0.35);
        this.grains(v, 'brown', at + 0.015, 0.16, 4, LEVEL.dirt * 0.16 * near,
          [{ type: 'highpass', frequency: 260 }, { type: 'lowpass', frequency: 1500 }]);
        break;
      }
      case 'bellflower': {
        const root = pentatonic * 4;
        for (let i = 0; i < GLASS_PARTIALS.length; i += 1) {
          const f = root * GLASS_PARTIALS[i]!;
          if (f > 15_000) continue;
          this.tone(v, 'sine', f, at, 1.8 / (1 + i * 0.35), LEVEL.glass * near * strength / (1 + i * 0.45), SHAPES.ring);
        }
        this.noise(v, 'white', at, 0.01, LEVEL.glassClick * near * strength, SHAPES.grain, [{ type: 'highpass', frequency: 4500 }]);
        break;
      }
      case 'jelly': {
        const rubber: EnvelopeShape = { fast: 0.14, fastTau: 0.055, slowTau: 0.28, attack: 0.007 };
        const boing = this.tone(v, 'triangle', 125, at, 0.72, LEVEL.toy * 1.25 * near, rubber,
          { to: 520, over: 0.5 }, [{ type: 'lowpass', frequency: 1900 }]);
        this.wobble(v, boing, at, 11, 110, 0.68);
        break;
      }
      case 'melon': {
        const amount = event.action === 'bounce' ? 0.35 + strength * 0.5 : 1;
        this.body(v, at, 0.62, 0, LEVEL.body * 0.72 * near * amount,
          { from: 118, to: 54, glide: 0.16, duration: 0.42, shape: SHAPES.body, drive: 1.8 });
        this.noise(v, 'white', at, 0.012, LEVEL.wood * 0.42 * near * amount, SHAPES.grain,
          [{ type: 'bandpass', frequency: 410, q: 7 }], 0.13);
        break;
      }
      case 'lantern':
        if (event.action === 'fire') {
          const soft: EnvelopeShape = { fast: 0, fastTau: 0.1, slowTau: 0.32, attack: 0.04 };
          this.noise(v, 'brown', at, 0.62, LEVEL.toyAir * 1.5 * near, soft,
            [{ type: 'bandpass', frequency: 210, q: 0.7, to: 760, over: 0.42 }]);
          this.tone(v, 'sine', 220, at, 0.5, LEVEL.toy * 0.45 * near, soft, { to: 440, over: 0.35 });
        } else {
          this.noise(v, 'white', at, 0.19, LEVEL.toyAir * 2.2 * near, SHAPES.soft,
            [{ type: 'bandpass', frequency: 1150, q: 0.8, to: 420, over: 0.16 }]);
          this.tone(v, 'triangle', 310, at, 0.16, LEVEL.toy * near, SHAPES.knock, { to: 190, over: 0.14 });
        }
        break;
      case 'popcorn':
        if (event.action === 'pop') {
          const pitch = 650 + this.rng.next() * 900;
          this.tone(v, 'sine', pitch, at, 0.1, LEVEL.toy * near * strength, SHAPES.grain, { to: pitch * 1.55, over: 0.055 });
          this.noise(v, 'white', at, 0.025, LEVEL.toyAir * near, SHAPES.grain, [{ type: 'highpass', frequency: 1800 }]);
        } else if (event.action === 'fire') {
          const swell: EnvelopeShape = { fast: 0, fastTau: 0.08, slowTau: 0.3, attack: 0.18 };
          this.noise(v, 'white', at, 0.5, LEVEL.toyAir * 2.2 * near, swell,
            [{ type: 'bandpass', frequency: 300, q: 0.8, to: 1900, over: 0.45 }]);
        } else {
          this.grains(v, 'white', at, 0.42, 14, LEVEL.toyAir * 3 * near,
            [{ type: 'highpass', frequency: 1600 }, { type: 'lowpass', frequency: 7500 }]);
        }
        break;
      case 'cloud':
        if (event.action === 'fire') {
          for (let i = 0; i < 4; i += 1) {
            const start = at + i * 0.11;
            this.tone(v, 'sine', 460 + i * 85, start, 0.22, LEVEL.toy * 0.65 * near, SHAPES.soft,
              { to: 690 + i * 120, over: 0.16 });
          }
        } else {
          const squeak = this.tone(v, 'triangle', 720, at, 0.48, LEVEL.toy * near, SHAPES.soft,
            { to: 1180, over: 0.26 }, [{ type: 'lowpass', frequency: 2800 }]);
          this.wobble(v, squeak, at, 14, 75, 0.42);
          this.grains(v, 'white', at + 0.16, 2.8, 34, LEVEL.toyAir * 0.42 * near,
            [{ type: 'highpass', frequency: 1200 }, { type: 'lowpass', frequency: 5200 }]);
        }
        break;
      case 'puffer':
        if (event.action === 'fire') {
          const hiccup = this.tone(v, 'triangle', 260, at, 0.34, LEVEL.toy * 2.5 * near, SHAPES.soft,
            { to: 720, over: 0.18 }, [{ type: 'bandpass', frequency: 900, q: 2.2 }]);
          this.wobble(v, hiccup, at, 18, 55, 0.25);
        } else {
          const rude: EnvelopeShape = { fast: 0.08, fastTau: 0.12, slowTau: 0.65, attack: 0.018 };
          const buzz = this.tone(v, 'sawtooth', 170, at, 2.2, LEVEL.raspberry * 3 * near, rude,
            { to: 62, over: 2.05 }, [{ type: 'bandpass', frequency: 680, q: 2.4, to: 240, over: 2.05 }, { type: 'lowpass', frequency: 2100 }]);
          this.wobble(v, buzz, at, 24, 95, 2.1);
          this.grains(v, 'brown', at + 0.05, 2.15, 18, LEVEL.raspberry * 1.65 * near,
            [{ type: 'bandpass', frequency: 520, q: 1.1, to: 150, over: 2.05 }]);
        }
        break;
    }
  }

  private fanfare(v: Voice, at: number, level: number): void {
    const notes = [293.66, 369.99, 440, 587.33];
    for (let i = 0; i < notes.length; i += 1) {
      const start = at + i * 0.13;
      this.tone(v, 'sawtooth', notes[i]!, start, i === notes.length - 1 ? 0.75 : 0.28,
        LEVEL.fanfare * level, SHAPES.soft, undefined, [{ type: 'lowpass', frequency: 2600 }]);
      this.tone(v, 'sine', notes[i]! * 2, start, i === notes.length - 1 ? 0.72 : 0.24,
        LEVEL.fanfare * 0.35 * level, SHAPES.soft);
    }
  }

  private spatialLevel(pos: Vec3): number {
    return 1 / (1 + this.distanceTo(pos) / 45);
  }

  // -------------------------------------------------------------------------------------------
  // Layers.

  private body(
    v: Voice, at: number, pitch: number, heat: number, peak: number,
    opts: { from?: number; to?: number; glide?: number; duration?: number; shape?: EnvelopeShape; drive?: number } = {},
  ): void {
    const from = (opts.from ?? 150) * pitch;
    const to = (opts.to ?? 45) * pitch * (1 - heat * 0.08);
    const glide = opts.glide ?? 0.09;
    const duration = opts.duration ?? 0.22;
    const gains = driveGains(opts.drive ?? 1.4 + heat * 3);
    const c = this.context;
    const pre = v.keep(c.createGain());
    setAt(pre.gain, gains.input, at);
    const osc = v.keep(c.createOscillator());
    osc.type = 'sine';
    setAt(osc.frequency, from, at);
    expAt(osc.frequency, to, at + glide);
    connect(osc, pre);
    const env = v.keep(c.createGain());
    envelope(env.gain, opts.shape ?? SHAPES.body, (peak * gains.output) / (1 + heat * 0.35), at, duration);
    if (typeof c.createWaveShaper === 'function') {
      const shaper = v.keep(c.createWaveShaper());
      try {
        shaper.curve = getDriveCurve();
        shaper.oversample = '2x';
      } catch { /* A plain sine is fine. */ }
      connect(pre, shaper);
      connect(shaper, env);
    } else {
      connect(pre, env);
    }
    connect(env, v.input);
    v.play(osc, at, at + duration + 0.01);
    if (heat > 0.05) {
      // Heat adds a clean sub an octave down, after the drive so it stays round.
      const sub = v.keep(c.createOscillator());
      sub.type = 'sine';
      setAt(sub.frequency, from * 0.5, at);
      expAt(sub.frequency, Math.max(30, to * 0.7), at + glide * 1.4);
      const subEnv = v.keep(c.createGain());
      envelope(subEnv.gain, SHAPES.body, peak * heat * 0.5, at, duration * 1.15);
      connect(sub, subEnv);
      connect(subEnv, v.input);
      v.play(sub, at, at + duration * 1.15 + 0.01);
    }
  }

  /** Hollow wood: a short excitation ringing two resonant bandpasses near 320 and 780 Hz. */
  private wood(v: Voice, at: number, pitch: number): void {
    this.noise(v, 'white', at, 0.012, LEVEL.wood, SHAPES.grain, [{ type: 'bandpass', frequency: 320 * pitch, q: 16 }], 0.22);
    this.noise(v, 'white', at, 0.01, LEVEL.wood * 0.7, SHAPES.grain, [{ type: 'bandpass', frequency: 780 * pitch, q: 20 }], 0.15);
    this.tone(v, 'triangle', 320 * pitch, at, 0.09, LEVEL.woodTone, SHAPES.knock, { to: 300 * pitch, over: 0.09 });
  }

  private creak(v: Voice, at: number, pitch: number): void {
    const shape: EnvelopeShape = { fast: 0, fastTau: 0.1, slowTau: 0.14, attack: 0.05 };
    const osc = this.tone(v, 'sawtooth', 165 * pitch, at, 0.34, LEVEL.creak, shape, { to: 96 * pitch, over: 0.34 }, [
      { type: 'lowpass', frequency: 900, q: 2.5 }, { type: 'highpass', frequency: 160 },
    ]);
    this.wobble(v, osc, at, 23, 40, 0.34);
  }

  private snap(v: Voice, at: number, pitch: number): void {
    this.noise(v, 'white', at + 0.004, 0.04, LEVEL.snap, SHAPES.grain, [
      { type: 'highpass', frequency: 1400 * pitch }, { type: 'lowpass', frequency: 6500 },
    ]);
    this.noise(v, 'brown', at + 0.02, 0.18, LEVEL.snap * 0.8, SHAPES.knock, [
      { type: 'bandpass', frequency: 520 * pitch, q: 1.4 },
    ]);
  }

  private clack(v: Voice, at: number, pitch: number): void {
    this.noise(v, 'white', at, 0.01, LEVEL.clack, SHAPES.grain, [{ type: 'bandpass', frequency: 240 * pitch, q: 9 }], 0.12);
    this.noise(v, 'white', at, 0.008, LEVEL.clack * 0.8, SHAPES.grain, [{ type: 'bandpass', frequency: 620 * pitch, q: 11 }], 0.09);
    this.tone(v, 'triangle', 108 * pitch, at, 0.08, LEVEL.clackTone, SHAPES.knock, { to: 72 * pitch, over: 0.06 });
  }

  /** Five inharmonic glass partials with a long, gently beating shimmer. */
  private glass(v: Voice, at: number, pitch: number, broke: boolean): void {
    const base = 880 * pitch;
    for (let i = 0; i < GLASS_PARTIALS.length; i += 1) {
      const frequency = base * GLASS_PARTIALS[i];
      if (frequency > 16_000) continue;
      const duration = 1.6 / (1 + i * 0.45);
      const peak = LEVEL.glass / (1 + i * 0.5);
      this.tone(v, 'sine', frequency, at, duration, peak, SHAPES.ring);
      if (i < 2) this.tone(v, 'sine', frequency * 1.0025, at, duration, peak * 0.6, SHAPES.ring);
    }
    this.noise(v, 'white', at, 0.012, LEVEL.glassClick, SHAPES.grain, [{ type: 'highpass', frequency: 4000 }]);
    if (broke) {
      this.grains(v, 'white', at + 0.02, 0.45, 10, LEVEL.glassClick * 0.9, [
        { type: 'highpass', frequency: 5000 }, { type: 'lowpass', frequency: 12000 },
      ]);
      this.tone(v, 'sine', base * 1.5, at + 0.03, 1.1, LEVEL.glass * 0.4, SHAPES.ring);
    }
  }

  /** Soft rubbery pomf and an upward airy pop; the floater sings a note of the chain's tune. */
  private pomf(v: Voice, at: number, pitch: number, bright: boolean, step: number): void {
    const rubber: EnvelopeShape = { fast: 0.3, fastTau: 0.03, slowTau: 0.07, attack: 0.008 };
    this.tone(v, 'triangle', (bright ? 260 : 210) * pitch, at, 0.2, LEVEL.pomf * (bright ? 0.7 : 1), rubber,
      { to: (bright ? 180 : 135) * pitch, over: 0.12 }, [{ type: 'lowpass', frequency: 900, q: 0.8 }]);
    this.noise(v, 'white', at + 0.012, 0.14, LEVEL.air * (bright ? 1.2 : 1), SHAPES.soft, [
      { type: 'highpass', frequency: 500 }, { type: 'lowpass', frequency: 2500, to: bright ? 5000 : 2500, over: 0.1 },
      { type: 'bandpass', frequency: bright ? 900 : 600, q: 1.2, to: bright ? 3600 : 2400, over: 0.12 },
    ]);
    if (bright) {
      const note = FLOATER_NOTES[step % FLOATER_NOTES.length];
      const sing: EnvelopeShape = { fast: 0.25, fastTau: 0.05, slowTau: 0.22, attack: 0.006 };
      this.tone(v, 'sine', note * 0.94, at, 0.5, LEVEL.note, sing, { to: note, over: 0.05 });
      this.tone(v, 'sine', note * 2 * 0.94, at, 0.3, LEVEL.note * 0.22, sing, { to: note * 2, over: 0.05 });
    }
  }

  private debris(v: Voice, at: number, pitch: number, broke: boolean): void {
    this.grains(v, 'white', at + 0.015, 0.25, broke ? 9 : 5, LEVEL.debris * (broke ? 1.25 : 1), [
      { type: 'highpass', frequency: 900 * pitch }, { type: 'lowpass', frequency: 5000 },
    ]);
  }

  private playAnimalTake(v: Voice, kind: FriendKind, at: number): void {
    const last = this.lastAnimal.get(kind) ?? Number.NEGATIVE_INFINITY;
    if (at - last < 0.5) return;
    this.lastAnimal.set(kind, at);
    const names: readonly [MediaName, MediaName] = kind === 'capybara'
      ? ['capybara1', 'capybara2']
      : kind === 'leopard' ? ['leopard1', 'leopard2'] : ['dragon1', 'dragon2'];
    this.playTake(v, kind, names, at, true);
  }

  /** Alternates the two takes, with small rate variation and a click-free edge envelope. */
  private playTake(
    v: Voice, key: string, names: readonly [MediaName, MediaName], at: number, modest: boolean,
  ): void {
    const index = this.take.get(key) ?? 0;
    const name = names[index];
    const buffer = this.media.get(name);
    if (!buffer) return;
    this.take.set(key, index === 0 ? 1 : 0);
    const rate = this.rng.range(0.92, 1.1);
    const duration = Math.max(0.04, bufferSeconds(buffer) / rate);
    const src = v.keep(this.context.createBufferSource());
    src.buffer = buffer;
    setAt(src.playbackRate, rate, at);
    const gain = v.keep(this.context.createGain());
    const shape: EnvelopeShape = { fast: 0, fastTau: 0.04, slowTau: Math.max(0.08, duration * 0.42), attack: 0.012 };
    envelope(gain.gain, shape, LEVEL.clip * (modest ? 0.72 : 0.9), at, duration);
    connect(src, gain);
    connect(gain, v.input);
    v.play(src, at, at + duration + 0.01, 0);
  }

  // -------------------------------------------------------------------------------------------
  // Building blocks.

  private tone(
    v: Voice, type: OscillatorType, frequency: number, at: number, duration: number, peak: number,
    shape: EnvelopeShape, glide?: { to: number; over: number }, filters?: Filter[],
  ): OscillatorNode {
    const c = this.context;
    const osc = v.keep(c.createOscillator());
    osc.type = type;
    setAt(osc.frequency, frequency, at);
    if (glide) expAt(osc.frequency, glide.to, at + glide.over);
    const env = v.keep(c.createGain());
    envelope(env.gain, shape, peak, at, duration);
    let tail: AudioNode = osc;
    if (filters) for (const f of filters) tail = this.filter(v, tail, f, at);
    connect(tail, env);
    connect(env, v.input);
    v.play(osc, at, at + duration + 0.01);
    return osc;
  }

  private noise(
    v: Voice, kind: 'white' | 'brown', at: number, duration: number, peak: number, shape: EnvelopeShape,
    filters: Filter[], ring = 0,
  ): { filters: BiquadFilterNode[] } | null {
    const buffer = this.buffers?.[kind];
    if (!buffer) return null;
    const c = this.context;
    const src = v.keep(c.createBufferSource());
    src.buffer = buffer;
    const env = v.keep(c.createGain());
    envelope(env.gain, shape, peak, at, duration);
    connect(src, env);
    let tail: AudioNode = env;
    const nodes: BiquadFilterNode[] = [];
    for (const f of filters) {
      tail = this.filter(v, tail, f, at);
      nodes.push(tail as BiquadFilterNode);
    }
    connect(tail, v.input);
    // A resonator rings on after its excitation stops; keep the voice alive for it.
    const offset = this.rng.next() * Math.max(0, bufferSeconds(buffer) - duration - 0.05);
    v.play(src, at, at + duration + ring + 0.01, offset);
    return { filters: nodes };
  }

  /** Several short noise grains from one source, with random spacing and falling level. */
  private grains(
    v: Voice, kind: 'white' | 'brown', at: number, span: number, count: number, peak: number, filters: Filter[],
  ): void {
    const buffer = this.buffers?.[kind];
    if (!buffer) return;
    const c = this.context;
    const src = v.keep(c.createBufferSource());
    src.buffer = buffer;
    const env = v.keep(c.createGain());
    const g = env.gain;
    setAt(g, 0, at);
    let t = at;
    const slot = span / count;
    for (let i = 0; i < count; i += 1) {
      const length = Math.min(slot * 0.95, 0.012 + this.rng.next() * 0.02);
      const start = at + i * slot + this.rng.next() * (slot - length);
      const level = peak * (1 - i / (count + 1)) * (0.55 + this.rng.next() * 0.45);
      if (start <= t) continue;
      try {
        g.setValueAtTime(0, start);
        g.linearRampToValueAtTime(level, start + 0.0015);
        g.linearRampToValueAtTime(level * 0.3, start + length * 0.45);
        g.linearRampToValueAtTime(0, start + length);
      } catch { /* Sound stays optional. */ }
      t = start + length;
    }
    connect(src, env);
    let tail: AudioNode = env;
    for (const f of filters) tail = this.filter(v, tail, f, at);
    connect(tail, v.input);
    const offset = this.rng.next() * Math.max(0, bufferSeconds(buffer) - span - 0.1);
    v.play(src, at, t + 0.01, offset);
  }

  private filter(v: Voice, input: AudioNode, f: Filter, at: number): BiquadFilterNode {
    const node = v.keep(this.context.createBiquadFilter());
    node.type = f.type;
    setAt(node.frequency, f.frequency, at);
    setAt(node.Q, f.q ?? 0.707, at);
    if (f.to !== undefined && f.over !== undefined) expAt(node.frequency, f.to, at + f.over);
    connect(input, node);
    return node;
  }

  /** Pitch wobble through detune, fading out (or in, for the whistle) over the sound. */
  private wobble(v: Voice, target: OscillatorNode, at: number, rate: number, cents: number, duration: number, growing = false): void {
    const c = this.context;
    if (!target.detune) return;
    const lfo = v.keep(c.createOscillator());
    lfo.type = 'sine';
    setAt(lfo.frequency, rate, at);
    const depth = v.keep(c.createGain());
    setAt(depth.gain, growing ? cents * 0.2 : cents, at);
    try { depth.gain.linearRampToValueAtTime(growing ? cents : cents * 0.1, at + duration); } catch { /* Optional. */ }
    connect(lfo, depth);
    connect(depth, target.detune);
    v.play(lfo, at, at + duration + 0.01);
  }

  /** +-6% and never the same as the last hit. */
  private impactPitch(): number {
    let value = 1;
    for (let attempts = 0; attempts < 6; attempts += 1) {
      value = 0.94 + this.rng.next() * 0.12;
      if (Math.abs(value - this.lastPitch) > 0.015) break;
    }
    if (Math.abs(value - this.lastPitch) <= 0.015) value = this.lastPitch > 1 ? this.lastPitch - 0.03 : this.lastPitch + 0.03;
    this.lastPitch = value;
    return value;
  }

  private distanceTo(pos: Vec3): number {
    const l = this.listener;
    if (!l) return 0;
    return Math.hypot(pos.x - l.pos.x, pos.y - l.pos.y, pos.z - l.pos.z);
  }

  /** Right of the listener is (-cos yaw, 0, sin yaw). */
  panFor(pos: Vec3): number {
    const l = this.listener;
    if (!l) return 0;
    const dx = pos.x - l.pos.x;
    const dz = pos.z - l.pos.z;
    const right = -Math.cos(l.yaw) * dx + Math.sin(l.yaw) * dz;
    const distance = Math.hypot(dx, dz);
    return Math.max(-0.8, Math.min(0.8, (right / Math.max(4, distance)) * 0.8));
  }
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
