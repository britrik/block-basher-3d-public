import { describe, expect, it } from 'vitest';
import { PRESETS, type Settings } from '../src/core/settings';
import {
  AdaptiveResolution,
  createObservable,
  GameCore,
  HIT_STOP,
  HitStopTracker,
  interpolatePose,
} from '../src/game';
import type { Pose } from '../src/render/view';
import { createPlayer } from '../src/sim/player';
import { createSim } from '../src/sim/sim';
import type { InputFrame, Sim, SimEvent, TargetKind, World } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

const world: World = createWorld();
const STEP = 1 / 60;

function settings(hitStop = true): Settings {
  return { ...PRESETS.fun, hitStop, sound: 0.7, music: 0.5, buzz: true, tilt: false, preset: 'fun' };
}

function frame(patch: Partial<InputFrame> = {}): InputFrame {
  return { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0, ...patch };
}

function hit(kind: TargetKind = 'puffball', broke = false): SimEvent {
  return { type: 'hit', pos: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, id: 1, kind, broke, chain: 1, heat: 0.1 };
}

/** Records every step's input and emits scripted events on chosen steps. */
class FakeSim implements Sim {
  readonly world = world;
  readonly player = createPlayer(world);
  readonly targets = [];
  readonly friends = [];
  readonly toys = [];
  readonly inputs: InputFrame[] = [];
  readonly script = new Map<number, SimEvent[]>();
  private pending: SimEvent[] = [];

  step(input: InputFrame, _cameraYaw: number, dt: number): void {
    this.inputs.push({ ...input });
    this.player.pos.z += dt;
    // A swing starts on the first whack press, as combat would.
    if (input.whack && this.player.swingTime < 0) this.player.swingTime = 0;
    else if (this.player.swingTime >= 0) this.player.swingTime = this.player.swingTime + dt > 0.34 ? -1 : this.player.swingTime + dt;
    this.pending.push(...(this.script.get(this.inputs.length) ?? []));
  }

  drainEvents(): SimEvent[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }
}

describe('hit-stop mapping', () => {
  it('follows the spec: 45, 70 on a break, 90 for slam and gong, 20 for held repeats within 1 s', () => {
    const tracker = new HitStopTracker();
    expect(tracker.evaluate([hit()], false, 0)).toBe(HIT_STOP.hit);
    expect(tracker.evaluate([hit('tree', true)], false, 1)).toBe(HIT_STOP.broke);
    expect(tracker.evaluate([{ type: 'slam', pos: { x: 0, y: 0, z: 0 }, radius: 6, impact: 30 }], false, 2)).toBe(HIT_STOP.big);
    expect(tracker.evaluate([{ type: 'gong', pos: { x: 0, y: 0, z: 0 }, id: 2, index: 0, firstTime: true, litCount: 1 }], false, 3)).toBe(HIT_STOP.big);
    expect(tracker.evaluate([{ type: 'whoosh', pos: { x: 0, y: 0, z: 0 } }], true, 3.5)).toBe(0);

    // Holding whack: the first contact is full, repeats inside a second are 20 ms.
    expect(tracker.evaluate([hit()], true, 10)).toBe(HIT_STOP.hit);
    expect(tracker.evaluate([hit('crystal', true)], true, 10.45)).toBe(HIT_STOP.repeat);
    expect(tracker.evaluate([hit()], true, 10.9)).toBe(HIT_STOP.repeat);
    // A gap over a second is a fresh contact again.
    expect(tracker.evaluate([hit()], true, 12.2)).toBe(HIT_STOP.hit);
    // Letting go resets it.
    expect(tracker.evaluate([], false, 12.3)).toBe(0);
    expect(tracker.evaluate([hit()], true, 12.5)).toBe(HIT_STOP.hit);
    // A slam keeps its full weight even mid-chain; lighting a gong is a moment of its own.
    expect(tracker.evaluate([hit(), { type: 'slam', pos: { x: 0, y: 0, z: 0 }, radius: 6, impact: 30 }], true, 12.9)).toBe(HIT_STOP.big);
    expect(tracker.evaluate([{ type: 'gong', pos: { x: 0, y: 0, z: 0 }, id: 2, index: 1, firstTime: true, litCount: 2 }], true, 13.3)).toBe(HIT_STOP.big);
    expect(tracker.evaluate([{ type: 'gong', pos: { x: 0, y: 0, z: 0 }, id: 2, index: 1, firstTime: false, litCount: 2 }], true, 13.7)).toBe(HIT_STOP.repeat);
  });

  it('freezes visual time while real time carries on, then resumes', () => {
    const sim = new FakeSim();
    sim.script.set(3, [hit('puffball', true)]);
    const core = new GameCore(sim, () => settings(true));
    core.start();
    for (let i = 0; i < 3; i += 1) core.frame(STEP, frame({ whack: i === 2 }), 0);
    expect(sim.inputs.length).toBe(3);
    expect(core.contact).toBe('break');
    let frozenFrames = 0;
    for (let i = 0; i < 4; i += 1) {
      core.frame(STEP, frame(), 0);
      if (core.dt === 0) {
        frozenFrames += 1;
        expect(core.realDt).toBeCloseTo(STEP, 9);
        expect(core.steps).toBe(0);
      }
    }
    // 70 ms is a little over four frames.
    expect(frozenFrames).toBe(4);
    core.frame(STEP, frame(), 0);
    core.frame(STEP, frame(), 0);
    expect(core.dt).toBeCloseTo(STEP, 9);
    expect(sim.inputs.length).toBeGreaterThan(3);
  });

  it('holds the contact pose through the freeze and never snaps backwards', () => {
    const sim = new FakeSim();
    sim.script.set(4, [hit('boulder', false)]);
    sim.script.set(30, [{ type: 'slam', pos: { x: 0, y: 0, z: 0 }, radius: 8, impact: 40 }]);
    const core = new GameCore(sim, () => settings(true));
    core.start();
    let previous = core.pose.pos.z;
    let frozen = 0;
    for (let i = 0; i < 80; i += 1) {
      core.frame(i % 3 === 0 ? STEP * 1.7 : STEP * 0.6, frame({ whack: i === 1 }), 0);
      expect(core.pose.pos.z).toBeGreaterThanOrEqual(previous - 1e-12);
      if (core.dt === 0) {
        frozen += 1;
        expect(core.pose.pos.z).toBeCloseTo(previous, 12);
      }
      previous = core.pose.pos.z;
    }
    expect(frozen).toBeGreaterThanOrEqual(6);
  });

  it('never freezes when hit-stop is off', () => {
    const sim = new FakeSim();
    sim.script.set(2, [{ type: 'slam', pos: { x: 0, y: 0, z: 0 }, radius: 8, impact: 40 }]);
    const core = new GameCore(sim, () => settings(false));
    core.start();
    for (let i = 0; i < 10; i += 1) {
      core.frame(STEP, frame(), 0);
      expect(core.dt).toBeGreaterThan(0);
      expect(core.steps).toBe(1);
    }
  });

  it('never applies hit-stop to clonk, fire or friend movement events', () => {
    const events: SimEvent[] = [
      { type: 'clonk', pos: { x: 0, y: 0, z: 1 }, dir: { x: 0, y: 0, z: -1 }, surface: 'trunk', id: 3 },
      { type: 'fire', pos: { x: 0, y: 2, z: 0 }, dir: { x: 0, y: 0, z: 1 }, range: 26, id: 8 },
      { type: 'friend', action: 'mount', pos: { x: 0, y: 0, z: 0 }, id: 8, kind: 'dragon' },
    ];
    const expected = ['clonk', 'fire', 'mount'] as const;
    for (let i = 0; i < events.length; i += 1) {
      const sim = new FakeSim();
      sim.script.set(1, [events[i]!]);
      const core = new GameCore(sim, () => settings(true));
      core.start();
      core.frame(STEP, frame({ whack: true }), 0);
      expect(core.contact).toBe(expected[i]);
      expect(core.frozen).toBe(false);
      expect(core.dt).toBeGreaterThan(0);
    }
  });

  it('stops at most once per swing', () => {
    const sim = new FakeSim();
    sim.script.set(5, [hit()]);
    sim.script.set(8, [hit()]);
    const core = new GameCore(sim, () => settings(true));
    core.start();
    let freezes = 0;
    for (let i = 0; i < 30; i += 1) {
      const wasFrozen = core.frozen;
      core.frame(STEP, frame({ whack: i === 0 }), 0);
      if (!wasFrozen && core.frozen) freezes += 1;
    }
    expect(freezes).toBe(1);
  });
});

describe('GameCore', () => {
  it('runs at most 5 catch-up steps after a 5 s gap and does not teleport', () => {
    const sim = createSim(world);
    const core = new GameCore(sim, () => settings());
    core.start();
    core.frame(STEP, frame(), 0);
    const before = { ...sim.player.pos };
    core.frame(5, frame({ moveY: 1 }), 0);
    expect(core.steps).toBe(5);
    expect(core.dt).toBeLessThanOrEqual(0.1);
    expect(Math.hypot(sim.player.pos.x - before.x, sim.player.pos.z - before.z)).toBeLessThan(1);
    core.frame(0, frame(), 0);
    expect(core.steps).toBe(0);
  });

  it('ignores input in attract mode, then counts the very press that starts it', () => {
    const sim = createSim(world);
    const core = new GameCore(sim, () => settings());
    const spawn = { ...sim.player.pos };
    for (let i = 0; i < 60; i += 1) core.frame(STEP, frame({ moveY: 1, jump: i % 2 === 0 }), 0);
    expect(sim.player.pos).toEqual(spawn);
    expect(sim.player.mode).toBe('ground');

    // The gesture calls start(); its press appears in the next sample.
    core.start();
    core.frame(STEP, frame({ jump: true }), 0);
    expect(sim.player.mode).toBe('air');
    expect(sim.player.vel.y).toBeGreaterThan(10);
  });

  it('keeps a press shorter than a frame alive through frames with no step', () => {
    const sim = new FakeSim();
    const core = new GameCore(sim, () => settings());
    core.start();
    core.frame(STEP, frame(), 0);
    // 240 Hz display: the press lands on a frame too short to step.
    core.frame(STEP / 4, frame({ jump: true }), 0);
    expect(core.steps).toBe(0);
    core.frame(STEP / 4, frame(), 0);
    core.frame(STEP / 4, frame(), 0);
    core.frame(STEP / 4, frame(), 0);
    expect(sim.inputs.at(-1)!.jump).toBe(true);
    core.frame(STEP, frame(), 0);
    expect(sim.inputs.at(-1)!.jump).toBe(false);
  });

  it('drops accumulated time and stale presses on reset', () => {
    const sim = new FakeSim();
    const core = new GameCore(sim, () => settings());
    core.start();
    core.frame(STEP * 0.9, frame({ whack: true }), 0);
    expect(core.steps).toBe(0);
    core.resetClock();
    core.frame(STEP * 0.2, frame(), 0);
    expect(core.steps).toBe(0);
    core.frame(STEP, frame(), 0);
    expect(sim.inputs.at(-1)!.whack).toBe(false);
  });

  it('interpolates between steps', () => {
    const sim = new FakeSim();
    const core = new GameCore(sim, () => settings());
    core.start();
    core.frame(STEP, frame(), 0);
    const z1 = sim.player.pos.z;
    core.frame(STEP * 0.5, frame(), 0);
    expect(core.pose.pos.z).toBeLessThan(z1);
    expect(core.pose.pos.z).toBeGreaterThan(z1 - STEP);
  });
});

describe('interpolatePose', () => {
  it('takes the shortest way round for angles', () => {
    const a: Pose = { pos: { x: 0, y: 0, z: 0 }, yaw: Math.PI - 0.1, pitch: 0, bank: 0 };
    const b: Pose = { pos: { x: 2, y: 4, z: 6 }, yaw: -Math.PI + 0.1, pitch: 0.4, bank: -0.2 };
    const out: Pose = { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0 };
    interpolatePose(a, b, 0.5, out);
    expect(Math.abs(out.yaw)).toBeCloseTo(Math.PI, 9);
    expect(out.pos).toEqual({ x: 1, y: 2, z: 3 });
    expect(out.pitch).toBeCloseTo(0.2, 9);
    expect(out.bank).toBeCloseTo(-0.1, 9);
  });
});

describe('AdaptiveResolution', () => {
  it('drops 0.1 after 2 s of slow frames and climbs 0.05 after 10 s of fast ones', () => {
    const resolution = new AdaptiveResolution();
    let elapsed = 0;
    while (resolution.scale === 1 && elapsed < 10) {
      resolution.sample(25);
      elapsed += 0.025;
    }
    expect(resolution.scale).toBeCloseTo(0.9, 9);
    // Needs the window to fill (30 frames) plus 2 s over budget.
    expect(elapsed).toBeGreaterThan(2);
    expect(elapsed).toBeLessThan(3.2);

    elapsed = 0;
    while (resolution.scale < 0.94 && elapsed < 30) {
      resolution.sample(10);
      elapsed += 0.01;
    }
    expect(resolution.scale).toBeCloseTo(0.95, 9);
    expect(elapsed).toBeGreaterThan(10);
    expect(elapsed).toBeLessThan(11);
  });

  it('clears timing history and ignores the first second after resume', () => {
    const resolution = new AdaptiveResolution();
    for (let i = 0; i < 95; i += 1) resolution.sample(25);
    expect(resolution.scale).toBe(1);
    resolution.clear();
    for (let i = 0; i < 29; i += 1) resolution.sample(25);
    expect(resolution.p95()).toBe(25);
    expect(resolution.scale).toBe(1);

    resolution.resume();
    for (let i = 0; i < 40; i += 1) resolution.sample(25);
    expect(resolution.p95()).toBe(0);
    for (let i = 0; i < 29; i += 1) resolution.sample(25);
    expect(resolution.scale).toBe(1);
  });

  it('caps recovery at the stable level after a quick up-down reversal', () => {
    const resolution = new AdaptiveResolution();
    while (resolution.scale === 1) resolution.sample(25);
    expect(resolution.scale).toBe(0.9);
    while (resolution.scale === 0.9) resolution.sample(10);
    expect(resolution.scale).toBe(0.95);
    while (resolution.scale === 0.95) resolution.sample(25);
    expect(resolution.scale).toBe(0.85);
    for (let i = 0; i < 5000; i += 1) resolution.sample(10);
    expect(resolution.scale).toBe(0.9);
  });

  it('ignores a single long stall and never drops below its floor', () => {
    const resolution = new AdaptiveResolution(0.5);
    for (let i = 0; i < 200; i += 1) resolution.sample(16);
    expect(resolution.sample(5000)).toBe(false);
    expect(resolution.scale).toBe(1);
    // A renderer limited by pixels gets faster as the scale falls.
    for (let i = 0; i < 10_000; i += 1) resolution.sample(90 * resolution.scale ** 2);
    expect(resolution.scale).toBeCloseTo(0.5, 9);
  });

  it('gives the sharp picture back when the browser caps the rate at 30', () => {
    const resolution = new AdaptiveResolution();
    let lowest = 1;
    for (let i = 0; i < 2000; i += 1) {
      resolution.sample(33.3);
      lowest = Math.min(lowest, resolution.scale);
    }
    expect(lowest).toBeCloseTo(0.7, 9);
    expect(resolution.scale).toBe(1);
  });

  it('recovers after a brief slow spell on a 60 Hz screen', () => {
    const resolution = new AdaptiveResolution();
    while (resolution.scale === 1) resolution.sample(25);
    for (let i = 0; i < 60 * 60; i += 1) resolution.sample(16.7);
    expect(resolution.scale).toBe(1);
  });
});

describe('observable', () => {
  it('notifies subscribers until they unsubscribe', () => {
    const state = createObservable({ paused: false });
    const seen: boolean[] = [];
    const stop = state.subscribe(value => seen.push(value.paused));
    state.set({ paused: true });
    stop();
    state.set({ paused: false });
    expect(seen).toEqual([true]);
    expect(state.get().paused).toBe(false);
  });
});
