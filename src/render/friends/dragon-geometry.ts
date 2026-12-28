import { BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute, Uint16BufferAttribute, Vector3 } from 'three';

/**
 * Dragon body plan, bind pose, metres. Origin on the ground under the belly (FriendState.pos), facing +Z,
 * its left is +X. The bind pose stands on four stubby legs with the wings spread flat, so the membrane
 * can be laid out in its plane; every other pose comes from the bones.
 */
export const DB = {
  root: 0, squash: 1, hips: 2, belly: 3, chest: 4, neck1: 5, neck2: 6, head: 7, jaw: 8, earL: 9, earR: 10,
  tail1: 11, tail2: 12, tail3: 13, tail4: 14,
  wingUpL: 15, wingForeL: 16, fingerAL: 17, fingerBL: 18, fingerCL: 19,
  wingUpR: 20, wingForeR: 21, fingerAR: 22, fingerBR: 23, fingerCR: 24,
  armL: 25, pawL: 26, armR: 27, pawR: 28, thighL: 29, footL: 30, thighR: 31, footR: 32,
  puffL: 33, puffR: 34,
  /** Carries per-dragon data (palette and face) to the shader; outside the scene graph. */
  data0: 35,
} as const;
export const DRAGON_BONES = 36;

export const DRAGON_PARENT: readonly number[] = [
  -1, 0, 1, 2, 2, 4, 5, 6, 7, 7, 7,
  2, 11, 12, 13,
  4, 15, 16, 16, 16,
  4, 20, 21, 21, 21,
  4, 25, 4, 27, 2, 29, 2, 31,
  7, 7, -1,
];

/** Spine of the body loft, tail tip to the back of the head. */
const SPINE = [
  new Vector3(0, 0.74, -3.3),
  new Vector3(0, 0.5, -2.76),
  new Vector3(0, 0.44, -2.16),
  new Vector3(0, 0.58, -1.6),
  new Vector3(0, 0.83, -1.1),
  new Vector3(0, 1.02, -0.6),
  new Vector3(0, 1.1, -0.05),
  new Vector3(0, 1.2, 0.45),
  new Vector3(0, 1.5, 0.9),
  new Vector3(0, 1.88, 1.1),
  new Vector3(0, 2.24, 1.22),
];
const KMAX = SPINE.length - 1;
/** Half width, top and bottom of the body section at each spine key. */
const SEC_W = [0.05, 0.11, 0.16, 0.24, 0.42, 0.7, 0.8, 0.7, 0.46, 0.34, 0.3];
const SEC_T = [0.05, 0.1, 0.15, 0.22, 0.37, 0.57, 0.61, 0.57, 0.42, 0.33, 0.3];
const SEC_B = [0.05, 0.11, 0.16, 0.24, 0.42, 0.63, 0.7, 0.62, 0.45, 0.35, 0.3];

/** Head ellipsoid centre and half extents. */
export const HEAD_C = new Vector3(0, 2.47, 1.36);
/** Height of the mouth line under the head centre. */
const PALATE = HEAD_C.y - 0.2;

const WING = {
  S: new Vector3(0.42, 1.6, 0.25),
  E: new Vector3(1.2, 1.85, 0.5),
  W: new Vector3(2.0, 1.95, 0.12),
  F1: new Vector3(3.35, 2.08, -0.38),
  F2: new Vector3(2.95, 1.92, -1.12),
  F3: new Vector3(2.15, 1.72, -1.42),
  H: new Vector3(0.5, 1.36, -0.95),
};

/** Bind positions, left side (the right mirrors x). */
export const DJ = {
  squash: new Vector3(0, 0.95, -0.2),
  hips: SPINE[5]!.clone(),
  belly: new Vector3(0, 1.05, -0.05),
  chest: SPINE[7]!.clone(),
  neck1: SPINE[8]!.clone(),
  neck2: SPINE[9]!.clone(),
  head: SPINE[10]!.clone(),
  jaw: new Vector3(0, HEAD_C.y - 0.17, HEAD_C.z - 0.1),
  ear: new Vector3(0.36, HEAD_C.y + 0.16, HEAD_C.z - 0.14),
  tail1: SPINE[4]!.clone(),
  tail2: SPINE[3]!.clone(),
  tail3: SPINE[2]!.clone(),
  tail4: SPINE[1]!.clone(),
  shoulder: WING.S.clone(),
  elbow: WING.E.clone(),
  wrist: WING.W.clone(),
  arm: new Vector3(0.4, 0.95, 0.5),
  paw: new Vector3(0.47, 0.38, 0.66),
  thigh: new Vector3(0.48, 0.95, -0.62),
  foot: new Vector3(0.57, 0.5, -0.48),
  /** Set from the muzzle once the head shape is defined. */
  nostril: new Vector3(),
};

export function dragonBindPosition(i: number): Vector3 {
  const m = (v: Vector3, s: number) => new Vector3(v.x * s, v.y, v.z);
  switch (i) {
    case DB.root: return new Vector3();
    case DB.squash: return DJ.squash.clone();
    case DB.hips: return DJ.hips.clone();
    case DB.belly: return DJ.belly.clone();
    case DB.chest: return DJ.chest.clone();
    case DB.neck1: return DJ.neck1.clone();
    case DB.neck2: return DJ.neck2.clone();
    case DB.head: return DJ.head.clone();
    case DB.jaw: return DJ.jaw.clone();
    case DB.earL: return DJ.ear.clone();
    case DB.earR: return m(DJ.ear, -1);
    case DB.tail1: return DJ.tail1.clone();
    case DB.tail2: return DJ.tail2.clone();
    case DB.tail3: return DJ.tail3.clone();
    case DB.tail4: return DJ.tail4.clone();
    case DB.wingUpL: return DJ.shoulder.clone();
    case DB.wingForeL: return DJ.elbow.clone();
    case DB.fingerAL: case DB.fingerBL: case DB.fingerCL: return DJ.wrist.clone();
    case DB.wingUpR: return m(DJ.shoulder, -1);
    case DB.wingForeR: return m(DJ.elbow, -1);
    case DB.fingerAR: case DB.fingerBR: case DB.fingerCR: return m(DJ.wrist, -1);
    case DB.armL: return DJ.arm.clone();
    case DB.pawL: return DJ.paw.clone();
    case DB.armR: return m(DJ.arm, -1);
    case DB.pawR: return m(DJ.paw, -1);
    case DB.thighL: return DJ.thigh.clone();
    case DB.footL: return DJ.foot.clone();
    case DB.thighR: return m(DJ.thigh, -1);
    case DB.footR: return m(DJ.foot, -1);
    case DB.puffL: return DJ.nostril.clone();
    case DB.puffR: return m(DJ.nostril, -1);
    default: return new Vector3();
  }
}

/** Points on the model, in bind space, that the renderer tracks. */
export const MARKS = {
  /** Upper lip front, on the head bone. */
  lip: new Vector3(0, HEAD_C.y - 0.17, HEAD_C.z + 0.6),
  /** Chin front, on the jaw bone. */
  chin: new Vector3(0, HEAD_C.y - 0.27, HEAD_C.z + 0.48),
  /** Top of the left handle plate in front of the saddle. */
  handle: new Vector3(0.08, 2.0, 0.98),
};

// ---------------------------------------------------------------- palette

/** Palette slots carried per dragon: body, belly, horn and plates, wing membrane. */
export const SLOT = { body: 0, belly: 1, horn: 2, wing: 3 } as const;

export const PALETTES: readonly (readonly [Color, Color, Color, Color])[] = [
  [new Color('#FF7A5E'), new Color('#FFEBCB'), new Color('#FFBE55'), new Color('#F7826C')],
  [new Color('#A777DC'), new Color('#FFD6AE'), new Color('#FFBE55'), new Color('#DC8CD9')],
];

const LEAF = new Color('#6DBE58');
const LEAF_DARK = new Color('#3F9446');
const LEAF_LIGHT = new Color('#B4E07A');
const VINE = new Color('#7C8F3E');
const MOUTH = new Color('#8E2F3A');
const TONGUE = new Color('#F28A93');
const NOSTRIL = new Color('#6B2C32');
const PUFF = new Color('#FFF3E4');
const BLUSH = new Color('#FF8A8A');
const PETAL = new Color('#FFB3C8');
const POLLEN = new Color('#FFD45C');
const TOE = new Color('#FFF0D6');
const TOOTH = new Color('#FFFBF2');

// ---------------------------------------------------------------- utilities

export function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  let out = 0;
  for (let c = 0; c < 8; c++) {
    const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
    out += (dx ? sx : 1 - sx) * (dy ? sy : 1 - sy) * (dz ? sz : 1 - sz) * hash3(xi + dx, yi + dy, zi + dz);
  }
  return out;
}

/** Catmull-Rom through values at integer keys, clamped at the ends. */
function key(values: readonly number[], k: number): number {
  const n = values.length - 1;
  const kk = Math.min(n, Math.max(0, k));
  const i = Math.min(n - 1, Math.floor(kk));
  const t = kk - i;
  const p0 = values[Math.max(0, i - 1)]!, p1 = values[i]!, p2 = values[i + 1]!, p3 = values[Math.min(n, i + 2)]!;
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function smax(a: number, b: number, k: number): number {
  const d = a - b;
  return b + (d + Math.sqrt(d * d + k * k)) / 2 - k / 2;
}

// ---------------------------------------------------------------- builder

interface Info {
  color: Color;
  /** Shaded palette weights. */
  tint: [number, number, number, number];
  /** How much of the colour comes from the palette, 0..1. */
  mix: number;
  part: number;
  local: Vector3;
  pairs: number[];
}

type SurfaceFn = (u: number, v: number, out: Vector3) => void;
type InfoFn = (u: number, v: number, p: Vector3, n: Vector3, info: Info) => void;

class Builder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly col: number[] = [];
  readonly tint: number[] = [];
  readonly mix: number[] = [];
  readonly part: number[] = [];
  readonly local: number[] = [];
  readonly si: number[] = [];
  readonly sw: number[] = [];
  readonly idx: number[] = [];
  /** Named vertex ranges [start, end), for the harness to probe limb joins. */
  readonly ranges: Record<string, [number, number][]> = {};
  private readonly info: Info = { color: new Color(), tint: [0, 0, 0, 0], mix: 0, part: 0, local: new Vector3(), pairs: [] };

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Records the vertices that fn adds under a name. */
  tag(name: string, fn: () => void): void {
    const start = this.vertexCount;
    fn();
    (this.ranges[name] ??= []).push([start, this.vertexCount]);
  }

  /** (nu+1) x (nv+1) grid; inside(v) is a point inside the surface, to orient the normals outwards. */
  grid(nu: number, nv: number, fn: SurfaceFn, infoFn: InfoFn, inside: (v: number, out: Vector3) => void): void {
    const base = this.vertexCount;
    const p = new Vector3(), a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3(), q = new Vector3();
    const e = 1e-3;
    fn(0.31, 0.5, p);
    fn(0.31 + e, 0.5, a);
    fn(0.31, 0.5 + e, b);
    n.crossVectors(a.sub(p), b.sub(p));
    inside(0.5, c);
    const flip = n.dot(p.clone().sub(c)) < 0;
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const u = i / nu, v = j / nv;
        fn(u, v, p);
        const vv = Math.min(1 - 2 * e, Math.max(2 * e, v));
        const u0 = Math.min(1 - e, u);
        fn(u0, vv, q);
        fn(u0 + e, vv, a);
        fn(u0, vv + e, b);
        n.crossVectors(a.sub(q), b.sub(q));
        if (n.lengthSq() < 1e-14) {
          inside(v, c);
          n.copy(p).sub(c);
          if (n.lengthSq() < 1e-12) {
            inside(v < 0.5 ? v + 0.1 : v - 0.1, c);
            n.copy(p).sub(c);
          }
          if (flip) n.negate();
        }
        n.normalize();
        if (flip) n.negate();
        this.push(p, n, u, v, infoFn);
      }
    }
    const row = nu + 1;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const v0 = base + j * row + i, v1 = v0 + 1, v2 = v0 + row + 1, v3 = v0 + row;
        if (flip) this.idx.push(v0, v3, v1, v1, v3, v2);
        else this.idx.push(v0, v1, v3, v1, v2, v3);
      }
    }
  }

  private push(p: Vector3, n: Vector3, u: number, v: number, infoFn: InfoFn): void {
    const info = this.info;
    info.color.set(0xffffff);
    info.tint[0] = info.tint[1] = info.tint[2] = info.tint[3] = 0;
    info.mix = 0;
    info.part = 0;
    info.local.set(0, 0, 0);
    info.pairs.length = 0;
    infoFn(u, v, p, n, info);
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.col.push(info.color.r, info.color.g, info.color.b);
    this.tint.push(...info.tint);
    this.mix.push(Math.min(1, Math.max(0, info.mix)));
    this.part.push(info.part);
    this.local.push(info.local.x, info.local.y, info.local.z);
    const list: [number, number][] = [];
    for (let k = 0; k < info.pairs.length; k += 2) if (info.pairs[k + 1]! > 1e-4) list.push([info.pairs[k]!, info.pairs[k + 1]!]);
    // Merge duplicates, keep the four strongest.
    list.sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const it of list) {
      const last = merged[merged.length - 1];
      if (last && last[0] === it[0]) last[1] += it[1];
      else merged.push([it[0], it[1]]);
    }
    merged.sort((x, y) => y[1] - x[1]);
    let total = 0;
    for (let k = 0; k < 4; k++) total += merged[k]?.[1] ?? 0;
    if (total <= 0) { merged.length = 0; merged.push([DB.hips, 1]); total = 1; }
    for (let k = 0; k < 4; k++) {
      this.si.push(merged[k]?.[0] ?? 0);
      this.sw.push((merged[k]?.[1] ?? 0) / total);
    }
  }

  build(groups: number[]): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3));
    g.setAttribute('aTint', new Float32BufferAttribute(this.tint, 4));
    g.setAttribute('aMix', new Float32BufferAttribute(this.mix, 1));
    g.setAttribute('aPart', new Float32BufferAttribute(this.part, 1));
    g.setAttribute('aLocal', new Float32BufferAttribute(this.local, 3));
    g.setAttribute('skinIndex', new Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    let start = 0;
    for (let i = 0; i < groups.length; i++) {
      g.addGroup(start, groups[i]! - start, i);
      start = groups[i]!;
    }
    g.computeBoundingSphere();
    g.userData.ranges = this.ranges;
    return g;
  }
}

/** Paints one palette slot, shaded. */
function paint(info: Info, slot: number, shade = 1): void {
  info.tint[0] = info.tint[1] = info.tint[2] = info.tint[3] = 0;
  info.tint[slot] = shade;
  info.mix = 1;
}

/** Blends two palette slots, shaded. */
function paint2(info: Info, a: number, b: number, t: number, shade = 1): void {
  info.tint[0] = info.tint[1] = info.tint[2] = info.tint[3] = 0;
  info.tint[a] = (1 - t) * shade;
  info.tint[b] += t * shade;
  info.mix = 1;
}

/** Mixes a fixed colour over whatever palette paint is there. */
function overlay(info: Info, c: Color, t: number): void {
  if (t <= 0) return;
  t = Math.min(1, t);
  for (let k = 0; k < 4; k++) info.tint[k] *= 1 - t;
  // The fixed colour fills what the palette leaves: final = color * (1 - mix) + palette.
  const old = info.color.clone().multiplyScalar(1 - info.mix);
  info.mix *= 1 - t;
  info.color.copy(old.multiplyScalar(1 - t).add(c.clone().multiplyScalar(t))).multiplyScalar(1 / Math.max(1e-4, 1 - info.mix));
}

function fixed(info: Info, c: Color, shade = 1): void {
  info.tint[0] = info.tint[1] = info.tint[2] = info.tint[3] = 0;
  info.mix = 0;
  info.color.copy(c).multiplyScalar(shade);
}

function grain(p: Vector3, amount: number, scale = 7): number {
  return 1 - amount + 2 * amount * noise3(p.x * scale + 11, p.y * scale, p.z * scale);
}

// ---------------------------------------------------------------- body loft

const curve = new CatmullRomCurve3(SPINE, false, 'catmullrom', 0.5);
const _C = new Vector3(), _T = new Vector3(), _U = new Vector3();
const X_AXIS = new Vector3(1, 0, 0);

function frameAt(k: number): void {
  const t = Math.min(1, Math.max(0, k / KMAX));
  curve.getPoint(t, _C);
  curve.getTangent(t, _T);
  _U.crossVectors(_T, X_AXIS).normalize();
}

/** Arc length along the spine to key k, for rib spacing. */
const ARC: number[] = (() => {
  const out: number[] = [];
  let s = 0;
  const a = new Vector3(), b = new Vector3();
  const n = 400;
  curve.getPoint(0, a);
  for (let i = 0; i <= n; i++) {
    curve.getPoint(i / n, b);
    s += a.distanceTo(b);
    a.copy(b);
    out.push(s);
  }
  return out;
})();
function arcAt(k: number): number {
  const f = Math.min(1, Math.max(0, k / KMAX)) * (ARC.length - 1);
  const i = Math.floor(f);
  return ARC[i]! + (ARC[Math.min(ARC.length - 1, i + 1)]! - ARC[i]!) * (f - i);
}

const K_END = 10;

/** Belly mask, 0..1, from section angle (0 top, pi bottom) and spine key. */
function bellyMask(th: number, k: number): number {
  const c = Math.cos(th);
  const edge = -0.32 - 0.12 * smooth(8, 10, k);
  // A wider blend up the neck, so the cream front fades into the coral sides with no hard edge.
  const soft = 0.12 + 0.16 * smooth(7, 9, k);
  return smooth(edge + soft, edge - soft, c) * smooth(3.4, 4.6, k) * (1 - smooth(9.6, 10, k));
}

/** Body surface at spine key k and section angle th (0 top, +pi/2 its left, pi bottom). */
export function bodyPoint(k: number, th: number, out: Vector3, ribs = true): Vector3 {
  frameAt(k);
  let w = key(SEC_W, k), top = key(SEC_T, k), bot = key(SEC_B, k);
  // Close the tail tip and tuck the neck end away inside the head.
  const tipCap = k < 0.3 ? Math.sqrt(Math.max(0, 1 - ((0.3 - k) / 0.3) ** 2)) : 1;
  const neckCap = k > 9.6 ? Math.sqrt(Math.max(0, 1 - ((k - 9.6) / (K_END - 9.6)) ** 2)) : 1;
  const cap = tipCap * neckCap;
  w *= cap; top *= cap; bot *= cap;
  const c = Math.cos(th), s = Math.sin(th);
  // A full, soft section: wider than an ellipse low on the flanks so the belly sags.
  const sag = 1 + 0.06 * Math.exp(-((c + 0.45) ** 2) / 0.12) * smooth(4, 6, k) * (1 - smooth(7.5, 8.5, k));
  let r = c > 0 ? top : bot;
  if (ribs) {
    const bm = bellyMask(th, k);
    const groove = 0.5 + 0.5 * Math.cos((arcAt(k) / 0.17) * Math.PI * 2);
    r -= 0.011 * bm * smooth(0.55, 0.95, groove) * cap;
  }
  return out.copy(_C).addScaledVector(X_AXIS, w * s * sag).addScaledVector(_U, r * c);
}

/** Owner weights along the spine. */
const SPINE_BOUNDS: readonly [number, number, number][] = [
  [1, DB.tail4, DB.tail3], [2, DB.tail3, DB.tail2], [3, DB.tail2, DB.tail1], [4, DB.tail1, DB.hips],
  [7, DB.hips, DB.chest], [8, DB.chest, DB.neck1], [9, DB.neck1, DB.neck2], [10, DB.neck2, DB.head],
];
function spineWeights(k: number, pairs: number[]): void {
  let owner: number = DB.tail4;
  for (const [b, , right] of SPINE_BOUNDS) if (k > b) owner = right;
  // Blend across the nearest boundary.
  let best = SPINE_BOUNDS[0]!, d = Infinity;
  for (const bnd of SPINE_BOUNDS) {
    const dd = Math.abs(k - bnd[0]);
    if (dd < d) { d = dd; best = bnd; }
  }
  const h = best[0] >= 7 ? 0.45 : 0.35;
  const t = smooth(best[0] - h, best[0] + h, k);
  if (d < h) pairs.push(best[1], 1 - t, best[2], t);
  else pairs.push(owner, 1);
  // The belly breathes.
  const bw = 0.65 * Math.exp(-(((k - 6) / 1.25) ** 2));
  if (bw > 0.01) {
    for (let i = 1; i < pairs.length; i += 2) pairs[i]! *= 1 - bw;
    pairs.push(DB.belly, bw);
  }
}

function body(b: Builder, nu: number, nv: number): void {
  b.grid(nu, nv, (u, v, out) => {
    bodyPoint(v * K_END, u * Math.PI * 2, out);
  }, (u, v, p, _n, info) => {
    const k = v * K_END, th = u * Math.PI * 2;
    const c = Math.cos(th);
    const bm = bellyMask(th, k);
    const groove = 0.5 + 0.5 * Math.cos((arcAt(k) / 0.17) * Math.PI * 2);
    const top = smooth(0.2, 0.95, c);
    const shade = (1 - 0.16 * top) * grain(p, 0.035) * (1 - 0.1 * bm * smooth(0.55, 0.95, groove));
    paint2(info, SLOT.body, SLOT.belly, bm, shade);
    spineWeights(k, info.pairs);
  }, (v, out) => {
    frameAt(v * K_END);
    out.copy(_C);
  });
}

// ---------------------------------------------------------------- head

const _d = new Vector3();

/*
 * The head is a signed distance field, relative to HEAD_C: a round cranium, a short rounded muzzle
 * standing forward of the eyes, and soft brow mounds that flow over the inset eyes. The surface is
 * found along rays from the head centre, and its flat underside (the palate) meets the jaw.
 */
const CRANIUM_C = new Vector3(0, 0.03, -0.04);
const CRANIUM_R = new Vector3(0.55, 0.47, 0.46);
// The muzzle's equator sits just over the mouth line, so in profile it is a round bun down to the lip.
const MUZZLE_C = new Vector3(0, -0.16, 0.53);
const MUZZLE_R = new Vector3(0.35, 0.29, 0.3);
/** Palate height relative to the head centre. */
const PAL = PALATE - HEAD_C.y;
/** The smile line along the upper lip, head-local: its height at the front and the axis it wraps round. */
export const SMILE = { y: PAL + 0.04, axisZ: MUZZLE_C.z - 0.08 };

function sdEllipsoid(x: number, y: number, z: number, c: Vector3, r: Vector3): number {
  const px = (x - c.x) / r.x, py = (y - c.y) / r.y, pz = (z - c.z) / r.z;
  const k0 = Math.hypot(px, py, pz);
  const k1 = Math.hypot(px / r.x, py / r.y, pz / r.z);
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(r.x, r.y, r.z);
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function baseSdf(x: number, y: number, z: number): number {
  return smin(sdEllipsoid(x, y, z, CRANIUM_C, CRANIUM_R), sdEllipsoid(x, y, z, MUZZLE_C, MUZZLE_R), 0.16);
}

type Sdf = (x: number, y: number, z: number) => number;

/** Outermost surface point of sdf along a ray from origin (both relative to HEAD_C). */
function rayHit(sdf: Sdf, origin: Vector3, dir: Vector3, out: Vector3): Vector3 {
  const step = 0.01;
  let t = 1.3;
  while (t > 0 && sdf(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t) > 0) t -= step;
  let lo = Math.max(0, t), hi = t + step;
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2;
    if (sdf(origin.x + dir.x * m, origin.y + dir.y * m, origin.z + dir.z * m) > 0) hi = m;
    else lo = m;
  }
  return out.copy(origin).addScaledVector(dir, (lo + hi) / 2);
}

function gradient(sdf: Sdf, p: Vector3, out: Vector3): Vector3 {
  const e = 0.002;
  return out.set(
    sdf(p.x + e, p.y, p.z) - sdf(p.x - e, p.y, p.z),
    sdf(p.x, p.y + e, p.z) - sdf(p.x, p.y - e, p.z),
    sdf(p.x, p.y, p.z + e) - sdf(p.x, p.y, p.z - e),
  ).normalize();
}

const ORIGIN = new Vector3();

/** Eye radius: big, and a third of each sits inside the head. */
const EYE_R = 0.19;
const EYE_AIM = new Vector3(0.48, 0.22, 0.68).normalize();
/** How far the eye centre stands out of the head surface, in eye radii. */
const EYE_SINK = 0.2;

interface EyeFrame { centre: Vector3; fwd: Vector3; right: Vector3; up: Vector3; brow: Vector3 }

const EYES: readonly EyeFrame[] = [1, -1].map((side) => {
  const d = EYE_AIM.clone();
  d.x *= side;
  const surf = rayHit(baseSdf, ORIGIN, d, new Vector3());
  const n = gradient(baseSdf, surf, new Vector3());
  // The ball sits mostly in its socket, so from the side it is a dome and not a disc on a can.
  const centre = surf.clone().addScaledVector(n, EYE_SINK * EYE_R);
  const fwd = n.clone().lerp(new Vector3(0, 0, 1), 0.45).normalize();
  const right = new Vector3().crossVectors(new Vector3(0, 1, 0), fwd).normalize();
  const up = new Vector3().crossVectors(fwd, right).normalize();
  // The brow: a soft mound behind and above the eye that the skull flows over, placed as for an eye
  // standing a third out of the head so the face keeps its look.
  const brow = surf.clone().addScaledVector(n, EYE_R / 3 - 0.2 * EYE_R).addScaledVector(up, 0.5 * EYE_R);
  return { centre, fwd, right, up, brow };
});

function headSdf(x: number, y: number, z: number): number {
  let d = baseSdf(x, y, z);
  for (const e of EYES) {
    const b = e.brow;
    d = smin(d, Math.hypot(x - b.x, y - b.y, z - b.z) - 0.9 * EYE_R, 0.14);
  }
  return d;
}

/** 0 in front of the mouth corners, 1 behind them, where the cheek runs into the jaw with no groove. */
function cheekBack(z: number): number {
  return smooth(0.42, 0.2, z);
}

/** Upper head surface (bind space) for a unit direction from the head centre; returns the palate lift. */
function headPoint(d: Vector3, out: Vector3): number {
  rayHit(headSdf, ORIGIN, d, out);
  // Behind the mouth corners the cheeks reach down over the jaw, so there is no step along the side.
  const lifted = smax(out.y, PAL, 0.05 - 0.04 * cheekBack(out.z));
  const lift = lifted - out.y;
  out.y = lifted;
  out.add(HEAD_C);
  return lift;
}

/** Point on the muzzle along a direction from its centre, with its outward normal, bind space. */
function muzzlePoint(dir: Vector3, out: Vector3, normal: Vector3): Vector3 {
  rayHit(headSdf, MUZZLE_C, dir.clone().normalize(), out);
  gradient(headSdf, out, normal);
  return out.add(HEAD_C);
}

function sphereDir(u: number, v: number, out: Vector3): Vector3 {
  const t = u * Math.PI * 2, ph = Math.PI * v;
  return out.set(Math.sin(ph) * Math.sin(t), -Math.cos(ph), Math.sin(ph) * Math.cos(t));
}

/** Remaps 0..1 so that samples gather round c (a < 1 sets how much); keeps both ends. */
function gather(v: number, c: number, a: number): number {
  return v - (a / (2 * Math.PI)) * (Math.sin(2 * Math.PI * (v - c)) - Math.sin(-2 * Math.PI * c));
}

/**
 * Like sphereDir with the seam at the back, the columns gathered towards the face and the rows round
 * the muzzle and mouth line, so the muzzle is round in profile and not a faceted wedge.
 */
function headDir(u: number, v: number, out: Vector3): Vector3 {
  const s = 2 * u - 1;
  const t = Math.PI * (0.55 * s + 0.45 * s * s * s), ph = Math.PI * gather(v, 0.5, 0.6);
  return out.set(Math.sin(ph) * Math.sin(t), -Math.cos(ph), Math.sin(ph) * Math.cos(t));
}

/*
 * The lower jaw continues the head's own surface below the mouth line, eased in towards a rounded chin,
 * so the cheeks flow into the jaw and the muzzle reads as one round bun with the mouth line across it.
 */
const JAW_C = new Vector3(0, PALATE, HEAD_C.z + 0.17);
/** Middle of the mouth, along z, for the colours inside it. */
const MOUTH_Z = HEAD_C.z + 0.12;
/** Ray origin for the jaw surface, relative to HEAD_C. */
const JAW_O = new Vector3(0, PAL - 0.07, 0.2);

function jawSdf(x: number, y: number, z: number): number {
  const d = y - PAL;
  // Below the lip the head's shape is drawn up a little, so the chin is soft and not a deep pouch.
  const ys = PAL + d * (1 + 0.7 * smooth(0, -0.16, d));
  // Tucked in a little behind the mouth corners, under the cheeks.
  const back = cheekBack(z);
  // Behind the mouth corners the jaw meets the cheek edge to edge, a hair inside it, with no lip.
  let j = baseSdf(x, ys, z) + 0.006 * back;
  j = -smin(-j, PAL + 0.012 - y, 0.05 - 0.04 * back);
  return -smin(-j, z + 0.4, 0.25);
}

/** Rays are cast along an ellipsoid's directions so the long, low jaw is sampled evenly. */
const JAW_SPREAD = new Vector3(0.5, 0.2, 0.6);
const _jd = new Vector3();
function jawPoint(d: Vector3, out: Vector3): Vector3 {
  _jd.set(d.x * JAW_SPREAD.x, d.y * JAW_SPREAD.y, d.z * JAW_SPREAD.z).normalize();
  rayHit(jawSdf, JAW_O, _jd, out);
  return out.add(HEAD_C);
}

function head(b: Builder, nu: number, nv: number): void {
  const q = new Vector3();
  b.grid(nu, nv, (u, v, out) => {
    headPoint(headDir(u, v, _d), out);
  }, (u, v, p, n, info) => {
    const lift = headPoint(headDir(u, v, _d), q);
    const r = p.clone().sub(HEAD_C);
    // Cream under the chin; a paler muzzle; deeper colour over the crown.
    // Only the lip carries the cream, so no pale band runs back along the cheek.
    const under = smooth(-0.14, -0.24, r.y) * smooth(0.35, 0.62, r.z);
    const muzzle = smooth(0.42, 0.62, r.z) * 0.18;
    const shade = (1 - 0.08 * smooth(0.2, 0.45, r.y)) * grain(p, 0.03);
    paint2(info, SLOT.body, SLOT.belly, Math.max(under, muzzle), shade);
    // Faint rosy cheeks under and behind the eyes.
    const blush = Math.exp(-(((Math.abs(r.x) - 0.35) ** 2) + (r.y + 0.1) ** 2 + (r.z - 0.27) ** 2) / 0.008);
    overlay(info, BLUSH, blush * 0.3);
    // The palate shows only inside the open mouth.
    // Only on the roof of the mouth, facing down, never on the cheeks that hang over the jaw.
    const inMouth = smooth(0.012, 0.03, lift) * smooth(-0.55, -0.85, n.y) * (1 - smooth(0.85, 1.0, Math.hypot(p.x / 0.3, (p.z - MOUTH_Z - 0.02) / 0.4)));
    if (inMouth > 0) overlay(info, MOUTH, inMouth);
    // Head-local position, for the smile line drawn in the shader.
    info.part = 4;
    info.local.copy(r);
    info.pairs.push(DB.head, 1);
  }, (_v, out) => out.copy(HEAD_C));
}

function jaw(b: Builder, nu: number, nv: number): void {
  // Rows gathered on the rounded underside and the lip; the flat top is only the inside of the mouth.
  const g = (v: number) => gather(v, 0.36, 0.55);
  b.grid(nu, nv, (u, v, out) => {
    jawPoint(sphereDir(u, g(v), _d), out);
  }, (u, v, p, n, info) => {
    const d = sphereDir(u, g(v), new Vector3());
    const shade = grain(p, 0.03);
    // Coral round the sides of the jaw, cream fading in underneath, so the closed mouth is not a pouch.
    const chin = smooth(-0.55, -0.95, d.y) * smooth(0.6, 0.2, Math.abs(d.x)) * smooth(-0.7, 0.1, d.z);
    paint2(info, SLOT.body, SLOT.belly, chin, shade);
    const inside = smooth(0.6, 0.9, n.y);
    if (inside > 0) {
      const t = Math.exp(-((p.x / 0.16) ** 2) - (((p.z - MOUTH_Z - 0.08) / 0.26) ** 2));
      const c = MOUTH.clone().lerp(TONGUE, smooth(0.25, 0.7, t));
      overlay(info, c, inside);
    }
    info.pairs.push(DB.jaw, 1);
  }, (_v, out) => out.copy(JAW_O).add(HEAD_C));
}

/** Two tiny round teeth hanging from the upper lip under the smile line, half set into it, on the head bone. */
function teeth(b: Builder, nu: number, nv: number): void {
  for (const side of [1, -1]) {
    const x = 0.085 * side;
    const y = SMILE.y - 0.012;
    // Front of the upper lip at that height.
    const p = new Vector3(x, y, 0.3);
    while (p.z < 1 && headSdf(p.x, p.y, p.z) < 0) p.z += 0.002;
    const c = p.add(HEAD_C).add(new Vector3(0, 0, -0.012));
    b.grid(nu, nv, (u, v, out) => {
      sphereDir(u, v, _d);
      out.set(c.x + _d.x * 0.032, c.y + _d.y * 0.04, c.z + _d.z * 0.026);
    }, (_u, v, _p, _n, info) => {
      fixed(info, TOOTH, 0.9 + 0.1 * v);
      info.pairs.push(DB.head, 1);
    }, (_v, out) => out.copy(c));
  }
}

function eyes(b: Builder, nu: number, nv: number): void {
  for (const e of EYES) {
    const centre = e.centre.clone().add(HEAD_C);
    const R = new Vector3(EYE_R, EYE_R * 1.08, EYE_R * 0.92);
    const pt = (u: number, v: number, out: Vector3, l?: Vector3) => {
      const t = u * Math.PI * 2, ph = v * 1.8;
      const lx = Math.sin(ph) * Math.cos(t), ly = Math.sin(ph) * Math.sin(t), lz = Math.cos(ph);
      l?.set(lx, ly, lz);
      // A gently bulging cornea over the iris, and a soft lid rim round the ball where it meets the skin.
      const k = 1 + 0.07 * smooth(0.55, 1, lz) + 0.05 * Math.exp(-(((ph - 1.3) / 0.2) ** 2));
      return out.copy(centre).addScaledVector(e.right, lx * R.x * k).addScaledVector(e.up, ly * R.y * k).addScaledVector(e.fwd, lz * R.z * k);
    };
    b.grid(nu, nv, (u, v, out) => { pt(u, v, out); }, (u, v, _p, _n, info) => {
      pt(u, v, new Vector3(), info.local);
      info.part = 1;
      paint(info, SLOT.body, 1);
      info.pairs.push(DB.head, 1);
    }, (_v, out) => out.copy(centre));
  }
}

/** Nostrils on the top front of the muzzle. */
const NOSTRIL_DIR = new Vector3(0.3, 0.6, 0.74);
const NOSTRILS = [1, -1].map((side) => {
  const n = new Vector3();
  const p = muzzlePoint(new Vector3(NOSTRIL_DIR.x * side, NOSTRIL_DIR.y, NOSTRIL_DIR.z), new Vector3(), n);
  return { p, n };
});
DJ.nostril.copy(NOSTRILS[0]!.p);
// The mouth socket is fixed where pass two put it, so the fire still comes from the same place.
MARKS.lip.set(0, PALATE + 0.01, HEAD_C.z + 0.8);
MARKS.chin.set(0, PALATE - 0.08, HEAD_C.z + 0.579);

function nostrils(b: Builder, nu: number, nv: number): void {
  for (const { p, n } of NOSTRILS) {
    const centre = p.clone().addScaledVector(n, -0.006);
    const right = new Vector3().crossVectors(new Vector3(0, 1, 0), n).normalize();
    const up = new Vector3().crossVectors(n, right).normalize();
    b.grid(nu, nv, (u, v, out) => {
      sphereDir(u, v, _d);
      out.copy(centre).addScaledVector(right, _d.x * 0.032).addScaledVector(up, _d.z * 0.024).addScaledVector(n, _d.y * 0.012);
    }, (_u, _v, _p, _n, info) => {
      fixed(info, NOSTRIL);
      info.pairs.push(DB.head, 1);
    }, (_v, out) => out.copy(centre));
  }
}

function puffs(b: Builder, nu: number, nv: number): void {
  for (const side of [1, -1]) {
    const c = new Vector3(DJ.nostril.x * side, DJ.nostril.y + 0.02, DJ.nostril.z + 0.02);
    const bone = side > 0 ? DB.puffL : DB.puffR;
    // A little cloud of three blobs, so it reads as a puff and not a ball.
    const blobs: [number, number, number, number][] = [[0, 0.03, 0.03, 0.075], [0.05 * side, 0, 0, 0.055]];
    for (const [ox, oy, oz, r] of blobs) {
      const cc = c.clone().add(new Vector3(ox, oy, oz));
      b.grid(nu, nv, (u, v, out) => {
        sphereDir(u, v, _d);
        out.copy(cc).addScaledVector(_d, r * (1 + 0.08 * Math.sin(u * 18)));
      }, (_u, v, _p, _n, info) => {
        fixed(info, PUFF, 0.92 + 0.08 * v);
        info.part = 3;
        info.pairs.push(bone, 1);
      }, (_v, out) => out.copy(cc));
    }
  }
}

/** Leaf-shaped ears: coral backs, cream fronts with a honey vein. */
function ears(b: Builder, nu: number, nv: number): void {
  for (const side of [1, -1]) {
    const base = new Vector3(DJ.ear.x * side, DJ.ear.y, DJ.ear.z);
    const out = new Vector3(0.86 * side, 0.42, -0.34).normalize();
    const face = new Vector3(0.25 * side, 0.2, 0.95).normalize();
    const across = new Vector3().crossVectors(face, out).normalize();
    face.crossVectors(out, across).normalize();
    const len = 0.6;
    const bone = side > 0 ? DB.earL : DB.earR;
    // Leaf outline: round at the stalk, a long point at the tip.
    const width = (s: number) => 0.16 * Math.pow(Math.sin(Math.PI * Math.min(1, s) ** 0.62), 1.15) + 0.025 * (1 - s);
    const pt = (u: number, v: number, o: Vector3) => {
      const s = v, t = u * Math.PI * 2;
      const w = width(s);
      const ct = Math.cos(t), st = Math.sin(t);
      const thick = 0.035 * (1 - 0.6 * s) + 0.005;
      // Cupped, with the tip curling back a little.
      const cup = -0.05 * (1 - ct * ct) * Math.sin(Math.PI * s);
      o.copy(base).addScaledVector(out, len * s).addScaledVector(across, w * ct)
        .addScaledVector(face, thick * st + cup - 0.06 * s * s);
    };
    b.grid(nu, nv, (u, v, o) => pt(u, v, o), (u, v, p, _n, info) => {
      const st = Math.sin(u * Math.PI * 2), ct = Math.cos(u * Math.PI * 2);
      const front = smooth(-0.2, 0.4, st) * smooth(0.98, 0.7, Math.abs(ct)) * smooth(0.04, 0.18, v);
      const vein = Math.exp(-(ct * ct) / 0.01) * front * smooth(0.1, 0.3, v) * (1 - smooth(0.7, 0.9, v));
      paint2(info, SLOT.body, SLOT.belly, front, grain(p, 0.03));
      if (vein > 0.01) paint2(info, SLOT.belly, SLOT.horn, vein * 0.8, 1);
      const root = 1 - smooth(0.0, 0.18, v);
      info.pairs.push(bone, 1 - root * 0.7, DB.head, root * 0.7);
    }, (v, o) => o.copy(base).addScaledVector(out, len * v));
  }
}

interface TubeSpec {
  points: Vector3[];
  radius: (s: number, len: number) => number;
  info: (s: number, len: number, p: Vector3, info: Info) => void;
  ref?: Vector3;
}

function tube(b: Builder, nu: number, nv: number, spec: TubeSpec): number {
  const c = new CatmullRomCurve3(spec.points, false, 'centripetal');
  const len = c.getLength();
  const ref = spec.ref ?? new Vector3(0, 0, 1);
  const T = new Vector3(), N = new Vector3(), B = new Vector3(), C = new Vector3();
  const frame = (v: number) => {
    const s = Math.min(1, Math.max(0, v));
    c.getPointAt(s, C);
    c.getTangentAt(s, T);
    N.crossVectors(T, ref);
    if (N.lengthSq() < 1e-6) N.crossVectors(T, new Vector3(1, 0, 0));
    N.normalize();
    B.crossVectors(T, N).normalize();
  };
  b.grid(nu, nv, (u, v, out) => {
    frame(v);
    const r = spec.radius(v * len, len);
    const t = u * Math.PI * 2;
    out.copy(C).addScaledVector(N, Math.cos(t) * r).addScaledVector(B, Math.sin(t) * r);
  }, (_u, v, p, _n, info) => spec.info(v * len, len, p, info), (v, out) => {
    frame(v);
    out.copy(C);
  });
  return len;
}

function capped(s: number, len: number, start: number, end: number, r: number): number {
  if (start > 0 && s < start) r *= Math.sqrt(Math.max(0, 1 - ((start - s) / start) ** 2));
  if (end > 0 && s > len - end) r *= Math.sqrt(Math.max(0, 1 - ((s - (len - end)) / end) ** 2));
  return Math.max(r, 0);
}

function horns(b: Builder, nu: number, nv: number): void {
  for (const side of [1, -1]) {
    const d = new Vector3(0.3 * side, 0.9, -0.12).normalize();
    const base = new Vector3();
    headPoint(d, base);
    const p0 = base.clone().add(new Vector3(-0.02 * side, -0.07, 0.02));
    const pts = [p0, base, base.clone().add(new Vector3(0.035 * side, 0.15, -0.07)),
      base.clone().add(new Vector3(0.07 * side, 0.25, -0.2)), base.clone().add(new Vector3(0.085 * side, 0.27, -0.31))];
    tube(b, nu, nv, {
      points: pts,
      ref: new Vector3(1, 0, 0),
      radius: (s, len) => capped(s, len, 0, 0.045, 0.078 - 0.042 * (s / len)),
      info: (s, len, p, info) => {
        // Soft rings, like a ram's horn drawn by a child.
        const ring = 0.5 + 0.5 * Math.cos((s / 0.06) * Math.PI * 2);
        paint(info, SLOT.horn, (0.86 + 0.14 * (s / len)) * (1 - 0.07 * ring) * grain(p, 0.02, 30));
        info.pairs.push(DB.head, 1);
      },
    });
  }
}

/** Rounded back plate standing on the spine at key k. */
function plate(b: Builder, nu: number, nv: number, k: number, size: number, x = 0, splay = 0, lean = 0.45): void {
  const base = new Vector3();
  bodyPoint(k, 0, base, false);
  frameAt(k);
  const T = _T.clone(), U = _U.clone();
  const side = new Vector3(1, 0, 0);
  base.addScaledVector(side, x).addScaledVector(U, -0.06 * size / 0.2);
  // Plates lean back along the spine and, for a pair, splay out like handlebars.
  const upDir = U.clone().multiplyScalar(Math.cos(lean)).addScaledVector(T, -Math.sin(lean)).addScaledVector(side, splay).normalize();
  const along = new Vector3().crossVectors(side, upDir).normalize().negate();
  const sideDir = new Vector3().crossVectors(upDir, along).normalize();
  const h = size * 1.35, l = size * 0.95, t = size * 0.32;
  const owner = k > 8 ? DB.neck1 : k > 7 ? DB.chest : k > 4 ? DB.hips : k > 3 ? DB.tail1 : k > 2 ? DB.tail2 : k > 1 ? DB.tail3 : DB.tail4;
  b.grid(nu, nv, (u, v, out) => {
    const th = u * Math.PI * 2;
    const env = Math.pow(Math.max(0, 1 - v ** 1.8), 0.55);
    const cz = Math.cos(th), cx = Math.sin(th);
    // Teardrop: fuller at the front edge.
    const ll = l * env * (cz > 0 ? 1 : 0.8);
    out.copy(base).addScaledVector(upDir, h * v).addScaledVector(along, ll * cz - 0.25 * l * v * v)
      .addScaledVector(sideDir, t * env * cx * (1 - 0.4 * v));
  }, (_u, v, p, _n, info) => {
    paint(info, SLOT.horn, (0.82 + 0.18 * smooth(0, 0.8, v)) * grain(p, 0.03, 20));
    info.pairs.push(owner, 1);
  }, (v, out) => out.copy(base).addScaledVector(upDir, h * v * 0.5));
}

function plates(b: Builder, hi: boolean): void {
  const nu = hi ? 6 : 5, nv = hi ? 4 : 2;
  // Neck, then the two handle plates in front of the saddle.
  plate(b, nu, nv, 9.55, 0.14, 0, 0, 0.8);
  plate(b, nu, nv, 9.0, 0.17, 0, 0, 0.75);
  plate(b, nu, nv, 8.35, 0.19, 0.07, 0.35, 0.55);
  plate(b, nu, nv, 8.35, 0.19, -0.07, -0.35, 0.55);
  // Behind the saddle and down the tail.
  plate(b, nu, nv, 6.2, 0.22);
  plate(b, nu, nv, 5.45, 0.25);
  plate(b, nu, nv, 4.7, 0.23);
  plate(b, nu, nv, 3.9, 0.19);
  plate(b, nu, nv, 3.1, 0.15);
  plate(b, nu, nv, 2.3, 0.12);
}

/** The leaf at the tail tip, lying flat so it shows from the riding camera and from below. */
function tailLeaf(b: Builder, nu: number, nv: number): void {
  const tip = SPINE[0]!.clone();
  const dir = SPINE[0]!.clone().sub(SPINE[1]!).normalize();
  const base = tip.clone().addScaledVector(dir, -0.12);
  dir.y += 0.25;
  dir.normalize();
  const side = new Vector3().crossVectors(new Vector3(0, 1, 0), dir).normalize();
  const up = new Vector3().crossVectors(dir, side).normalize();
  const len = 0.7;
  const pt = (u: number, v: number, o: Vector3) => {
    const s = v, t = u * Math.PI * 2;
    const w = 0.28 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.75)), 0.85);
    const thick = 0.045 * (1 - s) + 0.008;
    const fold = 0.06 * (1 - Math.cos(t) ** 2) * Math.sin(Math.PI * s);
    o.copy(base).addScaledVector(dir, len * s).addScaledVector(side, w * Math.cos(t))
      .addScaledVector(up, thick * Math.sin(t) + fold + 0.08 * s * s);
  };
  b.grid(nu, nv, (u, v, o) => pt(u, v, o), (u, v, p, _n, info) => {
    const ct = Math.cos(u * Math.PI * 2);
    const rib = Math.exp(-(ct * ct) / 0.012) * smooth(0.05, 0.2, v) * (1 - smooth(0.8, 0.95, v));
    const veins = 0.5 + 0.5 * Math.cos((v * 7 - Math.abs(ct) * 1.4) * Math.PI * 2);
    const edge = smooth(0.75, 1.0, Math.abs(ct));
    paint2(info, SLOT.horn, SLOT.body, 0.25 * edge, (0.95 - 0.12 * smooth(0.7, 1, veins) * (1 - edge)) * grain(p, 0.03, 18));
    if (rib > 0.01) paint2(info, SLOT.horn, SLOT.belly, rib * 0.7, 1);
    const root = 1 - smooth(0, 0.25, v);
    info.pairs.push(DB.tail4, 1 - root * 0.3, DB.tail3, root * 0.3);
  }, (v, o) => o.copy(base).addScaledVector(dir, len * v));
}

// ---------------------------------------------------------------- saddle

/** Saddle patch over the shoulders, between these spine keys and down to this section angle. */
const SADDLE_K0 = 6.85, SADDLE_K1 = 8.1;
export const SADDLE_KC = 7.5;

function saddleOutline(k: number): number {
  const t = (k - SADDLE_K0) / (SADDLE_K1 - SADDLE_K0);
  // Wider across the middle: leaf flaps hang down both flanks.
  return 0.8 + 0.75 * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t))), 1.4);
}

function saddle(b: Builder, nu: number, nv: number): void {
  const p = new Vector3(), q = new Vector3(), n = new Vector3(), a = new Vector3();
  const surf = (u: number, v: number, out: Vector3, thick: boolean) => {
    const k = SADDLE_K0 + (SADDLE_K1 - SADDLE_K0) * v;
    const half = saddleOutline(k);
    const th = (u * 2 - 1) * half;
    bodyPoint(k, th, p, false);
    bodyPoint(k, th + 0.01, q, false);
    bodyPoint(k + 0.01, th, a, false);
    n.crossVectors(q.sub(p), a.sub(p)).normalize();
    frameAt(k);
    if (n.dot(p.clone().sub(_C)) < 0) n.negate();
    const eu = Math.abs(u * 2 - 1), ev = Math.abs(v * 2 - 1);
    const pad = Math.pow(Math.max(0, 1 - eu ** 3), 0.5) * Math.pow(Math.max(0, 1 - ev ** 3), 0.5);
    // Woven bumps.
    const wa = Math.sin((u * 9 + v * 5) * Math.PI), wb = Math.sin((u * 9 - v * 5) * Math.PI);
    const weave = 0.006 * (wa * wb > 0 ? 1 : -1) * Math.min(Math.abs(wa), Math.abs(wb));
    out.copy(p).addScaledVector(n, thick ? 0.014 + 0.065 * pad + weave * pad : 0.014);
  };
  b.grid(nu, nv, (u, v, out) => surf(u, v, out, true), (u, v, _p, _n, info) => {
    const wa = Math.sin((u * 9 + v * 5) * Math.PI), wb = Math.sin((u * 9 - v * 5) * Math.PI);
    const strand = wa * wb > 0 ? 1 : 0;
    const eu = Math.abs(u * 2 - 1);
    const c = LEAF.clone().lerp(LEAF_LIGHT, 0.35 * strand).lerp(LEAF_DARK, 0.45 * smooth(0.75, 1, eu));
    fixed(info, c, 0.92 + 0.08 * Math.abs(wa));
    info.pairs.push(DB.chest, 0.75, DB.hips, 0.25);
  }, (v, out) => {
    frameAt(SADDLE_K0 + (SADDLE_K1 - SADDLE_K0) * v);
    out.copy(_C);
  });
}

/** Rolled leaf behind the seat and a vine girth round the chest, so the saddle reads as "sit here". */
function saddleTrim(b: Builder, hi: boolean): void {
  const k = SADDLE_K0 + 0.08;
  const pts: Vector3[] = [];
  for (let i = 0; i <= 6; i++) {
    const th = (i / 6 * 2 - 1) * 0.95;
    const p = bodyPoint(k, th, new Vector3(), false);
    frameAt(k);
    const n = p.clone().sub(_C).normalize();
    pts.push(p.addScaledVector(n, 0.07 + 0.03 * Math.cos(th * 1.6)));
  }
  tube(b, hi ? 6 : 5, hi ? 10 : 6, {
    points: pts,
    ref: new Vector3(0, 0, 1),
    radius: (s, len) => capped(s, len, 0.05, 0.05, 0.07 - 0.015 * Math.abs(s / len - 0.5) * 2),
    info: (s, len, p, info) => {
      const spiral = 0.5 + 0.5 * Math.sin((s / len) * 30 + p.y * 40);
      fixed(info, LEAF_DARK.clone().lerp(LEAF, 0.6 + 0.4 * spiral));
      info.pairs.push(DB.chest, 0.6, DB.hips, 0.4);
    },
  });
  // Girth: a vine ring round the chest under the saddle.
  const ring: Vector3[] = [];
  const kg = SADDLE_KC + 0.1;
  const nr = 14;
  for (let i = 0; i <= nr; i++) {
    const th = saddleOutline(kg) * 0.97 + (i / nr) * (Math.PI * 2 - 2 * saddleOutline(kg) * 0.97);
    const p = bodyPoint(kg, th, new Vector3(), false);
    frameAt(kg);
    ring.push(p.addScaledVector(p.clone().sub(_C).normalize(), 0.012));
  }
  tube(b, hi ? 4 : 3, hi ? 16 : 10, {
    points: ring,
    ref: new Vector3(0, 0, 1),
    radius: () => 0.028,
    info: (_s, _l, p, info) => {
      fixed(info, VINE, grain(p, 0.1, 40));
      info.pairs.push(DB.chest, 0.5, DB.hips, 0.2, DB.belly, 0.3);
    },
  });
  if (!hi) return;
  // A small flower tucked into the vine on its left, for whoever looks closely.
  const fk = SADDLE_KC + 0.1;
  const fc = bodyPoint(fk, saddleOutline(fk) * 0.97 + 0.12, new Vector3(), false);
  frameAt(fk);
  const fn = fc.clone().sub(_C).normalize();
  fc.addScaledVector(fn, 0.035);
  const fu = new Vector3().crossVectors(fn, new Vector3(0, 0, 1)).normalize();
  const fv = new Vector3().crossVectors(fn, fu).normalize();
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const dir = fu.clone().multiplyScalar(Math.cos(a)).addScaledVector(fv, Math.sin(a));
    const pc = fc.clone().addScaledVector(dir, 0.05);
    b.grid(4, 2, (u, v, out) => {
      sphereDir(u, v, _d);
      out.copy(pc).addScaledVector(dir, _d.x * 0.045).addScaledVector(dir.clone().cross(fn), _d.z * 0.032).addScaledVector(fn, _d.y * 0.012);
    }, (_u, _v, _p, _n, info) => {
      fixed(info, PETAL);
      info.pairs.push(DB.chest, 1);
    }, (_v, out) => out.copy(pc));
  }
  b.grid(5, 3, (u, v, out) => {
    sphereDir(u, v, _d);
    out.copy(fc).addScaledVector(_d, 0.024).addScaledVector(fn, 0.012);
  }, (_u, _v, _p, _n, info) => {
    fixed(info, POLLEN);
    info.pairs.push(DB.chest, 1);
  }, (_v, out) => out.copy(fc));
}

// ---------------------------------------------------------------- legs

function blob(b: Builder, nu: number, nv: number, c: Vector3, r: Vector3, paintFn: (d: Vector3, p: Vector3, info: Info) => void, flatBottom = 0): void {
  b.grid(nu, nv, (u, v, out) => {
    sphereDir(u, v, _d);
    let y = _d.y;
    if (y < 0) y *= 1 - flatBottom;
    out.set(c.x + _d.x * r.x, c.y + y * r.y, c.z + _d.z * r.z);
  }, (u, v, p, _n, info) => paintFn(sphereDir(u, v, new Vector3()), p, info), (_v, out) => out.copy(c));
}

function toes(d: Vector3): number {
  // Three cream toe beans across the front of a foot.
  if (d.z < 0.55 || d.y > 0.25) return 0;
  const a = Math.atan2(d.x, d.z);
  const band = 0.5 + 0.5 * Math.cos(a * 9.5);
  return smooth(0.55, 0.8, d.z) * smooth(0.6, 0.95, band) * (Math.abs(a) < 0.5 ? 1 : 0);
}

function legs(b: Builder, hi: boolean): void {
  // Leg columns are mostly hidden in the body; paws and feet are what shows, so they get the detail.
  const pu = hi ? 12 : 8, pv = hi ? 7 : 4;
  // Wrist and ankle balls: centred on the lower bone's pivot, so they cover the leg end at any bend.
  const ju = hi ? 7 : 6, jv = hi ? 4 : 3;
  for (const side of [1, -1]) {
    const m = (v: Vector3) => new Vector3(v.x * side, v.y, v.z);
    const arm = side > 0 ? DB.armL : DB.armR;
    const paw = side > 0 ? DB.pawL : DB.pawR;
    const thigh = side > 0 ? DB.thighL : DB.thighR;
    const foot = side > 0 ? DB.footL : DB.footR;
    const L = side > 0 ? 'L' : 'R';
    // Front leg: a short soft column, rounded off inside a round wrist, then a round paw with three toes.
    const A = m(DJ.arm), P = m(DJ.paw);
    b.tag(`arm${L}`, () => tube(b, hi ? 6 : 5, hi ? 4 : 3, {
      points: [A.clone().add(new Vector3(-0.08 * side, 0.12, -0.05)), A, A.clone().lerp(P, 0.5).add(new Vector3(0.02 * side, 0, 0.03)), P],
      radius: (s, len) => capped(s, len, 0.08, 0.12, 0.2 - 0.04 * (s / len)),
      info: (s, len, p, info) => {
        paint(info, SLOT.body, grain(p, 0.03));
        const w = smooth(len * 0.6, len, s);
        info.pairs.push(arm, 1 - w, paw, w);
      },
    }));
    const Pc = P.clone().add(new Vector3(0.01 * side, -0.17, 0.06));
    const Pr = new Vector3(0.2, 0.135, 0.2);
    b.tag(`paw${L}`, () => {
      blob(b, ju, jv, P.clone().add(new Vector3(0, -0.02, 0.01)), new Vector3(0.175, 0.18, 0.175), (_d, p, info) => {
        paint(info, SLOT.body, grain(p, 0.03));
        info.pairs.push(paw, 1);
      });
      blob(b, pu, pv, Pc, Pr, (d, p, info) => {
        paint(info, SLOT.body, grain(p, 0.03));
        if (!hi) {
          const t = toes(d);
          if (t > 0) overlay(info, TOE, t);
        }
        info.pairs.push(paw, 1);
      }, 0.4);
      if (hi) {
        for (const a of [-0.62, 0, 0.62]) {
          const c = Pc.clone().add(new Vector3(Math.sin(a) * Pr.x * 0.8, -0.04, Math.cos(a) * Pr.z * 0.86));
          const r = new Vector3(0.072, 0.064, 0.072).multiplyScalar(a === 0 ? 1.06 : 1);
          blob(b, 6, 4, c, r, (d, p, info) => {
            paint2(info, SLOT.body, SLOT.belly, 0.3 * smooth(0.2, 0.9, d.z), grain(p, 0.03));
            info.pairs.push(paw, 1);
          }, 0.4);
        }
      }
    });
    // Hind leg: a big round haunch, a round ankle inside it and a long soft foot.
    const Hc = new Vector3(0.53 * side, 0.74, -0.58);
    b.tag(`thigh${L}`, () => blob(b, hi ? 11 : 8, hi ? 7 : 5, Hc, new Vector3(0.3, 0.38, 0.44), (d, p, info) => {
      paint(info, SLOT.body, grain(p, 0.03) * (1 - 0.06 * smooth(0.3, 0.9, d.y)));
      const root = smooth(0.1, -0.6, d.x * side);
      info.pairs.push(thigh, 1 - root * 0.6, DB.hips, root * 0.6);
    }));
    const F = m(DJ.foot);
    b.tag(`foot${L}`, () => {
      blob(b, ju, jv, F.clone(), new Vector3(0.17, 0.17, 0.17), (_d, p, info) => {
        paint(info, SLOT.body, grain(p, 0.03));
        info.pairs.push(foot, 1);
      });
      tube(b, hi ? 6 : 5, 3, {
        points: [F.clone().add(new Vector3(0, 0.02, -0.02)), F, F.clone().add(new Vector3(0, -0.22, 0.06)), F.clone().add(new Vector3(0, -0.34, 0.12))],
        radius: (s, len) => capped(s, len, 0.06, 0.08, 0.15 - 0.02 * (s / len)),
        info: (_s, _l, p, info) => {
          paint(info, SLOT.body, grain(p, 0.03));
          info.pairs.push(foot, 1);
        },
      });
      blob(b, pu, pv, F.clone().add(new Vector3(0, -0.39, 0.2)), new Vector3(0.18, 0.12, 0.25), (d, p, info) => {
        paint(info, SLOT.body, grain(p, 0.03));
        const t = toes(d);
        if (t > 0) overlay(info, TOE, t);
        info.pairs.push(foot, 1);
      }, 0.4);
    });
  }
}

// ---------------------------------------------------------------- wings

interface Col { p: Vector3; pairs: number[]; finger: number; inner: boolean }

function wingColumns(side: number, hi: boolean): { cols: Col[]; fingerCols: number[] } {
  const m = (v: Vector3) => new Vector3(v.x * side, v.y, v.z);
  const W = m(WING.W);
  const F1 = m(WING.F1), F2 = m(WING.F2), F3 = m(WING.F3), H = m(WING.H), S = m(WING.S), E = m(WING.E);
  const fa = side > 0 ? DB.fingerAL : DB.fingerAR;
  const fb = side > 0 ? DB.fingerBL : DB.fingerBR;
  const fc = side > 0 ? DB.fingerCL : DB.fingerCR;
  const up = side > 0 ? DB.wingUpL : DB.wingUpR;
  const fore = side > 0 ? DB.wingForeL : DB.wingForeR;
  const cols: Col[] = [];
  const fingerCols: number[] = [];
  const seg = (A: Vector3, B: Vector3, n: number, depth: number, wa: number[], wb: number[], inner: boolean, includeEnd: boolean) => {
    const mid = A.clone().add(B).multiplyScalar(0.5);
    const inward = W.clone().sub(mid).normalize().multiplyScalar(depth * A.distanceTo(B));
    for (let i = 0; i < n + (includeEnd ? 1 : 0); i++) {
      const s = i / n;
      // Scallops: each edge bows in towards the wrist, a little fuller near its outer tip.
      const bow = Math.sin(Math.PI * Math.pow(s, 0.9));
      const p = A.clone().lerp(B, s).addScaledVector(inward, bow);
      const pairs: number[] = [];
      for (let k = 0; k < wa.length; k += 2) pairs.push(wa[k]!, wa[k + 1]! * (1 - s));
      for (let k = 0; k < wb.length; k += 2) pairs.push(wb[k]!, wb[k + 1]! * s);
      cols.push({ p, pairs, finger: -1, inner });
    }
  };
  const q = hi ? 1 : 0.5;
  const n1 = Math.max(3, Math.round(7 * q)), n2 = Math.max(3, Math.round(6 * q)), n3 = Math.max(3, Math.round(6 * q));
  fingerCols.push(cols.length);
  seg(F1, F2, n1, 0.2, [fa, 1], [fb, 1], false, false);
  fingerCols.push(cols.length);
  seg(F2, F3, n2, 0.22, [fb, 1], [fc, 1], false, false);
  fingerCols.push(cols.length);
  seg(F3, H, n3, 0.16, [fc, 1], [DB.hips, 1], true, false);
  seg(H, S, Math.max(2, Math.round(3 * q)), 0, [DB.hips, 1], [DB.chest, 1], true, false);
  seg(S, E, Math.max(2, Math.round(3 * q)), -0.06, [up, 1], [fore, 1], true, true);
  return { cols, fingerCols };
}

function membrane(b: Builder, side: number, hi: boolean): void {
  const { cols, fingerCols } = wingColumns(side, hi);
  const W = new Vector3(WING.W.x * side, WING.W.y, WING.W.z);
  const fore = side > 0 ? DB.wingForeL : DB.wingForeR;
  const nr = hi ? 6 : 3;
  const nc = cols.length - 1;
  const at = (u: number, v: number, out: Vector3) => {
    const f = u * nc;
    const i = Math.min(nc - 1, Math.floor(f));
    const t = f - i;
    const B = cols[i]!.p.clone().lerp(cols[i + 1]!.p, t);
    const r = Math.pow(v, 0.85);
    out.copy(W).lerp(B, r);
    // Camber: the membrane billows up between the bones.
    const span = Math.min(1, Math.abs(out.x) / 1.2);
    out.y += 0.07 * Math.sin(Math.PI * r) * span * Math.sin(Math.PI * Math.min(1, f / Math.max(1, nc)) * 3) ** 2;
  };
  b.grid(nc, nr, at, (u, v, p, _n, info) => {
    const f = u * nc;
    const i = Math.min(nc - 1, Math.floor(f));
    const t = f - i;
    const A = cols[i]!, Bc = cols[i + 1]!;
    let dFinger = Infinity;
    for (const fcI of fingerCols) dFinger = Math.min(dFinger, Math.abs(f - fcI));
    const vein = Math.exp(-dFinger * dFinger / 0.35) * smooth(0.05, 0.3, v);
    const edge = smooth(0.86, 1, v);
    const shade = (1.0 - 0.06 * vein + 0.05 * smooth(0.3, 0.8, v) - 0.15 * edge) * grain(p, 0.025, 4);
    // Body colour runs out along the bones and round the scalloped rim, so the wing has a drawn edge.
    paint2(info, SLOT.wing, SLOT.body, Math.min(1, 0.75 * vein + 0.85 * edge + 0.35 * smooth(0.25, 0, v)), shade);
    info.part = 2;
    info.local.set(v, vein, 0);
    const pairs: number[] = [];
    for (let k = 0; k < A.pairs.length; k += 2) pairs.push(A.pairs[k]!, A.pairs[k + 1]! * (1 - t));
    for (let k = 0; k < Bc.pairs.length; k += 2) pairs.push(Bc.pairs[k]!, Bc.pairs[k + 1]! * t);
    if (A.inner || Bc.inner) {
      // Inner panel: the wrist end follows the forearm, the far edge the body or arm.
      const r = Math.pow(v, 0.7);
      for (let k = 1; k < pairs.length; k += 2) pairs[k]! *= r;
      pairs.push(fore, 1 - r);
    }
    info.pairs.push(...pairs);
  }, (_v, out) => out.copy(W).add(new Vector3(-0.4 * side, -0.4, -0.4)));
}

function wingBones(b: Builder, side: number, hi: boolean): void {
  const m = (v: Vector3) => new Vector3(v.x * side, v.y, v.z);
  const S = m(WING.S), E = m(WING.E), W = m(WING.W);
  const up = side > 0 ? DB.wingUpL : DB.wingUpR;
  const fore = side > 0 ? DB.wingForeL : DB.wingForeR;
  const fingers = side > 0 ? [DB.fingerAL, DB.fingerBL, DB.fingerCL] : [DB.fingerAR, DB.fingerBR, DB.fingerCR];
  const nu = hi ? 7 : 5;
  const sE = S.distanceTo(E) + 0.2;
  tube(b, nu, hi ? 10 : 6, {
    points: [S.clone().add(new Vector3(-0.22 * side, -0.06, -0.02)), S, E, W, W.clone().add(W.clone().sub(E).normalize().multiplyScalar(0.06))],
    ref: new Vector3(0, 1, 0),
    radius: (s, len) => capped(s, len, 0, 0.06, 0.11 - 0.045 * smooth(0, len, s) + 0.02 * Math.exp(-((s - sE) ** 2) / 0.01)),
    info: (s, _len, p, info) => {
      paint(info, SLOT.body, 0.86 * grain(p, 0.03));
      const wr = 1 - smooth(0.05, 0.3, s);
      const wf = smooth(sE - 0.12, sE + 0.12, s);
      info.pairs.push(DB.chest, wr, up, (1 - wr) * (1 - wf), fore, wf);
    },
  });
  const tips = [m(WING.F1), m(WING.F2), m(WING.F3)];
  for (let i = 0; i < 3; i++) {
    const tip = tips[i]!;
    const mid = W.clone().lerp(tip, 0.5).add(new Vector3(0, 0.05, 0)).addScaledVector(new Vector3(0, 0, 1), 0.06);
    tube(b, hi ? 5 : 4, hi ? 6 : 3, {
      points: [W.clone().addScaledVector(tip.clone().sub(W).normalize(), -0.05), W, mid, tip],
      ref: new Vector3(0, 1, 0),
      radius: (s, len) => capped(s, len, 0, 0.035, 0.068 - 0.04 * (s / len)),
      info: (s, len, p, info) => {
        paint2(info, SLOT.body, SLOT.horn, smooth(len - 0.12, len - 0.02, s), 0.88 * grain(p, 0.03));
        info.pairs.push(fingers[i]!, 1);
      },
    });
  }
  // A little honey thumb claw at the wrist.
  const fwd = W.clone().sub(E).normalize();
  const thumbDir = new Vector3(0.25 * side, 0.35, 1).normalize();
  tube(b, hi ? 4 : 3, hi ? 3 : 2, {
    points: [W.clone().addScaledVector(fwd, -0.02), W.clone().addScaledVector(thumbDir, 0.08), W.clone().addScaledVector(thumbDir, 0.16).add(new Vector3(0, -0.03, 0))],
    ref: new Vector3(0, 1, 0),
    radius: (s, len) => capped(s, len, 0, 0.03, 0.045 - 0.025 * (s / len)),
    info: (_s, _l, _p, info) => {
      paint(info, SLOT.horn, 0.95);
      info.pairs.push(fore, 1);
    },
  });
}

// ---------------------------------------------------------------- assembly

export type Detail = 'high' | 'low';

export function buildDragonGeometry(detail: Detail): BufferGeometry {
  const b = new Builder();
  const hi = detail === 'high';
  body(b, hi ? 20 : 14, hi ? 32 : 22);
  head(b, hi ? 24 : 16, hi ? 14 : 10);
  jaw(b, hi ? 14 : 8, hi ? 7 : 5);
  if (hi) teeth(b, 5, 3);
  eyes(b, hi ? 14 : 10, hi ? 7 : 4);
  nostrils(b, hi ? 5 : 4, hi ? 3 : 2);
  puffs(b, hi ? 5 : 4, hi ? 3 : 2);
  ears(b, hi ? 8 : 5, hi ? 7 : 4);
  horns(b, hi ? 6 : 5, hi ? 5 : 3);
  plates(b, hi);
  tailLeaf(b, hi ? 8 : 5, hi ? 7 : 4);
  saddle(b, hi ? 12 : 8, hi ? 7 : 5);
  saddleTrim(b, hi);
  legs(b, hi);
  for (const side of [1, -1]) wingBones(b, side, hi);
  const bodyEnd = b.idx.length;
  for (const side of [1, -1]) membrane(b, side, hi);
  return b.build([bodyEnd, b.idx.length]);
}

/** Saddle seat in bind space: the top of the pad on the spine, at its centre. */
export function saddleTop(out: Vector3): Vector3 {
  bodyPoint(SADDLE_KC, 0, out, false);
  return out.add(new Vector3(0, 0.062, 0));
}
