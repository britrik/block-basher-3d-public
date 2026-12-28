import { Quaternion, Vector3, type Bone } from 'three';
import { clamp, damp, lerp, smoothstep, wrapAngle } from '../../core/math';
import type { FriendMode, FriendState, Vec3 } from '../../sim/types';
import { DB, DRAGON_BONES, dragonBindPosition } from './dragon-geometry';

// ---------------------------------------------------------------- channels

const R = (bone: number, axis: 0 | 1 | 2) => bone * 3 + axis;
const X = 0, Y = 1, Z = 2;
let next = DRAGON_BONES * 3;
/** Lift of the whole body, metres. */
const PY = next++;
/** Extra body pitch about the squash pivot, nose down positive. */
const PITCH = next++;
/** Vertical squash (negative squashes). */
const SQY = next++;
const LID = next++, HAPPY = next++, BELLY = next++;
const N = next;

type Pose = Float32Array;

function addScaled(out: Pose, src: Pose, w: number): void {
  for (let i = 0; i < N; i++) out[i]! += src[i]! * w;
}

/** Critically sampled spring: sub-stepped so it survives dt spikes, frozen at dt 0. */
class Spring {
  x = 0;
  v = 0;
  constructor(public omega: number, public zeta: number) {}
  step(target: number, dt: number): number {
    if (!(dt > 0)) return this.x;
    const steps = Math.min(12, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = this.omega * this.omega * (target - this.x) - 2 * this.zeta * this.omega * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    if (!Number.isFinite(this.x) || !Number.isFinite(this.v)) this.reset(target);
    return this.x;
  }
  kick(v: number): void {
    this.v += v;
  }
  reset(x: number): void {
    this.x = x;
    this.v = 0;
  }
}

/** Downstroke faster than the upstroke: 1 at the top, -1 at the bottom. */
function beatWave(phase: number): number {
  const p = phase - Math.floor(phase);
  // Top at 0, bottom at 0.42, back to the top at 1.
  return p < 0.42 ? Math.cos(Math.PI * p / 0.42) : -Math.cos(Math.PI * (p - 0.42) / 0.58);
}

export interface DragonFace {
  /** 0 open .. 1 closed. */
  lid: number;
  /** 0 neutral .. 1 smiling (closed lids curve into happy arcs). */
  happy: number;
  lookX: number;
  lookY: number;
}

/** Signals for the rider and effects, from the last update. */
export interface DragonRigOut {
  /** Wing beat strength, 0..1, and the beat itself, 1 top .. -1 bottom. */
  beat: number;
  wave: number;
}

const ASLEEP_NEAR = 10;
const SIDES = [1, -1] as const;
const TAILS = [DB.tail1, DB.tail2, DB.tail3, DB.tail4] as const;
/** Sitting: the tail curls round on the grass. */
const SIT_CURL = [1.25, 0.7, 0.9, 0.45] as const;
const SIT_DOWN = [0.1, 0.02, 0, -0.05] as const;
/** Sitting forelegs: reaching forward and down so the paws rest flat on the grass. */
const SIT_ARM = -0.82;
const SIT_PAW = 0.86;
/** Flying: the tail streams back, lowered along the body in a dive. */
const FLY_TAIL = [0.42, 0.08, -0.1, -0.25] as const;
const DIVE_TAIL = [0.45, 0.25, 0.1, 0] as const;

export class DragonRig {
  readonly face: DragonFace = { lid: 1, happy: 0, lookX: 0, lookY: 0 };
  readonly out: DragonRigOut = { beat: 0, wave: 0 };

  private readonly pose = new Float32Array(N);
  private readonly tmp = new Float32Array(N);
  private wSit = 1;
  private wRide = 0;
  private time = 0;
  private phase = 0;
  private amp = 0;
  private freq = 1.6;
  private sinceLevelBeat = 0;
  private dive = 0;
  private flare = 0;
  private climb = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private yawRate = 0;
  private pitchRate = 0;
  private lastMode: FriendMode = 'idle';
  private takeoff = 10;
  private landing = 10;
  private lastBop = 1e9;
  private lastFire = 1e9;
  private bopT = 10;
  private psi = 0;
  private blinkIn = 1.5;
  private blink = 10;
  private awake = 0;
  private lookX = 0;
  private lookY = 0;
  private headTurn = 0;
  /** Head tilt at the player when awake and sitting. */
  private tilt = 0;
  private initialised = false;
  private seed: number;

  private readonly squash = new Spring(13, 0.32);
  private readonly squashY = new Spring(15, 0.4);
  private readonly neckYaw = new Spring(5.5, 0.75);
  private readonly neckPitch = new Spring(6, 0.8);
  private readonly tailYaw = [new Spring(4.2, 0.6), new Spring(3.6, 0.55), new Spring(3.1, 0.5), new Spring(2.7, 0.45)];
  private readonly tailPitch = [new Spring(5, 0.6), new Spring(4.4, 0.55), new Spring(3.8, 0.5), new Spring(3.2, 0.45)];
  private readonly earL = new Spring(11, 0.28);
  private readonly earR = new Spring(10, 0.3);
  private readonly heave = new Spring(9, 0.6);

  private readonly q1 = new Quaternion();
  private readonly q2 = new Quaternion();
  private readonly axisY = new Vector3(0, 1, 0);
  private readonly v1 = new Vector3();
  private readonly hipsOffset = dragonBindPosition(DB.hips).sub(dragonBindPosition(DB.squash));
  private readonly puffBind = [dragonBindPosition(DB.puffL).sub(dragonBindPosition(DB.head)), dragonBindPosition(DB.puffR).sub(dragonBindPosition(DB.head))];

  constructor(private readonly bones: readonly Bone[], seed: number) {
    this.seed = seed;
    this.time = seed * 3.7;
  }

  /**
   * Poses the bones from the friend's state. toPlayer is the player relative to the dragon in its own
   * yaw frame (x its left, z ahead), for the gaze.
   */
  update(f: FriendState, rawDt: number, toPlayer: Vec3, ridden: boolean): void {
    const dt = Math.min(Math.max(Number.isFinite(rawDt) ? rawDt : 0, 0), 1 / 20);
    if (!this.initialised) {
      this.initialised = true;
      this.lastYaw = f.yaw;
      this.lastPitch = f.pitch;
      this.lastMode = f.mode;
      this.lastBop = f.sinceBop;
      this.lastFire = f.sinceFire;
      this.wSit = f.mode === 'idle' || f.mode === 'wait' ? 1 : 0;
      this.awake = f.mode === 'idle' ? 0 : 1;
    }
    this.time += dt;
    const t = this.time;

    // ---- transitions read from the state
    const flying = f.mode !== 'idle' && f.mode !== 'wait';
    if (f.mode !== this.lastMode) {
      const wasFlying = this.lastMode !== 'idle' && this.lastMode !== 'wait';
      if (flying && !wasFlying) {
        this.takeoff = 0;
        this.phase = 0.02;
        this.amp = Math.max(this.amp, 0.9);
      } else if (!flying && wasFlying) {
        this.landing = 0;
        this.squashY.kick(-1.6);
      }
      this.lastMode = f.mode;
    }
    if (f.sinceBop + 1e-4 < this.lastBop) {
      this.bopT = 0;
      const local = Math.atan2(f.bopDir.x, f.bopDir.z) - f.yaw;
      this.psi = Math.abs(f.bopDir.x) + Math.abs(f.bopDir.z) > 1e-3 ? local : 0;
      // Big enough to read from 8 m: about half again as short along the hit, then a springy rebound.
      this.squash.kick(12);
      this.squashY.kick(-2.4);
      this.earL.kick(-9);
      this.earR.kick(-8);
      this.awake = 1;
    }
    this.lastBop = f.sinceBop;
    if (f.sinceFire + 1e-4 < this.lastFire) this.earL.kick(3), this.earR.kick(3);
    this.lastFire = f.sinceFire;
    if (dt > 0) {
      this.takeoff += dt;
      this.landing += dt;
      this.bopT += dt;
      this.yawRate = damp(this.yawRate, clamp(wrapAngle(f.yaw - this.lastYaw) / dt, -3, 3), 8, dt);
      this.pitchRate = damp(this.pitchRate, clamp((f.pitch - this.lastPitch) / dt, -2, 2), 8, dt);
    }
    this.lastYaw = f.yaw;
    this.lastPitch = f.pitch;

    // ---- weights
    this.wSit = damp(this.wSit, flying ? 0 : 1, flying ? 6 : 2.6, dt);
    this.wRide = damp(this.wRide, ridden ? 1 : 0, 5, dt);
    const wS = this.wSit, wF = 1 - wS;
    const near = Math.hypot(toPlayer.x, toPlayer.z);
    const wantAwake = flying || f.mode === 'wait' || this.bopT < 1.5 || this.landing < 3 ? 1 : 0;
    this.awake = damp(this.awake, wantAwake, wantAwake ? 6 : 0.5, dt);

    // ---- flight beat, from the climb
    const speed = Math.max(0, f.speed);
    const vy = f.vel.y;
    this.climb = damp(this.climb, Math.max(smoothstep(0.5, 6, vy), smoothstep(0.06, 0.35, f.pitch)), 3, dt);
    this.dive = damp(this.dive, smoothstep(-0.12, -0.45, f.pitch) * smoothstep(18, 28, speed), 4, dt);
    const slow = smoothstep(11, 5, speed);
    const descending = smoothstep(-0.5, -3, vy);
    this.flare = damp(this.flare, flying ? slow * descending * (1 - this.climb) : 0, 3, dt);
    this.sinceLevelBeat += dt;
    let occasional = 0;
    if (this.sinceLevelBeat > 3.4 + 1.6 * ((this.seed * 0.37 + Math.floor(t / 5)) % 1)) {
      if (this.sinceLevelBeat > 3.4 + 1.6 + 1.4) this.sinceLevelBeat = 0;
      occasional = 0.42 * (1 - this.dive);
    }
    const takeoffBoost = 1 - smoothstep(0.9, 1.8, this.takeoff);
    const beatTarget = flying ? clamp(Math.max(0.95 * this.climb, occasional, 0.75 * slow * (1 - descending), takeoffBoost, 0.6 * this.flare) * (1 - 0.95 * this.dive), 0, 1) : 0;
    this.amp = damp(this.amp, beatTarget, beatTarget > this.amp ? 4 : 1.6, dt);
    // Strong beats are slow and deep; light ones quicker and shallow.
    this.freq = damp(this.freq, lerp(1.9, 1.3, this.climb), 2, dt);
    if (this.amp > 0.02 || beatTarget > 0) this.phase += this.freq * dt;
    else this.phase = damp(this.phase, Math.round(this.phase), 2, dt);
    const wave = beatWave(this.phase);
    this.out.beat = this.amp;
    this.out.wave = wave;

    // ---- layers
    const P = this.pose.fill(0);
    const T = this.tmp;
    if (wS > 1e-3) { this.sitPose(T.fill(0), t); addScaled(P, T, wS); }
    if (wF > 1e-3) { this.flyPose(T.fill(0), t, wave); addScaled(P, T, wF); }
    this.overlays(P, f, t, dt, toPlayer, near, wF);

    this.apply(P);
  }

  // ---------------------------------------------------------------- layers

  /**
   * A loaf on the grass: chest low, forepaws resting in front, tail curled round its right side with the
   * leaf by the paws. Asleep, the chin sinks towards the paws and the head turns to the tail; awake,
   * the head comes up and tilts at the player.
   */
  private sitPose(o: Pose, t: number): void {
    const br = Math.sin(t * Math.PI * 2 * 0.2);
    const up = this.awake;
    const doze = 1 - up;
    o[PITCH] = 0.06;
    o[PY] = -0.36 + 0.012 * br;
    o[BELLY] = 0.035 * br;
    o[R(DB.chest, X)] = -0.02 * br;
    // Asleep: neck curls down and round to the right, chin by the paws, rising a little with each breath.
    o[R(DB.neck1, X)] = lerp(1.05, 0.32, up) - 0.02 * br * doze;
    o[R(DB.neck2, X)] = lerp(-0.1, 0.08, up) - 0.03 * br * doze;
    o[R(DB.head, X)] = lerp(-0.92, -0.3, up) + 0.03 * Math.sin(t * 0.37) * up;
    o[R(DB.neck1, Y)] = -0.3 * doze;
    o[R(DB.neck2, Y)] = -0.3 * doze;
    o[R(DB.head, Y)] = -0.2 * doze;
    o[R(DB.head, Z)] = -0.22 * doze + this.tilt * up + 0.04 * Math.sin(t * 0.5 + this.seed) * up;
    // Forepaws resting flat on the grass in front of the chest; hind feet tucked along the flanks.
    for (const s of SIDES) {
      const arm = s > 0 ? DB.armL : DB.armR, paw = s > 0 ? DB.pawL : DB.pawR;
      const thigh = s > 0 ? DB.thighL : DB.thighR, foot = s > 0 ? DB.footL : DB.footR;
      o[R(arm, X)] = SIT_ARM;
      o[R(arm, Z)] = -0.04 * s;
      o[R(paw, X)] = SIT_PAW;
      o[R(thigh, X)] = -0.1;
      o[R(foot, X)] = -1.35;
      o[R(thigh, Z)] = 0.06 * s;
    }
    // Tail curled round on the ground, its tip twitching now and then.
    for (let i = 0; i < 4; i++) {
      o[R(TAILS[i]!, Y)] = SIT_CURL[i]! + (i === 3 ? 0.15 * Math.sin(t * 0.9) * smoothstep(0.6, 1, Math.sin(t * 0.21 + this.seed)) : 0);
      o[R(TAILS[i]!, X)] = SIT_DOWN[i]!;
    }
    for (const s of SIDES) this.foldWing(o, s, 1, t);
    // Lids follow sleepiness in the overlays.
    o[LID] = 0;
    o[HAPPY] = 0;
  }

  private foldWing(o: Pose, s: number, k: number, t: number): void {
    const up = s > 0 ? DB.wingUpL : DB.wingUpR, fore = s > 0 ? DB.wingForeL : DB.wingForeR;
    const fa = s > 0 ? DB.fingerAL : DB.fingerAR, fb = s > 0 ? DB.fingerBL : DB.fingerBR, fc = s > 0 ? DB.fingerCL : DB.fingerCR;
    // Bat fold: elbow back along the flank, wrist forward by the shoulder, fingers back again.
    o[R(up, Y)]! += s * 1.55 * k;
    o[R(up, Z)]! += s * (-0.42 + 0.02 * Math.sin(t * 0.7)) * k;
    o[R(fore, Y)]! += -s * 3.45 * k;
    o[R(fore, Z)]! += s * 0.1 * k;
    o[R(fa, Y)]! += s * 3.0 * k;
    o[R(fb, Y)]! += s * 2.45 * k;
    o[R(fc, Y)]! += s * 1.9 * k;
    o[R(fa, Z)]! += s * 0.05 * k;
    o[R(fb, Z)]! += -s * 0.0 * k;
    o[R(fc, Z)]! += -s * 0.05 * k;
  }

  private flyPose(o: Pose, t: number, wave: number): void {
    const A = this.amp, dive = this.dive, flare = this.flare;
    const glide = 1 - A;
    // Body: the sim owns pitch and bank; a breath of heave with each downstroke.
    o[PITCH] = -0.25 * flare;
    o[BELLY] = 0.015 * Math.sin(t * 2.4);
    // Neck forward and up, head level and keen.
    o[R(DB.neck1, X)] = 0.62 + 0.12 * dive - 0.15 * flare;
    o[R(DB.neck2, X)] = 0.2 + 0.1 * dive - 0.1 * flare + 0.04 * A * wave;
    o[R(DB.head, X)] = -0.6 - 0.15 * dive + 0.15 * flare - 0.05 * A * wave;
    // Tail streams back, swimming a little; it rises and falls against the beat.
    for (let i = 0; i < 4; i++) {
      const sw = Math.sin(t * 1.7 - i * 0.7);
      o[R(TAILS[i]!, X)] = FLY_TAIL[i]! - DIVE_TAIL[i]! * dive - 0.08 * A * beatWave(this.phase - 0.12 * (i + 1)) - 0.25 * flare * (i === 0 ? 1 : 0.3);
      o[R(TAILS[i]!, Y)] = (0.04 + 0.05 * glide) * sw * (1 - dive * 0.7);
    }
    // Legs tucked: front paws curled under the chest, hind legs trailing.
    for (const s of SIDES) {
      const arm = s > 0 ? DB.armL : DB.armR, paw = s > 0 ? DB.pawL : DB.pawR;
      const thigh = s > 0 ? DB.thighL : DB.thighR, foot = s > 0 ? DB.footL : DB.footR;
      o[R(arm, X)] = lerp(-1.0, 0.1, flare) + 0.06 * Math.sin(t * 3 + s);
      o[R(paw, X)] = lerp(-0.9, -0.2, flare);
      o[R(arm, Z)] = 0.1 * s;
      o[R(thigh, X)] = lerp(1.4, -0.1, flare);
      o[R(foot, X)] = lerp(0.9, 0.3, flare);
      o[R(thigh, Z)] = 0.08 * s;
    }
    // Wings.
    for (const s of SIDES) {
      const up = s > 0 ? DB.wingUpL : DB.wingUpR, fore = s > 0 ? DB.wingForeL : DB.wingForeR;
      const fa = s > 0 ? DB.fingerAL : DB.fingerAR, fb = s > 0 ? DB.fingerBL : DB.fingerBR, fc = s > 0 ? DB.fingerCL : DB.fingerCR;
      const trim = 0.05 * Math.sin(t * 1.1 + s * 0.8) + 0.03 * Math.sin(t * 2.3 + s);
      const lag = beatWave(this.phase - 0.09);
      const tipLag = beatWave(this.phase - 0.17);
      const upstroke = Math.max(0, Math.sin(Math.PI * 2 * (this.phase - 0.42) * 0.86)) * (this.phase % 1 > 0.42 ? 1 : 0);
      // Big flap at the shoulder, the hand following late so the wing whips.
      // Gliding, a gull shape: up at the shoulder, the hand tipped down, so it reads from behind.
      o[R(up, Z)] = s * (0.14 + 0.16 * glide * (1 - dive) + 0.82 * A * wave + glide * trim * (1 - dive) + 0.35 * flare);
      o[R(fore, Z)] = s * (0.3 * A * lag - 0.24 * glide * (1 - dive) + 0.05 * trim);
      const fz = s * (0.28 * A * tipLag - 0.04 * glide);
      o[R(fa, Z)] = fz;
      o[R(fb, Z)] = fz;
      o[R(fc, Z)] = fz;
      // Recovery: the hand folds in a little on the way up.
      o[R(fore, Y)] = -s * 0.35 * A * upstroke;
      o[R(fa, Y)] = s * 0.25 * A * upstroke;
      o[R(fb, Y)] = s * 0.2 * A * upstroke;
      // The wing chord twists nose down on the downstroke for thrust.
      o[R(up, X)] = 0.12 * A * -wave * 0.5 + 0.12 * flare;
      // Forward reach in a flare, swept back in a dive.
      o[R(up, Y)] = s * (0.9 * dive - 0.35 * flare);
      o[R(fore, Y)]! += -s * 0.55 * dive;
      o[R(fa, Y)]! += s * 0.7 * dive;
      o[R(fb, Y)]! += s * 0.55 * dive;
      o[R(fc, Y)]! += s * 0.4 * dive;
      o[R(up, Z)]! += -s * 0.08 * dive;
    }
    o[LID] = 0;
  }

  private overlays(P: Pose, f: FriendState, t: number, dt: number, toPlayer: Vec3, near: number, wF: number): void {
    const wS = 1 - wF;
    // ---- take-off: a crouch with the wings up, then a leap on the first downstroke.
    if (this.takeoff < 1.2) {
      const tt = this.takeoff;
      const crouch = Math.sin(Math.PI * clamp(tt / 0.24, 0, 1));
      const leap = Math.sin(Math.PI * clamp((tt - 0.2) / 0.5, 0, 1));
      P[SQY]! += -0.16 * crouch + 0.1 * leap;
      P[PY]! += -0.12 * crouch;
      P[PITCH]! += -0.25 * leap;
      P[R(DB.neck1, X)]! += -0.25 * crouch;
      P[R(DB.head, X)]! += 0.2 * crouch - 0.2 * leap;
    }
    // ---- landing: wings flare and fold, a squash on touch-down, then settle.
    if (this.landing < 1.6) {
      const lt = this.landing;
      const open = 1 - smoothstep(0.15, 1.3, lt);
      for (const s of SIDES) {
        const up = s > 0 ? DB.wingUpL : DB.wingUpR;
        P[R(up, Z)]! += s * 0.6 * open * Math.sin(Math.PI * clamp(lt / 1.3, 0, 1) + 0.6);
      }
      P[R(DB.head, X)]! += -0.15 * open;
    }
    // ---- bop: a hop and a happy face.
    let happyFace = 0;
    if (this.bopT < 1.2) {
      const bt = this.bopT;
      const hop = bt < 0.5 ? Math.sin(Math.PI * bt / 0.5) : 0;
      P[PY]! += 0.55 * hop * smoothstep(0.03, 0.12, bt);
      happyFace = smoothstep(0, 0.06, bt) * (1 - smoothstep(0.75, 1.1, bt));
      P[R(DB.head, X)]! += -0.25 * happyFace;
      P[R(DB.neck2, X)]! += -0.1 * happyFace;
      P[R(DB.jaw, X)]! += 0.28 * happyFace;
    }
    // ---- fire: inhale with the head back, then a thrust with the mouth wide, then a pleased blink.
    const ft = f.sinceFire;
    let fireOpen = 0, fireBlink = 0, inhale = 0;
    if (ft >= 0 && ft < 1.1) {
      inhale = ft < 0.12 ? Math.sin(0.5 * Math.PI * ft / 0.12) : 1 - smoothstep(0.12, 0.3, ft);
      const thrust = smoothstep(0.1, 0.2, ft) * (1 - smoothstep(0.5, 0.7, ft));
      fireOpen = smoothstep(0.1, 0.17, ft) * (1 - smoothstep(0.52, 0.64, ft));
      fireBlink = smoothstep(0.6, 0.68, ft) * (1 - smoothstep(0.82, 0.95, ft));
      P[BELLY]! += 0.12 * inhale;
      P[R(DB.chest, X)]! += -0.08 * inhale;
      // The thrust reaches the head forward and keeps it level, so the breath goes straight ahead.
      P[R(DB.neck1, X)]! += -0.3 * inhale + 0.3 * thrust;
      P[R(DB.neck2, X)]! += -0.15 * inhale - 0.12 * thrust;
      P[R(DB.head, X)]! += -0.25 * inhale - 0.22 * thrust;
      P[R(DB.jaw, X)]! += 0.7 * fireOpen;
    }
    // ---- breathing puffs while it dozes, and a wisp after a breath of fire.
    {
      const b = (t * 0.2 + this.seed * 0.31) % 1;
      const pp = (b - 0.52) / 0.42;
      const doze = wS * (1 - this.awake);
      let pr = pp > 0 && pp < 1 ? pp : -1;
      let size = doze * (pr >= 0 ? Math.pow(Math.sin(Math.PI * pr), 0.6) : 0);
      if (ft > 0.6 && ft < 1.8) {
        const q = (ft - 0.6) / 1.2;
        const s2 = Math.pow(Math.sin(Math.PI * q), 0.6) * 0.8;
        if (s2 > size) { size = s2; pr = q; }
      }
      this.puff = size;
      this.puffT = Math.max(0, pr);
    }
    // ---- ridden: keen, ears back, a small grin.
    const ride = this.wRide;
    if (ride > 1e-3) {
      // Head held high so its horns and ears frame the rider from the camera behind.
      P[R(DB.neck1, X)]! += -0.34 * ride;
      P[R(DB.neck2, X)]! += -0.06 * ride;
      P[R(DB.head, X)]! += 0.3 * ride;
      P[R(DB.jaw, X)]! += 0.06 * ride;
    }
    // ---- the neck leads and the tail lags through turns.
    const turn = clamp(this.yawRate * 0.32, -0.55, 0.55) * wF;
    const ny = this.neckYaw.step(turn + this.headTurn * wS, dt);
    P[R(DB.neck1, Y)]! += ny * 0.35;
    P[R(DB.neck2, Y)]! += ny * 0.35;
    P[R(DB.head, Y)]! += ny * 0.3;
    P[R(DB.head, Z)]! += -ny * 0.25 * wF;
    const np = this.neckPitch.step(clamp(this.pitchRate * 0.18, -0.3, 0.3) * wF, dt);
    P[R(DB.neck1, X)]! += -np * 0.6;
    P[R(DB.head, X)]! += -np * 0.4;
    let carry = clamp(-this.yawRate * 0.22, -0.4, 0.4) * wF;
    let carryP = clamp(this.pitchRate * 0.12, -0.25, 0.25) * wF;
    for (let i = 0; i < 4; i++) {
      const y = this.tailYaw[i]!.step(carry, dt);
      const x = this.tailPitch[i]!.step(carryP, dt);
      P[R(TAILS[i]!, Y)]! += y;
      P[R(TAILS[i]!, X)]! += x;
      carry = y * 0.9;
      carryP = x * 0.85;
    }

    // ---- gaze: dozing eyes open a crack when the player comes close and follow them.
    const awake = this.awake;
    const close = wS * (1 - awake) * smoothstep(ASLEEP_NEAR, ASLEEP_NEAR * 0.6, near);
    const lx = near > 0.01 ? clamp(Math.atan2(toPlayer.x, Math.max(0.3, toPlayer.z)) * 0.9, -0.9, 0.9) : 0;
    const ly = clamp(Math.atan2(toPlayer.y - 2.2, Math.max(1, near)) * 0.9, -0.5, 0.5);
    const watch = Math.max(close, wS * awake, ride > 0.5 ? 0 : wF * smoothstep(25, 8, near));
    this.headTurn = damp(this.headTurn, clamp(lx * 0.9, -0.6, 0.6) * Math.max(close, wS * awake), 3, dt);
    // A curious tilt towards the side the player is on.
    this.tilt = damp(this.tilt, (lx >= 0 ? 0.28 : -0.28) * smoothstep(0.02, 0.2, Math.abs(lx) + 0.1) * wS * awake, 2.5, dt);
    this.lookX = damp(this.lookX, lx * watch, 12, dt);
    this.lookY = damp(this.lookY, ly * watch, 12, dt);

    // ---- blink
    this.blinkIn -= dt;
    if (this.blinkIn <= 0) {
      this.blink = 0;
      this.blinkIn = 2.4 + ((t * 7.31 + this.seed) % 1) * 3;
    }
    this.blink += dt;
    const blinkLid = this.blink < 0.2 ? (this.blink < 0.07 ? this.blink / 0.07 : 1 - (this.blink - 0.07) / 0.13) : 0;

    // ---- face
    const sleepy = wS * (1 - awake);
    // A content peek, not a glare: half lids with a smile in the lower ones.
    let lid = lerp(P[LID]!, 1, sleepy) * (1 - close * 0.62);
    lid = lerp(lid, 0, wF * (1 - wS));
    lid = Math.max(lid, blinkLid * (1 - sleepy));
    let happy = Math.max(P[HAPPY]!, 0.45 * close);
    // Happy arcs when bopped and after a breath of fire.
    lid = Math.max(lid, happyFace, fireBlink);
    happy = Math.max(happy, happyFace, fireBlink, 0.25 * fireOpen);
    lid = lerp(lid, Math.min(lid, 0.0), inhale);
    // Keen when ridden: wide, with a smile in the lower lids.
    happy = Math.max(happy, 0.22 * ride * (1 - lid));
    const face = this.face;
    face.lid = clamp(lid, 0, 1);
    face.happy = clamp(happy, 0, 1);
    face.lookX = this.lookX;
    face.lookY = this.lookY;

    // ---- ears flop on springs; back when ridden or diving.
    const back = Math.max(0.85 * ride, this.dive, 0.6 * fireOpen);
    const droop = 0.35 * sleepy;
    // Wing beats bob the ears.
    const flapKick = -this.out.beat * this.out.wave * wF * 1.5 * dt;
    this.earL.kick(flapKick);
    this.earR.kick(flapKick);
    const el = this.earL.step(0, dt), er = this.earR.step(0, dt);
    P[R(DB.earL, Z)]! += -droop + el * 0.12 + 0.05 * Math.sin(t * 0.8) * awake;
    P[R(DB.earR, Z)]! += droop - er * 0.12 - 0.05 * Math.sin(t * 0.8 + 1) * awake;
    P[R(DB.earL, Y)]! += 0.75 * back;
    P[R(DB.earR, Y)]! += -0.75 * back;
    P[R(DB.earL, X)]! += -0.35 * back;
    P[R(DB.earR, X)]! += -0.35 * back;

    // ---- squash springs
    this.squashAmt = this.squash.step(0, dt);
    P[SQY]! += this.squashY.step(0, dt);
    P[PY]! += this.heave.step(0.04 * this.amp * -this.out.wave * wF * (1 - ride * 0.6), dt);
  }

  private puff = 0;
  private puffT = 0;
  private squashAmt = 0;

  // ---------------------------------------------------------------- apply

  private apply(P: Pose): void {
    const bones = this.bones;
    for (let b = 0; b < DATA_START; b++) bones[b]!.rotation.set(P[R(b, X)]!, P[R(b, Y)]!, P[R(b, Z)]!);
    bones[DB.root]!.position.set(0, P[PY]!, 0);
    // Squash along the bop direction: the squash bone turns to face it, scales, and the hips turn back.
    const sq = clamp(this.squashAmt, -0.45, 0.65);
    const sy = clamp(1 + P[SQY]!, 0.6, 1.35);
    const along = 1 - sq * 0.75;
    const across = 1 / Math.sqrt(Math.max(0.4, along * sy));
    const sqb = bones[DB.squash]!;
    this.q1.setFromAxisAngle(this.axisY, this.psi);
    this.q2.setFromAxisAngle(this.v1.set(1, 0, 0), P[PITCH]!);
    sqb.quaternion.copy(this.q2).multiply(this.q1);
    sqb.scale.set(across, sy * (1 - sq * 0.25), along);
    const hips = bones[DB.hips]!;
    this.q1.setFromAxisAngle(this.axisY, -this.psi);
    hips.position.copy(this.hipsOffset).applyQuaternion(this.q1);
    hips.quaternion.premultiply(this.q1);
    const belly = 1 + P[BELLY]!;
    bones[DB.belly]!.scale.set(belly, 1 + (belly - 1) * 0.7, belly);
    // Puffs rise and drift forward from the nostrils, then melt away.
    for (let i = 0; i < 2; i++) {
      const pb = bones[DB.puffL + i]!;
      const s = this.puff * (i === 0 ? 1 : 0.85);
      const pt = this.puffT + (i === 0 ? 0 : 0.06);
      pb.position.copy(this.puffBind[i]!).add(this.v1.set((i === 0 ? 1 : -1) * 0.08 * pt, 0.05 + 0.4 * pt, 0.12 + 0.3 * pt));
      pb.scale.setScalar(Math.max(1e-3, s * (0.3 + 0.8 * pt)));
    }
  }
}

const DATA_START = DB.data0;
