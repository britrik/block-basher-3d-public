import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  Vector2,
  Vector3,
  Vector4,
  type IUniform,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, lerp, makeRng, valueNoise2 } from '../../core/math';
import type { SceneryTree, World } from '../../sim/types';
import type { FrameContext, Tier } from '../view';
import { vineMaterial } from './islands';
import { glsl, icosphere, PALETTE, patchMaterial } from './palette';
import { CLIFF, cliffFaceZ, cliffLedges, GLSL_TERRAIN, type Occluder, type TerrainData } from './terrain';

// ---------------------------------------------------------------------------------------------
// The island answers the stick. Two small sets of uniforms, shared by reference like worldUniforms:
// the last eight shaken trees (a clonk on the trunk, or the player flying through a canopy), and the
// last swing, which bends the grass, flowers, ferns and big leaves near the player away from the stick.

/** Shaken trees remembered at once; a slam clonks at most four. */
export const SHAKE_SLOTS = 8;
/** Seconds a shake lasts: trunk shiver 0.5 s, canopy squash and sway 1.2 s. */
export const SHAKE_LIFE = 1.3;

export const sceneryUniforms = {
  /** Per slot: tree x, z, start time, silhouette height at scale 1. */
  uShakeA: { value: Array.from({ length: SHAKE_SLOTS }, () => new Vector4(1e5, 1e5, -1e4, 1)) },
  /** Per slot: push direction x, z (world, unit), sway strength, trunk shiver (0 for a fly-through). */
  uShakeB: { value: Array.from({ length: SHAKE_SLOTS }, () => new Vector4(1, 0, 0, 0)) },
  /** Last swing: player x, y, z, start time. */
  uSwingA: { value: new Vector4(0, -1e4, 0, -1e4) },
  /** Last swing: forward x, z, swing side, reach in metres. */
  uSwingB: { value: new Vector4(0, 1, 1, 3.2) },
};

/**
 * Picks the slot for a new shake: the tree's own slot if it is still shaking (so a second clonk
 * restarts it), otherwise the slot whose shake started longest ago.
 */
export function pickShakeSlot(slots: readonly Vector4[], x: number, z: number): number {
  let oldest = 0;
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i]!;
    if ((s.x - x) ** 2 + (s.y - z) ** 2 < 0.04) return i;
    if (s.z < slots[oldest]!.z) oldest = i;
  }
  return oldest;
}

/**
 * Starts a tree shaking along (dirX, dirZ). strength scales the canopy squash and sway; shiver is
 * 1 for a clonk on the trunk and 0 when something only brushed the canopy.
 */
export function shakeTree(tree: SceneryTree, dirX: number, dirZ: number, strength: number, shiver: number, time: number): void {
  const a = sceneryUniforms.uShakeA.value;
  const i = pickShakeSlot(a, tree.x, tree.z);
  const length = Math.hypot(dirX, dirZ);
  const dx = length > 1e-4 ? dirX / length : Math.sin(tree.yaw);
  const dz = length > 1e-4 ? dirZ / length : Math.cos(tree.yaw);
  a[i]!.set(tree.x, tree.z, time, SHAPES[tree.shape]?.height ?? 10);
  sceneryUniforms.uShakeB.value[i]!.set(dx, dz, strength, shiver);
}

/** Records a swing for the bending plants. side: the player's swingSide; reach in metres. */
export function swingAt(x: number, y: number, z: number, yaw: number, side: number, reach: number, time: number): void {
  sceneryUniforms.uSwingA.value.set(x, y, z, time);
  sceneryUniforms.uSwingB.value.set(Math.sin(yaw), Math.cos(yaw), side, reach);
}

/** The stick's swing: how far a plant rooted at `root` is pushed, in world xz (length 0..1). */
const SWING_PARS = /* glsl */`
uniform vec4 uSwingA;
uniform vec4 uSwingB;
vec2 swingPush(vec3 root) {
  float age = uTime - uSwingA.w;
  if (age < 0.0 || age > 1.3) return vec2(0.0);
  vec2 rel = root.xz - uSwingA.xz;
  float d = length(rel);
  float reach = uSwingB.w;
  float w = (1.0 - smoothstep(reach * 0.7, reach, d)) * (1.0 - smoothstep(1.4, 2.8, abs(root.y - uSwingA.y)));
  if (w <= 0.0) return vec2(0.0);
  vec2 fwd = uSwingB.xy;
  vec2 left = vec2(fwd.y, -fwd.x);
  vec2 n = d > 0.05 ? rel / d : fwd;
  w *= smoothstep(-0.8, -0.1, dot(n, fwd));
  // The stick sweeps from the side it starts on to the other in about 0.16 s; each plant is struck
  // as it passes, pushed out and along the stroke, then springs back with a wobble.
  float across = dot(n, left) * uSwingB.z;
  float a = age - (0.04 + 0.08 * (across + 1.0)) - d * 0.012;
  if (a <= 0.0) return vec2(0.0);
  float s = a < 0.07 ? smoothstep(0.0, 0.07, a) : cos((a - 0.07) * 11.0) * exp(-(a - 0.07) * 4.2);
  return safeNormalise(n + left * uSwingB.z * 0.9, fwd) * s * w;
}
`;

/**
 * Offset, in the tree's own space, of a vertex of a shaken tree. root: the tree's base in the world;
 * p: the vertex in the tree's space; pad: its canopy centre with w = 1 for canopy vertices (they
 * squash like jelly), else 0. The trunk, canopy and vines share it, so they never come apart.
 */
export const TREE_SHAKE_PARS = /* glsl */`
uniform vec4 uShakeA[${SHAKE_SLOTS}];
uniform vec4 uShakeB[${SHAKE_SLOTS}];
vec3 treeShake(vec3 root, vec3 p, vec4 pad, mat3 im) {
  vec3 off = vec3(0.0);
  for (int i = 0; i < ${SHAKE_SLOTS}; i += 1) {
    vec4 a = uShakeA[i];
    vec2 dd = root.xz - a.xy;
    float t = uTime - a.z;
    if (dot(dd, dd) > 0.36 || t < 0.0 || t > ${SHAKE_LIFE.toFixed(2)}) continue;
    vec4 b = uShakeB[i];
    // The push direction in the tree's own space (the instance carries yaw and a uniform scale).
    vec2 dirL = (transpose(im) * vec3(b.x, 0.0, b.y)).xz / max(length(im[0]), 1e-3);
    float u = clamp(p.y / a.w, 0.0, 1.4);
    float end = 1.0 - smoothstep(0.85, 1.25, t);
    // Trunk: a judder of about 2.75 degrees at 8 Hz, gone by 0.5 s. It bends from the foot rather than
    // tipping, so the part beside him visibly shakes too.
    float shiver = b.w * 0.048 * exp(-t * 7.0) * cos(t * 50.0) * (1.0 - smoothstep(0.3, 0.5, t));
    float bend = a.w * pow(min(u, 1.0), 0.7) + max(p.y - a.w, 0.0);
    // Crown: lags behind, then sways along the push and settles.
    float lt = max(t - 0.07, 0.0);
    float sway = b.z * 0.075 * a.w * sin(lt * 8.5) * exp(-lt * 2.6) * end;
    off.xz += dirL * (shiver * bend + sway * u * u);
    // Canopy: squashes flat and wide, then wobbles back.
    float sq = b.z * 0.15 * exp(-t * 3.0) * cos(t * 11.0) * end * pad.w;
    vec3 rel = p - pad.xyz;
    off.y -= rel.y * sq + abs(rel.x + rel.z) * sq * 0.05;
    off.xz += rel.xz * sq * 0.55;
  }
  return off;
}
`;

/** A rough copy of the flower shader's patchiness, so effects know where the flowers are. */
function hash12(x: number, y: number): number {
  const fr = (v: number): number => v - Math.floor(v);
  let px = fr(x * 0.1031);
  let py = fr(y * 0.1031);
  let pz = fr(x * 0.1031);
  const d = px * (py + 33.33) + py * (pz + 33.33) + pz * (px + 33.33);
  px += d; py += d; pz += d;
  return fr((px + py) * pz);
}

function vnoiseJs(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash12(ix, iy);
  const b = hash12(ix + 1, iy);
  const c = hash12(ix, iy + 1);
  const d = hash12(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Reads the flower cover near a point (0 bare .. 1 a full patch). Set once foliage exists. */
export const flowerProbe: { cover: (x: number, z: number) => number } = { cover: () => 0 };

// ---------------------------------------------------------------------------------------------
// Grass: two rings of curved blades that recentre on the player and wrap, so blades stay put in
// the world. The near ring is dense with smooth four-segment blades; the far ring is sparser,
// two segments, and fills in where the near one fades. Blades read the terrain textures for their
// height, colour and baked sunlight, and climb onto a floating island when the player is up there.

const NEAR_GRASS = {
  high: { count: 6000, tile: 15, segments: 4, width: 1.04 },
  low: { count: 2400, tile: 12, segments: 3, width: 1.3 },
} as const;
const FAR_GRASS = {
  high: { count: 10000, tile: 40, width: 1.4 },
  low: { count: 3000, tile: 26, width: 1.9 },
} as const;
const FLOWERS = {
  high: { count: 1200, tile: 56 },
  low: { count: 480, tile: 36 },
} as const;

/** A tapered strip of `segments` quads ending in a point; x across (-0.5..0.5), y along (0..1). */
function bladeStrip(segments: number): { positions: Float32Array; index: number[] } {
  const positions: number[] = [];
  const index: number[] = [];
  for (let k = 0; k < segments; k += 1) {
    const t = k / segments;
    const w = 1 - Math.pow(t, 1.6) * 0.75;
    positions.push(-0.5 * w, t, 0, 0.5 * w, t, 0);
  }
  positions.push(0, 1, 0);
  for (let k = 0; k < segments - 1; k += 1) {
    const p = k * 2;
    index.push(p, p + 1, p + 2, p + 1, p + 3, p + 2);
  }
  const p = (segments - 1) * 2;
  index.push(p, p + 1, p + 2);
  return { positions: new Float32Array(positions), index };
}

function scatter(count: number, seed: number): Float32Array {
  const offsets = new Float32Array(count * 4);
  const rng = makeRng(seed);
  const side = Math.ceil(Math.sqrt(count));
  const order: number[] = [];
  for (let i = 0; i < side * side; i += 1) order.push(i);
  // Shuffled so any prefix is an even sample: the low tier draws fewer of the same blades.
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  for (let n = 0; n < count; n += 1) {
    const cell = order[n]!;
    offsets[n * 4] = (cell % side + rng()) / side;
    offsets[n * 4 + 1] = (Math.floor(cell / side) + rng()) / side;
    offsets[n * 4 + 2] = rng();
    offsets[n * 4 + 3] = rng();
  }
  return offsets;
}

function bladeGeometry(count: number, seed: number, segments: number): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  const strip = bladeStrip(segments);
  geometry.setAttribute('position', new BufferAttribute(strip.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(strip.positions.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setIndex(strip.index);
  geometry.setAttribute('aOffset', new InstancedBufferAttribute(scatter(count, seed), 4));
  geometry.instanceCount = count;
  return geometry;
}

interface RingUniforms {
  uRingCentre: IUniform<Vector2>;
  uTile: IUniform<number>;
  /** Tile of the near ring, so the far ring can leave a hole for it (0: no hole). */
  uInnerTile: IUniform<number>;
  uWidthBoost: IUniform<number>;
  uIslands: IUniform<Vector4[]>;
}

const ISLAND_PARS = /* glsl */`
uniform vec4 uIslands[4];
/** Puts a root on a floating island's dome when the player is up at that island. */
bool onIsland(vec2 xz, out float y) {
  for (int i = 0; i < 4; i += 1) {
    vec4 isl = uIslands[i];
    vec2 d = xz - vec2(isl.x, isl.z);
    float q2 = dot(d, d) / (isl.w * isl.w);
    if (q2 < 0.94 && uPlayer.y > isl.y - 6.0) {
      y = isl.y + 0.6 * (1.0 - q2);
      return true;
    }
  }
  return false;
}
`;

const RING_ROOT = /* glsl */`
  vec2 ringOrigin = uRingCentre - uTile * 0.5;
  vec2 rootXZ = ringOrigin + mod(aOffset.xy * uTile - ringOrigin, uTile);
  vec2 ringRel = (rootXZ - uRingCentre) / (uTile * 0.5);
  float ringEdge = pow(pow(abs(ringRel.x), 4.0) + pow(abs(ringRel.y), 4.0), 0.25);
  float ringFade = 1.0 - smoothstep(0.62, 0.98, ringEdge);
  if (uInnerTile > 0.0) {
    vec2 innerRel = (rootXZ - uRingCentre) / (uInnerTile * 0.5);
    float innerEdge = pow(pow(abs(innerRel.x), 4.0) + pow(abs(innerRel.y), 4.0), 0.25);
    ringFade *= smoothstep(0.62, 0.98, innerEdge);
  }
  vec2 rootUv = terrainUv(rootXZ);
  vec4 g0 = texture2D(uT0, rootUv);
  vec4 g1 = texture2D(uT1, rootUv);
  vec4 g2 = texture2D(uT2, rootUv);
  vec3 groundN = terrainNormal(g0);
  float islandY;
  bool lifted = onIsland(rootXZ, islandY);
  if (lifted) {
    g0 = vec4(islandY, 0.0, 0.0, 0.0);
    g1 = vec4(0.0, 1.0, 1.0, 0.45);
    g2 = vec4(0.0);
    groundN = vec3(0.0, 1.0, 0.0);
  }
`;

const ISLAND_GRASS = /* glsl */`
vec3 islandGrass(vec2 xz) {
  return mix(${glsl('#7ED348')}, ${glsl('#A2DA4E')}, vnoise(xz * 0.35) * 0.6);
}
`;

function grassMaterial(data: TerrainData, ring: RingUniforms, kind: 'near' | 'far' | 'static', low: boolean): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide });
  const statics = kind === 'static';
  return patchMaterial(material, {
    key: `world-grass-${kind}-${low ? 'low' : 'high'}`,
    shadowMap: !low,
    uniforms: { ...data.uniforms, ...ring, ...sceneryUniforms },
    vertexPars: /* glsl */`
      ${GLSL_TERRAIN}
      ${ISLAND_PARS}
      ${ISLAND_GRASS}
      ${SWING_PARS}
      uniform vec2 uRingCentre;
      uniform float uTile;
      uniform float uInnerTile;
      uniform float uWidthBoost;
      attribute vec4 aOffset;
      ${statics ? 'attribute vec3 aRoot;' : ''}
      varying vec3 vGround;
      varying float vAlong;
      varying float vGust;
      varying float vBladeSun;
      varying float vGrassRootY;
    `,
    vertexNormal: /* glsl */`
      ${statics ? /* glsl */`
        vec2 rootXZ = aRoot.xz;
        float rootY = aRoot.y;
        vec3 groundN = vec3(0.0, 1.0, 0.0);
        vec3 ground = islandGrass(rootXZ);
        float sunVis = 1.0;
        // Hidden where the live ring has climbed onto this island.
        vec2 ringRel = (rootXZ - uRingCentre) / (uTile * 0.5);
        float ringEdge = pow(pow(abs(ringRel.x), 4.0) + pow(abs(ringRel.y), 4.0), 0.25);
        float ignore;
        float keep = onIsland(rootXZ, ignore) ? smoothstep(0.62, 0.98, ringEdge) : 1.0;
      ` : /* glsl */`
        ${RING_ROOT}
        float rootY = g0.x;
        vec3 ground = lifted ? islandGrass(rootXZ) : groundGrass(rootXZ, rootY, g1, g2);
        float sunVis = g1.g;
        float keep = ringFade;
        keep *= 1.0 - smoothstep(0.2, 0.55, g1.r);
        keep *= 1.0 - smoothstep(0.26, 0.4, 1.0 - groundN.y);
        keep *= 1.0 - smoothstep(0.2, 0.5, g0.a);
        keep *= smoothstep(-7.0, -2.0, rootY);
      `}
      float rnd = aOffset.z;
      float rnd2 = aOffset.w;
      // Clumps: patches of taller grass with shorter tufts between.
      float clump = smoothstep(0.2, 0.85, vnoise(rootXZ * 0.32 + 7.0)) * 0.7 + vnoise(rootXZ * 1.1) * 0.3;
      float bladeH = mix(0.28, 0.7, rnd) * (0.55 + 0.85 * clump) * keep;
      float bladeW = mix(0.07, 0.115, rnd2) * uWidthBoost * keep * (0.85 + 0.3 * clump);
      float yaw = rnd2 * 6.2831 + rnd * 2.0;
      vec2 across = vec2(cos(yaw), sin(yaw));
      vec2 facing = vec2(-across.y, across.x);
      float along = position.y;
      // Gusts travel visibly across the field; each blade adds its own flutter.
      float gust = smoothstep(0.38, 0.85, vnoise(rootXZ * 0.04 - uWind * uTime * 0.5));
      float flutter = sin(uTime * 3.4 + rnd * 6.2831 + dot(rootXZ, vec2(0.6, 0.35)));
      vec2 bend = facing * (0.04 + rnd * 0.16) + uWind * (0.1 + gust * 0.6) + vec2(-uWind.y, uWind.x) * flutter * 0.05;
      vec2 away = rootXZ - uPlayer.xz;
      float awayD = length(away);
      float push = (1.0 - smoothstep(0.3, 1.5, awayD)) * (1.0 - smoothstep(0.5, 2.0, abs(uPlayer.y - rootY)));
      bend += away / max(awayD, 0.01) * push * 1.4;
      bend += swingPush(vec3(rootXZ.x, rootY, rootXZ.y)) * 2.2;
      float bendL = min(length(bend), 1.3);
      float curve = along * along;
      vec3 bladePos = vec3(rootXZ.x, rootY - 0.05, rootXZ.y);
      bladePos.xz += across * position.x * bladeW;
      bladePos.xz += bend * curve * bladeH;
      bladePos.y += along * bladeH * (1.0 - 0.3 * bendL * bendL * along);
      // Rounded cross-section: edges lean their normals outwards, so blades shade softly.
      vec3 bladeN = safeNormalise(vec3(facing.x, 0.8, facing.y) + vec3(across.x, 0.0, across.y) * position.x * 0.7 - vec3(bend.x, 0.0, bend.y) * along * 0.4, vec3(0.0, 1.0, 0.0));
      objectNormal = safeNormalise(mix(bladeN, groundN, 0.68), vec3(0.0, 1.0, 0.0));
      vGround = ground;
      vAlong = along;
      vGust = gust;
      vBladeSun = sunVis;
      vGrassRootY = rootY;
    `,
    vertex: 'transformed = bladePos;',
    fragmentPars: 'varying vec3 vGround; varying float vAlong; varying float vGust; varying float vBladeSun; varying float vGrassRootY;',
    colour: /* glsl */`
      vec3 base = vGround * vec3(0.78, 0.86, 0.84);
      vec3 tip = vGround * 1.1 + ${glsl('#E2F59A')} * 0.12;
      vec3 c = mix(base, tip, smoothstep(0.0, 1.0, vAlong));
      c += ${glsl('#EAF7B0')} * vGust * vAlong * 0.1;
      ${low ? /* glsl */`
      float blobHeight = abs(uPlayer.y - vGrassRootY);
      float blob = (1.0 - smoothstep(0.25, 2.1, length(vWPos.xz - uPlayer.xz)))
        * (1.0 - smoothstep(0.6, 4.8, blobHeight));
      c = mix(c, c * ${glsl('#8994C7')}, blob * 0.42);
      ` : ''}
      diffuseColor.rgb = c;
      wSunVis = vBladeSun;
      wAO = mix(0.72, 1.0, vAlong);
    `,
    normal: 'normal = safeNormalise(vNormal, vec3(0.0, 1.0, 0.0));',
    light: /* glsl */`
      // Sun glowing through the tips when looking towards it.
      vec3 grassView = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      float through = pow(max(dot(grassView, SUN_DIR), 0.0), 3.0);
      reflectedLight.directDiffuse += diffuseColor.rgb * ${glsl(PALETTE.sun)} * through * vAlong * wSunVis * 1.2;
    `,
  });
}

function flowerGeometry(count: number, seed: number): InstancedBufferGeometry {
  // A stem and a five-petal head; uv.x > 1 marks the head.
  const positions: number[] = [-0.02, 0, 0, 0.02, 0, 0, -0.015, 1, 0, 0.015, 1, 0];
  const uvs: number[] = [0, 0, 0, 0, 0, 1, 0, 1];
  const index: number[] = [0, 1, 2, 1, 3, 2];
  positions.push(0, 1, 0);
  uvs.push(2, 0);
  for (let i = 0; i < 5; i += 1) {
    const a = i / 5 * Math.PI * 2;
    positions.push(Math.cos(a) * 0.16, 1.02, Math.sin(a) * 0.16);
    uvs.push(2, 1);
  }
  for (let i = 0; i < 5; i += 1) index.push(4, 5 + ((i + 1) % 5), 5 + i);
  const out = new InstancedBufferGeometry();
  out.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  out.setAttribute('normal', new BufferAttribute(new Float32Array(positions.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  out.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  out.setIndex(index);
  out.setAttribute('aOffset', new InstancedBufferAttribute(scatter(count, seed), 4));
  out.instanceCount = count;
  return out;
}

function flowerMaterial(data: TerrainData, ring: RingUniforms, low: boolean): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide }), {
    key: `world-flowers-${low ? 'low' : 'high'}`,
    shadowMap: !low,
    uniforms: { ...data.uniforms, ...ring, ...sceneryUniforms },
    vertexPars: /* glsl */`
      ${GLSL_TERRAIN}
      ${ISLAND_PARS}
      ${SWING_PARS}
      uniform vec2 uRingCentre;
      uniform float uTile;
      uniform float uInnerTile;
      attribute vec4 aOffset;
      varying vec3 vPetal;
      varying float vHead;
      varying float vFlowerSun;
      varying vec2 vFlowerUv;
      varying float vFlowerRootY;
    `,
    vertexNormal: /* glsl */`
      ${RING_ROOT}
      float patchy = smoothstep(0.52, 0.72, vnoise(rootXZ * 0.07 + 31.0) + g2.g * 0.25 + g2.b * 0.2 - g2.r * 0.3);
      float keep = ringFade * patchy;
      keep *= 1.0 - smoothstep(0.1, 0.4, g1.r);
      keep *= 1.0 - smoothstep(0.2, 0.32, 1.0 - groundN.y);
      keep *= smoothstep(-4.0, 0.0, g0.x);
      float rnd = aOffset.z;
      float h = mix(0.28, 0.55, aOffset.w) * keep;
      float sway = sin(uTime * 2.2 + rnd * 6.28 + rootXZ.x * 0.3) * 0.05 + uWind.x * 0.04;
      float isHead = step(1.5, uv.x);
      vec3 p = position;
      float ang = rnd * 6.2831;
      p.xz = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * p.xz;
      vec3 flowerPos = vec3(rootXZ.x, g0.x - 0.03, rootXZ.y) + vec3(p.x * keep, p.y * h, p.z * keep);
      flowerPos.xz += vec2(sway, sway * 0.6) * p.y * h * 3.0;
      vec2 flowerPush = swingPush(vec3(rootXZ.x, g0.x, rootXZ.y));
      flowerPos.xz += flowerPush * p.y * h * 1.5;
      flowerPos.y -= dot(flowerPush, flowerPush) * p.y * h * 0.35;
      objectNormal = isHead > 0.5 ? safeNormalise(vec3(0.0, 1.0, 0.0) + groundN * 0.3, vec3(0.0, 1.0, 0.0)) : groundN;
      float pick = fract(rnd * 7.31);
      vec3 col = pick < 0.4 ? ${glsl('#5D97FF')} : pick < 0.7 ? ${glsl('#F2F6FF')} : pick < 0.88 ? ${glsl('#8FD0FF')} : ${glsl('#B6A6FF')};
      vPetal = col;
      vHead = isHead;
      vFlowerSun = g1.g;
      vFlowerUv = uv;
      vFlowerRootY = g0.x;
    `,
    vertex: 'transformed = flowerPos;',
    fragmentPars: 'varying vec3 vPetal; varying float vHead; varying float vFlowerSun; varying vec2 vFlowerUv; varying float vFlowerRootY;',
    colour: /* glsl */`
      vec3 stem = ${glsl('#3E9E55')};
      float centre = 1.0 - smoothstep(0.15, 0.35, vFlowerUv.y);
      vec3 head = mix(vPetal, ${glsl('#FFFBE8')}, centre * 0.8);
      diffuseColor.rgb = mix(stem, head * 1.08, vHead);
      ${low ? /* glsl */`
      float blobHeight = abs(uPlayer.y - vFlowerRootY);
      float blob = (1.0 - smoothstep(0.25, 2.1, length(vWPos.xz - uPlayer.xz)))
        * (1.0 - smoothstep(0.6, 4.8, blobHeight));
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * ${glsl('#8994C7')}, blob * 0.42);
      ` : ''}
      wSunVis = vFlowerSun;
    `,
    normal: 'normal = safeNormalise(vNormal, vec3(0.0, 1.0, 0.0));',
    light: 'reflectedLight.indirectDiffuse += diffuseColor.rgb * 0.12 * vHead;',
  });
}

// ---------------------------------------------------------------------------------------------
// Ferns and big jungle leaves: static scatter, cut out in the shader.

/**
 * Arching fronds: each rises steeply from the crown, curves outward and droops at the tip.
 * uv.x across (0..1), uv.y along (0..1); `sway` grows towards the tip.
 */
function frondGeometry(fronds: number, segments: number, length: number, width: number, droop: number, seed: number): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const sway: number[] = [];
  const index: number[] = [];
  const rng = makeRng(seed);
  for (let f = 0; f < fronds; f += 1) {
    const a = (f + rng() * 0.6) / fronds * Math.PI * 2;
    const dir = new Vector3(Math.cos(a), 0, Math.sin(a));
    const side = new Vector3(-dir.z, 0, dir.x);
    const len = length * (0.75 + rng() * 0.45);
    const rise = 0.85 + rng() * 0.35;
    const base = positions.length / 3;
    for (let k = 0; k <= segments; k += 1) {
      const t = k / segments;
      // A smooth arc: launch angle about 60 degrees, gravity pulling the tip down.
      const out = len * (0.15 + 0.85 * t) * t + 0.05;
      const y = len * (rise * 1.1 * t - (0.55 + droop * 0.6) * t * t);
      const w = width * Math.pow(Math.sin(Math.min(1, t * 1.08) * Math.PI), 0.7) * (1 - t * 0.25) + 0.015;
      // A shallow V across the frond so it catches light on both halves.
      for (const s of [-1, 1]) {
        positions.push(dir.x * out + side.x * w * s * 0.5, y + w * 0.12, dir.z * out + side.z * w * s * 0.5);
        uvs.push(s * 0.5 + 0.5, t);
        sway.push(t);
      }
    }
    for (let k = 0; k < segments; k += 1) {
      const p = base + k * 2;
      index.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setAttribute('sway', new BufferAttribute(new Float32Array(sway), 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

function frondMaterial(data: TerrainData, key: string, leaflets: boolean): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide }), {
    key,
    uniforms: { ...data.uniforms, ...sceneryUniforms },
    vertexPars: `${GLSL_TERRAIN}\n${SWING_PARS}\nattribute float sway; varying vec2 vLeafUv; varying float vLeafSun; varying vec3 vLeafGround;`,
    vertex: /* glsl */`
      vec3 leafRoot = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      float leafGust = smoothstep(0.38, 0.85, vnoise(leafRoot.xz * 0.04 - uWind * uTime * 0.5));
      float leafWave = sin(uTime * 2.1 + leafRoot.x * 0.4 + leafRoot.z * 0.3);
      transformed.y += (leafWave * 0.05 - leafGust * 0.1) * sway * sway * 2.0;
      transformed.x += leafWave * 0.04 * sway;
      // Pushed away by the stick: the push in the plant's own space, strongest at the tips.
      vec2 leafPush = swingPush(leafRoot);
      if (dot(leafPush, leafPush) > 1e-6) {
        mat3 leafM = mat3(instanceMatrix);
        vec2 leafPushL = (transpose(leafM) * vec3(leafPush.x, 0.0, leafPush.y)).xz / max(dot(leafM[0], leafM[0]), 1e-4);
        transformed.xz += leafPushL * sway * 0.85;
        transformed.y -= length(leafPushL) * sway * sway * 0.35;
      }
    `,
    vertexEnd: /* glsl */`
      vLeafUv = uv;
      vec2 leafUvT = terrainUv(vWPos.xz);
      vLeafSun = texture2D(uT1, leafUvT).g;
      vLeafGround = groundGrass(vWPos.xz, vWPos.y, texture2D(uT1, leafUvT), texture2D(uT2, leafUvT));
    `,
    fragmentPars: 'varying vec2 vLeafUv; varying float vLeafSun; varying vec3 vLeafGround;',
    colour: leaflets ? /* glsl */`
      // Pinnate leaflets either side of a rib, angled towards the tip, rounded at their ends.
      float across = abs(vLeafUv.x - 0.5) * 2.0;
      float count = 13.0;
      float cell = fract(vLeafUv.y * count - across * 0.9);
      float leafletWidth = 0.5 - 0.42 * across * across;
      float gap = abs(cell - 0.5);
      if (across > 0.07 && gap > leafletWidth) discard;
      vec3 c = mix(${glsl('#2A9A5E')}, ${glsl('#7AD266')}, smoothstep(0.0, 1.0, vLeafUv.y) * 0.7 + across * 0.25);
      c = mix(c, ${glsl('#A8E08A')}, (1.0 - smoothstep(0.0, 0.08, across)) * 0.5);
      diffuseColor.rgb = mix(c, vLeafGround, 0.25);
      wSunVis = max(vLeafSun, 0.35);
      wAO = 0.75 + 0.25 * vLeafUv.y;
    ` : /* glsl */`
      // A broad leaf with a pale midrib and veins; edges trimmed into a soft heart shape.
      float across = abs(vLeafUv.x - 0.5) * 2.0;
      float outline = across - sin(min(1.0, vLeafUv.y * 1.05) * 3.14159) * 0.98;
      if (outline > 0.0) discard;
      float rib = 1.0 - smoothstep(0.0, 0.05, across);
      float veins = smoothstep(0.85, 1.0, sin((vLeafUv.y * 9.0 - across * 2.2) * 3.14159));
      vec3 c = mix(${glsl('#1F8A66')}, ${glsl('#4DB872')}, vLeafUv.y);
      c = mix(c, ${glsl('#9BDB8A')}, rib * 0.6 + veins * 0.12);
      diffuseColor.rgb = c;
      wSunVis = max(vLeafSun, 0.35);
      wAO = 0.7 + 0.3 * vLeafUv.y;
    `,
    normal: 'normal = safeNormalise(mix(safeNormalise(vNormal, vec3(0.0, 1.0, 0.0)) * (gl_FrontFacing ? 1.0 : -1.0), mat3(viewMatrix) * vec3(0.0, 1.0, 0.0), 0.5), vec3(0.0, 1.0, 0.0));',
    light: /* glsl */`
      vec3 leafView = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      reflectedLight.directDiffuse += diffuseColor.rgb * ${glsl(PALETTE.sun)} * pow(max(dot(leafView, SUN_DIR), 0.0), 3.0) * wSunVis * 0.8;
    `,
  });
}

// ---------------------------------------------------------------------------------------------
// Scenery trees: tall, curving trunks under umbrella canopies, in three silhouettes.

interface TreeShape {
  /** Canopy pads relative to the trunk base, in metres for scale 1. */
  pads: Array<{ x: number; y: number; z: number; r: number; flat: number }>;
  height: number;
}

const SHAPES: readonly TreeShape[] = [
  { height: 16, pads: [{ x: 2.2, y: 16, z: 0.4, r: 6.2, flat: 0.42 }] },
  { height: 12, pads: [{ x: -2.6, y: 12.5, z: 0.6, r: 4.6, flat: 0.48 }, { x: 2.8, y: 9.5, z: -0.8, r: 3.8, flat: 0.5 }] },
  { height: 7, pads: [{ x: 0.5, y: 7.2, z: 0, r: 3.6, flat: 0.62 }] },
];

function tubeAlong(points: Vector3[], radii: number[], radial: number): BufferGeometry {
  const positions: number[] = [];
  const along: number[] = [];
  const index: number[] = [];
  const tangent = new Vector3();
  const normal = new Vector3();
  const binormal = new Vector3();
  const up = new Vector3(0, 0, 1);
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;
    const prev = points[Math.max(0, i - 1)]!;
    tangent.subVectors(next, prev).normalize();
    normal.crossVectors(tangent, up).normalize();
    binormal.crossVectors(tangent, normal).normalize();
    for (let k = 0; k <= radial; k += 1) {
      const a = k / radial * Math.PI * 2;
      const r = radii[i]!;
      positions.push(
        p.x + (normal.x * Math.cos(a) + binormal.x * Math.sin(a)) * r,
        p.y + (normal.y * Math.cos(a) + binormal.y * Math.sin(a)) * r,
        p.z + (normal.z * Math.cos(a) + binormal.z * Math.sin(a)) * r,
      );
      along.push(i / (points.length - 1));
    }
  }
  for (let i = 0; i < points.length - 1; i += 1) {
    for (let k = 0; k < radial; k += 1) {
      const a = i * (radial + 1) + k;
      const b = a + radial + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('along', new BufferAttribute(new Float32Array(along), 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Below this height at scale 1 a silhouette's trunks rise straight, so that a climber hugs bark
 * where the simulation holds him and the branch leaves the trunk where it starts. Only the forked
 * silhouette needs it; the others lean little below their branch.
 */
const STRAIGHT_BELOW: readonly number[] = [0, 6.1, 0];

/** Centre and radius of one of a silhouette's trunks at t (0 foot, 1 under its pad), scale 1. */
function trunkPoint(shapeIndex: number, pad: TreeShape['pads'][number], t: number, out: Vector3): number {
  const shape = SHAPES[shapeIndex]!;
  const straight = STRAIGHT_BELOW[shapeIndex] ?? 0;
  if (straight > 0) {
    // Straight up, then an easy lean out to the pad.
    const u = clamp((pad.y * t - straight) / (pad.y - straight), 0, 1);
    out.set(pad.x * u * u, pad.y * t, pad.z * u * u);
  } else {
    // A gentle S-curve out to the pad, so every trunk leans and bows.
    const sweep = Math.sin(t * Math.PI * 0.5);
    out.set(pad.x * sweep * sweep - Math.sin(t * Math.PI) * pad.x * 0.25, pad.y * t, pad.z * sweep);
  }
  const flare = 1 + 1.4 * Math.pow(1 - t, 6);
  return lerp(0.42, 0.16, t) * flare * (shape.height / 14);
}

function trunkGeometry(shapeIndex: number, low: boolean): BufferGeometry {
  const shape = SHAPES[shapeIndex]!;
  const parts: BufferGeometry[] = [];
  const rings = low ? 5 : 8;
  const radial = low ? 5 : 7;
  for (const pad of shape.pads) {
    const points: Vector3[] = [];
    const radii: number[] = [];
    for (let i = 0; i <= rings; i += 1) {
      const point = new Vector3();
      radii.push(trunkPoint(shapeIndex, pad, i / rings, point));
      points.push(point);
    }
    parts.push(tubeAlong(points, radii, radial));
  }
  return mergeGeometries(parts)!;
}

/**
 * The drawn trunk of a scenery tree at world height y: its centre (x, z, world) and radius. Where a
 * silhouette has two trunks, the stouter one at that height. The bend of a drawn tube between its
 * rings is ignored: it is a few centimetres at most.
 */
export function trunkAt(tree: SceneryTree, y: number, out: { x: number; z: number; radius: number }, only = -1): typeof out {
  const shape = SHAPES[tree.shape] ?? SHAPES[0]!;
  const local = (y - (tree.y - 0.2)) / tree.scale;
  const c = Math.cos(tree.yaw);
  const s = Math.sin(tree.yaw);
  let best = -1;
  out.radius = -1;
  for (let i = 0; i < shape.pads.length; i += 1) {
    if (only >= 0 && i !== only) continue;
    const pad = shape.pads[i]!;
    // Asked for one trunk above its top: there is none at that height.
    if (only >= 0 && local > pad.y) return out;
    const t = clamp(local / pad.y, 0, 1);
    const radius = trunkPoint(tree.shape, pad, t, scratchTrunk) * tree.scale;
    if (radius <= best) continue;
    best = radius;
    out.x = tree.x + (scratchTrunk.x * c + scratchTrunk.z * s) * tree.scale;
    out.z = tree.z + (-scratchTrunk.x * s + scratchTrunk.z * c) * tree.scale;
    out.radius = radius;
  }
  return out;
}

/** How many trunks a tree's silhouette has, for trunkAt's `only`. */
export function trunkCount(tree: SceneryTree): number {
  return (SHAPES[tree.shape] ?? SHAPES[0]!).pads.length;
}
const scratchTrunk = new Vector3();

function canopyGeometry(shape: TreeShape, low: boolean, seed: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const rng = makeRng(seed);
  for (const pad of shape.pads) {
    const ball = icosphere(1, low ? 1 : 2);
    const position = ball.getAttribute('position') as BufferAttribute;
    const lobes = 5 + Math.floor(rng() * 3);
    const phase = rng() * 6.28;
    const bent = new Float32Array(position.count * 3);
    const shade = new Float32Array(position.count);
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const a = Math.atan2(z, x);
      // Lobed rim, bumpy puffs on top, flat-ish underside that droops at the edge.
      const lobe = 1 + 0.16 * Math.sin(a * lobes + phase) + 0.08 * valueNoise2(x * 2.5 + seed, z * 2.5, 12);
      const bump = 1 + 0.12 * valueNoise2(x * 3 + seed, z * 3 + y * 3, 13);
      let px = x * lobe * bump;
      let pz = z * lobe * bump;
      let py = y > 0 ? y * pad.flat * 1.25 * bump : y * pad.flat * 0.55;
      const rim = Math.hypot(px, pz);
      py -= Math.max(0, rim - 0.6) * 0.35;
      px *= pad.r;
      pz *= pad.r;
      py *= pad.r;
      position.setXYZ(i, px + pad.x, py + pad.y, pz + pad.z);
      // Normal bent towards the canopy centre's outward direction, so it shades as a soft volume.
      const ox = px / pad.r;
      const oy = (py / pad.r) * 1.6 + 0.35;
      const oz = pz / pad.r;
      const l = Math.hypot(ox, oy, oz) || 1;
      bent[i * 3] = ox / l;
      bent[i * 3 + 1] = oy / l;
      bent[i * 3 + 2] = oz / l;
      shade[i] = clamp(0.5 + py / (pad.r * pad.flat * 1.4), 0, 1);
    }
    ball.computeVertexNormals();
    const normal = ball.getAttribute('normal') as BufferAttribute;
    for (let i = 0; i < normal.count; i += 1) {
      const nx = normal.getX(i) * 0.35 + bent[i * 3]! * 0.65;
      const ny = normal.getY(i) * 0.35 + bent[i * 3 + 1]! * 0.65;
      const nz = normal.getZ(i) * 0.35 + bent[i * 3 + 2]! * 0.65;
      const l = Math.hypot(nx, ny, nz) || 1;
      normal.setXYZ(i, nx / l, ny / l, nz / l);
    }
    ball.setAttribute('shade', new BufferAttribute(shade, 1));
    // The canopy centre, so a shaken canopy can squash about it.
    const centre = new Float32Array(position.count * 4);
    for (let i = 0; i < position.count; i += 1) centre.set([pad.x, pad.y, pad.z, 1], i * 4);
    ball.setAttribute('pad', new BufferAttribute(centre, 4));
    parts.push(ball);
  }
  return mergeGeometries(parts)!;
}

function treeVineGeometry(shape: TreeShape, seed: number): BufferGeometry {
  const positions: number[] = [];
  const sway: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const rng = makeRng(seed);
  for (const pad of shape.pads) {
    const count = pad.r > 4 ? 4 : 2;
    for (let v = 0; v < count; v += 1) {
      const a = rng() * Math.PI * 2;
      const r = pad.r * (0.55 + rng() * 0.3);
      const x = pad.x + Math.cos(a) * r;
      const z = pad.z + Math.sin(a) * r;
      const top = pad.y - pad.r * pad.flat * 0.3;
      const length = 2 + rng() * pad.y * 0.4;
      const tx = -Math.sin(a) * 0.22;
      const tz = Math.cos(a) * 0.22;
      const base = positions.length / 3;
      for (let k = 0; k <= 4; k += 1) {
        const t = k / 4;
        for (const s of [-1, 1]) {
          positions.push(x + tx * s, top - length * t, z + tz * s);
          sway.push(t);
          uvs.push(s * 0.5 + 0.5, t * length);
        }
      }
      for (let k = 0; k < 4; k += 1) {
        const p = base + k * 2;
        index.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('sway', new BufferAttribute(new Float32Array(sway), 1));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

const TREE_SWAY = /* glsl */`
  vec3 treeRoot = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float treeGust = smoothstep(0.35, 0.9, vnoise(treeRoot.xz * 0.04 - uWind * uTime * 0.5));
  float treeH = max(position.y, 0.0) / 16.0;
  float treeWave = sin(uTime * 0.9 + treeRoot.x * 0.13 + treeRoot.z * 0.11);
  vec2 treeBend = (uWind * (0.15 + treeGust * 0.35) + vec2(treeWave, -treeWave * 0.6) * 0.12) * treeH * treeH;
`;

function trunkMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key: 'world-trunk',
    uniforms: sceneryUniforms,
    vertexPars: `${TREE_SHAKE_PARS}\nattribute float along; varying float vAlong; varying vec3 vTrunkLocal;`,
    vertex: `${TREE_SWAY}\ntransformed.xz += treeBend * 3.0;\ntransformed += treeShake(treeRoot, position, vec4(0.0), mat3(instanceMatrix));`,
    vertexEnd: 'vAlong = along; vTrunkLocal = position;',
    fragmentPars: 'varying float vAlong; varying vec3 vTrunkLocal;',
    colour: /* glsl */`
      float streak = vnoise(vec2(atan(vTrunkLocal.z, vTrunkLocal.x) * 3.0, vTrunkLocal.y * 0.5));
      vec3 bark = mix(${glsl('#A8764E')}, ${glsl('#8E6A5E')}, streak * 0.5 + 0.15);
      bark = mix(bark, ${glsl('#4FA872')}, (1.0 - smoothstep(0.0, 0.16, vAlong)) * 0.5 * vnoise(vTrunkLocal.xz * 4.0 + vTrunkLocal.y));
      diffuseColor.rgb = bark;
      wAO = mix(1.0, 0.8, smoothstep(0.75, 1.0, vAlong));
    `,
    light: /* glsl */`
      // Wrapped sky fill tinted blue-violet on the shaded side, warm rim on the sunny edge.
      vec3 trunkV = safeNormalise(vViewPosition, vec3(0.0, 0.0, 1.0));
      float trunkRim = pow(max(1.0 - clamp(dot(normal, trunkV), 0.0, 1.0), 0.0), 2.5);
      vec3 trunkNW = safeNormalise((vec4(normal, 0.0) * viewMatrix).xyz, vec3(0.0, 1.0, 0.0));
      float trunkSun = clamp(dot(trunkNW, SUN_DIR) * 0.5 + 0.5, 0.0, 1.0);
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#8A90D8')} * (1.0 - trunkSun) * 0.35;
      reflectedLight.directDiffuse += ${glsl('#FFD2A0')} * trunkRim * (0.15 + 0.5 * trunkSun) * diffuseColor.rgb * 1.6;
    `,
  });
}

function canopyMaterial(): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key: 'world-canopy',
    uniforms: sceneryUniforms,
    vertexPars: `${TREE_SHAKE_PARS}\nattribute float shade; attribute vec4 pad; varying float vShade; varying vec3 vCanopyLocal; varying vec3 vCanopyTint;`,
    vertex: `${TREE_SWAY}\ntransformed.xz += treeBend * 3.0;\ntransformed += treeShake(treeRoot, position, pad, mat3(instanceMatrix));`,
    vertexEnd: `vShade = shade; vCanopyLocal = position;
      #ifdef USE_INSTANCING_COLOR
        vCanopyTint = instanceColor;
      #else
        vCanopyTint = vec3(1.0);
      #endif`,
    fragmentPars: 'varying float vShade; varying vec3 vCanopyLocal; varying vec3 vCanopyTint;',
    colour: /* glsl */`
      vec3 viewDir = safeNormalise(cameraPosition - vWPos, vec3(0.0, 0.0, 1.0));
      float facing = abs(dot(safeNormalise(vNormal, vec3(0.0, 1.0, 0.0)), safeNormalise((viewMatrix * vec4(viewDir, 0.0)).xyz, vec3(0.0, 0.0, 1.0))));
      float clumps = vnoise3(vCanopyLocal * 0.9);
      float leaves = vnoise3(vCanopyLocal * 3.2 + 4.0);
      // Leafy silhouette: the grazing rim is nibbled away in leaf-sized bites.
      if (facing < 0.42 * leaves + 0.05) discard;
      vec3 deep = ${glsl('#13705E')};
      vec3 midc = ${glsl('#2A9E62')};
      vec3 topc = ${glsl('#6CC94E')};
      vec3 c = mix(deep, midc, smoothstep(0.0, 0.55, vShade + (clumps - 0.5) * 0.35));
      c = mix(c, topc, smoothstep(0.55, 1.0, vShade + (clumps - 0.5) * 0.3) * 0.8);
      c *= vCanopyTint;
      c *= 0.9 + 0.2 * leaves;
      diffuseColor.rgb = c;
      wAO = mix(0.55, 1.0, smoothstep(0.1, 0.8, vShade)) * (0.85 + 0.15 * clumps);
    `,
    light: /* glsl */`
      vec3 canopyView = safeNormalise(vWPos - cameraPosition, vec3(0.0, 0.0, 1.0));
      float rimLight = pow(max(1.0 - clamp(dot(normal, safeNormalise(-vViewPosition, vec3(0.0, 0.0, 1.0))), 0.0, 1.0), 0.0), 2.0);
      reflectedLight.directDiffuse += diffuseColor.rgb * ${glsl(PALETTE.sun)} * (pow(max(dot(canopyView, SUN_DIR), 0.0), 2.0) * 0.6 + rimLight * 0.25);
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#7FD6C0')} * rimLight * 0.25;
    `,
  });
}

/** Most canopy pads on any silhouette. */
export const MAX_PADS = 2;

/**
 * Writes the world-space canopy pads of a tree into out as x, y, z, horizontal radius, half height,
 * MAX_PADS at most, and returns how many there are.
 */
export function canopyPads(tree: SceneryTree, out: Float32Array): number {
  const s = SHAPES[tree.shape];
  if (!s) return 0;
  const c = Math.cos(tree.yaw);
  const sn = Math.sin(tree.yaw);
  const n = Math.min(MAX_PADS, s.pads.length);
  for (let i = 0; i < n; i += 1) {
    const pad = s.pads[i]!;
    out[i * 5] = tree.x + (pad.x * c + pad.z * sn) * tree.scale;
    out[i * 5 + 1] = tree.y - 0.2 + pad.y * tree.scale;
    out[i * 5 + 2] = tree.z + (-pad.x * sn + pad.z * c) * tree.scale;
    out[i * 5 + 3] = pad.r * tree.scale;
    out[i * 5 + 4] = pad.r * pad.flat * tree.scale;
  }
  return n;
}

export function treeOccluders(trees: readonly SceneryTree[]): Occluder[] {
  const out: Occluder[] = [];
  for (const tree of trees) {
    const s = SHAPES[tree.shape]!;
    const c = Math.cos(tree.yaw);
    const sn = Math.sin(tree.yaw);
    for (const pad of s.pads) {
      out.push({
        x: tree.x + (pad.x * c + pad.z * sn) * tree.scale,
        y: tree.y + pad.y * tree.scale,
        z: tree.z + (-pad.x * sn + pad.z * c) * tree.scale,
        rx: pad.r * tree.scale * 1.05, ry: pad.r * pad.flat * tree.scale * 1.2, rz: pad.r * tree.scale * 1.05, density: 0.82,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

export interface FoliageView {
  readonly object: Group;
  setTier(tier: Tier): void;
  update(frame: FrameContext): void;
}

export function createFoliage(world: World, data: TerrainData, trees: readonly SceneryTree[], tier: Tier): FoliageView {
  const object = new Group();
  object.name = 'foliage';

  const islands = world.islands.slice(0, 4).map(i => new Vector4(i.x, i.y, i.z, i.radius));
  while (islands.length < 4) islands.push(new Vector4(0, 1e5, 0, 1));
  const centre = { value: new Vector2() };
  const islandUniform = { value: islands };
  const nearRing: RingUniforms = { uRingCentre: centre, uTile: { value: NEAR_GRASS[tier].tile }, uInnerTile: { value: 0 }, uWidthBoost: { value: NEAR_GRASS[tier].width }, uIslands: islandUniform };
  const farRing: RingUniforms = { uRingCentre: centre, uTile: { value: FAR_GRASS[tier].tile }, uInnerTile: { value: NEAR_GRASS[tier].tile }, uWidthBoost: { value: FAR_GRASS[tier].width }, uIslands: islandUniform };
  const flowerRing: RingUniforms = { uRingCentre: centre, uTile: { value: FLOWERS[tier].tile }, uInnerTile: { value: 0 }, uWidthBoost: farRing.uWidthBoost, uIslands: islandUniform };

  const nearHigh = bladeGeometry(NEAR_GRASS.high.count, 11, NEAR_GRASS.high.segments);
  const nearLow = bladeGeometry(NEAR_GRASS.low.count, 11, NEAR_GRASS.low.segments);
  const nearMaterials = {
    high: grassMaterial(data, nearRing, 'near', false),
    low: grassMaterial(data, nearRing, 'near', true),
  };
  const farMaterials = {
    high: grassMaterial(data, farRing, 'far', false),
    low: grassMaterial(data, farRing, 'far', true),
  };
  const flowerMaterials = {
    high: flowerMaterial(data, flowerRing, false),
    low: flowerMaterial(data, flowerRing, true),
  };
  const nearGrass = new Mesh(tier === 'high' ? nearHigh : nearLow, nearMaterials[tier]);
  const farGeometry = bladeGeometry(FAR_GRASS.high.count, 12, 2);
  const farGrass = new Mesh(farGeometry, farMaterials[tier]);
  const flowerGeo = flowerGeometry(FLOWERS.high.count, 13);
  const flowers = new Mesh(flowerGeo, flowerMaterials[tier]);
  nearGrass.name = 'grass-near';
  farGrass.name = 'grass-far';
  flowers.name = 'flowers';
  for (const mesh of [nearGrass, farGrass, flowers]) {
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    object.add(mesh);
  }

  // Static tufts on the floating islands' domes, seen from afar; the live ring takes over up close.
  const islandBlades = 520 * world.islands.length;
  const islandGeo = bladeGeometry(islandBlades, 14, 2);
  const roots = new Float32Array(islandBlades * 3);
  const irng = makeRng(15);
  for (let i = 0; i < islandBlades; i += 1) {
    const island = world.islands[i % world.islands.length]!;
    const a = irng() * Math.PI * 2;
    const q = Math.sqrt(irng()) * 0.97;
    roots[i * 3] = island.x + Math.cos(a) * q * island.radius;
    roots[i * 3 + 1] = island.y + 0.6 * (1 - q * q);
    roots[i * 3 + 2] = island.z + Math.sin(a) * q * island.radius;
  }
  islandGeo.setAttribute('aRoot', new InstancedBufferAttribute(roots, 3));
  const islandRing: RingUniforms = { ...farRing, uWidthBoost: { value: 1.8 } };
  const islandMaterials = {
    high: grassMaterial(data, islandRing, 'static', false),
    low: grassMaterial(data, islandRing, 'static', true),
  };
  const islandGrass = new Mesh(islandGeo, islandMaterials[tier]);
  islandGrass.frustumCulled = false;
  islandGrass.name = 'island-grass';
  object.add(islandGrass);

  // Ferns and broad leaves where the ground is shady and lush.
  const fernGeo = frondGeometry(6, 4, 1.25, 0.46, 0.35, 21);
  const leafGeo = frondGeometry(3, 4, 1.6, 0.95, 0.7, 22);
  const rng = makeRng(23);
  const region = { jungle: 0, gully: 0, grove: 0, ridge: 0 };
  const fernSpots: Matrix4[] = [];
  const leafSpots: Matrix4[] = [];
  const quaternion = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const blocked = (x: number, z: number, margin: number): boolean => {
    if (data.pathDistance(x, z) < margin) return true;
    if (data.steepness(x, z) > 0.3) return true;
    for (const t of world.targets) if (t.kind !== 'floater' && Math.hypot(t.pos.x - x, t.pos.z - z) < t.radius + 1.2) return true;
    for (const pad of world.bouncePads) if (Math.hypot(pad.pos.x - x, pad.pos.z - z) < 1.5) return true;
    return false;
  };
  const add = (list: Matrix4[], x: number, z: number, scale: number): void => {
    quaternion.setFromAxisAngle(up, rng() * Math.PI * 2);
    list.push(new Matrix4().compose(new Vector3(x, data.height(x, z) - 0.05, z), quaternion, new Vector3(scale, scale, scale)));
  };
  for (const tree of trees) {
    const n = tree.shape === 2 ? 1 : 2;
    for (let k = 0; k < n; k += 1) {
      const a = rng() * Math.PI * 2;
      const d = 1.2 + rng() * 3.5;
      const x = tree.x + Math.cos(a) * d;
      const z = tree.z + Math.sin(a) * d;
      if (blocked(x, z, 0.8)) continue;
      data.region(x, z, region);
      if (region.jungle > 0.4 && rng() < 0.5) add(leafSpots, x, z, 0.9 + rng() * 0.9);
      else add(fernSpots, x, z, 0.8 + rng() * 0.7);
    }
  }
  for (let attempt = 0; attempt < 6000 && fernSpots.length < 300; attempt += 1) {
    const x = (rng() * 2 - 1) * 140;
    const z = (rng() * 2 - 1) * 140;
    const r = Math.hypot(x, z);
    if (r > 140 || r < 16) continue;
    data.region(x, z, region);
    const lush = region.jungle * 0.7 + region.grove * 0.6 + region.gully * 0.5 + 0.05;
    if (rng() > lush) continue;
    if (blocked(x, z, 0.8)) continue;
    add(fernSpots, x, z, 0.7 + rng() * 0.8);
  }
  // A fringe along the foot of the cliff.
  for (let x = -40; x < 60; x += 2.2 + rng() * 3) {
    const z = CLIFF.zFoot - 1 - rng() * 4;
    if (Math.abs(x - CLIFF.waterfallX) < 6 || blocked(x, z, 0.8)) continue;
    add(rng() < 0.35 ? leafSpots : fernSpots, x, z, 0.9 + rng() * 0.8);
  }
  // Shuffle so the low tier's shorter draw is an even sample.
  for (let i = fernSpots.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [fernSpots[i], fernSpots[j]] = [fernSpots[j]!, fernSpots[i]!];
  }
  const ferns = new InstancedMesh(fernGeo, frondMaterial(data, 'world-ferns', true), fernSpots.length);
  fernSpots.forEach((m, i) => ferns.setMatrixAt(i, m));
  ferns.computeBoundingSphere();
  ferns.name = 'ferns';
  const leaves = new InstancedMesh(leafGeo, frondMaterial(data, 'world-leaves', false), leafSpots.length);
  leafSpots.forEach((m, i) => leaves.setMatrixAt(i, m));
  leaves.computeBoundingSphere();
  leaves.name = 'big-leaves';
  object.add(ferns, leaves);

  // Trees, per silhouette: a detailed set near the player and a light set beyond, rebucketed
  // only when the player has moved a few metres.
  const trunkMat = trunkMaterial();
  const canopyMat = canopyMaterial();
  const vineMat = vineMaterial('world-tree-vines', {
    uniforms: sceneryUniforms,
    vertexPars: TREE_SHAKE_PARS,
    vertex: `${TREE_SWAY}\ntransformed.xz += treeBend * 3.0;\ntransformed += treeShake(treeRoot, position, vec4(0.0), mat3(instanceMatrix));`,
  });
  const tints = ['#FFFFFF', '#E2F4D8', '#C9EEE0', '#F2F8D0', '#BFE6E8'].map(hex => new Color(hex));
  const treeSets: TreeSet[] = [];
  SHAPES.forEach((shape, index) => {
    const members = trees.filter(t => t.shape === index);
    if (members.length === 0) return;
    const n = members.length;
    const nearTrunk = new InstancedMesh(trunkGeometry(index, false), trunkMat, n);
    const nearCanopy = new InstancedMesh(canopyGeometry(shape, false, 40 + index), canopyMat, n);
    const farTrunk = new InstancedMesh(trunkGeometry(index, true), trunkMat, n);
    const farCanopy = new InstancedMesh(canopyGeometry(shape, true, 40 + index), canopyMat, n);
    const vines = new InstancedMesh(treeVineGeometry(shape, 60 + index), vineMat, n);
    const matrices: Matrix4[] = [];
    const colours: Color[] = [];
    const positions = new Float32Array(n * 2);
    members.forEach((tree, i) => {
      quaternion.setFromAxisAngle(up, tree.yaw);
      const m = new Matrix4().compose(new Vector3(tree.x, tree.y - 0.2, tree.z), quaternion, new Vector3(tree.scale, tree.scale, tree.scale));
      matrices.push(m);
      colours.push(tints[Math.floor(valueNoise2(tree.x / 40, tree.z / 40, 3) * 2.5 + 2.5 + i) % tints.length]!);
      positions[i * 2] = tree.x;
      positions[i * 2 + 1] = tree.z;
      vines.setMatrixAt(i, m);
      for (const mesh of [nearTrunk, nearCanopy, farTrunk, farCanopy]) mesh.setMatrixAt(i, m);
      nearCanopy.setColorAt(i, colours[i]!);
      farCanopy.setColorAt(i, colours[i]!);
    });
    const meshes = { nearTrunk, nearCanopy, farTrunk, farCanopy, vines };
    for (const [role, mesh] of Object.entries(meshes)) {
      // Bounds over every tree once, so they stay valid however the instances are bucketed.
      mesh.computeBoundingSphere();
      mesh.receiveShadow = true;
      mesh.name = `tree-${index}-${role}`;
      object.add(mesh);
    }
    treeSets.push({ ...meshes, matrices, colours, positions });
  });

  // Curtains of vines down the cliff face from the ridge top and its ledges.
  object.add(cliffVines(world));

  const forward = new Vector3();
  let current: Tier = tier;
  const bucketAt = new Vector2(1e6, 1e6);
  const rebucket = (x: number, z: number): void => {
    bucketAt.set(x, z);
    const reach = current === 'high' ? TREE_NEAR_HIGH : 0;
    const reachSq = reach * reach;
    for (const set of treeSets) {
      let near = 0;
      let far = 0;
      for (let i = 0; i < set.matrices.length; i += 1) {
        const dx = set.positions[i * 2]! - x;
        const dz = set.positions[i * 2 + 1]! - z;
        if (dx * dx + dz * dz < reachSq) {
          set.nearTrunk.setMatrixAt(near, set.matrices[i]!);
          set.nearCanopy.setMatrixAt(near, set.matrices[i]!);
          set.nearCanopy.setColorAt(near, set.colours[i]!);
          near += 1;
        } else {
          set.farTrunk.setMatrixAt(far, set.matrices[i]!);
          set.farCanopy.setMatrixAt(far, set.matrices[i]!);
          set.farCanopy.setColorAt(far, set.colours[i]!);
          far += 1;
        }
      }
      set.nearTrunk.count = near;
      set.nearCanopy.count = near;
      set.farTrunk.count = far;
      set.farCanopy.count = far;
      set.nearTrunk.instanceMatrix.needsUpdate = true;
      set.nearCanopy.instanceMatrix.needsUpdate = true;
      set.farTrunk.instanceMatrix.needsUpdate = true;
      set.farCanopy.instanceMatrix.needsUpdate = true;
      if (set.nearCanopy.instanceColor) set.nearCanopy.instanceColor.needsUpdate = true;
      if (set.farCanopy.instanceColor) set.farCanopy.instanceColor.needsUpdate = true;
    }
  };
  const setTier = (next: Tier): void => {
    current = next;
    nearGrass.geometry = next === 'high' ? nearHigh : nearLow;
    nearGrass.material = nearMaterials[next];
    farGrass.material = farMaterials[next];
    flowers.material = flowerMaterials[next];
    islandGrass.material = islandMaterials[next];
    nearRing.uTile.value = NEAR_GRASS[next].tile;
    nearRing.uWidthBoost.value = NEAR_GRASS[next].width;
    farRing.uInnerTile.value = NEAR_GRASS[next].tile;
    farGeometry.instanceCount = FAR_GRASS[next].count;
    farRing.uTile.value = FAR_GRASS[next].tile;
    farRing.uWidthBoost.value = FAR_GRASS[next].width;
    flowerGeo.instanceCount = FLOWERS[next].count;
    flowerRing.uTile.value = FLOWERS[next].tile;
    islandGeo.instanceCount = next === 'high' ? islandBlades : Math.floor(islandBlades * 0.36);
    ferns.count = Math.floor(fernSpots.length * (next === 'high' ? 0.85 : 0.36));
    bucketAt.set(1e6, 1e6);
  };
  setTier(tier);

  const probeRegion = { jungle: 0, gully: 0, grove: 0, ridge: 0 };
  flowerProbe.cover = (x: number, z: number): number => {
    if (data.pathDistance(x, z) < 0.4 || data.steepness(x, z) > 0.25 || data.height(x, z) < -2) return 0;
    data.region(x, z, probeRegion);
    const n = vnoiseJs(x * 0.07 + 31, z * 0.07 + 31) + probeRegion.gully * 0.25 + probeRegion.grove * 0.2 - probeRegion.jungle * 0.3;
    return clamp((n - 0.52) / 0.2, 0, 1);
  };

  const handle = (frame: FrameContext): void => {
    const events = frame.events;
    for (let i = 0; i < events.length; i += 1) {
      const e = events[i]!;
      if ((e.type === 'clonk' && e.surface === 'trunk') || (e.type === 'bonk' && e.id >= 0)) {
        const tree = trees[e.id];
        if (tree && tree.id === e.id) shakeTree(tree, e.dir.x, e.dir.z, 1, 1, frame.time);
      } else if (e.type === 'whoosh') {
        const p = frame.player;
        swingAt(e.pos.x, e.pos.y, e.pos.z, p.yaw, p.swingSide, p.mode === 'ground' ? 3.3 : 3.8, frame.time);
      }
    }
  };

  return {
    object,
    setTier,
    update(frame: FrameContext): void {
      if (frame.tier !== current) setTier(frame.tier);
      handle(frame);
      const px = frame.pose.pos.x;
      const pz = frame.pose.pos.z;
      if ((px - bucketAt.x) ** 2 + (pz - bucketAt.y) ** 2 > 36) rebucket(px, pz);
      frame.camera.getWorldDirection(forward);
      const length = Math.hypot(forward.x, forward.z) || 1;
      const ahead = NEAR_GRASS[current].tile * 0.22;
      centre.value.set(px + forward.x / length * ahead, pz + forward.z / length * ahead);
    },
  };
}

/** Trees nearer than this, metres, get the detailed geometry on the high tier. */
const TREE_NEAR_HIGH = 48;

interface TreeSet {
  nearTrunk: InstancedMesh;
  nearCanopy: InstancedMesh;
  farTrunk: InstancedMesh;
  farCanopy: InstancedMesh;
  vines: InstancedMesh;
  matrices: Matrix4[];
  colours: Color[];
  positions: Float32Array;
}

function cliffVines(world: World): Mesh {
  const positions: number[] = [];
  const sway: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const rng = makeRng(77);
  const strand = (x: number, top: number, length: number, width: number, faceOffset: number): void => {
    const base = positions.length / 3;
    const segments = 8;
    for (let k = 0; k <= segments; k += 1) {
      const t = k / segments;
      const y = top - length * t;
      const z = Math.min(cliffFaceZ(world, x, y), cliffFaceZ(world, x, top)) - faceOffset;
      for (const s of [-1, 1]) {
        positions.push(x + s * width * 0.5, y, z);
        sway.push(t * 0.4);
        uvs.push(s * 0.5 + 0.5, t * length);
      }
    }
    for (let k = 0; k < segments; k += 1) {
      const p = base + k * 2;
      index.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
    }
  };
  for (let x = -38; x < 58; x += 1.4 + rng() * 3) {
    if (Math.abs(x - CLIFF.waterfallX) < 5) continue;
    const top = world.terrainHeight(x, CLIFF.zTop + 2) - 0.5;
    if (top < 20) continue;
    strand(x, top, 4 + rng() * rng() * 18, 0.45 + rng() * 0.35, 0.35);
  }
  // Short curtains spilling off each ledge's grassy lip.
  for (const ledge of cliffLedges(world)) {
    const n = Math.max(2, Math.round(ledge.w / 1.6));
    for (let k = 0; k < n; k += 1) {
      const x = ledge.x + (k / (n - 1) - 0.5) * ledge.w * 1.4;
      strand(x, ledge.y + ledge.t * 0.3, 2 + rng() * 5, 0.4 + rng() * 0.3, ledge.d * 0.9);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('sway', new BufferAttribute(new Float32Array(sway), 1));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, vineMaterial('world-cliff-vines'));
  mesh.name = 'cliff-vines';
  return mesh;
}
