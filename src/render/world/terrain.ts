import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  DataUtils,
  Group,
  HalfFloatType,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  RGBAFormat,
  UnsignedByteType,
  Vector3,
  type IUniform,
} from 'three';
import { clamp, lerp, makeRng, smoothstep, valueNoise2 } from '../../core/math';
import type { World } from '../../sim/types';
import type { Tier } from '../view';
import { glsl, icosphere, PALETTE, patchMaterial, SUN_DIRECTION } from './palette';

/** Half size of the square the terrain textures cover, metres. */
export const EXTENT = 172;
const SIZE = 512;
const CELL = (EXTENT * 2) / (SIZE - 1);
/** Sun visibility is marched on a coarser grid, then upsampled. */
const SUN_SIZE = 256;
const SUN_CELL = (EXTENT * 2) / (SUN_SIZE - 1);
const REGION_SIZE = 128;

/** The cliff behind the first gong, and where its waterfall comes down. */
export const CLIFF = { zFoot: 89, zTop: 112, waterfallX: 17, poolZ: 86 } as const;

export interface Occluder {
  /** Ellipsoid centre and radii, metres. */
  x: number; y: number; z: number; rx: number; ry: number; rz: number;
  /** 0..1: how much light it blocks at its centre. */
  density: number;
}

export interface TerrainData {
  readonly world: World;
  /** Bilinear height from the baked grid: fast, and the same surface the grass sits on. */
  height(x: number, z: number): number;
  /** Signed distance to the nearest path edge, metres (negative on a path). */
  pathDistance(x: number, z: number): number;
  /** 0 on open ground, rising towards 1 on steep faces. */
  steepness(x: number, z: number): number;
  /** 0..1 region weights. */
  region(x: number, z: number, out: { jungle: number; gully: number; grove: number; ridge: number }): void;
  /** Casts the soft shadows of static scenery into the baked sun visibility. Call before finish(). */
  addOccluders(occluders: readonly Occluder[]): void;
  /** Uploads the textures; nothing may be baked after this. */
  finish(): void;
  readonly uniforms: { uT0: IUniform<DataTexture>; uT1: IUniform<DataTexture>; uT2: IUniform<DataTexture> };
}

interface PathDef { points: Array<[number, number]>; width: number }

/** Sandy paths: spawn to each gong, to the ridge ramp and along it, and to the near updrafts. */
const PATHS: readonly PathDef[] = [
  { points: [[0, 6], [-1.5, 18], [1.5, 30], [-0.5, 41]], width: 1.9 },
  { points: [[1.5, 30], [10, 37], [19, 42], [24, 44.5]], width: 1.4 },
  { points: [[-4, 5], [-14, 18], [-26, 33], [-36, 44], [-50, 66], [-68, 92], [-84, 108], [-80, 118], [-60, 118.5], [-36, 117.5], [-14, 118.5], [-1, 118]], width: 1.9 },
  { points: [[5, 3], [18, 8], [36, 13], [52, 20], [66, 26], [84, 30], [95, 33.5]], width: 1.8 },
  { points: [[-5, 2], [-20, 4], [-40, 9], [-60, 20], [-80, 32], [-100, 39]], width: 1.8 },
  { points: [[-3, -5], [-8, -12], [-12, -26], [-20, -46], [-24, -62]], width: 1.6 },
  { points: [[4, -4], [22, -12], [42, -20], [62, -26]], width: 1.4 },
];

function catmull(points: Array<[number, number]>, step: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[Math.min(points.length - 1, i + 2)]!;
    const length = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(length / step));
    for (let k = 0; k < n; k += 1) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(points[points.length - 1]!);
  return out;
}

function boxBlur(src: Float32Array, size: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const span = radius * 2 + 1;
  for (let z = 0; z < size; z += 1) {
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) sum += src[z * size + clamp(k, 0, size - 1)]!;
    for (let x = 0; x < size; x += 1) {
      tmp[z * size + x] = sum / span;
      sum += src[z * size + Math.min(size - 1, x + radius + 1)]! - src[z * size + Math.max(0, x - radius)]!;
    }
  }
  for (let x = 0; x < size; x += 1) {
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) sum += tmp[clamp(k, 0, size - 1) * size + x]!;
    for (let z = 0; z < size; z += 1) {
      out[z * size + x] = sum / span;
      sum += tmp[Math.min(size - 1, z + radius + 1) * size + x]! - tmp[Math.max(0, z - radius) * size + x]!;
    }
  }
  return out;
}

function bilinear(grid: Float32Array, size: number, cell: number, x: number, z: number): number {
  const gx = clamp((x + EXTENT) / cell, 0, size - 1.001);
  const gz = clamp((z + EXTENT) / cell, 0, size - 1.001);
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const i = iz * size + ix;
  const a = grid[i]!;
  const b = grid[i + 1]!;
  const c = grid[i + size]!;
  const d = grid[i + size + 1]!;
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz;
}

export function createTerrainData(world: World): TerrainData {
  const heights = new Float32Array(SIZE * SIZE);
  for (let iz = 0; iz < SIZE; iz += 1) {
    const z = -EXTENT + iz * CELL;
    for (let ix = 0; ix < SIZE; ix += 1) heights[iz * SIZE + ix] = world.terrainHeight(-EXTENT + ix * CELL, z);
  }

  const normals = new Float32Array(SIZE * SIZE * 2);
  const steep = new Float32Array(SIZE * SIZE);
  for (let iz = 0; iz < SIZE; iz += 1) {
    for (let ix = 0; ix < SIZE; ix += 1) {
      const i = iz * SIZE + ix;
      const dx = heights[iz * SIZE + Math.max(0, ix - 1)]! - heights[iz * SIZE + Math.min(SIZE - 1, ix + 1)]!;
      const dz = heights[Math.max(0, iz - 1) * SIZE + ix]! - heights[Math.min(SIZE - 1, iz + 1) * SIZE + ix]!;
      const inv = 1 / Math.hypot(dx, 2 * CELL, dz);
      normals[i * 2] = dx * inv;
      normals[i * 2 + 1] = dz * inv;
      steep[i] = 1 - 2 * CELL * inv;
    }
  }

  // Hollows and humps, at two scales: drives fake ambient occlusion and the teal-to-lime shift.
  const blurSmall = boxBlur(boxBlur(heights, SIZE, 5), SIZE, 5);
  const blurLarge = boxBlur(boxBlur(heights, SIZE, 16), SIZE, 16);
  const hollow = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < hollow.length; i += 1) {
    hollow[i] = (blurSmall[i]! - heights[i]!) * 0.7 + (blurLarge[i]! - heights[i]!) * 0.3;
  }

  // Paths as a signed distance field, rasterised segment by segment.
  const pathField = new Float32Array(SIZE * SIZE).fill(50);
  let pathSeed = 0;
  const obstacles = world.targets.filter(t => t.kind === 'tree' || t.kind === 'boulder' || t.kind === 'crystal');
  for (const path of PATHS) {
    const dense = catmull(path.points, 1.5);
    // Nudge the path round trees, boulders and crystals, then smooth the nudges out.
    for (let pass = 0; pass <= 3; pass += 1) {
      for (let k = 1; k < dense.length - 1; k += 1) {
        const point = dense[k]!;
        for (const t of obstacles) {
          const dx = point[0] - t.pos.x;
          const dz = point[1] - t.pos.z;
          const d = Math.hypot(dx, dz);
          const clear = path.width * 1.45 + t.radius + 1.2;
          if (d < clear && d > 1e-3) {
            point[0] += dx / d * (clear - d);
            point[1] += dz / d * (clear - d);
          } else if (d <= 1e-3) point[0] += clear;
        }
      }
      if (pass === 3) break;
      for (let k = 1; k < dense.length - 1; k += 1) {
        const a = dense[k - 1]!;
        const b = dense[k]!;
        const c = dense[k + 1]!;
        b[0] = b[0] * 0.5 + (a[0] + c[0]) * 0.25;
        b[1] = b[1] * 0.5 + (a[1] + c[1]) * 0.25;
      }
    }
    pathSeed += 1;
    for (let s = 0; s < dense.length - 1; s += 1) {
      const [ax, az] = dense[s]!;
      const [bx, bz] = dense[s + 1]!;
      const along = s * 1.5;
      const width = path.width * (1 + 0.32 * valueNoise2(along / 9, pathSeed * 3.7, 91));
      const reach = width + 6;
      const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach + EXTENT) / CELL));
      const x1 = Math.min(SIZE - 1, Math.ceil((Math.max(ax, bx) + reach + EXTENT) / CELL));
      const z0 = Math.max(0, Math.floor((Math.min(az, bz) - reach + EXTENT) / CELL));
      const z1 = Math.min(SIZE - 1, Math.ceil((Math.max(az, bz) + reach + EXTENT) / CELL));
      const ex = bx - ax;
      const ez = bz - az;
      const lengthSq = ex * ex + ez * ez || 1;
      for (let iz = z0; iz <= z1; iz += 1) {
        const pz = -EXTENT + iz * CELL;
        for (let ix = x0; ix <= x1; ix += 1) {
          const px = -EXTENT + ix * CELL;
          const t = clamp(((px - ax) * ex + (pz - az) * ez) / lengthSq, 0, 1);
          const d = Math.hypot(px - ax - ex * t, pz - az - ez * t) - width;
          const i = iz * SIZE + ix;
          if (d < pathField[i]!) pathField[i] = d;
        }
      }
    }
  }

  // Soft region weights with wobbly borders, so biomes melt into each other.
  const regionGrid = new Float32Array(REGION_SIZE * REGION_SIZE * 4);
  const regionCell = (EXTENT * 2) / (REGION_SIZE - 1);
  const regionAt = (x: number, z: number, out: { jungle: number; gully: number; grove: number; ridge: number }): void => {
    const warp = valueNoise2(x / 30, z / 30, 5) * 12 + valueNoise2(x / 11, z / 11, 6) * 4;
    out.jungle = 1 - smoothstep(34, 60, Math.hypot(x - 75, z - 15) + warp);
    out.gully = 1 - smoothstep(24, 44, Math.hypot(x + 85, z - 25) + warp);
    out.grove = 1 - smoothstep(26, 50, Math.hypot(x + 25, z + 85) + warp);
    out.ridge = smoothstep(80, 98, z + warp * 0.6) * smoothstep(-110, -90, x);
  };
  const scratch = { jungle: 0, gully: 0, grove: 0, ridge: 0 };
  for (let iz = 0; iz < REGION_SIZE; iz += 1) {
    for (let ix = 0; ix < REGION_SIZE; ix += 1) {
      regionAt(-EXTENT + ix * regionCell, -EXTENT + iz * regionCell, scratch);
      const i = (iz * REGION_SIZE + ix) * 4;
      regionGrid[i] = scratch.jungle;
      regionGrid[i + 1] = scratch.gully;
      regionGrid[i + 2] = scratch.grove;
      regionGrid[i + 3] = scratch.ridge;
    }
  }

  // Terrain self-shadow, marched towards the sun with a penumbra that widens with distance.
  const [sx, sy, sz] = SUN_DIRECTION;
  const horizontal = Math.hypot(sx, sz);
  const hx = sx / horizontal;
  const hz = sz / horizontal;
  const rise = sy / horizontal;
  const sunVis = new Float32Array(SUN_SIZE * SUN_SIZE);
  for (let iz = 0; iz < SUN_SIZE; iz += 1) {
    for (let ix = 0; ix < SUN_SIZE; ix += 1) {
      const x = -EXTENT + ix * SUN_CELL;
      const z = -EXTENT + iz * SUN_CELL;
      const base = bilinear(heights, SIZE, CELL, x, z) + 0.3;
      let vis = 1;
      for (let step = 1; step < 110 && vis > 0; step += 1) {
        const d = step * SUN_CELL;
        const rayY = base + d * rise;
        if (rayY > 52) break;
        const px = x + hx * d;
        const pz = z + hz * d;
        if (Math.abs(px) > EXTENT || Math.abs(pz) > EXTENT) break;
        const h = bilinear(heights, SIZE, CELL, px, pz);
        vis = Math.min(vis, clamp((rayY - h) / (0.6 + d * 0.06) + 0.5, 0, 1));
      }
      sunVis[iz * SUN_SIZE + ix] = vis;
    }
  }

  const t0 = new DataTexture(new Uint16Array(SIZE * SIZE * 4), SIZE, SIZE, RGBAFormat, HalfFloatType);
  const t1 = new DataTexture(new Uint8Array(SIZE * SIZE * 4), SIZE, SIZE, RGBAFormat, UnsignedByteType);
  const t2 = new DataTexture(new Uint8Array(REGION_SIZE * REGION_SIZE * 4), REGION_SIZE, REGION_SIZE, RGBAFormat, UnsignedByteType);
  for (const texture of [t0, t1, t2]) {
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.wrapS = ClampToEdgeWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    texture.generateMipmaps = false;
  }

  const data: TerrainData = {
    world,
    height: (x, z) => bilinear(heights, SIZE, CELL, x, z),
    pathDistance: (x, z) => bilinear(pathField, SIZE, CELL, x, z),
    steepness: (x, z) => bilinear(steep, SIZE, CELL, x, z),
    region: regionAt,
    addOccluders(occluders: readonly Occluder[]): void {
      for (const o of occluders) {
        const ground = bilinear(heights, SIZE, CELL, o.x, o.z);
        // Where the ray from the ground through the centre meets the terrain, roughly.
        const reach = (o.y - ground) / rise;
        const cx = o.x - hx * reach;
        const cz = o.z - hz * reach;
        const span = Math.max(o.rx, o.rz) / Math.min(1, rise) + Math.max(o.rx, o.rz) + 4;
        const x0 = Math.max(0, Math.floor((cx - span + EXTENT) / SUN_CELL));
        const x1 = Math.min(SUN_SIZE - 1, Math.ceil((cx + span + EXTENT) / SUN_CELL));
        const z0 = Math.max(0, Math.floor((cz - span + EXTENT) / SUN_CELL));
        const z1 = Math.min(SUN_SIZE - 1, Math.ceil((cz + span + EXTENT) / SUN_CELL));
        for (let iz = z0; iz <= z1; iz += 1) {
          for (let ix = x0; ix <= x1; ix += 1) {
            const px = -EXTENT + ix * SUN_CELL;
            const pz = -EXTENT + iz * SUN_CELL;
            const py = bilinear(heights, SIZE, CELL, px, pz);
            if (py > o.y) continue;
            // Closest approach of the sun ray from this point to the ellipsoid centre, in its own scale.
            const ox = (o.x - px) / o.rx;
            const oy = (o.y - py) / o.ry;
            const oz = (o.z - pz) / o.rz;
            const dx = sx / o.rx;
            const dy = sy / o.ry;
            const dz = sz / o.rz;
            const t = (ox * dx + oy * dy + oz * dz) / (dx * dx + dy * dy + dz * dz);
            if (t <= 0) continue;
            const qx = ox - dx * t;
            const qy = oy - dy * t;
            const qz = oz - dz * t;
            const miss = Math.sqrt(qx * qx + qy * qy + qz * qz);
            const block = o.density * (1 - smoothstep(0.55, 1.15, miss));
            const i = iz * SUN_SIZE + ix;
            sunVis[i] = Math.min(sunVis[i]!, 1 - block);
          }
        }
      }
    },
    finish(): void {
      const a = t0.image.data as Uint16Array;
      const b = t1.image.data as Uint8Array;
      const c = t2.image.data as Uint8Array;
      const [wx, wz] = [CLIFF.waterfallX, CLIFF.poolZ];
      for (let iz = 0; iz < SIZE; iz += 1) {
        const z = -EXTENT + iz * CELL;
        for (let ix = 0; ix < SIZE; ix += 1) {
          const x = -EXTENT + ix * CELL;
          const i = iz * SIZE + ix;
          // Pool under the waterfall, and the wet run of the stream draining from it.
          const pool = 1 - smoothstep(3.2, 5.6, Math.hypot((x - wx) * 0.85, z - wz) + valueNoise2(x / 3, z / 3, 17) * 0.8);
          a[i * 4] = DataUtils.toHalfFloat(heights[i]!);
          a[i * 4 + 1] = DataUtils.toHalfFloat(normals[i * 2]!);
          a[i * 4 + 2] = DataUtils.toHalfFloat(normals[i * 2 + 1]!);
          a[i * 4 + 3] = DataUtils.toHalfFloat(pool);
          const path = 1 - smoothstep(-0.7, 0.7, pathField[i]!);
          const vis = bilinear(sunVis, SUN_SIZE, SUN_CELL, x, z);
          const ao = clamp(1 - Math.max(0, hollow[i]!) * 0.11 - steep[i]! * 0.25, 0.45, 1);
          b[i * 4] = Math.round(path * 255);
          b[i * 4 + 1] = Math.round(vis * 255);
          b[i * 4 + 2] = Math.round(ao * 255);
          b[i * 4 + 3] = Math.round(clamp(hollow[i]! * 0.25 + 0.5, 0, 1) * 255);
        }
      }
      for (let i = 0; i < c.length; i += 1) c[i] = Math.round(clamp(regionGrid[i]!, 0, 1) * 255);
      t0.needsUpdate = true;
      t1.needsUpdate = true;
      t2.needsUpdate = true;
    },
    uniforms: { uT0: { value: t0 }, uT1: { value: t1 }, uT2: { value: t2 } },
  };
  return data;
}

/** Shared by the terrain and everything that must match its colour (grass, ferns, flowers). */
export const GLSL_TERRAIN = /* glsl */`
uniform sampler2D uT0;
uniform sampler2D uT1;
uniform sampler2D uT2;
vec2 terrainUv(vec2 xz) {
  return (xz + ${EXTENT.toFixed(1)}) / ${(EXTENT * 2).toFixed(1)} * ${((SIZE - 1) / SIZE).toFixed(6)} + ${(0.5 / SIZE).toFixed(6)};
}
vec3 terrainNormal(vec4 t0) {
  return vec3(t0.y, sqrt(max(0.0, 1.0 - t0.y * t0.y - t0.z * t0.z)), t0.z);
}
/** Grass colour of the ground: lime on sunlit tops, teal-green in hollows, tinted by region. */
vec3 groundGrass(vec2 xz, float h, vec4 t1, vec4 t2) {
  float broad = vnoise(xz * 0.0095 + 4.0);
  float mid = vnoise(xz * 0.04 + 9.3);
  float hollow = clamp((t1.a - 0.5) * 4.0, -1.0, 1.0);
  vec3 c = mix(${glsl('#7ED348')}, ${glsl('#A6DA4C')}, smoothstep(0.35, 0.9, broad) * 0.6);
  c = mix(c, ${glsl('#4DBE5A')}, smoothstep(0.3, 0.85, mid) * 0.5);
  c = mix(c, ${glsl('#2FA866')}, smoothstep(0.55, 0.15, broad) * 0.4);
  c = mix(c, ${glsl('#42AE6A')}, smoothstep(-0.05, 0.6, hollow) * 0.65);
  c = mix(c, ${glsl('#9BE04E')}, smoothstep(-0.05, -0.45, hollow) * 0.55);
  c = mix(c, mix(${glsl('#34A866')}, ${glsl('#2A9872')}, mid), t2.r * 0.8);
  // Gully and grove stay cool but light, so the sloth reads against them.
  c = mix(c, mix(${glsl('#5CC488')}, ${glsl('#6CC09C')}, mid), t2.g * 0.8);
  c = mix(c, mix(${glsl('#68C686')}, ${glsl('#78C2A6')}, broad), t2.b * 0.72);
  c = mix(c, ${glsl('#8ED84E')}, t2.a * smoothstep(30.0, 46.0, h) * 0.6);
  return c;
}
`;

/**
 * Layered rock shared by the cliffs, ledges, buttresses and islands: broad bands of blue-violet,
 * lavender and warm grey with soft seams and vertical weathering, never hard-edged holes.
 */
export const GLSL_ROCK = /* glsl */`
vec3 rockBand(float id) {
  float h = hash11(id * 1.37 + 0.2);
  vec3 c = mix(${glsl('#7A84C6')}, ${glsl('#6670B4')}, h);
  c = mix(c, ${glsl('#A89EAE')}, step(0.62, hash11(id + 9.1)) * 0.85);
  c = mix(c, ${glsl('#959CD4')}, step(0.78, hash11(id + 3.3)) * 0.8);
  c = mix(c, ${glsl('#B7AAA6')}, step(0.9, hash11(id + 5.7)) * 0.7);
  return c;
}
vec3 rockStrata(vec3 wp, out float lip, out float crease) {
  float y = wp.y + vnoise(wp.xz * 0.05) * 3.5 + vnoise(wp.xz * 0.19 + 3.0) * 0.9;
  float layer = y / 4.2;
  float id = floor(layer);
  float f = fract(layer);
  // Soft blend into the next band rather than a hard step.
  vec3 c = mix(rockBand(id), rockBand(id + 1.0), smoothstep(0.82, 1.0, f));
  // Thin seams inside each band.
  float seam = 1.0 - smoothstep(0.0, 0.08, abs(fract(layer * 3.0) - 0.5) - 0.42);
  crease = smoothstep(0.0, 0.1, f);
  lip = smoothstep(0.86, 0.99, f);
  c *= 0.9 + 0.1 * crease;
  c *= 1.0 - 0.06 * seam;
  // Vertical weathering streaks, darker under the band lips.
  float streak = vnoise(vec2((wp.x + wp.z) * 0.35, wp.y * 0.08));
  c *= 0.9 + 0.16 * streak;
  return c;
}
`;

function warpTable(n: number, density: (v: number) => number): Float64Array {
  // Inverts the cumulative density so grid lines crowd where density is high.
  const fine = 4096;
  const cdf = new Float64Array(fine + 1);
  for (let i = 1; i <= fine; i += 1) {
    const v = -EXTENT + 2 * EXTENT * (i - 0.5) / fine;
    cdf[i] = cdf[i - 1]! + density(v);
  }
  const total = cdf[fine]!;
  const out = new Float64Array(n + 1);
  let k = 0;
  for (let i = 0; i <= n; i += 1) {
    const target = total * i / n;
    while (k < fine && cdf[k + 1]! < target) k += 1;
    const span = cdf[k + 1]! - cdf[k]! || 1;
    const frac = clamp((target - cdf[k]!) / span, 0, 1);
    out[i] = -EXTENT + 2 * EXTENT * (k + frac) / fine;
  }
  return out;
}

const HIGH_SEGMENTS = 124;

export function buildTerrainGeometry(world: World): { geometry: BufferGeometry; high: BufferAttribute; low: BufferAttribute } {
  const n = HIGH_SEGMENTS;
  // Dense in the middle and along the cliff, coarse towards the coast where hills are gentle.
  const xs = warpTable(n, v => 0.55 + 2.4 * Math.exp(-((v / 50) ** 2)));
  const zs = warpTable(n, v => 0.55 + 2.4 * Math.exp(-((v / 50) ** 2)) + 2.2 * Math.exp(-(((v - 100) / 13) ** 2)));
  const positions: number[] = [];
  const normals: number[] = [];
  const normal = { x: 0, y: 1, z: 0 };
  const addVertex = (x: number, z: number): number => {
    world.terrainNormal(x, z, normal);
    positions.push(x, world.terrainHeight(x, z), z);
    normals.push(normal.x, normal.y, normal.z);
    return positions.length / 3 - 1;
  };
  for (let j = 0; j <= n; j += 1) for (let i = 0; i <= n; i += 1) addVertex(xs[i]!, zs[j]!);

  /**
   * Splits every edge that strays from the true ground by more than the tolerance, so that grass, feet
   * and shadows meet the drawn surface at the lips of cliffs and the coast. Edges are judged alone,
   * so neighbouring triangles always agree and no cracks open.
   */
  const refine = (list: number[], tolerance: number): number[] => {
    const middles = new Map<number, number>();
    const middle = (a: number, b: number): number => {
      const key = Math.min(a, b) * 0x200000 + Math.max(a, b);
      const known = middles.get(key);
      if (known !== undefined) return known;
      const [ax, ay, az] = [positions[a * 3]!, positions[a * 3 + 1]!, positions[a * 3 + 2]!];
      const [bx, by, bz] = [positions[b * 3]!, positions[b * 3 + 1]!, positions[b * 3 + 2]!];
      let split = -1;
      // Nobody walks, and nothing grows, down in the clouds.
      if (Math.max(ay, by) > -6 && Math.hypot(bx - ax, bz - az) > 0.5) {
        for (const t of [0.5, 0.25, 0.75]) {
          const x = lerp(ax, bx, t);
          const z = lerp(az, bz, t);
          const gap = Math.abs(world.terrainHeight(x, z) - lerp(ay, by, t));
          if (gap <= tolerance) continue;
          world.terrainNormal(x, z, normal);
          if (gap * normal.y > tolerance) { split = addVertex((ax + bx) / 2, (az + bz) / 2); break; }
        }
      }
      middles.set(key, split);
      return split;
    };
    for (let pass = 0; pass < 4; pass += 1) {
      const next: number[] = [];
      for (let i = 0; i < list.length; i += 3) {
        let [a, b, c] = [list[i]!, list[i + 1]!, list[i + 2]!];
        let [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)];
        const splits = Number(ab >= 0) + Number(bc >= 0) + Number(ca >= 0);
        if (splits === 0) { next.push(a, b, c); continue; }
        if (splits === 3) { next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca); continue; }
        // Turn it until the one split edge, or the one whole edge, is the first.
        while ((ab >= 0) !== (splits === 1) || (bc >= 0) === (splits === 1) || (ca >= 0) === (splits === 1)) {
          [a, b, c] = [b, c, a];
          [ab, bc, ca] = [bc, ca, ab];
        }
        if (splits === 1) next.push(a, ab, c, ab, b, c);
        else next.push(c, ca, bc, ca, a, bc, a, b, bc);
      }
      if (next.length === list.length) break;
      list = next;
    }
    return list;
  };
  const indices = (stride: number, tolerance: number): BufferAttribute => {
    const list: number[] = [];
    const limit = 168 * 168;
    for (let j = 0; j < n; j += stride) {
      for (let i = 0; i < n; i += stride) {
        const j2 = Math.min(n, j + stride);
        const i2 = Math.min(n, i + stride);
        const a = j * (n + 1) + i;
        const b = j * (n + 1) + i2;
        const c = j2 * (n + 1) + i;
        const d = j2 * (n + 1) + i2;
        let inside = false;
        for (const v of [a, b, c, d]) {
          const x = positions[v * 3]!;
          const z = positions[v * 3 + 2]!;
          if (x * x + z * z < limit) inside = true;
        }
        if (!inside) continue;
        list.push(a, c, b, b, c, d);
      }
    }
    return new BufferAttribute(new Uint32Array(refine(list, tolerance)), 1);
  };
  const high = indices(1, 0.12);
  const low = indices(2, 0.22);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setIndex(high);
  geometry.computeBoundingSphere();
  return { geometry, high, low };
}

function terrainMaterial(data: TerrainData): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ color: '#ffffff' });
  return patchMaterial(material, {
    key: 'world-terrain',
    uniforms: data.uniforms,
    fragmentPars: `${GLSL_TERRAIN}\n${GLSL_ROCK}\nvec3 tNormal; float tRock; float tLip; float tCrease; float tWet; vec2 tTurf; float tLift;`,
    colour: /* glsl */`
      vec2 tuv = terrainUv(vWPos.xz);
      vec4 t0 = texture2D(uT0, tuv);
      vec4 t1 = texture2D(uT1, tuv);
      vec4 t2 = texture2D(uT2, tuv);
      tNormal = terrainNormal(t0);
      vec2 xz = vWPos.xz;
      float fine = vnoise(xz * 0.55);
      vec3 c = groundGrass(xz, vWPos.y, t1, t2);
      // Turf: the ground itself looks grassy between and beyond the blades, so speed reads
      // when skimming low. Clumps, light and dark mottling, wind waves matching the blades, and
      // fine streaks along the wind that fade out before they can shimmer.
      float footprint = length(fwidth(xz));
      vec2 wind = uWind;
      vec2 perp = vec2(-wind.y, wind.x);
      float clumps = vnoise(xz * 0.9 + 3.1) * 0.6 + vnoise(xz * 2.3) * 0.4;
      float mottle = vnoise(xz * 0.18 + 11.0);
      float gust = smoothstep(0.38, 0.85, vnoise(xz * 0.04 - wind * uTime * 0.5));
      float streaks = vnoise(vec2(dot(xz, wind) * 1.6, dot(xz, perp) * 7.0));
      float speck = vnoise(xz * 6.5);
      float fineFade = 1.0 - smoothstep(0.08, 0.35, footprint);
      float midFade = 1.0 - smoothstep(0.5, 2.2, footprint);
      // Larger tussock patches and slow rolling waves along the wind carry the motion at dive height.
      float patchFade = 1.0 - smoothstep(2.0, 7.0, footprint);
      float patches = vnoise(xz * 0.31 + 7.7);
      float roll = sin(dot(xz, wind) * 0.42 - uTime * 1.5 + vnoise(xz * 0.05) * 5.0);
      float turf = (clumps - 0.5) * 0.2 * midFade + (mottle - 0.5) * 0.18 + ((streaks - 0.5) * 0.24 + (speck - 0.5) * 0.2) * fineFade
        + ((patches - 0.5) * 0.24 + roll * 0.05) * patchFade;
      tTurf = vec2(clumps, midFade);
      vec3 grass = c * (1.0 + turf);
      grass = mix(grass, grass * vec3(1.06, 1.1, 0.92) + ${glsl('#E8F5A0')} * 0.05, gust * 0.6);
      c = grass;
      // Sandy paths with a soft, slightly darker grassy rim.
      float path = t1.r;
      float pebble = vnoise(xz * 2.3);
      vec3 sand = mix(${glsl(PALETTE.path)}, ${glsl('#D9BF8C')}, pebble * 0.6 + fine * 0.3);
      c *= 1.0 - 0.14 * smoothstep(0.0, 0.35, path) * (1.0 - smoothstep(0.35, 0.8, path));
      c = mix(c, sand, smoothstep(0.3, 0.75, path));
      // Rock on steep faces.
      float slope = 1.0 - tNormal.y;
      float edge = vnoise(xz * 0.15 + vWPos.y * 0.1) - 0.5;
      tRock = smoothstep(0.26, 0.42, slope + edge * 0.16);
      vec3 rock = rockStrata(vWPos, tLip, tCrease);
      rock = mix(rock, ${glsl('#4CB46A')}, tLip * smoothstep(0.45, 0.7, vnoise(xz * 0.5 + vWPos.y)) * 0.7);
      c = mix(c, rock, tRock);
      tTurf.y *= 1.0 - tRock;
      // Waterfall pool.
      tWet = t0.a;
      float ripple = sin(length(xz - vec2(${CLIFF.waterfallX.toFixed(1)}, ${CLIFF.poolZ.toFixed(1)})) * 3.0 - uTime * 3.0) * 0.5 + 0.5;
      vec3 water = mix(${glsl('#3AA2D6')}, ${glsl('#A8EEF6')}, ripple * 0.35 + fine * 0.2);
      water = mix(water, ${glsl('#F2FBFF')}, smoothstep(0.75, 1.0, tWet) * 0.5);
      c = mix(c, water, smoothstep(0.35, 0.7, tWet));
      c = mix(c, c * 0.85, smoothstep(0.0, 0.4, tWet) * (1.0 - smoothstep(0.4, 0.7, tWet)));
      // Coast: the land softens into the cloud sea.
      // Gully and grove floors keep their hollows open and light, so the sloth stands out; the
      // gully dips below the coast line, so it is kept out of the coastal mist and bounce too.
      tLift = max(t2.g, t2.b) * (1.0 - tRock);
      float mist = smoothstep(-4.0, -16.0, vWPos.y) * (1.0 - max(t2.g, t2.b));
      c = mix(c, ${glsl('#E7E0F4')}, mist * 0.7);
      diffuseColor.rgb = c;
      wSunVis = mix(t1.g, 1.0, tLift * 0.3);
      wAO = mix(t1.b, 1.0, tLift * 0.5);
    `,
    normal: /* glsl */`
      vec3 nW = tNormal;
      nW = safeNormalise(nW + vec3(0.0, 1.0, 0.0) * (tLip * 0.7 - (1.0 - tCrease) * 0.35) * tRock, vec3(0.0, 1.0, 0.0));
      normal = safeNormalise(mat3(viewMatrix) * nW, vec3(0.0, 1.0, 0.0));
    `,
    light: /* glsl */`
      // Shaded grass stays teal-green rather than sliding to blue.
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#7FD8A0')} * (1.0 - wSunVis) * (1.0 - tRock) * 0.3;
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#B8E07A')} * (1.0 - wSunVis) * tLift * 0.45;
      // A little cool bounce from the cloud sea on the lower coast.
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#9A8FE0')} * smoothstep(-2.0, -14.0, vWPos.y) * 0.25 * (1.0 - tLift);
      if (tWet > 0.5) {
        vec3 v = safeNormalise(cameraPosition - vWPos, vec3(0.0, 0.0, 1.0));
        float spec = pow(max(dot(reflect(-SUN_DIR, vec3(0.0, 1.0, 0.0)), v), 0.0), 60.0);
        reflectedLight.directDiffuse += vec3(1.0, 0.9, 0.7) * spec * 1.6 * wSunVis;
      }
    `,
  });
}

/** z on the cliff face where the ground reaches height y, at x. */
export function cliffFaceZ(world: World, x: number, y: number): number {
  let lo = CLIFF.zFoot - 6;
  let hi = CLIFF.zTop + 6;
  for (let k = 0; k < 24; k += 1) {
    const mid = (lo + hi) / 2;
    if (world.terrainHeight(x, mid) < y) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface LedgePlacement { x: number; y: number; z: number; w: number; d: number; t: number; yaw: number }

let ledgeCache: { world: World; ledges: LedgePlacement[] } | null = null;

/** A few broken rock shelves on the cliff face, deterministic, kept clear of the waterfall. */
export function cliffLedges(world: World): LedgePlacement[] {
  if (ledgeCache?.world === world) return ledgeCache.ledges;
  const rng = makeRng(404);
  const ledges: LedgePlacement[] = [];
  const levels = [13, 24, 34];
  for (const level of levels) {
    for (let x = -36 + rng() * 10; x < 52; x += 13 + rng() * 14) {
      if (Math.abs(x - CLIFF.waterfallX) < 6) continue;
      const y = level + (rng() - 0.5) * 3;
      if (world.terrainHeight(x, CLIFF.zTop + 4) < y + 3) continue;
      const z = cliffFaceZ(world, x, y);
      const normal = { x: 0, y: 1, z: 0 };
      world.terrainNormal(x, z, normal);
      if (normal.y > 0.75) continue;
      ledges.push({ x, y, z: z + 0.2, w: 4 + rng() * 4, d: 2.2 + rng() * 0.8, t: 1.3 + rng() * 0.5, yaw: Math.atan2(normal.x, normal.z) });
    }
  }
  ledgeCache = { world, ledges };
  return ledges;
}

const DRESSING_ROCK = /* glsl */`
  vec3 rock = rockStrata(vWPos, lLip, lCrease);
  float up = safeNormalise(vWNormal, vec3(0.0, 1.0, 0.0)).y;
  float top = smoothstep(MOSS_FROM, MOSS_FROM + 0.25, up + (vnoise(vWPos.xz * 1.3) - 0.5) * 0.3);
  vec3 moss = mix(${glsl('#5CC060')}, ${glsl('#8ED452')}, vnoise(vWPos.xz * 0.8));
  diffuseColor.rgb = mix(rock, moss, top);
  // Undersides catch bounce light from the sunlit meadow, so they never read as holes.
  wAO = 0.88 + 0.12 * smoothstep(-0.6, 0.4, up);
`;

function dressingMaterial(key: string, mossFrom: number): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key,
    fragmentPars: `${GLSL_ROCK}\nfloat lLip; float lCrease; varying vec3 vWNormal;`,
    vertexPars: 'varying vec3 vWNormal;',
    vertexEnd: 'vWNormal = safeNormalise(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal, vec3(0.0, 1.0, 0.0));',
    colour: DRESSING_ROCK.replaceAll('MOSS_FROM', mossFrom.toFixed(2)),
    light: /* glsl */`
      float below = clamp(-safeNormalise(vWNormal, vec3(0.0, 1.0, 0.0)).y, 0.0, 1.0);
      reflectedLight.indirectDiffuse += diffuseColor.rgb * ${glsl('#B8D88A')} * below * 0.45;
    `,
  });
}

/** Broken shelves with grassy lips, and rounded buttresses that break up the cliff face. */
function buildCliffDressing(world: World): Group {
  const group = new Group();
  group.name = 'cliff-dressing';
  const slab = icosphere(1, 2);
  const sp = slab.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < sp.count; i += 1) {
    const x = sp.getX(i);
    const y = sp.getY(i);
    const z = sp.getZ(i);
    // Flat top, rounded rim, chipped underside; z < 0 sinks into the face.
    const chip = 0.15 * valueNoise2(x * 3, z * 3, 71);
    sp.setXYZ(i, x * (1 + 0.1 * Math.sin(z * 4)), y > 0 ? Math.min(y, 0.3) * 1.3 : y * (0.9 + chip), z);
  }
  slab.computeVertexNormals();
  const ledges = cliffLedges(world);
  const shelves = new InstancedMesh(slab, dressingMaterial('world-ledge', 0.5), ledges.length);
  const matrix = new Matrix4();
  const quaternion = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const position = new Vector3();
  const scale = new Vector3();
  ledges.forEach((p, i) => {
    quaternion.setFromAxisAngle(up, p.yaw);
    matrix.compose(position.set(p.x, p.y, p.z), quaternion, scale.set(p.w, p.t, p.d));
    shelves.setMatrixAt(i, matrix);
  });
  shelves.computeBoundingSphere();
  shelves.name = 'ledges';

  const pillar = icosphere(1, 2);
  const pp = pillar.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < pp.count; i += 1) {
    const x = pp.getX(i);
    const y = pp.getY(i);
    const z = pp.getZ(i);
    const bulge = 1 + 0.12 * valueNoise2(y * 3 + x, z * 2, 72);
    pp.setXYZ(i, x * bulge, y, z * bulge);
  }
  pillar.computeVertexNormals();
  const rng = makeRng(505);
  const spots: LedgePlacement[] = [];
  for (let x = -40 + rng() * 6; x < 56; x += 11 + rng() * 9) {
    if (Math.abs(x - CLIFF.waterfallX) < 7) continue;
    const top = world.terrainHeight(x, CLIFF.zTop + 3);
    if (top < 22) continue;
    // The rib's crown stays below the ridge top, so it never stands proud of the skyline.
    const height = top * (0.7 + rng() * 0.16);
    const y = height * 0.48;
    const z = cliffFaceZ(world, x, y);
    const normal = { x: 0, y: 1, z: 0 };
    world.terrainNormal(x, z, normal);
    spots.push({ x, y, z: z + 1.4, w: 4 + rng() * 3, d: 2.6 + rng() * 1, t: height * 0.52, yaw: Math.atan2(normal.x, normal.z) });
  }
  const buttresses = new InstancedMesh(pillar, dressingMaterial('world-buttress', 0.82), spots.length);
  spots.forEach((p, i) => {
    quaternion.setFromAxisAngle(up, p.yaw);
    matrix.compose(position.set(p.x, p.y, p.z), quaternion, scale.set(p.w, p.t, p.d));
    buttresses.setMatrixAt(i, matrix);
  });
  buttresses.computeBoundingSphere();
  buttresses.name = 'buttresses';
  group.add(shelves, buttresses);
  return group;
}

export interface TerrainView {
  readonly object: Group;
  setTier(tier: Tier): void;
}

export function createTerrain(world: World, data: TerrainData, tier: Tier): TerrainView {
  const object = new Group();
  object.name = 'terrain';
  const { geometry, high, low } = buildTerrainGeometry(world);
  const mesh = new Mesh(geometry, terrainMaterial(data));
  mesh.receiveShadow = true;
  mesh.name = 'terrain-mesh';
  object.add(mesh, buildCliffDressing(world));
  const setTier = (next: Tier): void => {
    geometry.setIndex(next === 'high' ? high : low);
  };
  setTier(tier);
  return { object, setTier };
}
