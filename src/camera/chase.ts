import { clamp, damp, lerp, smoothstep, valueNoise2, wrapAngle } from '../core/math';
import type { Settings } from '../core/settings';
import { trunkAt, trunkCount } from '../render/world/foliage';
import type { CoasterSample, PlayerState, SceneryTree, SimEvent, Vec3, World } from '../sim/types';

/** Structurally the same as the render Pose; declared here so the camera stays free of three. */
export interface ChasePose {
  pos: Vec3; yaw: number; pitch: number; bank: number;
  flipPitch?: number; flipRoll?: number; swing?: number; coasting?: number;
}
export interface ChaseLook { lookX: number; lookY: number }
export type PunchKind = 'hit' | 'break' | 'slam' | 'land' | 'clonk' | 'fire' | 'mount';
export interface ChaseOutput { pos: Vec3; target: Vec3; up: Vec3; fov: number; roll: number }
type ChaseSettings = Pick<Settings, 'thrill' | 'shake'>;

const DEG = Math.PI / 180;
const HEAD = 1.25;
const MIN_DISTANCE = 1.2;
/** Rate the camera's copy of his velocity follows the real one: about 40 ms behind. */
const VEL_SMOOTH = 25;
const RAY_CLEARANCE = 0.6;
const FINAL_CLEARANCE = 0.45;
const SHAKE_MAX = 2.95 * DEG;
const SHAKE_HZ = 18;
const FOCUS_OMEGA = 9;
const FOCUS_OMEGA_Y = 7;
const MAX_LAG = 1.2;
const TELEPORT = 25;
const FULL_TURN = Math.PI * 2;
/** Hanging, his body lies this far below the branch; the sim's pos is the end of a 1.35 m pendulum. */
const HANG_DROP = 1.35;
/** How far round a loop the calm view stands to the side, radians. */
/** Thrill from which the view goes over the top of a loop with him. */
const LOOP_OVER_THRILL = 0.6;
/** Furthest the view nods up after him through a loop below that, radians. */
const LOOP_NOD = 0.9;
const LOOP_OMEGA = 10;
/** Asked of the roll spring in a barrel roll: after its lag the view tips about a third of the way, 60 degrees. */
const ROLL_TIP = 76 * DEG;
/** At a crest the aim swings this share of the way down the drop: far enough to see it, not so far as to lose him. */
const CREST_AIM = 0.55;
/** How quickly the loop view's lead builds and fades. */
const LEAD_OMEGA = 9;
const LOOP_SIDE = 68 * DEG;
/** The widest the view ever opens, degrees. */
const FOV_MAX = 100;

/**
 * Canopy pads per tree silhouette at scale 1, matching the drawn trees in render/world/foliage:
 * x, y, z, radius, flatness. The camera keeps out of them.
 */
export const CANOPY_PADS: ReadonlyArray<ReadonlyArray<readonly [number, number, number, number, number]>> = [
  [[2.2, 16, 0.4, 6.2, 0.42]],
  [[-2.6, 12.5, 0.6, 4.6, 0.48], [2.8, 9.5, -0.8, 3.8, 0.5]],
  [[0.5, 7.2, 0, 3.6, 0.62]],
];

/** Clearances ease in over this distance, so the view slows against a trunk rather than stopping dead. */
const CLEAR_SOFT = 0.5;

/**
 * A distance kept above a floor, smoothly: unchanged from floor + CLEAR_SOFT up, never below the
 * floor, and with no kink in between, so the camera's speed never jumps where it meets one.
 */
function softFloor(d: number, floor: number, soft = CLEAR_SOFT): number {
  if (d >= floor + soft) return d;
  return floor + soft * Math.exp((d - floor) / soft - 1);
}

/** How far the shown vertical lag eases into its limits. */
const LAG_SOFT = 0.3;

/** x kept within [low, high] with soft ends, each easing in over up to LAG_SOFT. */
function softRange(x: number, low: number, high: number): number {
  // Up to half the range each end: the two curves then meet at the middle with matching slopes.
  const soft = Math.min(LAG_SOFT, (high - low) * 0.5);
  if (x < low + soft) return softFloor(x, low, soft);
  if (x > high - soft) return -softFloor(-x, -high, soft);
  return x;
}

/** Exact critically damped spring, so it behaves the same at any frame rate. */
class Spring {
  x = 0;
  v = 0;

  step(target: number, omega: number, dt: number, angle = false): void {
    if (!(dt > 0)) return;
    if (omega < 0.05) {
      this.v = damp(this.v, 0, 8, dt);
      this.x += this.v * dt;
      if (angle) this.x = wrapAngle(this.x);
      return;
    }
    const offset = angle ? wrapAngle(this.x - target) : this.x - target;
    const decay = Math.exp(-omega * dt);
    const temp = (this.v + omega * offset) * dt;
    this.v = (this.v - omega * temp) * decay;
    const next = target + (offset + temp) * decay;
    this.x = angle ? wrapAngle(next) : next;
  }

  set(x: number): void {
    this.x = x;
    this.v = 0;
  }
}

/** True when a point is inside, or within `margin` of, a floating island's volume. */
export function insideIsland(world: World, x: number, y: number, z: number, margin: number): boolean {
  return islandPush(world, x, y, z, margin) !== 0;
}

/** Vertical offset that moves a point out of the nearest island surface, or 0 when clear. */
function islandPush(world: World, x: number, y: number, z: number, margin: number): number {
  for (const island of world.islands) {
    const dx = x - island.x;
    const dz = z - island.z;
    const reach = island.radius + margin;
    const radialSquared = dx * dx + dz * dz;
    if (radialSquared >= reach * reach) continue;
    const q = Math.min(Math.sqrt(radialSquared), island.radius) / island.radius;
    const shape = 1 - q * q;
    const top = island.y + 0.6 * shape + margin;
    const underside = island.y - island.depth * shape - margin;
    if (y <= underside || y >= top) continue;
    return top - y < y - underside ? top - y : underside - y;
  }
  return 0;
}

function blocked(world: World, x: number, y: number, z: number): boolean {
  if (y < world.terrainHeight(x, z) + RAY_CLEARANCE) return true;
  return islandPush(world, x, y, z, RAY_CLEARANCE) !== 0;
}

/** Highest the camera may be at (x, z) to stay under the canopy of a tree whose trunk it is near. */
export function canopyCeiling(tree: SceneryTree, x: number, z: number): number {
  const pads = CANOPY_PADS[tree.shape];
  if (!pads) return Infinity;
  const c = Math.cos(tree.yaw);
  const s = Math.sin(tree.yaw);
  let ceiling = Infinity;
  for (const [px, py, pz, r, flat] of pads) {
    const cx = tree.x + (px * c + pz * s) * tree.scale;
    const cz = tree.z + (-px * s + pz * c) * tree.scale;
    const reach = r * tree.scale * 1.1;
    const d = Math.hypot(x - cx, z - cz);
    if (d > reach) continue;
    // The underside droops towards the rim.
    const under = tree.y - 0.2 + (py - r * flat * 0.62) * tree.scale - Math.max(0, d / (r * tree.scale) - 0.6) * 0.35 * r * tree.scale;
    ceiling = Math.min(ceiling, under - 0.5);
  }
  return ceiling;
}

/** The track's up and right at a sample, with its roll leaning right as the rider's bank does. */
/**
 * A thrill-sized share of a track angle that is the same for p and p plus a whole turn. From
 * LOOP_OVER_THRILL up the view goes right over with him (any smaller share of a whole turn would
 * have to turn faster than the track somewhere); below that it only leans, back to level when he
 * is upside down.
 */
function shareOf(p: number, share: number): number {
  return share >= LOOP_OVER_THRILL ? p : share * Math.sin(p);
}

function trackFrame(sample: CoasterSample, share: number, up: Vec3, forward: Vec3): void {
  const yaw = sample.yaw;
  // Below going over, the up keeps only the track's lean, not its climb: tipped back up the loop
  // and forward down it, it would swing through the view at the top.
  const pitch = share >= LOOP_OVER_THRILL ? sample.pitch : 0;
  const roll = shareOf(sample.roll, share);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  forward.x = Math.sin(yaw) * cp;
  forward.y = sp;
  forward.z = Math.cos(yaw) * cp;
  const liftX = -Math.sin(yaw) * sp;
  const liftY = cp;
  const liftZ = -Math.cos(yaw) * sp;
  const rightX = -Math.cos(yaw);
  const rightZ = Math.sin(yaw);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  up.x = liftX * cr + rightX * sr;
  up.y = liftY * cr;
  up.z = liftZ * cr + rightZ * sr;
}

export class ChaseCamera {
  readonly out: ChaseOutput = {
    pos: { x: 0, y: 0, z: 0 },
    target: { x: 0, y: 0, z: 1 },
    up: { x: 0, y: 1, z: 0 },
    fov: 60,
    roll: 0,
  };

  /** Width over height of the picture, for framing the title on wide and upright screens. */
  aspect = 16 / 9;

  private ready = false;
  private readonly yawSpring = new Spring();
  private readonly elevSpring = new Spring();
  private readonly fx = new Spring();
  private readonly fy = new Spring();
  private readonly fz = new Spring();
  private manualPitch = 0;
  private lookIdle = 10;
  private recentring = false;
  private distance = -1;
  private fov = 60;
  private roll = 0;
  private readonly rollSpring = new Spring();
  /** Pull-up load, on a spring so that it never starts or stops with a jolt. */
  private readonly loadSpring = new Spring();
  private load = 0;
  private prevPitch = 0;
  private trauma = 0;
  private shakeTime = 0;
  private punchAmp = 0;
  private punchTime = 10;
  private portrait = 0;
  private portraitTarget = 0;
  private rideView = 0;

  // Perches, tricks and the coaster, each eased in and out on a spring so that nothing jumps.
  private readonly hangW = new Spring();
  private readonly climbW = new Spring();
  private readonly coastW = new Spring();
  private readonly loopW = new Spring();
  private readonly plungeW = new Spring();
  private readonly loopSide = new Spring();
  /** His loop, unwrapped, followed a little behind. */
  private readonly loopAngle = new Spring();
  private readonly loopLead = new Spring();
  private loopRaw = 0;
  private lastFlipPitch = 0;
  private trick: 'roll' | 'loop' | 'plunge' | null = null;
  private trickTime = 10;
  private trickSide: 1 | -1 = 1;
  private plungeHang = 0;
  /** His speed as a share of fast, eased: a trick or a boost changes speed at once, the view must not. */
  private readonly speedEase = new Spring();
  /**
   * His velocity, softened over a few hundredths of a second. The simulation changes it only on its
   * own 60 Hz steps, so at higher frame rates the raw value would stair-step the view.
   */
  private readonly vel: Vec3 = { x: 0, y: 0, z: 0 };
  private speed = 0;
  private velReady = false;
  // The coaster view rides the ribbon itself, some way behind him.
  private readonly coastBack = new Spring();
  private readonly coastRise = new Spring();
  private readonly crest = new Spring();
  private readonly floatUp = new Spring();
  private readonly squeeze = new Spring();
  private readonly coastFov = new Spring();
  private readonly coastLoop = new Spring();
  private readonly sample: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  private readonly probe: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
  private readonly trackUp: Vec3 = { x: 0, y: 1, z: 0 };
  private readonly trackForward: Vec3 = { x: 0, y: 0, z: 1 };
  private readonly ridePos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly rideTarget: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly rideUp: Vec3 = { x: 0, y: 1, z: 0 };
  private lastCoasting = -1;
  /** Last branch hung from and trunk climbed, so their views can ease out after he lets go. */
  private perch = -1;
  private readonly branch: Vec3 = { x: 0, y: 0, z: 0 };

  /** Heading the camera looks along; the simulation uses it for camera-relative movement. */
  get yaw(): number { return this.yawSpring.x; }

  reset(pose: ChasePose): void {
    this.yawSpring.set(pose.yaw);
    this.elevSpring.set(0);
    this.fx.set(pose.pos.x);
    this.fy.set(pose.pos.y);
    this.fz.set(pose.pos.z);
    this.manualPitch = 0;
    this.lookIdle = 10;
    this.recentring = false;
    this.distance = -1;
    this.fov = 60;
    this.roll = 0;
    this.rollSpring.set(0);
    this.load = 0;
    this.loadSpring.set(0);
    this.prevPitch = pose.pitch;
    this.trauma = 0;
    this.shakeTime = 0;
    this.punchAmp = 0;
    this.punchTime = 10;
    this.portrait = 0;
    this.portraitTarget = 0;
    this.rideView = 0;
    this.speedEase.set(smoothstep(11, 40, 0));
    this.velReady = false;
    for (const spring of [this.hangW, this.climbW, this.coastW, this.loopW, this.plungeW, this.loopSide, this.loopAngle, this.loopLead,
      this.crest, this.floatUp, this.squeeze, this.coastLoop]) spring.set(0);
    this.coastBack.set(4);
    this.coastRise.set(1.2);
    this.coastFov.set(60);
    this.loopRaw = 0;
    this.lastFlipPitch = pose.flipPitch ?? 0;
    this.trick = null;
    this.trickTime = 10;
    this.plungeHang = 0;
    this.lastCoasting = -1;
    this.perch = -1;
    this.ready = true;
  }

  /** Title view: close, low and in front of him, so the first thing anyone sees is his face. */
  showFace(pose: ChasePose, player?: PlayerState, world?: World): void {
    this.reset(pose);
    if (player && world && player.mode === 'hang') {
      // Hanging, the title looks at him from beside the branch, already on the heading play starts with.
      this.yawSpring.set(this.hangYaw(world.trees[player.perch]!, 0));
      this.hangW.set(1);
      this.perch = player.perch;
      this.hangPoint(pose, world.trees[player.perch]!, this.branch);
      this.fx.set(this.branch.x);
      this.fy.set(this.branch.y - HANG_DROP);
      this.fz.set(this.branch.z);
    } else {
      this.yawSpring.set(wrapAngle(pose.yaw + Math.PI + 0.3));
    }
    this.portrait = 1;
    this.portraitTarget = 1;
  }

  /** Leaves the title view with one quick swing round behind him. */
  release(): void {
    this.portraitTarget = 0;
    this.lookIdle = 10;
    this.recentring = true;
  }

  /** Strength is 0..1. Shake never stacks past its cap; the chain makes every punch a little bigger. */
  punch(kind: PunchKind, strength: number, heat = 0): void {
    const s = clamp(Number.isFinite(strength) ? strength : 0, 0, 1);
    let add: number;
    if (kind === 'hit') add = 0.22 + 0.18 * s;
    else if (kind === 'break') add = 0.34 + 0.2 * s;
    else if (kind === 'slam') add = 0.6 + 0.4 * s;
    else if (kind === 'land') add = 0.28 * s;
    else if (kind === 'clonk') add = 0.07 + 0.04 * s;
    else if (kind === 'fire') add = 0.16 + 0.08 * s;
    else add = 0.22 + 0.1 * s;
    add *= 0.8 + 0.4 * clamp(heat, 0, 1);
    this.trauma = Math.min(1, this.trauma + add);
    if (kind === 'slam' || kind === 'land') {
      const amp = (kind === 'slam' ? 0.35 * (0.5 + 0.5 * s) : 0.12 * s);
      if (amp >= this.currentPunch()) {
        this.punchAmp = amp;
        this.punchTime = 0;
      }
    }
  }

  /** Simulation events that change how the view moves: which trick he is doing. */
  notice(event: SimEvent): void {
    if (event.type !== 'trick') return;
    this.trick = event.trick;
    this.trickSide = event.side;
    this.trickTime = 0;
    this.plungeHang = 0;
  }

  /**
   * dt is the visual step (zero in hit-stop) and drives the follow springs.
   * realDt keeps shake and punches moving through hit-stop.
   */
  update(
    pose: ChasePose,
    player: PlayerState,
    world: World,
    settings: ChaseSettings,
    look: ChaseLook,
    dt: number,
    realDt = dt,
  ): ChaseOutput {
    if (!Number.isFinite(dt) || dt < 0) dt = 0;
    if (!Number.isFinite(realDt) || realDt < 0) realDt = 0;
    dt = Math.min(dt, 0.1);
    realDt = Math.min(realDt, 0.1);
    if (!this.ready
      || Math.abs(pose.pos.x - this.fx.x) + Math.abs(pose.pos.y - this.fy.x) + Math.abs(pose.pos.z - this.fz.x) > TELEPORT) {
      this.reset(pose);
    }
    const thrill = clamp(settings.thrill, 0, 1);
    const shake = clamp(settings.shake, 0, 1);
    const vel = this.vel;
    if (!this.velReady) {
      vel.x = player.vel.x;
      vel.y = player.vel.y;
      vel.z = player.vel.z;
      this.speed = player.speed;
      this.velReady = true;
    }
    this.speed = damp(this.speed, player.speed, VEL_SMOOTH, dt);
    vel.x = damp(vel.x, player.vel.x, VEL_SMOOTH, dt);
    vel.y = damp(vel.y, player.vel.y, VEL_SMOOTH, dt);
    vel.z = damp(vel.z, player.vel.z, VEL_SMOOTH, dt);
    const coasting = (pose.coasting ?? player.coasting) >= 0 && player.coasting >= 0;
    const gliding = player.mode === 'glide';
    const hanging = player.mode === 'hang' && player.perch >= 0;
    const climbing = player.mode === 'climb' && player.perch >= 0;
    const horizontalSpeed = Math.hypot(vel.x, vel.z);
    const speed = Math.max(this.speed, horizontalSpeed);
    this.speedEase.step(smoothstep(11, 40, speed), 5, dt);
    const speedT = clamp(this.speedEase.x, 0, 1);
    const flipPitch = pose.flipPitch ?? 0;
    const flipRoll = pose.flipRoll ?? 0;

    if (player.perch >= 0) this.perch = player.perch;
    const tree = this.perch >= 0 ? world.trees[this.perch] : undefined;
    if (hanging && tree) this.hangPoint(pose, tree, this.branch);

    // Mode weights on springs: velocity stays continuous, so the view never lurches into a change.
    this.hangW.step(hanging ? 1 : 0, hanging ? 4.2 : 3.4, dt);
    // Off the trunk the upward look lets go quickly, so a somersault away is framed around him.
    this.climbW.step(climbing ? 1 : 0, climbing ? 4.2 : 6.5, dt);
    this.coastW.step(coasting ? 1 : 0, coasting ? 3.6 : 2.6, dt);
    const wHang = clamp(this.hangW.x, 0, 1);
    const wClimb = clamp(this.climbW.x, 0, 1);
    const wCoast = clamp(this.coastW.x, 0, 1);
    const wPerch = Math.max(wHang, wClimb);

    // Tricks: which one, and how far through.
    this.trickTime += dt;
    if (this.trick && this.trickTime > 0.2 && flipPitch === 0 && flipRoll === 0) this.trick = null;
    const looping = this.trick === 'loop' && !coasting;
    const plunging = this.trick === 'plunge' && !coasting;
    // His loop, unwrapped, so that a whole turn dropping back to nothing does not spin the view.
    let flipStep = wrapAngle(flipPitch - this.lastFlipPitch);
    this.lastFlipPitch = flipPitch;
    if (!looping) {
      flipStep = 0;
      // A loop cut short (the ribbon took him, or he landed) goes on to the nearest upright.
      this.loopRaw = Math.round(this.loopRaw / FULL_TURN) * FULL_TURN;
    }
    this.loopRaw += flipStep;
    // From about two thirds thrill the view goes right over with him; below that it only nods up
    // and back down, as far as thrill allows, so that it never turns over and never unwinds.
    const over = thrill >= LOOP_OVER_THRILL ? 1 : 0;
    const nod = LOOP_NOD * (thrill / LOOP_OVER_THRILL) * 0.5 * (1 - Math.cos(this.loopRaw));
    // Led by the turn rate, so that the spring's lag does not leave the view behind him.
    // The lead eases in and out too: his flip starts at full rate, the view must not.
    const lead = looping && dt > 0 ? (flipStep / dt) * (2 / LOOP_OMEGA) : 0;
    this.loopLead.step(lead, LEAD_OMEGA, dt);
    this.loopAngle.step(over ? this.loopRaw + this.loopLead.x : nod, LOOP_OMEGA, dt);
    if (!looping && Math.abs(this.loopAngle.x - (over ? this.loopRaw : 0)) < 1e-3 && Math.abs(this.loopRaw) > Math.PI) {
      const turns = Math.round(this.loopRaw / FULL_TURN) * FULL_TURN;
      this.loopRaw -= turns;
      this.loopAngle.x -= turns * over;
    }
    this.loopW.step(looping ? 1 : 0, looping ? 6 : 3.5, dt);
    this.plungeW.step(plunging ? 1 : 0, plunging ? 5 : 2.5, dt);
    const wLoop = clamp(this.loopW.x, 0, 1);
    const wPlunge = clamp(this.plungeW.x, 0, 1);
    if (plunging) this.plungeHang += dt;

    // Manual look takes over for a second, then the camera recentres behind him.
    const lookX = Number.isFinite(look.lookX) ? look.lookX : 0;
    const lookY = Number.isFinite(look.lookY) ? look.lookY : 0;
    if (Math.abs(lookX) + Math.abs(lookY) > 1e-7) {
      this.lookIdle = 0;
      this.recentring = true;
      this.yawSpring.x = wrapAngle(this.yawSpring.x - lookX);
      this.yawSpring.v = 0;
      this.manualPitch = clamp(this.manualPitch - lookY, -45 * DEG, 50 * DEG);
    } else {
      this.lookIdle += dt;
    }

    let targetYaw = pose.yaw;
    if (coasting) {
      // The track's own heading: through a loop the velocity turns right round, the heading does not.
      targetYaw = pose.yaw;
    } else if (this.trick) {
      // Through a trick his heading holds while his velocity turns over or drops: follow the heading.
      targetYaw = pose.yaw;
    } else if ((gliding || player.mode === 'air' || player.mode === 'rescue') && horizontalSpeed > 3) {
      targetYaw = Math.atan2(vel.x, vel.z);
    }
    if (hanging && tree) targetYaw = this.hangYaw(tree, this.yawSpring.x);
    const yawError = wrapAngle(targetYaw - this.yawSpring.x);
    let omega: number;
    if (this.lookIdle < 1) {
      omega = 0;
    } else if (hanging) {
      // Beside the branch, the heading changes only when he moves to another one.
      omega = 2.2;
      this.recentring = false;
    } else if (climbing) {
      omega = 2.8;
      this.recentring = false;
    } else if (this.recentring) {
      omega = this.portrait > 0.02 ? 6 : 2.6;
      if (Math.abs(yawError) < 3 * DEG) this.recentring = false;
    } else if (coasting) {
      omega = 3.2;
    } else if (gliding) {
      // On a dragon the view comes round quickly, so that a turn is seen as soon as it is steered.
      omega = lerp(3.4, 5.6, this.rideView);
    } else {
      // Running back towards the camera must not swing it round, or "back" would chase itself.
      const moving = smoothstep(0.5, 6, horizontalSpeed);
      const aligned = clamp((Math.cos(yawError) + 0.3) / 1.3, 0, 1);
      // Dizzy, he weaves about in a steady view rather than swinging it with him.
      omega = 2.8 * moving * aligned * (player.dizzy > 0 ? 0.2 : 1);
      // Just off a branch or a trunk, the view keeps the heading it had until he runs.
      omega *= 1 - wPerch;
    }
    this.yawSpring.step(targetYaw, omega, dt, true);
    if (this.lookIdle >= 1) this.manualPitch = damp(this.manualPitch, 0, 2.5, dt);

    // Pull-up load: the pitch rate at speed near the bottom of a dive.
    let rawLoad = 0;
    if (dt > 0) {
      const pitchRate = wrapAngle(pose.pitch - this.prevPitch) / dt;
      this.prevPitch = pose.pitch;
      if (gliding && !coasting && pose.pitch < 12 * DEG) rawLoad = clamp(pitchRate * speed / 45, 0, 1) * smoothstep(16, 30, speed);
    }
    this.loadSpring.step(rawLoad, rawLoad > this.loadSpring.x ? 14 : 2.2, dt);
    this.load = clamp(this.loadSpring.x, 0, 1);

    // Focus: springy horizontally with velocity feed-forward so a fast glide does not stretch the view.
    // Under a branch it rests on the branch, so that the view stays still while he swings.
    let focusX = pose.pos.x;
    let focusY = pose.pos.y;
    let focusZ = pose.pos.z;
    let feedX = vel.x;
    let feedZ = vel.z;
    if (wHang > 0 && this.perch >= 0 && player.mode === 'hang') {
      focusX = lerp(focusX, this.branch.x, wHang);
      focusY = lerp(focusY, this.branch.y - HANG_DROP, wHang);
      focusZ = lerp(focusZ, this.branch.z, wHang);
    }
    if (wLoop > 0 && thrill < 1) {
      // Watched from the side, the loop is seen whole: the view follows the middle of it, not him.
      feedX *= 1 - wLoop * (1 - thrill);
      feedZ *= 1 - wLoop * (1 - thrill);
    }
    const feed = 2 / FOCUS_OMEGA;
    const focusOmega = FOCUS_OMEGA * (1 - 0.65 * wLoop * (1 - thrill));
    this.fx.step(focusX + feedX * feed, focusOmega, dt);
    this.fz.step(focusZ + feedZ * feed, focusOmega, dt);
    let lagX = this.fx.x - focusX;
    let lagZ = this.fz.x - focusZ;
    const lag = Math.hypot(lagX, lagZ);
    const maxLag = MAX_LAG + 4 * wLoop * (1 - thrill);
    if (lag > maxLag) {
      lagX *= maxLag / lag;
      lagZ *= maxLag / lag;
      this.fx.x = focusX + lagX;
      this.fz.x = focusZ + lagZ;
      this.fx.v = vel.x;
      this.fz.v = vel.z;
    }
    // Vertical has no feed-forward: leaving a ledge, the camera hangs above, then falls after him.
    // In a plunge it hangs a beat longer, then dives after him.
    const hangBeat = plunging ? 1 - smoothstep(0.25, 0.6, this.plungeHang) : 0;
    const omegaY = FOCUS_OMEGA_Y * (1 - 0.75 * hangBeat * thrill) * (1 - 0.6 * wLoop * (1 - thrill));
    this.fy.step(focusY, omegaY, dt);
    // On a trunk it trails him by more, so that it is never held at a limit when he stops.
    const maxAbove = 0.08 + 0.8 * thrill + 1.7 * thrill * wPlunge + 4 * wLoop * (1 - thrill) + 1.2 * wClimb;
    // Rising, it may trail a little even at Calm, which softens the jolt when a jump is cut short.
    const maxBelow = 0.3 + 0.23 * thrill + 4 * wLoop * (1 - thrill) + 1.2 * wClimb;
    // The spring may run a little past the limits; what is shown meets them softly, so that the
    // view never stops dead when he does.
    const lagY = this.fy.x - focusY;
    const slackAbove = maxAbove + LAG_SOFT;
    const slackBelow = maxBelow + LAG_SOFT;
    if (lagY > slackAbove || lagY < -slackBelow) {
      this.fy.x = focusY + clamp(lagY, -slackBelow, slackAbove);
      this.fy.v = vel.y;
    }
    const shownLag = softRange(this.fy.x - focusY, -maxBelow, maxAbove);

    this.punchTime += realDt;
    const punchY = -this.currentPunch() * Math.min(1, thrill / 0.6);
    const compress = this.load * thrill;

    this.portrait = damp(this.portrait, this.portraitTarget, 5, dt);
    this.rideView = damp(this.rideView, player.riding >= 0 ? 1 : 0, 3.75, dt);
    const normalBack = lerp(5.4, 9, speedT) * (1 - 0.22 * compress);
    const normalRise = lerp(2.2, 3.1, speedT);
    let back = lerp(normalBack, 9.5, this.rideView);
    let rise = lerp(normalRise, 3, this.rideView);
    // A plunge draws him closer, so he stays big while the wide view makes the ground rush up.
    back = lerp(back, 5, wPlunge * thrill);
    rise = lerp(rise, 1.9, wPlunge * thrill);
    // Beside a branch: near level and far enough to see the branch as well as him.
    back = lerp(back, 4.4, wHang);
    rise = lerp(rise, 0.45, wHang);
    // On a trunk: behind and a little below, looking up at him.
    back = lerp(back, 4.4, wClimb);
    rise = lerp(rise, -1.15, wClimb);
    // A loop at Calm is watched whole, from further off.
    back = lerp(back, 12, wLoop * (1 - thrill));
    rise = lerp(rise, 3.4, wLoop * (1 - thrill));
    const title = this.titleFrame(wHang);
    back = lerp(back, title.back, this.portrait);
    rise = lerp(rise, title.rise, this.portrait);
    const baseLift = lerp(HEAD, lerp(0.8, title.lift, this.portrait), wHang);
    const pitchForBoom = clamp(wrapAngle(pose.pitch), -1.3, 1.3);
    this.elevSpring.step(gliding && !coasting ? -pitchForBoom * 0.55 : coasting ? -pitchForBoom * 0.3 : 0, 4, dt);
    const lowest = lerp(-12 * DEG, -26 * DEG, wClimb);
    const elevation = clamp(Math.atan2(rise, back) + this.elevSpring.x * (1 - wPerch) + this.manualPitch, lowest, 72 * DEG);
    const reach = Math.hypot(back, rise);

    // A loop at Calm: off to one side. With thrill, the boom goes over the top with him instead.
    this.loopSide.step(looping || (coasting && this.coastLoop.x > 0.5) ? 1 : 0, 3, dt);
    const sideways = clamp(this.loopSide.x, 0, 1) * (1 - thrill) * LOOP_SIDE * this.trickSide;
    const yaw = wrapAngle(this.yawSpring.x + sideways);
    const forwardX = Math.sin(yaw);
    const forwardZ = Math.cos(yaw);
    const headX = this.fx.x;
    const headY = focusY + shownLag + baseLift + punchY;
    const headZ = this.fz.x;
    const cosE = Math.cos(elevation);
    let dirX = -forwardX * cosE;
    let dirY = Math.sin(elevation);
    let dirZ = -forwardZ * cosE;
    // Sinking at the bottom of a dive tilts the boom down rather than moving the focus.
    dirY -= 0.12 * compress;
    // Over the top of a loop with him: the boom turns about his right by a thrill-sized share of it.
    const loopTurn = this.loopAngle.x;
    let refUpX = 0;
    let refUpY = 1;
    let refUpZ = 0;
    if (loopTurn !== 0) {
      const c = Math.cos(loopTurn);
      const s = Math.sin(loopTurn);
      // Rotating about right = (-cos yaw, 0, sin yaw) in the plane of forward and up.
      const along = dirX * forwardX + dirZ * forwardZ;
      const upPart = dirY;
      const newAlong = along * c - upPart * s;
      const newUp = along * s + upPart * c;
      dirX = forwardX * newAlong;
      dirZ = forwardZ * newAlong;
      dirY = newUp;
      refUpX = -forwardX * s;
      refUpY = c;
      refUpZ = -forwardZ * s;
    }
    const dirLength = Math.hypot(dirX, dirY, dirZ);
    dirX /= dirLength;
    dirY /= dirLength;
    dirZ /= dirLength;

    // Sweep from the head out to the wanted spot: pull in at once, ease back out over about 0.25 s.
    const samples = Math.ceil(reach / 0.3);
    let allowed = reach;
    for (let i = 1; i <= samples; i += 1) {
      const t = (reach * i) / samples;
      if (blocked(world, headX + dirX * t, headY + dirY * t, headZ + dirZ * t)) {
        allowed = Math.max(MIN_DISTANCE, t - 0.35);
        break;
      }
    }
    if (this.distance < 0 || allowed < this.distance) this.distance = allowed;
    else this.distance = Math.min(reach, damp(this.distance, allowed, 12, dt));

    const pos = this.out.pos;
    pos.x = headX + dirX * this.distance;
    pos.y = headY + dirY * this.distance;
    pos.z = headZ + dirZ * this.distance;

    const ahead = lerp(1.5, 4, speedT) * (1 - wPerch) * (1 - wLoop * (1 - thrill));
    const target = this.out.target;
    // Climbing, he looks up the trunk and so does the view.
    const lookUp = 0.35 + 1.6 * wClimb - 0.35 * wHang + title.aim * this.portrait;
    const cosTurn = Math.cos(loopTurn);
    const sinTurn = Math.sin(loopTurn);
    target.x = headX + forwardX * cosTurn * ahead + refUpX * lookUp;
    target.y = headY + sinTurn * ahead + refUpY * lookUp;
    target.z = headZ + forwardZ * cosTurn * ahead + refUpZ * lookUp;
    if (title.side > 0 && this.portrait > 0) {
      // Right of the view is (-cos yaw, 0, sin yaw).
      target.x -= Math.cos(yaw) * title.side * this.portrait;
      target.z += Math.sin(yaw) * title.side * this.portrait;
    }

    // The coaster: the view rides the ribbon behind him, with the track's own up.
    if (wCoast > 0) this.coasterView(pose, player, world, thrill, dt);
    // Halfway between the two placements the view's eye and aim can meet at the top of a loop, so
    // through a loop it goes wholly one way: over with him from LOOP_OVER_THRILL, else from behind.
    const inLoop = clamp(this.coastLoop.x, 0, 1);
    const rideShare = wCoast * lerp(thrill, thrill >= LOOP_OVER_THRILL ? 1 : 0, inLoop);
    let upX = refUpX;
    let upY = refUpY;
    let upZ = refUpZ;
    let fovCoast = 0;
    if (rideShare > 0) {
      pos.x = lerp(pos.x, this.ridePos.x, rideShare);
      pos.y = lerp(pos.y, this.ridePos.y, rideShare);
      pos.z = lerp(pos.z, this.ridePos.z, rideShare);
      target.x = lerp(target.x, this.rideTarget.x, rideShare);
      target.y = lerp(target.y, this.rideTarget.y, rideShare);
      target.z = lerp(target.z, this.rideTarget.z, rideShare);
      upX = lerp(upX, this.rideUp.x, wCoast);
      upY = lerp(upY, this.rideUp.y, wCoast);
      upZ = lerp(upZ, this.rideUp.z, wCoast);
      fovCoast = wCoast;
    }

    // Never inside a trunk, a canopy, the ground or an island.
    this.keepClear(world, pos, wPerch, tree);
    for (let pass = 0; pass < 2; pass += 1) {
      const floor = world.terrainHeight(pos.x, pos.z) + FINAL_CLEARANCE;
      if (pos.y < floor) pos.y = floor;
      pos.y += islandPush(world, pos.x, pos.y, pos.z, FINAL_CLEARANCE);
    }

    let lookDirX = target.x - pos.x;
    let lookDirY = target.y - pos.y;
    let lookDirZ = target.z - pos.z;
    const lookLength = Math.hypot(lookDirX, lookDirY, lookDirZ) || 1;
    lookDirX /= lookLength;
    lookDirY /= lookLength;
    lookDirZ /= lookLength;

    // Shake: rotation only, trauma squared over smooth 18 Hz noise, capped below 3 degrees.
    this.shakeTime += realDt;
    this.trauma = Math.max(0, this.trauma - 1.5 * realDt);
    const amplitude = SHAKE_MAX * shake * this.trauma * this.trauma;

    // Up: the reference up made square to the view, then rolled.
    const rollTarget = this.rollFor(pose, player, thrill, gliding && !coasting, flipRoll);
    this.rollSpring.step(rollTarget, 9, dt);
    this.roll = thrill > 0 ? clamp(this.rollSpring.x, -70 * DEG, 70 * DEG) : 0;
    let dotUp = upX * lookDirX + upY * lookDirY + upZ * lookDirZ;
    let orthoX = upX - lookDirX * dotUp;
    let orthoY = upY - lookDirY * dotUp;
    let orthoZ = upZ - lookDirZ * dotUp;
    let orthoLength = Math.hypot(orthoX, orthoY, orthoZ);
    if (orthoLength < 1e-3) {
      // Looking straight along the up: fall back on the heading.
      orthoX = forwardX;
      orthoY = 0;
      orthoZ = forwardZ;
      dotUp = orthoX * lookDirX + orthoZ * lookDirZ;
      orthoX -= lookDirX * dotUp;
      orthoY -= lookDirY * dotUp;
      orthoZ -= lookDirZ * dotUp;
      orthoLength = Math.hypot(orthoX, orthoY, orthoZ) || 1;
    }
    orthoX /= orthoLength;
    orthoY /= orthoLength;
    orthoZ /= orthoLength;
    // Right = look x up.
    const rightX = lookDirY * orthoZ - lookDirZ * orthoY;
    const rightY = lookDirZ * orthoX - lookDirX * orthoZ;
    const rightZ = lookDirX * orthoY - lookDirY * orthoX;
    if (amplitude > 0) {
      let noiseYaw = valueNoise2(this.shakeTime * SHAKE_HZ, 0.5, 101);
      let noisePitch = valueNoise2(this.shakeTime * SHAKE_HZ, 7.5, 202);
      const noiseLength = Math.hypot(noiseYaw, noisePitch);
      if (noiseLength > 1) {
        noiseYaw /= noiseLength;
        noisePitch /= noiseLength;
      }
      const a = Math.tan(amplitude * noiseYaw);
      const b = Math.tan(amplitude * noisePitch);
      let x = lookDirX + rightX * a + orthoX * b;
      let y = lookDirY + rightY * a + orthoY * b;
      let z = lookDirZ + rightZ * a + orthoZ * b;
      const l = Math.hypot(x, y, z);
      x /= l;
      y /= l;
      z /= l;
      target.x = pos.x + x * lookLength;
      target.y = pos.y + y * lookLength;
      target.z = pos.z + z * lookLength;
    }
    const cosRoll = Math.cos(this.roll);
    const sinRoll = Math.sin(this.roll);
    this.out.up.x = orthoX * cosRoll + rightX * sinRoll;
    this.out.up.y = orthoY * cosRoll + rightY * sinRoll;
    this.out.up.z = orthoZ * cosRoll + rightZ * sinRoll;
    this.out.roll = this.roll;

    let fovTarget = 60 + 32 * thrill * smoothstep(11, 42, speed);
    // A plunge opens the view as he dives.
    fovTarget += 5 * thrill * wPlunge * (1 - hangBeat);
    fovTarget = lerp(fovTarget, this.coastFov.x, fovCoast);
    fovTarget = Math.min(FOV_MAX, fovTarget);
    this.fov = damp(this.fov, fovTarget, fovTarget > this.fov ? 6 : 1.3, dt);
    this.out.fov = this.fov;
    return this.out;
  }

  /** The perpendicular to the branch nearest the heading the view already has. */
  private hangYaw(tree: SceneryTree, current: number): number {
    const along = Math.atan2(tree.branch.dirX, tree.branch.dirZ);
    const a = wrapAngle(along + Math.PI / 2);
    const b = wrapAngle(along - Math.PI / 2);
    return Math.abs(wrapAngle(a - current)) <= Math.abs(wrapAngle(b - current)) ? a : b;
  }

  /** The point on the branch his pendulum hangs from. */
  private hangPoint(pose: ChasePose, tree: SceneryTree, out: Vec3): void {
    const swing = pose.swing ?? 0;
    const rightX = -tree.branch.dirZ;
    const rightZ = tree.branch.dirX;
    const sideways = Math.sin(swing) * HANG_DROP;
    out.x = pose.pos.x - rightX * sideways;
    out.y = pose.pos.y + Math.cos(swing) * HANG_DROP;
    out.z = pose.pos.z - rightZ * sideways;
  }

  /**
   * The title over the hanging sloth. A wide screen has the logo above and the play button to
   * the right; an upright phone has the logo above and the button below. Either way he and his
   * branch sit in the clear middle, the branch just under the logo.
   */
  private titleFrame(wHang: number): { back: number; rise: number; lift: number; aim: number; side: number } {
    if (wHang <= 0) return { back: 3.3, rise: 0.35, lift: HEAD, aim: 0, side: 0 };
    const upright = smoothstep(1.1, 0.6, this.aspect);
    const back = lerp(lerp(3.3, 3.1, wHang), 3.5, upright * wHang);
    const rise = lerp(0.35, -0.35, wHang);
    // Look a little above him, so the branch sits higher than the middle of the picture.
    // On a wide screen the play button is on the right, so he hangs a little left of the middle.
    return { back, rise, lift: lerp(HEAD, 0.95, wHang), aim: lerp(0.15, 0.05, upright) * wHang, side: 0.75 * (1 - upright) * wHang };
  }

  private rollFor(pose: ChasePose, player: PlayerState, thrill: number, gliding: boolean, flipRoll: number): number {
    let target = gliding ? clamp(pose.bank * (28 / 50), -28 * DEG, 28 * DEG) * thrill : 0;
    if (this.trick === 'roll' && flipRoll !== 0) {
      // Tips a third of the way with him, then swings back as he comes round.
      target += thrill * ROLL_TIP * Math.sin(flipRoll / 2);
    } else if (this.trick === 'plunge' && flipRoll !== 0) {
      target += thrill * 0.35 * Math.sin(flipRoll / 4);
    }
    void player;
    return target;
  }

  /** Where the coaster view wants to be: on the ribbon behind him, floating at crests, squeezed in loops. */
  private coasterView(pose: ChasePose, player: PlayerState, world: World, thrill: number, dt: number): void {
    const coaster = world.coaster;
    const s = (pose.coasting ?? player.coasting) >= 0 ? (pose.coasting ?? player.coasting) : this.lastCoasting;
    if (s < 0) return;
    this.lastCoasting = s;
    const speed = clamp(this.speed, 0, 60);
    // How the track bends here: the seat pushes up (loop) or lets go (hills).
    coaster.sample(Math.max(0, s - 3), this.probe);
    const pitchBefore = this.probe.pitch;
    coaster.sample(Math.min(coaster.length, s + 3), this.probe);
    const curvature = (this.probe.pitch - pitchBefore) / 6;
    coaster.sample(s, this.sample);
    const cosPitch = Math.cos(this.sample.pitch);
    const load = clamp((speed * speed * curvature) / 9.8 + cosPitch, -2, 6);
    // A crest: slow, with a long steep fall just ahead.
    let dropAhead = 0;
    for (let k = 1; k <= 8; k += 1) {
      coaster.sample(Math.min(coaster.length, s + k * 5), this.probe);
      dropAhead = Math.max(dropAhead, smoothstep(-0.5, -1.05, this.probe.pitch) * (1 - k / 11));
    }
    const crest = dropAhead * smoothstep(19, 13.5, speed);
    // Inside a loop he is upside down for a while.
    // Looked for early, from the climb into it, so that the view has settled by the top.
    const upsideDown = smoothstep(0.75, 0.1, Math.cos(this.sample.pitch) * Math.cos(this.sample.roll));
    this.crest.step(crest, 2.2, dt);
    this.floatUp.step(clamp(1 - load, 0, 1.2), 3, dt);
    this.squeeze.step(clamp((load - 1.2) / 4, 0, 1), 3, dt);
    this.coastLoop.step(upsideDown, 5, dt);
    const c = clamp(this.crest.x, 0, 1);
    const climbing = smoothstep(0.15, 0.45, this.sample.pitch) * smoothstep(19, 14, speed);
    // Close and quiet up the lift; hanging back and high at the crest; close behind after the drop.
    const backWanted = 4.4 - 1.1 * climbing + 6.5 * c - 1.2 * this.squeeze.x;
    const riseWanted = 1.25 - 0.3 * climbing + 3.4 * c + 1.4 * this.floatUp.x - 0.5 * this.squeeze.x;
    // It lets him go first, then follows fast.
    this.coastBack.step(backWanted, c > 0.05 ? 1.6 : 2.4, dt);
    this.coastRise.step(riseWanted, 2.6, dt);
    const backward = clamp(this.coastBack.x, 2.2, 14);
    coaster.sample(Math.max(0, s - backward), this.probe);
    trackFrame(this.probe, 1, this.trackUp, this.trackForward);
    const rise = clamp(this.coastRise.x, 0.6, 6);
    this.ridePos.x = this.probe.pos.x + this.trackUp.x * rise;
    this.ridePos.y = this.probe.pos.y + this.trackUp.y * rise;
    this.ridePos.z = this.probe.pos.z + this.trackUp.z * rise;
    // The thrill-sized share of the track's up at the view's own place on it.
    trackFrame(this.probe, thrill, this.rideUp, this.trackForward);
    // Ahead of him along the ribbon; at a crest, down the whole drop.
    coaster.sample(s, this.sample);
    trackFrame(this.sample, 1, this.trackUp, this.trackForward);
    const ahead = 5 + 3 * smoothstep(20, 45, speed);
    this.rideTarget.x = this.sample.pos.x + this.trackForward.x * ahead + this.trackUp.x * 0.5;
    this.rideTarget.y = this.sample.pos.y + this.trackForward.y * ahead + this.trackUp.y * 0.5;
    this.rideTarget.z = this.sample.pos.z + this.trackForward.z * ahead + this.trackUp.z * 0.5;
    if (c > 0) {
      coaster.sample(Math.min(coaster.length, s + 34), this.probe);
      this.rideTarget.x = lerp(this.rideTarget.x, this.probe.pos.x, c * CREST_AIM);
      this.rideTarget.y = lerp(this.rideTarget.y, this.probe.pos.y, c * CREST_AIM);
      this.rideTarget.z = lerp(this.rideTarget.z, this.probe.pos.z, c * CREST_AIM);
    }
    // Wider with speed, to 100 at the bottom of the first drop at full thrill; narrower when squeezed.
    const wide = 60 + 40 * thrill * smoothstep(14, 44, speed) - 8 * thrill * this.squeeze.x + 6 * thrill * c;
    this.coastFov.step(wide, 4, dt);
  }

  /** Pushes the camera out of trunks near it and down out of the canopy of the tree he is on. */
  private keepClear(world: World, pos: Vec3, wPerch: number, perched: SceneryTree | undefined): void {
    const trunk = this.trunkScratch;
    for (const tree of world.trees) {
      const dx = pos.x - tree.x;
      const dz = pos.z - tree.z;
      if (Math.abs(dx) > 14 || Math.abs(dz) > 14) continue;
      if (pos.y > tree.y + tree.trunkHeight * 1.6 + 2 || pos.y < tree.y - 1) continue;
      // The drawn trunks, which lean and bow away from the simulation's upright one.
      const count = trunkCount(tree);
      for (let i = 0; i < count; i += 1) {
        trunkAt(tree, pos.y, trunk, i);
        if (trunk.radius < 0) continue;
        const clear = Math.max(trunk.radius, i === 0 ? tree.trunkRadius : 0) + 0.55;
        const ox = pos.x - trunk.x;
        const oz = pos.z - trunk.z;
        const d = Math.hypot(ox, oz);
        if (d >= clear + CLEAR_SOFT) continue;
        if (d < 1e-4) {
          pos.x = trunk.x + clear;
          continue;
        }
        const out = softFloor(d, clear) / d;
        pos.x = trunk.x + ox * out;
        pos.z = trunk.z + oz * out;
      }
      // The branch, as a rod from the trunk to a little past its twiggy tip.
      const { dirX, dirZ, length, y } = tree.branch;
      const along = clamp(dx * dirX + dz * dirZ, 0, length + 0.5);
      const sideX = dx - dirX * along;
      const sideZ = dz - dirZ * along;
      const sideY = pos.y - y;
      const d = Math.hypot(sideX, sideY, sideZ);
      // Wider round the tuft of leaves at the tip.
      const clear = 0.75 + 0.4 * smoothstep(length - 0.6, length, along);
      if (d < clear + CLEAR_SOFT && d > 1e-4) {
        const push = softFloor(d, clear) / d;
        pos.x = tree.x + dirX * along + sideX * push;
        pos.y = y + sideY * push;
        pos.z = tree.z + dirZ * along + sideZ * push;
      }
    }
    if (perched && wPerch > 0) {
      const ceiling = canopyCeiling(perched, pos.x, pos.z);
      if (pos.y > ceiling - CLEAR_SOFT) pos.y = lerp(pos.y, -softFloor(-pos.y, -ceiling), wPerch);
    }
  }
  private readonly trunkScratch = { x: 0, z: 0, radius: 0 };

  private currentPunch(): number {
    const t = this.punchTime;
    if (t >= 1.2) return 0;
    const envelope = t < 0.05 ? smoothstep(0, 0.05, t) : Math.exp(-(t - 0.05) / 0.14);
    return this.punchAmp * envelope;
  }
}
