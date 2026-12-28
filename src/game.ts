import { Texture, Vector3, type Material, type Object3D } from 'three';
import { createAudio, type GameAudio } from './audio';
import { ChaseCamera, type PunchKind } from './camera/chase';
import { FixedClock } from './core/clock';
import { clamp, lerp, wrapAngle } from './core/math';
import type { Settings, SettingsStore } from './core/settings';
import { createHaptics, type HapticKind, type Haptics, type HapticsNavigator } from './haptics';
import { Input } from './input/input';
import { createFx } from './render/fx';
import { createDucks } from './render/fx/ducks';
import { createFriends } from './render/friends';
import { FriendPoses } from './render/friends/poses';
import { updatePlaceHint, type DragonHint, type PlaceHint } from './ui/hints';
import { createSloth } from './render/sloth';
import { createToysView } from './render/toys';
import { createStage, type Stage } from './render/stage';
import { createWorldViews } from './render/world';
import type { FrameContext, Pose, Tier, View } from './render/view';
import { MOUNT_RANGE } from './sim/friends';
import { createSim } from './sim/sim';
import { createWorld } from './sim/world';
import type { InputFrame, PlayerState, Sim, SimEvent, TargetState, Vec3, World } from './sim/types';
import { TAP_HIGH, TAP_LOW } from './sim/tricks';

/** Every visual layer. Effects come last: they read where the stick is this frame. */
function createViews(world: World, sim: Sim, tier: Tier): View[] {
  // Friends first: a ridden dragon carries the saddle that the sloth sits on.
  const friends = createFriends(sim.friends, tier);
  const sloth = createSloth(friends);
  return [
    ...createWorldViews(world, tier), friends, createToysView(sim.toys, tier), sloth,
    createFx(world, sloth, tier, friends.mouth), createDucks(sloth, tier),
  ];
}

/** Uploads scene textures and compiles hidden as well as visible material variants. */
export async function warmScene(stage: Stage): Promise<void> {
  const textures = new Set<Texture>();
  const hidden: Array<{ object: Object3D; visible: boolean }> = [];
  const inspect = (value: unknown): void => {
    if (value instanceof Texture) textures.add(value);
    else if (Array.isArray(value)) for (const item of value) if (item instanceof Texture) textures.add(item);
  };
  stage.scene.traverse(object => {
    if (!object.visible) {
      hidden.push({ object, visible: false });
      object.visible = true;
    }
    const source = object as Object3D & { material?: Material | Material[] };
    const materials = source.material ? (Array.isArray(source.material) ? source.material : [source.material]) : [];
    for (const material of materials) {
      for (const value of Object.values(material)) inspect(value);
      inspect(material.userData.warmTextures);
      const uniforms = (material as Material & { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (uniforms) for (const uniform of Object.values(uniforms)) inspect(uniform.value);
    }
  });
  for (const texture of textures) stage.renderer.initTexture(texture);
  let compilation: Promise<unknown>;
  try {
    compilation = stage.renderer.compileAsync(stage.scene, stage.camera);
  } finally {
    for (const entry of hidden) entry.object.visible = entry.visible;
  }
  await compilation;
}

// ---------------------------------------------------------------------------------------------
// Small observable, so the interface can render pause and attract state without polling.

export interface Observable<T> {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;
}

export interface WritableObservable<T> extends Observable<T> {
  set(value: T): void;
}

export function createObservable<T>(initial: T): WritableObservable<T> {
  let value = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get: () => value,
    set(next: T): void {
      value = next;
      for (const listener of [...listeners]) listener(value);
    },
    subscribe(listener: (value: T) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type PauseReason = 'user' | 'blur' | 'hidden' | 'context';

export interface GameState {
  /** 'attract' until start(): the world is live and the camera orbits, but input is ignored. */
  mode: 'attract' | 'playing';
  paused: boolean;
  reason: PauseReason | null;
  /** True between WebGL context loss and restore. After restore the game stays paused until resumed. */
  contextLost: boolean;
}

// ---------------------------------------------------------------------------------------------
// Hit-stop: 45 ms contact, 70 ms on a break, 90 ms for a slam or a gong lighting.
// Holding whack, a repeat contact within 1 s of the last gets 20 ms so a long chain stays fluid.

export const HIT_STOP = { hit: 0.045, broke: 0.07, big: 0.09, repeat: 0.02, repeatWindow: 1 } as const;

export class HitStopTracker {
  private lastContact = -Infinity;
  private heldSinceContact = false;

  /** Seconds of hit-stop the events of one step call for, regardless of the setting. */
  evaluate(events: readonly SimEvent[], whackHeld: boolean, now: number): number {
    if (!whackHeld) this.heldSinceContact = false;
    let slam = 0;
    let contact = 0;
    let milestone = false;
    let touched = false;
    for (const event of events) {
      if (event.type === 'slam') slam = HIT_STOP.big;
      else if (event.type === 'hit') {
        touched = true;
        contact = Math.max(contact, event.kind === 'gong' ? HIT_STOP.big : event.broke ? HIT_STOP.broke : HIT_STOP.hit);
      } else if (event.type === 'gong') {
        touched = true;
        contact = Math.max(contact, HIT_STOP.big);
        if (event.firstTime) milestone = true;
      }
    }
    if (!touched) return slam;
    const repeat = this.heldSinceContact && whackHeld && now - this.lastContact <= HIT_STOP.repeatWindow;
    this.lastContact = now;
    this.heldSinceContact = whackHeld;
    return Math.max(slam, repeat && !milestone ? HIT_STOP.repeat : contact);
  }

  reset(): void {
    this.lastContact = -Infinity;
    this.heldSinceContact = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Adaptive resolution: p95 of the last 120 frames over 18 ms for 2 s drops 0.1;
// under 13 ms for 10 s climbs back 0.05.

function selectKth(values: Float32Array, length: number, kth: number): number {
  let left = 0;
  let right = length - 1;
  while (left < right) {
    const pivot = values[(left + right) >> 1]!;
    let i = left;
    let j = right;
    while (i <= j) {
      while (values[i]! < pivot) i += 1;
      while (values[j]! > pivot) j -= 1;
      if (i <= j) {
        const value = values[i]!;
        values[i] = values[j]!;
        values[j] = value;
        i += 1;
        j -= 1;
      }
    }
    if (kth <= j) right = j;
    else if (kth >= i) left = i;
    else break;
  }
  return values[kth]!;
}

export class AdaptiveResolution {
  scale = 1;
  private readonly times = new Float32Array(120);
  private readonly sorted = new Float32Array(120);
  private count = 0;
  private index = 0;
  private over = 0;
  private under = 0;
  private ignoreSeconds = 0;
  private sessionSeconds = 0;
  private ceiling = 1;
  private lastStepUpAt = Number.NEGATIVE_INFINITY;
  private lastStepUpFrom = 1;
  /** Frame time when the current run of steps down began, to tell whether fewer pixels help. */
  private slowP95 = 0;
  private cachedP95 = 0;
  private percentileSeconds = 0;
  private frozen = false;

  constructor(readonly minScale = 0.5) {}

  /** Clears frame history without changing the chosen scale or session ceiling. */
  clear(): void {
    this.restart();
    this.ignoreSeconds = 0;
  }

  /** Clears history and excludes the first second of timings after a resume. */
  resume(): void {
    this.restart();
    this.ignoreSeconds = 1;
  }

  /** Returns true when the scale changed. */
  sample(frameMs: number): boolean {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return false;
    // A long gap is a stall or a background tab, not a slow renderer.
    if (frameMs > 250) return false;
    const seconds = frameMs / 1000;
    this.sessionSeconds += seconds;
    if (this.ignoreSeconds > 0) {
      this.ignoreSeconds = Math.max(0, this.ignoreSeconds - seconds);
      return false;
    }
    this.times[this.index] = frameMs;
    this.index = (this.index + 1) % this.times.length;
    this.count = Math.min(this.times.length, this.count + 1);
    if (this.count < 30) return false;
    this.percentileSeconds += seconds;
    if (this.cachedP95 === 0 || this.percentileSeconds >= 0.25) {
      this.cachedP95 = this.p95();
      this.percentileSeconds = 0;
    }
    const p95 = this.cachedP95;
    this.over = p95 > 18 ? this.over + seconds : 0;
    // 17.4 lets a 60 Hz screen, which never reports less than 16.7, recover as well.
    this.under = p95 < 17.4 ? this.under + seconds : 0;
    if (this.frozen) return false;
    if (this.over >= 2 && this.scale > this.minScale + 1e-6) {
      if (this.slowP95 === 0) this.slowP95 = p95;
      else if (this.scale <= 0.7 + 1e-6 && p95 > this.slowP95 * 0.9) {
        // Fewer pixels bought nothing: the browser caps the rate (low power mode), or the CPU is
        // the limit. Give the sharp picture back and stop trying.
        this.frozen = true;
        this.scale = this.ceiling;
        this.restart();
        return true;
      }
      if (this.sessionSeconds - this.lastStepUpAt <= 20) {
        this.ceiling = Math.min(this.ceiling, this.lastStepUpFrom);
        this.lastStepUpAt = Number.NEGATIVE_INFINITY;
      }
      this.scale = Math.max(this.minScale, Math.round((this.scale - 0.1) * 100) / 100);
      this.restart();
      return true;
    }
    if (this.under >= 10) this.slowP95 = 0;
    if (this.under >= (p95 < 13 ? 10 : 20) && this.scale < this.ceiling - 1e-6) {
      const from = this.scale;
      this.scale = Math.min(this.ceiling, Math.round((this.scale + 0.05) * 100) / 100);
      this.lastStepUpFrom = from;
      this.lastStepUpAt = this.sessionSeconds;
      this.restart();
      return true;
    }
    return false;
  }

  p95(): number {
    if (this.count === 0) return 0;
    for (let i = 0; i < this.count; i += 1) this.sorted[i] = this.times[i]!;
    return selectKth(this.sorted, this.count, Math.min(this.count - 1, Math.floor(this.count * 0.95)));
  }

  private restart(): void {
    this.count = 0;
    this.index = 0;
    this.over = 0;
    this.under = 0;
    this.cachedP95 = 0;
    this.percentileSeconds = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Pose interpolation between the last two simulation steps.

export function copyPose(player: PlayerState, out: Pose): Pose {
  out.pos.x = player.pos.x;
  out.pos.y = player.pos.y;
  out.pos.z = player.pos.z;
  out.yaw = player.yaw;
  out.pitch = player.pitch;
  out.bank = player.bank;
  out.flipPitch = player.flipPitch;
  out.flipRoll = player.flipRoll;
  out.swing = player.swing;
  out.coasting = player.coasting;
  return out;
}

function copyPoseFrom(source: Pose, out: Pose): Pose {
  out.pos.x = source.pos.x;
  out.pos.y = source.pos.y;
  out.pos.z = source.pos.z;
  out.yaw = source.yaw;
  out.pitch = source.pitch;
  out.bank = source.bank;
  out.flipPitch = source.flipPitch ?? 0;
  out.flipRoll = source.flipRoll ?? 0;
  out.swing = source.swing ?? 0;
  out.coasting = source.coasting ?? -1;
  return out;
}

/** Angles take the shortest way round. */
export function interpolatePose(a: Pose, b: Pose, alpha: number, out: Pose): Pose {
  const t = clamp(alpha, 0, 1);
  out.pos.x = lerp(a.pos.x, b.pos.x, t);
  out.pos.y = lerp(a.pos.y, b.pos.y, t);
  out.pos.z = lerp(a.pos.z, b.pos.z, t);
  out.yaw = wrapAngle(a.yaw + wrapAngle(b.yaw - a.yaw) * t);
  out.pitch = a.pitch + wrapAngle(b.pitch - a.pitch) * t;
  out.bank = a.bank + wrapAngle(b.bank - a.bank) * t;
  // Flips are unbounded and drop by whole turns, so they too go the short way.
  const flipPitch = a.flipPitch ?? 0;
  const flipRoll = a.flipRoll ?? 0;
  out.flipPitch = flipPitch + wrapAngle((b.flipPitch ?? 0) - flipPitch) * t;
  out.flipRoll = flipRoll + wrapAngle((b.flipRoll ?? 0) - flipRoll) * t;
  out.swing = lerp(a.swing ?? 0, b.swing ?? 0, t);
  const coastA = a.coasting ?? -1;
  const coastB = b.coasting ?? -1;
  out.coasting = coastA < 0 || coastB < 0 || Math.abs(coastB - coastA) > 5 ? coastB : lerp(coastA, coastB, t);
  return out;
}

function makePose(): Pose {
  return { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, flipPitch: 0, flipRoll: 0, swing: 0, coasting: -1 };
}

function makeFrame(): InputFrame {
  return { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };
}

/** Which way an axis is pushed, as a double tap judges it: pressed past one mark, let go below another. */
function pushed(value: number, last: number): number {
  if (Math.abs(value) > TAP_HIGH) return Math.sign(value);
  return Math.abs(value) >= TAP_LOW && Math.sign(value) === last ? last : 0;
}

const MOST_MOVES = 8;

/**
 * Presses and releases of a direction that no step has seen yet. Frames pass without a step while a
 * hit holds the game still, and on fast screens, and a tap made then must still count towards a trick.
 */
class PendingMoves {
  private readonly queue: { x: number; y: number }[] = [];
  private lastX = 0;
  private lastY = 0;

  note(x: number, y: number): void {
    const nowX = pushed(x, this.lastX);
    const nowY = pushed(y, this.lastY);
    if (nowX === this.lastX && nowY === this.lastY) return;
    this.lastX = nowX;
    this.lastY = nowY;
    if (this.queue.length >= MOST_MOVES) this.queue.pop();
    this.queue.push({ x, y });
  }

  /** Gives the next step the oldest change still to be shown. The newest is what is held now, so that stands as it is. */
  take(input: InputFrame): void {
    const next = this.queue.shift();
    if (!next || this.queue.length === 0) return;
    input.moveX = next.x;
    input.moveY = next.y;
  }

  reset(): void {
    this.queue.length = 0;
    this.lastX = 0;
    this.lastY = 0;
  }
}

const HAPTIC_RANK: Readonly<Record<HapticKind, number>> = {
  pop: 1, trick: 2, toy: 3, clonk: 4, bop: 5, hit: 6, bounce: 7, break: 8,
  bonk: 9, fire: 10, mount: 11, coaster: 12, gong: 13, slam: 14,
};

// ---------------------------------------------------------------------------------------------
// The DOM-free heart of the loop: clock, steps, hit-stop, interpolation, attract mode.

export class GameCore {
  readonly clock = new FixedClock(1 / 60, 5);
  readonly pose = makePose();
  readonly friends: FriendPoses;
  /** Events from this frame's steps, oldest first. */
  readonly events: SimEvent[] = [];
  /** Visual step: zero during hit-stop. */
  dt = 0;
  /** Real elapsed time, capped at 0.1 s. Keeps debris and squash moving through hit-stop. */
  realDt = 0;
  /** Sum of visual steps. */
  time = 0;
  /** Steps run in the last frame. */
  steps = 0;
  /** Strongest new contact this frame, for haptics; null when none. At most one per swing. */
  contact: HapticKind | null = null;
  private started = false;
  private readonly prev = makePose();
  private readonly curr = makePose();
  private readonly neutral = makeFrame();
  private readonly stepInput = makeFrame();
  private readonly hitStop = new HitStopTracker();
  private readonly stepEvents: SimEvent[] = [];
  private hitStopLeft = 0;
  /** How far the drawn moment lies between the last two steps. */
  alpha = 0;
  private simTime = 0;
  private pendingJump = false;
  private pendingWhack = false;
  private readonly moves = new PendingMoves();
  private swing = 0;
  private lastSwingTime = -1;
  private stoppedSwing = -1;

  constructor(readonly sim: Sim, private readonly settings: () => Readonly<Settings>) {
    this.friends = new FriendPoses(sim.friends);
    this.snap();
  }

  get isStarted(): boolean { return this.started; }
  get frozen(): boolean { return this.hitStopLeft > 0; }

  start(): void { this.started = true; }

  /** After a pause or teleport: no catch-up, no stale presses, no interpolation across the jump. */
  resetClock(): void {
    this.clock.reset();
    this.hitStopLeft = 0;
    this.pendingJump = false;
    this.pendingWhack = false;
    this.moves.reset();
    this.alpha = 0;
  }

  snap(): void {
    copyPose(this.sim.player, this.prev);
    copyPose(this.sim.player, this.curr);
    copyPose(this.sim.player, this.pose);
    this.friends.capture();
    this.friends.interpolate(1);
    this.alpha = 0;
  }

  frame(realDt: number, input: InputFrame, cameraYaw: number): void {
    const elapsed = Number.isFinite(realDt) && realDt > 0 ? realDt : 0;
    this.events.length = 0;
    this.contact = null;
    const wasFrozen = this.hitStopLeft > 0;
    this.hitStopLeft = Math.max(0, this.hitStopLeft - elapsed);
    this.realDt = Math.min(elapsed, 0.1);
    this.dt = wasFrozen ? 0 : this.realDt;
    this.time += this.dt;

    const source = this.started ? input : this.neutral;
    // A press shorter than a frame must survive frames with no step (high refresh rates, hit-stop).
    if (source.jump) this.pendingJump = true;
    if (source.whack) this.pendingWhack = true;
    this.moves.note(source.moveX, source.moveY);

    const advance = this.clock.advance(elapsed);
    this.steps = 0;
    for (let i = 0; i < advance.steps; i += 1) {
      this.runStep(source, cameraYaw);
      this.steps += 1;
      // Hit-stop starts now; the rest of this frame's steps are dropped rather than run frozen.
      if (this.hitStopLeft > 0) break;
    }
    this.alpha = advance.alpha;
    interpolatePose(this.prev, this.curr, this.alpha, this.pose);
    this.friends.interpolate(this.alpha);
  }

  /** One fixed step outside the clock, for the debug hook and scripted scenes. No hit-stop. */
  manualStep(input: InputFrame, cameraYaw: number): void {
    this.events.length = 0;
    this.contact = null;
    this.realDt = this.clock.step;
    this.dt = this.clock.step;
    this.time += this.dt;
    const source = this.started ? input : this.neutral;
    if (source.jump) this.pendingJump = true;
    if (source.whack) this.pendingWhack = true;
    this.moves.note(source.moveX, source.moveY);
    this.runStep(source, cameraYaw, false);
    this.steps = 1;
    this.alpha = 1;
    copyPose(this.sim.player, this.pose);
    this.friends.interpolate(1);
  }

  private runStep(source: InputFrame, cameraYaw: number, allowHitStop = true): void {
    const input = this.stepInput;
    input.moveX = source.moveX;
    input.moveY = source.moveY;
    this.moves.take(input);
    input.lookX = source.lookX;
    input.lookY = source.lookY;
    input.jump = source.jump || this.pendingJump;
    input.whack = source.whack || this.pendingWhack;
    this.pendingJump = false;
    this.pendingWhack = false;

    copyPose(this.sim.player, this.prev);
    this.friends.capture();
    this.sim.step(input, cameraYaw, this.clock.step);
    this.simTime += this.clock.step;
    copyPose(this.sim.player, this.curr);

    const swingTime = this.sim.player.swingTime;
    if (swingTime >= 0 && (this.lastSwingTime < 0 || swingTime < this.lastSwingTime)) this.swing += 1;
    this.lastSwingTime = swingTime;

    const drained = this.sim.drainEvents();
    this.stepEvents.length = 0;
    for (const event of drained) {
      this.events.push(event);
      this.stepEvents.push(event);
    }
    if (this.stepEvents.length === 0) return;

    const seconds = this.hitStop.evaluate(this.stepEvents, input.whack, this.simTime);
    let kind: HapticKind | null = null;
    let independent = false;
    for (const event of this.stepEvents) {
      let next: HapticKind | null = null;
      if (event.type === 'slam') { next = 'slam'; independent = true; }
      else if (event.type === 'gong') next = 'gong';
      else if (event.type === 'hit') next = event.broke ? 'break' : 'hit';
      else if (event.type === 'clonk') next = 'clonk';
      else if (event.type === 'bonk') { next = 'bonk'; independent = true; }
      else if (event.type === 'fire') { next = 'fire'; independent = true; }
      else if (event.type === 'trick') { next = 'trick'; independent = true; }
      else if (event.type === 'coaster' && event.action === 'drop') { next = 'coaster'; independent = true; }
      else if (event.type === 'toy') {
        if (event.action === 'pop') { next = 'pop'; independent = true; }
        else if (event.action === 'bounce') { next = 'bounce'; independent = true; }
        else if (event.action === 'whack' || event.action === 'fire') next = 'toy';
      }
      else if (event.type === 'friend') {
        if (event.action === 'bop') next = 'bop';
        else if (event.action === 'bounce') { next = 'bounce'; independent = true; }
        else if (event.action === 'mount') { next = 'mount'; independent = true; }
      }
      if (next && (!kind || HAPTIC_RANK[next] > HAPTIC_RANK[kind])) kind = next;
    }
    // Stick contacts count once per swing. Movement, fire and slam are moments of their own.
    const newSwing = this.swing !== this.stoppedSwing;
    if (kind && (independent || newSwing)) {
      if (!independent) this.stoppedSwing = this.swing;
      if (!this.contact || HAPTIC_RANK[kind] > HAPTIC_RANK[this.contact]) this.contact = kind;
      if (allowHitStop && seconds > 0 && this.settings().hitStop) {
        // Hold the contact pose exactly: drop the part-step remainder so nothing snaps back after the freeze.
        this.clock.reset();
        this.clock.freeze(Math.max(this.hitStopLeft, seconds));
        this.hitStopLeft = Math.max(this.hitStopLeft, seconds);
        copyPoseFrom(this.curr, this.prev);
        this.friends.capture();
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The browser game.

export interface GameOptions {
  /** Input root; the canvas is created inside it. */
  surface: HTMLElement;
  settings: SettingsStore;
  isTouch: boolean;
  debug?: boolean;
  /** Called if the game breaks at runtime, so the page can show the friendly fallback. */
  onFatal?: (error: unknown) => void;
}

/** Called after every presented frame with that frame's events and real elapsed time. */
export type FrameListener = (events: readonly SimEvent[], dt: number) => void;

/** CSS pixels from the top left of the surface; visible is false behind the camera or off screen. */
export interface ScreenPoint { x: number; y: number; visible: boolean }

export interface Game {
  readonly state: Observable<GameState>;
  readonly settings: SettingsStore;
  readonly input: Input;
  readonly audio: GameAudio;
  readonly haptics: Haptics;
  readonly sim: Sim;
  readonly isTouch: boolean;
  /** The controls the last frame was run with, for picture hints. Read only. */
  readonly controls: Readonly<InputFrame>;
  /** Leave attract mode. Safe to call inside the first gesture: that same press already counts. */
  start(): void;
  pause(reason?: PauseReason): void;
  resume(): void;
  /** For the interface: read-only view of each frame, after it has been drawn. */
  onFrame(listener: FrameListener): () => void;
  projectToScreen(pos: Vec3, out: ScreenPoint): ScreenPoint;
  dispose(): void;
}

export interface DebugHooks {
  sim: Sim;
  /** Replace live input with a scripted frame; null hands control back. */
  input(frame: Partial<InputFrame> | null): void;
  /** y null puts him on the terrain below. */
  teleport(x: number, y: number | null, z: number, yaw: number): void;
  /** Runs n fixed steps synchronously and renders once. Live stepping stops until resume(). */
  step(n: number): void;
  start(): void;
  pause(): void;
  resume(): void;
  stats(): Record<string, number | string | boolean>;
  /** Calls back with each step's events; returns a function that stops it. */
  listen(listener: FrameListener): () => void;
  /** Dev pictures: puts the camera somewhere else until called with null. Offsets are from him. */
  film(shot: { from: Vec3; at: Vec3; fov?: number; relative?: boolean } | null): void;
  /** Where a world point is on the screen, CSS pixels. */
  project(x: number, y: number, z: number): ScreenPoint;
  /** The chase camera's last output, for dev measurements. */
  view(): { pos: Vec3; target: Vec3; up: Vec3; fov: number };
}

/** The title camera sways gently in front of him: radians either side, and cycles in radians a second. */
const ATTRACT_SWAY = 0.3;
const ATTRACT_RATE = 0.35;

export function detectTouch(win: Window): boolean {
  const coarse = win.matchMedia?.('(pointer: coarse)').matches ?? false;
  const fine = win.matchMedia?.('(pointer: fine)').matches ?? false;
  return coarse || ((win.navigator.maxTouchPoints ?? 0) > 0 && !fine);
}

export function createGame(options: GameOptions): Game {
  const { surface, settings: store, isTouch } = options;
  const canvas = document.createElement('canvas');
  canvas.className = 'game-canvas';
  canvas.setAttribute('aria-label', 'Slugger Sloth');
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  surface.prepend(canvas);

  let stage: Stage;
  try {
    stage = createStage(canvas, { tier: isTouch ? 'low' : 'high', isTouch, devicePixelRatio: window.devicePixelRatio || 1 });
  } catch (error) {
    canvas.remove();
    throw error;
  }

  const world = createWorld();
  const sim = createSim(world, { hanging: true });
  let settings: Readonly<Settings> = store.get();
  const core = new GameCore(sim, () => settings);
  const chase = new ChaseCamera();
  const input = new Input(surface, { isTouch });
  const audio = createAudio();
  const haptics = createHaptics(typeof navigator === 'undefined' ? null : navigator as unknown as HapticsNavigator);
  const resolution = new AdaptiveResolution();
  const state = createObservable<GameState>({ mode: 'attract', paused: false, reason: null, contextLost: false });
  const gongs: TargetState[] = sim.targets.filter(target => target.def.kind === 'gong');

  const views = createViews(world, sim, stage.tier);
  for (const view of views) stage.scene.add(view.object);

  const frameContext: FrameContext = {
    sim,
    player: sim.player,
    pose: core.pose,
    friends: core.friends.drawn,
    dt: 0,
    realDt: 0,
    time: 0,
    steps: 0,
    alpha: 1,
    camera: stage.camera,
    settings,
    events: core.events,
    tier: stage.tier,
  };

  const unsubscribeSettings = store.subscribe(next => {
    settings = { ...next };
    frameContext.settings = settings;
    audio.setLevels(settings.sound, settings.music);
  });
  audio.setLevels(settings.sound, settings.music);

  const look = { lookX: 0, lookY: 0 };
  let lastSample: InputFrame = makeFrame();
  let override: InputFrame | null = null;
  let filming: { from: Vec3; at: Vec3; fov?: number; relative?: boolean } | null = null;
  let manual = false;
  let raf = 0;
  let last = -1;
  let disposed = false;
  let warmed = false;
  let warmupPromise: Promise<void> | null = null;
  let frames = 0;
  let fpsTime = 0;
  let fps = 0;
  let fovApplied = 0;
  const frameListeners = new Set<FrameListener>();
  const projected = new Vector3();

  const resize = (): void => {
    const width = surface.clientWidth || window.innerWidth;
    const height = surface.clientHeight || window.innerHeight;
    stage.resize(width, height, resolution.scale, window.devicePixelRatio || 1);
    // Resizing wipes the picture, and a paused game draws no next frame: redraw what shows behind the menu.
    if (state.get().paused && !state.get().contextLost) stage.render();
  };

  const setState = (patch: Partial<GameState>): void => {
    state.set({ ...state.get(), ...patch });
  };

  const punchFor = (event: SimEvent): void => {
    const heat = sim.player.chainHeat;
    let kind: PunchKind | null = null;
    let strength = 0;
    switch (event.type) {
      case 'hit': kind = event.broke ? 'break' : 'hit'; strength = event.heat; break;
      case 'gong': kind = 'break'; strength = 0.8; break;
      case 'slam': kind = 'slam'; strength = clamp((event.impact - 22) / 20, 0, 1); break;
      case 'land': if (event.impact > 10) { kind = 'land'; strength = clamp((event.impact - 10) / 20, 0, 1); } break;
      case 'clonk': kind = 'clonk'; strength = 0.2; break;
      case 'bonk': kind = 'land'; strength = 0.6 + 0.4 * event.strength; break;
      case 'fire': kind = 'fire'; strength = 0.45; break;
      case 'friend': if (event.action === 'mount') { kind = 'mount'; strength = 0.65; } break;
      default: break;
    }
    chase.notice(event);
    if (kind) chase.punch(kind, strength, heat);
  };

  const present = (render: boolean): void => {
    const playing = core.isStarted;
    for (const event of core.events) punchFor(event);
    if (core.contact && settings.buzz) haptics.pulse(core.contact, sim.player.chainHeat);

    const source = override ?? lastSample;
    if (playing) {
      look.lookX = source.lookX;
      look.lookY = source.lookY;
    } else {
      look.lookX = ATTRACT_SWAY * ATTRACT_RATE * Math.cos(core.time * ATTRACT_RATE) * core.realDt;
      look.lookY = 0;
    }
    const camera = stage.camera;
    chase.aspect = camera.aspect;
    const out = chase.update(core.pose, sim.player, world, settings, look, core.dt, core.realDt);
    camera.position.set(out.pos.x, out.pos.y, out.pos.z);
    camera.up.set(out.up.x, out.up.y, out.up.z);
    camera.lookAt(out.target.x, out.target.y, out.target.z);
    if (filming) {
      const p = filming.relative ? core.pose.pos : { x: 0, y: 0, z: 0 };
      camera.position.set(p.x + filming.from.x, p.y + filming.from.y, p.z + filming.from.z);
      camera.up.set(0, 1, 0);
      camera.lookAt(p.x + filming.at.x, p.y + filming.at.y, p.z + filming.at.z);
    }
    // Portrait screens keep at least the horizontal view of a 4:3 one, so he can see beside him.
    const widen = Math.max(1, 0.75 / Math.max(0.2, camera.aspect));
    const fov = Math.min(100, 2 * Math.atan(Math.tan((filming?.fov ?? out.fov) * Math.PI / 360) * widen) * 180 / Math.PI);
    if (Math.abs(fov - fovApplied) > 1e-3) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
      fovApplied = fov;
    }
    stage.followShadow(core.pose.pos);

    frameContext.dt = core.dt;
    frameContext.realDt = core.realDt;
    frameContext.time = core.time;
    frameContext.steps = core.steps;
    frameContext.alpha = core.alpha;
    frameContext.tier = stage.tier;
    frameContext.attract = !playing;
    for (const view of views) view.update(frameContext);

    audio.handle(core.events, core.pose, sim.player);
    audio.update(sim.player, gongs, core.realDt);
    if (render) stage.render();
    const hintPlayer = sim.player as PlayerState & DragonHint & PlaceHint;
    updatePlaceHint(hintPlayer, sim.player, world);
    hintPlayer.nearUnriddenDragon = false;
    hintPlayer.dragonWaiting = false;
    for (let i = 0; i < sim.friends.length; i += 1) {
      const friend = sim.friends[i]!;
      if (friend.kind !== 'dragon' || (friend.mode !== 'idle' && friend.mode !== 'wait')) continue;
      const dx = friend.pos.x - sim.player.pos.x;
      const dz = friend.pos.z - sim.player.pos.z;
      // Only where a jump really does climb on.
      if (Math.hypot(dx, dz) > MOUNT_RANGE - 0.3 || Math.abs(friend.pos.y - sim.player.pos.y) > 2) continue;
      hintPlayer.nearUnriddenDragon = true;
      if (friend.mode === 'wait') hintPlayer.dragonWaiting = true;
    }
    for (const listener of frameListeners) {
      try {
        listener(core.events, core.realDt);
      } catch (error) {
        // An interface fault must not stop the game; drop that listener and say so once.
        frameListeners.delete(listener);
        console.error(error);
      }
    }
  };

  const tick = (realDt: number): void => {
    lastSample = input.sample(Math.min(realDt, 0.1));
    core.frame(realDt, override ?? lastSample, chase.yaw);
    present(true);

    frames += 1;
    fpsTime += realDt;
    if (fpsTime >= 1) {
      fps = frames / fpsTime;
      frames = 0;
      fpsTime = 0;
    }
    if (resolution.sample(realDt * 1000)) {
      // Persistent pressure: drop to the low tier for good rather than flip back and forth.
      if (resolution.scale <= 0.7 && stage.tier !== 'low') stage.setTier('low');
      resize();
    }
  };

  const fatal = (error: unknown): void => {
    console.error(error);
    // Nothing may wake the game or its music behind the fallback screen.
    try { teardown(); } catch (failure) { console.error(failure); }
    options.onFatal?.(error);
  };

  const beginWarmup = (force = false): Promise<void> => {
    if (!force && warmupPromise) return warmupPromise;
    warmed = false;
    // Warming only avoids hitches, so neither a failure nor a stall may ever stop the game.
    const compiled = warmScene(stage).then(() => { warmed = true; }, () => undefined);
    const patience = new Promise<void>(done => { window.setTimeout(done, 5000); });
    warmupPromise = Promise.race([compiled, patience]);
    return warmupPromise;
  };

  const scheduleTitleWarmup = (): void => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!disposed) void beginWarmup();
    }));
  };

  const loop = (now: number): void => {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    const paused = state.get().paused;
    if (manual || paused || last < 0) {
      last = now;
      return;
    }
    const realDt = (now - last) / 1000;
    last = now;
    try {
      tick(realDt);
    } catch (error) {
      fatal(error);
    }
  };

  const pause = (reason: PauseReason = 'user'): void => {
    input.clear();
    core.resetClock();
    resolution.clear();
    last = -1;
    if (state.get().paused && state.get().reason === 'context' && reason !== 'context') return;
    // Sound first: on the title a listener answers the change by resuming at once, and that must win.
    audio.suspend();
    if (!state.get().paused || state.get().reason !== reason) setState({ paused: true, reason });
  };

  const resume = (): void => {
    if (disposed || state.get().contextLost) return;
    input.clear();
    core.resetClock();
    resolution.resume();
    last = -1;
    manual = false;
    if (state.get().paused) setState({ paused: false, reason: null });
    audio.resume();
  };

  const start = (): void => {
    if (disposed) return;
    audio.unlock();
    if (core.isStarted) return;
    core.start();
    chase.release();
    setState({ mode: 'playing' });
  };

  // Attract mode has nothing to lose, so it pauses and resumes by itself.
  const autoResume = (): void => {
    const current = state.get();
    if (current.mode === 'attract' && current.paused && current.reason !== 'context' && document.visibilityState !== 'hidden') resume();
  };
  const onBlur = (): void => pause('blur');
  const onHidden = (): void => pause('hidden');
  const onVisibility = (): void => {
    resolution.clear();
    if (document.visibilityState === 'hidden') pause('hidden');
    else autoResume();
  };
  const onContextLost = (event: Event): void => {
    event.preventDefault();
    setState({ contextLost: true });
    pause('context');
  };
  const onContextRestored = (): void => {
    resize();
    void beginWarmup(true).then(() => { if (!disposed) setState({ contextLost: false }); });
  };

  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', autoResume);
  window.addEventListener('pagehide', onHidden);
  window.addEventListener('pageshow', autoResume);
  document.addEventListener('visibilitychange', onVisibility);
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
  observer?.observe(surface);

  const unsubscribeGesture = input.onFirstGesture(() => audio.unlock());
  const unsubscribePause = input.onPause(() => pause('user'));

  const teardown = (): void => {
    if (disposed) return;
    frameListeners.clear();
    disposed = true;
    cancelAnimationFrame(raf);
    unsubscribeSettings();
    unsubscribeGesture();
    unsubscribePause();
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', autoResume);
    window.removeEventListener('pagehide', onHidden);
    window.removeEventListener('pageshow', autoResume);
    document.removeEventListener('visibilitychange', onVisibility);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
    window.removeEventListener('resize', resize);
    window.removeEventListener('orientationchange', resize);
    observer?.disconnect();
    input.dispose();
    audio.suspend();
    stage.dispose();
    canvas.remove();
  };

  resize();
  chase.aspect = stage.camera.aspect;
  chase.showFace(core.pose, sim.player, world);
  present(true);
  scheduleTitleWarmup();
  raf = requestAnimationFrame(loop);

  const projectToScreen = (pos: Vec3, out: ScreenPoint): ScreenPoint => {
    const camera = stage.camera;
    camera.updateMatrixWorld();
    projected.set(pos.x, pos.y, pos.z).project(camera);
    const width = surface.clientWidth || window.innerWidth;
    const height = surface.clientHeight || window.innerHeight;
    out.x = (projected.x + 1) * 0.5 * width;
    out.y = (1 - projected.y) * 0.5 * height;
    out.visible = projected.z > -1 && projected.z < 1 && Math.abs(projected.x) <= 1.2 && Math.abs(projected.y) <= 1.2;
    return out;
  };

  if (options.debug) {
    const hooks: DebugHooks = {
      sim,
      input(frame: Partial<InputFrame> | null): void {
        if (!frame) {
          override = null;
          return;
        }
        override = { ...makeFrame(), ...frame };
      },
      teleport(x: number, y: number | null, z: number, yaw: number): void {
        const player = sim.player;
        // Without a height he goes on the island terrain, never on a floating island above it.
        player.pos.x = x;
        player.pos.y = y === null || !Number.isFinite(y) ? world.terrainHeight(x, z) + 0.05 : y;
        player.pos.z = z;
        player.vel.x = 0;
        player.vel.y = 0;
        player.vel.z = 0;
        player.yaw = yaw;
        player.pitch = 0;
        player.bank = 0;
        player.speed = 0;
        player.mode = 'air';
        player.modeTime = 0;
        player.riding = -1;
        player.perch = -1;
        player.swing = 0;
        player.flipPitch = 0;
        player.flipRoll = 0;
        player.coasting = -1;
        core.resetClock();
        core.snap();
        chase.reset(core.pose);
      },
      step(n: number): void {
        manual = true;
        const count = Math.max(1, Math.min(3600, Math.floor(n)));
        for (let i = 0; i < count; i += 1) {
          lastSample = input.sample(core.clock.step);
          core.manualStep(override ?? lastSample, chase.yaw);
          present(i === count - 1);
        }
      },
      listen(listener: FrameListener): () => void {
        frameListeners.add(listener);
        return () => { frameListeners.delete(listener); };
      },
      start,
      pause: () => pause('user'),
      resume,
      film(shot): void {
        filming = shot;
      },
      project: (x, y, z) => projectToScreen({ x, y, z }, { x: 0, y: 0, visible: false }),
      view: () => ({ pos: { ...chase.out.pos }, target: { ...chase.out.target }, up: { ...chase.out.up }, fov: chase.out.fov }),
      stats: () => ({
        fps: Math.round(fps * 10) / 10,
        p95: Math.round(resolution.p95() * 10) / 10,
        scale: resolution.scale,
        tier: stage.tier,
        drawCalls: stage.renderer.info.render.calls,
        triangles: stage.renderer.info.render.triangles,
        programs: stage.renderer.info.programs?.length ?? 0,
        warmed,
        mode: state.get().mode,
        paused: state.get().paused,
        contextLost: state.get().contextLost,
        playerMode: sim.player.mode,
        speed: Math.round(sim.player.speed * 10) / 10,
        x: sim.player.pos.x,
        y: sim.player.pos.y,
        z: sim.player.pos.z,
      }),
    };
    (window as unknown as { __game?: DebugHooks }).__game = hooks;
  }

  return {
    state,
    settings: store,
    input,
    audio,
    haptics,
    sim,
    isTouch,
    get controls(): Readonly<InputFrame> { return override ?? lastSample; },
    start,
    pause,
    resume,
    onFrame(listener: FrameListener): () => void {
      frameListeners.add(listener);
      return () => { frameListeners.delete(listener); };
    },
    projectToScreen,
    dispose: teardown,
  };
}
