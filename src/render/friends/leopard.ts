import { CatmullRomCurve3, Color, Matrix4, Quaternion, Vector3, type BufferGeometry } from 'three';
import { clamp, damp } from '../../core/math';
import type { FriendState } from '../../sim/types';
import type { FrameContext, Tier } from '../view';
import {
  addEye,
  eyeUp,
  AXIS_X,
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
  rand01,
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
 * The snow leopard cub: a big round head with a small muzzle and a pink nose, pale blue-green eyes,
 * a thick smoky cream coat with charcoal rosettes, huge paws and a tail as long as its body.
 * Rig space: metres at scale 1, feet on y = 0, facing +Z, its left is +X.
 */

const COL = {
  coat: new Color('#B3B0B8'),
  back: new Color('#A9A6AE'),
  shade: new Color('#97919F'),
  belly: new Color('#EEE4D0'),
  muzzle: new Color('#EDE6DA'),
  ink: new Color('#2E2C33'),
  nose: new Color('#F7A6AE'),
  noseDark: new Color('#E08890'),
  earIn: new Color('#F1E6DC'),
  earBack: new Color('#3E3B42'),
  iris: new Color('#9FD2C6'),
  lash: new Color('#2E2C31'),
  pad: new Color('#D98C95'),
  mouth: new Color('#7A3038'),
  tongue: new Color('#F29AA4'),
  rim: new Color('#FFF0D8'),
};

// ---------------------------------------------------------------- body plan

const BODY = { z0: -0.54, z1: 0.46 };
const HEAD_C = new Vector3(0, 1.1, 0.66);
const HEAD_R = new Vector3(0.265, 0.23, 0.225);
const TAIL_PTS = [
  new Vector3(0, 0.9, -0.42), new Vector3(0, 0.86, -0.62), new Vector3(0, 0.72, -0.88), new Vector3(0, 0.56, -1.12),
  new Vector3(0, 0.46, -1.38), new Vector3(0, 0.5, -1.62), new Vector3(0, 0.66, -1.78),
];
const TAIL_CURVE = new CatmullRomCurve3(TAIL_PTS, false, 'centripetal');
const TAIL_LEN = TAIL_CURVE.getLength();
const TAIL_BONES = 6;

function bodySection(v: number, s: Section): Section {
  const t = (1 - Math.cos(Math.PI * v)) / 2;
  const k = t < 0.5 ? 2.6 : 2.1;
  const env = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(2 * t - 1), k)), 1 / k);
  const chest = Math.exp(-((t - 0.78) ** 2) / 0.04);
  const hips = Math.exp(-((t - 0.2) ** 2) / 0.03);
  const waist = Math.exp(-((t - 0.48) ** 2) / 0.03);
  s.x = 0;
  s.z = mix(BODY.z0, BODY.z1, t);
  s.y = 0.8 + 0.02 * hips - 0.01 * t;
  s.w = (0.275 + 0.035 * chest + 0.05 * hips - 0.015 * waist) * env;
  s.up = (0.26 + 0.02 * hips) * env;
  s.down = (0.3 + 0.06 * chest - 0.01 * waist) * env;
  s.sq = 2.25;
  s.sqDown = 2.1;
  return s;
}

/** Head surface radius scale in a direction (unit-sphere coords): fluffy cheeks, a flatter crown. */
function headShape(lx: number, ly: number, lz: number): number {
  const cheek = 0.15 * Math.exp(-((ly + 0.25) ** 2) / 0.07) * lx * lx * smooth(-0.6, 0.3, lz);
  const crown = ly > 0.3 ? -0.04 * (ly - 0.3) * (ly - 0.3) : 0;
  const back = lz < 0 ? 0.04 * lz : 0;
  return 1 + cheek + crown + back;
}

function headPoint(dir: Vector3, out: Vector3): Vector3 {
  const d = dir.clone().normalize();
  const k = headShape(d.x, d.y, d.z);
  return out.set(HEAD_C.x + d.x * HEAD_R.x * k, HEAD_C.y + d.y * HEAD_R.y * k, HEAD_C.z + d.z * HEAD_R.z * k);
}

const EYE_R = 0.069;
function eyeFrame(side: number) {
  const dir = new Vector3(0.41 * side, 0.15, 0.89);
  const p = headPoint(dir, new Vector3());
  const e = 0.01;
  const a = headPoint(dir.clone().add(new Vector3(e, 0, 0)), new Vector3()).sub(p);
  const b = headPoint(dir.clone().add(new Vector3(0, e, 0)), new Vector3()).sub(p);
  const n = new Vector3().crossVectors(a, b).normalize();
  if (n.z < 0) n.negate();
  const fwd = n.clone().lerp(new Vector3(0.12 * side, 0.05, 1), 0.55).normalize();
  return { centre: p.clone().addScaledVector(n, -EYE_R * 0.55), fwd };
}
const EYES = [eyeFrame(1), eyeFrame(-1)];
/** Negative: the outer corner lifts a little. */
const EYE_SOFTEN = -0.14;
const PAD = [1, -1].map((side) => new Vector3(0.056 * side, 1.015, 0.845));
const PAD_R = new Vector3(0.068, 0.056, 0.058);
const CHIN = new Vector3(0, 0.96, 0.82);
const NOSE = new Vector3(0, 1.07, 0.895);
const MOUTH_C = new Vector3(0, 0.985, 0.835);
const EAR = [1, -1].map((side) => headPoint(new Vector3(0.74 * side, 0.62, -0.12), new Vector3()).add(new Vector3(-0.012 * side, -0.025, 0)));
const HEAD_POS = new Vector3(0, 0.98, 0.52);

// ---------------------------------------------------------------- bones

const B = {
  root: 0, pelvis: 1, chest: 2, neck: 3, head: 4,
  eyeL: 5, eyeR: 6, lidUL: 7, lidUR: 8, lidLL: 9, lidLR: 10, earL: 11, earR: 12, mouth: 13,
  upperFL: 14, lowerFL: 15, pawFL: 16, upperFR: 17, lowerFR: 18, pawFR: 19,
  thighHL: 20, shinHL: 21, metaHL: 22, pawHL: 23, thighHR: 24, shinHR: 25, metaHR: 26, pawHR: 27,
  tail0: 28,
} as const;

const FRONT = { hip: new Vector3(0.15, 0.7, 0.28), knee: new Vector3(0.16, 0.44, 0.22), ankle: new Vector3(0.16, 0.15, 0.28), toe: new Vector3(0.16, 0.06, 0.4) };
const HIND = { hip: new Vector3(0.15, 0.76, -0.38), knee: new Vector3(0.17, 0.5, -0.24), ankle: new Vector3(0.17, 0.27, -0.45), ball: new Vector3(0.17, 0.075, -0.37), toe: new Vector3(0.17, 0.05, -0.26) };
const sx = (v: Vector3, side: number) => new Vector3(v.x * side, v.y, v.z);

function tailPoint(f: number): Vector3 {
  return TAIL_CURVE.getPointAt(clamp(f, 0, 1), new Vector3());
}

function boneDefs(): BoneDef[] {
  const X = new Vector3(), Y = new Vector3(), Z = new Vector3();
  const eyeQ = EYES.map((e) => {
    frameFrom(e.fwd, eyeUp(e.centre, EYE_SOFTEN), X, Y, Z);
    return frameQuat(X, Y, Z);
  });
  const d: BoneDef[] = [
    { name: 'root', parent: -1, pos: new Vector3(0, 0.8, -0.05) },
    { name: 'pelvis', parent: B.root, pos: new Vector3(0, 0.82, -0.3) },
    { name: 'chest', parent: B.root, pos: new Vector3(0, 0.8, 0.18) },
    { name: 'neck', parent: B.chest, pos: new Vector3(0, 0.9, 0.4) },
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
    d.push({ name: `metaH${side}`, parent: up + 1, pos: sx(HIND.ankle, side) });
    d.push({ name: `pawH${side}`, parent: up + 2, pos: sx(HIND.ball, side) });
  }
  for (let k = 0; k < TAIL_BONES; k++) {
    d.push({ name: `tail${k}`, parent: k === 0 ? B.pelvis : B.tail0 + k - 1, pos: tailPoint(k / TAIL_BONES) });
  }
  return d;
}

// ---------------------------------------------------------------- geometry

function tint(info: VInfo, p: Vector3, amount: number): void {
  const n = noise3(p.x * 9, p.y * 9, p.z * 9) * 0.6 + noise3(p.x * 27 + 3, p.y * 27, p.z * 27) * 0.4;
  info.color.multiplyScalar(1 - amount + n * amount * 2);
}

/** Mid silver on top, a lavender-grey shade down the flanks, a cream belly. */
function coat(n: Vector3, out: Color): void {
  const back = smooth(0.25, 0.95, n.y);
  const flank = smooth(0.35, -0.25, n.y);
  const under = smooth(-0.3, -0.75, n.y);
  out.copy(COL.coat).lerp(COL.back, back * 0.6).lerp(COL.shade, flank * 0.7).lerp(COL.belly, under);
}

interface Res { body: [number, number]; head: [number, number]; leg: [number, number]; paw: [number, number]; toe: [number, number]; tail: [number, number]; eye: number; ear: [number, number]; muzzle: [number, number]; tuft: [number, number]; bib: [number, number] }
const RES: Record<'high' | 'low' | 'shell', Res> = {
  high: { body: [18, 13], head: [24, 15], leg: [10, 7], paw: [12, 6], toe: [4, 3], tail: [9, 16], eye: 12, ear: [14, 5], muzzle: [10, 6], tuft: [7, 5], bib: [17, 4] },
  low: { body: [14, 10], head: [16, 10], leg: [6, 4], paw: [7, 4], toe: [0, 0], tail: [6, 10], eye: 8, ear: [9, 3], muzzle: [6, 3], tuft: [5, 3], bib: [11, 3] },
  shell: { body: [12, 7], head: [10, 7], leg: [5, 3], paw: [0, 0], toe: [0, 0], tail: [5, 8], eye: 0, ear: [0, 0], muzzle: [0, 0], tuft: [0, 0], bib: [0, 0] },
};

function torsoWeights(i: VInfo, p: Vector3): void {
  const wp = 1 - smooth(-0.38, 0.0, p.z);
  const wc = smooth(-0.12, 0.24, p.z);
  const wn = smooth(0.28, 0.46, p.z) * smooth(0.75, 0.95, p.y);
  setWeights(i, B.pelvis, wp, B.root, Math.max(0, 1 - wp - wc), B.chest, wc * (1 - wn), B.neck, wc * wn);
}

function buildLeopard(res: Res): BufferGeometry {
  const b = new Builder();
  b.loft(res.body[0], res.body[1], bodySection, (_u, _v, p, n, i) => {
    coat(n, i.color);
    tint(i, p, 0.05);
    const under = smooth(-0.2, -0.8, n.y);
    i.pat = 1 - under * 0.85;
    i.cell = 4.6 + 2.4 * smooth(0.2, 0.5, p.z) + 1.4 * smooth(-0.3, -0.6, p.z);
    i.fur = 0.04 + 0.012 * under;
    torsoWeights(i, p);
  });
  // A thick ruff of a neck joining head and chest.
  b.tube(res.leg[0] + 2, Math.max(4, res.leg[1] - 2), [new Vector3(0, 0.78, 0.2), new Vector3(0, 0.86, 0.38), new Vector3(0, 0.98, 0.54), new Vector3(0, 1.06, 0.64)], (s, len) => capped(s, len, 0, 0.08, mix(0.2, 0.17, s / len)), (s, len, _u, p, i) => {
    const t = s / len;
    const under = smooth(0.0, -0.12, p.y - mix(0.78, 1.06, t) - 0.0);
    coat(new Vector3(0, p.y > mix(0.8, 1.06, t) ? 0.6 : -0.6, 0), i.color);
    i.color.lerp(COL.belly, under * 0.6);
    tint(i, p, 0.04);
    i.part = PART.head;
    i.pat = 0.8 * (1 - under);
    i.cell = 12;
    i.fur = 0.045;
    setWeights(i, B.chest, 1 - smooth(0.15, 0.55, t), B.neck, smooth(0.15, 0.55, t) * (1 - smooth(0.6, 0.95, t)), B.head, smooth(0.6, 0.95, t));
  }, new Vector3(1, 0, 0), 0.9);
  // Head.
  b.ellipsoid(res.head[0], res.head[1], HEAD_C, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), HEAD_R, (_u, _v, p, n, i) => {
    const d = p.clone().sub(HEAD_C);
    const lx = d.x / HEAD_R.x, ly = d.y / HEAD_R.y, lz = d.z / HEAD_R.z;
    coat(n, i.color);
    // Pale mask below the eyes, cheeks and throat.
    const low = smooth(0.05, -0.45, ly) * smooth(-0.4, 0.4, lz);
    i.color.lerp(COL.muzzle, low * 0.85);
    tint(i, p, 0.04);
    i.part = PART.head;
    i.pat = (1 - low) * smooth(-0.2, 0.25, ly + 0.25 * (1 - Math.abs(lx))) * 0.9;
    i.cell = 19;
    const eye = Math.min(p.distanceTo(EYES[0]!.centre), p.distanceTo(EYES[1]!.centre));
    i.fur = (0.024 + 0.02 * smooth(0.2, 0.9, Math.abs(lx)) * smooth(0.2, -0.5, ly)) * smooth(EYE_R * 1.1, EYE_R * 1.8, eye) * (1 - 0.6 * smooth(0.6, 0.95, lz));
    const wn = smooth(-0.4, -0.85, lz) * smooth(-0.1, -0.6, ly);
    setWeights(i, B.head, 1 - wn * 0.5, B.neck, wn * 0.5);
  }, headShape);
  if (res.muzzle[0] > 0) {
    // Whisker pads and a little chin.
    for (const c of [...PAD, CHIN]) {
      const chin = c === CHIN;
      b.ellipsoid(res.muzzle[0], res.muzzle[1], c, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), chin ? new Vector3(0.055, 0.04, 0.05) : PAD_R, (_u, _v, p, _n, i) => {
          i.color.copy(COL.muzzle);
          tint(i, p, 0.02);
          i.part = PART.head;
          i.fur = 0;
          setWeights(i, chin ? B.mouth : B.head, 1);
        });
    }
    // Pink nose, a rounded triangle with a darker underside.
    b.ellipsoid(res.muzzle[0], res.muzzle[1], NOSE, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0.25, 1).normalize(), new Vector3(0.036, 0.022, 0.024), (_u, _v, _p, n, i) => {
      i.color.copy(COL.nose).lerp(COL.noseDark, smooth(0.1, -0.6, n.y));
      i.part = PART.gloss;
      setWeights(i, B.head, 1);
    }, (_lx, ly) => 1 + 0.25 * ly);
    // An open mouth that grows when it is happy.
    b.ellipsoid(6, 4, MOUTH_C, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(0.05, 0.035, 0.04), (_u, _v, _p, n, i) => {
      i.color.copy(COL.mouth).lerp(COL.tongue, smooth(0.1, -0.6, n.y) * smooth(-0.2, 0.5, n.z));
      i.part = PART.gloss;
      setWeights(i, B.mouth, 1);
    });
  }
  // Legs: thick, with huge soft paws.
  const legs: [boolean, number, number[]][] = [
    [false, 1, [B.upperFL, B.lowerFL, B.pawFL]], [false, -1, [B.upperFR, B.lowerFR, B.pawFR]],
    [true, 1, [B.thighHL, B.shinHL, B.metaHL, B.pawHL]], [true, -1, [B.thighHR, B.shinHR, B.metaHR, B.pawHR]],
  ];
  for (const [hind, side, ids] of legs) {
    const J = hind ? [HIND.hip, HIND.knee, HIND.ankle, HIND.ball] : [FRONT.hip, FRONT.knee, FRONT.ankle];
    // Tops start deep inside the body and round off, so no cut end shows at the hip or elbow.
    const top = sx(J[0]!, side).add(new Vector3(-0.07 * side, 0.17, hind ? 0.06 : -0.02));
    const pts = [top, ...J.map((v) => sx(v, side))];
    const end = pts[pts.length - 1]!.clone();
    pts.push(end.clone().add(new Vector3(0, hind ? -0.035 : -0.065, hind ? 0.04 : 0.045)));
    const marks: number[] = [0];
    for (let k = 1; k < pts.length - 1; k++) marks.push(marks[k - 1]! + pts[k - 1]!.distanceTo(pts[k]!));
    const parent = hind ? B.pelvis : B.chest;
    const radius = (s: number, len: number) => {
      let r: number;
      if (hind) {
        const sK = marks[2]!, sA = marks[3]!;
        r = s < sK ? mix(0.165, 0.12, smooth(marks[1]! * 0.6, sK, s)) : s < sA ? mix(0.12, 0.096, smooth(sK, sA, s)) : 0.096;
      } else {
        const sE = marks[2]!;
        r = s < sE ? mix(0.15, 0.112, smooth(marks[1]! * 0.5, sE, s)) : mix(0.112, 0.104, smooth(sE, marks[3]!, s));
      }
      return capped(s, len, 0.15, 0.06, r);
    };
    b.tube(res.leg[0], res.leg[1], pts, radius, (s, _len, _u, p, i) => {
      coat(new Vector3(0, -0.1, 0), i.color);
      i.color.lerp(COL.belly, 0.3 * smooth(marks[2]!, marks[marks.length - 1]!, s));
      tint(i, p, 0.04);
      i.pat = 0.9;
      i.cell = 15;
      i.fur = 0.032;
      const ws: number[] = [parent, 1 - smooth(marks[1]! - 0.02, marks[1]! + 0.09, s)];
      let rem = 1 - ws[1]!;
      for (let k = 0; k < ids.length; k++) {
        const next = k + 2 < marks.length ? smooth(marks[k + 2]! - 0.04, marks[k + 2]! + 0.04, s) : 0;
        ws.push(ids[k]!, rem * (1 - next));
        rem *= next;
      }
      setWeights(i, ...ws);
    }, new Vector3(1, 0, 0));
    if (res.paw[0] > 0) {
      const c = end.clone().add(new Vector3(0, hind ? -0.012 : -0.075, hind ? 0.04 : 0.06));
      const r = hind ? new Vector3(0.1, 0.064, 0.125) : new Vector3(0.112, 0.075, 0.13);
      const paw = ids[ids.length - 1]!;
      b.ellipsoid(res.paw[0], res.paw[1], c, new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1), r, (_u, _v, p, n, i) => {
        coat(new Vector3(0, -0.2, 0), i.color);
        i.color.lerp(COL.belly, 0.45);
        tint(i, p, 0.04);
        // Pink pads underneath, for anyone who looks.
        const ang = Math.atan2(n.x, n.z);
        const toes = Math.abs(Math.cos(ang * 2)) > 0.6 && n.z > 0.2 ? 1 : 0;
        const pad = smooth(-0.6, -0.85, n.y) + toes * smooth(-0.3, -0.6, n.y);
        i.color.lerp(COL.pad, clamp(pad, 0, 1));
        i.part = PART.fur;
        i.pat = 0.35 * smooth(0.2, 0.8, n.y);
        i.cell = 18;
        i.fur = 0.02 * smooth(-0.3, 0.2, n.y);
        setWeights(i, paw, 1);
      }, (_lx, ly) => (ly < 0 ? 0.78 + 0.22 * (1 + ly) : 1));
      if (res.toe[0] > 0) {
        // Four soft toes round the front of each paw.
        for (let t = 0; t < 4; t++) {
          const a = (t / 3 - 0.5) * 1.35;
          const tc = c.clone().add(new Vector3(Math.sin(a) * r.x * 0.72, r.y * 0.05, Math.cos(a) * r.z * 0.8));
          const tX = new Vector3(), tY = new Vector3(), tZ = new Vector3();
          frameFrom(new Vector3(Math.sin(a), 0.1, Math.cos(a)), new Vector3(0, 1, 0), tX, tY, tZ);
          b.ellipsoid(res.toe[0], res.toe[1], tc, tX, tY, tZ, new Vector3(0.036, 0.042, 0.042), (_u, _v, p, n, i) => {
            coat(new Vector3(0, -0.2, 0), i.color);
            i.color.lerp(COL.belly, 0.5);
            tint(i, p, 0.04);
            i.color.lerp(COL.pad, smooth(-0.5, -0.85, n.y));
            i.part = PART.fur;
            i.fur = 0;
            setWeights(i, paw, 1);
          });
        }
      }
    }
  }
  // Tail: as long as the body and nearly as thick as a leg.
  b.tube(res.tail[0], res.tail[1], TAIL_PTS.map((p, k) => (k === 0 ? p.clone().add(new Vector3(0, -0.02, 0.1)) : p)), (s, len) => {
    const f = s / len;
    return capped(s, len, 0.04, 0.15, 0.078 + 0.062 * smooth(0.15, 0.8, f));
  }, (s, len, _u, p, i) => {
    const f = s / len;
    coat(new Vector3(0, 0.3, 0), i.color);
    tint(i, p, 0.05);
    i.part = PART.tail;
    i.face[0] = f;
    i.pat = 1;
    i.cell = 9;
    i.fur = 0.045 + 0.03 * smooth(0.3, 0.9, f);
    const segF = f * TAIL_BONES;
    const k = clamp(Math.floor(segF), 0, TAIL_BONES - 1);
    const fr = segF - k;
    const blendNext = k < TAIL_BONES - 1 ? smooth(0.6, 1.0, fr) * 0.5 : 0;
    const blendPrev = k > 0 ? smooth(0.4, 0.0, fr) * 0.5 : 0;
    const base = f < 0.05 ? smooth(0.05, 0.0, f) : 0;
    setWeights(i, B.tail0 + k, 1 - blendNext - blendPrev, B.tail0 + k + 1, blendNext, B.tail0 + k - 1, blendPrev, B.pelvis, base);
  }, new Vector3(1, 0, 0));
  if (res.tuft[0] > 0) {
    // Ruffs: soft tufts that break the outline at the cheeks and under the chin.
    const tuft = (at: Vector3, dir: Vector3, len: number, width: number, pale: number, bones: number[]) => {
      const X = new Vector3(), Y = new Vector3(), Z = new Vector3();
      frameFrom(dir, new Vector3(0, 1, 0.3), X, Y, Z);
      const c = at.clone().addScaledVector(Z, len * 0.22);
      b.ellipsoid(res.tuft[0], res.tuft[1], c, X, Y, Z, new Vector3(width, width * 0.6, len * 0.5), (_u, _v, p, n, i) => {
        coat(n, i.color);
        i.color.lerp(COL.muzzle, pale);
        tint(i, p, 0.05);
        i.part = PART.fur;
        i.pat = 0.25 * (1 - pale);
        i.cell = 19;
        i.fur = 0.03;
        setWeights(i, ...bones);
      });
    };
    for (const side of [1, -1]) {
      const cheek = [[0.92, -0.32, -0.05, 1.0, -0.15, -0.35, 0.13], [0.78, -0.55, 0.05, 0.8, -0.55, -0.2, 0.12], [0.86, -0.08, -0.25, 0.95, 0.12, -0.45, 0.11]] as const;
      for (const [x, y, z, dx, dy, dz, len] of cheek) {
        const at = headPoint(new Vector3(x * side, y, z), new Vector3()).add(new Vector3(-0.045 * side, 0, 0));
        tuft(at, new Vector3(dx * side, dy, dz).normalize(), len, 0.055, 0.7, [B.head, 1]);
      }
    }
  }
  if (res.bib[0] > 0) {
    // Chest ruff: a cream bib under the chin with a scalloped lower edge.
    const c = new Vector3(0, 0.82, 0.55);
    const X = new Vector3(1, 0, 0), Y = new Vector3(0, -0.25, 1).normalize(), Z = new Vector3().crossVectors(X, Y);
    b.ellipsoid(res.bib[0], res.bib[1], c, X, Y, Z, new Vector3(0.15, 0.06, 0.12), (_u, _v, p, n, i) => {
      i.color.copy(COL.belly).lerp(COL.muzzle, 0.5).lerp(COL.shade, 0.25 * smooth(0.3, 0.9, Math.abs(n.x)));
      tint(i, p, 0.05);
      i.part = PART.fur;
      i.fur = 0.035;
      const wn = smooth(0.74, 0.9, p.y);
      setWeights(i, B.chest, 1 - wn * 0.6, B.neck, wn * 0.6);
    }, (lx, _ly, lz) => {
      const ang = Math.atan2(lx, -lz);
      return 1 + 0.1 * Math.pow(Math.max(0, Math.cos(ang * 7)), 2) * smooth(0.1, -0.5, lz);
    });
  }
  if (res.eye > 0) {
    for (let k = 0; k < 2; k++) {
      const e = EYES[k]!;
      addEye(b, {
        centre: e.centre, fwd: e.fwd, radius: EYE_R, iris: COL.iris,
        eye: k === 0 ? B.eyeL : B.eyeR, lidUp: k === 0 ? B.lidUL : B.lidUR, lidLow: k === 0 ? B.lidLL : B.lidLR,
        head: B.head, lash: COL.lash, soften: EYE_SOFTEN, lidGap: 0.04, lashUp: 0.95, lashLow: 0, lashWidth: 0.1,
        lidColour: (p, out) => {
          // Match the face around the eye so the lids never read as bags.
          coat(new Vector3(0, 0.4, 0.6), out);
          out.lerp(COL.muzzle, smooth(EYES[0]!.centre.y + 0.01, EYES[0]!.centre.y - 0.05, p.y) * 0.6);
        },
      }, res.eye);
    }
  }
  if (res.ear[0] > 0) {
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? 1 : -1;
      const fwd = new Vector3(0.45 * side, 0.15, 0.88).normalize();
      const X = new Vector3(), Y = new Vector3(), Z = new Vector3();
      frameFrom(fwd, new Vector3(0.55 * side, 1, 0), X, Y, Z);
      const c = EAR[k]!.clone().addScaledVector(Y, 0.045);
      // Poles through the ear's thickness, so the rounded outline gets every segment.
      b.ellipsoid(res.ear[0], res.ear[1], c, X, Z, Y, new Vector3(0.06, 0.026, 0.058), (_u, _v, p, n, i) => {
        const front = smooth(0.0, 0.6, n.dot(Z));
        const local = p.clone().sub(c);
        const spot = Math.exp(-((local.dot(X) / 0.03) ** 2 + ((local.dot(Y) + 0.005) / 0.03) ** 2));
        i.color.copy(COL.earBack).lerp(COL.coat, spot * 0.5 * (1 - front)).lerp(COL.earIn, front);
        i.part = PART.fur;
        i.fur = 0.018 * front + 0.006;
        setWeights(i, k === 0 ? B.earL : B.earR, 1);
      }, (_lx, lz, ly) => (1 + 0.12 * Math.max(0, ly)) * (lz > 0 ? 1 - 0.55 * lz * lz * smooth(-0.8, 0.5, -ly + 0.3) : 1) * (ly < -0.4 ? 1 + (ly + 0.4) * 0.3 : 1));
    }
  }
  return b.build();
}

// ---------------------------------------------------------------- materials

const f3 = (v: Vector3) => `vec3( ${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)} )`;
const MARKS = /* glsl */`
  vec3 c = col;
  float ax = abs( p.x );
  // Two dark lines down the back of the neck.
  float nAA = fwidth( ax ) + 0.002;
  float nLine = 1.0 - smoothstep( 0.011, 0.011 + nAA, abs( ax - 0.05 - 0.04 * smoothstep( 0.62, 0.3, p.z ) ) );
  float nTop = smoothstep( 0.9, 0.98, p.y - 0.6 * ( p.z - 0.3 ) ) * smoothstep( 0.24, 0.32, p.z ) * ( 1.0 - smoothstep( 0.54, 0.6, p.z ) );
  float nBreak = smoothstep( 0.2, 0.45, abs( fract( p.z * 9.0 ) - 0.5 ) * 2.0 + 0.3 );
  c = mix( c, uInk, nLine * nTop * nBreak * 0.9 );
  // A little cat mouth: philtrum and two soft curves under the nose.
  float front = smoothstep( ${(PAD[0]!.z).toFixed(3)}, ${(PAD[0]!.z + 0.04).toFixed(3)}, p.z );
  float aa = fwidth( p.y ) * 1.2 + 0.0015;
  float yN = ${(NOSE.y - 0.018).toFixed(4)};
  float yM = ${(PAD[0]!.y - 0.012).toFixed(4)};
  float phil = ( 1.0 - smoothstep( 0.0028, 0.0028 + aa, ax ) ) * step( yM, p.y ) * step( p.y, yN );
  float arc = abs( length( vec2( ax - 0.027, p.y - yM - 0.004 ) ) - 0.027 );
  float curve = ( 1.0 - smoothstep( 0.0028, 0.0028 + aa, arc ) ) * step( p.y, yM + 0.004 ) * ( 1.0 - smoothstep( 0.05, 0.058, ax ) );
  c = mix( c, vec3( 0.36, 0.25, 0.26 ), max( phil, curve ) * front );
  // Whisker dots on the pads.
  vec2 wq = vec2( ( ax - 0.035 ) / 0.016, ( p.y - ${(PAD[0]!.y - 0.005).toFixed(4)} ) / 0.013 );
  vec2 wc = wq - floor( wq + 0.5 );
  float wd = step( 0.0, wq.x ) * step( wq.x, 3.0 ) * step( -0.5, wq.y ) * step( wq.y, 2.5 ) * step( length( wc ), 0.17 );
  c = mix( c, vec3( 0.55, 0.5, 0.5 ), wd * front * 0.7 );
  return c;
`;

const LOOK: LookSpec = {
  key: 'leopard',
  rim: COL.rim,
  ink: COL.ink,
  marks: MARKS,
  defines: '#define ROSETTES',
  iris: 0.45,
  pupil: 0.74,
  pupilColour: 'vec3( 0.02, 0.025, 0.03 )',
  rimStrength: 0.34,
  catch1: [-0.26, 0.25, 0.932],
  catch2: [0.2, -0.16, 0.966],
  catchEdge: [0.984, 0.991],
  catch2Strength: 0.75,
};

let materials: { skin: ReturnType<typeof createSkinMaterial>; shell: ReturnType<typeof createShellMaterial> } | null = null;
let assets: KindAssets | null = null;

function leopardAssets(): KindAssets {
  if (assets) return assets;
  materials = { skin: createSkinMaterial(LOOK), shell: createShellMaterial(LOOK) };
  const high = buildLeopard(RES.high);
  const low = buildLeopard(RES.low);
  const shell = shellGeometry(buildLeopard(RES.shell), SHELLS);
  assets = {
    bones: boneDefs(),
    geometry: { high, low },
    shell: { high: shell, low: null },
    material: materials.skin,
    shellMaterial: materials.shell,
    triangles: { high: triangleCount(high) + triangleCount(shell), low: triangleCount(low) },
  };
  return assets;
}

// ---------------------------------------------------------------- pose channels

let n = 0;
const C = {
  RY: n++, RZ: n++, RP: n++, RR: n++, PP: n++, CP: n++, NP: n++, HP: n++, HY: n++, HR: n++,
  LEG: n, LEGW: 7,
  TP: (n += 28), TY: n + 1, TC: n + 2, TS: n + 3, EAR: n + 4, EARF: n + 5, LU: n + 6, LL: n + 7, MOUTH: n + 8, SQV: n + 9,
  N: n + 10,
};
/** Per leg (FL, FR, HL, HR): ground z offset, lift, air weight, air z, air y (from the hip), paw flex, meta flex. */
const L_Z = 0, L_Y = 1, L_A = 2, L_AZ = 3, L_AY = 4, L_PAW = 5, L_META = 6;
const legCh = (leg: number, k: number) => C.LEG + leg * C.LEGW + k;

/** Stride lengths (metres per cycle) by gait. */
export function leopardStride(speed: number): { walk: number; trot: number; gallop: number } {
  return { walk: 0.8 + 0.12 * speed, trot: 0.9 + 0.14 * speed, gallop: 1.3 + 0.3 * speed };
}

const POUNCE_TIME = 0.45;

// ---------------------------------------------------------------- the rig

class Leopard implements FriendModel {
  readonly object;
  readonly triangles: Readonly<Record<Tier, number>>;
  private readonly body: FriendBody;
  private readonly legs: Leg[];
  private readonly P = new Float32Array(C.N);
  private readonly T = new Float32Array(C.N);
  private readonly blink: Blinker;
  private readonly gaze: Gaze;
  private readonly inertia = new Inertia();
  private readonly tailYaw: Spring[] = [];
  private readonly tailPitch: Spring[] = [];
  private readonly earL = new Spring(18, 0.3);
  private readonly earR = new Spring(18, 0.3);
  private readonly lean = new Spring(7, 0.7);
  private readonly landSq = new Spring(15, 0.4);
  private readonly seed: number;
  private time = 0;
  private phase = 0;
  private stillFor = 0;
  private wStand = 1;
  private wWalk = 0;
  private wTrot = 0;
  private wGallop = 0;
  private wLie = 0;
  private wAir = 0;
  private wProwl = 0;
  private sincePounce = 99;
  private lastMode: FriendState['mode'] = 'idle';
  private airborne = false;
  private lastYaw = 0;
  private yawRate = 0;
  private haveYaw = false;
  private flickIn = 1.5;
  private flickT = -1;
  private flickSide = 1;
  private nFlick = 0;
  private readonly m1 = new Matrix4();
  private readonly m2 = new Matrix4();
  private readonly v1 = new Vector3();
  private readonly v2 = new Vector3();
  private readonly v3 = new Vector3();
  private readonly q1 = new Quaternion();
  private readonly foot: FootSample = { z: 0, y: 0, contact: 0 };

  constructor(friend: FriendState, tier: Tier) {
    const a = leopardAssets();
    this.body = new FriendBody(a, tier, `leopard${friend.id}`);
    this.object = this.body.object;
    this.triangles = a.triangles;
    this.seed = friend.id * 31 + friend.variant * 7 + 3;
    this.blink = new Blinker(this.seed);
    this.gaze = new Gaze(this.seed, { yaw: 1.0, up: 0.6, down: 0.4, eyeYaw: 0.35, eyePitch: 0.22 });
    for (let k = 0; k < TAIL_BONES; k++) {
      this.tailYaw.push(new Spring(13 - 1.3 * k, 0.32));
      this.tailPitch.push(new Spring(13 - 1.3 * k, 0.36));
    }
    const fj = (side: number) => [FRONT.hip, FRONT.knee, FRONT.ankle, FRONT.toe].map((v) => sx(v, side));
    const hj = (side: number) => [HIND.hip, HIND.knee, HIND.ankle, HIND.ball, HIND.toe].map((v) => sx(v, side));
    this.legs = [
      new Leg(this.body, [B.upperFL, B.lowerFL, B.pawFL], fj(1), false),
      new Leg(this.body, [B.upperFR, B.lowerFR, B.pawFR], fj(-1), false),
      new Leg(this.body, [B.thighHL, B.shinHL, B.metaHL, B.pawHL], hj(1), true),
      new Leg(this.body, [B.thighHR, B.shinHR, B.metaHR, B.pawHR], hj(-1), true),
    ];
    this.phase = rand01(this.seed, 99);
  }

  update(f: FriendState, frame: FrameContext): void {
    const dt = clamp(Number.isFinite(frame.dt) ? frame.dt : 0, 0, 0.1);
    this.time += dt;
    const body = this.body;
    body.place(f, frame);

    // ---- read the state
    const hs = Math.hypot(f.vel.x, f.vel.z);
    const above = heightAboveGround(f, frame);
    const pouncing = f.mode === 'pounce';
    if (this.lastMode === 'pounce' && !pouncing) this.sincePounce = 0;
    this.lastMode = f.mode;
    if (dt > 0) this.sincePounce += dt;
    const air = !pouncing && above > 0.15;
    if (this.airborne && !air && dt > 0) this.landSq.v -= clamp(-f.vel.y * 0.1 + 0.5, 0.3, 2);
    this.airborne = air;
    if (dt > 0) {
      if (this.haveYaw) {
        const d = Math.atan2(Math.sin(f.yaw - this.lastYaw), Math.cos(f.yaw - this.lastYaw));
        this.yawRate = damp(this.yawRate, clamp(d / dt, -6, 6), 8, dt);
      }
      this.lastYaw = f.yaw;
      this.haveYaw = true;
    }
    const v = air || pouncing ? 0 : hs;
    if (v < 0.12 && !air && !pouncing) this.stillFor += dt;
    else this.stillFor = 0;
    const lying = f.mode === 'idle' && this.stillFor > 1.2;

    // ---- weights and phase
    const rate = 6;
    const moving = smooth(0.08, 0.5, v);
    const tWalk = moving * (1 - smooth(2.2, 3.2, v));
    const tTrot = smooth(2.2, 3.2, v) * (1 - smooth(5, 6.5, v));
    const tGallop = smooth(5, 6.5, v);
    this.wWalk = damp(this.wWalk, tWalk, rate, dt);
    this.wTrot = damp(this.wTrot, tTrot, rate, dt);
    this.wGallop = damp(this.wGallop, tGallop, rate, dt);
    this.wStand = damp(this.wStand, 1 - moving, rate, dt);
    this.wLie = damp(this.wLie, lying ? 1 : 0, lying ? 2.2 : 8, dt);
    this.wProwl = damp(this.wProwl, f.mode === 'idle' ? 1 : 0, 3, dt);
    this.wAir = damp(this.wAir, air ? 1 : 0, air ? 10 : 14, dt);
    const st = leopardStride(v);
    const gsum = this.wWalk + this.wTrot + this.wGallop + 1e-6;
    const stride = (st.walk * this.wWalk + st.trot * this.wTrot + st.gallop * this.wGallop) / gsum;
    if (!air && !pouncing) this.phase = (this.phase + (v * dt) / Math.max(stride, 0.3)) % 1;

    // ---- base pose
    const P = this.P.fill(0);
    const T = this.T;
    const wsum = this.wStand + this.wWalk + this.wTrot + this.wGallop + 1e-6;
    this.standPose(T.fill(0));
    poseAdd(P, T, this.wStand / wsum);
    if (this.wWalk > 1e-3) { this.gaitPose(T.fill(0), 'walk', st.walk, v); poseAdd(P, T, this.wWalk / wsum); }
    if (this.wTrot > 1e-3) { this.gaitPose(T.fill(0), 'trot', st.trot, v); poseAdd(P, T, this.wTrot / wsum); }
    if (this.wGallop > 1e-3) { this.gaitPose(T.fill(0), 'gallop', st.gallop, v); poseAdd(P, T, this.wGallop / wsum); }
    if (this.wLie > 1e-3) { this.liePose(T.fill(0)); poseLerp(P, T, smooth(0, 1, this.wLie)); }
    if (this.wAir > 1e-3) { this.leapPose(T.fill(0), 0.5, f, hs); poseLerp(P, T, this.wAir); }
    if (pouncing) { this.leapPose(T.fill(0), clamp(f.modeTime / POUNCE_TIME, 0, 1), f, hs); poseLerp(P, T, smooth(0, 0.04, f.modeTime)); }

    // Landing from a pounce: the front legs take it and the chest dips.
    const tl = this.sincePounce;
    if (tl < 0.45) {
      const k = Math.sin(Math.PI * clamp(tl / 0.45, 0, 1)) * (1 - tl / 0.45 * 0.3);
      P[C.RY]! -= 0.12 * k;
      P[C.CP]! += 0.22 * k;
      P[C.PP]! += -0.1 * k;
      P[C.HP]! -= 0.15 * k;
      P[legCh(2, L_Z)]! += 0.12 * k;
      P[legCh(3, L_Z)]! += 0.12 * k;
      P[C.TP]! += 0.4 * k;
    }

    // ---- bop: a somersault in the direction it was pushed. Bounce: a deep squash.
    const tb = f.sinceBop;
    const bounced = f.bopDir.y < -0.5;
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    const bz = f.bopDir.x * s + f.bopDir.z * c;
    let flip = 0;
    let happy = 0;
    if (tb >= 0 && tb < 1.8) {
      happy = 1 - smooth(1.2, 1.8, tb);
      if (!bounced) {
        const crouch = smooth(0, 0.08, tb) * (1 - smooth(0.08, 0.16, tb));
        const hopT = (tb - 0.12) / 0.66;
        const hop = hopT > 0 && hopT < 1 ? Math.sin(Math.PI * hopT) : 0;
        P[C.RY]! += -0.12 * crouch + 0.95 * hop;
        const ft = clamp((tb - 0.14) / 0.6, 0, 1);
        flip = (bz < 0 ? -1 : 1) * Math.PI * 2 * (ft * ft * (3 - 2 * ft));
        const tuck = smooth(0.1, 0.22, tb) * (1 - smooth(0.66, 0.8, tb));
        for (let k = 0; k < 4; k++) {
          const front = k < 2;
          P[legCh(k, L_A)] = Math.max(P[legCh(k, L_A)]!, tuck);
          P[legCh(k, L_AZ)] = mix(P[legCh(k, L_AZ)]!, front ? 0.16 : -0.02, tuck);
          P[legCh(k, L_AY)] = mix(P[legCh(k, L_AY)]!, front ? -0.3 : -0.36, tuck);
          P[legCh(k, L_PAW)] = mix(P[legCh(k, L_PAW)]!, front ? -1.0 : 0.6, tuck);
          P[legCh(k, L_META)] = mix(P[legCh(k, L_META)]!, 0.9, tuck);
        }
        P[C.PP]! += -0.35 * tuck;
        P[C.CP]! += 0.3 * tuck;
        P[C.NP]! += 0.3 * tuck;
        P[C.TC]! += 0.55 * tuck;
        P[C.EAR]! += -0.3 * hop;
        // Landing after the flip.
        const land = tb > 0.78 ? Math.sin(Math.PI * clamp((tb - 0.78) / 0.3, 0, 1)) : 0;
        P[C.RY]! -= 0.08 * land;
        P[C.CP]! += 0.12 * land;
      } else {
        P[C.EARF]! += 0.6 * (1 - smooth(0.1, 0.8, tb));
        P[C.LU] = mix(P[C.LU]!, 0.95, smooth(0, 0.04, tb) * (1 - smooth(0.25, 0.5, tb)));
        P[C.TP]! += 0.4 * (1 - smooth(0.0, 0.5, tb));
      }
      P[C.LL] = mix(P[C.LL]!, 0.85, happy);
      P[C.LU] = mix(P[C.LU]!, bounced ? P[C.LU]! : 0.48, happy);
      P[C.MOUTH] = Math.max(P[C.MOUTH]!, smooth(0, 0.06, tb) * (1 - smooth(1.0, 1.5, tb)));
    }

    // ---- gaze
    const headRig = this.v1.set(0, 1.15 + P[C.RY]!, 0.7);
    const target = body.toRig(this.v2.set(frame.pose.pos.x, frame.pose.pos.y + 1.0, frame.pose.pos.z), this.v2);
    const flipping = Math.abs(flip) > 0.01;
    this.gaze.update(target, headRig, (f.mode === 'idle' ? 0.75 : 1) * (1 - 0.5 * this.wGallop) * (pouncing || flipping ? 0 : 1), dt);
    const blink = this.blink.update(dt);
    const g = this.gaze;

    // ---- apply: root, spine, head, face
    body.bones[B.root]!.position.set(0, 0.8 + P[C.RY]!, -0.05 + P[C.RZ]!);
    const lean = this.lean.step(clamp(-this.yawRate * v * 0.025, -0.3, 0.3), dt);
    body.rot(B.root, P[C.RP]!, 0, P[C.RR]! + lean);
    if (flipping) body.bones[B.root]!.quaternion.premultiply(this.q1.setFromAxisAngle(AXIS_X, flip));
    body.rot(B.pelvis, P[C.PP]!, 0, 0);
    body.rot(B.chest, P[C.CP]!, 0, 0);
    body.rot(B.neck, P[C.NP]! - g.headPitch.x * 0.4, g.headYaw.x * 0.4 + P[C.HY]! * 0.4, 0);
    body.rot(B.head, P[C.HP]! - g.headPitch.x * 0.6, g.headYaw.x * 0.6 + P[C.HY]! * 0.6, P[C.HR]! - g.headYaw.x * 0.15);
    body.rot(B.eyeL, -g.eyePitch.x, g.eyeYaw.x, 0);
    body.rot(B.eyeR, -g.eyePitch.x, g.eyeYaw.x, 0);
    const lu = clamp(Math.max(P[C.LU]!, blink), 0, 1), ll = clamp(P[C.LL]!, 0, 1);
    const upA = lu * 1.38 - g.eyePitch.x * 0.35, lowA = -ll * 0.62;
    body.rot(B.lidUL, upA, 0, 0);
    body.rot(B.lidUR, upA, 0, 0);
    body.rot(B.lidLL, lowA, 0, 0);
    body.rot(B.lidLR, lowA, 0, 0);
    const mouth = clamp(P[C.MOUTH]!, 0, 1);
    const mb = body.bones[B.mouth]!;
    mb.scale.setScalar(0.35 + 0.65 * mouth);
    mb.position.copy(MOUTH_C).sub(HEAD_POS);
    mb.position.z += -0.03 + 0.05 * mouth;
    mb.position.y -= 0.018 * mouth;

    // ---- squash
    const sq = body.squash.matrix.identity();
    let vert = 1 + this.landSq.step(0, dt) * 0.22 + P[C.SQV]!;
    if (tb >= 0 && tb < 1.2) {
      const e = smooth(0, 0.035, tb);
      if (bounced) {
        vert *= 1 - 0.4 * e * Math.exp(-5.5 * tb) * Math.cos(13 * tb);
      } else {
        const d = this.v3.set(f.bopDir.x * c - f.bopDir.z * s, f.bopDir.y * 0.3, f.bopDir.x * s + f.bopDir.z * c);
        if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
        d.normalize();
        squashAlong(sq, d, 1 - 0.26 * e * Math.exp(-7 * tb) * Math.cos(15 * tb), this.v1.set(0, 0.75 + P[C.RY]!, 0), this.m2);
        const land = tb > 0.78 ? Math.exp(-8 * (tb - 0.78)) * Math.sin(Math.PI * clamp((tb - 0.78) / 0.12, 0, 1)) : 0;
        vert *= 1 - 0.16 * land;
        // Stretch up through the take-off.
        vert *= 1 + 0.1 * smooth(0.1, 0.16, tb) * (1 - smooth(0.2, 0.36, tb));
      }
    }
    if (pouncing) {
      const t = f.modeTime;
      vert *= 1 - 0.18 * Math.exp(-((t - 0.02) ** 2) / 0.0012) + 0.06 * smooth(0.04, 0.1, t) * (1 - smooth(0.25, 0.4, t));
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
      this.v1.copy(leg.rest);
      this.v1.z += P[legCh(k, L_Z)]!;
      this.v1.y += P[legCh(k, L_Y)]!;
      leg.toLocal(this.v1, this.v2);
      const aw = clamp(P[legCh(k, L_A)]!, 0, 1);
      if (aw > 0) {
        this.v3.set(this.v2.x, leg.hipY + P[legCh(k, L_AY)]!, leg.hipZ + P[legCh(k, L_AZ)]!);
        this.v2.lerp(this.v3, aw);
      }
      leg.solve(this.v2, leg.groundAngle() * (1 - aw), P[legCh(k, L_META)]!, P[legCh(k, L_PAW)]!);
    }

    // ---- follow-through: tail and ears
    body.bones[B.pelvis]!.getWorldPosition(this.v1);
    const acc = this.inertia.update(this.v1, f.yaw, dt);
    this.updateFlick(dt, lying || this.wLie > 0.5);
    const flick = this.flickT >= 0 ? Math.sin(Math.PI * clamp(this.flickT / 0.5, 0, 1)) * this.flickSide : 0;
    for (let k = 0; k < TAIL_BONES; k++) {
      const w = (k + 1) / TAIL_BONES;
      const ys = this.tailYaw[k]!, ps = this.tailPitch[k]!;
      ys.kick(acc.x * 0.018 * w * dt, dt);
      ps.kick(-acc.y * 0.01 * w * dt + acc.z * 0.006 * w * dt, dt);
      const sway = P[C.TS]! * Math.sin(this.time * 1.7 - k * 0.6 + this.seed);
      const yawT = (k === 0 ? P[C.TY]! : P[C.TY]! * 0.5) + sway * w - this.yawRate * 0.05 * w + flick * 0.5 * smooth(2, 5, k);
      const pitT = (k === 0 ? P[C.TP]! : 0) + P[C.TC]! * (k / (TAIL_BONES - 1)) * 1.2 + (flipping ? 0.15 : 0);
      const ty = clamp(ys.step(yawT, dt), -1.2, 1.2);
      const tp = clamp(ps.step(pitT, dt), -1.2, 1.2);
      body.rot(B.tail0 + k, tp, ty, 0);
    }
    this.earL.kick(-acc.y * 0.015 * dt, dt);
    this.earR.kick(-acc.y * 0.015 * dt, dt);
    const eL = this.earL.step(P[C.EARF]!, dt), eR = this.earR.step(P[C.EARF]!, dt);
    body.rot(B.earL, P[C.EAR]!, 0, -clamp(eL, -0.4, 1));
    body.rot(B.earR, P[C.EAR]!, 0, clamp(eR, -0.4, 1));
  }

  private updateFlick(dt: number, lying: boolean): void {
    if (!(dt > 0)) return;
    if (this.flickT >= 0) {
      this.flickT += dt;
      if (this.flickT > 0.5) this.flickT = -1;
      return;
    }
    this.flickIn -= dt * (lying ? 1 : 0.4);
    if (this.flickIn <= 0) {
      this.nFlick++;
      this.flickT = 0;
      this.flickSide = rand01(this.seed, this.nFlick) > 0.5 ? 1 : -1;
      this.flickIn = 1.2 + 2.8 * rand01(this.seed, this.nFlick + 50);
    }
  }

  // ---------------------------------------------------------------- layers

  private standPose(o: Float32Array): void {
    const br = Math.sin(this.time * 2 * Math.PI * 0.32 + this.seed);
    o[C.RY] = 0.004 * br;
    o[C.CP] = 0.012 * br;
    o[C.HP] = -0.02;
    o[C.TP] = -0.25;
    o[C.TC] = 0.18;
    o[C.TS] = 0.12;
    o[C.LU] = 0.12;
    o[C.LL] = 0.05;
  }

  private gaitPose(o: Float32Array, kind: 'walk' | 'trot' | 'gallop', stride: number, v: number): void {
    const gait = GAIT[kind];
    const ph = this.phase;
    const tau = Math.PI * 2;
    const sweep = Math.min(gait.duty * stride, kind === 'gallop' ? 0.85 : 0.6);
    const lift = kind === 'walk' ? 0.08 : kind === 'trot' ? 0.13 : 0.2;
    const flex = kind === 'gallop' ? Math.cos(tau * (ph - 0.88)) : 0;
    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      footCycle(ph + gait.offsets[k]!, gait.duty, sweep, lift, this.foot);
      let z = this.foot.z, y = this.foot.y;
      if (kind === 'gallop' && !this.foot.contact) {
        // Full stretch in the extended flight, legs gathered under in the other.
        const ext = Math.pow(Math.max(0, -flex), 1.3), gat = Math.pow(Math.max(0, flex), 1.3);
        z += (front ? 0.42 : -0.42) * ext + (front ? -0.08 : 0.16) * gat;
        y += 0.2 * ext + 0.08 * gat;
      }
      o[legCh(k, L_Z)] = z;
      o[legCh(k, L_Y)] = y;
      const swing = this.foot.contact ? 0 : Math.sin(Math.PI * clamp(this.foot.y / lift, 0, 1));
      o[legCh(k, L_PAW)] = front ? -0.9 * swing : 0.5 * swing;
      o[legCh(k, L_META)] = front ? 0 : 0.5 * swing;
    }
    if (kind === 'walk') {
      const prowl = this.wProwl;
      o[C.RY] = -0.015 * Math.cos(2 * tau * ph) - 0.11 * prowl;
      o[C.RR] = 0.03 * Math.sin(tau * ph);
      o[C.CP] = 0.08 * prowl;
      o[C.NP] = 0.1 * prowl;
      o[C.HP] = 0.06 * prowl + 0.03 * Math.cos(2 * tau * ph);
      o[C.HY] = 0.06 * Math.sin(tau * ph);
      o[C.TP] = mix(-0.15, 0.05, prowl);
      o[C.TY] = 0.18 * Math.sin(tau * ph - 1);
      o[C.TC] = mix(0.12, 0.3, prowl);
      o[C.LU] = 0.12;
    } else if (kind === 'trot') {
      o[C.RY] = -0.03 * Math.cos(2 * tau * (ph - 0.23));
      o[C.RR] = 0.02 * Math.sin(tau * ph);
      o[C.HP] = 0.04 * Math.cos(2 * tau * (ph - 0.33));
      o[C.TP] = 0.05;
      o[C.TC] = 0.12;
      o[C.TY] = 0.1 * Math.sin(tau * ph);
      o[C.LU] = 0.1;
    } else {
      o[C.RY] = 0.1 * Math.cos(2 * tau * (ph - 0.38)) + 0.03;
      o[C.RP] = -0.13 * Math.sin(tau * (ph + 0.05));
      // The gather (flex < 0) rounds the back harder than the stretch extends it.
      const spine = flex < 0 ? flex * 1.4 : flex;
      o[C.PP] = -0.4 * spine;
      o[C.CP] = 0.36 * spine;
      o[C.NP] = -0.12 * flex;
      o[C.HP] = 0.13 * Math.sin(tau * (ph + 0.05)) + 0.12 * flex - 0.05;
      o[C.TP] = 0.25 + 0.12 * Math.sin(tau * (ph - 0.1));
      o[C.TC] = 0.08;
      o[C.EAR] = -0.35;
      o[C.LU] = 0.05;
      o[C.MOUTH] = 0.25 * smooth(10, 16, v);
    }
  }

  private liePose(o: Float32Array): void {
    const br = Math.sin(this.time * 2 * Math.PI * 0.25 + this.seed);
    o[C.RY] = -0.42 + 0.005 * br;
    o[C.RP] = -0.04;
    o[C.RR] = 0.0;
    o[C.PP] = 0.06;
    o[C.CP] = -0.06 + 0.012 * br;
    o[C.NP] = -0.12;
    o[C.HP] = 0.02;
    o[C.HY] = 0.15 * Math.sin(this.time * 0.19 + this.seed);
    // Sphinx: forearms flat out in front, hind legs folded under the hips.
    for (let k = 0; k < 2; k++) {
      o[legCh(k, L_Z)] = 0.32;
      o[legCh(k, L_Y)] = -0.02;
      o[legCh(k, L_PAW)] = 0.15;
    }
    for (let k = 2; k < 4; k++) {
      o[legCh(k, L_Z)] = 0.3;
      o[legCh(k, L_Y)] = 0.0;
      o[legCh(k, L_META)] = 1.15;
      o[legCh(k, L_PAW)] = -0.1;
    }
    // Tail lies along the ground and curls round to one side.
    o[C.TP] = -0.12;
    o[C.TY] = 0.75;
    o[C.TC] = 0.02;
    o[C.TS] = 0.05;
    o[C.LU] = 0.35;
    o[C.LL] = 0.1;
    o[C.SQV] = -0.01 * br;
  }

  /** Leap through the air; t 0..1 from take-off to landing. */
  private leapPose(o: Float32Array, t: number, f: FriendState, hs: number): void {
    const launch = 1 - smooth(0.0, 0.25, t);
    const reach = smooth(0.0, 0.2, t) * (1 - smooth(0.65, 0.95, t));
    const land = smooth(0.6, 0.95, t);
    const climb = Math.atan2(f.vel.y, Math.max(hs, 1));
    o[C.RP] = clamp(-climb * 0.45, -0.35, 0.35) - 0.18 * launch + 0.2 * land;
    o[C.RY] = 0.04 * reach;
    o[C.PP] = 0.18 * reach - 0.2 * land;
    o[C.CP] = -0.18 * reach + 0.08 * land;
    o[C.NP] = -0.1 * reach;
    o[C.HP] = 0.1 * reach - 0.12 * land;
    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      const side = k % 2 === 0 ? 1 : -1;
      o[legCh(k, L_A)] = 1;
      if (front) {
        // Paws reach out ahead, then come down to meet the ground.
        o[legCh(k, L_AZ)] = mix(0.42, 0.28, land) + 0.03 * side * reach;
        o[legCh(k, L_AY)] = mix(-0.2, -0.48, land) + 0.1 * launch;
        o[legCh(k, L_PAW)] = mix(-0.4, 0.2, land);
      } else {
        o[legCh(k, L_AZ)] = mix(-0.4, 0.12, land);
        o[legCh(k, L_AY)] = mix(-0.42, -0.5, land) + 0.1 * reach;
        o[legCh(k, L_META)] = mix(0.9, 0.3, land);
        o[legCh(k, L_PAW)] = 0.5;
      }
    }
    o[C.TP] = 0.2 + 0.25 * reach;
    o[C.TC] = 0.25 * land;
    o[C.EAR] = 0.15;
    o[C.LU] = 0.0;
    o[C.LL] = 0.0;
    o[C.MOUTH] = 0.5 * reach;
  }
}

export const createLeopard: FriendModelFactory = (friend, tier) => new Leopard(friend, tier);

/** Builds the shared geometry and materials ahead of time (title warm-up). */
export function prepareLeopards(): void {
  leopardAssets();
}

