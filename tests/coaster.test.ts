import { describe, expect, it } from 'vitest';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';
import { axes, between } from './pose';
import type { CoasterSample, InputFrame, Sim } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function point(): CoasterSample {
  return { pos: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, roll: 0 };
}

function putOnTrack(sim: Sim, s: number, mode: 'air' | 'glide' = 'glide'): void {
  const sample = point();
  sim.world.coaster.sample(s, sample);
  Object.assign(sim.player.pos, sample.pos);
  sim.player.mode = mode;
  sim.player.coasting = -1;
  sim.player.yaw = sample.yaw;
  sim.player.pitch = sample.pitch;
  sim.player.speed = 20;
  const horizontal = Math.cos(sample.pitch) * 20;
  sim.player.vel.x = Math.sin(sample.yaw) * horizontal;
  sim.player.vel.y = Math.sin(sample.pitch) * 20;
  sim.player.vel.z = Math.cos(sample.yaw) * horizontal;
}

describe('sky coaster', () => {
  it('contains the lift, drop, cloud skim, loop, hills, corkscrew, helix and home run', () => {
    const world = createWorld();
    const coaster = world.coaster;
    expect(coaster.length).toBeGreaterThanOrEqual(600);
    expect(coaster.length).toBeLessThanOrEqual(900);
    const start = point();
    const crest = point();
    const drop = point();
    const skim = point();
    const loopStart = point();
    const loopEnd = point();
    const corkStart = point();
    const corkEnd = point();
    const helixStart = point();
    const helixEnd = point();
    const end = point();
    coaster.sample(0, start);
    coaster.sample(130, crest);
    coaster.sample(200, drop);
    coaster.sample(322, skim);
    coaster.sample(457, loopStart);
    coaster.sample(529, loopEnd);
    coaster.sample(675, corkStart);
    coaster.sample(719, corkEnd);
    coaster.sample(719, helixStart);
    coaster.sample(825, helixEnd);
    coaster.sample(coaster.length, end);
    expect(crest.pos.y).toBeGreaterThanOrEqual(75);
    expect(crest.pos.y - skim.pos.y).toBeGreaterThanOrEqual(45);
    expect(drop.pitch * 180 / Math.PI).toBeLessThanOrEqual(-60);
    expect(skim.pos.y - world.cloudY).toBeGreaterThanOrEqual(5);
    expect(skim.pos.y - world.cloudY).toBeLessThanOrEqual(9);
    expect(loopEnd.pitch - loopStart.pitch).toBeCloseTo(Math.PI * 2, 3);
    expect(72 / (Math.PI * 2)).toBeGreaterThanOrEqual(9);
    expect(72 / (Math.PI * 2)).toBeLessThanOrEqual(12);
    expect(Math.hypot(loopEnd.pos.x - loopStart.pos.x, loopEnd.pos.z - loopStart.pos.z)).toBeGreaterThan(6);
    expect(corkEnd.roll - corkStart.roll).toBeCloseTo(Math.PI * 2, 3);
    expect(helixStart.yaw - helixEnd.yaw).toBeGreaterThan(320 * Math.PI / 180);
    // It leans into its turns: turning left raises the yaw, and leaning left is a negative roll.
    const helixMiddle = point();
    coaster.sample(770, helixMiddle);
    expect(Math.sin(helixMiddle.roll)).toBeGreaterThan(0.7);
    expect(Math.sin(skim.roll)).toBeLessThan(-0.7);
    expect(Math.hypot(end.pos.x - start.pos.x, end.pos.y - start.pos.y, end.pos.z - start.pos.z)).toBeLessThan(30);
    const toward = Math.atan2(start.pos.x - end.pos.x, start.pos.z - end.pos.z);
    expect(Math.cos(end.yaw - toward)).toBeGreaterThan(0);
  });

  it('keeps its centreline clear of terrain, scenery, islands and separate track runs', () => {
    const world = createWorld();
    const samples: Array<{ s: number; x: number; y: number; z: number }> = [];
    const sample = point();
    for (let s = 0; s <= world.coaster.length; s += 1) {
      world.coaster.sample(s, sample);
      samples.push({ s, x: sample.pos.x, y: sample.pos.y, z: sample.pos.z });
      if (Math.hypot(sample.pos.x, sample.pos.z) <= world.radius) {
        expect(sample.pos.y - world.terrainHeight(sample.pos.x, sample.pos.z)).toBeGreaterThanOrEqual(4);
      }
      // Whoever follows a trail of floaters must not be whisked off it.
      for (const target of world.targets) {
        if (target.kind !== 'floater' || s < 16) continue;
        expect(Math.hypot(sample.pos.x - target.pos.x, sample.pos.y - target.pos.y, sample.pos.z - target.pos.z)).toBeGreaterThan(6);
      }
      for (const tree of world.trees) {
        if (sample.pos.y < tree.y - 5 || sample.pos.y > tree.y + tree.trunkHeight + 5) continue;
        expect(Math.hypot(sample.pos.x - tree.x, sample.pos.z - tree.z)).toBeGreaterThanOrEqual(5);
      }
      for (const pad of world.bouncePads) {
        if (Math.abs(sample.pos.y - pad.pos.y) > 5) continue;
        expect(Math.hypot(sample.pos.x - pad.pos.x, sample.pos.z - pad.pos.z)).toBeGreaterThanOrEqual(pad.radius + 5);
      }
      for (const island of world.islands) {
        const radial = Math.hypot(sample.pos.x - island.x, sample.pos.z - island.z);
        if (sample.pos.y > island.y + 5 || sample.pos.y < island.y - island.depth - 5) continue;
        expect(radial).toBeGreaterThanOrEqual(island.radius + 5);
      }
    }
    let selfClearance = Infinity;
    for (let first = 0; first < samples.length; first += 1) {
      for (let second = first + 12; second < samples.length; second += 1) {
        const a = samples[first]!;
        const b = samples[second]!;
        selfClearance = Math.min(selfClearance, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }
    }
    expect(selfClearance).toBeGreaterThanOrEqual(6);
  });

  it('boards from the updraft, a glide, a jump and a ridden dragon', () => {
    for (const approach of ['updraft', 'glide', 'jump', 'dragon'] as const) {
      const sim = createSim(createWorld());
      if (approach === 'updraft') {
        const updraft = sim.world.updrafts.at(-1)!;
        sim.player.pos.x = updraft.x;
        sim.player.pos.y = updraft.topY;
        sim.player.pos.z = updraft.z;
        sim.player.mode = 'glide';
        sim.player.speed = 14;
        sim.player.vel.z = 14;
      } else {
        putOnTrack(sim, approach === 'glide' ? 300 : 0, approach === 'jump' ? 'air' : 'glide');
      }
      if (approach === 'dragon') {
        const dragon = sim.friends[8]!;
        sim.player.riding = dragon.id;
        dragon.mode = 'ridden';
      }
      sim.step({ ...STILL, jump: approach === 'jump' }, sim.player.yaw, DT);
      const events = sim.drainEvents();
      expect(sim.player.coasting, approach).toBeGreaterThanOrEqual(0);
      expect(events.some(event => event.type === 'coaster' && event.action === 'board')).toBe(true);
      if (approach === 'dragon') expect(sim.player.riding).toBe(8);
    }
  });

  it('runs for 30 to 40 seconds, emits its cues and finishes smoothly above 26 m/s', () => {
    const sim = createSim(createWorld());
    putOnTrack(sim, 0);
    const actions: string[] = [];
    let elapsed = 0;
    let maximumSpeed = 0;
    let maximumStep = 0;
    let previous = { ...sim.player.pos };
    for (let frame = 0; frame < 40 * 60; frame += 1) {
      sim.step(STILL, sim.player.yaw, DT);
      elapsed += DT;
      maximumSpeed = Math.max(maximumSpeed, sim.player.speed);
      maximumStep = Math.max(maximumStep, Math.hypot(
        sim.player.pos.x - previous.x, sim.player.pos.y - previous.y, sim.player.pos.z - previous.z,
      ));
      previous = { ...sim.player.pos };
      for (const event of sim.drainEvents()) if (event.type === 'coaster') actions.push(event.action);
      if (actions.includes('finish')) break;
    }
    expect(elapsed).toBeGreaterThanOrEqual(30);
    expect(elapsed).toBeLessThanOrEqual(40);
    expect(maximumSpeed).toBeGreaterThanOrEqual(45);
    expect(maximumSpeed).toBeLessThanOrEqual(48);
    expect(maximumStep).toBeLessThanOrEqual(0.9);
    expect(actions).toContain('board');
    expect(actions).toContain('crest');
    expect(actions.filter(action => action === 'drop').length).toBeGreaterThanOrEqual(2);
    expect(actions).toContain('finish');
    expect(sim.player.coasting).toBe(-1);
    expect(sim.player.speed).toBeGreaterThanOrEqual(26);
  });

  it('leaves anywhere on jump, preserves a dragon and cannot reboard for 2.5 seconds', () => {
    const sim = createSim(createWorld());
    putOnTrack(sim, 400);
    const dragon = sim.friends[8]!;
    sim.player.riding = dragon.id;
    dragon.mode = 'ridden';
    sim.step(STILL, sim.player.yaw, DT);
    sim.drainEvents();
    for (let frame = 0; frame < 10; frame += 1) sim.step(STILL, sim.player.yaw, DT);
    sim.drainEvents();
    sim.step({ ...STILL, jump: true }, sim.player.yaw, DT);
    const leave = sim.drainEvents();
    expect(leave.some(event => event.type === 'coaster' && event.action === 'leave')).toBe(true);
    expect(sim.player.coasting).toBe(-1);
    expect(sim.player.riding).toBe(dragon.id);
    putOnTrack(sim, 400);
    for (let frame = 0; frame < 2 * 60; frame += 1) sim.step(STILL, sim.player.yaw, DT);
    expect(sim.player.coasting).toBe(-1);
    for (let frame = 0; frame < 35; frame += 1) sim.step(STILL, sim.player.yaw, DT);
    putOnTrack(sim, 400);
    sim.step(STILL, sim.player.yaw, DT);
    expect(sim.player.coasting).toBeGreaterThanOrEqual(0);
  });

  it('forgets a trick he was in the middle of, and any tap waiting, when the track takes him', () => {
    const tap = (moveX: number, moveY: number): InputFrame => ({ ...STILL, moveX, moveY });
    for (const [x, y] of [[1, 0], [-1, 0], [0, -1], [0, 1]] as const) {
      const sim = createSim(createWorld());
      Object.assign(sim.player, { mode: 'glide', modeTime: 0, coasting: -1, yaw: 0, pitch: 0, speed: 24 });
      Object.assign(sim.player.pos, { x: 0, y: 150, z: -100 });
      Object.assign(sim.player.vel, { x: 0, y: 0, z: 24 });
      const run = (input: InputFrame, steps: number): void => {
        for (let i = 0; i < steps; i += 1) sim.step(input, sim.player.yaw, DT);
      };
      run(STILL, 5); run(tap(x, y), 5); run(STILL, 5); run(tap(x, y), 5); run(STILL, 6);
      expect(sim.drainEvents().some(event => event.type === 'trick'), `${x},${y}`).toBe(true);
      expect(Math.abs(sim.player.flipPitch) + Math.abs(sim.player.flipRoll)).toBeGreaterThan(0.05);
      // A second double tap waits its turn behind the first trick.
      run(tap(x, y), 3); run(STILL, 3); run(tap(x, y), 3); run(STILL, 1);

      putOnTrack(sim, 400);
      run(STILL, 30);
      expect(sim.player.coasting).toBeGreaterThanOrEqual(0);
      run({ ...STILL, jump: true }, 1);
      expect(sim.player.coasting).toBe(-1);
      sim.drainEvents();
      const yaw = sim.player.yaw;
      let spin = 0;
      for (let i = 0; i < 60; i += 1) {
        run(STILL, 1);
        spin = Math.max(spin, Math.abs(sim.player.flipPitch), Math.abs(sim.player.flipRoll));
      }
      expect(spin, `${x},${y}`).toBeLessThan(0.05);
      expect(Math.abs(Math.atan2(Math.sin(sim.player.yaw - yaw), Math.cos(sim.player.yaw - yaw))), `${x},${y}`).toBeLessThan(0.2);
      expect(sim.drainEvents().some(event => event.type === 'trick'), `${x},${y}`).toBe(false);
    }
  });

  it('never snaps his heading or lean, boarding from any side, riding or leaving anywhere', () => {
    const world = createWorld();
    for (const riding of [false, true]) {
      for (let at = 10; at < world.coaster.length - 40; at += 47) {
        for (const turn of [0, 1.2, -1.2]) {
          const sim = createSim(world);
          putOnTrack(sim, at);
          const { player } = sim;
          player.yaw += turn;
          player.pitch = Math.max(-0.9, Math.min(0.8, player.pitch));
          const flat = Math.cos(player.pitch) * 20;
          Object.assign(player.vel, { x: Math.sin(player.yaw) * flat, y: Math.sin(player.pitch) * 20, z: Math.cos(player.yaw) * flat });
          if (riding) { player.riding = 8; sim.friends[8]!.mode = 'ridden'; }
          let last = axes(player);
          let boarded = false;
          for (let frame = 0; frame < 150; frame += 1) {
            sim.step({ ...STILL, jump: frame === 70 && player.coasting >= 0 }, player.yaw, DT);
            boarded ||= player.coasting >= 0;
            const now = axes(player);
            // Eleven degrees a step is brisk, but it is a turn and not a cut.
            expect(between(last.forward, now.forward), `forward ${at} ${turn} ${frame}`).toBeLessThan(0.2);
            expect(between(last.up, now.up), `up ${at} ${turn} ${frame}`).toBeLessThan(0.24);
            last = now;
          }
          if (turn === 0) expect(boarded).toBe(true);
          expect(Math.abs(player.flipPitch) + Math.abs(player.flipRoll)).toBeLessThan(1e-6);
        }
      }
    }
  });
});
