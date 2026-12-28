import { describe, expect, it } from 'vitest';
import { FixedClock } from '../src/core/clock';

describe('FixedClock', () => {
  it('limits catch-up and discards excess elapsed time', () => {
    const clock = new FixedClock();
    expect(clock.advance(5).steps).toBe(5);
    expect(clock.advance(0).steps).toBe(0);
  });

  it('consumes frozen time without accumulating simulation time', () => {
    const clock = new FixedClock();
    clock.freeze(0.09);
    for (let index = 0; index < 5; index += 1) {
      expect(clock.advance(1 / 60).steps).toBe(0);
    }
    expect(clock.advance(1 / 60).steps).toBe(0);
  });

  it('extends an existing freeze rather than shortening it', () => {
    const clock = new FixedClock();
    clock.freeze(0.1);
    clock.advance(0.04);
    clock.freeze(0.02);
    expect(clock.advance(0.05).steps).toBe(0);
  });
});
