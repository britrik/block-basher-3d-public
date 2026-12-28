import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/math';
import { PlayerController, createPlayer } from '../src/sim/player';
import { createWorld } from '../src/sim/world';
import type { InputFrame, Island, PlayerState, SimEvent } from '../src/sim/types';

const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function controllerAt(state: PlayerState, events: SimEvent[] = []) {
  const world = createWorld();
  return { world, controller: new PlayerController(world, state, event => events.push(event)) };
}

function setGlide(player: PlayerState, yaw: number, pitch: number, speed = 45): void {
  player.mode = 'glide';
  player.yaw = yaw;
  player.pitch = pitch;
  player.speed = speed;
  player.vel.x = Math.sin(yaw) * Math.cos(pitch) * speed;
  player.vel.y = Math.sin(pitch) * speed;
  player.vel.z = Math.cos(yaw) * Math.cos(pitch) * speed;
}

function insideIsland(player: PlayerState, island: Island): boolean {
  const dx = player.pos.x - island.x;
  const dz = player.pos.z - island.z;
  const radial = Math.hypot(dx, dz);
  if (radial >= island.radius - 1e-5) return false;
  const q = radial / island.radius;
  const top = island.y + 0.6 * (1 - q * q);
  const underside = island.y - island.depth * (1 - q * q);
  return player.pos.y < top - 1e-4 && player.pos.y + 1.4 > underside + 1e-4;
}

function islandTop(island: Island, x: number, z: number): number {
  const q = Math.hypot(x - island.x, z - island.z) / island.radius;
  return island.y + 0.6 * (1 - q * q);
}

describe('swept movement', () => {
  it('survives 400 seeded 45 m/s dives at islands and the ridge from all sides', () => {
    const world = createWorld(7);
    const rng = makeRng(0x51de);

    for (let trial = 0; trial < 400; trial += 1) {
      const player = createPlayer(world);
      const controller = new PlayerController(world, player, () => undefined);
      const island = world.islands[trial % (world.islands.length + 1)];
      const angle = (trial % 16) / 16 * Math.PI * 2 + (rng() - 0.5) * 0.08;
      const targetX = island ? island.x : (rng() - 0.5) * 70;
      const targetZ = island ? island.z : 118;
      const targetY = island
        ? island.y - island.depth * (0.15 + rng() * 0.7)
        : world.terrainHeight(targetX, targetZ) + 0.2;
      const distance = island ? island.radius + 9 + rng() * 15 : 12 + rng() * 20;
      player.pos.x = targetX + Math.sin(angle) * distance;
      player.pos.z = targetZ + Math.cos(angle) * distance;
      player.pos.y = targetY + (rng() - 0.35) * 16;
      const dx = targetX - player.pos.x;
      const dz = targetZ - player.pos.z;
      const horizontal = Math.hypot(dx, dz);
      const yaw = Math.atan2(dx, dz);
      const pitch = Math.atan2(targetY - player.pos.y, horizontal);
      setGlide(player, yaw, pitch);

      const input = { ...STILL, moveY: pitch < 0 ? 1 : -1 };
      for (let frame = 0; frame < 150; frame += 1) {
        controller.step(input, yaw, 1 / 60);
        for (const candidate of world.islands) expect(insideIsland(player, candidate)).toBe(false);
        if (Math.hypot(player.pos.x, player.pos.z) < world.radius) {
          expect(player.pos.y).toBeGreaterThanOrEqual(world.terrainHeight(player.pos.x, player.pos.z) - 1e-3);
        }
      }
    }
  });
});

describe('player movement', () => {
  it('jumps about four metres and honours coyote time and the input buffer', () => {
    const world = createWorld();
    const player = createPlayer(world);
    const events: SimEvent[] = [];
    let controller = new PlayerController(world, player, event => events.push(event));
    controller.step({ ...STILL, jump: true }, 0, 1 / 60);
    let apex = player.pos.y;
    for (let i = 0; i < 180; i += 1) {
      controller.step({ ...STILL, jump: i < 60 }, 0, 1 / 60);
      apex = Math.max(apex, player.pos.y);
    }
    expect(apex).toBeGreaterThanOrEqual(3.6);
    expect(apex).toBeLessThanOrEqual(4.4);

    Object.assign(player, createPlayer(world));
    controller = new PlayerController(world, player, () => undefined);
    controller.step(STILL, 0, 1 / 60);
    player.mode = 'air';
    player.pos.y += 0.1;
    controller.step(STILL, 0, 0.04);
    controller.step({ ...STILL, jump: true }, 0, 1 / 60);
    expect(player.vel.y).toBeGreaterThan(13);

    Object.assign(player, createPlayer(world));
    player.mode = 'air';
    player.pos.y = 0.35;
    player.vel.y = -5;
    controller = new PlayerController(world, player, () => undefined);
    controller.step({ ...STILL, jump: true }, 0, 1 / 60);
    controller.step(STILL, 0, 1 / 60);
    expect(player.mode).toBe('air');
    expect(player.vel.y).toBeGreaterThan(5);
  });

  it('moves right towards negative X at camera yaw zero', () => {
    const player = createPlayer(createWorld());
    const { controller } = controllerAt(player);
    for (let i = 0; i < 30; i += 1) controller.step({ ...STILL, moveX: 1 }, 0, 1 / 60);
    expect(player.pos.x).toBeLessThan(-1);
    expect(Math.abs(player.pos.z)).toBeLessThan(0.05);
  });

  it('can run up the ridge ramp in under 25 seconds', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.pos.x = -84;
    player.pos.z = 118;
    player.pos.y = world.terrainHeight(player.pos.x, player.pos.z);
    player.yaw = Math.PI / 2;
    const controller = new PlayerController(world, player, () => undefined);
    for (let i = 0; i < 25 * 60 && player.pos.y < 44; i += 1) {
      controller.step({ ...STILL, moveY: 1 }, Math.PI / 2, 1 / 60);
    }
    expect(player.pos.y).toBeGreaterThanOrEqual(44);
  });

  it('dives past 38 m/s without boosts after jumping from the ridge and swoops', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.pos.x = 2;
    player.pos.z = 116;
    player.pos.y = world.terrainHeight(player.pos.x, player.pos.z);
    player.yaw = Math.PI;
    player.vel.z = -11;
    const controller = new PlayerController(world, player, () => undefined);

    controller.step({ ...STILL, jump: true, moveY: 1 }, Math.PI, 1 / 60);
    for (let frame = 0; frame < 29; frame += 1) {
      controller.step({ ...STILL, moveY: 1 }, Math.PI, 1 / 60);
    }
    controller.step({ ...STILL, jump: true, moveY: 1 }, Math.PI, 1 / 60);
    expect(player.mode).toBe('glide');

    const startY = player.pos.y;
    let lowY = startY;
    let maximumSpeed = player.speed;
    for (let i = 0; i < 300 && player.speed < 35; i += 1) {
      controller.step({ ...STILL, moveY: 1 }, Math.PI, 1 / 60);
      lowY = Math.min(lowY, player.pos.y);
      maximumSpeed = Math.max(maximumSpeed, player.speed);
    }
    for (let i = 0; i < 360 && player.mode === 'glide'; i += 1) {
      controller.step(STILL, Math.PI, 1 / 60);
      lowY = Math.min(lowY, player.pos.y);
      maximumSpeed = Math.max(maximumSpeed, player.speed);
    }
    expect(maximumSpeed).toBeGreaterThanOrEqual(38);
    const lost = startY - lowY;
    expect(player.pos.y - lowY).toBeGreaterThanOrEqual(lost * 0.45);
  });

  it('leaves the ground instead of snapping down island and ridge drops', () => {
    const world = createWorld();
    for (const island of world.islands) {
      const player = createPlayer(world);
      player.pos.x = island.x;
      player.pos.z = island.z + island.radius - 0.03;
      player.pos.y = islandTop(island, player.pos.x, player.pos.z);
      player.vel.z = 11;
      const controller = new PlayerController(world, player, () => undefined);
      const oldY = player.pos.y;
      controller.step({ ...STILL, moveY: 1 }, 0, 1 / 60);
      expect(player.mode, `island at ${island.x},${island.z}`).toBe('air');
      expect(Math.abs(player.pos.y - oldY)).toBeLessThanOrEqual(0.4 + 11 / 60);

      controller.step({ ...STILL, jump: true }, 0, 1 / 60);
      expect(player.vel.y).toBeGreaterThan(13);
    }

    const ridgePlayer = createPlayer(world);
    ridgePlayer.pos.x = 2;
    ridgePlayer.pos.z = 112;
    ridgePlayer.pos.y = world.terrainHeight(2, 112);
    ridgePlayer.vel.z = -11;
    const ridgeController = new PlayerController(world, ridgePlayer, () => undefined);
    const ridgeY = ridgePlayer.pos.y;
    for (let i = 0; i < 60 && ridgePlayer.mode === 'ground'; i += 1) {
      ridgeController.step({ ...STILL, moveY: 1 }, Math.PI, 1 / 60);
      expect(Math.abs(ridgePlayer.pos.y - ridgeY)).toBeLessThan(15);
    }
    expect(ridgePlayer.mode).toBe('air');
  });

  it('applies bounded slope acceleration and ignores terrain beneath islands', () => {
    const world = createWorld(13);
    const normal = { x: 0, y: 1, z: 0 };
    const steep: Array<{ x: number; z: number }> = [];
    for (let z = -158; z <= 158 && steep.length < 400; z += 2) {
      for (let x = -158; x <= 158 && steep.length < 400; x += 2) {
        if (Math.hypot(x, z) > 159) continue;
        world.terrainNormal(x, z, normal);
        if (normal.y < Math.cos(50 * Math.PI / 180)) steep.push({ x, z });
      }
    }
    expect(steep).toHaveLength(400);
    for (const spot of steep) {
      const player = createPlayer(world);
      player.pos.x = spot.x;
      player.pos.z = spot.z;
      player.pos.y = world.terrainHeight(spot.x, spot.z);
      const controller = new PlayerController(world, player, () => undefined);
      let reversals = 0;
      let previousX = 0;
      let previousZ = 0;
      for (let frame = 0; frame < 120; frame += 1) {
        controller.step(STILL, 0, 1 / 60);
        const horizontal = Math.hypot(player.vel.x, player.vel.z);
        if (player.mode === 'ground') expect(horizontal).toBeLessThanOrEqual(20 + 1e-6);
        if (frame > 10 && player.mode === 'ground' && player.vel.x * previousX + player.vel.z * previousZ < -0.01) reversals += 1;
        previousX = player.vel.x;
        previousZ = player.vel.z;
      }
      expect(reversals).toBeLessThan(3);
    }

    for (const island of world.islands) {
      const player = createPlayer(world);
      player.pos.x = island.x;
      player.pos.z = island.z;
      player.pos.y = islandTop(island, island.x, island.z);
      const controller = new PlayerController(world, player, () => undefined);
      for (let frame = 0; frame < 120; frame += 1) controller.step(STILL, 0, 1 / 60);
      expect(Math.hypot(player.vel.x, player.vel.z)).toBeLessThan(0.01);
    }
  });

  it('reverses a full-speed ground run within 0.45 seconds', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.vel.z = 11;
    const controller = new PlayerController(world, player, () => undefined);
    let reversedAt = Infinity;
    for (let frame = 0; frame < 60; frame += 1) {
      controller.step({ ...STILL, moveY: -1 }, 0, 1 / 60);
      if (player.vel.z <= -10.5) {
        reversedAt = (frame + 1) / 60;
        break;
      }
    }
    expect(reversedAt).toBeLessThanOrEqual(0.45);
  });

  it('buffers jump when glide opening is refused near the ground', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.mode = 'air';
    player.pos.y = 0.55;
    player.vel.y = -8;
    const events: SimEvent[] = [];
    const controller = new PlayerController(world, player, event => events.push(event));
    // He left the ground a while ago, so this is not a late jump off an edge.
    (controller as unknown as { coyote: number }).coyote = 0;
    controller.step({ ...STILL, jump: true }, 0, 1 / 60);
    expect(events.some(event => event.type === 'jump')).toBe(false);
    expect(events.some(event => event.type === 'glideOpen')).toBe(false);
    for (let frame = 0; frame < 8 && player.vel.y <= 0; frame += 1) controller.step(STILL, 0, 1 / 60);
    expect(player.mode).toBe('air');
    expect(player.vel.y).toBeGreaterThan(10);
    expect(events.some(event => event.type === 'jump')).toBe(true);
  });

  it('keeps updraft yaw steering-only and launches towards every island', () => {
    const world = createWorld();
    for (let index = 0; index < world.islands.length; index += 1) {
      const island = world.islands[index]!;
      const updraft = world.updrafts[index]!;
      const player = createPlayer(world);
      player.pos.x = updraft.x;
      player.pos.z = updraft.z;
      player.pos.y = updraft.baseY + 0.2;
      player.mode = 'glide';
      player.yaw = Math.atan2(island.x - updraft.x, island.z - updraft.z);
      player.pitch = 0;
      player.speed = 14;
      player.vel.x = Math.sin(player.yaw) * 14;
      player.vel.y = 0;
      player.vel.z = Math.cos(player.yaw) * 14;
      const initialYaw = player.yaw;
      const controller = new PlayerController(world, player, () => undefined);

      let reachedTop = false;
      for (let frame = 0; frame < 8 * 60; frame += 1) {
        controller.step(STILL, initialYaw, 1 / 60);
        expect(player.yaw).toBeCloseTo(initialYaw, 8);
        if (player.pos.y >= updraft.topY) {
          reachedTop = true;
          break;
        }
      }
      expect(reachedTop).toBe(true);
      expect(player.vel.y).toBeGreaterThanOrEqual(5.9);
      expect(player.speed).toBeGreaterThanOrEqual(14);

      let landed = false;
      for (let frame = 0; frame < 8 * 60; frame += 1) {
        const desiredYaw = Math.atan2(island.x - player.pos.x, island.z - player.pos.z);
        let delta = desiredYaw - player.yaw;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        controller.step({ ...STILL, moveX: -Math.sign(delta), moveY: 1 }, desiredYaw, 1 / 60);
        const radius = Math.hypot(player.pos.x - island.x, player.pos.z - island.z);
        if (String(player.mode) === 'ground' && radius < island.radius) {
          landed = true;
          break;
        }
      }
      expect(landed, `island ${index + 1}`).toBe(true);

      const leaver = createPlayer(world);
      leaver.pos.x = updraft.x;
      leaver.pos.z = updraft.z;
      leaver.pos.y = updraft.baseY + 0.2;
      leaver.mode = 'glide';
      leaver.yaw = initialYaw;
      leaver.speed = 14;
      leaver.vel.x = Math.sin(initialYaw) * 14;
      leaver.vel.z = Math.cos(initialYaw) * 14;
      const leaveController = new PlayerController(world, leaver, () => undefined);
      let leftAt = Infinity;
      for (let frame = 0; frame < 90; frame += 1) {
        leaveController.step({ ...STILL, moveY: 1 }, initialYaw, 1 / 60);
        if (Math.hypot(leaver.pos.x - updraft.x, leaver.pos.z - updraft.z) > updraft.radius) {
          leftAt = (frame + 1) / 60;
          break;
        }
      }
      expect(leftAt).toBeLessThanOrEqual(1.5);
    }
  });

  it('sweeps lunges and never lunges over an island edge', () => {
    const world = createWorld();
    const island = world.islands[0]!;
    const player = createPlayer(world);
    player.pos.x = island.x;
    player.pos.z = island.z + island.radius - 0.2;
    player.pos.y = islandTop(island, player.pos.x, player.pos.z);
    const controller = new PlayerController(world, player, () => undefined);
    controller.lunge({ x: player.pos.x, y: player.pos.y, z: player.pos.z + 10 });
    for (let i = 0; i < 10; i += 1) controller.step(STILL, 0, 1 / 60);
    expect(player.mode).toBe('ground');
    expect(Math.hypot(player.pos.x - island.x, player.pos.z - island.z)).toBeLessThan(island.radius);

    player.mode = 'air';
    player.pos.x = island.x;
    player.pos.z = island.z + island.radius + 1;
    player.pos.y = island.y - 2;
    controller.lunge({ x: island.x, y: player.pos.y, z: island.z });
    for (let i = 0; i < 10; i += 1) controller.step(STILL, 0, 1 / 60);
    expect(insideIsland(player, island)).toBe(false);
  });

  it('lets steering against trail homing win beyond the input dead zone', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.mode = 'glide';
    player.pos.y = 80;
    player.yaw = 0;
    player.pitch = 0;
    player.speed = 20;
    player.vel.z = 20;
    const controller = new PlayerController(world, player, () => undefined);
    controller.homeOn({ x: 10, y: 80, z: 10 });
    controller.step({ ...STILL, moveX: 0.2 }, 0, 1 / 60);
    expect(player.yaw).toBeLessThan(0);

    controller.homeOn({ x: -10, y: 80, z: 10 });
    controller.step({ ...STILL, moveX: 0.2 }, 0, 1 / 60);
    expect(player.yaw).toBeLessThan(-0.003);
  });

  it('only cancels trail homing after pulling back for a quarter second', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.mode = 'glide';
    player.pos.y = 80;
    player.speed = 20;
    player.vel.z = 20;
    const controller = new PlayerController(world, player, () => undefined);
    controller.homeOn({ x: 5, y: 80, z: 15 });
    for (let frame = 0; frame < 14; frame += 1) controller.step({ ...STILL, moveY: -1 }, 0, 1 / 60);
    expect((controller as unknown as { homeTime: number }).homeTime).toBeGreaterThan(0);
    for (let frame = 0; frame < 3; frame += 1) controller.step({ ...STILL, moveY: -1 }, 0, 1 / 60);
    expect((controller as unknown as { homeTime: number }).homeTime).toBe(0);
  });

  it('bounces at the interpolated crossing point with rim forgiveness', () => {
    const world = createWorld();
    const pad = world.bouncePads.at(-1)!;
    const player = createPlayer(world);
    const events: SimEvent[] = [];
    player.mode = 'air';
    player.pos.x = pad.pos.x + pad.radius + 0.25;
    player.pos.y = pad.pos.y + 0.01;
    player.pos.z = pad.pos.z;
    player.vel.x = 24;
    player.vel.y = -10;
    const controller = new PlayerController(world, player, event => events.push(event));
    controller.step(STILL, 0, 1 / 60);
    const bounce = events.find(event => event.type === 'bounce');
    expect(bounce?.type).toBe('bounce');
    expect(bounce?.pos.x).toBeCloseTo(pad.pos.x + pad.radius + 0.274, 2);
    expect(player.vel.y).toBe(pad.launch);
  });

  it('keeps a hands-off glide bounded for sixty seconds', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.pos.y = 150;
    setGlide(player, 0, 0, 20);
    const controller = new PlayerController(world, player, () => undefined);
    for (let i = 0; i < 60 * 60; i += 1) {
      controller.step(STILL, 0, 1 / 60);
      expect(player.speed).toBeGreaterThanOrEqual(10 - 1e-8);
      expect(player.speed).toBeLessThanOrEqual(45 + 1e-8);
      expect(Number.isFinite(player.pos.y)).toBe(true);
    }
    expect(Math.abs(player.pos.y)).toBeLessThan(300);
  });

  it('rescues a player who walks into the clouds', () => {
    const world = createWorld();
    const player = createPlayer(world);
    player.mode = 'air';
    player.pos.x = 170;
    player.pos.z = 0;
    player.pos.y = world.cloudY - 0.1;
    const events: SimEvent[] = [];
    const controller = new PlayerController(world, player, event => events.push(event));
    for (let i = 0; i < 240; i += 1) controller.step(STILL, 0, 1 / 60);
    expect(player.mode).toBe('ground');
    expect(Math.hypot(player.pos.x, player.pos.z)).toBeLessThan(6);
    expect(events.some(event => event.type === 'rescue')).toBe(true);
    const land = events.find(event => event.type === 'land');
    expect(land?.type === 'land' ? land.impact : -1).toBe(6);
    expect(events.some(event => event.type === 'slam')).toBe(false);
  });

  it('lets every updraft carry a glider to its destination height', () => {
    const world = createWorld();
    for (const updraft of world.updrafts) {
      const player = createPlayer(world);
      player.pos.x = updraft.x;
      player.pos.z = updraft.z;
      player.pos.y = updraft.baseY + 0.2;
      player.mode = 'air';
      player.vel.y = -1;
      const controller = new PlayerController(world, player, () => undefined);
      for (let i = 0; i < 12 * 60 && player.pos.y < updraft.topY - 1; i += 1) {
        controller.step({ ...STILL, jump: true }, 0, 1 / 60);
      }
      expect(player.pos.y).toBeGreaterThanOrEqual(updraft.topY - 1);
    }
  });

  it('stays finite and bounded through five minutes of seeded random input', () => {
    const world = createWorld(19);
    const player = createPlayer(world);
    const controller = new PlayerController(world, player, () => undefined);
    const rng = makeRng(81);
    const input = { ...STILL };
    for (let i = 0; i < 5 * 60 * 60; i += 1) {
      if (i % 19 === 0) {
        input.moveX = rng() * 2 - 1;
        input.moveY = rng() * 2 - 1;
        input.jump = rng() < 0.12;
      } else {
        input.jump = false;
      }
      const oldY = player.pos.y;
      const oldSpeed = player.speed;
      controller.step(input, (rng() - 0.5) * Math.PI * 2, 1 / 60);
      expect(Number.isFinite(player.pos.x + player.pos.y + player.pos.z + player.speed)).toBe(true);
      expect(Math.abs(player.pos.y - oldY)).toBeLessThanOrEqual(Math.max(oldSpeed, player.speed) / 60 + 0.4);
      expect(Math.abs(player.pos.x)).toBeLessThan(400);
      expect(Math.abs(player.pos.z)).toBeLessThan(400);
    }
  });
});
