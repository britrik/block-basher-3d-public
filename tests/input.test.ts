// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GamepadInput } from '../src/input/gamepad';
import { Input } from '../src/input/input';
import { PadReader } from '../src/ui/nav';

const inputs: Input[] = [];
const originalGetGamepads = navigator.getGamepads;

afterEach(() => {
  while (inputs.length > 0) {
    inputs.pop()?.dispose();
  }
  document.body.replaceChildren();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: originalGetGamepads });
  vi.restoreAllMocks();
});

function setup(isTouch = true): { input: Input; root: HTMLDivElement; jump: HTMLButtonElement; whack: HTMLButtonElement } {
  const root = document.createElement('div');
  const jump = document.createElement('button');
  const whack = document.createElement('button');
  root.append(jump, whack);
  document.body.append(root);
  Object.defineProperty(root, 'getBoundingClientRect', {
    value: () => ({ left: 0, top: 0, width: 400, height: 300 }),
  });
  const input = new Input(root, { isTouch });
  input.bindButton(jump, 'jump');
  input.bindButton(whack, 'whack');
  inputs.push(input);
  return { input, root, jump, whack };
}

function pointer(type: string, id: number, x = 10, y = 10, pointerType = 'touch'): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: id,
    pointerType,
    clientX: x,
    clientY: y,
  });
}

function gamepad(axes: number[], buttons: number[] = []): Gamepad {
  return {
    connected: true,
    axes,
    buttons: buttons.map((value) => ({ pressed: value > 0.5, value })),
  } as unknown as Gamepad;
}

function setGamepads(pads: (Gamepad | null)[]): void {
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => pads,
  });
}

describe('Input', () => {
  it('clears a held button for every interruption path', () => {
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      const { input, jump } = setup();
      jump.dispatchEvent(pointer('pointerdown', 1));
      expect(input.touchState.jump).toBe(true);
      jump.dispatchEvent(pointer(event, 1));
      expect(input.touchState.jump).toBe(false);
    }
    for (const event of ['blur', 'pagehide']) {
      const { input, jump } = setup();
      jump.dispatchEvent(pointer('pointerdown', 1));
      window.dispatchEvent(new Event(event));
      expect(input.touchState.jump).toBe(false);
    }
    const { input, jump } = setup();
    jump.dispatchEvent(pointer('pointerdown', 1));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(input.touchState.jump).toBe(false);
  });

  it('clears a held stick for every interruption path', () => {
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      const { input, root } = setup();
      root.dispatchEvent(pointer('pointerdown', 1, 20, 100));
      root.dispatchEvent(pointer('pointermove', 1, 70, 100));
      root.dispatchEvent(pointer(event, 1, 70, 100));
      expect(input.touchState.stick.active).toBe(false);
      expect(input.touchState.stick.x).toBe(0);
    }
    for (const event of ['blur', 'pagehide']) {
      const { input, root } = setup();
      root.dispatchEvent(pointer('pointerdown', 1, 20, 100));
      window.dispatchEvent(new Event(event));
      expect(input.touchState.stick.active).toBe(false);
    }
    const { input, root } = setup();
    root.dispatchEvent(pointer('pointerdown', 1, 20, 100));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(input.touchState.stick.active).toBe(false);
  });

  it('allows a stick and whack button to have separate owners', () => {
    const { input, root, whack } = setup();
    root.dispatchEvent(pointer('pointerdown', 1, 30, 100));
    root.dispatchEvent(pointer('pointermove', 1, 86, 100));
    whack.dispatchEvent(pointer('pointerdown', 2, 350, 240));
    expect(input.touchState.stick.active).toBe(true);
    expect(input.touchState.stick.x).toBeCloseTo(1);
    expect(input.touchState.whack).toBe(true);
  });

  it('reports a quick button tap for exactly one sample', () => {
    const { input, jump } = setup();
    jump.dispatchEvent(pointer('pointerdown', 1));
    jump.dispatchEvent(pointer('pointerup', 1));
    expect(input.sample(1 / 60).jump).toBe(true);
    expect(input.sample(1 / 60).jump).toBe(false);
  });

  it('normalises diagonal keyboard movement', () => {
    const { input } = setup();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }));
    const frame = input.sample(1 / 60);
    expect(Math.hypot(frame.moveX, frame.moveY)).toBeCloseTo(1);
  });

  it('applies the radial stick dead zone', () => {
    const { input, root } = setup();
    root.dispatchEvent(pointer('pointerdown', 1, 30, 100));
    root.dispatchEvent(pointer('pointermove', 1, 35, 100));
    expect(input.sample(1 / 60).moveX).toBe(0);
  });

  it('keeps a mouse whack held and reports its initial press', () => {
    const { input, root } = setup(true);
    root.dispatchEvent(pointer('pointerdown', 1, 300, 120, 'mouse'));
    expect(input.sample(1 / 60).whack).toBe(true);
    expect(input.sample(1 / 60).whack).toBe(true);
    root.dispatchEvent(pointer('pointerup', 1, 300, 120, 'mouse'));
    expect(input.sample(1 / 60).whack).toBe(true);
    expect(input.sample(1 / 60).whack).toBe(false);
  });

  it('treats mouse pointers as mouse even when the display is touch capable', () => {
    const { input, root } = setup(true);
    root.dispatchEvent(pointer('pointerdown', 1, 20, 100, 'mouse'));
    expect(input.touchState.stick.active).toBe(false);
    expect(input.sample(1 / 60).whack).toBe(true);
  });

  it('whacks from the keys beside WASD while running', () => {
    for (const code of ['KeyE', 'KeyF', 'KeyJ', 'Enter']) {
      const { input } = setup();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { code }));
      const frame = input.sample(1 / 60);
      expect(frame.whack).toBe(true);
      expect(frame.moveY).toBeGreaterThan(0.7);
      window.dispatchEvent(new KeyboardEvent('keyup', { code }));
      expect(input.sample(1 / 60).whack).toBe(false);
      input.clear();
    }
  });

  it('whacks with the left button while the right one is looking round', () => {
    const { input, root } = setup();
    const mouse = (type: string, x: number, button: number, buttons: number): PointerEvent => new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: 100, button, buttons,
    });
    root.dispatchEvent(mouse('pointerdown', 300, 2, 2));
    expect(input.sample(1 / 60).whack).toBe(false);
    // Browsers report the second button as a move.
    root.dispatchEvent(mouse('pointermove', 320, 0, 3));
    let frame = input.sample(1 / 60);
    expect(frame.whack).toBe(true);
    expect(frame.lookX).toBeCloseTo(0.1);
    root.dispatchEvent(mouse('pointermove', 340, 0, 2));
    frame = input.sample(1 / 60);
    expect(frame.whack).toBe(false);
    expect(frame.lookX).toBeCloseTo(0.1);
    root.dispatchEvent(mouse('pointerup', 340, 2, 0));
    expect(input.sample(1 / 60).whack).toBe(false);
  });

  it('combines keyboard movement with a held mouse whack', () => {
    const { input, root } = setup();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    root.dispatchEvent(pointer('pointerdown', 1, 300, 120, 'mouse'));
    const frame = input.sample(1 / 60);
    expect(frame.moveY).toBe(1);
    expect(frame.whack).toBe(true);
  });

  it('uses the first connected gamepad, rates right-stick look, and pauses once per Start press', () => {
    const { input } = setup();
    const first = gamepad([0, 0, 0, 0]);
    Object.defineProperty(first, 'connected', { value: false });
    const second = gamepad([0, 0, 1, 0], Array.from({ length: 10 }, (_, index) => index === 9 ? 1 : 0));
    setGamepads([first, second]);
    const pause = vi.fn();
    input.onPause(pause);
    const frame = input.sample(0.5);
    expect(frame.lookX).toBeCloseTo(1.3);
    expect(pause).toHaveBeenCalledTimes(1);
    input.sample(0.5);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('uses a radial, rescaled gamepad dead zone', () => {
    const { input } = setup();
    setGamepads([gamepad([0.1, 0.1, 0, 0])]);
    expect(input.sample(1 / 60).moveX).toBe(0);
    setGamepads([gamepad([0.3, 0.4, 0, 0])]);
    const frame = input.sample(1 / 60);
    expect(Math.hypot(frame.moveX, frame.moveY)).toBeCloseTo((0.5 - 0.18) / 0.82);
  });

  it('holds gamepad movement ownership for 500 ms after the stick centres', () => {
    const { input } = setup();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    setGamepads([gamepad([1, 0, 0, 0])]);
    expect(input.sample(1 / 60).moveX).toBe(1);
    setGamepads([gamepad([0, 0, 0, 0])]);
    expect(input.sample(0.25).moveY).toBe(0);
    expect(input.sample(0.26).moveY).toBe(1);
  });

  it('does not arm the Start press after gameplay opens the pause menu first', () => {
    const { input } = setup();
    const reader = new PadReader();
    let current = gamepad([0, 0, 0, 0], Array(10).fill(0));
    const nav = { getGamepads: () => [current] };
    setGamepads([current]);
    reader.poll(nav, 1 / 60, false);

    let paused = false;
    input.onPause(() => { paused = true; });
    current = gamepad([0, 0, 0, 0], Array.from({ length: 10 }, (_, index) => index === 9 ? 1 : 0));
    setGamepads([current]);
    input.sample(1 / 60);
    expect(paused).toBe(true);
    reader.poll(nav, 1 / 60, true);

    current = gamepad([0, 0, 0, 0], Array(10).fill(0));
    setGamepads([current]);
    expect(reader.poll(nav, 1 / 60, true).released.has(9)).toBe(false);
  });

  it('lets a later keyboard edge take ownership from a held gamepad', () => {
    const { input } = setup();
    setGamepads([gamepad([1, 0, 0, 0])]);
    expect(input.sample(1 / 60).moveX).toBe(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    const frame = input.sample(1 / 60);
    expect(input.lastDevice).toBe('keyboard');
    expect(frame.moveX).toBe(0);
    expect(frame.moveY).toBe(1);
  });

  it('latches gamepad controls off after clear until every control is neutral', () => {
    const { input } = setup();
    setGamepads([gamepad([1, 0, 0, 0], [0, 0, 1])]);
    expect(input.sample(1 / 60)).toMatchObject({ moveX: 1, whack: true });
    input.clear();
    expect(input.sample(1 / 60)).toMatchObject({ moveX: 0, whack: false });
    setGamepads([gamepad([0, 0, 0, 0])]);
    expect(input.sample(1 / 60)).toMatchObject({ moveX: 0, whack: false });
    setGamepads([gamepad([0.5, 0, 0, 0])]);
    expect(input.sample(1 / 60).moveX).toBeGreaterThan(0);
  });

  it('does not lock out a worn pad whose stick rests off centre', () => {
    const { input } = setup();
    input.clear();
    setGamepads([gamepad([0.3, 0, 0, 0])]);
    input.sample(1 / 60);
    setGamepads([gamepad([0.3, 0, 0, 0], [1])]);
    expect(input.sample(1 / 60).jump).toBe(true);
  });

  it('recalibrates and clears tilt steering when the screen rotates', () => {
    const { input } = setup();
    const tilt = (input as unknown as { tilt: {
      enabled: boolean; targetX: number; smoothX: number; calibratingUntil: number;
    } }).tilt;
    tilt.enabled = true;
    tilt.targetX = 1;
    tilt.smoothX = 1;
    tilt.calibratingUntil = 0;
    window.dispatchEvent(new Event('orientationchange'));
    expect(tilt.targetX).toBe(0);
    expect(tilt.smoothX).toBe(0);
    expect(tilt.calibratingUntil).toBeGreaterThan(performance.now());
  });

  it('reuses both the input frame and gamepad state objects', () => {
    const { input } = setup();
    const pad = new GamepadInput();
    setGamepads([gamepad([0, 0, 0, 0])]);
    expect(input.sample(1 / 60)).toBe(input.sample(1 / 60));
    expect(pad.sample(navigator, 1 / 60)).toBe(pad.sample(navigator, 1 / 60));
  });

  it('uses client positions for touch look deltas', () => {
    const { input, root } = setup();
    root.dispatchEvent(pointer('pointerdown', 1, 300, 100));
    const move = pointer('pointermove', 1, 320, 90);
    Object.defineProperty(move, 'movementX', { value: 0 });
    Object.defineProperty(move, 'movementY', { value: 0 });
    root.dispatchEvent(move);
    const frame = input.sample(1 / 60);
    expect(frame.lookX).toBeCloseTo(0.1);
    expect(frame.lookY).toBeCloseTo(0.05);
  });

  it('releases a button from window events after capture fails or its element is removed', () => {
    const { input, jump } = setup();
    Object.defineProperty(jump, 'setPointerCapture', {
      configurable: true,
      value: () => { throw new Error('capture refused'); },
    });
    expect(() => jump.dispatchEvent(pointer('pointerdown', 1))).not.toThrow();
    jump.remove();
    window.dispatchEvent(pointer('pointerup', 1));
    expect(input.touchState.jump).toBe(false);
  });

  it('ignores pointer capture refusal on the root surface', () => {
    const { root } = setup();
    Object.defineProperty(root, 'setPointerCapture', {
      configurable: true,
      value: () => { throw new Error('capture refused'); },
    });
    expect(() => root.dispatchEvent(pointer('pointerdown', 1, 300, 120, 'mouse'))).not.toThrow();
  });

  it('keeps a button held until all of its touching pointers leave', () => {
    const { input, whack } = setup();
    whack.dispatchEvent(pointer('pointerdown', 1));
    whack.dispatchEvent(pointer('pointerdown', 2));
    window.dispatchEvent(pointer('pointerup', 1));
    expect(input.touchState.whack).toBe(true);
    window.dispatchEvent(pointer('pointerup', 2));
    expect(input.touchState.whack).toBe(false);
  });

  it('does not suppress clicks through root touchend handling', () => {
    const { root } = setup();
    const event = new Event('touchend', { bubbles: true, cancelable: true });
    expect(root.dispatchEvent(event)).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not make a whack pulse from cancellation or blur', () => {
    const { input, root } = setup();
    root.dispatchEvent(pointer('pointerdown', 1, 300, 120, 'mouse'));
    root.dispatchEvent(pointer('pointercancel', 1, 300, 120, 'mouse'));
    expect(input.sample(1 / 60).whack).toBe(false);
    root.dispatchEvent(pointer('pointerdown', 2, 300, 120, 'mouse'));
    window.dispatchEvent(new Event('blur'));
    expect(input.sample(1 / 60).whack).toBe(false);
  });

  it('adds tilt to an active stick and clamps the result', () => {
    const { input, root } = setup();
    root.dispatchEvent(pointer('pointerdown', 1, 30, 100));
    input.touchState.stick.x = 0.5;
    const tilt = (input as unknown as { tilt: { enabled: boolean; targetX: number; smoothX: number } }).tilt;
    tilt.enabled = true;
    tilt.targetX = 1;
    tilt.smoothX = 1;
    expect(input.sample(1 / 60).moveX).toBe(1);
  });
});
