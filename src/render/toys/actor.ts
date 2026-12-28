import { Matrix4, Quaternion, Vector3, type BufferGeometry } from 'three';
import { clamp, lerp, smoothstep, wrapAngle } from '../../core/math';
import type { ToyKind, ToyState } from '../../sim/types';
import type { ToyFx } from '../fx/toys';
import { Blinker, rand01, Spring, squashAlong } from '../friends/kit';
import type { FrameContext } from '../view';
import type { DetailName } from './build';
import type { ToyLook } from './material';

/** A longer move than this in one step is a placement, not motion, metres. */
const JUMP = 4;
/** Faces turn towards the player once he is within 14 m, fully by 12 m, and back again beyond. */
const ATTEND_NEAR = 12;
const ATTEND_FAR = 14;
/** The turn's spring rate and top speed, radians a second. */
const TURN_RATE = 3.2;
const TURN_SPEED = 2.4;
/** Reactions older than this are over; timers stop counting here. */
export const LONG_AGO = 1e4;

export type ToyAction = 'whack' | 'fire' | 'bounce' | 'pop' | 'finale';

/** What a kind knows how to draw. */
export interface ToyArt {
  readonly kind: ToyKind;
  readonly look: ToyLook;
  /** Flying toys are drawn further away. */
  readonly flying: boolean;
  /** Bounding sphere at scale 1: centre height above pos (negative below) and radius. */
  readonly centreY: number;
  readonly radius: number;
  /** For toys standing on the ground: how far out their base reaches, so they settle into a slope. */
  readonly footprint?: number;
  geometry(detail: DetailName): BufferGeometry;
  /** Writes the actor's matrix and instance state for this frame. */
  pose(a: ToyActor, f: ToyFrame): void;
  /** Effects and impulses for an event, called before the pose of the same frame. */
  event?(a: ToyActor, action: ToyAction, strength: number, f: ToyFrame): void;
}

export interface ToyFrame {
  frame: FrameContext;
  /** Visual step (zero in hit-stop) and the time since the view began. */
  dt: number;
  time: number;
  fx: ToyFx;
  /** Where the toys look: the player's head. */
  look: Vector3;
}

const tmpV = new Vector3();
const tmpQ = new Quaternion();
const tmpM = new Matrix4();
const axisY = new Vector3(0, 1, 0);
const one = new Vector3(1, 1, 1);
const zero = new Vector3();

/**
 * One toy as drawn: its simulated state interpolated between steps, the view's own timers for its
 * reactions (they run at the display rate and stop in hit-stop), its blink and gaze, and the
 * instance data the art writes for it.
 */
export class ToyActor {
  readonly pos = new Vector3();
  /** The simulation's yaw, interpolated. */
  yaw = 0;
  /** Extra turn towards the player, on top of yaw, radians. */
  turn = 0;
  private turnVel = 0;
  /** Metres to lower a ground toy so its base meets a slope all round. */
  sink = 0;
  private sunkX = NaN;
  private sunkZ = NaN;
  readonly vel = new Vector3();
  /** Seconds since the last whack (or fire, for kinds that answer both alike) as the view counts them. */
  tWhack = LONG_AGO;
  tFire = LONG_AGO;
  /** Seconds since the last bounce or pop, and how strong the last event was. */
  tBounce = LONG_AGO;
  tPop = LONG_AGO;
  tFinale = LONG_AGO;
  strength = 1;
  bounceStrength = 1;
  /** Charge eased so that a step-quantised value never stutters. */
  charge = 0;
  readonly seed: number;
  readonly phase: number;
  readonly blinker: Blinker;
  readonly gazeX = new Spring(18, 0.85);
  readonly gazeY = new Spring(18, 0.85);
  /** Free springs and slots for the art. */
  readonly springs = [new Spring(14, 0.35), new Spring(14, 0.35), new Spring(9, 0.5), new Spring(9, 0.5)];
  readonly slots = new Float64Array(16);
  readonly q = new Quaternion();
  /** A turn on top of the pose, for tumbles that must carry on smoothly. */
  readonly extra = new Quaternion();
  readonly spin = new Vector3();
  readonly matrix = new Matrix4();
  readonly a = new Float32Array(4);
  readonly b = new Float32Array(4);
  readonly c = new Float32Array(4);
  readonly d = new Float32Array(4);
  /** Set by the view: drawn this frame, and the camera distance. */
  visible = false;
  distance = 0;
  /** 0..1 shrink at the edge of the draw distance, so nothing pops. */
  fade = 1;
  private readonly prev = new Float64Array(4);
  private readonly curr = new Float64Array(4);
  private lastWhack = LONG_AGO;
  private lastFire = LONG_AGO;
  private resetWhack = false;
  private resetFire = false;

  constructor(readonly toy: ToyState, readonly index: number, readonly art: ToyArt) {
    this.seed = toy.id * 31 + 7;
    this.phase = rand01(this.seed, 1);
    this.blinker = new Blinker(this.seed);
    this.lastWhack = toy.sinceWhack;
    this.lastFire = toy.sinceFire;
    this.tWhack = Math.min(LONG_AGO, toy.sinceWhack);
    this.tFire = Math.min(LONG_AGO, toy.sinceFire);
    this.charge = toy.charge;
    this.capture(this.prev);
    this.capture(this.curr);
    this.pos.set(toy.pos.x, toy.pos.y, toy.pos.z);
    this.yaw = toy.yaw;
  }

  private capture(out: Float64Array): void {
    out[0] = this.toy.pos.x;
    out[1] = this.toy.pos.y;
    out[2] = this.toy.pos.z;
    out[3] = this.toy.yaw;
  }

  /** An event for this toy: its reaction starts this frame. */
  hear(action: ToyAction, strength: number): void {
    const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
    if (action === 'whack') { this.tWhack = 0; this.resetWhack = true; this.strength = s; }
    else if (action === 'fire') { this.tFire = 0; this.resetFire = true; this.strength = s; }
    else if (action === 'bounce') { this.tBounce = 0; this.bounceStrength = s; }
    else if (action === 'pop') this.tPop = 0;
    else this.tFinale = 0;
  }

  /** Whether the simulation has moved it since the last sync. */
  get changed(): boolean {
    const t = this.toy;
    const c = this.curr;
    return t.pos.x !== c[0] || t.pos.y !== c[1] || t.pos.z !== c[2] || t.yaw !== c[3];
  }

  /**
   * Follows the simulation: interpolated like the player and the friends, between the state before
   * the latest step and the latest, by the share of a step the game's clock has left over. steps is
   * how many steps ran since the last frame (0 for none). Then timers and charge.
   */
  sync(frame: FrameContext, steps: number, alpha: number): void {
    const t = this.toy;
    const c = this.curr;
    const p = this.prev;
    if (steps > 0) {
      p.set(c);
      this.capture(c);
      // Several steps in one frame: interpolate over the last of them only, as the game does.
      if (steps > 1) for (let i = 0; i < 4; i += 1) p[i] = c[i]! + (i === 3 ? wrapAngle(p[i]! - c[i]!) : p[i]! - c[i]!) / steps;
      if (Math.hypot(c[0]! - p[0]!, c[1]! - p[1]!, c[2]! - p[2]!) > JUMP) p.set(c);
    } else if (this.changed) {
      // Moved without a step being seen (a test or a preview driving it directly): no interpolation.
      this.capture(c);
      p.set(c);
    }
    const k = clamp(alpha, 0, 1);
    this.pos.set(lerp(p[0]!, c[0]!, k), lerp(p[1]!, c[1]!, k), lerp(p[2]!, c[2]!, k));
    this.yaw = wrapAngle(p[3]! + wrapAngle(c[3]! - p[3]!) * k);
    this.vel.set(t.vel.x, t.vel.y, t.vel.z);

    // A whack the events did not mention (a neighbour answering, a self-playing fill) still counts.
    if (t.sinceWhack < this.lastWhack - 1e-6 && !this.resetWhack) { this.tWhack = 0; this.resetWhack = true; this.strength = 1; }
    if (t.sinceFire < this.lastFire - 1e-6 && !this.resetFire) { this.tFire = 0; this.resetFire = true; this.strength = 1; }
    this.lastWhack = t.sinceWhack;
    this.lastFire = t.sinceFire;
    const dt = frame.dt;
    if (!this.resetWhack) this.tWhack = Math.min(LONG_AGO, this.tWhack + dt);
    if (!this.resetFire) this.tFire = Math.min(LONG_AGO, this.tFire + dt);
    this.resetWhack = false;
    this.resetFire = false;
    const charge = clamp(Number.isFinite(t.charge) ? t.charge : 0, 0, 1);
    this.charge += (charge - this.charge) * (1 - Math.exp(-18 * Math.min(dt, 0.1)));
  }

  /**
   * Turns the face lazily towards a point while it is near, and back to the simulation's heading when
   * it goes. A critically damped spring with a top speed, so it never snaps round.
   */
  attend(target: Vector3, up: number, dt: number): void {
    if (!(dt > 0)) return;
    const dx = target.x - this.pos.x;
    const dy = target.y - this.pos.y - up * this.toy.scale;
    const dz = target.z - this.pos.z;
    const near = 1 - smoothstep(ATTEND_NEAR, ATTEND_FAR, Math.hypot(dx, dy, dz));
    const want = Math.hypot(dx, dz) > 0.3 ? wrapAngle(Math.atan2(dx, dz) - this.yaw) : this.turn;
    const error = wrapAngle(want - this.turn) * near + wrapAngle(-this.turn) * (1 - near);
    const h = Math.min(dt, 0.05);
    this.turnVel += (TURN_RATE * TURN_RATE * error - 2 * TURN_RATE * this.turnVel) * h;
    this.turnVel = clamp(this.turnVel, -TURN_SPEED, TURN_SPEED);
    this.turn = wrapAngle(this.turn + this.turnVel * h);
  }

  /** The way its face points: the simulation's yaw and the turn towards the player. */
  get heading(): number {
    return wrapAngle(this.yaw + this.turn);
  }

  /** Lowers a ground toy until its base meets the terrain all round it; sampled only when it moves. */
  settle(terrain: (x: number, z: number) => number, reach: number): void {
    if (Math.abs(this.pos.x - this.sunkX) < 0.02 && Math.abs(this.pos.z - this.sunkZ) < 0.02) return;
    this.sunkX = this.pos.x;
    this.sunkZ = this.pos.z;
    const r = reach * this.toy.scale;
    let low = 0;
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      const h = terrain(this.pos.x + Math.sin(a) * r, this.pos.z + Math.cos(a) * r);
      if (Number.isFinite(h)) low = Math.min(low, h - this.pos.y);
    }
    this.sink = Math.max(-0.4, low);
  }

  /** Advances the event timers that only the view keeps. Call after the pose. */
  tick(dt: number): void {
    this.tBounce = Math.min(LONG_AGO, this.tBounce + dt);
    this.tPop = Math.min(LONG_AGO, this.tPop + dt);
    this.tFinale = Math.min(LONG_AGO, this.tFinale + dt);
  }

  /** The sooner of a whack and a breath: for kinds that answer both alike. */
  get tHit(): number {
    return Math.min(this.tWhack, this.tFire);
  }

  /** Lid closure from blinking, 0..1. */
  blink(dt: number): number {
    return this.blinker.update(dt);
  }

  /**
   * Eyes towards a world point, as angles in the face frame: the toy's rotation q about a centre
   * `up` above pos. Looks back ahead when the point is behind or far away.
   */
  gaze(target: Vector3, up: number, dt: number, limitX = 0.5, limitY = 0.35): void {
    tmpV.set(target.x - this.pos.x, target.y - this.pos.y - up * this.toy.scale, target.z - this.pos.z);
    const far = tmpV.length();
    tmpQ.copy(this.q).invert();
    tmpV.applyQuaternion(tmpQ);
    let gx = Math.atan2(tmpV.x, tmpV.z);
    let gy = Math.atan2(tmpV.y, Math.hypot(tmpV.x, tmpV.z));
    const interest = (Math.abs(gx) < 1.9 ? 1 : 0) * (far < 30 ? 1 : 0);
    gx = clamp(gx, -limitX, limitX) * interest;
    gy = clamp(gy, -limitY, limitY) * interest;
    this.gazeX.step(gx, dt);
    this.gazeY.step(gy, dt);
  }

  /** Rotation for a toy that only turns: its yaw. */
  setYaw(extra = 0): Quaternion {
    return this.q.setFromAxisAngle(axisY, this.heading + extra);
  }

  /**
   * matrix = T(pos + lift) R(q) S(scale) Squash(d, s about c). d and c are in the toy's own space;
   * size multiplies the toy's scale (swelling, fading).
   */
  compose(lift: number, size: number, d: Vector3 | null, s: number, c: Vector3 | null): void {
    const scale = this.toy.scale * size * this.fade;
    tmpV.set(this.pos.x, this.pos.y + lift * this.toy.scale + this.sink, this.pos.z);
    this.matrix.compose(tmpV, this.q, one.set(scale, scale, scale));
    if (d && Math.abs(s - 1) > 1e-4) squashAlong(this.matrix, d, s, c ?? zero, tmpM);
  }

  /** Puts a world direction into the toy's own frame (rotation only), normalised in xz when flat. */
  toLocal(dir: { x: number; y: number; z: number }, out: Vector3): Vector3 {
    tmpQ.copy(this.q).invert();
    return out.set(dir.x, dir.y, dir.z).applyQuaternion(tmpQ);
  }

  /** Common instance slots: lids, gaze and heat in A; tint in C.rgb; mood and mouth in D. */
  face(lid: number, heat: number, mood: number, open: number, blush: number, cross = 0): void {
    this.a[0] = clamp(lid, 0, 1);
    this.a[1] = this.gazeX.x;
    this.a[2] = this.gazeY.x;
    this.a[3] = clamp(heat, 0, 1.2);
    this.d[0] = clamp(mood, -1, 1);
    this.d[1] = clamp(open, 0, 1);
    this.d[2] = clamp(blush, 0, 1);
    this.d[3] = clamp(cross, 0, 1);
  }

  tint(rgb: readonly [number, number, number]): void {
    this.c[0] = rgb[0];
    this.c[1] = rgb[1];
    this.c[2] = rgb[2];
  }
}

/** A decaying bounce: starts at full strength the moment it is struck. */
export function ring(t: number, rate: number, decay: number): number {
  if (!(t >= 0) || t > 8) return 0;
  return Math.cos(t * rate) * Math.exp(-t * decay);
}

/** Glow left by fire: on at once, gone in about two seconds. */
export function fireHeat(t: number): number {
  if (!(t >= 0) || t > 3) return 0;
  return Math.exp(-t * 1.6) * (t < 0.05 ? 0.7 + t * 6 : 1);
}

