import { Frustum, Group, Matrix4, Sphere, Vector3 } from 'three';
import type { FriendKind, FriendState } from '../../sim/types';
import type { FrameContext, Tier, View } from '../view';
import { createCapybara } from './capybara';
import { createDragon, type DragonModel } from './dragon';
import { createLeopard } from './leopard';
import type { FriendModel, FriendModelFactory } from './model';

// friends[i].id === i: the simulation numbers them in order.
const FACTORIES: Readonly<Record<FriendKind, FriendModelFactory>> = {
  capybara: createCapybara,
  leopard: createLeopard,
  dragon: createDragon,
};

/** Animals further than this from the camera are not drawn, metres. Dragons are bigger. */
const DRAW_DISTANCE: Readonly<Record<FriendKind, number>> = { capybara: 90, leopard: 110, dragon: 190 };

export interface FriendsView extends View {
  /** Where a rider's feet go, world space, or null while nobody rides. */
  readonly saddle: Vector3 | null;
  /** World position of an animal's mouth, for fire; null for animals without one. */
  mouth(id: number): Vector3 | null;
}

/** Every capybara, snow leopard and dragon on the island. */
export function createFriends(friends: readonly FriendState[], tier: Tier): FriendsView {
  const object = new Group();
  object.name = 'friends';
  const models: FriendModel[] = friends.map(friend => {
    const model = FACTORIES[friend.kind](friend, tier);
    object.add(model.object);
    return model;
  });
  const dragon = (id: number): DragonModel | null => (
    friends[id]?.kind === 'dragon' ? models[id] as DragonModel : null
  );
  let saddle: Vector3 | null = null;
  const frustum = new Frustum();
  const clip = new Matrix4();
  const sphere = new Sphere(new Vector3(), 6);
  return {
    object,
    get saddle() { return saddle; },
    mouth: id => dragon(id)?.mouth ?? null,
    update(frame: FrameContext): void {
      const eye = frame.camera.position;
      frame.camera.updateMatrixWorld();
      clip.multiplyMatrices(frame.camera.projectionMatrix, frame.camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(clip);
      for (let i = 0; i < models.length; i += 1) {
        const friend = frame.friends[i]!;
        const model = models[i]!;
        const reach = DRAW_DISTANCE[friend.kind];
        const dx = friend.pos.x - eye.x;
        const dy = friend.pos.y - eye.y;
        const dz = friend.pos.z - eye.z;
        // The sphere is generous, so that a shadow or a tail never pops at the edge of the screen.
        sphere.center.set(friend.pos.x, friend.pos.y + 1, friend.pos.z);
        model.object.visible = dx * dx + dy * dy + dz * dz < reach * reach
          && (friend.mode === 'ridden' || frustum.intersectsSphere(sphere));
        if (model.object.visible) model.update(friend, frame);
      }
      saddle = dragon(frame.player.riding)?.saddle ?? null;
    },
  };
}
