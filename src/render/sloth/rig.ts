import { Euler, Matrix4, Quaternion, Vector3, type Bone, type Object3D } from 'three';
import { clamp, damp, lerp, smoothstep, wrapAngle } from '../../core/math';
import type { PlayerState, SceneryTree, SimEvent, World } from '../../sim/types';
import type { FrameContext } from '../view';
import { branchAt, branchSag, type BranchPoint } from '../world/branches';
import { trunkAt } from '../world/foliage';
import { BONE, BONE_COUNT, bindPosition, J, LEG } from './model';

// ---------------------------------------------------------------- channels

const R = (bone: number, axis: 0 | 1 | 2) => bone * 3 + axis;
const X = 0, Y = 1, Z = 2;
let next = BONE_COUNT * 3;
const PX = next++, PY = next++, PZ = next++, SQ = next++;
const STX = next++, STY = next++, STZ = next++, GRIP = next++;
const LID = next++, SQUINT = next++, EYES = next++, MOUTH = next++, WIDE = next++, YAWN = next++;
const N = next;

type Pose = Float32Array;

function neutral(o: Pose): Pose {
  o.fill(0);
  o[GRIP] = 0.2;
  o[EYES] = 1;
  return o;
}

function addScaled(out: Pose, src: Pose, w: number): void {
  for (let i = 0; i < N; i++) out[i]! += src[i]! * w;
}

const B = BONE;
const LEGS = [[B.thighL, B.shinL, B.footL, 1], [B.thighR, B.shinR, B.footR, -1]] as const;

// ---------------------------------------------------------------- springs

class Spring {
  x = 0;
  v = 0;
  constructor(public omega: number, public zeta: number) {}
  step(target: number, dt: number): number {
    if (dt <= 0) return this.x;
    const steps = Math.ceil(dt / (1 / 120));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = this.omega * this.omega * (target - this.x) - 2 * this.zeta * this.omega * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  reset(x: number): void {
    this.x = x;
    this.v = 0;
  }
}

/** Slerp from a to b, or to -b (the same rotation, reached the other way round) when sign is -1. */
function slerpWay(a: Quaternion, b: Quaternion, t: number, sign: 1 | -1, out: Quaternion): Quaternion {
  const bx = b.x * sign, by = b.y * sign, bz = b.z * sign, bw = b.w * sign;
  const cos = clamp(a.x * bx + a.y * by + a.z * bz + a.w * bw, -1, 1);
  const angle = Math.acos(cos);
  const sin = Math.sin(angle);
  let wa = 1 - t;
  let wb = t;
  if (sin > 1e-5) {
    wa = Math.sin((1 - t) * angle) / sin;
    wb = Math.sin(t * angle) / sin;
  }
  return out.set(a.x * wa + bx * wb, a.y * wa + by * wb, a.z * wa + bz * wb, a.w * wa + bw * wb).normalize();
}

function ease(t: number): number {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

function easeInOut(t: number): number {
  t = clamp(t, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

// ---------------------------------------------------------------- the rig

const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_Z = new Vector3(0, 0, 1);
const X_AXIS = AXIS_X;
const Z_AXIS = AXIS_Z;
/** Hanging: his pendulum is this long in the simulation. */
const HANG_DROP = 1.35;
/** A change in the wanted body frame from one frame to the next bigger than this is eased, not shown. */
const FRAME_LEAP_ANGLE = 0.35;
const FRAME_LEAP_DISTANCE = 0.25;
/** Seconds the limbs take to ease into or out of a grip. */
const GRIP_BLEND = 0.28;
/** Hanging: the point of his body (bind space, along his spine) that lies under the branch. */
const HANG_ANCHOR_Y = 0.55;
/** Hanging: from the bark down to his spine, metres: his tummy and its fur. */
const HANG_GAP = 0.3;
/** Climbing: from the bark to his spine. */
const CLIMB_GAP = 0.26;

interface Limb {
  upper: number; lower: number; end: number; arm: boolean;
  upperBind: Vector3; lowerBind: Vector3; endBind: Vector3; endSide: Vector3;
  upperLength: number; lowerLength: number;
}

function limb(side: 1 | -1, arm: boolean): Limb {
  const m = (v: Vector3) => new Vector3(v.x * side, v.y, v.z);
  if (arm) {
    const s = m(J.shoulder), e = m(J.elbow), w = m(J.wrist);
    return {
      upper: side > 0 ? BONE.upperArmL : BONE.upperArmR,
      lower: side > 0 ? BONE.foreArmL : BONE.foreArmR,
      end: side > 0 ? BONE.handL : BONE.handR,
      arm,
      upperBind: e.clone().sub(s).normalize(),
      lowerBind: w.clone().sub(e).normalize(),
      // The paw carries on from the forearm; its claws curl towards his middle.
      endBind: w.clone().sub(e).normalize(),
      endSide: new Vector3(-side, 0, 0),
      upperLength: s.distanceTo(e),
      lowerLength: e.distanceTo(w),
    };
  }
  const h = m(J.hip), k = m(J.knee), a = m(J.ankle);
  return {
    upper: side > 0 ? BONE.thighL : BONE.thighR,
    lower: side > 0 ? BONE.shinL : BONE.shinR,
    end: side > 0 ? BONE.footL : BONE.footR,
    arm,
    upperBind: k.clone().sub(h).normalize(),
    lowerBind: a.clone().sub(k).normalize(),
    // Toes forward, sole down.
    endBind: new Vector3(0, 0, 1),
    endSide: new Vector3(0, -1, 0),
    upperLength: h.distanceTo(k),
    lowerLength: k.distanceTo(a),
  };
}

/** Left paw, right paw, left foot, right foot. */
const LIMBS: readonly Limb[] = [limb(1, true), limb(-1, true), limb(1, false), limb(-1, false)];

const fx1 = new Vector3(), fy1 = new Vector3(), fz1 = new Vector3();
const fx2 = new Vector3(), fy2 = new Vector3(), fz2 = new Vector3();

/** The rotation taking a bind direction and side to a wanted direction and side. */
function frameRotation(bindDir: Vector3, bindSide: Vector3, dir: Vector3, side: Vector3, out: Quaternion, a: Matrix4, b: Matrix4): Quaternion {
  fx1.copy(bindDir).normalize();
  fy1.copy(bindSide).addScaledVector(fx1, -bindSide.dot(fx1)).normalize();
  fz1.crossVectors(fx1, fy1);
  fx2.copy(dir).normalize();
  fy2.copy(side).addScaledVector(fx2, -side.dot(fx2));
  if (fy2.lengthSq() < 1e-8) fy2.set(0, 1, 0).addScaledVector(fx2, -fx2.y);
  if (fy2.lengthSq() < 1e-8) fy2.set(1, 0, 0).addScaledVector(fx2, -fx2.x);
  fy2.normalize();
  fz2.crossVectors(fx2, fy2);
  a.makeBasis(fx1, fy1, fz1).transpose();
  b.makeBasis(fx2, fy2, fz2).multiply(a);
  return out.setFromRotationMatrix(b);
}

export interface RigOutput {
  capeOpen: number;
  flutter: number;
  dive: number;
  furFlat: number;
  capeSwayX: number;
  capeSwayZ: number;
  /** Body sway for the fur, world space. */
  sway: Vector3;
  wind: Vector3;
}

const ANKLE_Y = J.ankle.y;
const THIGH_BIND_ABS = Math.atan2(J.knee.z - J.hip.z, J.hip.y - J.knee.y);
const SHIN_BIND_ABS = Math.atan2(J.ankle.z - J.knee.z, J.knee.y - J.ankle.y);
const HIP_L = bindPosition(BONE.thighL).sub(J.hips);
const HIP_R = bindPosition(BONE.thighR).sub(J.hips);
/** Riding: how far his seated body is lifted off his feet, so he sits RIDER_SEAT (0.48 m) above them. */
const RIDE_LIFT = 0.3;

export class SlothRig {
  readonly out: RigOutput = {
    capeOpen: 0, flutter: 0, dive: 0, furFlat: 0, capeSwayX: 0, capeSwayZ: 0, sway: new Vector3(), wind: new Vector3(),
  };

  private readonly pose = new Float32Array(N);
  private readonly tmp = new Float32Array(N);
  private readonly swing = new Float32Array(N);

  // Mode weights.
  private wIdle = 1;
  private wRun = 0;
  private wAir = 0;
  private wGlide = 0;
  private wRescue = 0;
  private wRide = 0;
  private wDance = 0;

  private time = 0;
  private phase = 0;
  private idleTime = 0;
  private lastYaw = 0;
  private yawRate = 0;
  private groundSpeed = 0;
  private lastGong = -100;
  private wDizzy = 0;
  private dizzyTime = 0;
  private recoil = 0;
  private blinkIn = 2;
  private blink = 0;
  private spin = 0;
  private swingW = 0;
  private lastSwingSide: 1 | -1 = 1;
  private lastSwingT = 0;
  private strain = 0;
  private landCrouch = 0;
  private initialised = false;
  private gallop = 0;

  private readonly squash = new Spring(17, 0.32);
  private readonly cape = new Spring(12.7, 0.45);
  private readonly lean = new Spring(9, 0.7);
  private readonly roll = new Spring(8, 0.6);
  private readonly gPitch = new Spring(7, 0.75);
  private readonly gBank = new Spring(6, 0.65);
  private readonly headX = new Spring(16, 0.5);
  private readonly headY = new Spring(14, 0.55);
  private readonly headZ = new Spring(13, 0.5);
  private readonly stickBob = new Spring(15, 0.28);
  private readonly bellyJiggle = new Spring(20, 0.3);
  private readonly swayX = new Spring(7, 0.4);
  private readonly swayZ = new Spring(7, 0.4);
  private lookX = 0;
  private lookY = 0;
  private lookTimer = 1;
  private lookTX = 0;
  private lookTY = 0;
  private prevBob = 0;
  private prevBobV = 0;
  private readonly prevVel = new Vector3();
  private readonly accel = new Vector3();

  // Scratch.
  private readonly m1 = new Matrix4();
  private readonly q = new Quaternion();
  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly footL = new Vector3();
  private readonly footR = new Vector3();
  private footPitchL = 0;
  private readonly rideEuler = new Euler();
  private readonly rideQ = new Quaternion();
  private footPitchR = 0;

  constructor(private readonly bones: Bone[], private readonly stickSocket: Object3D, private readonly stickMesh: Object3D) {}

  // ---------------------------------------------------------------- perches, tricks and the coaster

  private wHang = 0;
  private wClimb = 0;
  private wCoast = 0;
  /** Normalised layer shares this frame, for the solvers that run after placement. */
  readonly shares = { hang: 0, climb: 0, coast: 0, glide: 0, ride: 0 };
  /** Unwrapped base pitch and bank, and how far the frame follows them exactly. */
  private basePitch = 0;
  private baseBank = 0;
  private lastPitch = 0;
  private lastBank = 0;
  private exact = 0;
  private wasExact = false;
  private framePitch = 0;
  private frameBank = 0;
  private pivotY = 0.72;
  // The drawn body frame, and what is left of the frame it had before a change of mode.
  private family: 'hang' | 'climb' | 'free' | 'none' = 'none';
  private readonly drawnQ = new Quaternion();
  private readonly drawnP = new Vector3();
  private readonly offsetQ = new Quaternion();
  private readonly offsetP = new Vector3();
  private offsetTime = 1;
  private offsetDuration = 1;
  private readonly targetQ = new Quaternion();
  private readonly targetP = new Vector3();
  private readonly lastTargetQ = new Quaternion();
  private readonly lastTargetP = new Vector3();
  private readonly qa = new Quaternion();
  private readonly qb = new Quaternion();
  private readonly qc = new Quaternion();
  private readonly va = new Vector3();
  private readonly vb = new Vector3();
  private readonly vc = new Vector3();
  private readonly vd = new Vector3();
  private readonly ve = new Vector3();
  private readonly m2 = new Matrix4();
  private readonly m3 = new Matrix4();
  private readonly branchPoint: BranchPoint = { x: 0, y: 0, z: 0, radius: 0 };
  private readonly trunk = { x: 0, z: 0, radius: 0 };
  /** Where each paw and foot holds on: along the branch, or round and up the trunk. Hands first. */
  private readonly grips = Array.from({ length: 4 }, () => ({ a: 0, b: 0, fromA: 0, fromB: 0, t: 1, set: false }));
  private gripTree = -1;
  private gripMode: 'hang' | 'climb' | null = null;
  private lastClimbY = 0;
  private climbVelocity = 0;
  private climbAround = 0;
  private climbIdle = 0;
  private hangPhase = 0;
  private breath = 0;
  private sleep = 1;
  private wake = 10;
  private trickKind: 'roll' | 'loop' | 'plunge' | null = null;
  private trickTime = 10;
  private wTrick = 0;
  private coastLoad = 1;
  private coastPitchPrev = 0;
  private grin = 0;
  private readonly stickSwing = new Spring(5.5, 0.18);
  private readonly stickSwingZ = new Spring(5.5, 0.18);

  /** Pitch and bank of the body frame: ordinary flight on springs, the coaster and a dragon exactly. */
  private flight(f: FrameContext, p: PlayerState, dt: number): void {
    const pitch = f.pose.pitch;
    const bank = f.pose.bank;
    // Unwrapped, so that a whole turn dropping out of the base never spins him.
    this.basePitch += wrapAngle(pitch - this.lastPitch);
    this.baseBank += wrapAngle(bank - this.lastBank);
    this.lastPitch = pitch;
    this.lastBank = bank;
    const exact = p.coasting >= 0 || p.riding >= 0;
    if (!exact && this.wasExact) {
      // Leaving the ribbon or the dragon: the base jumps and the flips take up the rest, so the
      // springs start where the base now is.
      this.gPitch.x = this.basePitch;
      this.gBank.x = this.baseBank;
      this.exact = 0;
    }
    this.wasExact = exact;
    this.exact = exact ? damp(this.exact, 1, 9, dt) : 0;
    this.gPitch.step(this.basePitch, dt);
    this.gBank.step(this.baseBank, dt);
    let flipPitch = f.pose.flipPitch ?? 0;
    // Dropping from a branch he is already belly up: he only has the second quarter turn to do.
    if (p.mode === 'air' && flipPitch > 0) flipPitch = (Math.PI / 2) * ease(flipPitch / Math.PI);
    this.framePitch = lerp(this.gPitch.x, this.basePitch, this.exact) + flipPitch;
    this.frameBank = lerp(this.gBank.x, this.baseBank, this.exact) + (f.pose.flipRoll ?? 0);
    if (p.mode !== 'glide' && p.mode !== 'air') {
      this.framePitch = flipPitch;
      this.frameBank = f.pose.flipRoll ?? 0;
    }
    // A dragon and the ribbon turn him about his seat; on his own he turns about his middle.
    this.pivotY = 0.72 * (1 - clamp(this.shares.ride + this.shares.coast, 0, 1));
  }

  /**
   * Places the body frame: hanging from the branch by his paws, hugging the trunk, or free with his
   * flips about his middle. A change of mode eases out of the old frame rather than popping.
   */
  place(object: Object3D, f: FrameContext, base: Vector3): void {
    const p = f.player;
    const world = f.sim.world;
    const tree = p.perch >= 0 ? world.trees[p.perch] : undefined;
    const family = tree && p.mode === 'hang' ? 'hang' : tree && p.mode === 'climb' ? 'climb' : 'free';
    if (family === 'hang') this.hangFrame(f, tree!, world);
    else if (family === 'climb') this.climbFrame(f, tree!, base);
    else this.freeFrame(f, base);
    // The wanted frame may also leap within a family: the mode changes a step before the drawn pose
    // catches up, and letting go of a branch turns his heading and flip at once. Ease that too.
    const leapt = this.family === family
      && (this.targetQ.angleTo(this.lastTargetQ) > FRAME_LEAP_ANGLE
        || this.vc.copy(this.targetP).sub(base).distanceTo(this.lastTargetP) > FRAME_LEAP_DISTANCE);
    if (family !== this.family || leapt) {
      if (this.family !== 'none') {
        // Whatever the old frame was, ease out of it from where it is drawn now.
        const left = Math.max(0, this.offsetDuration - this.offsetTime);
        this.offsetQ.copy(this.drawnQ).multiply(this.qa.copy(this.targetQ).invert());
        this.offsetP.copy(this.drawnP).sub(this.targetP);
        const wanted = this.family === 'climb' && family === 'free' ? 0.45 : family === 'climb' ? 0.22 : 0.3;
        this.offsetDuration = leapt ? Math.max(left, 0.25) : wanted;
        this.offsetTime = 0;
      } else {
        this.offsetTime = 1;
        this.offsetDuration = 1;
      }
      this.family = family;
    }
    this.lastTargetQ.copy(this.targetQ);
    // Relative to where he is, so that flying fast is not a leap.
    this.lastTargetP.copy(this.targetP).sub(base);
    this.offsetTime += f.dt;
    const k = ease(this.offsetTime / this.offsetDuration);
    if (k < 1) {
      this.qa.identity().slerp(this.offsetQ, 1 - k);
      this.drawnQ.copy(this.qa).multiply(this.targetQ);
      this.drawnP.copy(this.targetP).addScaledVector(this.offsetP, 1 - k);
    } else {
      this.drawnQ.copy(this.targetQ);
      this.drawnP.copy(this.targetP);
    }
    object.quaternion.copy(this.drawnQ);
    object.position.copy(this.drawnP);
  }

  private freeFrame(f: FrameContext, base: Vector3): void {
    const yawQ = this.qb.setFromAxisAngle(AXIS_Y, f.pose.yaw);
    this.targetQ.copy(yawQ)
      .multiply(this.qa.setFromAxisAngle(AXIS_X, -this.framePitch))
      .multiply(this.qc.setFromAxisAngle(AXIS_Z, this.frameBank));
    // Turn about the pivot: base + yaw (pivot) - frame (pivot).
    this.va.set(0, this.pivotY, 0).applyQuaternion(yawQ);
    this.vb.set(0, this.pivotY, 0).applyQuaternion(this.targetQ);
    this.targetP.copy(base).add(this.va).sub(this.vb);
  }

  /** Belly up under the branch, head towards the tip, swinging about the branch itself. */
  private hangFrame(f: FrameContext, tree: SceneryTree, world: World): void {
    const { dirX, dirZ } = tree.branch;
    const swing = f.pose.swing ?? 0;
    const along = this.hangAlong(f, tree);
    branchAt(tree, along, this.branchPoint, world.trees[world.homeTree] === tree);
    const sag = branchSag(f.player.perch, along);
    const heading = Math.atan2(dirX, dirZ);
    // Swinging to his right(yaw) is a turn of -swing about the branch's direction.
    this.va.set(dirX, 0, dirZ);
    this.targetQ.setFromAxisAngle(this.va, -swing)
      .multiply(this.qa.setFromAxisAngle(AXIS_Y, heading + Math.PI))
      .multiply(this.qb.setFromAxisAngle(AXIS_X, -Math.PI / 2));
    const anchor = this.vb.set(0, HANG_ANCHOR_Y, this.branchPoint.radius + HANG_GAP).applyQuaternion(this.targetQ);
    this.targetP.set(this.branchPoint.x, this.branchPoint.y - sag, this.branchPoint.z).sub(anchor);
  }

  /** Metres along the branch of the point his pendulum hangs from. */
  private hangAlong(f: FrameContext, tree: SceneryTree): number {
    const swing = f.pose.swing ?? 0;
    const sideways = Math.sin(swing) * HANG_DROP;
    const { dirX, dirZ } = tree.branch;
    const x = f.pose.pos.x + dirZ * sideways - tree.x;
    const z = f.pose.pos.z - dirX * sideways - tree.z;
    return x * dirX + z * dirZ;
  }

  /** Upright and hugging the drawn bark, which may be thinner than the solid trunk. */
  private climbFrame(f: FrameContext, tree: SceneryTree, base: Vector3): void {
    trunkAt(tree, f.pose.pos.y + 0.75, this.trunk);
    let nx = f.pose.pos.x - this.trunk.x;
    let nz = f.pose.pos.z - this.trunk.z;
    const d = Math.hypot(nx, nz) || 1;
    nx /= d;
    nz /= d;
    // On his way out to the branch he lets go of the trunk: follow the simulation instead.
    const out = smoothstep(0.05, 0.4, d - (tree.trunkRadius + 0.45));
    const hug = this.trunk.radius + CLIMB_GAP;
    this.targetP.set(
      lerp(this.trunk.x + nx * hug, base.x, out),
      base.y,
      lerp(this.trunk.z + nz * hug, base.z, out),
    );
    const facing = Math.atan2(-nx, -nz);
    this.targetQ.setFromAxisAngle(AXIS_Y, facing + wrapAngle(f.pose.yaw - facing) * out);
  }

  // ---------------------------------------------------------------- layers

  private hangPose(o: Pose, p: PlayerState, f: FrameContext): void {
    const t = this.time;
    const asleep = this.sleep;
    this.breath += Math.max(0, f.dt) * Math.PI * 2 * lerp(0.28, 0.16, asleep);
    const br = Math.sin(this.breath);
    const swingRate = p.speed;
    this.hangPhase += Math.max(0, f.dt) * (1 + swingRate);
    // Slung like a hammock: hips up by his feet, chest sagging, head end a little lower.
    o[R(B.root, X)] = -0.16;
    o[R(B.hips, X)] = 0.1;
    o[R(B.spine, X)] = -0.12 + 0.02 * br;
    o[R(B.chest, X)] = -0.1 + 0.035 * br;
    o[SQ] = 0.015 * br;
    // The weight of him swings a beat behind the branch.
    o[R(B.spine, Z)] = -0.12 * (f.pose.swing ?? 0);
    o[R(B.chest, Z)] = -0.08 * (f.pose.swing ?? 0);
    o[R(B.head, X)] = -0.6 - 0.12 * asleep;
    o[R(B.head, Z)] = 0.08 * Math.sin(t * 0.5) * (1 - asleep);
    // Arms and legs up towards the branch; the solver puts the claws on the bark.
    o[R(B.upperArmL, X)] = -2.6;
    o[R(B.upperArmL, Z)] = 0.35;
    o[R(B.foreArmL, X)] = -0.6;
    o[R(B.upperArmR, X)] = -2.6;
    o[R(B.upperArmR, Z)] = -0.35;
    o[R(B.foreArmR, X)] = -0.6;
    for (const [th, sh, ft, sgn] of LEGS) {
      o[R(th, X)] = -2.2;
      o[R(th, Z)] = sgn * 0.3;
      o[R(sh, X)] = 0.6;
      o[R(ft, X)] = -0.3;
    }
    o[STX] = 0;
    o[GRIP] = 0.04;
    // Content, a little sleepy, smiling at whoever is looking.
    o[LID] = lerp(0.3 + 0.05 * Math.sin(t * 0.7), 1, asleep);
    o[EYES] = 1;
    o[MOUTH] = 0.12 * (1 - asleep);
    o[WIDE] = lerp(0.85, 0.3, asleep);
    o[SQUINT] = 0.25 * (1 - asleep);
    o[YAWN] = 0;
  }

  private climbPose(o: Pose, p: PlayerState, f: FrameContext, dt: number): void {
    const t = this.time;
    if (dt > 0) {
      const v = (f.pose.pos.y - this.lastClimbY) / dt;
      this.climbVelocity = damp(this.climbVelocity, clamp(v, -6, 6), 10, dt);
    }
    this.lastClimbY = f.pose.pos.y;
    const moving = Math.abs(this.climbVelocity) > 0.3 || p.speed > 0.5;
    this.climbIdle = moving ? 0 : this.climbIdle + dt;
    const up = smoothstep(0.3, 2.5, this.climbVelocity);
    const down = smoothstep(-0.3, -2.5, this.climbVelocity);
    // Hugging the bark: leaning in, knees up, head back to look up the trunk.
    o[R(B.root, X)] = 0.12 + 0.06 * up - 0.12 * down;
    o[R(B.spine, X)] = 0.08;
    o[R(B.chest, X)] = 0.06 - 0.05 * up;
    o[R(B.head, X)] = -0.45 - 0.2 * up + 0.35 * down;
    o[R(B.head, Y)] = 0.15 * Math.sin(t * 0.6) * (1 - up);
    o[R(B.upperArmL, X)] = -2.2;
    o[R(B.upperArmL, Z)] = 0.4;
    o[R(B.upperArmR, X)] = -2.2;
    o[R(B.upperArmR, Z)] = -0.4;
    o[R(B.foreArmL, X)] = -0.7;
    o[R(B.foreArmR, X)] = -0.7;
    for (const [th, sh, ft, sgn] of LEGS) {
      o[R(th, X)] = -1.2;
      o[R(th, Z)] = sgn * 0.35;
      o[R(sh, X)] = 1.2;
      o[R(ft, X)] = -0.6;
    }
    o[STX] = 0;
    o[GRIP] = 0.05;
    o[LID] = 0.12;
    o[EYES] = 1.04;
    o[MOUTH] = 0.1 + 0.2 * up;
    o[WIDE] = 0.6;
    o[SQUINT] = 0.15 * up;
    // A cheeky pause: a look back over his shoulder, a grin.
    const cheeky = smoothstep(1.4, 2.0, this.climbIdle) * (1 - smoothstep(4.6, 5.4, this.climbIdle));
    o[R(B.chest, Y)] = 0.35 * cheeky;
    o[R(B.spine, Y)] = 0.15 * cheeky;
    o[MOUTH] = lerp(o[MOUTH]!, 0.35, cheeky);
    o[WIDE] = lerp(o[WIDE]!, 1, cheeky);
    o[SQUINT] = lerp(o[SQUINT]!, 0.45, cheeky);
  }

  /**
   * On the ribbon: sat up with his feet out in front, gripping his stick. Arms up and mouth wide on
   * the drops, squashed low by the load in a loop, floating up off the ribbon over the hills, and a
   * grin at the end.
   */
  private coastPose(o: Pose, p: PlayerState, f: FrameContext, dt: number): void {
    const t = this.time;
    if (dt > 0) {
      const rate = wrapAngle(f.pose.pitch - this.coastPitchPrev) / dt;
      const load = 1 + clamp(rate * p.speed / 9.8, -2, 5);
      this.coastLoad = damp(this.coastLoad, load, 6, dt);
    }
    this.coastPitchPrev = f.pose.pitch;
    const pitch = wrapAngle(f.pose.pitch);
    const drop = smoothstep(-0.25, -0.8, pitch) * smoothstep(18, 30, p.speed);
    const squash = smoothstep(1.3, 4, this.coastLoad);
    const float = smoothstep(0.75, 0.05, this.coastLoad);
    const keen = smoothstep(14, 40, p.speed);
    const shake = 0.02 * Math.sin(t * 31) * keen;
    // Seated on the ribbon: his seat at the origin, legs out in front.
    o[PY] = -0.12 + 0.18 * float - 0.06 * squash;
    o[R(B.root, X)] = -0.15 + 0.12 * squash - 0.08 * drop;
    o[R(B.hips, X)] = -0.35;
    o[R(B.spine, X)] = 0.1 + 0.15 * squash - 0.1 * float;
    o[R(B.chest, X)] = 0.05 + 0.12 * squash;
    o[R(B.head, X)] = -0.15 - 0.25 * drop + 0.25 * squash - 0.15 * float + shake;
    o[SQ] = -0.1 * squash + 0.04 * float;
    for (const [th, sh, ft, sgn] of LEGS) {
      o[R(th, X)] = -1.25 - 0.35 * float;
      o[R(th, Z)] = sgn * (0.25 + 0.2 * float);
      o[R(sh, X)] = 0.55 - 0.3 * drop + 0.2 * Math.sin(t * 9 + sgn) * float;
      o[R(ft, X)] = 0.25;
    }
    // Arms: holding the stick across his lap, flung up on a drop, waving as he floats.
    const up = Math.max(drop, float * 0.8);
    o[R(B.upperArmL, X)] = lerp(-0.7, -0.25, up);
    o[R(B.upperArmL, Z)] = lerp(0.35, 2.75, up) + 0.15 * Math.sin(t * 7) * float;
    o[R(B.foreArmL, X)] = lerp(-1.1, -0.2, up);
    o[R(B.upperArmR, X)] = lerp(-0.8, -0.3, up);
    o[R(B.upperArmR, Z)] = lerp(-0.4, -2.7, up) - 0.15 * Math.sin(t * 7 + 1) * float;
    o[R(B.foreArmR, X)] = lerp(-1.0, -0.25, up);
    o[STX] = lerp(-0.2, 0.3, up);
    o[STY] = lerp(1.2, 0.2, up);
    o[STZ] = 0.2;
    o[GRIP] = 0.35;
    // Face: wide eyes and a yell on the drops, scrunched in the loop, a big grin at the end.
    o[LID] = lerp(0.05, 0, drop);
    o[EYES] = 1.05 + 0.2 * drop + 0.1 * float;
    o[MOUTH] = 0.35 + 0.75 * drop + 0.3 * float + 0.2 * squash;
    o[WIDE] = 0.8 + 0.2 * drop;
    o[SQUINT] = 0.5 * squash;
    if (this.grin > 0) {
      const g = Math.min(1, this.grin);
      o[MOUTH] = lerp(o[MOUTH]!, 0.3, g);
      o[WIDE] = lerp(o[WIDE]!, 1, g);
      o[SQUINT] = lerp(o[SQUINT]!, 0.6, g);
    }
  }

  /** Tuck for a roll, wide arms for a loop, an arrow for a plunge. */
  private trickOverlay(P: Pose, p: PlayerState, f: FrameContext, dt: number, wGlide: number): void {
    this.trickTime += dt;
    const flipping = (f.pose.flipPitch ?? 0) !== 0 || (f.pose.flipRoll ?? 0) !== 0;
    if (this.trickKind && this.trickTime > 0.15 && !flipping) this.trickKind = null;
    this.wTrick = damp(this.wTrick, this.trickKind && p.mode === 'glide' ? 1 : 0, this.trickKind ? 14 : 7, dt);
    const w = this.wTrick * clamp(wGlide + this.shares.ride * 0.5, 0, 1);
    if (w < 1e-3) return;
    const kind = this.trickKind ?? this.lastTrick;
    if (kind === 'roll') {
      // Knees to his tummy, elbows in, chin down: a little ball with a leaf.
      for (const [th, sh, ft] of LEGS) {
        P[R(th, X)] = lerp(P[R(th, X)]!, -1.5, w);
        P[R(sh, X)] = lerp(P[R(sh, X)]!, 2.0, w);
        P[R(ft, X)] = lerp(P[R(ft, X)]!, 0.4, w);
      }
      P[R(B.spine, X)] = lerp(P[R(B.spine, X)]!, 0.25, w);
      P[R(B.chest, X)] = lerp(P[R(B.chest, X)]!, 0.2, w);
      P[R(B.upperArmL, Z)]! -= 0.35 * w;
      P[R(B.upperArmR, Z)]! += 0.35 * w;
      P[MOUTH] = lerp(P[MOUTH]!, 0.9, w);
      P[SQUINT] = lerp(P[SQUINT]!, 0.5, w);
    } else if (kind === 'loop') {
      // Spread wide like a star.
      for (const [th, sh, , sgn] of LEGS) {
        P[R(th, Z)] = lerp(P[R(th, Z)]!, sgn * 0.75, w);
        P[R(th, X)] = lerp(P[R(th, X)]!, 0.15, w);
        P[R(sh, X)] = lerp(P[R(sh, X)]!, 0.15, w);
      }
      P[R(B.upperArmL, Z)]! += 0.25 * w;
      P[R(B.upperArmR, Z)]! -= 0.25 * w;
      P[R(B.head, X)]! -= 0.25 * w;
      P[MOUTH] = lerp(P[MOUTH]!, 1.1, w);
      P[EYES] = lerp(P[EYES]!, 1.25, w);
      P[LID] = lerp(P[LID]!, 0, w);
    } else {
      // An arrow: arms forward together, legs straight back, the leaf pulled narrow.
      for (const [th, sh, ft, sgn] of LEGS) {
        P[R(th, Z)] = lerp(P[R(th, Z)]!, sgn * 0.04, w);
        P[R(th, X)] = lerp(P[R(th, X)]!, 0.05, w);
        P[R(sh, X)] = lerp(P[R(sh, X)]!, 0.05, w);
        P[R(ft, X)] = lerp(P[R(ft, X)]!, 1.0, w);
      }
      P[R(B.upperArmL, Z)] = lerp(P[R(B.upperArmL, Z)]!, 2.75, w);
      P[R(B.upperArmR, Z)] = lerp(P[R(B.upperArmR, Z)]!, -2.75, w);
      P[R(B.upperArmL, X)] = lerp(P[R(B.upperArmL, X)]!, -0.1, w);
      P[R(B.upperArmR, X)] = lerp(P[R(B.upperArmR, X)]!, -0.1, w);
      P[R(B.head, X)]! -= 0.2 * w;
      P[MOUTH] = lerp(P[MOUTH]!, 1.15, w);
      P[EYES] = lerp(P[EYES]!, 1.3, w);
      P[SQUINT] = lerp(P[SQUINT]!, 0, w);
      P[LID] = lerp(P[LID]!, 0, w);
    }
  }
  private lastTrick: 'roll' | 'loop' | 'plunge' | null = null;

  /** How narrow the open leaf is pulled by a trick: an arrow is narrow, a tuck a little. */
  get trickNarrow(): number {
    const kind = this.trickKind ?? this.lastTrick;
    return this.wTrick * (kind === 'plunge' ? 1 : kind === 'roll' ? 0.35 : 0);
  }

  // ---------------------------------------------------------------- after placement

  /**
   * Runs once the body frame is placed and its matrices are up to date: claws on to the bark, the
   * head turned to the player, and the stick left to hang.
   */
  finish(object: Object3D, f: FrameContext): void {
    const p = f.player;
    const world = f.sim.world;
    const tree = p.perch >= 0 ? world.trees[p.perch] : undefined;
    const wHang = this.shares.hang;
    const wClimb = this.shares.climb;
    if (tree && p.mode === 'hang' && wHang > 0.01) {
      this.gripsFor('hang', p.perch);
      this.solveHang(object, f, tree, world, wHang);
    } else if (tree && p.mode === 'climb' && wClimb > 0.01) {
      this.gripsFor('climb', p.perch);
      this.solveClimb(object, f, tree, wClimb);
    } else {
      this.gripMode = null;
    }
    this.blendGrips(f.dt);
    // Hanging he looks back at the player upside down; on a trunk he peeks over his shoulder.
    const cheeky = smoothstep(1.4, 2.0, this.climbIdle) * (1 - smoothstep(4.6, 5.4, this.climbIdle));
    const look = wHang * (1 - 0.25 * this.sleep) + wClimb * cheeky;
    if (look > 0.01) this.lookAtCamera(object, f, look, wHang > wClimb);
    if (wHang > 0.01) this.hangStick(object, f, wHang);
  }

  /**
   * Taking hold, letting go, or going from branch to trunk, the limbs do not snap to the new pose:
   * they ease over from where they were last drawn.
   */
  private blendGrips(dt: number): void {
    const bones = this.bones;
    const key = this.gripMode === null ? -1 : (this.gripMode === 'hang' ? 0 : 1) + 2 * this.gripTree;
    if (key !== this.gripKey) {
      if (this.gripKey !== -2) {
        for (let b = 1; b < BONE_COUNT; b += 1) this.startQ[b]!.copy(this.drawnLimbQ[b]!);
        this.gripBlend = 0;
      }
      this.gripKey = key;
    } else {
      this.gripBlend += Math.max(0, dt);
    }
    if (this.gripBlend < GRIP_BLEND) {
      const k = ease(this.gripBlend / GRIP_BLEND);
      for (let b = 1; b < BONE_COUNT; b += 1) {
        const bone = bones[b]!;
        const target = this.freeQ.copy(bone.quaternion);
        // Either way round, whichever stays with last frame: past half a turn apart the short way
        // swaps sides from one frame to the next.
        slerpWay(this.startQ[b]!, target, k, 1, this.wayA);
        slerpWay(this.startQ[b]!, target, k, -1, this.wayB);
        const last = this.drawnLimbQ[b]!;
        bone.quaternion.copy(Math.abs(this.wayA.dot(last)) >= Math.abs(this.wayB.dot(last)) ? this.wayA : this.wayB);
      }
    }
    for (let b = 1; b < BONE_COUNT; b += 1) this.drawnLimbQ[b]!.copy(bones[b]!.quaternion);
  }
  private readonly startQ = Array.from({ length: BONE_COUNT }, () => new Quaternion());
  private readonly drawnLimbQ = Array.from({ length: BONE_COUNT }, () => new Quaternion());
  private readonly freeQ = new Quaternion();
  private readonly wayA = new Quaternion();
  private readonly wayB = new Quaternion();
  /** Which grip the limbs were last drawn in: -1 none, -2 before the first frame. */
  private gripKey = -2;
  private gripBlend = GRIP_BLEND;

  private gripsFor(mode: 'hang' | 'climb', tree: number): void {
    if (this.gripMode === mode && this.gripTree === tree) return;
    this.gripMode = mode;
    this.gripTree = tree;
    for (const g of this.grips) g.set = false;
  }

  /** Paws over the top of the branch, feet against its sides with their claws hooked over. */
  private solveHang(object: Object3D, f: FrameContext, tree: SceneryTree, world: World, w: number): void {
    const home = world.trees[world.homeTree] === tree;
    const { dirX, dirZ } = tree.branch;
    const swing = f.pose.swing ?? 0;
    const latX = -dirZ;
    const latZ = dirX;
    const dt = Math.max(0, f.dt);
    const bones = this.bones;
    const limbs = [B.upperArmL, B.upperArmR, B.thighL, B.thighR] as const;
    for (let i = 0; i < 4; i += 1) {
      const g = this.grips[i]!;
      const arm = i < 2;
      const sideSign = i % 2 === 0 ? 1 : -1;
      // Ideal: just beyond the shoulder or hip, projected on to the branch.
      bones[limbs[i]!]!.getWorldPosition(this.va);
      const ideal = (this.va.x - tree.x) * dirX + (this.va.z - tree.z) * dirZ + (arm ? 0.12 : -0.04);
      if (!g.set) {
        g.a = ideal;
        g.fromA = ideal;
        g.t = 1;
        g.set = true;
      }
      const partner = this.grips[i ^ 1]!;
      if (g.t >= 1 && partner.t >= 1 && Math.abs(ideal - g.a) > 0.2) {
        // Hand over hand: this one lets go and reaches on, a little past where it needs to be.
        g.fromA = g.a;
        g.b = ideal + Math.sign(ideal - g.a) * 0.08;
        g.t = 0;
      }
      let lift = 0;
      let along = g.a;
      if (g.t < 1) {
        g.t = Math.min(1, g.t + dt / 0.2);
        along = lerp(g.fromA, g.b, ease(g.t));
        lift = Math.sin(Math.PI * g.t) * 0.09;
        if (g.t >= 1) g.a = g.b;
        else g.a = g.fromA;
      }
      const at = g.t < 1 ? along : g.a;
      branchAt(tree, at, this.branchPoint, home);
      const sag = branchSag(f.player.perch, at);
      const angle = swing + sideSign * (arm ? 1.0 : 1.2);
      const radius = this.branchPoint.radius + (arm ? 0.055 : 0.085) + lift;
      const sn = Math.sin(angle);
      const cs = Math.cos(angle);
      // Round the branch from straight below, towards his right(yaw) for positive angles.
      const target = this.vb.set(
        this.branchPoint.x + latX * sn * radius,
        this.branchPoint.y - sag - cs * radius,
        this.branchPoint.z + latZ * sn * radius,
      );
      // Up and over: the tangent round the branch, and in towards its middle.
      const over = this.vc.set(latX * cs * sideSign, sn * sideSign, latZ * cs * sideSign).normalize();
      const inward = this.vd.set(-latX * sn, cs, -latZ * sn).normalize();
      // Elbows and knees out to the sides and a little down.
      const pole = this.ve.set(latX * sideSign * (arm ? 1 : 0.7), -0.6, latZ * sideSign * (arm ? 1 : 0.7));
      if (arm) this.solveLimb(i, target, pole, over, inward, w);
      else this.solveLimb(i, target, pole, over, inward, w);
    }
  }

  /** Arms round the trunk and feet against it, gripping with their claws, hand over hand. */
  private solveClimb(object: Object3D, f: FrameContext, tree: SceneryTree, w: number): void {
    const dt = Math.max(0, f.dt);
    const y = f.pose.pos.y;
    trunkAt(tree, y + 0.9, this.trunk);
    const cx = this.trunk.x;
    const cz = this.trunk.z;
    const facing = Math.atan2(f.pose.pos.x - cx, f.pose.pos.z - cz);
    const vertical = this.climbVelocity;
    const around = wrapAngle(facing - this.climbAround);
    this.climbAround = facing;
    void around;
    const lead = clamp(vertical * 0.12, -0.22, 0.22);
    for (let i = 0; i < 4; i += 1) {
      const g = this.grips[i]!;
      const arm = i < 2;
      const sideSign = i % 2 === 0 ? 1 : -1;
      // Hands reach high round the trunk; feet hold lower, nearer the front.
      const idealAngle = facing + sideSign * (arm ? 0.95 : 0.62);
      const idealY = y + (arm ? 1.12 : 0.2) + lead;
      if (!g.set) {
        g.a = idealAngle;
        g.b = idealY + (i === 1 || i === 2 ? 0.12 : -0.05);
        g.fromA = g.a;
        g.fromB = g.b;
        g.t = 1;
        g.set = true;
      }
      const partner = this.grips[i ^ 1]!;
      const off = Math.hypot(wrapAngle(idealAngle - g.a) * this.trunk.radius, idealY - g.b);
      // Diagonal pairs move together, so he climbs like a sloth: left hand with right foot.
      const diagonal = this.grips[3 - i]!;
      if (g.t >= 1 && partner.t >= 1 && off > (arm ? 0.24 : 0.2) && (diagonal.t >= 1 || diagonal.t < 0.3)) {
        g.fromA = g.a;
        g.fromB = g.b;
        g.a = idealAngle + wrapAngle(idealAngle - g.a) * 0.3;
        g.b = idealY + Math.sign(idealY - g.b) * 0.1;
        g.t = 0;
      }
      let angle = g.a;
      let height = g.b;
      let lift = 0;
      if (g.t < 1) {
        g.t = Math.min(1, g.t + dt / 0.22);
        const k = ease(g.t);
        angle = g.fromA + wrapAngle(g.a - g.fromA) * k;
        height = lerp(g.fromB, g.b, k);
        lift = Math.sin(Math.PI * g.t) * 0.08;
      }
      trunkAt(tree, height, this.trunk);
      const radius = this.trunk.radius + (arm ? 0.05 : 0.075) + lift;
      const target = this.vb.set(this.trunk.x + Math.sin(angle) * radius, height, this.trunk.z + Math.cos(angle) * radius);
      const up = this.vc.set(0, 1, 0);
      const inward = this.vd.set(-Math.sin(angle), 0, -Math.cos(angle));
      const pole = this.ve.set(Math.sin(facing) + Math.sin(angle) * 0.6, arm ? -0.4 : 0.3, Math.cos(facing) + Math.cos(angle) * 0.6);
      this.solveLimb(i, target, pole, up, inward, w);
    }
    void object;
  }

  /**
   * Two bones to a target (wrist or ankle, world), the joint bending towards the pole, then the paw
   * or foot laid along `along` with its claws towards `inward`. Blended over the pose by w.
   */
  private solveLimb(limb: number, target: Vector3, pole: Vector3, along: Vector3, inward: Vector3, w: number): void {
    const chain = LIMBS[limb]!;
    const bones = this.bones;
    const upper = bones[chain.upper]!;
    const lower = bones[chain.lower]!;
    const end = bones[chain.end]!;
    upper.updateWorldMatrix(true, false);
    const S = this.va.setFromMatrixPosition(upper.matrixWorld);
    const a = chain.upperLength;
    const b = chain.lowerLength;
    const toTarget = this.ve2.subVectors(target, S);
    const d = clamp(toTarget.length(), 0.02, (a + b) * 0.998);
    const e = toTarget.normalize();
    const cosA = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    const sinA = Math.sqrt(1 - cosA * cosA);
    const n = this.ve3.copy(pole).addScaledVector(e, -pole.dot(e));
    if (n.lengthSq() < 1e-8) n.set(0, 1, 0).addScaledVector(e, -e.y);
    n.normalize();
    const elbow = this.ve4.copy(S).addScaledVector(e, a * cosA).addScaledVector(n, a * sinA);
    const wrist = this.ve5.copy(S).addScaledVector(e, d);
    const u = this.ve6.subVectors(elbow, S).normalize();
    const fdir = this.ve7.subVectors(wrist, elbow).normalize();
    // The hinge: arms fold forwards, legs fold backwards about the same bind axis.
    const hinge = this.ve8;
    if (chain.arm) hinge.crossVectors(fdir, u);
    else hinge.crossVectors(u, fdir);
    if (hinge.lengthSq() < 1e-8) {
      if (chain.arm) hinge.crossVectors(u, n);
      else hinge.crossVectors(n, u);
    }
    hinge.normalize();
    // World rotations from bind frames, then local ones down the chain.
    const upperWorld = frameRotation(chain.upperBind, X_AXIS, u, hinge, this.qa, this.m2, this.m3);
    const lowerWorld = frameRotation(chain.lowerBind, X_AXIS, fdir, hinge, this.qb, this.m2, this.m3);
    const endWorld = frameRotation(chain.endBind, chain.endSide, along, inward, this.qc, this.m2, this.m3);
    upper.parent!.getWorldQuaternion(this.qd);
    this.qd.invert().multiply(upperWorld);
    upper.quaternion.slerp(this.qd, w);
    upper.updateWorldMatrix(false, false);
    upper.getWorldQuaternion(this.qd);
    this.qd.invert().multiply(lowerWorld);
    lower.quaternion.slerp(this.qd, w);
    lower.updateWorldMatrix(false, false);
    lower.getWorldQuaternion(this.qd);
    this.qd.invert().multiply(endWorld);
    end.quaternion.slerp(this.qd, w);
    end.updateWorldMatrix(false, true);
  }
  private readonly qd = new Quaternion();
  private readonly ve2 = new Vector3();
  private readonly ve3 = new Vector3();
  private readonly ve4 = new Vector3();
  private readonly ve5 = new Vector3();
  private readonly ve6 = new Vector3();
  private readonly ve7 = new Vector3();
  private readonly ve8 = new Vector3();
  private readonly headTarget = new Vector3();

  /** Turns the head to the camera; hanging, upside down, so his face is the right way up to us. */
  private lookAtCamera(object: Object3D, f: FrameContext, w: number, upsideDown: boolean): void {
    const head = this.bones[B.head]!;
    head.updateWorldMatrix(true, false);
    const at = this.va.setFromMatrixPosition(head.matrixWorld);
    const forward = this.vb.copy(f.camera.position).sub(at);
    if (forward.lengthSq() < 1e-6) return;
    forward.normalize();
    const up = this.vc.set(0, upsideDown ? -1 : 1, 0);
    if (upsideDown) {
      // Lolling: his crown points down and a little back along his body.
      this.vd.set(0, 1, 0).applyQuaternion(object.quaternion);
      up.addScaledVector(this.vd, 0.35);
    }
    up.addScaledVector(forward, -up.dot(forward));
    if (up.lengthSq() < 1e-6) return;
    up.normalize();
    const side = this.vd.crossVectors(up, forward);
    this.m2.makeBasis(side, up, forward);
    this.qa.setFromRotationMatrix(this.m2);
    head.parent!.getWorldQuaternion(this.qb);
    this.qb.invert().multiply(this.qa);
    // Necks only go so far: keep the turn within reach of the pose it had.
    const angle = head.quaternion.angleTo(this.qb);
    const limit = 2.1;
    const k = angle > limit ? limit / angle : 1;
    head.quaternion.slerp(this.qb, w * k);
    head.updateWorldMatrix(false, true);
  }

  /** Hanging, the stick dangles from his right paw, swinging under its own weight. */
  private hangStick(object: Object3D, f: FrameContext, w: number): void {
    const hand = this.bones[B.handR]!;
    const dt = Math.max(0, f.dt);
    const swing = f.pose.swing ?? 0;
    // The stick lags the swing a little and settles back.
    this.stickSwing.step(swing * 0.6, dt);
    this.stickSwingZ.step(0, dt);
    const tree = f.player.perch >= 0 ? f.sim.world.trees[f.player.perch] : undefined;
    if (!tree) return;
    const latX = -tree.branch.dirZ;
    const latZ = tree.branch.dirX;
    // Down, leaning out from his side and away from the branch's middle.
    const out = -0.22;
    const s = Math.sin(this.stickSwing.x);
    const down = this.vb.set(latX * (s + out) + tree.branch.dirX * 0.12, -1, latZ * (s + out) + tree.branch.dirZ * 0.12).normalize();
    // The stick lies along its socket's +Z.
    this.qa.setFromUnitVectors(Z_AXIS, down);
    this.stickSocket.parent!.getWorldQuaternion(this.qb);
    this.qb.invert().multiply(this.qa);
    this.stickSocket.quaternion.slerp(this.qb, w);
    void object;
    void hand;
  }

  /** Called with the frame's events by update. */
  private noticePerches(events: readonly SimEvent[]): void {
    for (const e of events) {
      if (e.type === 'trick') {
        this.trickKind = e.trick;
        this.lastTrick = e.trick;
        this.trickTime = 0;
      } else if (e.type === 'coaster' && e.action === 'finish') {
        this.grin = 2.5;
      } else if (e.type === 'perch') {
        if (e.action === 'drop' || e.action === 'leap') this.squash.v += 2.2;
        else this.squash.v -= 1.6;
      }
    }
  }

  /** Asleep on the title, waking slowly when play starts. */
  private sleepy(f: FrameContext, dt: number): void {
    if (f.attract) {
      this.sleep = 1;
      this.wake = 0;
      return;
    }
    this.wake += dt;
    this.sleep = 1 - smoothstep(0.3, 1.6, this.wake);
  }


  update(f: FrameContext, face: (lid: number, squint: number, eyes: number, mouth: number, wide: number, yawn: number, lookX: number, lookY: number) => void): void {
    const p = f.player;
    const dt = Math.min(Math.max(f.dt, 0), 1 / 20);
    const real = Math.min(Math.max(f.realDt, 0), 1 / 20);
    if (!this.initialised) {
      this.initialised = true;
      this.lastYaw = f.pose.yaw;
      this.prevVel.set(p.vel.x, p.vel.y, p.vel.z);
      this.gPitch.reset(f.pose.pitch);
      this.gBank.reset(f.pose.bank);
    }
    this.handleEvents(f.events);
    this.noticePerches(f.events);
    this.sleepy(f, dt);
    this.grin = Math.max(0, this.grin - dt);
    this.time += dt;
    const hs = Math.hypot(p.vel.x, p.vel.z);
    this.groundSpeed = damp(this.groundSpeed, hs, 20, dt);
    if (dt > 0) {
      const yr = wrapAngle(f.pose.yaw - this.lastYaw) / dt;
      this.yawRate = damp(this.yawRate, clamp(yr, -8, 8), 10, dt);
      this.accel.set(p.vel.x - this.prevVel.x, p.vel.y - this.prevVel.y, p.vel.z - this.prevVel.z).divideScalar(dt);
      this.prevVel.set(p.vel.x, p.vel.y, p.vel.z);
    }
    this.lastYaw = f.pose.yaw;

    // ---- mode weights
    const ground = p.mode === 'ground';
    const runAmt = ground ? smoothstep(0.25, 2.5, this.groundSpeed) : 0;
    const festive = (p.festival > 0 || this.time - this.lastGong < 4.5) && ground && this.groundSpeed < 1.5;
    const rate = 11;
    this.wIdle = damp(this.wIdle, ground && !festive ? 1 - runAmt : 0, rate, dt);
    this.wRun = damp(this.wRun, ground ? runAmt : 0, rate * 1.4, dt);
    this.wDance = damp(this.wDance, festive ? 1 - runAmt : 0, 6, dt);
    this.wAir = damp(this.wAir, p.mode === 'air' ? 1 : 0, 14, dt);
    const riding = p.riding >= 0;
    const coasting = p.coasting >= 0 && !riding;
    this.wGlide = damp(this.wGlide, p.mode === 'glide' && !riding && !coasting ? 1 : 0, 9, dt);
    this.wRescue = damp(this.wRescue, p.mode === 'rescue' ? 1 : 0, 6, dt);
    this.wRide = damp(this.wRide, riding ? 1 : 0, 10, dt);
    this.wHang = damp(this.wHang, p.mode === 'hang' ? 1 : 0, 12, dt);
    this.wClimb = damp(this.wClimb, p.mode === 'climb' ? 1 : 0, 14, dt);
    this.wCoast = damp(this.wCoast, coasting ? 1 : 0, 8, dt);
    const sum = this.wIdle + this.wRun + this.wDance + this.wAir + this.wGlide + this.wRescue + this.wRide
      + this.wHang + this.wClimb + this.wCoast || 1;
    const wI = this.wIdle / sum, wRn = this.wRun / sum, wD = this.wDance / sum, wA = this.wAir / sum, wG = this.wGlide / sum, wRs = this.wRescue / sum;
    const wRd = this.wRide / sum;
    const wH = this.wHang / sum, wC = this.wClimb / sum, wCo = this.wCoast / sum;
    this.shares.hang = wH;
    this.shares.climb = wC;
    this.shares.coast = wCo;
    this.shares.glide = wG;
    this.shares.ride = wRd;
    const wGround = wI + wRn + wD;

    if (ground && this.groundSpeed < 0.3 && p.swingTime < 0) this.idleTime += dt;
    else this.idleTime = 0;

    // ---- gait phase: cadence follows ground speed so planted feet do not slide.
    const v = this.groundSpeed;
    const cadence = clamp(1.5 + v * 0.23, 1.5, 4.2);
    this.phase = (this.phase + cadence * dt * (ground ? 1 : 0.4)) % 1;
    this.gallop = damp(this.gallop, smoothstep(6, 11, v), 3, dt);

    // ---- blink and gaze
    this.blinkIn -= dt;
    if (this.blinkIn <= 0) {
      this.blink = 0.0001;
      this.blinkIn = 2.2 + ((this.time * 7.31) % 1) * 3.2;
    }
    if (this.blink > 0) {
      this.blink += dt;
      if (this.blink > 0.2) this.blink = 0;
    }
    const blinkLid = this.blink > 0 ? (this.blink < 0.07 ? this.blink / 0.07 : 1 - (this.blink - 0.07) / 0.13) : 0;
    this.lookTimer -= dt;
    if (this.lookTimer <= 0) {
      const r = (this.time * 13.7) % 1, r2 = (this.time * 5.13) % 1;
      this.lookTX = (r - 0.5) * 0.5 * wI;
      this.lookTY = (r2 - 0.5) * 0.25 * wI;
      this.lookTimer = 1.2 + r2 * 2.2;
    }
    this.lookX = damp(this.lookX, this.lookTX, 18, dt);
    this.lookY = damp(this.lookY, this.lookTY, 18, dt);

    // ---- base pose from layers
    const P = this.pose.fill(0);
    const T = this.tmp;
    if (wI > 1e-3) { this.idlePose(neutral(T)); addScaled(P, T, wI); }
    if (wRn > 1e-3) { this.runPose(neutral(T), v, runAmt); addScaled(P, T, wRn); }
    if (wD > 1e-3) { this.dancePose(neutral(T)); addScaled(P, T, wD); }
    if (wA > 1e-3) { this.airPose(neutral(T), p); addScaled(P, T, wA); }
    if (wG > 1e-3) { this.glidePose(neutral(T), p, wrapAngle(f.pose.pitch), f.pose.bank, dt); addScaled(P, T, wG); }
    if (wRs > 1e-3) { this.rescuePose(neutral(T), dt); addScaled(P, T, wRs); }
    if (wRd > 1e-3) { this.ridePose(neutral(T), p, f.pose.pitch, f.pose.bank); addScaled(P, T, wRd); }
    if (wH > 1e-3) { this.hangPose(neutral(T), p, f); addScaled(P, T, wH); }
    if (wC > 1e-3) { this.climbPose(neutral(T), p, f, dt); addScaled(P, T, wC); }
    if (wCo > 1e-3) { this.coastPose(neutral(T), p, f, dt); addScaled(P, T, wCo); }
    this.trickOverlay(P, p, f, dt, wG);
    this.flight(f, p, dt);

    this.dizzyOverlay(P, p, dt);

    // ---- swing overlay
    this.swingOverlay(P, p, dt, wG, wRd);

    // ---- secondary motion
    const leanTarget = ground ? clamp(v / 14, 0, 1) * 0.2 * wRn : 0;
    const rollTarget = ground ? clamp(-this.yawRate * v * 0.035, -0.4, 0.4) : 0;
    P[R(B.root, X)]! += this.lean.step(leanTarget, dt);
    P[R(B.root, Z)]! += this.roll.step(rollTarget, dt);
    const sq = this.squash.step(0, dt);
    P[SQ]! += sq;
    this.landCrouch = damp(this.landCrouch, 0, 7, dt);
    P[PY]! -= this.landCrouch * 0.12 * wGround;
    // Bob acceleration drives the stick and belly.
    const bob = P[PY]!;
    const bobV = dt > 0 ? (bob - this.prevBob) / dt : 0;
    const bobA = dt > 0 ? (bobV - this.prevBobV) / dt : 0;
    this.prevBob = bob;
    this.prevBobV = bobV;
    this.stickBob.v += -clamp(bobA, -60, 60) * 0.012 * dt * 60 * (dt > 0 ? 1 : 0);
    P[STX]! += this.stickBob.step(0, dt) * (1 - this.swingW);
    P[R(B.chest, X)]! += this.bellyJiggle.step(0, dt);
    this.bellyJiggle.v += -clamp(bobA, -60, 60) * 0.004 * (dt > 0 ? 1 : 0);
    // Head overlaps the body with a little lag.
    P[R(B.head, X)] = this.headX.step(P[R(B.head, X)]!, dt);
    P[R(B.head, Y)] = this.headY.step(P[R(B.head, Y)]!, dt);
    P[R(B.head, Z)] = this.headZ.step(P[R(B.head, Z)]!, dt);

    // Hit-stop: hold, with a tiny strain tremor.
    if (f.dt <= 0 && real > 0) {
      this.strain += real;
      P[R(B.root, Z)]! += 0.012 * Math.sin(this.strain * 97);
      P[R(B.chest, Y)]! += 0.02 * Math.sin(this.strain * 83 + 1);
      P[STZ]! += 0.03 * Math.sin(this.strain * 113);
    }

    // ---- outputs for cape and fur
    // Riding a dragon or the ribbon, the leaf stays folded and streams out behind him.
    const onRibbon = p.coasting >= 0;
    const gliding = p.mode === 'glide' && !riding && !onRibbon;
    const capeOpen = this.cape.step(gliding ? 1 : 0, dt);
    const o = this.out;
    o.capeOpen = capeOpen;
    o.flutter = clamp(p.speed / 40, 0, 1) * (gliding ? 1 : riding || onRibbon ? 0.8 : 0.3);
    o.dive = wG * smoothstep(24, 36, p.speed) * smoothstep(0.05, -0.35, f.pose.pitch);
    // Fur, cheeks and ears blown back by the speed of the ribbon.
    o.furFlat = Math.max(o.dive, wG * 0.35, wRd * 0.45 * clamp(p.speed / 25, 0, 1), wCo * smoothstep(10, 40, p.speed));
    this.swayX.v += -this.accel.x * 0.0006 * (dt > 0 ? 1 : 0);
    this.swayZ.v += -this.accel.z * 0.0006 * (dt > 0 ? 1 : 0);
    o.sway.set(this.swayX.step(0, dt), 0, this.swayZ.step(0, dt)).clampLength(0, 0.6);
    const ws = clamp(p.speed / 30, 0, 1);
    o.wind.set(-p.vel.x, -p.vel.y, -p.vel.z);
    if (o.wind.lengthSq() > 1e-6) o.wind.normalize().multiplyScalar(ws * 0.9);
    o.capeSwayX = clamp(-this.yawRate * 0.05, -0.3, 0.3);
    o.capeSwayZ = -clamp(v / 12, 0, 1) * 0.25 * wRn - clamp(-p.vel.y / 20, -0.4, 0.6) * wA * 0.5;

    // ---- face
    const lid = clamp(Math.max(P[LID]!, blinkLid), 0, 1);
    // Seeing ducks, his eyes roll round and round.
    const roll = this.dizzyTime * 7.5;
    const gazeX = lerp(this.lookX, 0.62 * Math.sin(roll), this.wDizzy);
    const gazeY = lerp(this.lookY, 0.5 * Math.cos(roll), this.wDizzy);
    face(lid, clamp(P[SQUINT]!, 0, 1), P[EYES]!, clamp(P[MOUTH]!, 0, 1.2), clamp(P[WIDE]!, 0, 1), clamp(P[YAWN]!, 0, 1), gazeX, gazeY);

    this.apply(P, wGround, wG + wRs + wA * 0.5 + wH + wC, wRd + wCo);
  }

  // ---------------------------------------------------------------- events

  private handleEvents(events: readonly SimEvent[]): void {
    for (const e of events) {
      if (e.type === 'jump') {
        this.squash.v += 2.6;
      } else if (e.type === 'land') {
        const k = clamp(e.impact / 30, 0.08, 1);
        this.squash.v -= 2 + k * 5;
        this.landCrouch = Math.max(this.landCrouch, k);
      } else if (e.type === 'bonk') {
        this.recoil = 1;
        this.dizzyTime = 0;
        this.squash.v -= 3 + 3 * e.strength;
        this.headX.v -= 9;
      } else if (e.type === 'bounce') {
        this.squash.v -= 4;
      } else if (e.type === 'gong' || e.type === 'allGongs') {
        this.lastGong = this.time;
      } else if (e.type === 'glideOpen') {
        this.squash.v += 1.5;
      } else if (e.type === 'rescue') {
        this.spin = 0;
      }
    }
  }

  // ---------------------------------------------------------------- layers

  private idlePose(o: Pose): void {
    const t = this.time;
    const br = Math.sin(t * Math.PI * 2 * 0.24);
    o[R(B.root, Z)] = -0.05;
    o[PX] = -0.015;
    o[R(B.hips, Z)] = 0.04;
    o[R(B.spine, X)] = 0.05 + 0.012 * br;
    o[R(B.chest, X)] = 0.07 + 0.025 * br;
    o[R(B.chest, Z)] = -0.04;
    o[SQ] = 0.012 * br;
    o[R(B.head, X)] = 0.08 + 0.03 * Math.sin(t * 0.41) - 0.015 * br;
    o[R(B.head, Z)] = 0.14 * Math.sin(t * 0.33) + 0.05 * Math.sin(t * 0.91);
    o[R(B.head, Y)] = 0.12 * Math.sin(t * 0.23 + 1);
    // Left arm dangles.
    o[R(B.upperArmL, X)] = -0.1 + 0.02 * br;
    o[R(B.upperArmL, Z)] = 0.08;
    o[R(B.foreArmL, X)] = -0.25;
    o[R(B.handL, X)] = -0.2;
    // Right hand leans on the stick like a staff.
    o[R(B.upperArmR, X)] = -0.5;
    o[R(B.upperArmR, Z)] = -0.35;
    o[R(B.foreArmR, X)] = -0.85;
    o[R(B.foreArmR, Z)] = 0.15;
    o[STX] = -0.55;
    o[STY] = 0;
    o[STZ] = -0.08;
    o[GRIP] = 0.3;
    o[LID] = 0.32;
    o[MOUTH] = 0;

    // After a while: alternate a yawn and a scratch.
    if (this.idleTime > 5) {
      const cyc = (this.idleTime - 5) % 14;
      const which = Math.floor((this.idleTime - 5) / 14) % 2;
      if (which === 0 && cyc < 3.2) {
        const k = Math.sin(Math.PI * clamp(cyc / 3.2, 0, 1));
        const kk = smoothstep(0, 0.6, k);
        o[R(B.head, X)]! -= 0.45 * kk;
        o[R(B.head, Z)]! *= 1 - kk;
        o[R(B.spine, X)]! -= 0.12 * kk;
        o[R(B.chest, X)]! -= 0.15 * kk;
        o[R(B.upperArmL, Z)]! += 2.3 * kk;
        o[R(B.upperArmL, X)]! += 0.1 * kk;
        o[R(B.foreArmL, X)]! -= 0.6 * kk;
        o[YAWN] = kk;
        o[MOUTH] = kk;
        o[LID] = lerp(0.32, 1, kk);
        o[SQ]! += 0.05 * kk;
      } else if (which === 1 && cyc < 3.6) {
        const k = smoothstep(0, 0.5, cyc) * (1 - smoothstep(3.0, 3.6, cyc));
        const sc = Math.sin(cyc * 22) * k;
        o[R(B.upperArmL, X)]! += -0.75 * k;
        o[R(B.upperArmL, Z)]! += -0.2 * k + 0.05 * sc;
        o[R(B.upperArmL, Y)] = -0.3 * k;
        o[R(B.foreArmL, X)]! += -0.9 * k + 0.2 * sc;
        o[R(B.handL, X)]! += -0.4 * k;
        o[R(B.head, Z)]! += 0.25 * k;
        o[R(B.head, X)]! += 0.12 * k;
        o[LID] = lerp(0.32, 1, k);
        o[MOUTH] = 0.2 * k;
      }
    }
    // Idle feet: planted under the hips.
    this.footL.set(J.ankle.x, ANKLE_Y, 0.0);
    this.footR.set(-J.ankle.x - 0.01, ANKLE_Y, 0.03);
    this.footPitchL = 0;
    this.footPitchR = 0;
    this.feetIdle.copy(this.footL);
    this.feetIdleR.copy(this.footR);
  }
  private readonly feetIdle = new Vector3();
  private readonly feetIdleR = new Vector3();
  private readonly feetRun = new Vector3();
  private readonly feetRunR = new Vector3();
  private runPitchL = 0;
  private runPitchR = 0;

  private runPose(o: Pose, v: number, runAmt: number): void {
    const ph = this.phase;
    const gal = this.gallop;
    const tau = Math.PI * 2;
    const reach = 0.1 + 0.03 * smoothstep(2, 10, v);
    const cadence = clamp(1.5 + v * 0.23, 1.5, 4.2);
    const c = clamp((2 * reach * cadence) / Math.max(v, 0.3), 0.12, 0.62);
    const offR = lerp(0.5, 0.22, gal);
    const lift = 0.04 + 0.035 * smoothstep(1, 9, v);
    const foot = (psi: number, out: Vector3, x: number): number => {
      psi = ((psi % 1) + 1) % 1;
      let z: number, y: number, pitch: number;
      if (psi < c) {
        const u = psi / c;
        z = reach - 2 * reach * u;
        y = ANKLE_Y;
        pitch = 0;
      } else {
        const u = (psi - c) / (1 - c);
        z = -reach + 2 * reach * (u - Math.sin(tau * u) / tau) - 0.35 * reach * Math.sin(Math.PI * u) * (1 - u);
        y = ANKLE_Y + lift * Math.sin(Math.PI * u) - 0.02 * Math.sin(tau * u);
        pitch = 0.6 * Math.sin(tau * u) * smoothstep(0.5, 3, v);
      }
      out.set(x, y, z + 0.02);
      return pitch;
    };
    this.runPitchL = foot(ph, this.feetRun, J.ankle.x);
    this.runPitchR = foot(ph + offR, this.feetRunR, -J.ankle.x);
    // Bob: lowest mid-contact, highest in the flight that follows.
    const amp = 0.02 + 0.075 * smoothstep(2, 11, v);
    const trot = 0.5 - 0.5 * Math.cos(2 * tau * (ph - c / 2));
    const bound = 0.5 - 0.5 * Math.cos(tau * (ph - (offR * 0.5 + c / 2)));
    const bobN = lerp(trot, bound, gal);
    const bob = amp * (bobN - 0.3) - 0.03 * runAmt;
    o[PY] = bob;
    o[SQ] = -0.035 * (1 - bobN) * smoothstep(3, 10, v) + 0.02 * bobN;
    const sp = smoothstep(0, 12, v);
    o[R(B.hips, X)] = 0.06 * sp + 0.04 * Math.sin(tau * ph);
    o[R(B.hips, Y)] = 0.1 * Math.sin(tau * ph) * (1 - gal);
    o[R(B.spine, X)] = 0.06 + 0.08 * sp + 0.06 * Math.sin(tau * (ph + 0.25)) * gal;
    o[R(B.chest, X)] = 0.02 + 0.05 * sp - 0.05 * Math.sin(tau * (ph + 0.15)) * gal;
    o[R(B.chest, Y)] = -0.12 * Math.sin(tau * ph) * (1 - gal * 0.5);
    o[R(B.head, X)] = -(0.14 + 0.2 * sp) - 0.07 * Math.sin(tau * (ph + 0.1));
    o[R(B.head, Z)] = 0.05 * Math.sin(tau * ph);
    // Free arm reaches long and joyful.
    const arm = Math.sin(tau * (ph + 0.35));
    o[R(B.upperArmL, X)] = -0.45 - 1.05 * arm * (0.4 + 0.6 * sp);
    o[R(B.upperArmL, Z)] = 0.3 + 0.3 * sp + 0.15 * Math.max(0, -arm);
    o[R(B.foreArmL, X)] = -0.35 - 0.45 * Math.max(0, arm);
    o[R(B.handL, X)] = -0.3 * arm;
    // Stick over the shoulder.
    o[R(B.upperArmR, X)] = -0.95 - 0.05 * Math.sin(tau * ph);
    o[R(B.upperArmR, Z)] = -0.42;
    o[R(B.foreArmR, X)] = -1.75;
    o[R(B.foreArmR, Z)] = 0.25;
    o[R(B.handR, X)] = 0.1;
    // Out over the right shoulder, clear of his head and its fur at every speed.
    o[STX] = -0.42 - 0.2 * sp;
    o[STY] = -0.42;
    o[STZ] = 0.2;
    o[GRIP] = 0.22;
    // Face lights up with speed.
    const joy = smoothstep(4, 11, v);
    const delight = smoothstep(12, 14, v);
    o[LID] = lerp(0.3, 0.06, joy) * (1 - delight);
    o[EYES] = 1 + 0.18 * delight;
    o[MOUTH] = 0.15 * joy + 0.75 * delight;
    o[WIDE] = joy;
    o[SQUINT] = 0.15 * joy * (1 - delight);
  }

  private dancePose(o: Pose): void {
    const t = this.time;
    const b = 2.1;
    const s = Math.sin(Math.PI * b * t);
    const bounce = Math.abs(s);
    o[PY] = 0.045 * bounce - 0.02;
    o[R(B.hips, Z)] = 0.16 * s;
    o[R(B.spine, Z)] = -0.1 * s;
    o[R(B.chest, Z)] = -0.08 * s;
    o[R(B.chest, X)] = 0.05;
    o[R(B.head, Z)] = 0.2 * Math.sin(Math.PI * b * t + 0.6);
    o[R(B.head, X)] = -0.05 - 0.06 * bounce;
    const w = Math.sin(Math.PI * 2 * b * t * 0.5);
    o[R(B.upperArmL, Z)] = 2.0 + 0.4 * w;
    o[R(B.upperArmL, X)] = -0.2;
    o[R(B.foreArmL, X)] = -0.4 - 0.35 * w;
    o[R(B.upperArmR, Z)] = -2.3 + 0.25 * w;
    o[R(B.upperArmR, X)] = -0.2;
    o[R(B.foreArmR, X)] = -0.3;
    o[STX] = 1.45 + 0.15 * w;
    o[STZ] = 0.3;
    o[GRIP] = 0.25;
    o[LID] = 0.95;
    o[SQUINT] = 0.2;
    o[MOUTH] = 0.55;
    o[WIDE] = 0.6;
    o[SQ] = -0.03 * (1 - bounce);
    this.footL.set(J.ankle.x + 0.02, ANKLE_Y + 0.05 * Math.max(0, s), 0);
    this.footR.set(-J.ankle.x - 0.02, ANKLE_Y + 0.05 * Math.max(0, -s), 0);
    this.danceL.copy(this.footL);
    this.danceR.copy(this.footR);
  }
  private readonly danceL = new Vector3();
  private readonly danceR = new Vector3();

  /** His rise or fall as the air pose last saw it: held on landing, so the pose blends out whole. */
  private airVy = 0;

  private airPose(o: Pose, p: PlayerState): void {
    if (p.mode === 'air') this.airVy = p.vel.y;
    const vy = this.airVy;
    const rising = smoothstep(1, 7, vy);
    const falling = smoothstep(-1, -8, vy);
    const apex = clamp(1 - rising - falling, 0, 1);
    const t = this.time;
    // Rising: stretched, arms swept back, legs trailing.
    o[R(B.upperArmL, X)] = 0.5 * rising - 0.7 * apex - 0.25 * falling;
    o[R(B.upperArmL, Z)] = 0.45 * rising + 0.25 * apex + 2.35 * falling + 0.15 * Math.sin(t * 14) * falling;
    o[R(B.foreArmL, X)] = -0.2 * rising - 1.1 * apex - 0.35 * falling;
    o[R(B.upperArmR, X)] = 0.35 * rising - 0.7 * apex - 0.25 * falling;
    o[R(B.upperArmR, Z)] = -0.45 * rising - 0.25 * apex - 2.35 * falling - 0.15 * Math.sin(t * 14 + 1) * falling;
    o[R(B.foreArmR, X)] = -0.2 * rising - 1.1 * apex - 0.35 * falling;
    o[STX] = 0.4 * rising - 0.9 * apex - 0.6 * falling;
    o[STY] = 0.4 * apex;
    o[GRIP] = 0.2;
    for (const [th, sh, ft, sgn] of LEGS) {
      o[R(th, X)] = 0.25 * rising - 1.15 * apex - 0.35 * falling + 0.1 * sgn * Math.sin(t * 11) * falling;
      o[R(th, Z)] = sgn * (0.05 + 0.15 * falling);
      o[R(sh, X)] = 0.35 * rising + 1.6 * apex + 0.45 * falling;
      o[R(ft, X)] = 0.5 * rising + 0.1 * apex - 0.2 * falling;
    }
    o[R(B.spine, X)] = -0.08 * rising + 0.3 * apex + 0.05 * falling;
    o[R(B.chest, X)] = -0.05 * rising + 0.22 * apex;
    o[R(B.head, X)] = -0.2 * rising + 0.05 * apex - 0.25 * falling;
    o[PY] = 0.05 * apex;
    o[LID] = 0.05;
    o[EYES] = 1.06 + 0.1 * falling;
    o[MOUTH] = 0.35 * rising + 0.15 * apex + 0.7 * falling;
    o[WIDE] = 0.8;
  }

  private glidePose(o: Pose, p: PlayerState, pitch: number, bank: number, dt: number): void {
    const t = this.time;
    // The body frame carries his pitch and bank (see flight); this is only his shape within it.
    const gb = this.gBank.x;
    void bank;
    void dt;
    const dive = smoothstep(24, 36, p.speed) * smoothstep(0.05, -0.35, pitch);
    const swoop = smoothstep(0.08, 0.4, pitch) * smoothstep(14, 24, p.speed);
    // In a dive the body stays a little flatter than the flight path, so the chase camera sees his back.
    o[R(B.root, X)] = 1.42 - 0.42 * dive;
    // Arms up holding the leaf; in a dive they stretch wide and straight out to its tips.
    const narrow = -dive * 0.42;
    o[R(B.upperArmL, Z)] = 2.2 + narrow;
    o[R(B.upperArmL, X)] = -0.35 - 0.15 * dive;
    o[R(B.foreArmL, X)] = -0.15 * (1 - dive);
    o[R(B.foreArmL, Z)] = 0.15 * (1 - dive);
    o[R(B.upperArmR, Z)] = -2.2 - narrow;
    o[R(B.upperArmR, X)] = -0.35 - 0.15 * dive;
    o[R(B.foreArmR, X)] = -0.15 * (1 - dive);
    o[R(B.foreArmR, Z)] = -0.15 * (1 - dive);
    o[R(B.handL, Z)] = 0.2 * dive;
    o[R(B.handR, Z)] = -0.2 * dive;
    o[STX] = -1.5;
    o[STY] = -0.55;
    o[STZ] = 0;
    o[GRIP] = 0.3;
    // Legs trail and kick; in a dive they stream back in a wide, flutter-kicking V.
    const kick = (0.6 + 0.4 * (1 - swoop)) * (1 - 0.25 * dive);
    const kickRate = 8.5 + 4 * dive;
    for (const [th, sh, ft, sgn] of LEGS) {
      const k = Math.sin(t * kickRate + (sgn > 0 ? 0 : Math.PI));
      o[R(th, X)] = 0.15 + 0.38 * k * kick + 0.55 * swoop - 0.1 * dive;
      o[R(th, Z)] = sgn * (0.14 + 0.4 * dive);
      o[R(sh, X)] = 0.25 * (1 - 0.6 * dive) + 0.4 * Math.max(0, k) * kick + 0.9 * swoop;
      o[R(ft, X)] = 0.65 + 0.3 * dive;
    }
    o[R(B.spine, X)] = -0.12 - 0.3 * swoop - 0.12 * dive;
    o[R(B.chest, X)] = -0.1 - 0.25 * swoop - 0.1 * dive;
    o[R(B.head, X)] = -0.95 - 0.35 * swoop - 0.1 * dive;
    o[R(B.head, Z)] = -0.25 * gb;
    o[LID] = 0.08 * (1 - dive);
    o[EYES] = 1.05 + 0.2 * dive;
    o[MOUTH] = 0.35 + 0.65 * dive + 0.3 * swoop;
    o[WIDE] = 0.7 + 0.3 * dive;
    o[SQUINT] = 0.25 * dive;
  }

  private rescuePose(o: Pose, dt: number): void {
    this.spin += dt * 6.5;
    const t = this.time;
    o[R(B.root, X)] = this.spin;
    o[R(B.root, Y)] = 0.6 * Math.sin(this.spin * 0.37);
    o[R(B.root, Z)] = 0.4 * Math.sin(this.spin * 0.5);
    o[R(B.upperArmL, Z)] = 1.55 + 0.15 * Math.sin(t * 9);
    o[R(B.upperArmR, Z)] = -1.55 - 0.15 * Math.sin(t * 9 + 1);
    o[R(B.foreArmL, X)] = -0.1;
    o[R(B.foreArmR, X)] = -0.1;
    o[R(B.thighL, Z)] = 0.75;
    o[R(B.thighR, Z)] = -0.75;
    o[R(B.shinL, X)] = 0.2;
    o[R(B.shinR, X)] = 0.2;
    o[R(B.footL, X)] = 0.3;
    o[R(B.footR, X)] = 0.3;
    o[R(B.head, X)] = -0.15;
    o[STX] = 1.4;
    o[GRIP] = 0.2;
    o[LID] = 0.9;
    o[SQUINT] = 0.3;
    o[MOUTH] = 0.9;
    o[WIDE] = 1;
  }

  /**
   * Riding a dragon: seated astride on the saddle with his feet at the origin, the body following the
   * dragon's pitch and bank about that point (see apply), leaning a little further into turns. His left
   * paw holds the handle plates; the right holds the stick up like a banner.
   */
  private ridePose(o: Pose, p: PlayerState, pitch: number, bank: number): void {
    const t = this.time;
    const keen = clamp(p.speed / 26, 0, 1);
    // The dragon's pitch and bank are the body frame's (see flight); he leans in a little more.
    void pitch;
    o[R(B.root, X)] = 0.1 + 0.06 * keen;
    o[PY] = RIDE_LIFT + 0.012 * Math.sin(t * 9.2);
    o[R(B.hips, X)] = -0.12;
    o[R(B.spine, X)] = 0.1 + 0.05 * keen;
    o[R(B.chest, X)] = 0.06;
    o[R(B.spine, Z)] = 0.12 * bank;
    o[R(B.chest, Z)] = 0.2 * bank;
    o[R(B.head, X)] = -0.2 - 0.05 * keen;
    o[R(B.head, Z)] = -0.3 * bank;
    // Astride: thighs out over the saddle, shins hanging down its sides.
    for (const [th, sh, ft, sgn] of LEGS) {
      o[R(th, Z)] = sgn * 1.05;
      o[R(th, X)] = -0.55;
      o[R(sh, X)] = 0.85 + 0.06 * Math.sin(t * 4.6 + sgn);
      o[R(ft, X)] = 0.35;
    }
    // Left paw forward on the handle plates.
    o[R(B.upperArmL, X)] = -0.95;
    o[R(B.upperArmL, Z)] = -0.42;
    o[R(B.upperArmL, Y)] = 0.1;
    o[R(B.foreArmL, X)] = -0.25;
    o[R(B.handL, X)] = 0.25;
    // Stick held high in the right.
    o[R(B.upperArmR, X)] = -0.75;
    o[R(B.upperArmR, Z)] = -0.75;
    o[R(B.foreArmR, X)] = -1.35;
    o[R(B.foreArmR, Z)] = 0.2;
    o[R(B.handR, X)] = 0.1;
    o[STX] = -0.35;
    o[STY] = 0.2;
    o[STZ] = 0.35;
    o[GRIP] = 0.28;
    o[LID] = 0.04;
    o[EYES] = 1.08;
    o[MOUTH] = 0.55 + 0.35 * keen;
    o[WIDE] = 0.9;
    o[SQUINT] = 0.2 * keen;
  }

  /**
   * Punch-drunk: rocked back on his heels by the knock, then swaying in slow circles from the feet with
   * his head lolling a beat behind, arms out for balance and the stick wavering.
   */
  private dizzyOverlay(P: Pose, p: PlayerState, dt: number): void {
    this.wDizzy = damp(this.wDizzy, p.dizzy > 0.25 ? 1 : 0, p.dizzy > 0 ? 16 : 7, dt);
    this.recoil = damp(this.recoil, 0, 5.5, dt);
    this.dizzyTime += dt;
    const w = this.wDizzy;
    if (w < 1e-3) return;
    const t = this.dizzyTime;
    const back = this.recoil * w;
    const sway = w * (1 - this.recoil * 0.8);
    P[R(B.root, X)]! += 0.17 * Math.cos(t * 4.7) * sway - 0.62 * back;
    P[R(B.root, Z)]! += 0.34 * Math.sin(t * 4.7) * sway;
    P[R(B.spine, Z)]! -= 0.16 * Math.sin(t * 4.7 - 0.7) * sway;
    P[R(B.chest, X)]! -= 0.12 * back;
    P[R(B.head, Z)]! += 0.42 * Math.sin(t * 4.7 - 1.3) * sway;
    P[R(B.head, X)]! += 0.24 * Math.cos(t * 4.7 - 1.3) * sway - 0.35 * back;
    P[R(B.head, Y)]! += 0.22 * Math.sin(t * 2.6) * sway;
    const flail = 0.5 * Math.sin(t * 7.3);
    P[R(B.upperArmL, Z)] = lerp(P[R(B.upperArmL, Z)]!, 1.35 + flail + 0.5 * back, w);
    P[R(B.upperArmL, X)] = lerp(P[R(B.upperArmL, X)]!, -0.3 + 0.35 * Math.cos(t * 7.3), w);
    P[R(B.foreArmL, X)] = lerp(P[R(B.foreArmL, X)]!, -0.45, w);
    P[R(B.handL, X)] = lerp(P[R(B.handL, X)]!, 0.4 * Math.sin(t * 9), w);
    P[R(B.upperArmR, Z)] = lerp(P[R(B.upperArmR, Z)]!, -1.25 + 0.45 * Math.sin(t * 7.3 + 0.9) - 0.5 * back, w);
    P[R(B.upperArmR, X)] = lerp(P[R(B.upperArmR, X)]!, -0.35, w);
    P[R(B.foreArmR, X)] = lerp(P[R(B.foreArmR, X)]!, -0.55, w);
    P[R(B.foreArmR, Z)] = lerp(P[R(B.foreArmR, Z)]!, 0, w);
    P[STX] = lerp(P[STX]!, 0.5 + 0.35 * Math.sin(t * 5.6), w);
    P[STY] = lerp(P[STY]!, 0.2, w);
    P[STZ] = lerp(P[STZ]!, 0.35 * Math.cos(t * 5.6), w);
    P[LID] = lerp(P[LID]!, 0.12 + 0.12 * Math.sin(t * 5), w);
    P[EYES] = lerp(P[EYES]!, 1.2, w);
    P[SQUINT] = lerp(P[SQUINT]!, 0, w);
    P[MOUTH] = lerp(P[MOUTH]!, 0.4 + 0.45 * this.recoil + 0.1 * Math.sin(t * 3), w);
    P[WIDE] = lerp(P[WIDE]!, 0.15, w);
  }

  private swingOverlay(P: Pose, p: PlayerState, dt: number, wGlide: number, wRide: number): void {
    const active = p.swingTime >= 0;
    if (active) {
      this.lastSwingT = p.swingTime;
      this.lastSwingSide = p.swingSide;
    }
    const t = this.lastSwingT;
    const side = this.lastSwingSide;
    const inW = active ? smoothstep(0, 0.05, t) : 0;
    const outW = 1 - smoothstep(0.27, 0.34, t);
    const target = active ? Math.min(inW, Math.max(outW, 0.35)) : 0;
    this.swingW = active ? target : damp(this.swingW, 0, 22, dt);
    const w = this.swingW;
    if (w < 1e-3) return;

    // Sweep angles. Forehand (side 1) starts behind his right side and finishes across to his left.
    const startA = side > 0 ? 0.25 : 2.2;
    const endA = side > 0 ? 2.25 : 0.3;
    const twistS = side > 0 ? -0.45 : 0.6;
    const twistE = side > 0 ? 0.54 : -0.45;
    let k: number;
    if (t < 0.06) k = -0.08 * Math.sin(Math.PI * t / 0.06);
    else if (t < 0.22) k = easeInOut((t - 0.06) / 0.16);
    else k = 1 + 0.06 * Math.sin(Math.PI * clamp((t - 0.22) / 0.12, 0, 1));
    const ang = lerp(startA, endA, k);
    const twist = lerp(twistS, twistE, k);
    const S = this.swing;
    S.set(P);
    const air = wGlide;
    // Glide: a barrel roll with the stick held out.
    if (air > 0.01) {
      const roll = side * Math.PI * 2 * easeInOut(clamp((t - 0.04) / 0.27, 0, 1));
      P[R(B.root, Z)]! += roll * air * (active ? 1 : 0);
      P[STX] = lerp(P[STX]!, 0.2, w * air);
      P[STY] = lerp(P[STY]!, side * 0.4, w * air);
      P[STZ] = lerp(P[STZ]!, 1.4, w * air);
      P[GRIP] = lerp(P[GRIP]!, 0.12, w * air);
      P[MOUTH] = lerp(P[MOUTH]!, 1, w * air);
    }
    // Riding: "charge!", the stick thrust out ahead like a lance, the body pitched in behind it.
    if (wRide > 0.01) {
      const r = w * wRide;
      const thrust = easeInOut(clamp((t - 0.02) / 0.1, 0, 1));
      P[R(B.upperArmR, X)] = lerp(P[R(B.upperArmR, X)]!, -2.5 + 0.35 * thrust, r);
      P[R(B.upperArmR, Z)] = lerp(P[R(B.upperArmR, Z)]!, 0.35, r);
      P[R(B.upperArmR, Y)] = lerp(P[R(B.upperArmR, Y)]!, 0, r);
      P[R(B.foreArmR, X)] = lerp(P[R(B.foreArmR, X)]!, -0.15 - 0.3 * (1 - thrust), r);
      P[R(B.foreArmR, Z)] = lerp(P[R(B.foreArmR, Z)]!, 0, r);
      P[R(B.handR, X)] = lerp(P[R(B.handR, X)]!, 0, r);
      P[STX] = lerp(P[STX]!, 1.5, r);
      P[STY] = lerp(P[STY]!, 0, r);
      P[STZ] = lerp(P[STZ]!, 0.1, r);
      P[GRIP] = lerp(P[GRIP]!, 0.18, r);
      P[R(B.spine, X)]! += 0.12 * r * thrust;
      P[R(B.chest, X)]! += 0.1 * r * thrust;
      P[R(B.chest, Y)]! += -0.25 * r * thrust;
      P[R(B.head, X)]! += -0.1 * r;
      P[MOUTH] = lerp(P[MOUTH]!, 1.1, r);
      P[SQUINT] = lerp(P[SQUINT]!, 0.45, r);
      P[LID] = lerp(P[LID]!, 0, r);
    }
    const g = (1 - air) * (1 - wRide) * w;
    if (g < 1e-3) return;
    S[R(B.upperArmR, Z)] = -1.42;
    S[R(B.upperArmR, X)] = 0.0;
    S[R(B.upperArmR, Y)] = ang;
    S[R(B.foreArmR, X)] = -0.15 * (1 - Math.abs(k - 0.5) * 2);
    S[R(B.foreArmR, Z)] = 0;
    S[R(B.foreArmR, Y)] = 0;
    S[R(B.handR, X)] = 0;
    S[R(B.handR, Z)] = 0;
    S[STX] = 1.62;
    S[STY] = 0;
    S[STZ] = 0;
    S[GRIP] = 0.1;
    S[R(B.upperArmL, Z)] = 0.8 + 0.3 * Math.abs(twist);
    S[R(B.upperArmL, X)] = 0.35 - 0.5 * k * side;
    S[R(B.foreArmL, X)] = -0.6;
    // Additive torso twist and a forward lunge at contact.
    const contact = Math.sin(Math.PI * clamp((t - 0.04) / 0.22, 0, 1));
    S[R(B.chest, Y)]! += twist;
    S[R(B.spine, Y)]! += twist * 0.45;
    S[R(B.hips, Y)]! += twist * 0.2;
    S[R(B.spine, X)] = lerp(S[R(B.spine, X)]!, -0.02, 0.8);
    S[R(B.chest, X)] = lerp(S[R(B.chest, X)]!, -0.1 + 0.05 * contact, 0.8);
    S[R(B.chest, Z)]! += -side * 0.12 * (k - 0.5);
    S[R(B.head, Y)]! += -twist * 0.6;
    S[R(B.root, Y)]! += twist * 0.25;
    S[SQUINT] = Math.max(S[SQUINT]!, 0.45 * contact);
    S[MOUTH] = Math.max(S[MOUTH]!, 0.55 * contact);
    S[WIDE] = Math.max(S[WIDE]!, contact);
    S[LID] = Math.min(S[LID]!, 0.1);
    for (let i = 0; i < N; i++) {
      // Legs keep doing what they were doing.
      if (i >= R(B.thighL, X) && i < R(B.footR, Z) + 1) continue;
      if (i === PX || i === PY || i === PZ || i === SQ) continue;
      P[i] = lerp(P[i]!, S[i]!, g);
    }
  }

  // ---------------------------------------------------------------- apply

  private apply(P: Pose, wGround: number, wAirborne: number, wRide: number): void {
    const bones = this.bones;
    const root = bones[B.root]!;
    // Root: rotate about a pivot (hips on the ground, belly in the air), squash about the feet.
    // Riding, he turns about his feet on the saddle in the dragon's own order: pitch, then bank.
    const pivotY = lerp(lerp(0.42, 0.72, clamp(wAirborne, 0, 1)), 0, clamp(wRide, 0, 1));
    root.rotation.set(P[R(B.root, X)]!, P[R(B.root, Y)]!, P[R(B.root, Z)]!, 'ZXY');
    this.q.setFromEuler(root.rotation);
    if (wRide > 1e-3) {
      this.rideEuler.set(P[R(B.root, X)]!, P[R(B.root, Y)]!, P[R(B.root, Z)]!, 'XYZ');
      this.q.slerp(this.rideQ.setFromEuler(this.rideEuler), clamp(wRide, 0, 1));
      root.quaternion.copy(this.q);
    }
    const s = P[SQ]!;
    const sy = 1 + s, sxz = 1 / Math.sqrt(Math.max(0.3, sy));
    root.scale.set(sxz, sy, sxz);
    this.v1.set(0, pivotY, 0).applyQuaternion(this.q);
    root.position.set(P[PX]!, P[PY]! + pivotY, P[PZ]!).sub(this.v1);

    for (let b = 1; b < BONE_COUNT; b++) {
      const bone = bones[b]!;
      bone.rotation.set(P[R(b, X)]!, P[R(b, Y)]!, P[R(b, Z)]!);
    }

    // Leg IK on the ground, blended over the FK legs.
    if (wGround > 1e-3) {
      const wr = this.wRun / Math.max(1e-6, this.wIdle + this.wRun + this.wDance);
      const wd = this.wDance / Math.max(1e-6, this.wIdle + this.wRun + this.wDance);
      const wi = 1 - wr - wd;
      this.v2.copy(this.feetIdle).multiplyScalar(wi).addScaledVector(this.feetRun, wr).addScaledVector(this.danceL, wd);
      this.solveLeg(B.thighL, B.shinL, B.footL, this.v2, this.runPitchL * wr, wGround);
      this.v2.copy(this.feetIdleR).multiplyScalar(wi).addScaledVector(this.feetRunR, wr).addScaledVector(this.danceR, wd);
      this.solveLeg(B.thighR, B.shinR, B.footR, this.v2, this.runPitchR * wr, wGround);
    }

    // Stick in the right paw.
    this.stickSocket.rotation.set(P[STX]!, P[STY]!, P[STZ]!);
    this.stickMesh.position.set(0, 0, -P[GRIP]! * 2.1);
  }

  /** Two-bone IK in the leg's sagittal plane. target is the ankle in sloth space (y up from the ground). */
  private solveLeg(thighI: number, shinI: number, footI: number, target: Vector3, footPitch: number, w: number): void {
    const bones = this.bones;
    const root = bones[B.root]!, hips = bones[B.hips]!;
    root.updateMatrix();
    hips.updateMatrix();
    this.m1.multiplyMatrices(root.matrix, hips.matrix).invert();
    const local = this.v1.copy(target).applyMatrix4(this.m1);
    local.sub(thighI === B.thighL ? HIP_L : HIP_R);
    const dz = local.z, dy = local.y, dx = local.x - (thighI === B.thighL ? 0.015 : -0.015);
    const a = LEG.thigh, b = LEG.shin;
    const d = clamp(Math.hypot(dz, dy), 0.05, (a + b) * 0.999);
    const gamma = Math.acos(clamp((a * a + b * b - d * d) / (2 * a * b), -1, 1));
    const alpha = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
    const phi = Math.atan2(dz, -dy);
    const thighAbs = phi + alpha;
    const shinAbs = thighAbs - (Math.PI - gamma);
    const thighRx = -(thighAbs - THIGH_BIND_ABS);
    const shinRx = -((shinAbs - thighAbs) - (SHIN_BIND_ABS - THIGH_BIND_ABS));
    const thighRz = Math.atan2(dx, d);
    const bodyPitch = root.rotation.x + hips.rotation.x;
    const footRx = footPitch - (thighRx + shinRx + bodyPitch);
    const th = bones[thighI]!, sh = bones[shinI]!, ft = bones[footI]!;
    th.rotation.x = lerp(th.rotation.x, thighRx, w);
    th.rotation.z = lerp(th.rotation.z, thighRz, w);
    th.rotation.y = lerp(th.rotation.y, 0, w);
    sh.rotation.x = lerp(sh.rotation.x, shinRx, w);
    ft.rotation.x = lerp(ft.rotation.x, footRx, w);
  }
}
