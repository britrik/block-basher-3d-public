import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/math';
import { MOUNT_RANGE } from '../src/sim/friends';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';
import type { FriendState, InputFrame, Sim } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function step(sim: Sim, frames: number, input: InputFrame = STILL) {
  const events: ReturnType<Sim['drainEvents']> = [];
  for (let i = 0; i < frames; i += 1) {
    sim.step(input, sim.player.yaw, DT);
    events.push(...sim.drainEvents());
  }
  return events;
}

function putPlayerBy(sim: Sim, friend: FriendState, distance = 2.4): void {
  sim.player.pos.x = friend.pos.x;
  sim.player.pos.z = friend.pos.z - distance;
  sim.player.pos.y = sim.world.groundHeight(sim.player.pos.x, friend.pos.y + 1, sim.player.pos.z);
  if (!Number.isFinite(sim.player.pos.y)) sim.player.pos.y = friend.pos.y;
  sim.player.mode = 'ground';
  sim.player.riding = -1;
  sim.player.yaw = 0;
  sim.player.vel.x = 0;
  sim.player.vel.y = 0;
  sim.player.vel.z = 0;
}

function bop(sim: Sim, friend: FriendState) {
  for (const target of sim.targets) {
    target.alive = false;
    target.regrowIn = 999;
  }
  putPlayerBy(sim, friend);
  const events = step(sim, 1, { ...STILL, whack: true });
  events.push(...step(sim, 24));
  return events;
}

describe('animal friends', () => {
  it('bops a capybara into the parade without touching the chain', () => {
    const sim = createSim(createWorld(7));
    const capybara = sim.friends[0]!;
    const events = bop(sim, capybara);
    expect(capybara.mode).toBe('follow');
    expect(events.filter(event => event.type === 'friend' && event.id === capybara.id && event.action === 'bop')).toHaveLength(1);
    expect(events.some(event => event.type === 'friend' && event.id === capybara.id && event.action === 'join')).toBe(true);
    expect(sim.player.chain).toBe(0);
  });

  it('keeps a joined parade spaced behind a running player, waits in air, then resumes', () => {
    const sim = createSim(createWorld(11));
    const caps = sim.friends.slice(0, 5);
    for (const cap of caps) bop(sim, cap!);
    sim.player.pos.x = 0;
    sim.player.pos.y = sim.world.terrainHeight(0, 0);
    sim.player.pos.z = 0;
    sim.player.yaw = 0;
    step(sim, 8 * 60, { ...STILL, moveY: 1 });
    const ordered = [...caps].sort((a, b) => b.pos.z - a.pos.z);
    for (let i = 1; i < ordered.length; i += 1) {
      expect(Math.hypot(ordered[i]!.pos.x - ordered[i - 1]!.pos.x, ordered[i]!.pos.z - ordered[i - 1]!.pos.z)).toBeGreaterThan(0.8);
    }
    expect(caps.every(cap => Math.hypot(cap.pos.x - sim.player.pos.x, cap.pos.z - sim.player.pos.z) < 22)).toBe(true);

    sim.player.mode = 'glide';
    sim.player.pos.y += 30;
    sim.player.speed = 19;
    sim.player.vel.y = 0;
    step(sim, 45);
    expect(caps.every(cap => cap.mode === 'wait')).toBe(true);
    sim.player.mode = 'ground';
    sim.player.pos.y = sim.world.terrainHeight(sim.player.pos.x, sim.player.pos.z);
    step(sim, 3);
    expect(caps.every(cap => cap.mode === 'follow')).toBe(true);
  });

  it('marks a landing on his back as a bounce, so the friend squashes down', () => {
    for (const id of [0, 5]) {
      const sim = createSim(createWorld(7));
      const friend = sim.friends[id]!;
      putPlayerBy(sim, friend, 0);
      sim.player.mode = 'air';
      sim.player.pos.y = friend.pos.y + 3;
      sim.player.vel.y = -8;
      const events = step(sim, 30);
      expect(events.some(event => event.type === 'friend' && event.action === 'bounce' && event.id === id)).toBe(true);
      expect(friend.bopDir.y).toBeLessThan(-0.5);
      bop(sim, friend);
      expect(friend.bopDir.y).toBe(0);
    }
  });

  it('lets a leopard pounce break a target and raise the chain, but never pounce on a gong', () => {
    const sim = createSim(createWorld(13));
    const leopard = sim.friends[5]!;
    const target = sim.targets.find(candidate => candidate.def.kind === 'boulder')!;
    const gong = sim.targets.find(candidate => candidate.def.kind === 'gong')!;
    bop(sim, leopard);
    sim.player.pos.x = leopard.pos.x;
    sim.player.pos.z = leopard.pos.z - 2;
    sim.player.pos.y = leopard.pos.y;
    target.alive = true;
    target.hitsLeft = 3;
    target.def.pos.x = leopard.pos.x + 5;
    target.def.pos.y = leopard.pos.y;
    target.def.pos.z = leopard.pos.z;
    gong.alive = true;
    gong.def.pos.x = leopard.pos.x + 1;
    gong.def.pos.y = leopard.pos.y;
    gong.def.pos.z = leopard.pos.z;
    const events: ReturnType<Sim['drainEvents']> = [];
    let heading = Number.NaN;
    for (let i = 0; i < 80; i += 1) {
      const pouncing = leopard.mode === 'pounce';
      const from = { x: leopard.pos.x, z: leopard.pos.z };
      events.push(...step(sim, 1));
      // A second pounce can start from on top of the same boulder, with no direction to face.
      if (!pouncing || Math.hypot(target.def.pos.x - from.x, target.def.pos.z - from.z) < 0.05) continue;
      heading = Math.atan2(target.def.pos.x - from.x, target.def.pos.z - from.z);
      expect(Math.cos(leopard.yaw - heading)).toBeGreaterThan(0.99);
    }
    expect(heading).not.toBeNaN();
    expect(events.some(event => event.type === 'friend' && event.action === 'pounce' && event.id === leopard.id)).toBe(true);
    expect(events.some(event => event.type === 'hit' && event.id === target.def.id && event.broke)).toBe(true);
    expect(events.some(event => event.type === 'gong')).toBe(false);
    expect(sim.player.chain).toBeGreaterThan(0);
  });

  it('wakes, breathes escort fire, and mounts from a fall, glide and ground jump', () => {
    for (const approach of ['fall', 'glide', 'ground'] as const) {
      const sim = createSim(createWorld(17));
      const dragon = sim.friends[8]!;
      let events = bop(sim, dragon);
      expect(dragon.mode).toBe('fly');
      expect(events.some(event => event.type === 'friend' && event.action === 'bop' && event.id === dragon.id)).toBe(true);

      const target = sim.targets[0]!;
      target.alive = true;
      target.hitsLeft = 1;
      target.def.pos.x = dragon.pos.x + Math.sin(dragon.yaw) * 8;
      target.def.pos.y = dragon.pos.y;
      target.def.pos.z = dragon.pos.z + Math.cos(dragon.yaw) * 8;
      dragon.sinceFire = 3;
      events = step(sim, 2);
      expect(events.some(event => event.type === 'fire' && event.id === dragon.id)).toBe(true);

      sim.player.pos.x = dragon.pos.x;
      sim.player.pos.y = approach === 'ground' ? dragon.pos.y : dragon.pos.y + 1.8;
      sim.player.pos.z = dragon.pos.z;
      sim.player.vel.y = approach === 'fall' ? -3 : 0;
      sim.player.mode = approach === 'glide' ? 'glide' : approach === 'fall' ? 'air' : 'ground';
      events = step(sim, 1, { ...STILL, jump: approach === 'ground' });
      if (approach === 'ground') events.push(...step(sim, 24));
      expect(sim.player.riding).toBe(dragon.id);
      expect(sim.player.mode).toBe('glide');
      expect(events.some(event => event.type === 'friend' && event.action === 'mount')).toBe(true);
    }
  });

  it('keeps a ridden dragon finite, above its floor and below the ceiling for sixty seconds', () => {
    for (const seed of [3, 29, 101]) {
      const sim = createSim(createWorld(seed));
      const dragon = sim.friends[8]!;
      putPlayerBy(sim, dragon, 0);
      step(sim, 1, { ...STILL, jump: true });
      step(sim, 24);
      expect(sim.player.riding).toBe(8);
      const rng = makeRng(seed ^ 91);
      const input = { ...STILL };
      for (let frame = 0; frame < 60 * 60; frame += 1) {
        if (frame % 23 === 0) {
          input.moveX = rng() * 2 - 1;
          input.moveY = rng() * 2 - 1;
        }
        sim.step(input, sim.player.yaw, DT);
        const ground = sim.world.groundHeight(sim.player.pos.x, sim.player.pos.y, sim.player.pos.z);
        expect(Number.isFinite(sim.player.pos.x + sim.player.pos.y + sim.player.pos.z)).toBe(true);
        expect(sim.player.mode).not.toBe('rescue');
        expect(sim.player.pos.y).toBeLessThanOrEqual(121.001);
        // It takes off from the ground, so it has a moment to reach its cruising height.
        const clear = sim.player.modeTime < 0.6 ? 1.34 : 3.54;
        if (Number.isFinite(ground)) expect(sim.player.pos.y).toBeGreaterThanOrEqual(ground + clear);
      }
    }
  });

  it('leads a parade beneath a floating island without snapping followers to its top', () => {
    const sim = createSim(createWorld(61));
    const island = sim.world.islands[0]!;
    const cap = sim.friends[0]!;
    sim.player.pos.x = island.x;
    sim.player.pos.z = island.z - island.radius - 9;
    sim.player.pos.y = sim.world.terrainHeight(sim.player.pos.x, sim.player.pos.z);
    sim.player.mode = 'ground';
    sim.player.yaw = 0;
    cap.mode = 'follow';
    cap.pos.x = sim.player.pos.x;
    cap.pos.z = sim.player.pos.z - 3;
    cap.pos.y = sim.world.terrainHeight(cap.pos.x, cap.pos.z);
    const startZ = cap.pos.z;
    for (let frame = 0; frame < 6 * 60; frame += 1) {
      sim.step({ ...STILL, moveY: 1 }, 0, DT);
      const terrain = sim.world.terrainHeight(cap.pos.x, cap.pos.z);
      expect(Math.abs(cap.pos.y - terrain)).toBeLessThan(1);
    }
    expect(cap.pos.z - startZ).toBeGreaterThan(18);
  });

  it('returns home by trotting, only teleports when both player distances exceed seventy metres, and can be re-invited', () => {
    const sim = createSim(createWorld(63));
    const leopard = sim.friends[5]!;
    leopard.mode = 'follow';
    leopard.pos.x = -100;
    leopard.pos.z = -100;
    leopard.pos.y = sim.world.terrainHeight(-100, -100);
    sim.player.pos.x = 0;
    sim.player.pos.z = 0;
    sim.player.pos.y = sim.world.terrainHeight(0, 0);
    step(sim, 1);
    expect(leopard.mode).toBe('idle');
    const before = { x: leopard.pos.x, z: leopard.pos.z };
    step(sim, 1);
    expect(Math.hypot(leopard.pos.x - before.x, leopard.pos.z - before.z)).toBeLessThanOrEqual(10 * DT + 0.02);

    const events = bop(sim, leopard);
    expect(leopard.mode).toBe('follow');
    expect(events.some(event => event.type === 'friend' && event.action === 'join' && event.id === leopard.id)).toBe(true);

    const farSim = createSim(createWorld(64));
    const farLeopard = farSim.friends[5]!;
    farLeopard.mode = 'follow';
    farLeopard.pos.x = -100;
    farLeopard.pos.z = -100;
    farLeopard.pos.y = farSim.world.terrainHeight(-100, -100);
    farSim.player.pos.x = 145;
    farSim.player.pos.z = -90;
    farSim.player.pos.y = farSim.world.terrainHeight(145, -90);
    step(farSim, 1);
    expect(Math.hypot(farLeopard.pos.x - 30, farLeopard.pos.z - 24)).toBeLessThan(1);
  });

  it('limits catch-up hops and settles a stopped parade exactly, facing the player', () => {
    const sim = createSim(createWorld(65));
    const cap = sim.friends[0]!;
    cap.mode = 'follow';
    cap.pos.x = -100;
    cap.pos.z = 0;
    cap.pos.y = sim.world.terrainHeight(-100, 0);
    step(sim, 1);
    expect(Math.hypot(cap.pos.x - sim.player.pos.x, cap.pos.z - sim.player.pos.z)).toBeLessThanOrEqual(45);
    let previousX = cap.pos.x;
    let previousZ = cap.pos.z;
    for (let frame = 0; frame < 90; frame += 1) {
      step(sim, 1);
      expect(Math.hypot(cap.pos.x - previousX, cap.pos.z - previousZ)).toBeLessThanOrEqual(45 / 60 + 0.02);
      previousX = cap.pos.x;
      previousZ = cap.pos.z;
    }

    sim.player.pos.x = 0;
    sim.player.pos.z = 0;
    sim.player.pos.y = sim.world.terrainHeight(0, 0);
    cap.pos.x = 0;
    cap.pos.z = -3;
    cap.pos.y = sim.world.terrainHeight(0, -3);
    cap.mode = 'follow';
    step(sim, 4 * 60);
    expect(cap.speed).toBe(0);
    const facing = Math.atan2(sim.player.pos.x - cap.pos.x, sim.player.pos.z - cap.pos.z);
    expect(Math.abs(Math.atan2(Math.sin(cap.yaw - facing), Math.cos(cap.yaw - facing)))).toBeLessThan(0.08);
  });

  it('gives idle animals real deterministic sits and fully settles an idle dragon', () => {
    const sim = createSim(createWorld(67));
    const longestSit = new Int32Array(2);
    const currentSit = new Int32Array(2);
    for (let frame = 0; frame < 90 * 60; frame += 1) {
      sim.step(STILL, 0, DT);
      for (const [slot, id] of [0, 5].entries()) {
        if (sim.friends[id]!.speed === 0) currentSit[slot] += 1;
        else currentSit[slot] = 0;
        longestSit[slot] = Math.max(longestSit[slot]!, currentSit[slot]!);
      }
    }
    expect(longestSit[0]).toBeGreaterThanOrEqual(4 * 60);
    expect(longestSit[1]).toBeGreaterThanOrEqual(6 * 60);

    const dragon = sim.friends[8]!;
    dragon.mode = 'idle';
    dragon.pitch = 0.8;
    dragon.bank = -0.7;
    dragon.speed = 12;
    dragon.vel.x = 8;
    dragon.vel.y = 4;
    dragon.vel.z = -3;
    step(sim, 3 * 60);
    expect(Math.abs(dragon.pitch)).toBeLessThan(0.01);
    expect(Math.abs(dragon.bank)).toBeLessThan(0.01);
    expect(dragon.speed).toBe(0);
    expect(Math.hypot(dragon.vel.x, dragon.vel.y, dragon.vel.z)).toBe(0);
  });

  it('keeps an escort dragon above its own surface and steers loosely around trunks', () => {
    const sim = createSim(createWorld(70));
    const dragon = sim.friends[8]!;
    bop(sim, dragon);
    for (const target of sim.targets) {
      target.alive = false;
      target.regrowIn = 999;
    }
    const tree = sim.world.trees.find(candidate => candidate.trunkHeight > 4)!;
    const heading = 0.7;
    const forwardX = Math.sin(heading);
    const forwardZ = Math.cos(heading);
    dragon.pos.x = tree.x - forwardX * 10;
    dragon.pos.z = tree.z - forwardZ * 10;
    dragon.pos.y = sim.world.terrainHeight(dragon.pos.x, dragon.pos.z) + 1.5;
    dragon.yaw = heading;
    dragon.pitch = 0;
    dragon.speed = 20;
    const desiredX = tree.x + forwardX * 9;
    const desiredZ = tree.z + forwardZ * 9;
    sim.player.yaw = heading;
    sim.player.pos.x = desiredX + Math.cos(heading) * 5;
    sim.player.pos.z = desiredZ - Math.sin(heading) * 5;
    sim.player.pos.y = sim.world.terrainHeight(sim.player.pos.x, sim.player.pos.z);
    sim.player.mode = 'ground';
    let maximumBank = 0;
    const startProgress = dragon.pos.x * forwardX + dragon.pos.z * forwardZ;
    for (let frame = 0; frame < 3 * 60; frame += 1) {
      step(sim, 1);
      const ground = sim.world.groundHeight(dragon.pos.x, dragon.pos.y, dragon.pos.z);
      // Close to a player who is standing still it comes in to land.
      const near = Math.hypot(dragon.pos.x - sim.player.pos.x, dragon.pos.z - sim.player.pos.z) < 11;
      if (Number.isFinite(ground) && !near) expect(dragon.pos.y).toBeGreaterThanOrEqual(ground + 1.49);
      if (dragon.pos.y < tree.y + tree.trunkHeight + 1 && dragon.pos.y + 2 > tree.y) {
        expect(Math.hypot(dragon.pos.x - tree.x, dragon.pos.z - tree.z)).toBeGreaterThan(tree.trunkRadius + 1.15);
      }
      maximumBank = Math.max(maximumBank, Math.abs(dragon.bank));
    }
    const progress = dragon.pos.x * forwardX + dragon.pos.z * forwardZ - startProgress;
    expect(progress).toBeGreaterThan(8);
    expect(maximumBank).toBeGreaterThan(0.08);
  });

  it('aims escort and swing fire at the target and banks visibly while turning', () => {
    const sim = createSim(createWorld(69));
    const dragon = sim.friends[8]!;
    bop(sim, dragon);
    for (const target of sim.targets) {
      target.alive = false;
      target.regrowIn = 999;
    }
    sim.player.pos.x = dragon.pos.x + 6;
    sim.player.pos.y = sim.world.terrainHeight(sim.player.pos.x, dragon.pos.z + 8);
    sim.player.pos.z = dragon.pos.z + 8;
    const target = sim.targets[0]!;
    target.alive = true;
    target.hitsLeft = 1;
    dragon.yaw = 0;
    dragon.pitch = 0;
    target.def.pos.x = dragon.pos.x + Math.sin(45 * Math.PI / 180) * 10;
    target.def.pos.y = dragon.pos.y;
    target.def.pos.z = dragon.pos.z + Math.cos(45 * Math.PI / 180) * 10;
    dragon.sinceFire = 3;
    let events = step(sim, 1);
    const escort = events.find(event => event.type === 'fire');
    expect(escort?.type).toBe('fire');
    if (escort?.type === 'fire') {
      const toTargetX = target.def.pos.x - escort.pos.x;
      const toTargetY = target.def.pos.y + target.def.height * 0.5 - escort.pos.y;
      const toTargetZ = target.def.pos.z - escort.pos.z;
      const dot = (escort.dir.x * toTargetX + escort.dir.y * toTargetY + escort.dir.z * toTargetZ) / Math.hypot(toTargetX, toTargetY, toTargetZ);
      expect(dot).toBeGreaterThan(0.995);
    }
    step(sim, 30);
    expect(Math.abs(dragon.bank)).toBeGreaterThan(0.05);

    target.alive = true;
    target.hitsLeft = 1;
    dragon.pos.x = sim.player.pos.x;
    dragon.pos.y = sim.player.pos.y + 2;
    dragon.pos.z = sim.player.pos.z;
    dragon.yaw = 0;
    dragon.pitch = 0;
    sim.player.pos.x = dragon.pos.x;
    sim.player.pos.y = dragon.pos.y + 1.35;
    sim.player.pos.z = dragon.pos.z;
    sim.player.mode = 'glide';
    sim.player.modeTime = 2;
    sim.player.riding = dragon.id;
    sim.player.yaw = 0;
    sim.player.pitch = 0;
    sim.player.speed = 19;
    sim.player.vel.x = 0;
    sim.player.vel.y = 0;
    sim.player.vel.z = 19;
    dragon.mode = 'ridden';
    const angle = 20 * Math.PI / 180;
    target.def.pos.x = dragon.pos.x + Math.sin(angle) * 12;
    target.def.pos.y = dragon.pos.y;
    target.def.pos.z = dragon.pos.z + Math.cos(angle) * 12;
    events = step(sim, 1, { ...STILL, whack: true });
    const swingFire = events.find(event => event.type === 'fire');
    expect(swingFire?.type).toBe('fire');
    if (swingFire?.type === 'fire') {
      const targetY = target.def.pos.y + target.def.height * 0.5;
      const dx = target.def.pos.x - swingFire.pos.x;
      const dy = targetY - swingFire.pos.y;
      const dz = target.def.pos.z - swingFire.pos.z;
      const length = Math.hypot(dx, dy, dz);
      const targetX = dx / length;
      const targetVertical = dy / length;
      const targetZ = dz / length;
      const baseHorizontal = Math.cos(dragon.pitch);
      const baseX = Math.sin(dragon.yaw) * baseHorizontal;
      const baseY = Math.sin(dragon.pitch);
      const baseZ = Math.cos(dragon.yaw) * baseHorizontal;
      const before = Math.acos(Math.max(-1, Math.min(1, baseX * targetX + baseY * targetVertical + baseZ * targetZ)));
      const after = Math.acos(Math.max(-1, Math.min(1, swingFire.dir.x * targetX + swingFire.dir.y * targetVertical + swingFire.dir.z * targetZ)));
      expect(after).toBeLessThanOrEqual(Math.max(0, before - 11.5 * Math.PI / 180));
    }
  });

  it('fires through at most eight targets in front, never one behind, then dismounts into a normal glide', () => {
    const sim = createSim(createWorld(23));
    const dragon = sim.friends[8]!;
    putPlayerBy(sim, dragon, 0);
    step(sim, 1, { ...STILL, jump: true });
    step(sim, 24);
    sim.player.yaw = 0;
    dragon.yaw = 0;
    const candidates = sim.targets.slice(0, 10);
    candidates.forEach((target, index) => {
      target.alive = true;
      target.hitsLeft = 1;
      target.def.pos.x = (index - 4.5) * 0.25;
      target.def.pos.y = dragon.pos.y;
      target.def.pos.z = dragon.pos.z + 8 + index * 0.4;
    });
    const behind = sim.targets[10]!;
    behind.alive = true;
    behind.def.pos.x = dragon.pos.x;
    behind.def.pos.y = dragon.pos.y;
    behind.def.pos.z = dragon.pos.z - 5;
    let events = step(sim, 1, { ...STILL, whack: true });
    events.push(...step(sim, 30));
    expect(events.filter(event => event.type === 'hit' && candidates.some(target => target.def.id === event.id)).length).toBeLessThanOrEqual(8);
    expect(events.some(event => event.type === 'hit' && event.id === behind.def.id)).toBe(false);

    step(sim, 1, { ...STILL, jump: true });
    step(sim, 1);
    events = step(sim, 1, { ...STILL, jump: true });
    expect(sim.player.riding).toBe(-1);
    expect(sim.player.mode).toBe('glide');
    expect(events.some(event => event.type === 'glideOpen')).toBe(true);
  });

  it('brings the parade up the cliff to a player who has landed on the ridge', () => {
    const sim = createSim(createWorld(19));
    const cap = sim.friends[0]!;
    bop(sim, cap);
    cap.pos.x = 0;
    cap.pos.z = 80;
    cap.pos.y = sim.world.terrainHeight(0, 80);
    sim.player.pos.x = 0;
    sim.player.pos.z = 118;
    sim.player.pos.y = sim.world.terrainHeight(0, 118);
    sim.player.mode = 'ground';
    sim.player.yaw = Math.PI;
    let largest = 0;
    for (let i = 0; i < 20 * 60; i += 1) {
      const { x, y, z } = cap.pos;
      step(sim, 1);
      largest = Math.max(largest, Math.hypot(cap.pos.x - x, cap.pos.y - y, cap.pos.z - z));
    }
    expect(Math.hypot(cap.pos.x - sim.player.pos.x, cap.pos.z - sim.player.pos.z)).toBeLessThan(10);
    expect(Math.abs(cap.pos.y - sim.player.pos.y)).toBeLessThan(6);
    expect(largest).toBeLessThan(3);
  });

  it('rings a gong once per swing from dragonback and keeps the rider in line', () => {
    const sim = createSim(createWorld());
    const dragon = sim.friends[8]!;
    putPlayerBy(sim, dragon);
    step(sim, 1, { ...STILL, jump: true });
    step(sim, 30);
    expect(sim.player.riding).toBe(8);
    const gong = sim.targets.find(target => target.def.kind === 'gong')!;
    sim.player.pos.x = gong.def.pos.x;
    sim.player.pos.y = gong.def.pos.y + 1.5;
    sim.player.pos.z = gong.def.pos.z - 4;
    sim.player.yaw = 0;
    sim.player.pitch = -0.3;
    const events: ReturnType<Sim['drainEvents']> = [];
    for (let i = 0; i < 18; i += 1) {
      events.push(...step(sim, 1, { ...STILL, whack: i < 2 }));
      expect(Math.abs(sim.player.pitch - dragon.pitch)).toBeLessThan(0.02);
    }
    expect(events.filter(event => event.type === 'gong')).toHaveLength(1);
  });

  it('lands beside a player who has hopped off, waits, and can be climbed on again', () => {
    let landed = 0;
    let tried = 0;
    const rng = makeRng(77);
    for (let trial = 0; trial < 40; trial += 1) {
      const sim = createSim(createWorld());
      const dragon = sim.friends[trial % 2 === 0 ? 8 : 9]!;
      const x = rng() * 180 - 90;
      const z = rng() * 180 - 90;
      const ground = sim.world.terrainHeight(x, z);
      if (Math.hypot(x, z) > 105 || ground < -1.5) continue;
      sim.player.pos.x = x;
      sim.player.pos.z = z;
      sim.player.pos.y = ground + 9;
      sim.player.mode = 'glide';
      sim.player.riding = dragon.id;
      sim.player.yaw = rng() * 6;
      dragon.mode = 'ridden';
      step(sim, 1);
      step(sim, 1, { ...STILL, jump: true });
      expect(sim.player.riding).toBe(-1);
      tried += 1;
      let jump = 0;
      for (let i = 0; i < 9 * 60 && (dragon.mode as string) !== 'wait'; i += 1) {
        const before = { ...dragon.pos };
        step(sim, 1);
        jump = Math.max(jump, Math.hypot(dragon.pos.x - before.x, dragon.pos.y - before.y, dragon.pos.z - before.z));
      }
      expect(jump).toBeLessThan(1.2);
      if ((dragon.mode as string) !== 'wait') continue;
      landed += 1;
      expect(Math.hypot(dragon.pos.x - sim.player.pos.x, dragon.pos.z - sim.player.pos.z)).toBeLessThan(MOUNT_RANGE - 0.3);
      expect(Math.abs(dragon.pos.y - sim.world.groundHeight(dragon.pos.x, dragon.pos.y + 0.5, dragon.pos.z))).toBeLessThan(0.3);
      step(sim, 5 * 60);
      expect(dragon.mode).toBe('wait');
      step(sim, 1, { ...STILL, jump: true });
      step(sim, 40);
      expect(sim.player.riding).toBe(dragon.id);
    }
    expect(tried).toBeGreaterThan(20);
    expect(landed / tried).toBeGreaterThan(0.85);
  });

  it('takes off after a player who runs on, and lands again when he stops', () => {
    const sim = createSim(createWorld());
    const dragon = sim.friends[8]!;
    bop(sim, dragon);
    step(sim, 6 * 60);
    expect(dragon.mode).toBe('wait');
    sim.player.yaw = Math.PI;
    step(sim, 150, { ...STILL, moveY: 1 });
    expect(dragon.mode).toBe('fly');
    step(sim, 8 * 60);
    expect(dragon.mode).toBe('wait');
  });
});
