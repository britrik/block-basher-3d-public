import { describe, expect, it } from 'vitest';
import { FriendPoses } from '../src/render/friends/poses';
import { createSim } from '../src/sim/sim';
import { createWorld } from '../src/sim/world';

describe('animal poses between steps', () => {
  it('lies between the last two steps, turning the short way round', () => {
    const { friends } = createSim(createWorld());
    const friend = friends[0]!;
    const poses = new FriendPoses(friends);
    friend.yaw = Math.PI - 0.1;
    const x = friend.pos.x;
    poses.capture();
    friend.pos.x = x + 1;
    friend.yaw = -Math.PI + 0.1;
    poses.interpolate(0.5);
    expect(poses.drawn[0]!.pos.x).toBeCloseTo(x + 0.5);
    expect(Math.abs(poses.drawn[0]!.yaw)).toBeCloseTo(Math.PI);
  });

  it('never slides an animal across a placement', () => {
    const { friends } = createSim(createWorld());
    const friend = friends[0]!;
    const poses = new FriendPoses(friends);
    friend.pos.x += 40;
    poses.interpolate(0.1);
    expect(poses.drawn[0]!.pos.x).toBe(friend.pos.x);
  });

  it('never writes to the simulation', () => {
    const { friends } = createSim(createWorld());
    const poses = new FriendPoses(friends);
    const before = JSON.stringify(friends);
    poses.drawn[0]!.pos.x += 9;
    poses.interpolate(0.5);
    expect(JSON.stringify(friends)).toBe(before);
  });
});
