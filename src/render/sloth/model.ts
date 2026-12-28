import {
  Bone,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  DataTexture,
  Float32BufferAttribute,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  RGBAFormat,
  SRGBColorSpace,
  Uint16BufferAttribute,
  UnsignedByteType,
  Vector3,
  type Material,
  type WebGLProgramParametersWithUniforms,
} from 'three';

/** Sloth body plan, bind pose, metres. Root at the ground between the feet, facing +Z, his right is -X. */
export const COL = {
  fur: new Color('#9A7352'),
  belly: new Color('#C9A67C'),
  back: new Color('#74543B'),
  moss: new Color('#7FA650'),
  mossDark: new Color('#5E8A3C'),
  cream: new Color('#F3E3C3'),
  patch: new Color('#4B3426'),
  claw: new Color('#E9DCC4'),
  sole: new Color('#5A4032'),
  rim: new Color('#FFE3B0'),
};

export const BONE = {
  root: 0, hips: 1, spine: 2, chest: 3, head: 4,
  upperArmL: 5, foreArmL: 6, handL: 7,
  upperArmR: 8, foreArmR: 9, handR: 10,
  thighL: 11, shinL: 12, footL: 13,
  thighR: 14, shinR: 15, footR: 16,
} as const;
export const BONE_COUNT = 17;

const PARENT = [-1, 0, 1, 2, 3, 3, 5, 6, 3, 8, 9, 1, 11, 12, 1, 14, 15];

/** Joint positions in bind space (left side; the right side mirrors x). */
export const J = {
  hips: new Vector3(0, 0.42, -0.02),
  spine: new Vector3(0, 0.62, 0),
  chest: new Vector3(0, 0.84, 0.01),
  head: new Vector3(0, 1.03, 0.07),
  headCentre: new Vector3(0, 1.2, 0.1),
  shoulder: new Vector3(0.185, 0.9, -0.01),
  elbow: new Vector3(0.353, 0.564, 0.002),
  wrist: new Vector3(0.431, 0.222, 0.026),
  hip: new Vector3(0.12, 0.33, 0.0),
  knee: new Vector3(0.135, 0.215, 0.035),
  ankle: new Vector3(0.135, 0.105, 0.0),
};
const RIM_FUR = new Color('#D9BE94');
/** Head ellipsoid half extents. */
export const HEAD = { rx: 0.3, ry: 0.225, rz: 0.25, front: 0.86 };
export const LEG = { thigh: J.hip.distanceTo(J.knee), shin: J.knee.distanceTo(J.ankle) };


function mirror(v: Vector3, side: number): Vector3 {
  return new Vector3(v.x * side, v.y, v.z);
}

export function bindPosition(index: number): Vector3 {
  switch (index) {
    case BONE.root: return new Vector3();
    case BONE.hips: return J.hips.clone();
    case BONE.spine: return J.spine.clone();
    case BONE.chest: return J.chest.clone();
    case BONE.head: return J.head.clone();
    case BONE.upperArmL: return J.shoulder.clone();
    case BONE.foreArmL: return J.elbow.clone();
    case BONE.handL: return J.wrist.clone();
    case BONE.upperArmR: return mirror(J.shoulder, -1);
    case BONE.foreArmR: return mirror(J.elbow, -1);
    case BONE.handR: return mirror(J.wrist, -1);
    case BONE.thighL: return J.hip.clone();
    case BONE.shinL: return J.knee.clone();
    case BONE.footL: return J.ankle.clone();
    case BONE.thighR: return mirror(J.hip, -1);
    case BONE.shinR: return mirror(J.knee, -1);
    default: return mirror(J.ankle, -1);
  }
}

export function createBones(): Bone[] {
  const bones: Bone[] = [];
  for (let i = 0; i < BONE_COUNT; i++) {
    const bone = new Bone();
    bone.name = Object.keys(BONE)[i] ?? `b${i}`;
    const p = bindPosition(i);
    const parent = PARENT[i] ?? -1;
    if (parent >= 0) {
      p.sub(bindPosition(parent));
      bones[parent]!.add(bone);
    }
    bone.position.copy(p);
    bones.push(bone);
  }
  for (const i of [BONE.head, BONE.spine, BONE.chest, BONE.hips]) bones[i]!.rotation.order = 'YXZ';
  bones[BONE.root]!.rotation.order = 'ZXY';
  return bones;
}

// ---------------------------------------------------------------- noise

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. Build-time only. */
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  let out = 0;
  for (let c = 0; c < 8; c++) {
    const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
    const w = (dx ? sx : 1 - sx) * (dy ? sy : 1 - sy) * (dz ? sz : 1 - sz);
    out += w * hash3(xi + dx, yi + dy, zi + dz);
  }
  return out;
}

export function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------- face

function sdHeart(px: number, py: number): number {
  px = Math.abs(px);
  if (py + px > 1) return Math.hypot(px - 0.25, py - 0.75) - Math.SQRT2 / 4;
  const a = px * px + (py - 1) * (py - 1);
  const m = 0.5 * Math.max(px + py, 0);
  const b = (px - m) * (px - m) + (py - m) * (py - m);
  return Math.sqrt(Math.min(a, b)) * Math.sign(px - py);
}

/** Uneven capsule from a (radius ra) to b (radius rb). */
function sdTaper(px: number, py: number, ax: number, ay: number, bx: number, by: number, ra: number, rb: number): number {
  const vx = bx - ax, vy = by - ay;
  const t = Math.min(1, Math.max(0, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
  const r = ra + (rb - ra) * t;
  return Math.hypot(px - ax - vx * t, py - ay - vy * t) - r;
}

export const EYE = { fx: 0.335, fy: 0.13, radius: 0.052 };
export const NOSE = { fx: 0, fy: -0.13 };

/** Face layers at face coordinates (unit sphere x, y of the head, front half). */
export function faceLayers(fx: number, fy: number) {
  const heart = sdHeart(fx / 1.78, (fy + 0.98) / 1.5) * 1.5;
  const mask = 1 - smooth(-0.05, 0.06, heart);
  const ax = Math.abs(fx);
  const patchD = sdTaper(ax, fy, 0.25, 0.17, 0.84, -0.14, 0.125, 0.065);
  const patch = 1 - smooth(-0.025, 0.025, patchD);
  const blush = Math.exp(-((ax - 0.5) ** 2 + (fy + 0.3) ** 2 * 1.8) / 0.012) * mask;
  const muzzle = Math.exp(-((fx * fx) / 0.09 + ((fy + 0.3) ** 2) / 0.05)) * mask;
  return { mask, patch, blush, muzzle, heart };
}

const FACE_RES = 256;

/** Front-projected face texture over face coordinates [-1, 1]^2; alpha 0 means plain fur. */
export function createFaceTexture(): DataTexture {
  const data = new Uint8Array(FACE_RES * FACE_RES * 4);
  const cream = COL.cream, patch = COL.patch;
  const blush = new Color('#F2A08E');
  const light = new Color('#FBF3E2');
  const c = new Color();
  for (let j = 0; j < FACE_RES; j++) {
    for (let i = 0; i < FACE_RES; i++) {
      const fx = (i + 0.5) / FACE_RES * 2 - 1;
      const fy = (j + 0.5) / FACE_RES * 2 - 1;
      const L = faceLayers(fx, fy);
      const edge = i < 2 || j < 2 || i > FACE_RES - 3 || j > FACE_RES - 3;
      c.copy(cream).lerp(light, L.muzzle * 0.8).lerp(blush, Math.min(1, L.blush * 0.55));
      c.lerp(patch, L.patch);
      let a = Math.max(L.mask, L.patch);
      if (L.patch > 0.001 && L.mask < 0.5) c.copy(patch);
      if (edge) a = 0;
      const o = (j * FACE_RES + i) * 4;
      data[o] = Math.round(c.r * 255);
      data[o + 1] = Math.round(c.g * 255);
      data[o + 2] = Math.round(c.b * 255);
      data[o + 3] = Math.round(a * 255);
    }
  }
  // Colours were built in linear space by Color; store as sRGB bytes.
  for (let o = 0; o < data.length; o += 4) {
    for (let k = 0; k < 3; k++) {
      const v = data[o + k]! / 255;
      data[o + k] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    }
  }
  const tex = new DataTexture(data, FACE_RES, FACE_RES, RGBAFormat, UnsignedByteType);
  tex.colorSpace = SRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------- head surface

/** Head surface point (bind space) for unit-sphere coordinates sx, sy, sz. */
export function headPoint(sx: number, sy: number, sz: number, out: Vector3): Vector3 {
  const cheek = 1 + 0.07 * Math.exp(-((sy + 0.35) ** 2) / 0.12) * smooth(-0.3, 0.4, sz);
  const top = sy > 0 ? 1 - 0.1 * sy * sy : 1;
  const x = HEAD.rx * sx * cheek * top;
  const y = HEAD.ry * sy;
  const z = HEAD.rz * sz * (sz > 0 ? HEAD.front : 1) - 0.03 * sy * sy * (sz > 0 ? 1 : 0);
  return out.set(J.headCentre.x + x, J.headCentre.y + y, J.headCentre.z + z);
}

/** Point on the front of the face at face coordinates, plus outward normal. */
export function facePoint(fx: number, fy: number, out: Vector3, normal?: Vector3): Vector3 {
  const sz = Math.sqrt(Math.max(0.0001, 1 - fx * fx - fy * fy));
  headPoint(fx, fy, sz, out);
  if (normal) {
    const e = 0.002;
    const a = headPoint(fx + e, fy, Math.sqrt(Math.max(0.0001, 1 - (fx + e) ** 2 - fy * fy)), new Vector3());
    const b = headPoint(fx, fy + e, Math.sqrt(Math.max(0.0001, 1 - fx * fx - (fy + e) ** 2)), new Vector3());
    a.sub(out);
    b.sub(out);
    normal.crossVectors(a, b).normalize();
  }
  return out;
}

// ---------------------------------------------------------------- geometry builder

export interface VertexInfo {
  color: Color;
  /** Fur length in metres; 0 means no fur shells. */
  fur: number;
  /** Face coordinates or (-2, -2). */
  faceX: number;
  faceY: number;
  /** 1 on the front of the face, 0 elsewhere. */
  faceW: number;
  bones: [number, number, number, number];
  weights: [number, number, number, number];
}

type SurfaceFn = (u: number, v: number, out: Vector3) => void;
type InfoFn = (u: number, v: number, p: Vector3, n: Vector3, info: VertexInfo) => void;

export class GeoBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  fur: number[] = [];
  face: number[] = [];
  si: number[] = [];
  sw: number[] = [];
  idx: number[] = [];
  private readonly info: VertexInfo = {
    color: new Color(), fur: 0, faceX: 0, faceY: 0, faceW: 0, bones: [0, 0, 0, 0], weights: [1, 0, 0, 0],
  };

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Adds a (nu+1) x (nv+1) grid. inside is a point inside the surface, used to orient normals. */
  grid(nu: number, nv: number, fn: SurfaceFn, info: InfoFn, inside: (v: number, out: Vector3) => void): void {
    const base = this.vertexCount;
    const p = new Vector3(), a = new Vector3(), b = new Vector3(), n = new Vector3(), c = new Vector3();
    const e = 1e-3;
    let flip = false;
    {
      fn(0.31, 0.5, p);
      fn(0.31 + e, 0.5, a);
      fn(0.31, 0.5 + e, b);
      n.crossVectors(a.sub(p), b.sub(p));
      inside(0.5, c);
      flip = n.dot(p.clone().sub(c)) < 0;
    }
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const u = i / nu, v = j / nv;
        fn(u, v, p);
        const vv = Math.min(1 - 2 * e, Math.max(2 * e, v));
        const q = new Vector3();
        fn(u, vv, q);
        fn(u + e, vv, a);
        fn(u, vv + e, b);
        n.crossVectors(a.sub(q), b.sub(q));
        if (n.lengthSq() < 1e-14) {
          inside(v, c);
          n.copy(p).sub(c);
          if (n.lengthSq() < 1e-12) {
            inside(v < 0.5 ? v + 0.1 : v - 0.1, c);
            n.copy(p).sub(c);
          }
        }
        n.normalize();
        if (flip) n.negate();
        this.push(p, n, u, v, info);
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
    info.fur = 0;
    info.faceX = 0;
    info.faceY = 0;
    info.faceW = 0;
    info.bones = [0, 0, 0, 0];
    info.weights = [1, 0, 0, 0];
    info.color.set(0xffffff);
    infoFn(u, v, p, n, info);
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.col.push(info.color.r, info.color.g, info.color.b);
    this.fur.push(info.fur);
    this.face.push(info.faceX, info.faceY, info.faceW);
    let total = 0;
    for (const w of info.weights) total += w;
    for (let k = 0; k < 4; k++) {
      this.si.push(info.bones[k]!);
      this.sw.push(info.weights[k]! / (total || 1));
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3));
    g.setAttribute('aFur', new Float32BufferAttribute(this.fur, 1));
    g.setAttribute('aFace', new Float32BufferAttribute(this.face, 3));
    g.setAttribute('skinIndex', new Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    return g;
  }
}

/** Distributes weights across up to four bones from a list of (bone, weight) pairs. */
function setWeights(info: VertexInfo, pairs: number[]): void {
  const list: [number, number][] = [];
  for (let k = 0; k < pairs.length; k += 2) if (pairs[k + 1]! > 1e-4) list.push([pairs[k]!, pairs[k + 1]!]);
  list.sort((x, y) => y[1] - x[1]);
  for (let k = 0; k < 4; k++) {
    info.bones[k] = list[k]?.[0] ?? 0;
    info.weights[k] = list[k]?.[1] ?? 0;
  }
}

function furTint(info: VertexInfo, p: Vector3, amount = 0.08): void {
  const n = noise3(p.x * 9, p.y * 9, p.z * 9);
  info.color.multiplyScalar(1 - amount + n * amount * 2);
}

// ---------------------------------------------------------------- body parts

/** Pear-shaped torso radii at height y: half width, front depth, back depth. */
export function torsoProfile(v: number): { y: number; rx: number; rzf: number; rzb: number } {
  const y = 0.6 - 0.44 * Math.cos(Math.PI * v);
  const env = Math.pow(Math.sin(Math.PI * v), 0.72);
  const w = 0.34 - 0.18 * smooth(0.2, 0.95, v);
  return { y, rx: env * w, rzf: env * (w * 0.92 + 0.02 * Math.sin(Math.PI * v)), rzb: env * w * 0.86 };
}

/** Back surface of the bare torso (bind space, negative z) at x, y; 0 off the sides. */
export function bodyBackZ(x: number, y: number): number {
  const v = Math.acos(Math.min(1, Math.max(-1, (0.6 - y) / 0.44))) / Math.PI;
  const p = torsoProfile(v);
  if (p.rx < 1e-4) return -0.01;
  return -p.rzb * Math.sqrt(Math.max(0, 1 - (x / p.rx) ** 2)) - 0.01;
}

/** How far the folded leaf sits off the skin: just clear of the short fur beneath it. */
export const CAPE_CLEAR = 0.05;
/** Where the twig clasp gathers the folded leaf at the top of his back, a little to his left. */
export const CLASP = new Vector3(0.045, 0.945, bodyBackZ(0.045, 0.945) - CAPE_CLEAR);

/** Torso skin weights by bind height, shared with the folded cape so both bend together. */
export function torsoWeights(y: number): { hips: number; spine: number; chest: number } {
  const hips = 1 - smooth(0.36, 0.6, y);
  const chest = smooth(0.66, 0.92, y);
  return { hips, spine: Math.max(0, 1 - hips - chest), chest };
}

/** Fur cover mask, 0..1: 1 where the folded leaf lies and the fur must stay short. */
export type CoverFn = (p: Vector3) => number;

function torso(b: GeoBuilder, nu: number, nv: number, cover?: CoverFn): void {
  b.grid(nu, nv, (u, v, out) => {
    const t = u * Math.PI * 2;
    const pr = torsoProfile(v);
    const c = Math.cos(t);
    const rz = c > 0 ? pr.rzf : pr.rzb;
    out.set(pr.rx * Math.sin(t), pr.y, rz * c - 0.01);
  }, (u, v, p, _n, info) => {
    const c = Math.cos(u * Math.PI * 2);
    // A clear pale belly oval, so he reads as a sloth and not a bear.
    const e = (p.x / 0.215) ** 2 + ((p.y - 0.55) / 0.36) ** 2;
    const belly = (1 - smooth(0.8, 0.98, e + 0.04 * (noise3(p.x * 18, p.y * 18, 2) - 0.5))) * smooth(0.05, 0.4, c);
    const back = smooth(-0.1, -0.85, c);
    // Flanks a shade deeper than the belly so the step between them reads.
    info.color.copy(COL.fur).lerp(COL.back, back * 0.8 + 0.25 * (1 - back) * smooth(-0.2, 0.5, c)).lerp(COL.belly, belly);
    furTint(info, p, 0.06);
    const moss = shoulderMoss(p);
    info.color.lerp(COL.moss, moss);
    info.fur = 0.05 + 0.02 * back - 0.012 * belly + 0.015 * moss;
    const under = cover ? cover(p) : 0;
    info.fur = lerp(info.fur, 0.017, under);
    const y = p.y;
    const tw = torsoWeights(y);
    const wHead = smooth(0.98, 1.08, y) * 0.6;
    setWeights(info, [BONE.hips, tw.hips, BONE.spine, tw.spine, BONE.chest, tw.chest * (1 - wHead), BONE.head, tw.chest * wHead]);
  }, (v, out) => out.set(0, torsoProfile(v).y, 0));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function shoulderMoss(p: Vector3): number {
  const n = noise3(p.x * 14 + 3, p.y * 14, p.z * 14);
  const dl = Math.hypot(p.x - 0.17, p.y - 0.96, p.z + 0.06);
  const dr = Math.hypot(p.x + 0.15, p.y - 0.97, p.z + 0.08);
  const near = Math.max(1 - smooth(0.06, 0.15, dl), (1 - smooth(0.04, 0.12, dr)) * 0.8);
  return smooth(0.35, 0.65, near * (0.6 + n * 0.8)) * 0.85;
}

function head(b: GeoBuilder, nu: number, nv: number): void {
  b.grid(nu, nv, (u, v, out) => {
    const t = u * Math.PI * 2;
    const ph = Math.PI * v;
    headPoint(Math.sin(ph) * Math.sin(t), -Math.cos(ph), Math.sin(ph) * Math.cos(t), out);
  }, (u, v, p, _n, info) => {
    const t = u * Math.PI * 2;
    const ph = Math.PI * v;
    const sx = Math.sin(ph) * Math.sin(t), sy = -Math.cos(ph), sz = Math.sin(ph) * Math.cos(t);
    const back = smooth(0.0, -0.8, sz);
    info.color.copy(COL.fur).lerp(COL.back, back * 0.55);
    furTint(info, p, 0.06);
    // Pale fur round the outline seen from behind, so the head separates from the body.
    const viewDot = (sy * 0.38 - sz * 0.92);
    const outline = (1 - smooth(0.12, 0.62, Math.abs(viewDot))) * (1 - smooth(-0.3, -0.04, sz));
    info.color.lerp(RIM_FUR, outline * 0.6);
    // Tufts of fur where ears would be.
    const ear = Math.exp(-(((Math.abs(sx) - 0.84) ** 2) + (sy - 0.34) ** 2 + (sz + 0.14) ** 2) / 0.018);
    info.color.lerp(RIM_FUR, ear * 0.22 * (1 - smooth(-0.1, 0.2, sz)));
    const topMoss = smooth(0.66, 0.84, sy + 0.1 * (noise3(p.x * 20, p.y * 20, p.z * 20) - 0.5)) * smooth(-0.75, -0.05, sz);
    info.color.lerp(COL.moss, topMoss * 0.9);
    let fur = 0.04 + 0.012 * back + 0.035 * topMoss + 0.06 * ear;
    info.faceX = sx;
    info.faceY = sy;
    info.faceW = smooth(-0.25, 0.05, sz);
    if (sz > 0.0) {
      const L = faceLayers(sx, sy);
      const covered = Math.max(L.mask, L.patch);
      const ruff = Math.exp(-(L.heart * L.heart) / 0.006) * (1 - L.patch) * smooth(0.0, 0.4, sz);
      fur = fur * (1 - covered * 0.86) + ruff * 0.012;
      fur *= smooth(-0.02, 0.25, sz) * 0.3 + 0.7;
    }
    info.fur = fur;
    setWeights(info, [BONE.head, 1]);
  }, (_v, out) => out.copy(J.headCentre));
}

interface TubeSpec {
  points: Vector3[];
  radius: (s: number, len: number) => number;
  /** Which joints (arc length positions) split the weights. */
  weights: (s: number, len: number, info: VertexInfo) => void;
  colour: (s: number, len: number, p: Vector3, info: VertexInfo) => void;
  ref?: Vector3;
}

function tube(b: GeoBuilder, nu: number, nv: number, spec: TubeSpec): number {
  const curve = new CatmullRomCurve3(spec.points, false, 'centripetal');
  const len = curve.getLength();
  const ref = spec.ref ?? new Vector3(0, 0, 1);
  const T = new Vector3(), N = new Vector3(), B = new Vector3(), C = new Vector3();
  const frame = (v: number) => {
    const s = Math.min(1, Math.max(0, v));
    curve.getPointAt(s, C);
    curve.getTangentAt(s, T);
    N.crossVectors(T, ref).normalize();
    B.crossVectors(T, N).normalize();
  };
  b.grid(nu, nv, (u, v, out) => {
    frame(v);
    const r = spec.radius(v * len, len);
    const t = u * Math.PI * 2;
    out.copy(C).addScaledVector(N, Math.cos(t) * r).addScaledVector(B, Math.sin(t) * r);
  }, (_u, v, p, _n, info) => {
    spec.colour(v * len, len, p, info);
    spec.weights(v * len, len, info);
  }, (v, out) => {
    frame(v);
    out.copy(C);
  });
  return len;
}

/** Radius profile with rounded ends: r0 at start, then body, cap at the end. */
function capped(s: number, len: number, start: number, end: number, body: (s: number) => number): number {
  let r = body(s);
  if (s < start) r *= Math.sqrt(Math.max(0, 1 - ((start - s) / start) ** 2));
  if (s > len - end) r *= Math.sqrt(Math.max(0, 1 - ((s - (len - end)) / end) ** 2));
  return Math.max(r, 0);
}

function arm(b: GeoBuilder, side: number, nu: number, nv: number): void {
  const S = mirror(J.shoulder, side), E = mirror(J.elbow, side), W = mirror(J.wrist, side);
  const dir2 = W.clone().sub(E).normalize();
  const S0 = S.clone().add(new Vector3(-0.07 * side, 0.03, 0));
  const P = W.clone().addScaledVector(dir2, 0.105);
  const pts = [S0, S, E, W, P];
  const sS = S0.distanceTo(S), sE = sS + S.distanceTo(E), sW = sE + E.distanceTo(W);
  const up = side > 0 ? BONE.upperArmL : BONE.upperArmR;
  const fore = side > 0 ? BONE.foreArmL : BONE.foreArmR;
  const hand = side > 0 ? BONE.handL : BONE.handR;
  tube(b, nu, nv, {
    points: pts,
    radius: (s, len) => capped(s, len, 0.06, 0.06, (x) => {
      const t = (x - sS) / (sW - sS);
      // Long arms with heavy forearms and a round mitten of a paw.
      let r = 0.086 - 0.034 * smooth(0, 1, t) + 0.015 * Math.exp(-((t - 0.7) ** 2) / 0.02);
      r += 0.015 * Math.exp(-((x - (sW + 0.05)) ** 2) / 0.0014);
      return r;
    }),
    weights: (s, _len, info) => {
      const wc = 1 - smooth(sS - 0.05, sS + 0.06, s);
      const wf = smooth(sE - 0.06, sE + 0.06, s);
      const wh = smooth(sW - 0.03, sW + 0.035, s);
      setWeights(info, [BONE.chest, wc, up, (1 - wc) * (1 - wf), fore, wf * (1 - wh), hand, wh]);
    },
    colour: (s, _len, p, info) => {
      const paw = smooth(sW - 0.02, sW + 0.05, s);
      info.color.copy(COL.fur).lerp(COL.back, 0.25 + paw * 0.35);
      furTint(info, p);
      info.color.lerp(COL.moss, shoulderMoss(p) * 0.8);
      info.fur = (0.058 - 0.012 * smooth(sS, sW, s)) * (1 - paw * 0.75);
    },
  });
  // Three soft claws rooted deep in the paw, thick at the base and hooking gently toward the palm.
  const medial = new Vector3(-side, 0, 0);
  for (let k = -1; k <= 1; k++) {
    const z = new Vector3(0, 0, k * 0.025);
    const long = 1 - Math.abs(k) * 0.14;
    const root = W.clone().addScaledVector(dir2, 0.04).add(z);
    const exit = W.clone().addScaledVector(dir2, 0.095).addScaledVector(medial, 0.008).add(z);
    const mid = W.clone().addScaledVector(dir2, 0.095 + 0.04 * long).addScaledVector(medial, 0.016).add(z);
    const tip = W.clone().addScaledVector(dir2, 0.095 + 0.068 * long).addScaledVector(medial, 0.045).addScaledVector(z, 1.1);
    tube(b, 8, 6, {
      points: [root, exit, mid, tip],
      ref: new Vector3(0, 0, 1),
      radius: (s, len) => capped(s, len, 0.004, 0.005, (x) => 0.0035 + 0.016 * (1 - x / len) ** 1.2),
      weights: (_s, _l, info) => setWeights(info, [hand, 1]),
      colour: (s, len, _p, info) => {
        info.color.copy(COL.claw).multiplyScalar(0.82 + 0.18 * (s / len));
        info.fur = 0;
      },
    });
  }
}

function leg(b: GeoBuilder, side: number, nu: number, nv: number): void {
  const H = mirror(J.hip, side), K = mirror(J.knee, side), A = mirror(J.ankle, side);
  const H0 = H.clone().add(new Vector3(-0.04 * side, 0.09, -0.01));
  const A1 = A.clone().add(new Vector3(0, -0.04, 0.02));
  const sH = H0.distanceTo(H), sK = sH + H.distanceTo(K), sA = sK + K.distanceTo(A);
  const thigh = side > 0 ? BONE.thighL : BONE.thighR;
  const shin = side > 0 ? BONE.shinL : BONE.shinR;
  const foot = side > 0 ? BONE.footL : BONE.footR;
  tube(b, nu, nv, {
    points: [H0, H, K, A, A1],
    radius: (s, len) => capped(s, len, 0.05, 0.05, (x) => 0.105 - 0.02 * smooth(sH, sA, x)),
    weights: (s, _len, info) => {
      const wh = 1 - smooth(sH - 0.06, sH + 0.03, s);
      const wk = smooth(sK - 0.04, sK + 0.04, s);
      const wa = smooth(sA - 0.02, sA + 0.03, s);
      setWeights(info, [BONE.hips, wh, thigh, (1 - wh) * (1 - wk), shin, wk * (1 - wa), foot, wa]);
    },
    colour: (_s, _len, p, info) => {
      info.color.copy(COL.fur).lerp(COL.back, 0.2);
      furTint(info, p);
      info.fur = 0.045;
    },
  });
  // Big soft foot.
  const fc = new Vector3(0.14 * side, 0.072, 0.06);
  const fr = new Vector3(0.1, 0.07, 0.155);
  b.grid(nu, Math.round(nv * 0.8), (u, v, out) => {
    const t = u * Math.PI * 2, ph = Math.PI * v;
    let y = -Math.cos(ph);
    const x = Math.sin(ph) * Math.sin(t);
    const z = Math.sin(ph) * Math.cos(t);
    if (y < 0) y *= 0.62;
    const toe = 1 + 0.12 * smooth(0.2, 1, z);
    out.set(fc.x + x * fr.x * toe, fc.y + y * fr.y, fc.z + z * fr.z);
  }, (_u, v, p, _n, info) => {
    const sole = 1 - smooth(0.22, 0.42, v);
    info.color.copy(COL.fur).lerp(COL.back, 0.35).lerp(COL.sole, sole);
    furTint(info, p, 0.05);
    info.fur = 0.022 * (1 - sole);
    setWeights(info, [foot, 1]);
  }, (_v, out) => out.copy(fc));
  for (let k = -1; k <= 1; k++) {
    const base = new Vector3(fc.x + k * 0.045, 0.055, fc.z + 0.125 - Math.abs(k) * 0.015);
    tube(b, 6, 4, {
      points: [base.clone().add(new Vector3(0, 0.01, -0.03)), base, base.clone().add(new Vector3(0, -0.012, 0.035)), base.clone().add(new Vector3(0, -0.035, 0.05))],
      radius: (s, len) => capped(s, len, 0.004, 0.006, (x) => 0.014 * (1 - 0.7 * x / len)),
      weights: (_s, _l, info) => setWeights(info, [foot, 1]),
      colour: (_s, _l, _p, info) => {
        info.color.copy(COL.claw).multiplyScalar(0.85);
        info.fur = 0;
      },
    });
  }
}

/** Mossy sprigs curling out of the top of the head. */
function tuft(b: GeoBuilder): void {
  const top = new Vector3();
  headPoint(0, 0.97, 0.2, top);
  // dx, dz, length, radius, curl, lean back: a big mossy crown that reads from behind.
  const specs = [
    [0, 0.0, 0.16, 0.044, 0.15, 0.1], [0.055, -0.02, 0.13, 0.038, 1.3, 0.3], [-0.055, -0.025, 0.125, 0.038, -1.3, 0.35],
    [0.025, 0.05, 0.095, 0.034, 0.9, -0.1], [-0.03, 0.045, 0.09, 0.034, -0.9, -0.1],
    [0.035, -0.075, 0.11, 0.036, 0.8, 1.0], [-0.04, -0.08, 0.105, 0.036, -0.8, 1.0], [0, -0.05, 0.12, 0.04, 0, 1.25],
  ];
  for (const [dx, dz, len, rad, curl, lean] of specs) {
    const base = top.clone().add(new Vector3(dx!, -0.045 - 0.25 * Math.abs(dz!), dz!));
    const up = new Vector3(dx! * 3 + curl! * 0.3, 1, 0.25 - lean!).normalize();
    const mid = base.clone().addScaledVector(up, len! * 0.55);
    const tip = base.clone().addScaledVector(up, len! * 0.85).add(new Vector3(curl! * 0.035, -0.005, 0.06 - 0.1 * lean!));
    const hook = tip.clone().add(new Vector3(curl! * 0.016, -0.022, 0.016 - 0.035 * lean!));
    tube(b, 10, 12, {
      points: [base.clone().add(new Vector3(0, -0.03, 0)), base, mid, tip, hook],
      ref: new Vector3(1, 0, 0),
      radius: (s, l) => capped(s, l, 0.012, 0.02, (x) => rad! * (1 - 0.55 * (x / l) ** 1.4)),
      weights: (_s, _l, info) => setWeights(info, [BONE.head, 1]),
      colour: (s, l, p, info) => {
        info.color.copy(COL.mossDark).lerp(COL.moss, smooth(0, 0.6, s / l)).lerp(new Color('#B9D77E'), smooth(0.65, 1, s / l) * 0.6);
        info.color.multiplyScalar(0.85 + 0.3 * noise3(p.x * 160, p.y * 160, p.z * 160));
        info.fur = 0;
      },
    });
  }
}

/** A little forked twig pinned through the gathered leaf at the top of his back. */
function clasp(b: GeoBuilder): void {
  const c = CLASP.clone().add(new Vector3(0, 0, -0.012));
  const across = new Vector3(1, 0.42, -0.1).normalize();
  const bend = new Vector3(0, 0.012, -0.012);
  const wood = new Color('#7A4E31'), light = new Color('#A8774F');
  const pts = [-0.09, -0.045, 0, 0.045, 0.085].map((t, i) => c.clone().addScaledVector(across, t).addScaledVector(bend, i === 2 ? 1 : 0));
  const sk = (_s: number, _l: number, info: VertexInfo) => setWeights(info, [BONE.chest, 1]);
  tube(b, 8, 10, {
    points: pts,
    ref: new Vector3(0, 0, 1),
    radius: (s, l) => capped(s, l, 0.01, 0.008, (x) => 0.016 - 0.004 * (x / l) + 0.004 * Math.exp(-((x - l * 0.62) ** 2) / 0.0002)),
    weights: sk,
    colour: (s, l, p, info) => {
      info.color.copy(wood).lerp(light, 0.5 * noise3(p.x * 90, p.y * 90, p.z * 90) + 0.3 * smooth(0.8, 1, s / l));
      info.fur = 0;
    },
  });
  // A short fork with a bud.
  const f0 = pts[3]!.clone();
  const f1 = f0.clone().add(new Vector3(0.012, 0.03, -0.012));
  const f2 = f1.clone().add(new Vector3(0.01, 0.022, -0.004));
  tube(b, 6, 5, {
    points: [f0.clone().addScaledVector(across, -0.01), f0, f1, f2],
    ref: new Vector3(0, 0, 1),
    radius: (s, l) => capped(s, l, 0.004, 0.009, (x) => 0.0075 - 0.003 * (x / l) + 0.004 * smooth(0.75, 0.95, x / l)),
    weights: sk,
    colour: (s, l, _p, info) => {
      info.color.copy(wood).lerp(COL.moss, smooth(0.65, 0.85, s / l));
      info.fur = 0;
    },
  });
}

export type Detail = 'base' | 'shell';

/**
 * The whole furry body as one skinned geometry. 'shell' builds a lighter version without claws or tuft.
 * cover marks where the folded leaf lies, so the fur there stays short.
 */
export function buildBodyGeometry(detail: Detail, cover?: CoverFn): BufferGeometry {
  const b = new GeoBuilder();
  const hi = detail === 'base';
  torso(b, hi ? 36 : 22, hi ? 22 : 13, cover);
  head(b, hi ? 40 : 26, hi ? 28 : 16);
  for (const side of [1, -1]) {
    arm(b, side, hi ? 14 : 9, hi ? 26 : 15);
    leg(b, side, hi ? 14 : 9, hi ? 10 : 6);
  }
  if (hi) {
    tuft(b);
    clasp(b);
  }
  const g = b.build();
  if (!hi) return stripUnfurred(g);
  return g;
}

/** Removes triangles whose vertices all have no fur. */
function stripUnfurred(g: BufferGeometry): BufferGeometry {
  const fur = g.getAttribute('aFur');
  const index = g.getIndex()!;
  const keep: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b2 = index.getX(i + 1), c = index.getX(i + 2);
    if (fur.getX(a) + fur.getX(b2) + fur.getX(c) > 0.001) keep.push(a, b2, c);
  }
  g.setIndex(keep);
  return g;
}

// ---------------------------------------------------------------- materials

const RIM_UNIFORMS = { uRimColor: { value: COL.rim.clone() } };

/** Adds a subtle warm fresnel rim to any standard material. */
export function rimChunk(strength: number): string {
  return `
  {
    vec3 rimView = vViewPosition * inversesqrt( max( dot( vViewPosition, vViewPosition ), 1e-8 ) );
    float rimF = 1.0 - saturate( dot( normal, rimView ) );
    outgoingLight += uRimColor * pow( rimF, 3.0 ) * ${strength.toFixed(3)};
  }
  #include <opaque_fragment>`;
}

export function injectRim(shader: WebGLProgramParametersWithUniforms, strength: number): void {
  shader.uniforms.uRimColor = RIM_UNIFORMS.uRimColor;
  shader.fragmentShader = 'uniform vec3 uRimColor;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', rimChunk(strength));
}

const SUN_DIR = new Vector3(-0.5, 0.75, -0.4).normalize();

/**
 * Looks up the sun's shadow from a point nudged towards the sun, so thin or layered surfaces
 * (the leaf, the fur shells) do not shadow themselves into acne. Real occluders are much further away.
 */
export function liftShadow(shader: WebGLProgramParametersWithUniforms, metres: number): void {
  shader.uniforms.uShadowSun = { value: SUN_DIR };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nuniform vec3 uShadowSun;')
    .replace('#include <shadowmap_vertex>', `
      #ifdef USE_SHADOWMAP
        vec4 slothWorldPos = worldPosition;
        worldPosition.xyz += uShadowSun * ${metres.toFixed(4)};
      #endif
      #include <shadowmap_vertex>
      #ifdef USE_SHADOWMAP
        worldPosition = slothWorldPos;
      #endif`);
}

export function withRim<T extends Material>(material: T, strength: number): T {
  material.onBeforeCompile = (shader) => injectRim(shader, strength);
  material.customProgramCacheKey = () => `rim${strength}`;
  return material;
}

/** Soft warm bounce so the plush keeps its colour in cool sky light (a cheap stand-in for scattering). */
export const WARM_GLSL = 'totalEmissiveRadiance += diffuseColor.rgb * vec3( 0.26, 0.19, 0.12 );';

export const FACE_GLSL = /* glsl */`
  vec4 slothFace( sampler2D tex, vec3 f ) {
    if ( f.z < 0.01 ) return vec4( 0.0 );
    vec4 c = texture2D( tex, f.xy * 0.5 + 0.5 );
    c.a *= smoothstep( 0.0, 1.0, f.z );
    return c;
  }
`;

/** Skin under the fur: darker roots, face texture on the head. */
export function createBodyMaterial(faceTex: DataTexture): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  m.userData.warmTextures = [faceTex];
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uFace = { value: faceTex };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aFace;\nattribute float aFur;\nvarying vec3 vFace;\nvarying float vFurL;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFace = aFace;\nvFurL = aFur;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uFace;\nvarying vec3 vFace;\nvarying float vFurL;\n' + FACE_GLSL)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec4 face = slothFace( uFace, vFace );
        float root = mix( 1.0, 0.62, smoothstep( 0.0, 0.02, vFurL ) );
        diffuseColor.rgb = mix( diffuseColor.rgb * root, face.rgb * 0.9, face.a );`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + WARM_GLSL);
    injectRim(shader, 0.22);
  };
  m.customProgramCacheKey = () => 'slothBody';
  return m;
}

// ---------------------------------------------------------------- face features

export interface FeatureUniforms {
  uLid: { value: number };
  uSquint: { value: number };
  uEyeScale: { value: number };
  uMouthOpen: { value: number };
  uMouthWide: { value: number };
  uYawn: { value: number };
  uLook: { value: Vector3 };
}

/** Eyes, nose and the mouth decal in one mesh, positioned relative to the head bone. */
export function createFeatures(): { mesh: Mesh; uniforms: FeatureUniforms } {
  const pos: number[] = [], nrm: number[] = [], part: number[] = [], centre: number[] = [], local: number[] = [], fuv: number[] = [];
  const idx: number[] = [];
  const headBone = J.head;
  const tmp = new Vector3(), n = new Vector3(), right = new Vector3(), up = new Vector3();

  const addSphere = (c: Vector3, fwd: Vector3, r: Vector3, kind: number, seg: number) => {
    right.crossVectors(new Vector3(0, 1, 0), fwd).normalize();
    up.crossVectors(fwd, right).normalize();
    const base = pos.length / 3;
    for (let j = 0; j <= seg; j++) {
      const ph = Math.PI * j / seg;
      for (let i = 0; i <= seg; i++) {
        const t = Math.PI * 2 * i / seg;
        const lx = Math.sin(ph) * Math.cos(t), ly = Math.sin(ph) * Math.sin(t), lz = Math.cos(ph);
        tmp.copy(c).addScaledVector(right, lx * r.x).addScaledVector(up, ly * r.y).addScaledVector(fwd, lz * r.z);
        n.set(0, 0, 0).addScaledVector(right, lx / r.x).addScaledVector(up, ly / r.y).addScaledVector(fwd, lz / r.z).normalize();
        pos.push(tmp.x - headBone.x, tmp.y - headBone.y, tmp.z - headBone.z);
        nrm.push(n.x, n.y, n.z);
        part.push(kind);
        centre.push(c.x - headBone.x, c.y - headBone.y, c.z - headBone.z);
        local.push(-lx, ly, lz);
        fuv.push(0, 0);
      }
    }
    const row = seg + 1;
    for (let j = 0; j < seg; j++) {
      for (let i = 0; i < seg; i++) {
        const a = base + j * row + i;
        idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
      }
    }
  };

  for (const side of [1, -1]) {
    const c = new Vector3(), fn = new Vector3();
    facePoint(EYE.fx * side, EYE.fy, c, fn);
    fn.lerp(new Vector3(0, 0, 1), 0.35).normalize();
    c.addScaledVector(fn, -EYE.radius * 0.42);
    // Mirror local x for the right eye so highlights match.
    const startLocal = local.length;
    addSphere(c, fn, new Vector3(EYE.radius, EYE.radius * 1.05, EYE.radius), 0, 20);
    if (side < 0) for (let k = startLocal; k < local.length; k += 3) local[k] = -local[k]!;
  }
  {
    const c = new Vector3(), fn = new Vector3();
    facePoint(NOSE.fx, NOSE.fy, c, fn);
    fn.lerp(new Vector3(0, 0.3, 1), 0.5).normalize();
    c.addScaledVector(fn, 0.004);
    addSphere(c, fn, new Vector3(0.068, 0.04, 0.034), 1, 16);
  }
  {
    // Mouth decal hugging the face a little above the short face fur.
    const base = pos.length / 3;
    const nx = 24, ny = 14;
    const x0 = -0.62, x1 = 0.62, y0 = -0.82, y1 = -0.14;
    const p = new Vector3(), nn = new Vector3();
    for (let j = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++) {
        const fx = x0 + (x1 - x0) * i / nx, fy = y0 + (y1 - y0) * j / ny;
        facePoint(fx, fy, p, nn);
        p.addScaledVector(nn, 0.0075);
        pos.push(p.x - headBone.x, p.y - headBone.y, p.z - headBone.z);
        nrm.push(nn.x, nn.y, nn.z);
        part.push(2);
        centre.push(0, 0, 0);
        local.push(0, 0, 1);
        fuv.push(fx, fy);
      }
    }
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const a = base + j * (nx + 1) + i;
        idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(nrm, 3));
  g.setAttribute('aPart', new Float32BufferAttribute(part, 1));
  g.setAttribute('aCentre', new Float32BufferAttribute(centre, 3));
  g.setAttribute('aLocal', new Float32BufferAttribute(local, 3));
  g.setAttribute('aFuv', new Float32BufferAttribute(fuv, 2));
  g.setIndex(idx);

  const uniforms: FeatureUniforms = {
    uLid: { value: 0.2 },
    uSquint: { value: 0 },
    uEyeScale: { value: 1 },
    uMouthOpen: { value: 0 },
    uMouthWide: { value: 0 },
    uYawn: { value: 0 },
    uLook: { value: new Vector3() },
  };
  const m = new MeshStandardMaterial({ roughness: 0.25, metalness: 0, transparent: true });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aPart; attribute vec3 aCentre; attribute vec3 aLocal; attribute vec2 aFuv;
        uniform float uEyeScale;
        varying float vPart; varying vec3 vLocal; varying vec2 vFuv;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vPart = aPart; vLocal = aLocal; vFuv = aFuv;
        if ( aPart < 0.5 ) transformed = aCentre + ( transformed - aCentre ) * uEyeScale;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uLid; uniform float uSquint; uniform float uMouthOpen; uniform float uMouthWide; uniform float uYawn;
        uniform vec3 uLook;
        varying float vPart; varying vec3 vLocal; varying vec2 vFuv;
        vec3 safeUnit( vec3 v, vec3 fallback ) {
          float lengthSq = dot( v, v );
          return lengthSq > 1e-8 ? v * inversesqrt( lengthSq ) : fallback;
        }
        vec3 srgb( vec3 c ) { return pow( max( c, vec3( 0.0 ) ), vec3( 2.2 ) ); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float eyeGlow = 0.0;
        float rough = roughness;
        if ( vPart < 0.5 ) {
          vec3 l = safeUnit( vLocal, vec3( 0.0, 0.0, 1.0 ) );
          vec3 lp = safeUnit( l - uLook * 0.35, l );
          float iris = smoothstep( 0.86, 0.6, lp.z );
          diffuseColor.rgb = mix( srgb( vec3( 0.05, 0.035, 0.03 ) ), srgb( vec3( 0.42, 0.25, 0.14 ) ), iris );
          float hiA = smoothstep( 0.945, 0.958, dot( l, safeUnit( vec3( -0.36, 0.42, 0.83 ), vec3( 0.0, 0.0, 1.0 ) ) ) );
          float hiB = smoothstep( 0.986, 0.99, dot( l, safeUnit( vec3( 0.34, -0.36, 0.87 ), vec3( 0.0, 0.0, 1.0 ) ) ) );
          eyeGlow = max( hiA, hiB * 0.85 );
          float lidEdge = mix( 1.15, -0.72, uLid ) - 0.3 * l.x * l.x;
          float lowEdge = mix( -1.2, -0.25, uSquint ) + 0.25 * l.x * l.x;
          float dLid = min( lidEdge - l.y, l.y - lowEdge );
          float lid = 1.0 - smoothstep( -0.02, 0.02, dLid );
          float lash = 1.0 - smoothstep( 0.0, 0.07, abs( dLid ) );
          vec3 lidCol = srgb( vec3( 0.29, 0.2, 0.15 ) );
          diffuseColor.rgb = mix( diffuseColor.rgb, lidCol, lid );
          diffuseColor.rgb = mix( diffuseColor.rgb, srgb( vec3( 0.08, 0.05, 0.04 ) ), lash * step( 0.05, uLid + uSquint ) * 0.9 );
          eyeGlow *= 1.0 - max( lid, lash );
          rough = mix( 0.12, 0.8, lid );
        } else if ( vPart < 1.5 ) {
          vec3 l = safeUnit( vLocal, vec3( 0.0, 0.0, 1.0 ) );
          diffuseColor.rgb = srgb( vec3( 0.16, 0.1, 0.08 ) );
          eyeGlow = smoothstep( 0.95, 0.985, dot( l, safeUnit( vec3( 0.2, 0.6, 0.78 ), vec3( 0.0, 0.0, 1.0 ) ) ) ) * 0.18;
          rough = 0.35;
        } else {
          vec2 f = vFuv;
          float w = mix( 0.3, 0.38, uMouthWide );
          float y0 = -0.43;
          float yc = y0 + 0.9 * f.x * f.x + 2.2 * pow( max( abs( f.x ) - 0.2, 0.0 ), 1.7 );
          float ax = abs( f.x ) / w;
          float open = uMouthOpen * ( 1.0 - uYawn );
          float depth = open * 0.24 * pow( max( 1.0 - ax * ax, 0.0 ), 0.6 );
          float yb = yc - depth;
          float inside = step( ax, 1.0 ) * step( yb, f.y ) * step( f.y, yc ) * step( 0.004, depth );
          // Yawn: an oval.
          vec2 yo = ( f - vec2( 0.0, y0 - 0.06 * uYawn ) ) / vec2( 0.13, 0.2 * uYawn + 0.001 );
          float yawn = step( length( yo ), 1.0 ) * step( 0.05, uYawn );
          inside = max( inside * ( 1.0 - uYawn ), yawn );
          float aa = fwidth( f.y ) * 1.5 + 0.002;
          float line = ( 1.0 - smoothstep( 0.014, 0.014 + aa, abs( f.y - yc ) - 0.006 * ( 1.0 - ax ) ) ) * ( 1.0 - smoothstep( 1.0, 1.06, ax ) ) * ( 1.0 - uYawn );
          float phil = ( 1.0 - smoothstep( 0.009, 0.009 + aa, abs( f.x ) ) ) * step( yc, f.y ) * step( f.y, -0.2 ) * ( 1.0 - uYawn * 0.8 );
          float yawnRim = 0.0;
          if ( uYawn > 0.05 ) yawnRim = 1.0 - smoothstep( 0.0, 0.18, abs( length( yo ) - 1.0 ) );
          float tongue = smoothstep( 0.55, 0.35, ( f.y - ( yb - 0.01 ) ) / max( depth, 0.02 ) ) * step( ax, 0.75 );
          if ( uYawn > 0.05 ) tongue = smoothstep( -0.2, -0.6, yo.y );
          vec3 mouthCol = mix( srgb( vec3( 0.32, 0.09, 0.08 ) ), srgb( vec3( 0.92, 0.46, 0.46 ) ), tongue * 0.9 );
          vec3 lineCol = srgb( vec3( 0.22, 0.12, 0.09 ) );
          float a = max( line, inside ); phil *= 0.0;
          diffuseColor.rgb = mix( lineCol, mouthCol, inside );
          diffuseColor.a = a;
          rough = mix( 0.9, 0.4, inside );
          if ( a < 0.01 ) discard;
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = rough;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3( eyeGlow * 1.6 );');
  };
  m.customProgramCacheKey = () => 'slothFeatures';
  const mesh = new Mesh(g, m);
  mesh.name = 'slothFeatures';
  mesh.renderOrder = 2;
  return { mesh, uniforms };
}
