// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { Bone, Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { PRESETS } from '../src/core/settings';
import { BONE } from '../src/render/sloth/model';
import { createSloth } from '../src/render/sloth/index';
import type { FrameContext } from '../src/render/view';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';

// The face is painted on a canvas, which happy-dom does not draw.
const pixels = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
const paint = new Proxy({}, {
  get: (_t, key) => key === 'getImageData' ? (_x: number, _y: number, w: number, h: number) => pixels(w, h)
    : key === 'createImageData' ? pixels : () => ({ addColorStop() {} }),
  set: () => true,
});
HTMLCanvasElement.prototype.getContext = (() => paint) as never;

it('carries the stick clear of his head at every running speed', () => {
  const sim = createSim(createWorld());
  const player = sim.player;
  const view = createSloth();
  const bones: Bone[] = [];
  view.object.traverse(o => { if ((o as Bone).isBone) bones.push(o as Bone); });
  const head = bones.find(b => b.children.some(c => (c as { isMesh?: boolean }).isMesh && b.children.length === 1))!;
  expect(head.position.y).toBeGreaterThan(0);
  expect(bones.length).toBeGreaterThan(BONE.head);
  const point = new Vector3();
  const inverse = new Matrix4();
  for (const speed of [2, 5, 8, 11, 14, 16]) {
    player.vel.z = speed;
    player.speed = speed;
    let nearest = Infinity;
    for (let i = 0; i < 300; i += 1) {
      view.update({
        sim, player, pose: { pos: player.pos, yaw: 0, pitch: 0, bank: 0, flipPitch: 0, flipRoll: 0 }, friends: [], dt: 1 / 60, realDt: 1 / 60, time: i / 60,
        steps: 1, alpha: 1, camera: new PerspectiveCamera(), settings: PRESETS.fun, events: [], tier: 'high',
      } as unknown as FrameContext);
      if (i < 150) continue;
      inverse.copy(head.matrixWorld).invert();
      for (let k = 0; k <= 30; k += 1) {
        point.copy(view.stickBase).lerp(view.stickTip, k / 30).applyMatrix4(inverse);
        // Skull half-sizes, so 1 is the skin; the fur reaches about 1.25.
        nearest = Math.min(nearest, Math.hypot(point.x / 0.303, (point.y - 0.17) / 0.225, (point.z - 0.03) / 0.215));
      }
    }
    expect(nearest, `at ${speed} m/s`).toBeGreaterThan(1.3);
  }
});
