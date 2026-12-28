import { clamp, damp, wrapAngle } from '../core/math';
import type { Friends } from './friends';
import { PlayerController } from './player';
import { ScenerySolids } from './solids';
import type { Toys } from './toys';
import type { InputFrame, PlayerState, SimEvent, TargetKind, TargetState, Vec3, World } from './types';

const SWING_DURATION = 0.34;
const CONTACT_START = 0.06;
const CONTACT_END = 0.22;
/** On the run a swing keeps looking for something to hit for longer, and all round him: he covers metres in it. */
const RUNNING_CONTACT_END = 0.32;
const RUNNING = 5;
const REPEAT_TIME = 0.45;
const REGROW_DELAY = 12;
const CHAIN_WINDOW = 5;
const DEG = Math.PI / 180;

function hitsFor(kind: TargetKind): number {
  if (kind === 'tree') return 2;
  if (kind === 'boulder') return 3;
  return 1;
}

function copyPosition(position: Vec3): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

export class Combat {
  private whackWasHeld = false;
  private repeatClock = 0;
  private swingNumber = 0;
  private chainWindow = 0;
  private boostedThisSwing = false;
  private connectedThisSwing = false;
  private clonkedThisSwing = false;
  private readonly hitOnSwing: number[];
  private friends: Friends | undefined;
  private toys: Toys | undefined;
  private readonly solids: ScenerySolids;
  private readonly pendingTarget = new Int32Array(32).fill(-1);
  private readonly pendingDelay = new Float64Array(32);
  private readonly pendingX = new Float64Array(32);
  private readonly pendingY = new Float64Array(32);
  private readonly pendingZ = new Float64Array(32);
  private pendingCount = 0;
  private readonly coneIndices = new Int32Array(8).fill(-1);
  private readonly coneDistances = new Float64Array(8);

  constructor(
    private readonly world: World,
    private readonly player: PlayerState,
    private readonly controller: PlayerController,
    private readonly targets: TargetState[],
    private readonly emit: (event: SimEvent) => void,
    solids?: ScenerySolids,
  ) {
    this.hitOnSwing = new Array<number>(targets.length).fill(-1);
    this.solids = solids ?? new ScenerySolids(world);
  }

  setFriends(friends: Friends): void {
    this.friends = friends;
  }

  setToys(toys: Toys): void {
    this.toys = toys;
  }

  step(input: InputFrame, dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    this.stepTargets(dt);
    this.stepPendingStrikes(dt);
    this.stepFestival(dt);
    this.stepChain(dt);

    if (this.player.mode === 'rescue') {
      this.player.swingTime = -1;
      this.whackWasHeld = input.whack;
      this.repeatClock = 0;
      return;
    }

    if (this.player.swingTime >= 0) {
      this.player.swingTime += dt;
      const running = this.running();
      const end = running ? RUNNING_CONTACT_END : CONTACT_END;
      if (this.player.swingTime >= CONTACT_START && this.player.swingTime <= end && !this.clonkedThisSwing) {
        this.hitTargetsInReach();
        if (this.friends?.hitSwing(this.swingNumber)) this.connectedThisSwing = true;
        if (this.toys?.hitSwing(this.swingNumber)) this.connectedThisSwing = true;
        if (this.player.swingTime >= (running ? 0.25 : 0.14) && !this.connectedThisSwing) this.tryClonk();
      }
      if (this.player.swingTime >= SWING_DURATION) this.player.swingTime = -1;
    }

    const pressed = input.whack && !this.whackWasHeld;
    if (!input.whack) {
      this.repeatClock = 0;
    } else if (pressed) {
      this.repeatClock = 0;
      this.startSwing();
    } else {
      this.repeatClock += dt;
      if (this.repeatClock >= REPEAT_TIME) {
        this.repeatClock -= REPEAT_TIME;
        this.startSwing();
      }
    }
    this.whackWasHeld = input.whack;
  }

  handleEvent(event: SimEvent): void {
    if (event.type !== 'slam') return;
    const radiusSquared = event.radius * event.radius;
    for (let index = 0; index < this.targets.length; index += 1) {
      const target = this.targets[index]!;
      if (!target.alive) continue;
      const dx = target.def.pos.x - event.pos.x;
      const dz = target.def.pos.z - event.pos.z;
      if (dx * dx + dz * dz > radiusSquared) continue;
      // Islands float above the land: a slam only shakes the surface it lands on.
      if (Math.abs(target.def.pos.y - event.pos.y) > 7) continue;
      if (this.player.swingTime >= 0) {
        this.hitOnSwing[index] = this.swingNumber;
        this.connectedThisSwing = true;
      }
      this.hitTarget(target, true);
    }
    this.solids.emitSlamClonks(event.pos, event.radius, (surface, id, x, y, z, dx, dz) => {
      this.emit({ type: 'clonk', pos: { x, y, z }, dir: { x: dx, y: 0, z: dz }, surface, id });
    });
  }

  private startSwing(): void {
    this.swingNumber += 1;
    this.player.swingTime = 0;
    this.player.swingSide = this.player.swingSide === 1 ? -1 : 1;
    this.boostedThisSwing = false;
    this.connectedThisSwing = false;
    this.clonkedThisSwing = false;
    this.emit({ type: 'whoosh', pos: copyPosition(this.player.pos) });
    this.friends?.fireOnSwing();
    if (this.player.riding >= 0) return;
    if (this.player.mode === 'glide') {
      this.homeOnFloater(20, 40 * DEG);
      return;
    }
    if (this.player.mode === 'hang' || this.player.mode === 'climb') return;
    const target = this.bestLungeTarget();
    if (target) {
      this.controller.lunge(target.def.pos);
      return;
    }
    const friend = this.friends?.bestSwingAim();
    if (friend) {
      this.controller.lunge(friend.pos);
      return;
    }
    const toy = this.toys?.bestSwingAim();
    if (toy) {
      this.controller.lunge(toy.pos);
      return;
    }
    const clonk = this.solids.findClonk(this.player, this.player.mode === 'ground' ? 3 : 3.6, 80 * DEG);
    if (clonk.found) this.controller.turnToward({ x: clonk.x, y: clonk.y, z: clonk.z });
  }

  private homeOnFloater(range: number, cone: number, afterId = -1): void {
    let best: TargetState | undefined;
    let bestScore = Infinity;
    for (const target of this.targets) {
      if (!target.alive || target.def.kind !== 'floater') continue;
      const dx = target.def.pos.x - this.player.pos.x;
      const dy = target.def.pos.y - this.player.pos.y;
      const dz = target.def.pos.z - this.player.pos.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance > range) continue;
      const angle = Math.abs(wrapAngle(Math.atan2(dx, dz) - this.player.yaw));
      if (angle > cone) continue;
      // Trails are laid with consecutive ids, so a flier stays on one where two of them cross.
      const sameTrail = Math.abs(target.def.id - afterId) === 1;
      const score = distance * (1 + angle) * (sameTrail ? 0.1 : 1);
      if (score < bestScore) {
        best = target;
        bestScore = score;
      }
    }
    if (best) this.controller.homeOn(best.def.pos);
  }

  private bestLungeTarget(): TargetState | undefined {
    let best: TargetState | undefined;
    let bestAngle = Infinity;
    let bestDistance = Infinity;
    const forwardX = Math.sin(this.player.yaw);
    const forwardZ = Math.cos(this.player.yaw);
    for (const target of this.targets) {
      if (!target.alive) continue;
      const dx = target.def.pos.x - this.player.pos.x;
      const dz = target.def.pos.z - this.player.pos.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 1e-5 || distance > 6 + target.def.radius) continue;
      if (Math.abs(target.def.pos.y - this.player.pos.y) > 5) continue;
      const dot = clamp((dx * forwardX + dz * forwardZ) / distance, -1, 1);
      let angle = Math.acos(dot);
      if (angle > 60 * DEG) {
        // Nothing in front: spin round to something already within reach, so mashing always connects.
        if (this.player.mode !== 'ground' || distance > 3.4 + target.def.radius) continue;
        angle += Math.PI;
      }
      if (angle < bestAngle - 1e-6 || (Math.abs(angle - bestAngle) < 1e-6 && distance < bestDistance)) {
        best = target;
        bestAngle = angle;
        bestDistance = distance;
      }
    }
    return best;
  }

  private hitTargetsInReach(): void {
    let hitAirborne = false;
    let lastFloater = -1;
    for (let index = 0; index < this.targets.length; index += 1) {
      if (this.hitOnSwing[index] === this.swingNumber) continue;
      const target = this.targets[index]!;
      if (!target.alive || !this.inReach(target)) continue;
      this.hitOnSwing[index] = this.swingNumber;
      this.hitTarget(target, false);
      this.connectedThisSwing = true;
      if (target.def.kind === 'floater') lastFloater = target.def.id;
      hitAirborne = hitAirborne || this.player.mode === 'air' || this.player.mode === 'glide';
    }
    if (hitAirborne && !this.boostedThisSwing) {
      this.controller.addAirBoost();
      this.boostedThisSwing = true;
    }
    if (lastFloater >= 0) this.homeOnFloater(20, 80 * DEG, lastFloater);
  }

  private running(): boolean {
    return this.player.mode === 'ground' && Math.hypot(this.player.vel.x, this.player.vel.z) > RUNNING;
  }

  private inReach(target: TargetState): boolean {
    const dx = target.def.pos.x - this.player.pos.x;
    const dz = target.def.pos.z - this.player.pos.z;
    if (this.player.mode === 'air' || this.player.mode === 'glide') {
      const targetY = target.def.kind === 'floater'
        ? target.def.pos.y
        : target.def.pos.y + target.def.height * 0.5;
      const dy = targetY - (this.player.pos.y + 0.7);
      const reach = 4.2 + target.def.radius;
      return dx * dx + dy * dy + dz * dz <= reach * reach;
    }

    const horizontal = Math.hypot(dx, dz);
    if (horizontal > 3.4 + target.def.radius) return false;
    if (horizontal > 1e-6 && !this.running()) {
      const forwardX = Math.sin(this.player.yaw);
      const forwardZ = Math.cos(this.player.yaw);
      const dot = clamp((dx * forwardX + dz * forwardZ) / horizontal, -1, 1);
      if (Math.acos(dot) > 75 * DEG) return false;
    }
    const playerMiddle = this.player.pos.y + 0.7;
    const targetBottom = target.def.kind === 'floater'
      ? target.def.pos.y - target.def.height * 0.5
      : target.def.pos.y;
    const targetTop = targetBottom + target.def.height;
    return playerMiddle >= targetBottom - 2.2 && playerMiddle <= targetTop + 2.2;
  }

  /** Applies the same one-hit break used by a landing slam, for leopards and dragons. */
  friendStrike(target: TargetState, from: Vec3): boolean {
    if (!target.alive) return false;
    this.hitTarget(target, true, from);
    return true;
  }

  /** Queues nearest-first cone hits. The short delays make a dragon breath ripple. */
  queueConeStrike(origin: Vec3, yaw: number, pitch: number, range: number, halfAngle: number, maximum: number): void {
    const horizontal = Math.cos(pitch);
    const fx = Math.sin(yaw) * horizontal;
    const fy = Math.sin(pitch);
    const fz = Math.cos(yaw) * horizontal;
    const countLimit = Math.min(8, maximum);
    let count = 0;
    for (let index = 0; index < this.targets.length; index += 1) {
      const target = this.targets[index]!;
      if (!target.alive) continue;
      const targetY = target.def.kind === 'floater' ? target.def.pos.y : target.def.pos.y + target.def.height * 0.5;
      const dx = target.def.pos.x - origin.x;
      const dy = targetY - origin.y;
      const dz = target.def.pos.z - origin.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance < 1e-5 || distance > range + target.def.radius) continue;
      const dot = clamp((dx * fx + dy * fy + dz * fz) / distance, -1, 1);
      if (Math.acos(dot) > halfAngle) continue;
      let slot = count;
      while (slot > 0 && distance < this.coneDistances[slot - 1]!) {
        if (slot < countLimit) {
          this.coneDistances[slot] = this.coneDistances[slot - 1]!;
          this.coneIndices[slot] = this.coneIndices[slot - 1]!;
        }
        slot -= 1;
      }
      if (slot < countLimit) {
        this.coneDistances[slot] = distance;
        this.coneIndices[slot] = index;
        count = Math.min(countLimit, count + 1);
      }
    }
    for (let slot = 0; slot < count && this.pendingCount < this.pendingTarget.length; slot += 1) {
      const pending = this.pendingCount++;
      this.pendingTarget[pending] = this.coneIndices[slot]!;
      this.pendingDelay[pending] = slot * 0.03;
      this.pendingX[pending] = origin.x;
      this.pendingY[pending] = origin.y;
      this.pendingZ[pending] = origin.z;
    }
  }

  private stepPendingStrikes(dt: number): void {
    let write = 0;
    for (let read = 0; read < this.pendingCount; read += 1) {
      const delay = this.pendingDelay[read]! - dt;
      const target = this.targets[this.pendingTarget[read]!]!;
      if (delay <= 0) {
        // The breath and the stick are one swing, so they hit a thing once between them.
        const struck = this.pendingTarget[read]!;
        if (target.alive && this.hitOnSwing[struck] !== this.swingNumber) {
          this.hitOnSwing[struck] = this.swingNumber;
          this.aimSource.x = this.pendingX[read]!;
          this.aimSource.y = this.pendingY[read]!;
          this.aimSource.z = this.pendingZ[read]!;
          this.friendStrike(target, this.aimSource);
        }
        continue;
      }
      this.pendingTarget[write] = this.pendingTarget[read]!;
      this.pendingDelay[write] = delay;
      this.pendingX[write] = this.pendingX[read]!;
      this.pendingY[write] = this.pendingY[read]!;
      this.pendingZ[write] = this.pendingZ[read]!;
      write += 1;
    }
    this.pendingCount = write;
  }

  private tryClonk(): void {
    const reach = this.player.mode === 'air' || this.player.mode === 'glide' ? 3.6 : 3;
    const result = this.solids.findClonk(this.player, reach, 80 * DEG);
    this.clonkedThisSwing = true;
    if (!result.found) return;
    this.emit({
      type: 'clonk', pos: { x: result.x, y: result.y, z: result.z },
      dir: { x: result.dirX, y: 0, z: result.dirZ }, surface: result.surface, id: result.id,
    });
    if (this.player.mode === 'ground') {
      this.player.vel.x -= Math.sin(this.player.yaw) * 2;
      this.player.vel.z -= Math.cos(this.player.yaw) * 2;
    }
  }

  private readonly aimSource: Vec3 = { x: 0, y: 0, z: 0 };

  private hitTarget(target: TargetState, slam: boolean, source: Vec3 = this.player.pos): void {
    const dx = target.def.pos.x - source.x;
    const dy = target.def.pos.y - source.y;
    const dz = target.def.pos.z - source.z;
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-6) {
      target.hitDir.x = 0;
      target.hitDir.y = 0;
      target.hitDir.z = 1;
    } else {
      target.hitDir.x = dx / length;
      target.hitDir.y = dy / length;
      target.hitDir.z = dz / length;
    }
    target.sinceHit = 0;

    if (target.def.kind === 'gong') {
      const firstTime = !target.lit;
      target.lit = true;
      this.addChain();
      const litCount = this.targets.reduce((count, candidate) => (
        candidate.def.kind === 'gong' && candidate.lit ? count + 1 : count
      ), 0);
      this.emit({
        type: 'gong', pos: copyPosition(target.def.pos), id: target.def.id,
        index: target.def.gongIndex, firstTime, litCount,
      });
      if (firstTime && litCount === 5 && this.player.festival <= 0) {
        this.player.festival = 25;
        this.emit({ type: 'allGongs', pos: copyPosition(this.player.pos) });
      }
      return;
    }

    if (slam) target.hitsLeft = 0;
    else target.hitsLeft -= 1;
    const broke = target.hitsLeft <= 0;
    if (broke) {
      target.alive = false;
      target.grow = 0;
      target.regrowIn = REGROW_DELAY;
    }
    this.addChain();
    this.emit({
      type: 'hit', pos: copyPosition(target.def.pos), dir: copyPosition(target.hitDir),
      id: target.def.id, kind: target.def.kind, broke,
      chain: this.player.chain, heat: this.player.chainHeat,
    });
  }

  private addChain(): void {
    this.player.chain += 1;
    this.chainWindow = CHAIN_WINDOW;
  }

  private stepTargets(dt: number): void {
    for (const target of this.targets) {
      target.sinceHit = Math.min(Number.MAX_SAFE_INTEGER, target.sinceHit + dt);
      if (target.alive) {
        target.grow = Math.min(1, target.grow + dt * 2.5);
        continue;
      }
      target.regrowIn = Math.max(0, target.regrowIn - dt);
      if (target.regrowIn > 0) continue;
      const dx = target.def.pos.x - this.player.pos.x;
      const dy = target.def.pos.y - this.player.pos.y;
      const dz = target.def.pos.z - this.player.pos.z;
      if (Math.hypot(dx, dy, dz) < 6) continue;
      target.alive = true;
      target.hitsLeft = hitsFor(target.def.kind);
      target.grow = 0;
      target.sinceHit = Number.MAX_SAFE_INTEGER;
      this.emit({ type: 'regrow', pos: copyPosition(target.def.pos), id: target.def.id, kind: target.def.kind });
    }
  }

  private stepChain(dt: number): void {
    if (this.chainWindow > 0) {
      this.chainWindow = Math.max(0, this.chainWindow - dt);
      const target = Math.min(this.player.chain, 10) / 10;
      this.player.chainHeat = damp(this.player.chainHeat, target, 8, dt);
      return;
    }
    this.player.chain = 0;
    this.player.chainHeat = Math.max(0, this.player.chainHeat - dt / 2);
  }

  private stepFestival(dt: number): void {
    if (this.player.festival <= 0) return;
    this.player.festival = Math.max(0, this.player.festival - dt);
    if (this.player.festival > 0) return;
    for (const target of this.targets) {
      if (target.def.kind === 'gong') target.lit = false;
    }
    this.emit({ type: 'festivalEnd', pos: copyPosition(this.player.pos) });
  }
}
