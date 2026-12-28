export interface GamepadState {
  moveX: number;
  moveY: number;
  jump: boolean;
  whack: boolean;
  lookX: number;
  lookY: number;
  pausePressed: boolean;
  active: boolean;
  /** A button edge or stick movement large enough to claim the active device. */
  changed: boolean;
}

const DEAD_ZONE = 0.18;
const LOOK_RATE = 2.6;

export class GamepadInput {
  readonly state: GamepadState = {
    moveX: 0,
    moveY: 0,
    jump: false,
    whack: false,
    lookX: 0,
    lookY: 0,
    pausePressed: false,
    active: false,
    changed: false,
  };
  private startHeld = false;
  private previousMoveX = 0;
  private previousMoveY = 0;
  private previousLookX = 0;
  private previousLookY = 0;
  private previousJump = false;
  private previousWhack = false;
  private connected = false;
  private lookInputX = 0;
  private lookInputY = 0;

  sample(navigatorLike: Pick<Navigator, 'getGamepads'> | null, dt: number): GamepadState {
    const gamepad = this.firstConnected(navigatorLike);
    const state = this.state;
    if (!gamepad) {
      state.moveX = 0;
      state.moveY = 0;
      state.jump = false;
      state.whack = false;
      state.lookX = 0;
      state.lookY = 0;
      state.pausePressed = false;
      state.active = false;
      state.changed = false;
      this.startHeld = false;
      this.previousMoveX = 0;
      this.previousMoveY = 0;
      this.previousLookX = 0;
      this.previousLookY = 0;
      this.previousJump = false;
      this.previousWhack = false;
      this.lookInputX = 0;
      this.lookInputY = 0;
      this.connected = false;
      return state;
    }
    this.readStick(gamepad.axes[0] ?? 0, -(gamepad.axes[1] ?? 0), state, false, dt);
    this.readStick(gamepad.axes[2] ?? 0, -(gamepad.axes[3] ?? 0), state, true, dt);
    state.jump = this.pressed(gamepad, 0);
    state.whack = this.pressed(gamepad, 2) || this.pressed(gamepad, 7);
    const startHeld = this.pressed(gamepad, 9);
    const startChanged = startHeld !== this.startHeld;
    state.pausePressed = startHeld && !this.startHeld;
    this.startHeld = startHeld;
    state.active = state.moveX !== 0
      || state.moveY !== 0
      || this.lookInputX !== 0
      || this.lookInputY !== 0
      || state.jump
      || state.whack
      || startHeld;
    const moveChanged = Math.hypot(
      state.moveX - this.previousMoveX,
      state.moveY - this.previousMoveY,
    ) > 0.25;
    const lookChanged = Math.hypot(
      this.lookInputX - this.previousLookX,
      this.lookInputY - this.previousLookY,
    ) > 0.25;
    state.changed = (!this.connected && state.active)
      || moveChanged
      || lookChanged
      || state.jump !== this.previousJump
      || state.whack !== this.previousWhack
      || startChanged;
    this.previousMoveX = state.moveX;
    this.previousMoveY = state.moveY;
    this.previousLookX = this.lookInputX;
    this.previousLookY = this.lookInputY;
    this.previousJump = state.jump;
    this.previousWhack = state.whack;
    this.connected = true;
    return state;
  }

  private firstConnected(navigatorLike: Pick<Navigator, 'getGamepads'> | null): Gamepad | null {
    const gamepads = navigatorLike?.getGamepads?.();
    if (!gamepads) {
      return null;
    }
    for (const gamepad of gamepads) {
      if (gamepad?.connected) {
        return gamepad;
      }
    }
    return null;
  }

  private pressed(gamepad: Gamepad, index: number): boolean {
    const button = gamepad.buttons[index];
    return button?.pressed === true || (button?.value ?? 0) > 0.5;
  }

  private readStick(x: number, y: number, state: GamepadState, look: boolean, dt: number): void {
    const magnitude = Math.hypot(x, y);
    if (magnitude <= DEAD_ZONE) {
      if (look) {
        this.lookInputX = 0;
        this.lookInputY = 0;
        state.lookX = 0;
        state.lookY = 0;
      } else {
        state.moveX = 0;
        state.moveY = 0;
      }
      return;
    }
    const scale = (magnitude - DEAD_ZONE) / (1 - DEAD_ZONE) / magnitude;
    if (look) {
      this.lookInputX = x * scale;
      this.lookInputY = y * scale;
      state.lookX = this.lookInputX * LOOK_RATE * dt;
      state.lookY = this.lookInputY * LOOK_RATE * dt;
    } else {
      state.moveX = x * scale;
      state.moveY = y * scale;
    }
  }
}
