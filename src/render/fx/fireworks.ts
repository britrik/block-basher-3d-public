import { Color, type PerspectiveCamera } from 'three';
import type { World } from '../../sim/types';
import { SHAPE, type Sprites, type SpriteSpec } from './bursts';

/**
 * Festival fireworks, the reward for lighting all five gongs. Every shell is aimed by angle from the
 * camera: it rises in front of the current heading, spread left and right, and bursts above the horizon
 * inside the frame, in landscape or portrait. Sizes are set by angle too, so a main burst spans about a
 * third of the screen height however far away it goes off.
 *
 * Each burst: a rising tail, a crisp chrysanthemum head whose stars slow and droop, an inner pistil in a
 * second colour, then a lingering willow or crackle. Colours are clear and saturated so they read
 * against the peach and blue sky, and mostly painted over rather than added, capped well below white,
 * so even overlapping bursts stay dimmer than the sun disc.
 */

/** Coral, magenta, amber, cyan and violet: the star colour, then a paler tone for the pistil and glitter. */
const PALETTE = [
  [new Color('#FF4B2E'), new Color('#FF9A7A')],
  [new Color('#FF1F8E'), new Color('#FF8CCB')],
  [new Color('#FF9C0A'), new Color('#FFD36B')],
  [new Color('#14CFFF'), new Color('#8FEBFF')],
  [new Color('#8A4DFF'), new Color('#C7A6FF')],
] as const;
const WILLOW = new Color('#FFB02E');
const CRACKLE = new Color('#FFE7B0');

/** Channel ceiling for every firework colour, in linear light. */
const CEILING = 0.8;

/** A main burst's radius as a fraction of the half-height of the view: a diameter of a third of it. */
const SPAN = 1 / 3;
/** Rough festival length; only the opening salvo depends on it, and the end is read from the sim. */
const OPENING = 8;
/** Launch gaps in seconds: a busy opening keeps two or three bursts up, then a steady beat. */
const OPENING_GAP = 0.85;
const LATER_GAP = 1.2;
/** Seconds from launch to burst. */
const FUSE = 1.05;
/** Drag on the stars, per second, and the time by which they have covered most of the burst radius. */
const STAR_DRAG = 3;
const STAR_REACH = 0.8;

const MAX_SHELLS = 6;
const SHELL_STRIDE = 12;
const enum K { x, y, z, vy, gravity, age, colour, live, kind, scale, tail, debt }

/** Spread of successive bursts across the usable width, from -1 (left) to 1 (right). */
const LANES = [-0.7, 0.6, -0.05, 0.85, -0.45, 0.3, -0.9, 0.05] as const;

export class Fireworks {
  private readonly shells = new Float32Array(MAX_SHELLS * SHELL_STRIDE);
  private timer = 0;
  private elapsed = -1;
  private lane = 0;
  private count = 0;
  private readonly tmp = new Color();
  private readonly core = new Color();

  constructor(private readonly world: World, private readonly sprites: Sprites, private readonly rand: () => number, private readonly high: boolean) {}

  update(festival: number, camera: PerspectiveCamera, dt: number): void {
    if (festival > 0) {
      if (this.elapsed < 0) {
        // The festival has just begun: two shells at once, one a beat behind, so the sky fills at once.
        this.elapsed = 0;
        this.timer = 0;
        this.count = 0;
        this.lane = Math.floor(this.rand() * LANES.length);
      }
      this.elapsed += dt;
      this.timer -= dt;
      // Stop launching once a burst could no longer go off inside the festival.
      if (this.timer <= 0 && festival > FUSE + 0.3) {
        const opening = this.elapsed < OPENING;
        this.timer = this.count === 0 ? 0.3 : opening ? OPENING_GAP * (0.85 + this.rand() * 0.3) : LATER_GAP;
        this.launch(camera);
        this.count += 1;
      }
    } else this.elapsed = -1;

    const s = this.shells;
    for (let i = 0; i < MAX_SHELLS; i += 1) {
      const o = i * SHELL_STRIDE;
      if (s[o + K.live] === 0) continue;
      s[o + K.age]! += dt;
      s[o + K.vy]! -= s[o + K.gravity]! * dt;
      s[o + K.y]! += s[o + K.vy]! * dt;
      // Rising tail: a thin trail of warm sparks that fall away behind the shell.
      s[o + K.debt]! += dt * (this.high ? 40 : 20);
      const colour = PALETTE[s[o + K.colour]!]!;
      while (s[o + K.debt]! >= 1) {
        s[o + K.debt]! -= 1;
        const size = s[o + K.tail]!;
        this.core.copy(WILLOW).lerp(colour[1], 0.35);
        const sp = this.begin(SHAPE.spark, this.cap(this.core, this.tmp), 0.85, 0.35);
        sp.size0 = size;
        sp.size1 = size * 0.3;
        sp.life = 0.45 + this.rand() * 0.2;
        sp.stretch = 0.06;
        sp.gravity = size * 8;
        sp.drag = 1;
        const k = this.rand() * dt;
        this.sprites.emit(
          s[o + K.x]! + (this.rand() - 0.5) * size, s[o + K.y]! - s[o + K.vy]! * k, s[o + K.z]! + (this.rand() - 0.5) * size,
          (this.rand() - 0.5) * size * 6, -s[o + K.vy]! * 0.15, (this.rand() - 0.5) * size * 6,
        );
      }
      if (s[o + K.age]! >= FUSE) {
        s[o + K.live] = 0;
        this.burst(s[o + K.x]!, s[o + K.y]!, s[o + K.z]!, s[o + K.colour]!, s[o + K.kind]!, s[o + K.scale]!, camera);
      }
    }
  }

  /** Aims a shell by angle: in front of the camera's heading, in its lane, above the horizon and inside the frame. */
  private launch(camera: PerspectiveCamera): void {
    let slot = -1;
    for (let i = 0; i < MAX_SHELLS; i += 1) if (this.shells[i * SHELL_STRIDE + K.live] === 0) { slot = i; break; }
    if (slot < 0) return;
    const e = camera.matrixWorld.elements;
    const cam = camera.position;
    let fx = -e[8]!, fz = -e[10]!;
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;
    const pitch = Math.asin(Math.max(-1, Math.min(1, -e[9]!)));
    const halfV = (camera.fov * Math.PI) / 360;
    const tanV = Math.tan(halfV);
    const halfH = Math.atan(tanV * camera.aspect);
    // Angular radius of a main burst, and the band it must sit in: its centre well above the horizon (the
    // chase camera looks down a little, so a burst a third of the view high cannot all be sky), its highest
    // stars inside the top of the frame.
    let scale = 1;
    let rho = Math.atan(tanV * SPAN);
    const top = pitch + halfV - 0.015;
    const floor = Math.max(0, pitch - halfV + 0.03);
    const band = top - floor;
    if (band < 1.5 * rho) {
      // A steeply pitched camera leaves less room than a full-size burst needs: shrink it to fit, but not by much.
      scale = Math.max(0.75, band / (1.5 * rho));
      rho *= scale;
    }
    const lo = floor + 0.5 * rho;
    const hi = top - rho;
    const elevation = hi > lo ? lo + (hi - lo) * (0.35 + 0.4 * this.rand()) : (lo + hi) / 2;
    const usable = Math.max(0, halfH - rho - 0.03);
    const lane = LANES[this.lane % LANES.length]!;
    this.lane += 1 + (this.rand() < 0.3 ? 1 : 0);
    const azimuth = usable * Math.max(-1, Math.min(1, lane + (this.rand() - 0.5) * 0.2));
    // Direction of the burst centre.
    const ca = Math.cos(azimuth), sa = Math.sin(azimuth);
    const hx = fx * ca - fz * sa, hz = fz * ca + fx * sa;
    const ce = Math.cos(elevation), se = Math.sin(elevation);
    const dx = hx * ce, dy = se, dz = hz * ce;
    // As far as 70 to 110 m, but always nearer than a hill, cliff or island that would hide its heart.
    // The test ray is kept a little above level, so open ground in front never pulls a burst in.
    let distance = 70 + this.rand() * 40;
    const lowE = Math.max(0.02, elevation - 0.4 * rho);
    const lce = Math.cos(lowE), lse = Math.sin(lowE);
    for (let t = 8; t < distance; t += 6) {
      const x = cam.x + hx * lce * t, y = cam.y + lse * t, z = cam.z + hz * lce * t;
      if (this.world.terrainHeight(x, z) > y) { distance = Math.max(24, t * 0.8); break; }
    }
    const islands = this.world.islands;
    for (let n = 0; n < islands.length; n += 1) {
      const island = islands[n]!;
      const ox = island.x - cam.x, oy = island.y - cam.y, oz = island.z - cam.z;
      const along = ox * dx + oy * dy + oz * dz;
      if (along <= 0 || along > distance + island.radius) continue;
      const miss = Math.hypot(ox - dx * along, oy - dy * along, oz - dz * along);
      if (miss < island.radius + Math.tan(rho) * along) distance = Math.max(24, Math.min(distance, along - island.radius * 1.1));
    }
    const x = cam.x + dx * distance, y = cam.y + dy * distance, z = cam.z + dz * distance;
    const radius = Math.tan(rho) * distance;
    // The shell rises from well below, slowing to a stop as it bursts.
    const rise = radius * 2.4;
    const o = slot * SHELL_STRIDE;
    const s = this.shells;
    s[o + K.x] = x;
    s[o + K.y] = y - rise;
    s[o + K.z] = z;
    s[o + K.vy] = (2 * rise) / FUSE;
    s[o + K.gravity] = (2 * rise) / (FUSE * FUSE);
    s[o + K.age] = 0;
    s[o + K.colour] = (this.count * 2 + Math.floor(this.rand() * 2)) % PALETTE.length;
    s[o + K.live] = 1;
    s[o + K.kind] = this.rand() < 0.5 ? 0 : 1;
    s[o + K.scale] = scale;
    s[o + K.tail] = distance * 0.0065;
    s[o + K.debt] = 0;
  }

  private burst(x: number, y: number, z: number, colourIndex: number, kind: number, scale: number, camera: PerspectiveCamera): void {
    const colour = PALETTE[colourIndex]!;
    const second = PALETTE[(colourIndex + 2) % PALETTE.length]!;
    const sprites = this.sprites;
    const rand = this.rand;
    // Sized by angle from where the camera is now, so it spans a third of the view at any distance.
    const distance = Math.max(10, Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z));
    const R = distance * Math.tan((camera.fov * Math.PI) / 360) * SPAN * scale;
    const reach = 1 - Math.exp(-STAR_DRAG * STAR_REACH);
    const speed = (R * STAR_DRAG) / reach;
    const fall = R * 0.9;

    // A soft, tinted bloom behind the head; small and faint so it never lights up the screen.
    const bloom = this.begin(SHAPE.glow, this.cap(colour[0], this.tmp), 0.22, 0.35);
    bloom.size0 = R * 0.35;
    bloom.size1 = R * 1.1;
    bloom.growEase = 3;
    bloom.life = 0.6;
    bloom.fadeOut = 1.5;
    sprites.emit(x, y, z);

    // Chrysanthemum head: crisp stars over a sphere, each with a trail of embers behind it on the same
    // path, so the head reads as bold streaks from the heart that slow and droop together.
    // About 330 sprites a burst on high and 110 on low, so the four or five alive at once fit the pool.
    const stars = this.high ? 72 : 32;
    const trail = this.high ? 2 : 1;
    for (let i = 0; i < stars; i += 1) {
      const k = (i + 0.5) / stars;
      const phi = Math.acos(1 - 2 * k);
      const theta = i * 2.39996 + rand() * 0.25;
      const ux = Math.sin(phi) * Math.cos(theta), uy = Math.cos(phi), uz = Math.sin(phi) * Math.sin(theta);
      const v = speed * (0.94 + rand() * 0.1);
      const life = 2.0 + rand() * 0.5;
      for (let j = 0; j <= trail; j += 1) {
        const f = 1 - j * 0.09;
        const sp = this.begin(SHAPE.spark, this.cap(j === 0 ? colour[0] : this.core.copy(colour[0]).lerp(colour[1], 0.25 * j), this.tmp), 1 - j * 0.2, 0.2);
        sp.size0 = R * (0.085 - j * 0.015);
        sp.size1 = R * (0.036 - j * 0.006);
        sp.life = life - j * 0.25;
        sp.drag = STAR_DRAG;
        sp.gravity = fall;
        sp.stretch = 0.09;
        // Below 1 the star holds its colour for most of its life, then goes out.
        sp.fadeOut = 0.6;
        sprites.emit(x, y, z, ux * v * f, uy * v * f, uz * v * f);
      }
      // Crackle: bright pops along the stars' paths as they fade, emitted now with the same motion.
      if (kind === 1 && i % 2 === 0) {
        const c = this.begin(SHAPE.twinkle, this.cap(CRACKLE, this.tmp), 0.95, 0.5);
        c.size0 = R * 0.1;
        c.size1 = R * 0.03;
        c.life = 0.12 + rand() * 0.1;
        c.delay = 1.3 + rand() * 1.1;
        c.drag = STAR_DRAG;
        c.gravity = fall;
        c.spin = (rand() - 0.5) * 6;
        sprites.emit(x, y, z, ux * v * 0.97, uy * v * 0.97, uz * v * 0.97);
      }
    }
    // Pistil: a smaller inner sphere in a second colour.
    const inner = this.high ? 20 : 10;
    for (let i = 0; i < inner; i += 1) {
      const k = (i + 0.5) / inner;
      const phi = Math.acos(1 - 2 * k);
      const theta = i * 2.39996 + rand() * 0.4;
      const v = speed * 0.45 * (0.9 + rand() * 0.2);
      const sp = this.begin(SHAPE.spark, this.cap(second[1], this.tmp), 0.95, 0.25);
      sp.size0 = R * 0.048;
      sp.size1 = R * 0.02;
      sp.life = 1.4 + rand() * 0.4;
      sp.drag = STAR_DRAG;
      sp.gravity = fall * 0.8;
      sp.stretch = 0.06;
      sp.fadeOut = 0.7;
      sprites.emit(x, y, z, Math.sin(phi) * Math.cos(theta) * v, Math.cos(phi) * v, Math.sin(phi) * Math.sin(theta) * v);
    }
    if (kind !== 0) return;
    // Willow: heavy gold embers that hang on after the head, drooping into long soft tails.
    const rays = this.high ? 28 : 10;
    this.core.copy(WILLOW).lerp(colour[0], 0.25);
    this.cap(this.core, this.core);
    for (let i = 0; i < rays; i += 1) {
      const k = (i + 0.5) / rays;
      // Mostly the upper part, so the tails fall down through the head.
      const phi = Math.acos(1 - 1.4 * k);
      const theta = i * 2.39996 + rand() * 0.4;
      const ux = Math.sin(phi) * Math.cos(theta), uy = Math.cos(phi), uz = Math.sin(phi) * Math.sin(theta);
      for (let j = 0; j < 2; j += 1) {
        const v = speed * (0.9 - j * 0.1) * (0.95 + rand() * 0.08);
        const w = this.begin(SHAPE.spark, this.core, 0.8 - j * 0.25, 0.3);
        w.size0 = R * (0.042 - j * 0.01);
        w.size1 = R * 0.016;
        w.life = 3.4 + rand() * 0.5 - j * 0.4;
        w.fadeIn = 0.3;
        w.fadeOut = 0.9;
        w.drag = 2.9;
        w.gravity = fall * 1.25;
        w.stretch = 0.45;
        sprites.emit(x, y, z, ux * v, uy * v, uz * v);
      }
    }
  }

  /** A sprite spec for fireworks: out in the sky, clear of the distance haze. */
  private begin(shape: number, colour: Color, alpha: number, add: number): SpriteSpec {
    const spec = this.sprites.begin(shape, colour, alpha, add);
    spec.fog = false;
    return spec;
  }

  private cap(colour: Color, out: Color): Color {
    out.copy(colour);
    const m = Math.max(out.r, out.g, out.b);
    if (m > CEILING) out.multiplyScalar(CEILING / m);
    return out;
  }
}
