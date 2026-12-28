import { clamp, damp, makeRng } from '../core/math';
import type { PlayerState, SimEvent, ToyKind, ToyState, Vec3, World } from './types';

const DEG = Math.PI / 180;
const GRAVITY = 20;
const MELON_RETURN_TIME = 1.15;
const POP_TIME = 1.4;
const DRUM_HEIGHT = 1.5;

export const TOY_RADIUS: Readonly<Record<ToyKind, number>> = {
  drum: 0.9,
  bellflower: 0.7,
  jelly: 1.3,
  melon: 0.95,
  lantern: 0.8,
  popcorn: 1.1,
  cloud: 1.5,
  puffer: 1,
};

interface ToyPlace { kind: ToyKind; x: number; y: number; z: number; scale?: number }

/** Fixed homes found off-line against targets, paths, scenery, friends' homes and the start clearing. */
const PLACES: readonly ToyPlace[] = [
  { kind: 'drum', x: -14, y: 0, z: 12 }, { kind: 'drum', x: -12.5, y: 0, z: 10 },
  { kind: 'drum', x: -11, y: 0, z: 8 }, { kind: 'drum', x: -13.5, y: 0, z: 7.5 },
  { kind: 'drum', x: -15.5, y: 0, z: 9 },
  { kind: 'bellflower', x: 11, y: 0, z: -10.5 }, { kind: 'bellflower', x: 13, y: 0, z: -11.5 },
  { kind: 'bellflower', x: 11.5, y: 0, z: -13 }, { kind: 'bellflower', x: -22.5, y: 0, z: -13 },
  { kind: 'bellflower', x: -20.5, y: 0, z: -15 }, { kind: 'bellflower', x: -23.5, y: 0, z: -16.5 },
  { kind: 'jelly', x: 10, y: 0, z: 11 }, { kind: 'jelly', x: -5, y: 0, z: -20 },
  { kind: 'jelly', x: 22, y: 0, z: 20 }, { kind: 'jelly', x: -24, y: 0, z: 14 },
  { kind: 'melon', x: -5.5, y: 0, z: 13 }, { kind: 'melon', x: 18, y: 0, z: -16 },
  { kind: 'melon', x: -27, y: 0, z: 28 }, { kind: 'melon', x: 27, y: 0, z: 1 },

  // One flock, close enough to light in a couple of passes on a dragon; the last moves to the coaster's gate.
  { kind: 'lantern', x: -10, y: 12, z: 3 }, { kind: 'lantern', x: -18, y: 14, z: 1 },
  { kind: 'lantern', x: -26, y: 12, z: 4 }, { kind: 'lantern', x: -12, y: 17, z: 11 },
  { kind: 'lantern', x: -21, y: 18, z: 11 }, { kind: 'lantern', x: -30, y: 16, z: 13 },
  { kind: 'lantern', x: -24, y: 22, z: 20 }, { kind: 'lantern', x: -14, y: 21, z: 20 },
  { kind: 'popcorn', x: -20, y: 15, z: -17 }, { kind: 'popcorn', x: 20, y: 18, z: 25 },
  { kind: 'popcorn', x: -44, y: 20, z: 12 },
  { kind: 'cloud', x: 0, y: 17, z: -22 }, { kind: 'cloud', x: 27, y: 21, z: 4 },
  { kind: 'cloud', x: -40, y: 18, z: -12 }, { kind: 'cloud', x: 45, y: 20, z: 32 },
  { kind: 'puffer', x: -24, y: 14, z: 8 }, { kind: 'puffer', x: 16, y: 19, z: -28 },
  { kind: 'puffer', x: -34, y: 22, z: 35 }, { kind: 'puffer', x: 40, y: 16, z: -25 },
];

const FLYING_START = 19;
const LANTERN_START = 19;
const LANTERN_END = 27;

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

function isFlying(kind: ToyKind): boolean {
  return kind === 'lantern' || kind === 'popcorn' || kind === 'cloud' || kind === 'puffer';
}

/** Deterministic fixed-step behaviour and all gameplay contacts for the toy collection. */
export class Toys {
  readonly states: ToyState[] = [];
  private readonly hitOnSwing = new Int32Array(PLACES.length).fill(-1);
  private readonly phase = new Float64Array(PLACES.length);
  private readonly bellDelay = new Float64Array(PLACES.length).fill(-1);
  private readonly effectTime = new Float64Array(PLACES.length);
  private readonly popIndex = new Uint8Array(PLACES.length);
  private readonly restTime = new Float64Array(PLACES.length);
  private readonly returnTime = new Float64Array(PLACES.length).fill(-1);
  private readonly returnFromX = new Float64Array(PLACES.length);
  private readonly returnFromY = new Float64Array(PLACES.length);
  private readonly returnFromZ = new Float64Array(PLACES.length);
  private readonly returnDuration = new Float64Array(PLACES.length);
  private readonly returnArc = new Float64Array(PLACES.length);
  private readonly pendingToy = new Int32Array(32).fill(-1);
  private readonly pendingDelay = new Float64Array(32);
  private readonly pendingX = new Float64Array(32);
  private readonly pendingY = new Float64Array(32);
  private readonly pendingZ = new Float64Array(32);
  private readonly coneToy = new Int32Array(PLACES.length);
  private readonly coneDistance = new Float64Array(PLACES.length);
  private pendingCount = 0;
  private drumMask = 0;
  private drumWindow = 0;
  private coasterX = new Float64Array(0);
  private coasterY = new Float64Array(0);
  private coasterZ = new Float64Array(0);
  private readonly nearbyTrees: Int16Array[] = [];
  private readonly nearbyTrack: Int16Array[] = [];
  private readonly coasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };

  constructor(
    private readonly world: World,
    private readonly player: PlayerState,
    private readonly emit: (event: SimEvent) => void,
  ) {
    const rng = makeRng(world.seed ^ 0x70a51);
    const variants: Partial<Record<ToyKind, number>> = {};
    for (let id = 0; id < PLACES.length; id += 1) {
      const place = PLACES[id]!;
      const variant = variants[place.kind] ?? 0;
      variants[place.kind] = variant + 1;
      const y = isFlying(place.kind) ? place.y : world.terrainHeight(place.x, place.z);
      const home = { x: place.x, y, z: place.z };
      this.states.push({
        id, kind: place.kind, variant, scale: place.scale ?? 1, home,
        pos: { ...home }, vel: { x: 0, y: 0, z: 0 }, yaw: rng() * Math.PI * 2,
        sinceWhack: Number.MAX_SAFE_INTEGER, sinceFire: Number.MAX_SAFE_INTEGER,
        hitDir: { x: 0, y: 0, z: 1 }, charge: 0,
      });
      this.phase[id] = rng() * Math.PI * 2;
    }
    this.sampleCoaster();
    for (const toy of this.states) {
      if (!isFlying(toy.kind)) {
        this.nearbyTrees.push(new Int16Array(0));
        this.nearbyTrack.push(new Int16Array(0));
        continue;
      }
      const nearby: number[] = [];
      for (let index = 0; index < world.trees.length; index += 1) {
        const tree = world.trees[index]!;
        if (Math.hypot(toy.home.x - tree.x, toy.home.z - tree.z) < 32 + tree.trunkRadius) nearby.push(index);
      }
      this.nearbyTrees.push(Int16Array.from(nearby));
      const track: number[] = [];
      for (let i = 0; i < this.coasterX.length; i += 1) {
        if (Math.hypot(toy.home.x - this.coasterX[i]!, toy.home.y - this.coasterY[i]!, toy.home.z - this.coasterZ[i]!) < 32) track.push(i);
      }
      this.nearbyTrack.push(Int16Array.from(track));
    }
  }

  step(dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    this.stepPendingFire(dt);
    this.drumWindow = Math.max(0, this.drumWindow - dt);
    if (this.drumWindow <= 0) this.drumMask = 0;
    this.resolveDrums();

    for (let id = 0; id < this.states.length; id += 1) {
      const toy = this.states[id]!;
      toy.sinceWhack = Math.min(Number.MAX_SAFE_INTEGER, toy.sinceWhack + dt);
      toy.sinceFire = Math.min(Number.MAX_SAFE_INTEGER, toy.sinceFire + dt);
      this.effectTime[id] = Math.max(0, this.effectTime[id]! - dt);
      if (this.bellDelay[id]! >= 0) {
        this.bellDelay[id] -= dt;
        if (this.bellDelay[id]! <= 0) {
          this.bellDelay[id] = -1;
          this.answerBell(toy);
        }
      }
      this.stepCharge(toy, dt);
      if (toy.kind === 'melon') this.stepMelon(toy, dt);
      else if (isFlying(toy.kind)) this.stepFlying(toy, dt);
      else if (toy.kind === 'bellflower' || toy.kind === 'jelly') this.stepGroundNudge(toy, dt);
      else {
        toy.pos.y = toy.home.y;
        toy.vel.x = 0; toy.vel.y = 0; toy.vel.z = 0;
      }
    }
  }

  private resolveDrums(): void {
    const player = this.player;
    for (let id = 0; id < 5; id += 1) {
      const drum = this.states[id]!;
      if (player.pos.y + 1.4 < drum.pos.y || player.pos.y > drum.pos.y + DRUM_HEIGHT * drum.scale - 0.05) continue;
      let dx = player.pos.x - drum.pos.x;
      let dz = player.pos.z - drum.pos.z;
      const distance = Math.hypot(dx, dz);
      const minimum = 0.45 + TOY_RADIUS.drum * drum.scale;
      if (distance >= minimum) continue;
      if (distance < 1e-6) {
        dx = -Math.sin(player.yaw);
        dz = -Math.cos(player.yaw);
      } else {
        dx /= distance;
        dz /= distance;
      }
      player.pos.x = drum.pos.x + dx * minimum;
      player.pos.z = drum.pos.z + dz * minimum;
      const inward = player.vel.x * dx + player.vel.z * dz;
      if (inward < 0) {
        player.vel.x -= inward * dx;
        player.vel.z -= inward * dz;
      }
    }
  }

  bestSwingAim(): ToyState | undefined {
    let best: ToyState | undefined;
    let bestAngle = Infinity;
    let bestDistance = Infinity;
    const fx = Math.sin(this.player.yaw);
    const fz = Math.cos(this.player.yaw);
    for (const toy of this.states) {
      const dx = toy.pos.x - this.player.pos.x;
      const dy = this.centreY(toy) - (this.player.pos.y + 0.7);
      const dz = toy.pos.z - this.player.pos.z;
      const horizontal = Math.hypot(dx, dz);
      const radius = TOY_RADIUS[toy.kind] * toy.scale;
      const distance = Math.hypot(dx, dy, dz);
      if (distance > 6 + radius || horizontal < 1e-5) continue;
      let angle = Math.acos(clamp((dx * fx + dz * fz) / horizontal, -1, 1));
      if (angle > 60 * DEG) {
        if (this.player.mode !== 'ground' || horizontal > 3.4 + radius) continue;
        angle += Math.PI;
      }
      if (angle < bestAngle - 1e-6 || Math.abs(angle - bestAngle) < 1e-6 && distance < bestDistance) {
        best = toy;
        bestAngle = angle;
        bestDistance = distance;
      }
    }
    return best;
  }

  hitSwing(swingNumber: number): boolean {
    let hit = false;
    for (const toy of this.states) {
      if (this.hitOnSwing[toy.id] === swingNumber || !this.inReach(toy)) continue;
      this.hitOnSwing[toy.id] = swingNumber;
      this.respond(toy, 'whack', 1, this.player.pos);
      hit = true;
    }
    return hit;
  }

  handleSlam(pos: Vec3, radius: number): void {
    const r2 = radius * radius;
    for (const toy of this.states) {
      const dx = toy.pos.x - pos.x;
      const dz = toy.pos.z - pos.z;
      if (dx * dx + dz * dz > r2 || Math.abs(this.centreY(toy) - pos.y) > 7) continue;
      this.respond(toy, 'whack', 1, pos);
    }
  }

  /** Queues nearest-first fire contacts so a breath ripples through the flock. */
  queueFireCone(origin: Vec3, dir: Vec3, range: number, halfAngle: number): void {
    const cos = Math.cos(halfAngle);
    let count = 0;
    for (let id = 0; id < this.states.length; id += 1) {
      const toy = this.states[id]!;
      const dx = toy.pos.x - origin.x;
      const dy = toy.pos.y - origin.y;
      const dz = toy.pos.z - origin.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance < 1e-5 || distance > range + TOY_RADIUS[toy.kind]) continue;
      if ((dx * dir.x + dy * dir.y + dz * dir.z) / distance < cos) continue;
      let slot = count;
      while (slot > 0 && distance < this.coneDistance[slot - 1]!) {
        this.coneDistance[slot] = this.coneDistance[slot - 1]!;
        this.coneToy[slot] = this.coneToy[slot - 1]!;
        slot -= 1;
      }
      this.coneDistance[slot] = distance;
      this.coneToy[slot] = id;
      count += 1;
    }
    for (let slot = 0; slot < count && this.pendingCount < this.pendingToy.length; slot += 1) {
      const pending = this.pendingCount++;
      this.pendingToy[pending] = this.coneToy[slot]!;
      this.pendingDelay[pending] = slot * 0.03;
      this.pendingX[pending] = origin.x; this.pendingY[pending] = origin.y; this.pendingZ[pending] = origin.z;
    }
  }

  /** Returns the closest toy in a fire cone, for the dragon's visible aim. */
  nearestFireToy(origin: Vec3, yaw: number, pitch: number, range: number, halfAngle: number): ToyState | undefined {
    const horizontal = Math.cos(pitch);
    const fx = Math.sin(yaw) * horizontal;
    const fy = Math.sin(pitch);
    const fz = Math.cos(yaw) * horizontal;
    const cos = Math.cos(halfAngle);
    let best: ToyState | undefined;
    let bestDistance = Infinity;
    for (let id = 0; id < this.states.length; id += 1) {
      const toy = this.states[id]!;
      const dx = toy.pos.x - origin.x;
      const dy = toy.pos.y - origin.y;
      const dz = toy.pos.z - origin.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance >= bestDistance || distance > range + TOY_RADIUS[toy.kind] || distance < 1e-5) continue;
      if ((dx * fx + dy * fy + dz * fz) / distance < cos) continue;
      best = toy;
      bestDistance = distance;
    }
    return best;
  }

  fireOne(toy: ToyState, origin: Vec3): void {
    this.respond(toy, 'fire', 1, origin);
  }

  tryBounce(oldX: number, oldY: number, oldZ: number, x: number, y: number, z: number, fallingVelocity: number): boolean {
    if (fallingVelocity >= -2) return false;
    for (const toy of this.states) {
      if (toy.kind !== 'jelly' && toy.kind !== 'drum') continue;
      const drum = toy.kind === 'drum';
      const top = toy.pos.y + (drum ? DRUM_HEIGHT : 1.05) * toy.scale;
      if (oldY < top || y > top) continue;
      const fall = oldY - y;
      const crossing = fall > 1e-8 ? clamp((oldY - top) / fall, 0, 1) : 0;
      const cx = oldX + (x - oldX) * crossing;
      const cz = oldZ + (z - oldZ) * crossing;
      const dx = cx - toy.pos.x;
      const dz = cz - toy.pos.z;
      const radius = TOY_RADIUS[toy.kind] * toy.scale + 0.3;
      if (dx * dx + dz * dz > radius * radius) continue;
      this.player.pos.x = cx; this.player.pos.y = top; this.player.pos.z = cz;
      this.player.vel.y = drum ? 14 : 21;
      this.player.mode = 'air'; this.player.modeTime = 0; this.player.pitch = 0;
      if (drum) {
        // His feet play it as well as the stick does.
        this.respond(toy, 'whack', 1, { x: cx, y: top + 1, z: cz });
        return true;
      }
      toy.charge = 1; toy.sinceWhack = 0;
      this.emitToy(toy, 'bounce', -fallingVelocity / 21, this.player.pos);
      return true;
    }
    return false;
  }

  private respond(toy: ToyState, action: 'whack' | 'fire', strength: number, source: Vec3): void {
    const dx = toy.pos.x - source.x;
    const dy = toy.pos.y - source.y;
    const dz = toy.pos.z - source.z;
    const length = Math.hypot(dx, dy, dz) || 1;
    toy.hitDir.x = dx / length; toy.hitDir.y = dy / length; toy.hitDir.z = dz / length;
    if (action === 'whack') toy.sinceWhack = 0;
    else toy.sinceFire = 0;
    this.emitToy(toy, action, strength, toy.hitDir);

    switch (toy.kind) {
      case 'drum':
        if (this.drumMask === 0) this.drumWindow = 6;
        this.drumMask |= 1 << toy.variant;
        if (this.drumMask === 0b11111) {
          this.emitToy(toy, 'finale', 1, toy.hitDir);
          this.drumMask = 0; this.drumWindow = 0;
        }
        break;
      case 'bellflower':
        for (let id = 5; id < 11; id += 1) {
          const neighbour = this.states[id]!;
          if (neighbour === toy || this.bellDelay[id]! >= 0) continue;
          if (Math.hypot(neighbour.home.x - toy.home.x, neighbour.home.z - toy.home.z) <= 5) this.bellDelay[id] = 0.12;
        }
        break;
      case 'jelly': toy.charge = 1; break;
      case 'melon': this.launchMelon(toy, action === 'whack'); break;
      case 'lantern':
        if (action === 'fire') {
          toy.charge = 1; this.effectTime[toy.id] = 40;
          let lit = 0;
          for (let id = LANTERN_START; id < LANTERN_END; id += 1) if (this.states[id]!.charge > 0) lit += 1;
          if (lit === LANTERN_END - LANTERN_START) {
            this.emitToy(toy, 'finale', 1, toy.hitDir);
            for (let id = LANTERN_START; id < LANTERN_END; id += 1) {
              this.states[id]!.charge = 0; this.effectTime[id] = 0;
            }
          }
        } else {
          toy.vel.x += toy.hitDir.x * 5; toy.vel.y += 4; toy.vel.z += toy.hitDir.z * 5;
        }
        break;
      case 'popcorn':
        if (action === 'fire') {
          toy.charge = 1; this.effectTime[toy.id] = POP_TIME; this.popIndex[toy.id] = 0;
        } else {
          toy.vel.x += toy.hitDir.x * 4; toy.vel.y += 2; toy.vel.z += toy.hitDir.z * 4;
        }
        break;
      case 'cloud':
        if (action === 'fire') { toy.charge = 1; this.effectTime[toy.id] = 12; }
        break;
      case 'puffer':
        if (action === 'whack') {
          this.effectTime[toy.id] = 2.2; this.phase[toy.id] += 0.7;
        } else {
          this.effectTime[toy.id] = 2.4;
          toy.vel.y += 5;
        }
        break;
    }
  }

  private answerBell(toy: ToyState): void {
    toy.sinceWhack = 0;
    toy.hitDir.x = 0; toy.hitDir.y = 1; toy.hitDir.z = 0;
    this.emitToy(toy, 'whack', 0.45, toy.hitDir);
  }

  private launchMelon(toy: ToyState, playerWhack: boolean): void {
    const horizontal = Math.hypot(toy.hitDir.x, toy.hitDir.z) || 1;
    const run = playerWhack ? Math.min(10, Math.hypot(this.player.vel.x, this.player.vel.z) * 0.7) : 0;
    const speed = 17 + run;
    toy.vel.x = toy.hitDir.x / horizontal * speed;
    toy.vel.y = 10 + run * 0.18;
    toy.vel.z = toy.hitDir.z / horizontal * speed;
    this.restTime[toy.id] = 0;
    this.returnTime[toy.id] = -1;
  }

  private stepCharge(toy: ToyState, dt: number): void {
    if (toy.kind === 'jelly') toy.charge = Math.max(0, toy.charge - dt / 2.5);
    else if (toy.kind === 'lantern') {
      if (toy.charge > 0 && this.effectTime[toy.id]! <= 0) toy.charge = 0;
    } else if (toy.kind === 'popcorn') {
      if (this.effectTime[toy.id]! > 0) {
        const elapsed = POP_TIME - this.effectTime[toy.id]!;
        toy.charge = clamp(this.effectTime[toy.id]! / POP_TIME, 0, 1);
        const due = Math.min(9, Math.floor(elapsed / (POP_TIME / 9)) + 1);
        while (this.popIndex[toy.id]! < due) {
          this.popIndex[toy.id] += 1;
          this.emitToy(toy, 'pop', 0.35 + this.popIndex[toy.id]! / 14, toy.hitDir);
        }
      } else {
        toy.charge = 0;
        if (toy.sinceFire >= 8 + POP_TIME) toy.sinceFire = Number.MAX_SAFE_INTEGER;
      }
    } else if (toy.kind === 'cloud') {
      if (toy.charge > 0) toy.charge = clamp(this.effectTime[toy.id]! / 12, 0, 1);
    } else if (toy.kind === 'puffer' && toy.sinceWhack < 2.2) {
      toy.charge = clamp(toy.sinceWhack / 2.2, 0, 1);
    } else if (toy.kind === 'puffer') {
      // Then it blows itself up again, puff by puff.
      toy.charge = Math.max(0, toy.charge - dt / 0.9);
    }
  }

  private stepGroundNudge(toy: ToyState, dt: number): void {
    const dx = toy.pos.x - this.player.pos.x;
    const dz = toy.pos.z - this.player.pos.z;
    const distance = Math.hypot(dx, dz);
    const minimum = TOY_RADIUS[toy.kind] * toy.scale + 0.45;
    if (distance < minimum && Math.abs(toy.pos.y - this.player.pos.y) < 2) {
      const nx = distance > 1e-5 ? dx / distance : (toy.id & 1 ? 1 : -1);
      const nz = distance > 1e-5 ? dz / distance : 0;
      const push = Math.min(2.5, (minimum - distance) * 8);
      toy.vel.x += nx * push;
      toy.vel.z += nz * push;
    }
    toy.vel.x = damp(toy.vel.x, (toy.home.x - toy.pos.x) * 3, 7, dt);
    toy.vel.z = damp(toy.vel.z, (toy.home.z - toy.pos.z) * 3, 7, dt);
    toy.pos.x += toy.vel.x * dt;
    toy.pos.z += toy.vel.z * dt;
    const fromHomeX = toy.pos.x - toy.home.x;
    const fromHomeZ = toy.pos.z - toy.home.z;
    const fromHome = Math.hypot(fromHomeX, fromHomeZ);
    if (fromHome > 0.65) {
      toy.pos.x = toy.home.x + fromHomeX / fromHome * 0.65;
      toy.pos.z = toy.home.z + fromHomeZ / fromHome * 0.65;
    }
    toy.pos.y = this.world.terrainHeight(toy.pos.x, toy.pos.z);
    if (fromHome < 0.002 && Math.hypot(toy.vel.x, toy.vel.z) < 0.01) {
      toy.pos.x = toy.home.x; toy.pos.y = toy.home.y; toy.pos.z = toy.home.z;
      toy.vel.x = 0; toy.vel.z = 0;
    }
  }

  private stepMelon(toy: ToyState, dt: number): void {
    const id = toy.id;
    if (this.returnTime[id]! >= 0) {
      this.returnTime[id] += dt;
      const duration = this.returnDuration[id]!;
      const t = clamp(this.returnTime[id]! / duration, 0, 1);
      const eased = t * t * (3 - 2 * t);
      toy.pos.x = this.returnFromX[id]! + (toy.home.x - this.returnFromX[id]!) * eased;
      toy.pos.z = this.returnFromZ[id]! + (toy.home.z - this.returnFromZ[id]!) * eased;
      toy.pos.y = this.returnFromY[id]! + (toy.home.y - this.returnFromY[id]!) * eased + Math.sin(t * Math.PI) * this.returnArc[id]!;
      toy.vel.x = (toy.home.x - this.returnFromX[id]!) / duration;
      toy.vel.y = Math.cos(t * Math.PI) * this.returnArc[id]! * Math.PI / duration;
      toy.vel.z = (toy.home.z - this.returnFromZ[id]!) / duration;
      if (t >= 1) {
        toy.pos.x = toy.home.x; toy.pos.y = toy.home.y; toy.pos.z = toy.home.z;
        toy.vel.x = 0; toy.vel.y = 0; toy.vel.z = 0; this.returnTime[id] = -1; this.restTime[id] = 0;
      }
      return;
    }

    if (Math.hypot(toy.vel.x, toy.vel.y, toy.vel.z) < 0.01
      && Math.hypot(toy.pos.x - toy.home.x, toy.pos.y - toy.home.y, toy.pos.z - toy.home.z) < 0.05) {
      this.restTime[id] = 0;
      return;
    }
    const movingHorizontally = Math.hypot(toy.vel.x, toy.vel.z) > 0.05;
    const oldX = toy.pos.x;
    const oldZ = toy.pos.z;
    toy.vel.y -= GRAVITY * dt;
    toy.pos.x += toy.vel.x * dt;
    toy.pos.y += toy.vel.y * dt;
    toy.pos.z += toy.vel.z * dt;
    const radius = TOY_RADIUS.melon * toy.scale;
    if (movingHorizontally) {
      for (const tree of this.world.trees) {
        if (toy.pos.y > tree.y + tree.trunkHeight + radius) continue;
        const dx = toy.pos.x - tree.x;
        const dz = toy.pos.z - tree.z;
        const distance = Math.hypot(dx, dz);
        const minimum = radius + tree.trunkRadius;
        if (distance >= minimum || distance < 1e-6) continue;
        const nx = dx / distance; const nz = dz / distance;
        toy.pos.x = tree.x + nx * minimum; toy.pos.z = tree.z + nz * minimum;
        const into = toy.vel.x * nx + toy.vel.z * nz;
        if (into < 0) { toy.vel.x -= into * 1.55 * nx; toy.vel.z -= into * 1.55 * nz; }
      }
    }
    const ground = this.world.groundHeight(toy.pos.x, toy.pos.y + radius * 2 + 0.5, toy.pos.z);
    if (Number.isFinite(ground) && toy.pos.y <= ground && toy.vel.y < 0) {
      const impact = -toy.vel.y;
      toy.pos.y = ground;
      if (impact > 1.2) {
        toy.vel.y = impact * 0.53;
        toy.vel.x *= 0.82; toy.vel.z *= 0.82;
        this.emitToy(toy, 'bounce', clamp(impact / 16, 0.12, 1), toy.hitDir);
      } else {
        toy.vel.y = 0;
        const drag = Math.exp(-2.4 * dt);
        toy.vel.x *= drag; toy.vel.z *= drag;
      }
    }
    toy.yaw += Math.hypot(toy.vel.x, toy.vel.z) * dt / Math.max(0.4, radius);
    if (Math.hypot(toy.vel.x, toy.vel.y, toy.vel.z) < 0.45 && Number.isFinite(ground)) this.restTime[id] += dt;
    else this.restTime[id] = 0;
    const leftLand = Math.hypot(toy.pos.x, toy.pos.z) > this.world.radius - 1 || !Number.isFinite(ground)
      || this.world.terrainHeight(toy.pos.x, toy.pos.z) < -8;
    if (leftLand || this.restTime[id]! >= 9 || !Number.isFinite(toy.pos.x + toy.pos.y + toy.pos.z)) this.beginMelonReturn(toy, oldX, oldZ);
  }

  private beginMelonReturn(toy: ToyState, safeX: number, safeZ: number): void {
    if (!Number.isFinite(toy.pos.x + toy.pos.y + toy.pos.z)) {
      toy.pos.x = safeX; toy.pos.y = this.world.terrainHeight(safeX, safeZ); toy.pos.z = safeZ;
    }
    this.returnFromX[toy.id] = toy.pos.x; this.returnFromY[toy.id] = toy.pos.y; this.returnFromZ[toy.id] = toy.pos.z;
    const distance = Math.hypot(toy.home.x - toy.pos.x, toy.home.z - toy.pos.z);
    this.returnDuration[toy.id] = clamp(distance / 24, MELON_RETURN_TIME, 6);
    this.returnArc[toy.id] = clamp(distance * 0.08, 4, 12);
    this.returnTime[toy.id] = 0;
    this.restTime[toy.id] = 0;
  }

  private stepFlying(toy: ToyState, dt: number): void {
    const id = toy.id;
    const time = toy.sinceWhack < toy.sinceFire ? toy.sinceWhack : toy.sinceFire;
    this.phase[id] += dt * (0.22 + (id % 5) * 0.018);
    let orbit = 2.2 + (id % 3) * 0.55;
    let tx = toy.home.x + Math.sin(this.phase[id]!) * orbit;
    let ty = toy.home.y + Math.sin(this.phase[id]! * 1.7 + id) * 1.1;
    let tz = toy.home.z + Math.cos(this.phase[id]! * 0.83) * orbit;
    const pufferFire = toy.kind === 'puffer' && toy.sinceFire < 2.4;
    let fireRiseVelocity = 0;
    if (pufferFire) {
      const u = toy.sinceFire / 2.4;
      ty += Math.sin(u * Math.PI) * 5;
      fireRiseVelocity = Math.cos(u * Math.PI) * 5 * Math.PI / 2.4;
    }

    if (toy.kind === 'puffer' && toy.sinceWhack < 2.2) {
      const left = 1 - toy.sinceWhack / 2.2;
      const angle = this.phase[id]! * 10 + toy.sinceWhack * 13;
      const speed = 2 + 18 * left * left;
      toy.vel.x = Math.sin(angle) * speed;
      toy.vel.z = Math.cos(angle * 0.91) * speed;
      toy.vel.y = Math.sin(angle * 1.7) * speed * 0.42;
      this.avoidFlying(toy, toy.pos.x, toy.pos.y, toy.pos.z);
      toy.vel.x += (this.avoidX - toy.pos.x) * 5 * dt;
      toy.vel.y += (this.avoidY - toy.pos.y) * 5 * dt;
      toy.vel.z += (this.avoidZ - toy.pos.z) * 5 * dt;
    } else {
      if (toy.kind === 'popcorn' && this.effectTime[id]! > 0) {
        const elapsed = POP_TIME - this.effectTime[id]!;
        const push = elapsed < 0.42 ? 15 * (1 - elapsed / 0.42) : 0;
        toy.vel.x += toy.hitDir.x * push * dt;
        toy.vel.y += (3 + push * 0.25) * dt;
        toy.vel.z += toy.hitDir.z * push * dt;
        orbit += 1.5;
      }
      this.avoidFlying(toy, tx, ty, tz);
      tx = this.avoidX; ty = this.avoidY; tz = this.avoidZ;
      const rate = toy.kind === 'popcorn' && time < 1.4 ? 1.1 : 2.4;
      toy.vel.x = damp(toy.vel.x, (tx - toy.pos.x) * 0.8, rate, dt);
      toy.vel.y = damp(toy.vel.y, (ty - toy.pos.y) * 0.8 + fireRiseVelocity, pufferFire ? 6 : rate, dt);
      toy.vel.z = damp(toy.vel.z, (tz - toy.pos.z) * 0.8, rate, dt);
    }
    const maximum = toy.kind === 'puffer' && toy.sinceWhack < 2.2 ? 20 : 8;
    const speed = Math.hypot(toy.vel.x, toy.vel.y, toy.vel.z);
    if (speed > maximum) {
      const scale = maximum / speed;
      toy.vel.x *= scale; toy.vel.y *= scale; toy.vel.z *= scale;
    }
    toy.pos.x += toy.vel.x * dt; toy.pos.y += toy.vel.y * dt; toy.pos.z += toy.vel.z * dt;
    toy.yaw += (0.25 + Math.hypot(toy.vel.x, toy.vel.z) * 0.12) * dt;
  }

  private avoidX = 0;
  private avoidY = 0;
  private avoidZ = 0;

  private avoidFlying(toy: ToyState, tx: number, ty: number, tz: number): void {
    const clearance = TOY_RADIUS[toy.kind] + 4;
    let ax = 0; let ay = 0; let az = 0;
    const floor = this.world.terrainHeight(toy.pos.x, toy.pos.z) + clearance + 1;
    if (toy.pos.y < floor) ay += floor - toy.pos.y;
    const trees = this.nearbyTrees[toy.id]!;
    for (let i = 0; i < trees.length; i += 1) {
      const tree = this.world.trees[trees[i]!]!;
      if (toy.pos.y > tree.y + tree.trunkHeight + clearance || toy.pos.y < tree.y - clearance) continue;
      const dx = toy.pos.x - tree.x; const dz = toy.pos.z - tree.z;
      const distance = Math.hypot(dx, dz); const minimum = clearance + tree.trunkRadius + 1;
      if (distance >= minimum || distance < 1e-5) continue;
      const push = minimum - distance; ax += dx / distance * push; az += dz / distance * push;
    }
    for (const island of this.world.islands) {
      const dx = toy.pos.x - island.x; const dz = toy.pos.z - island.z;
      const distance = Math.hypot(dx, dz); const minimum = island.radius + clearance + 1;
      if (distance >= minimum || toy.pos.y > island.y + clearance || toy.pos.y < island.y - island.depth - clearance) continue;
      if (distance > 1e-5) { ax += dx / distance * (minimum - distance); az += dz / distance * (minimum - distance); }
      else ay += clearance;
    }
    const track = this.nearbyTrack[toy.id]!;
    for (let n = 0; n < track.length; n += 1) {
      const i = track[n]!;
      const dx = toy.pos.x - this.coasterX[i]!; const dy = toy.pos.y - this.coasterY[i]!; const dz = toy.pos.z - this.coasterZ[i]!;
      const distance = Math.hypot(dx, dy, dz);
      if (distance >= clearance + 1 || distance < 1e-5) continue;
      const push = clearance + 1 - distance; ax += dx / distance * push; ay += dy / distance * push; az += dz / distance * push;
    }
    for (let id = FLYING_START; id < this.states.length; id += 1) {
      const other = this.states[id]!;
      if (other === toy) continue;
      const dx = toy.pos.x - other.pos.x; const dy = toy.pos.y - other.pos.y; const dz = toy.pos.z - other.pos.z;
      const distance = Math.hypot(dx, dy, dz);
      const minimum = TOY_RADIUS[toy.kind] + TOY_RADIUS[other.kind] + 1;
      if (distance >= minimum || distance < 1e-5) continue;
      const push = minimum - distance; ax += dx / distance * push; ay += dy / distance * push; az += dz / distance * push;
    }
    this.avoidX = tx + ax * 2.2; this.avoidY = ty + ay * 2.2; this.avoidZ = tz + az * 2.2;
  }

  private sampleCoaster(): void {
    if (this.coasterX.length > 0 || this.world.coaster.length <= 0) return;
    const count = Math.max(2, Math.ceil(this.world.coaster.length / 8) + 1);
    this.coasterX = new Float64Array(count); this.coasterY = new Float64Array(count); this.coasterZ = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      this.world.coaster.sample(this.world.coaster.length * i / (count - 1), this.coasterSample);
      this.coasterX[i] = this.coasterSample.pos.x; this.coasterY[i] = this.coasterSample.pos.y; this.coasterZ[i] = this.coasterSample.pos.z;
    }
    // The last lantern belongs beside the gate, while keeping the promised ribbon clearance.
    const lantern = this.states[LANTERN_END - 1]!;
    this.world.coaster.sample(0, this.coasterSample);
    lantern.home.x = this.coasterSample.pos.x - Math.cos(this.coasterSample.yaw) * 6;
    lantern.home.y = this.coasterSample.pos.y + 3;
    lantern.home.z = this.coasterSample.pos.z + Math.sin(this.coasterSample.yaw) * 6;
    lantern.pos.x = lantern.home.x; lantern.pos.y = lantern.home.y; lantern.pos.z = lantern.home.z;
    for (let id = FLYING_START; id < this.states.length; id += 1) {
      const toy = this.states[id]!;
      let nearest = -1;
      let nearestDistance = Infinity;
      for (let i = 0; i < this.coasterX.length; i += 1) {
        const distance = Math.hypot(toy.home.x - this.coasterX[i]!, toy.home.y - this.coasterY[i]!, toy.home.z - this.coasterZ[i]!);
        if (distance < nearestDistance) { nearest = i; nearestDistance = distance; }
      }
      const clearance = TOY_RADIUS[toy.kind] + 4.5;
      if (nearest < 0 || nearestDistance >= clearance) continue;
      let dx = toy.home.x - this.coasterX[nearest]!;
      let dy = toy.home.y - this.coasterY[nearest]!;
      let dz = toy.home.z - this.coasterZ[nearest]!;
      const length = Math.hypot(dx, dy, dz);
      if (length < 1e-5) { dx = 0; dy = 1; dz = 0; }
      const scale = (clearance - nearestDistance) / Math.max(length, 1);
      toy.home.x += dx * scale; toy.home.y += dy * scale; toy.home.z += dz * scale;
      toy.pos.x = toy.home.x; toy.pos.y = toy.home.y; toy.pos.z = toy.home.z;
    }
  }

  private stepPendingFire(dt: number): void {
    let write = 0;
    for (let read = 0; read < this.pendingCount; read += 1) {
      const delay = this.pendingDelay[read]! - dt;
      if (delay <= 0) {
        const toy = this.states[this.pendingToy[read]!]!;
        this.fireSource.x = this.pendingX[read]!; this.fireSource.y = this.pendingY[read]!; this.fireSource.z = this.pendingZ[read]!;
        this.respond(toy, 'fire', 1, this.fireSource);
      } else {
        this.pendingToy[write] = this.pendingToy[read]!; this.pendingDelay[write] = delay;
        this.pendingX[write] = this.pendingX[read]!; this.pendingY[write] = this.pendingY[read]!; this.pendingZ[write] = this.pendingZ[read]!;
        write += 1;
      }
    }
    this.pendingCount = write;
  }

  private readonly fireSource: Vec3 = { x: 0, y: 0, z: 0 };

  private inReach(toy: ToyState): boolean {
    const dx = toy.pos.x - this.player.pos.x;
    const dy = this.centreY(toy) - (this.player.pos.y + 0.7);
    const dz = toy.pos.z - this.player.pos.z;
    const radius = TOY_RADIUS[toy.kind] * toy.scale;
    if (this.player.mode === 'air' || this.player.mode === 'glide') {
      const reach = 4.2 + radius;
      return dx * dx + dy * dy + dz * dz <= reach * reach;
    }
    const horizontal = Math.hypot(dx, dz);
    if (horizontal > 3.4 + radius || Math.abs(dy) > 3) return false;
    if (horizontal < 1e-5 || Math.hypot(this.player.vel.x, this.player.vel.z) > 5) return true;
    const dot = clamp((dx * Math.sin(this.player.yaw) + dz * Math.cos(this.player.yaw)) / horizontal, -1, 1);
    return Math.acos(dot) <= 75 * DEG;
  }

  private centreY(toy: ToyState): number {
    if (isFlying(toy.kind)) return toy.pos.y;
    if (toy.kind === 'melon') return toy.pos.y + TOY_RADIUS.melon * toy.scale;
    if (toy.kind === 'drum') return toy.pos.y + 0.75 * toy.scale;
    if (toy.kind === 'bellflower') return toy.pos.y + 0.8 * toy.scale;
    return toy.pos.y + 0.55 * toy.scale;
  }

  private emitToy(toy: ToyState, action: 'whack' | 'fire' | 'bounce' | 'pop' | 'finale', strength: number, dir: Vec3): void {
    this.emit({
      type: 'toy', action, kind: toy.kind, variant: toy.variant, pos: copyPosition(toy.pos),
      dir: { x: dir.x, y: dir.y, z: dir.z }, id: toy.id, strength: Number.isFinite(strength) ? clamp(strength, 0, 1) : 0,
    });
  }
}

/** Useful to rendering previews that only need the fixed initial states. */
export function createToys(world: World, player: PlayerState, emit: (event: SimEvent) => void): Toys {
  return new Toys(world, player, emit);
}
