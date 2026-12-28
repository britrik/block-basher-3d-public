import { Color, Quaternion, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { BIT_SHAPE } from '../fx/toys';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, DETAILS, finish, paint, Profile, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The popcorn: a fat flying corn cob with stubby wings, a green husk collar and eager eyes at its
 * tip. A whack rattles it and tumbles it right over. Fire swells it until it bursts, pop-pop-pop,
 * its kernels leaving pits as charge falls and flying out as popcorn; then a bare cob regrows.
 */

/** Radius along the cob, from its base (z -0.95) to its tip (z 0.95). */
const COB = new Profile([[0.001, -0.98], [0.3, -0.96], [0.44, -0.86], [0.55, -0.5], [0.6, -0.1], [0.56, 0.3], [0.45, 0.62], [0.3, 0.86], [0.14, 0.96], [0.001, 0.99]]);
const WHITE = srgb('#FFFFFF');
const HUSK = srgb('#7CCB55');
const HUSK_DARK = srgb('#4E9C3A');
const WING = srgb('#B6E87A');
const CREAM = new Color('#FFF6DC');
const GOLDEN = new Color('#FFC94D');
const PLAIN = linearTriple('#FFFFFF');
const HINGE = new Vector3(0.44, 0.3, -0.08);
const FACE_Y = 0.16;
const FACE_SCALE = 0.3;

function radiusAt(z: number): number {
  // Close to the profile, for the eyes' socket line.
  if (z > 0.3) return 0.56 - (z - 0.3) * 0.45 - Math.max(0, z - 0.62) * 0.5;
  if (z > -0.1) return 0.6 - (z + 0.1) * 0.1;
  return 0.6 - Math.max(0, -0.1 - z) * 0.12;
}

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  b.grid(seg(26, d.around, 6), seg(18, d.along, 5), (u, v, out) => {
    const p = COB.at(v);
    const a = u * Math.PI * 2;
    out.set(Math.cos(a) * p.r, Math.sin(a) * p.r, p.y);
  }, (_u, _v, p, _n, i) => {
    paint(i, WHITE, SURF.kernel, 0, 0.5, 0);
    i.face[0] = p.x / FACE_SCALE;
    i.face[1] = (p.y - FACE_Y) / FACE_SCALE;
    i.face[2] = smoothstep(0.38, 0.6, p.z) * (p.y > -0.35 ? 1 : 0);
  }, (v, out) => out.set(0, 0, COB.at(v).y));
  // Husk collar: leaves from the base folding back and out like a little ruff.
  const leaves = 5;
  for (let k = 0; k < leaves; k += 1) {
    const a = (k / leaves) * Math.PI * 2 + 0.3;
    const radial = new Vector3(Math.cos(a), Math.sin(a), 0);
    const at = (r: number, z: number): Vector3 => new Vector3(Math.cos(a) * r, Math.sin(a) * r, z);
    b.tube(seg(6, d.small, 3), seg(7, d.small, 3), [at(0.42, -0.6), at(0.56, -0.92), at(0.66, -1.22), at(0.6, -1.48)],
      (s, len) => 0.2 * Math.sin(Math.PI * Math.min(0.98, 0.15 + 0.85 * s / len)) + 0.015,
      (s, len, u, _p, i) => {
        paint(i, HUSK, SURF.leaf, 0, 0.6, 0);
        i.color.lerp(HUSK_DARK, 0.5 * Math.abs(Math.cos(u * Math.PI * 2)) + 0.2 * (1 - s / len));
      }, radial, 0.22);
  }
  // Stubby wings, hinged along the cob so they flap up and down.
  for (const side of [-1, 1]) {
    const c = new Vector3(side * 0.66, 0.36, -0.1);
    const x = new Vector3(side, 0.25, 0).normalize();
    const y = new Vector3(-0.25 * side, 1, 0).normalize();
    b.ellipsoid(seg(10, d.small, 3), seg(5, d.small, 3), c, x, y, new Vector3(0, 0, 1), new Vector3(0.3, 0.07, 0.26), (_u, _v, p, _n, i) => {
      paint(i, WING, SURF.leaf, 0, 0.6, side > 0 ? 1 : 2);
      i.color.lerp(srgb('#E2FFB0'), smoothstep(0.4, 0.9, Math.abs(p.x) - 0.4) * 0.6);
    }, (lx, _ly, lz) => 1 - 0.25 * Math.max(0, -lx * side) - 0.12 * lz * lz);
  }
  for (const side of [-1, 1]) {
    const re = 0.17;
    const z = 0.54;
    const a = Math.PI / 2 - side * 0.62;
    const out = new Vector3(Math.cos(a), Math.sin(a), 0.75).normalize();
    const r = radiusAt(z) - re * 0.35;
    addToyEye(b, {
      centre: new Vector3(Math.cos(a) * r, Math.sin(a) * r, z), out, face: new Vector3(0, 0.25, 1).normalize(), radius: re, lid: srgb('#F2B640'),
      depth: (p) => Math.hypot(p.x, p.y) - radiusAt(p.z), tall: 1.1,
    }, seg(14, d.eye, 5));
  }
  return finish(b);
}

const TUMBLE = new Quaternion();
const IDENTITY = new Quaternion();
const AXIS = new Vector3();
const LOCAL = new Vector3();

// Slots: 0 shown kernels, 1 tumble axis x, 2 tumble axis z, 3 tumble so far.
function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const t = a.tWhack;
  const s = a.strength;
  a.setYaw();
  // Nose up a touch as it climbs, down as it dives.
  const pitch = clamp(-a.vel.y * 0.06, -0.35, 0.35) + 0.06 * Math.sin(f.time * 1.7 + a.phase * 6);
  TUMBLE.setFromAxisAngle(AXIS.set(1, 0, 0), pitch);
  a.q.multiply(TUMBLE);
  if (t < 1.2 && dt > 0) {
    // One whole somersault over the line across the blow, easing out, with a rattle on top. It is
    // added a step at a time, so a second whack mid-tumble carries on from wherever it has got to.
    if (t === 0 || (a.slots[1] === 0 && a.slots[2] === 0)) {
      a.toLocal(a.toy.hitDir, LOCAL);
      AXIS.set(LOCAL.z, 0, -LOCAL.x);
      if (AXIS.lengthSq() < 1e-6) AXIS.set(1, 0, 0);
      AXIS.normalize();
      a.slots[1] = AXIS.x;
      a.slots[2] = AXIS.z;
      a.slots[3] = 0;
    }
    const turn = Math.PI * 2 * s * (1 - Math.pow(1 - smoothstep(0, 1.1, t), 2));
    TUMBLE.setFromAxisAngle(AXIS.set(a.slots[1]!, 0, a.slots[2]!).normalize(), turn - a.slots[3]!);
    a.slots[3] = turn;
    a.extra.multiply(TUMBLE);
  } else if (t >= 1.2) {
    a.slots[1] = 0;
    a.slots[2] = 0;
    // Whatever is left of an interrupted tumble rights itself.
    a.extra.slerp(IDENTITY, 1 - Math.exp(-3 * dt));
  }
  a.q.multiply(a.extra);
  const rattle = t < 1.2 ? 0.12 * s * Math.exp(-t * 4) * Math.sin(t * 55) : 0;
  TUMBLE.setFromAxisAngle(AXIS.set(0, 0, 1), rattle);
  a.q.multiply(TUMBLE);
  // Kernels: they go as fast as charge falls, and grow back over a second.
  const kernels = a.charge > a.slots[0]! ? Math.min(a.charge, a.slots[0]! + dt * 1.2) : a.charge;
  a.slots[0] = kernels;
  const tf = a.tFire;
  const popping = a.charge < 0.98 && a.charge > 0.02;
  // Swells as the fire takes, stays round while popping, and slims as it empties.
  const swell = tf < 4 ? smoothstep(0, 0.4, tf) * (popping ? 0.55 + 0.45 * a.charge : a.charge > 0.98 ? 1 : 0) : 0;
  const pulse = a.tPop < 0.3 ? 0.12 * Math.exp(-a.tPop * 12) : 0;
  const squash = t < 1.5 ? 1 - 0.12 * s * Math.exp(-t * 6) * Math.cos(t * 15) : 1;
  a.compose(0, 1 + pulse, AXIS.set(0, 0, 1), squash * (1 + 0.012 * Math.sin(f.time * 3 + a.phase)), null);
  a.b[0] = 0.25 + (0.55 + 0.25 * swell) * Math.sin(f.time * (13 + 5 * swell) + a.phase * 6);
  a.b[1] = kernels;
  a.b[2] = swell;
  a.b[3] = 0;
  a.gaze(f.look, 0.2, dt, 0.45, 0.35);
  const squeeze = popping || pulse > 0.02 ? 1 : 0;
  const lid = Math.max(a.blink(dt), t < 0.3 ? 1 : 0, squeeze * 0.95);
  const open = popping ? 0.8 : t < 1 ? 0.7 * (1 - t) : 0.15 * swell;
  a.face(lid, fireHeat(tf), 0.8, open, 0.3 + 0.4 * swell);
  a.tint(PLAIN);
}

export const popcorn: ToyArt = {
  kind: 'popcorn',
  flying: true,
  centreY: 0,
  radius: 1.5,
  look: {
    kind: 'popcorn',
    iris: '#3A2A10',
    eye: [0.79, 0.925, 1.1, 0.84],
    mouth: [-0.66, 0.3, 0.05, 0.4],
    cheek: [0.75, -0.42, 0.15, 0.4],
    cheekColour: '#FF8A6A',
    ink: '#3A2010',
    rim: '#FFF0C0',
    rimStrength: 0.25,
    shapeA: [HINGE.x, HINGE.y, HINGE.z, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    const s = a.toy.scale;
    if (action === 'whack') {
      f.fx.flash(a.pos.x - a.toy.hitDir.x * 0.7 * s, a.pos.y, a.pos.z - a.toy.hitDir.z * 0.7 * s, GOLDEN, 1.1);
      f.fx.sparkles(a.pos.x, a.pos.y, a.pos.z, 4, GOLDEN, 0.9 * s);
    } else if (action === 'fire') {
      f.fx.sparkles(a.pos.x, a.pos.y, a.pos.z, 6, GOLDEN, 1.0 * s);
    } else if (action === 'pop') {
      // A handful of popcorn from all over the cob, flung out and falling.
      const count = Math.round(4 + 3 * Math.max(0.5, strength));
      const c = Math.cos(a.yaw), sn = Math.sin(a.yaw);
      for (let i = 0; i < count; i += 1) {
        const ang = (i / count) * Math.PI * 2 + a.tFire * 7 + a.phase * 3;
        const along = ((i * 0.618 + a.tFire * 3.1) % 1) * 1.4 - 0.7;
        const lx = Math.cos(ang) * 0.5, ly = Math.sin(ang) * 0.5;
        const wx = lx * c + along * sn, wz = -lx * sn + along * c;
        f.fx.bit(BIT_SHAPE.popcorn, a.pos.x + wx * s, a.pos.y + ly * s, a.pos.z + wz * s,
          wx * 9, 4 + ly * 7, wz * 9, 0.32 * s, CREAM, 3.5 + (i % 3) * 0.5);
      }
      f.fx.puffs(a.pos.x, a.pos.y, a.pos.z, 3, CREAM, 0.35 * s, 3);
    }
  },
};
