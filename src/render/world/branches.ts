import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshLambertMaterial,
  Sphere,
  Vector3,
  Vector4,
} from 'three';
import { clamp, lerp, makeRng, smoothstep } from '../../core/math';
import type { SceneryTree, SimEvent, World } from '../../sim/types';
import type { FrameContext, Tier, View } from '../view';
import { sceneryUniforms, TREE_SHAKE_PARS, trunkAt } from './foliage';
import { glsl, patchMaterial } from './palette';

// ---------------------------------------------------------------------------------------------
// One stout branch per scenery tree, where the simulation hangs him. The bark matches the trunk,
// a knuckle swells where it leaves it, and a few twigs and leaves sprout at the tip, beyond where
// he can shimmy. The home branch, the first thing anybody sees, is longer and mossy, with vines
// and a little nest. All of it is one draw: the branches near the camera are picked into a single
// index buffer whenever the camera has moved a few metres.

/** A point on a branch's centreline, world space, and the bark's radius there. */
export interface BranchPoint { x: number; y: number; z: number; radius: number }

/** How hard each branch is bent right now: the one he hangs from sags under him and bounces. */
export const branchBounce = {
  /** Index in world.trees of the bent branch, or -1. */
  tree: -1,
  /** Metres along it of the load. */
  along: 0,
  /** Metres it has dropped at the load. */
  sag: 0,
};

/** Shared with the shader. */
const bounceUniform = { value: new Vector4(-1, 0, 0, 0) };

/** Where along the branch he can be: as the simulation's climb controller allows. */
function hangRange(tree: SceneryTree): { from: number; to: number } {
  return { from: Math.max(0.9, tree.trunkRadius + 0.47), to: tree.branch.length - 0.4 };
}

function isHome(world: World, tree: SceneryTree): boolean {
  return world.trees[world.homeTree] === tree;
}

/** Thickness of a branch for its tree: stout, and stouter for the long home branch. */
function stoutness(tree: SceneryTree, home: boolean): number {
  return home ? 0.25 : clamp(0.17 + 0.05 * tree.scale, 0.19, 0.24);
}

function hash(id: number, salt: number): number {
  let h = Math.imul(id + 1, 0x27d4eb2d) ^ Math.imul(salt + 7, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const trunkScratch = { x: 0, z: 0, radius: 0 };

/**
 * The centreline of a tree's branch at `along` metres from the trunk's axis. Near the trunk it
 * starts from the drawn trunk's centre and kinks a little; along the hanging range it wanders by a
 * few centimetres; past it the tip lifts. No sag: see branchSag.
 */
export function branchAt(tree: SceneryTree, along: number, out: BranchPoint, home = false): BranchPoint {
  const { dirX, dirZ, length, y } = tree.branch;
  const latX = -dirZ;
  const latZ = dirX;
  const phase = hash(tree.id, 1) * Math.PI * 2;
  const bend = (hash(tree.id, 2) - 0.5) * 2;
  const range = hangRange(tree);
  // A slight crook: a kink sideways near the trunk and a lazy wander along its length.
  const kink = 0.09 * bend * Math.sin(Math.PI * clamp(along / range.from, 0, 1));
  const wander = 0.03 * Math.sin(along * 1.3 + phase) + 0.015 * Math.sin(along * 3.1 + phase * 2);
  const lateral = kink + wander * smoothstep(0, range.from, along);
  const droop = -0.035 * Math.sin(Math.PI * clamp(along / length, 0, 1)) - 0.04 * Math.sin(Math.PI * clamp(along / range.from, 0, 1));
  const beyond = Math.max(0, along - range.to);
  const lift = beyond * beyond * 0.55;
  let x = tree.x + dirX * along + latX * lateral;
  let z = tree.z + dirZ * along + latZ * lateral;
  // From the drawn trunk's centre, joining the simulation's line by the start of the hanging range.
  trunkAt(tree, y, trunkScratch);
  const join = 1 - smoothstep(0, range.from, along);
  x += (trunkScratch.x - tree.x) * join;
  z += (trunkScratch.z - tree.z) * join;
  out.x = x;
  out.y = y + droop + lift;
  out.z = z;
  const base = stoutness(tree, home);
  const t = clamp(along / (length + 0.3), 0, 1);
  let radius = base * lerp(1, home ? 0.62 : 0.55, t);
  // The knuckle where it leaves the bark, and a soft collar just outside it.
  radius += base * 0.55 * Math.exp(-(((along - trunkScratch.radius * 0.85) / 0.32) ** 2));
  // Tapering to a twiggy point past the end.
  const tip = clamp((along - (length - 0.15)) / 0.55, 0, 1);
  radius *= 1 - 0.78 * tip * tip;
  out.radius = radius;
  return out;
}

/** How far the branch has dropped at `along` under the load, metres, as drawn. */
export function branchSag(treeIndex: number, along: number): number {
  if (treeIndex !== branchBounce.tree || branchBounce.sag === 0) return 0;
  return branchBounce.sag * sagProfile(along, branchBounce.along);
}

/** A cantilever with a point load at a, normalised to 1 at the load. */
function sagProfile(x: number, a: number): number {
  const load = Math.max(0.3, a);
  if (x <= 0) return 0;
  if (x <= load) return (x * x * (3 * load - x)) / (2 * load * load * load);
  return 1 + 1.5 * (x - load) / load;
}

const SAG_GLSL = /* glsl */`
  float branchSagAt(float x, float a) {
    a = max(0.3, a);
    if (x <= 0.0) return 0.0;
    if (x <= a) return x * x * (3.0 * a - x) / (2.0 * a * a * a);
    return 1.0 + 1.5 * (x - a) / a;
  }
`;

// ---------------------------------------------------------------------------------------------
// Geometry, built once per tree into shared arrays.

/** Kinds of surface, for the shader. */
const BARK = 0;
const LEAF = 1;
const MOSS = 2;
const TWIG = 3;
const VINE = 4;

class Builder {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly colour: number[] = [];
  readonly bark: number[] = [];
  readonly tree: number[] = [];
  readonly scale: number[] = [];
  readonly index: number[] = [];
  /** Per tree: first and one past the last index. */
  readonly ranges: Array<{ start: number; end: number }> = [];
  private treeIndex = 0;
  private root: [number, number, number, number] = [0, 0, 0, 0];
  private treeScale = 1;

  begin(index: number, tree: SceneryTree): void {
    this.treeIndex = index;
    this.root = [tree.x, tree.y - 0.2, tree.z, tree.yaw];
    this.treeScale = tree.scale;
    this.ranges[index] = { start: this.index.length, end: this.index.length };
  }

  end(): void {
    this.ranges[this.treeIndex]!.end = this.index.length;
  }

  get count(): number { return this.position.length / 3; }

  vertex(p: Vector3, n: Vector3, c: Color, along: number, around: number, kind: number): number {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.colour.push(c.r, c.g, c.b);
    this.bark.push(along, around, kind, this.treeIndex);
    this.tree.push(...this.root);
    this.scale.push(this.treeScale);
    return this.count - 1;
  }

  triangle(a: number, b: number, c: number): void {
    this.index.push(a, b, c);
  }
}

const WHITE = new Color(1, 1, 1);
const tangent = new Vector3();
const side = new Vector3();
const upward = new Vector3();
const point = new Vector3();
const normal = new Vector3();
const a3 = new Vector3();
const b3 = new Vector3();

/** A tube through a centreline. `ring(i)` gives the centre, the radius and the distance along. */
function tube(
  b: Builder, rings: number, radial: number,
  ring: (i: number, centre: Vector3) => { radius: number; along: number },
  kind: number | ((around: number) => number), colour: Color = WHITE,
  bump?: (along: number, around: number) => number,
): void {
  const first = b.count;
  const centres: Vector3[] = [];
  const info: Array<{ radius: number; along: number }> = [];
  for (let i = 0; i <= rings; i += 1) {
    const c = new Vector3();
    info.push(ring(i, c));
    centres.push(c);
  }
  for (let i = 0; i <= rings; i += 1) {
    tangent.subVectors(centres[Math.min(rings, i + 1)]!, centres[Math.max(0, i - 1)]!).normalize();
    // Around = 0 on top, so moss can grow there.
    upward.set(0, 1, 0).addScaledVector(tangent, -tangent.y);
    if (upward.lengthSq() < 1e-6) upward.set(1, 0, 0);
    upward.normalize();
    side.crossVectors(tangent, upward).normalize();
    for (let k = 0; k <= radial; k += 1) {
      const around = (k / radial) * Math.PI * 2;
      normal.copy(upward).multiplyScalar(Math.cos(around)).addScaledVector(side, Math.sin(around));
      const r = info[i]!.radius * (bump ? 1 + bump(info[i]!.along, around) : 1);
      point.copy(centres[i]!).addScaledVector(normal, r);
      b.vertex(point, normal, colour, info[i]!.along, around, typeof kind === 'number' ? kind : kind(around));
    }
  }
  for (let i = 0; i < rings; i += 1) {
    for (let k = 0; k < radial; k += 1) {
      const p = first + i * (radial + 1) + k;
      const q = p + radial + 1;
      b.triangle(p, p + 1, q);
      b.triangle(p + 1, q + 1, q);
    }
  }
}

/** A leaf with a folded midrib: base, two shoulders and a tip. */
function leaf(b: Builder, base: Vector3, dir: Vector3, across: Vector3, length: number, width: number, colour: Color, along: number): void {
  normal.crossVectors(across, dir).normalize();
  if (normal.y < 0) normal.negate();
  const fold = normal.clone().multiplyScalar(width * 0.35);
  const p0 = b.vertex(base, normal, colour, along, 0, LEAF);
  point.copy(base).addScaledVector(dir, length * 0.45).addScaledVector(across, width).sub(fold);
  const p1 = b.vertex(point, normal, colour, along, 1, LEAF);
  point.copy(base).addScaledVector(dir, length);
  const p2 = b.vertex(point, normal, colour, along, 0, LEAF);
  point.copy(base).addScaledVector(dir, length * 0.45).addScaledVector(across, -width).sub(fold);
  const p3 = b.vertex(point, normal, colour, along, -1, LEAF);
  b.triangle(p0, p1, p2);
  b.triangle(p0, p2, p3);
}

const LEAF_COLOURS = ['#2A9E62', '#4DB872', '#6CC94E', '#1F8A66'].map(hex => new Color(hex));
const NEST_COLOUR = new Color('#C99A62');
const STRAW_COLOUR = new Color('#E3C27E');
const EGG_COLOURS = [new Color('#BFE6F2'), new Color('#F6EED8')];
const vineCoords = new Color();

function buildBranch(b: Builder, world: World, tree: SceneryTree, index: number, tier: Tier): void {
  const home = isHome(world, tree);
  const { dirX, dirZ, length } = tree.branch;
  const range = hangRange(tree);
  const rng = makeRng(1000 + tree.id);
  b.begin(index, tree);
  const end = length + 0.35;
  const start = -0.05;
  const step = home ? 0.24 : tier === 'high' ? 0.34 : 0.45;
  const rings = Math.max(6, Math.round((end - start) / step));
  const radial = home ? 8 : tier === 'high' ? 6 : 5;
  const scratch: BranchPoint = { x: 0, y: 0, z: 0, radius: 0 };
  // Kinds must not differ across a triangle: moss is chosen by the slope in the shader.
  const mossy = home ? MOSS : BARK;
  tube(b, rings, radial, (i, c) => {
    const along = lerp(start, end, i / rings);
    branchAt(tree, along, scratch, home);
    c.set(scratch.x, scratch.y, scratch.z);
    return { radius: Math.max(0.012, scratch.radius), along };
  }, mossy, WHITE, (along, around) => {
    // Knobbly bark, and on the home branch a soft cushion of moss along the top.
    const knob = 0.07 * Math.sin(along * 7.3 + around * 2 + tree.id) * Math.sin(along * 2.1 + around);
    const moss = home ? 0.18 * Math.max(0, Math.cos(around) - 0.1) * (0.6 + 0.4 * Math.sin(along * 5.7 + around * 3)) : 0;
    return knob + moss;
  });

  // Twigs and leaves at the tip, reaching up and out, clear of the hanging range below.
  const latX = -dirZ;
  const latZ = dirX;
  const twigs = home ? 3 : 2;
  for (let k = 0; k < twigs; k += 1) {
    const at = length - 0.2 + rng() * 0.35;
    branchAt(tree, at, scratch, home);
    const sideways = (k % 2 === 0 ? 1 : -1) * (0.35 + rng() * 0.5);
    const rise = 0.55 + rng() * 0.5;
    const reach = 0.45 + rng() * 0.45;
    const dir = new Vector3(dirX * 0.6 + latX * sideways, rise, dirZ * 0.6 + latZ * sideways).normalize();
    const from = new Vector3(scratch.x, scratch.y + scratch.radius * 0.5, scratch.z);
    const curl = new Vector3(latX * sideways * 0.1, 0.05, latZ * sideways * 0.1);
    tube(b, 3, 3, (i, c) => {
      const t = i / 3;
      c.copy(from).addScaledVector(dir, reach * t).addScaledVector(curl, t * t);
      return { radius: 0.03 * (1 - 0.75 * t) + 0.006, along: at + reach * t };
    }, TWIG);
    const leaves = 2 + (home ? 1 : 0);
    for (let n = 0; n < leaves; n += 1) {
      const t = 0.55 + 0.45 * (n / Math.max(1, leaves - 1));
      const base = from.clone().addScaledVector(dir, reach * t).addScaledVector(curl, t * t);
      const out = new Vector3(dir.x + latX * (n % 2 ? 0.8 : -0.8), dir.y * 0.6 + 0.3, dir.z + latZ * (n % 2 ? 0.8 : -0.8)).normalize();
      const across = new Vector3().crossVectors(out, new Vector3(0, 1, 0));
      if (across.lengthSq() < 1e-4) across.set(latX, 0, latZ);
      across.normalize();
      leaf(b, base, out, across, 0.3 + rng() * 0.12, 0.085, LEAF_COLOURS[(n + k + tree.id) % LEAF_COLOURS.length]!, at + reach);
    }
  }
  // A leaf or two sprouting from the knuckle on top.
  {
    const at = range.from * 0.55;
    branchAt(tree, at, scratch, home);
    const base = new Vector3(scratch.x, scratch.y + scratch.radius * 0.9, scratch.z);
    const out = new Vector3(latX * 0.6 - dirX * 0.2, 1, latZ * 0.6 - dirZ * 0.2).normalize();
    const across = new Vector3(dirX, 0, dirZ);
    leaf(b, base, out, across, 0.26, 0.08, LEAF_COLOURS[(tree.id + 1) % LEAF_COLOURS.length]!, at);
  }

  if (home) buildHomeExtras(b, tree, scratch, rng);
  b.end();
}

/** Vines from the tip and the knuckle, and a nest in the crook by the trunk. */
function buildHomeExtras(b: Builder, tree: SceneryTree, scratch: BranchPoint, rng: () => number): void {
  const { dirX, dirZ, length } = tree.branch;
  const latX = -dirZ;
  const latZ = dirX;
  const vine = (at: number, sideways: number, drop: number): void => {
    branchAt(tree, at, scratch, true);
    const top = new Vector3(scratch.x + latX * sideways * scratch.radius * 0.9, scratch.y - scratch.radius * 0.3, scratch.z + latZ * sideways * scratch.radius * 0.9);
    const segments = 10;
    const first = b.count;
    for (let k = 0; k <= segments; k += 1) {
      const t = k / segments;
      const sway = 0.12 * Math.sin(t * 3 + at);
      for (const s of [-1, 1]) {
        point.set(top.x + dirX * s * 0.09 + latX * sway, top.y - drop * t, top.z + dirZ * s * 0.09 + latZ * sway);
        normal.set(latX, 0, latZ);
        // A vine's colour carries where on it this is: across 0..1, then metres down it.
        vineCoords.setRGB(s * 0.5 + 0.5, t * drop, 0);
        b.vertex(point, normal, vineCoords, at, 0, VINE);
      }
    }
    for (let k = 0; k < segments; k += 1) {
      const p = first + k * 2;
      b.triangle(p, p + 2, p + 1);
      b.triangle(p + 1, p + 2, p + 3);
    }
  };
  vine(length + 0.05, 1, 1.9);
  vine(0.45, -1, 1.25);

  // The nest, on top in the crook by the trunk, where his feet never reach.
  const at = Math.max(0.42, hangRange(tree).from - 0.62);
  branchAt(tree, at, scratch, true);
  const centre = new Vector3(scratch.x, scratch.y + scratch.radius * 0.95 + 0.04, scratch.z);
  const ringRadius = 0.2;
  const rings = 14;
  const radial = 5;
  tube(b, rings, radial, (i, c) => {
    const a = (i / rings) * Math.PI * 2;
    c.set(centre.x + Math.cos(a) * ringRadius, centre.y + 0.015 * Math.sin(a * 3), centre.z + Math.sin(a) * ringRadius);
    return { radius: 0.075 + 0.012 * Math.sin(a * 5), along: at };
  }, TWIG, NEST_COLOUR, (_along, around) => 0.18 * Math.sin(around * 3 + rng() * 6.28));
  // Its soft bottom, and two eggs.
  const firstBowl = b.count;
  normal.set(0, 1, 0);
  b.vertex(point.copy(centre).add(new Vector3(0, -0.03, 0)), normal, STRAW_COLOUR, at, 0, TWIG);
  for (let k = 0; k <= 10; k += 1) {
    const a = (k / 10) * Math.PI * 2;
    b.vertex(point.set(centre.x + Math.cos(a) * ringRadius, centre.y - 0.01, centre.z + Math.sin(a) * ringRadius), normal, STRAW_COLOUR, at, 0, TWIG);
  }
  for (let k = 0; k < 10; k += 1) b.triangle(firstBowl, firstBowl + 2 + k, firstBowl + 1 + k);
  for (let e = 0; e < 2; e += 1) {
    const ex = centre.x + (e === 0 ? 0.06 : -0.05) * dirX + (e === 0 ? 0.02 : -0.03) * latX;
    const ez = centre.z + (e === 0 ? 0.06 : -0.05) * dirZ + (e === 0 ? 0.02 : -0.03) * latZ;
    const first = b.count;
    const lat = 5;
    const lon = 7;
    for (let i = 0; i <= lat; i += 1) {
      const v = (i / lat) * Math.PI;
      for (let k = 0; k <= lon; k += 1) {
        const u = (k / lon) * Math.PI * 2;
        normal.set(Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u));
        point.set(ex + normal.x * 0.05, centre.y + 0.02 + normal.y * (normal.y > 0 ? 0.07 : 0.055), ez + normal.z * 0.05);
        b.vertex(point, normal, EGG_COLOURS[e]!, at, 0, LEAF);
      }
    }
    for (let i = 0; i < lat; i += 1) {
      for (let k = 0; k < lon; k += 1) {
        const p = first + i * (lon + 1) + k;
        const q = p + lon + 1;
        b.triangle(p, p + 1, q);
        b.triangle(p + 1, q + 1, q);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Material: the trunk's bark, its sway and its shake, plus moss, leaves, vines and the sag.

function branchMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', vertexColors: true, side: DoubleSide }), {
    key: 'world-branches',
    uniforms: { ...sceneryUniforms, uBounce: bounceUniform },
    vertexPars: `${TREE_SHAKE_PARS}\n${SAG_GLSL}
      attribute vec4 aBark; attribute vec4 aTree; attribute float aScale;
      uniform vec4 uBounce;
      varying vec4 vBark;`,
    vertex: /* glsl */`
      // The same sway and shake as the trunk it grows from, so the two never part.
      vec3 treeRoot = aTree.xyz;
      float yawC = cos(aTree.w);
      float yawS = sin(aTree.w);
      mat3 treeFrame = mat3(yawC * aScale, 0.0, -yawS * aScale, 0.0, aScale, 0.0, yawS * aScale, 0.0, yawC * aScale);
      vec3 rel = position - treeRoot;
      vec3 treeLocal = vec3(yawC * rel.x - yawS * rel.z, rel.y, yawS * rel.x + yawC * rel.z) / aScale;
      float treeGust = smoothstep(0.35, 0.9, vnoise(treeRoot.xz * 0.04 - uWind * uTime * 0.5));
      float treeH = max(treeLocal.y, 0.0) / 16.0;
      float treeWave = sin(uTime * 0.9 + treeRoot.x * 0.13 + treeRoot.z * 0.11);
      vec2 treeBend = (uWind * (0.15 + treeGust * 0.35) + vec2(treeWave, -treeWave * 0.6) * 0.12) * treeH * treeH;
      vec3 swayLocal = vec3(treeBend.x * 3.0, 0.0, treeBend.y * 3.0) + treeShake(treeRoot, treeLocal, vec4(0.0), treeFrame);
      transformed += treeFrame * swayLocal;
      if (abs(aBark.w - uBounce.x) < 0.5) transformed.y -= uBounce.z * branchSagAt(aBark.x, uBounce.y);
      if (aBark.z > 3.5) {
        // Vines swing from where they hang.
        float swayT = color.g * color.g * 0.12;
        transformed.x += sin(uTime * 1.3 + color.g * 0.8 + treeRoot.z) * 0.12 * swayT;
        transformed.z += cos(uTime * 1.1 + color.g * 0.6 + treeRoot.x) * 0.1 * swayT;
      }
    `,
    vertexEnd: 'vBark = aBark;',
    fragmentPars: 'varying vec4 vBark;',
    colour: /* glsl */`
      float kind = vBark.z;
      vec3 branchN = safeNormalise((vec4(vNormal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      if (kind > 3.5) {
        // Pairs of rounded leaves along a stem, as on the other vines.
        float vineAlong = vColor.g * 2.6;
        float cell = fract(vineAlong);
        float vineSide = vColor.r - 0.5;
        float vineLeaf = 1.0 - length(vec2(abs(vineSide) - 0.22, (cell - 0.5) * 0.55)) / 0.26;
        float stem = 1.0 - abs(vineSide) / 0.06;
        if (max(vineLeaf, stem) < 0.0) discard;
        vec3 vc = mix(${glsl('#2E9C5E')}, ${glsl('#58C26A')}, hash11(floor(vineAlong) + floor(vColor.r * 2.0) * 7.0) * 0.8);
        diffuseColor.rgb = vc * (0.8 + 0.2 * clamp(vineLeaf * 2.0, 0.0, 1.0));
      } else if (kind > 0.5 && kind < 1.5) {
        diffuseColor.rgb = vColor.rgb * (0.9 + 0.2 * vnoise(vWPos.xz * 9.0));
      } else {
        // Round the branch without a seam, streaking slowly along it like the trunk's grain.
        vec2 ring = vec2(cos(vBark.y), sin(vBark.y)) * 1.5;
        float streak = vnoise(ring + vec2(vBark.x * 0.35, vBark.x * 0.5));
        vec3 bark = mix(${glsl('#A8764E')}, ${glsl('#8E6A5E')}, streak * 0.5 + 0.15);
        if (kind > 2.5) bark = mix(bark, ${glsl('#7A5236')}, 0.35) * 1.1;
        float mossy = kind > 1.5 && kind < 2.5 ? 1.0 : 0.0;
        // Moss on the tops of the home branch, and a touch of it on every knuckle.
        float top = smoothstep(0.25, 0.8, branchN.y);
        float clumps = vnoise(vWPos.xz * 3.1 + vWPos.y * 2.0);
        bark = mix(bark, mix(${glsl('#4FA872')}, ${glsl('#7FB64E')}, clumps), clamp(mossy * top * (0.55 + 0.6 * clumps), 0.0, 1.0));
        bark = mix(bark, ${glsl('#4FA872')}, (1.0 - smoothstep(0.4, 1.0, vBark.x)) * top * 0.35 * clumps);
        diffuseColor.rgb = bark * vColor.rgb;
      }
    `,
    light: /* glsl */`
      vec3 branchV = safeNormalise(vViewPosition, vec3(0.0, 0.0, 1.0));
      float branchRim = pow(max(1.0 - clamp(abs(dot(normal, branchV)), 0.0, 1.0), 0.0), 2.5);
      vec3 branchNW = safeNormalise((vec4(normal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      float branchSun = clamp(dot(branchNW, SUN_DIR) * 0.5 + 0.5, 0.0, 1.0);
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#8A90D8')} * (1.0 - branchSun) * 0.35;
      reflectedLight.directDiffuse += ${glsl('#FFD2A0')} * branchRim * (0.15 + 0.5 * branchSun) * diffuseColor.rgb * 1.6;
    `,
  });
}

// ---------------------------------------------------------------------------------------------

/** Branches further than this from the camera are left out, metres; their trees hide them. */
const REACH: Readonly<Record<Tier, number>> = { high: 48, low: 40 };
/** The camera may move this far before the near set is picked again, metres. */
const REPICK = 5;

export interface BranchesView extends View {
  /** Triangles drawn this frame, for budgets. */
  readonly triangles: number;
  /** Triangles of every branch at once. */
  readonly total: number;
}

export function createBranches(world: World, tier: Tier): BranchesView {
  const builders: Record<Tier, Builder> = { high: new Builder(), low: new Builder() };
  for (const level of ['high', 'low'] as const) {
    world.trees.forEach((tree, index) => buildBranch(builders[level], world, tree, index, level));
  }
  const geometries = {} as Record<Tier, BufferGeometry>;
  for (const level of ['high', 'low'] as const) {
    const b = builders[level];
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(b.position), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(b.normal), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(b.colour), 3));
    g.setAttribute('aBark', new BufferAttribute(new Float32Array(b.bark), 4));
    g.setAttribute('aTree', new BufferAttribute(new Float32Array(b.tree), 4));
    g.setAttribute('aScale', new BufferAttribute(new Float32Array(b.scale), 1));
    const big = b.count > 65535;
    const index = new BufferAttribute(big ? new Uint32Array(b.index.length) : new Uint16Array(b.index.length), 1);
    g.setIndex(index);
    g.boundingSphere = new Sphere(new Vector3(0, 0, 0), world.radius * 2);
    geometries[level] = g;
  }
  const mesh = new Mesh(geometries[tier], branchMaterial());
  mesh.name = 'branches';
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;

  let current: Tier = tier;
  const pickedAt = new Vector3(1e6, 0, 1e6);
  let drawn = 0;
  const pick = (x: number, z: number): void => {
    pickedAt.set(x, 0, z);
    const b = builders[current];
    const g = geometries[current];
    const index = g.getIndex()!;
    const out = index.array as Uint16Array | Uint32Array;
    const reach = REACH[current];
    let n = 0;
    for (let i = 0; i < world.trees.length; i += 1) {
      const tree = world.trees[i]!;
      const far = Math.hypot(tree.x - x, tree.z - z);
      // The home branch is always there: it is the first thing anybody sees.
      if (far > reach && i !== world.homeTree) continue;
      const range = b.ranges[i]!;
      for (let k = range.start; k < range.end; k += 1) out[n++] = b.index[k]!;
    }
    g.setDrawRange(0, n);
    index.needsUpdate = true;
    drawn = n / 3;
  };

  // The bounce: a sag under him that springs when he grabs, lets go or swings.
  let sag = 0;
  let sagVelocity = 0;
  let loadAlong = 0;
  let bentTree = -1;
  const kick = (events: readonly SimEvent[], perch: number): void => {
    for (const e of events) {
      if (e.type !== 'perch') continue;
      if (e.action === 'drop') sagVelocity -= 0.55;
      else if (e.action === 'hang') sagVelocity += 0.45;
    }
    void perch;
  };

  return {
    object: mesh,
    get triangles() { return drawn; },
    get total() { return builders[current].index.length / 3; },
    update(frame: FrameContext): void {
      if (frame.tier !== current) {
        current = frame.tier;
        mesh.geometry = geometries[current];
        pickedAt.set(1e6, 0, 1e6);
      }
      const eye = frame.camera.position;
      if ((eye.x - pickedAt.x) ** 2 + (eye.z - pickedAt.z) ** 2 > REPICK * REPICK) pick(eye.x, eye.z);

      const player = frame.player;
      const dt = frame.dt;
      kick(frame.events, player.perch);
      const hanging = player.mode === 'hang' && player.perch >= 0;
      if (hanging) {
        if (bentTree !== player.perch) {
          bentTree = player.perch;
          sag = 0;
        }
        const tree = world.trees[player.perch]!;
        const { dirX, dirZ } = tree.branch;
        const rightX = -dirZ;
        const rightZ = dirX;
        const sideways = Math.sin(frame.pose.swing ?? 0) * 1.35;
        const bx = frame.pose.pos.x - rightX * sideways - tree.x;
        const bz = frame.pose.pos.z - rightZ * sideways - tree.z;
        loadAlong = bx * dirX + bz * dirZ;
      }
      if (bentTree >= 0 && dt > 0) {
        const tree = world.trees[bentTree]!;
        // He weighs more at the bottom of a swing.
        const swingSpeed = player.mode === 'hang' ? player.speed : 0;
        const weight = hanging ? 1 + 0.35 * (swingSpeed * swingSpeed) / (9.8 * 1.35) : 0;
        const reach = clamp(loadAlong / tree.branch.length, 0, 1);
        const rest = weight * (0.025 + 0.07 * reach * reach);
        const omega = Math.PI * 2 * 2.1;
        const steps = Math.ceil(dt / (1 / 120));
        const h = dt / steps;
        for (let i = 0; i < steps; i += 1) {
          sagVelocity += (omega * omega * (rest - sag) - 2 * 0.16 * omega * sagVelocity) * h;
          sag += sagVelocity * h;
        }
        if (!hanging && Math.abs(sag) < 1e-4 && Math.abs(sagVelocity) < 1e-3) {
          bentTree = -1;
          sag = 0;
          sagVelocity = 0;
        }
      }
      branchBounce.tree = bentTree;
      branchBounce.along = loadAlong;
      branchBounce.sag = bentTree >= 0 ? sag : 0;
      bounceUniform.value.set(bentTree, loadAlong, branchBounce.sag, 0);
    },
  };
}
