import type { InputFrame } from '../sim/types';
import { GamepadInput } from './gamepad';
import { KeyboardInput } from './keyboard';
import { TiltInput } from './tilt';
import { createTouchState, updateStick, type TouchState } from './touch';

type Device = 'keyboard' | 'touch' | 'gamepad';
type PointerKind = 'stick' | 'jump' | 'whack' | 'look' | 'mouse';

interface PointerOwner {
  kind: PointerKind;
  lastX: number;
  lastY: number;
  /** Mouse buttons held: left whacks, right looks, and both work at once. */
  left?: boolean;
  right?: boolean;
}

export class Input {
  readonly touchState: TouchState = createTouchState();
  private readonly frame: InputFrame = {
    moveX: 0,
    moveY: 0,
    jump: false,
    whack: false,
    lookX: 0,
    lookY: 0,
  };
  private readonly keyboard: KeyboardInput;
  private readonly tilt: TiltInput;
  private readonly gamepad = new GamepadInput();
  private readonly pointerOwners = new Map<number, PointerOwner>();
  private readonly pauseHandlers = new Set<() => void>();
  private readonly gestureHandlers = new Set<() => void>();
  private jumpPulse = false;
  private whackPulse = false;
  private readonly whackDownPulses = new Set<number>();
  private lookX = 0;
  private lookY = 0;
  private activeDevice: Device = 'keyboard';
  private deviceBeforeGamepad: Device = 'keyboard';
  private gamepadReleaseTime = 0;
  private gamepadLatched = false;

  constructor(private readonly root: HTMLElement, _opts: { isTouch: boolean }) {
    this.keyboard = new KeyboardInput(
      window,
      () => this.selectDevice('keyboard'),
      () => this.pause(),
      (event) => this.gesture(event),
    );
    this.tilt = new TiltInput(window);
    root.style.touchAction = 'none';
    root.style.userSelect = 'none';
    root.addEventListener('pointerdown', this.pointerDown);
    root.addEventListener('pointermove', this.pointerMove);
    root.addEventListener('pointerup', this.pointerEnd);
    root.addEventListener('pointercancel', this.pointerEnd);
    root.addEventListener('lostpointercapture', this.pointerEnd);
    root.addEventListener('contextmenu', this.suppress);
    root.addEventListener('selectstart', this.suppress);
    root.addEventListener('touchend', this.touchEnd);
    window.addEventListener('pointerup', this.pointerEnd);
    window.addEventListener('pointercancel', this.pointerEnd);
    window.addEventListener('blur', this.clear);
    window.addEventListener('pagehide', this.clear);
    document.addEventListener('visibilitychange', this.visibility);
  }

  get lastDevice(): Device {
    return this.activeDevice;
  }

  sample(dt: number): InputFrame {
    const gamepad = this.gamepad.sample(typeof navigator === 'undefined' ? null : navigator, dt);
    // Worn sticks may never rest at zero, so a small lean still counts as letting go.
    const padReleased = !gamepad.jump && !gamepad.whack && Math.hypot(gamepad.moveX, gamepad.moveY) < 0.3;
    if (this.gamepadLatched && padReleased) this.gamepadLatched = false;
    const gamepadReady = !this.gamepadLatched;
    const useGamepad = gamepadReady;
    this.updateGamepadDevice(gamepadReady && gamepad.active, gamepadReady && gamepad.changed, dt);
    if (gamepadReady && gamepad.pausePressed) {
      this.pause();
    }

    let moveX = 0;
    let moveY = 0;
    if (this.activeDevice === 'gamepad' && useGamepad) {
      moveX = gamepad.moveX;
      moveY = gamepad.moveY;
    } else if (this.activeDevice === 'touch') {
      moveX = this.clampAxis(this.touchState.stick.x + this.tilt.sample(dt));
      moveY = this.touchState.stick.y;
    } else {
      moveX = this.keyboard.moveX;
      moveY = this.keyboard.moveY;
    }

    const length = Math.hypot(moveX, moveY);
    if (length > 1) {
      moveX /= length;
      moveY /= length;
    }

    this.frame.moveX = moveX;
    this.frame.moveY = moveY;
    if (this.activeDevice === 'gamepad' && useGamepad) {
      this.frame.jump = gamepad.jump;
      this.frame.whack = gamepad.whack;
    } else {
      this.frame.jump = this.keyboard.jump || this.touchState.jump || this.jumpPulse;
      this.frame.whack = this.keyboard.whack
        || this.touchState.whack
        || this.mouseWhackHeld()
        || this.whackPulse
        || this.whackDownPulses.size > 0;
    }
    this.frame.lookX = this.lookX + (this.activeDevice === 'gamepad' && useGamepad ? gamepad.lookX : 0);
    this.frame.lookY = this.lookY + (this.activeDevice === 'gamepad' && useGamepad ? gamepad.lookY : 0);
    this.lookX = 0;
    this.lookY = 0;
    this.jumpPulse = false;
    this.whackPulse = false;
    this.whackDownPulses.clear();
    this.keyboard.consumePulses();
    return this.frame;
  }

  clear = (): void => {
    this.pointerOwners.clear();
    this.touchState.stick.active = false;
    this.touchState.stick.x = 0;
    this.touchState.stick.y = 0;
    this.touchState.jump = false;
    this.touchState.whack = false;
    this.jumpPulse = false;
    this.whackPulse = false;
    this.whackDownPulses.clear();
    this.lookX = 0;
    this.lookY = 0;
    this.keyboard.clear();
    this.tilt.clear();
    this.gamepadLatched = true;
  };

  onPause(fn: () => void): () => void {
    this.pauseHandlers.add(fn);
    return () => this.pauseHandlers.delete(fn);
  }

  onFirstGesture(fn: () => void): () => void {
    this.gestureHandlers.add(fn);
    return () => this.gestureHandlers.delete(fn);
  }

  setTilt(on: boolean): Promise<boolean> {
    return this.tilt.set(on);
  }

  recalibrateTilt(): void {
    this.tilt.recalibrate();
  }

  bindButton(element: HTMLElement, button: 'jump' | 'whack'): () => void {
    const down = (event: PointerEvent): void => {
      event.preventDefault();
      this.gesture(event);
      this.selectDevice(event.pointerType === 'mouse' ? 'keyboard' : 'touch');
      this.pointerOwners.set(event.pointerId, {
        kind: button,
        lastX: event.clientX,
        lastY: event.clientY,
      });
      this.updateButtonStates();
      this.capturePointer(element, event.pointerId);
    };
    element.addEventListener('pointerdown', down);
    return () => element.removeEventListener('pointerdown', down);
  }

  dispose(): void {
    this.clear();
    this.keyboard.dispose();
    this.tilt.dispose();
    this.root.removeEventListener('pointerdown', this.pointerDown);
    this.root.removeEventListener('pointermove', this.pointerMove);
    this.root.removeEventListener('pointerup', this.pointerEnd);
    this.root.removeEventListener('pointercancel', this.pointerEnd);
    this.root.removeEventListener('lostpointercapture', this.pointerEnd);
    this.root.removeEventListener('contextmenu', this.suppress);
    this.root.removeEventListener('selectstart', this.suppress);
    this.root.removeEventListener('touchend', this.touchEnd);
    window.removeEventListener('pointerup', this.pointerEnd);
    window.removeEventListener('pointercancel', this.pointerEnd);
    window.removeEventListener('blur', this.clear);
    window.removeEventListener('pagehide', this.clear);
    document.removeEventListener('visibilitychange', this.visibility);
  }

  private pointerDown = (event: PointerEvent): void => {
    this.gesture(event);
    if (this.pointerOwners.has(event.pointerId)) {
      return;
    }
    event.preventDefault();
    const bounds = this.root.getBoundingClientRect();
    const localX = event.clientX - bounds.left;
    const isTouchPointer = event.pointerType === 'touch' || event.pointerType === 'pen';
    if (isTouchPointer && localX <= bounds.width * 0.45 && !this.touchState.stick.active) {
      this.selectDevice('touch');
      this.pointerOwners.set(event.pointerId, {
        kind: 'stick',
        lastX: event.clientX,
        lastY: event.clientY,
      });
      const stick = this.touchState.stick;
      stick.active = true;
      stick.ox = event.clientX;
      stick.oy = event.clientY;
      stick.x = 0;
      stick.y = 0;
      this.capturePointer(this.root, event.pointerId);
      return;
    }
    if (isTouchPointer) {
      this.selectDevice('touch');
      this.pointerOwners.set(event.pointerId, {
        kind: 'look',
        lastX: event.clientX,
        lastY: event.clientY,
      });
      this.capturePointer(this.root, event.pointerId);
      return;
    }
    if (event.button === 0) {
      this.selectDevice('keyboard');
      this.pointerOwners.set(event.pointerId, {
        kind: 'mouse',
        lastX: event.clientX,
        lastY: event.clientY,
        left: true,
      });
      this.whackDownPulses.add(event.pointerId);
      this.capturePointer(this.root, event.pointerId);
      return;
    }
    if (event.button === 2) {
      this.selectDevice('keyboard');
      this.pointerOwners.set(event.pointerId, {
        kind: 'mouse',
        lastX: event.clientX,
        lastY: event.clientY,
        right: true,
      });
      this.capturePointer(this.root, event.pointerId);
    }
  };

  private pointerMove = (event: PointerEvent): void => {
    const owner = this.pointerOwners.get(event.pointerId);
    if (!owner) {
      return;
    }
    if (owner.kind === 'stick') {
      updateStick(this.touchState, event.clientX, event.clientY);
    } else if (owner.kind === 'mouse' && event.buttons) {
      // A second button pressed while one is held arrives as a move, not as another press.
      const left = (event.buttons & 1) !== 0;
      if (left && !owner.left) this.whackPulse = true;
      owner.left = left;
      owner.right = (event.buttons & 2) !== 0;
    }
    if (owner.kind === 'look' || owner.right) {
      this.lookX += (event.clientX - owner.lastX) * 0.005;
      this.lookY -= (event.clientY - owner.lastY) * 0.005;
    }
    owner.lastX = event.clientX;
    owner.lastY = event.clientY;
  };

  private pointerEnd = (event: PointerEvent): void => {
    const owner = this.pointerOwners.get(event.pointerId);
    if (!owner) {
      return;
    }
    this.pointerOwners.delete(event.pointerId);
    this.whackDownPulses.delete(event.pointerId);
    if (owner.kind === 'stick' && !this.hasPointerKind('stick')) {
      this.touchState.stick.active = false;
      this.touchState.stick.x = 0;
      this.touchState.stick.y = 0;
    }
    if (owner.kind === 'jump' || owner.kind === 'whack') {
      this.updateButtonStates();
    }
    if (event.type === 'pointerup') {
      if (owner.kind === 'jump') {
        this.jumpPulse = true;
      }
      if (owner.kind === 'whack' || owner.left) {
        this.whackPulse = true;
      }
    }
  };

  private touchEnd = (event: TouchEvent): void => {
    this.gesture(event);
  };

  private visibility = (): void => {
    if (document.visibilityState === 'hidden') {
      this.clear();
    }
  };

  private suppress = (event: Event): void => {
    event.preventDefault();
  };

  private pause(): void {
    this.clear();
    for (const fn of this.pauseHandlers) {
      fn();
    }
  }

  private gesture(event?: Event): void {
    if (event?.isTrusted === false) {
      return;
    }
    for (const fn of this.gestureHandlers) {
      fn();
    }
  }

  private updateButtonStates(): void {
    this.touchState.jump = this.hasPointerKind('jump');
    this.touchState.whack = this.hasPointerKind('whack');
  }

  private hasPointerKind(kind: PointerKind): boolean {
    for (const owner of this.pointerOwners.values()) {
      if (owner.kind === kind) {
        return true;
      }
    }
    return false;
  }

  private mouseWhackHeld(): boolean {
    for (const owner of this.pointerOwners.values()) if (owner.left) return true;
    return false;
  }

  private capturePointer(element: HTMLElement, pointerId: number): void {
    try {
      element.setPointerCapture?.(pointerId);
    } catch {
      // Capture is optional on detached elements and some browsers refuse it.
    }
  }

  private selectDevice(device: Device): void {
    if (this.activeDevice === 'gamepad' && device !== 'gamepad') {
      this.deviceBeforeGamepad = device;
    }
    this.activeDevice = device;
    if (device !== 'gamepad') {
      this.gamepadReleaseTime = 0;
    }
  }

  private updateGamepadDevice(active: boolean, changed: boolean, dt: number): void {
    if (changed && active) {
      if (this.activeDevice !== 'gamepad') {
        this.deviceBeforeGamepad = this.activeDevice;
      }
      this.activeDevice = 'gamepad';
      this.gamepadReleaseTime = 0.5;
      return;
    }
    if (this.activeDevice !== 'gamepad') {
      return;
    }
    if (active) {
      this.gamepadReleaseTime = 0.5;
      return;
    }
    this.gamepadReleaseTime -= dt;
    if (this.gamepadReleaseTime <= 0) {
      this.activeDevice = this.deviceBeforeGamepad;
      this.gamepadReleaseTime = 0;
    }
  }

  private clampAxis(value: number): number {
    return Math.max(-1, Math.min(1, value));
  }
}
