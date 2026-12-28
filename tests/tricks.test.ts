import { describe, expect, it } from 'vitest';
import { createSim } from '../src/sim/sim';
import { axes, between } from './pose';
import { createWorld } from '../src/sim/world';
import type { InputFrame, Sim } from '../src/sim/types';

const DT = 1 / 60;
const STILL: InputFrame = { moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 };

function setGlide(sim: Sim, y = 105, speed = 24): void {
  const player = sim.player;
  player.mode = 'glide';
  player.modeTime = 0;
  player.riding = -1;
  player.coasting = -1;
  player.pos.x = 0;
  player.pos.y = y;
  player.pos.z = -100;
  player.yaw = 0;
  player.pitch = 0;
  player.bank = 0;
  player.speed = speed;
  player.vel.x = 0;
  player.vel.y = 0;
  player.vel.z = speed;
}

function step(sim: Sim, input: InputFrame = STILL) {
  sim.step(input, sim.player.yaw, DT);
  return sim.drainEvents();
}

function doubleTap(sim: Sim, moveX: number, moveY: number) {
  const events = [...step(sim)];
  events.push(...step(sim, { ...STILL, moveX, moveY }));
  events.push(...step(sim));
  events.push(...step(sim, { ...STILL, moveX, moveY }));
  return events;
}

describe('flight tricks', () => {
  it('does not confuse a first steer, a held direction, look or stick wobble with a double tap', () => {
    const sim = createSim(createWorld());
    setGlide(sim);
    const initialYaw = sim.player.yaw;
    let events = step(sim, { ...STILL, moveX: 1, lookX: 2 });
    expect(sim.player.yaw).toBeLessThan(initialYaw);
    expect(events.some(event => event.type === 'trick')).toBe(false);
    for (let frame = 0; frame < 90; frame += 1) {
      const amount = frame % 3 === 0 ? 0.68 : 0.82;
      events = step(sim, { ...STILL, moveX: amount, lookX: frame });
      expect(events.some(event => event.type === 'trick')).toBe(false);
    }
  });

  it('barrel-rolls once, sidesteps five metres and finishes exactly level', () => {
    const sim = createSim(createWorld());
    setGlide(sim);
    const startX = sim.player.pos.x;
    const events = doubleTap(sim, 1, 0);
    expect(events.some(event => event.type === 'trick' && event.trick === 'roll' && event.side === 1)).toBe(true);
    let maximumStep = 0;
    for (let frame = 0; frame < 55; frame += 1) {
      const before = { ...sim.player.pos };
      step(sim);
      maximumStep = Math.max(maximumStep, Math.hypot(
        sim.player.pos.x - before.x, sim.player.pos.y - before.y, sim.player.pos.z - before.z,
      ));
    }
    expect(sim.player.pos.x - startX).toBeLessThan(-4.4);
    expect(sim.player.flipRoll).toBe(0);
    expect(sim.player.flipPitch).toBe(0);
    expect(Math.abs(sim.player.pitch)).toBeLessThan(0.3);
    expect(maximumStep).toBeLessThanOrEqual(0.9);
  });

  it('flies a complete loop at its entry speed and comes out level', () => {
    const sim = createSim(createWorld());
    setGlide(sim, 105, 18);
    const start = { ...sim.player.pos };
    const events = doubleTap(sim, 0, -1);
    expect(events.some(event => event.type === 'trick' && event.trick === 'loop')).toBe(true);
    let low = sim.player.pos.y;
    let high = low;
    for (let frame = 0; frame < 100; frame += 1) {
      step(sim);
      low = Math.min(low, sim.player.pos.y);
      high = Math.max(high, sim.player.pos.y);
    }
    expect(high - low).toBeGreaterThan(8);
    expect(Math.abs(sim.player.pos.y - start.y)).toBeLessThan(2);
    expect(sim.player.speed).toBeGreaterThanOrEqual(20.5);
    expect(Math.abs(sim.player.pitch)).toBeLessThan(0.3);
    expect(sim.player.flipPitch).toBe(0);
  });

  it('makes a low plunge a shallow dash, and a high one a dive that pulls out by itself', () => {
    const low = createSim(createWorld());
    setGlide(low, low.world.terrainHeight(0, -100) + 12);
    let events = doubleTap(low, 0, 1);
    expect(events.some(event => event.type === 'trick' && event.trick === 'plunge')).toBe(true);
    for (let frame = 0; frame < 66; frame += 1) step(low);
    expect(low.player.mode).toBe('glide');

    const sim = createSim(createWorld());
    setGlide(sim, 105);
    const startY = sim.player.pos.y;
    events = doubleTap(sim, 0, 1);
    expect(events.some(event => event.type === 'trick' && event.trick === 'plunge')).toBe(true);
    let fastest = 0;
    let lowest = startY;
    for (let frame = 0; frame < 80; frame += 1) {
      step(sim);
      fastest = Math.max(fastest, sim.player.speed);
      lowest = Math.min(lowest, sim.player.pos.y);
    }
    expect(fastest).toBeGreaterThanOrEqual(42);
    expect(startY - lowest).toBeGreaterThan(15);
    expect(Math.abs(sim.player.pitch)).toBeLessThan(0.3);
    expect(sim.player.flipRoll).toBe(0);
  });

  it('starts and ends every trick without a snap, out of a steep turn, and lets him steer a roll', () => {
    for (const riding of [false, true]) {
      for (const [x, y] of [[1, 0], [-1, 0], [0, -1], [0, 1]] as const) {
        const sim = createSim(createWorld());
        setGlide(sim, 105);
        if (riding) { sim.player.riding = 8; sim.friends[8]!.mode = 'ridden'; }
        for (let frame = 0; frame < 40; frame += 1) step(sim, { ...STILL, moveX: 1, moveY: 0.5 });
        for (let frame = 0; frame < 3; frame += 1) step(sim);
        const events = doubleTap(sim, x, y);
        expect(events.some(event => event.type === 'trick')).toBe(true);
        let last = axes(sim.player);
        const yaw = sim.player.yaw;
        for (let frame = 0; frame < 130; frame += 1) {
          step(sim, { ...STILL, moveX: x === 1 ? 1 : 0 });
          const now = axes(sim.player);
          expect(between(last.forward, now.forward), `${x} ${y} ${frame}`).toBeLessThan(0.2);
          expect(between(last.up, now.up), `${x} ${y} ${frame}`).toBeLessThan(0.36);
          last = now;
        }
        if (x === 1) expect(Math.cos(sim.player.yaw - yaw)).toBeLessThan(0.5);
      }
    }
  });

  it('copies the whole trick pose to a ridden dragon', () => {
    const sim = createSim(createWorld());
    const dragon = sim.friends[8]!;
    setGlide(sim);
    sim.player.riding = dragon.id;
    dragon.mode = 'ridden';
    step(sim);
    const events = doubleTap(sim, -1, 0);
    expect(events.some(event => event.type === 'trick' && event.trick === 'roll')).toBe(true);
    step(sim);
    expect(dragon.pitch).toBeCloseTo(sim.player.pitch + sim.player.flipPitch, 6);
    expect(dragon.bank).toBeCloseTo(sim.player.bank + sim.player.flipRoll, 6);
  });
});
