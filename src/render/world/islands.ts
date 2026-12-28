import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  DoubleSide,
  Group,
  Mesh,
  MeshLambertMaterial,
  TubeGeometry,
  Vector3,
  type IUniform,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, makeRng, valueNoise2 } from '../../core/math';
import type { Island, World } from '../../sim/types';
import type { FrameContext, Tier, View } from '../view';
import { glsl, patchMaterial } from './palette';
import { GLSL_ROCK, type Occluder } from './terrain';
import { buildWaterfall, type WaterfallView } from './water';

/**
 * A floating island in its own space: grassy dome on top (the same surface the simulation uses),
 * a mossy lip at the rim, then a lumpy tapering rock underside. Attribute `part`: 0 grass, 1 rock.
 */
export function islandGeometry(radius: number, depth: number, seed: number, segments: number, rings: number, dome = 0.6): BufferGeometry {
  const profile: Array<{ r: number; y: number; part: number }> = [];
  const topRings = Math.max(4, Math.round(rings * 0.4));
  for (let i = 0; i <= topRings; i += 1) {
    const q = i / topRings;
    profile.push({ r: q * radius, y: dome * (1 - q * q), part: 0 });
  }
  const lip = Math.min(1, dome / 0.6);
  profile.push({ r: radius * 1.035, y: -0.25 * lip, part: 0.5 });
  profile.push({ r: radius * 1.03, y: -0.75 * lip, part: 1 });
  const under = Math.max(5, rings - topRings - 2);
  for (let i = 1; i <= under; i += 1) {
    const t = i / under;
    const r = radius * 1.0 * Math.pow(1 - t, 0.75) * (1 - 0.06 * Math.sin(t * 9));
    profile.push({ r: Math.max(r, 0.02 * radius), y: -0.75 * lip - (depth - 0.75 * lip) * Math.pow(t, 1.1), part: 1 });
  }
  const columns = segments + 1;
  const count = profile.length * columns;
  const position = new Float32Array(count * 3);
  const part = new Float32Array(count);
  const index: number[] = [];
  for (let j = 0; j < profile.length; j += 1) {
    const p = profile[j]!;
    for (let i = 0; i < columns; i += 1) {
      const a = (i % segments) / segments * Math.PI * 2;
      let r = p.r;
      let y = p.y;
      if (p.part > 0) {
        const t = clamp((-y - 0.75 * lip) / depth, 0, 1);
        const lump = valueNoise2(Math.cos(a) * 2.2 + seed, Math.sin(a) * 2.2 + y * 0.35, 77) * 0.16
          + valueNoise2(Math.cos(a) * 6 + seed, Math.sin(a) * 6 + y * 0.8, 78) * 0.07;
        r *= 1 + lump * (0.4 + t);
        // Hanging lobes so the underside is not a perfect cone.
        y -= Math.max(0, valueNoise2(Math.cos(a) * 1.6 + seed * 2, Math.sin(a) * 1.6, 79)) * depth * 0.35 * t;
      } else if (p.r > 0.5 * radius) {
        y += valueNoise2(Math.cos(a) * 3 + seed, Math.sin(a) * 3, 80) * 0.08;
      }
      const k = j * columns + i;
      position[k * 3] = Math.cos(a) * r;
      position[k * 3 + 1] = y;
      position[k * 3 + 2] = Math.sin(a) * r;
      part[k] = p.part;
    }
  }
  for (let j = 0; j < profile.length - 1; j += 1) {
    for (let i = 0; i < segments; i += 1) {
      const a = j * columns + i;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      index.push(a, b, c, b, d, c);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('part', new BufferAttribute(part, 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  // The seam column shares positions but not normals; average them so no line shows.
  const normal = geometry.getAttribute('normal') as BufferAttribute;
  for (let j = 0; j < profile.length; j += 1) {
    const a = j * columns;
    const b = a + segments;
    const nx = normal.getX(a) + normal.getX(b);
    const ny = normal.getY(a) + normal.getY(b);
    const nz = normal.getZ(a) + normal.getZ(b);
    const l = Math.hypot(nx, ny, nz) || 1;
    normal.setXYZ(a, nx / l, ny / l, nz / l);
    normal.setXYZ(b, nx / l, ny / l, nz / l);
  }
  return geometry;
}

export function islandMaterial(key: string, fogScale = 1): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key,
    fogScale,
    vertexPars: 'attribute float part; varying float vPart; varying vec3 vLocal; varying float vUp;',
    vertexEnd: 'vPart = part; vLocal = position; vUp = normal.y;',
    fragmentPars: `${GLSL_ROCK}\nvarying float vPart; varying vec3 vLocal; varying float vUp;`,
    colour: /* glsl */`
      float lip; float crease;
      vec3 rock = rockStrata(vWPos, lip, crease);
      float depthT = clamp(-vLocal.y / 14.0, 0.0, 1.0);
      rock = mix(rock, ${glsl('#4A5296')}, depthT * 0.45);
      rock = mix(rock, ${glsl('#3FA070')}, lip * 0.5 * (1.0 - depthT));
      float n = vnoise(vWPos.xz * 0.35);
      vec3 grass = mix(${glsl('#7ED348')}, ${glsl('#A2DA4E')}, n * 0.6);
      grass = mix(${glsl('#3DAA66')}, grass, smoothstep(0.0, 0.5, vLocal.y + 0.25));
      float g = 1.0 - smoothstep(0.25, 0.75, vPart + (n - 0.5) * 0.3);
      diffuseColor.rgb = mix(rock, grass, g);
      wAO = mix(0.7 + 0.3 * crease, 1.0, g);
    `,
    light: /* glsl */`
      // Warm-lilac light thrown up from the sunlit cloud sea onto the undersides.
      float below = clamp(-vUp, 0.0, 1.0);
      reflectedLight.indirectDiffuse += diffuseColor.rgb * mix(${glsl('#B7A4F0')}, ${glsl('#FFD7A8')}, 0.4) * below * 0.55;
    `,
  });
}

function rootGeometry(island: Island, rng: () => number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const count = 9;
  for (let i = 0; i < count; i += 1) {
    const a = rng() * Math.PI * 2;
    const q = 0.25 + rng() * 0.65;
    const startY = -0.75 - (island.depth - 0.75) * Math.pow(1 - q, 1.3) * 0.9;
    const r = island.radius * q;
    const start = new Vector3(Math.cos(a) * r * 0.92, startY, Math.sin(a) * r * 0.92);
    const length = 3 + rng() * 7;
    const points: Vector3[] = [];
    for (let k = 0; k <= 5; k += 1) {
      const t = k / 5;
      points.push(new Vector3(
        start.x + Math.sin(t * 3 + i) * 0.7 * t,
        start.y - length * t,
        start.z + Math.cos(t * 2.4 + i) * 0.7 * t,
      ));
    }
    const tube = new TubeGeometry(new CatmullRomCurve3(points), 8, 0.14 + rng() * 0.12, 5, false);
    // Taper towards the tip.
    const position = tube.getAttribute('position') as BufferAttribute;
    for (let v = 0; v < position.count; v += 1) {
      const ring = Math.floor(v / 6);
      const t = ring / 8;
      const centre = points[0]!.clone().lerp(points[5]!, t);
      const x = position.getX(v);
      const y = position.getY(v);
      const z = position.getZ(v);
      const shrink = 1 - t * 0.85;
      position.setXYZ(v, centre.x + (x - centre.x) * shrink, y, centre.z + (z - centre.z) * shrink);
    }
    tube.deleteAttribute('uv');
    const sway = new Float32Array(position.count);
    for (let v = 0; v < position.count; v += 1) sway[v] = clamp((startY - position.getY(v)) / 10, 0, 1);
    tube.setAttribute('sway', new BufferAttribute(sway, 1));
    parts.push(tube);
  }
  return mergeGeometries(parts)!;
}

function vineGeometry(island: Island, rng: () => number): BufferGeometry {
  const positions: number[] = [];
  const sway: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const count = 14;
  for (let i = 0; i < count; i += 1) {
    const a = rng() * Math.PI * 2;
    const r = island.radius * 1.04;
    const length = 2.5 + rng() * 6;
    const width = 0.5 + rng() * 0.4;
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    const tx = -Math.sin(a) * width * 0.5;
    const tz = Math.cos(a) * width * 0.5;
    const base = positions.length / 3;
    const segments = 6;
    for (let k = 0; k <= segments; k += 1) {
      const t = k / segments;
      const y = -0.3 - length * t;
      const out = 0.25 * Math.sin(t * Math.PI);
      for (const side of [-1, 1]) {
        positions.push(cx + tx * side + Math.cos(a) * out, y, cz + tz * side + Math.sin(a) * out);
        sway.push(t);
        uv.push(side * 0.5 + 0.5, t * length);
      }
    }
    for (let k = 0; k < segments; k += 1) {
      const p = base + k * 2;
      index.push(p, p + 2, p + 1, p + 1, p + 2, p + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('sway', new BufferAttribute(new Float32Array(sway), 1));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** Extra vertex motion for vines that hang from something that moves (the shaken trees). */
export interface VineMotion {
  uniforms: Record<string, IUniform>;
  vertexPars: string;
  /** Runs after the vine's own sway; may change transformed. */
  vertex: string;
}

/** Leafy hanging strands; leaves are cut out in the shader, so there is no texture. */
export function vineMaterial(key: string, motion?: VineMotion): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff', side: DoubleSide }), {
    key,
    uniforms: motion?.uniforms,
    vertexPars: `attribute float sway; varying vec2 vVineUv;\n${motion?.vertexPars ?? ''}`,
    vertex: /* glsl */`
      float swayT = sway * sway;
      transformed.x += sin(uTime * 1.3 + position.y * 0.4 + position.z) * 0.35 * swayT;
      transformed.z += cos(uTime * 1.1 + position.y * 0.3 + position.x) * 0.3 * swayT;
      ${motion?.vertex ?? ''}
    `,
    vertexEnd: 'vVineUv = uv;',
    fragmentPars: 'varying vec2 vVineUv;',
    colour: /* glsl */`
      // Pairs of rounded leaves along a stem.
      float along = vVineUv.y * 2.2;
      float cell = fract(along);
      float id = floor(along);
      float side = vVineUv.x - 0.5;
      float leaf = 1.0 - length(vec2(abs(side) - 0.22, (cell - 0.5) * 0.55)) / 0.26;
      float stem = 1.0 - abs(side) / 0.05;
      if (max(leaf, stem) < 0.0) discard;
      vec3 c = mix(${glsl('#2E9C5E')}, ${glsl('#58C26A')}, hash11(id + floor(vVineUv.x * 2.0) * 7.0) * 0.8);
      c = mix(c, ${glsl('#1F7E6C')}, smoothstep(0.0, 6.0, vVineUv.y) * 0.4);
      diffuseColor.rgb = c * (0.8 + 0.2 * clamp(leaf * 2.0, 0.0, 1.0));
    `,
  });
}

export function rootMaterial(key: string): MeshLambertMaterial {
  return patchMaterial(new MeshLambertMaterial({ color: '#ffffff' }), {
    key,
    vertexPars: 'attribute float sway;',
    vertex: /* glsl */`
      transformed.x += sin(uTime * 0.9 + position.x) * 0.2 * sway * sway;
      transformed.z += cos(uTime * 0.8 + position.z) * 0.2 * sway * sway;
    `,
    colour: `diffuseColor.rgb = mix(${glsl('#7A5E58')}, ${glsl('#5E5C8E')}, 0.5 + 0.5 * sin(vWPos.y * 2.0));`,
  });
}

/** A ribbon of water spilling off the first island's rim, thinning into spray. */
export function islandWaterfallPoints(world: World): Vector3[] {
  const spill = world.islands[0]!;
  const angle = Math.atan2(-spill.z, -spill.x) + 0.9;
  const lip = new Vector3(spill.x + Math.cos(angle) * spill.radius * 1.02, spill.y - 0.1, spill.z + Math.sin(angle) * spill.radius * 1.02);
  const out = new Vector3(Math.cos(angle), 0, Math.sin(angle));
  const fall: Vector3[] = [];
  for (let k = 0; k <= 10; k += 1) {
    const t = k / 10;
    fall.push(new Vector3(lip.x + out.x * (0.6 + 2.2 * Math.sqrt(t)), lip.y - 34 * t, lip.z + out.z * (0.6 + 2.2 * Math.sqrt(t))));
  }
  return fall;
}

export interface IslandsView extends View {
  readonly occluders: Occluder[];
}

export function createIslands(world: World, tier: Tier): IslandsView {
  const object = new Group();
  object.name = 'islands';
  const rock = islandMaterial('world-island');
  const roots = rootMaterial('world-island-roots');
  const vines = vineMaterial('world-island-vines');
  const rng = makeRng(2024);
  const bodies: BufferGeometry[] = [];
  const lowBodies: BufferGeometry[] = [];
  const rootParts: BufferGeometry[] = [];
  const vineParts: BufferGeometry[] = [];
  const occluders: Occluder[] = [];
  world.islands.forEach((island, i) => {
    const body = islandGeometry(island.radius, island.depth, i * 3.7, 44, 22);
    body.translate(island.x, island.y, island.z);
    bodies.push(body);
    lowBodies.push(islandGeometry(island.radius, island.depth, i * 3.7, 30, 14).translate(island.x, island.y, island.z));
    const r = rootGeometry(island, rng);
    r.translate(island.x, island.y, island.z);
    rootParts.push(r);
    const v = vineGeometry(island, rng);
    v.translate(island.x, island.y, island.z);
    vineParts.push(v);
    occluders.push({ x: island.x, y: island.y - island.depth * 0.3, z: island.z, rx: island.radius, ry: island.depth * 0.5, rz: island.radius, density: 0.85 });
  });
  const bodyShapes = { high: mergeGeometries(bodies)!, low: mergeGeometries(lowBodies)! };
  let current = tier;
  const body = new Mesh(bodyShapes[tier], rock);
  body.name = 'island-bodies';
  body.receiveShadow = true;
  const rootMesh = new Mesh(mergeGeometries(rootParts)!, roots);
  rootMesh.name = 'island-roots';
  const vineMesh = new Mesh(mergeGeometries(vineParts)!, vines);
  vineMesh.name = 'island-vines';
  object.add(body, rootMesh, vineMesh);

  const spill = world.islands[0]!;
  const angle = Math.atan2(-spill.z, -spill.x) + 0.9;
  const out = new Vector3(Math.cos(angle), 0, Math.sin(angle));
  const waterfall: WaterfallView = buildWaterfall(islandWaterfallPoints(world), 1.8, 4.5, out, 'island');
  object.add(waterfall.object);

  return {
    object,
    occluders,
    update(frame: FrameContext): void {
      if (frame.tier === current) return;
      current = frame.tier;
      body.geometry = bodyShapes[current];
    },
  };
}
