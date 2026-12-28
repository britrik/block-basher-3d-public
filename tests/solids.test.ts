import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/math';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';
import type { InputFrame, Sim } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function silenceBreakables(sim: Sim): void {
  for (const target of sim.targets) {
    target.alive = false;
    target.regrowIn = 1e6;
  }
}

function swing(sim: Sim) {
  const events: ReturnType<Sim['drainEvents']> = [];
  sim.step({ ...STILL, whack: true }, sim.player.yaw, DT);
  events.push(...sim.drainEvents());
  for (let frame = 0; frame < 22; frame += 1) {
    sim.step(STILL, sim.player.yaw, DT);
    events.push(...sim.drainEvents());
  }
  return events;
}

function forceRide(sim: Sim, x: number, y: number, z: number, yaw: number, speed = 32): void {
  const dragon = sim.friends[8]!;
  sim.player.pos.x = x;
  sim.player.pos.y = y;
  sim.player.pos.z = z;
  sim.player.mode = 'glide';
  sim.player.modeTime = 2;
  sim.player.riding = dragon.id;
  sim.player.yaw = yaw;
  sim.player.pitch = 0;
  sim.player.bank = 0;
  sim.player.speed = speed;
  sim.player.vel.x = Math.sin(yaw) * speed;
  sim.player.vel.y = 0;
  sim.player.vel.z = Math.cos(yaw) * speed;
  dragon.mode = 'ridden';
}

function angleDelta(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

describe('solid scenery', () => {
  it('slides a runner and glider past a trunk from 24 directions at 11, 24 and 45 m/s', () => {
    const world = createWorld(7);
    const tree = world.trees.find(candidate => candidate.trunkHeight > 4)!;
    for (const mode of ['ground', 'glide'] as const) {
      for (const speed of [11, 24, 45]) {
        for (let direction = 0; direction < 24; direction += 1) {
          const sim = createSim(world);
          silenceBreakables(sim);
          const angle = direction / 24 * Math.PI * 2;
          const startDistance = tree.trunkRadius + 5;
          sim.player.pos.x = tree.x + Math.sin(angle) * startDistance;
          sim.player.pos.z = tree.z + Math.cos(angle) * startDistance;
          sim.player.pos.y = mode === 'ground'
            ? world.groundHeight(sim.player.pos.x, tree.y + 2, sim.player.pos.z)
            : tree.y + 1.2;
          sim.player.mode = mode;
          sim.player.yaw = angle + Math.PI;
          sim.player.pitch = 0;
          sim.player.speed = speed;
          sim.player.vel.x = Math.sin(sim.player.yaw) * speed;
          sim.player.vel.y = 0;
          sim.player.vel.z = Math.cos(sim.player.yaw) * speed;
          let stoppedFrames = 0;
          let longestStop = 0;
          for (let frame = 0; frame < 150; frame += 1) {
            const input = sim.player.mode === 'ground' ? { ...STILL, moveY: 1 } : STILL;
            sim.step(input, sim.player.yaw, DT);
            const horizontal = Math.hypot(sim.player.vel.x, sim.player.vel.z);
            if (horizontal < 0.5) stoppedFrames += 1;
            else stoppedFrames = 0;
            longestStop = Math.max(longestStop, stoppedFrames);
            const distance = Math.hypot(sim.player.pos.x - tree.x, sim.player.pos.z - tree.z);
            const verticallyInside = sim.player.pos.y < tree.y + tree.trunkHeight && sim.player.pos.y + 1.4 > tree.y;
            if (verticallyInside) expect(distance).toBeGreaterThanOrEqual(tree.trunkRadius + 0.449);
          }
          expect(longestStop).toBeLessThanOrEqual(30);
          expect(Math.hypot(sim.player.pos.x - tree.x, sim.player.pos.z - tree.z)).toBeGreaterThan(tree.trunkRadius + 0.45);
        }
      }
    }
  });

  it('rides beneath every island without seeing its top as a floor', () => {
    for (const island of createWorld(71).islands) {
      for (const clearance of [4, 8]) {
        const sim = createSim(createWorld(71));
        const underside = island.y - island.depth;
        const y = underside - clearance;
        const startX = island.x - island.radius - 10;
        forceRide(sim, startX, y, island.z, Math.PI / 2, 24);
        let previousY = y;
        for (let frame = 0; frame < 4 * 60; frame += 1) {
          sim.step(STILL, sim.player.yaw, DT);
          expect(Math.abs(sim.player.pos.y - previousY)).toBeLessThanOrEqual(1);
          expect(sim.player.vel.x).toBeGreaterThan(0);
          previousY = sim.player.pos.y;
        }
        expect(sim.player.pos.x).toBeGreaterThan(island.x + island.radius);
      }
    }
  });

  it('rides smoothly over the cliff and steers smoothly around island sides and dense trunks', () => {
    const routes: Array<{ x: number; y: number; z: number; yaw: number; frames: number }> = [];
    const world = createWorld(73);
    for (const x of [-55, -20, 18]) {
      const z = 76;
      routes.push({ x, y: world.terrainHeight(x, z) + 3.55, z, yaw: 0, frames: 180 });
    }
    for (const island of world.islands) {
      routes.push({ x: island.x, y: island.y, z: island.z + island.radius + 11, yaw: Math.PI, frames: 150 });
    }
    for (let index = 0; index < 18; index += 1) {
      const tree = world.trees[index]!;
      const angle = index / 18 * Math.PI * 2;
      const startX = tree.x + Math.sin(angle) * 12;
      const startZ = tree.z + Math.cos(angle) * 12;
      routes.push({
        x: startX,
        y: world.terrainHeight(startX, startZ) + 3.55,
        z: startZ,
        yaw: angle + Math.PI,
        frames: 120,
      });
    }

    for (const route of routes) {
      const sim = createSim(world);
      forceRide(sim, route.x, route.y, route.z, route.yaw);
      const startX = route.x;
      const startZ = route.z;
      let oldX = route.x;
      let oldY = route.y;
      let oldZ = route.z;
      let oldYaw = route.yaw;
      let oldDirection = route.yaw;
      for (let frame = 0; frame < route.frames; frame += 1) {
        sim.step(STILL, sim.player.yaw, DT);
        const dx = sim.player.pos.x - oldX;
        const dy = sim.player.pos.y - oldY;
        const dz = sim.player.pos.z - oldZ;
        expect(Math.hypot(dx, dy, dz)).toBeLessThanOrEqual(0.8);
        expect(Math.abs(angleDelta(sim.player.yaw, oldYaw))).toBeLessThanOrEqual(3.2 * DT + 1e-5);
        const horizontal = Math.hypot(sim.player.vel.x, sim.player.vel.z);
        if (horizontal > 0.1) {
          const direction = Math.atan2(sim.player.vel.x, sim.player.vel.z);
          expect(Math.abs(angleDelta(direction, oldDirection))).toBeLessThanOrEqual(12 * Math.PI / 180 + 1e-5);
          oldDirection = direction;
        }
        oldX = sim.player.pos.x;
        oldY = sim.player.pos.y;
        oldZ = sim.player.pos.z;
        oldYaw = sim.player.yaw;
      }
      const progress = (sim.player.pos.x - startX) * Math.sin(route.yaw) + (sim.player.pos.z - startZ) * Math.cos(route.yaw);
      expect(progress).toBeGreaterThan(8);
    }
  });

  it('answers a swing at all 150 trunks and eight mushroom stems from four sides exactly once', () => {
    const sim = createSim(createWorld(31));
    silenceBreakables(sim);
    for (const friend of sim.friends) {
      friend.pos.x = 145;
      friend.pos.z = -40 + friend.id * 3;
    }
    for (const tree of sim.world.trees) {
      for (let side = 0; side < 4; side += 1) {
        const angle = side * Math.PI / 2;
        const distance = tree.trunkRadius + 2.5;
        sim.player.pos.x = tree.x + Math.sin(angle) * distance;
        sim.player.pos.z = tree.z + Math.cos(angle) * distance;
        sim.player.pos.y = sim.world.groundHeight(sim.player.pos.x, tree.y + 2, sim.player.pos.z);
        if (!Number.isFinite(sim.player.pos.y)) sim.player.pos.y = tree.y;
        sim.player.mode = 'ground';
        sim.player.vel.x = 0;
        sim.player.vel.y = 0;
        sim.player.vel.z = 0;
        sim.player.yaw = angle + Math.PI;
        const contacts = swing(sim).filter(event => event.type === 'clonk' || event.type === 'hit' || event.type === 'friend');
        expect(contacts.filter(event => event.type === 'clonk')).toHaveLength(1);
      }
    }
    for (let index = 0; index < sim.world.bouncePads.length; index += 1) {
      const pad = sim.world.bouncePads[index]!;
      const stemRadius = pad.radius * 0.42;
      for (let side = 0; side < 4; side += 1) {
        const angle = side * Math.PI / 2;
        const distance = stemRadius + 2.4;
        sim.player.pos.x = pad.pos.x + Math.sin(angle) * distance;
        sim.player.pos.z = pad.pos.z + Math.cos(angle) * distance;
        sim.player.pos.y = sim.world.terrainHeight(sim.player.pos.x, sim.player.pos.z);
        sim.player.mode = 'ground';
        sim.player.vel.x = 0;
        sim.player.vel.y = 0;
        sim.player.vel.z = 0;
        sim.player.yaw = angle + Math.PI;
        const clonks = swing(sim).filter(event => event.type === 'clonk');
        expect(clonks).toHaveLength(1);
        expect(clonks[0]?.type === 'clonk' ? clonks[0].surface : '').toBe('mushroom');
      }
    }
  });

  it('clonks rock at an island cliff and gives no contact in open meadow', () => {
    const sim = createSim(createWorld(41));
    silenceBreakables(sim);
    const island = sim.world.islands[0]!;
    sim.player.pos.x = island.x;
    sim.player.pos.y = island.y - 1;
    sim.player.pos.z = island.z + island.radius + 2.4;
    sim.player.mode = 'air';
    sim.player.yaw = Math.PI;
    sim.player.vel.x = 0;
    sim.player.vel.y = 0;
    sim.player.vel.z = 0;
    let events = swing(sim);
    expect(events.some(event => event.type === 'clonk' && event.surface === 'rock')).toBe(true);

    sim.player.pos.x = 0;
    sim.player.pos.y = sim.world.terrainHeight(0, -30);
    sim.player.pos.z = -30;
    sim.player.mode = 'ground';
    sim.player.yaw = Math.PI;
    sim.player.vel.x = 0;
    sim.player.vel.y = 0;
    sim.player.vel.z = 0;
    events = swing(sim);
    expect(events.some(event => event.type === 'clonk' || event.type === 'hit' || event.type === 'friend')).toBe(false);
  });

  it('survives five minutes of random mashing without invalid or trapped state and keeps mean steps cheap', () => {
    const sim = createSim(createWorld(53));
    const rng = makeRng(0x51d5);
    const input = { ...STILL };
    let elapsed = 0;
    let slowest = 0;
    for (let frame = 0; frame < 5 * 60 * 60; frame += 1) {
      if (frame % 17 === 0) {
        input.moveX = rng() * 2 - 1;
        input.moveY = rng() * 2 - 1;
        input.jump = rng() < 0.3;
        input.whack = rng() < 0.65;
      }
      if (frame % 17 === 2) {
        input.jump = false;
        input.whack = false;
      }
      const start = performance.now();
      sim.step(input, (rng() * 2 - 1) * Math.PI, DT);
      const duration = performance.now() - start;
      elapsed += duration;
      slowest = Math.max(slowest, duration);
      expect(Number.isFinite(sim.player.pos.x + sim.player.pos.y + sim.player.pos.z + sim.player.speed)).toBe(true);
      for (const friend of sim.friends) {
        expect(Number.isFinite(friend.pos.x + friend.pos.y + friend.pos.z + friend.speed)).toBe(true);
        if (friend.kind !== 'dragon' && friend.mode !== 'pounce') {
          const ground = sim.world.groundHeight(friend.pos.x, friend.pos.y + 0.4, friend.pos.z);
          expect(Number.isFinite(ground)).toBe(true);
          expect(friend.pos.y).toBeGreaterThanOrEqual(ground - 0.01);
        }
      }
      for (const tree of sim.world.trees) {
        if (sim.player.pos.y >= tree.y + tree.trunkHeight || sim.player.pos.y + 1.4 <= tree.y) continue;
        expect(Math.hypot(sim.player.pos.x - tree.x, sim.player.pos.z - tree.z)).toBeGreaterThanOrEqual(tree.trunkRadius + 0.449);
      }
    }
    expect(elapsed / (5 * 60 * 60)).toBeLessThan(0.15);
    expect(slowest).toBeLessThan(15);
  }, 20_000);

  it('knocks on the underside of every floating island', () => {
    const sim = createSim(createWorld());
    for (const island of sim.world.islands) {
      sim.player.pos.x = island.x;
      sim.player.pos.z = island.z;
      sim.player.pos.y = island.y - island.depth - 2.2;
      sim.player.vel.x = 0;
      sim.player.vel.y = 0;
      sim.player.vel.z = 0;
      sim.player.mode = 'air';
      const heard = [];
      for (let i = 0; i < 40; i += 1) {
        sim.step({ moveX: 0, moveY: 0, jump: false, whack: i === 0, lookX: 0, lookY: 0 }, 0, 1 / 60);
        heard.push(...sim.drainEvents());
      }
      expect(heard.some(event => event.type === 'clonk')).toBe(true);
    }
  });
});
