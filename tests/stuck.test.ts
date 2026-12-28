import { describe, expect, it } from 'vitest';
import { createSim } from '../src/sim/sim';
import type { Sim } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

const DT = 1 / 60;
const world = createWorld();
const normal = { x: 0, y: 1, z: 0 };

/** Places on the mountain where the ground turns too steep to stand on: the lips and faces of the cliffs. */
function rims(count: number): { x: number; z: number }[] {
  const found: { x: number; z: number }[] = [];
  for (let x = -110; x <= 110; x += 2) for (let z = -110; z <= 110; z += 2) {
    if (Math.hypot(x, z) > world.radius - 6 || world.terrainHeight(x, z) < 8) continue;
    world.terrainNormal(x, z, normal);
    if (normal.y < 0.64) found.push({ x, z });
  }
  const stride = Math.max(1, Math.floor(found.length / count));
  return found.filter((_, i) => i % stride === 0);
}

/** The longest he stayed within a metre of one spot in the air, in seconds. */
function longestStop(sim: Sim, input: (t: number) => { moveX: number; moveY: number }, seconds: number): number {
  let ax = Infinity, ay = 0, az = 0, held = 0, longest = 0;
  for (let i = 0; i < seconds * 60; i += 1) {
    sim.step({ ...input(i * DT), jump: false, whack: false, lookX: 0, lookY: 0 }, sim.player.yaw, DT);
    sim.drainEvents();
    const p = sim.player;
    if (p.mode !== 'glide' && p.mode !== 'air') { ax = Infinity; held = 0; continue; }
    if (Math.hypot(p.pos.x - ax, p.pos.y - ay, p.pos.z - az) > 1) { ax = p.pos.x; ay = p.pos.y; az = p.pos.z; held = 0; }
    held += DT;
    longest = Math.max(longest, held);
  }
  return longest;
}

const HELD = {
  nothing: () => ({ moveX: 0, moveY: 0 }),
  forward: () => ({ moveX: 0, moveY: 1 }),
  back: () => ({ moveX: 0, moveY: -1 }),
  right: () => ({ moveX: 1, moveY: 0 }),
  'forward and left': () => ({ moveX: -0.707, moveY: 0.707 }),
};

describe('the cliffs', () => {
  const places = rims(16);
  for (const [name, input] of Object.entries(HELD)) {
    it(`never hold him in the air with ${name} held`, () => {
      const stuck: string[] = [];
      for (const { x, z } of places) for (let k = 0; k < 6; k += 1) for (const mode of ['glide', 'air'] as const) {
        const sim = createSim(world);
        const yaw = k * Math.PI / 3;
        Object.assign(sim.player, { mode, modeTime: 0, riding: -1, coasting: -1, perch: -1, yaw, pitch: -0.4, bank: 0, speed: 24 });
        const gx = x - Math.sin(yaw) * 6, gz = z - Math.cos(yaw) * 6;
        Object.assign(sim.player.pos, { x: gx, y: Math.max(world.terrainHeight(gx, gz), world.terrainHeight(x, z)) + 1.5, z: gz });
        Object.assign(sim.player.vel, { x: Math.sin(yaw) * 22, y: -9, z: Math.cos(yaw) * 22 });
        const stop = longestStop(sim, input, 6);
        if (stop > 0.9) stuck.push(`${mode} at ${x},${z} heading ${k * 60}: ${stop.toFixed(1)} s, y ${sim.player.pos.y.toFixed(1)}`);
      }
      expect(stuck, `${stuck.length} of ${places.length * 12}`).toEqual([]);
    }, 30000);
  }

  it('never hold a dragon either, nor a glide steered at random', () => {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const stuck: string[] = [];
    for (let run = 0; run < 160; run += 1) {
      const { x, z } = places[Math.floor(random() * places.length)]!;
      const riding = run % 4 === 0 ? 8 : -1;
      const yaw = random() * Math.PI * 2;
      const back = 5 + random() * 12;
      const gx = x - Math.sin(yaw) * back, gz = z - Math.cos(yaw) * back;
      const sim = createSim(world);
      Object.assign(sim.player, { mode: 'glide', modeTime: riding >= 0 ? 5 : 0, riding, coasting: -1, perch: -1, yaw, pitch: 0, bank: 0, speed: 20 });
      Object.assign(sim.player.pos, { x: gx, y: Math.max(world.terrainHeight(gx, gz), world.terrainHeight(x, z) - 6 * random()) + 3, z: gz });
      const moves = Array.from({ length: 12 }, () => ({ moveX: Math.round(random() * 2 - 1), moveY: Math.round(random() * 2 - 1) }));
      const stop = longestStop(sim, t => moves[Math.floor(t * 1.5) % 12]!, 8);
      if (stop > 0.9) stuck.push(`run ${run} ${riding >= 0 ? 'dragon' : 'glide'} at ${x},${z}: ${stop.toFixed(1)} s, at ${sim.player.pos.x.toFixed(0)},${sim.player.pos.y.toFixed(0)},${sim.player.pos.z.toFixed(0)}`);
    }
    expect(stuck, `${stuck.length} of 160`).toEqual([]);
  }, 30000);
});
