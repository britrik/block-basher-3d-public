import { clamp } from '../core/math';
import type { PlayerState, Surface, Vec3, World } from './types';

const CELL_SIZE = 12;
const CELL_OFFSET = 64;
const PLAYER_RADIUS = 0.45;
const PLAYER_HEIGHT = 1.4;
const DEG = Math.PI / 180;

/** Mutable query result, reused so movement and combat do not allocate while stepping. */
export interface ClonkQuery {
  found: boolean;
  surface: Surface;
  id: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** Spatial index and narrow-phase queries for tree trunks and mushroom stems. */
export class ScenerySolids {
  private readonly count: number;
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly zs: Float64Array;
  private readonly radii: Float64Array;
  private readonly heights: Float64Array;
  private readonly ids: Int32Array;
  private readonly mushroom: Uint8Array;
  private readonly cells = new Map<number, number[]>();
  private readonly terrainNormal: Vec3 = { x: 0, y: 1, z: 0 };

  readonly clonk: ClonkQuery = {
    found: false, surface: 'rock', id: -1, x: 0, y: 0, z: 0, dirX: 0, dirZ: 1,
  };
  resolvedX = 0;
  resolvedZ = 0;
  collided = false;
  /** The first tree trunk met by the last resolveCapsule, or -1: its id, the point touched and the way back out. */
  hitTrunk = -1;
  hitX = 0;
  hitZ = 0;
  hitNormalX = 0;
  hitNormalZ = 0;

  constructor(private readonly world: World) {
    this.count = world.trees.length + world.bouncePads.length;
    this.xs = new Float64Array(this.count);
    this.ys = new Float64Array(this.count);
    this.zs = new Float64Array(this.count);
    this.radii = new Float64Array(this.count);
    this.heights = new Float64Array(this.count);
    this.ids = new Int32Array(this.count);
    this.mushroom = new Uint8Array(this.count);

    let index = 0;
    for (const tree of world.trees) {
      this.xs[index] = tree.x;
      this.ys[index] = tree.y;
      this.zs[index] = tree.z;
      this.radii[index] = tree.trunkRadius;
      this.heights[index] = tree.trunkHeight;
      this.ids[index] = tree.id;
      this.addToGrid(index);
      index += 1;
    }
    for (let pad = 0; pad < world.bouncePads.length; pad += 1) {
      const def = world.bouncePads[pad]!;
      const base = world.terrainHeight(def.pos.x, def.pos.z);
      this.xs[index] = def.pos.x;
      this.ys[index] = base;
      this.zs[index] = def.pos.z;
      this.radii[index] = def.radius * 0.42;
      this.heights[index] = Math.max(0.2, def.pos.y - base - 0.35);
      this.ids[index] = pad;
      this.mushroom[index] = 1;
      this.addToGrid(index);
      index += 1;
    }
  }

  private cellKey(x: number, z: number): number {
    return (Math.floor(x / CELL_SIZE) + CELL_OFFSET) * 256 + Math.floor(z / CELL_SIZE) + CELL_OFFSET;
  }

  private addToGrid(index: number): void {
    const key = this.cellKey(this.xs[index]!, this.zs[index]!);
    let cell = this.cells.get(key);
    if (!cell) {
      cell = [];
      this.cells.set(key, cell);
    }
    cell.push(index);
  }

  /** Resolves a swept capsule endpoint and redirects a head-on impact along a stable side. */
  resolvePlayer(player: PlayerState, oldX: number, oldZ: number): boolean {
    this.resolveCapsule(
      player.pos.x, player.pos.y, player.pos.z, oldX, oldZ,
      PLAYER_RADIUS, PLAYER_HEIGHT, player.vel, player.mode === 'glide',
    );
    player.pos.x = this.resolvedX;
    player.pos.z = this.resolvedZ;
    return this.collided;
  }

  resolveCapsule(
    x: number,
    y: number,
    z: number,
    oldX: number,
    oldZ: number,
    radius: number,
    height: number,
    velocity?: Vec3,
    forceDeflection = false,
  ): boolean {
    this.resolvedX = x;
    this.resolvedZ = z;
    this.collided = false;
    this.hitTrunk = -1;
    for (let pass = 0; pass < 3; pass += 1) {
      let changed = false;
      const cellX = Math.floor(this.resolvedX / CELL_SIZE) + CELL_OFFSET;
      const cellZ = Math.floor(this.resolvedZ / CELL_SIZE) + CELL_OFFSET;
      for (let gx = cellX - 1; gx <= cellX + 1; gx += 1) {
        for (let gz = cellZ - 1; gz <= cellZ + 1; gz += 1) {
          const cell = this.cells.get(gx * 256 + gz);
          if (!cell) continue;
          for (let entry = 0; entry < cell.length; entry += 1) {
            const index = cell[entry]!;
            const bottom = this.ys[index]!;
            if (y >= bottom + this.heights[index]! || y + height <= bottom) continue;
            const dx = this.resolvedX - this.xs[index]!;
            const dz = this.resolvedZ - this.zs[index]!;
            const minimum = radius + this.radii[index]!;
            const distanceSquared = dx * dx + dz * dz;
            if (distanceSquared >= minimum * minimum) continue;

            let nx: number;
            let nz: number;
            const distance = Math.sqrt(distanceSquared);
            if (distance > 1e-7) {
              nx = dx / distance;
              nz = dz / distance;
            } else {
              const approachX = x - oldX;
              const approachZ = z - oldZ;
              const approach = Math.hypot(approachX, approachZ) || 1;
              nx = -approachX / approach;
              nz = -approachZ / approach;
            }
            this.resolvedX = this.xs[index]! + nx * (minimum + 0.001);
            this.resolvedZ = this.zs[index]! + nz * (minimum + 0.001);
            this.collided = true;
            changed = true;
            if (this.hitTrunk < 0 && !this.mushroom[index]) {
              this.hitTrunk = this.ids[index]!;
              this.hitX = this.xs[index]! + nx * this.radii[index]!;
              this.hitZ = this.zs[index]! + nz * this.radii[index]!;
              this.hitNormalX = nx;
              this.hitNormalZ = nz;
            }

            if (velocity) {
              const inward = velocity.x * nx + velocity.z * nz;
              if (inward < 0) {
                const speed = Math.hypot(velocity.x, velocity.z);
                velocity.x -= inward * nx;
                velocity.z -= inward * nz;
                const tangentSpeed = Math.hypot(velocity.x, velocity.z);
                if ((forceDeflection || speed > 8) && tangentSpeed < speed * 0.3) {
                  const travelX = x - oldX;
                  const travelZ = z - oldZ;
                  const cross = travelX * nz - travelZ * nx;
                  const side = Math.abs(cross) > 1e-6 ? Math.sign(cross) : ((this.ids[index]! & 1) === 0 ? 1 : -1);
                  const redirected = speed * 0.72;
                  velocity.x = -nz * side * redirected;
                  velocity.z = nx * side * redirected;
                }
              }
            }
          }
        }
      }
      if (!changed) break;
    }
    return this.collided;
  }

  isCircleClear(x: number, y: number, z: number, radius: number, height: number): boolean {
    const cellX = Math.floor(x / CELL_SIZE) + CELL_OFFSET;
    const cellZ = Math.floor(z / CELL_SIZE) + CELL_OFFSET;
    for (let gx = cellX - 1; gx <= cellX + 1; gx += 1) {
      for (let gz = cellZ - 1; gz <= cellZ + 1; gz += 1) {
        const cell = this.cells.get(gx * 256 + gz);
        if (!cell) continue;
        for (let entry = 0; entry < cell.length; entry += 1) {
          const index = cell[entry]!;
          const bottom = this.ys[index]!;
          if (y >= bottom + this.heights[index]! || y + height <= bottom) continue;
          const dx = x - this.xs[index]!;
          const dz = z - this.zs[index]!;
          const minimum = radius + this.radii[index]!;
          if (dx * dx + dz * dz < minimum * minimum) return false;
        }
      }
    }
    return true;
  }

  findClonk(player: PlayerState, reach: number, cone: number): ClonkQuery {
    const result = this.clonk;
    result.found = false;
    let bestDistance = Infinity;
    const forwardX = Math.sin(player.yaw);
    const forwardZ = Math.cos(player.yaw);
    const chest = player.pos.y + 0.7;
    for (let index = 0; index < this.count; index += 1) {
      const bottom = this.ys[index]!;
      if (chest < bottom - 2.2 || chest > bottom + this.heights[index]! + 2.2) continue;
      const dx = this.xs[index]! - player.pos.x;
      const dz = this.zs[index]! - player.pos.z;
      const distance = Math.hypot(dx, dz);
      if (distance > reach + this.radii[index]! || distance >= bestDistance) continue;
      if (distance > 1e-6) {
        const dot = clamp((dx * forwardX + dz * forwardZ) / distance, -1, 1);
        if (Math.acos(dot) > cone) continue;
      }
      bestDistance = distance;
      const nx = distance > 1e-6 ? -dx / distance : -forwardX;
      const nz = distance > 1e-6 ? -dz / distance : -forwardZ;
      result.found = true;
      result.surface = this.mushroom[index] ? 'mushroom' : 'trunk';
      result.id = this.ids[index]!;
      result.x = this.xs[index]! + nx * this.radii[index]!;
      result.y = clamp(chest, bottom, bottom + this.heights[index]!);
      result.z = this.zs[index]! + nz * this.radii[index]!;
      result.dirX = -nx;
      result.dirZ = -nz;
    }
    if (!result.found && this.probeRock(player, reach > 3.2 ? 3.2 : 2.6)) {
      result.found = true;
      result.surface = 'rock';
      result.id = -1;
      result.x = player.pos.x + forwardX * (reach > 3.2 ? 3.2 : 2.6);
      result.y = chest;
      result.z = player.pos.z + forwardZ * (reach > 3.2 ? 3.2 : 2.6);
      result.dirX = forwardX;
      result.dirZ = forwardZ;
    }
    return result;
  }

  emitSlamClonks(pos: Vec3, radius: number, emit: (surface: Surface, id: number, x: number, y: number, z: number, dx: number, dz: number) => void): void {
    let emitted = 0;
    for (let index = 0; index < this.count && emitted < 4; index += 1) {
      const dx = this.xs[index]! - pos.x;
      const dz = this.zs[index]! - pos.z;
      const distance = Math.hypot(dx, dz);
      if (distance > radius + this.radii[index]!) continue;
      const bottom = this.ys[index]!;
      if (Math.abs(bottom - pos.y) > 7) continue;
      const inverse = distance > 1e-6 ? 1 / distance : 0;
      emit(
        this.mushroom[index] ? 'mushroom' : 'trunk', this.ids[index]!,
        this.xs[index]! - dx * inverse * this.radii[index]!,
        clamp(pos.y + 0.7, bottom, bottom + this.heights[index]!),
        this.zs[index]! - dz * inverse * this.radii[index]!, dx * inverse, dz * inverse,
      );
      emitted += 1;
    }
  }

  private probeRock(player: PlayerState, distance: number): boolean {
    const forwardX = Math.sin(player.yaw);
    const forwardZ = Math.cos(player.yaw);
    const x = player.pos.x + forwardX * distance;
    const z = player.pos.z + forwardZ * distance;
    const chest = player.pos.y + 0.7;
    if (Math.hypot(x, z) <= this.world.radius) {
      const terrain = this.world.terrainHeight(x, z);
      const here = this.world.terrainHeight(player.pos.x, player.pos.z);
      if (terrain > chest || terrain - here > 1.2) return true;
      if (terrain > player.pos.y - 0.3 && this.world.terrainNormal(x, z, this.terrainNormal).y < Math.cos(50 * DEG)) return true;
    }
    for (const island of this.world.islands) {
      // Beneath an island, the swing's arc knocks on the rock overhead.
      const q0 = Math.hypot(player.pos.x - island.x, player.pos.z - island.z) / island.radius;
      const overhead = island.y - island.depth * (1 - q0 * q0) - chest;
      if (q0 < 1 && overhead > -0.2 && overhead < 2.4) return true;
      const dx = x - island.x;
      const dz = z - island.z;
      const radial = Math.hypot(dx, dz);
      if (radial > island.radius + 0.6) continue;
      const q = Math.min(radial, island.radius) / island.radius;
      const shape = 1 - q * q;
      const top = island.y + 0.6 * shape;
      const underside = island.y - island.depth * shape;
      if (chest < top && chest + 0.2 > underside) return true;
    }
    return false;
  }
}
