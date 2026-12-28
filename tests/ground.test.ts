import { expect, it } from 'vitest';
import { createWorld } from '../src/sim/world';
import { buildTerrainGeometry } from '../src/render/world/terrain';

it('draws the ground where he stands and grass grows, right up to the cliff edges', () => {
  const world = createWorld();
  const { geometry, high, low } = buildTerrainGeometry(world);
  const p = geometry.getAttribute('position');
  const normal = { x: 0, y: 1, z: 0 };
  for (const [index, limit, most] of [[high, 0.3, 46_000], [low, 0.6, 19_000]] as const) {
    let worst = 0;
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      for (const [u, v] of [[0.33, 0.33], [0.5, 0.5], [0.5, 0], [0, 0.5], [0.6, 0.2]] as const) {
        const w = 1 - u - v;
        const x = p.getX(a) * w + p.getX(b) * u + p.getX(c) * v;
        const z = p.getZ(a) * w + p.getZ(b) * u + p.getZ(c) * v;
        const height = world.terrainHeight(x, z);
        world.terrainNormal(x, z, normal);
        // Grass does not grow on anything steeper or lower.
        if (normal.y < 0.6 || height < -6) continue;
        worst = Math.max(worst, height - (p.getY(a) * w + p.getY(b) * u + p.getY(c) * v));
      }
    }
    expect(worst).toBeLessThan(limit);
    expect(index.count / 3).toBeLessThan(most);
  }
});
