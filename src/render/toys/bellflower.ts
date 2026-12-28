import { Color, Vector3 } from 'three';
import { clamp, smoothstep } from '../../core/math';
import { BIT_SHAPE } from '../fx/toys';
import { Builder } from '../friends/kit';
import { fireHeat, type ToyActor, type ToyArt, type ToyFrame } from './actor';
import { addToyEye, DETAILS, finish, paint, Profile, seg, srgb, SURF, type DetailName } from './build';
import { linearTriple } from './material';

/**
 * The bellflowers: giant nodding bluebells on curved stems, with a golden clapper inside and a
 * small content face on the bell. A whack swings it on its stem, the bell nods further, the clapper
 * swings and rings, the petals flare and a few float away. Violet, coral and cream.
 */

/** Where the bell hangs from the stem, its axis (down and a little forward) and its length. */
const T = new Vector3(0, 2.2, 0.6);
const A = new Vector3(0, -1, 0.32).normalize();
const L = 0.92;
const GREEN = srgb('#4FA34A');
const GREEN_DARK = srgb('#2F7A3C');
const GOLD = srgb('#FFC94D');
const PETAL_OUT = srgb('#FFFFFF');
const PETAL_IN = srgb('#B9A8C8');
const TINTS = ['#9474FF', '#FF7F6E', '#FFEFD0'].map(linearTriple);
const TINT_COLOURS = ['#B9A0FF', '#FF9C8C', '#FFF4DE'].map(hex => new Color(hex));
/** Bell frame: Y up the axis towards the stem, Z to the front. */
const BY = A.clone().negate();
const BX = new Vector3(1, 0, 0);
const BZ = new Vector3().crossVectors(BX, BY).normalize();
const FACE_A = 0.47;
const FACE_SCALE = 0.3;
/** Outer wall then back up inside, as (radius, distance down the axis). */
const BELL = new Profile([
  [0.05, 0.0], [0.2, 0.07], [0.33, 0.26], [0.36, 0.5], [0.42, 0.7], [0.55, 0.86], [0.6, 0.92],
  [0.55, 0.9], [0.43, 0.8], [0.33, 0.6], [0.29, 0.38], [0.2, 0.18], [0.04, 0.06],
]);

function bellPoint(a: number, r: number, th: number, out: Vector3): Vector3 {
  return out.copy(T).addScaledVector(A, a).addScaledVector(BX, Math.sin(th) * r).addScaledVector(BZ, Math.cos(th) * r);
}

function outerRadius(a: number): number {
  // Close to the outer half of the profile, for the eyes' socket line.
  if (a < 0.07) return 0.05 + a * 2.1;
  if (a < 0.26) return 0.2 + (a - 0.07) * 0.68;
  if (a < 0.5) return 0.33 + (a - 0.26) * 0.125;
  return 0.36 + (a - 0.5) * 0.3;
}

function build(detail: DetailName) {
  const d = DETAILS[detail];
  const b = new Builder();
  const nu = seg(24, d.around, 6);
  const lobes = 6;
  const tmp = new Vector3();
  b.grid(nu, seg(18, d.along, 5), (u, v, out) => {
    const p = BELL.at(v);
    const th = u * Math.PI * 2;
    // Six petals: lobes round the mouth, their tips curling out.
    const mouth = smoothstep(0.62, 0.9, p.y);
    const lobe = Math.cos(th * lobes);
    const r = p.r * (1 + 0.09 * lobe * mouth);
    const a = p.y + 0.05 * lobe * mouth;
    bellPoint(a - 0.08 * mouth * mouth * (1 + lobe) * (v < 0.55 ? 1 : 0.6), r, th, out);
  }, (u, v, p, _n, i) => {
    const inside = v > 0.52;
    const q = BELL.at(v);
    paint(i, inside ? PETAL_IN : PETAL_OUT, SURF.petal, 1, 0.75, 2);
    if (!inside) {
      i.color.multiplyScalar(0.82 + 0.22 * smoothstep(0.2, 0.85, q.y));
      if (q.y < 0.12) { i.color.copy(GREEN); i.pat = 0; }
      const th = u * Math.PI * 2;
      const wrapped = th > Math.PI ? th - Math.PI * 2 : th;
      i.face[0] = (wrapped * outerRadius(q.y)) / FACE_SCALE;
      tmp.copy(p).sub(T);
      i.face[1] = (FACE_A - tmp.dot(A)) / FACE_SCALE;
      i.face[2] = Math.cos(th);
    }
  }, (v, out) => out.copy(T).addScaledVector(A, BELL.at(v).y * 0.9));
  // The stem, arching over to the bell, and two strap leaves at its foot.
  const stem = [new Vector3(0, -0.1, 0), new Vector3(0.03, 0.6, -0.06), new Vector3(0, 1.3, -0.05), new Vector3(0, 1.85, 0.08), new Vector3(0, 2.16, 0.34), T.clone().addScaledVector(A, 0.04)];
  b.tube(seg(7, d.small, 3), seg(14, d.along, 3), stem, (s, len) => 0.062 - 0.024 * s / len,
    (s, len, _u, _p, i) => paint(i, GREEN, SURF.matte, 0, 0.7, Math.min(1, s / len)));
  for (const side of [-1, 1]) {
    const pts = [new Vector3(side * 0.05, -0.05, 0.02), new Vector3(side * 0.35, 0.4, 0.12), new Vector3(side * 0.62, 0.62, 0.2), new Vector3(side * 0.85, 0.55, 0.26)];
    b.tube(seg(6, d.small, 3), seg(7, d.small, 3), pts, (s, len) => 0.11 * Math.sin(Math.PI * Math.min(1, 0.12 + s / len)) + 0.01,
      (s, len, u, _p, i) => {
        paint(i, GREEN, SURF.leaf, 0, 0.6, 0.12 * s / len);
        i.color.lerp(GREEN_DARK, 0.4 * Math.abs(Math.cos(u * Math.PI * 2)));
      }, new Vector3(0, 1, 0), 0.25);
  }
  // The clapper on its thread, hanging inside the bell.
  const C = T.clone().addScaledVector(A, 0.06);
  b.tube(4, 3, [C.clone(), T.clone().addScaledVector(A, 0.4), T.clone().addScaledVector(A, 0.68)], () => 0.018,
    (_s, _len, _u, _p, i) => paint(i, GREEN_DARK, SURF.matte, 0, 0.8, 3));
  const ball = T.clone().addScaledVector(A, 0.78);
  b.ellipsoid(seg(10, d.small, 3), seg(7, d.small, 3), ball, BX, BY, BZ, new Vector3(0.11, 0.12, 0.11),
    (_u, _v, _p, _n, i) => paint(i, GOLD, SURF.gold, 0, 0.32, 3));
  for (const side of [-1, 1]) {
    const th = side * 0.5;
    const a = 0.43;
    const re = 0.105;
    const out = new Vector3().addScaledVector(BX, Math.sin(th)).addScaledVector(BZ, Math.cos(th)).addScaledVector(A, -0.15).normalize();
    const centre = bellPoint(a, outerRadius(a) - re * 0.4, th, new Vector3());
    addToyEye(b, {
      centre, out, face: BZ.clone().addScaledVector(A, 0.3).normalize(), radius: re, lid: PETAL_OUT,
      depth: (p) => {
        tmp.copy(p).sub(T);
        const along = tmp.dot(A);
        return tmp.addScaledVector(A, -along).length() - outerRadius(along);
      }, code: 2,
    }, seg(12, d.eye, 5));
  }
  return finish(b);
}

const LOCAL = new Vector3();
const UP = new Vector3(0, 1, 0);
const RIM = new Vector3();

function pose(a: ToyActor, f: ToyFrame): void {
  const dt = f.dt;
  const t = a.tHit;
  const s = a.strength;
  const v = clamp(a.toy.variant | 0, 0, 2);
  a.setYaw();
  a.toLocal(a.toy.hitDir, LOCAL);
  const flat = Math.hypot(LOCAL.x, LOCAL.z) || 1;
  const hx = LOCAL.x / flat, hz = LOCAL.z / flat;
  // Thrown from rest: the sway starts at full speed, never at full lean.
  const swing = t < 6 ? 0.42 * s * Math.exp(-t * 1.5) * Math.sin(t * 5.2) : 0;
  const breeze = f.time * 0.8 + a.phase * 6.28;
  a.b[0] = hx * swing + 0.045 * Math.sin(breeze) + 0.02 * Math.sin(breeze * 2.3);
  a.b[1] = hz * swing + 0.03 * Math.sin(breeze * 0.7 + 1);
  const ringing = t < 4 ? Math.sin(t * 14) * Math.exp(-t * 1.8) * 0.3 * s : 0;
  // The clapper hangs behind the bell's swing on a loose spring and rings against it.
  a.b[2] = a.springs[2]!.step(-hz * swing * 1.8, dt) + ringing * 0.6 + 0.04 * Math.sin(breeze * 1.3);
  a.c[3] = a.springs[3]!.step(hx * swing * 1.8, dt) + ringing * 0.8;
  a.b[3] = t < 3 ? 0.85 * s * (1 - Math.exp(-t * 40)) * Math.exp(-t * 2.6) : 0;
  const squash = t < 2 ? 1 - 0.07 * s * Math.exp(-t * 6) * Math.cos(t * 15) : 1;
  a.compose(0, 1, UP, squash, null);
  a.gaze(f.look, 1.85, dt, 0.4, 0.3);
  const sing = t < 2.5 ? 1 - smoothstep(0.6, 2.4, t) : 0;
  const squeeze = t < 0.6 ? 1 - smoothstep(0.35, 0.6, t) : 0;
  const lid = Math.max(0.28 * (1 - sing), a.blink(dt), squeeze);
  a.face(lid, fireHeat(a.tFire), 0.6 + 0.3 * sing, sing * 0.7 * (0.75 + 0.25 * Math.sin(t * 9)), 0.3 + 0.3 * sing);
  a.tint(TINTS[v]!);
}

export const bellflower: ToyArt = {
  kind: 'bellflower',
  flying: false,
  footprint: 0.45,
  centreY: 1.3,
  radius: 1.4,
  look: {
    kind: 'bellflower',
    iris: '#3C2A5A',
    eye: [0.79, 0.925, 1, 0.74],
    eyeTint: true,
    mouth: [-0.6, 0.15, 0.04, 0.4],
    cheek: [0.72, -0.42, 0.14, 0.35],
    cheekColour: '#FF8FB0',
    ink: '#3A1E3A',
    rim: '#FFF0FF',
    rimStrength: 0.3,
    shapeA: [T.x, T.y, T.z, L],
    shapeB: [A.x, A.y, A.z, 0],
  },
  geometry: build,
  pose,
  event(a, action, strength, f) {
    if (action !== 'whack' && action !== 'fire') return;
    const v = clamp(a.toy.variant | 0, 0, 2);
    const s = a.toy.scale;
    const c = Math.cos(a.yaw), sn = Math.sin(a.yaw);
    // The bell's mouth, in the world.
    RIM.copy(T).addScaledVector(A, 0.8);
    const x = a.pos.x + (RIM.x * c + RIM.z * sn) * s;
    const z = a.pos.z + (-RIM.x * sn + RIM.z * c) * s;
    const y = a.pos.y + RIM.y * s;
    const count = Math.round(2 + 3 * strength);
    for (let i = 0; i < count; i += 1) {
      const ang = (i / count) * Math.PI * 2 + a.phase * 6;
      f.fx.bit(BIT_SHAPE.petal, x + Math.sin(ang) * 0.4 * s, y, z + Math.cos(ang) * 0.4 * s,
        Math.sin(ang) * 1.6 + a.toy.hitDir.x * 2, 1.2, Math.cos(ang) * 1.6 + a.toy.hitDir.z * 2, 0.4 * s, TINT_COLOURS[v]!, 4.5);
    }
    f.fx.note(x, y + 0.9 * s, z, TINT_COLOURS[v]!, 0.35 + 0.25 * strength);
    if (strength > 0.7) f.fx.flash(x, y + 0.3 * s, z, TINT_COLOURS[v]!, 1.1);
  },
};
