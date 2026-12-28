import { Color, Group, Vector3, type Object3D } from 'three';
import { clamp, lerp, makeRng, smoothstep } from '../../core/math';
import type { PlayerState, Sim, SimEvent, TargetKind, TargetState, Vec3, World } from '../../sim/types';
import type { SlothView } from '../sloth';
import type { FrameContext, Tier, View } from '../view';
import { SHAPE, Sprites } from './bursts';
import { Debris } from './debris';
import { Fire } from './fire';
import { Fireworks } from './fireworks';
import { FixedRatePathSampler } from './sampling';
import { SceneryFx } from './scenery';
import { Cracks, GroundRings } from './shockwave';
import { Ribbons, Swoosh } from './trail';
import { Wind } from './wind';

/**
 * Every hit reads in three beats: FLASH (a warm star at the contact point, for a frame or two),
 * SHAPE (a fast ring or crescent, gone in 180 ms) and RESIDUE (chunky debris that arcs, bounces once
 * and shrinks away). Draw calls: five debris pools, one sprite batch, one ribbon batch and one for dragon
 * fire. Scenery clonks, the swing through plants and water, and the friends' effects are in scenery.ts.
 */

const hex = (value: string): Color => new Color(value);

const C = {
  flashCore: hex('#FFF3D2'),
  white: hex('#FFFFFF'),
  warmWhite: hex('#FFF4E0'),
  coral: hex('#FF7A4D'),
  amber: hex('#FFC145'),
  magenta: hex('#FF5FA8'),
  cyan: hex('#57E6FF'),
  gold: hex('#FFC94D'),
  paleGold: hex('#FFE3B0'),
  dust: hex('#EAD7AE'),
  dustDark: hex('#C9B48A'),
  cloud: hex('#FFFFFF'),
  cloudBlue: hex('#DCE9FF'),
  crack: hex('#3A3F78'),
  seam: hex('#FFA23A'),
  teal: hex('#8FF2E0'),
  spore: hex('#EFFFA8'),
  cream: hex('#FFE6C4'),
};

// Warm leaves and blossom, so they read against the green world.
const LEAF = [hex('#FFB13B'), hex('#FF8A3D'), hex('#F2C14E'), hex('#FF9F5A')];
const PETAL = [hex('#FF7A4D'), hex('#FF9A80'), hex('#FFB8A6'), hex('#FFD3C4'), hex('#FF8A6A')];
const GRASS = [hex('#B8EC6A'), hex('#9BE05A'), hex('#D2F28A'), hex('#86D652')];
const WOOD = [hex('#E0A060'), hex('#F2C27E'), hex('#D9884A'), hex('#FFB870')];
const STONE = [hex('#E3A048'), hex('#D98C3A'), hex('#C9803F'), hex('#F0B562')];
const CRYSTAL = [hex('#FF5FA8'), hex('#FF8CC4'), hex('#57E6FF'), hex('#FF5FA8')];
// Puffballs come in coral and amber; the fluff mixes both with cream so it suits either.
const FLUFF = [hex('#FF7A4D'), hex('#FF9466'), hex('#FFC145'), hex('#FFE2C2'), hex('#FFD7B8')];
const EARTH = [hex('#8A6A4E'), hex('#A07D58'), hex('#76583F'), hex('#B08C62')];

/** Warm tint of the star rays and the crescent, per kind. */
function tintFor(kind: TargetKind): Color {
  switch (kind) {
    case 'crystal': return C.magenta;
    case 'tree': return C.amber;
    case 'boulder': return C.coral;
    case 'gong': return C.gold;
    default: return C.coral;
  }
}

const MAX_HOPS = 48;
/** Grass wake history while skimming low and fast. */
const WAKE = 43;
const WAKE_LIFE = 0.7;
const WAKE_SHEEN = hex('#E9F8B4');
/** Hit debris is drawn this much bigger than its base sizes below. */
const BIG = 1.5;
/** Share of the hit debris thrown back towards the camera, so it bursts into the shot. */
const TOWARDS_CAMERA = 0.4;
const SPIRAL = 48;

export function createFx(
  world: World, sloth: SlothView, tier: Tier, mouth?: (id: number) => Vec3 | null,
): View {
  const object = new Group();
  object.name = 'fx';
  const high = tier === 'high';
  const rand = makeRng(0x5107);
  const sprites = new Sprites(high ? 1700 : 600);
  // At most one triangle per ribbon vertex. Full high-tier effects are 14,096 debris triangles,
  // 3,400 sprite triangles and 7,500 ribbon triangles: 24,996 total.
  const ribbons = new Ribbons(high ? 7500 : 5000);
  const debris = new Debris(world, tier, sprites, rand);
  const rings = new GroundRings(world, 24);
  const cracks = new Cracks(world, rand, 3);
  const swoosh = new Swoosh(sloth, sprites, rand);
  const handL: Object3D | null = sloth.object.getObjectByName('handL') ?? null;
  const handR: Object3D | null = sloth.object.getObjectByName('handR') ?? null;
  const wind = new Wind(rand, handL, handR, high);
  const fireworks = new Fireworks(world, sprites, rand, high);
  const fire = new Fire(high ? 120 : 64);
  const scenery = new SceneryFx(world, sprites, debris, rings, fire, mouth, rand, high);
  object.add(debris.object, ribbons.mesh, sprites.mesh, fire.mesh);

  const scale = high ? 1 : 0.6;
  const contact = new Vector3();
  const up = new Vector3();
  const side = new Vector3();
  const dir = new Vector3();
  const toCamera = new Vector3();
  const tmpColour = new Color();
  const lastTip = new Vector3();
  let lastTipValid = false;
  let clippedSwing = -1;
  let swingId = 0;
  let lastSwingTime = -1;
  let stride = 0;
  let footSide = 1;
  let festival = 0;
  // Stones that hop when the slam ring reaches them: x, y, z, seconds to wait.
  const hops = new Float32Array(MAX_HOPS * 4);
  let hopCount = 0;
  // Rescue spiral: recent positions and their ages, sampled at 60 Hz on every display.
  const spiral = new Float32Array(SPIRAL * 3);
  const spiralAge = new Float32Array(SPIRAL);
  const spiralSampler = new FixedRatePathSampler();
  let spiralHead = 0;
  let spiralSize = 0;
  let spiralTime = 0;
  // Grass wake: ground point under him, the level side direction, age and strength.
  const wake = new Float32Array(WAKE * 7);
  const wakeSampler = new FixedRatePathSampler();
  let wakeHead = 0;
  let wakeSize = 0;
  let wakeDebt = 0;
  let wakeSampleSideX = 0;
  let wakeSampleSideZ = 0;
  let wakeSampleStrength = 0;
  let leafDebt = 0;
  const flight = new Vector3();
  const across = new Vector3();
  const lift = new Vector3();

  const r = (lo: number, hi: number): number => lo + (hi - lo) * rand();
  const pick = (list: readonly Color[]): Color => list[Math.floor(rand() * list.length) % list.length]!;

  const clearWakeHistory = (): void => {
    wakeSize = 0;
    wakeDebt = 0;
  };

  const clearSpiralHistory = (): void => {
    spiralSize = 0;
    spiralTime = 0;
  };

  const findTarget = (sim: Sim, id: number): TargetState | null => {
    const direct = sim.targets[id];
    if (direct && direct.def.id === id) return direct;
    for (let i = 0; i < sim.targets.length; i += 1) if (sim.targets[i]!.def.id === id) return sim.targets[i]!;
    return null;
  };

  /** The point on the target's surface nearest the stick tip: where the flash belongs. */
  const contactPoint = (target: TargetState | null, pos: Vec3, out: Vector3): Vector3 => {
    const tip = sloth.stickTip;
    if (!target) return out.set(pos.x, pos.y + 0.6, pos.z);
    const def = target.def;
    const floater = def.kind === 'floater';
    const lo = floater ? def.pos.y - def.height * 0.4 : def.pos.y + Math.min(0.4, def.height * 0.2);
    const hi = floater ? def.pos.y + def.height * 0.4 : def.pos.y + def.height * (def.kind === 'tree' ? 0.45 : 0.85);
    const y = clamp(tip.y, lo, hi);
    let dx = tip.x - def.pos.x;
    let dz = tip.z - def.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > 1e-4) { dx /= d; dz /= d; } else { dx = 0; dz = 0; }
    const reach = Math.min(def.radius * 0.9, d);
    return out.set(def.pos.x + dx * reach, y, def.pos.z + dz * reach);
  };

  // ---- the three beats -------------------------------------------------------------------

  const flash = (p: Vector3, tint: Color, size: number): void => {
    const star = sprites.begin(SHAPE.star, tmpColour.copy(C.flashCore).lerp(tint, 0.75), 1, 0.3);
    star.size0 = size;
    star.size1 = size * 1.15;
    star.life = 0.05;
    star.fadeOut = 1.5;
    star.rot = rand() * Math.PI;
    sprites.emit(p.x, p.y, p.z);
    const glow = sprites.begin(SHAPE.glow, tint, 0.45, 0.6);
    glow.size0 = size * 0.8;
    glow.size1 = size * 1.05;
    glow.life = 0.08;
    glow.fadeOut = 2;
    sprites.emit(p.x, p.y, p.z);
  };

  const shape = (p: Vector3, d: Vector3, tint: Color, size: number): void => {
    // A thin, fast shock ring facing the camera; it supports the star and the debris, never upstages them.
    const ring = sprites.begin(SHAPE.shock, tmpColour.copy(C.paleGold).lerp(tint, 0.3), 0.55, 0.35);
    ring.size0 = size * 0.12;
    ring.size1 = size * 0.5;
    ring.growEase = 2.5;
    ring.life = 0.14;
    ring.fadeOut = 1.6;
    ring.rot = rand() * Math.PI * 2;
    sprites.emit(p.x, p.y, p.z);
    // Speed lines burst out, mostly along the blow.
    const lines = Math.round(10 * scale);
    for (let i = 0; i < lines; i += 1) {
      side.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize();
      side.addScaledVector(d, 1.1).normalize();
      const speed = r(18, 30);
      const spark = sprites.begin(SHAPE.spark, C.warmWhite, 1, 1);
      spark.size0 = 0.08;
      spark.size1 = 0.04;
      spark.life = r(0.12, 0.18);
      spark.drag = 9;
      spark.stretch = 0.045;
      sprites.emit(p.x, p.y, p.z, side.x * speed, side.y * speed, side.z * speed);
    }
  };

  /** Throw direction: mostly along the blow, some of it back towards the camera, with an upward cone and scatter. */
  const throwDir = (d: Vector3, upward: number, spread: number, speed: number, out: Vector3): Vector3 => {
    let dx = d.x, dz = d.z;
    if (rand() < TOWARDS_CAMERA) { dx += (toCamera.x - dx) * 0.8; dz += (toCamera.z - dz) * 0.8; }
    out.set(dx + (rand() - 0.5) * spread, Math.max(0, d.y) + upward * r(0.6, 1.2), dz + (rand() - 0.5) * spread);
    return out.normalize().multiplyScalar(speed);
  };

  const residue = (target: TargetState | null, kind: TargetKind, p: Vector3, d: Vector3, count: number, broke: boolean): void => {
    const def = target?.def;
    const radius = def ? def.radius : 0.6;
    const v = side;
    switch (kind) {
      case 'puffball':
      case 'floater': {
        const palette = FLUFF;
        const centreY = def ? (kind === 'floater' ? def.pos.y : def.pos.y + def.height * 0.45) : p.y;
        const cx = def ? def.pos.x : p.x, cz = def ? def.pos.z : p.z;
        for (let i = 0; i < count; i += 1) {
          up.set(rand() * 2 - 1, rand() * 1.4 - 0.4, rand() * 2 - 1).normalize();
          if (rand() < TOWARDS_CAMERA) up.lerp(toCamera, 0.6).normalize();
          const speed = r(3, 7);
          debris.spawn('fluff', cx + up.x * radius * 0.6, centreY + up.y * radius * 0.6, cz + up.z * radius * 0.6,
            up.x * speed + d.x * 3, up.y * speed + 1.5, up.z * speed + d.z * 3, r(0.4, 0.7) * BIG, pick(palette), r(0.8, 1.1));
        }
        // The pop: soft warm fluff bursting out, no hard ring.
        for (let i = 0; i < 9 * scale; i += 1) {
          const puff = sprites.begin(SHAPE.puff, tmpColour.copy(palette[Math.floor(rand() * 3)]!).lerp(C.cream, r(0.1, 0.35)), 0.8, 0);
          puff.size0 = r(0.3, 0.5);
          puff.size1 = r(0.7, 1.05);
          puff.growEase = 2;
          puff.life = r(0.4, 0.6);
          puff.fadeOut = 1.4;
          puff.drag = 4.5;
          puff.rot = rand() * 6;
          up.set(rand() * 2 - 1, rand() * 0.9, rand() * 2 - 1).normalize();
          sprites.emit(cx + up.x * radius * 0.5, centreY + up.y * radius * 0.5, cz + up.z * radius * 0.5, up.x * 8, up.y * 5.5, up.z * 8);
        }
        // Two tiny surprised fluff balls bounce away, one to each side, angled so the camera sees them.
        if (kind === 'puffball') {
          const sx = -d.z, sz = d.x;
          for (let i = 0; i < 2; i += 1) {
            const k = i === 0 ? 1 : -1;
            let vx = sx * k + toCamera.x * 0.5 + d.x * 0.3, vz = sz * k + toCamera.z * 0.5 + d.z * 0.3;
            const len = Math.hypot(vx, vz) || 1;
            const sp = r(2.8, 3.6);
            vx = (vx / len) * sp; vz = (vz / len) * sp;
            debris.spawnBall(cx + vx * 0.12, centreY + 0.2, cz + vz * 0.12, vx, r(6, 7.5), vz, r(0.42, 0.48), palette[i === 0 ? 0 : 2]!, 1.5);
          }
        }
        break;
      }
      case 'crystal': {
        for (let i = 0; i < count; i += 1) {
          throwDir(d, 1.1, 1.6, r(5, 10), v);
          debris.spawn('crystal', p.x + (rand() - 0.5) * 0.4, p.y + (rand() - 0.3) * 0.6, p.z + (rand() - 0.5) * 0.4,
            v.x, v.y + 2, v.z, r(0.32, 0.62) * BIG, pick(CRYSTAL), r(0.9, 1.3), r(0.9, 1.5));
        }
        for (let i = 0; i < 14 * scale; i += 1) {
          const tw = sprites.begin(SHAPE.twinkle, rand() < 0.5 ? C.cyan : C.white, 1, 1);
          tw.size0 = r(0.4, 0.7);
          tw.size1 = 0.1;
          tw.life = r(0.3, 0.6);
          tw.drag = 3;
          tw.spin = (rand() - 0.5) * 6;
          up.set(rand() * 2 - 1, rand() * 1.5, rand() * 2 - 1);
          sprites.emit(p.x, p.y, p.z, up.x * 5 + d.x * 3, up.y * 5, up.z * 5 + d.z * 3);
        }
        break;
      }
      case 'tree': {
        const chips = Math.round(count * 0.45);
        for (let i = 0; i < chips; i += 1) {
          throwDir(d, 1.0, 1.4, r(5, 9), v);
          debris.spawn('chip', p.x, p.y + (rand() - 0.5) * 0.4, p.z, v.x, v.y + 2.5, v.z, r(0.26, 0.42) * BIG, pick(WOOD), r(0.9, 1.2), 0.25, r(0.8, 1.2));
        }
        const crownY = def ? def.pos.y + def.height * 0.78 : p.y + 3;
        const cx = def ? def.pos.x : p.x, cz = def ? def.pos.z : p.z;
        if (broke) {
          // The crown bursts into a cloud of coral blossom that flutters down for a second and a half.
          const petals = Math.round(72 * scale * (festival > 0 ? 1.5 : 1));
          for (let i = 0; i < petals; i += 1) {
            up.set(rand() * 2 - 1, rand() * 1.2 - 0.5, rand() * 2 - 1).normalize();
            if (rand() < 0.5) up.lerp(toCamera, 0.6).normalize();
            const sp = r(6, 13);
            const rr = def ? def.radius * 1.2 : 1.2;
            debris.spawn('leaf', cx + up.x * rr, crownY - 0.6 + up.y * rr, cz + up.z * rr,
              up.x * sp, up.y * sp + r(1.5, 3.5), up.z * sp, r(0.3, 0.42), pick(PETAL), r(1.7, 2.1), 0, 0.95);
          }
          const bloom = sprites.begin(SHAPE.puff, tmpColour.copy(PETAL[2]!).lerp(C.cream, 0.3), 0.55, 0);
          bloom.size0 = 1.6; bloom.size1 = 3.6; bloom.growEase = 2.5; bloom.life = 0.5; bloom.fadeOut = 1.5;
          sprites.emit(cx, crownY, cz);
        }
        // Leaves shaken down from the crown.
        const leaves = Math.round(count * (broke ? 0.8 : 0.7));
        for (let i = 0; i < leaves; i += 1) {
          const a = rand() * Math.PI * 2;
          const rr = Math.sqrt(rand()) * (def ? def.radius * 1.8 : 1.8);
          const petal = rand() < 0.4;
          debris.spawn('leaf', cx + Math.cos(a) * rr, crownY + (rand() - 0.5) * 1.4, cz + Math.sin(a) * rr,
            Math.cos(a) * r(1, 3) + d.x * r(1, 3), r(1, 4), Math.sin(a) * r(1, 3) + d.z * r(1, 3),
            (petal ? r(0.26, 0.36) : r(0.34, 0.5)) * BIG, petal ? pick(PETAL) : pick(LEAF), r(1.15, 1.4), 0, petal ? 0.9 : 0.6);
        }
        break;
      }
      case 'boulder': {
        for (let i = 0; i < count; i += 1) {
          throwDir(d, 1.0, 1.5, r(5, 9.5), v);
          debris.spawn('stone', p.x + (rand() - 0.5) * 0.5, p.y + (rand() - 0.5) * 0.5, p.z + (rand() - 0.5) * 0.5,
            v.x, v.y + 3, v.z, r(0.3, 0.55) * (broke ? 1.15 : 0.9) * BIG, pick(STONE), r(1.0, 1.4), r(0.5, 0.9));
        }
        dustBurst(p.x, p.y - 0.2, p.z, Math.round(7 * scale), 3.5, 0.7, 1.7, C.dust);
        break;
      }
      default:
        break;
    }
  };

  const dustBurst = (x: number, y: number, z: number, n: number, speed: number, s0: number, s1: number, colour: Color, alpha = 0.6): void => {
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * Math.PI * 2 + rand() * 0.6;
      const puff = sprites.begin(SHAPE.puff, tmpColour.copy(colour).lerp(C.dustDark, rand() * 0.35), alpha, 0);
      puff.size0 = s0 * r(0.8, 1.2);
      puff.size1 = s1 * r(0.8, 1.2);
      puff.growEase = 2;
      puff.life = r(0.45, 0.65);
      puff.drag = 5;
      puff.gravity = -1.2;
      puff.fadeOut = 1.4;
      puff.rot = rand() * 6;
      puff.floor = y;
      const sp = speed * r(0.7, 1.2);
      sprites.emit(x + Math.cos(a) * 0.25, y + 0.15, z + Math.sin(a) * 0.25, Math.cos(a) * sp, r(0.4, 1.4), Math.sin(a) * sp);
    }
  };

  const groundAt = (x: number, y: number, z: number): number => {
    const h = world.groundHeight(x, y + 0.5, z);
    return Number.isFinite(h) ? h : y;
  };

  // ---- event handlers --------------------------------------------------------------------

  const onHit = (f: FrameContext, e: Extract<SimEvent, { type: 'hit' }>): void => {
    const target = findTarget(f.sim, e.id);
    contactPoint(target, e.pos, contact);
    dir.set(e.dir.x, e.dir.y, e.dir.z);
    if (dir.lengthSq() < 1e-6) dir.set(f.player.pos.x - contact.x, 0, f.player.pos.z - contact.z).multiplyScalar(-1);
    dir.normalize();
    toCamera.set(f.camera.position.x - contact.x, 0, f.camera.position.z - contact.z);
    if (toCamera.lengthSq() < 1e-6) toCamera.set(-dir.x, 0, -dir.z);
    toCamera.normalize();
    const heat = clamp(e.heat, 0, 1);
    const tint = tintFor(e.kind);
    const size = (e.broke ? 1.9 : 1.5) + heat * 0.5;
    flash(contact, tint, size);
    shape(contact, dir, tint, (e.broke ? 2.9 : 2.2) + heat * 0.7);
    const count = Math.round(lerp(8, 24, heat) * (festival > 0 ? 1.5 : 1) * (e.broke ? 1 : 0.6) * scale);
    residue(target, e.kind, contact, dir, count, e.broke);
  };

  const onGong = (f: FrameContext, e: Extract<SimEvent, { type: 'gong' }>): void => {
    const target = findTarget(f.sim, e.id);
    const h = target ? target.def.height : 3.2;
    contact.set(e.pos.x, e.pos.y + h * 0.6, e.pos.z);
    contactPoint(target, e.pos, dir);
    contact.lerp(dir, 0.5);
    dir.set(contact.x - f.player.pos.x, 0, contact.z - f.player.pos.z).normalize();
    flash(contact, C.gold, 2.4);
    shape(contact, dir, C.gold, 3.8);
    // Three golden waves across the land.
    const base = groundAt(e.pos.x, e.pos.y, e.pos.z);
    for (let i = 0; i < 3; i += 1) {
      const ring = rings.begin(i === 1 ? C.paleGold : C.gold);
      ring.r0 = 1.2;
      ring.r1 = 60;
      ring.life = 1.7;
      ring.delay = i * 0.17;
      ring.ease = 1.6;
      ring.width0 = 0.9 - i * 0.15;
      ring.width1 = 2.6;
      ring.segments = 120;
      ring.alpha = 0.7;
      ring.add = 0.15;
      ring.fadeWithRadius = 1;
      ring.soft = 0.9;
      rings.emit(e.pos.x, base, e.pos.z);
    }
    // Upright golden rings ringing out from the disc.
    for (let i = 0; i < 2; i += 1) {
      const ring = sprites.begin(SHAPE.ring, C.gold, 0.7, 0.25);
      ring.size0 = 1;
      ring.size1 = 4.5 + i * 1.5;
      ring.growEase = 2.5;
      ring.life = 0.5;
      ring.delay = i * 0.12;
      ring.thickness = 0.08;
      ring.ground = base;
      sprites.emit(contact.x, contact.y, contact.z);
    }
    const motes = Math.round((e.firstTime ? 46 : 26) * scale);
    for (let i = 0; i < motes; i += 1) {
      const a = rand() * Math.PI * 2;
      const rr = Math.sqrt(rand()) * 6;
      const mote = sprites.begin(rand() < 0.3 ? SHAPE.twinkle : SHAPE.glow, rand() < 0.5 ? C.gold : C.paleGold, 0.8, 0.55);
      mote.size0 = r(0.16, 0.3);
      mote.size1 = 0.08;
      mote.life = r(1.6, 2.6);
      mote.delay = rand() * 0.5;
      mote.fadeIn = 0.2;
      mote.drag = 0.4;
      mote.gravity = -0.6;
      mote.spin = (rand() - 0.5) * 3;
      const y = groundAt(e.pos.x + Math.cos(a) * rr, e.pos.y, e.pos.z + Math.sin(a) * rr);
      sprites.emit(e.pos.x + Math.cos(a) * rr, y + r(0.2, 2.5), e.pos.z + Math.sin(a) * rr, (rand() - 0.5) * 0.6, r(1.2, 2.6), (rand() - 0.5) * 0.6);
    }
  };

  const onSlam = (e: Extract<SimEvent, { type: 'slam' }>): void => {
    const R = e.radius;
    const g = groundAt(e.pos.x, e.pos.y, e.pos.z);
    contact.set(e.pos.x, g + 0.4, e.pos.z);
    flash(contact, C.amber, 1.8 + R * 0.1);
    const main = rings.begin(C.warmWhite);
    main.r0 = 0.6; main.r1 = R * 1.15; main.life = 0.42; main.width0 = 0.55; main.width1 = 0.22;
    main.ease = 2.6; main.segments = 96; main.alpha = 0.85; main.add = 0.25; main.soft = 0.75;
    rings.emit(e.pos.x, g, e.pos.z);
    const dusty = rings.begin(C.dust);
    dusty.r0 = 0.4; dusty.r1 = R * 0.95; dusty.life = 0.7; dusty.width0 = 1.6; dusty.width1 = 0.6;
    dusty.ease = 2.4; dusty.segments = 96; dusty.alpha = 0.7; dusty.add = 0; dusty.soft = 1;
    rings.emit(e.pos.x, g, e.pos.z);
    const fast = rings.begin(C.paleGold);
    fast.r0 = 1; fast.r1 = R * 1.6; fast.life = 0.3; fast.width0 = 0.3; fast.width1 = 0.12;
    fast.ease = 1.8; fast.segments = 96; fast.alpha = 0.65; fast.add = 0.5; fast.fadeWithRadius = 1;
    rings.emit(e.pos.x, g, e.pos.z);
    cracks.emit(e.pos.x, g, e.pos.z, R);

    // Dirt crown thrown up in a ring around his feet.
    const crown = Math.round((16 + R * 1.6) * scale);
    for (let i = 0; i < crown; i += 1) {
      const a = (i / crown) * Math.PI * 2 + rand() * 0.3;
      const out = r(2.5, 5);
      const grass = rand() < 0.35;
      if (grass) {
        debris.spawn('leaf', e.pos.x + Math.cos(a) * 0.9, g + 0.2, e.pos.z + Math.sin(a) * 0.9,
          Math.cos(a) * out, r(7, 11), Math.sin(a) * out, r(0.3, 0.45), pick(GRASS), r(1.0, 1.3), 0, 0.25);
      } else {
        debris.spawn('stone', e.pos.x + Math.cos(a) * 0.9, g + 0.2, e.pos.z + Math.sin(a) * 0.9,
          Math.cos(a) * out, r(8, 13), Math.sin(a) * out, r(0.22, 0.4), pick(EARTH), r(0.9, 1.25), 0);
      }
    }
    // Dust wall riding out behind the ring front.
    const wall = Math.round((22 + R * 2) * scale);
    for (let i = 0; i < wall; i += 1) {
      const a = (i / wall) * Math.PI * 2 + rand() * 0.2;
      const sp = R * r(2.6, 3.4);
      const puff = sprites.begin(SHAPE.puff, tmpColour.copy(C.dust).lerp(C.dustDark, rand() * 0.4), 0.5, 0);
      puff.size0 = r(0.6, 0.9);
      puff.size1 = r(1.4, 2.0) * (0.7 + R / 20);
      puff.growEase = 2;
      puff.life = r(0.7, 0.9);
      puff.drag = 3.2;
      puff.gravity = -0.9;
      puff.fadeOut = 1.5;
      puff.rot = rand() * 6;
      puff.floor = g + 0.3;
      sprites.emit(e.pos.x + Math.cos(a) * 0.8, g + r(0.3, 0.8), e.pos.z + Math.sin(a) * 0.8, Math.cos(a) * sp, r(0.5, 2), Math.sin(a) * sp);
    }
    // Stones on the ground hop as the wave passes under them.
    const stones = Math.round((8 + R) * scale);
    for (let i = 0; i < stones && hopCount < MAX_HOPS; i += 1) {
      const a = rand() * Math.PI * 2;
      const rr = r(1.8, R * 1.1);
      const x = e.pos.x + Math.cos(a) * rr, z = e.pos.z + Math.sin(a) * rr;
      const o = hopCount * 4;
      hops[o] = x;
      hops[o + 1] = groundAt(x, g + 2, z);
      hops[o + 2] = z;
      // The main ring's radius eases out with exponent 2.6 over 0.42 s; invert that to time the hop.
      const frac = clamp((rr - 0.6) / (R * 1.15 - 0.6), 0, 0.99);
      hops[o + 3] = 0.42 * (1 - Math.pow(1 - frac, 1 / 2.6));
      hopCount += 1;
    }
  };

  const onLand = (e: Extract<SimEvent, { type: 'land' }>): void => {
    if (e.impact >= 22 || e.impact < 5) return;
    const g = groundAt(e.pos.x, e.pos.y, e.pos.z);
    const k = clamp((e.impact - 5) / 15, 0, 1);
    const ring = rings.begin(C.dust);
    ring.r0 = 0.35; ring.r1 = 1.4 + k * 1.8; ring.life = 0.32; ring.width0 = 0.35 + k * 0.2; ring.width1 = 0.1;
    ring.ease = 2.6; ring.segments = 40; ring.alpha = 0.7; ring.add = 0.1; ring.soft = 0.9;
    rings.emit(e.pos.x, g, e.pos.z);
    dustBurst(e.pos.x, g, e.pos.z, Math.round((6 + k * 6) * scale), 2.5 + k * 3, 0.4, 1.0 + k * 0.6, C.dust);
  };

  const onJump = (e: { pos: Vec3 }, player: PlayerState): void => {
    const g = groundAt(e.pos.x, e.pos.y, e.pos.z);
    dustBurst(e.pos.x, g, e.pos.z, Math.round(7 * scale), 2.4, 0.35, 0.85, C.dust, 0.55);
    const puff = sprites.begin(SHAPE.puff, C.cream, 0.6, 0);
    puff.size0 = 0.5; puff.size1 = 1.1; puff.growEase = 2; puff.life = 0.35; puff.drag = 4; puff.rot = rand() * 6;
    sprites.emit(e.pos.x, g + 0.2, e.pos.z, -player.vel.x * 0.1, 0.8, -player.vel.z * 0.1);
    const ring = rings.begin(C.cream);
    ring.r0 = 0.25; ring.r1 = 1.3; ring.life = 0.24; ring.width0 = 0.22; ring.width1 = 0.06;
    ring.segments = 32; ring.alpha = 0.6; ring.add = 0.2;
    rings.emit(e.pos.x, g, e.pos.z);
  };

  const onBounce = (e: Extract<SimEvent, { type: 'bounce' }>): void => {
    let padR = 2.6;
    let padY = e.pos.y;
    for (let i = 0; i < world.bouncePads.length; i += 1) {
      const pad = world.bouncePads[i]!;
      if (Math.hypot(pad.pos.x - e.pos.x, pad.pos.z - e.pos.z) < pad.radius + 1) { padR = pad.radius; padY = pad.pos.y; break; }
    }
    for (let i = 0; i < 3; i += 1) {
      const ring = rings.begin(i === 1 ? C.white : C.teal);
      ring.r0 = padR * 0.3; ring.r1 = padR * (1.05 + i * 0.35); ring.life = 0.55; ring.delay = i * 0.07;
      ring.spring = true; ring.rise = 2 + i * 1.6; ring.follow = false; ring.width0 = 0.32; ring.width1 = 0.12;
      ring.segments = 48; ring.alpha = 0.9; ring.add = 0.75; ring.soft = 0.8;
      rings.emit(e.pos.x, padY + 0.1, e.pos.z);
    }
    contact.set(e.pos.x, padY + 0.2, e.pos.z);
    const glow = sprites.begin(SHAPE.glow, C.teal, 0.6, 0.9);
    glow.size0 = padR; glow.size1 = padR * 1.6; glow.life = 0.2;
    sprites.emit(contact.x, contact.y, contact.z);
    const spores = Math.round(26 * scale);
    for (let i = 0; i < spores; i += 1) {
      const a = rand() * Math.PI * 2;
      const rr = Math.sqrt(rand()) * padR;
      const s = sprites.begin(rand() < 0.35 ? SHAPE.twinkle : SHAPE.glow, rand() < 0.6 ? C.spore : C.teal, 0.9, 0.85);
      s.size0 = r(0.18, 0.32); s.size1 = r(0.05, 0.12); s.life = r(1.1, 1.8); s.drag = 1.4; s.gravity = -0.5;
      s.spin = (rand() - 0.5) * 4; s.fadeIn = 0.08;
      sprites.emit(e.pos.x + Math.cos(a) * rr, padY + 0.2, e.pos.z + Math.sin(a) * rr, Math.cos(a) * r(1, 3), r(3, 7), Math.sin(a) * r(1, 3));
    }
  };

  const onRescue = (e: { pos: Vec3 }): void => {
    // The cloud sea is drawn a little above cloudY; the splash sits on its surface.
    const y = world.cloudY + 1.8;
    contact.set(e.pos.x, y, e.pos.z);
    const ring = rings.begin(C.white);
    ring.r0 = 1; ring.r1 = 13; ring.life = 1; ring.width0 = 1.8; ring.width1 = 0.5; ring.ease = 2.4;
    ring.follow = false; ring.segments = 64; ring.alpha = 0.85; ring.add = 0.3; ring.soft = 1;
    rings.emit(e.pos.x, y, e.pos.z);
    const n = Math.round(34 * scale);
    for (let i = 0; i < n; i += 1) {
      const a = rand() * Math.PI * 2;
      const out = r(2, 7);
      // A third of the puffs shoot up in a column after him; the rest crown out over the surface.
      const column = i % 3 === 0;
      const puff = sprites.begin(SHAPE.puff, rand() < 0.5 ? C.cloud : C.cloudBlue, 0.95, 0.15);
      puff.size0 = r(1.4, 2.2); puff.size1 = r(3.2, 4.6); puff.growEase = 2; puff.life = r(1.0, 1.4);
      puff.drag = column ? 1.8 : 1.4; puff.gravity = column ? 14 : 9; puff.fadeOut = 1.6; puff.rot = rand() * 6; puff.floor = y - 1;
      const k = column ? 0.25 : 1;
      sprites.emit(e.pos.x + Math.cos(a) * 0.8, y + 0.5, e.pos.z + Math.sin(a) * 0.8, Math.cos(a) * out * k, column ? r(22, 34) : r(9, 18), Math.sin(a) * out * k);
    }
    for (let i = 0; i < 18 * scale; i += 1) {
      const tw = sprites.begin(SHAPE.twinkle, C.white, 1, 1);
      tw.size0 = r(0.4, 0.7); tw.size1 = 0.1; tw.life = r(0.5, 0.9); tw.drag = 1; tw.gravity = 8;
      sprites.emit(e.pos.x, y, e.pos.z, r(-5, 5), r(8, 15), r(-5, 5));
    }
    clearSpiralHistory();
    spiralSampler.reset();
  };

  const onRegrow = (f: FrameContext, e: Extract<SimEvent, { type: 'regrow' }>): void => {
    const target = findTarget(f.sim, e.id);
    const h = target ? target.def.height : 1.2;
    const y = e.kind === 'floater' ? e.pos.y : e.pos.y + h * 0.5;
    const tint = tintFor(e.kind);
    const glow = sprites.begin(SHAPE.glow, tmpColour.copy(tint).lerp(C.white, 0.25), 0.5, 0.5);
    glow.size0 = 0.8; glow.size1 = 3 + h * 0.3; glow.growEase = 3; glow.life = 0.32; glow.fadeOut = 1.5;
    sprites.emit(e.pos.x, y, e.pos.z);
    const ring = sprites.begin(SHAPE.ring, C.warmWhite, 0.6, 0.5);
    ring.size0 = 0.4; ring.size1 = 2.8 + h * 0.25; ring.growEase = 3; ring.life = 0.18; ring.thickness = 0.12;
    if (e.kind !== 'floater') ring.ground = groundAt(e.pos.x, e.pos.y, e.pos.z);
    sprites.emit(e.pos.x, y, e.pos.z);
    const n = Math.round(24 * scale);
    for (let i = 0; i < n; i += 1) {
      up.set(rand() * 2 - 1, rand() * 1.2 - 0.2, rand() * 2 - 1).normalize();
      const sp = r(3, 6.5);
      const tw = sprites.begin(SHAPE.twinkle, rand() < 0.5 ? tint : C.warmWhite, 0.8, 0.6);
      tw.size0 = r(0.24, 0.42); tw.size1 = 0.08; tw.life = r(0.45, 0.75); tw.drag = 3.5; tw.gravity = -0.5;
      tw.spin = (rand() - 0.5) * 5;
      sprites.emit(e.pos.x + up.x * 0.4, y + up.y * 0.4, e.pos.z + up.z * 0.4, up.x * sp, up.y * sp, up.z * sp);
    }
  };

  const onAllGongs = (e: { pos: Vec3 }): void => {
    const g = groundAt(e.pos.x, e.pos.y, e.pos.z);
    for (let i = 0; i < 2; i += 1) {
      const ring = rings.begin(i === 0 ? C.gold : C.magenta);
      ring.r0 = 0.5; ring.r1 = 24; ring.life = 1.1; ring.delay = i * 0.2; ring.ease = 2; ring.width0 = 0.6;
      // Over the gong's own golden waves, so kept mostly painted rather than added: the festival opens
      // without a bright pulse sweeping the foreground.
      ring.width1 = 1.8; ring.segments = 96; ring.alpha = 0.75; ring.add = 0.3; ring.fadeWithRadius = 1;
      rings.emit(e.pos.x, g, e.pos.z);
    }
  };

  // ---- continuous emitters ---------------------------------------------------------------

  const runDust = (player: PlayerState, dt: number): void => {
    if (player.mode !== 'ground' || dt <= 0) { stride = 0; return; }
    const speed = Math.hypot(player.vel.x, player.vel.z);
    if (speed < 4) return;
    stride += speed * dt;
    const step = 1.05;
    if (stride < step) return;
    stride -= step;
    footSide = -footSide;
    const yaw = player.yaw;
    // right(yaw) = (-cos yaw, 0, sin yaw)
    const fx = player.pos.x - Math.cos(yaw) * 0.2 * footSide;
    const fz = player.pos.z + Math.sin(yaw) * 0.2 * footSide;
    const g = groundAt(fx, player.pos.y, fz);
    const k = clamp((speed - 4) / 12, 0, 1);
    const puff = sprites.begin(SHAPE.puff, tmpColour.copy(C.dust).lerp(C.dustDark, rand() * 0.3), 0.45 + 0.25 * k, 0);
    puff.size0 = 0.3 + 0.1 * k; puff.size1 = 0.75 + 0.4 * k; puff.growEase = 2; puff.life = r(0.45, 0.6);
    puff.drag = 4; puff.gravity = -0.8; puff.rot = rand() * 6; puff.floor = g; puff.fadeOut = 1.3;
    sprites.emit(fx, g + 0.12, fz, -player.vel.x * 0.18 + r(-0.4, 0.4), r(0.4, 1.0), -player.vel.z * 0.18 + r(-0.4, 0.4));
  };

  const grassClippings = (player: PlayerState): void => {
    const t = player.swingTime;
    if (t >= 0 && (lastSwingTime < 0 || t < lastSwingTime)) swingId += 1;
    lastSwingTime = t;
    const tip = sloth.stickTip;
    if (player.mode === 'ground' && t >= 0.05 && t <= 0.24 && clippedSwing !== swingId && lastTipValid) {
      const g = world.groundHeight(tip.x, tip.y + 0.3, tip.z);
      const region = world.region(tip.x, tip.z);
      if (Number.isFinite(g) && tip.y - g < 0.7 && region !== 'gully') {
        clippedSwing = swingId;
        const vx = (tip.x - lastTip.x) * 20, vz = (tip.z - lastTip.z) * 20;
        const n = Math.round(12 * scale);
        for (let i = 0; i < n; i += 1) {
          debris.spawn('leaf', tip.x + r(-0.4, 0.4), g + 0.15, tip.z + r(-0.4, 0.4),
            vx * r(0.1, 0.3) + r(-1.5, 1.5), r(3.5, 6.5), vz * r(0.1, 0.3) + r(-1.5, 1.5), r(0.3, 0.42), pick(GRASS), r(0.8, 1.1), 0, 0.22);
        }
      }
    }
    lastTip.copy(tip);
    lastTipValid = true;
  };

  /** Leaves tumbling past at speed: hung in the air ahead and around the flight line, so he rushes through them. */
  const speedLeaves = (player: PlayerState, cam: Vector3, thrill: number, dt: number): void => {
    if (dt <= 0) return;
    const speed = player.speed;
    const k = smoothstep(20, 30, speed) * (thrill > 0 ? 0.35 + 0.65 * clamp(thrill, 0, 1) : 0);
    if (k <= 0 || player.mode === 'ground' || player.mode === 'rescue') { leafDebt = 0; return; }
    flight.set(player.vel.x, player.vel.y, player.vel.z);
    if (flight.lengthSq() < 1) return;
    flight.normalize();
    across.set(-flight.z, 0, flight.x);
    if (across.lengthSq() < 1e-6) across.set(1, 0, 0);
    across.normalize();
    lift.crossVectors(across, flight).normalize();
    leafDebt = Math.min(4, leafDebt + 34 * k * dt);
    while (leafDebt >= 1) {
      leafDebt -= 1;
      const ahead = r(10, 32);
      const a = rand() * Math.PI * 2;
      const rr = r(1.3, 5.5);
      const ox = across.x * Math.cos(a) + lift.x * Math.sin(a);
      const oy = across.y * Math.cos(a) + lift.y * Math.sin(a);
      const oz = across.z * Math.cos(a) + lift.z * Math.sin(a);
      debris.spawn('leaf', cam.x + flight.x * ahead + ox * rr, cam.y + flight.y * ahead + oy * rr, cam.z + flight.z * ahead + oz * rr,
        r(-1.5, 1.5), r(-0.5, 1.5), r(-1.5, 1.5), r(0.45, 0.65), rand() < 0.35 ? pick(PETAL) : pick(LEAF),
        clamp((ahead + 4) / speed, 0.6, 1.8), 0, r(0.6, 0.9));
    }
  };

  const emitWakeSample = (x: number, y: number, z: number, age: number): void => {
    const g = world.groundHeight(x, y + 0.5, z);
    if (!Number.isFinite(g)) return;
    const o = wakeHead * 7;
    wake[o] = x; wake[o + 1] = g; wake[o + 2] = z;
    wake[o + 3] = wakeSampleSideX; wake[o + 4] = wakeSampleSideZ;
    wake[o + 5] = age; wake[o + 6] = wakeSampleStrength;
    wakeHead = (wakeHead + 1) % WAKE;
    wakeSize = Math.min(WAKE, wakeSize + 1);
  };

  /** Skimming low and fast: the grass parts in a wake behind him and clippings fly out to the sides. */
  const grassWake = (player: PlayerState, pose: Vec3, thrill: number, dt: number): void => {
    if (thrill <= 0) {
      clearWakeHistory();
      wakeSampler.reset();
      return;
    }
    for (let i = 0; i < wakeSize; i += 1) wake[((wakeHead - 1 - i + WAKE * 2) % WAKE) * 7 + 5]! += dt;
    while (wakeSize > 0 && wake[((wakeHead - wakeSize + WAKE) % WAKE) * 7 + 5]! > WAKE_LIFE) wakeSize -= 1;
    if (dt <= 0 || player.mode === 'ground' || player.mode === 'rescue') {
      wakeSampler.reset();
      return;
    }
    const g = world.groundHeight(pose.x, pose.y + 0.5, pose.z);
    if (!Number.isFinite(g) || world.region(pose.x, pose.z) === 'gully') {
      clearWakeHistory();
      wakeSampler.reset();
      return;
    }
    const height = pose.y - g;
    const strength = (1 - smoothstep(2.8, 4, height)) * smoothstep(12, 22, player.speed) * clamp(thrill, 0, 1);
    if (strength < 0.02) {
      wakeSampler.reset();
      return;
    }
    let sx = -player.vel.z, sz = player.vel.x;
    const sl = Math.hypot(sx, sz);
    if (sl < 1e-3) {
      wakeSampler.reset();
      return;
    }
    sx /= sl; sz /= sl;
    wakeSampleSideX = sx;
    wakeSampleSideZ = sz;
    wakeSampleStrength = strength;
    wakeSampler.advance(pose.x, pose.y, pose.z, dt, emitWakeSample, clearWakeHistory);
    wakeDebt = Math.min(6, wakeDebt + 80 * strength * dt);
    while (wakeDebt >= 1) {
      wakeDebt -= 1;
      const side = rand() < 0.5 ? 1 : -1;
      const out = r(0.4, 1.6);
      const back = r(0, 1.2);
      const x = pose.x + sx * side * out - (player.vel.x / player.speed) * back;
      const z = pose.z + sz * side * out - (player.vel.z / player.speed) * back;
      const sp = r(3, 6.5);
      // Tossed up clear of the grass tips, so they read as clippings rather than vanish into the lawn.
      debris.spawn('leaf', x, groundAt(x, g + 1, z) + 0.4, z,
        sx * side * sp + player.vel.x * 0.2, r(4.5, 8), sz * side * sp + player.vel.z * 0.2,
        r(0.36, 0.5), pick(GRASS), r(0.8, 1.1), 0, 0.22);
    }
  };

  const drawWake = (): void => {
    if (wakeSize < 3) return;
    for (let strand = 0; strand < 2; strand += 1) {
      const k = strand === 0 ? 1 : -1;
      ribbons.start();
      for (let i = wakeSize - 1; i >= 0; i -= 1) {
        const o = ((wakeHead - 1 - i + WAKE * 2) % WAKE) * 7;
        const age = wake[o + 5]!;
        const life = Math.max(0, 1 - age / WAKE_LIFE);
        const sx = wake[o + 3]!, sz = wake[o + 4]!;
        // The two lines part outwards as they age, like a bow wave through the grass.
        const out = (0.5 + age * 4) * k;
        const w = 0.22 + age * 0.5;
        const x = wake[o]! + sx * out, z = wake[o + 2]! + sz * out;
        // Above the grass tips, so the blades do not hide it.
        const y = wake[o + 1]! + 0.6;
        const alpha = 0.75 * wake[o + 6]! * life * Math.min(1, (wakeSize - i) / 4) * Math.min(1, i / 2 + 0.3);
        ribbons.pair(x - sx * w, y, z - sz * w, x + sx * w, y, z + sz * w,
          WAKE_SHEEN.r, WAKE_SHEEN.g, WAKE_SHEEN.b, alpha, alpha, age, 0.2, 1);
      }
    }
  };

  const updateHops = (dt: number): void => {
    let i = 0;
    while (i < hopCount) {
      const o = i * 4;
      hops[o + 3]! -= dt;
      if (hops[o + 3]! <= 0) {
        debris.spawn('stone', hops[o]!, hops[o + 1]! + 0.15, hops[o + 2]!, r(-0.8, 0.8), r(4, 7), r(-0.8, 0.8), r(0.2, 0.34), pick(EARTH), r(0.8, 1.1), 0);
        const last = hopCount - 1;
        if (i !== last) hops.copyWithin(o, last * 4, last * 4 + 4);
        hopCount = last;
        continue;
      }
      i += 1;
    }
  };

  const emitSpiralSample = (x: number, y: number, z: number, age: number): void => {
    const h = spiralHead * 3;
    spiral[h] = x; spiral[h + 1] = y + 0.7; spiral[h + 2] = z;
    spiralAge[spiralHead] = age;
    spiralHead = (spiralHead + 1) % SPIRAL;
    spiralSize = Math.min(SPIRAL, spiralSize + 1);
  };

  const updateSpiral = (player: PlayerState, pose: Vec3, dt: number): void => {
    for (let i = 0; i < spiralSize; i += 1) spiralAge[(spiralHead - 1 - i + SPIRAL * 2) % SPIRAL]! += dt;
    while (spiralSize > 0 && spiralAge[(spiralHead - spiralSize + SPIRAL) % SPIRAL]! > 0.7) spiralSize -= 1;
    if (player.mode !== 'rescue' || dt <= 0) {
      if (player.mode !== 'rescue') spiralSampler.reset();
      return;
    }
    spiralTime += dt;
    spiralSampler.advance(pose.x, pose.y, pose.z, dt, emitSpiralSample, clearSpiralHistory);
    if (rand() < dt * 18) {
      const tw = sprites.begin(SHAPE.twinkle, rand() < 0.5 ? C.white : C.paleGold, 0.9, 1);
      tw.size0 = r(0.3, 0.5); tw.size1 = 0.05; tw.life = 0.5;
      sprites.emit(player.pos.x + r(-0.8, 0.8), player.pos.y + 0.7 + r(-0.8, 0.8), player.pos.z + r(-0.8, 0.8));
    }
  };

  const drawSpiral = (): void => {
    if (spiralSize < 3) return;
    for (let strand = 0; strand < 2; strand += 1) {
      ribbons.start();
      const colour = strand === 0 ? C.white : C.paleGold;
      for (let k = spiralSize - 1; k >= 0; k -= 1) {
        const slot = (spiralHead - 1 - k + SPIRAL * 2) % SPIRAL;
        const next = (spiralHead - 1 - Math.max(0, k - 1) + SPIRAL * 2) % SPIRAL;
        const prev = (spiralHead - 1 - Math.min(spiralSize - 1, k + 1) + SPIRAL * 2) % SPIRAL;
        dir.set(spiral[next * 3]! - spiral[prev * 3]!, spiral[next * 3 + 1]! - spiral[prev * 3 + 1]!, spiral[next * 3 + 2]! - spiral[prev * 3 + 2]!);
        if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0);
        dir.normalize();
        side.set(0, 1, 0).cross(dir);
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
        side.normalize();
        up.crossVectors(dir, side);
        const age = spiralAge[slot]!;
        const life = 1 - age / 0.7;
        const angle = (spiralTime - age) * 11 + strand * Math.PI;
        const rad = 0.55 + age * 1.2;
        const x = spiral[slot * 3]! + (side.x * Math.cos(angle) + up.x * Math.sin(angle)) * rad;
        const y = spiral[slot * 3 + 1]! + (side.y * Math.cos(angle) + up.y * Math.sin(angle)) * rad;
        const z = spiral[slot * 3 + 2]! + (side.z * Math.cos(angle) + up.z * Math.sin(angle)) * rad;
        ribbons.facing(x, y, z, dir.x, dir.y, dir.z, 0.05 + 0.1 * life, colour.r, colour.g, colour.b, 0.9 * life * Math.min(1, k / 2 + 0.2), 1 - life, 0.8, 1);
      }
    }
  };

  // ---- frame -----------------------------------------------------------------------------

  const update = (f: FrameContext): void => {
    const player = f.player;
    const realDt = f.realDt;
    festival = player.festival;
    f.camera.updateMatrixWorld();

    sprites.step(realDt);
    debris.step(realDt);
    rings.update(realDt);
    cracks.update(realDt);
    fire.step(realDt);
    scenery.update(f, realDt);

    const events = f.events;
    for (let i = 0; i < events.length; i += 1) {
      const e = events[i]!;
      switch (e.type) {
        case 'hit': onHit(f, e); break;
        case 'gong': onGong(f, e); break;
        case 'slam': onSlam(e); break;
        case 'land': onLand(e); break;
        case 'jump': onJump(e, player); break;
        case 'bounce': onBounce(e); break;
        case 'rescue': onRescue(e); break;
        case 'regrow': onRegrow(f, e); break;
        case 'allGongs': onAllGongs(e); break;
        default: scenery.handle(f, e); break;
      }
    }

    runDust(player, f.dt);
    grassClippings(player);
    updateHops(realDt);
    updateSpiral(player, f.pose.pos, f.dt);
    swoosh.update(player, f.dt);
    wind.update(player, f.camera, f.settings.thrill, f.dt);
    speedLeaves(player, f.camera.position, f.settings.thrill, f.dt);
    grassWake(player, f.pose.pos, f.settings.thrill, f.dt);
    fireworks.update(player.festival, f.camera, realDt);

    ribbons.begin(f.camera);
    rings.draw(ribbons);
    cracks.draw(ribbons, C.crack, C.seam);
    swoosh.draw(ribbons, player.chainHeat);
    wind.draw(ribbons);
    drawSpiral();
    drawWake();
    ribbons.end();

    debris.write(f.time, f.camera.position);
    sprites.write(f.camera);
    fire.write(f.camera);
  };

  return { object, update };
}
