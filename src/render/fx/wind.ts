import { Color, Vector3, type Object3D, type PerspectiveCamera } from 'three';
import { clamp, smoothstep } from '../../core/math';
import type { PlayerState } from '../../sim/types';
import type { Ribbons } from './trail';

/**
 * Speed made visible: wind streaks that curve past the camera, ribbons off the cape tips and, flat out,
 * a hint of a vapour cone. Streak count and length follow speed times Thrill; Thrill 0 shows none.
 */

const STREAK_STRIDE = 12;
const enum S { ax, ay, az, dx, dy, dz, ox, oy, oz, len, age, life }
const STREAK_POINTS = 7;

const TIP_HISTORY = 72;
const TIP_LIFE = 0.55;
/** How long the tip streaks last through a trick, and how long that lasts after it. */
const TRICK_TIP_LIFE = 1;
const TRICK_FADE = 0.6;
/** Dragon wingtips from the middle of his paws on the reins, metres. */
const DRAGON_TIP_REACH = 2.5;
/** Streaks start this far ahead of the camera (m), and reach this far behind it before they die. */
const AHEAD_MIN = 12;
const AHEAD_SPAN = 38;
const OVERSHOOT = 3;

const WHITE = new Color('#FFFFFF');
const WARM_WHITE = new Color('#FFF6E4');

export class Wind {
  private readonly streaks: Float32Array;
  private count = 0;
  private spawnDebt = 0;
  private readonly cap: number;
  private readonly tips = new Float32Array(TIP_HISTORY * 2 * 3);
  private readonly tipAge = new Float32Array(TIP_HISTORY);
  private tipHead = 0;
  private tipSize = 0;
  private readonly v = new Vector3();
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly hl = new Vector3();
  private readonly hr = new Vector3();
  private yawRate = 0;
  private lastYaw = 0;
  private tipStrength = 0;
  private tipLife = TIP_LIFE;
  private trick = 0;
  private cone = 0;
  private time = 0;
  private readonly centre = new Vector3();

  constructor(
    private readonly rand: () => number,
    private readonly handL: Object3D | null,
    private readonly handR: Object3D | null,
    high: boolean,
  ) {
    this.cap = high ? 96 : 40;
    this.streaks = new Float32Array(this.cap * STREAK_STRIDE);
  }

  update(player: PlayerState, camera: PerspectiveCamera, thrill: number, dt: number): void {
    // Calm must remove every speed overlay immediately, including during a zero-delta hit-stop frame.
    if (thrill <= 0) {
      this.lastYaw = player.yaw;
      this.yawRate = 0;
      this.count = 0;
      this.spawnDebt = 0;
      this.tipSize = 0;
      this.tipStrength = 0;
      this.cone = 0;
      return;
    }
    if (dt <= 0) return;
    this.time += dt;
    const speed = player.speed;
    this.v.set(player.vel.x, player.vel.y, player.vel.z);
    const vlen = this.v.length();
    if (vlen > 1e-3) this.v.multiplyScalar(1 / vlen);
    let dyaw = player.yaw - this.lastYaw;
    if (dyaw > Math.PI) dyaw -= Math.PI * 2;
    if (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.lastYaw = player.yaw;
    this.yawRate += (clamp(dyaw / dt, -3, 3) - this.yawRate) * Math.min(1, dt * 8);

    // Streaks age, and new ones keep the population near the target.
    let i = 0;
    while (i < this.count) {
      const o = i * STREAK_STRIDE;
      this.streaks[o + S.age]! += dt;
      if (this.streaks[o + S.age]! >= this.streaks[o + S.life]!) {
        const last = this.count - 1;
        if (i !== last) this.streaks.copyWithin(o, last * STREAK_STRIDE, last * STREAK_STRIDE + STREAK_STRIDE);
        this.count = last;
        continue;
      }
      i += 1;
    }
    // Thrill scales it all; even a little Thrill gives a fair show, and 0 gives none.
    const k = smoothstep(14, 30, speed) * (thrill > 0 ? 0.35 + 0.65 * clamp(thrill, 0, 1) : 0);
    const target = speed > 14 && thrill > 0 ? Math.round(this.cap * k) : 0;
    if (target > 0 && vlen > 1) {
      const life = clamp((AHEAD_MIN + AHEAD_SPAN * 0.5 + OVERSHOOT) / speed, 0.35, 1.8);
      this.spawnDebt += (target / life) * dt;
      while (this.spawnDebt >= 1 && this.count < Math.min(this.cap, target)) {
        this.spawnDebt -= 1;
        this.spawnStreak(camera, speed, thrill);
      }
      if (this.spawnDebt > 4) this.spawnDebt = 4;
    } else this.spawnDebt = 0;

    // Cape tips: sampled while gliding fast, and through every trick, so that a roll or a loop is
    // drawn in the air behind him as a corkscrew.
    const gliding = player.mode === 'glide' && player.modeTime > 0.25;
    const tricking = player.flipRoll !== 0 || player.flipPitch !== 0;
    this.trick = tricking ? 1 : Math.max(0, this.trick - dt / TRICK_FADE);
    this.tipStrength = gliding ? Math.max(smoothstep(18, 30, speed), 0.9 * smoothstep(0, 0.3, this.trick)) : 0;
    for (let t = 0; t < this.tipSize; t += 1) this.tipAge[(this.tipHead - 1 - t + TIP_HISTORY * 2) % TIP_HISTORY]! += dt;
    // About 5 m of ribbon at any speed, so it curls behind him but never streams back past the camera;
    // longer through a trick, so the whole turn shows.
    this.tipLife = Math.min(TIP_LIFE + (TRICK_TIP_LIFE - TIP_LIFE) * this.trick, Math.max(5, 16 * this.trick) / Math.max(1, speed));
    while (this.tipSize > 0 && this.tipAge[(this.tipHead - this.tipSize + TIP_HISTORY) % TIP_HISTORY]! > this.tipLife) this.tipSize -= 1;
    if (!gliding) this.tipSize = 0;
    if (gliding && this.handL && this.handR) {
      this.handL.getWorldPosition(this.hl);
      this.handR.getWorldPosition(this.hr);
      // The cape is strung between the paws and reaches about 1.45 m out from their midpoint. On a
      // dragon the streaks come off its wingtips, further out along the same line.
      this.a.copy(this.hl).sub(this.hr);
      const span = this.a.length();
      if (span > 1e-3) this.a.multiplyScalar(1 / span);
      this.b.copy(this.hl).add(this.hr).multiplyScalar(0.5);
      const reach = player.riding >= 0 ? DRAGON_TIP_REACH : 1.42;
      // A jump in place (a respawn or a teleport) starts the ribbons afresh rather than joining across it.
      if (this.tipSize > 0) {
        const last = this.tipSlot(0) * 6;
        const mx = (this.tips[last]! + this.tips[last + 3]!) * 0.5 - this.b.x;
        const my = (this.tips[last + 1]! + this.tips[last + 4]!) * 0.5 + 0.1 - this.b.y;
        const mz = (this.tips[last + 2]! + this.tips[last + 5]!) * 0.5 - this.b.z;
        if (mx * mx + my * my + mz * mz > Math.pow(Math.max(2, speed * dt * 4), 2)) this.tipSize = 0;
      }
      const h = this.tipHead * 6;
      this.tips[h] = this.b.x + this.a.x * reach;
      this.tips[h + 1] = this.b.y + this.a.y * reach - 0.1;
      this.tips[h + 2] = this.b.z + this.a.z * reach;
      this.tips[h + 3] = this.b.x - this.a.x * reach;
      this.tips[h + 4] = this.b.y - this.a.y * reach - 0.1;
      this.tips[h + 5] = this.b.z - this.a.z * reach;
      this.tipAge[this.tipHead] = 0;
      this.tipHead = (this.tipHead + 1) % TIP_HISTORY;
      this.tipSize = Math.min(TIP_HISTORY, this.tipSize + 1);
    }
    this.cone = player.mode === 'glide' ? smoothstep(38.5, 44, speed) : 0;
    this.centre.set(player.pos.x, player.pos.y + 0.8, player.pos.z);
  }

  private spawnStreak(camera: PerspectiveCamera, speed: number, thrill: number): void {
    const rand = this.rand;
    const v = this.v;
    // A tube around the flight line, far ahead of the camera; they are fixed in the air, so they rush
    // towards the camera and whip past the edges of the frame.
    const ahead = AHEAD_MIN + rand() * AHEAD_SPAN;
    const angle = rand() * Math.PI * 2;
    const radius = 1.6 + Math.sqrt(rand()) * 6.5;
    // Basis perpendicular to the velocity.
    this.a.set(0, 1, 0);
    if (Math.abs(v.y) > 0.95) this.a.set(1, 0, 0);
    this.b.crossVectors(v, this.a).normalize();
    this.a.crossVectors(this.b, v).normalize();
    const ox = this.a.x * Math.cos(angle) + this.b.x * Math.sin(angle);
    const oy = this.a.y * Math.cos(angle) + this.b.y * Math.sin(angle);
    const oz = this.a.z * Math.cos(angle) + this.b.z * Math.sin(angle);
    const o = this.count * STREAK_STRIDE;
    const st = this.streaks;
    const cam = camera.position;
    st[o + S.ax] = cam.x + v.x * ahead + ox * radius;
    st[o + S.ay] = cam.y + v.y * ahead + oy * radius;
    st[o + S.az] = cam.z + v.z * ahead + oz * radius;
    st[o + S.dx] = v.x; st[o + S.dy] = v.y; st[o + S.dz] = v.z;
    st[o + S.ox] = ox; st[o + S.oy] = oy; st[o + S.oz] = oz;
    st[o + S.len] = (2 + speed * 0.14) * (0.5 + 0.6 * thrill) * (0.7 + rand() * 0.6);
    st[o + S.age] = 0;
    st[o + S.life] = clamp((ahead + OVERSHOOT) / Math.max(1, speed), 0.35, 1.8);
    this.count += 1;
  }

  draw(ribbons: Ribbons): void {
    const st = this.streaks;
    for (let i = 0; i < this.count; i += 1) {
      const o = i * STREAK_STRIDE;
      const t = st[o + S.age]! / st[o + S.life]!;
      const fade = smoothstep(0, 0.2, t) * (1 - smoothstep(0.85, 1, t));
      const len = st[o + S.len]!;
      const dx = st[o + S.dx]!, dy = st[o + S.dy]!, dz = st[o + S.dz]!;
      const ox = st[o + S.ox]!, oy = st[o + S.oy]!, oz = st[o + S.oz]!;
      // Turning bends the streaks sideways; all of them flare out away from the line of flight.
      const sideX = -dz, sideZ = dx;
      const turn = this.yawRate * 0.18 * len;
      ribbons.start();
      for (let p = 0; p < STREAK_POINTS; p += 1) {
        const s = p / (STREAK_POINTS - 1);
        const flare = s * s * 0.35 * len;
        const bend = s * s * turn;
        const x = st[o + S.ax]! - dx * len * s + ox * flare + sideX * bend;
        const y = st[o + S.ay]! - dy * len * s + oy * flare;
        const z = st[o + S.az]! - dz * len * s + oz * flare + sideZ * bend;
        const taper = Math.sin(Math.PI * Math.min(1, s * 1.05 + 0.02));
        const alpha = 0.6 * fade * taper;
        // Width grows with distance, so far streaks still show as fine lines rushing in.
        const dist = Math.hypot(x - ribbons.cam.x, y - ribbons.cam.y, z - ribbons.cam.z);
        ribbons.facing(x, y, z, dx, dy, dz, 0.012 + 0.0022 * dist + 0.002 * len, WARM_WHITE.r, WARM_WHITE.g, WARM_WHITE.b, alpha, s, 0.7, 1);
      }
    }

    if (this.tipStrength > 0.01 && this.tipSize > 1) {
      for (let side = 0; side < 2; side += 1) {
        // The two tips curl in opposite senses, like real wingtip vortices, wider as the ribbon ages.
        const turn = side === 0 ? 1 : -1;
        ribbons.start();
        for (let k = this.tipSize - 1; k >= 0; k -= 1) {
          const slot = this.tipSlot(k);
          const h = slot * 6 + side * 3;
          const n = this.tipSlot(Math.max(0, k - 1)) * 6 + side * 3;
          const pv = this.tipSlot(Math.min(this.tipSize - 1, k + 1)) * 6 + side * 3;
          let tx = this.tips[n]! - this.tips[pv]!;
          let ty = this.tips[n + 1]! - this.tips[pv + 1]!;
          let tz = this.tips[n + 2]! - this.tips[pv + 2]!;
          const tl = Math.hypot(tx, ty, tz);
          if (tl < 1e-6) { tx = this.v.x; ty = this.v.y; tz = this.v.z; } else { tx /= tl; ty /= tl; tz /= tl; }
          // Basis round the ribbon: along the wings as they were then, and square to both. A level
          // basis would flip over, and kink the ribbon, wherever he flies straight up or down.
          const w = slot * 6;
          let ax = this.tips[w]! - this.tips[w + 3]!;
          let ay = this.tips[w + 1]! - this.tips[w + 4]!;
          let az = this.tips[w + 2]! - this.tips[w + 5]!;
          const lean = ax * tx + ay * ty + az * tz;
          ax -= lean * tx; ay -= lean * ty; az -= lean * tz;
          const al = Math.hypot(ax, ay, az) || 1;
          ax /= al; ay /= al; az /= al;
          const ux = ay * tz - az * ty, uy = az * tx - ax * tz, uz = ax * ty - ay * tx;
          const age = this.tipAge[slot]!;
          const life = Math.max(0, 1 - age / this.tipLife);
          const curl = Math.pow(1 - life, 1.3) * 0.5 * this.tipStrength;
          const ang = turn * age * 17;
          const ca = Math.cos(ang) * curl, sa = Math.sin(ang) * curl;
          const x = this.tips[h]! + ax * ca + ux * sa;
          const y = this.tips[h + 1]! + ay * ca + uy * sa;
          const z = this.tips[h + 2]! + az * ca + uz * sa;
          const alpha = 0.85 * this.tipStrength * life * Math.min(1, (this.tipSize - k) / 3);
          ribbons.facing(x, y, z, tx, ty, tz, 0.06 * life + 0.012, WHITE.r, WHITE.g, WHITE.b, alpha, 1 - life, 0.6, 1);
        }
      }
    }

    if (this.cone > 0.01) this.drawCone(ribbons);
  }

  private tipSlot(k: number): number {
    return (this.tipHead - 1 - k + TIP_HISTORY * 2) % TIP_HISTORY;
  }

  private drawCone(ribbons: Ribbons): void {
    const v = this.v;
    this.a.set(0, 1, 0);
    if (Math.abs(v.y) > 0.95) this.a.set(1, 0, 0);
    this.b.crossVectors(v, this.a).normalize();
    this.a.crossVectors(this.b, v).normalize();
    const c = this.centre;
    const segs = 28;
    const time = this.time * 23;
    ribbons.start();
    for (let k = 0; k <= segs; k += 1) {
      const ang = (k / segs) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rx = this.a.x * ca + this.b.x * sa;
      const ry = this.a.y * ca + this.b.y * sa;
      const rz = this.a.z * ca + this.b.z * sa;
      const flicker = 0.55 + 0.45 * Math.sin(ang * 5 + time) * Math.sin(ang * 3 - time * 1.7);
      const alpha = 0.32 * this.cone * flicker;
      const f = 0.9, back = -0.9, r0 = 0.35, r1 = 2.1;
      ribbons.pair(
        c.x + v.x * f + rx * r0, c.y + v.y * f + ry * r0, c.z + v.z * f + rz * r0,
        c.x + v.x * back + rx * r1, c.y + v.y * back + ry * r1, c.z + v.z * back + rz * r1,
        WHITE.r, WHITE.g, WHITE.b, alpha, alpha, k / segs, 0.55, 1,
      );
    }
  }
}
