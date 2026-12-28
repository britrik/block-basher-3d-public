import { describe, expect, it, vi } from 'vitest';
import { createHaptics, type HapticsNavigator } from '../src/haptics';

function clock(): { now: () => number; advance: (ms: number) => void } {
  let time = 1000;
  return { now: () => time, advance: (ms: number) => { time += ms; } };
}

describe('haptics', () => {
  it('vibrates once per swing at most', () => {
    const vibrate = vi.fn(() => true);
    const time = clock();
    const haptics = createHaptics({ vibrate }, time.now);
    expect(haptics.supported).toBe(true);
    haptics.pulse('hit', 0);
    haptics.pulse('break', 1);
    time.advance(100);
    haptics.pulse('hit', 0.5);
    expect(vibrate).toHaveBeenCalledTimes(1);
    time.advance(250);
    haptics.pulse('break', 1);
    expect(vibrate).toHaveBeenCalledTimes(2);
  });

  it('lets a slam through even right after a hit, and makes it longer', () => {
    const vibrate = vi.fn((_pattern: number | number[]) => true);
    const time = clock();
    const haptics = createHaptics({ vibrate }, time.now);
    haptics.pulse('hit', 0);
    time.advance(20);
    haptics.pulse('slam', 0);
    expect(vibrate).toHaveBeenCalledTimes(2);
    const hit = vibrate.mock.calls[0]![0] as number;
    const slam = vibrate.mock.calls[1]![0] as number;
    expect(slam).toBeGreaterThan(hit);
  });

  it('grows with chain heat', () => {
    const vibrate = vi.fn((_pattern: number | number[]) => true);
    const time = clock();
    const haptics = createHaptics({ vibrate }, time.now);
    haptics.pulse('hit', 0);
    time.advance(400);
    haptics.pulse('hit', 1);
    expect(vibrate.mock.calls[1]![0] as number).toBeGreaterThan(vibrate.mock.calls[0]![0] as number);
  });

  it('rumbles gamepads with magnitudes in range', () => {
    const playEffect = vi.fn((_type: string, _params: Record<string, number>) => Promise.resolve('complete'));
    const nav: HapticsNavigator = { getGamepads: () => [null, { vibrationActuator: { playEffect } }] };
    const haptics = createHaptics(nav, clock().now);
    expect(haptics.supported).toBe(true);
    haptics.pulse('slam', 1);
    expect(playEffect).toHaveBeenCalledTimes(1);
    const [type, params] = playEffect.mock.calls[0]!;
    expect(type).toBe('dual-rumble');
    expect(params.strongMagnitude).toBeGreaterThan(0);
    expect(params.strongMagnitude).toBeLessThanOrEqual(1);
    expect(params.weakMagnitude).toBeLessThanOrEqual(1);
    expect(params.duration).toBeGreaterThan(0);
  });

  it('uses the specified short shapes for scenery and friends', () => {
    const vibrate = vi.fn((_pattern: number | number[]) => true);
    const time = clock();
    const haptics = createHaptics({ vibrate }, time.now);
    const expected = [
      ['clonk', 12], ['bop', 10], ['bounce', 25], ['fire', 45], ['mount', 30], ['bonk', 35],
      ['toy', 9], ['pop', 7], ['trick', 8], ['coaster', 85],
    ] as const;
    for (const [kind, duration] of expected) {
      haptics.pulse(kind, 1);
      expect(vibrate.mock.calls.at(-1)![0]).toBe(duration);
      time.advance(350);
    }
  });

  it('rate limits corn patter without swallowing a stick contact or trick tick', () => {
    const vibrate = vi.fn((_pattern: number | number[]) => true);
    const time = clock();
    const haptics = createHaptics({ vibrate }, time.now);
    haptics.pulse('pop', 0);
    time.advance(50);
    haptics.pulse('pop', 0);
    haptics.pulse('toy', 0);
    haptics.pulse('trick', 0);
    expect(vibrate.mock.calls.map(call => call[0])).toEqual([7, 9, 8]);
    time.advance(50);
    haptics.pulse('pop', 0);
    expect(vibrate.mock.calls.at(-1)![0]).toBe(7);
  });

  it('is a silent no-op where nothing is supported or everything throws', async () => {
    const none = createHaptics(null);
    expect(none.supported).toBe(false);
    expect(() => none.pulse('slam', 1)).not.toThrow();

    const bare = createHaptics({});
    expect(bare.supported).toBe(false);
    expect(() => bare.pulse('hit', 0.3)).not.toThrow();

    const rejected = vi.fn(() => Promise.reject(new Error('busy')));
    const hostile = createHaptics({
      vibrate: () => { throw new Error('blocked'); },
      getGamepads: () => [{ vibrationActuator: { playEffect: rejected } }],
    }, clock().now);
    expect(() => hostile.pulse('gong', Number.NaN)).not.toThrow();
    expect(rejected).toHaveBeenCalledTimes(1);
    await Promise.resolve();

    const broken = createHaptics({ getGamepads: () => { throw new Error('no pads'); } });
    expect(broken.supported).toBe(false);
    expect(() => broken.pulse('hit', 0)).not.toThrow();
  });
});
