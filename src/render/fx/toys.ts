import {
  Color, DynamicDrawUsage, Euler, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3,
  type BufferGeometry, type Material, type PerspectiveCamera,
} from 'three';
import { clamp, makeRng } from '../../core/math';
import type { World } from '../../sim/types';
import type { Tier } from '../view';
import { SHAPE, Sprites } from './bursts';
import { Fireworks } from './fireworks';

/**
 * The toys' effects in two draws: one sprite batch (the same shader as every other soft particle:
 * dust rings, notes, rain, puffs, the lanterns' halos and the lantern finale's fireworks) and one
 * instanced batch of solid bits, popcorn and petals, drawn with the toys' own material so it adds
 * no program. Bits fall with gravity, bounce off the ground and shrink away.
 */

const BIT_STRIDE = 20;
const enum B { px, py, pz, vx, vy, vz, rx, ry, rz, wx, wy, wz, age, life, size, shape, r, g, b, flutter }

export const BIT_SHAPE = { popcorn: 0, petal: 1 } as const;

const WHITE = new Color('#FFFFFF');

export interface ToyFxCaps { sprites: number; bits: number }

export const TOY_FX_CAPS: Readonly<Record<Tier, ToyFxCaps>> = {
  high: { sprites: 700, bits: 36 },
  low: { sprites: 300, bits: 20 },
};

export class ToyFx {
  readonly object = new Group();
  readonly sprites: Sprites;
  readonly bits: InstancedMesh;
  readonly caps: ToyFxCaps;
  private readonly state: Float32Array;
  private count = 0;
  private cursor = 0;
  private readonly rand = makeRng(0x7015);
  private fireworks: Fireworks | null = null;
  private world: World | null = null;
  private show = 0;
  private readonly attrA: InstancedBufferAttribute;
  private readonly attrB: InstancedBufferAttribute;
  private readonly attrC: InstancedBufferAttribute;
  private readonly matrix = new Matrix4();
  private readonly quat = new Quaternion();
  private readonly euler = new Euler();
  private readonly position = new Vector3();
  private readonly scale = new Vector3();
  private readonly tmp = new Color();

  constructor(tier: Tier, bitGeometry: BufferGeometry, bitMaterial: Material) {
    this.caps = TOY_FX_CAPS[tier];
    this.object.name = 'toyFx';
    this.sprites = new Sprites(this.caps.sprites);
    this.sprites.mesh.name = 'toyFxSprites';
    const cap = this.caps.bits;
    this.state = new Float32Array(cap * BIT_STRIDE);
    const make = (): InstancedBufferAttribute => {
      const attribute = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
      attribute.setUsage(DynamicDrawUsage);
      return attribute;
    };
    this.attrA = make();
    this.attrB = make();
    this.attrC = make();
    const attrD = make();
    bitGeometry.setAttribute('aToyA', this.attrA);
    bitGeometry.setAttribute('aToyB', this.attrB);
    bitGeometry.setAttribute('aToyC', this.attrC);
    bitGeometry.setAttribute('aToyD', attrD);
    this.bits = new InstancedMesh(bitGeometry, bitMaterial, cap);
    this.bits.name = 'toyFxBits';
    this.bits.instanceMatrix.setUsage(DynamicDrawUsage);
    this.bits.frustumCulled = false;
    this.bits.receiveShadow = true;
    this.bits.count = 0;
    this.object.add(this.sprites.mesh, this.bits);
  }

  /** Triangles at most, for budgets. */
  get maxTriangles(): number {
    const index = this.bits.geometry.getIndex();
    const perBit = (index ? index.count : this.bits.geometry.getAttribute('position').count) / 3;
    return this.caps.sprites * 2 + this.caps.bits * perBit;
  }

  get liveBits(): number {
    return this.count;
  }

  /** Steps everything; call before this frame's emits. */
  begin(world: World | null, dt: number): void {
    if (world && !this.world) {
      this.world = world;
      this.fireworks = new Fireworks(world, this.sprites, this.rand, this.caps.sprites > 500);
    }
    this.sprites.step(dt);
    this.stepBits(dt);
  }

  /** Uploads this frame's sprites and bits. */
  end(camera: PerspectiveCamera, dt: number): void {
    if (this.fireworks) {
      this.show = Math.max(0, this.show - dt);
      this.fireworks.update(this.show, camera, dt);
    }
    this.sprites.write(camera);
    this.writeBits();
  }

  /** The lanterns' finale: a short show of the festival's fireworks. */
  startShow(seconds: number): void {
    this.show = Math.max(this.show, seconds);
  }

  get showing(): boolean {
    return this.show > 0;
  }

  // ---- sprites ---------------------------------------------------------------------------

  /** A soft warm star where something was struck. */
  flash(x: number, y: number, z: number, tint: Color, size: number): void {
    // Small and quick: it marks the contact without hiding the face that answers it.
    const star = this.sprites.begin(SHAPE.star, this.tmp.copy(WHITE).lerp(tint, 0.6), 0.75, 0.35);
    star.size0 = size * 0.5;
    star.size1 = size * 0.65;
    star.life = 0.06;
    star.fadeOut = 1.5;
    star.rot = this.rand() * Math.PI;
    this.sprites.emit(x, y, z);
    const glow = this.sprites.begin(SHAPE.glow, tint, 0.25, 0.6);
    glow.size0 = size * 0.5;
    glow.size1 = size * 0.8;
    glow.life = 0.12;
    glow.fadeOut = 2;
    this.sprites.emit(x, y, z);
  }

  /** A ring of dust rolling out over the ground. */
  dustRing(x: number, ground: number, z: number, radius: number, colour: Color): void {
    const ring = this.sprites.begin(SHAPE.ring, colour, 0.55, 0);
    ring.size0 = radius * 0.6;
    ring.size1 = radius * 2.3;
    ring.growEase = 2.2;
    ring.life = 0.55;
    ring.thickness = 0.22;
    ring.fadeOut = 1.4;
    ring.ground = ground;
    this.sprites.emit(x, ground + 0.25, z);
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * Math.PI * 2 + this.rand() * 0.6;
      const puff = this.sprites.begin(SHAPE.puff, colour, 0.6, 0);
      puff.size0 = radius * 0.22;
      puff.size1 = radius * 0.42;
      puff.life = 0.7 + this.rand() * 0.3;
      puff.drag = 3.5;
      puff.fadeOut = 1.6;
      puff.floor = ground + 0.1;
      const s = 3 + this.rand() * 2;
      this.sprites.emit(x + Math.sin(a) * radius, ground + 0.15, z + Math.cos(a) * radius, Math.sin(a) * s, 0.6, Math.cos(a) * s);
    }
  }

  /** Soft puffs thrown from a point, in a colour. */
  puffs(x: number, y: number, z: number, count: number, colour: Color, size: number, speed: number, rise = 0.5): void {
    for (let i = 0; i < count; i += 1) {
      const a = this.rand() * Math.PI * 2;
      const e = (this.rand() - 0.3) * 1.2;
      const puff = this.sprites.begin(SHAPE.puff, colour, 0.75, 0);
      puff.size0 = size * (0.6 + this.rand() * 0.4);
      puff.size1 = size * (1.1 + this.rand() * 0.5);
      puff.life = 0.55 + this.rand() * 0.35;
      puff.drag = 3;
      puff.fadeOut = 1.5;
      const s = speed * (0.6 + this.rand() * 0.6);
      this.sprites.emit(x, y, z, Math.cos(a) * Math.cos(e) * s, Math.sin(e) * s + rise, Math.sin(a) * Math.cos(e) * s);
    }
  }

  /** A music note that floats up and sways. */
  note(x: number, y: number, z: number, colour: Color, size: number): void {
    const n = this.sprites.begin(SHAPE.note, colour, 1, 0.15);
    n.size0 = size * 0.7;
    n.size1 = size;
    n.growEase = 3;
    n.life = 1.3;
    n.fadeIn = 0.06;
    n.fadeOut = 2.2;
    n.rot = (this.rand() - 0.5) * 0.5;
    n.spin = (this.rand() - 0.5) * 0.8;
    n.drag = 1.2;
    this.sprites.emit(x, y, z, (this.rand() - 0.5) * 1.5, 2.6 + this.rand(), (this.rand() - 0.5) * 1.5);
  }

  /** Twinkles round a point. */
  sparkles(x: number, y: number, z: number, count: number, colour: Color, radius: number): void {
    for (let i = 0; i < count; i += 1) {
      const t = this.sprites.begin(SHAPE.twinkle, colour, 1, 1);
      t.size0 = 0.22 + this.rand() * 0.14;
      t.size1 = 0.05;
      t.life = 0.45 + this.rand() * 0.4;
      t.delay = this.rand() * 0.15;
      t.rot = this.rand() * Math.PI;
      const a = this.rand() * Math.PI * 2;
      const r = radius * (0.5 + this.rand() * 0.6);
      this.sprites.emit(x + Math.cos(a) * r, y + (this.rand() - 0.3) * radius, z + Math.sin(a) * r, 0, 0.6, 0);
    }
  }

  /** One raindrop: a streak falling from under a cloud, and a splash where it lands. */
  drop(x: number, y: number, z: number, ground: number, colour: Color): void {
    const fall = Math.max(0.3, y - ground);
    const speed = 11;
    const life = Math.min(2.2, fall / speed);
    const d = this.sprites.begin(SHAPE.spark, colour, 0.85, 0.15);
    d.size0 = 0.07;
    d.size1 = 0.06;
    d.life = life;
    d.stretch = 0.035;
    this.sprites.emit(x, y, z, 0, -speed, 0);
    if (fall < 30) {
      const s = this.sprites.begin(SHAPE.ring, colour, 0.55, 0);
      s.size0 = 0.05;
      s.size1 = 0.42;
      s.growEase = 2;
      s.life = 0.35;
      s.delay = life;
      s.thickness = 0.3;
      s.ground = ground - 1.6;
      this.sprites.emit(x, ground + 0.06, z);
    }
  }

  /** A soft glow round a lit lantern, for this frame only. */
  halo(x: number, y: number, z: number, size: number, strength: number, colour: Color): void {
    if (strength <= 0.01) return;
    const h = this.sprites.begin(SHAPE.glow, colour, clamp(strength, 0, 1) * 0.5, 1);
    h.size0 = size;
    h.size1 = size;
    h.life = 1e-4;
    this.sprites.emit(x, y, z);
  }

  /** A little puff blown out behind a deflating fish. */
  trail(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, colour: Color): void {
    const p = this.sprites.begin(SHAPE.puff, colour, 0.8, 0);
    p.size0 = size * 0.5;
    p.size1 = size * 1.5;
    p.growEase = 2;
    p.life = 0.5 + this.rand() * 0.25;
    p.drag = 4;
    p.fadeOut = 1.4;
    this.sprites.emit(x, y, z, vx, vy, vz);
  }

  /** A spark climbing from a lantern into the sky, at the start of the show. */
  rocket(x: number, y: number, z: number, colour: Color, delay: number): void {
    const s = this.sprites.begin(SHAPE.spark, colour, 1, 0.8);
    s.size0 = 0.32;
    s.size1 = 0.12;
    s.life = 0.9;
    s.delay = delay;
    s.stretch = 0.09;
    s.gravity = 8;
    s.fog = false;
    this.sprites.emit(x, y + 0.6, z, (this.rand() - 0.5) * 2, 30, (this.rand() - 0.5) * 2);
    const g = this.sprites.begin(SHAPE.glow, colour, 0.6, 1);
    g.size0 = 1.4;
    g.size1 = 0.4;
    g.life = 0.35;
    g.delay = delay;
    this.sprites.emit(x, y, z);
  }

  // ---- bits ------------------------------------------------------------------------------

  /** Throws a solid bit: popcorn or a petal. */
  bit(shape: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, colour: Color, life: number): void {
    let i: number;
    const cap = this.caps.bits;
    if (this.count < cap) i = this.count++;
    else {
      i = this.cursor;
      this.cursor = (this.cursor + 1) % cap;
    }
    const s = this.state;
    const o = i * BIT_STRIDE;
    s[o + B.px] = x; s[o + B.py] = y; s[o + B.pz] = z;
    s[o + B.vx] = vx; s[o + B.vy] = vy; s[o + B.vz] = vz;
    s[o + B.rx] = this.rand() * 6.28; s[o + B.ry] = this.rand() * 6.28; s[o + B.rz] = this.rand() * 6.28;
    const spin = shape === BIT_SHAPE.petal ? 3 : 9;
    s[o + B.wx] = (this.rand() - 0.5) * spin; s[o + B.wy] = (this.rand() - 0.5) * spin; s[o + B.wz] = (this.rand() - 0.5) * spin;
    s[o + B.age] = 0; s[o + B.life] = life; s[o + B.size] = size; s[o + B.shape] = shape;
    s[o + B.r] = colour.r; s[o + B.g] = colour.g; s[o + B.b] = colour.b;
    s[o + B.flutter] = this.rand() * 6.28;
  }

  private stepBits(dt: number): void {
    if (!(dt > 0)) return;
    const s = this.state;
    const world = this.world;
    let i = 0;
    while (i < this.count) {
      const o = i * BIT_STRIDE;
      const age = s[o + B.age]! + dt;
      if (age >= s[o + B.life]!) {
        const last = this.count - 1;
        if (i !== last) s.copyWithin(o, last * BIT_STRIDE, last * BIT_STRIDE + BIT_STRIDE);
        this.count = last;
        if (this.cursor >= this.count) this.cursor = 0;
        continue;
      }
      s[o + B.age] = age;
      const petal = s[o + B.shape] === BIT_SHAPE.petal;
      // Petals drift down, rocking side to side; popcorn falls like popcorn.
      const drag = petal ? 2.6 : 0.4;
      const k = Math.exp(-drag * dt);
      s[o + B.vx]! *= k; s[o + B.vz]! *= k;
      s[o + B.vy] = s[o + B.vy]! * (petal ? Math.exp(-3.2 * dt) : 1) - (petal ? 3.5 : 16) * dt;
      if (petal) {
        const f = s[o + B.flutter]! + age * 3.1;
        s[o + B.px]! += Math.cos(f) * 0.9 * dt;
        s[o + B.pz]! += Math.sin(f * 0.7) * 0.6 * dt;
      }
      s[o + B.px]! += s[o + B.vx]! * dt;
      s[o + B.py]! += s[o + B.vy]! * dt;
      s[o + B.pz]! += s[o + B.vz]! * dt;
      s[o + B.rx]! += s[o + B.wx]! * dt;
      s[o + B.ry]! += s[o + B.wy]! * dt;
      s[o + B.rz]! += s[o + B.wz]! * dt;
      if (world) {
        const radius = s[o + B.size]! * 0.5;
        const ground = world.groundHeight(s[o + B.px]!, s[o + B.py]! + 0.3, s[o + B.pz]!);
        if (Number.isFinite(ground) && s[o + B.py]! < ground + radius) {
          s[o + B.py] = ground + radius;
          if (s[o + B.vy]! < 0) {
            const bounce = petal ? 0 : 0.42;
            s[o + B.vy] = -s[o + B.vy]! * bounce;
            if (s[o + B.vy]! < 0.6) s[o + B.vy] = 0;
            s[o + B.vx]! *= 0.6; s[o + B.vz]! *= 0.6;
            s[o + B.wx]! *= 0.5; s[o + B.wy]! *= 0.5; s[o + B.wz]! *= 0.5;
          }
        }
      }
      i += 1;
    }
  }

  private writeBits(): void {
    const s = this.state;
    const a = this.attrA.array as Float32Array;
    const b = this.attrB.array as Float32Array;
    const c = this.attrC.array as Float32Array;
    for (let i = 0; i < this.count; i += 1) {
      const o = i * BIT_STRIDE;
      const t = s[o + B.age]! / s[o + B.life]!;
      // Pops in a touch large, then shrinks away at the end.
      const grow = Math.min(1, s[o + B.age]! / 0.06);
      const size = s[o + B.size]! * grow * (1 - Math.pow(Math.max(0, (t - 0.75) / 0.25), 2));
      this.position.set(s[o + B.px]!, s[o + B.py]!, s[o + B.pz]!);
      this.quat.setFromEuler(this.euler.set(s[o + B.rx]!, s[o + B.ry]!, s[o + B.rz]!));
      this.matrix.compose(this.position, this.quat, this.scale.setScalar(Math.max(1e-4, size)));
      this.bits.setMatrixAt(i, this.matrix);
      a[i * 4] = 0; a[i * 4 + 1] = 0; a[i * 4 + 2] = 0; a[i * 4 + 3] = 0;
      b[i * 4] = s[o + B.shape]!; b[i * 4 + 1] = 0; b[i * 4 + 2] = 0; b[i * 4 + 3] = 0;
      c[i * 4] = s[o + B.r]!; c[i * 4 + 1] = s[o + B.g]!; c[i * 4 + 2] = s[o + B.b]!; c[i * 4 + 3] = 0;
    }
    this.bits.count = this.count;
    if (this.count > 0) {
      this.bits.instanceMatrix.needsUpdate = true;
      this.attrA.needsUpdate = true;
      this.attrB.needsUpdate = true;
      this.attrC.needsUpdate = true;
    }
  }
}
