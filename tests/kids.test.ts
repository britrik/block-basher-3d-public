import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/math';
import { createSim } from '../src/sim/sim';
import type { InputFrame, Sim, SimEvent } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

/** What the first players reported, kept as tests. */
const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };
const RUN: InputFrame = { ...STILL, moveY: 1 };

function clearTargets(sim: Sim, keep = -1): void {
  for (const target of sim.targets) {
    if (target.def.id === keep) continue;
    target.alive = false;
    target.regrowIn = 1e6;
  }
}

function ride(sim: Sim, x: number, y: number, z: number, yaw: number): void {
  Object.assign(sim.player.pos, { x, y, z });
  Object.assign(sim.player, { mode: 'glide', modeTime: 5, riding: 8, speed: 19, yaw });
  sim.friends[8]!.mode = 'ridden';
}

/** Stands him in front of a trunk, facing it, with a clear run-up. */
function faceTrunk(sim: Sim, distance = 5) {
  const { world } = sim;
  for (const tree of world.trees) {
    if (tree.trunkHeight < 3) continue;
    for (let i = 0; i < 12; i += 1) {
      const yaw = i / 12 * Math.PI * 2;
      const at = (back: number) => ({ x: tree.x - Math.sin(yaw) * back, z: tree.z - Math.cos(yaw) * back });
      const flat = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].every(back => {
        const p = at(back);
        return Math.abs(world.terrainHeight(p.x, p.z) - tree.y) < 0.8
          && world.trees.every(other => other === tree || Math.hypot(other.x - p.x, other.z - p.z) > 4);
      });
      if (!flat) continue;
      const p = at(distance);
      Object.assign(sim.player.pos, { x: p.x, y: world.terrainHeight(p.x, p.z), z: p.z });
      sim.player.yaw = yaw;
      return { tree, yaw };
    }
  }
  throw new Error('no clear trunk');
}

function run(sim: Sim, frames: number, input: InputFrame, yaw: number): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < frames; i += 1) {
    sim.step(input, yaw, DT);
    events.push(...sim.drainEvents());
  }
  return events;
}

describe('running into a tree', () => {
  it('bonks him back, leaves him reeling, then lets him run on past the same tree', () => {
    const sim = createSim(createWorld());
    clearTargets(sim);
    const { tree, yaw } = faceTrunk(sim);
    const events = run(sim, 45, RUN, yaw);
    const bonks = events.filter(event => event.type === 'bonk');
    expect(bonks).toHaveLength(1);
    expect(bonks[0]).toMatchObject({ id: tree.id });
    expect(sim.player.dizzy).toBeGreaterThan(1.5);
    expect(Math.hypot(sim.player.pos.x - tree.x, sim.player.pos.z - tree.z)).toBeGreaterThan(tree.trunkRadius + 0.6);
    run(sim, 180, RUN, yaw);
    expect(sim.player.dizzy).toBe(0);
    // One bonk a tree: holding forward gets round it, rather than bouncing for ever.
    run(sim, 180, RUN, yaw);
    const along = (sim.player.pos.x - tree.x) * Math.sin(yaw) + (sim.player.pos.z - tree.z) * Math.cos(yaw);
    expect(along).toBeGreaterThan(3);
  });

  it('weaves while he is dizzy, and still whacks and jumps', () => {
    const sim = createSim(createWorld());
    clearTargets(sim);
    const { yaw } = faceTrunk(sim);
    run(sim, 60, RUN, yaw);
    const back = yaw + Math.PI;
    let most = -Infinity;
    let least = Infinity;
    for (let i = 0; i < 90; i += 1) {
      sim.step(RUN, back, DT);
      const across = sim.player.vel.x * -Math.cos(back) + sim.player.vel.z * Math.sin(back);
      most = Math.max(most, across);
      least = Math.min(least, across);
      expect(Math.hypot(sim.player.vel.x, sim.player.vel.z)).toBeLessThan(12);
    }
    expect(most).toBeGreaterThan(1.5);
    expect(least).toBeLessThan(-1.5);
    expect(run(sim, 2, { ...RUN, whack: true }, back).some(event => event.type === 'whoosh')).toBe(true);
    expect(run(sim, 2, { ...RUN, jump: true }, back).some(event => event.type === 'jump')).toBe(true);
  });

  it('does not bonk on a gentle brush, a glancing pass or a swing', () => {
    const world = createWorld();
    const bonks = (prepare: (sim: Sim, yaw: number) => void, input: InputFrame): number => {
      const sim = createSim(world);
      clearTargets(sim);
      const { yaw } = faceTrunk(sim);
      prepare(sim, yaw);
      return run(sim, 90, input, yaw).filter(event => event.type === 'bonk').length;
    };
    let nearest = Infinity;
    expect(bonks(sim => {
      const { tree } = faceTrunk(sim, 1.6);
      const { step } = sim;
      sim.step = (...args) => {
        step.apply(sim, args);
        nearest = Math.min(nearest, Math.hypot(sim.player.pos.x - tree.x, sim.player.pos.z - tree.z) - tree.trunkRadius);
      };
    }, { ...RUN, moveY: 0.15 })).toBe(0);
    expect(nearest, 'he reached the trunk').toBeLessThan(0.5);
    expect(bonks((sim, yaw) => {
      const tree = world.trees.reduce((a, b) => Math.hypot(a.x - sim.player.pos.x, a.z - sim.player.pos.z)
        < Math.hypot(b.x - sim.player.pos.x, b.z - sim.player.pos.z) ? a : b);
      const off = (tree.trunkRadius + 0.45) * 0.93;
      sim.player.pos.x -= Math.cos(yaw) * off;
      sim.player.pos.z += Math.sin(yaw) * off;
    }, RUN)).toBe(0);
    expect(bonks(() => undefined, { ...RUN, whack: true })).toBe(0);
  });

  it('bonks on a standing blossom tree, but not on one he has smashed', () => {
    for (const alive of [true, false]) {
      const sim = createSim(createWorld());
      const target = sim.targets.find(candidate => candidate.def.kind === 'tree')!;
      clearTargets(sim, alive ? target.def.id : -1);
      sim.player.pos.x = target.def.pos.x;
      sim.player.pos.z = target.def.pos.z - 4;
      sim.player.pos.y = sim.world.terrainHeight(sim.player.pos.x, sim.player.pos.z);
      sim.player.yaw = 0;
      expect(run(sim, 60, RUN, 0).some(event => event.type === 'bonk')).toBe(alive);
    }
  });

  it('never staggers off the edge of an island', () => {
    for (let trial = 0; trial < 40; trial += 1) {
      const sim = createSim(createWorld());
      const rng = makeRng(trial + 1);
      const island = sim.world.islands[trial % sim.world.islands.length]!;
      const angle = rng() * Math.PI * 2;
      sim.player.pos.x = island.x + Math.sin(angle) * (island.radius - 0.5);
      sim.player.pos.z = island.z + Math.cos(angle) * (island.radius - 0.5);
      sim.player.pos.y = sim.world.groundHeight(sim.player.pos.x, island.y + 1, sim.player.pos.z);
      sim.player.dizzy = 2.5;
      const input = trial % 2 ? RUN : STILL;
      for (let i = 0; i < 140; i += 1) {
        sim.step(input, angle, DT);
        expect(sim.player.mode).toBe('ground');
      }
    }
  });
});

describe('steering a dragon', () => {
  it('always turns the way it is steered, whatever is in the way', () => {
    const world = createWorld();
    for (const dive of [0, 1]) {
      for (let trial = 0; trial < 120; trial += 1) {
        const sim = createSim(world);
        const rng = makeRng(trial + 9);
        const x = rng() * 160 - 80;
        const z = rng() * 160 - 80;
        ride(sim, x, world.terrainHeight(x, z) + 6, z, rng() * 6);
        for (let i = 0; i < 40; i += 1) sim.step(STILL, 0, DT);
        const side = trial % 2 ? 1 : -1;
        const size = dive ? Math.SQRT1_2 : 1;
        const input = { ...STILL, moveX: side * size, moveY: dive * size };
        for (let i = 0; i < 90; i += 1) {
          const before = sim.player.yaw;
          sim.step(input, 0, DT);
          const turned = Math.atan2(Math.sin(before - sim.player.yaw), Math.cos(before - sim.player.yaw)) * side;
          expect(turned / DT).toBeGreaterThan(1.7);
        }
      }
    }
  });

  it('holds the new heading when the turn is let go', () => {
    const sim = createSim(createWorld());
    ride(sim, 0, 90, 0, 0);
    for (let i = 0; i < 45; i += 1) sim.step({ ...STILL, moveX: 1 }, 0, DT);
    const heading = sim.player.yaw;
    for (let i = 0; i < 60; i += 1) sim.step(STILL, 0, DT);
    expect(sim.player.yaw).toBeCloseTo(heading, 5);
  });
});

describe('floating islands', () => {
  it('lets him climb back on a landed dragon anywhere on top, without a jolt or a fall', () => {
    const world = createWorld();
    for (const island of world.islands) {
      for (const [ox, oz] of [[0, 0], [5, 0], [-0.7, 0], [0, -5], [island.radius - 1.5, 0], [0, island.radius - 1]] as const) {
        const sim = createSim(world);
        ride(sim, island.x + ox, island.y + 6, island.z + oz, 0);
        sim.step({ ...STILL, jump: true }, 0, DT);
        Object.assign(sim.player.vel, { x: 0, z: 0 });
        let landed = false;
        for (let i = 0; i < 700 && !landed; i += 1) {
          sim.step(STILL, 0, DT);
          landed = (sim.friends[8]!.mode as string) === 'wait';
        }
        expect(landed, `lands on the island at ${island.x}, ${island.z}, offset ${ox}, ${oz}`).toBe(true);
        expect(sim.player.pos.y).toBeGreaterThan(island.y - 0.1);
        sim.step({ ...STILL, jump: true }, 0, DT);
        for (let i = 0; i < 120; i += 1) {
          const { x, y, z } = sim.player.pos;
          sim.step(STILL, 0, DT);
          expect(Math.hypot(sim.player.pos.x - x, sim.player.pos.y - y, sim.player.pos.z - z)).toBeLessThan(1);
          expect(sim.player.pos.y).toBeGreaterThan(island.y - 0.1);
        }
        expect(sim.player.riding).toBe(8);
      }
    }
  });

  it('never drops a glider through the top while he skims up over it', () => {
    const world = createWorld();
    for (const island of world.islands) {
      for (let i = 0; i < 24; i += 1) {
        for (const rise of [0.05, 0.4, 1]) {
          const sim = createSim(world);
          const angle = i / 24 * Math.PI * 2;
          const x = island.x + Math.sin(angle) * (island.radius - 0.3);
          const z = island.z + Math.cos(angle) * (island.radius - 0.3);
          Object.assign(sim.player.pos, { x, z, y: world.groundHeight(x, island.y + 1, z) + 0.001 });
          Object.assign(sim.player, { mode: 'glide', speed: 14, yaw: angle + Math.PI, pitch: rise / 14 });
          for (let frame = 0; frame < 20; frame += 1) {
            sim.step({ ...STILL, moveY: -0.12 }, 0, DT);
            expect(sim.player.pos.y).toBeGreaterThan(island.y - 0.1);
          }
        }
      }
    }
  });

  it('never shoves an animal off the rim', () => {
    const world = createWorld();
    for (const island of world.islands) {
      const sim = createSim(world);
      const friend = sim.friends[0]!;
      friend.mode = 'wait';
      const z = island.z + island.radius - 0.4;
      Object.assign(friend.pos, { x: island.x, z, y: world.groundHeight(island.x, island.y + 1, z) });
      Object.assign(sim.player.pos, { x: island.x, z: z - 0.3, y: world.groundHeight(island.x, island.y + 1, z - 0.3) });
      for (let i = 0; i < 30; i += 1) sim.step(STILL, 0, DT);
      expect(friend.pos.y).toBeGreaterThan(island.y - 0.5);
    }
  });
});

describe('whacking on the run', () => {
  it('connects with anything passed within reach', () => {
    const world = createWorld();
    for (const heat of [0, 1]) {
      for (const lateral of [-3, -1.5, 0, 1.5, 3]) {
        for (const start of [1.5, 3, 4.5, 6]) {
          const sim = createSim(world);
          for (const friend of sim.friends) friend.pos.x += 90;
          const target = sim.targets[0]!;
          clearTargets(sim, target.def.id);
          const home = { ...target.def.pos };
          Object.assign(target.def.pos, { x: lateral, z: 20, y: world.terrainHeight(lateral, 20) });
          Object.assign(sim.player.pos, { x: 0, z: 0, y: world.terrainHeight(0, 0) });
          Object.assign(sim.player, { chain: heat * 10, chainHeat: heat, yaw: 0 });
          sim.player.vel.z = 11;
          let struck = false;
          let pressed = 0;
          for (let i = 0; i < 150 && !struck; i += 1) {
            if (heat) sim.player.chainHeat = 1;
            // One quick tap.
            if (20 - sim.player.pos.z < start) pressed += 1;
            sim.step({ ...RUN, whack: pressed > 0 && pressed < 5 }, 0, DT);
            struck = sim.drainEvents().some(event => event.type === 'hit');
          }
          Object.assign(target.def.pos, home);
          expect(struck, `heat ${heat}, ${lateral} m aside, from ${start} m`).toBe(true);
        }
      }
    }
  });
});
