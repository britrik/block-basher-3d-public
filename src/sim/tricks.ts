import { clamp, damp, lerp, wrapAngle } from '../core/math';
import type { InputFrame, PlayerState, SimEvent, Vec3, World } from './types';

const FULL_TURN = Math.PI * 2;
const DEG = Math.PI / 180;
export const TAP_LOW = 0.35;
export const TAP_HIGH = 0.6;
/** A press longer than this is steering, not a tap; and the longest wait before the second press. */
const TAP_HOLD = 0.32;
const TAP_GAP = 0.34;
/** A double tap made during a trick waits this long to follow on from it. */
const QUEUE_TIME = 0.9;
/** With less air than this a plunge is a shallow corkscrew dash instead of a dive. */
const DIVE_ROOM = 16;

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Detects deliberate double taps and applies one swept aerobatic path at a time. */
export class Tricks {
  private eligibleLast = false;
  private ridingLast = -2;
  /** Right, left, forward, back: how far pushed, whether counted as pressed, and for how long. */
  private readonly values = [0, 0, 0, 0];
  private readonly down = [true, true, true, true];
  private readonly heldFor = [1, 1, 1, 1];
  private readonly wasDown = [true, true, true, true];
  /** Was being held when its opposite took over. */
  private readonly held = [false, false, false, false];
  private lastTap = -1;
  private tapGap = 0;
  private queued = -1;
  private queuedFor = 0;
  /** How steeply this plunge dives, and where its corkscrew stood when it began to pull out. */
  private dive = 72 * DEG;
  private pullTime = -1;
  private pullSpin = 0;
  private pullTarget = 0;
  /** 0 idle, 1 roll, 2 loop, 3 plunge. */
  private kind = 0;
  private side: 1 | -1 = 1;
  private time = 0;
  private duration = 0;
  private entryYaw = 0;
  private entryPitch = 0;
  private entryBank = 0;
  private startPitch = 0;
  private entrySpeed = 0;
  private cooldown = 0;
  private recovery = 0;
  private recoveryPitch = 0;
  private recoveryBank = 0;
  private recoveryFlipPitch = 0;
  private recoveryFlipRoll = 0;

  constructor(
    private readonly world: World,
    private readonly player: PlayerState,
    private readonly emit: (event: SimEvent) => void,
  ) {}

  get active(): boolean {
    return this.kind !== 0 || this.recovery > 0;
  }

  /** Runs after the ordinary flight controls have supplied this frame's base velocity. */
  step(input: InputFrame, dt: number): boolean {
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.queuedFor = Math.max(0, this.queuedFor - dt);
    if (this.recovery > 0) {
      if (this.player.mode !== 'glide') {
        this.recovery = 0;
        this.player.pitch = 0;
        this.player.bank = 0;
        this.player.flipPitch = 0;
        this.player.flipRoll = 0;
        return false;
      }
      this.stepRecovery(dt);
      return true;
    }

    const eligible = this.player.mode === 'glide' && this.player.coasting < 0;
    const changedMode = eligible !== this.eligibleLast || this.player.riding !== this.ridingLast;
    if (changedMode) {
      // Whatever is held as he takes off is not a tap until it has been let go.
      this.down[0] = input.moveX >= TAP_LOW;
      this.down[1] = -input.moveX >= TAP_LOW;
      this.down[2] = input.moveY >= TAP_LOW;
      this.down[3] = -input.moveY >= TAP_LOW;
      this.heldFor.fill(1);
      this.held.fill(false);
      this.lastTap = -1;
      this.queued = -1;
      if (!eligible && this.kind !== 0) this.finish();
    }
    this.eligibleLast = eligible;
    this.ridingLast = this.player.riding;

    if (!eligible) return false;
    this.detectTap(input, dt);
    if (this.queued >= 0 && this.kind === 0 && this.cooldown <= 0) {
      const direction = this.queued;
      this.queued = -1;
      if (this.queuedFor > 0) this.begin(direction === 0 ? 1 : direction === 1 ? -1 : direction === 2 ? 2 : -2);
    }

    if (this.kind === 0) return false;
    this.time += dt;
    // Whatever lean he came in with eases away under the trick, so that nothing snaps upright.
    this.entryPitch = damp(this.entryPitch, 0, 7, dt);
    this.entryBank = damp(this.entryBank, 0, 7, dt);
    if (this.kind === 1) this.stepRoll();
    else if (this.kind === 2) this.stepLoop();
    else this.stepPlunge();
    return true;
  }

  /** Something else has taken hold of him: drops the trick and any tap waiting, and leaves his pose alone. */
  cancel(): void {
    this.kind = 0;
    this.recovery = 0;
    this.cooldown = 0;
    this.queued = -1;
    this.lastTap = -1;
    this.eligibleLast = false;
  }

  notifyCollision(): void {
    if (this.kind === 0) return;
    this.recovery = 0.25;
    this.recoveryPitch = this.player.pitch;
    this.recoveryBank = this.player.bank;
    // The short way round to upright.
    this.recoveryFlipPitch = wrapAngle(this.player.flipPitch);
    this.recoveryFlipRoll = wrapAngle(this.player.flipRoll);
    this.kind = 0;
    this.cooldown = 0.25;
  }

  /**
   * Watches the four directions on their own, so a second key held down (forward, usually) never
   * masks a tap. Two short presses of one direction are a double tap; holding it to steer is not.
   * A key held all along that shows again once its opposite is let go has not been pressed anew.
   */
  private detectTap(input: InputFrame, dt: number): void {
    this.tapGap += dt;
    let pressed = -1;
    for (let d = 0; d < 4; d += 1) this.wasDown[d] = this.down[d]!;
    for (let d = 0; d < 4; d += 1) {
      const value = d === 0 ? input.moveX : d === 1 ? -input.moveX : d === 2 ? input.moveY : -input.moveY;
      this.values[d] = value;
      if (this.down[d]) {
        this.heldFor[d] = this.heldFor[d]! + dt;
        if (value >= TAP_LOW) continue;
        this.down[d] = false;
        if (d === this.lastTap) {
          if (this.heldFor[d]! > TAP_HOLD) this.lastTap = -1;
          this.tapGap = 0;
        }
        this.held[d] = this.heldFor[d]! > TAP_HOLD && -value > TAP_HIGH;
      } else if (value > TAP_HIGH) {
        this.down[d] = true;
        if (this.held[d] && this.wasDown[d ^ 1]) continue;
        this.heldFor[d] = 0;
        if (pressed < 0 || value > this.values[pressed]!) pressed = d;
      } else if (-value <= TAP_HIGH) this.held[d] = false;
    }
    if (pressed < 0) return;
    if (pressed === this.lastTap && this.tapGap <= TAP_GAP) {
      this.queued = pressed;
      this.queuedFor = QUEUE_TIME;
      this.lastTap = -1;
    } else this.lastTap = pressed;
  }

  private begin(code: number): void {
    this.time = 0;
    this.entryYaw = this.player.yaw;
    this.entryPitch = this.player.pitch;
    this.startPitch = this.player.pitch;
    this.entryBank = this.player.bank;
    this.player.flipPitch = 0;
    this.player.flipRoll = 0;
    if (Math.abs(code) === 1) {
      this.kind = 1;
      this.side = code > 0 ? 1 : -1;
      this.duration = 0.75;
      this.player.speed += 4;
      this.entrySpeed = this.player.speed;
      this.emit({ type: 'trick', trick: 'roll', side: this.side, pos: copyPosition(this.player.pos) });
      return;
    }
    if (code < 0) {
      this.kind = 2;
      this.side = 1;
      this.duration = 1.5;
      this.entrySpeed = Math.max(22, this.player.speed);
      this.player.speed = this.entrySpeed;
      this.emit({ type: 'trick', trick: 'loop', side: 1, pos: copyPosition(this.player.pos) });
      return;
    }
    this.kind = 3;
    this.side = 1;
    this.duration = 1.1;
    const room = this.airBelow();
    this.dive = room >= DIVE_ROOM ? 72 * DEG : room < 5 ? -4 * DEG : Math.asin((room - 5) / 34);
    this.pullTime = -1;
    this.entrySpeed = this.player.riding >= 0 ? 38 : 42;
    this.player.speed = this.entrySpeed;
    this.emit({ type: 'trick', trick: 'plunge', side: 1, pos: copyPosition(this.player.pos) });
  }

  private stepRoll(): void {
    const t = clamp(this.time / this.duration, 0, 1);
    const eased = smooth(t);
    this.player.flipRoll = this.side * FULL_TURN * eased;
    this.player.flipPitch = 0;
    // He can go on steering through a roll.
    this.entryYaw = this.player.yaw;
    this.player.pitch = this.entryPitch;
    this.player.bank = this.entryBank;
    this.player.speed = this.entrySpeed;
    const lateralSpeed = this.side * 5 * 6 * t * (1 - t) / this.duration;
    this.setForwardVelocity(this.entrySpeed, this.entryPitch);
    this.player.vel.x += -Math.cos(this.entryYaw) * lateralSpeed;
    this.player.vel.z += Math.sin(this.entryYaw) * lateralSpeed;
    if (t >= 1) this.finish();
  }

  private stepLoop(): void {
    const t = clamp(this.time / this.duration, 0, 1);
    const angle = lerp(this.startPitch, FULL_TURN, t);
    this.player.yaw = this.entryYaw;
    this.player.pitch = this.entryPitch;
    this.player.bank = this.entryBank;
    this.player.flipPitch = angle - this.entryPitch;
    this.player.flipRoll = 0;
    this.player.speed = this.entrySpeed;
    this.setForwardVelocity(this.entrySpeed, angle);
    if (t >= 1) this.finish();
  }

  private stepPlunge(): void {
    let t = clamp(this.time / this.duration, 0, 1);
    // Only a steep dive needs to pull out early; a shallow one is already fitted to the room.
    if (t < 0.72 && this.dive > 1 && this.airBelow() < Math.max(6, -this.player.vel.y * 0.24 + 4)) {
      t = 0.72;
      this.time = t * this.duration;
    }
    let pitch: number;
    if (t < 0.26) pitch = lerp(this.startPitch, -this.dive, smooth(t / 0.26));
    else if (t < 0.72) pitch = -this.dive;
    else pitch = lerp(-this.dive, 0, smooth((t - 0.72) / 0.28));
    if (t >= 0.72 && this.pullTime < 0) {
      this.pullTime = this.time;
      this.pullSpin = this.player.flipRoll;
      this.pullTarget = Math.max(1, Math.ceil(this.pullSpin / FULL_TURN)) * FULL_TURN;
    }
    this.player.yaw = this.entryYaw;
    this.player.pitch = pitch;
    this.player.bank = this.entryBank;
    this.player.flipPitch = 0;
    // The corkscrew winds up on the way down and rolls out to the next upright as he levels.
    if (this.pullTime < 0) this.player.flipRoll = FULL_TURN * 1.5 * smooth(t / 0.72 * 0.75) / smooth(0.75);
    else {
      const out = clamp((this.time - this.pullTime) / (this.duration - this.pullTime), 0, 1);
      this.player.flipRoll = lerp(this.pullSpin, this.pullTarget, 1 - (1 - out) * (1 - out));
    }
    this.player.speed = this.entrySpeed;
    this.setForwardVelocity(this.entrySpeed, pitch);
    if (t >= 1) this.finish();
  }

  private setForwardVelocity(speed: number, pitch: number): void {
    const horizontal = Math.cos(pitch) * speed;
    this.player.vel.x = Math.sin(this.entryYaw) * horizontal;
    this.player.vel.y = Math.sin(pitch) * speed;
    this.player.vel.z = Math.cos(this.entryYaw) * horizontal;
  }

  private airBelow(): number {
    let floor = this.world.cloudY;
    const ground = this.world.groundHeight(this.player.pos.x, this.player.pos.y, this.player.pos.z);
    if (Number.isFinite(ground)) floor = Math.max(floor, ground);
    return this.player.pos.y - floor;
  }

  private stepRecovery(dt: number): void {
    const before = this.recovery;
    this.recovery = Math.max(0, this.recovery - dt);
    const t = before > 0 ? 1 - this.recovery / before : 1;
    this.player.pitch = lerp(this.recoveryPitch, 0, t);
    this.player.bank = lerp(this.recoveryBank, 0, t);
    this.player.flipPitch = lerp(this.recoveryFlipPitch, 0, t);
    this.player.flipRoll = lerp(this.recoveryFlipRoll, 0, t);
    this.recoveryPitch = this.player.pitch;
    this.recoveryBank = this.player.bank;
    this.recoveryFlipPitch = this.player.flipPitch;
    this.recoveryFlipRoll = this.player.flipRoll;
    if (this.recovery > 0) return;
    this.player.pitch = 0;
    this.player.bank = 0;
    this.player.flipPitch = 0;
    this.player.flipRoll = 0;
  }

  private finish(): void {
    // A whole turn is the same as none, and what is left of his lean belongs to ordinary flight.
    this.player.pitch = this.kind === 3 ? 0 : this.entryPitch;
    this.player.bank = this.entryBank;
    this.player.flipPitch = 0;
    this.player.flipRoll = 0;
    this.kind = 0;
    this.cooldown = 0.08;
  }
}
