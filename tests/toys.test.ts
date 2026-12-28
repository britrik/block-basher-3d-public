import { describe, expect, it } from 'vitest';
import { createPlayer } from '../src/sim/player';
import { createSim } from '../src/sim/sim';
import { TOY_RADIUS, Toys } from '../src/sim/toys';
import { createWorld } from '../src/sim/world';
import type { InputFrame, SimEvent, ToyKind, ToyState } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function fixture() {
  const world = createWorld();
  const player = createPlayer(world);
  const events: SimEvent[] = [];
  const toys = new Toys(world, player, event => events.push(event));
  return { world, player, toys, events };
}

function putInReach(player: ReturnType<typeof createPlayer>, toy: ToyState): void {
  player.pos.x = toy.pos.x;
  player.pos.z = toy.pos.z - 2.4;
  player.yaw = 0;
  player.vel.x = 0;
  player.vel.y = 0;
  player.vel.z = 0;
  if (toy.kind === 'lantern' || toy.kind === 'popcorn' || toy.kind === 'cloud' || toy.kind === 'puffer') {
    player.pos.y = toy.pos.y - 0.7;
    player.mode = 'glide';
  } else {
    player.pos.y = toy.home.y;
    player.mode = 'ground';
  }
}

function stepToys(toys: Toys, frames: number): void {
  for (let i = 0; i < frames; i += 1) toys.step(DT);
}

function stepSim(sim: ReturnType<typeof createSim>, frames: number, input: InputFrame = STILL): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < frames; i += 1) {
    sim.step(input, sim.player.yaw, DT);
    events.push(...sim.drainEvents());
  }
  return events;
}

describe('toys', () => {
  it('lays out every toy kind and lets every one answer one reachable swing', () => {
    const { player, toys, events } = fixture();
    expect(toys.states).toHaveLength(38);
    const kinds = new Set<ToyKind>();
    for (const toy of toys.states) {
      kinds.add(toy.kind);
      putInReach(player, toy);
      expect(toys.hitSwing(toy.id + 1)).toBe(true);
      expect(events.some(event => event.type === 'toy' && event.id === toy.id && event.action === 'whack')).toBe(true);
    }
    expect([...kinds].sort()).toEqual(['bellflower', 'cloud', 'drum', 'jelly', 'lantern', 'melon', 'popcorn', 'puffer']);
  });

  it('lets ridden fire reach every flying kind and aims the visible breath at it', () => {
    for (const kind of ['lantern', 'popcorn', 'cloud', 'puffer'] as const) {
      const sim = createSim(createWorld());
      for (const target of sim.targets) { target.alive = false; target.regrowIn = 999; }
      const chosen = sim.toys.find(toy => toy.kind === kind)!;
      for (const toy of sim.toys) {
        if (toy !== chosen && (toy.kind === 'lantern' || toy.kind === 'popcorn' || toy.kind === 'cloud' || toy.kind === 'puffer')) {
          toy.pos.x = 100; toy.pos.y = 100; toy.pos.z = -100;
        }
      }
      const dragon = sim.friends[8]!;
      dragon.mode = 'ridden'; dragon.pos.x = 0; dragon.pos.y = 16; dragon.pos.z = 0;
      dragon.yaw = 0; dragon.pitch = 0; dragon.speed = 19;
      sim.player.riding = dragon.id; sim.player.mode = 'glide'; sim.player.modeTime = 2;
      sim.player.pos.x = 0; sim.player.pos.y = 17.35; sim.player.pos.z = 0;
      sim.player.yaw = 0; sim.player.pitch = 0; sim.player.speed = 19;
      sim.player.vel.x = 0; sim.player.vel.y = 0; sim.player.vel.z = 19;
      chosen.pos.x = 0; chosen.pos.y = 16; chosen.pos.z = 12;
      let events = stepSim(sim, 1, { ...STILL, whack: true });
      events.push(...stepSim(sim, 8));
      const fire = events.find(event => event.type === 'fire');
      expect(fire?.type).toBe('fire');
      if (fire?.type === 'fire') expect(fire.dir.z).toBeGreaterThan(0.98);
      expect(events.some(event => event.type === 'toy' && event.kind === kind && event.action === 'fire')).toBe(true);
    }
  });

  it('uses the specified response charge and timing for each kind', () => {
    const { player, toys, events } = fixture();
    const jelly = toys.states.find(toy => toy.kind === 'jelly')!;
    putInReach(player, jelly); toys.hitSwing(1);
    expect(jelly.charge).toBe(1);
    stepToys(toys, 151);
    expect(jelly.charge).toBe(0);

    const lantern = toys.states.find(toy => toy.kind === 'lantern')!;
    toys.fireOne(lantern, player.pos);
    stepToys(toys, 39 * 60);
    expect(lantern.charge).toBeGreaterThan(0);
    stepToys(toys, 62);
    expect(lantern.charge).toBe(0);

    const corn = toys.states.find(toy => toy.kind === 'popcorn')!;
    toys.fireOne(corn, player.pos);
    stepToys(toys, 90);
    expect(events.filter(event => event.type === 'toy' && event.id === corn.id && event.action === 'pop')).toHaveLength(9);
    expect(corn.charge).toBe(0);

    const cloud = toys.states.find(toy => toy.kind === 'cloud')!;
    toys.fireOne(cloud, player.pos);
    stepToys(toys, 6 * 60);
    expect(cloud.charge).toBeCloseTo(0.5, 1);
    stepToys(toys, 6 * 60 + 2);
    expect(cloud.charge).toBe(0);

    const puffer = toys.states.find(toy => toy.kind === 'puffer')!;
    putInReach(player, puffer); toys.hitSwing(2);
    stepToys(toys, 20);
    const early = Math.hypot(puffer.vel.x, puffer.vel.y, puffer.vel.z);
    stepToys(toys, 105);
    const late = Math.hypot(puffer.vel.x, puffer.vel.y, puffer.vel.z);
    expect(early).toBeGreaterThan(late * 1.4);
    // Flat by the end of the whizz, then round again within a second.
    expect(puffer.charge).toBeGreaterThan(0.9);
    stepToys(toys, 70);
    expect(puffer.charge).toBe(0);

    const firePuffer = toys.states.filter(toy => toy.kind === 'puffer')[1]!;
    const baseY = firePuffer.home.y;
    toys.fireOne(firePuffer, player.pos);
    let highest = firePuffer.pos.y;
    for (let frame = 0; frame < 150; frame += 1) {
      toys.step(DT);
      highest = Math.max(highest, firePuffer.pos.y);
    }
    expect(highest - baseY).toBeGreaterThan(4);
    stepToys(toys, 4 * 60);
    expect(Math.abs(firePuffer.pos.y - firePuffer.home.y)).toBeLessThan(2);
  });

  it('answers bells in their clump and fires both finales', () => {
    const { player, toys, events } = fixture();
    const bells = toys.states.filter(toy => toy.kind === 'bellflower');
    putInReach(player, bells[0]!); toys.hitSwing(1);
    events.length = 0;
    stepToys(toys, 8);
    expect(events.some(event => event.type === 'toy' && event.kind === 'bellflower' && event.strength < 1)).toBe(true);

    events.length = 0;
    for (const drum of toys.states.filter(toy => toy.kind === 'drum')) {
      putInReach(player, drum); toys.hitSwing(10 + drum.id);
    }
    expect(events.filter(event => event.type === 'toy' && event.kind === 'drum' && event.action === 'finale')).toHaveLength(1);

    events.length = 0;
    const source = { x: 0, y: 15, z: 0 };
    for (const lantern of toys.states.filter(toy => toy.kind === 'lantern')) toys.fireOne(lantern, source);
    expect(events.filter(event => event.type === 'toy' && event.kind === 'lantern' && event.action === 'finale')).toHaveLength(1);
    expect(toys.states.filter(toy => toy.kind === 'lantern').every(toy => toy.charge === 0)).toBe(true);
  });

  it('launches a running hit farther, bounces, accepts a chase hit, then hops home from the edge', () => {
    const { world, player, toys, events } = fixture();
    const melon = toys.states.find(toy => toy.kind === 'melon')!;
    putInReach(player, melon);
    player.vel.z = 10;
    toys.hitSwing(1);
    expect(melon.vel.z).toBeGreaterThan(20);
    stepToys(toys, 75);
    expect(events.some(event => event.type === 'toy' && event.id === melon.id && event.action === 'bounce')).toBe(true);
    putInReach(player, melon);
    player.mode = 'air'; player.pos.y = melon.pos.y;
    expect(toys.hitSwing(2)).toBe(true);
    expect(melon.sinceWhack).toBe(0);
    expect(Math.hypot(melon.vel.x, melon.vel.z)).toBeGreaterThan(16);

    melon.pos.x = world.radius + 2; melon.pos.z = 0; melon.pos.y = 0;
    melon.vel.x = 4; melon.vel.y = 0; melon.vel.z = 0;
    stepToys(toys, 1);
    const before = Math.hypot(melon.pos.x - melon.home.x, melon.pos.z - melon.home.z);
    stepToys(toys, 35);
    const during = Math.hypot(melon.pos.x - melon.home.x, melon.pos.z - melon.home.z);
    expect(during).toBeLessThan(before);
    stepToys(toys, 360);
    expect(melon.pos.x).toBeCloseTo(melon.home.x, 5);
    expect(melon.pos.z).toBeCloseTo(melon.home.z, 5);
  });

  it('bounces the player generously from above a jelly at 21 m/s', () => {
    const { player, toys, events } = fixture();
    const jelly = toys.states.find(toy => toy.kind === 'jelly')!;
    const top = jelly.pos.y + 1.05;
    player.vel.y = -12;
    expect(toys.tryBounce(jelly.pos.x, top + 0.2, jelly.pos.z, jelly.pos.x, top - 0.2, jelly.pos.z, -12)).toBe(true);
    expect(player.vel.y).toBe(21);
    expect(player.mode).toBe('air');
    expect(events.some(event => event.type === 'toy' && event.action === 'bounce' && event.id === jelly.id)).toBe(true);
  });

  it('plays a drum under his feet and springs him off it', () => {
    const sim = createSim(createWorld());
    const drum = sim.toys.find(toy => toy.kind === 'drum')!;
    Object.assign(sim.player.pos, { x: drum.pos.x + 0.2, y: drum.pos.y + 5, z: drum.pos.z });
    sim.player.mode = 'air';
    let last = { ...sim.player.pos };
    let highest = 0;
    for (let i = 0; i < 90; i += 1) {
      const events = stepSim(sim, 1);
      if (events.some(event => event.type === 'toy' && event.id === drum.id && event.action === 'whack')) highest = 0;
      highest = Math.max(highest, sim.player.vel.y);
      expect(Math.hypot(sim.player.pos.x - last.x, sim.player.pos.z - last.z)).toBeLessThan(0.3);
      last = { ...sim.player.pos };
    }
    expect(highest).toBeGreaterThan(12);
    expect(drum.sinceWhack).toBeLessThan(2);
  });

  it('keeps the lantern flock close enough to light in one go', () => {
    const flock = createSim(createWorld()).toys.filter(toy => toy.kind === 'lantern').slice(0, 7);
    for (const a of flock) for (const b of flock) expect(Math.hypot(a.home.x - b.home.x, a.home.z - b.home.z)).toBeLessThan(30);
  });

  it('keeps targets and friends ahead of a toy when choosing a swing lunge', () => {
    const sim = createSim(createWorld());
    const target = sim.targets[0]!;
    for (const candidate of sim.targets) { candidate.alive = candidate === target; candidate.regrowIn = candidate === target ? 0 : 999; }
    const toy = sim.toys[0]!;
    const friend = sim.friends[0]!;
    for (const candidate of sim.friends) { candidate.pos.x = 80; candidate.pos.z = 80; }
    for (const candidate of sim.toys) { candidate.pos.x = 80; candidate.pos.z = -80; }
    sim.player.pos.x = 0; sim.player.pos.y = 0; sim.player.pos.z = 0; sim.player.yaw = 0; sim.player.mode = 'ground';
    target.alive = true; target.def.pos.x = 3; target.def.pos.y = 0; target.def.pos.z = 4;
    toy.pos.x = -3; toy.pos.y = 0; toy.pos.z = 4;
    friend.pos.x = -2; friend.pos.y = 0; friend.pos.z = 4;
    stepSim(sim, 2, { ...STILL, whack: true });
    expect(sim.player.pos.x).toBeGreaterThan(0);

    const friendSim = createSim(createWorld());
    for (const candidate of friendSim.targets) { candidate.alive = false; candidate.regrowIn = 999; }
    for (const candidate of friendSim.friends) { candidate.pos.x = 80; candidate.pos.z = 80; }
    for (const candidate of friendSim.toys) { candidate.pos.x = 80; candidate.pos.z = -80; }
    friendSim.player.pos.x = 0; friendSim.player.pos.y = 0; friendSim.player.pos.z = 0; friendSim.player.yaw = 0; friendSim.player.mode = 'ground';
    friendSim.friends[0]!.pos.x = 3; friendSim.friends[0]!.pos.y = 0; friendSim.friends[0]!.pos.z = 4;
    friendSim.toys[0]!.pos.x = -3; friendSim.toys[0]!.pos.y = 0; friendSim.toys[0]!.pos.z = 4;
    stepSim(friendSim, 2, { ...STILL, whack: true });
    expect(friendSim.player.pos.x).toBeGreaterThan(0);
  });

  it('keeps idle toys finite, clear and near home over five minutes', () => {
    const { world, toys } = fixture();
    stepToys(toys, 5 * 60 * 60);
    for (const toy of toys.states) {
      expect(Number.isFinite(toy.pos.x + toy.pos.y + toy.pos.z + toy.charge)).toBe(true);
      if (toy.kind === 'lantern' || toy.kind === 'popcorn' || toy.kind === 'cloud' || toy.kind === 'puffer') {
        expect(Math.hypot(toy.pos.x - toy.home.x, toy.pos.y - toy.home.y, toy.pos.z - toy.home.z)).toBeLessThan(6);
        expect(Math.hypot(toy.pos.x, toy.pos.z)).toBeLessThan(world.radius - 4);
        for (const tree of world.trees) {
          if (toy.pos.y < tree.y + tree.trunkHeight + 4 && toy.pos.y > tree.y - 4) {
            expect(Math.hypot(toy.pos.x - tree.x, toy.pos.z - tree.z)).toBeGreaterThan(tree.trunkRadius + TOY_RADIUS[toy.kind] + 3.8);
          }
        }
        for (const island of world.islands) {
          if (toy.pos.y < island.y + 4 && toy.pos.y > island.y - island.depth - 4) {
            expect(Math.hypot(toy.pos.x - island.x, toy.pos.z - island.z)).toBeGreaterThan(island.radius + TOY_RADIUS[toy.kind] + 3.8);
          }
        }
      }
    }
  });

  it('emits only finite event numbers and keeps a long step run cheap', () => {
    const { player, toys, events } = fixture();
    let swing = 1;
    const start = performance.now();
    for (let frame = 0; frame < 3600; frame += 1) {
      if (frame % 27 === 0) {
        const toy = toys.states[(frame / 27) % toys.states.length | 0]!;
        putInReach(player, toy);
        toys.hitSwing(swing++);
      }
      toys.step(DT);
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(1500);
    for (const event of events) {
      if (event.type !== 'toy') continue;
      expect(Number.isFinite(event.pos.x + event.pos.y + event.pos.z + event.dir.x + event.dir.y + event.dir.z + event.strength)).toBe(true);
    }
  });
});
