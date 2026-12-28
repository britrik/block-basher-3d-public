import { describe, expect, it } from 'vitest';
import { tiltToSteer } from '../src/input/tiltMath';

describe('tiltToSteer', () => {
  it('keeps the screen-right steering sign in every orientation', () => {
    const neutral = { beta: 0, gamma: 0 };
    expect(tiltToSteer(0, 10, 0, neutral).x).toBeCloseTo(10);
    expect(tiltToSteer(10, 0, 90, neutral).x).toBeCloseTo(10);
    expect(tiltToSteer(0, -10, 180, neutral).x).toBeCloseTo(10);
    expect(tiltToSteer(-10, 0, 270, neutral).x).toBeCloseTo(10);
  });
});
