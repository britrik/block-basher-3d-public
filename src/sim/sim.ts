import { Combat } from './combat';
import { Friends } from './friends';
import { createPlayer, PlayerController } from './player';
import { ScenerySolids } from './solids';
import { Toys } from './toys';
import type { FriendState, InputFrame, Sim, SimEvent, TargetKind, TargetState, ToyState, World } from './types';

function hitsFor(kind: TargetKind): number {
  if (kind === 'tree') return 2;
  if (kind === 'boulder') return 3;
  return 1;
}

class MovementSim implements Sim {
  readonly player;
  readonly targets: TargetState[];
  readonly friends: FriendState[];
  readonly toys: ToyState[];
  private readonly controller: PlayerController;
  private readonly combat: Combat;
  private readonly friendController: Friends;
  private readonly toyController: Toys;
  private events: SimEvent[] = [];

  constructor(readonly world: World, hanging = false) {
    this.player = createPlayer(world, hanging);
    this.targets = world.targets.map(def => ({
      def,
      hitsLeft: hitsFor(def.kind),
      alive: true,
      sinceHit: Number.MAX_SAFE_INTEGER,
      hitDir: { x: 0, y: 0, z: 1 },
      grow: 1,
      regrowIn: 0,
      lit: false,
    }));
    const solids = new ScenerySolids(world);
    let combat: Combat | undefined;
    let friends: Friends | undefined;
    let toys: Toys | undefined;
    this.controller = new PlayerController(world, this.player, event => {
      this.events.push(event);
      combat?.handleEvent(event);
      if (event.type === 'slam') {
        friends?.handleSlam(event.pos, event.radius);
        toys?.handleSlam(event.pos, event.radius);
      }
    }, solids);
    this.controller.setTargets(this.targets);
    combat = new Combat(world, this.player, this.controller, this.targets, event => this.events.push(event), solids);
    this.combat = combat;
    friends = new Friends(world, this.player, this.targets, combat, solids, event => this.events.push(event));
    this.friendController = friends;
    this.friends = friends.states;
    toys = new Toys(world, this.player, event => this.events.push(event));
    this.toyController = toys;
    this.toys = toys.states;
    this.controller.setFriendInteractions(friends);
    this.combat.setFriends(friends);
    this.combat.setToys(toys);
    friends.setToys(toys);
  }

  step(input: InputFrame, cameraYaw: number, dt: number): void {
    this.controller.step(input, cameraYaw, dt);
    this.friendController.step(input, dt);
    this.combat.step(input, dt);
    this.toyController.step(dt);
  }

  drainEvents(): SimEvent[] {
    const drained = this.events;
    this.events = [];
    return drained;
  }
}

export interface CreateSimOptions {
  hanging?: boolean;
}

export function createSim(world: World, options: CreateSimOptions = {}): Sim {
  return new MovementSim(world, options.hanging ?? false);
}
