import type { Object3D } from 'three';
import type { FriendState } from '../../sim/types';
import type { FrameContext, Tier } from '../view';

/** One animal, drawn from its state. The object's origin is FriendState.pos and it faces +Z. */
export interface FriendModel {
  readonly object: Object3D;
  /** Triangle counts, for budgets. */
  readonly triangles: Readonly<Record<Tier, number>>;
  /** Called every frame while the animal is near enough to be drawn. */
  update(friend: FriendState, frame: FrameContext): void;
}

export type FriendModelFactory = (friend: FriendState, tier: Tier) => FriendModel;
