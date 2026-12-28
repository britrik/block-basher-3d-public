import { InstancedMesh, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createTargets } from '../src/render/world/targets';
import type { FrameContext } from '../src/render/view';
import { createSim } from '../src/sim/sim';
import type { SimEvent } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

describe('gong view', () => {
  it('swings the disc away from the blow and comes smoothly to rest', () => {
    const sim = createSim(createWorld());
    const gong = sim.targets.find(target => target.def.kind === 'gong')!;
    const { yaw } = gong.def;
    gong.hitDir = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) };
    const view = createTargets(sim.world, 'high');
    const frame = { sim, tier: 'high', events: [] as SimEvent[], realDt: 1 / 60, dt: 1 / 60 } as unknown as FrameContext;
    view.update(frame);
    const slot = sim.targets.filter(target => target.def.kind === 'gong').indexOf(gong);
    let disc: InstancedMesh | undefined;
    view.object.traverse(node => { if (node instanceof InstancedMesh && node.name.includes('disc')) disc = node; });
    expect(disc, 'the disc mesh').toBeDefined();
    const matrix = new Matrix4();
    /** How far the bottom of the disc is pushed along the blow. */
    const push = (): number => {
      disc!.getMatrixAt(slot, matrix);
      const low = new Vector3(0, 1.1, 0).applyMatrix4(matrix);
      return (low.x - gong.def.pos.x) * gong.hitDir.x + (low.z - gong.def.pos.z) * gong.hitDir.z;
    };
    const run = (frames: number): number[] => Array.from({ length: frames }, () => { view.update(frame); return push(); });
    (frame.events as SimEvent[]).push({ type: 'gong', id: gong.def.id } as SimEvent);
    view.update(frame);
    (frame.events as SimEvent[]).length = 0;
    const path = run(330);
    expect(Math.max(...path.slice(8, 20)), 'first swing').toBeGreaterThan(0.2);
    expect(Math.abs(path[path.length - 1]!), 'at rest').toBeLessThan(0.02);
    let jump = 0;
    for (let i = 21; i < path.length; i += 1) jump = Math.max(jump, Math.abs(path[i]! - path[i - 1]!));
    expect(jump).toBeLessThan(0.2);
  });
});
