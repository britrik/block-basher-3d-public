import { Color, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, DETAILS, finish, paint, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The rain clouds: grumpy little cartoon cumulus clouds, seven round puffs with a tall one in the
 * middle that wears the face, on a flat shaded belly. A whack squeezes one and it rains for three
 * seconds with a squeak. Fire makes it giggle: it goes pink, swells and rises, and a rainbow grows
 * out of the puff on one side, arches over and sinks into the puff on the other while charge lasts,
 * then slides away into it.
 */

interface Puff { x: number; y: number; z: number; r: number }

/** The middle one is the face; the two at the ends hold the rainbow's feet. */
const PUFFS: readonly Puff[] = [
  { x: 0, y: 0.22, z: 0.05, r: 0.86 },
  { x: -0.86, y: -0.03, z: 0.04, r: 0.6 },
  { x: 0.88, y: -0.06, z: 0.0, r: 0.56 },
  { x: -0.7, y: 0.36, z: -0.3, r: 0.5 },
  { x: 0.72, y: 0.3, z: -0.34, r: 0.48 },
  { x: -1.45, y: -0.18, z: 0.0, r: 0.42 },
  { x: 1.45, y: -0.2, z: -0.02, r: 0.4 },
];
const FACE = PUFFS[0]!;
/** Everything below this is pressed into a flat belly. */
const FLOOR = -0.4;
const FLATTEN = 0.2;
const TOP = srgb('#FFFBF2');
const SUNNY = srgb('#FFF1D8');
const UNDER = srgb('#8E9BC6');
const CREASE = srgb('#A8B1D6');
const RAIN = new Color('#BFD8FF');
const PINK = new Color('#FFB3C8');
const PLAIN = linearTriple('#FFFFFF');
/** The rainbow's arch: feet in the end puffs, crown behind and above the middle one. */
const ARCH_X = 1.45;
const ARCH_Y = -0.19;
const ARCH_H = 1.58;
const ARCH_FOOT_Z = 0;
const ARCH_TOP_Z = -0.38;
const ARCH_WIDTH = 0.3;
const ARCH_THICK = 0.11;
const FACE_Y = 0.24;
const FACE_SCALE = 0.5;

/**
 * Mesh resolution per level of detail: segments round a puff per metre of radius and the fewest any
 * puff may have (enough that none looks polygonal at the distances that level is drawn from), and
 * the rainbow's segments along and round.
 */
const RESOLUTION: Readonly<Record<DetailName, { perMetre: number; least: number; along: number; round: number }>> = {
  highNear: { perMetre: 21, least: 12, along: 24, round: 8 },
  highFar: { perMetre: 11.5, least: 9, along: 14, round: 5 },
  lowNear: { perMetre: 16, least: 12, along: 16, round: 6 },
  lowFar: { perMetre: 9, least: 8, along: 10, round: 4 },
};

function flatten(y: number): number {
  return y < FLOOR ? FLOOR + (y - FLOOR) * FLATTEN : y;
}

function unflatten(y: number): number {
  return y < FLOOR ? FLOOR + (y - FLOOR) / FLATTEN : y;
}

/** How far a point lies outside a puff's flattened surface (negative inside). */
function outside(p: Vector3, puff: Puff): number {
  return Math.hypot(p.x - puff.x, unflatten(p.y) - puff.y, p.z - puff.z) - puff.r;
}

/** Centre of the arch at u (0 at the left foot, 1 at the right). */
function archPoint(u: number, out: Vector3): Vector3 {
  const a = Math.PI * (1 - u);
  const s = Math.sin(a);
  return out.set(Math.cos(a) * ARCH_X, ARCH_Y + s * ARCH_H, ARCH_FOOT_Z + (ARCH_TOP_Z - ARCH_FOOT_Z) * s);
}

function build(detail: DetailName) {
  const b = new Builder();
  const res = RESOLUTION[detail];
  const centre = new Vector3();
  const local = new Vector3();
  PUFFS.forEach((puff, index) => {
    const around = Math.max(res.least, Math.round(res.perMetre * puff.r * 1.5));
    const rows = Math.max(4, Math.round(around * 0.5));
    const first = b.idx.length;
    centre.set(puff.x, puff.y, puff.z);
    b.grid(around, rows, (u, v, out) => {
      // Latitude spaced evenly by angle, but the pressed belly needs fewer rows than the dome.
      const ph = Math.PI * (v < 0.3 ? v * 0.75 / 0.3 * 0.3 : 0.225 + (v - 0.3) / 0.7 * 0.775);
      const t = u * Math.PI * 2;
      out.set(puff.x + Math.sin(ph) * Math.sin(t) * puff.r, flatten(puff.y - Math.cos(ph) * puff.r), puff.z + Math.sin(ph) * Math.cos(t) * puff.r);
    }, (_u, _v, p, n, i) => {
      paint(i, TOP, SURF.cloud, 0, 1, 2);
      // Warm where the sun is, soft blue-grey underneath, and a cool shadow in each crease.
      i.color.lerp(SUNNY, smoothstep(0.35, 0.95, n.y) * 0.6);
      i.color.lerp(UNDER, smoothstep(0.2, -0.8, n.y));
      let crease = Infinity;
      PUFFS.forEach((other, k) => { if (k !== index) crease = Math.min(crease, outside(p, other)); });
      i.color.lerp(CREASE, (1 - smoothstep(0, 0.16, crease)) * 0.85);
      if (index === 0) {
        local.copy(p).sub(centre);
        i.face[0] = p.x / FACE_SCALE;
        i.face[1] = (p.y - FACE_Y) / FACE_SCALE;
        i.face[2] = Math.max(0, local.z / puff.r);
      } else {
        i.face[0] = 0;
        i.face[1] = 0;
        i.face[2] = 0;
      }
    }, (v, out) => out.set(puff.x, puff.y + (v - 0.5) * puff.r * 0.5, puff.z));
    // Drop what another puff hides completely: a triangle wholly inside a convex puff never shows,
    // even as they all swell together.
    const kept: number[] = [];
    const a = new Vector3(), q = new Vector3(), c = new Vector3();
    for (let k = first; k < b.idx.length; k += 3) {
      a.fromArray(b.pos, b.idx[k]! * 3);
      q.fromArray(b.pos, b.idx[k + 1]! * 3);
      c.fromArray(b.pos, b.idx[k + 2]! * 3);
      const hidden = PUFFS.some((other, j) => j !== index && outside(a, other) < -0.015 && outside(q, other) < -0.015 && outside(c, other) < -0.015);
      if (!hidden) kept.push(b.idx[k]!, b.idx[k + 1]!, b.idx[k + 2]!);
    }
    b.idx.length = first;
    b.idx.push(...kept);
  });

  // The rainbow: a flat ribbon of six bands, red outside, whose feet sink into the end puffs. The
  // shader reveals it along u, so it grows over from one side and slides away into the other.
  const along = res.along;
  const round = res.round;
  const at = new Vector3(), ahead = new Vector3(), tangent = new Vector3(), radial = new Vector3(), depth = new Vector3();
  const frame = (u: number): void => {
    archPoint(u, at);
    archPoint(Math.min(1, u + 1e-3), ahead);
    if (u >= 1 - 1e-3) { archPoint(u - 1e-3, ahead); tangent.subVectors(at, ahead); } else tangent.subVectors(ahead, at);
    tangent.normalize();
    // Outwards from the arch, in its own plane.
    depth.set(0, 0, 1);
    radial.crossVectors(tangent, depth).negate().normalize();
    depth.crossVectors(radial, tangent).normalize();
  };
  b.grid(round, along, (s, u, out) => {
    frame(u);
    const t = s * Math.PI * 2;
    // Soft round feet, a little slimmer where they sink in.
    const foot = Math.min(1, u / 0.14, (1 - u) / 0.14);
    const k = 0.45 + 0.55 * Math.sqrt(Math.max(0, foot));
    out.copy(at).addScaledVector(radial, Math.cos(t) * ARCH_WIDTH * k).addScaledVector(depth, Math.sin(t) * ARCH_THICK * k);
  }, (s, u, _p, _n, i) => {
    paint(i, TOP, SURF.rainbow, 0, 0.6, 1);
    i.face[0] = 0.5 - 0.5 * Math.cos(s * Math.PI * 2);
    i.face[1] = u;
    i.face[2] = 0;
  }, (u, out) => { archPoint(u, out); });

  const eyeSegments = Math.max(5, Math.round(16 * DETAILS[detail].eye));
  for (const side of [-1, 1]) {
    const re = 0.17;
    const out = new Vector3(side * 0.31, 0.16, 0.94).normalize();
    const surface = new Vector3(FACE.x, FACE.y, FACE.z).addScaledVector(out, FACE.r);
    addToyEye(b, {
      centre: surface.addScaledVector(out, -re * 0.45), out, face: new Vector3(0, 0, 1), radius: re, lid: TOP, code: 2,
      depth: (p) => outside(p, FACE),
    }, eyeSegments);
  }
  return finish(b);
}

const UP = new Vector3(0, 1, 0);

/** Smooth start and finish. */
function ease(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

// Slots: 0 rain debt, 1 rainbow head, 2 rainbow tail.
function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const t = a.tWhack;
  const s = a.strength;
  const happy = smoothstep(0.0, 0.25, a.charge);
  a.setYaw(0.08 * Math.sin(f.time * 0.3 + a.phase * 6));
  const raining = t < 3;
  // Squeezed by the blow, then wrung out in little pulses while it rains; giggles shake it.
  const squeeze = t < 3 ? 0.2 * s * Math.exp(-t * 5) * Math.sin(t * 13) + 0.06 * Math.sin(t * 9) * (1 - t / 3) : 0;
  const giggle = a.tFire < 3 ? 0.06 * Math.sin(a.tFire * 22) * Math.exp(-a.tFire * 1.2) : 0.012 * happy * Math.sin(f.time * 16);
  const bob = 0.12 * Math.sin(f.time * 0.9 + a.phase * 6.28);
  // Happy, it floats a little higher and fuller; the spring keeps the rise soft.
  const rise = a.springs[2]!.step(0.45 * happy, dt);
  a.compose(bob + rise, 1 + 0.07 * happy, UP, 1 - squeeze + giggle + 0.015 * Math.sin(f.time * 1.3 + a.phase), null);

  // The rainbow grows over in under a second, and when charge runs out it slides into the far puff.
  let head = a.slots[1]!;
  let tail = a.slots[2]!;
  if (a.charge > 0.05) {
    head = Math.min(1, head + dt / 0.85);
    tail = Math.max(0, tail - dt / 0.6);
  } else if (head > 0) {
    tail = Math.min(1, tail + dt / 0.75);
    if (tail >= 1) { head = 0; tail = 0; }
  }
  a.slots[1] = head;
  a.slots[2] = tail;
  a.b[0] = ease(head);
  a.b[1] = happy;
  a.b[2] = happy;
  a.b[3] = ease(tail);

  a.gaze(f.look, FACE_Y + 0.1, dt);
  const shut = t < 0.6 ? 1 : 0;
  const grumpLid = 0.4 * (1 - happy);
  const lid = Math.max(a.blink(dt), shut, grumpLid);
  const mood = raining ? -1 : mix(-0.85, 0.95, happy);
  const squeak = t < 0.7 ? 0.9 * (1 - t / 0.7) : 0;
  a.face(lid, fireHeat(a.tFire), mood, Math.max(squeak, happy * (0.35 + 0.25 * Math.max(0, Math.sin(f.time * 14)))), 0.6 * happy);
  a.tint(PLAIN);
  if (raining && a.visible && dt > 0) {
    // Rain from the belly, heavier at first.
    const sc = a.toy.scale;
    a.slots[0] = a.slots[0]! + dt * (55 - 25 * t / 3);
    const world = f.frame.sim?.world;
    const c = Math.cos(a.yaw), sn = Math.sin(a.yaw);
    while (a.slots[0]! >= 1) {
      a.slots[0] = a.slots[0]! - 1;
      const k = a.slots[0]! * 7.31 + t * 13.7 + a.phase * 5;
      const lx = (fract(k * 0.618) - 0.5) * 2.0 * 1.3;
      const lz = (fract(k * 0.382 + 0.3) - 0.5) * 2.0 * 0.45;
      const x = a.pos.x + (lx * c + lz * sn) * sc;
      const z = a.pos.z + (-lx * sn + lz * c) * sc;
      const y = a.pos.y + (FLOOR + bob + rise) * sc;
      const ground = world ? world.groundHeight(x, y, z) : y - 12;
      f.fx.drop(x, y, z, Number.isFinite(ground) ? ground : y - 25, RAIN);
    }
  } else a.slots[0] = 0;
}

function mix(x: number, y: number, t: number): number {
  return x + (y - x) * t;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

export const cloud: ToyArt = {
  kind: 'cloud',
  flying: true,
  centreY: 0.45,
  radius: 2.1,
  look: {
    kind: 'cloud',
    iris: '#2A3A6A',
    eye: [0.8, 0.93, 1, 0.8],
    mouth: [-0.5, 0.22, 0.05, 0.32],
    cheek: [0.95, -0.28, 0.2, 0.0],
    cheekColour: '#FF8FB0',
    brow: [0.6, 0.6, 0.17, 1],
    ink: '#2E2C4A',
    rim: '#FFF0D6',
    rimStrength: 0.45,
    shapeA: [ARCH_X, ARCH_Y, ARCH_H, 0],
    shapeB: [ARCH_FOOT_Z, ARCH_TOP_Z, 0, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    const s = a.toy.scale;
    if (action === 'whack') {
      f.fx.puffs(a.pos.x, a.pos.y, a.pos.z, 4, RAIN, 0.34 * s, 3);
    } else if (action === 'fire') {
      f.fx.sparkles(a.pos.x, a.pos.y + 0.6 * s, a.pos.z, Math.round(6 + 4 * strength), PINK, 1.4 * s);
      f.fx.puffs(a.pos.x, a.pos.y, a.pos.z, 3, PINK, 0.45 * s, 2);
    }
  },
};
