import { describe, expect, it } from 'vitest';
import { canopyCeiling, ChaseCamera, type ChaseOutput } from '../src/camera/chase';
import { PRESETS, type Settings } from '../src/core/settings';
import { GameCore } from '../src/game';
import { trunkAt, trunkCount } from '../src/render/world/foliage';
import { createSim } from '../src/sim/sim';
import type { InputFrame, Sim, World } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

/**
 * The camera through every new move, driven by the real simulation and frame loop at 30, 60 and
 * 120 frames a second: how fast the view turns and how sharply that turning changes.
 */

const world: World = createWorld();
const RATES = [30, 60, 120] as const;

type Script = (t: number, input: InputFrame) => void;
interface Scene {
  name: string;
  setup(sim: Sim): void;
  script: Script;
  seconds: number;
}

function frame(): InputFrame {
  return { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };
}

function settings(thrill: number): Settings {
  return { ...PRESETS.fun, thrill, shake: 0, hitStop: false, sound: 0, music: 0, buzz: false, tilt: false, preset: 'custom' };
}

/** Like the debug teleport: put him somewhere in the air, still. */
function place(sim: Sim, x: number, y: number | null, z: number, yaw: number): void {
  const p = sim.player;
  p.pos.x = x;
  p.pos.y = y ?? world.terrainHeight(x, z) + 0.05;
  p.pos.z = z;
  p.vel.x = 0;
  p.vel.y = 0;
  p.vel.z = 0;
  p.yaw = yaw;
  p.pitch = 0;
  p.bank = 0;
  p.speed = 0;
  p.mode = 'air';
  p.modeTime = 0;
  p.riding = -1;
  p.perch = -1;
  p.swing = 0;
  p.flipPitch = 0;
  p.flipRoll = 0;
  p.coasting = -1;
}

const between = (t: number, from: number, to: number): boolean => t >= from && t < to;
/** Two jumps to open the cape, then a double tap on one axis. */
const glideThenTap = (axis: 'moveX' | 'moveY', value: number): Script => (t, input) => {
  input.jump = between(t, 0, 0.04) || between(t, 0.17, 0.21);
  if (between(t, 0.85, 0.9) || between(t, 0.95, 1.0)) input[axis] = value;
};
const climbTree = world.trees.filter(tree => tree.trunkHeight > 4.5).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0]!;

const SCENES: Scene[] = [
  {
    name: 'hang, swing, let go',
    setup: () => undefined,
    script: (t, input) => {
      input.moveX = between(t, 1, 2.5) ? 1 : 0;
      input.moveY = between(t, 3, 4) ? 1 : 0;
      input.jump = between(t, 5, 5.04);
    },
    seconds: 8,
  },
  {
    name: 'climb a tree and leap off',
    setup: sim => place(sim, climbTree.x - 3, null, climbTree.z, Math.PI / 2),
    script: (t, input) => {
      input.moveY = between(t, 0.3, 3.5) ? 1 : 0;
      input.moveX = between(t, 3.5, 4.5) ? 1 : 0;
      input.jump = between(t, 0.45, 0.49) || between(t, 5, 5.04);
    },
    seconds: 8,
  },
  { name: 'barrel roll', setup: sim => place(sim, 10, 40, -60, 0), script: glideThenTap('moveX', 1), seconds: 4 },
  { name: 'loop', setup: sim => place(sim, 10, 40, -60, 0), script: glideThenTap('moveY', -1), seconds: 5 },
  { name: 'plunge', setup: sim => place(sim, 10, 60, -60, 0), script: glideThenTap('moveY', 1), seconds: 5 },
  {
    name: 'coaster',
    setup: sim => place(sim, -4.4, 33, 29, 0),
    script: (t, input) => { input.jump = between(t, 0, 0.04); },
    seconds: 40,
  },
];

interface Sample { t: number; out: ChaseOutput; coasting: number; mode: string; speed: number; yaw: number; y: number; perch: number; fov: number }
interface Run { samples: Sample[]; turn: number; turnAt: number; accel: number; accelAt: number; events: string[] }

function unit(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** Angular velocity carrying unit vector a to b over dt. */
function spin(a: readonly number[], b: readonly number[], dt: number): [number, number, number] {
  const cx = a[1]! * b[2]! - a[2]! * b[1]!;
  const cy = a[2]! * b[0]! - a[0]! * b[2]!;
  const cz = a[0]! * b[1]! - a[1]! * b[0]!;
  const sin = Math.hypot(cx, cy, cz);
  const cos = a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const angle = Math.atan2(sin, cos);
  const k = sin > 1e-9 ? angle / sin / dt : 0;
  return [cx * k, cy * k, cz * k];
}

function film(scene: Scene, rate: number, thrill: number): Run {
  const sim = createSim(world, { hanging: true });
  const chosen = settings(thrill);
  const core = new GameCore(sim, () => chosen);
  core.start();
  const chase = new ChaseCamera();
  scene.setup(sim);
  core.resetClock();
  core.snap();
  chase.reset(core.pose);
  const input = frame();
  const dt = 1 / rate;
  const samples: Sample[] = [];
  const events: string[] = [];
  let prevDir: number[] | null = null;
  let prevUp: number[] | null = null;
  let prevSpin: number[] | null = null;
  let turn = 0;
  let turnAt = 0;
  let accel = 0;
  let accelAt = 0;
  for (let i = 0; i * dt < scene.seconds; i += 1) {
    const t = i * dt;
    Object.assign(input, frame());
    scene.script(t, input);
    core.frame(dt, input, chase.yaw);
    for (const event of core.events) {
      chase.notice(event);
      if (event.type === 'perch') events.push(`perch ${event.action}`);
      if (event.type === 'trick') events.push(`trick ${event.trick}`);
      if (event.type === 'coaster') events.push(`coaster ${event.action}`);
    }
    const out = chase.update(core.pose, sim.player, world, chosen, input, core.dt, core.realDt);
    const copy: ChaseOutput = { pos: { ...out.pos }, target: { ...out.target }, up: { ...out.up }, fov: out.fov, roll: out.roll };
    const p = sim.player;
    samples.push({ t, out: copy, coasting: p.coasting, mode: p.mode, speed: p.speed, yaw: p.yaw, y: p.pos.y, perch: p.perch, fov: out.fov });
    const dir = unit(out.target.x - out.pos.x, out.target.y - out.pos.y, out.target.z - out.pos.z);
    const up = unit(out.up.x, out.up.y, out.up.z);
    if (prevDir && prevUp) {
      // The whole view's turn: where it looks, and how it rolls about that.
      const a = spin(prevDir, dir, dt);
      const b = spin(prevUp, up, dt);
      const w = [a[0] + b[0] * 0.5, a[1] + b[1] * 0.5, a[2] + b[2] * 0.5];
      const rateNow = Math.max(Math.hypot(a[0], a[1], a[2]), Math.hypot(b[0], b[1], b[2]));
      if (rateNow > turn) { turn = rateNow; turnAt = t; }
      if (prevSpin) {
        const change = Math.hypot(w[0]! - prevSpin[0]!, w[1]! - prevSpin[1]!, w[2]! - prevSpin[2]!) / dt;
        if (change > accel) { accel = change; accelAt = t; }
      }
      prevSpin = w;
    }
    prevDir = dir;
    prevUp = up;
  }
  return { samples, turn, turnAt, accel, accelAt, events };
}

const DEG = Math.PI / 180;
/** Fastest the view may turn, rad/s: the corkscrew at full thrill is the fastest wanted. */
const MAX_TURN = 9;
/** Sharpest change in that turning, rad/s². */
const MAX_ACCEL = 60;

const films = new Map<string, Run>();
function filmed(scene: Scene, rate: number, thrill: number): Run {
  const key = `${scene.name} ${rate} ${thrill}`;
  let run = films.get(key);
  if (!run) films.set(key, run = film(scene, rate, thrill));
  return run;
}
const scene = (name: string): Scene => SCENES.find(s => s.name === name)!;

describe('the ride camera', () => {
  it('plays every move through as the simulation means it to', () => {
    expect(filmed(scene('hang, swing, let go'), 60, 1).events).toContain('perch drop');
    expect(filmed(scene('climb a tree and leap off'), 60, 1).events).toEqual(expect.arrayContaining(['perch grab', 'perch leap']));
    expect(filmed(scene('barrel roll'), 60, 1).events).toContain('trick roll');
    expect(filmed(scene('loop'), 60, 1).events).toContain('trick loop');
    expect(filmed(scene('plunge'), 60, 1).events).toContain('trick plunge');
    expect(filmed(scene('coaster'), 60, 1).events).toEqual(expect.arrayContaining(['coaster board', 'coaster crest', 'coaster finish']));
  });

  for (const s of SCENES) {
    it(`never jerks through "${s.name}" at 30, 60 or 120 frames a second`, () => {
      const accels: number[] = [];
      for (const rate of RATES) {
        for (const thrill of [1, 0.5, 0]) {
          const run = filmed(s, rate, thrill);
          expect(run.turn, `${rate} fps, thrill ${thrill}: turning at ${run.turnAt.toFixed(2)} s`).toBeLessThan(MAX_TURN);
          expect(run.accel, `${rate} fps, thrill ${thrill}: jolt at ${run.accelAt.toFixed(2)} s`).toBeLessThan(MAX_ACCEL);
          if (thrill === 1) accels.push(run.accel);
        }
      }
      // Nothing steps with the simulation's 60 Hz: a faster screen sees the same motion, not a sharper one.
      expect(accels[2]!).toBeLessThan(accels[0]! * 2.5 + 10);
    });
  }

  it('at Calm keeps the horizon level, never turns over and holds the field of view', () => {
    for (const s of SCENES) {
      for (const rate of [60, 120]) {
        for (const sample of filmed(s, rate, 0).samples) {
          const o = sample.out;
          const [dx, dy, dz] = unit(o.target.x - o.pos.x, o.target.y - o.pos.y, o.target.z - o.pos.z);
          // Right of the view, flat: the up must have no part along it.
          const [rx, , rz] = unit(-dz, 0, dx);
          expect(Math.abs(o.up.x * rx + o.up.z * rz), `${s.name} at ${sample.t.toFixed(2)} s`).toBeLessThan(1e-6);
          expect(o.up.y).toBeGreaterThan(0.5);
          expect(Math.abs(dy)).toBeLessThan(0.97);
          expect(o.fov).toBeCloseTo(60, 6);
          expect(o.roll).toBe(0);
        }
      }
    }
  });

  it('goes over the loop with him at full thrill, and watches it from the side at Calm', () => {
    const wild = filmed(scene('loop'), 60, 1).samples;
    expect(Math.min(...wild.map(s => s.out.up.y))).toBeLessThan(-0.5);
    const calm = filmed(scene('loop'), 60, 0).samples;
    let widest = 0;
    for (const sample of calm) {
      const o = sample.out;
      const look = Math.atan2(o.target.x - o.pos.x, o.target.z - o.pos.z);
      const off = Math.abs(Math.atan2(Math.sin(look - sample.yaw), Math.cos(look - sample.yaw)));
      widest = Math.max(widest, off);
    }
    expect(widest).toBeGreaterThan(45 * DEG);
  });

  it('tips about a third of the way round with a barrel roll and swings back level', () => {
    const run = filmed(scene('barrel roll'), 60, 1).samples;
    const most = Math.max(...run.map(s => Math.abs(s.out.roll)));
    expect(most).toBeGreaterThan(50 * DEG);
    expect(most).toBeLessThan(72 * DEG);
    expect(Math.abs(run[run.length - 1]!.out.roll)).toBeLessThan(20 * DEG);
  });

  it('lets him fall away first in a plunge, then dives after him wider', () => {
    const run = filmed(scene('plunge'), 60, 1);
    const start = run.samples.findIndex(s => s.t >= 0.95);
    const beat = run.samples.find(s => s.t >= 1.2)!;
    const at = run.samples[start]!;
    // A quarter second in he has dropped further than the view has.
    expect(at.y - beat.y).toBeGreaterThan((at.out.pos.y - beat.out.pos.y) + 0.5);
    expect(Math.max(...run.samples.map(s => s.fov))).toBeGreaterThan(90);
  });

  it('opens to about 100 degrees at the bottom of the first drop at full thrill, and no further', () => {
    const run = filmed(scene('coaster'), 60, 1).samples;
    const drop = run.filter(s => s.coasting >= 134 && s.coasting <= 270);
    const widest = Math.max(...drop.map(s => s.fov));
    expect(widest).toBeGreaterThan(97);
    expect(Math.max(...run.map(s => s.fov))).toBeLessThanOrEqual(100 + 1e-9);
    // On the lift it is narrow and close.
    const lift = run.filter(s => s.coasting > 20 && s.coasting < 100);
    expect(Math.max(...lift.map(s => s.fov))).toBeLessThan(75);
  });

  it('stays out of the trunks and under the canopy while he hangs and climbs', () => {
    const trunk = { x: 0, z: 0, radius: 0 };
    for (const name of ['hang, swing, let go', 'climb a tree and leap off']) {
      for (const thrill of [1, 0]) {
        const run = filmed(scene(name), 60, thrill).samples;
        run.forEach((sample, i) => {
          const pos = sample.out.pos;
          for (const tree of world.trees) {
            if (Math.abs(pos.x - tree.x) > 14 || Math.abs(pos.z - tree.z) > 14) continue;
            for (let k = 0; k < trunkCount(tree); k += 1) {
              trunkAt(tree, pos.y, trunk, k);
              if (trunk.radius < 0) continue;
              expect(Math.hypot(pos.x - trunk.x, pos.z - trunk.z), `${name} at ${sample.t.toFixed(2)} s`).toBeGreaterThan(trunk.radius + 0.3);
            }
          }
          // Once settled on a perch, never up in its leaves.
          const settled = i > 40 && run.slice(i - 40, i + 1).every(s => (s.mode === 'hang' || s.mode === 'climb') && s.perch === sample.perch);
          if (settled) expect(pos.y).toBeLessThanOrEqual(canopyCeiling(world.trees[sample.perch]!, pos.x, pos.z) + 1e-6);
        });
      }
    }
  });
});
