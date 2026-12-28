import type { World } from '../../sim/types';
import type { FrameContext, Tier, View } from '../view';
import { createBranches } from './branches';
import { createFoliage, treeOccluders } from './foliage';
import { createIslands } from './islands';
import { createMushrooms } from './mushrooms';
import { createRibbon } from './ribbon';
import { worldUniforms } from './palette';
import { createSky } from './sky';
import { createTargets } from './targets';
import { createTerrain, createTerrainData } from './terrain';
import { createUpdrafts } from './updrafts';
import { createWater } from './water';

/** Every world layer: sky, sea of cloud, terrain and its dressing, islands, scenery and targets. */
export function createWorldViews(world: World, tier: Tier): View[] {
  const data = createTerrainData(world);
  const { trees } = world;
  const islands = createIslands(world, tier);
  const mushrooms = createMushrooms(world, tier);
  data.addOccluders(treeOccluders(trees));
  data.addOccluders(islands.occluders);
  data.addOccluders(mushrooms.occluders);
  data.finish();

  const terrain = createTerrain(world, data, tier);
  const water = createWater(world, tier);
  const foliage = createFoliage(world, data, trees, tier);
  let current = tier;

  // Shared clocks and the player position, plus tier changes for the static layers.
  const clock: View = {
    object: terrain.object,
    update(frame: FrameContext): void {
      worldUniforms.uTime.value = frame.time;
      worldUniforms.uPlayer.value.set(frame.pose.pos.x, frame.pose.pos.y, frame.pose.pos.z);
      if (frame.tier !== current) {
        current = frame.tier;
        terrain.setTier(current);
        water.setTier(current);
      }
    },
  };

  return [
    clock,
    createSky(),
    { object: water.object, update: () => undefined },
    { object: foliage.object, update: frame => foliage.update(frame) },
    createBranches(world, tier),
    islands,
    mushrooms,
    createUpdrafts(world),
    createTargets(world, tier),
    createRibbon(world, tier),
  ];
}
