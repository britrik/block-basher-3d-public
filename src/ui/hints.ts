import type { CoasterSample, PlayerState, SimEvent, World } from '../sim/types';
import {
  branchDropIcon, climbIcon, diveCurveIcon, flameIcon, jumpIcon, keyCap, leafIcon, mouseLeftIcon, padButtonsIcon,
  padStickIcon, ribbonIcon, rideIcon, rollIcon, stickStarIcon, swoopCurveIcon, thumbIcon, touchStickIcon, twiceIcon,
} from './icons';

export type HintKind = 'whack' | 'jump' | 'glide' | 'dive' | 'swoop' | 'ride' | 'fire' | 'hang' | 'climb' | 'roll' | 'coaster';
export type Device = 'keyboard' | 'touch' | 'gamepad';

export const HINT_KEY = 'sloth-basher-hints';
const KINDS: readonly HintKind[] = ['whack', 'jump', 'glide', 'dive', 'swoop', 'ride', 'fire', 'hang', 'climb', 'roll', 'coaster'];
/**
 * Highest priority first: letting go of the branch comes before anything, then lessons whose short
 * opportunity is present (the ribbon close by, a dragon), then the slower ones.
 */
const PRIORITY: readonly HintKind[] = ['hang', 'coaster', 'fire', 'ride', 'swoop', 'dive', 'roll', 'glide', 'climb', 'jump', 'whack'];

const WHACK_DELAY = 1.2;
const RUN_BEFORE_JUMP = 6;
const AIR_BEFORE_GLIDE = 1;
const GLIDE_BEFORE_DIVE = 0.5;
/** Once shown, a hint stays up at least this long unless it is done. */
const MIN_SHOW = 2;
/** Forward input that counts as pushing into a dive, and as having let go. */
const PUSH = 0.5;
const RELEASED = 0.2;
const DIVE_HOLD = 0.3;
/** Still nose-down enough that letting go is worth showing. */
const DIVING_PITCH = -0.15;
const SWOOP_PITCH = 0.06;
const SWOOP_HOLD = 0.2;
/** Seconds of flying, all told, before the barrel roll is worth showing. */
const FLY_BEFORE_ROLL = 6;

export interface DragonHint {
  /** A dragon on the ground within reach of a jump. */
  nearUnriddenDragon?: boolean;
  /** One that has landed beside him to be ridden again. */
  dragonWaiting?: boolean;
}
export interface PlaceHint {
  /** Standing by a trunk he could jump at and climb. */
  nearTree?: boolean;
  /** Airborne within easy reach of the ribbon. */
  nearRibbon?: boolean;
}
const placeSample: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };

/** Works out the PlaceHint flags for where he is now. Cheap enough to run every frame. */
export function updatePlaceHint(out: PlaceHint, player: Pick<PlayerState, 'mode' | 'pos' | 'coasting'>, world: World): void {
  const { pos } = player;
  out.nearTree = false;
  out.nearRibbon = false;
  if (player.mode === 'ground') {
    for (const tree of world.trees) {
      if (tree.trunkHeight < 3 || Math.abs(pos.y - tree.y) > 1.5) continue;
      if (Math.hypot(pos.x - tree.x, pos.z - tree.z) < tree.trunkRadius + 3) {
        out.nearTree = true;
        break;
      }
    }
  } else if ((player.mode === 'air' || player.mode === 'glide') && player.coasting < 0) {
    const { coaster } = world;
    for (let s = 0; s <= coaster.length && !out.nearRibbon; s += 20) {
      const p = coaster.sample(s, placeSample).pos;
      // Widest at the gate, where boarding is easiest.
      out.nearRibbon = Math.hypot(pos.x - p.x, pos.y - p.y, pos.z - p.z) < (s === 0 ? 30 : 16);
    }
  }
}

type HintPlayer = Pick<PlayerState, 'mode' | 'modeTime' | 'speed' | 'pitch' | 'riding' | 'dizzy'>
  & Partial<Pick<PlayerState, 'coasting'>> & DragonHint & PlaceHint;
type HintStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Which picture hint to show, if any. Each lesson disappears for good once done, and
 * is remembered on the device so a returning player is never told twice.
 */
export class HintTracker {
  readonly done = new Set<HintKind>();
  current: HintKind | null = null;
  private playTime = 0;
  private runTime = 0;
  private shownFor = 0;
  private diveHeld = 0;
  private swoopHeld = 0;
  private rideTime = 0;
  /** True once he has pushed into a dive during the current glide, so letting go is the next lesson. */
  private divedThisGlide = false;
  private push = 0;
  private flyTime = 0;
  private lastMode: PlayerState['mode'] | null = null;

  constructor(private readonly storage: HintStorage | null = null) {
    try {
      const raw = storage?.getItem(HINT_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) {
        for (const item of parsed) if (KINDS.includes(item as HintKind)) this.done.add(item as HintKind);
      }
    } catch {
      // Junk or unavailable storage: show every lesson again.
    }
  }

  get finished(): boolean { return this.done.size === KINDS.length; }

  /** push is the forward input this frame (InputFrame.moveY). A steep fall is not a lesson learnt. */
  update(player: HintPlayer, events: readonly SimEvent[], dt: number, push = 0): HintKind | null {
    this.push = Number.isFinite(push) ? push : 0;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    this.playTime += step;
    for (const event of events) {
      if (event.type === 'hit' || event.type === 'gong') this.complete('whack');
      else if (event.type === 'jump') this.complete('jump');
      else if (event.type === 'glideOpen') {
        this.complete('glide');
        this.divedThisGlide = false;
      } else if (event.type === 'friend' && event.action === 'mount') {
        this.complete('ride');
        this.rideTime = 0;
      } else if (event.type === 'fire') this.complete('fire');
      else if (event.type === 'perch' && event.action === 'grab') this.complete('climb');
      else if (event.type === 'trick' && event.trick === 'roll') this.complete('roll');
      else if (event.type === 'coaster' && event.action === 'board') this.complete('coaster');
    }

    const mode = player.mode;
    // Letting go of the branch, however it came about, is the lesson learnt.
    if (this.lastMode === 'hang' && mode !== 'hang') this.complete('hang');
    this.lastMode = mode;
    if (mode === 'glide' && (player.coasting ?? -1) < 0) this.flyTime += step;
    if (player.riding >= 0) this.rideTime += step;
    else this.rideTime = 0;
    // Nothing to learn while he tumbles home or sees ducks, and no card over the joke.
    if (mode === 'rescue' || player.dizzy > 0) {
      this.current = null;
      this.shownFor = 0;
    }
    if (mode === 'ground' && player.speed > 3) this.runTime += step;
    // On the ribbon he is gliding too, but steering is not his own: nothing is learnt there.
    if (mode !== 'glide' || (player.coasting ?? -1) >= 0) {
      this.diveHeld = 0;
      this.swoopHeld = 0;
      this.divedThisGlide = false;
    } else {
      if (this.push > PUSH) {
        this.diveHeld += step;
        if (this.diveHeld >= DIVE_HOLD) {
          this.divedThisGlide = true;
          this.complete('dive');
        }
      } else this.diveHeld = 0;
      if (this.divedThisGlide && this.push < RELEASED && player.pitch > SWOOP_PITCH) {
        this.swoopHeld += step;
        if (this.swoopHeld >= SWOOP_HOLD) this.complete('swoop');
      } else this.swoopHeld = 0;
    }

    let wanted: HintKind | null = null;
    for (const kind of PRIORITY) {
      // A waiting dragon always says how to climb back on, however well he knows it.
      const again = kind === 'ride' && player.dragonWaiting === true;
      if ((!this.done.has(kind) || again) && this.applies(kind, player)) {
        wanted = kind;
        break;
      }
    }

    const holding = this.current !== null && !this.done.has(this.current) && this.shownFor < MIN_SHOW;
    if (wanted !== this.current) {
      const outranks = wanted !== null && this.current !== null
        && PRIORITY.indexOf(wanted) < PRIORITY.indexOf(this.current);
      if (!holding || outranks || this.current === null) {
        this.current = wanted;
        this.shownFor = 0;
      }
    }
    if (this.current) this.shownFor += step;
    return this.current;
  }

  private applies(kind: HintKind, player: HintPlayer): boolean {
    if (player.mode === 'rescue' || player.dizzy > 0) return false;
    switch (kind) {
      case 'whack': return player.mode === 'ground' && this.playTime >= WHACK_DELAY;
      case 'jump': return player.mode === 'ground' && this.runTime >= RUN_BEFORE_JUMP;
      case 'glide': return player.mode === 'air' && player.modeTime > AIR_BEFORE_GLIDE;
      case 'dive': return player.mode === 'glide' && (player.coasting ?? -1) < 0 && player.modeTime > GLIDE_BEFORE_DIVE;
      case 'swoop': return player.mode === 'glide' && (player.coasting ?? -1) < 0 && this.done.has('dive') && (this.push > PUSH || player.pitch < DIVING_PITCH);
      case 'ride': return player.mode === 'ground' && player.riding < 0 && player.nearUnriddenDragon === true;
      case 'fire': return player.riding >= 0 && this.rideTime >= 2;
      case 'hang': return player.mode === 'hang';
      case 'climb': return player.mode === 'ground' && player.riding < 0 && player.nearTree === true;
      case 'roll': return player.mode === 'glide' && (player.coasting ?? -1) < 0 && this.flyTime >= FLY_BEFORE_ROLL;
      case 'coaster': return (player.mode === 'air' || player.mode === 'glide') && (player.coasting ?? -1) < 0 && player.nearRibbon === true;
    }
  }

  private complete(kind: HintKind): void {
    if (this.current === kind) this.current = null;
    if (this.done.has(kind)) return;
    this.done.add(kind);
    try {
      this.storage?.setItem(HINT_KEY, JSON.stringify([...this.done]));
    } catch {
      // Not being able to remember is fine.
    }
  }
}

/** Touch hints for a button are a bare tapping hand over that button rather than a bubble. */
export function isButtonHint(kind: HintKind, device: Device): boolean {
  return device === 'touch' && (kind === 'whack' || kind === 'jump' || kind === 'glide' || kind === 'hang');
}

/** The pictures for one hint on one device. */
export function hintPicture(kind: HintKind, device: Device): string {
  const piece = (html: string, cls = ''): string => `<span class="bb-hint-piece ${cls}">${html}</span>`;
  const then = '<span class="bb-hint-then" aria-hidden="true"></span>';
  // The first lesson of all is shown large, so it cannot be missed at the start.
  const big = (html: string, cls = '', width = 64): string =>
    `<span class="bb-hint-piece ${cls}" style="width:${width}px;height:64px">${html}</span>`;
  switch (kind) {
    case 'hang':
      if (device === 'touch') return hintPicture('jump', 'touch');
      if (device === 'gamepad') return big(padButtonsIcon('A'), 'is-tap') + then + big(branchDropIcon(), '', 92);
      return big(keyCap('space', 96), 'is-tap', 128) + then + big(branchDropIcon(), '', 92);
    case 'climb':
      if (device === 'touch') return piece(touchStickIcon('up'), 'is-push') + piece(thumbIcon(1), 'is-tap is-late') + then + piece(climbIcon());
      if (device === 'gamepad') return piece(padStickIcon('up'), 'is-push') + piece(padButtonsIcon('A'), 'is-tap is-late') + then + piece(climbIcon());
      return piece(keyCap('up'), 'is-hold') + piece(keyCap('space', 96), 'is-tap is-late is-wide') + then + piece(climbIcon());
    case 'roll':
      if (device === 'touch') return piece(touchStickIcon('right'), 'is-tap is-double') + piece(twiceIcon(), 'is-narrow') + then + piece(rollIcon(), 'is-curve');
      if (device === 'gamepad') return piece(padStickIcon('right'), 'is-tap is-double') + piece(twiceIcon(), 'is-narrow') + then + piece(rollIcon(), 'is-curve');
      return piece(keyCap('right'), 'is-tap is-double') + piece(twiceIcon(), 'is-narrow') + then + piece(rollIcon(), 'is-curve');
    case 'coaster':
      if (device === 'touch') return piece(touchStickIcon('up'), 'is-push') + then + piece(ribbonIcon(), 'is-curve');
      if (device === 'gamepad') return piece(padStickIcon('up'), 'is-push') + then + piece(ribbonIcon(), 'is-curve');
      return piece(keyCap('up'), 'is-hold') + then + piece(ribbonIcon(), 'is-curve');
    case 'whack':
      if (device === 'touch') return piece(thumbIcon(1), 'is-tap');
      if (device === 'gamepad') return piece(padButtonsIcon('X'), 'is-tap') + then + piece(stickStarIcon());
      return piece(keyCap('E'), 'is-tap') + piece(mouseLeftIcon(), 'is-tap is-late') + then + piece(stickStarIcon());
    case 'jump':
      if (device === 'touch') return piece(thumbIcon(1), 'is-tap');
      if (device === 'gamepad') return piece(padButtonsIcon('A'), 'is-tap') + then + piece(jumpIcon());
      return piece(keyCap('space', 96), 'is-tap is-wide') + then + piece(jumpIcon());
    case 'glide':
      if (device === 'touch') return piece(thumbIcon(2), 'is-tap is-double');
      if (device === 'gamepad') return piece(padButtonsIcon('A'), 'is-tap is-double') + piece(twiceIcon(), 'is-narrow') + then + piece(leafIcon());
      return piece(keyCap('space', 96), 'is-tap is-double is-wide') + piece(twiceIcon(), 'is-narrow') + then + piece(leafIcon());
    case 'dive':
      if (device === 'touch') return piece(touchStickIcon('up'), 'is-push') + piece(diveCurveIcon(), 'is-curve');
      if (device === 'gamepad') return piece(padStickIcon('up'), 'is-push') + piece(diveCurveIcon(), 'is-curve');
      return piece(keyCap('up'), 'is-hold') + piece(diveCurveIcon(), 'is-curve');
    case 'swoop':
      if (device === 'touch') return piece(touchStickIcon('free'), 'is-lift') + piece(swoopCurveIcon(), 'is-curve');
      if (device === 'gamepad') return piece(padStickIcon('free'), 'is-lift') + piece(swoopCurveIcon(), 'is-curve');
      return piece(keyCap('up'), 'is-lift is-ghost') + piece(swoopCurveIcon(), 'is-curve');
    case 'ride': {
      const animal = piece(rideIcon(), 'is-ride');
      if (device === 'touch') return animal + then + piece(thumbIcon(1), 'is-tap');
      if (device === 'gamepad') return animal + then + piece(padButtonsIcon('A'), 'is-tap');
      return animal + then + piece(keyCap('space', 96), 'is-tap is-wide');
    }
    case 'fire':
      if (device === 'touch') return piece(thumbIcon(1), 'is-tap') + then + piece(flameIcon(), 'is-flame');
      if (device === 'gamepad') return piece(padButtonsIcon('X'), 'is-tap') + then + piece(flameIcon(), 'is-flame');
      return piece(keyCap('E'), 'is-tap') + piece(mouseLeftIcon(), 'is-tap is-late') + then + piece(flameIcon(), 'is-flame');
  }
}
