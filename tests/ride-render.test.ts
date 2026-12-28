import { PerspectiveCamera, Vector3, type Bone, type Mesh, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { PRESETS, type Settings } from '../src/core/settings';
import { GameCore, interpolatePose } from '../src/game';
import { createSloth } from '../src/render/sloth';
import type { FrameContext, Pose } from '../src/render/view';
import { branchAt, createBranches } from '../src/render/world/branches';
import { trunkAt } from '../src/render/world/foliage';
import { createRibbon } from '../src/render/world/ribbon';
import { updatePlaceHint, type PlaceHint } from '../src/ui/hints';
import { createSim } from '../src/sim/sim';
import type { CoasterSample, InputFrame, Sim, World } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

const world: World = createWorld();

function triangles(mesh: Mesh): number {
  const index = mesh.geometry.getIndex();
  return (index ? index.count : mesh.geometry.getAttribute('position').count) / 3;
}

describe('branches', () => {
  it('leave every tree from inside its drawn trunk, and are thick enough to hang from all along', () => {
    const point = { x: 0, y: 0, z: 0, radius: 0 };
    const trunk = { x: 0, z: 0, radius: 0 };
    for (const tree of world.trees) {
      const home = tree === world.trees[world.homeTree];
      branchAt(tree, 0, point, home);
      trunkAt(tree, point.y, trunk);
      expect(Math.hypot(point.x - trunk.x, point.z - trunk.z)).toBeLessThan(trunk.radius + 0.05);
      for (let along = 0.9; along < tree.branch.length - 0.4; along += 0.25) {
        branchAt(tree, along, point, home);
        expect(point.radius).toBeGreaterThan(0.12);
        // Within a hand's width of where the simulation hangs him.
        const x = tree.x + tree.branch.dirX * along;
        const z = tree.z + tree.branch.dirZ * along;
        expect(Math.hypot(point.x - x, point.y - tree.branch.y, point.z - z)).toBeLessThan(0.12);
      }
    }
  });

  it('cost one draw and stay inside their share of the triangles', () => {
    for (const [tier, most] of [['high', 30_000], ['low', 15_000]] as const) {
      const view = createBranches(world, tier);
      const meshes: Mesh[] = [];
      view.object.traverse((o: Object3D) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
      expect(meshes).toHaveLength(1);
      // Everything near enough to be drawn at once, from the middle of the island.
      view.update(frameAt(tier, new Vector3(0, 2, 0)));
      expect(view.triangles).toBeGreaterThan(0);
      expect(view.triangles).toBeLessThan(most);
    }
  });
});

describe('the ribbon', () => {
  it('is a band as wide as the track all the way from the gate to the end', () => {
    const view = createRibbon(world, 'high');
    const mesh = view.object as Mesh;
    const position = mesh.geometry.getAttribute('position');
    const offset = mesh.geometry.getAttribute('aOffset');
    const ribbon = mesh.geometry.getAttribute('aRibbon');
    const sample: CoasterSample = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
    let widest = 0;
    let furthest = 0;
    for (let i = 0; i < position.count; i += 1) {
      if (ribbon.getZ(i) > 0.5) continue;
      const s = ribbon.getY(i);
      world.coaster.sample(s, sample);
      expect(Math.hypot(position.getX(i) - sample.pos.x, position.getY(i) - sample.pos.y, position.getZ(i) - sample.pos.z)).toBeLessThan(1e-3);
      const half = Math.hypot(offset.getX(i), offset.getY(i), offset.getZ(i));
      // Edges at the full half width, the middle on the line.
      expect(half).toBeCloseTo(Math.abs(ribbon.getX(i)) * 2.6, 4);
      widest = Math.max(widest, half);
      furthest = Math.max(furthest, s);
    }
    expect(widest).toBeCloseTo(2.6, 4);
    expect(furthest).toBeCloseTo(world.coaster.length, 3);
  });

  it('is one draw and light on triangles on either tier', () => {
    const high = createRibbon(world, 'high');
    const low = createRibbon(world, 'low');
    expect((high.object as Mesh).isMesh).toBe(true);
    expect(high.object.children).toHaveLength(0);
    // Two columns, long steps on the straights: it has to fit beside a full island.
    expect(triangles(high.object as Mesh)).toBeLessThan(2_000);
    expect(triangles(low.object as Mesh)).toBeLessThan(triangles(high.object as Mesh) * 0.85);
  });
});

describe('poses between steps', () => {
  const pose = (patch: Partial<Pose>): Pose => ({ pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, ...patch });
  const out = pose({});

  it('carry unwrapped flips on through whole turns rather than spinning back', () => {
    interpolatePose(pose({ flipPitch: 6.2 }), pose({ flipPitch: 6.5 }), 0.5, out);
    expect(out.flipPitch).toBeCloseTo(6.35, 9);
    // Dropping by a whole turn when he leaves the coaster is no movement at all.
    interpolatePose(pose({ flipRoll: 2 * Math.PI + 0.1 }), pose({ flipRoll: 0.12 }), 0.5, out);
    expect(Math.abs(out.flipRoll! - (2 * Math.PI + 0.11))).toBeLessThan(1e-9);
  });

  it('slide along the coaster, but snap on and off it and back to the start', () => {
    interpolatePose(pose({ coasting: 10 }), pose({ coasting: 11 }), 0.25, out);
    expect(out.coasting).toBeCloseTo(10.25, 9);
    interpolatePose(pose({ coasting: -1 }), pose({ coasting: 3 }), 0.25, out);
    expect(out.coasting).toBe(3);
    interpolatePose(pose({ coasting: 879 }), pose({ coasting: -1 }), 0.25, out);
    expect(out.coasting).toBe(-1);
    interpolatePose(pose({}), pose({ swing: 0.4 }), 0.5, out);
    expect(out.swing).toBeCloseTo(0.2, 9);
  });
});

describe('where hints are offered', () => {
  it('knows when he stands by a climbable tree and when he flies near the ribbon', () => {
    const out: PlaceHint = { nearTree: false, nearRibbon: false };
    const tree = world.trees.find(t => t.trunkHeight >= 3)!;
    updatePlaceHint(out, { mode: 'ground', pos: { x: tree.x + tree.trunkRadius + 1, y: tree.y, z: tree.z }, coasting: -1 }, world);
    expect(out).toEqual({ nearTree: true, nearRibbon: false });
    updatePlaceHint(out, { mode: 'air', pos: { x: tree.x + tree.trunkRadius + 1, y: tree.y, z: tree.z }, coasting: -1 }, world);
    expect(out.nearTree).toBe(false);
    const gate = world.coaster.sample(0, { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 }).pos;
    updatePlaceHint(out, { mode: 'glide', pos: { x: gate.x, y: gate.y - 20, z: gate.z }, coasting: -1 }, world);
    expect(out).toEqual({ nearTree: false, nearRibbon: true });
    updatePlaceHint(out, { mode: 'glide', pos: { ...gate }, coasting: 4 }, world);
    expect(out.nearRibbon).toBe(false);
    updatePlaceHint(out, { mode: 'glide', pos: { x: gate.x + 200, y: gate.y + 80, z: gate.z + 200 }, coasting: -1 }, world);
    expect(out.nearRibbon).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// The rig through the new moves: no limb jumps from one frame to the next.

function settings(): Settings {
  return { ...PRESETS.fun, shake: 0, hitStop: false, sound: 0, music: 0, buzz: false, tilt: false, preset: 'custom' };
}

const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 2000);

function frameAt(tier: 'high' | 'low', eye: Vector3): FrameContext {
  const sim = createSim(world);
  camera.position.copy(eye);
  return {
    sim, player: sim.player, pose: { pos: { ...sim.player.pos }, yaw: 0, pitch: 0, bank: 0 }, friends: sim.friends,
    dt: 1 / 60, realDt: 1 / 60, time: 0, steps: 1, alpha: 1, camera, settings: settings(), events: [], tier,
  };
}

type Script = (t: number, input: InputFrame) => void;
const between = (t: number, from: number, to: number): boolean => t >= from && t < to;

function place(sim: Sim, x: number, y: number | null, z: number, yaw: number): void {
  const p = sim.player;
  p.pos.x = x;
  p.pos.y = y ?? world.terrainHeight(x, z) + 0.05;
  p.pos.z = z;
  p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
  p.yaw = yaw; p.pitch = 0; p.bank = 0; p.speed = 0;
  p.mode = 'air'; p.modeTime = 0; p.riding = -1; p.perch = -1; p.swing = 0;
  p.flipPitch = 0; p.flipRoll = 0; p.coasting = -1;
}

const climbTree = world.trees.filter(tree => tree.trunkHeight > 4.5).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0]!;
const MOVES: { name: string; setup(sim: Sim): void; script: Script; seconds: number }[] = [
  {
    name: 'hang, shimmy and let go',
    setup: () => undefined,
    script: (t, input) => { input.moveX = between(t, 1, 2.5) ? 1 : 0; input.jump = between(t, 3, 3.04); },
    seconds: 5,
  },
  {
    name: 'climb and leap off',
    setup: sim => place(sim, climbTree.x - 3, null, climbTree.z, Math.PI / 2),
    script: (t, input) => {
      input.moveY = between(t, 0.3, 3) ? 1 : 0;
      input.jump = between(t, 0.45, 0.49) || between(t, 3.5, 3.54);
    },
    seconds: 5.5,
  },
  {
    name: 'barrel roll',
    setup: sim => place(sim, 10, 40, -60, 0),
    script: (t, input) => {
      input.jump = between(t, 0, 0.04) || between(t, 0.17, 0.21);
      if (between(t, 0.85, 0.9) || between(t, 0.95, 1.0)) input.moveX = 1;
    },
    seconds: 3,
  },
  {
    name: 'board the ribbon',
    setup: sim => place(sim, -4.4, 33, 29, 0),
    script: (t, input) => { input.jump = between(t, 0, 0.04); },
    seconds: 4,
  },
];

const EXTREMITIES = ['handL', 'handR', 'footL', 'footR', 'head'];
/** Most a paw, foot or the head may move from one frame to the next at 60 fps, relative to him. */
const MAX_LIMB_STEP = 0.4;
/** Most that movement may change from one frame to the next. */
const MAX_LIMB_KICK = 0.4;

function bonesOf(object: Object3D): Bone[] {
  const found: Bone[] = [];
  object.traverse(o => { if ((o as Bone).isBone && EXTREMITIES.some(name => o.name.toLowerCase().includes(name.toLowerCase()))) found.push(o as Bone); });
  return found;
}

describe('the sloth through the new moves', () => {
  for (const move of MOVES) {
    it(`moves every limb smoothly: ${move.name}`, () => {
      const sim = createSim(world, { hanging: true });
      const chosen = settings();
      const core = new GameCore(sim, () => chosen);
      core.start();
      move.setup(sim);
      core.resetClock();
      core.snap();
      // Steering as the camera behind him would.
      const heading = sim.player.yaw;
      const sloth = createSloth();
      const bones = bonesOf(sloth.object);
      expect(bones.length).toBeGreaterThanOrEqual(5);
      const input: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };
      const before = bones.map(() => new Vector3());
      const lastStep = bones.map(() => new Vector3());
      const stepNow = new Vector3();
      let kick = 0;
      let kickAt = '';
      const now = new Vector3();
      const dt = 1 / 60;
      let worst = 0;
      let worstAt = '';
      for (let i = 0; i * dt < move.seconds; i += 1) {
        const t = i * dt;
        Object.assign(input, { moveX: 0, moveY: 0, jump: false });
        move.script(t, input);
        core.frame(dt, input, heading);
        camera.position.set(core.pose.pos.x, core.pose.pos.y + 2, core.pose.pos.z - 5);
        sloth.update({
          sim, player: sim.player, pose: core.pose, friends: sim.friends, dt: core.dt, realDt: core.realDt,
          time: t, steps: core.steps, alpha: core.alpha, camera, settings: chosen, events: core.events, tier: 'high',
        });
        sloth.object.updateMatrixWorld(true);
        bones.forEach((bone, k) => {
          bone.getWorldPosition(now);
          // Relative to where he is, so that his flight does not count.
          now.x -= core.pose.pos.x;
          now.y -= core.pose.pos.y;
          now.z -= core.pose.pos.z;
          if (i > 0) {
            const step = now.distanceTo(before[k]!);
            if (step > worst) { worst = step; worstAt = `${bone.name} at ${t.toFixed(2)} s in ${sim.player.mode}`; }
            stepNow.copy(now).sub(before[k]!);
            if (i > 1) {
              const change = stepNow.distanceTo(lastStep[k]!);
              if (change > kick) { kick = change; kickAt = `${bone.name} at ${t.toFixed(2)} s in ${sim.player.mode}`; }
            }
            lastStep[k]!.copy(stepNow);
          }
          before[k]!.copy(now);
        });
      }
      // A paw a little over a third of a metre in a sixtieth of a second is a somersault or a
      // landing; letting go of a branch used to throw them 2.8 m.
      expect(worst, worstAt).toBeLessThan(MAX_LIMB_STEP);
      expect(kick, kickAt).toBeLessThan(MAX_LIMB_KICK);
    });
  }
});
