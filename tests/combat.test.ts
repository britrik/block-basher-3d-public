import { describe, expect, it } from 'vitest';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';
import type { InputFrame, Sim, TargetState } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function frames(sim: Sim, count: number, input: InputFrame = STILL): ReturnType<Sim['drainEvents']> {
  const events: ReturnType<Sim['drainEvents']> = [];
  for (let frame = 0; frame < count; frame += 1) {
    sim.step(input, sim.player.yaw, DT);
    events.push(...sim.drainEvents());
  }
  return events;
}

function tap(sim: Sim): ReturnType<Sim['drainEvents']> {
  const events = frames(sim, 1, { ...STILL, whack: true });
  events.push(...frames(sim, 28, STILL));
  return events;
}

function faceTarget(sim: Sim, target: TargetState, distance = 2.5): void {
  sim.player.pos.x = target.def.pos.x;
  sim.player.pos.z = target.def.pos.z - distance;
  sim.player.pos.y = sim.world.groundHeight(sim.player.pos.x, target.def.pos.y + 1, sim.player.pos.z);
  if (!Number.isFinite(sim.player.pos.y)) sim.player.pos.y = target.def.pos.y;
  sim.player.yaw = 0;
  sim.player.mode = 'ground';
  sim.player.vel.x = 0;
  sim.player.vel.y = 0;
  sim.player.vel.z = 0;
}

describe('combat', () => {
  it('connects the first mash at spawn and gives every swing a whoosh', () => {
    const sim = createSim(createWorld());
    const events = tap(sim);
    expect(events.some(event => event.type === 'whoosh')).toBe(true);
    expect(events.some(event => event.type === 'hit' && event.kind === 'puffball')).toBe(true);
  });

  it('runs swings from zero to 0.34 then idle and repeats six or seven times in three seconds', () => {
    const sim = createSim(createWorld());
    sim.step({ ...STILL, whack: true }, 0, DT);
    expect(sim.player.swingTime).toBe(0);
    let sawEnd = false;
    const events = [...sim.drainEvents()];
    for (let frame = 1; frame < 180; frame += 1) {
      sim.step({ ...STILL, whack: true }, 0, DT);
      expect(sim.player.swingTime).toBeLessThanOrEqual(0.34 + 1e-8);
      if (sim.player.swingTime === -1) sawEnd = true;
      events.push(...sim.drainEvents());
    }
    const swings = events.filter(event => event.type === 'whoosh').length;
    expect(swings).toBeGreaterThanOrEqual(6);
    expect(swings).toBeLessThanOrEqual(7);
    expect(sawEnd).toBe(true);
  });

  it('breaks a tree on the second hit and regrows after twelve seconds only when clear', () => {
    const sim = createSim(createWorld());
    const tree = sim.targets.find(target => target.def.kind === 'tree')!;
    faceTarget(sim, tree);
    tap(sim);
    expect(tree.alive).toBe(true);
    tap(sim);
    expect(tree.alive).toBe(false);

    frames(sim, 12 * 60 + 2);
    expect(tree.alive).toBe(false);
    sim.player.pos.x += 7;
    const events = frames(sim, 2);
    expect(tree.alive).toBe(true);
    expect(events.filter(event => event.type === 'regrow' && event.id === tree.def.id)).toHaveLength(1);
  });

  it('emits a whoosh but no hit on a miss and ignores swings during rescue', () => {
    const sim = createSim(createWorld());
    sim.player.mode = 'air';
    sim.player.pos.x = 0;
    sim.player.pos.y = 180;
    sim.player.pos.z = 0;
    let events = tap(sim);
    expect(events.some(event => event.type === 'whoosh')).toBe(true);
    expect(events.some(event => event.type === 'hit')).toBe(false);

    sim.player.mode = 'rescue';
    sim.player.swingTime = -1;
    events = frames(sim, 20, { ...STILL, whack: true });
    expect(events.some(event => event.type === 'whoosh')).toBe(false);
    expect(sim.player.swingTime).toBe(-1);
  });

  it('does not lunge over a drop', () => {
    const sim = createSim(createWorld());
    const island = sim.world.islands[0]!;
    const floater = sim.targets.find(target => target.def.kind === 'floater')!;
    sim.player.pos.x = island.x;
    sim.player.pos.z = island.z + island.radius - 0.1;
    sim.player.pos.y = island.y;
    sim.player.mode = 'ground';
    sim.player.yaw = 0;
    floater.def.pos.x = sim.player.pos.x;
    floater.def.pos.z = sim.player.pos.z + 4.5;
    floater.def.pos.y = sim.player.pos.y;
    frames(sim, 12, { ...STILL, whack: true });
    expect(sim.player.mode).toBe('ground');
    expect(Math.hypot(sim.player.pos.x - island.x, sim.player.pos.z - island.z)).toBeLessThan(island.radius);
  });

  it('spins to hit something directly behind, without a jump cut', () => {
    const sim = createSim(createWorld());
    const puffball = sim.targets[0]!;
    sim.targets.slice(1).forEach(target => { target.alive = false; target.regrowIn = 999; });
    sim.player.pos.x = puffball.def.pos.x;
    sim.player.pos.z = puffball.def.pos.z + 3;
    sim.player.yaw = 0;
    let furthest = 0;
    for (let i = 0; i < 18; i += 1) {
      const { x, z } = sim.player.pos;
      sim.step({ ...STILL, whack: true }, 0, 1 / 60);
      furthest = Math.max(furthest, Math.hypot(sim.player.pos.x - x, sim.player.pos.z - z));
    }
    expect(puffball.alive).toBe(false);
    expect(furthest).toBeLessThan(0.3);
  });

  it('does not break things on the land below an island slam', () => {
    const sim = createSim(createWorld());
    const island = sim.world.islands[0]!;
    const below = sim.targets.find(target => target.def.kind === 'tree')!;
    below.def.pos.x = island.x;
    below.def.pos.z = island.z;
    sim.player.pos.x = island.x;
    sim.player.pos.z = island.z;
    sim.player.pos.y = island.y + 1;
    sim.player.mode = 'air';
    sim.player.vel.y = -40;
    const events = frames(sim, 5, STILL);
    expect(events.some(event => event.type === 'slam')).toBe(true);
    expect(below.alive).toBe(true);
  });

  it('hits floaters generously in flight and boosts once per swing', () => {
    const sim = createSim(createWorld());
    const floater = sim.targets.find(target => target.def.kind === 'floater')!;
    sim.player.pos.x = floater.def.pos.x + 3.8;
    sim.player.pos.y = floater.def.pos.y;
    sim.player.pos.z = floater.def.pos.z;
    sim.player.mode = 'glide';
    sim.player.yaw = -Math.PI / 2;
    sim.player.pitch = 0;
    sim.player.speed = 14;
    sim.player.vel.x = -14;
    sim.player.vel.y = 0;
    sim.player.vel.z = 0;
    const before = sim.player.speed;
    const events = frames(sim, 14, { ...STILL, whack: true });
    expect(events.some(event => event.type === 'hit' && event.id === floater.def.id)).toBe(true);
    expect(sim.player.speed).toBeGreaterThan(before);
  });

  it('deduplicates a gong hit by a slam and active swing in one step', () => {
    const sim = createSim(createWorld());
    const gong = sim.targets.find(target => target.def.kind === 'gong')!;
    sim.player.pos.x = gong.def.pos.x;
    sim.player.pos.y = gong.def.pos.y + 0.05;
    sim.player.pos.z = gong.def.pos.z;
    sim.player.mode = 'air';
    sim.player.vel.y = -30;
    sim.player.swingTime = 0.06;
    sim.step(STILL, 0, DT);
    const events = sim.drainEvents();
    expect(events.filter(event => event.type === 'gong' && event.id === gong.def.id)).toHaveLength(1);
    expect(sim.player.chain).toBe(1);
  });

  it('breaks slam targets within its radius and leaves targets beyond it', () => {
    const sim = createSim(createWorld());
    const centre = sim.targets.find(target => target.def.kind === 'puffball')!;
    const near = sim.targets.find(target => target !== centre && target.def.kind === 'puffball')!;
    const far = sim.targets.find(target => target !== centre && target !== near && target.def.kind === 'puffball')!;
    near.def.pos.x = centre.def.pos.x + 3;
    near.def.pos.z = centre.def.pos.z;
    near.def.pos.y = centre.def.pos.y;
    far.def.pos.x = centre.def.pos.x + 11;
    far.def.pos.z = centre.def.pos.z;
    far.def.pos.y = centre.def.pos.y;
    sim.player.pos.x = centre.def.pos.x;
    sim.player.pos.z = centre.def.pos.z;
    sim.player.pos.y = centre.def.pos.y + 0.05;
    sim.player.mode = 'air';
    sim.player.vel.x = 0;
    sim.player.vel.y = -32;
    sim.player.vel.z = 0;
    const events = frames(sim, 2);
    const slam = events.find(event => event.type === 'slam');
    expect(slam?.type === 'slam' ? slam.radius : 0).toBeGreaterThan(4);
    expect(centre.alive).toBe(false);
    expect(near.alive).toBe(false);
    expect(far.alive).toBe(true);
  });

  it('runs one festival, resets the gongs, and lets them be relit', () => {
    const sim = createSim(createWorld());
    const events = [] as ReturnType<Sim['drainEvents']>;
    const gongs = sim.targets.filter(target => target.def.kind === 'gong');
    for (const gong of gongs) {
      faceTarget(sim, gong, 2.4);
      events.push(...tap(sim));
    }
    expect(events.filter(event => event.type === 'allGongs')).toHaveLength(1);
    expect(sim.player.festival).toBeGreaterThan(24);
    events.push(...frames(sim, 25 * 60 + 2));
    expect(events.filter(event => event.type === 'festivalEnd')).toHaveLength(1);
    expect(gongs.every(gong => !gong.lit)).toBe(true);

    faceTarget(sim, gongs[0]!, 2.4);
    const relight = tap(sim);
    expect(relight.some(event => event.type === 'gong' && event.firstTime)).toBe(true);
  });

  it('drains chain and heat after the five second window', () => {
    const sim = createSim(createWorld());
    tap(sim);
    expect(sim.player.chain).toBeGreaterThan(0);
    frames(sim, 8 * 60);
    expect(sim.player.chain).toBe(0);
    expect(sim.player.chainHeat).toBeCloseTo(0, 2);
  });

  it.each([[0, 9], [9, 18], [18, 26], [26, 34]])('flies floater trail %i to %i by holding whack alone', (from, to) => {
    const sim = createSim(createWorld());
    const trail = sim.targets.filter(target => target.def.kind === 'floater').slice(from, to);
    const first = trail[0]!.def.pos;
    const second = trail[1]!.def.pos;
    const yaw = Math.atan2(second.x - first.x, second.z - first.z);
    const player = sim.player;
    player.mode = 'glide';
    player.pos.x = first.x - Math.sin(yaw) * 9 + 1.5;
    player.pos.y = first.y - 2;
    player.pos.z = first.z - Math.cos(yaw) * 9;
    player.yaw = yaw;
    player.speed = 16;
    frames(sim, 8 * 60, { ...STILL, whack: true });
    expect(trail.filter(target => !target.alive).length).toBeGreaterThanOrEqual(trail.length - 2);
  });

  it.each([[0, 9], [9, 18]])('carries constant forward input along early floater trail %i to %i', (from, to) => {
    const sim = createSim(createWorld());
    const trail = sim.targets.filter(target => target.def.kind === 'floater').slice(from, to);
    const first = trail[0]!.def.pos;
    const second = trail[1]!.def.pos;
    const yaw = Math.atan2(second.x - first.x, second.z - first.z);
    const player = sim.player;
    player.mode = 'glide';
    player.pos.x = first.x - Math.sin(yaw) * 9 + 1.5;
    player.pos.y = first.y - 2;
    player.pos.z = first.z - Math.cos(yaw) * 9;
    player.yaw = yaw;
    player.speed = 16;
    frames(sim, 8 * 60, { ...STILL, moveY: 1, whack: true });
    expect(trail.filter(target => !target.alive).length).toBeGreaterThanOrEqual(trail.length - 2);
  });

  it('leaps off the ridge, whacks along the trail and lands on island one', () => {
    const sim = createSim(createWorld());
    const player = sim.player;
    const island = sim.world.islands[0]!;
    const trail = sim.targets.filter(target => target.def.kind === 'floater').slice(0, 9);
    player.pos.x = 3;
    player.pos.z = 118;
    player.pos.y = sim.world.terrainHeight(3, 118);
    const heading = Math.atan2(25, -60);
    player.yaw = heading;
    let landed = false;
    for (let frame = 0; frame < 20 * 60 && !landed; frame += 1) {
      const input = { ...STILL, whack: true, jump: frame < 8 || (frame > 12 && frame < 20), moveY: frame < 30 ? 1 : 0 };
      if (trail.filter(target => target.alive).length <= 2) {
        const dx = island.x - player.pos.x;
        const dz = island.z - player.pos.z;
        const turn = Math.atan2(dx, dz) - player.yaw;
        input.moveX = -Math.max(-1, Math.min(1, Math.atan2(Math.sin(turn), Math.cos(turn)) * 2));
        const drop = player.pos.y - island.y - 1;
        input.moveY = Math.max(0, Math.min(1, Math.atan2(drop, Math.hypot(dx, dz)) / 0.96));
      }
      sim.step(input, frame < 30 ? heading : player.yaw, DT);
      landed = frame > 60 && player.mode === 'ground';
    }
    expect(trail.filter(target => !target.alive).length).toBeGreaterThanOrEqual(6);
    expect(Math.hypot(player.pos.x - island.x, player.pos.z - island.z)).toBeLessThan(island.radius);
    expect(player.pos.y).toBeGreaterThan(island.y - 1);
  });
});
