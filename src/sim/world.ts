import { createCoaster } from './coaster';
import { createSceneryTrees } from './scenery';
import { lerp, makeRng, smoothstep, valueNoise2 } from '../core/math';
import type { BouncePad, Island, Region, TargetDef, TargetKind, Updraft, Vec3, World } from './types';

const ISLANDS: readonly Island[] = [
  { x: 34, y: 40, z: 62, radius: 14, depth: 12 },
  { x: -48, y: 54, z: 58, radius: 12, depth: 11 },
  { x: 6, y: 78, z: 8, radius: 16, depth: 14 },
  { x: 82, y: 46, z: -34, radius: 13, depth: 12 },
];

function gaussian(x: number, z: number, cx: number, cz: number, radius: number): number {
  const dx = x - cx;
  const dz = z - cz;
  const distanceSquared = dx * dx + dz * dz;
  const radiusSquared = radius * radius;
  if (distanceSquared >= radiusSquared * 9) return 0;
  const softEdge = 1 - smoothstep(radiusSquared * 6.25, radiusSquared * 9, distanceSquared);
  return Math.exp(-distanceSquared / radiusSquared) * softEdge;
}

function ridgeRamp(x: number): number {
  const maxSlope = 48 / 78;
  const u = x + 87;
  let rise: number;
  if (u <= 0) return 0;
  if (u < 10) {
    rise = maxSlope * u * u / 20;
  } else if (u < 78) {
    rise = maxSlope * (5 + u - 10);
  } else if (u < 88) {
    const end = u - 78;
    rise = maxSlope * (73 + end - end * end / 20);
  } else {
    rise = 48;
  }
  return rise * (1 - smoothstep(58, 78, x));
}

function islandTop(island: Island, x: number, z: number): number {
  const dx = x - island.x;
  const dz = z - island.z;
  const q2 = (dx * dx + dz * dz) / (island.radius * island.radius);
  return island.y + 0.6 * (1 - q2);
}

function targetSize(kind: TargetKind): { radius: number; height: number } {
  switch (kind) {
    case 'puffball': return { radius: 0.55, height: 1.2 };
    case 'floater': return { radius: 0.6, height: 1.2 };
    case 'crystal': return { radius: 0.7, height: 1.8 };
    case 'tree': return { radius: 1.1, height: 5.5 };
    case 'boulder': return { radius: 1.15, height: 1.8 };
    case 'gong': return { radius: 1.25, height: 3.2 };
  }
}

export function createWorld(seed = 7): World {
  const rng = makeRng(seed);

  const terrainHeight = (x: number, z: number): number => {
    const radius = Math.hypot(x, z);
    const awayFromMeadow = smoothstep(18, 34, radius);
    let height = valueNoise2(x / 45, z / 45, seed) * 3 * awayFromMeadow;

    height -= 8 * gaussian(x, z, -85, 25, 23) * awayFromMeadow;
    height -= 2.6 * gaussian(x, z, -25, -85, 30) * awayFromMeadow;
    height += 7.5 * gaussian(x, z, 70, 6, 22) * awayFromMeadow;
    height += 5.5 * gaussian(x, z, 91, 31, 18) * awayFromMeadow;
    height += 4.5 * gaussian(x, z, 58, 42, 20) * awayFromMeadow;
    height += 3.8 * gaussian(x, z, 92, -18, 17) * awayFromMeadow;

    const ridgeZ = smoothstep(89, 112, z) * (1 - smoothstep(126, 145, z));
    height = lerp(height, ridgeRamp(x), ridgeZ);

    const coast = smoothstep(146, 160, radius);
    return lerp(height, -24, coast);
  };

  const bouncePads: BouncePad[] = [];
  const grovePads = [
    [-48, -84, 2.2, 24], [-38, -101, 2.5, 26], [-24, -73, 2.8, 27],
    [-12, -94, 3.1, 30], [-2, -77, 2.4, 25], [-30, -116, 3.4, 29],
    [-54, -108, 2.7, 28],
  ] as const;
  for (let i = 0; i < grovePads.length; i += 1) {
    const [x, z, radius, launch] = grovePads[i]!;
    const capHeight = 2 + (i % 4);
    bouncePads.push({ pos: { x, y: terrainHeight(x, z) + capHeight, z }, radius, launch });
  }
  bouncePads.push({ pos: { x: -14, y: terrainHeight(-14, -10) + 2.6, z: -10 }, radius: 2.4, launch: 25 });

  const updrafts: Updraft[] = [];
  for (const island of ISLANDS) {
    const length = Math.hypot(island.x, island.z);
    const x = island.x - island.x / length * (island.radius + 6);
    const z = island.z - island.z / length * (island.radius + 6);
    updrafts.push({ x, z, radius: 4, baseY: terrainHeight(x, z), topY: island.y + 9.6 });
  }
  updrafts.push({ x: 0, z: 30, radius: 4, baseY: terrainHeight(0, 30), topY: 34 });

  const worldBase = {
    seed,
    radius: 160,
    cloudY: -18,
    spawn: { pos: { x: 0, y: terrainHeight(0, 0), z: 0 }, yaw: 0 },
    islands: ISLANDS,
    updrafts,
    bouncePads,
    terrainHeight,
    terrainNormal(x: number, z: number, out: Vec3): Vec3 {
      const epsilon = 0.2;
      const dx = terrainHeight(x - epsilon, z) - terrainHeight(x + epsilon, z);
      const dz = terrainHeight(x, z - epsilon) - terrainHeight(x, z + epsilon);
      const inverseLength = 1 / Math.hypot(dx, epsilon * 2, dz);
      out.x = dx * inverseLength;
      out.y = epsilon * 2 * inverseLength;
      out.z = dz * inverseLength;
      return out;
    },
    groundHeight(x: number, y: number, z: number): number {
      let result = -Infinity;
      if (x * x + z * z <= 160 * 160) {
        const terrain = terrainHeight(x, z);
        if (terrain <= y + 0.35) result = terrain;
      }
      for (const island of ISLANDS) {
        const dx = x - island.x;
        const dz = z - island.z;
        if (dx * dx + dz * dz <= island.radius * island.radius) {
          const top = islandTop(island, x, z);
          if (top <= y + 0.35 && top > result) result = top;
        }
      }
      return result;
    },
    region(x: number, z: number): Region {
      const radial = Math.hypot(x, z);
      if (radial > 125) return 'shore';
      if (z > 82 && x > -95) return 'ridge';
      if (Math.hypot(x + 85, z - 25) < 38) return 'gully';
      if (Math.hypot(x + 25, z + 85) < 42) return 'grove';
      if (Math.hypot(x - 75, z - 15) < 52) return 'jungle';
      return 'meadow';
    },
  };

  const reserved: Array<{ x: number; z: number; radius: number }> = bouncePads.map(pad => ({
    x: pad.pos.x, z: pad.pos.z, radius: pad.radius + 0.1,
  }));
  const gongPlaces = [
    { x: 0, z: 44 }, { x: 98, z: 34 }, { x: -104, z: 40 },
    { x: ISLANDS[2]!.x, z: ISLANDS[2]!.z }, { x: 2, z: 118 },
  ];
  for (const gong of gongPlaces) reserved.push({ ...gong, radius: 1.6 });

  const targets: TargetDef[] = [];
  let nextId = 0;

  const clearAt = (x: number, y: number, z: number, minimum = 1.65): boolean => {
    for (const target of targets) {
      if (Math.hypot(x - target.pos.x, y - target.pos.y, z - target.pos.z) < minimum) return false;
    }
    for (const spot of reserved) {
      if (Math.hypot(x - spot.x, z - spot.z) < spot.radius) return false;
    }
    return true;
  };

  const add = (kind: TargetKind, x: number, y: number, z: number, gongIndex = -1): boolean => {
    if (!clearAt(x, y, z)) return false;
    const size = targetSize(kind);
    targets.push({
      id: nextId++, kind, pos: { x, y, z }, radius: size.radius, height: size.height,
      scale: 0.88 + rng() * 0.24, yaw: rng() * Math.PI * 2, gongIndex,
    });
    return true;
  };

  for (let i = 0; i < 8; i += 1) {
    const angle = i / 8 * Math.PI * 2;
    add('puffball', Math.sin(angle) * 5, 0, Math.cos(angle) * 5);
  }

  const clusterCentres = [
    [15, 8], [-18, 18], [27, -8], [-34, 2], [8, 31], [-25, -28],
    [116, 70], [-125, 55], [103, -88], [-92, -105], [42, -128], [-118, -62],
  ] as const;
  for (const [cx, cz] of clusterCentres) {
    let placed = 0;
    for (let attempt = 0; placed < 5 && attempt < 300; attempt += 1) {
      const angle = rng() * Math.PI * 2;
      const distance = 1.8 + rng() * 4.8;
      const x = cx + Math.cos(angle) * distance;
      const z = cz + Math.sin(angle) * distance;
      if (add('puffball', x, terrainHeight(x, z), z)) placed += 1;
    }
  }

  const placeGroundGroup = (
    kind: TargetKind,
    count: number,
    candidate: () => { x: number; z: number },
  ): void => {
    let placed = 0;
    for (let attempt = 0; placed < count && attempt < count * 1000; attempt += 1) {
      const point = candidate();
      if (Math.hypot(point.x, point.z) >= 144) continue;
      if (add(kind, point.x, terrainHeight(point.x, point.z), point.z, -1)) placed += 1;
    }
    if (placed !== count) throw new Error(`Could not place ${kind} targets`);
  };

  placeGroundGroup('tree', 46, () => ({ x: 35 + rng() * 78, z: -42 + rng() * 105 }));
  placeGroundGroup('crystal', 20, () => ({ x: -119 + rng() * 69, z: -12 + rng() * 73 }));
  for (let i = 0; i < 10; i += 1) {
    const island = ISLANDS[i % ISLANDS.length]!;
    let placed = false;
    for (let attempt = 0; !placed && attempt < 100; attempt += 1) {
      const angle = rng() * Math.PI * 2;
      const distance = 2.5 + rng() * (island.radius - 4);
      const x = island.x + Math.cos(angle) * distance;
      const z = island.z + Math.sin(angle) * distance;
      placed = add('crystal', x, islandTop(island, x, z), z);
    }
  }
  placeGroundGroup('boulder', 22, () => {
    const group = Math.floor(rng() * 3);
    if (group === 0) return { x: -65 + rng() * 115, z: 100 + rng() * 35 };
    if (group === 1) return { x: -120 + rng() * 75, z: -8 + rng() * 70 };
    const angle = rng() * Math.PI * 2;
    const distance = 112 + rng() * 27;
    return { x: Math.cos(angle) * distance, z: Math.sin(angle) * distance };
  });

  for (let i = 0; i < gongPlaces.length; i += 1) {
    const point = gongPlaces[i]!;
    let y: number;
    if (i === 3) y = islandTop(ISLANDS[2]!, point.x, point.z);
    else y = terrainHeight(point.x, point.z);
    const size = targetSize('gong');
    targets.push({
      id: nextId++, kind: 'gong', pos: { x: point.x, y, z: point.z }, radius: size.radius,
      height: size.height, scale: 1, yaw: i * 0.7, gongIndex: i,
    });
  }

  const addArc = (from: Vec3, to: Vec3, count: number, arch: number): void => {
    for (let i = 1; i <= count; i += 1) {
      const t = i / (count + 1);
      const x = lerp(from.x, to.x, t);
      const z = lerp(from.z, to.z, t);
      let y = lerp(from.y, to.y, t) + Math.sin(t * Math.PI) * arch;
      while (!add('floater', x, y, z) && y < 140) y += 1.7;
    }
  };
  const ridgeTop: Vec3 = { x: 3, y: terrainHeight(3, 118) + 5, z: 118 };
  const island1: Vec3 = { x: 34, y: 45, z: 62 };
  const island2: Vec3 = { x: -48, y: 59, z: 58 };
  const island3: Vec3 = { x: 6, y: 84, z: 8 };
  addArc(ridgeTop, island1, 9, 9);
  addArc(ridgeTop, island2, 9, 12);
  addArc(island1, island3, 8, 13);
  addArc({ x: 0, y: 31, z: 30 }, island1, 8, 8);

  const trees = createSceneryTrees(terrainHeight, bouncePads, ISLANDS);
  return { ...worldBase, targets, trees, homeTree: trees.length - 1, coaster: createCoaster() };
}
