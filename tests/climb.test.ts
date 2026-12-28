import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/math';
import { PlayerController, createPlayer } from '../src/sim/player';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';
import type { InputFrame, PlayerState, SceneryTree, SimEvent } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function putOnBranch(player: PlayerState, tree: SceneryTree, treeIndex: number): void {
  const minimum = Math.max(0.9, tree.trunkRadius + 0.47);
  const along = (minimum + tree.branch.length - 0.4) * 0.5;
  player.mode = 'hang';
  player.modeTime = 0;
  player.perch = treeIndex;
  player.pos.x = tree.x + tree.branch.dirX * along;
  player.pos.y = tree.branch.y - 1.35;
  player.pos.z = tree.z + tree.branch.dirZ * along;
  player.yaw = Math.atan2(tree.branch.dirX, tree.branch.dirZ);
  player.vel.x = 0;
  player.vel.y = 0;
  player.vel.z = 0;
}

describe('hanging and climbing', () => {
  it('starts under the last home tree only when requested', () => {
    const world = createWorld();
    const standing = createSim(world);
    const hanging = createSim(world, { hanging: true });
    const home = world.trees[world.homeTree]!;
    expect(world.homeTree).toBe(world.trees.length - 1);
    expect(standing.player.mode).toBe('ground');
    expect(hanging.player.mode).toBe('hang');
    expect(hanging.player.perch).toBe(world.homeTree);
    expect(Math.abs(hanging.player.pos.x)).toBeLessThan(0.01);
    expect(hanging.player.pos.y).toBeCloseTo(home.branch.y - 1.35, 5);
  });

  it('gives every tree a reachable branch clear of terrain, islands and mushrooms', () => {
    const world = createWorld();
    for (const tree of world.trees) {
      expect(Math.hypot(tree.branch.dirX, tree.branch.dirZ)).toBeCloseTo(1, 5);
      expect(tree.branch.length).toBeGreaterThanOrEqual(tree.id === world.homeTree ? 7 : 2.8);
      const start = Math.max(0.9, tree.trunkRadius + 0.47);
      for (let along = start; along <= tree.branch.length - 0.4; along += 0.25) {
        const x = tree.x + tree.branch.dirX * along;
        const z = tree.z + tree.branch.dirZ * along;
        const y = tree.branch.y - 1.35;
        expect(y, `terrain at tree ${tree.id}`).toBeGreaterThanOrEqual(world.terrainHeight(x, z) - 0.01);
        for (const pad of world.bouncePads) {
          if (y < pad.pos.y + 0.2 && y + 1.4 > world.terrainHeight(pad.pos.x, pad.pos.z)) {
            expect(Math.hypot(x - pad.pos.x, z - pad.pos.z), `mushroom at tree ${tree.id}`).toBeGreaterThanOrEqual(pad.radius + 0.44);
          }
        }
        for (const island of world.islands) {
          const radial = Math.hypot(x - island.x, z - island.z);
          if (radial >= island.radius + 0.45) continue;
          const q = Math.min(radial, island.radius) / island.radius;
          const shape = 1 - q * q;
          const top = island.y + 0.6 * shape;
          const underside = island.y - island.depth * shape;
          expect(y >= top || y + 1.4 <= underside, `island at tree ${tree.id}`).toBe(true);
        }
      }
    }
  });

  it('grabs and climbs every trunk without a jump cut', () => {
    const world = createWorld();
    for (let treeIndex = 0; treeIndex < world.trees.length; treeIndex += 1) {
      const tree = world.trees[treeIndex]!;
      const player = createPlayer(world);
      player.mode = 'air';
      player.pos.x = tree.x + tree.trunkRadius + 0.5;
      player.pos.y = tree.y + 0.5;
      player.pos.z = tree.z;
      player.vel.x = -6;
      player.vel.y = 0;
      const events: SimEvent[] = [];
      const controller = new PlayerController(world, player, event => events.push(event));
      controller.step(STILL, Math.PI / 2, DT);
      expect(player.mode, `grab tree ${treeIndex}`).toBe('climb');
      expect(events.some(event => event.type === 'perch' && event.action === 'grab')).toBe(true);
      let largestStep = 0;
      for (let frame = 0; frame < 150 && String(player.mode) !== 'hang'; frame += 1) {
        const before = { ...player.pos };
        controller.step({ ...STILL, moveY: 1 }, player.yaw, DT);
        largestStep = Math.max(largestStep, Math.hypot(player.pos.x - before.x, player.pos.y - before.y, player.pos.z - before.z));
      }
      expect(player.mode, `hang tree ${treeIndex}`).toBe('hang');
      expect(largestStep, `step tree ${treeIndex}`).toBeLessThanOrEqual(0.6);
      expect(Math.hypot(player.pos.x - tree.x, player.pos.z - tree.z)).toBeGreaterThan(tree.trunkRadius + 0.44);
    }
  });

  it('drops from every branch in four camera-relative directions and settles upright', () => {
    const world = createWorld();
    const directions = [
      { moveX: 0, moveY: 1, yaw: 0 }, { moveX: 0, moveY: -1, yaw: 0 },
      { moveX: 1, moveY: 0, yaw: 0 }, { moveX: -1, moveY: 0, yaw: 0 },
    ];
    for (let treeIndex = 0; treeIndex < world.trees.length; treeIndex += 1) {
      const tree = world.trees[treeIndex]!;
      for (const direction of directions) {
        const player = createPlayer(world);
        putOnBranch(player, tree, treeIndex);
        const controller = new PlayerController(world, player, () => undefined);
        const input = { ...STILL, moveX: direction.moveX, moveY: direction.moveY, jump: true };
        controller.step(input, direction.yaw, DT);
        expect(player.mode, `leave tree ${treeIndex}`).toBe('air');
        expect(player.perch).toBe(-1);
        let largestStep = 0;
        controller.step({ ...input, jump: false }, direction.yaw, DT);
        for (let frame = 0; frame < 8 * 60 && player.mode !== 'ground'; frame += 1) {
          const before = { ...player.pos };
          controller.step(STILL, direction.yaw, DT);
          largestStep = Math.max(largestStep, Math.hypot(player.pos.x - before.x, player.pos.y - before.y, player.pos.z - before.z));
        }
        expect(player.mode, `land from tree ${treeIndex} direction ${direction.moveX},${direction.moveY}`).toBe('ground');
        expect(player.flipPitch).toBe(0);
        expect(largestStep).toBeLessThanOrEqual(0.6);
      }
    }
  });

  it('stays upright once he lands part way through a somersault', () => {
    const world = createWorld();
    const player = createPlayer(world);
    putOnBranch(player, world.trees[world.homeTree]!, world.homeTree);
    const controller = new PlayerController(world, player, () => undefined);
    controller.step({ ...STILL, jump: true }, 0, DT);
    player.pos.y = world.terrainHeight(player.pos.x, player.pos.z) + 0.3;
    player.vel.y = -8;
    let grounded = 0;
    for (let frame = 0; frame < 20; frame += 1) {
      controller.step(STILL, 0, DT);
      if (player.mode !== 'ground') continue;
      grounded += 1;
      expect(player.flipPitch).toBe(0);
    }
    expect(grounded).toBeGreaterThan(10);
  });

  it('can jump again after grabbing a trunk while still reeling from a bonk', () => {
    const world = createWorld();
    const tree = world.trees[world.homeTree]!;
    const player = createPlayer(world);
    const controller = new PlayerController(world, player, () => undefined);
    // Knocked back a moment ago, and in the air beside a trunk.
    (controller as unknown as { reel: number }).reel = 0.3;
    player.dizzy = 2;
    player.mode = 'air';
    player.pos.x = tree.x + tree.trunkRadius + 0.5;
    player.pos.y = tree.y + 0.5;
    player.pos.z = tree.z;
    player.vel.x = -6;
    player.vel.y = 0;
    controller.step(STILL, Math.PI / 2, DT);
    expect(player.mode).toBe('climb');
    for (let frame = 0; frame < 60; frame += 1) controller.step(STILL, 0, DT);
    player.mode = 'ground';
    player.perch = -1;
    player.pos.x = 0;
    player.pos.z = 0;
    player.pos.y = world.terrainHeight(0, 0);
    controller.step({ ...STILL, jump: true }, 0, DT);
    expect(player.mode).toBe('air');
    expect(player.vel.y).toBeGreaterThan(5);
  });

  it('stays finite through five minutes of random mashing from the hanging start', () => {
    const sim = createSim(createWorld(83), { hanging: true });
    const rng = makeRng(0x83c11b);
    const input = { ...STILL };
    for (let frame = 0; frame < 5 * 60 * 60; frame += 1) {
      if (frame % 19 === 0) {
        input.moveX = rng() * 2 - 1;
        input.moveY = rng() * 2 - 1;
        input.jump = rng() < 0.3;
        input.whack = rng() < 0.6;
      } else if (frame % 19 === 2) {
        input.jump = false;
        input.whack = false;
      }
      const before = { ...sim.player.pos };
      const riding = sim.player.riding;
      sim.step(input, (rng() * 2 - 1) * Math.PI, DT);
      sim.drainEvents();
      expect(Number.isFinite(
        sim.player.pos.x + sim.player.pos.y + sim.player.pos.z + sim.player.speed
        + sim.player.pitch + sim.player.bank + sim.player.flipPitch + sim.player.flipRoll,
      )).toBe(true);
      const moved = Math.hypot(
        sim.player.pos.x - before.x, sim.player.pos.y - before.y, sim.player.pos.z - before.z,
      );
      // Climbing on a dragon takes him up to its back at once.
      if (sim.player.mode !== 'rescue' && !(riding < 0 && sim.player.riding >= 0)) {
        expect(moved, `frame ${frame} mode ${sim.player.mode} coast ${sim.player.coasting} speed ${sim.player.speed}`)
          .toBeLessThanOrEqual(0.91);
      }
      if (sim.player.perch >= 0) expect(sim.player.perch).toBeLessThan(sim.world.trees.length);
    }
  }, 20_000);

  it('goes round to the right when right is pressed, and passes between trunk and branch without a jump', () => {
    const sim = createSim(createWorld(), { hanging: true });
    const { player, world } = sim;
    const tree = world.trees[player.perch]!;
    const inward = Math.atan2(tree.x - player.pos.x, tree.z - player.pos.z);
    let last = { ...player.pos };
    const go = (frames: number, input: Partial<InputFrame>, view: number, until: () => boolean = () => false): void => {
      for (let i = 0; i < frames && !until(); i += 1) {
        sim.step({ ...STILL, ...input }, view, DT);
        expect(Math.hypot(player.pos.x - last.x, player.pos.y - last.y, player.pos.z - last.z)).toBeLessThan(0.25);
        last = { ...player.pos };
      }
    };
    go(400, { moveY: 1 }, inward, () => player.mode === 'climb');
    expect(player.mode).toBe('climb');
    // Still holding the same key, he stays on the trunk rather than bouncing to and fro.
    go(90, { moveY: 1 }, inward);
    expect(player.mode).toBe('climb');
    go(20, { moveY: -1 }, inward);
    const before = { ...player.pos };
    const yaw = player.yaw;
    go(12, { moveX: 1 }, inward);
    expect((player.pos.x - before.x) * -Math.cos(yaw) + (player.pos.z - before.z) * Math.sin(yaw)).toBeGreaterThan(0.1);
    go(200, { moveY: 1 }, inward, () => player.mode === 'hang');
    expect(player.mode).toBe('hang');
  });
});
