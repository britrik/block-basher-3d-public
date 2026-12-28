import { describe, expect, it } from 'vitest';
import { createWorld } from '../src/sim/world';
import type { TargetDef, Vec3 } from '../src/sim/types';

function serialiseTarget(target: TargetDef): string {
  return `${target.id}:${target.kind}:${target.pos.x.toFixed(5)}:${target.pos.y.toFixed(5)}:${target.pos.z.toFixed(5)}`;
}

describe('world', () => {
  it('is deterministic and has the specified layout', () => {
    const a = createWorld(7);
    const b = createWorld(7);

    expect(a.targets.map(serialiseTarget)).toEqual(b.targets.map(serialiseTarget));
    expect(a.radius).toBe(160);
    expect(a.cloudY).toBe(-18);
    expect(a.islands).toHaveLength(4);
    expect(a.updrafts).toHaveLength(5);
    expect(a.bouncePads).toHaveLength(8);

    const counts = new Map<string, number>();
    for (const target of a.targets) counts.set(target.kind, (counts.get(target.kind) ?? 0) + 1);
    expect(Object.fromEntries(counts)).toEqual({
      puffball: 68,
      tree: 46,
      crystal: 30,
      boulder: 22,
      gong: 5,
      floater: 34,
    });
  });

  it('keeps targets separated, clear of mushrooms and resting on a surface', () => {
    const world = createWorld(91);
    for (let i = 0; i < world.targets.length; i += 1) {
      const a = world.targets[i]!;
      for (let j = i + 1; j < world.targets.length; j += 1) {
        const b = world.targets[j]!;
        const dx = a.pos.x - b.pos.x;
        const dy = a.pos.y - b.pos.y;
        const dz = a.pos.z - b.pos.z;
        expect(Math.hypot(dx, dy, dz)).toBeGreaterThanOrEqual(1.5 - 1e-7);
      }
      for (const pad of world.bouncePads) {
        expect(Math.hypot(a.pos.x - pad.pos.x, a.pos.z - pad.pos.z)).toBeGreaterThanOrEqual(pad.radius);
      }
      if (a.kind !== 'floater') {
        expect(world.groundHeight(a.pos.x, a.pos.y, a.pos.z)).toBeCloseTo(a.pos.y, 5);
      }
    }
  });

  it('has a flat meadow and continuous normals across feature blends', () => {
    const world = createWorld();
    const normal: Vec3 = { x: 0, y: 0, z: 0 };
    expect(world.terrainHeight(0, 0)).toBeCloseTo(0, 8);
    expect(world.terrainHeight(12, -8)).toBeCloseTo(0, 8);

    for (let x = -84; x <= 0; x += 1) {
      expect(world.terrainNormal(x, 118, normal).y).toBeGreaterThan(Math.cos(32 * Math.PI / 180));
    }

    for (let x = -150; x <= 150; x += 3.7) {
      const z = 118 + Math.sin(x) * 20;
      const h0 = world.terrainHeight(x, z);
      const h1 = world.terrainHeight(x + 0.01, z);
      expect(Number.isFinite(h0)).toBe(true);
      expect(Math.abs(h1 - h0)).toBeLessThan(0.7);
      const n = world.terrainNormal(x, z, normal);
      expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 5);
    }
  });
});
