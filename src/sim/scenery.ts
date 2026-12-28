import type { BouncePad, Island, SceneryTree } from './types';

/**
 * Scenery trees: [silhouette, x, z, scale, yaw]. Placed once for the island, clear of paths, targets,
 * updrafts, mushrooms and floater trails, then fixed here so that play and rendering share them.
 */
const TREES: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [2, 127.22, 12.76, 0.999, 2.404], [1, 94.44, 60.86, 0.803, 2.702], [1, -104.43, 73.08, 1.239, 2.877],
  [2, 10.52, -51.44, 1.011, 4.101], [2, -130, 45.64, 1.078, 2.053], [1, 85.7, -74.32, 1.157, 3.796],
  [2, 34.79, -99.35, 1.201, 4.43], [2, 12.97, -119.52, 0.862, 5.337], [1, -100.07, 92.85, 1.016, 4.37],
  [2, -88.52, -77.6, 0.918, 2.279], [1, -88.27, 83.65, 0.968, 0.198], [2, -127.84, 18.34, 0.876, 5.483],
  [0, -51.54, -6.44, 0.987, 6.064], [2, -64.85, 49.77, 1.144, 5.635], [2, 84.3, 57.89, 1.245, 4.359],
  [2, -93.7, 65.24, 1.222, 3.679], [1, 69.06, 1.28, 1.091, 1.048], [2, -122.2, 47.28, 0.863, 1.552],
  [1, 13.06, -93.93, 1.172, 1.278], [2, 115.62, -45.82, 1.193, 4.059], [1, 69.62, 37.08, 0.813, 0.575],
  [2, -128, -5.54, 0.805, 2.177], [2, 103.7, 71.4, 1.015, 4.039], [2, 55.66, -33.29, 1.18, 2],
  [2, -13.27, -120.53, 0.832, 0.884], [0, -6.3, -114.78, 0.931, 3.8], [2, 103.28, 91.31, 0.923, 2.889],
  [2, -73.19, -98.56, 1.14, 0.826], [1, -111.67, -1.63, 1.181, 5.123], [0, -113.22, -16.47, 0.89, 5.163],
  [1, 103.51, -20.95, 0.869, 3.733], [1, 117.97, 40.26, 1.111, 2.513], [2, 5.97, -52.75, 0.84, 3.372],
  [1, 105.75, -1.16, 0.942, 5.248], [2, 123.6, -59.25, 1.119, 1.116], [0, -69.81, -63.53, 1.105, 0.576],
  [2, -1.21, -130.73, 1.119, 1.632], [2, -120.25, 12.78, 0.858, 1.567], [2, 92.29, -70.13, 0.816, 4.601],
  [1, 69, 82.25, 1.003, 3.807], [0, 60.9, 1.61, 0.816, 3.969], [2, 126.39, -10.5, 1.199, 5.432],
  [2, 9.27, -46.38, 1.056, 0.748], [0, -81.4, -14.09, 1.158, 6.153], [0, -30.95, -52.85, 0.91, 5.201],
  [2, 131.69, 27.23, 0.961, 4.211], [2, -84.1, -89.06, 0.996, 6.054], [1, 20.78, -98.43, 0.826, 2.134],
  [2, 130.63, 35.67, 0.87, 4.926], [0, 63.91, -6.69, 0.926, 3.322], [0, 110.77, 70.8, 1.026, 5.267],
  [2, 73.48, -103.9, 0.983, 2.38], [1, -116.56, 41.97, 1.073, 4.204], [1, 48.46, 54.32, 0.879, 3.275],
  [2, -139.03, -19.33, 0.893, 4.25], [2, -67.48, -12.93, 0.957, 1.566], [1, -70.84, -119.38, 1.147, 5.201],
  [0, 79.18, 10.41, 1.13, 1.895], [0, 89.53, 49.9, 1.232, 4.056], [0, 79.71, -2.8, 0.858, 0.238],
  [2, -115.08, 69.41, 1.247, 3.146], [0, 101.69, -52.65, 0.955, 2.728], [2, 59.47, -117.11, 1.085, 5.14],
  [2, -118.3, -58.17, 0.832, 2.443], [2, 110.37, 43.12, 0.949, 5.779], [2, -106.36, -62.06, 0.83, 4.063],
  [2, 134.45, 9.48, 1.192, 1.351], [1, -28.65, -42.29, 1.234, 5.391], [2, 75.62, -87.05, 0.984, 1.636],
  [2, -71.48, -89.45, 0.859, 4.414], [2, -133.79, 16.62, 1.045, 1.915], [1, -105.26, -53.15, 0.882, 3.702],
  [1, 13.57, -107.4, 1.147, 5.933], [0, 39.57, 46.32, 0.999, 5.303], [0, -42.67, -39.16, 0.976, 1.307],
  [1, 115.35, 17.48, 1.016, 2.917], [2, 2.54, -136.34, 1, 5.546], [0, 97.86, -94.93, 1.124, 1.401],
  [0, 107.17, 10.28, 0.939, 4.905], [2, 43.65, -116.36, 0.892, 0.588], [1, -107.94, -75.68, 0.903, 1.967],
  [1, 119.54, 7.55, 1.181, 3.988], [2, 129.39, 0.08, 1.141, 0.561], [2, 63.35, -108.94, 1.206, 3.453],
  [0, 116.22, -2.4, 1.24, 6.223], [2, 96.06, -85.31, 0.852, 2.964], [2, 55.95, -41.06, 0.859, 3.398],
  [0, -91.71, 105.51, 0.859, 0.788], [2, 107.07, -64.45, 1.165, 4.678], [0, -58.81, -46, 0.834, 0.256],
  [1, 17.99, -58.7, 1.177, 3.808], [2, -131.39, 32.01, 1.102, 2.401], [1, -105.86, -32.59, 1.191, 5.091],
  [1, 66.74, 10.59, 0.92, 5.918], [1, 83.33, 85.01, 1.089, 1.908], [0, 52.62, -0.53, 0.898, 6.012],
  [2, 78.49, -100.09, 1.185, 4.957], [2, -98.26, 59.01, 1.022, 3.882], [1, -59.93, -11.02, 1.199, 4.643],
  [2, 82.28, -92.72, 1.072, 4.432], [2, -75.54, -85.5, 0.826, 1.456], [1, 56.23, 54.87, 0.889, 1.832],
  [0, -63.22, -55.56, 0.829, 1.682], [2, 1.43, -124.32, 1.054, 0.515], [2, 51.55, -107.41, 0.934, 4.311],
  [1, -94.65, -59.9, 1.237, 2.799], [1, -74.23, 60.53, 0.878, 0.254], [2, -6.27, -137.3, 1.179, 4.063],
  [2, -52.27, 28.27, 0.824, 1.881], [1, -96.99, -99.82, 1.062, 4.551], [2, 79.32, -109.8, 1.069, 0.772],
  [0, -128.81, 9.78, 1.189, 2.348], [2, 27.82, -109.7, 1.006, 4.13], [2, -113.4, -37.28, 0.893, 4.171],
  [2, 129.69, 8.09, 0.832, 5.225], [2, -93.6, 78.54, 1.15, 2.652], [2, 137.5, -26.53, 1.188, 3.843],
  [2, -120.2, 6.86, 0.935, 5.095], [0, -2.55, -52.02, 1.166, 1.76], [2, -114.76, -54.9, 1.077, 3.357],
  [1, -73.89, -109.62, 1.113, 3.57], [2, 75.97, 99.99, 1.151, 5.579], [1, 23.06, -77.42, 1.164, 4.999],
  [0, -49.39, -56.24, 0.812, 1.233], [0, 76.03, 45.94, 0.971, 4.551], [0, 125.1, 53.43, 1.181, 3.26],
  [2, 56.87, -101.98, 1.027, 0.949], [2, 95.47, 92.72, 1.097, 3.441], [2, 61.95, -101, 0.82, 1.8],
  [2, -9.8, -125.47, 1.212, 2.39], [2, 86.87, -100.67, 0.996, 5.164], [2, 34.82, -119.99, 0.955, 3.93],
  [2, 102.58, 95.83, 0.84, 5.623], [0, -91.9, -39.5, 1.24, 1.105], [2, -59.55, 48.57, 0.99, 2.648],
  [2, -104.66, 57.51, 1.023, 2.327], [2, 2.17, -118.28, 0.945, 5.652], [2, -124.63, -40.19, 0.944, 3.223],
  [2, 0.08, -62.22, 1.086, 1.068], [1, -107.83, 8.64, 1.124, 2.585], [0, -125.5, 28.89, 0.844, 1.959],
  [2, -118.42, -22.92, 0.977, 3.645], [1, -135.98, -27.47, 0.925, 4.045], [2, -124.15, 40.4, 1.128, 0.782],
  [0, 56.52, -83.44, 1.14, 5.813], [2, -123.24, 0.63, 0.861, 0.76], [2, -95.88, 85.17, 1.077, 1.082],
  [2, -14.53, -50.86, 1.012, 5.014], [2, -111.13, 78.11, 0.911, 0.258], [2, 127.43, -54.46, 1.171, 3.539],
];

/** Height of each silhouette at scale 1, metres. The renderer's shapes match. */
export const TREE_HEIGHTS = [16, 12, 7] as const;

function clampAlong(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function createSceneryTrees(
  terrainHeight: (x: number, z: number) => number,
  bouncePads: readonly BouncePad[] = [],
  islands: readonly Island[] = [],
): SceneryTree[] {
  const trees = TREES.map(([shape, x, z, scale, yaw], id) => {
    const height = TREE_HEIGHTS[shape as 0 | 1 | 2];
    const y = terrainHeight(x, z);
    const trunkHeight = Math.min(5.5, height * scale * 0.5);
    return {
      id, shape, x, y, z, scale, yaw,
      trunkRadius: 0.5 * (height / 14) * scale + 0.1,
      // Above this the trunk leans away from its base, so only the lower part is solid.
      trunkHeight,
      branch: { y: y + trunkHeight - 0.15, dirX: 1, dirZ: 0, length: Math.max(2.8, 3.4 * scale) },
    };
  });

  // Last by contract. Its long branch reaches the start without placing a trunk in the puffball ring.
  const homeY = terrainHeight(4.4, 1.5);
  trees.push({
    id: trees.length, shape: 0, x: 4.4, y: homeY, z: 1.5, scale: 1, yaw: Math.PI,
    trunkRadius: 0.5 * (TREE_HEIGHTS[0] / 14) + 0.1,
    trunkHeight: 5.5,
    branch: { y: homeY + 5.35, dirX: -1, dirZ: 0, length: 7 },
  });

  const scoreDirection = (tree: SceneryTree, dirX: number, dirZ: number): number => {
    let score = Infinity;
    const start = Math.max(0.9, tree.trunkRadius + 0.47);
    const end = tree.branch.length - 0.35;
    const bodyY = tree.branch.y - 1.35;
    for (let along = start; along <= end; along += 0.35) {
      const x = tree.x + dirX * along;
      const z = tree.z + dirZ * along;
      score = Math.min(score, bodyY - terrainHeight(x, z));
      for (const island of islands) {
        const radial = Math.hypot(x - island.x, z - island.z);
        if (radial >= island.radius + 0.47) continue;
        const q = Math.min(radial, island.radius) / island.radius;
        const shape = 1 - q * q;
        const top = island.y + 0.6 * shape;
        const underside = island.y - island.depth * shape;
        if (bodyY < top && bodyY + 1.4 > underside) score = Math.min(score, radial - island.radius - 0.47);
      }
    }
    // Trunks and stems are vertical, so their closest point on this straight branch is analytic.
    for (const other of trees) {
      if (other.id === tree.id || bodyY >= other.y + other.trunkHeight || bodyY + 1.4 <= other.y) continue;
      const projection = clampAlong((other.x - tree.x) * dirX + (other.z - tree.z) * dirZ, start, end);
      const x = tree.x + dirX * projection;
      const z = tree.z + dirZ * projection;
      score = Math.min(score, Math.hypot(x - other.x, z - other.z) - other.trunkRadius - 0.47);
    }
    for (const pad of bouncePads) {
      const base = terrainHeight(pad.pos.x, pad.pos.z);
      if (bodyY >= pad.pos.y + 0.2 || bodyY + 1.4 <= base) continue;
      const projection = clampAlong((pad.pos.x - tree.x) * dirX + (pad.pos.z - tree.z) * dirZ, start, end);
      const x = tree.x + dirX * projection;
      const z = tree.z + dirZ * projection;
      score = Math.min(score, Math.hypot(x - pad.pos.x, z - pad.pos.z) - pad.radius - 0.47);
    }
    return score;
  };

  // The home branch is prescribed. Every other tree chooses the clearest of sixteen headings.
  for (let index = 0; index < trees.length - 1; index += 1) {
    const tree = trees[index]!;
    let bestScore = -Infinity;
    let bestAngle = tree.yaw;
    for (let candidate = 0; candidate < 16; candidate += 1) {
      const angle = tree.yaw + candidate * Math.PI * 2 / 16;
      const score = scoreDirection(tree, Math.sin(angle), Math.cos(angle));
      if (score > bestScore) {
        bestScore = score;
        bestAngle = angle;
      }
    }
    tree.branch.dirX = Math.sin(bestAngle);
    tree.branch.dirZ = Math.cos(bestAngle);
  }
  return trees;
}
