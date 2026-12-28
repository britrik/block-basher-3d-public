import { clamp, dampAngle, lerp } from '../core/math';
import type { InputFrame, PlayerState, SceneryTree, SimEvent, Vec3, World } from './types';

const PLAYER_RADIUS = 0.45;
const HANG_DROP = 1.35;
const HANG_INSET = 0.4;
const SHIMMY_SPEED = 2.2;
const SWING_LIMIT = 0.95;
const SWING_FREQUENCY = Math.PI * 2 / 1.6;
const DEG = Math.PI / 180;

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

function branchYaw(tree: SceneryTree): number {
  return Math.atan2(tree.branch.dirX, tree.branch.dirZ);
}

function safeBranchStart(tree: SceneryTree): number {
  return Math.max(0.9, tree.trunkRadius + PLAYER_RADIUS + 0.02);
}

/** Places the player at the requested point of a branch, with no controller state required. */
export function placeHangingPlayer(world: World, player: PlayerState): void {
  const tree = world.trees[world.homeTree]!;
  const alongForXZero = Math.abs(tree.branch.dirX) > 1e-5 ? -tree.x / tree.branch.dirX : safeBranchStart(tree);
  const along = clamp(alongForXZero, safeBranchStart(tree), tree.branch.length - HANG_INSET);
  player.mode = 'hang';
  player.modeTime = 0;
  player.perch = world.homeTree;
  player.yaw = branchYaw(tree);
  player.pos.x = tree.x + tree.branch.dirX * along;
  player.pos.y = tree.branch.y - HANG_DROP;
  player.pos.z = tree.z + tree.branch.dirZ * along;
  player.vel.x = 0;
  player.vel.y = 0;
  player.vel.z = 0;
  player.speed = 0;
  player.pitch = 0;
  player.bank = 0;
  player.swing = 0;
  player.flipPitch = 0;
  player.flipRoll = 0;
  player.coasting = -1;
}

/** Hanging and trunk movement. The player controller keeps ordinary air and ground movement separate. */
export class ClimbController {
  private branchAlong = 0;
  private swingVelocity = 0;
  private trunkHold = 0;
  private topTime = 0;
  private climbHeld = false;
  private topStartAngle = 0;
  private topStartY = 0;
  private regrabDelay = 0;
  private blockedPerch = -1;
  private aerialTime = 0;
  private aerialDuration = 0;
  /** 1 unwinds an upside-down drop, 2 performs a backwards somersault. */
  private aerialKind = 0;

  constructor(
    private readonly world: World,
    private readonly player: PlayerState,
    private readonly emit: (event: SimEvent) => void,
  ) {
    if (player.mode === 'hang') this.readBranchAlong();
  }

  advance(dt: number): void {
    this.regrabDelay = Math.max(0, this.regrabDelay - dt);
    if (this.blockedPerch >= 0) {
      const tree = this.world.trees[this.blockedPerch]!;
      if (this.player.mode === 'ground'
        || Math.hypot(this.player.pos.x - tree.x, this.player.pos.z - tree.z) > tree.branch.length + 1) {
        this.blockedPerch = -1;
      }
    }
    if (this.aerialKind === 0) return;
    this.aerialTime += dt;
    const t = clamp(this.aerialTime / this.aerialDuration, 0, 1);
    const eased = t * t * (3 - 2 * t);
    if (this.aerialKind === 1) this.player.flipPitch = Math.PI * (1 - eased);
    else this.player.flipPitch = -Math.PI * 2 * eased;
    if (t < 1) return;
    this.player.flipPitch = 0;
    this.aerialKind = 0;
  }

  /** Landing ends a somersault, however far round he was. */
  land(): void {
    this.aerialKind = 0;
  }

  /** Handles a perched frame. Returns true while ordinary movement must not run. */
  step(input: InputFrame, cameraYaw: number, jumpPressed: boolean, dt: number): boolean {
    if (this.player.mode === 'hang') {
      if (jumpPressed) this.leaveHang(input, cameraYaw);
      else this.stepHang(input, cameraYaw, dt);
      return true;
    }
    if (this.player.mode === 'climb') {
      if (jumpPressed) this.leapFromTrunk();
      else this.stepClimb(input, dt);
      return true;
    }
    return false;
  }

  tryGrab(treeId: number, input: InputFrame, cameraYaw: number, approachX = this.player.vel.x, approachZ = this.player.vel.z): boolean {
    if (this.regrabDelay > 0 || treeId === this.blockedPerch || this.player.swingTime >= 0 || this.player.mode !== 'air') return false;
    const tree = this.world.trees[treeId];
    if (!tree) return false;
    const dx = this.player.pos.x - tree.x;
    const dz = this.player.pos.z - tree.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 1e-6) return false;
    const nx = dx / distance;
    const nz = dz / distance;
    const desiredX = Math.sin(cameraYaw) * input.moveY - Math.cos(cameraYaw) * input.moveX;
    const desiredZ = Math.cos(cameraYaw) * input.moveY + Math.sin(cameraYaw) * input.moveX;
    const movingIn = approachX * nx + approachZ * nz < -0.15;
    const steeringIn = desiredX * nx + desiredZ * nz < -0.18;
    if (!movingIn && !steeringIn) return false;

    const radius = tree.trunkRadius + PLAYER_RADIUS + 0.001;
    this.player.pos.x = tree.x + nx * radius;
    this.player.pos.z = tree.z + nz * radius;
    this.player.pos.y = clamp(this.player.pos.y, tree.y, tree.branch.y - 0.5);
    this.player.vel.x = 0;
    this.player.vel.y = 0;
    this.player.vel.z = 0;
    this.player.speed = 0;
    this.player.mode = 'climb';
    this.player.modeTime = 0;
    this.player.perch = treeId;
    this.player.yaw = Math.atan2(-nx, -nz);
    this.player.pitch = 0;
    this.player.bank = 0;
    this.player.swing = 0;
    this.player.dizzy = 0;
    this.topTime = 0;
    this.climbHeld = false;
    this.trunkHold = 0;
    this.aerialKind = 0;
    this.player.flipPitch = 0;
    this.emit({ type: 'perch', action: 'grab', pos: copyPosition(this.player.pos), id: tree.id });
    return true;
  }

  private readBranchAlong(): void {
    const tree = this.world.trees[this.player.perch];
    if (!tree) return;
    this.branchAlong = clamp(
      (this.player.pos.x - tree.x) * tree.branch.dirX + (this.player.pos.z - tree.z) * tree.branch.dirZ,
      safeBranchStart(tree), tree.branch.length - HANG_INSET,
    );
  }

  private stepHang(input: InputFrame, cameraYaw: number, dt: number): void {
    const tree = this.world.trees[this.player.perch];
    if (!tree) return;
    const desiredX = Math.sin(cameraYaw) * input.moveY - Math.cos(cameraYaw) * input.moveX;
    const desiredZ = Math.cos(cameraYaw) * input.moveY + Math.sin(cameraYaw) * input.moveX;
    const alongInput = desiredX * tree.branch.dirX + desiredZ * tree.branch.dirZ;
    const rightX = -tree.branch.dirZ;
    const rightZ = tree.branch.dirX;
    const acrossInput = desiredX * rightX + desiredZ * rightZ;
    const minimum = safeBranchStart(tree);
    const maximum = tree.branch.length - HANG_INSET;
    this.branchAlong = clamp(this.branchAlong + alongInput * SHIMMY_SPEED * dt, minimum, maximum);

    const acceleration = -SWING_FREQUENCY * SWING_FREQUENCY * Math.sin(this.player.swing) + acrossInput * 13;
    this.swingVelocity = (this.swingVelocity + acceleration * dt) * Math.exp(-0.65 * dt);
    this.player.swing = clamp(this.player.swing + this.swingVelocity * dt, -SWING_LIMIT, SWING_LIMIT);
    if (Math.abs(this.player.swing) >= SWING_LIMIT - 1e-6 && this.swingVelocity * this.player.swing > 0) this.swingVelocity = 0;

    const horizontal = Math.sin(this.player.swing) * HANG_DROP;
    this.player.pos.x = tree.x + tree.branch.dirX * this.branchAlong + rightX * horizontal;
    this.player.pos.y = tree.branch.y - Math.cos(this.player.swing) * HANG_DROP;
    this.player.pos.z = tree.z + tree.branch.dirZ * this.branchAlong + rightZ * horizontal;
    this.player.yaw = dampAngle(this.player.yaw, branchYaw(tree), 14, dt);
    this.player.vel.x = 0;
    this.player.vel.y = 0;
    this.player.vel.z = 0;
    this.player.speed = Math.abs(this.swingVelocity) * HANG_DROP;
    this.player.pitch = 0;
    this.player.bank = 0;

    if (this.branchAlong <= minimum + 0.015 && alongInput < -0.35) this.trunkHold += dt;
    else this.trunkHold = 0;
    if (this.trunkHold >= 0.25) this.returnToTrunk(tree);
  }

  private leaveHang(input: InputFrame, cameraYaw: number): void {
    const tree = this.world.trees[this.player.perch]!;
    const desiredX = Math.sin(cameraYaw) * input.moveY - Math.cos(cameraYaw) * input.moveX;
    const desiredZ = Math.cos(cameraYaw) * input.moveY + Math.sin(cameraYaw) * input.moveX;
    const amount = Math.hypot(desiredX, desiredZ);
    const swingEnergy = clamp(Math.hypot(
      this.player.swing / SWING_LIMIT,
      this.swingVelocity / (SWING_FREQUENCY * SWING_LIMIT),
    ), 0, 1);
    if (amount > 0.15) {
      const inverse = 1 / amount;
      const speed = 5 + 9 * swingEnergy;
      this.player.vel.x = desiredX * inverse * speed;
      this.player.vel.z = desiredZ * inverse * speed;
      this.player.vel.y = 8 + 5 * swingEnergy;
      this.player.yaw = Math.atan2(this.player.vel.x, this.player.vel.z);
    } else {
      this.player.vel.x = 0;
      this.player.vel.z = 0;
      this.player.vel.y = 2;
      this.player.yaw = cameraYaw;
    }
    this.player.mode = 'air';
    this.player.modeTime = 0;
    this.blockedPerch = this.player.perch;
    this.player.perch = -1;
    this.player.swing = 0;
    this.player.speed = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    this.player.flipPitch = Math.PI;
    this.aerialKind = 1;
    this.aerialTime = 0;
    this.aerialDuration = 0.5;
    this.regrabDelay = 0.45;
    this.emit({ type: 'perch', action: 'drop', pos: copyPosition(this.player.pos), id: tree.id });
  }

  private stepClimb(input: InputFrame, dt: number): void {
    const tree = this.world.trees[this.player.perch];
    if (!tree) return;
    if (this.topTime > 0) {
      this.stepTopTransition(tree, dt);
      return;
    }
    let dx = this.player.pos.x - tree.x;
    let dz = this.player.pos.z - tree.z;
    let angle = Math.atan2(dx, dz);
    const radius = tree.trunkRadius + PLAYER_RADIUS + 0.001;
    angle += input.moveX * 2.6 / radius * dt;
    if (input.moveY < 0.2) this.climbHeld = false;
    const vertical = this.climbHeld ? 0 : input.moveY;
    this.player.pos.y += (vertical >= 0 ? vertical * 4.2 : vertical * 5) * dt;
    dx = Math.sin(angle) * radius;
    dz = Math.cos(angle) * radius;
    this.player.pos.x = tree.x + dx;
    this.player.pos.z = tree.z + dz;
    this.player.yaw = dampAngle(this.player.yaw, Math.atan2(-dx, -dz), 14, dt);
    this.player.vel.x = 0;
    this.player.vel.y = 0;
    this.player.vel.z = 0;
    this.player.speed = Math.hypot(input.moveX * 2.6, vertical * (vertical >= 0 ? 4.2 : 5));
    this.player.pitch = 0;
    this.player.bank = 0;

    const top = tree.branch.y - 0.5;
    if (this.player.pos.y >= top) {
      this.player.pos.y = top;
      if (vertical > 0.2) {
        this.topTime = 1e-6;
        this.topStartAngle = angle;
        this.topStartY = this.player.pos.y;
      }
    }
    if (this.player.pos.y > tree.y || input.moveY >= -0.05) return;
    this.player.pos.y = this.world.groundHeight(this.player.pos.x, tree.y + 0.5, this.player.pos.z);
    if (!Number.isFinite(this.player.pos.y)) this.player.pos.y = tree.y;
    this.player.mode = 'ground';
    this.player.modeTime = 0;
    this.player.perch = -1;
    this.player.speed = 0;
  }

  private stepTopTransition(tree: SceneryTree, dt: number): void {
    this.topTime += dt;
    const t = clamp(this.topTime / 0.35, 0, 1);
    const eased = t * t * (3 - 2 * t);
    const targetAngle = branchYaw(tree);
    let delta = targetAngle - this.topStartAngle;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    const angle = this.topStartAngle + delta * eased;
    const startRadius = tree.trunkRadius + PLAYER_RADIUS + 0.001;
    const targetRadius = safeBranchStart(tree);
    const radius = lerp(startRadius, targetRadius, eased);
    this.player.pos.x = tree.x + Math.sin(angle) * radius;
    this.player.pos.y = lerp(this.topStartY, tree.branch.y - HANG_DROP, eased);
    this.player.pos.z = tree.z + Math.cos(angle) * radius;
    this.player.yaw = dampAngle(this.player.yaw, targetAngle, 14, dt);
    this.player.speed = Math.hypot(targetRadius - startRadius, HANG_DROP - (tree.branch.y - this.topStartY)) / 0.35;
    if (t < 1) return;
    this.player.mode = 'hang';
    this.player.modeTime = 0;
    this.branchAlong = targetRadius;
    this.player.swing = 0;
    this.swingVelocity = 0;
    this.topTime = 0;
    this.trunkHold = 0;
    this.emit({ type: 'perch', action: 'hang', pos: copyPosition(this.player.pos), id: tree.id });
  }

  private returnToTrunk(tree: SceneryTree): void {
    const radius = tree.trunkRadius + PLAYER_RADIUS + 0.001;
    this.player.pos.x = tree.x + tree.branch.dirX * radius;
    this.player.pos.y = tree.branch.y - HANG_DROP;
    this.player.pos.z = tree.z + tree.branch.dirZ * radius;
    this.player.mode = 'climb';
    this.player.modeTime = 0;
    // The direction still held may mean up the trunk, which would send him straight back out.
    this.climbHeld = true;
    this.player.swing = 0;
    this.swingVelocity = 0;
    this.trunkHold = 0;
  }

  private leapFromTrunk(): void {
    const tree = this.world.trees[this.player.perch]!;
    const dx = this.player.pos.x - tree.x;
    const dz = this.player.pos.z - tree.z;
    const inverse = 1 / Math.max(1e-6, Math.hypot(dx, dz));
    this.player.vel.x = dx * inverse * 8;
    this.player.vel.y = 11;
    this.player.vel.z = dz * inverse * 8;
    this.player.yaw = Math.atan2(this.player.vel.x, this.player.vel.z);
    this.player.mode = 'air';
    this.player.modeTime = 0;
    this.blockedPerch = this.player.perch;
    this.player.perch = -1;
    this.player.swing = 0;
    this.player.speed = Math.hypot(8, 11);
    this.player.flipPitch = 0;
    this.aerialKind = 2;
    this.aerialTime = 0;
    this.aerialDuration = 0.6;
    this.regrabDelay = 0.45;
    this.emit({ type: 'perch', action: 'leap', pos: copyPosition(this.player.pos), id: tree.id });
  }
}
