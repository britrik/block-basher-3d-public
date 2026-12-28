import {
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  OctahedronGeometry,
  Quaternion,
  Vector3,
  type Material,
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { World } from '../../sim/types';
import type { Tier } from '../view';
import { SHAPE, type Sprites } from './bursts';

/**
 * Chunky debris: one instanced mesh per material, each a fixed pool recycled oldest first.
 * Everything arcs, bounces once and shrinks away. Debris runs on real time, so it bursts out
 * through the hit-stop while the rest of the world holds still.
 */

export type DebrisKind = 'leaf' | 'chip' | 'stone' | 'crystal' | 'fluff';
export const DEBRIS_KINDS: readonly DebrisKind[] = ['leaf', 'chip', 'stone', 'crystal', 'fluff'];

/**
 * Five fixed debris batches keep the effects at seven draw calls with sprites and ribbons. A full high
 * tier is 24,996 triangles: 14,096 debris, 3,400 sprites and at most 7,500 ribbon triangles. Leaves use
 * 24 triangles each, so 104 is the largest high-tier leaf pool that stays below the 25k ceiling.
 */
const CAPS: Record<Tier, Record<DebrisKind, number>> = {
  high: { leaf: 104, chip: 60, stone: 60, crystal: 60, fluff: 70 },
  low: { leaf: 144, chip: 24, stone: 24, crystal: 24, fluff: 28 },
};

interface Physics {
  gravity: number;
  drag: number;
  restitution: number;
  /** Fraction of horizontal speed kept by the bounce. */
  friction: number;
}

const PHYSICS: Record<DebrisKind, Physics> = {
  leaf: { gravity: 10, drag: 2.6, restitution: 0.15, friction: 0.3 },
  chip: { gravity: 26, drag: 0.5, restitution: 0.42, friction: 0.55 },
  stone: { gravity: 30, drag: 0.3, restitution: 0.4, friction: 0.6 },
  crystal: { gravity: 24, drag: 0.5, restitution: 0.5, friction: 0.6 },
  fluff: { gravity: -2.2, drag: 3.2, restitution: 0, friction: 1 },
};
/** The little fluff balls that bounce away from a popped puffball, with surprised faces. */
const BALL: Physics = { gravity: 22, drag: 0.4, restitution: 0.62, friction: 0.85 };
const BALL_BOUNCES = 3;

const STRIDE = 24;
const enum D {
  px, py, pz, vx, vy, vz, rx, ry, rz, wx, wy, wz, size, aspect, age, life, bounces, glow, r, g, b, phase, ball, squash,
}

function leafGeometry(): BufferGeometry {
  // A curved, pointed leaf with a raised midrib: 7 rows of 3 vertices, length along +z.
  const rows = 7;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < rows; i += 1) {
    const s = i / (rows - 1);
    const z = s - 0.5;
    const w = 0.5 * Math.pow(Math.sin(Math.PI * Math.min(1, s * 1.08)), 0.8);
    const bend = 0.22 * (s - 0.5) * (s - 0.5);
    for (let j = -1; j <= 1; j += 1) {
      positions.push(j * w, bend + (j === 0 ? 0.04 : -0.05 * w), z);
      normals.push(-j * 0.3, 1, 0);
    }
  }
  for (let i = 0; i < rows - 1; i += 1) {
    for (let j = 0; j < 2; j += 1) {
      const a = i * 3 + j, b = a + 1, c = a + 3, d = a + 4;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function chipGeometry(): BufferGeometry {
  // A splintered wedge: thick at one end, thin at the other, with a slanted break.
  const p = [
    [-0.5, -0.16, -0.22], [0.5, -0.05, -0.16], [0.5, 0.05, -0.16], [-0.5, 0.16, -0.22],
    [-0.5, -0.16, 0.22], [0.42, -0.05, 0.16], [0.56, 0.05, 0.12], [-0.5, 0.16, 0.22],
  ];
  const faces = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]];
  const positions: number[] = [];
  for (const f of faces) {
    const [a, b, c, d] = f as [number, number, number, number];
    for (const k of [a, b, c, a, c, d]) positions.push(...(p[k] as [number, number, number]));
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function lumpyGeometry(detail: number, amount: number, seed: number): BufferGeometry {
  const base = new IcosahedronGeometry(0.5, detail);
  base.deleteAttribute('uv');
  base.deleteAttribute('normal');
  const geometry = mergeVertices(base);
  const position = geometry.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < position.count; i += 1) {
    v.fromBufferAttribute(position, i);
    const n = Math.sin(v.x * 9.1 + seed) * Math.sin(v.y * 7.3 + seed * 2) * Math.sin(v.z * 8.7 + seed * 3);
    v.multiplyScalar(1 + amount * n);
    v.y *= 0.86;
    position.setXYZ(i, v.x, v.y, v.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function shardGeometry(): BufferGeometry {
  const geometry = new OctahedronGeometry(0.5, 0);
  geometry.scale(0.42, 1.25, 0.42);
  geometry.computeVertexNormals();
  return geometry;
}

/** Standard material with a per-instance glow and a soft rim, so debris reads against busy ground. */
function debrisMaterial(kind: DebrisKind, glowColour: Color, glowMix: number, rim: number): Material {
  const material = new MeshStandardMaterial({
    roughness: kind === 'crystal' ? 0.25 : kind === 'stone' ? 0.75 : 0.85,
    metalness: 0,
    flatShading: kind === 'crystal' || kind === 'chip',
    side: kind === 'leaf' ? DoubleSide : undefined,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGlowColour = { value: glowColour };
    shader.uniforms.uGlowMix = { value: glowMix };
    shader.uniforms.uRim = { value: rim };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;\nvarying vec3 vLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;\nvLocal = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uGlowColour;\nuniform float uGlowMix;\nuniform float uRim;\nvarying float vGlow;\nvarying vec3 vLocal;')
      .replace('#include <color_fragment>', kind === 'fluff' ? `#include <color_fragment>
        if (vGlow < -0.5 && vLocal.z > 0.15) {
          // A surprised face: wide round eyes with a glint, and a small round mouth.
          vec2 f = vLocal.xy;
          float eyeL = length(f - vec2(-0.15, 0.08));
          float eyeR = length(f - vec2(0.15, 0.08));
          float eye = 1.0 - smoothstep(0.075, 0.09, min(eyeL, eyeR));
          float glint = 1.0 - smoothstep(0.018, 0.03, min(length(f - vec2(-0.12, 0.11)), length(f - vec2(0.18, 0.11))));
          float mouth = 1.0 - smoothstep(0.008, 0.02, abs(length(f - vec2(0.0, -0.11)) - 0.04));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.08, 0.07), max(eye, mouth));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), glint);
        }` : '#include <color_fragment>')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float viewLen2 = dot(vViewPosition, vViewPosition);
          vec3 viewDir = viewLen2 > 1e-12 ? vViewPosition * inversesqrt(viewLen2) : vec3(0.0, 0.0, 1.0);
          float facing = clamp(abs(dot(viewDir, normal)), 0.0, 1.0);
          float rim = max(0.0, 1.0 - facing);
          float rimLight = rim * rim;
          totalEmissiveRadiance += mix(diffuseColor.rgb, uGlowColour, uGlowMix) * max(vGlow, 0.0);
          totalEmissiveRadiance += diffuseColor.rgb * (uRim * rimLight + 0.12);
        }`);
  };
  material.customProgramCacheKey = () => `fxDebris-${kind}`;
  return material;
}

export function nearestExpirySlot(
  state: Float32Array, count: number, stride: number, ageOffset: number, lifeOffset: number,
): number {
  let best = 0;
  let bestProgress = Number.NEGATIVE_INFINITY;
  let bestRemaining = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    const age = state[i * stride + ageOffset]!;
    const life = Math.max(0.001, state[i * stride + lifeOffset]!);
    const progress = age / life;
    const remaining = life - age;
    if (progress > bestProgress || (progress === bestProgress && remaining < bestRemaining)) {
      best = i;
      bestProgress = progress;
      bestRemaining = remaining;
    }
  }
  return best;
}

class Pool {
  readonly mesh: InstancedMesh;
  readonly state: Float32Array;
  readonly cap: number;
  count = 0;
  readonly glow: InstancedBufferAttribute;
  private colourDirtyStart = Number.POSITIVE_INFINITY;
  private colourDirtyEnd = 0;
  private glowDirtyStart = Number.POSITIVE_INFINITY;
  private glowDirtyEnd = 0;

  constructor(readonly kind: DebrisKind, geometry: BufferGeometry, material: Material, cap: number) {
    this.cap = cap;
    this.state = new Float32Array(cap * STRIDE);
    this.glow = new InstancedBufferAttribute(new Float32Array(cap), 1);
    this.glow.setUsage(DynamicDrawUsage);
    geometry.setAttribute('aGlow', this.glow);
    this.mesh = new InstancedMesh(geometry, material, cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.setColorAt(0, new Color(1, 1, 1));
    this.mesh.instanceColor!.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.visible = false;
    this.mesh.name = `fxDebris-${kind}`;
  }

  slot(): number {
    if (this.count < this.cap) return this.count++;
    return nearestExpirySlot(this.state, this.count, STRIDE, D.age, D.life);
  }

  setVisual(i: number, colour: Color, glow: number): void {
    const colours = this.mesh.instanceColor!.array as Float32Array;
    colours[i * 3] = colour.r;
    colours[i * 3 + 1] = colour.g;
    colours[i * 3 + 2] = colour.b;
    (this.glow.array as Float32Array)[i] = glow;
    this.markColour(i);
    this.markGlow(i);
  }

  setGlow(i: number, glow: number): void {
    (this.glow.array as Float32Array)[i] = glow;
    this.markGlow(i);
  }

  kill(i: number): void {
    const last = this.count - 1;
    if (i !== last) {
      this.state.copyWithin(i * STRIDE, last * STRIDE, last * STRIDE + STRIDE);
      const colours = this.mesh.instanceColor!.array as Float32Array;
      colours.copyWithin(i * 3, last * 3, last * 3 + 3);
      (this.glow.array as Float32Array)[i] = (this.glow.array as Float32Array)[last]!;
      this.markColour(i);
      this.markGlow(i);
    }
    this.count = last;
  }

  uploadVisuals(dynamicGlow: boolean): void {
    const colour = this.mesh.instanceColor!;
    if (this.colourDirtyEnd > this.colourDirtyStart) {
      // The renderer clears the ranges once uploaded; a frame that was not drawn keeps its own.
      if (colour.updateRanges.length > 32) {
        colour.clearUpdateRanges();
        this.colourDirtyStart = 0;
        this.colourDirtyEnd = this.cap;
      }
      colour.addUpdateRange(this.colourDirtyStart * 3, (this.colourDirtyEnd - this.colourDirtyStart) * 3);
      colour.needsUpdate = true;
    }
    this.colourDirtyStart = Number.POSITIVE_INFINITY;
    this.colourDirtyEnd = 0;

    const start = dynamicGlow && this.count > 0 ? 0 : this.glowDirtyStart;
    const end = dynamicGlow ? this.count : this.glowDirtyEnd;
    if (end > start) {
      if (dynamicGlow) this.glow.clearUpdateRanges();
      this.glow.addUpdateRange(start, end - start);
      this.glow.needsUpdate = true;
    }
    this.glowDirtyStart = Number.POSITIVE_INFINITY;
    this.glowDirtyEnd = 0;
  }

  private markColour(i: number): void {
    this.colourDirtyStart = Math.min(this.colourDirtyStart, i);
    this.colourDirtyEnd = Math.max(this.colourDirtyEnd, i + 1);
  }

  private markGlow(i: number): void {
    this.glowDirtyStart = Math.min(this.glowDirtyStart, i);
    this.glowDirtyEnd = Math.max(this.glowDirtyEnd, i + 1);
  }
}

const SPARKLE = new Color('#FFFFFF');

export class Debris {
  readonly object = new Group();
  private readonly pools: Record<DebrisKind, Pool>;
  private readonly list: Pool[];
  private readonly matrix = new Matrix4();
  private readonly quat = new Quaternion();
  private readonly euler = new Euler();
  private readonly position = new Vector3();
  private readonly scale = new Vector3();
  private readonly sparkleColour = new Color();
  private readonly eye = new Vector3();

  constructor(private readonly world: World, tier: Tier, private readonly sprites: Sprites, private readonly rand: () => number) {
    const caps = CAPS[tier];
    const amber = new Color('#FF9A2E');
    this.pools = {
      leaf: new Pool('leaf', leafGeometry(), debrisMaterial('leaf', amber, 0, 0.35), caps.leaf),
      chip: new Pool('chip', chipGeometry(), debrisMaterial('chip', amber, 1, 0.3), caps.chip),
      stone: new Pool('stone', lumpyGeometry(1, 0.12, 1.3), debrisMaterial('stone', amber, 1, 0.3), caps.stone),
      crystal: new Pool('crystal', shardGeometry(), debrisMaterial('crystal', amber, 0, 0.6), caps.crystal),
      fluff: new Pool('fluff', lumpyGeometry(1, 0.08, 4.1), debrisMaterial('fluff', amber, 0, 0.55), caps.fluff),
    };
    this.list = DEBRIS_KINDS.map(kind => this.pools[kind]);
    for (const pool of this.list) this.object.add(pool.mesh);
    this.object.name = 'fxDebris';
  }

  /** aspect narrows leaves into grass blades (0.25) or flattens fluff; glow is the starting emissive. */
  spawn(
    kind: DebrisKind, x: number, y: number, z: number, vx: number, vy: number, vz: number,
    size: number, colour: Color, life: number, glow = 0, aspect = 1,
  ): number {
    const pool = this.pools[kind];
    const i = pool.slot();
    const s = pool.state;
    const o = i * STRIDE;
    const rand = this.rand;
    s[o + D.px] = x; s[o + D.py] = y; s[o + D.pz] = z;
    s[o + D.vx] = vx; s[o + D.vy] = vy; s[o + D.vz] = vz;
    s[o + D.rx] = rand() * 6.283; s[o + D.ry] = rand() * 6.283; s[o + D.rz] = rand() * 6.283;
    const spin = kind === 'crystal' ? 18 : kind === 'chip' ? 15 : kind === 'stone' ? 7 : kind === 'leaf' ? 5 : 1.5;
    s[o + D.wx] = (rand() - 0.5) * 2 * spin; s[o + D.wy] = (rand() - 0.5) * 2 * spin; s[o + D.wz] = (rand() - 0.5) * 2 * spin;
    s[o + D.size] = size; s[o + D.aspect] = aspect;
    s[o + D.age] = 0; s[o + D.life] = life;
    s[o + D.bounces] = 0; s[o + D.glow] = glow;
    s[o + D.r] = colour.r; s[o + D.g] = colour.g; s[o + D.b] = colour.b;
    s[o + D.phase] = rand() * 6.283;
    s[o + D.ball] = 0;
    s[o + D.squash] = 0;
    pool.setVisual(i, colour, glow);
    return i;
  }

  /** A little fluff ball with a surprised face that bounces away: spawn() as fluff, then flagged. */
  spawnBall(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, colour: Color, life: number): void {
    const pool = this.pools.fluff;
    const i = this.spawn('fluff', x, y, z, vx, vy, vz, size, colour, life);
    const o = i * STRIDE;
    const s = pool.state;
    s[o + D.ball] = 1;
    s[o + D.rx] = 0; s[o + D.rz] = 0;
    s[o + D.wx] = 0; s[o + D.wy] = (this.rand() - 0.5) * 3; s[o + D.wz] = 0;
    pool.setGlow(i, -1);
  }

  step(dt: number): void {
    for (let p = 0; p < this.list.length; p += 1) this.stepPool(this.list[p]!, dt);
  }

  /** eye: the camera position, which the little fluff balls turn to face. */
  write(time: number, eye: Vector3): void {
    this.eye.copy(eye);
    for (let p = 0; p < this.list.length; p += 1) this.writePool(this.list[p]!, time);
  }

  private stepPool(pool: Pool, dt: number): void {
    const s = pool.state;
    const kind = pool.kind;
    const world = this.world;
    const floorY = world.cloudY - 6;
    let i = 0;
    while (i < pool.count) {
      const o = i * STRIDE;
      const age = s[o + D.age]! + dt;
      if (age >= s[o + D.life]! || s[o + D.py]! < floorY) {
        pool.kill(i);
        continue;
      }
      s[o + D.age] = age;
      const ball = s[o + D.ball]! > 0;
      const phys = ball ? BALL : PHYSICS[kind];
      const drag = Math.exp(-phys.drag * dt);
      let vx = s[o + D.vx]! * drag;
      let vy = s[o + D.vy]!;
      let vz = s[o + D.vz]! * drag;
      if (kind === 'leaf') {
        // Flutter: rocking side to side and drifting down slowly once the throw is spent.
        const ph = s[o + D.phase]!;
        const sway = Math.sin(age * 7 + ph) * 3.2 * dt;
        vx += Math.cos(ph) * sway;
        vz += Math.sin(ph) * sway;
        vy = vy * drag - phys.gravity * dt;
        if (vy < -1.9) vy = -1.9 + (vy + 1.9) * Math.exp(-6 * dt);
      } else if (kind === 'fluff' && !ball) {
        vy = vy * drag - phys.gravity * dt;
      } else {
        vy = vy * Math.exp(-phys.drag * 0.3 * dt) - phys.gravity * dt;
      }
      let x = s[o + D.px]! + vx * dt;
      let y = s[o + D.py]! + vy * dt;
      let z = s[o + D.pz]! + vz * dt;
      s[o + D.squash]! *= Math.exp(-9 * dt);
      if (kind !== 'fluff' || ball) {
        const ground = world.groundHeight(x, s[o + D.py]! + 0.3, z);
        const rest = ground + s[o + D.size]! * (kind === 'leaf' ? 0.08 : ball ? 0.45 : 0.3);
        if (ground > -Infinity && y < rest && vy < 0) {
          y = rest;
          if (ball && s[o + D.bounces]! < BALL_BOUNCES && vy < -1.5) {
            s[o + D.squash] = Math.min(0.45, -vy * 0.05);
            vy = -vy * phys.restitution;
            vx *= phys.friction;
            vz *= phys.friction;
            s[o + D.bounces]! += 1;
          } else if (ball) {
            vy = 0;
            const k = Math.exp(-8 * dt);
            vx *= k; vz *= k;
          } else if (s[o + D.bounces]! < 1 && vy < -2) {
            vy = -vy * phys.restitution;
            vx *= phys.friction;
            vz *= phys.friction;
            s[o + D.bounces] = 1;
            s[o + D.wx]! *= 0.5; s[o + D.wz]! *= 0.5;
          } else {
            vy = 0;
            const k = Math.exp(-10 * dt);
            vx *= k; vz *= k;
            s[o + D.wx]! *= k; s[o + D.wy]! *= k; s[o + D.wz]! *= k;
            s[o + D.bounces] = 2;
          }
        }
      }
      s[o + D.px] = x; s[o + D.py] = y; s[o + D.pz] = z;
      s[o + D.vx] = vx; s[o + D.vy] = vy; s[o + D.vz] = vz;
      s[o + D.rx]! += s[o + D.wx]! * dt;
      s[o + D.ry]! += s[o + D.wy]! * dt;
      s[o + D.rz]! += s[o + D.wz]! * dt;
      if (kind === 'stone' || kind === 'chip') s[o + D.glow]! *= Math.exp(-2.2 * dt);
      if (kind === 'crystal' && this.rand() < dt * 9) this.sparkle(x, y, z, s[o + D.r]!, s[o + D.g]!, s[o + D.b]!);
      if (kind === 'leaf' && s[o + D.bounces]! < 2) {
        // Leaves rock about their length as they fall.
        s[o + D.rz] = Math.sin(age * 6 + s[o + D.phase]!) * 0.9;
      }
      i += 1;
    }
  }

  private sparkle(x: number, y: number, z: number, r: number, g: number, b: number): void {
    const c = this.sparkleColour.setRGB(r, g, b).lerp(SPARKLE, 0.6);
    const sp = this.sprites.begin(SHAPE.twinkle, c, 0.95, 1);
    sp.size0 = 0.32 + this.rand() * 0.2;
    sp.size1 = 0.05;
    sp.life = 0.28;
    sp.rot = this.rand() * 0.8;
    sp.fadeOut = 0.6;
    this.sprites.emit(x + (this.rand() - 0.5) * 0.3, y + (this.rand() - 0.5) * 0.3, z + (this.rand() - 0.5) * 0.3, 0, 0.6, 0);
  }

  private writePool(pool: Pool, time: number): void {
    const s = pool.state;
    const n = pool.count;
    const mesh = pool.mesh;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const glows = pool.glow.array as Float32Array;
    const kind = pool.kind;
    const dynamicGlow = kind === 'stone' || kind === 'chip';
    for (let i = 0; i < n; i += 1) {
      const o = i * STRIDE;
      const t = s[o + D.age]! / s[o + D.life]!;
      // Pop in over 40 ms, hold, then shrink away over the last 40% of life.
      const pop = Math.min(1, s[o + D.age]! / 0.04);
      let k = (0.55 + 0.45 * pop) * (1 - smooth(0.6, 1, t));
      const ball = s[o + D.ball]! > 0;
      if (kind === 'fluff' && !ball) k *= 0.75 + 0.6 * smooth(0, 0.5, t);
      const size = s[o + D.size]! * k;
      const aspect = s[o + D.aspect]!;
      if (ball) {
        // Face the camera, wobbling a little, so the surprised face is always seen.
        const yaw = Math.atan2(this.eye.x - s[o + D.px]!, this.eye.z - s[o + D.pz]!);
        this.euler.set(0.15 * Math.sin(time * 11 + s[o + D.phase]!), yaw + 0.25 * Math.sin(time * 7 + s[o + D.phase]!), 0);
      } else this.euler.set(s[o + D.rx]!, s[o + D.ry]!, s[o + D.rz]!);
      this.quat.setFromEuler(this.euler);
      this.position.set(s[o + D.px]!, s[o + D.py]!, s[o + D.pz]!);
      if (kind === 'leaf') this.scale.set(size * aspect, size, size);
      else if (ball) {
        const q = s[o + D.squash]!;
        this.scale.set(size * (1 + q * 0.6), size * (1 - q), size * (1 + q * 0.6));
      } else if (kind === 'fluff') this.scale.set(size, size * (0.9 + 0.08 * Math.sin(time * 9 + s[o + D.phase]!)), size);
      else this.scale.set(size, size * aspect, size);
      this.matrix.compose(this.position, this.quat, this.scale);
      this.matrix.toArray(matrices, i * 16);
      if (dynamicGlow) glows[i] = s[o + D.glow]!;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    pool.uploadVisuals(dynamicGlow);
    if (n === 0) return;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, n * 16);
    mesh.instanceMatrix.needsUpdate = true;
  }

  /** Live pieces across every pool. */
  get live(): number {
    let n = 0;
    for (let p = 0; p < this.list.length; p += 1) n += this.list[p]!.count;
    return n;
  }
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
