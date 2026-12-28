import type { PlayerState, Vec3 } from '../src/sim/types';

/** Which way his nose and his back point, with flips included. */
export function axes(player: PlayerState): { forward: Vec3; up: Vec3 } {
  const pitch = player.pitch + player.flipPitch;
  const roll = player.bank + player.flipRoll;
  const { sin, cos } = Math;
  const forward = { x: sin(player.yaw) * cos(pitch), y: sin(pitch), z: cos(player.yaw) * cos(pitch) };
  const lift = { x: -sin(player.yaw) * sin(pitch), y: cos(pitch), z: -cos(player.yaw) * sin(pitch) };
  const right = { x: -cos(player.yaw), y: 0, z: sin(player.yaw) };
  return {
    forward,
    up: { x: lift.x * cos(roll) + right.x * sin(roll), y: lift.y * cos(roll), z: lift.z * cos(roll) + right.z * sin(roll) },
  };
}

export function between(a: Vec3, b: Vec3): number {
  return Math.acos(Math.min(1, Math.max(-1, a.x * b.x + a.y * b.y + a.z * b.z)));
}
