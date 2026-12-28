import {
  Bone,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  Float32BufferAttribute,
  Group,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  Vector3,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { clamp } from '../../core/math';
import type { FriendState, Vec3 } from '../../sim/types';
import { WARM_GLSL } from '../sloth/model';
import type { FrameContext, Tier } from '../view';

/**
 * The shared animal kit: springs that survive any dt, a lofting geometry builder with skin weights,
 * the plush skin and fur-shell materials, a two-plane leg solver, gaits, blinking and gaze.
 *
 * Every animal is one skinned mesh in "rig space": metres, scale 1, ground at y = 0, facing +Z.
 * Per-instance expression (lids, gaze, mouth, hats) lives in bones, so geometry and materials are
 * shared by every animal of a kind and tier and need no per-object uniforms.
 */

// ---------------------------------------------------------------- maths

export function smooth(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Fractional part, always in [0, 1). */
export function fract(x: number): number {
  return x - Math.floor(x);
}

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. Build time only. */
export function noise3(x: number, y: number, z: number): number {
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

/** Deterministic 0..1 from an integer seed and a counter, for per-animal timing. */
export function rand01(seed: number, n: number): number {
  return hash3(seed * 7 + 13, n, 91);
}

// ---------------------------------------------------------------- springs

/** Largest step a spring will take at once: a dt spike is treated as this, never as an explosion. */
const SPRING_MAX_DT = 0.1;
const SPRING_STEP = 1 / 120;

/** Damped spring towards a target. dt 0 holds still; dt spikes are clamped and sub-stepped. */
export class Spring {
  x: number;
  v = 0;
  constructor(public omega: number, public zeta: number, x = 0) {
    this.x = x;
  }
  step(target: number, dt: number): number {
    if (!(dt > 0)) return this.x;
    const total = Math.min(dt, SPRING_MAX_DT);
    const steps = Math.max(1, Math.ceil(total / SPRING_STEP));
    const h = total / steps;
    const w = this.omega, z = this.zeta;
    for (let i = 0; i < steps; i++) {
      this.v += (w * w * (target - this.x) - 2 * z * w * this.v) * h;
      this.x += this.v * h;
    }
    if (!Number.isFinite(this.x) || !Number.isFinite(this.v)) this.reset(target);
    return this.x;
  }
  /** Adds velocity, as from an impulse; ignored when dt is 0 so hit-stop does not store energy. */
  kick(dv: number, dt: number): void {
    if (dt > 0 && Number.isFinite(dv)) this.v += clamp(dv, -40, 40);
  }
  reset(x: number): void {
    this.x = x;
    this.v = 0;
  }
}

/**
 * Tracks a point's acceleration in a yawed local frame, for follow-through. Resets itself on a
 * dt spike or a teleport so springs are never kicked by a discontinuity.
 */
export class Inertia {
  readonly accel = new Vector3();
  private readonly last = new Vector3();
  private readonly lastVel = new Vector3();
  private readonly vel = new Vector3();
  private readonly raw = new Vector3();
  private have = 0;
  update(world: Vector3, yaw: number, dt: number): Vector3 {
    if (!(dt > 0)) return this.accel;
    if (dt > 0.1 || this.have === 0 || world.distanceToSquared(this.last) > 25) {
      this.last.copy(world);
      this.lastVel.set(0, 0, 0);
      this.accel.set(0, 0, 0);
      this.have = 1;
      return this.accel;
    }
    this.vel.copy(world).sub(this.last).divideScalar(dt);
    this.last.copy(world);
    if (this.have === 1) {
      this.lastVel.copy(this.vel);
      this.have = 2;
      return this.accel;
    }
    this.raw.copy(this.vel).sub(this.lastVel).divideScalar(dt).clampLength(0, 60);
    this.lastVel.copy(this.vel);
    // Into the animal's yawed frame: x right-of-model (+X), z forward.
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const lx = this.raw.x * c - this.raw.z * s;
    const lz = this.raw.x * s + this.raw.z * c;
    const k = 1 - Math.exp(-30 * dt);
    this.accel.x += (lx - this.accel.x) * k;
    this.accel.y += (this.raw.y - this.accel.y) * k;
    this.accel.z += (lz - this.accel.z) * k;
    return this.accel;
  }
}

// ---------------------------------------------------------------- poses

/** A pose is a flat array of channels; layers are weighted sums, overlays are lerps. */
export type Pose = Float32Array;

export function poseAdd(out: Pose, src: Pose, w: number): void {
  for (let i = 0; i < out.length; i++) out[i]! += src[i]! * w;
}

export function poseLerp(out: Pose, src: Pose, w: number): void {
  if (w <= 0) return;
  for (let i = 0; i < out.length; i++) out[i] = out[i]! + (src[i]! - out[i]!) * w;
}

// ---------------------------------------------------------------- gaits

export interface FootSample { z: number; y: number; contact: number }

/**
 * One foot through a cycle. p is the leg's phase 0..1; stance (foot planted, sweeping back) for the
 * first `duty` of it, then a lifted swing forward. Returns z offset from the neutral foot, lift y.
 */
export function footCycle(p: number, duty: number, sweep: number, lift: number, out: FootSample): FootSample {
  p = fract(p);
  if (p < duty) {
    out.z = sweep * (0.5 - p / duty);
    out.y = 0;
    out.contact = 1;
  } else {
    const q = (p - duty) / (1 - duty);
    out.z = sweep * (-0.5 + smooth(0.05, 0.95, q));
    out.y = lift * Math.pow(Math.sin(Math.PI * Math.pow(q, 0.8)), 0.85);
    out.contact = 0;
  }
  return out;
}

/** Leg phase offsets in the order front left, front right, hind left, hind right. */
export const GAIT = {
  walk: { offsets: [0.25, 0.75, 0, 0.5], duty: 0.64 },
  trot: { offsets: [0, 0.5, 0.5, 0], duty: 0.46 },
  /** Half bound: hinds nearly together, fronts split. */
  bound: { offsets: [0.5, 0.58, 0, 0.05], duty: 0.32 },
  /** Rotary gallop: hind left, hind right, front right, front left, with two flights. */
  gallop: { offsets: [0.53, 0.45, 0, 0.08], duty: 0.27 },
} as const;

// ---------------------------------------------------------------- geometry

export const PART = { fur: 0, eye: 1, gloss: 2, smooth: 3, head: 4, tail: 5 } as const;

export interface VInfo {
  color: Color;
  part: number;
  /** Pattern strength 0..1 (rosettes, spots). */
  pat: number;
  /** Pattern cells per metre. */
  cell: number;
  /** Fur length, metres; 0 keeps the vertex out of the fur shells. */
  fur: number;
  /** Eye-local direction for eyes; tail arc fraction in x for tails. */
  face: [number, number, number];
  bones: [number, number, number, number];
  weights: [number, number, number, number];
}

export type SurfaceFn = (u: number, v: number, out: Vector3) => void;
export type InfoFn = (u: number, v: number, p: Vector3, n: Vector3, info: VInfo) => void;

/** Superellipse cross-section at one station of a loft, perpendicular to Z. */
export interface Section { x: number; y: number; z: number; w: number; up: number; down: number; sq: number; sqDown: number }

export function sgnPow(x: number, e: number): number {
  return Math.sign(x) * Math.pow(Math.abs(x), e);
}

/** Point on a loft cross-section at angle t (0 at the top, increasing towards +X). */
export function sectionPoint(s: Section, t: number, out: Vector3): Vector3 {
  const c = Math.cos(t), sn = Math.sin(t);
  const e = 2 / (c > 0 ? s.sq : s.sqDown);
  return out.set(s.x + sgnPow(sn, e) * s.w, s.y + sgnPow(c, e) * (c > 0 ? s.up : s.down), s.z);
}

export function setWeights(info: VInfo, ...pairs: number[]): void {
  const list: [number, number][] = [];
  for (let k = 0; k < pairs.length; k += 2) {
    const b = pairs[k]!, w = pairs[k + 1]!;
    if (w <= 1e-4) continue;
    const found = list.find((e) => e[0] === b);
    if (found) found[1] += w;
    else list.push([b, w]);
  }
  list.sort((x, y) => y[1] - x[1]);
  let total = 0;
  for (let k = 0; k < 4 && k < list.length; k++) total += list[k]![1];
  for (let k = 0; k < 4; k++) {
    info.bones[k] = list[k]?.[0] ?? 0;
    info.weights[k] = (list[k]?.[1] ?? 0) / (total || 1);
  }
  if (list.length === 0) info.weights[0] = 1;
}

export class Builder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly col: number[] = [];
  readonly pat: number[] = [];
  readonly face: number[] = [];
  readonly si: number[] = [];
  readonly sw: number[] = [];
  readonly idx: number[] = [];
  private readonly info: VInfo = {
    color: new Color(), part: 0, pat: 0, cell: 0, fur: 0, face: [0, 0, 0], bones: [0, 0, 0, 0], weights: [1, 0, 0, 0],
  };

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  get triangles(): number {
    return this.idx.length / 3;
  }

  /** A (nu+1) x (nv+1) grid. inside(v) gives a point inside the surface, to orient normals. */
  grid(nu: number, nv: number, fn: SurfaceFn, info: InfoFn, inside: (v: number, out: Vector3) => void): void {
    const base = this.vertexCount;
    const p = new Vector3(), a = new Vector3(), b = new Vector3(), n = new Vector3(), c = new Vector3(), q = new Vector3();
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
        fn(u, vv, q);
        fn(u + e, vv, a);
        fn(u, vv + e, b);
        a.sub(q);
        b.sub(q);
        n.crossVectors(a, b);
        // Degenerate only relative to the patch size, so small parts (eyes, toes) keep true normals.
        if (n.lengthSq() < 1e-8 * a.lengthSq() * b.lengthSq() || v <= 0 || v >= 1) {
          // Poles: the normal of a tiny ring round the pole, oriented like the surface just beside it,
          // so dimpled caps (cupped ears) are lit the right way round.
          const vr = v < 0.5 ? 0.01 : 0.99;
          n.set(0, 0, 0);
          for (let k = 0; k < 8; k++) {
            fn(k / 8, vr, a);
            fn((k + 1) / 8, vr, b);
            a.sub(p);
            b.sub(p);
            n.add(c.crossVectors(a, b));
          }
          fn(0.37, vr, q);
          fn(0.37 + e, vr, a);
          fn(0.37, vr + e, b);
          c.crossVectors(a.sub(q), b.sub(q));
          if (flip) c.negate();
          if (n.dot(c) < 0) n.negate();
          if (n.lengthSq() < 1e-20) n.copy(c);
          if (n.lengthSq() < 1e-20) n.set(0, 1, 0);
          n.normalize();
        } else {
          n.normalize();
          if (flip) n.negate();
        }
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

  /** Lofted body: superellipse sections perpendicular to Z, from v = 0 to 1. */
  loft(nu: number, nv: number, prof: (v: number, s: Section) => void, info: InfoFn): void {
    const s: Section = { x: 0, y: 0, z: 0, w: 0, up: 0, down: 0, sq: 2, sqDown: 2 };
    this.grid(nu, nv, (u, v, out) => {
      prof(clamp(v, 0, 1), s);
      sectionPoint(s, u * Math.PI * 2, out);
    }, info, (v, out) => {
      prof(clamp(v, 0, 1), s);
      out.set(s.x, s.y + (s.up - s.down) * 0.5, s.z);
    });
  }

  /** Tube along a centripetal Catmull-Rom curve. radius(s, len) with rounded ends from capped(). */
  tube(nu: number, nv: number, points: Vector3[], radius: (s: number, len: number) => number, info: (s: number, len: number, u: number, p: Vector3, i: VInfo) => void, ref = new Vector3(1, 0, 0), squashX = 1): number {
    const curve = new CatmullRomCurve3(points, false, 'centripetal');
    const len = curve.getLength();
    const T = new Vector3(), N = new Vector3(), B = new Vector3(), C = new Vector3();
    const frame = (v: number) => {
      const s = clamp(v, 0, 1);
      curve.getPointAt(s, C);
      curve.getTangentAt(s, T);
      N.crossVectors(ref, T).normalize();
      B.crossVectors(T, N).normalize();
    };
    this.grid(nu, nv, (u, v, out) => {
      frame(v);
      const r = radius(clamp(v, 0, 1) * len, len);
      const t = u * Math.PI * 2;
      out.copy(C).addScaledVector(B, Math.cos(t) * r * squashX).addScaledVector(N, Math.sin(t) * r);
    }, (u, v, p, _n, i) => info(v * len, len, u, p, i), (v, out) => {
      frame(v);
      out.copy(C);
    });
    return len;
  }

  /** Ellipsoid in the frame (X, Y, Z) about c; shape(lx, ly, lz) scales the radius per direction. */
  ellipsoid(nu: number, nv: number, c: Vector3, X: Vector3, Y: Vector3, Z: Vector3, r: Vector3, info: InfoFn, shape?: (lx: number, ly: number, lz: number) => number): void {
    this.grid(nu, nv, (u, v, out) => {
      const t = u * Math.PI * 2, ph = Math.PI * v;
      const lx = Math.sin(ph) * Math.sin(t), ly = -Math.cos(ph), lz = Math.sin(ph) * Math.cos(t);
      const k = shape ? shape(lx, ly, lz) : 1;
      out.copy(c).addScaledVector(X, lx * r.x * k).addScaledVector(Y, ly * r.y * k).addScaledVector(Z, lz * r.z * k);
    }, info, (v, out) => {
      out.copy(c).addScaledVector(Y, (-Math.cos(Math.PI * v)) * r.y * 0.9);
    });
  }

  private push(p: Vector3, n: Vector3, u: number, v: number, fn: InfoFn): void {
    const info = this.info;
    info.color.set(0xffffff);
    info.part = 0;
    info.pat = 0;
    info.cell = 0;
    info.fur = 0;
    info.face[0] = 0;
    info.face[1] = 0;
    info.face[2] = 0;
    info.bones[0] = 0;
    info.bones[1] = 0;
    info.bones[2] = 0;
    info.bones[3] = 0;
    info.weights[0] = 1;
    info.weights[1] = 0;
    info.weights[2] = 0;
    info.weights[3] = 0;
    fn(u, v, p, n, info);
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.col.push(info.color.r, info.color.g, info.color.b);
    this.pat.push(info.part, info.pat, info.cell, info.fur);
    this.face.push(info.face[0], info.face[1], info.face[2]);
    for (let k = 0; k < 4; k++) {
      this.si.push(info.bones[k]!);
      this.sw.push(info.weights[k]!);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3));
    g.setAttribute('aPat', new Float32BufferAttribute(this.pat, 4));
    g.setAttribute('aFace', new Float32BufferAttribute(this.face, 3));
    g.setAttribute('skinIndex', new Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.vertexCount > 65535 ? new Uint32BufferAttribute(this.idx, 1) : new Uint16BufferAttribute(this.idx, 1));
    return g;
  }
}

/** Rounded ends for a tube radius profile. */
export function capped(s: number, len: number, start: number, end: number, r: number): number {
  if (start > 0 && s < start) r *= Math.sqrt(Math.max(0, 1 - ((start - s) / start) ** 2));
  if (end > 0 && s > len - end) r *= Math.sqrt(Math.max(0, 1 - ((s - (len - end)) / end) ** 2));
  return Math.max(r, 0);
}

/**
 * Fur shells from a (usually lighter) build: only furred triangles, vertices compacted, `count`
 * copies tagged 1..count in aShell.
 */
export function shellGeometry(src: BufferGeometry, count: number): BufferGeometry {
  const pat = src.getAttribute('aPat');
  const index = src.getIndex()!;
  const remap = new Int32Array(pat.count).fill(-1);
  const keep: number[] = [];
  let used = 0;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (pat.getW(a) > 0 && pat.getW(b) > 0 && pat.getW(c) > 0) {
      for (const v of [a, b, c]) {
        if (remap[v]! < 0) remap[v] = used++;
        keep.push(remap[v]!);
      }
    }
  }
  const g = new BufferGeometry();
  for (const name of ['position', 'normal', 'color', 'aPat', 'aFace', 'skinIndex', 'skinWeight']) {
    const a = src.getAttribute(name);
    const size = a.itemSize;
    const out = name === 'skinIndex' ? new Uint16Array(used * size * count) : new Float32Array(used * size * count);
    for (let v = 0; v < pat.count; v++) {
      const r = remap[v]!;
      if (r < 0) continue;
      for (let k = 0; k < count; k++) {
        for (let c = 0; c < size; c++) out[(k * used + r) * size + c] = (a.array as ArrayLike<number>)[v * size + c]!;
      }
    }
    if (name === 'skinIndex') g.setAttribute(name, new Uint16BufferAttribute(out, size));
    else g.setAttribute(name, new Float32BufferAttribute(out, size));
  }
  const shell = new Float32Array(used * count);
  for (let k = 0; k < count; k++) shell.fill(k + 1, k * used, (k + 1) * used);
  g.setAttribute('aShell', new Float32BufferAttribute(shell, 1));
  const idx: number[] = [];
  for (let k = 0; k < count; k++) for (const v of keep) idx.push(v + k * used);
  g.setIndex(used * count > 65535 ? new Uint32BufferAttribute(idx, 1) : new Uint16BufferAttribute(idx, 1));
  return g;
}

/** Orthonormal frame with Z along `fwd` and Y as close to `up` as possible; X = Y x Z. */
export function frameFrom(fwd: Vector3, up: Vector3, X: Vector3, Y: Vector3, Z: Vector3): void {
  Z.copy(fwd).normalize();
  Y.copy(up).addScaledVector(Z, -up.dot(Z)).normalize();
  X.crossVectors(Y, Z).normalize();
}

export function frameQuat(X: Vector3, Y: Vector3, Z: Vector3): Quaternion {
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(X, Y, Z));
}

// ---------------------------------------------------------------- eyes

export interface EyeSpec {
  centre: Vector3;
  fwd: Vector3;
  radius: number;
  /** Iris colour (linear). */
  iris: Color;
  eye: number;
  lidUp: number;
  lidLow: number;
  /** Lid colour at a bind position, and the lash line colour. */
  lidColour: (p: Vector3, out: Color) => void;
  lash: Color;
  head: number;
  /** Lid sits this far outside the eyeball, as a fraction of the radius. */
  lidGap?: number;
  /** Tilts the lid line: + lowers its outer corner for a softer, sleepier look. */
  soften?: number;
  /** Strength of the dark line along the upper and lower lid edges (default 0.9 each). */
  lashUp?: number;
  lashLow?: number;
  /** Fraction of the lid at its edge that takes the line (default 0.15). */
  lashWidth?: number;
}

/** The up vector for an eye's frame: tilted towards the outside of the face to soften the lid line. */
export function eyeUp(centre: Vector3, soften: number): Vector3 {
  return new Vector3(Math.sign(centre.x) * soften, 1, 0).normalize();
}

/** Upper lid edge angle from the eye's up axis when open; closing rotates it about the eye's X. */
export const LID_OPEN_UP = 0.62;
export const LID_OPEN_LOW = 2.45;

/**
 * Eyeball plus upper and lower lids. Each lid is a half shell hinged about the eye's X axis, so
 * rotating its bone about local X slides the edge across the eye: + closes the upper lid,
 * - raises the lower lid.
 */
export function addEye(b: Builder, e: EyeSpec, seg: number): void {
  const X = new Vector3(), Y = new Vector3(), Z = new Vector3();
  frameFrom(e.fwd, eyeUp(e.centre, e.soften ?? 0), X, Y, Z);
  const r = e.radius;
  b.ellipsoid(seg, Math.max(6, Math.round(seg * 0.75)), e.centre, X, Y, Z, new Vector3(r, r, r), (_u, _v, p, _n, i) => {
    const d = p.clone().sub(e.centre).divideScalar(r);
    i.part = PART.eye;
    i.face[0] = d.dot(X);
    i.face[1] = d.dot(Y);
    i.face[2] = d.dot(Z);
    i.color.copy(e.iris);
    setWeights(i, e.eye, 1);
  });
  const gap = 1 + (e.lidGap ?? 0.07);
  const lashW = e.lashWidth ?? 0.15;
  const lid = (bone: number, from: number, to: number, edgeAt: number) => {
    // The upper lid rides just outside the lower one so they never fight where they overlap.
    const lidR = r * (edgeAt > 0.5 ? gap + 0.018 : gap);
    const nu = Math.max(6, seg), nv = Math.max(4, Math.round(seg * 0.4));
    b.grid(nu, nv, (u, v, out) => {
      // u across (latitude from -pi/2 to pi/2 about X), v around the hinge.
      const beta = (u - 0.5) * Math.PI * 0.98;
      // Rows crowd towards the edge so the lash line stays crisp.
      const w = edgeAt > 0.5 ? 1 - (1 - v) * (1 - v) : v * v;
      const a = from + (to - from) * w;
      const rr = lidR * (1 + 0.04 * Math.cos(beta));
      out.copy(e.centre)
        .addScaledVector(X, Math.sin(beta) * rr)
        .addScaledVector(Y, Math.cos(beta) * Math.cos(a) * rr)
        .addScaledVector(Z, Math.cos(beta) * Math.sin(a) * rr);
    }, (_u, v, p, _n, i) => {
      e.lidColour(p, i.color);
      const atEdge = edgeAt < 0.5 ? 1 - v : v;
      i.color.lerp(e.lash, smooth(1 - lashW, 1, atEdge) * (edgeAt > 0.5 ? e.lashUp ?? 0.9 : e.lashLow ?? 0.9));
      i.part = PART.fur;
      setWeights(i, bone, 1);
    }, (_v, out) => out.copy(e.centre));
  };
  // Upper lid spans from behind the eye over the top to its edge; lower lid from its edge under to behind.
  lid(e.lidUp, LID_OPEN_UP - Math.PI, LID_OPEN_UP, 1);
  lid(e.lidLow, LID_OPEN_LOW, LID_OPEN_LOW + Math.PI, 0);
}

// ---------------------------------------------------------------- materials

export interface LookSpec {
  key: string;
  rim: Color;
  /** Pattern ink (rosettes), linear. */
  ink: Color;
  /** GLSL: vec3 faceMarks( vec3 p, vec3 col ) over bind positions on head fur. */
  marks: string;
  /** GLSL defines, e.g. '#define ROSETTES'. */
  defines: string;
  /** Iris and pupil edges as cosines of the angle from the eye axis. */
  iris: number;
  pupil: number;
  /** Pupil colour (sRGB-ish 0..1) and sclera colour. */
  pupilColour: string;
  rimStrength: number;
  /** View-space directions of the two catchlights; keep them clear of a resting lid. */
  catch1?: [number, number, number];
  catch2?: [number, number, number];
  /** Cosine edges of the first catchlight: lower first values give a larger, softer highlight. */
  catchEdge?: [number, number];
  /** Brightness of the second catchlight relative to the first (default 0.8; 0 hides it). */
  catch2Strength?: number;
}

const GLSL_COMMON = /* glsl */`
  varying vec4 vPat; varying vec3 vFace; varying vec3 vRest;
  uniform vec3 uRim; uniform vec3 uInk;
  float kitHash( vec3 p ) {
    p = fract( p * 0.3183099 + 0.1 );
    p *= 17.0;
    return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
  }
  float kitNoise( vec3 x ) {
    vec3 i = floor( x ); vec3 f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
    return mix( mix( mix( kitHash( i ), kitHash( i + vec3( 1, 0, 0 ) ), f.x ),
                     mix( kitHash( i + vec3( 0, 1, 0 ) ), kitHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
                mix( mix( kitHash( i + vec3( 0, 0, 1 ) ), kitHash( i + vec3( 1, 0, 1 ) ), f.x ),
                     mix( kitHash( i + vec3( 0, 1, 1 ) ), kitHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
  }
  vec3 kitHash3( vec3 p ) {
    p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
    p += dot( p, p.yxz + 33.33 );
    return fract( ( p.xxy + p.yxx ) * p.zyx );
  }
  // Rosettes and spots on bind positions: broken rings with a slightly deeper centre where cells are
  // large, solid spots where they are small. Fades to a soft average where the pattern is finer than a
  // pixel so it never shimmers at distance.
  vec3 kitPattern( vec3 col, vec3 p, vec4 pat, vec3 face ) {
    #ifdef ROSETTES
    if ( pat.y < 0.001 ) return col;
    float cells = pat.z;
    vec3 q = p * cells;
    vec3 cell = floor( q - 0.5 );
    float best = 9.0; vec3 off = vec3( 0.0 ); vec3 rnd = vec3( 0.0 );
    for ( int k = 0; k < 8; k++ ) {
      vec3 o = vec3( float( k & 1 ), float( ( k >> 1 ) & 1 ), float( ( k >> 2 ) & 1 ) );
      vec3 c = cell + o;
      vec3 r = kitHash3( c );
      vec3 d = c + 0.2 + 0.6 * r - q;
      float dd = length( d * vec3( 1.0, 1.0 + 0.15 * r.y, 1.0 ) );
      if ( dd < best ) { best = dd; off = d; rnd = r; }
    }
    // Smoky, irregular edges.
    best += ( kitNoise( q * 2.7 ) - 0.5 ) * 0.14;
    float aa = clamp( fwidth( best ) * 1.2, 0.02, 1.0 );
    float spotMode = smoothstep( 11.0, 17.0, cells );
    aa = max( aa, 0.035 );
    float r0 = mix( 0.2, 0.0, spotMode ) * ( 0.88 + 0.24 * rnd.y );
    float r1 = mix( 0.4, 0.26, spotMode ) * ( 0.88 + 0.24 * rnd.z );
    float ring = smoothstep( r0 - aa, r0 + aa, best ) * ( 1.0 - smoothstep( r1 - aa, r1 + aa, best ) );
    float ang = atan( off.y + off.z * 0.5, off.x + off.z * 0.7 );
    float gaps = smoothstep( -0.85, -0.6, sin( ang * 2.0 + rnd.x * 6.283 ) );
    ring *= mix( gaps, 1.0, spotMode );
    float inner = ( 1.0 - smoothstep( r0 - aa, r0 + aa, best ) ) * ( 1.0 - spotMode );
    // Coarse pattern on screen: blend towards the average tone.
    float fine = smoothstep( 0.18, 0.5, aa );
    float ink = mix( ring, 0.22, fine ) * pat.y;
    if ( pat.x > 4.5 ) {
      // Tail: rosettes give way to bands and a dark tip.
      float f = face.x;
      float rr = fract( f * 7.5 + 0.2 );
      float band = smoothstep( 0.52 - aa, 0.58, rr ) * ( 1.0 - smoothstep( 0.84, 0.9 + aa, rr ) );
      float bandW = smoothstep( 0.5, 0.66, f );
      ink = mix( ink, mix( band, 0.3, fine ), bandW );
      ink = max( ink, smoothstep( 0.9, 0.95, f ) );
    }
    col *= mix( 1.0, 0.8, inner * pat.y * ( 1.0 - fine ) );
    col = mix( col, uInk, ink );
    #endif
    return col;
  }
`;

function faceGlsl(spec: LookSpec): string {
  return `${spec.defines}
  #define KIT_IRIS ${spec.iris.toFixed(4)}
  #define KIT_PUPIL ${spec.pupil.toFixed(4)}
  ${GLSL_COMMON}
  vec3 faceMarks( vec3 p, vec3 col ) {
    ${spec.marks}
  }`;
}

const VERT_HEAD = 'attribute vec4 aPat; attribute vec3 aFace; varying vec4 vPat; varying vec3 vFace; varying vec3 vRest;';

/** The plush skin: vertex colours, procedural pattern, glossy eyes with catchlights, a fuzzy warm rim. */
export function createSkinMaterial(spec: LookSpec): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  const rim = { value: spec.rim.clone() };
  const ink = { value: spec.ink.clone() };
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uRim = rim;
    shader.uniforms.uInk = ink;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_HEAD}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPat = aPat; vFace = aFace; vRest = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${faceGlsl(spec)}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float kitPart = vPat.x;
        float kitFur = ( kitPart < 0.5 || kitPart > 3.5 ) ? 1.0 : 0.0;
        float kitEye = ( kitPart > 0.5 && kitPart < 1.5 ) ? 1.0 : 0.0;
        float kitRough = 0.9;
        if ( kitFur > 0.5 ) {
          vec3 c = kitPattern( diffuseColor.rgb, vRest, vPat, vFace );
          if ( kitPart > 3.5 && kitPart < 4.5 ) c = faceMarks( vRest, c );
          float fl = kitNoise( vRest * 160.0 ) * 0.6 + kitNoise( vRest * 47.0 ) * 0.4;
          c *= 0.9 + 0.17 * fl;
          diffuseColor.rgb = c;
          kitRough = 0.86;
        } else if ( kitEye > 0.5 ) {
          vec3 l = normalize( vFace );
          float iris = smoothstep( KIT_IRIS - 0.025, KIT_IRIS + 0.025, l.z );
          float pupil = smoothstep( KIT_PUPIL - 0.012, KIT_PUPIL + 0.012, l.z );
          vec3 ic = diffuseColor.rgb;
          // Lighter low in the iris where light gathers, a dark limbal ring, faint radial fibres.
          ic *= mix( 0.62, 1.35, smoothstep( 0.5, -0.7, l.y ) );
          ic *= mix( 0.35, 1.0, smoothstep( KIT_IRIS + 0.005, KIT_IRIS + 0.12, l.z ) );
          ic *= 0.9 + 0.1 * sin( atan( l.y, l.x ) * 23.0 );
          vec3 sclera = vec3( 0.78, 0.74, 0.68 );
          vec3 c = mix( sclera, ic, iris );
          c = mix( c, ${spec.pupilColour}, pupil );
          diffuseColor.rgb = c;
          kitRough = 0.06;
        } else if ( kitPart < 2.5 ) {
          kitRough = 0.38;
        } else {
          kitRough = 0.5;
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = kitRough;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if ( kitFur > 0.5 || kitPart > 1.5 ) { ${WARM_GLSL} }
        if ( kitEye > 0.5 ) {
          // Catchlights in view space, so the eyes are alive from every angle.
          vec3 nv = normalize( normal );
          float c1 = smoothstep( ${(spec.catchEdge ?? [0.955, 0.968]).map((v) => v.toFixed(4)).join(', ')}, dot( nv, normalize( vec3( ${(spec.catch1 ?? [-0.36, 0.48, 0.8]).map((v) => v.toFixed(3)).join(', ')} ) ) ) );
          float c2 = smoothstep( 0.993, 0.996, dot( nv, normalize( vec3( ${(spec.catch2 ?? [0.32, -0.26, 0.91]).map((v) => v.toFixed(3)).join(', ')} ) ) ) );
          totalEmissiveRadiance += vec3( 1.0, 0.98, 0.94 ) * max( c1, c2 * ${(spec.catch2Strength ?? 0.8).toFixed(3)} ) * 1.4;
          totalEmissiveRadiance += diffuseColor.rgb * 0.12;
        }`)
      .replace('#include <opaque_fragment>', `
        if ( kitFur > 0.5 ) {
          vec3 rv = vViewPosition * inversesqrt( max( dot( vViewPosition, vViewPosition ), 1e-8 ) );
          float rimF = 1.0 - saturate( dot( normal, rv ) );
          float fuzz = 0.55 + 0.9 * kitNoise( vRest * 260.0 );
          vec3 sheen = mix( uRim, diffuseColor.rgb * 1.6 + 0.05, 0.45 );
          outgoingLight += sheen * pow( rimF, 2.4 ) * ${spec.rimStrength.toFixed(3)} * fuzz;
        }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `friendSkin-${spec.key}`;
  return m;
}

export const SHELLS = 2;

/** Two shells of soft strands outside the skin for a fuzzy silhouette. */
export function createShellMaterial(spec: LookSpec): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const rim = { value: spec.rim.clone() };
  const ink = { value: spec.ink.clone() };
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uRim = rim;
    shader.uniforms.uInk = ink;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_HEAD}\nattribute float aShell; varying float vH;`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPat = aPat; vFace = aFace; vRest = position;')
      .replace('#include <skinning_vertex>', `#include <skinning_vertex>
        {
          float h = aShell / ${SHELLS.toFixed(1)};
          vH = h;
          vec3 nrm = objectNormal * inversesqrt( max( dot( objectNormal, objectNormal ), 1e-8 ) );
          transformed += ( nrm * h + vec3( 0.0, -0.35, 0.0 ) * h * h ) * aPat.w;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vH;\n${faceGlsl(spec)}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 p = vRest * 190.0;
          vec3 cell = floor( p - 0.5 );
          float best = 9.0; float rnd = 0.0;
          for ( int k = 0; k < 8; k++ ) {
            vec3 o = vec3( float( k & 1 ), float( ( k >> 1 ) & 1 ), float( ( k >> 2 ) & 1 ) );
            vec3 c = cell + o;
            vec3 r = kitHash3( c );
            float dd = length( c + r - p );
            if ( dd < best ) { best = dd; rnd = r.x; }
          }
          float t = vH / mix( 0.6, 1.05, rnd );
          if ( t > 1.0 || best > 0.7 * ( 1.0 - t ) + 0.08 ) discard;
          vec3 c = kitPattern( diffuseColor.rgb, vRest, vPat, vFace );
          if ( vPat.x > 3.5 && vPat.x < 4.5 ) c = faceMarks( vRest, c );
          diffuseColor.rgb = c * ( vec3( 1.04, 1.02, 1.0 ) + 0.06 * rnd ) * mix( 0.85, 1.0, vH );
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${WARM_GLSL}`)
      .replace('#include <opaque_fragment>', `{
          vec3 rv = vViewPosition * inversesqrt( max( dot( vViewPosition, vViewPosition ), 1e-8 ) );
          float rimF = 1.0 - saturate( dot( normal, rv ) );
          outgoingLight += mix( uRim, diffuseColor.rgb * 1.6, 0.4 ) * pow( rimF, 2.2 ) * ${(spec.rimStrength * 0.9).toFixed(3)};
        }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `friendShell-${spec.key}`;
  return m;
}

// ---------------------------------------------------------------- the body at runtime

export interface BoneDef {
  name: string;
  parent: number;
  /** Bind position, rig space. */
  pos: Vector3;
  /** Optional bind orientation (rig space). */
  quat?: Quaternion;
}

export interface KindAssets {
  bones: readonly BoneDef[];
  geometry: Record<Tier, BufferGeometry>;
  shell: Record<Tier, BufferGeometry | null>;
  material: MeshStandardMaterial;
  shellMaterial: MeshStandardMaterial;
  triangles: Record<Tier, number>;
}

export function triangleCount(g: BufferGeometry | null): number {
  if (!g) return 0;
  return (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
}

/** One animal's scene objects: object (placed at the friend) > squash (manual matrix) > bones and meshes. */
export class FriendBody {
  readonly object = new Group();
  readonly squash = new Group();
  readonly bones: Bone[] = [];
  readonly bindQuat: Quaternion[] = [];
  readonly mesh: SkinnedMesh;
  readonly shell: SkinnedMesh;
  private tier: Tier;
  private readonly inv = new Matrix4();
  private readonly qTmp = new Quaternion();

  constructor(private readonly assets: KindAssets, tier: Tier, name: string) {
    this.tier = tier;
    this.object.name = name;
    this.squash.matrixAutoUpdate = false;
    this.object.add(this.squash);
    const defs = assets.bones;
    const worldQ: Quaternion[] = [];
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i]!;
      const bone = new Bone();
      bone.name = d.name;
      const q = d.quat ? d.quat.clone() : new Quaternion();
      worldQ.push(q);
      const p = d.pos.clone();
      if (d.parent >= 0) {
        const parent = defs[d.parent]!;
        p.sub(parent.pos);
        const pq = worldQ[d.parent]!.clone().invert();
        p.applyQuaternion(pq);
        bone.quaternion.copy(pq.multiply(q));
        this.bones[d.parent]!.add(bone);
      } else {
        bone.quaternion.copy(q);
        this.squash.add(bone);
      }
      bone.position.copy(p);
      this.bones.push(bone);
      this.bindQuat.push(bone.quaternion.clone());
    }
    this.object.updateMatrixWorld(true);
    const skeleton = new Skeleton(this.bones);
    this.mesh = new SkinnedMesh(assets.geometry[tier], assets.material);
    this.mesh.name = `${name}Body`;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.squash.add(this.mesh);
    this.mesh.bind(skeleton);
    this.shell = new SkinnedMesh(assets.shell.high ?? assets.geometry[tier], assets.shellMaterial);
    this.shell.name = `${name}Fur`;
    this.shell.receiveShadow = true;
    this.squash.add(this.shell);
    this.shell.bind(skeleton);
    // Generous fixed bounds in rig space so culling works without per-frame skinned bounds.
    this.mesh.boundingSphere = new Sphere(new Vector3(0, 0.9, 0), 3.2);
    this.shell.boundingSphere = new Sphere(new Vector3(0, 0.9, 0), 3.2);
    this.applyTier(tier, true);
  }

  private applyTier(tier: Tier, force = false): void {
    if (tier === this.tier && !force) return;
    this.tier = tier;
    this.mesh.geometry = this.assets.geometry[tier];
    const s = this.assets.shell[tier];
    if (s) this.shell.geometry = s;
    this.shell.visible = s !== null;
  }

  /** Places the object at the friend and keeps the tier's geometry. */
  place(f: FriendState, frame: FrameContext): void {
    this.applyTier(frame.tier);
    this.object.position.set(f.pos.x, f.pos.y, f.pos.z);
    this.object.rotation.set(0, f.yaw, 0);
    this.object.scale.setScalar(f.scale);
  }

  /** World point into rig space (object space, before squash). */
  toRig(p: Vec3, out: Vector3): Vector3 {
    this.object.updateMatrix();
    this.inv.copy(this.object.matrix).invert();
    return out.set(p.x, p.y, p.z).applyMatrix4(this.inv);
  }

  /** Sets a bone to its bind orientation followed by local Euler-like rotations (Y, then X, then Z). */
  rot(i: number, x: number, y: number, z: number): void {
    const b = this.bones[i]!;
    b.quaternion.copy(this.bindQuat[i]!);
    if (y !== 0) b.quaternion.multiply(this.qTmp.setFromAxisAngle(AXIS_Y, y));
    if (x !== 0) b.quaternion.multiply(this.qTmp.setFromAxisAngle(AXIS_X, x));
    if (z !== 0) b.quaternion.multiply(this.qTmp.setFromAxisAngle(AXIS_Z, z));
  }
}

export const AXIS_X = new Vector3(1, 0, 0);
export const AXIS_Y = new Vector3(0, 1, 0);
export const AXIS_Z = new Vector3(0, 0, 1);

/**
 * Volume-preserving squash: scale s along unit d (rig space) about centre c, 1/sqrt(s) across.
 * Multiplies into out (out = out * S).
 */
export function squashAlong(out: Matrix4, d: Vector3, s: number, c: Vector3, tmp: Matrix4): Matrix4 {
  s = clamp(s, 0.3, 2);
  const p = 1 / Math.sqrt(s);
  const k = s - p;
  const x = d.x, y = d.y, z = d.z;
  tmp.set(
    p + k * x * x, k * x * y, k * x * z, 0,
    k * y * x, p + k * y * y, k * y * z, 0,
    k * z * x, k * z * y, p + k * z * z, 0,
    0, 0, 0, 1,
  );
  // Translate so c stays fixed: T(c) S T(-c).
  const e = tmp.elements;
  e[12] = c.x - (e[0]! * c.x + e[4]! * c.y + e[8]! * c.z);
  e[13] = c.y - (e[1]! * c.x + e[5]! * c.y + e[9]! * c.z);
  e[14] = c.z - (e[2]! * c.x + e[6]! * c.y + e[10]! * c.z);
  return out.multiply(tmp);
}

// ---------------------------------------------------------------- legs

/**
 * A leg in its parent's local Y-Z plane. Bones: upper, lower, [meta], paw. Angles are measured from
 * straight down towards +Z; a bone's local X rotation of a moves its tip by -a in that measure.
 */
export class Leg {
  readonly l1: number;
  readonly l2: number;
  readonly lm: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly bm: number;
  private readonly bp: number;
  /** Hip joint in the parent's local frame. */
  readonly hipY: number;
  readonly hipZ: number;
  /** Rest target in rig space: wrist (3 bones) or ball of the foot (4 bones). */
  readonly rest = new Vector3();
  private readonly m = new Matrix4();
  private readonly v = new Vector3();
  private readonly down = new Vector3();
  readonly local = new Vector3();

  /**
   * joints: rig-space bind positions of hip, knee, ankle, [ball], toe tip. kneeForward picks the bend.
   */
  constructor(private readonly body: FriendBody, readonly ids: readonly number[], joints: readonly Vector3[], private readonly kneeForward: boolean) {
    const ang = (a: Vector3, b: Vector3) => Math.atan2(b.z - a.z, -(b.y - a.y));
    const [h, k, a] = joints as [Vector3, Vector3, Vector3];
    this.l1 = h.distanceTo(k);
    this.l2 = k.distanceTo(a);
    this.b1 = ang(h, k);
    this.b2 = ang(k, a);
    if (ids.length === 4) {
      const ball = joints[3]!, toe = joints[4]!;
      this.lm = a.distanceTo(ball);
      this.bm = ang(a, ball);
      this.bp = ang(ball, toe);
      this.rest.copy(ball);
    } else {
      const toe = joints[3]!;
      this.lm = 0;
      this.bm = 0;
      this.bp = ang(a, toe);
      this.rest.copy(a);
    }
    const hb = body.bones[ids[0]!]!;
    this.hipY = hb.position.y;
    this.hipZ = hb.position.z;
  }

  /** Parent-local target from a rig-space point. Call after the spine is posed and matrices updated. */
  toLocal(rig: Vector3, out: Vector3): Vector3 {
    const parent = this.body.bones[this.ids[0]!]!.parent!;
    this.m.copy(parent.matrixWorld).invert().multiply(this.body.squash.matrixWorld);
    return out.copy(rig).applyMatrix4(this.m);
  }

  /** Angle of rig-space "down" in the parent's frame. */
  groundAngle(): number {
    const parent = this.body.bones[this.ids[0]!]!.parent!;
    this.m.copy(parent.matrixWorld).invert().multiply(this.body.squash.matrixWorld);
    this.down.set(0, -1, 0).transformDirection(this.m);
    return Math.atan2(this.down.z, -this.down.y);
  }

  /**
   * Solves the leg for a parent-local target (x ignored). meta and paw are ground-relative angle
   * offsets from bind (radians, + tips the toe forward/up); g is the ground angle in the parent frame.
   */
  solve(target: Vector3, g: number, meta: number, paw: number): void {
    let ty = target.y, tz = target.z;
    let thetaM = 0;
    if (this.ids.length === 4) {
      thetaM = this.bm + g + meta;
      ty += this.lm * Math.cos(thetaM);
      tz -= this.lm * Math.sin(thetaM);
    }
    const dz = tz - this.hipZ, dy = ty - this.hipY;
    const lmin = Math.abs(this.l1 - this.l2) + 1e-3, lmax = this.l1 + this.l2 - 1e-3;
    const d = clamp(Math.hypot(dz, dy), lmin, lmax);
    const tt = Math.atan2(dz, -dy);
    const cosA = clamp((this.l1 * this.l1 + d * d - this.l2 * this.l2) / (2 * this.l1 * d), -1, 1);
    const alpha = Math.acos(cosA);
    const t1 = tt + (this.kneeForward ? alpha : -alpha);
    const ky = this.hipY - this.l1 * Math.cos(t1), kz = this.hipZ + this.l1 * Math.sin(t1);
    const ay = this.hipY - d * Math.cos(tt), az = this.hipZ + d * Math.sin(tt);
    const t2 = Math.atan2(az - kz, -(ay - ky));
    const B = this.body;
    B.rot(this.ids[0]!, -(t1 - this.b1), 0, 0);
    B.rot(this.ids[1]!, -((t2 - t1) - (this.b2 - this.b1)), 0, 0);
    if (this.ids.length === 4) {
      B.rot(this.ids[2]!, -((thetaM - t2) - (this.bm - this.b2)), 0, 0);
      const tp = this.bp + g + paw;
      B.rot(this.ids[3]!, -((tp - thetaM) - (this.bp - this.bm)), 0, 0);
    } else {
      const tp = this.bp + g + paw;
      B.rot(this.ids[2]!, -((tp - t2) - (this.bp - this.b2)), 0, 0);
    }
  }
}

// ---------------------------------------------------------------- face behaviour

/** Blinks at natural, irregular intervals, sometimes twice. */
export class Blinker {
  private next: number;
  private t = -1;
  private n = 0;
  constructor(private readonly seed: number) {
    this.next = 1 + rand01(seed, 0) * 2;
  }
  /** Lid closure 0..1 to add. */
  update(dt: number): number {
    if (!(dt > 0)) return this.value();
    dt = Math.min(dt, 0.1);
    if (this.t < 0) {
      this.next -= dt;
      if (this.next <= 0) {
        this.t = 0;
        this.n++;
        const r = rand01(this.seed, this.n);
        this.next = r < 0.15 ? 0.22 : 2.2 + r * 3.4;
      }
    } else {
      this.t += dt;
      if (this.t > 0.19) this.t = -1;
    }
    return this.value();
  }
  private value(): number {
    if (this.t < 0) return 0;
    return this.t < 0.06 ? this.t / 0.06 : Math.max(0, 1 - (this.t - 0.06) / 0.13);
  }
}

export interface GazeLimits { yaw: number; up: number; down: number; eyeYaw: number; eyePitch: number }

/**
 * Head and eye angles towards a rig-space point, within natural limits. Looks away (to an idle
 * glance) when the point is far or well behind. Smoothed with springs that hold at dt 0.
 */
export class Gaze {
  readonly headYaw = new Spring(7, 0.8);
  readonly headPitch = new Spring(7, 0.8);
  readonly eyeYaw = new Spring(30, 0.9);
  readonly eyePitch = new Spring(30, 0.9);
  private glanceIn = 1;
  private glanceYaw = 0;
  private glancePitch = 0;
  private n = 0;
  attention = 0;
  constructor(private readonly seed: number, private readonly lim: GazeLimits) {}

  update(target: Vector3, from: Vector3, interest: number, dt: number): void {
    const dx = target.x - from.x, dy = target.y - from.y, dz = target.z - from.z;
    const flat = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz);
    const pitch = Math.atan2(dy, Math.max(flat, 0.3));
    const want = interest * (1 - smooth(22, 34, flat)) * (1 - smooth(2.0, 2.6, Math.abs(yaw)));
    if (dt > 0) {
      this.attention += (want - this.attention) * (1 - Math.exp(-4 * Math.min(dt, 0.1)));
      this.glanceIn -= Math.min(dt, 0.1);
      if (this.glanceIn <= 0) {
        this.n++;
        this.glanceYaw = (rand01(this.seed, this.n * 3) - 0.5) * 1.1;
        this.glancePitch = (rand01(this.seed, this.n * 3 + 1) - 0.4) * 0.35;
        this.glanceIn = 1.5 + rand01(this.seed, this.n * 3 + 2) * 3;
      }
    }
    const a = this.attention;
    const L = this.lim;
    const ty = mix(this.glanceYaw, clamp(yaw, -L.yaw - L.eyeYaw, L.yaw + L.eyeYaw), a);
    const tp = mix(this.glancePitch, clamp(pitch, -L.down - L.eyePitch, L.up + L.eyePitch), a);
    const hy = clamp(ty, -L.yaw, L.yaw), hp = clamp(tp, -L.down, L.up);
    this.headYaw.step(hy, dt);
    this.headPitch.step(hp, dt);
    // Eyes lead the head and take up what the neck cannot.
    this.eyeYaw.step(clamp(ty - this.headYaw.x, -L.eyeYaw, L.eyeYaw), dt);
    this.eyePitch.step(clamp(tp - this.headPitch.x, -L.eyePitch, L.eyePitch), dt);
  }
}

/** Height above the walkable ground, using the world when it is there, else the friend's own y. */
export function heightAboveGround(f: FriendState, frame: FrameContext): number {
  const world = frame.sim?.world;
  if (world && typeof world.groundHeight === 'function') {
    const g = world.groundHeight(f.pos.x, f.pos.y + 0.3, f.pos.z);
    if (g === -Infinity) return 10;
    if (Number.isFinite(g)) return Math.max(0, f.pos.y - g);
  }
  return 0;
}
