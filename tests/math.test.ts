import { describe, expect, it } from 'vitest';
import { damp, dampAngle, makeRng, smoothstep, valueNoise2, wrapAngle } from '../src/core/math';

describe('math helpers', () => {
  it('damps independently of frame subdivision', () => {
    const once = damp(2, 11, 4, 0.1);
    let many = 2;
    for (let index = 0; index < 10; index += 1) many = damp(many, 11, 4, 0.01);
    expect(many).toBeCloseTo(once, 9);
  });

  it('wraps into (-PI, PI] and damps on the shortest path', () => {
    expect(wrapAngle(-Math.PI)).toBe(Math.PI);
    expect(wrapAngle(3 * Math.PI)).toBe(Math.PI);
    const result = dampAngle(Math.PI - 0.1, -Math.PI + 0.1, 8, 0.1);
    expect(Math.abs(wrapAngle(result - (-Math.PI + 0.1)))).toBeLessThan(0.2);
  });

  it('is deterministic for seeded random values and smooth value noise', () => {
    const first = makeRng(42);
    const second = makeRng(42);
    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
    expect(valueNoise2(3.25, -1.5, 7)).toBe(valueNoise2(3.25, -1.5, 7));
    expect(valueNoise2(3.25, -1.5, 7)).toBeGreaterThanOrEqual(-1);
    expect(valueNoise2(3.25, -1.5, 7)).toBeLessThanOrEqual(1);
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
  });
});
