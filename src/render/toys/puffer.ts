import { Color, Matrix4, Quaternion, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, cone, DETAILS, finish, paint, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The puffers: round balloon fish with a tied knot for a tail, spines soft as felt, huge eyes and
 * puckered lips. Whacked, one lets go with a long raspberry and whizzes about tail first for 2.2 s,
 * spinning along its flight and blowing a trail of puffs, shrinking and wrinkling as it empties
 * (charge rises to 1 over the whizz), then blows itself up again as charge falls back in 0.9 s. Fire swells it to half as big again, cross-eyed and hiccupping, until it settles.
 */

const R = 0.85;
const WHITE = srgb('#FFFFFF');
const BELLY = srgb('#FFF4E2');
const SPINE = srgb('#D9C6A8');
const LIPS = srgb('#FF7F8E');
const KNOT = srgb('#E8D2B0');
const COATS = ['#FFC93C', '#FF9A6B', '#7EDDB0', '#7CC4FF'].map(linearTriple);
const PUFF = new Color('#F4F8FF');
const LIP_C = new Vector3(0, -0.2, R * 0.96);
const FACE_SCALE = 0.5;

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  const dir = new Vector3();
  b.ellipsoid(seg(24, d.around, 6), seg(16, d.along, 5), new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(R, R, R),
    (_u, _v, p, _n, i) => {
      dir.copy(p).normalize();
      paint(i, WHITE, SURF.felt, 1, 0.85, 0);
      i.color.lerp(BELLY, smoothstep(-0.05, -0.6, dir.y));
      i.pat = 1 - 0.85 * smoothstep(-0.05, -0.6, dir.y);
      i.face[0] = p.x / FACE_SCALE;
      i.face[1] = p.y / FACE_SCALE;
      i.face[2] = dir.z;
    });
  // Felt spines all over, clear of the face and the knot.
  const count = Math.round(30 * Math.max(0.36, d.small));
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < count; k += 1) {
    const y = 1 - (2 * (k + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const a = k * golden;
    dir.set(Math.cos(a) * r, y, Math.sin(a) * r);
    if (dir.z > 0.45 || dir.z < -0.86) continue;
    const base = dir.clone().multiplyScalar(R * 0.97);
    const len = 0.2 + 0.06 * Math.sin(k * 2.7);
    cone(b, base, dir.clone(), len, 0.055, d.small > 0.7 ? 5 : d.small > 0.35 ? 4 : 3, (_u, v, _p, _n, i) => {
      paint(i, SPINE, SURF.matte, 1, 0.95, 1 + clamp(v, 0, 1));
      i.color.lerp(WHITE, v * 0.6);
    }, d.small > 0.55 ? 3 : 2);
  }
  // Puckered lips: a plump ring, pushed out a little at the middle.
  b.grid(seg(14, d.small, 5), seg(7, d.small, 3), (u, v, out) => {
    const a = u * Math.PI * 2, t = v * Math.PI * 2;
    const ring = 0.12 + 0.065 * Math.cos(t);
    out.set(Math.cos(a) * ring, LIP_C.y + Math.sin(a) * ring * 0.78, LIP_C.z + 0.03 + 0.07 * Math.sin(t));
  }, (_u, _v, _p, _n, i) => paint(i, LIPS, SURF.gloss, 0, 0.3, 3), (_v, out) => out.set(0.12, LIP_C.y, LIP_C.z + 0.03));
  // Little side fins.
  for (const side of [-1, 1]) {
    const c = new Vector3(side * R * 1.02, -0.14, 0.02);
    b.ellipsoid(seg(8, d.small, 3), 3, c, new Vector3(side, 0, -0.5).normalize(), new Vector3(0, 1, 0), new Vector3(0.5 * side, 0, 1).normalize(),
      new Vector3(0.2, 0.15, 0.05), (_u, _v, _p, _n, i) => paint(i, WHITE, SURF.matte, 1, 0.8, side > 0 ? 4 : 5));
  }
  // The tied knot of a tail, and the two ends of the tie.
  b.ellipsoid(seg(8, d.small, 3), 4, new Vector3(0, 0, -R - 0.06), new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(0.13, 0.12, 0.14),
    (_u, _v, _p, _n, i) => paint(i, KNOT, SURF.matte, 1, 0.8, 6));
  for (const side of [-1, 1]) {
    cone(b, new Vector3(side * 0.04, 0.02, -R - 0.12), new Vector3(side * 0.6, 0.25, -1).normalize(), 0.3, 0.09, seg(6, d.small, 3),
      (_u, _v, _p, _n, i) => paint(i, KNOT, SURF.matte, 1, 0.8, 6));
  }
  for (const side of [-1, 1]) {
    const re = 0.29;
    const out = new Vector3(side * 0.4, 0.3, 0.86).normalize();
    addToyEye(b, {
      centre: out.clone().multiplyScalar(R - re * 0.42), out, face: new Vector3(0, 0, 1), radius: re, lid: WHITE,
      depth: (p) => p.length() - R,
    }, seg(16, d.eye, 5));
  }
  return finish(b);
}

const LOOK = new Matrix4();
const TARGET = new Quaternion();
const ROLL = new Quaternion();
const AXIS = new Vector3();
const FORWARD = new Vector3();
const ORIGIN = new Vector3();
const UP = new Vector3(0, 1, 0);
const LIP_WORLD = new Vector3();

// Slots: 0 roll angle, 1 trail debt, 2 hiccup count.
function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const flat = a.charge;
  const speed = a.vel.length();
  // The whizz is fastest at the start, when it is still full of air.
  const whizz = a.tWhack < 2.2;
  const air = whizz ? 1 - flat : 0;
  const tf = a.tFire;
  const swollen = tf < 7 ? smoothstep(0, 0.35, tf) * (1 - smoothstep(4.8, 7, tf)) : 0;
  // Whizzing: tail first along its flight, rolling about it; otherwise upright, facing its way.
  if (whizz && speed > 0.5) {
    FORWARD.copy(a.vel).multiplyScalar(-1 / speed);
    LOOK.lookAt(ORIGIN, FORWARD, UP);
    TARGET.setFromRotationMatrix(LOOK);
    // lookAt aims -Z at the target: turn round so the face (+Z) points back along the flight.
    TARGET.multiply(ROLL.setFromAxisAngle(UP, Math.PI));
    a.slots[0] = (a.slots[0]! + dt * 2.2 * Math.min(speed, 10)) % (Math.PI * 2);
    TARGET.multiply(ROLL.setFromAxisAngle(AXIS.set(0, 0, 1), a.slots[0]!));
  } else {
    TARGET.setFromAxisAngle(UP, a.heading);
    TARGET.multiply(ROLL.setFromAxisAngle(AXIS.set(1, 0, 0), 0.06 * Math.sin(f.time * 1.1 + a.phase * 6)));
  }
  if (a.slots[3] === 0) { a.q.copy(TARGET); a.slots[3] = 1; }
  a.q.slerp(TARGET, 1 - Math.exp(-(whizz ? 14 : 4) * dt));
  // Hiccups while swollen: a jolt and a squeak of a bubble, every so often.
  const hicT = tf > 0.8 ? (tf - 0.8) % 1.15 : 9;
  const hic = swollen > 0.2 && hicT < 0.25 ? Math.exp(-hicT * 14) : 0;
  const tw = a.tWhack;
  const squash = tw < 1.2 ? 1 - 0.18 * a.strength * Math.exp(-tw * 7) * Math.cos(tw * 16) : 1;
  const breathe = 1 + 0.025 * Math.sin(f.time * 2.2 + a.phase * 6);
  const size = (1 - 0.42 * flat) * (1 + 0.6 * swollen + 0.06 * Math.sin(tf * 9) * Math.exp(-tf * 2) * (tf < 2 ? 1 : 0)) * breathe;
  a.compose(0.25 * hic, size, UP, squash * (1 - 0.12 * hic), null);
  a.b[0] = flat;
  a.b[1] = whizz ? Math.sin(f.time * 40) * (0.5 + 0.4 * air) : 0.18 * Math.sin(f.time * 2.6 + a.phase * 4) + 0.1 * hic;
  a.b[2] = swollen;
  a.b[3] = 0;
  a.c[3] = (0.35 + 0.4 * flat) * Math.sin(f.time * (7 + 10 * flat) + a.phase * 6);
  if (whizz) {
    // Eyes roll round as it whizzes.
    a.gazeX.step(0.32 * Math.cos(f.time * 9), dt);
    a.gazeY.step(0.32 * Math.sin(f.time * 9), dt);
  } else a.gaze(f.look, 0, dt);
  const lid = Math.max(a.blink(dt), tw < 0.25 ? 1 : 0, hic > 0.3 ? 0.6 : 0);
  a.face(lid, fireHeat(tf), 0.5 - 0.3 * swollen, 0, 0.35 + 0.4 * swollen, swollen);
  a.tint(COATS[Math.abs(a.toy.variant | 0) % COATS.length]!);
  if (dt > 0 && a.visible && (whizz || hic > 0.9)) {
    const sc = a.toy.scale * size;
    LIP_WORLD.copy(LIP_C).applyQuaternion(a.q).multiplyScalar(sc).add(a.pos);
    a.slots[1] = a.slots[1]! + dt * (10 + 30 * air) * (whizz ? 1 : 0) + (hic > 0.9 ? 1 : 0);
    AXIS.set(0, 0, 1).applyQuaternion(a.q);
    while (a.slots[1]! >= 1) {
      a.slots[1] = a.slots[1]! - 1;
      f.fx.trail(LIP_WORLD.x, LIP_WORLD.y, LIP_WORLD.z, AXIS.x * 3 - a.vel.x * 0.3, AXIS.y * 3 - a.vel.y * 0.3 + 0.4, AXIS.z * 3 - a.vel.z * 0.3, 0.22 * a.toy.scale, PUFF);
    }
  } else a.slots[1] = 0;
}

export const puffer: ToyArt = {
  kind: 'puffer',
  flying: true,
  centreY: 0,
  radius: 1.25,
  look: {
    kind: 'puffer',
    iris: '#1E3A5A',
    eye: [0.74, 0.9, 1.25, 0.86],
    eyeTint: true,
    cheek: [0.66, -0.5, 0.16, 0.45],
    cheekColour: '#FF8F9A',
    ink: '#2A1E2A',
    rim: '#FFF6E8',
    rimStrength: 0.45,
    shapeA: [R, 0, 0, 0],
    shapeB: [LIP_C.x, LIP_C.y, LIP_C.z, 0],
  },
  geometry: build,
  pose,
  event(a, action, _strength, f) {
    const s = a.toy.scale;
    if (action === 'whack') {
      f.fx.puffs(a.pos.x, a.pos.y, a.pos.z, 6, PUFF, 0.4 * s, 4);
      f.fx.flash(a.pos.x - a.toy.hitDir.x * 0.8 * s, a.pos.y, a.pos.z - a.toy.hitDir.z * 0.8 * s, PUFF, 1.2);
    } else if (action === 'fire') {
      f.fx.sparkles(a.pos.x, a.pos.y, a.pos.z, 6, srgbWarm, 1.2 * s);
    }
  },
};

const srgbWarm = new Color('#FFD08A');
