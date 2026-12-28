import { InstancedBufferGeometry, Object3D, PerspectiveCamera, Vector4 } from 'three';
import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/math';
import { PRESETS } from '../src/core/settings';
import { Sprites } from '../src/render/fx/bursts';
import { Debris, nearestExpirySlot } from '../src/render/fx/debris';
import { Fire, FIRE_COVER, FIRE_LIFE, fireOpacity } from '../src/render/fx/fire';
import { CANOPY_BURST_GAP, CanopyGate, SceneryFx } from '../src/render/fx/scenery';
import { GroundRings } from '../src/render/fx/shockwave';
import type { FrameContext } from '../src/render/view';
import { pickShakeSlot, SHAKE_SLOTS, sceneryUniforms, shakeTree } from '../src/render/world/foliage';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';
import { FixedRatePathSampler } from '../src/render/fx/sampling';
import { Ribbons } from '../src/render/fx/trail';
import { Wind } from '../src/render/fx/wind';
import type { PlayerState, Sim, SimEvent } from '../src/sim/types';

describe('FixedRatePathSampler', () => {
  function sampleAt(refreshRate: number): number[] {
    const sampler = new FixedRatePathSampler();
    const samples: number[] = [];
    const write = (x: number): void => { samples.push(x); };
    sampler.start(0, 0, 0, write);
    for (let frame = 1; frame <= refreshRate; frame += 1) {
      const t = frame / refreshRate;
      sampler.advance(t, 0, 0, 1 / refreshRate, write);
    }
    return samples;
  }

  it('records the same 60 Hz path at 30, 60 and 120 Hz', () => {
    const at30 = sampleAt(30);
    const at60 = sampleAt(60);
    const at120 = sampleAt(120);
    expect(at30).toHaveLength(61);
    expect(at60).toHaveLength(61);
    expect(at120).toHaveLength(61);
    for (let i = 0; i < at60.length; i += 1) {
      expect(at30[i]).toBeCloseTo(at60[i]!, 9);
      expect(at120[i]).toBeCloseTo(at60[i]!, 9);
    }
  });

  it('clears rather than joining across a teleport', () => {
    const sampler = new FixedRatePathSampler();
    const samples: number[] = [];
    const write = (x: number): void => { samples.push(x); };
    sampler.start(0, 0, 0, write);
    sampler.advance(1, 0, 0, 1 / 60, write);
    sampler.advance(20, 0, 0, 1 / 60, write, () => { samples.length = 0; });
    expect(samples).toEqual([20]);
  });
});

describe('debris pool replacement', () => {
  it('selects the live entry nearest the end of its life', () => {
    const state = new Float32Array([
      0.2, 1,
      0.9, 1,
      1.0, 2,
    ]);
    expect(nearestExpirySlot(state, 3, 2, 0, 1)).toBe(1);
  });

  it('breaks equal-progress ties by remaining lifetime', () => {
    const state = new Float32Array([
      0.5, 1,
      1.0, 2,
      0.25, 0.5,
    ]);
    expect(nearestExpirySlot(state, 3, 2, 0, 1)).toBe(2);
  });
});

describe('Wind Calm mode', () => {
  it('clears every ribbon immediately, even on a zero-delta frame', () => {
    const player: PlayerState = {
      pos: { x: 0, y: 10, z: 0 }, vel: { x: 0, y: 0, z: 45 }, yaw: 0, pitch: 0, bank: 0,
      mode: 'glide', speed: 45, modeTime: 1, swingTime: -1, swingSide: 1,
      chain: 0, chainHeat: 0, festival: 0, riding: -1, dizzy: 0, perch: -1, swing: 0, flipPitch: 0, flipRoll: 0, coasting: -1,
    };
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 500);
    camera.position.set(0, 4, -8);
    camera.lookAt(0, 4, 0);
    camera.updateMatrixWorld();
    const left = new Object3D();
    const right = new Object3D();
    left.position.set(-1, 10, 0);
    right.position.set(1, 10, 0);
    const wind = new Wind(() => 0.5, left, right, false);
    const ribbons = new Ribbons(2000);

    for (let i = 0; i < 30; i += 1) wind.update(player, camera, 0.6, 1 / 60);
    ribbons.begin(camera);
    wind.draw(ribbons);
    ribbons.end();
    expect(ribbons.mesh.visible).toBe(true);

    wind.update(player, camera, 0, 0);
    ribbons.begin(camera);
    wind.draw(ribbons);
    ribbons.end();
    expect(ribbons.mesh.visible).toBe(false);
  });
});

describe('scenery shake slots', () => {
  it('restarts a tree that is still shaking and otherwise takes the oldest slot', () => {
    const slots = [new Vector4(1, 1, 5, 10), new Vector4(2, 2, 3, 10), new Vector4(3, 3, 4, 10)];
    expect(pickShakeSlot(slots, 2, 2)).toBe(1);
    expect(pickShakeSlot(slots, 9, 9)).toBe(1);
    slots[1]!.z = 6;
    expect(pickShakeSlot(slots, 9, 9)).toBe(2);
  });

  it('remembers eight trees, each with its push direction and height', () => {
    const world = createWorld();
    for (let i = 0; i < SHAKE_SLOTS + 2; i += 1) shakeTree(world.trees[i]!, 3, 4, 1, 1, i);
    const a = sceneryUniforms.uShakeA.value;
    const b = sceneryUniforms.uShakeB.value;
    // The two oldest were replaced by the last two.
    const ids = a.map(s => world.trees.findIndex(t => t.x === s.x && t.z === s.y)).sort((p, q) => p - q);
    expect(ids).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    for (const s of b) {
      expect(Math.hypot(s.x, s.y)).toBeCloseTo(1, 6);
      expect(s.x).toBeCloseTo(0.6, 6);
    }
    for (const s of a) expect(s.w).toBeGreaterThanOrEqual(7);
  });
});

describe('canopy fly-through', () => {
  it('bursts at most once every 0.4 s, and only inside a canopy', () => {
    const gate = new CanopyGate();
    let bursts = 0;
    for (let f = 0; f <= 120; f += 1) if (gate.test(f % 50 < 40 ? f % 3 : -1, f / 60)) bursts += 1;
    // Two seconds with gaps: never more than one burst per 0.4 s window.
    expect(bursts).toBeLessThanOrEqual(Math.ceil(2 / CANOPY_BURST_GAP) + 1);
    expect(gate.test(-1, 3)).toBe(false);
    const times: number[] = [];
    const g2 = new CanopyGate();
    for (let f = 0; f < 240; f += 1) if (g2.test(0, f / 60)) times.push(f / 60);
    for (let i = 1; i < times.length; i += 1) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(CANOPY_BURST_GAP - 1e-9);
  });
});

describe('dragon fire', () => {
  const camera = (): PerspectiveCamera => {
    const c = new PerspectiveCamera(60, 16 / 9, 0.1, 800);
    c.position.set(0, 3, -7);
    c.lookAt(0, 2, 10);
    c.updateMatrixWorld();
    return c;
  };
  const run = (fire: Fire, cam: PerspectiveCamera, seconds: number, each?: () => void): number[] => {
    const cover: number[] = [];
    for (let f = 0; f < Math.round(seconds * 60); f += 1) {
      fire.step(1 / 60);
      fire.write(cam);
      each?.();
      cover.push(fire.coverage);
    }
    return cover;
  };

  it('is gone 0.55 s after the breath', () => {
    const fire = new Fire(120);
    fire.breathe(0, 2, 0, 0, 0, 1, 26, 38, 0, 0, 0, makeRng(3));
    expect(fire.count).toBe(38);
    const cam = camera();
    run(fire, cam, FIRE_LIFE - 0.02);
    expect(fire.count).toBeGreaterThan(0);
    run(fire, cam, 0.04);
    expect(fire.count).toBe(0);
    expect(fire.mesh.visible).toBe(false);
  });

  it('keeps its screen share under the limit from behind, from the side and head on', () => {
    for (const [dx, dz, ox, oz] of [[0, 1, 0, -5], [1, 0, -13, 6], [0, -1, 0, 20]] as const) {
      const fire = new Fire(120);
      fire.breathe(ox, 2, oz, dx, 0, dz, 26, 38, 0, 0, 0, makeRng(5));
      const cover = run(fire, camera(), 0.6);
      expect(Math.max(...cover)).toBeLessThanOrEqual(FIRE_COVER + 1e-6);
    }
  });

  it('never draws a puff right in front of the camera', () => {
    const fire = new Fire(120);
    const cam = camera();
    // Breathed straight back into the lens.
    fire.breathe(0, 3, 6, 0, 0, -1, 26, 38, 0, 0, 0, makeRng(7));
    run(fire, cam, 0.6, () => {
      const a = fire.mesh.geometry.getAttribute('aA');
      const b = fire.mesh.geometry.getAttribute('aB');
      const n = (fire.mesh.geometry as InstancedBufferGeometry).instanceCount;
      for (let i = 0; i < n; i += 1) {
        const depth = a.getZ(i) - cam.position.z;
        if (depth - a.getW(i) < 0.6) expect(b.getZ(i)).toBeLessThan(0.01);
      }
    });
  });

  it('thins out into smoke', () => {
    expect(fireOpacity(0)).toBe(0);
    expect(fireOpacity(0.3)).toBeGreaterThan(0.9);
    expect(fireOpacity(0.9)).toBeLessThan(fireOpacity(0.5));
    expect(fireOpacity(1)).toBe(0);
  });

  it('recycles the oldest puffs when the pool is full', () => {
    const fire = new Fire(40);
    for (let i = 0; i < 4; i += 1) fire.breathe(0, 2, 0, 0, 0, 1, 26, 38, 0, 0, 0, makeRng(i));
    expect(fire.count).toBe(40);
  });
});

describe('scenery effects in Calm', () => {
  const frame = (sim: Sim, preset: 'fun' | 'calm', events: SimEvent[]): FrameContext => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 800);
    camera.position.set(0, 4, -8);
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    return {
      sim, player: sim.player, friends: sim.friends, pose: { pos: sim.player.pos, yaw: 0, pitch: 0, bank: 0 }, dt: 1 / 60, realDt: 1 / 60, time: 1, steps: 1, alpha: 1,
      camera, settings: { ...PRESETS[preset], sound: 0, music: 0, buzz: false, tilt: false, preset }, events, tier: 'high',
    };
  };
  const leavesAfterClonk = (preset: 'fun' | 'calm'): number => {
    const world = createWorld();
    const sim = createSim(world);
    const rand = makeRng(9);
    const sprites = new Sprites(1700);
    const debris = new Debris(world, 'high', sprites, rand);
    const fx = new SceneryFx(world, sprites, debris, new GroundRings(world, 24), new Fire(120), undefined, rand, true);
    const tree = world.trees[0]!;
    const clonk: SimEvent = { type: 'clonk', pos: { x: tree.x, y: tree.y + 1.2, z: tree.z }, dir: { x: 1, y: 0, z: 0 }, surface: 'trunk', id: 0 };
    const f = frame(sim, preset, [clonk]);
    fx.update(f, 0);
    fx.handle(f, clonk);
    const quiet = frame(sim, preset, []);
    for (let i = 0; i < 60; i += 1) fx.update(quiet, 1 / 60);
    return debris.live;
  };

  it('sheds about half as many leaves and flecks', () => {
    const fun = leavesAfterClonk('fun');
    const calm = leavesAfterClonk('calm');
    expect(fun).toBeGreaterThanOrEqual(14);
    expect(calm).toBeGreaterThan(0);
    expect(calm / fun).toBeGreaterThan(0.35);
    expect(calm / fun).toBeLessThan(0.65);
  });
});
