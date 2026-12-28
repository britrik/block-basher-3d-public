import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/settings';
import { GameCore } from '../src/game';
import { KeyboardInput } from '../src/input/keyboard';
import { createSim } from '../src/sim/sim';
import type { Sim, SimEvent } from '../src/sim/types';
import { createWorld } from '../src/sim/world';

const DT = 1 / 60;
const world = createWorld();

function flying(y = 105): Sim {
  const sim = createSim(world);
  Object.assign(sim.player, { mode: 'glide', modeTime: 0, riding: -1, coasting: -1, yaw: 0, pitch: 0, bank: 0, speed: 24 });
  Object.assign(sim.player.pos, { x: 0, y, z: -100 });
  Object.assign(sim.player.vel, { x: 0, y: 0, z: 24 });
  return sim;
}

type Press = [at: number, code: string, down: boolean];
/** Real key events at these times (in seconds), read at the frame rate given; the tricks that came of it. */
function play(sim: Sim, presses: Press[], seconds = 1.5, fps = 60): string[] {
  const target = new EventTarget();
  const keys = new KeyboardInput(target, () => {}, () => {}, () => {});
  const queue = [...presses].sort((a, b) => a[0] - b[0]);
  const tricks: string[] = [];
  let owed = 0;
  for (let time = 0; time < seconds; time += 1 / fps) {
    while (queue.length && queue[0]![0] <= time) {
      const [, code, down] = queue.shift()!;
      target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code, repeat: false }));
    }
    let moveX = keys.moveX, moveY = keys.moveY;
    const length = Math.hypot(moveX, moveY);
    if (length > 1) { moveX /= length; moveY /= length; }
    keys.consumePulses();
    for (owed += 1 / fps; owed >= DT - 1e-9; owed -= DT) {
      sim.step({ moveX, moveY, jump: false, whack: false, lookX: 0, lookY: 0 }, sim.player.yaw, DT);
      for (const event of sim.drainEvents()) if (event.type === 'trick') tricks.push(event.trick + (event.trick === 'roll' ? event.side : ''));
    }
  }
  keys.dispose();
  return tricks;
}
const twice = (code: string, hold: number, gap: number, at = 0.3): Press[] => [
  [at, code, true], [at + hold, code, false], [at + hold + gap, code, true], [at + hold * 2 + gap, code, false],
];

const KEYS = [['KeyD', 'roll1'], ['KeyA', 'roll-1'], ['KeyS', 'loop'], ['KeyW', 'plunge'], ['ArrowRight', 'roll1'], ['ArrowDown', 'loop']] as const;

describe('double taps as people make them', () => {
  for (const [code, trick] of KEYS) {
    it(`${code} twice does a ${trick}, quick or slow`, () => {
      for (const hold of [0.03, 0.08, 0.15, 0.24]) for (const gap of [0.04, 0.1, 0.2, 0.28]) {
        expect(play(flying(), twice(code, hold, gap)), `held ${hold}, gap ${gap}`).toEqual([trick]);
      }
    });
  }

  it('works with another direction held down', () => {
    for (const [code, trick] of [['KeyD', 'roll1'], ['KeyA', 'roll-1'], ['KeyS', 'loop']] as const) {
      expect(play(flying(), [[0, 'KeyW', true], ...twice(code, 0.1, 0.12)]), `${code} with W`).toEqual([trick]);
    }
    expect(play(flying(), [[0, 'KeyD', true], ...twice('KeyS', 0.1, 0.12)])).toEqual(['loop']);
    expect(play(flying(), [[0, 'KeyD', true], ...twice('KeyW', 0.1, 0.12)])).toEqual(['plunge']);
  });

  it('sees taps that begin and end between two slow frames', () => {
    for (const offset of [0, 0.01, 0.02, 0.03]) {
      expect(play(flying(), twice('KeyD', 0.02, 0.06, 0.3 + offset), 1.5, 20), `offset ${offset}`).toEqual(['roll1']);
    }
  });

  it('follows one trick with the next when asked during it', () => {
    expect(play(flying(), [...twice('KeyD', 0.08, 0.1), ...twice('KeyA', 0.08, 0.1, 0.8)], 3)).toEqual(['roll1', 'roll-1']);
  });

  it('does not take steering for a trick', () => {
    expect(play(flying(), twice('KeyD', 0.6, 0.1), 2.5)).toEqual([]);
    expect(play(flying(), twice('KeyD', 0.1, 0.6), 2.5)).toEqual([]);
    expect(play(flying(), [[0.3, 'KeyD', true], [0.4, 'KeyD', false], [0.45, 'KeyA', true], [0.55, 'KeyA', false]])).toEqual([]);
  });

  it('plunges at any height without being driven into the ground', () => {
    const ground = world.terrainHeight(0, -100);
    for (const height of [3, 6, 10, 14, 18, 30, 60]) {
      const sim = flying(ground + height);
      expect(play(sim, twice('KeyW', 0.06, 0.08, 0.02), 0.4), `${height} m up`).toEqual(['plunge']);
      let last = sim.player.flipRoll, jump = 0;
      for (let i = 0; i < 80; i += 1) {
        sim.step({ moveX: 0, moveY: 0, jump: false, whack: false, lookX: 0, lookY: 0 }, sim.player.yaw, DT);
        const turn = sim.player.flipRoll - last;
        if (sim.player.mode === 'glide') jump = Math.max(jump, Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))));
        last = sim.player.flipRoll;
      }
      expect(jump, `${height} m up`).toBeLessThan(0.6);
      if (height >= 10) expect(sim.player.mode, `${height} m up`).toBe('glide');
    }
  });
});

/** The same through the game's own loop, with something solid struck at each of these times, which holds the game still for a moment. */
function playThroughHits(presses: Press[], hits: number[], fps: number, seconds = 1.5): string[] {
  const sim = flying();
  const tricks: string[] = [];
  const struck = [...hits];
  let time = 0;
  const drain = sim.drainEvents.bind(sim);
  sim.drainEvents = (): SimEvent[] => {
    const events = drain();
    for (const event of events) if (event.type === 'trick') tricks.push(event.trick + (event.trick === 'roll' ? event.side : ''));
    if (struck.length && time >= struck[0]!) {
      struck.shift();
      events.push({ type: 'slam', pos: { x: 0, y: 0, z: 0 }, radius: 6, impact: 30 });
    }
    return events;
  };
  const core = new GameCore(sim, () => ({ ...PRESETS.fun, hitStop: true, sound: 0, music: 0, buzz: false, tilt: false, preset: 'fun' }));
  core.start();
  const target = new EventTarget();
  const keys = new KeyboardInput(target, () => {}, () => {}, () => {});
  const queue = [...presses].sort((a, b) => a[0] - b[0]);
  for (; time < seconds; time += 1 / fps) {
    while (queue.length && queue[0]![0] <= time) {
      const [, code, down] = queue.shift()!;
      target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code, repeat: false }));
    }
    let moveX = keys.moveX, moveY = keys.moveY;
    const length = Math.hypot(moveX, moveY);
    if (length > 1) { moveX /= length; moveY /= length; }
    keys.consumePulses();
    core.frame(1 / fps, { moveX, moveY, jump: false, whack: false, lookX: 0, lookY: 0 }, sim.player.yaw);
  }
  keys.dispose();
  return tricks;
}

describe('double taps while bashing', () => {
  for (const fps of [30, 60, 120, 144]) {
    it(`counts a tap made while a hit holds the game still, at ${fps} frames a second`, () => {
      for (const [code, trick] of [['KeyD', 'roll1'], ['KeyS', 'loop'], ['KeyW', 'plunge']] as const) {
        for (let hit = 0.24; hit < 0.62; hit += 0.02) {
          expect(playThroughHits(twice(code, 0.06, 0.11), [hit], fps), `${code}, hit at ${hit.toFixed(2)}`).toEqual([trick]);
        }
      }
    });
  }

  it('counts both taps when each lands on a hit', () => {
    expect(playThroughHits(twice('KeyD', 0.05, 0.12), [0.29, 0.46], 60)).toEqual(['roll1']);
  });

  it('still does not take steering for a trick', () => {
    for (let hit = 0.24; hit < 1.2; hit += 0.04) {
      expect(playThroughHits(twice('KeyD', 0.6, 0.1), [hit], 60, 2.5), `hit at ${hit.toFixed(2)}`).toEqual([]);
    }
  });
});
