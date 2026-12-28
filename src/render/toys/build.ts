import { CatmullRomCurve3, Color, Vector3, type BufferGeometry } from 'three';
import { clamp } from '../../core/math';
import { Builder, frameFrom, type InfoFn, type VInfo } from '../friends/kit';

/**
 * Geometry helpers for the toys, on top of the animals' lofting Builder. A toy is one static mesh in
 * its own space (metres at scale 1, facing +Z, ground or centre at the origin), and everything that
 * moves inside it is done in the vertex shader from per-instance state, so one instanced draw holds
 * every toy of a kind.
 *
 * The Builder's per-vertex slots are reused: part is the surface, pat a tint share (or the eye's
 * side), cell the roughness (or how deep an eye sits), fur the kind's own deformation code, and face
 * either the eye-local direction or face-plane coordinates for painted features.
 */

/** Surface codes, read by the fragment shader. */
export const SURF = {
  matte: 0, eye: 1, gloss: 2, jelly: 3, rind: 4, paper: 5, kernel: 6, cloud: 7,
  wood: 8, skin: 9, petal: 10, rainbow: 11, leaf: 12, felt: 13, lip: 14, gold: 15,
} as const;

/** Kind codes, one uniform per material; bits are the popcorn and petals thrown by the effects. */
export const KIND_CODE = { drum: 0, bellflower: 1, jelly: 2, melon: 3, lantern: 4, popcorn: 5, cloud: 6, puffer: 7, bits: 8 } as const;

/** Mesh resolution: a share of the full segment counts. */
export interface Detail {
  /** Around a body. */
  around: number;
  /** Along a body. */
  along: number;
  /** Eye segments. */
  eye: number;
  /** Small parts (tubes, fins, spines). */
  small: number;
}

export const DETAILS = {
  highNear: { around: 0.8, along: 0.8, eye: 0.85, small: 0.85 },
  highFar: { around: 0.42, along: 0.42, eye: 0.45, small: 0.5 },
  lowNear: { around: 0.56, along: 0.56, eye: 0.85, small: 0.6 },
  lowFar: { around: 0.27, along: 0.26, eye: 0.3, small: 0.3 },
} as const satisfies Record<string, Detail>;

export type DetailName = keyof typeof DETAILS;

export function seg(n: number, share: number, min: number): number {
  return Math.max(min, Math.round(n * share));
}

/** Writes the four toy slots and a colour in one go. */
export function paint(i: VInfo, colour: Color, surface: number, tint = 0, rough = 0.85, code = 0): void {
  i.color.copy(colour);
  i.part = surface;
  i.pat = tint;
  i.cell = rough;
  i.fur = code;
}

export function srgb(hex: string): Color {
  return new Color(hex);
}

/** A smooth profile through 2D points (radius, height), sampled by arc length. */
export class Profile {
  private readonly curve: CatmullRomCurve3;
  private readonly tmp = new Vector3();
  constructor(points: ReadonlyArray<readonly [number, number]>) {
    this.curve = new CatmullRomCurve3(points.map(([r, y]) => new Vector3(r, y, 0)), false, 'centripetal');
  }
  /** Radius and height at t in 0..1. */
  at(t: number): { r: number; y: number } {
    this.curve.getPointAt(clamp(t, 0, 1), this.tmp);
    return { r: Math.max(0, this.tmp.x), y: this.tmp.y };
  }
}

/**
 * Surface of revolution about the Y axis through (cx, cz). radius(u, v) may add lobes or ribs.
 * u runs round from +Z towards +X, v along the profile.
 */
export function lathe(
  b: Builder, nu: number, nv: number, profile: Profile, info: InfoFn,
  shape?: (angle: number, v: number, r: number) => number, cx = 0, cz = 0,
): void {
  b.grid(nu, nv, (u, v, out) => {
    const p = profile.at(v);
    const a = u * Math.PI * 2;
    const r = shape ? shape(a, v, p.r) : p.r;
    out.set(cx + Math.sin(a) * r, p.y, cz + Math.cos(a) * r);
  }, info, (v, out) => {
    const p = profile.at(v);
    out.set(cx, p.y, cz);
  });
}

export interface ToyEye {
  centre: Vector3;
  /** Which way the eyeball points out of the body. */
  out: Vector3;
  /** Face forward: the pupils' resting gaze, so both eyes look the same way. */
  face: Vector3;
  radius: number;
  /** Lid colour, usually the body colour around the eye. */
  lid: Color;
  /** Signed distance from a point to the body surface, so the shader can draw the socket line. */
  depth: (p: Vector3) => number;
  /** Deformation code shared with the part of the body it sits in. */
  code?: number;
  /** Squashes the ball along its own axes: wide (x), tall (y). */
  wide?: number;
  tall?: number;
}

const eyeX = new Vector3();
const eyeY = new Vector3();
const eyeZ = new Vector3();
const lookZ = new Vector3();
const lookX = new Vector3();
const lookY = new Vector3();
const UP = new Vector3(0, 1, 0);

/**
 * The front cap of an eyeball, sunk into the body. Its face slot holds the direction from the eye's
 * centre in a frame whose Z is halfway between the eyeball's axis and the face forward, so the pupils
 * of splayed eyes still look the same way; side goes in pat and the depth below the body in cell.
 */
export function addToyEye(b: Builder, e: ToyEye, segments: number): void {
  frameFrom(e.out, UP, eyeX, eyeY, eyeZ);
  lookZ.copy(e.out).add(e.face).normalize();
  frameFrom(lookZ, UP, lookX, lookY, lookZ);
  const r = e.radius;
  const wide = e.wide ?? 1;
  const tall = e.tall ?? 1;
  const nu = Math.max(6, segments);
  const nv = Math.max(2, Math.round(segments * 0.45));
  const d = new Vector3();
  const side = Math.sign(e.centre.x) || 1;
  // Polar cap round the eye's axis, out to 115 degrees, so it is closed wherever it shows.
  b.grid(nu, nv, (u, v, out) => {
    const theta = v * 2.0;
    const phi = u * Math.PI * 2;
    const s = Math.sin(theta);
    out.copy(e.centre)
      .addScaledVector(eyeX, Math.sin(phi) * s * r * wide)
      .addScaledVector(eyeY, Math.cos(phi) * s * r * tall)
      .addScaledVector(eyeZ, Math.cos(theta) * r);
  }, (_u, _v, p, _n, i) => {
    d.copy(p).sub(e.centre);
    d.x /= wide;
    d.normalize();
    paint(i, e.lid, SURF.eye, side, clamp(-e.depth(p) / r, -1, 1), e.code ?? 0);
    i.face[0] = d.dot(lookX);
    i.face[1] = d.dot(lookY);
    i.face[2] = d.dot(lookZ);
  }, (_v, out) => out.copy(e.centre));
}

/** A felt spine, a fin tip or a husk point: a soft cone from base along dir, closed at the base. */
export function cone(b: Builder, base: Vector3, dir: Vector3, length: number, radius: number, sides: number, info: InfoFn, rows = 3): void {
  const X = new Vector3();
  const Y = new Vector3();
  const Z = new Vector3();
  frameFrom(dir, Math.abs(dir.y) > 0.9 ? new Vector3(1, 0, 0) : UP, X, Y, Z);
  b.grid(sides, rows, (u, v, out) => {
    const a = u * Math.PI * 2;
    // Rounded: full radius at the base, a soft dome to the tip.
    const t = v;
    const rr = radius * (t < 0.34 ? 1 : Math.sqrt(Math.max(0, 1 - ((t - 0.34) / 0.66) ** 2)));
    const along = t < 0.34 ? -radius * 0.3 + (t / 0.34) * (length * 0.45 + radius * 0.3) : length * 0.45 + (t - 0.34) / 0.66 * length * 0.55;
    out.copy(base).addScaledVector(Z, along).addScaledVector(X, Math.sin(a) * rr).addScaledVector(Y, Math.cos(a) * rr);
  }, info, (_v, out) => out.copy(base).addScaledVector(Z, length * 0.3));
}

/** Finishes a build: drops the skinning slots the animals need and these do not. */
export function finish(b: Builder): BufferGeometry {
  const g = b.build();
  g.deleteAttribute('skinIndex');
  g.deleteAttribute('skinWeight');
  g.computeBoundingSphere();
  return g;
}

export function triangles(g: BufferGeometry): number {
  return (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
}
