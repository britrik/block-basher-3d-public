import { Color, Matrix4, Vector3, type BufferGeometry } from 'three';
import { clamp, damp } from '../../core/math';
import type { FriendState } from '../../sim/types';
import type { FrameContext, Tier } from '../view';
import {
  addEye,
  eyeUp,
  Blinker,
  Builder,
  capped,
  createShellMaterial,
  createSkinMaterial,
  footCycle,
  FriendBody,
  frameFrom,
  frameQuat,
  GAIT,
  Gaze,
  heightAboveGround,
  Inertia,
  Leg,
  mix,
  noise3,
  PART,
  poseAdd,
  poseLerp,
  sectionPoint,
  setWeights,
  shellGeometry,
  SHELLS,
  smooth,
  Spring,
  squashAlong,
  triangleCount,
  type BoneDef,
  type FootSample,
  type KindAssets,
  type LookSpec,
  type Section,
  type VInfo,
} from './kit';
import type { FriendModel, FriendModelFactory } from './model';

/*
 * The capybara: a warm loaf with a blunt square muzzle, tiny round ears, high-set half-closed eyes and
 * something on its head. Rig space: metres at scale 1, feet on y = 0, facing +Z, its left is +X.
 */

// ---------------------------------------------------------------- palette (sRGB in, linear out)

const COL = {
  coat: new Color('#A87A52'),
  back: new Color('#8C6040'),
  belly: new Color('#CFA97E'),
  face: new Color('#B0805A'),
  muzzle: new Color('#9A6C4A'),
  chin: new Color('#E2C49C'),
  nose: new Color('#5A3E30'),
  foot: new Color('#6E5040'),
  toe: new Color('#4E3A30'),
  ear: new Color('#6E4C38'),
  earIn: new Color('#4E362A'),
  iris: new Color('#8A5228'),
  lash: new Color('#6A4632'),
  mouth: new Color('#6E2E2A'),
  tongue: new Color('#E68A86'),
  rim: new Color('#FFE0B2'),
};

// ---------------------------------------------------------------- body plan

const BODY = { z0: -0.64, z1: 0.48 };
/** How far the loaf sits lower than a long-legged build: short legs, the body close to the ground. */
const DROP = 0.065;
const HEAD = { z0: 0.28, z1: 0.95 };

function bodySection(v: number, s: Section): Section {
  const t = (1 - Math.cos(Math.PI * v)) / 2;
  const z = mix(BODY.z0, BODY.z1, t);
  const k = t < 0.5 ? 2.8 : 2.7;
  const env = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(2 * t - 1), k)), 1 / k);
  // A loaf: high rounded rump, a deep barrel, a slightly lower chest.
  const belly = Math.exp(-((t - 0.45) ** 2) / 0.08);
  s.x = 0;
  s.z = z;
  s.y = 0.665 - DROP + 0.03 * (1 - t);
  s.w = (0.37 + 0.035 * belly - 0.04 * t) * env;
  s.up = (0.35 - 0.035 * t) * env;
  s.down = (0.43 + 0.05 * belly + 0.04 * smooth(0.5, 0.85, t)) * env;
  s.sq = 2.7;
  s.sqDown = 2.3;
  return s;
}

function headSection(v: number, s: Section): Section {
  const t = (1 - Math.cos(Math.PI * v)) / 2;
  s.x = 0;
  s.z = mix(HEAD.z0, HEAD.z1, t);
  const k = t < 0.5 ? 2 : 4.2;
  const env = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(2 * t - 1), k)), 1 / k);
  // Jowls behind the eyes, then a long deep box of a muzzle with a flat top.
  const jowl = Math.exp(-((t - 0.32) ** 2) / 0.03);
  s.y = 0.86 - DROP - 0.06 * t;
  s.w = (0.2 + 0.022 * jowl - 0.018 * smooth(0.45, 1, t)) * env;
  s.up = (0.19 - 0.008 * t - 0.065 * smooth(0.5, 1, t)) * env;
  s.down = (0.195 + 0.03 * jowl - 0.012 * t) * env;
  s.sq = 4.0;
  s.sqDown = 3.0;
  return s;
}

const SEC: Section = { x: 0, y: 0, z: 0, w: 0, up: 0, down: 0, sq: 2, sqDown: 2 };
function headPoint(v: number, angle: number, out: Vector3): Vector3 {
  return sectionPoint(headSection(v, SEC), angle, out);
}
/** v for a head z (inverse of the cosine spacing). */
function headV(z: number): number {
  const t = clamp((z - HEAD.z0) / (HEAD.z1 - HEAD.z0), 0, 1);
  return Math.acos(1 - 2 * t) / Math.PI;
}

const EYE_R = 0.054;
const EYE_ANGLE = 0.58;
const EYE_Z = 0.67;
function eyeFrame(side: number) {
  const p = headPoint(headV(EYE_Z), EYE_ANGLE * side, new Vector3());
  const q = headPoint(headV(EYE_Z), EYE_ANGLE * side + 0.01, new Vector3());
  const r = headPoint(headV(EYE_Z + 0.01), EYE_ANGLE * side, new Vector3());
  const n = new Vector3().crossVectors(q.sub(p), r.sub(p)).normalize();
  if (n.x * side < 0) n.negate();
  // Facing forward with only a slight outward turn, so both eyes read from the front.
  const fwd = new Vector3(0.42 * side, 0.14, 1).normalize();
  const centre = p.clone().addScaledVector(n, -EYE_R * 0.12).addScaledVector(fwd, -EYE_R * 0.1);
  return { centre, fwd };
}
const EYES = [eyeFrame(1), eyeFrame(-1)];
const EYE_SOFTEN = 0.12;
const NOSTRIL = headPoint(headV(HEAD.z1 - 0.022), 0.5, new Vector3());
const EAR = [1, -1].map((side) => headPoint(headV(0.42), 0.5 * side, new Vector3()).add(new Vector3(0.0, -0.02, 0)));
const HAT_BASE = headPoint(headV(0.5), 0, new Vector3());
const MOUTH_C = headPoint(headV(0.895), Math.PI, new Vector3()).add(new Vector3(0, 0.035, -0.01));
const HEAD_POS = new Vector3(0, 0.85 - DROP, 0.43);
const BLUSH = headPoint(headV(0.72), 1.75, new Vector3());
/** Nose pad half-size and centre, and one nostril centre (rig space, front view). */
const NOSE_PAD = { y: 0.885 - DROP, w: 0.1, h: 0.034, nx: 0.05, ny: 0.888 - DROP };

// ---------------------------------------------------------------- bones

const B = {
  root: 0, pelvis: 1, chest: 2, neck: 3, head: 4,
  eyeL: 5, eyeR: 6, lidUL: 7, lidUR: 8, lidLL: 9, lidLR: 10,
  earL: 11, earR: 12, mouth: 13, hat: 14,
  upperFL: 15, lowerFL: 16, pawFL: 17, upperFR: 18, lowerFR: 19, pawFR: 20,
  thighHL: 21, shinHL: 22, footHL: 23, thighHR: 24, shinHR: 25, footHR: 26,
} as const;

const FRONT = { hip: new Vector3(0.185, 0.5 - DROP, 0.25), knee: new Vector3(0.195, 0.3 - DROP * 0.6, 0.215), ankle: new Vector3(0.195, 0.09, 0.255), toe: new Vector3(0.195, 0.03, 0.35) };
const HIND = { hip: new Vector3(0.205, 0.52 - DROP, -0.42), knee: new Vector3(0.225, 0.31 - DROP * 0.6, -0.31), ankle: new Vector3(0.225, 0.095, -0.43), toe: new Vector3(0.225, 0.03, -0.27) };
const sx = (v: Vector3, side: number) => new Vector3(v.x * side, v.y, v.z);

function boneDefs(): BoneDef[] {
  const X = new Vector3(), Y = new Vector3(), Z = new Vector3();
  const eyeQ = EYES.map((e) => {
    frameFrom(e.fwd, eyeUp(e.centre, EYE_SOFTEN), X, Y, Z);
    return frameQuat(X, Y, Z);
  });
  const d: BoneDef[] = [
    { name: 'root', parent: -1, pos: new Vector3(0, 0.66 - DROP, -0.05) },
    { name: 'pelvis', parent: B.root, pos: new Vector3(0, 0.7 - DROP, -0.3) },
    { name: 'chest', parent: B.root, pos: new Vector3(0, 0.68 - DROP, 0.18) },
    { name: 'neck', parent: B.chest, pos: new Vector3(0, 0.78 - DROP, 0.32) },
    { name: 'head', parent: B.neck, pos: HEAD_POS },
    { name: 'eyeL', parent: B.head, pos: EYES[0]!.centre, quat: eyeQ[0] },
    { name: 'eyeR', parent: B.head, pos: EYES[1]!.centre, quat: eyeQ[1] },
    { name: 'lidUL', parent: B.head, pos: EYES[0]!.centre, quat: eyeQ[0] },
    { name: 'lidUR', parent: B.head, pos: EYES[1]!.centre, quat: eyeQ[1] },
    { name: 'lidLL', parent: B.head, pos: EYES[0]!.centre, quat: eyeQ[0] },
    { name: 'lidLR', parent: B.head, pos: EYES[1]!.centre, quat: eyeQ[1] },
    { name: 'earL', parent: B.head, pos: EAR[0]! },
    { name: 'earR', parent: B.head, pos: EAR[1]! },
    { name: 'mouth', parent: B.head, pos: MOUTH_C },
    { name: 'hat', parent: B.head, pos: HAT_BASE },
  ];
  for (const side of [1, -1]) {
    const up = d.length;
    d.push({ name: `upperF${side}`, parent: B.chest, pos: sx(FRONT.hip, side) });
    d.push({ name: `lowerF${side}`, parent: up, pos: sx(FRONT.knee, side) });
    d.push({ name: `pawF${side}`, parent: up + 1, pos: sx(FRONT.ankle, side) });
  }
  for (const side of [1, -1]) {
    const up = d.length;
    d.push({ name: `thighH${side}`, parent: B.pelvis, pos: sx(HIND.hip, side) });
    d.push({ name: `shinH${side}`, parent: up, pos: sx(HIND.knee, side) });
    d.push({ name: `footH${side}`, parent: up + 1, pos: sx(HIND.ankle, side) });
  }
  return d;
}

// ---------------------------------------------------------------- geometry

export type CapybaraHat = 'mandarin' | 'pancakes' | 'flower' | 'lily' | 'none';
export const CAPYBARA_HATS: readonly CapybaraHat[] = ['mandarin', 'pancakes', 'flower', 'lily', 'none'];

/** Which hat a capybara wears: nothing on the tiny one, otherwise by variant. */
export function capybaraHat(friend: Pick<FriendState, 'variant' | 'scale'>): CapybaraHat {
  if (friend.scale < 0.8) return 'none';
  return CAPYBARA_HATS[((friend.variant % 4) + 4) % 4]!;
}

function tint(info: VInfo, p: Vector3, amount: number): void {
  const n = noise3(p.x * 11, p.y * 11, p.z * 11) * 0.65 + noise3(p.x * 31 + 5, p.y * 31, p.z * 31) * 0.35;
  info.color.multiplyScalar(1 - amount + n * amount * 2);
}

function torsoWeights(info: VInfo, p: Vector3): void {
  const wp = 1 - smooth(-0.38, 0.02, p.z);
  const wc = smooth(-0.12, 0.26, p.z);
  const wn = smooth(0.3, 0.5, p.z) * smooth(0.6 - DROP, 0.85 - DROP, p.y);
  setWeights(info, B.pelvis, wp, B.root, Math.max(0, 1 - wp - wc), B.chest, wc * (1 - wn), B.neck, wc * wn);
}

function coatColour(p: Vector3, n: Vector3, out: Color): void {
  // Darker saddle along the back, a pale belly, a warm face.
  const back = smooth(0.2, 0.9, n.y);
  const under = smooth(-0.15, -0.75, n.y);
  out.copy(COL.coat).lerp(COL.back, back * 0.7).lerp(COL.belly, under);
  if (p.z > 0.25) out.lerp(COL.face, smooth(0.25, 0.5, p.z) * 0.5 * (1 - under));
}

interface Res { body: [number, number]; head: [number, number]; leg: [number, number]; paw: [number, number]; toe: [number, number]; eye: number; ear: [number, number]; detail: boolean }
const RES: Record<'high' | 'low' | 'shell', Res> = {
  high: { body: [24, 16], head: [28, 18], leg: [11, 7], paw: [12, 6], toe: [5, 3], eye: 12, ear: [12, 5], detail: true },
  low: { body: [16, 11], head: [16, 10], leg: [7, 5], paw: [8, 4], toe: [0, 0], eye: 8, ear: [8, 3], detail: true },
  shell: { body: [15, 9], head: [15, 9], leg: [6, 4], paw: [0, 0], toe: [0, 0], eye: 0, ear: [0, 0], detail: false },
};

function buildCapybara(res: Res, hat: CapybaraHat): BufferGeometry {
  const b = new Builder();
  // Body.
  b.loft(res.body[0], res.body[1], bodySection, (_u, _v, p, n, i) => {
    coatColour(p, n, i.color);
    tint(i, p, 0.07);
    i.fur = 0.026 + 0.008 * smooth(0, 0.8, n.y);
    torsoWeights(i, p);
  });
  // Head.
  b.loft(res.head[0], res.head[1], headSection, (_u, v, p, n, i) => {
    const t = (1 - Math.cos(Math.PI * v)) / 2;
    coatColour(p, n, i.color);
    i.color.lerp(COL.face, 0.45);
    // The muzzle warms to cocoa towards the front, its lower half fading into a cream chin.
    const front = smooth(0.62, 0.96, t);
    i.color.lerp(COL.muzzle, front * 0.75);
    const lowHalf = smooth(0.8 - DROP, 0.66 - DROP, p.y);
    i.color.lerp(COL.chin, lowHalf * smooth(0.55, 0.85, t) * 0.8);
    // A soft paler band under the jaw.
    i.color.lerp(COL.belly, smooth(-0.3, -0.8, n.y) * 0.6 * (1 - front));
    tint(i, p, 0.06);
    i.part = PART.head;
    const eye = Math.min(p.distanceTo(EYES[0]!.centre), p.distanceTo(EYES[1]!.centre));
    i.fur = (0.02 + 0.006 * smooth(0, 0.8, n.y)) * (1 - front * 0.8) * smooth(EYE_R * 1.15, EYE_R * 1.9, eye);
    const wn = 1 - smooth(0.3, 0.42, p.z);
    setWeights(i, B.head, 1 - wn, B.neck, wn);
  });
  // Legs: short stout columns that grow out of the loaf and widen into round, toe-stubby feet.
  const legs: [typeof FRONT, number, number, number, number][] = [
    [FRONT, 1, B.upperFL, B.lowerFL, B.pawFL], [FRONT, -1, B.upperFR, B.lowerFR, B.pawFR],
    [HIND, 1, B.thighHL, B.shinHL, B.footHL], [HIND, -1, B.thighHR, B.shinHR, B.footHR],
  ];
  const legColour = (out: Color) => out.copy(COL.coat).lerp(COL.back, 0.25);
  for (const [J, side, b1, b2, b3] of legs) {
    const hind = J === HIND;
    // The top starts well inside the body and is rounded off, so no cut end can show.
    const top = sx(J.hip, side).add(new Vector3(-0.07 * side, 0.16, hind ? 0.04 : -0.02));
    const ankle = sx(J.ankle, side);
    const pts = [top, sx(J.hip, side), sx(J.knee, side), ankle, ankle.clone().add(new Vector3(0, -0.03, hind ? 0.05 : 0.03))];
    const s1 = top.distanceTo(pts[1]!), s2 = s1 + pts[1]!.distanceTo(pts[2]!), s3 = s2 + pts[2]!.distanceTo(pts[3]!);
    const parent = hind ? B.pelvis : B.chest;
    const radius = (s: number, len: number) => {
      const r = mix(hind ? 0.165 : 0.15, hind ? 0.112 : 0.108, smooth(s1 * 0.6, s2 + 0.04, s)) + 0.018 * smooth(s3 - 0.12, s3, s);
      return capped(s, len, 0.13, 0.05, r);
    };
    b.tube(res.leg[0], res.leg[1], pts, radius, (s, _len, _u, p, i) => {
      legColour(i.color).lerp(COL.foot, smooth(s3 - 0.16, s3 + 0.02, s) * 0.5);
      tint(i, p, 0.07);
      i.fur = 0.022 * (1 - smooth(s3 - 0.1, s3, s));
      const wpar = 1 - smooth(s1 - 0.02, s1 + 0.09, s);
      const w2 = smooth(s2 - 0.05, s2 + 0.05, s);
      const w3 = smooth(s3 - 0.06, s3 - 0.01, s);
      setWeights(i, parent, wpar, b1, (1 - wpar) * (1 - w2), b2, w2 * (1 - w3), b3, w3);
    }, new Vector3(1, 0, 0));
    if (res.paw[0] === 0) continue;
    // Foot: a soft round pad, wider than the ankle so the leg sinks into it.
    const c = ankle.clone().add(new Vector3(0, -0.032, hind ? 0.07 : 0.04));
    const r = hind ? new Vector3(0.112, 0.062, 0.135) : new Vector3(0.115, 0.064, 0.115);
    const top2 = new Color();
    legColour(top2).lerp(COL.foot, 0.5);
    b.ellipsoid(res.paw[0], res.paw[1], c, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), r, (_u, _v, p, n, i) => {
      i.color.copy(COL.foot).lerp(top2, smooth(0.2, 0.8, n.y));
      i.color.lerp(COL.toe, smooth(-0.2, -0.7, n.y));
      tint(i, p, 0.05);
      i.part = PART.smooth;
      setWeights(i, b3, 1);
    }, (_lx, ly) => (ly < 0 ? 0.8 + 0.2 * (1 + ly) : 1));
    if (res.toe[0] === 0) continue;
    // Stubby toes peeping out round the front, each with a darker tip.
    const toes = hind ? 3 : 4;
    for (let t = 0; t < toes; t++) {
      const a = (t / (toes - 1) - 0.5) * (hind ? 1.0 : 1.3);
      const tc = c.clone().add(new Vector3(Math.sin(a) * r.x * 0.78, -r.y * 0.28, Math.cos(a) * r.z * 0.86));
      const tZ = new Vector3(Math.sin(a), -0.15, Math.cos(a)).normalize();
      const tX = new Vector3(), tY = new Vector3(), tZ2 = new Vector3();
      frameFrom(tZ, new Vector3(0, 1, 0), tX, tY, tZ2);
      b.ellipsoid(res.toe[0], res.toe[1], tc, tX, tY, tZ2, new Vector3(0.032, 0.03, 0.036), (_u, _v, p, n, i) => {
        i.color.copy(COL.foot).lerp(COL.toe, smooth(0.0, 0.8, n.dot(tZ2)) * 0.8);
        tint(i, p, 0.04);
        i.part = PART.smooth;
        setWeights(i, b3, 1);
      });
    }
  }
  if (res.eye > 0) {
    for (let k = 0; k < 2; k++) {
      const e = EYES[k]!;
      addEye(b, {
        centre: e.centre, fwd: e.fwd, radius: EYE_R, iris: COL.iris,
        eye: k === 0 ? B.eyeL : B.eyeR, lidUp: k === 0 ? B.lidUL : B.lidUR, lidLow: k === 0 ? B.lidLL : B.lidLR,
        head: B.head, lash: COL.lash, soften: EYE_SOFTEN, lidGap: 0.06, lashUp: 0.6, lashLow: 0, lashWidth: 0.1,
        lidColour: (_p, out) => out.copy(COL.face).lerp(COL.coat, 0.3),
      }, res.eye);
    }
  }
  if (res.ear[0] > 0) {
    // Small round ears, cupped forward, inside darker.
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? 1 : -1;
      const c = EAR[k]!.clone().add(new Vector3(0.012 * side, 0.045, -0.01));
      const fwd = new Vector3(0.55 * side, 0.15, 0.82).normalize();
      const X = new Vector3(), Y = new Vector3(), Z = new Vector3();
      frameFrom(fwd, new Vector3(0, 1, -0.2), X, Y, Z);
      // Poles through the ear's thickness, so the rounded outline gets every segment.
      b.ellipsoid(res.ear[0], res.ear[1], c, X, Z, Y, new Vector3(0.05, 0.022, 0.052), (_u, _v, p, n, i) => {
        const inner = smooth(0.2, 0.8, n.dot(Z));
        i.color.copy(COL.ear).lerp(COL.earIn, inner);
        tint(i, p, 0.05);
        i.part = PART.fur;
        i.fur = 0.006;
        setWeights(i, k === 0 ? B.earL : B.earR, 1);
      }, (_lx, lz, ly) => (lz > 0 ? 1 - 0.5 * lz * lz * smooth(-0.6, 0.6, -ly + 0.2) : 1));
    }
    // An open mouth that grows out from under the muzzle when it is happy.
    b.ellipsoid(8, 5, MOUTH_C, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(0.06, 0.03, 0.045), (_u, _v, _p, n, i) => {
      i.color.copy(COL.mouth).lerp(COL.tongue, smooth(0.1, -0.6, n.y) * smooth(-0.2, 0.5, n.z));
      i.part = PART.gloss;
      setWeights(i, B.mouth, 1);
    });
  }
  if (res.detail) buildHat(b, hat, res === RES.low);
  return b.build();
}

function buildHat(b: Builder, hat: CapybaraHat, low: boolean): void {
  const base = HAT_BASE;
  const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
  const seg = low ? 8 : 12;
  const w = (i: VInfo) => setWeights(i, B.hat, 1);
  const leaf = (at: Vector3, dir: Vector3, len: number, width: number, colour: Color) => {
    const fX = new Vector3(), fY = new Vector3(), fZ = new Vector3();
    frameFrom(dir, new Vector3(0, 1, 0), fX, fY, fZ);
    const c = at.clone().addScaledVector(fZ, len * 0.5);
    b.ellipsoid(low ? 6 : 8, low ? 4 : 5, c, fX, fY, fZ, new Vector3(width, 0.01, len * 0.5), (_u, _v, _p, n, i) => {
      i.color.copy(colour).multiplyScalar(n.dot(fY) > 0 ? 1 : 0.75);
      i.part = PART.smooth;
      w(i);
    }, (lx, _ly, lz) => 1 - 0.35 * Math.abs(lz) * (1 - Math.abs(lx)));
  };
  if (hat === 'mandarin') {
    const r = 0.088;
    const c = base.clone().add(new Vector3(0, r * 0.8, 0.0));
    const orange = new Color('#FF9A26'), deep = new Color('#EE7614');
    b.ellipsoid(seg, Math.round(seg * 0.75), c, X, Y, Z, new Vector3(r, r * 0.86, r), (_u, _v, p, n, i) => {
      i.color.copy(orange).lerp(deep, smooth(0.3, -0.9, n.y) * 0.6);
      i.color.multiplyScalar(0.92 + 0.16 * noise3(p.x * 160, p.y * 160, p.z * 160));
      i.part = PART.smooth;
      w(i);
    }, (_lx, ly) => (ly > 0.9 ? 0.97 : 1));
    const top = c.clone().add(new Vector3(0, r * 0.84, 0));
    b.tube(5, 3, [top.clone().add(new Vector3(0, -0.012, 0)), top, top.clone().add(new Vector3(0.004, 0.014, 0))], (s, l) => capped(s, l, 0, 0.004, 0.007), (_s, _l, _u, _p, i) => {
      i.color.set('#5E7A2E');
      i.part = PART.smooth;
      w(i);
    }, new Vector3(1, 0, 0));
    leaf(top.clone().add(new Vector3(0.004, 0.008, 0)), new Vector3(0.6, 0.35, -0.5), 0.085, 0.03, new Color('#4E9A3A'));
  } else if (hat === 'pancakes') {
    const gold = new Color('#E8A858'), crust = new Color('#B8692E');
    for (let k = 0; k < 3; k++) {
      const c = base.clone().add(new Vector3(0.004 * (k - 1), 0.012 + k * 0.028, 0.006 * (1 - k)));
      const rr = 0.1 - k * 0.006;
      b.ellipsoid(seg + 2, 6, c, X, Y, Z, new Vector3(rr, 0.016, rr), (_u, _v, _p, n, i) => {
        i.color.copy(crust).lerp(gold, smooth(0.5, 0.95, Math.abs(n.y)));
        i.part = PART.smooth;
        w(i);
      }, (_lx, ly) => (Math.abs(ly) < 0.6 ? 1.04 : 1));
    }
    const topC = base.clone().add(new Vector3(0, 0.012 + 2 * 0.028 + 0.014, 0));
    // Syrup pooled on top, and a pat of butter.
    b.ellipsoid(seg, 5, topC, X, Y, Z, new Vector3(0.075, 0.006, 0.075), (_u, _v, _p, _n, i) => {
      i.color.set('#B8601C');
      i.part = PART.gloss;
      w(i);
    }, (lx, _ly, lz) => 1 + 0.12 * Math.cos(Math.atan2(lx, lz) * 5));
    b.ellipsoid(6, 4, topC.clone().add(new Vector3(0.005, 0.014, 0.004)), X, Y, Z, new Vector3(0.024, 0.013, 0.024), (_u, _v, _p, _n, i) => {
      i.color.set('#FBE38A');
      i.part = PART.smooth;
      w(i);
    }, (lx, ly, lz) => 1 / Math.max(Math.abs(lx), Math.abs(ly), Math.abs(lz), 0.6) * 0.62);
  } else if (hat === 'flower') {
    // A pink blossom tucked over its left ear.
    const c = base.clone().add(new Vector3(0.09, 0.03, -0.04));
    const face = new Vector3(0.45, 0.85, 0.25).normalize();
    const fX = new Vector3(), fY = new Vector3(), fZ = new Vector3();
    frameFrom(face, new Vector3(0, 0, 1), fX, fY, fZ);
    const petal = new Color('#F59AB8'), deep = new Color('#E8648E');
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      const dir = fX.clone().multiplyScalar(Math.cos(a)).addScaledVector(fY, Math.sin(a));
      const pc = c.clone().addScaledVector(dir, 0.04).addScaledVector(fZ, 0.006);
      const pX = new Vector3(), pY = new Vector3(), pZ = new Vector3();
      frameFrom(dir, fZ, pX, pY, pZ);
      b.ellipsoid(low ? 6 : 8, 4, pc, pX, pY, pZ, new Vector3(0.03, 0.009, 0.042), (_u, _v, p, _n, i) => {
        const out = p.distanceTo(c) / 0.08;
        i.color.copy(deep).lerp(petal, smooth(0.15, 0.8, out));
        i.part = PART.smooth;
        w(i);
      });
    }
    b.ellipsoid(6, 4, c.clone().addScaledVector(fZ, 0.012), fX, fY, fZ, new Vector3(0.018, 0.018, 0.012), (_u, _v, _p, _n, i) => {
      i.color.set('#FFD24A');
      i.part = PART.smooth;
      w(i);
    });
  } else if (hat === 'lily') {
    const c = base.clone().add(new Vector3(0, 0.012, 0));
    const pad = new Color('#5FA544'), vein = new Color('#7DBE58');
    b.ellipsoid(seg + 4, 6, c, X, Y, Z, new Vector3(0.15, 0.012, 0.15), (_u, _v, p, n, i) => {
      const ang = Math.atan2(p.x - c.x, p.z - c.z);
      i.color.copy(pad).lerp(vein, 0.5 * Math.pow(Math.abs(Math.cos(ang * 4)), 8));
      i.color.multiplyScalar(n.y > 0 ? 1 : 0.7);
      i.part = PART.smooth;
      w(i);
    }, (lx, ly, lz) => {
      // A notch at the back, and a gently upturned rim.
      const ang = Math.atan2(lx, lz);
      const notch = 1 - 0.85 * Math.exp(-((Math.abs(ang) - Math.PI) ** 2) / 0.02);
      return notch * (1 + 0.6 * Math.max(0, ly) * (1 - Math.abs(ly)));
    });
    // A little lotus bud.
    const bud = c.clone().add(new Vector3(0.035, 0.035, 0.02));
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      const dir = new Vector3(Math.cos(a) * 0.45, 1, Math.sin(a) * 0.45).normalize();
      const pX = new Vector3(), pY = new Vector3(), pZ = new Vector3();
      frameFrom(dir, new Vector3(Math.cos(a), 0, Math.sin(a)), pX, pY, pZ);
      b.ellipsoid(6, 4, bud.clone().addScaledVector(dir, 0.022), pX, pY, pZ, new Vector3(0.016, 0.007, 0.026), (_u, _v, p, _n, i) => {
        i.color.set('#FBE4EC').lerp(new Color('#EE86A8'), smooth(0.0, 0.035, p.y - bud.y));
        i.part = PART.smooth;
        w(i);
      });
    }
  }
}

// ---------------------------------------------------------------- materials

const f3 = (v: Vector3) => `vec3( ${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)} )`;
const MARKS = /* glsl */`
  vec3 c = col;
  float ax = abs( p.x );
  float front = smoothstep( ${(HEAD.z1 - 0.1).toFixed(3)}, ${(HEAD.z1 - 0.05).toFixed(3)}, p.z );
  // Rosy cheeks under the eyes.
  vec3 bq = ( vec3( ax, p.y, p.z ) - ${f3(BLUSH)} ) / vec3( 0.05, 0.045, 0.075 );
  c = mix( c, c * vec3( 1.3, 0.8, 0.76 ) + vec3( 0.06, 0.0, 0.0 ), 0.7 * exp( -dot( bq, bq ) ) );
  // A wide soft nose pad across the top of the muzzle front, with the nostrils set in it.
  vec2 nq = vec2( ax / ${NOSE_PAD.w.toFixed(3)}, ( p.y - ${NOSE_PAD.y.toFixed(3)} ) / ${NOSE_PAD.h.toFixed(3)} );
  float nd = pow( pow( abs( nq.x ), 3.0 ) + pow( abs( nq.y ), 2.4 ), 1.0 / 2.6 );
  float pad = ( 1.0 - smoothstep( 0.86, 1.0, nd ) ) * smoothstep( ${(HEAD.z1 - 0.075).toFixed(3)}, ${(HEAD.z1 - 0.035).toFixed(3)}, p.z );
  c = mix( c, ${f3(new Vector3(COL.nose.r, COL.nose.g, COL.nose.b))}, pad * 0.9 );
  vec2 s = vec2( ax - ${NOSE_PAD.nx.toFixed(3)}, p.y - ${NOSE_PAD.ny.toFixed(3)} );
  s = mat2( 0.87, -0.5, 0.5, 0.87 ) * s;
  float nl = length( s / vec2( 0.024, 0.013 ) );
  float naa = fwidth( nl ) + 0.03;
  c = mix( c, vec3( 0.035, 0.022, 0.02 ), ( 1.0 - smoothstep( 1.0 - naa, 1.0 + naa, nl ) ) * pad );
  // The split upper lip and a wide smile, its corners turned up.
  float lipY = ${(MOUTH_C.y + 0.03).toFixed(3)};
  float padLow = ${(NOSE_PAD.y - NOSE_PAD.h * 0.8).toFixed(3)};
  float sw = fwidth( p.y ) + 0.002;
  float split = ( 1.0 - smoothstep( 0.0022, 0.0022 + sw, ax ) ) * smoothstep( lipY + 0.02, lipY + 0.07, p.y ) * step( p.y, padLow ) * front;
  float smileY = lipY - 0.008 + 0.5 * ax * ax + 9.0 * pow( max( ax - 0.055, 0.0 ), 2.0 );
  float sd = abs( p.y - smileY );
  float smile = ( 1.0 - smoothstep( 0.0035, 0.0035 + sw, sd ) ) * ( 1.0 - smoothstep( 0.112, 0.125, ax ) ) * smoothstep( ${(HEAD.z1 - 0.17).toFixed(3)}, ${(HEAD.z1 - 0.11).toFixed(3)}, p.z );
  c = mix( c, vec3( 0.14, 0.075, 0.06 ), max( split * 0.55, smile * 0.85 ) );
  return c;
`;

const LOOK: LookSpec = {
  key: 'capybara',
  rim: COL.rim,
  ink: new Color('#000000'),
  marks: MARKS,
  defines: '',
  iris: 0.2,
  pupil: 0.9,
  pupilColour: 'vec3( 0.03, 0.017, 0.012 )',
  rimStrength: 0.3,
  catch1: [-0.26, 0.3, 0.918],
  catch2: [0, 0, -1],
  catchEdge: [0.972, 0.99],
  catch2Strength: 0,
};

// ---------------------------------------------------------------- shared assets

let materials: { skin: ReturnType<typeof createSkinMaterial>; shell: ReturnType<typeof createShellMaterial> } | null = null;
const assetCache = new Map<CapybaraHat, KindAssets>();
let defs: BoneDef[] | null = null;
let shellGeo: BufferGeometry | null = null;

function assetsFor(hat: CapybaraHat): KindAssets {
  let a = assetCache.get(hat);
  if (a) return a;
  materials ??= { skin: createSkinMaterial(LOOK), shell: createShellMaterial(LOOK) };
  defs ??= boneDefs();
  shellGeo ??= shellGeometry(buildCapybara(RES.shell, 'none'), SHELLS);
  const high = buildCapybara(RES.high, hat);
  const low = buildCapybara(RES.low, hat);
  a = {
    bones: defs,
    geometry: { high, low },
    shell: { high: shellGeo, low: null },
    material: materials.skin,
    shellMaterial: materials.shell,
    triangles: { high: triangleCount(high) + triangleCount(shellGeo), low: triangleCount(low) },
  };
  assetCache.set(hat, a);
  return a;
}

// ---------------------------------------------------------------- pose channels

/** Upper lid covers the top fifth of the eye; the lower lid just tucks under it. */
const EYES_OPEN_UP = 0.22;
const EYES_OPEN_LOW = 0.04;
/** Content: the lower lid rises past the middle and the upper meets it in an upward arc. */
const EYES_HAPPY_UP = 0.42;
const LOW_LID_TRAVEL = 1.35;

let n = 0;
const C = {
  RY: n++, RZ: n++, RP: n++, RR: n++, PP: n++, CP: n++, NP: n++, HP: n++, HY: n++, HR: n++,
  /** Per leg (FL, FR, HL, HR): ground offset z, lift y, air weight, air z, air y, paw flex. */
  LEG: n, LEGW: 6,
  EAR: (n += 24), EARF: n + 1, LU: n + 2, LL: n + 3, MOUTH: n + 4, SQV: n + 5, BREATH: n + 6,
  N: n + 7,
};
const L_Z = 0, L_Y = 1, L_A = 2, L_AZ = 3, L_AY = 4, L_PAW = 5;
const legCh = (leg: number, k: number) => C.LEG + leg * C.LEGW + k;

/** Stride length (metres per gait cycle) at a ground speed, per gait. */
export function capybaraStride(speed: number): { walk: number; trot: number; bound: number; blend: number } {
  const walk = 0.6 + 0.06 * speed;
  const trot = 0.55 + 0.11 * speed;
  const bound = 1.0 + 0.2 * speed;
  return { walk, trot, bound, blend: 0 };
}

// ---------------------------------------------------------------- the rig

class Capybara implements FriendModel {
  readonly object;
  readonly triangles: Readonly<Record<Tier, number>>;
  private readonly body: FriendBody;
  private readonly legs: Leg[];
  private readonly P = new Float32Array(C.N);
  private readonly T = new Float32Array(C.N);
  private readonly blink: Blinker;
  private readonly gaze: Gaze;
  private readonly inertia = new Inertia();
  private readonly hatPitch = new Spring(16, 0.22);
  private readonly hatRoll = new Spring(16, 0.22);
  private readonly hatBob = new Spring(22, 0.2);
  private readonly earL = new Spring(18, 0.3);
  private readonly earR = new Spring(18, 0.3);
  private readonly lean = new Spring(8, 0.7);
  private readonly landSq = new Spring(16, 0.35);
  private time = 0;
  private phase = 0;
  private stillFor = 0;
  private wStand = 1;
  private wSit = 0;
  private wWalk = 0;
  private wTrot = 0;
  private wBound = 0;
  private wAir = 0;
  private wWait = 0;
  private wLoaf = 0;
  private airborne = false;
  private lastYaw = 0;
  private yawRate = 0;
  private haveYaw = false;
  private earTwitchIn = 2;
  private earTwitch = 0;
  private earTwitchSide = 1;
  private readonly seed: number;
  private readonly m1 = new Matrix4();
  private readonly m2 = new Matrix4();
  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly v3 = new Vector3();
  private readonly foot: FootSample = { z: 0, y: 0, contact: 0 };

  constructor(friend: FriendState, tier: Tier) {
    const assets = assetsFor(capybaraHat(friend));
    this.body = new FriendBody(assets, tier, `capybara${friend.id}`);
    this.object = this.body.object;
    this.triangles = assets.triangles;
    this.seed = friend.id * 17 + friend.variant * 3 + 1;
    this.blink = new Blinker(this.seed);
    this.gaze = new Gaze(this.seed, { yaw: 0.85, up: 0.55, down: 0.35, eyeYaw: 0.3, eyePitch: 0.2 });
    const bones = this.body;
    this.legs = [
      new Leg(bones, [B.upperFL, B.lowerFL, B.pawFL], [FRONT.hip, FRONT.knee, FRONT.ankle, FRONT.toe].map((v) => sx(v, 1)), false),
      new Leg(bones, [B.upperFR, B.lowerFR, B.pawFR], [FRONT.hip, FRONT.knee, FRONT.ankle, FRONT.toe].map((v) => sx(v, -1)), false),
      new Leg(bones, [B.thighHL, B.shinHL, B.footHL], [HIND.hip, HIND.knee, HIND.ankle, HIND.toe].map((v) => sx(v, 1)), true),
      new Leg(bones, [B.thighHR, B.shinHR, B.footHR], [HIND.hip, HIND.knee, HIND.ankle, HIND.toe].map((v) => sx(v, -1)), true),
    ];
    this.phase = (this.seed * 0.137) % 1;
  }

  update(f: FriendState, frame: FrameContext): void {
    const dt = clamp(Number.isFinite(frame.dt) ? frame.dt : 0, 0, 0.1);
    this.time += dt;
    const body = this.body;
    body.place(f, frame);

    // ---- read the state
    const hs = Math.hypot(f.vel.x, f.vel.z);
    const above = heightAboveGround(f, frame);
    const air = above > 0.12 || (above === 0 && Math.abs(f.vel.y) > 3.5 && !frame.sim?.world);
    if (this.airborne && !air && dt > 0) this.landSq.v -= clamp(-f.vel.y * 0.12 + 0.6, 0.4, 2.2);
    this.airborne = air;
    if (dt > 0) {
      if (this.haveYaw) {
        let d = f.yaw - this.lastYaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yawRate = damp(this.yawRate, clamp(d / dt, -6, 6), 8, dt);
      }
      this.lastYaw = f.yaw;
      this.haveYaw = true;
    }
    const v = air ? 0 : hs;
    if (v < 0.12 && !air) this.stillFor += dt;
    else this.stillFor = 0;
    const waiting = f.mode === 'wait';
    const sitting = waiting || this.stillFor > 0.8;

    // ---- gait weights and phase
    const rate = 6;
    const moving = smooth(0.08, 0.5, v);
    this.wSit = damp(this.wSit, sitting && !air ? 1 : 0, sitting ? 3.2 : 7, dt);
    this.wWait = damp(this.wWait, waiting ? 1 : 0, 3, dt);
    // A long sit settles into the loaf: belly down, legs tucked, eyes nearly shut.
    this.wLoaf = damp(this.wLoaf, !waiting && !air && this.stillFor > 6 ? 1 : 0, this.stillFor > 6 ? 1.4 : 6, dt);
    this.wAir = damp(this.wAir, air ? 1 : 0, air ? 10 : 14, dt);
    const tWalk = moving * (1 - smooth(1.6, 2.4, v));
    const tTrot = smooth(1.6, 2.4, v) * (1 - smooth(5, 6.5, v));
    const tBound = smooth(5, 6.5, v);
    this.wWalk = damp(this.wWalk, tWalk, rate, dt);
    this.wTrot = damp(this.wTrot, tTrot, rate, dt);
    this.wBound = damp(this.wBound, tBound, rate, dt);
    this.wStand = damp(this.wStand, 1 - moving, rate, dt);
    const st = capybaraStride(v);
    const gsum = this.wWalk + this.wTrot + this.wBound + 1e-6;
    const stride = (st.walk * this.wWalk + st.trot * this.wTrot + st.bound * this.wBound) / gsum;
    if (!air) this.phase = (this.phase + (v * dt) / Math.max(stride, 0.3)) % 1;

    // ---- compose the base pose
    const P = this.P.fill(0);
    const T = this.T;
    const ground = 1 - this.wAir;
    const wsum = this.wStand + this.wWalk + this.wTrot + this.wBound + 1e-6;
    this.standPose(T.fill(0));
    poseAdd(P, T, this.wStand / wsum);
    if (this.wWalk > 1e-3) { this.gaitPose(T.fill(0), 'walk', st.walk, v); poseAdd(P, T, this.wWalk / wsum); }
    if (this.wTrot > 1e-3) { this.gaitPose(T.fill(0), 'trot', st.trot, v); poseAdd(P, T, this.wTrot / wsum); }
    if (this.wBound > 1e-3) { this.gaitPose(T.fill(0), 'bound', st.bound, v); poseAdd(P, T, this.wBound / wsum); }
    if (this.wSit > 1e-3) { this.sitPose(T.fill(0)); poseLerp(P, T, smooth(0, 1, this.wSit)); }
    if (this.wLoaf > 1e-3) { this.loafPose(T.fill(0)); poseLerp(P, T, smooth(0, 1, this.wLoaf)); }
    if (this.wAir > 1e-3) { this.airPose(T.fill(0), f, hs); poseLerp(P, T, this.wAir); }

    // ---- bop and bounce overlays
    const tb = f.sinceBop;
    const bounced = f.bopDir.y < -0.5;
    let happy = 0;
    if (tb >= 0 && tb < 1.6) {
      happy = 1 - smooth(1.0, 1.6, tb);
      if (bounced) {
        P[C.LU]! = mix(P[C.LU]!, 0.95, smooth(0, 0.04, tb) * (1 - smooth(0.25, 0.5, tb)));
        P[C.EARF]! += 0.6 * (1 - smooth(0.1, 0.8, tb));
      } else {
        const hop = tb > 0.09 && tb < 0.55 ? Math.sin(Math.PI * (tb - 0.09) / 0.46) : 0;
        P[C.RY]! += 0.34 * hop * ground;
        P[C.RP]! += -0.18 * hop + 0.1 * Math.sin(Math.PI * clamp(tb / 0.09, 0, 1)) ;
        for (let k = 0; k < 4; k++) {
          P[legCh(k, L_A)] = Math.max(P[legCh(k, L_A)]!, smooth(0, 0.2, hop) * 0.9);
          P[legCh(k, L_AY)] = mix(P[legCh(k, L_AY)]!, -0.3, smooth(0, 0.2, hop));
          P[legCh(k, L_AZ)] = mix(P[legCh(k, L_AZ)]!, k < 2 ? 0.06 : -0.05, smooth(0, 0.2, hop));
          P[legCh(k, L_PAW)]! += -0.5 * hop;
        }
        P[C.EAR]! += -0.4 * hop;
      }
      // Happy face: ^ ^ eyes and an open smile.
      P[C.LL]! = mix(P[C.LL]!, 1, happy);
      P[C.LU]! = mix(P[C.LU]!, bounced ? P[C.LU]! : EYES_HAPPY_UP, happy);
      P[C.MOUTH]! = Math.max(P[C.MOUTH]!, smooth(0, 0.06, tb) * (1 - smooth(0.8, 1.3, tb)));
    }

    // ---- gaze at the player
    const headRig = this.v1.set(0, 0.95 - DROP + P[C.RY]!, 0.6);
    const target = body.toRig(this.v2.set(frame.pose.pos.x, frame.pose.pos.y + 1.0, frame.pose.pos.z), this.v2);
    const interest = f.mode === 'idle' ? 0.7 : 1;
    this.gaze.update(target, headRig, interest * (1 - 0.6 * this.wBound), dt);
    const blink = this.blink.update(dt);

    // ---- apply: root, spine, head
    const g = this.gaze;
    body.bones[B.root]!.position.set(0, 0.66 - DROP + P[C.RY]!, -0.05 + P[C.RZ]!);
    const lean = this.lean.step(clamp(-this.yawRate * v * 0.03, -0.25, 0.25), dt);
    body.rot(B.root, P[C.RP]!, 0, P[C.RR]! + lean);
    body.rot(B.pelvis, P[C.PP]!, 0, 0);
    body.rot(B.chest, P[C.CP]!, 0, 0);
    body.rot(B.neck, P[C.NP]! - g.headPitch.x * 0.4, g.headYaw.x * 0.4 + P[C.HY]! * 0.4, 0);
    body.rot(B.head, P[C.HP]! - g.headPitch.x * 0.6, g.headYaw.x * 0.6 + P[C.HY]! * 0.6, P[C.HR]! - g.headYaw.x * 0.12);
    body.rot(B.eyeL, -g.eyePitch.x, g.eyeYaw.x, 0);
    body.rot(B.eyeR, -g.eyePitch.x, g.eyeYaw.x, 0);
    const lu = clamp(Math.max(P[C.LU]!, blink), 0, 1);
    const ll = clamp(P[C.LL]!, 0, 1);
    // Upper lid: 0 open .. 1 closed, meeting the lower lid; lower lid rises for a happy squint.
    const upA = lu * 1.38 - g.eyePitch.x * 0.4, lowA = -ll * LOW_LID_TRAVEL;
    body.rot(B.lidUL, upA, 0, 0);
    body.rot(B.lidUR, upA, 0, 0);
    body.rot(B.lidLL, lowA, 0, 0);
    body.rot(B.lidLR, lowA, 0, 0);
    const mouth = clamp(P[C.MOUTH]!, 0, 1);
    const mb = body.bones[B.mouth]!;
    mb.scale.setScalar(0.4 + 0.6 * mouth);
    mb.position.copy(MOUTH_C).sub(HEAD_POS);
    mb.position.z += -0.03 + 0.05 * mouth;
    mb.position.y += 0.02 - 0.032 * mouth;

    // ---- squash: bop along bopDir, bounce and landing vertical
    const sq = this.body.squash.matrix.identity();
    const landing = this.landSq.step(0, dt);
    let vert = 1 + landing * 0.25 + P[C.SQV]!;
    if (tb >= 0 && tb < 1.2) {
      const e = smooth(0, 0.035, tb);
      if (bounced) {
        vert *= 1 - 0.42 * e * Math.exp(-5.5 * tb) * Math.cos(13 * tb);
      } else {
        const d = this.v3;
        const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
        d.set(f.bopDir.x * c - f.bopDir.z * s, f.bopDir.y * 0.3, f.bopDir.x * s + f.bopDir.z * c);
        if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
        d.normalize();
        const q = 0.3 * e * Math.exp(-6 * tb) * Math.cos(15 * tb);
        squashAlong(sq, d, 1 - q, this.v1.set(0, 0.6 - DROP + P[C.RY]!, 0), this.m2);
        // Landing after the hop.
        const land = tb > 0.55 ? Math.exp(-9 * (tb - 0.55)) * Math.sin(Math.PI * clamp((tb - 0.55) / 0.12, 0, 1)) : 0;
        vert *= 1 - 0.16 * land;
      }
    }
    if (Math.abs(vert - 1) > 1e-4) {
      this.m1.identity();
      squashAlong(this.m1, this.v3.set(0, 1, 0), vert, this.v1.set(0, 0, 0), this.m2);
      sq.premultiply(this.m1);
    }
    body.squash.matrixWorldNeedsUpdate = true;
    body.object.updateMatrixWorld(true);

    // ---- legs
    for (let k = 0; k < 4; k++) {
      const leg = this.legs[k]!;
      const gz = P[legCh(k, L_Z)]!, gy = P[legCh(k, L_Y)]!;
      this.v1.copy(leg.rest);
      this.v1.z += gz;
      this.v1.y += gy;
      leg.toLocal(this.v1, this.v2);
      const aw = clamp(P[legCh(k, L_A)]!, 0, 1);
      if (aw > 0) {
        this.v3.set(this.v2.x, leg.hipY + P[legCh(k, L_AY)]!, leg.hipZ + P[legCh(k, L_AZ)]!);
        this.v2.lerp(this.v3, aw);
      }
      leg.solve(this.v2, leg.groundAngle() * (1 - aw), 0, P[legCh(k, L_PAW)]!);
    }

    // ---- follow-through: hat and ears
    const head = body.bones[B.head]!;
    head.getWorldPosition(this.v1);
    const acc = this.inertia.update(this.v1, f.yaw, dt);
    const sc = 1 / Math.max(0.3, f.scale);
    this.hatPitch.kick(acc.z * 0.05 * dt * sc, dt);
    this.hatRoll.kick(-acc.x * 0.035 * dt * sc, dt);
    this.hatBob.kick(-acc.y * 0.012 * dt * sc, dt);
    const hp = clamp(this.hatPitch.step(0, dt), -0.6, 0.6);
    const hr = clamp(this.hatRoll.step(0, dt), -0.6, 0.6);
    const hb = clamp(this.hatBob.step(0, dt), -0.012, 0.05);
    const hat = body.bones[B.hat]!;
    body.rot(B.hat, hp, 0, hr);
    hat.position.copy(HAT_BASE).sub(HEAD_POS);
    hat.position.y += Math.max(0, hb);
    const stretch = 1 + clamp(this.hatBob.v * 0.15, -0.15, 0.15);
    hat.scale.set(1 / Math.sqrt(stretch), stretch, 1 / Math.sqrt(stretch));

    if (dt > 0) {
      this.earTwitchIn -= dt;
      if (this.earTwitchIn <= 0) {
        this.earTwitchIn = 1.5 + 3 * ((this.time * 3.7 + this.seed) % 1);
        this.earTwitch = 0.0001;
        this.earTwitchSide = ((this.time * 7.1) % 1) > 0.5 ? 1 : -1;
      }
      if (this.earTwitch > 0) {
        this.earTwitch += dt;
        if (this.earTwitch > 0.22) this.earTwitch = 0;
      }
    }
    const tw = this.earTwitch > 0 ? Math.sin(Math.PI * this.earTwitch / 0.22) * 0.5 : 0;
    this.earL.kick(-acc.y * 0.02 * dt, dt);
    this.earR.kick(-acc.y * 0.02 * dt, dt);
    const eL = this.earL.step(P[C.EARF]! + (this.earTwitchSide > 0 ? tw : 0), dt);
    const eR = this.earR.step(P[C.EARF]! + (this.earTwitchSide < 0 ? tw : 0), dt);
    body.rot(B.earL, P[C.EAR]!, 0, -clamp(eL, -0.5, 1.2));
    body.rot(B.earR, P[C.EAR]!, 0, clamp(eR, -0.5, 1.2));
  }

  // ---------------------------------------------------------------- layers

  private standPose(o: Float32Array): void {
    const br = Math.sin(this.time * 2 * Math.PI * 0.3 + this.seed);
    o[C.RY] = 0.004 * br;
    o[C.CP] = 0.01 * br;
    o[C.HP] = 0.04 + 0.03 * Math.sin(this.time * 0.37 + this.seed);
    o[C.HY] = 0.12 * Math.sin(this.time * 0.21 + this.seed);
    o[C.LU] = EYES_OPEN_UP;
    o[C.LL] = EYES_OPEN_LOW;
  }

  private gaitPose(o: Float32Array, kind: 'walk' | 'trot' | 'bound', stride: number, v: number): void {
    const gait = GAIT[kind];
    const ph = this.phase;
    const sweep = Math.min(gait.duty * stride, kind === 'bound' ? 0.5 : 0.42);
    const lift = kind === 'walk' ? 0.05 : kind === 'trot' ? 0.09 : 0.12;
    for (let k = 0; k < 4; k++) {
      footCycle(ph + gait.offsets[k]!, gait.duty, sweep, lift, this.foot);
      o[legCh(k, L_Z)] = this.foot.z + (kind === 'bound' ? (k < 2 ? 0.04 : -0.03) : 0);
      o[legCh(k, L_Y)] = this.foot.y;
      o[legCh(k, L_PAW)] = this.foot.contact ? 0 : -0.6 * Math.sin(Math.PI * clamp(this.foot.y / lift, 0, 1));
    }
    const tau = Math.PI * 2;
    if (kind === 'walk') {
      o[C.RY] = -0.012 * Math.cos(2 * tau * ph);
      o[C.RR] = 0.03 * Math.sin(tau * ph);
      o[C.HP] = 0.08 + 0.04 * Math.cos(2 * tau * ph + 0.6);
      o[C.HY] = 0.05 * Math.sin(tau * ph);
    } else if (kind === 'trot') {
      o[C.RY] = -0.025 * Math.cos(2 * tau * (ph - 0.23)) + 0.005;
      o[C.RR] = 0.025 * Math.sin(tau * ph);
      o[C.RP] = 0.04;
      o[C.HP] = 0.05 + 0.05 * Math.cos(2 * tau * (ph - 0.33));
    } else {
      // Rocking-horse bound: nose up as the hinds push, down as the fronts land, back rounds and stretches.
      const s = Math.sin(tau * (ph - 0.12));
      o[C.RY] = 0.08 * Math.sin(tau * (ph - 0.05)) + 0.05;
      o[C.RP] = 0.2 * s - 0.02;
      o[C.PP] = -0.18 * Math.cos(tau * (ph - 0.1));
      o[C.CP] = 0.16 * Math.cos(tau * (ph - 0.1));
      o[C.HP] = -0.1 * s + 0.08;
      o[C.EAR] = -0.3;
    }
    const k = smooth(0, 6, v);
    o[C.LU] = mix(EYES_OPEN_UP, 0.12, k);
    o[C.LL] = EYES_OPEN_LOW;
  }

  private sitPose(o: Float32Array): void {
    const br = Math.sin(this.time * 2 * Math.PI * 0.22 + this.seed);
    const wait = this.wWait;
    o[C.RY] = -0.1 + 0.006 * br;
    o[C.RZ] = -0.06;
    o[C.RP] = -0.46;
    o[C.PP] = -0.12;
    o[C.CP] = 0.12 + 0.012 * br;
    o[C.NP] = 0.05;
    o[C.HP] = 0.3 - 0.06 * wait;
    o[C.HY] = 0.1 * Math.sin(this.time * 0.17 + this.seed) * (1 - wait);
    // Front legs stay planted a touch further forward; hind feet tuck under the haunch.
    o[legCh(0, L_Z)] = 0.06;
    o[legCh(1, L_Z)] = 0.06;
    o[legCh(2, L_Z)] = 0.2;
    o[legCh(3, L_Z)] = 0.2;
    o[legCh(2, L_PAW)] = 0.15;
    o[legCh(3, L_PAW)] = 0.15;
    // Waiting for the player is bliss: eyes close to happy arcs.
    o[C.LU] = mix(EYES_OPEN_UP, EYES_HAPPY_UP, wait);
    o[C.LL] = mix(EYES_OPEN_LOW, 1, wait);
    o[C.SQV] = -0.02 + 0.006 * br;
  }

  private loafPose(o: Float32Array): void {
    const br = Math.sin(this.time * 2 * Math.PI * 0.18 + this.seed);
    o[C.RY] = -0.19 + 0.006 * br;
    o[C.RP] = 0.02;
    o[C.CP] = 0.01 * br;
    o[C.NP] = 0.08;
    o[C.HP] = 0.1 + 0.02 * Math.sin(this.time * 0.3 + this.seed);
    o[C.HY] = 0.08 * Math.sin(this.time * 0.13 + this.seed);
    // Front paws tucked under the chest, hind feet folded under the haunch.
    for (let k = 0; k < 4; k++) {
      o[legCh(k, L_Z)] = k < 2 ? 0.1 : 0.16;
      o[legCh(k, L_Y)] = 0.01;
      o[legCh(k, L_PAW)] = k < 2 ? -0.9 : 0.1;
    }
    o[C.LU] = EYES_HAPPY_UP;
    o[C.LL] = 1;
    o[C.SQV] = -0.03 + 0.008 * br;
    o[C.EAR] = -0.15;
  }

  private airPose(o: Float32Array, f: FriendState, hs: number): void {
    const climb = Math.atan2(f.vel.y, Math.max(hs, 1));
    const up = smooth(-4, 4, f.vel.y);
    o[C.RP] = clamp(-climb * 0.5, -0.4, 0.4);
    o[C.HP] = clamp(climb * 0.3, -0.2, 0.2);
    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      o[legCh(k, L_A)] = 1;
      // Reaching forward and back on the way up, gathering for the landing on the way down.
      o[legCh(k, L_AZ)] = front ? mix(0.03, 0.12, up) : mix(-0.02, -0.14, up);
      o[legCh(k, L_AY)] = mix(-0.36, -0.33, up);
      o[legCh(k, L_PAW)] = front ? -0.4 : 0.3;
    }
    o[C.EAR] = -0.5;
    o[C.EARF] = 0.4;
    o[C.LU] = 0.05;
    o[C.LL] = 0.0;
    o[C.MOUTH] = 0.6;
  }
}

export const createCapybara: FriendModelFactory = (friend, tier) => new Capybara(friend, tier);

/** Builds the shared geometry and materials ahead of time (title warm-up). */
export function prepareCapybaras(): void {
  for (const hat of CAPYBARA_HATS) assetsFor(hat);
}
