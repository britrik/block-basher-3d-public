import { clamp, damp, dampAngle, lerp, wrapAngle } from '../core/math';
import { ClimbController, placeHangingPlayer } from './climb';
import { CoasterRide } from './coaster';
import { DRAGON_SADDLE_OFFSET, MAX_RIDER_Y } from './ride';
import { ScenerySolids } from './solids';
import { Tricks } from './tricks';
import type { InputFrame, PlayerState, SimEvent, TargetState, Updraft, Vec3, World } from './types';

export interface PlayerFriendInteractions {
  tryBounce(oldX: number, oldY: number, oldZ: number, x: number, y: number, z: number, fallingVelocity: number): boolean;
}

const CAPSULE_RADIUS = 0.45;
const CAPSULE_HEIGHT = 1.4;
const MAX_GROUND_SLOPE = Math.cos(50 * Math.PI / 180);
const DEG = Math.PI / 180;
const LUNGE_TIME = 0.1;
const HOME_TIME = 0.9;
const STEER_DEAD_ZONE = 0.18;
const HOME_BACK_HOLD = 0.25;
/** A ridden dragon starts round an obstacle this far off, metres. */
const RIDE_LOOK_AHEAD = 13;
/** Metres a dragon may sit below its cruising height as it takes off, eased away over RIDE_LIFT_TIME. */
const RIDE_LIFT = 2.2;
const RIDE_LIFT_TIME = 0.6;
/** Running into a tree: slower than this towards the trunk, or more glancing than this, only slides him past. */
const BONK_SPEED = 2.2;
const BONK_HEAD_ON = 0.6;
/** He reels straight back for this long before he starts to stagger. */
const BONK_REEL = 0.3;
/** After the ducks have gone, long enough to get past the same tree. */
const BONK_COOLDOWN = 1.2;
/** Solid part of a blossom tree, metres. */
const BLOSSOM_TRUNK = 0.35;

function moveVectorTowards(
  currentX: number,
  currentZ: number,
  targetX: number,
  targetZ: number,
  maximum: number,
  out: Vec3,
): Vec3 {
  const dx = targetX - currentX;
  const dz = targetZ - currentZ;
  const distance = Math.hypot(dx, dz);
  if (distance <= maximum || distance < 1e-8) {
    out.x = targetX;
    out.z = targetZ;
    return out;
  }
  const scale = maximum / distance;
  out.x = currentX + dx * scale;
  out.z = currentZ + dz * scale;
  return out;
}

function islandTopAt(world: World, x: number, z: number, ground: number): boolean {
  for (const island of world.islands) {
    const dx = x - island.x;
    const dz = z - island.z;
    const radiusSquared = dx * dx + dz * dz;
    if (radiusSquared > island.radius * island.radius) continue;
    const top = island.y + 0.6 * (1 - radiusSquared / (island.radius * island.radius));
    if (Math.abs(top - ground) < 0.05) return true;
  }
  return false;
}

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

export function createPlayer(world: World, hanging = false): PlayerState {
  const player: PlayerState = {
    pos: copyPosition(world.spawn.pos),
    vel: { x: 0, y: 0, z: 0 },
    yaw: world.spawn.yaw,
    pitch: 0,
    bank: 0,
    mode: 'ground',
    speed: 0,
    modeTime: 0,
    swingTime: -1,
    swingSide: 1,
    chain: 0,
    chainHeat: 0,
    festival: 0,
    riding: -1,
    dizzy: 0, perch: -1, swing: 0, flipPitch: 0, flipRoll: 0, coasting: -1,
  };
  if (hanging) placeHangingPlayer(world, player);
  return player;
}

/**
 * Undoes the round limit on a diagonal, so that holding turn and dive together gives all of both.
 * A key pair or a stick pushed into the corner reads 0.7 on each axis; in the air that made a weak turn.
 */
function squareAxis(value: number, other: number): number {
  const largest = Math.max(Math.abs(value), Math.abs(other));
  return largest < 1e-6 ? 0 : clamp(value * Math.hypot(value, other) / largest, -1, 1);
}

export class PlayerController {
  private readonly normal: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly movedVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  private jumpWasHeld = false;
  private coyote = 0.1;
  private jumpBuffer = 0;
  private landingEase = 0;
  private sharpTurn = false;
  private homeX = 0;
  private homeY = 0;
  private homeZ = 0;
  private homeTime = 0;
  private homeBackTime = 0;
  private rejectedHomeX = Number.NaN;
  private rejectedHomeY = Number.NaN;
  private rejectedHomeZ = Number.NaN;
  private lungeX = 0;
  private lungeZ = 0;
  private lungeRemaining = 0;
  private lungeTurn = 0;
  private activeUpdraft = -1;
  private rescueStartX = 0;
  private rescueStartY = 0;
  private rescueStartZ = 0;
  private rescueTargetX = 0;
  private rescueTargetY = 0;
  private rescueTargetZ = 0;
  private rescueVelocityY = 0;
  private rideAvoidSide = 0;
  private rideAvoidObstacle = -1;
  private reel = 0;
  private dizzyAge = 0;
  private bonkCooldown = 0;
  private blossoms: readonly TargetState[] = [];
  private friends: PlayerFriendInteractions | undefined;
  private readonly solids: ScenerySolids;
  private readonly climb: ClimbController;
  private readonly tricks: Tricks;
  private readonly coaster: CoasterRide;

  constructor(
    private readonly world: World,
    readonly state: PlayerState,
    private readonly emit: (event: SimEvent) => void,
    solids?: ScenerySolids,
  ) {
    this.solids = solids ?? new ScenerySolids(world);
    this.climb = new ClimbController(world, state, emit);
    this.tricks = new Tricks(world, state, emit);
    this.coaster = new CoasterRide(world, state, emit);
  }

  setFriendInteractions(friends: PlayerFriendInteractions): void {
    this.friends = friends;
  }

  /** Blossom trees can be smashed, but until then they are as solid to run into as any other tree. */
  setTargets(targets: readonly TargetState[]): void {
    this.blossoms = targets.filter(target => target.def.kind === 'tree');
  }

  /** Turns towards scenery without adding the translation used by a combat lunge. */
  turnToward(toward: Vec3): void {
    const dx = toward.x - this.state.pos.x;
    const dz = toward.z - this.state.pos.z;
    if (Math.hypot(dx, dz) < 1e-6) return;
    this.lungeX = dx;
    this.lungeZ = dz;
    const length = Math.hypot(dx, dz);
    this.lungeX /= length;
    this.lungeZ /= length;
    this.lungeTurn = LUNGE_TIME;
  }

  step(input: InputFrame, cameraYaw: number, dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    dt = Math.min(dt, 0.1);
    const jumpPressed = input.jump && !this.jumpWasHeld;
    if (jumpPressed) this.jumpBuffer = 0.1;
    else this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);

    this.state.modeTime += dt;
    this.climb.advance(dt);
    this.stepDizzy(dt);

    if (this.coaster.step(input, jumpPressed, dt)) {
      this.tricks.cancel();
      this.lungeRemaining = 0;
      this.lungeTurn = 0;
      this.homeTime = 0;
      this.activeUpdraft = -1;
      this.jumpBuffer = 0;
      this.jumpWasHeld = input.jump;
      return;
    }

    if (this.state.riding >= 0) {
      this.lungeRemaining = 0;
      this.lungeTurn = 0;
      this.homeTime = 0;
      this.activeUpdraft = -1;
      this.stepRide(input, jumpPressed, dt);
      if (this.state.riding >= 0) {
        this.tricks.step(input, dt);
        this.sweepRide(dt);
      } else {
        this.tricks.step(input, dt);
      }
      this.jumpWasHeld = input.jump;
      return;
    }
    if (this.state.mode === 'rescue') {
      this.lungeRemaining = 0;
      this.lungeTurn = 0;
      this.tricks.step(input, dt);
      this.stepRescue(dt);
      this.jumpWasHeld = input.jump;
      return;
    }

    if (this.climb.step(input, cameraYaw, jumpPressed, dt)) {
      this.lungeRemaining = 0;
      this.lungeTurn = 0;
      this.homeTime = 0;
      this.activeUpdraft = -1;
      this.jumpBuffer = 0;
      this.tricks.step(input, dt);
      this.jumpWasHeld = input.jump;
      return;
    }

    this.stepLunge(dt);

    if (!input.jump && this.jumpWasHeld && this.state.mode === 'air' && this.state.vel.y > 0) {
      this.state.vel.y *= 0.45;
    }

    if (this.state.mode === 'ground') {
      this.coyote = 0.1;
      if (this.jumpBuffer > 0 && this.reel <= 0) this.jump();
    } else {
      this.coyote = Math.max(0, this.coyote - dt);
      if (jumpPressed) this.handleAirJumpPress();
    }

    if (this.state.mode === 'ground') this.stepGround(input, cameraYaw, dt);
    else if (this.state.mode === 'air') this.stepAir(input, cameraYaw, dt);
    else if (this.state.mode === 'glide') this.stepGlide(input, dt);

    const trickActive = this.tricks.step(input, dt);
    if ((this.state.mode === 'air' || this.state.mode === 'glide') && !trickActive) this.applyUpdraft(input, dt);
    else if (this.state.mode !== 'air' && this.state.mode !== 'glide') this.activeUpdraft = -1;

    if (this.state.mode === 'air' || this.state.mode === 'glide') this.sweepAir(input, cameraYaw, dt);

    if ((this.state.mode === 'air' || this.state.mode === 'glide') && this.state.pos.y < this.world.cloudY) this.beginRescue();
    this.state.speed = this.state.mode === 'glide'
      ? Math.max(10, this.state.speed)
      : Math.hypot(this.state.vel.x, this.state.vel.y, this.state.vel.z);
    this.jumpWasHeld = input.jump;
  }

  private stepRide(input: InputFrame, jumpPressed: boolean, dt: number): void {
    const dragonId = this.state.riding;
    if (jumpPressed) {
      const horizontal = Math.hypot(this.state.vel.x, this.state.vel.z);
      if (horizontal > 24) {
        this.state.vel.x *= 24 / horizontal;
        this.state.vel.z *= 24 / horizontal;
      }
      this.state.vel.y = 12;
      this.state.riding = -1;
      this.state.mode = 'air';
      this.state.modeTime = 0;
      this.state.pitch = 0;
      this.state.bank = 0;
      this.rideAvoidObstacle = -1;
      this.emit({ type: 'friend', action: 'dismount', pos: copyPosition(this.state.pos), id: dragonId, kind: 'dragon' });
      return;
    }

    const speedT = clamp((this.state.speed - 13) / 19, 0, 1);
    const steer = squareAxis(input.moveX, input.moveY);
    const climb = squareAxis(input.moveY, input.moveX);
    const manualTurn = -steer * lerp(2.3, 1.8, speedT);
    const turnRate = clamp(manualTurn + this.rideAvoidanceTurn(steer), -3.2, 3.2);
    this.state.yaw = wrapAngle(this.state.yaw + turnRate * dt);
    let targetSpeed = 19;
    let targetPitch = 0;
    if (this.state.modeTime < 1.2) {
      targetSpeed = 19;
      targetPitch = 35 * DEG;
    } else if (climb > 0.05) {
      targetSpeed = lerp(19, 32, climb);
      targetPitch = -18 * DEG * climb;
    } else if (climb < -0.05) {
      targetSpeed = lerp(19, 13, -climb);
      targetPitch = 27 * DEG * -climb;
    }
    targetPitch = this.rideLookAheadPitch(targetPitch);
    if (this.state.pos.y >= MAX_RIDER_Y - 0.5 && targetPitch > 0) targetPitch = 0;
    this.state.speed = damp(this.state.speed || 19, targetSpeed, 3.8, dt);
    const pitchBlend = clamp(1 - Math.exp(-5.5 * dt), 0, 1);
    const maximumDirectionStep = 12 * DEG;
    const yawStep = Math.abs(turnRate * dt);
    const maximumPitchStep = Math.sqrt(Math.max(0, maximumDirectionStep * maximumDirectionStep - yawStep * yawStep));
    const pitchStep = clamp((targetPitch - this.state.pitch) * pitchBlend, -maximumPitchStep, maximumPitchStep);
    this.state.pitch = clamp(this.state.pitch + pitchStep, -55 * DEG, 50 * DEG);
    this.state.bank = damp(this.state.bank, clamp(-turnRate * 0.28, -50 * DEG, 50 * DEG), 7, dt);
    const horizontal = Math.cos(this.state.pitch) * this.state.speed;
    this.state.vel.x = Math.sin(this.state.yaw) * horizontal;
    this.state.vel.y = Math.sin(this.state.pitch) * this.state.speed;
    this.state.vel.z = Math.cos(this.state.yaw) * horizontal;
  }

  private rideFloorAt(x: number, referenceY: number, z: number): number {
    let floor = this.world.cloudY + 8 + DRAGON_SADDLE_OFFSET;
    if (x * x + z * z <= this.world.radius * this.world.radius) {
      floor = Math.max(floor, this.world.terrainHeight(x, z) + 2.2 + DRAGON_SADDLE_OFFSET);
    }
    for (const island of this.world.islands) {
      const dx = x - island.x;
      const dz = z - island.z;
      const q2 = (dx * dx + dz * dz) / (island.radius * island.radius);
      if (q2 > 1) continue;
      const top = island.y + 0.6 * (1 - q2);
      if (referenceY >= top - 0.5) floor = Math.max(floor, top + 2.2 + DRAGON_SADDLE_OFFSET);
    }
    return floor;
  }

  private rideCeilingAt(x: number, referenceY: number, z: number): number {
    let ceiling = Infinity;
    for (const island of this.world.islands) {
      const dx = x - island.x;
      const dz = z - island.z;
      const q2 = (dx * dx + dz * dz) / (island.radius * island.radius);
      if (q2 > 1) continue;
      const shape = 1 - q2;
      const top = island.y + 0.6 * shape;
      if (referenceY >= top - 0.5) continue;
      ceiling = Math.min(ceiling, island.y - island.depth * shape - 3.5);
    }
    return ceiling;
  }

  private rideLookAheadPitch(basePitch: number): number {
    let target = basePitch;
    const forwardX = Math.sin(this.state.yaw);
    const forwardZ = Math.cos(this.state.yaw);
    for (let sample = 0; sample < 3; sample += 1) {
      const distance = sample === 0 ? 6 : sample === 1 ? 12 : 20;
      const x = this.state.pos.x + forwardX * distance;
      const z = this.state.pos.z + forwardZ * distance;
      const floor = this.rideFloorAt(x, this.state.pos.y, z);
      const rise = floor + 0.25 - this.state.pos.y;
      if (rise > 0) target = Math.max(target, Math.atan2(rise, distance));
      const ceiling = this.rideCeilingAt(x, this.state.pos.y, z);
      if (Number.isFinite(ceiling) && ceiling < this.state.pos.y) {
        target = Math.min(target, Math.atan2(ceiling - 0.25 - this.state.pos.y, distance));
      }
    }
    return clamp(target, -50 * DEG, 50 * DEG);
  }

  /**
   * The dragon looks where it is going: a turn rate that just clears a tree or an island's side ahead.
   * It goes round on the side being steered to, so it only ever helps the player's own turn, and
   * never steers back afterwards.
   */
  private rideAvoidanceTurn(steer: number): number {
    const forwardX = Math.sin(this.state.yaw);
    const forwardZ = Math.cos(this.state.yaw);
    const rightX = -forwardZ;
    const rightZ = forwardX;
    let bestSurface = RIDE_LOOK_AHEAD;
    let bestDistance = 0;
    let bearing = 0;
    let clearance = 0;
    let obstacle = -1;
    const consider = (id: number, ox: number, oz: number, radius: number): void => {
      const dx = ox - this.state.pos.x;
      const dz = oz - this.state.pos.z;
      const ahead = dx * forwardX + dz * forwardZ;
      const side = dx * rightX + dz * rightZ;
      const distance = Math.hypot(dx, dz);
      if (ahead <= 0 || distance - radius >= bestSurface || Math.abs(side) > radius) return;
      bestSurface = distance - radius;
      bestDistance = distance;
      bearing = Math.atan2(side, ahead);
      clearance = radius;
      obstacle = id;
    };
    const dragonBottom = this.state.pos.y - DRAGON_SADDLE_OFFSET;
    for (let i = 0; i < this.world.trees.length; i += 1) {
      const tree = this.world.trees[i]!;
      if (dragonBottom >= tree.y + tree.trunkHeight || dragonBottom + 3.3 <= tree.y) continue;
      consider(i, tree.x, tree.z, tree.trunkRadius + 2);
    }
    for (let i = 0; i < this.world.islands.length; i += 1) {
      const island = this.world.islands[i]!;
      if (this.state.pos.y <= island.y - 3.5 || this.state.pos.y >= island.y + 3.55) continue;
      // Taking off from an island: nothing in the way.
      if (Math.hypot(island.x - this.state.pos.x, island.z - this.state.pos.z) < island.radius + 1.5) continue;
      consider(this.world.trees.length + i, island.x, island.z, island.radius + 2);
    }
    if (obstacle < 0) {
      this.rideAvoidObstacle = -1;
      return 0;
    }
    if (Math.abs(steer) > STEER_DEAD_ZONE) this.rideAvoidSide = steer > 0 ? 1 : -1;
    else if (obstacle !== this.rideAvoidObstacle) this.rideAvoidSide = bearing > 0 ? -1 : 1;
    this.rideAvoidObstacle = obstacle;
    // Side 1 passes to the right of it, which turns right and so lowers the yaw.
    const tangent = Math.asin(Math.min(1, clearance / Math.max(bestDistance, 1e-6)));
    const needed = Math.max(0, tangent + bearing * this.rideAvoidSide);
    return -this.rideAvoidSide * Math.min(2.8, needed * 5);
  }

  private sweepRide(dt: number): void {
    const distance = Math.hypot(this.state.vel.x, this.state.vel.y, this.state.vel.z) * dt;
    const steps = Math.max(1, Math.ceil(distance / 0.25));
    const subDt = dt / steps;
    for (let step = 0; step < steps; step += 1) {
      const oldX = this.state.pos.x;
      const oldY = this.state.pos.y;
      const oldZ = this.state.pos.z;
      let x = oldX + this.state.vel.x * subDt;
      const wantedY = oldY + this.state.vel.y * subDt;
      let y = Math.min(MAX_RIDER_Y, wantedY);
      if (wantedY > MAX_RIDER_Y) this.tricks.notifyCollision();
      let z = oldZ + this.state.vel.z * subDt;

      for (const island of this.world.islands) {
        const dx = x - island.x;
        const dz = z - island.z;
        const radial = Math.hypot(dx, dz);
        const expanded = island.radius + 1.5;
        if (radial >= expanded || y <= island.y - 3.5 || y >= island.y + 3.55) continue;
        // Climbing off the top of it, after being mounted there: the floor below lifts them clear.
        const q = Math.min(1, radial / island.radius);
        const above = y >= island.y + 0.6 * (1 - q * q) - 0.5;
        if (above && Math.hypot(oldX - island.x, oldZ - island.z) < expanded) continue;
        this.tricks.notifyCollision();
        const nx = radial > 1e-6 ? dx / radial : -Math.sin(this.state.yaw);
        const nz = radial > 1e-6 ? dz / radial : -Math.cos(this.state.yaw);
        x = island.x + nx * (expanded + 0.001);
        z = island.z + nz * (expanded + 0.001);
      }

      this.solids.resolveCapsule(x, y - DRAGON_SADDLE_OFFSET, z, oldX, oldZ, 1.5, 3.3);
      x = this.solids.resolvedX;
      z = this.solids.resolvedZ;
      if (this.solids.collided) this.tricks.notifyCollision();
      const lift = RIDE_LIFT * clamp(1 - this.state.modeTime / RIDE_LIFT_TIME, 0, 1);
      const floor = this.rideFloorAt(x, y, z) - lift;
      if (y < floor) {
        this.tricks.notifyCollision();
        y = floor;
      }
      const ceiling = this.rideCeilingAt(x, y, z);
      if (Number.isFinite(ceiling) && y > ceiling) {
        this.tricks.notifyCollision();
        y = ceiling;
      }
      this.state.pos.x = x;
      this.state.pos.y = Math.min(y, MAX_RIDER_Y);
      this.state.pos.z = z;
    }
  }

  addAirBoost(): void {
    // The dragon does the flying; a boost would twist the rider off its back.
    if (this.state.riding >= 0) return;
    if (this.state.mode === 'glide') {
      this.state.speed = Math.min(45, this.state.speed + 6.5);
      this.state.pitch = Math.max(this.state.pitch, 14 * DEG);
      this.setGlideVelocity();
    } else if (this.state.mode === 'air') {
      this.state.vel.y = Math.max(9, this.state.vel.y);
    }
  }

  /** Curves a glide towards a floater for a moment, so that whacking along a trail flies itself. */
  homeOn(target: Vec3): void {
    if (this.state.mode !== 'glide' || this.state.riding >= 0) return;
    const rejected = Math.abs(target.x - this.rejectedHomeX) < 0.01
      && Math.abs(target.y - this.rejectedHomeY) < 0.01
      && Math.abs(target.z - this.rejectedHomeZ) < 0.01;
    if (rejected) return;
    this.rejectedHomeX = Number.NaN;
    this.rejectedHomeY = Number.NaN;
    this.rejectedHomeZ = Number.NaN;
    this.homeX = target.x;
    this.homeY = target.y;
    this.homeZ = target.z;
    this.homeTime = HOME_TIME;
    this.homeBackTime = 0;
  }

  /** Starts a short pull towards a target, spread over a few steps so that it reads as a leap, not a jump cut. */
  lunge(toward: Vec3): void {
    const dx = toward.x - this.state.pos.x;
    const dz = toward.z - this.state.pos.z;
    const horizontal = Math.hypot(dx, dz);
    if (horizontal < 1e-6) return;
    this.lungeX = dx / horizontal;
    this.lungeZ = dz / horizontal;
    this.lungeRemaining = clamp(horizontal - 1.3, 0, 1.5);
    this.lungeTurn = this.state.mode === 'ground' ? LUNGE_TIME : 0;
  }

  private stepLunge(dt: number): void {
    if (this.lungeTurn > 0) {
      this.lungeTurn -= dt;
      this.state.yaw = dampAngle(this.state.yaw, Math.atan2(this.lungeX, this.lungeZ), 30, dt);
    }
    if (this.lungeRemaining <= 0) return;
    const distance = Math.min(this.lungeRemaining, 1.5 / LUNGE_TIME * dt);
    this.lungeRemaining -= distance;
    const x = this.state.pos.x + this.lungeX * distance;
    const z = this.state.pos.z + this.lungeZ * distance;
    let resolvedX = x;
    let resolvedZ = z;
    let blocked = false;
    if (this.state.mode === 'ground') {
      this.solids.resolveCapsule(x, this.state.pos.y, z, this.state.pos.x, this.state.pos.z, CAPSULE_RADIUS, CAPSULE_HEIGHT);
      resolvedX = this.solids.resolvedX;
      resolvedZ = this.solids.resolvedZ;
      const verticalLimit = distance * Math.tan(50 * DEG) + 0.25;
      const ground = this.world.groundHeight(resolvedX, this.state.pos.y + verticalLimit, resolvedZ);
      blocked = !Number.isFinite(ground) || Math.abs(ground - this.state.pos.y) > verticalLimit;
      if (!blocked && !islandTopAt(this.world, resolvedX, resolvedZ, ground)) {
        blocked = this.world.terrainNormal(resolvedX, resolvedZ, this.normal).y < MAX_GROUND_SLOPE;
      }
      if (!blocked) this.state.pos.y = ground;
    } else {
      this.solids.resolveCapsule(x, this.state.pos.y, z, this.state.pos.x, this.state.pos.z, CAPSULE_RADIUS, CAPSULE_HEIGHT, this.state.vel, this.state.mode === 'glide');
      resolvedX = this.solids.resolvedX;
      resolvedZ = this.solids.resolvedZ;
      blocked = this.airPositionBlocked(resolvedX, this.state.pos.y, resolvedZ);
    }
    if (blocked) {
      this.lungeRemaining = 0;
      return;
    }
    this.state.pos.x = resolvedX;
    this.state.pos.z = resolvedZ;
  }

  private airPositionBlocked(x: number, y: number, z: number): boolean {
    if (Math.hypot(x, z) <= this.world.radius && y < this.world.terrainHeight(x, z)) return true;
    for (const island of this.world.islands) {
      const dx = x - island.x;
      const dz = z - island.z;
      const radial = Math.hypot(dx, dz);
      if (radial >= island.radius + CAPSULE_RADIUS) continue;
      const surfaceRadius = Math.min(radial, island.radius);
      const shape = 1 - (surfaceRadius / island.radius) ** 2;
      const top = island.y + 0.6 * shape;
      const underside = island.y - island.depth * shape;
      if (y < top && y + CAPSULE_HEIGHT > underside) return true;
    }
    return false;
  }

  private handleAirJumpPress(): void {
    if (this.state.mode === 'air' && this.coyote > 0) {
      this.jump();
      return;
    }

    const ground = this.world.groundHeight(
      this.state.pos.x,
      this.state.pos.y,
      this.state.pos.z,
    );
    if (this.state.vel.y <= 0 && Number.isFinite(ground) && this.state.pos.y - ground < 0.7) return;

    this.jumpBuffer = 0;
    if (this.state.mode === 'air') this.openGlide();
    else if (this.state.mode === 'glide') this.closeGlide();
  }

  private jump(): void {
    this.state.mode = 'air';
    this.state.modeTime = 0;
    this.state.vel.y = 15;
    this.state.pitch = 0;
    this.jumpBuffer = 0;
    this.coyote = 0;
    this.emit({ type: 'jump', pos: copyPosition(this.state.pos) });
  }

  private openGlide(preserveYaw = false): void {
    const horizontal = Math.hypot(this.state.vel.x, this.state.vel.z);
    if (!preserveYaw && horizontal > 0.05) this.state.yaw = Math.atan2(this.state.vel.x, this.state.vel.z);
    this.state.speed = Math.max(13, Math.hypot(horizontal, this.state.vel.y));
    this.state.pitch = clamp(Math.atan2(this.state.vel.y, Math.max(0.01, horizontal)), -55 * DEG, 35 * DEG);
    this.state.mode = 'glide';
    this.homeTime = 0;
    this.homeBackTime = 0;
    this.rejectedHomeX = Number.NaN;
    this.rejectedHomeY = Number.NaN;
    this.rejectedHomeZ = Number.NaN;
    this.state.modeTime = 0;
    this.setGlideVelocity();
    this.emit({ type: 'glideOpen', pos: copyPosition(this.state.pos) });
  }

  private closeGlide(): void {
    this.setGlideVelocity();
    this.state.mode = 'air';
    this.state.modeTime = 0;
    this.state.bank = 0;
    this.emit({ type: 'glideClose', pos: copyPosition(this.state.pos) });
  }

  private stepGround(input: InputFrame, cameraYaw: number, dt: number): void {
    let desiredX = Math.sin(cameraYaw) * input.moveY - Math.cos(cameraYaw) * input.moveX;
    let desiredZ = Math.cos(cameraYaw) * input.moveY + Math.sin(cameraYaw) * input.moveX;
    const inputLength = Math.hypot(desiredX, desiredZ);
    if (inputLength > 1) {
      desiredX /= inputLength;
      desiredZ /= inputLength;
    }

    let runCap = lerp(11, 16, clamp(this.state.chainHeat, 0, 1));
    if (this.state.dizzy > 0) {
      // Seeing ducks: he goes roughly where he is sent, weaving, or sways about on the spot.
      const daze = this.reel > 0 ? 1 : clamp(this.state.dizzy / 0.7, 0, 1);
      const t = this.dizzyAge;
      if (this.reel > 0) {
        desiredX = 0;
        desiredZ = 0;
      } else if (inputLength > 0.08) {
        const weave = (Math.sin(t * 4.7) + 0.35 * Math.sin(t * 2.1 + 1)) * daze;
        const cos = Math.cos(weave);
        const sin = Math.sin(weave);
        const x = desiredX;
        desiredX = x * cos + desiredZ * sin;
        desiredZ = desiredZ * cos - x * sin;
      } else {
        // A few steps one way, a few the other.
        const sway = Math.sin(t * 3.6) * 0.62 * daze;
        const totter = Math.sin(t * 2.3 + 2.6) * 0.3 * daze;
        desiredX = -Math.cos(this.state.yaw) * sway + Math.sin(this.state.yaw) * totter;
        desiredZ = Math.sin(this.state.yaw) * sway + Math.cos(this.state.yaw) * totter;
      }
      runCap = lerp(runCap, 4.6, daze);
    }
    const targetX = desiredX * runCap;
    const targetZ = desiredZ * runCap;
    const horizontalSpeed = Math.hypot(this.state.vel.x, this.state.vel.z);
    const targetDifference = Math.hypot(targetX - this.state.vel.x, targetZ - this.state.vel.z);
    if (inputLength < 0.001) this.sharpTurn = false;
    else if (this.state.vel.x * targetX + this.state.vel.z * targetZ < -0.01) this.sharpTurn = true;
    else if (targetDifference < 0.05) this.sharpTurn = false;
    let acceleration: number;
    if (this.state.dizzy > 0) acceleration = 22;
    else if (inputLength < 0.001) acceleration = runCap / 0.25;
    else if (horizontalSpeed > runCap && this.landingEase > 0) acceleration = (horizontalSpeed - runCap) / Math.max(this.landingEase, dt);
    else if (this.sharpTurn) acceleration = runCap / 0.2;
    else acceleration = runCap / 0.35;

    const velocity = moveVectorTowards(
      this.state.vel.x,
      this.state.vel.z,
      targetX,
      targetZ,
      acceleration * dt,
      this.movedVelocity,
    );
    this.state.vel.x = velocity.x;
    this.state.vel.z = velocity.z;
    this.state.vel.y = 0;
    this.landingEase = Math.max(0, this.landingEase - dt);

    if (inputLength > 0.08 && this.reel <= 0) {
      this.state.yaw = dampAngle(this.state.yaw, Math.atan2(desiredX, desiredZ), 12, dt);
    }
    this.state.pitch = damp(this.state.pitch, 0, 10, dt);
    this.state.bank = damp(this.state.bank, 0, 10, dt);
    this.sweepGround(dt);
  }

  private sweepGround(dt: number): void {
    const dx = this.state.vel.x * dt;
    const dz = this.state.vel.z * dt;
    const distance = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(distance / 0.25));
    const sx = dx / steps;
    const sz = dz / steps;
    const subDt = dt / steps;

    for (let i = 0; i < steps; i += 1) {
      let x = this.state.pos.x + sx;
      let z = this.state.pos.z + sz;
      const horizontalStep = Math.hypot(sx, sz);
      const intoX = this.state.vel.x;
      const intoZ = this.state.vel.z;
      this.solids.resolveCapsule(
        x, this.state.pos.y, z, this.state.pos.x, this.state.pos.z,
        CAPSULE_RADIUS, CAPSULE_HEIGHT, this.state.vel,
      );
      x = this.solids.resolvedX;
      z = this.solids.resolvedZ;
      let bonked = this.solids.hitTrunk >= 0
        && this.tryBonk(this.solids.hitX, this.solids.hitZ, this.solids.hitNormalX, this.solids.hitNormalZ, intoX, intoZ, this.solids.hitTrunk);
      for (const { def, alive, grow } of this.blossoms) {
        if (!alive || grow < 0.7) continue;
        const ox = x - def.pos.x;
        const oz = z - def.pos.z;
        const reach = CAPSULE_RADIUS + BLOSSOM_TRUNK;
        const gap = Math.hypot(ox, oz);
        if (gap >= reach || gap < 1e-6 || Math.abs(def.pos.y - this.state.pos.y) > 1.5) continue;
        const nx = ox / gap;
        const nz = oz / gap;
        x = def.pos.x + nx * reach;
        z = def.pos.z + nz * reach;
        if (this.tryBonk(def.pos.x + nx * BLOSSOM_TRUNK, def.pos.z + nz * BLOSSOM_TRUNK, nx, nz, intoX, intoZ, -1)) bonked = true;
      }
      const verticalLimit = horizontalStep * Math.tan(50 * DEG) + 0.25;
      const ground = this.world.groundHeight(x, this.state.pos.y + verticalLimit, z);
      const rise = ground - this.state.pos.y;
      if (!Number.isFinite(ground) || rise < -verticalLimit) {
        if (this.state.dizzy > 0) {
          // However giddy, he never staggers off an edge.
          this.state.vel.x = 0;
          this.state.vel.z = 0;
          return;
        }
        this.state.pos.x = x;
        this.state.pos.z = z;
        this.state.mode = 'air';
        this.state.modeTime = 0;
        return;
      }
      if (rise > verticalLimit) {
        this.state.vel.x = 0;
        this.state.vel.z = 0;
        return;
      }

      this.state.pos.x = x;
      this.state.pos.z = z;
      this.state.pos.y = ground;
      if (bonked) return;
      if (islandTopAt(this.world, x, z, ground)) continue;

      this.world.terrainNormal(x, z, this.normal);
      if (this.normal.y < MAX_GROUND_SLOPE) {
        const downhill = Math.hypot(this.normal.x, this.normal.z);
        if (downhill > 1e-5) {
          const slopeSin = Math.sqrt(Math.max(0, 1 - this.normal.y * this.normal.y));
          const slideAcceleration = 28 * slopeSin;
          this.state.vel.x += this.normal.x / downhill * slideAcceleration * subDt;
          this.state.vel.z += this.normal.z / downhill * slideAcceleration * subDt;
          const slideSpeed = Math.hypot(this.state.vel.x, this.state.vel.z);
          if (slideSpeed > 20) {
            this.state.vel.x *= 20 / slideSpeed;
            this.state.vel.z *= 20 / slideSpeed;
          }
        }
      }
    }
  }

  /** Head first into a tree: he bounces off and sees ducks. A swing in progress fends it off. */
  private tryBonk(x: number, z: number, nx: number, nz: number, vx: number, vz: number, id: number): boolean {
    if (this.state.dizzy > 0 || this.bonkCooldown > 0 || this.state.swingTime >= 0) return false;
    const into = -(vx * nx + vz * nz);
    if (into < BONK_SPEED || into < Math.hypot(vx, vz) * BONK_HEAD_ON) return false;
    const strength = clamp((into - BONK_SPEED) / 8, 0, 1);
    this.state.dizzy = lerp(1.9, 2.9, strength);
    this.dizzyAge = 0;
    this.reel = BONK_REEL;
    this.lungeRemaining = 0;
    this.lungeTurn = 0;
    this.state.vel.x = nx * lerp(3.5, 7, strength);
    this.state.vel.z = nz * lerp(3.5, 7, strength);
    this.emit({
      type: 'bonk', pos: { x, y: this.state.pos.y + 1, z }, dir: { x: -nx, y: 0, z: -nz }, strength, id,
    });
    return true;
  }

  private stepDizzy(dt: number): void {
    this.bonkCooldown = Math.max(0, this.bonkCooldown - dt);
    // Counted before the check: grabbing a trunk clears the dizziness, and the reeling must still end.
    this.reel = Math.max(0, this.reel - dt);
    if (this.state.dizzy <= 0) return;
    this.dizzyAge += dt;
    // The wind in his face clears his head.
    const clear = this.state.mode === 'glide' || this.state.mode === 'rescue';
    this.state.dizzy = clear ? 0 : Math.max(0, this.state.dizzy - dt);
    if (this.state.dizzy > 0) return;
    this.reel = 0;
    this.bonkCooldown = BONK_COOLDOWN;
  }

  private stepAir(input: InputFrame, cameraYaw: number, dt: number): void {
    let desiredX = Math.sin(cameraYaw) * input.moveY - Math.cos(cameraYaw) * input.moveX;
    let desiredZ = Math.cos(cameraYaw) * input.moveY + Math.sin(cameraYaw) * input.moveX;
    const inputLength = Math.hypot(desiredX, desiredZ);
    if (inputLength > 1) {
      desiredX /= inputLength;
      desiredZ /= inputLength;
    }
    if (inputLength > 0.05) {
      const acceleration = (11 / 0.35) * 0.6;
      this.state.vel.x += desiredX * acceleration * dt;
      this.state.vel.z += desiredZ * acceleration * dt;
      const horizontal = Math.hypot(this.state.vel.x, this.state.vel.z);
      if (horizontal > 24) {
        this.state.vel.x *= 24 / horizontal;
        this.state.vel.z *= 24 / horizontal;
      }
      this.state.yaw = dampAngle(this.state.yaw, Math.atan2(desiredX, desiredZ), 5, dt);
    }
    this.state.vel.y = Math.max(-45, this.state.vel.y - (this.state.vel.y > 0 ? 28 : 40) * dt);
    this.state.pitch = damp(this.state.pitch, Math.atan2(this.state.vel.y, Math.max(0.01, Math.hypot(this.state.vel.x, this.state.vel.z))), 5, dt);
    this.state.bank = damp(this.state.bank, input.moveX * 20 * DEG, 6, dt);
  }

  private stepGlide(input: InputFrame, dt: number): void {
    const turnT = clamp((this.state.speed - 12) / 33, 0, 1);
    const turnRate = lerp(1.7, 0.95, turnT);
    const steer = squareAxis(input.moveX, input.moveY);
    this.state.yaw -= steer * turnRate * dt;

    let pitchTarget: number;
    if (input.moveY > 0) pitchTarget = -55 * DEG * input.moveY;
    else if (input.moveY < 0) pitchTarget = 35 * DEG * -input.moveY;
    else if (this.state.speed > 17) pitchTarget = 22 * DEG * clamp((this.state.speed - 17) / 12, 0, 1);
    else pitchTarget = -6 * DEG;
    if (this.state.speed < 11 && this.state.pitch > 0) pitchTarget = -12 * DEG;

    let pitchRate = 4;
    let bankTarget = steer * 50 * DEG;
    if (this.homeTime > 0) {
      this.homeTime -= dt;
      const dx = this.homeX - this.state.pos.x;
      const dy = this.homeY - 0.7 - this.state.pos.y;
      const dz = this.homeZ - this.state.pos.z;
      const distance = Math.hypot(dx, dz);
      const turn = wrapAngle(Math.atan2(dx, dz) - this.state.yaw);
      const steeringAgainst = Math.abs(input.moveX) > STEER_DEAD_ZONE
        && Math.abs(turn) > 0.1
        && input.moveX * turn > 0;
      if (input.moveY < -0.6) this.homeBackTime += dt;
      else this.homeBackTime = 0;
      const refused = steeringAgainst || this.homeBackTime > HOME_BACK_HOLD;
      if (refused) {
        this.rejectedHomeX = this.homeX;
        this.rejectedHomeY = this.homeY;
        this.rejectedHomeZ = this.homeZ;
        this.homeTime = 0;
        this.homeBackTime = 0;
      } else if (distance < 2 || Math.abs(turn) > 1.6) {
        this.homeTime = 0;
        this.homeBackTime = 0;
      } else {
        const rate = clamp(turn * 7, -3.4, 3.4);
        this.state.yaw += rate * dt;
        pitchTarget = clamp(Math.atan2(dy, distance), -40 * DEG, 52 * DEG);
        pitchRate = 9;
        bankTarget = clamp(-rate / 3, -1, 1) * 45 * DEG;
      }
    }

    this.state.pitch = damp(this.state.pitch, pitchTarget, pitchRate, dt);
    const acceleration = -24 * Math.sin(this.state.pitch) - 0.0105 * this.state.speed * this.state.speed;
    const nextSpeed = this.state.speed + acceleration * dt;
    this.state.speed = this.state.speed > 45
      ? clamp(nextSpeed, 45, this.state.speed)
      : clamp(nextSpeed, 10, 45);
    this.state.bank = damp(this.state.bank, bankTarget, 7, dt);
    if (this.activeUpdraft < 0) this.setGlideVelocity();
  }

  private setGlideVelocity(): void {
    const horizontal = Math.cos(this.state.pitch) * this.state.speed;
    this.state.vel.x = Math.sin(this.state.yaw) * horizontal;
    this.state.vel.y = Math.sin(this.state.pitch) * this.state.speed;
    this.state.vel.z = Math.cos(this.state.yaw) * horizontal;
  }

  private applyUpdraft(input: InputFrame, dt: number): void {
    let found = -1;
    let updraft: Updraft | undefined;
    for (let i = 0; i < this.world.updrafts.length; i += 1) {
      const candidate = this.world.updrafts[i]!;
      const dx = this.state.pos.x - candidate.x;
      const dz = this.state.pos.z - candidate.z;
      if (dx * dx + dz * dz <= candidate.radius * candidate.radius
        && this.state.pos.y >= candidate.baseY - 1
        && this.state.pos.y <= candidate.topY) {
        found = i;
        updraft = candidate;
        break;
      }
    }
    if (!updraft) {
      this.activeUpdraft = -1;
      return;
    }

    if (found !== this.activeUpdraft) {
      this.emit({ type: 'updraft', pos: copyPosition(this.state.pos) });
      this.activeUpdraft = found;
    }
    if (this.state.mode === 'air' && (input.jump || this.state.vel.y < 0)) this.openGlide(true);

    const desiredHorizontal = Math.cos(this.state.pitch) * this.state.speed * 0.45;
    const targetX = Math.sin(this.state.yaw) * desiredHorizontal;
    const targetZ = Math.cos(this.state.yaw) * desiredHorizontal;
    const eased = moveVectorTowards(
      this.state.vel.x,
      this.state.vel.z,
      targetX,
      targetZ,
      Math.max(2, this.state.speed) * 2.5 * dt,
      this.movedVelocity,
    );
    this.state.vel.x = eased.x;
    this.state.vel.z = eased.z;

    const hasSteering = Math.abs(input.moveX) > 0.05 || Math.abs(input.moveY) > 0.05;
    if (!hasSteering) {
      const centreX = updraft.x - this.state.pos.x;
      const centreZ = updraft.z - this.state.pos.z;
      const distance = Math.hypot(centreX, centreZ);
      if (distance > 1e-5) {
        const pull = Math.min(5, distance * 4);
        this.state.vel.x += centreX / distance * pull;
        this.state.vel.z += centreZ / distance * pull;
      }
    }

    this.state.vel.y = Math.min(15, this.state.vel.y + 20 * dt);
    if (this.state.pos.y + this.state.vel.y * dt >= updraft.topY) {
      const launchSpeed = 14;
      const upward = 6;
      const horizontal = Math.sqrt(launchSpeed * launchSpeed - upward * upward);
      this.state.pos.y = updraft.topY;
      this.state.vel.x = Math.sin(this.state.yaw) * horizontal;
      this.state.vel.y = upward;
      this.state.vel.z = Math.cos(this.state.yaw) * horizontal;
      this.state.speed = launchSpeed;
      this.state.pitch = Math.asin(upward / launchSpeed);
      this.activeUpdraft = -1;
      return;
    }

    if (this.state.mode === 'glide') {
      const measured = Math.hypot(this.state.vel.x, this.state.vel.y, this.state.vel.z);
      this.state.speed = this.state.speed > 45 ? Math.max(45, Math.min(this.state.speed, measured)) : clamp(measured, 10, 45);
      this.state.pitch = Math.asin(clamp(this.state.vel.y / this.state.speed, -1, 1));
    }
  }

  private sweepAir(input: InputFrame, cameraYaw: number, dt: number): void {
    const distance = Math.hypot(this.state.vel.x, this.state.vel.y, this.state.vel.z) * dt;
    const steps = Math.max(1, Math.ceil(distance / 0.25));
    const subDt = dt / steps;

    for (let step = 0; step < steps; step += 1) {
      if (this.state.mode !== 'air' && this.state.mode !== 'glide') return;
      const oldX = this.state.pos.x;
      const oldY = this.state.pos.y;
      const oldZ = this.state.pos.z;
      let x = oldX + this.state.vel.x * subDt;
      let y = oldY + this.state.vel.y * subDt;
      let z = oldZ + this.state.vel.z * subDt;

      let bounced = false;
      if (this.state.vel.y < -2 && this.friends?.tryBounce(oldX, oldY, oldZ, x, y, z, this.state.vel.y)) {
        bounced = true;
      }
      if (!bounced && this.state.vel.y < 0) {
        for (const pad of this.world.bouncePads) {
          if (oldY < pad.pos.y || y > pad.pos.y) continue;
          const fall = oldY - y;
          const crossing = fall > 1e-8 ? clamp((oldY - pad.pos.y) / fall, 0, 1) : 0;
          const crossingX = lerp(oldX, x, crossing);
          const crossingZ = lerp(oldZ, z, crossing);
          const dx = crossingX - pad.pos.x;
          const dz = crossingZ - pad.pos.z;
          const forgivingRadius = pad.radius + 0.3;
          if (dx * dx + dz * dz <= forgivingRadius * forgivingRadius) {
            const impact = -this.state.vel.y;
            this.state.pos.x = crossingX;
            this.state.pos.y = pad.pos.y;
            this.state.pos.z = crossingZ;
            this.state.vel.y = pad.launch;
            this.state.mode = 'air';
            this.state.modeTime = 0;
            this.state.pitch = 0;
            this.emit({ type: 'bounce', pos: copyPosition(this.state.pos), impact });
            bounced = true;
            break;
          }
        }
      }
      if (bounced) continue;

      for (const island of this.world.islands) {
        const dx = x - island.x;
        const dz = z - island.z;
        const radial = Math.hypot(dx, dz);
        if (radial >= island.radius + CAPSULE_RADIUS) continue;
        const surfaceRadius = Math.min(radial, island.radius);
        const q = surfaceRadius / island.radius;
        const shape = 1 - q * q;
        const top = island.y + 0.6 * shape;
        const underside = island.y - island.depth * shape;
        if (y >= top || y + CAPSULE_HEIGHT <= underside) continue;
        this.tricks.notifyCollision();

        const oldDx = oldX - island.x;
        const oldDz = oldZ - island.z;
        const oldRadius = Math.min(Math.hypot(oldDx, oldDz), island.radius);
        const oldShape = 1 - (oldRadius / island.radius) ** 2;
        const oldTop = island.y + 0.6 * oldShape;
        const oldUnderside = island.y - island.depth * oldShape;

        if (this.state.vel.y > 0 && oldY >= oldTop - 0.03) {
          // Skimming up over the dome: he stays on top, never pushed through to the underside.
          y = top + 0.001;
          continue;
        }
        if (this.state.vel.y <= 0 && oldY >= oldTop - 0.03 && radial <= island.radius) {
          if (this.tricks.active) {
            y = top + 0.001;
            this.state.vel.y = 0;
            continue;
          }
          this.state.pos.x = x;
          this.state.pos.y = top;
          this.state.pos.z = z;
          this.land(-this.state.vel.y);
          return;
        }

        const sidePenetration = island.radius + CAPSULE_RADIUS - radial;
        const undersidePenetration = y + CAPSULE_HEIGHT - underside;
        const cameFromBelow = oldY + CAPSULE_HEIGHT <= oldUnderside + 0.04;
        if (cameFromBelow || (this.state.vel.y > 0 && undersidePenetration < sidePenetration)) {
          y = underside - CAPSULE_HEIGHT - 0.001;
          if (this.state.vel.y > 0) this.state.vel.y = 0;
        } else {
          let nx: number;
          let nz: number;
          if (radial > 1e-5) {
            nx = dx / radial;
            nz = dz / radial;
          } else {
            const velocityLength = Math.hypot(this.state.vel.x, this.state.vel.z) || 1;
            nx = -this.state.vel.x / velocityLength;
            nz = -this.state.vel.z / velocityLength;
          }
          x = island.x + nx * (island.radius + CAPSULE_RADIUS + 0.001);
          z = island.z + nz * (island.radius + CAPSULE_RADIUS + 0.001);
          const inward = this.state.vel.x * nx + this.state.vel.z * nz;
          if (inward < 0) {
            this.state.vel.x -= inward * nx;
            this.state.vel.z -= inward * nz;
          }
        }
      }

      const radialFromWorld = Math.hypot(x, z);
      if (radialFromWorld <= this.world.radius) {
        const terrain = this.world.terrainHeight(x, z);
        if (y < terrain) {
          this.tricks.notifyCollision();
          this.world.terrainNormal(x, z, this.normal);
          const oldTerrain = this.world.terrainHeight(oldX, oldZ);
          if (this.state.vel.y <= 0 && this.normal.y >= MAX_GROUND_SLOPE && oldY >= oldTerrain - 0.03 && !this.tricks.active) {
            this.state.pos.x = x;
            this.state.pos.y = terrain;
            this.state.pos.z = z;
            this.land(-this.state.vel.y);
            return;
          }
          const intoSurface = this.state.vel.x * this.normal.x + this.state.vel.y * this.normal.y + this.state.vel.z * this.normal.z;
          if (intoSurface < 0) {
            this.state.vel.x -= intoSurface * this.normal.x;
            this.state.vel.y -= intoSurface * this.normal.y;
            this.state.vel.z -= intoSurface * this.normal.z;
          }
          // He slides on along the rock. Putting him back where he was would hold him there for good.
          x = oldX + this.state.vel.x * subDt;
          y = oldY + this.state.vel.y * subDt;
          z = oldZ + this.state.vel.z * subDt;
          const slope = Math.hypot(this.normal.x, this.normal.z);
          if (this.normal.y < MAX_GROUND_SLOPE) {
            const outX = this.normal.x / slope;
            const outZ = this.normal.z / slope;
            // Only a little at a time, so that he never jumps: eased out from it, or else let down beside it.
            for (let push = 0; push < 3 && y < this.world.terrainHeight(x, z); push += 1) {
              x += outX * 0.03;
              z += outZ * 0.03;
            }
            if (this.world.terrainHeight(x, z) - y > 0.1) {
              x = oldX + outX * 0.09;
              y = oldY;
              z = oldZ + outZ * 0.09;
            }
            if (this.state.mode === 'glide') this.turnFromCliff(outX, outZ, subDt);
          }
          y = Math.max(y, this.world.terrainHeight(x, z) + 0.001);
        }
      }

      const approachX = this.state.vel.x;
      const approachZ = this.state.vel.z;
      this.solids.resolveCapsule(
        x, y, z, oldX, oldZ, CAPSULE_RADIUS, CAPSULE_HEIGHT,
        this.state.vel, this.state.mode === 'glide',
      );
      x = this.solids.resolvedX;
      z = this.solids.resolvedZ;
      if (this.solids.collided) {
        if (this.state.mode === 'air' && this.solids.hitTrunk >= 0) {
          this.state.pos.x = x;
          this.state.pos.y = y;
          this.state.pos.z = z;
          if (this.climb.tryGrab(this.solids.hitTrunk, input, cameraYaw, approachX, approachZ)) return;
        }
        this.tricks.notifyCollision();
      }
      if (this.solids.collided && this.state.mode === 'glide') {
        this.state.yaw = Math.atan2(this.state.vel.x, this.state.vel.z);
      }

      this.state.pos.x = x;
      this.state.pos.y = y;
      this.state.pos.z = z;
    }
  }

  /** Brings a glide that meets a cliff round to run along it and a little away from it. */
  private turnFromCliff(outX: number, outZ: number, dt: number): void {
    const headX = Math.sin(this.state.yaw);
    const headZ = Math.cos(this.state.yaw);
    if (headX * outX + headZ * outZ > 0.4) return;
    const side = headX * outZ - headZ * outX >= 0 ? 1 : -1;
    const wanted = Math.atan2(outX * 0.5 + outZ * side, outZ * 0.5 - outX * side);
    this.state.yaw = wrapAngle(this.state.yaw + clamp(wrapAngle(wanted - this.state.yaw), -10 * dt, 10 * dt));
  }

  private land(impact: number): void {
    this.climb.land();
    const horizontal = Math.hypot(this.state.vel.x, this.state.vel.z);
    if (horizontal > 24) {
      this.state.vel.x *= 24 / horizontal;
      this.state.vel.z *= 24 / horizontal;
    }
    this.state.vel.y = 0;
    this.state.mode = 'ground';
    this.state.modeTime = 0;
    this.state.pitch = 0;
    this.state.bank = 0;
    this.state.flipPitch = 0;
    this.state.flipRoll = 0;
    this.state.perch = -1;
    this.state.coasting = -1;
    this.landingEase = 1.5;
    this.emit({ type: 'land', pos: copyPosition(this.state.pos), impact });
    if (impact >= 22) {
      const radius = lerp(4, 10, clamp((impact - 22) / 20, 0, 1));
      this.emit({ type: 'slam', pos: copyPosition(this.state.pos), radius, impact });
    }
    if (this.jumpBuffer > 0) this.jump();
  }

  private beginRescue(): void {
    const duration = 3.6;
    this.state.mode = 'rescue';
    this.state.modeTime = 0;
    this.rescueStartX = this.state.pos.x;
    this.rescueStartY = this.state.pos.y;
    this.rescueStartZ = this.state.pos.z;
    const outward = Math.atan2(this.state.pos.x - this.world.spawn.pos.x, this.state.pos.z - this.world.spawn.pos.z);
    this.rescueTargetX = this.world.spawn.pos.x + Math.sin(outward) * 3;
    this.rescueTargetZ = this.world.spawn.pos.z + Math.cos(outward) * 3;
    this.rescueTargetY = this.world.terrainHeight(this.rescueTargetX, this.rescueTargetZ);
    this.rescueVelocityY = (this.rescueTargetY - this.rescueStartY + 14 * duration * duration) / duration;
    this.state.yaw = Math.atan2(this.rescueTargetX - this.rescueStartX, this.rescueTargetZ - this.rescueStartZ);
    this.state.bank = 0;
    this.emit({ type: 'rescue', pos: copyPosition(this.state.pos) });
  }

  private stepRescue(dt: number): void {
    const oldX = this.state.pos.x;
    const oldZ = this.state.pos.z;
    const duration = 3.6;
    const time = Math.min(duration, this.state.modeTime);
    const t = time / duration;
    this.state.pos.x = lerp(this.rescueStartX, this.rescueTargetX, t);
    this.state.pos.z = lerp(this.rescueStartZ, this.rescueTargetZ, t);
    this.state.pos.y = this.rescueStartY + this.rescueVelocityY * time - 14 * time * time;
    this.solids.resolvePlayer(this.state, oldX, oldZ);
    if (Math.hypot(this.state.pos.x, this.state.pos.z) <= this.world.radius) {
      this.state.pos.y = Math.max(
        this.state.pos.y,
        this.world.terrainHeight(this.state.pos.x, this.state.pos.z) + 0.001,
      );
    }
    this.state.vel.x = (this.rescueTargetX - this.rescueStartX) / duration;
    this.state.vel.z = (this.rescueTargetZ - this.rescueStartZ) / duration;
    this.state.vel.y = this.rescueVelocityY - 28 * time;
    this.state.pitch = Math.atan2(this.state.vel.y, Math.hypot(this.state.vel.x, this.state.vel.z));
    this.state.speed = Math.hypot(this.state.vel.x, this.state.vel.y, this.state.vel.z);
    if (this.state.modeTime >= duration) {
      this.state.pos.x = this.rescueTargetX;
      this.state.pos.y = this.rescueTargetY;
      this.state.pos.z = this.rescueTargetZ;
      this.state.vel.x = 0;
      this.state.vel.y = 0;
      this.state.vel.z = 0;
      this.state.mode = 'ground';
      this.state.modeTime = 0;
      this.state.pitch = 0;
      this.state.speed = 0;
      this.coyote = 0.1;
      this.emit({ type: 'land', pos: copyPosition(this.state.pos), impact: 6 });
    }
  }
}
