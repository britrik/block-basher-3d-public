import { clamp, lerp, wrapAngle } from '../../core/math';
import type { FriendState } from '../../sim/types';

/** A longer move than this in one step is a placement out of sight, not motion, metres. */
const JUMP = 4;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Animals as drawn: the simulation's states with position and angles interpolated between the last
 * two steps, exactly as the player's pose is, so that a rider and dragon never drift apart.
 */
export class FriendPoses {
  readonly drawn: FriendState[];
  /** x, y, z, yaw, pitch, bank per animal, before the latest step. */
  private readonly before: Float64Array;

  constructor(private readonly friends: readonly FriendState[]) {
    this.drawn = friends.map(f => ({ ...f, pos: { ...f.pos }, vel: { ...f.vel }, bopDir: { ...f.bopDir } }));
    this.before = new Float64Array(friends.length * 6);
    this.capture();
  }

  /** Call just before each simulation step. */
  capture(): void {
    for (let i = 0; i < this.friends.length; i += 1) {
      const f = this.friends[i]!;
      const k = i * 6;
      this.before[k] = f.pos.x;
      this.before[k + 1] = f.pos.y;
      this.before[k + 2] = f.pos.z;
      this.before[k + 3] = f.yaw;
      this.before[k + 4] = f.pitch;
      this.before[k + 5] = f.bank;
    }
  }

  interpolate(alpha: number): void {
    const b = this.before;
    for (let i = 0; i < this.friends.length; i += 1) {
      const f = this.friends[i]!;
      const out = this.drawn[i]! as Mutable<FriendState>;
      const k = i * 6;
      const moved = Math.hypot(f.pos.x - b[k]!, f.pos.y - b[k + 1]!, f.pos.z - b[k + 2]!);
      const t = moved > JUMP ? 1 : clamp(alpha, 0, 1);
      out.pos.x = lerp(b[k]!, f.pos.x, t);
      out.pos.y = lerp(b[k + 1]!, f.pos.y, t);
      out.pos.z = lerp(b[k + 2]!, f.pos.z, t);
      out.yaw = wrapAngle(b[k + 3]! + wrapAngle(f.yaw - b[k + 3]!) * t);
      out.pitch = b[k + 4]! + wrapAngle(f.pitch - b[k + 4]!) * t;
      out.bank = b[k + 5]! + wrapAngle(f.bank - b[k + 5]!) * t;
      out.vel.x = f.vel.x;
      out.vel.y = f.vel.y;
      out.vel.z = f.vel.z;
      out.mode = f.mode;
      out.modeTime = f.modeTime;
      out.speed = f.speed;
      out.sinceBop = f.sinceBop;
      out.bopDir.x = f.bopDir.x;
      out.bopDir.y = f.bopDir.y;
      out.bopDir.z = f.bopDir.z;
      out.sinceFire = f.sinceFire;
    }
  }
}
