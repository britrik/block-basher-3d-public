/**
 * Contract shared by the simulation, input, rendering and audio. No Three.js or DOM here.
 *
 * Axes: Y up, metres, seconds, radians. forward(yaw) = (sin yaw, 0, cos yaw), so yaw 0 faces +Z.
 * Facing +Z, the player's RIGHT is -X: right(yaw) = (-cos yaw, 0, sin yaw). Turning right DECREASES yaw.
 */
export interface Vec3 { x: number; y: number; z: number }

/** Held states sampled once per rendered frame. The simulation does its own press-edge detection. */
export interface InputFrame {
  /** -1 left .. 1 right */
  moveX: number;
  /** -1 back .. 1 forward (away from the camera; dive when gliding) */
  moveY: number;
  jump: boolean;
  whack: boolean;
  /** Manual look since the last frame, radians. Positive turns the view right / up. */
  lookX: number;
  lookY: number;
}

export type TargetKind = 'puffball' | 'floater' | 'crystal' | 'tree' | 'boulder' | 'gong';

export interface TargetDef {
  id: number;
  kind: TargetKind;
  /** Base of the target (centre, for floaters). */
  pos: Vec3;
  /** Horizontal hit radius and height, metres. */
  radius: number;
  height: number;
  scale: number;
  yaw: number;
  /** 0..4 for gongs, otherwise -1. */
  gongIndex: number;
}

export interface TargetState {
  def: TargetDef;
  hitsLeft: number;
  alive: boolean;
  /** Seconds since the last hit; large when never hit. Drives squash and wobble. */
  sinceHit: number;
  /** Unit direction the last hit pushed it. */
  hitDir: Vec3;
  /** 0..1 regrowth animation; 1 when fully grown. */
  grow: number;
  /** Seconds until regrowth may begin. */
  regrowIn: number;
  lit: boolean;
}

/** A floating island: a gently domed disc on top of a rounded cone. */
export interface Island { x: number; y: number; z: number; radius: number; depth: number }
/** Vertical column of rising air from baseY to topY. */
export interface Updraft { x: number; z: number; radius: number; baseY: number; topY: number }
/** Giant mushroom: landing on its cap launches the player. pos is the centre of the cap top. */
export interface BouncePad { pos: Vec3; radius: number; launch: number }

/** Solid scenery that reacts to a whack but never breaks: a tree trunk under a canopy. */
export interface SceneryTree {
  id: number;
  shape: number;
  x: number; y: number; z: number;
  scale: number; yaw: number;
  /** Solid trunk, metres. */
  trunkRadius: number; trunkHeight: number;
  /** A stout level branch to hang from, starting at the trunk's centre at height y. (dirX, dirZ) is a unit vector. */
  branch: { y: number; dirX: number; dirZ: number; length: number };
}

/** A point on the sky coaster. Pitch and roll are not wrapped: a loop is pitch rising by 2 PI. */
export interface CoasterSample { pos: Vec3; yaw: number; pitch: number; roll: number }
export interface Coaster {
  readonly length: number;
  /** Fills out for s metres along the ribbon, clamped to 0..length, and returns it. */
  sample(s: number, out: CoasterSample): CoasterSample;
}

export type ToyKind = 'drum' | 'bellflower' | 'jelly' | 'melon' | 'lantern' | 'popcorn' | 'cloud' | 'puffer';
/** Something that never breaks and answers a whack, or a dragon's fire, in its own way. */
export interface ToyState {
  readonly id: number;
  readonly kind: ToyKind;
  /** Which note, coat or size it is within its kind. */
  readonly variant: number;
  readonly scale: number;
  readonly home: Vec3;
  /** Base for those on the ground, centre for those that fly. */
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  /** Seconds since it was last whacked or breathed on; large when never. */
  sinceWhack: number;
  sinceFire: number;
  /** Unit direction of the last whack or breath. */
  hitDir: Vec3;
  /** 0..1, by kind: a jelly's wobble, a lantern's light, corn left to pop, a cloud's rainbow, how flat a puffer is. */
  charge: number;
}

/** What the stick struck when it met something that cannot break. */
export type Surface = 'trunk' | 'mushroom' | 'rock';

export type FriendKind = 'capybara' | 'leopard' | 'dragon';
/**
 * idle: at home. follow: with the player. wait: a follower sitting while the player is in the air, or a dragon landed beside him to be ridden.
 * pounce: a leopard leaping at a target. ridden: a dragon carrying the player. fly: a dragon on the
 * wing without a rider.
 */
export type FriendMode = 'idle' | 'follow' | 'wait' | 'pounce' | 'ridden' | 'fly';

export interface FriendState {
  readonly id: number;
  readonly kind: FriendKind;
  /** 0..n within its kind, for coat and size variety. */
  readonly variant: number;
  readonly scale: number;
  /** Feet; for a flying dragon, the belly. */
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  bank: number;
  mode: FriendMode;
  modeTime: number;
  speed: number;
  /** Seconds since the player last bopped or bounced on it; large when never. */
  sinceBop: number;
  bopDir: Vec3;
  /** Seconds since a dragon last breathed fire; large when never. */
  sinceFire: number;
}

export type Region = 'meadow' | 'jungle' | 'gully' | 'grove' | 'ridge' | 'shore';

export interface World {
  readonly seed: number;
  readonly radius: number;
  readonly cloudY: number;
  readonly spawn: { pos: Vec3; yaw: number };
  readonly islands: readonly Island[];
  readonly updrafts: readonly Updraft[];
  readonly bouncePads: readonly BouncePad[];
  readonly targets: readonly TargetDef[];
  readonly trees: readonly SceneryTree[];
  /** Index in trees of the one he hangs from at the start. */
  readonly homeTree: number;
  readonly coaster: Coaster;
  /** Island terrain only, without floating islands. */
  terrainHeight(x: number, z: number): number;
  terrainNormal(x: number, z: number, out: Vec3): Vec3;
  /** Highest walkable surface at or below y + 0.35, or -Infinity over nothing. */
  groundHeight(x: number, y: number, z: number): number;
  region(x: number, z: number): Region;
}

export type PlayerMode = 'ground' | 'air' | 'glide' | 'rescue' | 'hang' | 'climb';

export interface PlayerState {
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  /** Flight path / body pitch: positive nose up. */
  pitch: number;
  /** Positive banks right. */
  bank: number;
  mode: PlayerMode;
  /** Total speed, m/s. */
  speed: number;
  /** Seconds in the current mode. */
  modeTime: number;
  /** Seconds into the current swing, or -1 when idle. */
  swingTime: number;
  /** Alternates each swing so left and right swipes can be animated. */
  swingSide: 1 | -1;
  chain: number;
  /** 0..1: chain capped at 10, fading smoothly as it drains. */
  chainHeat: number;
  /** Seconds of festival left; 0 normally. */
  festival: number;
  /** Id of the dragon being ridden (mode is 'glide' meanwhile), or -1. */
  riding: number;
  /** Seconds left of staggering about with ducks round his head, after running into a tree; 0 normally. */
  dizzy: number;
  /** Index in world.trees of the tree he hangs from or climbs, or -1. */
  perch: number;
  /** Pendulum angle while hanging, radians, positive towards his right(yaw); 0 otherwise. */
  swing: number;
  /** Extra pitch and roll from somersaults, tricks and the coaster, radians, not wrapped. His whole pitch is pitch + flipPitch. */
  flipPitch: number;
  flipRoll: number;
  /** Metres along the sky coaster while it carries him (mode is 'glide' meanwhile), or -1. */
  coasting: number;
}

export type SimEvent =
  | { type: 'jump' | 'glideOpen' | 'glideClose' | 'whoosh' | 'rescue' | 'allGongs' | 'festivalEnd'; pos: Vec3 }
  | { type: 'land'; pos: Vec3; impact: number }
  | { type: 'bounce'; pos: Vec3; impact: number }
  | { type: 'updraft'; pos: Vec3 }
  | { type: 'slam'; pos: Vec3; radius: number; impact: number }
  | { type: 'hit'; pos: Vec3; dir: Vec3; id: number; kind: TargetKind; broke: boolean; chain: number; heat: number }
  | { type: 'gong'; pos: Vec3; id: number; index: number; firstTime: boolean; litCount: number }
  | { type: 'clonk'; pos: Vec3; dir: Vec3; surface: Surface; id: number }
  /** He ran into a tree. dir points into it, strength is 0..1, id is the scenery tree or -1 for a blossom tree. */
  | { type: 'bonk'; pos: Vec3; dir: Vec3; strength: number; id: number }
  | { type: 'friend'; action: 'bop' | 'bounce' | 'join' | 'leave' | 'pounce' | 'arrive' | 'mount' | 'dismount'; pos: Vec3; id: number; kind: FriendKind }
  | { type: 'fire'; pos: Vec3; dir: Vec3; range: number; id: number }
  | { type: 'perch'; action: 'grab' | 'hang' | 'drop' | 'leap'; pos: Vec3; id: number }
  | { type: 'trick'; trick: 'roll' | 'loop' | 'plunge'; /** 1 right, -1 left. */ side: 1 | -1; pos: Vec3 }
  | { type: 'coaster'; action: 'board' | 'crest' | 'drop' | 'leave' | 'finish'; pos: Vec3 }
  | { type: 'toy'; action: 'whack' | 'fire' | 'bounce' | 'pop' | 'finale'; kind: ToyKind; variant: number; pos: Vec3; dir: Vec3; id: number; strength: number }
  | { type: 'regrow'; pos: Vec3; id: number; kind: TargetKind };

export interface Sim {
  readonly world: World;
  readonly player: PlayerState;
  readonly targets: readonly TargetState[];
  readonly friends: readonly FriendState[];
  readonly toys: readonly ToyState[];
  /** Advance by dt (the fixed step). cameraYaw makes movement camera-relative on the ground. */
  step(input: InputFrame, cameraYaw: number, dt: number): void;
  /** Events since the last drain, oldest first. */
  drainEvents(): SimEvent[];
}
