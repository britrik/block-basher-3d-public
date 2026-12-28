import { clamp, damp, dampAngle, lerp, makeRng, wrapAngle } from '../core/math';
import type { Combat } from './combat';
import type { PlayerFriendInteractions } from './player';
import { DRAGON_SADDLE_OFFSET } from './ride';
import { ScenerySolids } from './solids';
import type { Toys } from './toys';
import type { FriendKind, FriendState, InputFrame, PlayerState, SimEvent, TargetState, ToyState, Vec3, World } from './types';

const DEG = Math.PI / 180;
/** How close to a dragon on the ground a jump climbs on, metres. The picture hint uses it too. */
export const MOUNT_RANGE = 5;
/** Seconds a dragon keeps company in the air before it flies home; waiting on the ground does not count. */
const ESCORT_TIME = 45;
/** A landing dragon settles this far from the player, and starts down from this far off, metres. */
const LAND_GAP = 3.6;
const LAND_FROM = 7;
/** Places to try round the player, radians from straight ahead, on the dragon's own side first. */
const LAND_ANGLES = [1.05, -1.05, 0.6, -0.6, 1.6, -1.6, 2.3, -2.3] as const;
const TRAIL_SPACING = 0.4;
const TRAIL_CAPACITY = 1024;
const BODY_RADIUS = [0.75, 0.8, 1.5] as const;
const BACK_HEIGHT = [1.05, 1.2, 1.9] as const;

function kindIndex(kind: FriendKind): 0 | 1 | 2 {
  return kind === 'capybara' ? 0 : kind === 'leopard' ? 1 : 2;
}

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

/** Fixed-step animal behaviour, parade trail, invitations, pounces and dragon mounting. */
export class Friends implements PlayerFriendInteractions {
  readonly states: FriendState[] = [];
  private readonly homeX = new Float64Array(10);
  private readonly homeY = new Float64Array(10);
  private readonly homeZ = new Float64Array(10);
  private readonly activeTime = new Float64Array(10);
  private readonly waitTime = new Float64Array(10);
  private readonly actionClock = new Float64Array(10);
  private readonly idleSit = new Float64Array(10);
  private readonly idleTargetX = new Float64Array(10);
  private readonly idleTargetZ = new Float64Array(10);
  private readonly idleWalking = new Uint8Array(10);
  private readonly returningHome = new Uint8Array(10);
  private readonly stuckTime = new Float64Array(10);
  private readonly lastX = new Float64Array(10);
  private readonly lastZ = new Float64Array(10);
  private readonly hitOnSwing = new Int32Array(10).fill(-1);
  private readonly pounceTarget = new Int32Array(10).fill(-1);
  private readonly pounceStartX = new Float64Array(10);
  private readonly pounceStartY = new Float64Array(10);
  private readonly pounceStartZ = new Float64Array(10);
  private readonly hopTime = new Float64Array(10);
  private readonly hopDuration = new Float64Array(10);
  private readonly hopStartX = new Float64Array(10);
  private readonly hopStartY = new Float64Array(10);
  private readonly hopStartZ = new Float64Array(10);
  private readonly hopEndX = new Float64Array(10);
  private readonly hopEndY = new Float64Array(10);
  private readonly hopEndZ = new Float64Array(10);
  private readonly dismountCooldown = new Float64Array(10);
  /** Touchdown in progress: seconds into it, or -1. Start position and velocity, end place and yaw. */
  private readonly landTime = new Float64Array(10).fill(-1);
  private readonly landDuration = new Float64Array(10);
  private readonly landFrom = Array.from({ length: 10 }, () => new Float64Array(6));
  private readonly landTo = Array.from({ length: 10 }, () => new Float64Array(4));
  private readonly landHome = new Uint8Array(10);
  /** How long the player has stood about on the ground, seconds. */
  private standing = 0;
  private readonly trailX = new Float64Array(TRAIL_CAPACITY);
  private readonly trailY = new Float64Array(TRAIL_CAPACITY);
  private readonly trailZ = new Float64Array(TRAIL_CAPACITY);
  private trailHead = 0;
  private trailCount = 1;
  private mountId = -1;
  private mountTime = 0;
  private mountStartX = 0;
  private mountStartY = 0;
  private mountStartZ = 0;
  private jumpWasHeld = false;
  private readonly rng: () => number;
  private herdYaw = 0;
  private readonly normal: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly aim: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly fireDirection: Vec3 = { x: 0, y: 0, z: 1 };
  private toys: Toys | undefined;

  constructor(
    private readonly world: World,
    private readonly player: PlayerState,
    private readonly targets: TargetState[],
    private readonly combat: Combat,
    private readonly solids: ScenerySolids,
    private readonly emit: (event: SimEvent) => void,
  ) {
    const rng = this.rng = makeRng(world.seed ^ 0x46f13d);
    const homes = [
      [7, 17], [-9, 14], [12, 24], [15, 78], [20, 82],
      [30, 24], [-8, 119], [38, 62], [-15, 27], [22, 120],
    ] as const;
    const kinds: FriendKind[] = [
      'capybara', 'capybara', 'capybara', 'capybara', 'capybara',
      'leopard', 'leopard', 'leopard', 'dragon', 'dragon',
    ];
    const scales = [0.65, 0.9, 1.02, 1.14, 1.25, 1, 1.05, 1.1, 1, 1];
    for (let id = 0; id < 10; id += 1) {
      const home = homes[id]!;
      const clear = this.findClear(home[0], home[1], id);
      const kind = kinds[id]!;
      const state: FriendState = {
        id, kind, variant: kind === 'capybara' ? id : kind === 'leopard' ? id - 5 : id - 8,
        scale: scales[id]!, pos: { x: clear.x, y: clear.y, z: clear.z }, vel: { x: 0, y: 0, z: 0 },
        yaw: rng() * Math.PI * 2, pitch: 0, bank: 0, mode: 'idle', modeTime: 0, speed: 0,
        sinceBop: Number.MAX_SAFE_INTEGER, bopDir: { x: 0, y: 0, z: 1 }, sinceFire: Number.MAX_SAFE_INTEGER,
      };
      this.states.push(state);
      this.homeX[id] = clear.x;
      this.homeY[id] = clear.y;
      this.homeZ[id] = clear.z;
      this.idleTargetX[id] = clear.x;
      this.idleTargetZ[id] = clear.z;
      this.idleSit[id] = kind === 'leopard' ? 7 + rng() * 5 : 4 + rng() * 5;
      this.lastX[id] = clear.x;
      this.lastZ[id] = clear.z;
    }
    this.trailX[0] = player.pos.x;
    this.trailY[0] = player.pos.y;
    this.trailZ[0] = player.pos.z;
  }

  setToys(toys: Toys): void {
    this.toys = toys;
  }

  private findClear(x: number, z: number, friendId: number): Vec3 {
    const radius = BODY_RADIUS[friendId < 5 ? 0 : friendId < 8 ? 1 : 2] * (friendId === 0 ? 0.65 : 1);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const ring = attempt === 0 ? 0 : 0.55 + Math.floor((attempt - 1) / 12) * 0.65;
      const angle = attempt * 2.399963229728653;
      const px = x + Math.cos(angle) * ring;
      const pz = z + Math.sin(angle) * ring;
      const referenceY = friendId === 7 ? 200 : this.world.terrainHeight(px, pz) + 3;
      const py = this.world.groundHeight(px, referenceY, pz);
      if (!Number.isFinite(py) || Math.hypot(px, pz) > this.world.radius - 1) continue;
      if (!this.solids.isCircleClear(px, py, pz, radius, 2.5)) continue;
      let clear = true;
      for (const target of this.targets) {
        if (target.def.kind === 'floater') continue;
        if (Math.hypot(px - target.def.pos.x, pz - target.def.pos.z) < radius + target.def.radius + 0.4) {
          clear = false;
          break;
        }
      }
      if (clear) return { x: px, y: py, z: pz };
    }
    const referenceY = friendId === 7 ? 200 : this.world.terrainHeight(x, z) + 3;
    return { x, y: this.world.groundHeight(x, referenceY, z), z };
  }

  private groundAt(x: number, currentY: number, z: number, stepAllowance = 0.45): number {
    return this.world.groundHeight(x, currentY + stepAllowance - 0.35, z);
  }

  step(input: InputFrame, dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    dt = Math.min(dt, 0.1);
    this.recordTrail();
    if (this.player.mode === 'ground' && this.player.speed > 1) {
      this.herdYaw = dampAngle(this.herdYaw, Math.atan2(this.player.vel.x, this.player.vel.z), 2.2, dt);
    }
    this.standing = this.player.mode === 'ground' && this.player.speed < 3 ? this.standing + dt : 0;
    const mounting = this.stepMountHop(dt);
    const jumpPressed = input.jump && !this.jumpWasHeld;
    let capRank = 0;

    for (const friend of this.states) {
      const id = friend.id;
      friend.modeTime += dt;
      friend.sinceBop = Math.min(Number.MAX_SAFE_INTEGER, friend.sinceBop + dt);
      friend.sinceFire = Math.min(Number.MAX_SAFE_INTEGER, friend.sinceFire + dt);
      this.dismountCooldown[id] = Math.max(0, this.dismountCooldown[id]! - dt);
      if (friend.mode === 'ridden' && this.player.riding !== id) {
        friend.mode = 'fly';
        friend.modeTime = 0;
        this.activeTime[id] = ESCORT_TIME;
        this.landTime[id] = -1;
        this.dismountCooldown[id] = 0.8;
      }
      if (friend.mode === 'ridden') {
        this.copyRiddenDragon(friend);
        continue;
      }
      if (this.stepHop(friend, dt)) continue;

      if (friend.kind === 'capybara') {
        if (friend.mode === 'follow') {
          this.stepCapybaraFollow(friend, capRank, dt);
          capRank += 1;
        } else if (friend.mode === 'wait') {
          this.stepCapybaraWait(friend, dt);
        } else {
          this.stepIdle(friend, 5, 1.2, dt);
        }
      } else if (friend.kind === 'leopard') {
        this.stepLeopard(friend, dt);
      } else {
        this.stepDragon(friend, dt);
      }
      this.nudgeFromPlayer(friend);
    }

    this.separateFriends();
    if (!mounting) this.tryMount(jumpPressed);
    this.jumpWasHeld = input.jump;
  }

  private recordTrail(): void {
    let last = this.trailHead;
    let lx = this.trailX[last]!;
    let ly = this.trailY[last]!;
    let lz = this.trailZ[last]!;
    let dx = this.player.pos.x - lx;
    let dz = this.player.pos.z - lz;
    let distance = Math.hypot(dx, dz);
    while (distance >= TRAIL_SPACING) {
      const t = TRAIL_SPACING / distance;
      lx += dx * t;
      ly += (this.player.pos.y - ly) * t;
      lz += dz * t;
      this.trailHead = (this.trailHead + 1) % TRAIL_CAPACITY;
      this.trailX[this.trailHead] = lx;
      this.trailY[this.trailHead] = ly;
      this.trailZ[this.trailHead] = lz;
      this.trailCount = Math.min(TRAIL_CAPACITY, this.trailCount + 1);
      last = this.trailHead;
      dx = this.player.pos.x - this.trailX[last]!;
      dz = this.player.pos.z - this.trailZ[last]!;
      distance = Math.hypot(dx, dz);
    }
  }

  private trailPoint(distanceBehind: number): void {
    const available = (this.trailCount - 1) * TRAIL_SPACING;
    if (distanceBehind > available + 0.01) {
      this.aim.x = this.player.pos.x - Math.sin(this.player.yaw) * distanceBehind;
      this.aim.y = this.player.pos.y;
      this.aim.z = this.player.pos.z - Math.cos(this.player.yaw) * distanceBehind;
      return;
    }
    const offset = Math.min(this.trailCount - 1, Math.round(distanceBehind / TRAIL_SPACING));
    const index = (this.trailHead - offset + TRAIL_CAPACITY) % TRAIL_CAPACITY;
    this.aim.x = this.trailX[index]!;
    this.aim.y = this.trailY[index]!;
    this.aim.z = this.trailZ[index]!;
  }

  /**
   * A follower's place beside the player: out wide in pairs, just ahead, where the camera sees them
   * and the stick does not reach them by accident. The herd's heading lags so that turns sweep it round.
   */
  private herdPoint(rank: number): void {
    const side = (rank & 1) === 0 ? 1 : -1;
    const row = rank >> 1;
    const across = side * (4.5 + row * 0.9);
    const ahead = 0.8 + row * 2.1;
    const sin = Math.sin(this.herdYaw);
    const cos = Math.cos(this.herdYaw);
    this.aim.x = this.player.pos.x - cos * across + sin * ahead;
    this.aim.y = this.player.pos.y;
    this.aim.z = this.player.pos.z + sin * across + cos * ahead;
  }

  private stepCapybaraFollow(friend: FriendState, rank: number, dt: number): void {
    if (this.player.mode !== 'ground') {
      this.waitTime[friend.id] += dt;
      if (this.waitTime[friend.id]! > 0.6) {
        friend.mode = 'wait';
        friend.modeTime = 0;
        friend.speed = 0;
        friend.vel.x = 0;
        friend.vel.z = 0;
      }
      return;
    }
    this.waitTime[friend.id] = 0;
    this.herdPoint(rank);
    let distance = Math.hypot(this.aim.x - friend.pos.x, this.aim.z - friend.pos.z);
    if (distance > 45) {
      this.placeForCatchup(friend);
      this.herdPoint(rank);
      distance = Math.hypot(this.aim.x - friend.pos.x, this.aim.z - friend.pos.z);
      this.beginHopTo(friend, this.aim.x, this.aim.y, this.aim.z, Math.min(45, distance));
      return;
    }
    if (this.stuckTime[friend.id]! > 2) {
      // A cliff takes one great leap; short hops would leave him clinging halfway.
      const leap = this.aim.y - friend.pos.y > 5 ? 45 : 14;
      this.beginHopTo(friend, this.aim.x, this.aim.y, this.aim.z, Math.min(leap, distance));
      return;
    }
    if (distance < 0.12) {
      friend.speed = 0;
      friend.vel.x = 0;
      friend.vel.z = 0;
      this.actionClock[friend.id] += dt;
      if (this.actionClock[friend.id]! >= 0.8) {
        friend.yaw = dampAngle(friend.yaw, Math.atan2(this.player.pos.x - friend.pos.x, this.player.pos.z - friend.pos.z), 8, dt);
      }
      return;
    }
    this.actionClock[friend.id] = 0;
    const playerCap = Math.max(11, Math.hypot(this.player.vel.x, this.player.vel.z));
    const desired = Math.min(playerCap * 1.25, distance * 3);
    this.moveGround(friend, this.aim.x, this.aim.z, desired, dt);
    this.updateStuck(friend, distance, dt);
  }

  /** Moves a far-off follower to just behind the camera, only when neither place can be seen. */
  private placeForCatchup(friend: FriendState): void {
    const sin = Math.sin(this.player.yaw);
    const cos = Math.cos(this.player.yaw);
    const ahead = (friend.pos.x - this.player.pos.x) * sin + (friend.pos.z - this.player.pos.z) * cos;
    const away = Math.hypot(friend.pos.x - this.player.pos.x, friend.pos.z - this.player.pos.z);
    if (ahead > -10 && away < 90) return;
    this.trailPoint(30);
    if ((this.aim.x - this.player.pos.x) * sin + (this.aim.z - this.player.pos.z) * cos > -14) {
      this.aim.x = this.player.pos.x - Math.sin(this.player.yaw) * 30;
      this.aim.z = this.player.pos.z - Math.cos(this.player.yaw) * 30;
      this.aim.y = this.groundAt(this.aim.x, this.player.pos.y, this.aim.z, 1);
    }
    const ground = this.groundAt(this.aim.x, this.aim.y, this.aim.z, 1);
    if (!Number.isFinite(ground)) return;
    friend.pos.x = this.aim.x;
    friend.pos.y = ground;
    friend.pos.z = this.aim.z;
    friend.speed = 0;
    friend.vel.x = 0;
    friend.vel.z = 0;
  }

  private stepCapybaraWait(friend: FriendState, dt: number): void {
    friend.speed = damp(friend.speed, 0, 8, dt);
    friend.vel.x = 0;
    friend.vel.z = 0;
    friend.yaw = dampAngle(friend.yaw, Math.atan2(this.player.pos.x - friend.pos.x, this.player.pos.z - friend.pos.z), 4, dt);
    if (this.player.mode !== 'ground') return;
    const distance = Math.hypot(this.player.pos.x - friend.pos.x, this.player.pos.z - friend.pos.z);
    if (distance <= 60) {
      friend.mode = 'follow';
      friend.modeTime = 0;
      this.waitTime[friend.id] = 0;
    } else {
      this.waitTime[friend.id] += dt;
      if (this.waitTime[friend.id]! >= 8) this.leave(friend);
    }
  }

  private stepLeopard(friend: FriendState, dt: number): void {
    const id = friend.id;
    if (friend.mode === 'pounce') {
      const t = clamp(friend.modeTime / 0.45, 0, 1);
      const target = this.targets[this.pounceTarget[id]!];
      const tx = target?.def.pos.x ?? this.pounceStartX[id]!;
      const tz = target?.def.pos.z ?? this.pounceStartZ[id]!;
      const ty = target?.def.pos.y ?? this.pounceStartY[id]!;
      friend.pos.x = lerp(this.pounceStartX[id]!, tx, t);
      friend.pos.z = lerp(this.pounceStartZ[id]!, tz, t);
      friend.pos.y = lerp(this.pounceStartY[id]!, ty, t) + Math.sin(t * Math.PI) * 2.2;
      // From where he sprang, because at the end he is on the target and has no direction to it.
      const alongX = tx - this.pounceStartX[id]!;
      const alongZ = tz - this.pounceStartZ[id]!;
      if (Math.hypot(alongX, alongZ) > 1e-3) friend.yaw = Math.atan2(alongX, alongZ);
      if (t >= 1) {
        const ground = this.groundAt(friend.pos.x, friend.pos.y, friend.pos.z, 1);
        if (Number.isFinite(ground)) friend.pos.y = ground;
        if (target?.alive) this.combat.friendStrike(target, friend.pos);
        friend.mode = 'follow';
        friend.modeTime = 0;
        this.actionClock[id] = 0;
        this.emit({ type: 'friend', action: 'arrive', pos: copyPosition(friend.pos), id, kind: friend.kind });
      }
      return;
    }
    if (friend.mode === 'follow') {
      this.activeTime[id] -= dt;
      this.actionClock[id] += dt;
      if (this.activeTime[id]! <= 0) {
        this.leave(friend);
        return;
      }
      if (this.player.mode === 'ground' && this.actionClock[id]! >= 1.6 && this.beginPounce(friend)) return;
      const side = ((id - 5) & 1) === 0 ? 1 : -1;
      const rightX = -Math.cos(this.player.yaw);
      const rightZ = Math.sin(this.player.yaw);
      const tx = this.player.pos.x + rightX * side * 5.4 + Math.sin(this.player.yaw) * 3.4;
      const tz = this.player.pos.z + rightZ * side * 5.4 + Math.cos(this.player.yaw) * 3.4;
      let distance = Math.hypot(tx - friend.pos.x, tz - friend.pos.z);
      if (distance > 45) {
        this.placeForCatchup(friend);
        distance = Math.hypot(tx - friend.pos.x, tz - friend.pos.z);
      }
      if (this.stuckTime[id]! > 2) this.beginHopTo(friend, tx, this.player.pos.y, tz, Math.min(this.player.pos.y - friend.pos.y > 5 ? 45 : 14, distance));
      else {
        this.moveGround(friend, tx, tz, Math.min(18, Math.max(5, distance * 4)), dt);
        this.updateStuck(friend, distance, dt);
      }
      return;
    }
    this.stepIdle(friend, 6, 2.2, dt);
  }

  private beginPounce(friend: FriendState): boolean {
    let best = -1;
    let bestDistance = Infinity;
    for (let index = 0; index < this.targets.length; index += 1) {
      const target = this.targets[index]!;
      if (!target.alive || target.def.kind === 'gong' || target.def.kind === 'floater') continue;
      const fromFriend = Math.hypot(target.def.pos.x - friend.pos.x, target.def.pos.z - friend.pos.z);
      const fromPlayer = Math.hypot(target.def.pos.x - this.player.pos.x, target.def.pos.z - this.player.pos.z);
      if (fromFriend > 10 || fromPlayer > 18 || Math.abs(target.def.pos.y - friend.pos.y) > 5) continue;
      if (fromFriend < bestDistance) {
        best = index;
        bestDistance = fromFriend;
      }
    }
    if (best < 0) return false;
    const id = friend.id;
    friend.mode = 'pounce';
    friend.modeTime = 0;
    this.pounceTarget[id] = best;
    this.pounceStartX[id] = friend.pos.x;
    this.pounceStartY[id] = friend.pos.y;
    this.pounceStartZ[id] = friend.pos.z;
    this.emit({ type: 'friend', action: 'pounce', pos: copyPosition(friend.pos), id, kind: friend.kind });
    return true;
  }

  private stepDragon(friend: FriendState, dt: number): void {
    const id = friend.id;
    if (friend.mode === 'wait') {
      const away = Math.hypot(this.player.pos.x - friend.pos.x, this.player.pos.z - friend.pos.z);
      if (this.player.mode === 'glide' || away > 11 || Math.abs(this.player.pos.y - friend.pos.y) > 8) {
        friend.mode = 'fly';
        friend.modeTime = 0;
        this.activeTime[id] = ESCORT_TIME;
      }
    }
    if (friend.mode !== 'fly') {
      const ground = this.groundAt(friend.pos.x, friend.pos.y, friend.pos.z, 0.5);
      if (Number.isFinite(ground) && Math.abs(ground - friend.pos.y) < 1) friend.pos.y = ground;
      friend.pitch = damp(friend.pitch, 0, 7, dt);
      friend.bank = damp(friend.bank, 0, 7, dt);
      friend.speed = damp(friend.speed, 0, 8, dt);
      friend.vel.x = damp(friend.vel.x, 0, 8, dt);
      friend.vel.y = damp(friend.vel.y, 0, 8, dt);
      friend.vel.z = damp(friend.vel.z, 0, 8, dt);
      if (friend.speed < 0.01 && Math.hypot(friend.vel.x, friend.vel.y, friend.vel.z) < 0.01) {
        friend.speed = 0;
        friend.vel.x = 0;
        friend.vel.y = 0;
        friend.vel.z = 0;
      }
      return;
    }
    if (this.landTime[id]! >= 0) {
      this.stepLanding(friend, dt);
      return;
    }
    this.activeTime[id] -= dt;
    // While he stands about, come down beside him and wait: circling out of reach is no invitation.
    if (this.activeTime[id]! > 0 && friend.modeTime > 1.6 && this.standing > 0.35 && this.landBeside(friend)) return;
    let tx: number;
    let ty: number;
    let tz: number;
    if (this.activeTime[id]! > 0) {
      const side = id === 8 ? 1 : -1;
      tx = this.player.pos.x - Math.cos(this.player.yaw) * side * 5;
      tz = this.player.pos.z + Math.sin(this.player.yaw) * side * 5;
      const beneath = this.world.groundHeight(tx, friend.pos.y, tz);
      ty = this.player.pos.y + 2;
      if (Number.isFinite(beneath)) ty = Math.max(ty, beneath + 1.5);
      if (friend.sinceFire >= 2.2) this.escortFire(friend);
    } else {
      tx = this.homeX[id]!;
      ty = this.homeY[id]! + 1.5;
      tz = this.homeZ[id]!;
      if (Math.hypot(tx - friend.pos.x, ty - friend.pos.y, tz - friend.pos.z) < LAND_FROM) {
        this.beginLanding(friend, tx, this.homeY[id]!, tz, friend.yaw, true);
        return;
      }
    }
    const dx = tx - friend.pos.x;
    const dy = ty - friend.pos.y;
    const dz = tz - friend.pos.z;
    const distance = Math.hypot(dx, dy, dz) || 1;
    const desired = Math.min(30, Math.max(8, distance * 3));
    friend.speed = damp(friend.speed, desired, 4, dt);
    let desiredYaw = Math.atan2(dx, dz);
    const forwardX = Math.sin(friend.yaw);
    const forwardZ = Math.cos(friend.yaw);
    const rightX = -forwardZ;
    const rightZ = forwardX;
    let nearest = 11;
    let avoidSide = 0;
    for (const tree of this.world.trees) {
      if (friend.pos.y >= tree.y + tree.trunkHeight + 1 || friend.pos.y + 2 < tree.y) continue;
      const ox = tree.x - friend.pos.x;
      const oz = tree.z - friend.pos.z;
      const ahead = ox * forwardX + oz * forwardZ;
      const lateral = ox * rightX + oz * rightZ;
      if (ahead <= 0 || ahead >= nearest || Math.abs(lateral) > tree.trunkRadius + 2.2) continue;
      nearest = ahead;
      avoidSide = lateral >= 0 ? 1 : -1;
    }
    if (avoidSide !== 0) desiredYaw = wrapAngle(friend.yaw + avoidSide * lerp(0.25, 0.8, 1 - nearest / 11));
    const oldYaw = friend.yaw;
    friend.yaw = dampAngle(friend.yaw, desiredYaw, 4.5, dt);
    const turnRate = wrapAngle(friend.yaw - oldYaw) / dt;
    const desiredPitch = clamp(Math.atan2(dy, Math.hypot(dx, dz)), -45 * DEG, 45 * DEG);
    friend.pitch = damp(friend.pitch, desiredPitch, 5, dt);
    friend.bank = damp(friend.bank, clamp(-turnRate * 0.32, -50 * DEG, 50 * DEG), 7, dt);
    const horizontal = Math.cos(friend.pitch) * friend.speed;
    friend.vel.x = Math.sin(friend.yaw) * horizontal;
    friend.vel.y = Math.sin(friend.pitch) * friend.speed;
    friend.vel.z = Math.cos(friend.yaw) * horizontal;
    const oldX = friend.pos.x;
    const oldZ = friend.pos.z;
    const x = oldX + friend.vel.x * dt;
    const y = friend.pos.y + friend.vel.y * dt;
    const z = oldZ + friend.vel.z * dt;
    this.solids.resolveCapsule(x, y - 0.8, z, oldX, oldZ, 1.2, 2.8);
    friend.pos.x = this.solids.resolvedX;
    friend.pos.y = y;
    friend.pos.z = this.solids.resolvedZ;
    const ground = this.world.groundHeight(friend.pos.x, friend.pos.y, friend.pos.z);
    if (Number.isFinite(ground) && friend.pos.y < ground + 1.5) friend.pos.y = ground + 1.5;
  }

  /** Picks a clear place next to the player, in his view, and starts down once near enough. */
  private landBeside(friend: FriendState): boolean {
    const player = this.player;
    const side = friend.id === 8 ? 1 : -1;
    if (Math.hypot(friend.pos.x - player.pos.x, friend.pos.y - player.pos.y, friend.pos.z - player.pos.z) > LAND_FROM + 3) return false;
    for (const angle of LAND_ANGLES) {
      const yaw = player.yaw - side * angle;
      const x = player.pos.x + Math.sin(yaw) * LAND_GAP;
      const z = player.pos.z + Math.cos(yaw) * LAND_GAP;
      const y = this.groundAt(x, player.pos.y, z, 1.5);
      if (!Number.isFinite(y) || Math.abs(y - player.pos.y) > 1.5) continue;
      if (Math.hypot(x, z) > this.world.radius - 2 && y < 5) continue;
      if (!this.solids.isCircleClear(x, y, z, BODY_RADIUS[2] + 0.2, 2.5)) continue;
      let clear = true;
      for (const target of this.targets) {
        if (!target.alive || target.def.kind === 'floater' || Math.abs(target.def.pos.y - y) > 4) continue;
        if (Math.hypot(x - target.def.pos.x, z - target.def.pos.z) < BODY_RADIUS[2] + target.def.radius) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      // Facing on ahead, turned a little towards him: the saddle shows, and a ride sets off the way he looks.
      this.beginLanding(friend, x, y, z, player.yaw + side * Math.sign(angle) * 0.5, false);
      return true;
    }
    return false;
  }

  private beginLanding(friend: FriendState, x: number, y: number, z: number, yaw: number, home: boolean): void {
    const id = friend.id;
    this.landFrom[id]!.set([friend.pos.x, friend.pos.y, friend.pos.z, friend.vel.x, friend.vel.y, friend.vel.z]);
    this.landTo[id]!.set([x, y, z, yaw]);
    this.landDuration[id] = clamp(Math.hypot(x - friend.pos.x, y - friend.pos.y, z - friend.pos.z) / 6.5, 0.7, 1.5);
    this.landTime[id] = 0;
    this.landHome[id] = home ? 1 : 0;
  }

  /** A smooth curve from its flight down to the grass, ending at rest. */
  private stepLanding(friend: FriendState, dt: number): void {
    const id = friend.id;
    const from = this.landFrom[id]!;
    const to = this.landTo[id]!;
    const length = this.landDuration[id]!;
    this.landTime[id] = this.landTime[id]! + dt;
    const t = clamp(this.landTime[id]! / length, 0, 1);
    const rest = 1 - t;
    const start = (1 + 2 * t) * rest * rest;
    const push = t * rest * rest * length;
    const oldX = friend.pos.x;
    const oldY = friend.pos.y;
    const oldZ = friend.pos.z;
    friend.pos.x = from[0]! * start + from[3]! * push + to[0]! * (1 - start);
    friend.pos.y = from[1]! * start + from[4]! * push + to[1]! * (1 - start);
    friend.pos.z = from[2]! * start + from[5]! * push + to[2]! * (1 - start);
    const ground = this.world.groundHeight(friend.pos.x, Math.max(friend.pos.y, to[1]!) + 1, friend.pos.z);
    if (Number.isFinite(ground)) friend.pos.y = Math.max(friend.pos.y, ground);
    friend.vel.x = (friend.pos.x - oldX) / dt;
    friend.vel.y = (friend.pos.y - oldY) / dt;
    friend.vel.z = (friend.pos.z - oldZ) / dt;
    friend.speed = Math.hypot(friend.vel.x, friend.vel.y, friend.vel.z);
    friend.yaw = dampAngle(friend.yaw, to[3]!, 5, dt);
    friend.pitch = damp(friend.pitch, 0.22 * rest, 6, dt);
    friend.bank = damp(friend.bank, 0, 6, dt);
    if (t < 1) return;
    this.landTime[id] = -1;
    friend.mode = this.landHome[id] ? 'idle' : 'wait';
    friend.modeTime = 0;
    friend.speed = 0;
    friend.vel.x = 0;
    friend.vel.y = 0;
    friend.vel.z = 0;
  }

  private escortFire(friend: FriendState): void {
    let best: TargetState | undefined;
    let bestDistance = Infinity;
    const fx = Math.sin(friend.yaw);
    const fz = Math.cos(friend.yaw);
    for (const target of this.targets) {
      if (!target.alive) continue;
      const dx = target.def.pos.x - friend.pos.x;
      const dz = target.def.pos.z - friend.pos.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 16 || distance < 1e-5) continue;
      const dot = clamp((dx * fx + dz * fz) / distance, -1, 1);
      if (Math.acos(dot) > 60 * DEG || distance >= bestDistance) continue;
      best = target;
      bestDistance = distance;
    }
    const toy = this.toys?.nearestFireToy(friend.pos, friend.yaw, friend.pitch, 16, 60 * DEG);
    const toyDistance = toy ? Math.hypot(toy.pos.x - friend.pos.x, toy.pos.y - friend.pos.y, toy.pos.z - friend.pos.z) : Infinity;
    if (!best && !toy) return;
    friend.sinceFire = 0;
    if (toy && toyDistance < bestDistance) {
      this.emitFire(friend, 16, toy, Math.PI);
      this.toys?.fireOne(toy, friend.pos);
    } else if (best) {
      this.emitFire(friend, 16, best, Math.PI);
      this.combat.friendStrike(best, friend.pos);
    }
  }

  private stepIdle(friend: FriendState, radius: number, speed: number, dt: number): void {
    const id = friend.id;
    if (this.returningHome[id]) {
      this.stepReturnHome(friend, dt);
      return;
    }
    if (!this.idleWalking[id]) {
      this.idleSit[id] = Math.max(0, this.idleSit[id]! - dt);
      friend.speed = 0;
      friend.vel.x = 0;
      friend.vel.y = 0;
      friend.vel.z = 0;
      if (this.idleSit[id]! > 0) return;
      this.chooseIdleTarget(friend, radius);
      this.idleWalking[id] = 1;
    }
    const distance = Math.hypot(this.idleTargetX[id]! - friend.pos.x, this.idleTargetZ[id]! - friend.pos.z);
    if (distance <= 0.12) {
      this.idleWalking[id] = 0;
      this.idleSit[id] = friend.kind === 'leopard' ? 7 + this.rng() * 5 : 4 + this.rng() * 5;
      friend.speed = 0;
      friend.vel.x = 0;
      friend.vel.y = 0;
      friend.vel.z = 0;
      return;
    }
    this.moveGround(friend, this.idleTargetX[id]!, this.idleTargetZ[id]!, speed, dt);
  }

  private chooseIdleTarget(friend: FriendState, radius: number): void {
    const id = friend.id;
    const bodyRadius = BODY_RADIUS[kindIndex(friend.kind)] * friend.scale;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const angle = this.rng() * Math.PI * 2;
      const distance = Math.sqrt(this.rng()) * radius;
      const x = this.homeX[id]! + Math.sin(angle) * distance;
      const z = this.homeZ[id]! + Math.cos(angle) * distance;
      const ground = this.groundAt(x, friend.pos.y, z, 0.8);
      if (!Number.isFinite(ground) || Math.abs(ground - friend.pos.y) > 0.8) continue;
      if (!this.solids.isCircleClear(x, ground, z, bodyRadius, BACK_HEIGHT[kindIndex(friend.kind)] * friend.scale)) continue;
      if (!this.onIsland(x, z, ground) && this.world.terrainNormal(x, z, this.normal).y < Math.cos(40 * DEG)) continue;
      this.idleTargetX[id] = x;
      this.idleTargetZ[id] = z;
      return;
    }
    this.idleTargetX[id] = this.homeX[id]!;
    this.idleTargetZ[id] = this.homeZ[id]!;
  }

  private stepReturnHome(friend: FriendState, dt: number): void {
    const id = friend.id;
    const distance = Math.hypot(this.homeX[id]! - friend.pos.x, this.homeZ[id]! - friend.pos.z);
    if (distance < 0.25) {
      friend.pos.x = this.homeX[id]!;
      friend.pos.y = this.homeY[id]!;
      friend.pos.z = this.homeZ[id]!;
      friend.speed = 0;
      friend.vel.x = 0;
      friend.vel.y = 0;
      friend.vel.z = 0;
      this.returningHome[id] = 0;
      this.idleWalking[id] = 0;
      this.idleSit[id] = friend.kind === 'leopard' ? 7 + this.rng() * 5 : 4 + this.rng() * 5;
      return;
    }
    const beforeX = friend.pos.x;
    const beforeZ = friend.pos.z;
    this.moveGround(friend, this.homeX[id]!, this.homeZ[id]!, 10, dt);
    const moved = Math.hypot(friend.pos.x - beforeX, friend.pos.z - beforeZ);
    if (moved < 0.01) this.stuckTime[id] += dt;
    else this.stuckTime[id] = 0;
    if (this.stuckTime[id]! > 0.8) {
      this.beginHopTo(friend, this.homeX[id]!, this.homeY[id]!, this.homeZ[id]!, Math.min(14, distance));
      this.stuckTime[id] = 0;
    }
  }

  private moveGround(friend: FriendState, tx: number, tz: number, maximumSpeed: number, dt: number): void {
    const dx = tx - friend.pos.x;
    const dz = tz - friend.pos.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.08) {
      friend.speed = 0;
      friend.vel.x = 0;
      friend.vel.z = 0;
      return;
    }
    const targetSpeed = Math.min(maximumSpeed, distance / Math.max(dt, 0.01));
    friend.speed = damp(friend.speed, targetSpeed, 6, dt);
    const nx = dx / distance;
    const nz = dz / distance;
    friend.vel.x = nx * friend.speed;
    friend.vel.z = nz * friend.speed;
    const oldX = friend.pos.x;
    const oldZ = friend.pos.z;
    let x = oldX + friend.vel.x * dt;
    let z = oldZ + friend.vel.z * dt;
    const radius = BODY_RADIUS[kindIndex(friend.kind)] * friend.scale;
    this.solids.resolveCapsule(x, friend.pos.y, z, oldX, oldZ, radius, BACK_HEIGHT[kindIndex(friend.kind)] * friend.scale, friend.vel);
    x = this.solids.resolvedX;
    z = this.solids.resolvedZ;
    const verticalLimit = Math.max(0.45, friend.speed * dt * Math.tan(40 * DEG) + 0.2);
    const ground = this.groundAt(x, friend.pos.y, z, verticalLimit);
    let valid = Number.isFinite(ground) && Math.abs(ground - friend.pos.y) <= verticalLimit;
    if (valid && !this.onIsland(x, z, ground)) valid = this.world.terrainNormal(x, z, this.normal).y >= Math.cos(40 * DEG);
    if (!valid) {
      friend.vel.x = 0;
      friend.vel.z = 0;
      friend.speed = 0;
      friend.yaw = wrapAngle(friend.yaw + (friend.id % 2 ? 1 : -1) * 1.2 * dt);
      return;
    }
    friend.pos.x = x;
    friend.pos.y = ground;
    friend.pos.z = z;
    friend.yaw = dampAngle(friend.yaw, Math.atan2(nx, nz), 10, dt);
  }

  private onIsland(x: number, z: number, ground: number): boolean {
    for (const island of this.world.islands) {
      const dx = x - island.x;
      const dz = z - island.z;
      const q2 = (dx * dx + dz * dz) / (island.radius * island.radius);
      if (q2 <= 1 && Math.abs(island.y + 0.6 * (1 - q2) - ground) < 0.1) return true;
    }
    return false;
  }

  private updateStuck(friend: FriendState, wantedDistance: number, dt: number): void {
    const moved = Math.hypot(friend.pos.x - this.lastX[friend.id]!, friend.pos.z - this.lastZ[friend.id]!);
    if (wantedDistance > 3 && moved < 0.01) this.stuckTime[friend.id] += dt;
    else this.stuckTime[friend.id] = Math.max(0, this.stuckTime[friend.id]! - dt * 2);
    this.lastX[friend.id] = friend.pos.x;
    this.lastZ[friend.id] = friend.pos.z;
  }

  private beginHopTo(friend: FriendState, targetX: number, targetY: number, targetZ: number, maximumDistance: number): void {
    const id = friend.id;
    if (this.hopDuration[id]! > 0 || maximumDistance <= 0.1) return;
    const dx = targetX - friend.pos.x;
    const dz = targetZ - friend.pos.z;
    const distance = Math.hypot(dx, dz);
    const travel = Math.min(maximumDistance, distance);
    const scale = distance > 1e-6 ? travel / distance : 0;
    const endX = friend.pos.x + dx * scale;
    const endZ = friend.pos.z + dz * scale;
    // From the higher end, so that a hop can land on ground above him.
    const referenceY = Math.max(friend.pos.y, targetY);
    const ground = this.groundAt(endX, referenceY, endZ, 1);
    if (!Number.isFinite(ground)) return;
    this.hopTime[id] = 0;
    this.hopDuration[id] = clamp(travel / 24, 0.65, 1.2);
    this.hopStartX[id] = friend.pos.x;
    this.hopStartY[id] = friend.pos.y;
    this.hopStartZ[id] = friend.pos.z;
    this.hopEndX[id] = endX;
    this.hopEndY[id] = ground;
    this.hopEndZ[id] = endZ;
    this.stuckTime[id] = 0;
  }

  private stepHop(friend: FriendState, dt: number): boolean {
    const id = friend.id;
    const duration = this.hopDuration[id]!;
    if (duration <= 0) return false;
    this.hopTime[id] += dt;
    const t = clamp(this.hopTime[id]! / duration, 0, 1);
    friend.pos.x = lerp(this.hopStartX[id]!, this.hopEndX[id]!, t);
    friend.pos.z = lerp(this.hopStartZ[id]!, this.hopEndZ[id]!, t);
    const startY = this.hopStartY[id]!;
    const endY = this.hopEndY[id]!;
    // A climb gains its height early, so that he clears the cliff's edge rather than meeting its face.
    const rise = endY - startY > 5 ? 1 - (1 - t) ** 3 : t;
    const baseline = lerp(startY, endY, rise);
    const arc = Math.sin(t * Math.PI) * Math.min(5, Math.max(1.5, Math.hypot(this.hopEndX[id]! - this.hopStartX[id]!, this.hopEndZ[id]! - this.hopStartZ[id]!) * 0.12));
    const ground = this.groundAt(friend.pos.x, Math.max(baseline + arc, endY), friend.pos.z, 0.6);
    friend.pos.y = Math.max(Number.isFinite(ground) ? ground : -Infinity, baseline + arc);
    friend.yaw = Math.atan2(this.hopEndX[id]! - this.hopStartX[id]!, this.hopEndZ[id]! - this.hopStartZ[id]!);
    if (t >= 1) {
      friend.pos.y = this.hopEndY[id]!;
      this.hopDuration[id] = 0;
      this.hopTime[id] = 0;
    }
    return true;
  }

  private nudgeFromPlayer(friend: FriendState): void {
    // A dragon being climbed on stays put: shoving it from under him once pushed it off an island.
    if (friend.mode === 'ridden' || friend.id === this.mountId || friend.kind === 'dragon' && friend.mode === 'fly') return;
    // Nor does a friend step out from under him as he drops: landing on its back is a bounce.
    const back = friend.pos.y + BACK_HEIGHT[kindIndex(friend.kind)] * friend.scale;
    if (friend.kind !== 'dragon' && this.player.mode !== 'ground' && this.player.pos.y >= back) return;
    const dx = friend.pos.x - this.player.pos.x;
    const dz = friend.pos.z - this.player.pos.z;
    const minimum = BODY_RADIUS[kindIndex(friend.kind)] * friend.scale + 0.45;
    const distance = Math.hypot(dx, dz);
    if (distance >= minimum || Math.abs(friend.pos.y - this.player.pos.y) > 2) return;
    const nx = distance > 1e-6 ? dx / distance : (friend.id & 1 ? 1 : -1);
    const nz = distance > 1e-6 ? dz / distance : 0;
    const x = this.player.pos.x + nx * minimum;
    const z = this.player.pos.z + nz * minimum;
    const ground = this.groundAt(x, friend.pos.y, z, 0.6);
    // Never over an edge: beyond an island's rim the ground found is the land far below.
    const level = Number.isFinite(ground) && Math.abs(ground - friend.pos.y) < 1.5;
    if (level && this.solids.isCircleClear(x, ground, z, minimum - 0.45, 2.5)) {
      friend.pos.x = x;
      friend.pos.y = ground;
      friend.pos.z = z;
    }
  }

  private separateFriends(): void {
    for (let pass = 0; pass < 2; pass += 1) {
      for (let a = 0; a < this.states.length; a += 1) {
        const first = this.states[a]!;
        if (first.mode === 'ridden' || first.mode === 'fly' || first.mode === 'pounce' || this.hopDuration[a]! > 0) continue;
        for (let b = a + 1; b < this.states.length; b += 1) {
          const second = this.states[b]!;
          if (second.mode === 'ridden' || second.mode === 'fly' || second.mode === 'pounce' || this.hopDuration[b]! > 0 || Math.abs(first.pos.y - second.pos.y) > 3) continue;
          const minimum = BODY_RADIUS[kindIndex(first.kind)] * first.scale + BODY_RADIUS[kindIndex(second.kind)] * second.scale + 0.08;
          let dx = second.pos.x - first.pos.x;
          let dz = second.pos.z - first.pos.z;
          const distance = Math.hypot(dx, dz);
          if (distance >= minimum) continue;
          if (distance < 1e-6) {
            dx = ((a + b) & 1) ? 1 : -1;
            dz = 0;
          } else {
            dx /= distance;
            dz /= distance;
          }
          const push = (minimum - distance) * 0.52;
          const firstMoved = this.trySeparateTo(first, first.pos.x - dx * push, first.pos.z - dz * push);
          const secondMoved = this.trySeparateTo(second, second.pos.x + dx * push, second.pos.z + dz * push);
          if (!firstMoved && secondMoved) this.trySeparateTo(second, second.pos.x + dx * push, second.pos.z + dz * push);
          else if (firstMoved && !secondMoved) this.trySeparateTo(first, first.pos.x - dx * push, first.pos.z - dz * push);
        }
      }
    }
  }

  private trySeparateTo(friend: FriendState, x: number, z: number): boolean {
    const ground = this.groundAt(x, friend.pos.y, z, 0.6);
    const radius = BODY_RADIUS[kindIndex(friend.kind)] * friend.scale;
    // Room is never made by pushing one off an edge.
    if (!Number.isFinite(ground) || Math.abs(ground - friend.pos.y) > 1.5) return false;
    if (!this.solids.isCircleClear(x, ground, z, radius, BACK_HEIGHT[kindIndex(friend.kind)] * friend.scale)) return false;
    friend.pos.x = x;
    friend.pos.y = ground;
    friend.pos.z = z;
    return true;
  }

  private tryMount(jumpPressed: boolean): void {
    if (this.player.riding >= 0 || this.player.mode === 'rescue') return;
    let best: FriendState | undefined;
    let bestDistance = Infinity;
    let bestGroundHop = false;
    for (let id = 8; id <= 9; id += 1) {
      const dragon = this.states[id]!;
      const grounded = dragon.mode === 'idle' || dragon.mode === 'wait';
      if (!grounded && dragon.mode !== 'fly') continue;
      if (this.dismountCooldown[id]! > 0) continue;
      const dx = dragon.pos.x - this.player.pos.x;
      const dy = dragon.pos.y + DRAGON_SADDLE_OFFSET - this.player.pos.y;
      const dz = dragon.pos.z - this.player.pos.z;
      const distance = Math.hypot(dx, dy, dz);
      const airborne = (this.player.mode === 'air' || this.player.mode === 'glide')
        && (this.player.mode === 'glide' || this.player.vel.y <= 0)
        && distance <= 2.6;
      const groundJump = jumpPressed && this.player.mode === 'air' && this.player.vel.y > 10
        && Math.hypot(dx, dz) <= (grounded ? MOUNT_RANGE : 3.4) && Math.abs(dy) < 3;
      if ((airborne || groundJump) && distance < bestDistance) {
        best = dragon;
        bestDistance = distance;
        bestGroundHop = groundJump && !airborne;
      }
    }
    if (!best) return;
    if (bestGroundHop) {
      this.mountId = best.id;
      this.mountTime = 0;
      this.mountStartX = this.player.pos.x;
      this.mountStartY = this.player.pos.y;
      this.mountStartZ = this.player.pos.z;
      this.player.mode = 'air';
      return;
    }
    this.finishMount(best);
  }

  private stepMountHop(dt: number): boolean {
    if (this.mountId < 0) return false;
    const dragon = this.states[this.mountId]!;
    const oldX = this.player.pos.x;
    const oldY = this.player.pos.y;
    const oldZ = this.player.pos.z;
    this.mountTime += dt;
    const t = clamp(this.mountTime / 0.35, 0, 1);
    const eased = t * t * (3 - 2 * t);
    this.player.pos.x = lerp(this.mountStartX, dragon.pos.x, eased);
    this.player.pos.y = lerp(this.mountStartY, dragon.pos.y + DRAGON_SADDLE_OFFSET, eased) + Math.sin(t * Math.PI) * 0.7;
    this.player.pos.z = lerp(this.mountStartZ, dragon.pos.z, eased);
    this.player.vel.x = (this.player.pos.x - oldX) / dt;
    this.player.vel.y = (this.player.pos.y - oldY) / dt;
    this.player.vel.z = (this.player.pos.z - oldZ) / dt;
    this.player.yaw = dampAngle(this.player.yaw, dragon.yaw, 12, dt);
    this.player.mode = 'air';
    this.player.modeTime = 0;
    if (t >= 1) {
      this.mountId = -1;
      this.finishMount(dragon);
    }
    return true;
  }

  private finishMount(dragon: FriendState): void {
    dragon.mode = 'ridden';
    this.landTime[dragon.id] = -1;
    dragon.modeTime = 0;
    this.player.riding = dragon.id;
    this.player.mode = 'glide';
    this.player.modeTime = 0;
    this.player.pos.x = dragon.pos.x;
    this.player.pos.y = dragon.pos.y + DRAGON_SADDLE_OFFSET;
    this.player.pos.z = dragon.pos.z;
    this.player.yaw = dragon.yaw;
    this.player.pitch = 0;
    this.player.bank = 0;
    this.player.speed = Math.max(19, dragon.speed);
    this.player.vel.x = Math.sin(this.player.yaw) * this.player.speed;
    this.player.vel.y = 0;
    this.player.vel.z = Math.cos(this.player.yaw) * this.player.speed;
    this.emit({ type: 'friend', action: 'mount', pos: copyPosition(this.player.pos), id: dragon.id, kind: 'dragon' });
    this.copyRiddenDragon(dragon);
  }

  private copyRiddenDragon(friend: FriendState): void {
    friend.pos.x = this.player.pos.x;
    friend.pos.y = this.player.pos.y - DRAGON_SADDLE_OFFSET;
    friend.pos.z = this.player.pos.z;
    friend.vel.x = this.player.vel.x;
    friend.vel.y = this.player.vel.y;
    friend.vel.z = this.player.vel.z;
    friend.yaw = this.player.yaw;
    friend.pitch = this.player.pitch + this.player.flipPitch;
    friend.bank = this.player.bank + this.player.flipRoll;
    friend.speed = this.player.speed;
  }

  bestSwingAim(): FriendState | undefined {
    let best: FriendState | undefined;
    let bestAngle = Infinity;
    const forwardX = Math.sin(this.player.yaw);
    const forwardZ = Math.cos(this.player.yaw);
    for (const friend of this.states) {
      if (friend.mode === 'ridden') continue;
      const dx = friend.pos.x - this.player.pos.x;
      const dz = friend.pos.z - this.player.pos.z;
      const distance = Math.hypot(dx, dz);
      const radius = BODY_RADIUS[kindIndex(friend.kind)] * friend.scale;
      if (distance > 6 + radius || Math.abs(friend.pos.y - this.player.pos.y) > 5) continue;
      const angle = distance > 1e-5 ? Math.acos(clamp((dx * forwardX + dz * forwardZ) / distance, -1, 1)) : 0;
      if (angle <= 60 * DEG && angle < bestAngle) {
        best = friend;
        bestAngle = angle;
      }
    }
    return best;
  }

  hitSwing(swingNumber: number): boolean {
    let hit = false;
    for (const friend of this.states) {
      if (friend.mode === 'ridden' || this.hitOnSwing[friend.id] === swingNumber) continue;
      if (!this.friendInReach(friend)) continue;
      this.hitOnSwing[friend.id] = swingNumber;
      this.bop(friend, 'bop');
      hit = true;
    }
    return hit;
  }

  private friendInReach(friend: FriendState): boolean {
    const type = kindIndex(friend.kind);
    const dx = friend.pos.x - this.player.pos.x;
    const dz = friend.pos.z - this.player.pos.z;
    const radius = BODY_RADIUS[type] * friend.scale;
    const centreY = friend.pos.y + BACK_HEIGHT[type] * friend.scale * 0.5;
    if (this.player.mode === 'air' || this.player.mode === 'glide') {
      const dy = centreY - (this.player.pos.y + 0.7);
      const reach = 4.2 + radius;
      return dx * dx + dy * dy + dz * dz <= reach * reach;
    }
    const distance = Math.hypot(dx, dz);
    if (distance > 3.4 + radius || Math.abs(centreY - this.player.pos.y - 0.7) > 3) return false;
    if (distance < 1e-5) return true;
    const dot = clamp((dx * Math.sin(this.player.yaw) + dz * Math.cos(this.player.yaw)) / distance, -1, 1);
    return Math.acos(dot) <= 75 * DEG;
  }

  handleSlam(pos: Vec3, radius: number): void {
    for (const friend of this.states) {
      if (friend.mode === 'ridden') continue;
      const dx = friend.pos.x - pos.x;
      const dz = friend.pos.z - pos.z;
      if (dx * dx + dz * dz <= radius * radius && Math.abs(friend.pos.y - pos.y) < 7) this.bop(friend, 'bop');
    }
  }

  private bop(friend: FriendState, action: 'bop' | 'bounce'): void {
    const dx = friend.pos.x - this.player.pos.x;
    const dz = friend.pos.z - this.player.pos.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-6) {
      friend.bopDir.x = Math.sin(this.player.yaw);
      friend.bopDir.z = Math.cos(this.player.yaw);
    } else {
      friend.bopDir.x = dx / length;
      friend.bopDir.z = dz / length;
    }
    // Straight down marks a bounce on his back: the friend squashes instead of hopping.
    friend.bopDir.y = action === 'bounce' ? -1 : 0;
    friend.sinceBop = 0;
    this.returningHome[friend.id] = 0;
    this.hopDuration[friend.id] = 0;
    this.hopTime[friend.id] = 0;
    this.emit({ type: 'friend', action, pos: copyPosition(friend.pos), id: friend.id, kind: friend.kind });
    if (friend.kind === 'capybara' && friend.mode !== 'follow') {
      friend.mode = 'follow';
      friend.modeTime = 0;
      this.waitTime[friend.id] = 0;
      this.emit({ type: 'friend', action: 'join', pos: copyPosition(friend.pos), id: friend.id, kind: friend.kind });
    } else if (friend.kind === 'leopard') {
      const joining = friend.mode === 'idle';
      friend.mode = 'follow';
      friend.modeTime = 0;
      this.activeTime[friend.id] = 45;
      this.actionClock[friend.id] = 1.6;
      if (joining) this.emit({ type: 'friend', action: 'join', pos: copyPosition(friend.pos), id: friend.id, kind: friend.kind });
    } else if (friend.kind === 'dragon') {
      const joining = friend.mode === 'idle';
      friend.mode = 'fly';
      friend.modeTime = 0;
      this.activeTime[friend.id] = ESCORT_TIME;
      this.landTime[friend.id] = -1;
      if (joining) this.emit({ type: 'friend', action: 'join', pos: copyPosition(friend.pos), id: friend.id, kind: friend.kind });
    }
  }

  private leave(friend: FriendState): void {
    const id = friend.id;
    friend.mode = 'idle';
    friend.modeTime = 0;
    friend.speed = Math.min(10, friend.speed);
    this.hopDuration[id] = 0;
    this.hopTime[id] = 0;
    this.emit({ type: 'friend', action: 'leave', pos: copyPosition(friend.pos), id, kind: friend.kind });
    const fromPlayer = Math.hypot(friend.pos.x - this.player.pos.x, friend.pos.z - this.player.pos.z);
    const homeFromPlayer = Math.hypot(this.homeX[id]! - this.player.pos.x, this.homeZ[id]! - this.player.pos.z);
    if (fromPlayer > 70 && homeFromPlayer > 70) {
      friend.pos.x = this.homeX[id]!;
      friend.pos.y = this.homeY[id]!;
      friend.pos.z = this.homeZ[id]!;
      friend.speed = 0;
      friend.vel.x = 0;
      friend.vel.y = 0;
      friend.vel.z = 0;
      this.returningHome[id] = 0;
      this.idleWalking[id] = 0;
      this.idleSit[id] = friend.kind === 'leopard' ? 7 + this.rng() * 5 : 4 + this.rng() * 5;
    } else {
      this.returningHome[id] = 1;
    }
  }

  tryBounce(oldX: number, oldY: number, oldZ: number, x: number, y: number, z: number, fallingVelocity: number): boolean {
    if (fallingVelocity >= -2) return false;
    if (this.toys?.tryBounce(oldX, oldY, oldZ, x, y, z, fallingVelocity)) return true;
    for (let id = 0; id < 8; id += 1) {
      const friend = this.states[id]!;
      if (friend.mode === 'pounce') continue;
      const back = friend.pos.y + BACK_HEIGHT[kindIndex(friend.kind)] * friend.scale;
      if (oldY < back || y > back) continue;
      const fall = oldY - y;
      const crossing = fall > 1e-8 ? clamp((oldY - back) / fall, 0, 1) : 0;
      const cx = lerp(oldX, x, crossing);
      const cz = lerp(oldZ, z, crossing);
      const radius = BODY_RADIUS[kindIndex(friend.kind)] * friend.scale + 0.3;
      const dx = cx - friend.pos.x;
      const dz = cz - friend.pos.z;
      if (dx * dx + dz * dz > radius * radius) continue;
      this.player.pos.x = cx;
      this.player.pos.y = back;
      this.player.pos.z = cz;
      this.player.vel.y = 17;
      this.player.mode = 'air';
      this.player.modeTime = 0;
      this.player.pitch = 0;
      this.bop(friend, 'bounce');
      return true;
    }
    return false;
  }

  fireOnSwing(): boolean {
    let dragon: FriendState | undefined;
    if (this.player.riding >= 0) dragon = this.states[this.player.riding];
    if (!dragon) {
      let best = 7;
      for (let id = 8; id <= 9; id += 1) {
        const candidate = this.states[id]!;
        if (candidate.mode !== 'fly') continue;
        const distance = Math.hypot(candidate.pos.x - this.player.pos.x, candidate.pos.y - this.player.pos.y, candidate.pos.z - this.player.pos.z);
        if (distance < best) {
          dragon = candidate;
          best = distance;
        }
      }
    }
    if (!dragon) return false;
    dragon.sinceFire = 0;
    const target = this.nearestFireTarget(dragon, 26, 22 * DEG);
    const toy = this.toys?.nearestFireToy(dragon.pos, dragon.yaw, dragon.pitch, 26, 22 * DEG);
    const targetDistance = target ? Math.hypot(target.def.pos.x - dragon.pos.x, target.def.pos.y - dragon.pos.y, target.def.pos.z - dragon.pos.z) : Infinity;
    const toyDistance = toy ? Math.hypot(toy.pos.x - dragon.pos.x, toy.pos.y - dragon.pos.y, toy.pos.z - dragon.pos.z) : Infinity;
    this.emitFire(dragon, 26, toyDistance < targetDistance ? toy : target, 12 * DEG);
    this.combat.queueConeStrike(dragon.pos, dragon.yaw, dragon.pitch, 26, 22 * DEG, 8);
    const horizontal = Math.cos(dragon.pitch);
    this.fireDirection.x = Math.sin(dragon.yaw) * horizontal;
    this.fireDirection.y = Math.sin(dragon.pitch);
    this.fireDirection.z = Math.cos(dragon.yaw) * horizontal;
    this.toys?.queueFireCone(dragon.pos, this.fireDirection, 26, 22 * DEG);
    return true;
  }

  private nearestFireTarget(dragon: FriendState, range: number, halfAngle: number): TargetState | undefined {
    const horizontal = Math.cos(dragon.pitch);
    const fx = Math.sin(dragon.yaw) * horizontal;
    const fy = Math.sin(dragon.pitch);
    const fz = Math.cos(dragon.yaw) * horizontal;
    let best: TargetState | undefined;
    let bestDistance = Infinity;
    for (const target of this.targets) {
      if (!target.alive) continue;
      const targetY = target.def.kind === 'floater' ? target.def.pos.y : target.def.pos.y + target.def.height * 0.5;
      const dx = target.def.pos.x - dragon.pos.x;
      const dy = targetY - dragon.pos.y;
      const dz = target.def.pos.z - dragon.pos.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance < 1e-5 || distance > range + target.def.radius || distance >= bestDistance) continue;
      const dot = clamp((dx * fx + dy * fy + dz * fz) / distance, -1, 1);
      if (Math.acos(dot) > halfAngle) continue;
      best = target;
      bestDistance = distance;
    }
    return best;
  }

  private emitFire(dragon: FriendState, range: number, target?: TargetState | ToyState, maximumBend = 0): void {
    const horizontal = Math.cos(dragon.pitch);
    let dirX = Math.sin(dragon.yaw) * horizontal;
    let dirY = Math.sin(dragon.pitch);
    let dirZ = Math.cos(dragon.yaw) * horizontal;
    if (target) {
      const targetPos = 'def' in target ? target.def.pos : target.pos;
      const targetY = 'def' in target
        ? (target.def.kind === 'floater' ? target.def.pos.y : target.def.pos.y + target.def.height * 0.5)
        : target.pos.y;
      const dx = targetPos.x - dragon.pos.x;
      const dy = targetY - dragon.pos.y;
      const dz = targetPos.z - dragon.pos.z;
      const distance = Math.hypot(dx, dy, dz) || 1;
      const tx = dx / distance;
      const ty = dy / distance;
      const tz = dz / distance;
      const angle = Math.acos(clamp(dirX * tx + dirY * ty + dirZ * tz, -1, 1));
      const blend = angle > 1e-6 ? Math.min(1, maximumBend / angle) : 1;
      dirX = lerp(dirX, tx, blend);
      dirY = lerp(dirY, ty, blend);
      dirZ = lerp(dirZ, tz, blend);
      const length = Math.hypot(dirX, dirY, dirZ) || 1;
      dirX /= length;
      dirY /= length;
      dirZ /= length;
    }
    this.emit({
      type: 'fire', pos: copyPosition(dragon.pos), dir: { x: dirX, y: dirY, z: dirZ },
      range, id: dragon.id,
    });
  }
}
