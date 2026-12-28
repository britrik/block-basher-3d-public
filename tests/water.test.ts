import { Mesh, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createWater } from '../src/render/world/water';
import { createWorld } from '../src/sim/world';

it('turns the billows of the cloud sea towards the sky', () => {
  const world = createWorld();
  for (const tier of ['high', 'low'] as const) {
    const sea = createWater(world, tier).object.getObjectByName('cloud-sea') as Mesh;
    const position = sea.geometry.getAttribute('position');
    const index = sea.geometry.getIndex()!;
    const corner = (i: number): Vector3 => new Vector3().fromBufferAttribute(position, index.getX(i));
    let down = 0;
    for (let i = 0; i < index.count; i += 3) {
      const a = corner(i);
      if (corner(i + 1).sub(a).cross(corner(i + 2).sub(a)).y <= 0) down += 1;
    }
    expect(down, tier).toBe(0);
  }
});
