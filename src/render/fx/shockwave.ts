import type { Color } from 'three';
import type { World } from '../../sim/types';
import type { Ribbons } from './trail';

/**
 * Flat rings that lie on the land: slam shockwaves, gong waves, landing rings, mushroom bounces and the
 * splash ring on the cloud sea. Terrain-following rings sample the ground under every vertex, so they
 * climb over hills and step up onto islands rather than cutting through them.
 */

export interface RingSpec {
  r0: number;
  r1: number;
  width0: number;
  width1: number;
  life: number;
  delay: number;
  /** Exponent of the ease-out on the radius. */
  ease: number;
  /** Springy overshoot instead of an ease, for bounces. */
  spring: boolean;
  /** Rises at this speed, m/s (bounce rings lift off the cap). */
  rise: number;
  follow: boolean;
  segments: number;
  alpha: number;
  add: number;
  /** Fades as it grows (1) or holds and drops at the end (0). */
  fadeWithRadius: number;
  r: number;
  g: number;
  b: number;
  /** Soft edges as a fraction of the half width. */
  soft: number;
}

const RING_STRIDE = 21;
const enum R {
  x, y, z, age, life, r0, r1, w0, w1, ease, spring, rise, follow, segments, alpha, add, fadeR, r, g, b, soft,
}

const MAX_SEGMENTS = 128;

export class GroundRings {
  readonly spec: RingSpec = {
    r0: 0.5, r1: 4, width0: 0.5, width1: 0.2, life: 0.4, delay: 0, ease: 3, spring: false, rise: 0, follow: true,
    segments: 48, alpha: 1, add: 0.5, fadeWithRadius: 0, r: 1, g: 1, b: 1, soft: 0.7,
  };
  private readonly state: Float32Array;
  private count = 0;
  private readonly heights = new Float32Array((MAX_SEGMENTS + 1) * 2);

  constructor(private readonly world: World, private readonly cap = 20) {
    this.state = new Float32Array(cap * RING_STRIDE);
  }

  begin(colour: Color): RingSpec {
    const s = this.spec;
    s.r0 = 0.5; s.r1 = 4; s.width0 = 0.5; s.width1 = 0.2; s.life = 0.4; s.delay = 0; s.ease = 3; s.spring = false;
    s.rise = 0; s.follow = true; s.segments = 48; s.alpha = 1; s.add = 0.5; s.fadeWithRadius = 0; s.soft = 0.7;
    s.r = colour.r; s.g = colour.g; s.b = colour.b;
    return s;
  }

  emit(x: number, y: number, z: number): void {
    let i = this.count;
    if (i >= this.cap) {
      // Replace the ring nearest the end of its life.
      let best = 0;
      let bestT = -Infinity;
      for (let k = 0; k < this.cap; k += 1) {
        const t = this.state[k * RING_STRIDE + R.age]! / this.state[k * RING_STRIDE + R.life]!;
        if (t > bestT) { bestT = t; best = k; }
      }
      i = best;
    } else this.count += 1;
    const s = this.spec;
    const o = i * RING_STRIDE;
    const st = this.state;
    st[o + R.x] = x; st[o + R.y] = y; st[o + R.z] = z;
    st[o + R.age] = -s.delay; st[o + R.life] = s.life;
    st[o + R.r0] = s.r0; st[o + R.r1] = s.r1; st[o + R.w0] = s.width0; st[o + R.w1] = s.width1;
    st[o + R.ease] = s.ease; st[o + R.spring] = s.spring ? 1 : 0; st[o + R.rise] = s.rise;
    st[o + R.follow] = s.follow ? 1 : 0; st[o + R.segments] = Math.min(MAX_SEGMENTS, s.segments);
    st[o + R.alpha] = s.alpha; st[o + R.add] = s.add; st[o + R.fadeR] = s.fadeWithRadius;
    st[o + R.r] = s.r; st[o + R.g] = s.g; st[o + R.b] = s.b; st[o + R.soft] = s.soft;
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.count) {
      const o = i * RING_STRIDE;
      const age = this.state[o + R.age]! + dt;
      if (age >= this.state[o + R.life]!) {
        const last = this.count - 1;
        if (i !== last) this.state.copyWithin(o, last * RING_STRIDE, last * RING_STRIDE + RING_STRIDE);
        this.count = last;
        continue;
      }
      this.state[o + R.age] = age;
      i += 1;
    }
  }

  draw(ribbons: Ribbons): void {
    const st = this.state;
    for (let i = 0; i < this.count; i += 1) {
      const o = i * RING_STRIDE;
      const age = st[o + R.age]!;
      if (age < 0) continue;
      const t = age / st[o + R.life]!;
      let g: number;
      if (st[o + R.spring]! > 0) g = 1 - Math.exp(-7 * t) * Math.cos(16 * t);
      else g = 1 - Math.pow(1 - t, st[o + R.ease]!);
      const radius = st[o + R.r0]! + (st[o + R.r1]! - st[o + R.r0]!) * g;
      const width = st[o + R.w0]! + (st[o + R.w1]! - st[o + R.w0]!) * t;
      const fadeR = st[o + R.fadeR]!;
      const hold = 1 - Math.pow(t, 3);
      const fade = (1 - fadeR) * hold + fadeR * (1 - t) * (1 - t);
      const alpha = st[o + R.alpha]! * fade * Math.min(1, age / 0.03);
      const cx = st[o + R.x]!, cz = st[o + R.z]!;
      const cy = st[o + R.y]! + st[o + R.rise]! * age;
      const segs = st[o + R.segments]!;
      const follow = st[o + R.follow]! > 0;
      const inner = Math.max(0, radius - width);
      const outer = radius + width;
      const h = this.heights;
      if (follow) {
        for (let k = 0; k <= segs; k += 1) {
          const a = (k / segs) * Math.PI * 2;
          const ca = Math.cos(a), sa = Math.sin(a);
          h[k * 2] = this.ground(cx + ca * inner, cy, cz + sa * inner);
          h[k * 2 + 1] = this.ground(cx + ca * outer, cy, cz + sa * outer);
        }
      }
      const r = st[o + R.r]!, gg = st[o + R.g]!, b = st[o + R.b]!;
      const add = st[o + R.add]!;
      const soft = st[o + R.soft]!;
      ribbons.start();
      for (let k = 0; k <= segs; k += 1) {
        const a = (k / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        let yi = cy, yo = cy;
        let ai = alpha, ao = alpha;
        if (follow) {
          yi = h[k * 2]!;
          yo = h[k * 2 + 1]!;
          // Over the edge of the land: no ground, so that part of the ring fades out.
          if (!Number.isFinite(yi)) { yi = cy; ai = 0; }
          if (!Number.isFinite(yo)) { yo = cy; ao = 0; }
          yi += 0.12;
          yo += 0.12;
        }
        ribbons.pair(cx + ca * inner, yi, cz + sa * inner, cx + ca * outer, yo, cz + sa * outer, r, gg, b, ai, ao, k / segs, add, soft);
      }
    }
  }

  private ground(x: number, y: number, z: number): number {
    // Reach a little above the centre so a ring can ride up a slope or onto a low step.
    const h = this.world.groundHeight(x, y + 3, z);
    if (h === -Infinity || h < y - 12) return NaN;
    return h;
  }
}

// ---------------------------------------------------------------------------------------------
// Radial cracks left by a slam: dark blue-violet fissures with a glowing amber seam, fading over 2 s.

const CRACKS = 8;
const POINTS = 9;
const SET_STRIDE = 2 + CRACKS * POINTS * 3;
const CRACK_LIFE = 2;

export class Cracks {
  private readonly sets: Float32Array;
  private readonly ages: Float32Array;
  private count = 0;

  constructor(private readonly world: World, private readonly rand: () => number, private readonly cap = 3) {
    this.sets = new Float32Array(cap * SET_STRIDE);
    this.ages = new Float32Array(cap);
  }

  emit(x: number, y: number, z: number, radius: number): void {
    const i = this.count < this.cap ? this.count++ : 0;
    this.ages[i] = 0;
    const o = i * SET_STRIDE;
    const st = this.sets;
    st[o] = radius;
    st[o + 1] = 0;
    const rand = this.rand;
    const spin = rand() * Math.PI * 2;
    for (let c = 0; c < CRACKS; c += 1) {
      let a = spin + (c / CRACKS) * Math.PI * 2 + (rand() - 0.5) * 0.4;
      const length = radius * (0.26 + rand() * 0.24);
      let px = x, pz = z;
      for (let p = 0; p < POINTS; p += 1) {
        const k = o + 2 + (c * POINTS + p) * 3;
        if (p > 0) {
          a += (rand() - 0.5) * 0.9;
          const step = length / (POINTS - 1);
          px += Math.cos(a) * step;
          pz += Math.sin(a) * step;
        } else {
          px += Math.cos(a) * 0.4;
          pz += Math.sin(a) * 0.4;
        }
        const h = this.world.groundHeight(px, y + 3, pz);
        st[k] = px;
        st[k + 1] = Number.isFinite(h) && h > y - 8 ? h + 0.07 : NaN;
        st[k + 2] = pz;
      }
    }
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.count) {
      this.ages[i]! += dt;
      if (this.ages[i]! >= CRACK_LIFE) {
        const last = this.count - 1;
        if (i !== last) {
          this.sets.copyWithin(i * SET_STRIDE, last * SET_STRIDE, last * SET_STRIDE + SET_STRIDE);
          this.ages[i] = this.ages[last]!;
        }
        this.count = last;
        continue;
      }
      i += 1;
    }
  }

  draw(ribbons: Ribbons, dark: Color, seam: Color): void {
    for (let i = 0; i < this.count; i += 1) {
      const age = this.ages[i]!;
      const t = age / CRACK_LIFE;
      // Cracks race out over 0.12 s, then fade; the seam cools faster than the crack.
      const reach = Math.min(1, age / 0.12);
      const fade = 1 - t * t;
      const glow = Math.exp(-age * 4);
      const o = i * SET_STRIDE;
      const radius = this.sets[o]!;
      for (let pass = 0; pass < 2; pass += 1) {
        const colour = pass === 0 ? dark : seam;
        const alpha = pass === 0 ? 0.5 * fade : 0.95 * glow;
        if (alpha < 0.01) continue;
        for (let c = 0; c < CRACKS; c += 1) {
          ribbons.start();
          const visible = reach * (POINTS - 1);
          for (let p = 0; p < POINTS; p += 1) {
            if (p > visible + 1) break;
            const k = o + 2 + (c * POINTS + p) * 3;
            let x = this.sets[k]!, y = this.sets[k + 1]!, z = this.sets[k + 2]!;
            if (!Number.isFinite(y)) break;
            // Direction along the crack for the side vector.
            const kn = p < POINTS - 1 ? k + 3 : k - 3;
            let dx = this.sets[kn]! - x, dz = this.sets[kn + 2]! - z;
            if (p === POINTS - 1) { dx = -dx; dz = -dz; }
            if (p > visible) {
              // The growing end: interpolate towards the next point.
              const f = visible - (p - 1);
              const kp = k - 3;
              x = this.sets[kp]! + (x - this.sets[kp]!) * f;
              z = this.sets[kp + 2]! + (z - this.sets[kp + 2]!) * f;
              y = this.sets[kp + 1]! + (y - this.sets[kp + 1]!) * f;
            }
            const len = Math.hypot(dx, dz) || 1;
            const taper = 1 - p / (POINTS - 1);
            const half = (pass === 0 ? 0.03 + 0.13 * taper : 0.012 + 0.035 * taper) * Math.min(1.3, radius / 6);
            const sx = (-dz / len) * half, sz = (dx / len) * half;
            const lift = pass === 0 ? 0 : 0.015;
            ribbons.pair(x - sx, y + lift, z - sz, x + sx, y + lift, z + sz, colour.r, colour.g, colour.b, alpha, alpha, p, pass === 0 ? 0 : 0.35, pass === 0 ? 0.5 : 0.9);
          }
        }
      }
    }
  }
}
