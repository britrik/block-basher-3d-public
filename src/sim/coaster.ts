import { clamp, lerp, wrapAngle } from '../core/math';
import type { Coaster, CoasterSample, InputFrame, PlayerState, SimEvent, Vec3, World } from './types';

const DEG = Math.PI / 180;
const STEP = 0.25;
const START_X = -4.4;
const START_Y = 34;
const START_Z = 34;

/** Changes over its length, eased so that every join is smooth. Yaw turns left when positive; roll leans right. */
interface Segment {
  readonly length: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  /** Speed reached by its end, m/s. */
  readonly speed: number;
  /** Metres moved sideways, to the right. */
  readonly shift: number;
  readonly mark: 'crest' | 'drop' | undefined;
}

function segment(
  length: number, yaw: number, pitch: number, roll: number, speed: number,
  extra: { shift?: number; mark?: 'crest' | 'drop' } = {},
): Segment {
  return { length, yaw: yaw * DEG, pitch: pitch * DEG, roll: roll * DEG, speed, shift: extra.shift ?? 0, mark: extra.mark };
}

/**
 * Fixed after a clearance search against terrain, islands, trees, mushrooms, floaters and the track itself.
 * The speeds are paced for the feeling rather than for strict energy: a real fall of this size would
 * whip him round the loop in under a second.
 */
const SEGMENTS: readonly Segment[] = [
  // The lift, and a long look at what is coming.
  segment(14, 0, 32, 0, 15), segment(48, -108, 0, 0, 15), segment(48, 38, 0, 0, 15), segment(16, 0, -32, 0, 13),
  segment(8, 0, 0, 0, 13, { mark: 'crest' }),
  // Over the edge of the world, and round to the left just above the cloud.
  segment(18, 0, -66, 0, 24, { mark: 'drop' }), segment(88, 0, 0, 0, 48), segment(30, 0, 66, 0, 46),
  segment(12, 13.76, 0, -50, 45), segment(80, 144.48, 0, 0, 42), segment(12, 13.76, 0, 50, 41),
  segment(16, 0, 40, 0, 37), segment(51, -31, 0, 0, 27), segment(16, 0, -40, 0, 26),
  // The loop slips sideways, so that its exit clears its entry.
  segment(72, 0, 360, 0, 26, { shift: 8 }), segment(10, 37, 0, 0, 27),
  segment(12, 0, 34, 0, 24), segment(18, 0, -68, 0, 21, { mark: 'drop' }), segment(24, 0, 68, 0, 27),
  segment(18, 0, -68, 0, 21, { mark: 'drop' }), segment(24, 0, 68, 0, 27),
  segment(18, 0, -68, 0, 21, { mark: 'drop' }), segment(12, 0, 34, 0, 27),
  segment(10, 74, 0, 0, 26),
  segment(10, 0, 14, 60, 25), segment(24, 0, -28, 240, 25), segment(10, 0, 14, 60, 25),
  // A right-handed helix, going down, and home.
  segment(12, -20.34, -7, 58, 26), segment(82, -298.32, 0, 0, 27), segment(12, -20.34, 7, -58, 28),
  segment(14, 48, 0, 0, 28), segment(41, 21, 0, 0, 28),
];

/** Zero rate and zero change of rate at both ends. */
function angleEase(u: number): number {
  return u * u * u * (u * (6 * u - 15) + 10);
}

class IntegratedCoaster implements Coaster {
  readonly length: number;
  private readonly xs: Float32Array;
  private readonly ys: Float32Array;
  private readonly zs: Float32Array;
  private readonly yaws: Float32Array;
  private readonly pitches: Float32Array;
  private readonly rolls: Float32Array;
  private readonly speeds: Float32Array;
  /** Where the moments worth an event begin. */
  readonly marks: ReadonlyArray<{ s: number; action: 'crest' | 'drop' }>;

  constructor() {
    this.length = SEGMENTS.reduce((total, part) => total + part.length, 0);
    const count = Math.round(this.length / STEP) + 1;
    this.xs = new Float32Array(count);
    this.ys = new Float32Array(count);
    this.zs = new Float32Array(count);
    this.yaws = new Float32Array(count);
    this.pitches = new Float32Array(count);
    this.rolls = new Float32Array(count);
    this.speeds = new Float32Array(count);
    const marks: Array<{ s: number; action: 'crest' | 'drop' }> = [];
    this.xs[0] = START_X;
    this.ys[0] = START_Y;
    this.zs[0] = START_Z;

    let x = START_X;
    let y = START_Y;
    let z = START_Z;
    let yaw = 0;
    let pitch = 0;
    let roll = 0;
    let speed = SEGMENTS[0]!.speed;
    this.speeds[0] = speed;
    let sampleIndex = 0;
    for (const part of SEGMENTS) {
      const steps = Math.round(part.length / STEP);
      if (part.mark) marks.push({ s: sampleIndex * STEP, action: part.mark });
      for (let local = 1; local <= steps; local += 1) {
        const middle = angleEase((local - 0.5) / steps);
        const tangentYaw = yaw + part.yaw * middle;
        const tangentPitch = pitch + part.pitch * middle;
        const horizontal = Math.cos(tangentPitch);
        const end = angleEase(local / steps);
        const slip = part.shift * (end - angleEase((local - 1) / steps));
        x += Math.sin(tangentYaw) * horizontal * STEP - Math.cos(tangentYaw) * slip;
        y += Math.sin(tangentPitch) * STEP;
        z += Math.cos(tangentYaw) * horizontal * STEP + Math.sin(tangentYaw) * slip;
        sampleIndex += 1;
        this.xs[sampleIndex] = x;
        this.ys[sampleIndex] = y;
        this.zs[sampleIndex] = z;
        this.yaws[sampleIndex] = yaw + part.yaw * end;
        this.pitches[sampleIndex] = pitch + part.pitch * end;
        this.rolls[sampleIndex] = roll + part.roll * end;
        this.speeds[sampleIndex] = lerp(speed, part.speed, local / steps);
      }
      yaw += part.yaw;
      pitch += part.pitch;
      roll += part.roll;
      speed = part.speed;
      this.yaws[sampleIndex] = yaw;
      this.pitches[sampleIndex] = pitch;
      this.rolls[sampleIndex] = roll;
    }
    this.marks = marks;
  }

  speedAt(s: number): number {
    return this.speeds[Math.round(clamp(s, 0, this.length) / STEP)]!;
  }

  sample(s: number, out: CoasterSample): CoasterSample {
    const index = clamp(s, 0, this.length) / STEP;
    const lower = Math.min(this.xs.length - 1, Math.floor(index));
    const upper = Math.min(this.xs.length - 1, lower + 1);
    const t = index - lower;
    out.pos.x = lerp(this.xs[lower]!, this.xs[upper]!, t);
    out.pos.y = lerp(this.ys[lower]!, this.ys[upper]!, t);
    out.pos.z = lerp(this.zs[lower]!, this.zs[upper]!, t);
    out.yaw = lerp(this.yaws[lower]!, this.yaws[upper]!, t);
    out.pitch = lerp(this.pitches[lower]!, this.pitches[upper]!, t);
    out.roll = lerp(this.rolls[lower]!, this.rolls[upper]!, t);
    return out;
  }
}

let sharedCoaster: IntegratedCoaster | undefined;

export function createCoaster(): IntegratedCoaster {
  if (!sharedCoaster) sharedCoaster = new IntegratedCoaster();
  return sharedCoaster;
}

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

const BOARD_TIME = 0.5;
/** After leaving in the middle of a loop or a roll he rights himself in this long. */
const RIGHTING_TIME = 0.45;

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Boards and carries the player along the immutable centreline. */
export class CoasterRide {
  private readonly query: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  private leaveCooldown = 0;
  private rideTime = 0;
  private boardTime = 0;
  private boardX = 0;
  private boardY = 0;
  private boardZ = 0;
  private lateral = 0;
  private lateralSpeed = 0;
  private boardVelX = 0;
  private boardVelY = 0;
  private boardVelZ = 0;
  private boardYaw = 0;
  private boardPitch = 0;
  private boardBank = 0;
  private nextMark = 0;
  private farFor = 0;
  private farX = 0;
  private farY = 0;
  private farZ = 0;
  private righting = 0;
  private rightPitch = 0;
  private rightRoll = 0;
  private readonly track = createCoaster();

  constructor(
    private readonly world: World,
    private readonly player: PlayerState,
    private readonly emit: (event: SimEvent) => void,
  ) {}

  /** Returns true when coaster movement owns this frame. */
  step(input: InputFrame, jumpPressed: boolean, dt: number): boolean {
    this.leaveCooldown = Math.max(0, this.leaveCooldown - dt);
    if (this.player.coasting < 0) {
      this.stepRighting(dt);
      this.tryBoard();
      if (this.player.coasting < 0) return false;
    }

    if (jumpPressed && this.rideTime > 0.1) {
      this.leave('leave');
      return true;
    }

    const oldS = this.player.coasting;
    this.rideTime += dt;
    this.boardTime = Math.min(BOARD_TIME, this.boardTime + dt);
    this.world.coaster.sample(oldS, this.query);
    const wanted = this.track.speedAt(oldS + 1);
    this.player.speed = clamp(this.player.speed + clamp((wanted - this.player.speed) * 5, -24, 34) * dt, 13, 48);
    this.player.coasting = Math.min(this.world.coaster.length, oldS + this.player.speed * dt);
    this.world.coaster.sample(this.player.coasting, this.query);

    const lateralTarget = clamp(input.moveX, -1, 1) * 2.2;
    const lateralAcceleration = (lateralTarget - this.lateral) * 18 - this.lateralSpeed * 7;
    this.lateralSpeed += lateralAcceleration * dt;
    this.lateral = clamp(this.lateral + this.lateralSpeed * dt, -2.2, 2.2);

    const baseRightX = -Math.cos(this.query.yaw);
    const baseRightZ = Math.sin(this.query.yaw);
    const upX = -Math.sin(this.query.yaw) * Math.sin(this.query.pitch);
    const upY = Math.cos(this.query.pitch);
    const upZ = -Math.cos(this.query.yaw) * Math.sin(this.query.pitch);
    const cosRoll = Math.cos(this.query.roll);
    const sinRoll = Math.sin(this.query.roll);
    const rightX = baseRightX * cosRoll + upX * sinRoll;
    const rightY = upY * sinRoll;
    const rightZ = baseRightZ * cosRoll + upZ * sinRoll;
    let x = this.query.pos.x + rightX * this.lateral;
    let y = this.query.pos.y + rightY * this.lateral;
    let z = this.query.pos.z + rightZ * this.lateral;
    let yaw = this.query.yaw;
    let pitch = this.query.pitch;
    let bank = this.query.roll;
    if (this.boardTime < BOARD_TIME) {
      const eased = smooth(this.boardTime / BOARD_TIME);
      // He goes on moving the way he was while the ribbon takes hold of him.
      this.boardX += this.boardVelX * dt;
      this.boardY += this.boardVelY * dt;
      this.boardZ += this.boardVelZ * dt;
      x = lerp(this.boardX, x, eased);
      y = lerp(this.boardY, y, eased);
      z = lerp(this.boardZ, z, eased);
      yaw -= wrapAngle(yaw - this.boardYaw) * (1 - eased);
      pitch -= wrapAngle(pitch - this.boardPitch) * (1 - eased);
      bank -= wrapAngle(bank - this.boardBank) * (1 - eased);
    }
    this.player.pos.x = x;
    this.player.pos.y = y;
    this.player.pos.z = z;
    this.player.yaw = wrapAngle(yaw);
    this.player.pitch = pitch;
    this.player.bank = bank;
    this.player.flipPitch = 0;
    this.player.flipRoll = 0;
    const horizontal = Math.cos(this.query.pitch) * this.player.speed;
    this.player.vel.x = Math.sin(this.query.yaw) * horizontal + rightX * this.lateralSpeed;
    this.player.vel.y = Math.sin(this.query.pitch) * this.player.speed + rightY * this.lateralSpeed;
    this.player.vel.z = Math.cos(this.query.yaw) * horizontal + rightZ * this.lateralSpeed;

    const mark = this.track.marks[this.nextMark];
    if (mark && this.player.coasting >= mark.s) {
      this.nextMark += 1;
      this.emit({ type: 'coaster', action: mark.action, pos: copyPosition(this.player.pos) });
    }
    if (this.player.coasting >= this.world.coaster.length - 1e-6) {
      this.player.speed = Math.max(26, this.player.speed);
      this.leave('finish');
    }
    return true;
  }

  private tryBoard(): void {
    if (this.leaveCooldown > 0 || (this.player.mode !== 'air' && this.player.mode !== 'glide')) return;
    // Until he has moved as far as it was off, the ribbon need not be measured again.
    if (this.farFor > 0) {
      const moved = Math.hypot(this.player.pos.x - this.farX, this.player.pos.y - this.farY, this.player.pos.z - this.farZ);
      if (moved < this.farFor) return;
      this.farFor = 0;
    }
    let bestS = 0;
    let bestDistance = Infinity;
    for (let s = 0; s <= this.world.coaster.length; s += 2) {
      this.world.coaster.sample(s, this.query);
      const distance = Math.hypot(
        this.player.pos.x - this.query.pos.x,
        this.player.pos.y - this.query.pos.y,
        this.player.pos.z - this.query.pos.z,
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        bestS = s;
      }
    }
    if (bestDistance > 9) {
      this.farFor = bestDistance - 8;
      this.farX = this.player.pos.x;
      this.farY = this.player.pos.y;
      this.farZ = this.player.pos.z;
      return;
    }
    const from = Math.max(0, bestS - 2);
    const to = Math.min(this.world.coaster.length, bestS + 2);
    for (let s = from; s <= to; s += 0.25) {
      this.world.coaster.sample(s, this.query);
      const distance = Math.hypot(
        this.player.pos.x - this.query.pos.x,
        this.player.pos.y - this.query.pos.y,
        this.player.pos.z - this.query.pos.z,
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        bestS = s;
      }
    }
    this.world.coaster.sample(bestS, this.query);
    const gateDistance = Math.hypot(this.player.pos.x - START_X, this.player.pos.y - START_Y, this.player.pos.z - START_Z);
    const velocityLength = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    const tangentX = Math.sin(this.query.yaw) * Math.cos(this.query.pitch);
    const tangentY = Math.sin(this.query.pitch);
    const tangentZ = Math.cos(this.query.yaw) * Math.cos(this.query.pitch);
    const along = velocityLength > 1e-6
      ? (this.player.vel.x * tangentX + this.player.vel.y * tangentY + this.player.vel.z * tangentZ) / velocityLength
      : 1;
    if (gateDistance > 6 && (bestDistance > 4 || along <= 0)) return;
    this.player.coasting = bestS;
    this.player.mode = 'glide';
    this.player.modeTime = 0;
    this.player.perch = -1;
    this.player.speed = clamp(velocityLength || 13, 13, 48);
    this.boardPitch = this.player.pitch + this.player.flipPitch;
    this.boardBank = this.player.bank + this.player.flipRoll;
    this.player.flipPitch = 0;
    this.player.flipRoll = 0;
    this.boardTime = 0;
    this.rideTime = 0;
    this.boardX = this.player.pos.x;
    this.boardY = this.player.pos.y;
    this.boardZ = this.player.pos.z;
    this.lateral = 0;
    this.lateralSpeed = 0;
    this.boardVelX = this.player.vel.x;
    this.boardVelY = this.player.vel.y;
    this.boardVelZ = this.player.vel.z;
    this.boardYaw = this.player.yaw;
    this.righting = 0;
    this.nextMark = 0;
    while (this.nextMark < this.track.marks.length && this.track.marks[this.nextMark]!.s < bestS) this.nextMark += 1;
    this.emit({ type: 'coaster', action: 'board', pos: copyPosition(this.player.pos) });
  }

  private leave(action: 'leave' | 'finish'): void {
    this.player.coasting = -1;
    this.player.mode = 'glide';
    this.player.modeTime = 0;
    const pitch = wrapAngle(this.player.pitch);
    const bank = wrapAngle(this.player.bank);
    // Ordinary flight only knows a modest lean: the rest unwinds on its own, the short way round.
    this.player.pitch = clamp(pitch, -50 * DEG, 45 * DEG);
    this.player.bank = clamp(bank, -50 * DEG, 50 * DEG);
    this.rightPitch = pitch - this.player.pitch;
    this.rightRoll = bank - this.player.bank;
    this.player.flipPitch = this.rightPitch;
    this.player.flipRoll = this.rightRoll;
    this.righting = RIGHTING_TIME;
    this.leaveCooldown = 2.5;
    this.boardTime = 0;
    this.rideTime = 0;
    this.emit({ type: 'coaster', action, pos: copyPosition(this.player.pos) });
  }

  private stepRighting(dt: number): void {
    if (this.righting <= 0) return;
    this.righting = this.player.mode === 'glide' ? Math.max(0, this.righting - dt) : 0;
    const left = smooth(this.righting / RIGHTING_TIME);
    this.player.flipPitch = this.rightPitch * left;
    this.player.flipRoll = this.rightRoll * left;
  }
}
