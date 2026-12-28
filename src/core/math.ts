export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function damp(current: number, target: number, ratePerSec: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-ratePerSec * dt));
}

export function wrapAngle(angle: number): number {
  const fullTurn = Math.PI * 2;
  const wrapped = ((angle + Math.PI) % fullTurn + fullTurn) % fullTurn - Math.PI;
  return wrapped === -Math.PI ? Math.PI : wrapped;
}

export function dampAngle(angle: number, target: number, ratePerSec: number, dt: number): number {
  return wrapAngle(angle + wrapAngle(target - angle) * (1 - Math.exp(-ratePerSec * dt)));
}

export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function hash2(x: number, z: number, seed: number): number {
  let value = (Math.imul(x, 0x1F123BB5) ^ Math.imul(z, 0x5F356495) ^ (seed >>> 0)) >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x7FEB352D);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846CA68B);
  return ((value ^ (value >>> 16)) >>> 0) / 2_147_483_647.5 - 1;
}

export function valueNoise2(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = x - x0;
  const tz = z - z0;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash2(x0, z0, seed);
  const b = hash2(x0 + 1, z0, seed);
  const c = hash2(x0, z0 + 1, seed);
  const d = hash2(x0 + 1, z0 + 1, seed);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sz);
}
