import type { Object3D, PerspectiveCamera } from 'three';
import type { Settings } from '../core/settings';
import type { FriendState, PlayerState, Sim, SimEvent, Vec3 } from '../sim/types';

/** Player transform interpolated between the last two simulation steps. */
export interface Pose {
  pos: Vec3;
  yaw: number;
  pitch: number;
  bank: number;
  /**
   * The rest of the player's motion, interpolated the same way. Absent means zero (or -1 for
   * coasting), so a bare position and heading is still a pose. Flips are not wrapped: whole pitch
   * is pitch + flipPitch and whole roll is bank + flipRoll, and either may drop by whole turns.
   */
  flipPitch?: number;
  flipRoll?: number;
  /** Pendulum angle under a branch. */
  swing?: number;
  /** Metres along the sky coaster, or -1. */
  coasting?: number;
}

export type Tier = 'high' | 'low';

export interface FrameContext {
  sim: Sim;
  player: PlayerState;
  pose: Pose;
  /** The animals interpolated in the same way, in the order of sim.friends. Draw these. */
  friends: readonly FriendState[];
  /** Visual time step in seconds. Zero during hit-stop, so animation freezes with the action. */
  dt: number;
  /** Real time step, for things that keep moving through hit-stop, such as debris and squash. */
  realDt: number;
  time: number;
  /** Fixed steps run since the last frame, and how far the drawn moment lies between the last two, 0..1. */
  steps: number;
  alpha: number;
  camera: PerspectiveCamera;
  settings: Readonly<Settings>;
  events: readonly SimEvent[];
  tier: Tier;
  /** True on the title screen, before play has started. */
  attract?: boolean;
}

export interface View {
  readonly object: Object3D;
  update(frame: FrameContext): void;
}
