import { Color, Vector3, type PerspectiveCamera } from 'three';
import type { FriendKind, FriendState, Sim, SimEvent, Vec3, World } from '../../sim/types';
import type { FrameContext } from '../view';
import { canopyPads, flowerProbe, MAX_PADS, shakeTree, treeOccluders } from '../world/foliage';
import { islandWaterfallPoints } from '../world/islands';
import { cliffWaterfallPoints, CLIFF_FALL_WIDTH, POOL } from '../world/water';
import { SHAPE, type Sprites } from './bursts';
import type { Debris } from './debris';
import type { Fire } from './fire';
import type { GroundRings } from './shockwave';

/**
 * Everything the stick touches that is not a target, and the animal friends: clonks on trunks,
 * mushrooms and rock, the swing through plants and water, flying through a canopy, bops, bounces,
 * parades, pounces, rides and dragon fire. Scenery reactions keep the world's cool colours; only the
 * small contact stars and sparks are warm, and the friends get warm, soft effects in their own tints.
 */

const hex = (value: string): Color => new Color(value);

const C = {
  star: hex('#FFF0D0'),
  paleGold: hex('#FFE3B0'),
  gold: hex('#FFC94D'),
  peach: hex('#FFB48A'),
  cream: hex('#FFE6C4'),
  white: hex('#FFFFFF'),
  amber: hex('#FFB547'),
  bark: hex('#C8A684'),
  barkDark: hex('#9C8068'),
  rockDust: hex('#E8E6F6'),
  rockDustDark: hex('#B4B2DA'),
  spore: hex('#EFFFA8'),
  teal: hex('#8FF2E0'),
  sporeMist: hex('#CFF5EE'),
  water: hex('#F4FBFF'),
  waterBlue: hex('#9ED8F2'),
  dust: hex('#EAD7AE'),
  dustDark: hex('#C9B48A'),
  ember: hex('#FFB04A'),
  emberHot: hex('#FFE0A0'),
  gust: hex('#F4FFE6'),
};

/** Fresh greens a shade lighter than the canopies, so shaken leaves read against them. */
const TREE_LEAF = [hex('#A6DE5E'), hex('#86D056'), hex('#C8E874'), hex('#69C46C'), hex('#B5E36A')];
const BARK = [hex('#B48660'), hex('#9A7258'), hex('#C49870')];
const ROCK = [hex('#8E96D2'), hex('#7D86C8'), hex('#A6ACE0'), hex('#6E78BC')];
/** The meadow's flowers: blues, white and lilac. */
const FLOWER = [hex('#6FA2FF'), hex('#F2F6FF'), hex('#9FD6FF'), hex('#BDB0FF')];
const PETAL = [hex('#FF9A80'), hex('#FFB8A6'), hex('#FFD3C4'), hex('#FFC94D'), hex('#FF8A6A')];
const WARM_LEAF = [hex('#FFB13B'), hex('#F2C14E'), hex('#FF9F5A')];

/** Body sizes at scale 1 (spec section 1): radius and back height. */
const BODY: Record<FriendKind, { radius: number; back: number }> = {
  capybara: { radius: 0.75, back: 1.05 },
  leopard: { radius: 0.8, back: 1.2 },
  dragon: { radius: 1.5, back: 1.9 },
};
/** Each kind's own warm tint for its puffs and rings. */
const TINT: Record<FriendKind, Color> = {
  capybara: hex('#E0A868'),
  leopard: hex('#F2E6D4'),
  dragon: hex('#FF8A6A'),
};

/** Seconds between leaf bursts when flying through canopies. */
export const CANOPY_BURST_GAP = 0.4;
const MAX_FRIENDS = 16;
const MAX_SHOWERS = 8;
const MAX_SWIRLS = 6;
const MAX_LATER = 8;
const SWIRL_LIFE = 0.75;

/** Rate-limits canopy bursts: true when a burst may start now. */
export class CanopyGate {
  private last = -Infinity;
  private inside = -1;

  /** canopy: the index of the canopy the player is inside, or -1. */
  test(canopy: number, time: number): boolean {
    if (canopy < 0) {
      this.inside = -1;
      return false;
    }
    if (time < this.last) this.last = -Infinity;
    // A new canopy bursts at once (if the gap allows); staying in one bursts again each gap.
    if (time - this.last < CANOPY_BURST_GAP) {
      this.inside = canopy;
      return false;
    }
    this.last = time;
    this.inside = canopy;
    return true;
  }

  get current(): number { return this.inside; }
}

const enum Later { petals, splash }

export class SceneryFx {
  /** Particle count multiplier: tier, then halved in Calm. */
  k = 1;
  private readonly tmp = new Color();
  private readonly v = new Vector3();
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly pads = new Float32Array(MAX_PADS * 5);
  // Canopy ellipsoids for the fly-through test: x, y, z, rx, ry, rz, tree index.
  private readonly canopies: Float32Array;
  private readonly canopyCount: number;
  private readonly gate = new CanopyGate();
  // Leaf showers in progress: tree index, leaves left, seconds since start, dir x, dir z, rate per second, debt.
  private readonly showers = new Float32Array(MAX_SHOWERS * 7);
  private showerCount = 0;
  // Parade-joining swirls: friend id, age, x, y, z, radius, back height, phase, debt.
  private readonly swirls = new Float32Array(MAX_SWIRLS * 9);
  private swirlCount = 0;
  // Delayed effects: kind, seconds to wait, x, y, z, a, b, c.
  private readonly later = new Float32Array(MAX_LATER * 8);
  private laterCount = 0;
  // Friends: was airborne, fastest fall while airborne, seconds since an arrive or pounce.
  private readonly airborne = new Uint8Array(MAX_FRIENDS);
  private readonly fall = new Float32Array(MAX_FRIENDS);
  private readonly quiet = new Float32Array(MAX_FRIENDS).fill(10);
  private readonly falls: Float32Array[];

  constructor(
    private readonly world: World,
    private readonly sprites: Sprites,
    private readonly debris: Debris,
    private readonly rings: GroundRings,
    private readonly fire: Fire,
    /** Where an animal's mouth is drawn; the simulation's fire starts from its head. */
    private readonly mouth: ((id: number) => Vec3 | null) | undefined,
    private readonly rand: () => number,
    private readonly high: boolean,
  ) {
    const list: number[] = [];
    world.trees.forEach((tree, index) => {
      for (const o of treeOccluders([tree])) list.push(o.x, o.y, o.z, o.rx, o.ry, o.rz, index);
    });
    this.canopies = new Float32Array(list);
    this.canopyCount = list.length / 7;
    this.falls = [cliffWaterfallPoints(world), islandWaterfallPoints(world)].map(points => {
      const out = new Float32Array(points.length * 3);
      points.forEach((p, i) => out.set([p.x, p.y, p.z], i * 3));
      return out;
    });
  }

  private r(lo: number, hi: number): number { return lo + (hi - lo) * this.rand(); }
  private pick(list: readonly Color[]): Color { return list[Math.floor(this.rand() * list.length) % list.length]!; }
  private n(base: number, least = 1): number { return Math.max(least, Math.round(base * this.k)); }

  private friend(sim: Sim, id: number): FriendState | null {
    const list = sim.friends;
    if (!list) return null;
    const direct = list[id];
    if (direct && direct.id === id) return direct;
    for (let i = 0; i < list.length; i += 1) if (list[i]!.id === id) return list[i]!;
    return null;
  }

  private ground(x: number, y: number, z: number): number {
    const h = this.world.groundHeight(x, y + 0.5, z);
    return Number.isFinite(h) ? h : y;
  }

  // ---- small building blocks -----------------------------------------------------------------

  /** A small contact star: half the size of a target hit's, so targets stay the loudest thing. */
  private star(x: number, y: number, z: number, tint: Color, size: number): void {
    const s = this.sprites.begin(SHAPE.star, this.tmp.copy(C.star).lerp(tint, 0.5), 0.95, 0.3);
    s.size0 = size; s.size1 = size * 1.15; s.life = 0.06; s.fadeOut = 1.5; s.rot = this.rand() * Math.PI;
    this.sprites.emit(x, y, z);
    const g = this.sprites.begin(SHAPE.glow, tint, 0.35, 0.5);
    g.size0 = size * 0.7; g.size1 = size; g.life = 0.08; g.fadeOut = 2;
    this.sprites.emit(x, y, z);
  }

  private dust(x: number, y: number, z: number, count: number, speed: number, s0: number, s1: number, a: Color, b: Color, alpha = 0.55, floor = -1e9): void {
    for (let i = 0; i < count; i += 1) {
      const ang = (i / count) * Math.PI * 2 + this.rand() * 0.6;
      const puff = this.sprites.begin(SHAPE.puff, this.tmp.copy(a).lerp(b, this.rand() * 0.4), alpha, 0);
      puff.size0 = s0 * this.r(0.8, 1.2); puff.size1 = s1 * this.r(0.8, 1.2); puff.growEase = 2;
      puff.life = this.r(0.45, 0.7); puff.drag = 5; puff.gravity = -1.1; puff.fadeOut = 1.4; puff.rot = this.rand() * 6;
      puff.floor = floor;
      const sp = speed * this.r(0.7, 1.2);
      this.sprites.emit(x + Math.cos(ang) * 0.2, y + 0.1, z + Math.sin(ang) * 0.2, Math.cos(ang) * sp, this.r(0.4, 1.4), Math.sin(ang) * sp);
    }
  }

  private groundDust(x: number, y: number, z: number, size: number): void {
    const g = this.ground(x, y, z);
    this.dust(x, g, z, this.n(6 + size * 4, 3), 2.2 + size * 1.5, 0.35 * size, 0.9 * size, C.dust, C.dustDark, 0.55, g);
    const ring = this.rings.begin(C.dust);
    ring.r0 = 0.3 * size; ring.r1 = 1.2 + size; ring.life = 0.32; ring.width0 = 0.3; ring.width1 = 0.08;
    ring.ease = 2.6; ring.segments = 36; ring.alpha = 0.6; ring.add = 0.1; ring.soft = 0.9;
    this.rings.emit(x, g, z);
  }

  // ---- clonks ---------------------------------------------------------------------------------

  /** The same knock as the stick on a trunk, with a ring of stars thrown out from his head. */
  private bonk(f: FrameContext, e: Extract<SimEvent, { type: 'bonk' }>): void {
    this.clonk(f, { type: 'clonk', pos: e.pos, dir: e.dir, surface: 'trunk', id: e.id });
    const { x, y, z } = e.pos;
    for (let i = 0; i < this.n(9, 5); i += 1) {
      const a = (i / this.n(9, 5)) * Math.PI * 2 + this.rand() * 0.4;
      const s = this.sprites.begin(SHAPE.twinkle, i % 2 ? C.gold : C.paleGold, 0.95, 0.5);
      s.size0 = this.r(0.3, 0.46); s.size1 = 0.1; s.life = this.r(0.45, 0.7); s.drag = 4; s.spin = this.r(-5, 5);
      const speed = this.r(3.5, 5.5);
      this.sprites.emit(x - e.dir.x * 0.3, y + 0.35, z - e.dir.z * 0.3,
        Math.cos(a) * -e.dir.z * speed - e.dir.x, Math.sin(a) * speed + 1, Math.cos(a) * e.dir.x * speed - e.dir.z);
    }
  }

  private clonk(f: FrameContext, e: Extract<SimEvent, { type: 'clonk' }>): void {
    let dx = e.dir.x, dz = e.dir.z;
    const l = Math.hypot(dx, dz);
    if (l > 1e-4) { dx /= l; dz /= l; } else { dx = Math.sin(f.player.yaw); dz = Math.cos(f.player.yaw); }
    const p = e.pos;
    if (e.surface === 'trunk') {
      this.star(p.x - dx * 0.1, p.y, p.z - dz * 0.1, C.paleGold, 0.95);
      // Bark dust puffs back off the trunk, with a few flecks of bark.
      for (let i = 0; i < this.n(9, 5); i += 1) {
        const puff = this.sprites.begin(SHAPE.puff, this.tmp.copy(C.bark).lerp(C.barkDark, this.rand() * 0.5), 0.7, 0);
        puff.size0 = this.r(0.22, 0.34); puff.size1 = this.r(0.7, 1.05); puff.growEase = 2; puff.life = this.r(0.5, 0.75);
        puff.drag = 5; puff.gravity = -0.6; puff.fadeOut = 1.4; puff.rot = this.rand() * 6;
        this.sprites.emit(p.x, p.y + this.r(-0.3, 0.3), p.z, -dx * this.r(1.5, 3) + this.r(-1.5, 1.5), this.r(-0.3, 1.2), -dz * this.r(1.5, 3) + this.r(-1.5, 1.5));
      }
      for (let i = 0; i < this.n(4, 2); i += 1) {
        this.debris.spawn('chip', p.x - dx * 0.15, p.y + this.r(-0.2, 0.2), p.z - dz * 0.15,
          -dx * this.r(2, 4) + this.r(-1.5, 1.5), this.r(2, 4.5), -dz * this.r(2, 4) + this.r(-1.5, 1.5), this.r(0.16, 0.24), this.pick(BARK), this.r(0.7, 0.9), 0, 0.8);
      }
      const tree = this.world.trees[e.id];
      if (tree && tree.id === e.id) this.startShower(e.id, dx, dz, this.r(14, 20), 0.75);
    } else if (e.surface === 'mushroom') {
      const pad = this.world.bouncePads[e.id];
      this.star(p.x - dx * 0.1, p.y, p.z - dz * 0.1, C.teal, 0.7);
      if (!pad) return;
      // Spores puff out from under the cap, then drift up glowing.
      const gills = pad.pos.y - pad.radius * 0.66;
      for (let i = 0; i < this.n(30, 12); i += 1) {
        const a = this.rand() * Math.PI * 2;
        const rr = pad.radius * this.r(0.45, 0.95);
        const s = this.sprites.begin(this.rand() < 0.3 ? SHAPE.twinkle : SHAPE.glow, this.rand() < 0.6 ? C.spore : C.teal, 0.85, 0.7);
        s.size0 = this.r(0.22, 0.38); s.size1 = this.r(0.07, 0.12); s.life = this.r(1.2, 1.9); s.drag = 1.8; s.gravity = -0.55;
        s.spin = (this.rand() - 0.5) * 4; s.fadeIn = 0.06;
        this.sprites.emit(pad.pos.x + Math.cos(a) * rr, gills - this.r(0, 0.2), pad.pos.z + Math.sin(a) * rr,
          Math.cos(a) * this.r(1.2, 3) + dx, this.r(-1.6, -0.4), Math.sin(a) * this.r(1.2, 3) + dz);
      }
      for (let i = 0; i < this.n(7, 3); i += 1) {
        const a = (i / 7) * Math.PI * 2 + this.rand() * 0.5;
        const puff = this.sprites.begin(SHAPE.puff, this.tmp.copy(C.sporeMist).lerp(C.teal, this.rand() * 0.3), 0.42, 0.05);
        puff.size0 = 0.4; puff.size1 = this.r(1.1, 1.6); puff.growEase = 2; puff.life = this.r(0.7, 0.95); puff.drag = 3; puff.gravity = -0.4;
        puff.fadeOut = 1.5; puff.rot = this.rand() * 6;
        this.sprites.emit(pad.pos.x + Math.cos(a) * pad.radius * 0.6, gills - 0.15, pad.pos.z + Math.sin(a) * pad.radius * 0.6, Math.cos(a) * 2.2, -0.3, Math.sin(a) * 2.2);
      }
    } else {
      this.star(p.x - dx * 0.1, p.y, p.z - dz * 0.1, C.amber, 0.75);
      for (let i = 0; i < this.n(10, 5); i += 1) {
        this.debris.spawn('stone', p.x - dx * 0.2, p.y + this.r(-0.2, 0.2), p.z - dz * 0.2,
          -dx * this.r(2.5, 5) + this.r(-2, 2), this.r(3, 6), -dz * this.r(2.5, 5) + this.r(-2, 2), this.r(0.2, 0.34), this.pick(ROCK), this.r(0.8, 1.1), 0);
      }
      this.dust(p.x - dx * 0.3, p.y - 0.5, p.z - dz * 0.3, this.n(7, 4), 2.2, 0.35, 1.05, C.rockDust, C.rockDustDark, 0.6, this.ground(p.x, p.y, p.z));
      // Three warm sparks fly back off the stone.
      for (let i = 0; i < 3; i += 1) {
        const sp = this.r(9, 13);
        const s = this.sprites.begin(SHAPE.spark, i === 1 ? C.emberHot : C.amber, 1, 0.8);
        s.size0 = 0.17; s.size1 = 0.06; s.life = this.r(0.36, 0.48); s.drag = 3; s.gravity = 8; s.stretch = 0.06;
        const a = (i - 1) * 0.7 + this.r(-0.2, 0.2);
        const ox = -dx * Math.cos(a) + dz * Math.sin(a), oz = -dz * Math.cos(a) - dx * Math.sin(a);
        this.sprites.emit(p.x - dx * 0.1, p.y, p.z - dz * 0.1, ox * sp, this.r(2, 5), oz * sp);
      }
    }
  }

  private startShower(tree: number, dx: number, dz: number, leaves: number, over: number): void {
    let slot = this.showerCount;
    if (slot >= MAX_SHOWERS) {
      // Replace the one furthest along.
      slot = 0;
      for (let i = 1; i < MAX_SHOWERS; i += 1) if (this.showers[i * 7 + 2]! > this.showers[slot * 7 + 2]!) slot = i;
    } else this.showerCount += 1;
    const o = slot * 7;
    const total = Math.max(5, Math.round(leaves * this.k));
    // A third fall at once with the jolt; the rest drift down while the canopy sways.
    const now = Math.round(total / 3);
    this.showers[o] = tree;
    this.showers[o + 1] = total - now;
    this.showers[o + 2] = 0;
    this.showers[o + 3] = dx;
    this.showers[o + 4] = dz;
    this.showers[o + 5] = (total - now) / over;
    this.showers[o + 6] = 0;
    for (let i = 0; i < now; i += 1) this.leafFrom(tree, dx, dz, 1.4);
  }

  /** One leaf let go from a random spot in the lower part of a tree's canopy. */
  private leafFrom(index: number, dx: number, dz: number, push: number): void {
    const tree = this.world.trees[index];
    if (!tree) return;
    const n = canopyPads(tree, this.pads);
    if (n === 0) return;
    const k = Math.floor(this.rand() * n) % n;
    const x0 = this.pads[k * 5]!, y0 = this.pads[k * 5 + 1]!, z0 = this.pads[k * 5 + 2]!;
    const r = this.pads[k * 5 + 3]!, h = this.pads[k * 5 + 4]!;
    const a = this.rand() * Math.PI * 2;
    const rr = Math.sqrt(this.rand()) * r * 0.9;
    const x = x0 + Math.cos(a) * rr, z = z0 + Math.sin(a) * rr;
    let y = y0 - h * this.r(0.1, 0.55);
    // Under a tall canopy, which is above the shot, part of the shower is already on its way down,
    // so leaves are seen falling past him straight away.
    const low = tree.y + 2.2;
    if (y - low > 3 && this.rand() < 0.55) y = low + this.rand() * Math.min(y - low, 6);
    this.debris.spawn('leaf', x, y, z,
      dx * this.r(0.5, 2) * push + Math.cos(a) * this.r(0.3, 1), this.r(-1.2, 0.8), dz * this.r(0.5, 2) * push + Math.sin(a) * this.r(0.3, 1),
      this.r(0.5, 0.68), this.pick(TREE_LEAF), this.r(2.6, 3.4), 0, this.r(0.6, 0.8));
  }

  private stepShowers(dt: number): void {
    let i = 0;
    while (i < this.showerCount) {
      const o = i * 7;
      const s = this.showers;
      s[o + 2]! += dt;
      s[o + 6]! += s[o + 5]! * dt;
      while (s[o + 6]! >= 1 && s[o + 1]! > 0) {
        s[o + 6]! -= 1;
        s[o + 1]! -= 1;
        this.leafFrom(s[o]!, s[o + 3]!, s[o + 4]!, 0.6);
      }
      if (s[o + 1]! <= 0 || s[o + 2]! > 2) {
        const last = this.showerCount - 1;
        if (i !== last) s.copyWithin(o, last * 7, last * 7 + 7);
        this.showerCount = last;
        continue;
      }
      i += 1;
    }
  }

  // ---- the swing through plants and water ----------------------------------------------------

  private whoosh(f: FrameContext, e: { pos: Vec3 }): void {
    const p = f.player;
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    const reach = p.mode === 'ground' ? 3.3 : 3.8;
    // The stick's sweep, about chest height a metre and a half ahead.
    const sx = e.pos.x + fx * 1.5, sy = e.pos.y + 0.9, sz = e.pos.z + fz * 1.5;
    const water = this.nearestWater(sx, sy, sz, reach + 0.5);
    if (water) {
      this.queue(Later.splash, 0.1, water.x, water.y, water.z, fx, fz, water.pool ? 1 : 0);
      return;
    }
    const g = this.ground(e.pos.x, e.pos.y, e.pos.z);
    if (e.pos.y - g > 1.5) return;
    // Sample the flower cover over the arc in front of him.
    let cover = 0;
    let samples = 0;
    for (let ring = 0; ring < 2; ring += 1) {
      for (let k = -3; k <= 3; k += 1) {
        const a = p.yaw + k * 0.42;
        const d = ring === 0 ? 1.4 : 2.5;
        cover += flowerProbe.cover(e.pos.x + Math.sin(a) * d, e.pos.z + Math.cos(a) * d);
        samples += 1;
      }
    }
    cover /= samples;
    if (cover < 0.08) return;
    this.queue(Later.petals, 0.08, e.pos.x, g, e.pos.z, p.yaw, p.swingSide, cover);
  }

  private readonly water = { x: 0, y: 0, z: 0, pool: false };

  /** The nearest point on the falls or the pool within reach of (x, y, z), or null. */
  private nearestWater(x: number, y: number, z: number, reach: number): { x: number; y: number; z: number; pool: boolean } | null {
    const v = this.v;
    let best = Infinity;
    let pool = false;
    // The pool: its surface under the stick.
    const pd = Math.hypot(x - POOL.x, z - POOL.z);
    const gy = this.ground(x, y, z);
    if (pd < POOL.radius + reach * 0.6 && y - gy < 2.6) {
      const k = pd > POOL.radius * 0.8 ? (POOL.radius * 0.8) / pd : 1;
      const wx = POOL.x + (x - POOL.x) * k, wz = POOL.z + (z - POOL.z) * k;
      v.set(wx, this.ground(wx, y, wz) + 0.05, wz);
      best = Math.hypot(v.x - x, v.z - z) * 0.5;
      pool = true;
    }
    // The falls: nearest point on each ribbon's centre line, less its half width.
    for (let f = 0; f < this.falls.length; f += 1) {
      const pts = this.falls[f]!;
      const half = (f === 0 ? CLIFF_FALL_WIDTH[1] : 3.5) * 0.45;
      for (let i = 0; i + 5 < pts.length; i += 3) {
        const ax = pts[i]!, ay = pts[i + 1]!, az = pts[i + 2]!;
        const bx = pts[i + 3]!, by = pts[i + 4]!, bz = pts[i + 5]!;
        const ex = bx - ax, ey = by - ay, ez = bz - az;
        const len2 = ex * ex + ey * ey + ez * ez || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey + (z - az) * ez) / len2));
        const cx = ax + ex * t, cy = ay + ey * t, cz = az + ez * t;
        const d = Math.max(0, Math.hypot(x - cx, y - cy, z - cz) - half);
        if (d < best && d < reach) {
          best = d;
          pool = false;
          // On the water's surface, on the side facing the stick.
          const l = Math.hypot(x - cx, z - cz) || 1;
          const s = Math.min(half, l);
          v.set(cx + ((x - cx) / l) * s, Math.max(cy, y - 0.6), cz + ((z - cz) / l) * s);
        }
      }
    }
    if (best >= reach) return null;
    const w = this.water;
    w.x = v.x; w.y = v.y; w.z = v.z; w.pool = pool;
    return w;
  }

  private petals(x: number, g: number, z: number, yaw: number, side: number, cover: number): void {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    // The stick travels to his left on a forehand (side 1), to his right on a backhand.
    const tx = Math.cos(yaw) * side, tz = -Math.sin(yaw) * side;
    const count = this.n(4 + 8 * cover, 2);
    for (let i = 0; i < count; i += 1) {
      const a = this.r(-1.1, 1.1);
      const d = this.r(1.2, 2.6);
      // Somewhere in the arc in front of him: forward turned towards his left by a.
      const px = x + (fx * Math.cos(a) + Math.cos(yaw) * Math.sin(a)) * d;
      const pz = z + (fz * Math.cos(a) - Math.sin(yaw) * Math.sin(a)) * d;
      const sp = this.r(2.5, 4.5);
      this.debris.spawn('leaf', px, this.ground(px, g + 1, pz) + 0.45, pz,
        tx * sp + fx * this.r(0.5, 1.5), this.r(3, 5), tz * sp + fz * this.r(0.5, 1.5),
        this.r(0.3, 0.4), this.pick(FLOWER), this.r(1.3, 1.7), 0, 0.9);
    }
  }

  private splash(x: number, y: number, z: number, fx: number, fz: number, pool: boolean): void {
    // A crown of streaking drops, then beads that fall back, then a little mist.
    for (let i = 0; i < this.n(12, 6); i += 1) {
      const a = (i / 12) * Math.PI * 2 + this.rand() * 0.4;
      const out = this.r(2, 3.5);
      const s = this.sprites.begin(SHAPE.spark, this.rand() < 0.5 ? C.water : C.waterBlue, 0.95, 0.2);
      s.size0 = 0.1; s.size1 = 0.06; s.life = this.r(0.35, 0.5); s.gravity = 16; s.drag = 1; s.stretch = 0.05;
      this.sprites.emit(x, y + 0.15, z, Math.cos(a) * out, this.r(6, 9), Math.sin(a) * out);
    }
    for (let i = 0; i < this.n(18, 8); i += 1) {
      const a = this.rand() * Math.PI * 2;
      const out = this.r(1, 3);
      const s = this.sprites.begin(SHAPE.glow, this.rand() < 0.6 ? C.water : C.waterBlue, 1, 0.25);
      s.size0 = this.r(0.2, 0.32); s.size1 = this.r(0.1, 0.16); s.life = this.r(0.55, 0.85); s.gravity = 13; s.drag = 0.8;
      s.floor = pool ? y : -1e9;
      this.sprites.emit(x, y + 0.1, z, Math.cos(a) * out - fx * 1.5, this.r(4, 7.5), Math.sin(a) * out - fz * 1.5);
    }
    for (let i = 0; i < this.n(7, 3); i += 1) {
      const puff = this.sprites.begin(SHAPE.puff, this.rand() < 0.5 ? C.water : C.waterBlue, 0.65, 0.05);
      puff.size0 = 0.5; puff.size1 = this.r(1.3, 1.9); puff.growEase = 2; puff.life = this.r(0.55, 0.75); puff.drag = 3; puff.gravity = -0.5;
      puff.fadeOut = 1.5; puff.rot = this.rand() * 6;
      this.sprites.emit(x + this.r(-0.4, 0.4), y + 0.3, z + this.r(-0.4, 0.4), this.r(-1.5, 1.5) - fx, this.r(1, 2.5), this.r(-1.5, 1.5) - fz);
    }
    if (pool) {
      for (let i = 0; i < 2; i += 1) {
        const ring = this.rings.begin(i === 0 ? C.water : C.waterBlue);
        ring.r0 = 0.3; ring.r1 = 2 + i * 0.9; ring.life = 0.6 + i * 0.15; ring.delay = i * 0.08; ring.width0 = 0.28; ring.width1 = 0.08;
        ring.ease = 2.2; ring.follow = false; ring.segments = 40; ring.alpha = 0.75; ring.add = 0.2; ring.soft = 0.8;
        this.rings.emit(x, y, z);
      }
    }
  }

  private queue(kind: Later, wait: number, x: number, y: number, z: number, a: number, b: number, c: number): void {
    if (this.laterCount >= MAX_LATER) return;
    const o = this.laterCount * 8;
    const l = this.later;
    l[o] = kind; l[o + 1] = wait; l[o + 2] = x; l[o + 3] = y; l[o + 4] = z; l[o + 5] = a; l[o + 6] = b; l[o + 7] = c;
    this.laterCount += 1;
  }

  private stepLater(dt: number): void {
    let i = 0;
    while (i < this.laterCount) {
      const o = i * 8;
      const l = this.later;
      l[o + 1]! -= dt;
      if (l[o + 1]! > 0) { i += 1; continue; }
      if (l[o] === Later.petals) this.petals(l[o + 2]!, l[o + 3]!, l[o + 4]!, l[o + 5]!, l[o + 6]!, l[o + 7]!);
      else this.splash(l[o + 2]!, l[o + 3]!, l[o + 4]!, l[o + 5]!, l[o + 6]!, l[o + 7]! > 0.5);
      const last = this.laterCount - 1;
      if (i !== last) l.copyWithin(o, last * 8, last * 8 + 8);
      this.laterCount = last;
    }
  }

  // ---- flying through a canopy ---------------------------------------------------------------

  private canopyPass(f: FrameContext): void {
    const p = f.player;
    const pos = f.pose.pos;
    let inside = -1;
    if (p.mode !== 'ground' && p.speed > 5) {
      const c = this.canopies;
      for (let i = 0; i < this.canopyCount; i += 1) {
        const o = i * 7;
        const dx = (pos.x - c[o]!) / c[o + 3]!;
        const dy = (pos.y + 0.6 - c[o + 1]!) / c[o + 4]!;
        const dz = (pos.z - c[o + 2]!) / c[o + 5]!;
        if (dx * dx + dy * dy + dz * dz < 1) { inside = i; break; }
      }
    }
    if (!this.gate.test(inside, f.time)) return;
    const index = this.canopies[inside * 7 + 6]!;
    const tree = this.world.trees[index];
    if (tree) shakeTree(tree, p.vel.x, p.vel.z, 0.6, 0, f.time);
    const speed = Math.max(1, p.speed);
    const vx = p.vel.x / speed, vy = p.vel.y / speed, vz = p.vel.z / speed;
    for (let i = 0; i < this.n(16, 6); i += 1) {
      const a = this.rand() * Math.PI * 2;
      const rr = this.r(0.4, 1.6);
      const sp = this.r(0.25, 0.5) * speed;
      this.debris.spawn('leaf', pos.x + Math.cos(a) * rr, pos.y + 0.6 + this.r(-0.8, 0.8), pos.z + Math.sin(a) * rr,
        vx * sp + Math.cos(a) * this.r(2, 4), vy * sp + this.r(0, 3), vz * sp + Math.sin(a) * this.r(2, 4),
        this.r(0.42, 0.56), this.pick(TREE_LEAF), this.r(1.6, 2.2), 0, this.r(0.6, 0.8));
    }
    if (tree) this.startShower(index, vx, vz, 8, 0.6);
  }

  // ---- friends ---------------------------------------------------------------------------------

  private onFriend(f: FrameContext, e: Extract<SimEvent, { type: 'friend' }>): void {
    const friend = this.friend(f.sim, e.id);
    const scale = friend ? friend.scale : 1;
    const body = BODY[e.kind] ?? BODY.capybara;
    const radius = body.radius * scale;
    const back = body.back * scale;
    const tint = TINT[e.kind] ?? TINT.capybara;
    const x = e.pos.x, y = e.pos.y, z = e.pos.z;
    if (e.id >= 0 && e.id < MAX_FRIENDS && (e.action === 'arrive' || e.action === 'pounce')) this.quiet[e.id] = 0;
    switch (e.action) {
      case 'bop': this.bop(f.camera, x, y + back * 0.85, z, radius, tint, friend); break;
      case 'bounce': this.bounce(x, y + back, z, radius, tint); break;
      case 'join': this.join(e.id, x, y, z, radius, back); break;
      case 'pounce': this.groundDust(x, y, z, 0.9); break;
      case 'arrive': this.groundDust(x, y, z, 1.3); break;
      case 'mount': this.mount(x, y + back, z, radius); break;
      case 'dismount': {
        const puff = this.sprites.begin(SHAPE.puff, C.cream, 0.55, 0);
        puff.size0 = 0.5; puff.size1 = 1.3; puff.growEase = 2; puff.life = 0.45; puff.drag = 4; puff.rot = this.rand() * 6;
        this.sprites.emit(x, y + back, z, 0, 1.2, 0);
        break;
      }
      default: break;
    }
  }

  /** A ring of small warm stars and a soft puff in the friend's own colour. Hearts are not allowed. */
  private bop(camera: PerspectiveCamera, x: number, y: number, z: number, radius: number, tint: Color, friend: FriendState | null): void {
    const e = camera.matrixWorld.elements;
    this.right.set(e[0]!, e[1]!, e[2]!);
    this.up.set(e[4]!, e[5]!, e[6]!);
    const stars = this.n(8, 5);
    const spin = this.rand() * Math.PI * 2;
    for (let i = 0; i < stars; i += 1) {
      const a = spin + (i / stars) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const ox = this.right.x * ca + this.up.x * sa, oy = this.right.y * ca + this.up.y * sa, oz = this.right.z * ca + this.up.z * sa;
      const s = this.sprites.begin(SHAPE.star, i % 2 === 0 ? C.gold : this.tmp.copy(C.peach).lerp(tint, 0.4), 0.95, 0.35);
      s.size0 = 0.44; s.size1 = 0.2; s.life = this.r(0.5, 0.6); s.drag = 5.5; s.rot = this.rand() * Math.PI; s.spin = (this.rand() - 0.5) * 5;
      s.fadeOut = 1.2; s.gravity = -0.8;
      const sp = 5 + radius * 1.5;
      this.sprites.emit(x + ox * radius * 0.5, y + oy * radius * 0.5, z + oz * radius * 0.5, ox * sp, oy * sp, oz * sp);
    }
    const bx = friend ? friend.bopDir.x : 0, bz = friend ? friend.bopDir.z : 0;
    for (let i = 0; i < this.n(8, 4); i += 1) {
      const a = this.rand() * Math.PI * 2;
      const puff = this.sprites.begin(SHAPE.puff, this.tmp.copy(tint).lerp(C.cream, this.r(0.2, 0.55)), 0.9, 0);
      puff.size0 = radius * 0.4; puff.size1 = radius * this.r(0.9, 1.2); puff.growEase = 2; puff.life = this.r(0.4, 0.55);
      puff.drag = 5; puff.gravity = -0.8; puff.fadeOut = 1.4; puff.rot = this.rand() * 6;
      this.sprites.emit(x + Math.cos(a) * radius * 0.5, y - radius * 0.2, z + Math.sin(a) * radius * 0.5,
        Math.cos(a) * 3.5 + bx * 2.5, this.r(0.5, 2.5), Math.sin(a) * 3.5 + bz * 2.5);
    }
  }

  /** Like a mushroom bounce, smaller and in the friend's tint. */
  private bounce(x: number, y: number, z: number, radius: number, tint: Color): void {
    for (let i = 0; i < 2; i += 1) {
      const ring = this.rings.begin(i === 0 ? this.tmp.copy(tint).lerp(C.cream, 0.4) : C.cream);
      ring.r0 = radius * 0.3; ring.r1 = radius * (1.1 + i * 0.4); ring.life = 0.45; ring.delay = i * 0.06;
      ring.spring = true; ring.rise = 1.5 + i * 1.2; ring.follow = false; ring.width0 = 0.22; ring.width1 = 0.08;
      ring.segments = 36; ring.alpha = 0.85; ring.add = 0.35; ring.soft = 0.8;
      this.rings.emit(x, y, z);
    }
    for (let i = 0; i < this.n(12, 5); i += 1) {
      const a = this.rand() * Math.PI * 2;
      const s = this.sprites.begin(this.rand() < 0.4 ? SHAPE.twinkle : SHAPE.glow, this.rand() < 0.5 ? C.paleGold : tint, 0.85, 0.6);
      s.size0 = this.r(0.14, 0.26); s.size1 = 0.05; s.life = this.r(0.7, 1.1); s.drag = 1.6; s.gravity = -0.4;
      s.spin = (this.rand() - 0.5) * 4;
      this.sprites.emit(x + Math.cos(a) * radius * 0.6, y, z + Math.sin(a) * radius * 0.6, Math.cos(a) * this.r(1, 2.5), this.r(2.5, 5), Math.sin(a) * this.r(1, 2.5));
    }
  }

  private join(id: number, x: number, y: number, z: number, radius: number, back: number): void {
    let slot = this.swirlCount;
    if (slot >= MAX_SWIRLS) slot = 0;
    else this.swirlCount += 1;
    const o = slot * 9;
    const s = this.swirls;
    s[o] = id; s[o + 1] = 0; s[o + 2] = x; s[o + 3] = y; s[o + 4] = z;
    s[o + 5] = radius + 0.35; s[o + 6] = back; s[o + 7] = this.rand() * Math.PI * 2; s[o + 8] = 0;
  }

  /** A rising swirl of little notes and petals round a capybara that has joined the parade. */
  private stepSwirls(sim: Sim, dt: number): void {
    let i = 0;
    while (i < this.swirlCount) {
      const o = i * 9;
      const s = this.swirls;
      const age = s[o + 1]! + dt;
      if (age > SWIRL_LIFE) {
        const last = this.swirlCount - 1;
        if (i !== last) s.copyWithin(o, last * 9, last * 9 + 9);
        this.swirlCount = last;
        continue;
      }
      s[o + 1] = age;
      const friend = this.friend(sim, s[o]!);
      if (friend) { s[o + 2] = friend.pos.x; s[o + 3] = friend.pos.y; s[o + 4] = friend.pos.z; }
      // A quick handful at once, then a steady stream.
      s[o + 8]! += (age < 0.05 ? 90 : 30) * this.k * dt;
      while (s[o + 8]! >= 1) {
        s[o + 8]! -= 1;
        const t = s[o + 1]!;
        const a = s[o + 7]! + t * 10;
        const rr = s[o + 5]! * (1 - 0.35 * t / SWIRL_LIFE);
        const px = s[o + 2]! + Math.cos(a) * rr, pz = s[o + 4]! + Math.sin(a) * rr;
        const py = s[o + 3]! + s[o + 6]! * 0.4 + t * 2.6;
        const tx = -Math.sin(a), tz = Math.cos(a);
        if (this.rand() < 0.6) {
          const n = this.sprites.begin(SHAPE.note, this.pick(PETAL), 0.95, 0.1);
          n.size0 = this.r(0.42, 0.55); n.size1 = n.size0 * 0.8; n.life = this.r(0.75, 0.95); n.drag = 1.2; n.gravity = -0.6;
          n.rot = this.r(-0.35, 0.35); n.spin = (this.rand() - 0.5) * 1.5; n.fadeIn = 0.05; n.fadeOut = 1.3;
          this.sprites.emit(px, py, pz, tx * 1.6, this.r(1.4, 2.2), tz * 1.6);
        } else {
          this.debris.spawn('leaf', px, py, pz, tx * 2.2, this.r(2.5, 3.5), tz * 2.2, this.r(0.3, 0.4), this.pick(PETAL), this.r(1, 1.3), 0, 0.85);
        }
      }
      i += 1;
    }
  }

  /** Climbing on: a gust of leaves bursts up round the dragon. */
  private mount(x: number, y: number, z: number, radius: number): void {
    for (let i = 0; i < this.n(24, 10); i += 1) {
      const a = this.rand() * Math.PI * 2;
      const rr = radius * this.r(0.5, 1.1);
      const tx = -Math.sin(a), tz = Math.cos(a);
      this.debris.spawn('leaf', x + Math.cos(a) * rr, y - this.r(0.2, 0.8), z + Math.sin(a) * rr,
        Math.cos(a) * this.r(1.5, 3) + tx * 2.5, this.r(8, 12), Math.sin(a) * this.r(1.5, 3) + tz * 2.5,
        this.r(0.46, 0.62), this.rand() < 0.75 ? this.pick(TREE_LEAF) : this.pick(WARM_LEAF), this.r(1.1, 1.5), 0, 0.7);
    }
    for (let i = 0; i < this.n(6, 3); i += 1) {
      const a = (i / 6) * Math.PI * 2 + this.rand() * 0.4;
      const s = this.sprites.begin(SHAPE.spark, C.gust, 0.55, 0.25);
      s.size0 = 0.07; s.size1 = 0.03; s.life = this.r(0.28, 0.38); s.drag = 3; s.stretch = 0.08;
      this.sprites.emit(x + Math.cos(a) * radius, y - 0.5, z + Math.sin(a) * radius, 0, this.r(10, 14), 0);
    }
  }

  /** Dust wherever a friend comes down from a hop or a leap. */
  private landings(sim: Sim, dt: number): void {
    const list = sim.friends;
    if (!list) return;
    const n = Math.min(MAX_FRIENDS, list.length);
    for (let i = 0; i < n; i += 1) {
      const friend = list[i]!;
      const id = friend.id >= 0 && friend.id < MAX_FRIENDS ? friend.id : i;
      this.quiet[id]! += dt;
      if (friend.kind === 'dragon' && (friend.mode === 'fly' || friend.mode === 'ridden')) {
        this.airborne[id] = 0;
        this.fall[id] = 0;
        continue;
      }
      const g = this.world.groundHeight(friend.pos.x, friend.pos.y + 0.5, friend.pos.z);
      const air = !Number.isFinite(g) || friend.pos.y - g > 0.35;
      if (air) {
        this.airborne[id] = 1;
        this.fall[id] = Math.max(this.fall[id]!, -friend.vel.y);
        continue;
      }
      if (this.airborne[id] && this.fall[id]! > 2.5 && this.quiet[id]! > 0.2 && friend.mode !== 'pounce') {
        const body = BODY[friend.kind] ?? BODY.capybara;
        this.groundDust(friend.pos.x, g, friend.pos.z, body.radius * friend.scale * Math.min(1.4, 0.6 + this.fall[id]! / 12));
      }
      this.airborne[id] = 0;
      this.fall[id] = 0;
    }
  }

  // ---- fire ------------------------------------------------------------------------------------

  private breathe(f: FrameContext, e: Extract<SimEvent, { type: 'fire' }>): void {
    const dragon = this.friend(f.sim, e.id);
    const vx = dragon ? dragon.vel.x : 0, vy = dragon ? dragon.vel.y : 0, vz = dragon ? dragon.vel.z : 0;
    const range = Number.isFinite(e.range) && e.range > 0 ? e.range : 26;
    const from = this.mouth?.(e.id) ?? e.pos;
    this.fire.breathe(from.x, from.y, from.z, e.dir.x, e.dir.y, e.dir.z, range, this.n(this.high ? 38 : 26, 10), vx, vy, vz, this.rand);
    const l = Math.hypot(e.dir.x, e.dir.y, e.dir.z) || 1;
    const dx = e.dir.x / l, dy = e.dir.y / l, dz = e.dir.z / l;
    // A few embers drift up out of the cone after it.
    for (let i = 0; i < this.n(8, 4); i += 1) {
      const t = this.r(0.25, 0.9);
      const s = this.sprites.begin(this.rand() < 0.4 ? SHAPE.twinkle : SHAPE.glow, this.rand() < 0.4 ? C.emberHot : C.ember, 0.9, 0.35);
      s.size0 = this.r(0.14, 0.22); s.size1 = 0.05; s.life = this.r(0.8, 1.3); s.delay = t * 0.25; s.drag = 1.6; s.gravity = -1.2;
      s.fadeIn = 0.05; s.spin = (this.rand() - 0.5) * 4;
      const d = range * t;
      this.sprites.emit(e.pos.x + dx * d + vx * s.delay, e.pos.y + dy * d + vy * s.delay, e.pos.z + dz * d + vz * s.delay,
        dx * this.r(2, 5) + vx * 0.8 + this.r(-1.5, 1.5), dy * 3 + vy * 0.8 + this.r(0.5, 2), dz * this.r(2, 5) + vz * 0.8 + this.r(-1.5, 1.5));
    }
  }

  // ---- frame -----------------------------------------------------------------------------------

  /** Handles one event; false if it is not one of these. */
  handle(f: FrameContext, e: SimEvent): boolean {
    switch (e.type) {
      case 'clonk': this.clonk(f, e); return true;
      case 'bonk': this.bonk(f, e); return true;
      case 'whoosh': this.whoosh(f, e); return true;
      case 'friend': this.onFriend(f, e); return true;
      case 'fire': this.breathe(f, e); return true;
      default: return false;
    }
  }

  /** Per frame, before the events: count scale and the continuous effects. */
  update(f: FrameContext, dt: number): void {
    const calm = f.settings.preset === 'calm' || f.settings.thrill <= 0;
    this.k = (this.high ? 1 : 0.6) * (calm ? 0.5 : 1);
    this.stepShowers(dt);
    this.stepLater(dt);
    this.stepSwirls(f.sim, dt);
    this.landings(f.sim, dt);
    this.canopyPass(f);
  }
}
