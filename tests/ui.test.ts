// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsStore } from '../src/core/settings';
import type { FrameListener, GameState, ScreenPoint } from '../src/game';
import { Input } from '../src/input/input';
import type { PlayerState, SimEvent, TargetState } from '../src/sim/types';
import { HINT_KEY, HintTracker, hintPicture, type DragonHint, type HintKind, type PlaceHint, isButtonHint } from '../src/ui/hints';
import { createUi, type UiGame, type UiHandle } from '../src/ui/ui';

const ORIGIN = { x: 0, y: 0, z: 0 };
const STEP = 1 / 60;

function makePlayer(): PlayerState {
  return {
    pos: { x: 0, y: 4, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, bank: 0, mode: 'ground', speed: 0,
    modeTime: 0, swingTime: -1, swingSide: 1, chain: 0, chainHeat: 0, festival: 0, riding: -1, dizzy: 0, perch: -1, swing: 0, flipPitch: 0, flipRoll: 0, coasting: -1,
  };
}

function makeGong(index: number): TargetState {
  return {
    def: { id: 100 + index, kind: 'gong', pos: { x: index, y: 0, z: 0 }, radius: 1, height: 2, scale: 1, yaw: 0, gongIndex: index },
    hitsLeft: 1, alive: true, sinceHit: 99, hitDir: { x: 0, y: 0, z: 1 }, grow: 1, regrowIn: 0, lit: false,
  };
}

interface Rig {
  ui: UiHandle;
  game: UiGame;
  input: Input;
  root: HTMLElement;
  surface: HTMLElement;
  player: PlayerState;
  gongs: TargetState[];
  settings: SettingsStore;
  audioState: { available: boolean; unlocked: boolean; suspended: boolean; blocked: boolean; activeVoices: number };
  calls: string[];
  pads: { value: Gamepad[] };
  frame(events?: SimEvent[], dt?: number): void;
  setTilt: ReturnType<typeof vi.fn>;
}

const rigs: Rig[] = [];

afterEach(() => {
  while (rigs.length > 0) {
    const rig = rigs.pop()!;
    rig.ui.dispose();
    rig.input.dispose();
  }
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(options: {
  isTouch?: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  audioState?: Partial<Rig['audioState']>;
} = {}): Rig {
  const app = document.createElement('div');
  const surface = document.createElement('div');
  const root = document.createElement('div');
  app.append(surface, root);
  document.body.append(app);
  Object.defineProperty(surface, 'getBoundingClientRect', { value: () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 }) });

  let value: GameState = { mode: 'attract', paused: false, reason: null, contextLost: false };
  const listeners = new Set<(state: GameState) => void>();
  const set = (patch: Partial<GameState>): void => {
    value = { ...value, ...patch };
    for (const listener of [...listeners]) listener(value);
  };
  const calls: string[] = [];
  const isTouch = options.isTouch ?? false;
  const input = new Input(surface, { isTouch });
  const setTilt = vi.fn(async (on: boolean) => on);
  (input as unknown as { setTilt: typeof setTilt }).setTilt = setTilt;
  const settings = new SettingsStore(null, false);
  const audioState = {
    available: true, unlocked: true, suspended: false, blocked: false, activeVoices: 0,
    ...options.audioState,
  };
  const player = makePlayer();
  const gongs = [0, 1, 2, 3, 4].map(makeGong);
  const frames = new Set<FrameListener>();
  const controls = { moveY: 0 };
  const pads = { value: [] as Gamepad[] };

  const game: UiGame = {
    state: { get: () => value, subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; } },
    settings,
    input,
    audio: {
      unlock: () => { calls.push('unlock'); },
      get state() { return audioState; },
    },
    haptics: { supported: true, pulse: () => { calls.push('pulse'); } },
    sim: { player, targets: gongs },
    isTouch,
    controls,
    start: () => {
      // The real start() unlocks audio first, inside the same gesture.
      calls.push('unlock', 'start');
      set({ mode: 'playing' });
    },
    pause: (reason = 'user') => { calls.push('pause'); set({ paused: true, reason }); },
    resume: () => { calls.push('resume'); set({ paused: false, reason: null }); },
    onFrame: (fn) => { frames.add(fn); return () => { frames.delete(fn); }; },
    projectToScreen: (_pos, out: ScreenPoint) => { out.x = 200; out.y = 150; out.visible = true; return out; },
  };
  const ui = createUi(root, surface, game, {
    storage: options.storage ?? null,
    reducedMotion: true,
    loop: false,
    navigator: { getGamepads: () => pads.value },
  });
  const rig: Rig = {
    ui, game, input, root, surface, player, gongs, settings, audioState, calls, pads, setTilt,
    frame(events: SimEvent[] = [], dt = STEP) {
      for (const fn of frames) fn(events, dt);
    },
  };
  rigs.push(rig);
  return rig;
}

function key(code: string, target: EventTarget = document.activeElement ?? document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function pointer(type: string, target: EventTarget, pointerType = 'mouse', id = 1): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType, clientX: 300, clientY: 200 }));
}

function q<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`missing ${selector}`);
  return node;
}

function padState(pressed: number[] = [], axes: number[] = [0, 0, 0, 0]): Gamepad {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), touched: false, value: pressed.includes(i) ? 1 : 0 }));
  return { connected: true, axes, buttons, id: 'pad', index: 0, mapping: 'standard', timestamp: 0 } as unknown as Gamepad;
}

/** Press and release pad buttons over two menu frames. */
function padTap(rig: Rig, button: number): void {
  rig.pads.value = [padState([button])];
  rig.ui.tick(STEP);
  rig.pads.value = [padState()];
  rig.ui.tick(STEP);
}

function hit(): SimEvent {
  return { type: 'hit', pos: ORIGIN, dir: { x: 0, y: 0, z: 1 }, id: 1, kind: 'puffball', broke: true, chain: 1, heat: 0.1 };
}

describe('starting', () => {
  it('shows the title over the live world and starts on a click, not on pointerdown alone', () => {
    const rig = setup();
    const title = q(rig.root, '.bb-title');
    expect(rig.ui.screen).toBe('title');
    expect(title.classList.contains('is-shown')).toBe(true);
    expect([...title.querySelectorAll('.bb-word')].map(node => node.textContent)).toEqual(['SLUGGER', 'SLOTH']);
    pointer('pointerdown', q(title, '.bb-play'));
    expect(rig.calls).not.toContain('start');
    q(title, '.bb-play').click();
    expect(rig.calls).toEqual(['unlock', 'start']);
    expect(rig.ui.screen).toBe('playing');
    expect(title.hasAttribute('inert')).toBe(true);
    expect(q(rig.root, '.bb-hud').classList.contains('is-shown')).toBe(true);
  });

  it('offers a trusted sound button when controller-only start leaves audio blocked', () => {
    vi.useFakeTimers();
    const rig = setup({ audioState: { unlocked: true, blocked: true } });
    padTap(rig, 0);
    expect(rig.ui.screen).toBe('playing');
    vi.advanceTimersByTime(999);
    expect(rig.root.querySelector('.bb-sound-help')).toBeNull();
    vi.advanceTimersByTime(1);
    const button = q<HTMLButtonElement>(rig.root, '.bb-sound-help');
    expect(button.getAttribute('aria-label')).toBe('Turn sound on');
    rig.calls.length = 0;
    button.click();
    expect(rig.calls).toEqual(['unlock']);
    expect(rig.root.querySelector('.bb-sound-help')).toBeNull();
  });

  it('a press anywhere on the title starts, but the gear opens settings instead', () => {
    const rig = setup();
    q(rig.root, '.bb-gear').click();
    expect(rig.ui.screen).toBe('settings');
    expect(rig.calls).not.toContain('start');
    expect(q(rig.root, '.bb-back').hidden).toBe(false);
    key('Escape');
    expect(rig.ui.screen).toBe('title');
    q(rig.root, '.bb-title').click();
    expect(rig.ui.screen).toBe('playing');
  });

  it('Space and Enter start without also jumping or whacking', () => {
    for (const code of ['Space', 'Enter']) {
      const rig = setup();
      const event = key(code, document.body);
      expect(event.defaultPrevented).toBe(true);
      expect(rig.ui.screen).toBe('playing');
      const frame = rig.input.sample(STEP);
      expect(frame.jump).toBe(false);
      expect(frame.whack).toBe(false);
      rig.ui.dispose();
      rig.input.dispose();
      rigs.pop();
    }
  });

  it('a gamepad button starts on release', () => {
    const rig = setup();
    rig.pads.value = [padState([0])];
    rig.ui.tick(STEP);
    expect(rig.ui.screen).toBe('title');
    rig.pads.value = [padState()];
    rig.ui.tick(STEP);
    expect(rig.ui.screen).toBe('playing');
    expect(rig.ui.device).toBe('gamepad');
  });

  it('a pad Start that pauses the attract world is treated as play, not as a pause menu', () => {
    const rig = setup();
    rig.game.pause('user');
    expect(rig.game.state.get().paused).toBe(false);
    expect(rig.ui.screen).toBe('title');
  });
});

describe('pause', () => {
  function paused(isTouch = false): Rig {
    const rig = setup({ isTouch });
    q(rig.root, '.bb-play').click();
    rig.game.pause('user');
    return rig;
  }

  it('opens a dialog with focus on the big play button, and play resumes with sound unlocked', () => {
    const rig = paused();
    const panel = q(rig.root, '.bb-pause');
    expect(rig.ui.screen).toBe('paused');
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.getAttribute('aria-modal')).toBe('true');
    expect(q(rig.root, '.bb-hud').hasAttribute('inert')).toBe(true);
    const play = q(panel, '.bb-play');
    expect(document.activeElement).toBe(play);
    rig.calls.length = 0;
    play.click();
    expect(rig.calls).toEqual(['unlock', 'resume']);
    expect(rig.ui.screen).toBe('playing');
    expect(panel.contains(document.activeElement)).toBe(false);
  });

  it('Escape resumes, and menu keys never reach the game', () => {
    const rig = paused();
    key('ArrowUp');
    key('KeyW');
    expect(rig.ui.screen).toBe('paused');
    key('Escape');
    expect(rig.ui.screen).toBe('playing');
    expect(rig.input.sample(STEP).moveY).toBe(0);
  });

  it('the HUD pause button pauses without taking focus', () => {
    const rig = setup();
    q(rig.root, '.bb-title').click();
    const button = q<HTMLButtonElement>(rig.root, '.bb-pausebtn');
    expect(button.tabIndex).toBe(-1);
    button.click();
    expect(rig.ui.screen).toBe('paused');
  });

  it('Tab stays inside the dialog', () => {
    const rig = paused();
    const panel = q(rig.root, '.bb-pause');
    for (let i = 0; i < 12; i += 1) {
      const event = new KeyboardEvent('keydown', { code: 'Tab', bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(panel.contains(document.activeElement)).toBe(true);
    }
  });

  it('shows Buzz only where supported and Tilt only on touch', () => {
    const desk = paused(false);
    expect(q(desk.root, '[data-key="tilt"]').closest('.bb-toggle-cell')!.hasAttribute('hidden')).toBe(true);
    expect(q(desk.root, '[data-key="buzz"]').closest('.bb-toggle-cell')!.hasAttribute('hidden')).toBe(true);
    const phone = paused(true);
    expect(q(phone.root, '[data-key="tilt"]').closest('.bb-toggle-cell')!.hasAttribute('hidden')).toBe(false);
    expect(q(phone.root, '[data-key="buzz"]').closest('.bb-toggle-cell')!.hasAttribute('hidden')).toBe(false);
  });

  it('Tilt asks for permission inside the same tap', () => {
    const rig = paused(true);
    const tilt = q(rig.root, '[data-key="tilt"]');
    tilt.click();
    expect(rig.setTilt).toHaveBeenCalledWith(true);
    expect(rig.settings.get().tilt).toBe(true);
    expect(tilt.getAttribute('aria-checked')).toBe('true');
  });

  it('Tilt switches itself back off when permission is refused', async () => {
    const rig = paused(true);
    rig.setTilt.mockResolvedValueOnce(false);
    const tilt = q(rig.root, '[data-key="tilt"]');
    tilt.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.settings.get().tilt).toBe(false);
    expect(tilt.getAttribute('aria-checked')).toBe('false');
  });
});

describe('presets and sliders', () => {
  it('a sloth face applies its preset immediately and the sliders follow', () => {
    const rig = setup();
    q(rig.root, '.bb-gear').click();
    const calm = q(rig.root, '[data-preset="calm"]');
    calm.click();
    expect(rig.settings.get()).toMatchObject({ preset: 'calm', thrill: 0, shake: 0, hitStop: false });
    expect(calm.getAttribute('aria-pressed')).toBe('true');
    expect(q(rig.root, '[data-preset="fun"]').getAttribute('aria-pressed')).toBe('false');
    expect(q(rig.root, '[role="slider"][data-key="thrill"]').getAttribute('aria-valuenow')).toBe('0');
    q(rig.root, '[data-preset="bonkers"]').click();
    expect(rig.settings.get()).toMatchObject({ preset: 'bonkers', thrill: 1, shake: 1 });
  });

  it('arrow keys step a focused slider; thrill makes the preset custom, sound does not', () => {
    const rig = setup();
    q(rig.root, '.bb-gear').click();
    const thrill = q(rig.root, '[role="slider"][data-key="thrill"]');
    thrill.focus();
    key('ArrowRight');
    expect(rig.settings.get().thrill).toBeCloseTo(0.7, 5);
    expect(rig.settings.get().preset).toBe('custom');
    expect(thrill.getAttribute('aria-valuenow')).toBe('70');
    q(rig.root, '[data-preset="fun"]').click();
    const sound = q(rig.root, '[role="slider"][data-key="sound"]');
    sound.focus();
    key('ArrowLeft');
    key('ArrowLeft');
    expect(rig.settings.get().sound).toBeCloseTo(0.5, 5);
    expect(rig.settings.get().preset).toBe('fun');
    key('End');
    expect(rig.settings.get().sound).toBe(1);
  });

  it('dragging a slider sets the value under the pointer', () => {
    const rig = setup();
    q(rig.root, '.bb-gear').click();
    const music = q(rig.root, '[role="slider"][data-key="music"]');
    const track = q(music, '.bb-track');
    Object.defineProperty(track, 'getBoundingClientRect', { value: () => ({ left: 100, top: 0, width: 200, height: 18, right: 300, bottom: 18 }) });
    music.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, pointerType: 'touch', clientX: 150, clientY: 5 }));
    expect(rig.settings.get().music).toBeCloseTo(0.25, 5);
    music.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 3, pointerType: 'touch', clientX: 400, clientY: 5 }));
    expect(rig.settings.get().music).toBe(1);
    music.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, pointerType: 'touch', clientX: 400, clientY: 5 }));
    music.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 3, pointerType: 'touch', clientX: 100, clientY: 5 }));
    expect(rig.settings.get().music).toBe(1);
  });
});

describe('gamepad navigation', () => {
  it('moves focus with the d-pad, adjusts sliders, chooses with A and resumes with Start', () => {
    const rig = setup();
    q(rig.root, '.bb-play').click();
    // Start is held as the game pauses: its release must not resume straight away.
    rig.pads.value = [padState([9])];
    rig.ui.tick(STEP);
    rig.game.pause('user');
    rig.pads.value = [padState()];
    rig.ui.tick(STEP);
    expect(rig.ui.screen).toBe('paused');
    expect(document.activeElement).toBe(q(rig.root, '.bb-pause .bb-play'));

    padTap(rig, 13);
    expect(document.activeElement).toBe(q(rig.root, '[data-preset="fun"]'));
    padTap(rig, 15);
    expect(document.activeElement).toBe(q(rig.root, '[data-preset="bonkers"]'));
    padTap(rig, 0);
    expect(rig.settings.get().preset).toBe('bonkers');

    padTap(rig, 13);
    const thrill = q(rig.root, '[role="slider"][data-key="thrill"]');
    expect(document.activeElement).toBe(thrill);
    padTap(rig, 14);
    expect(rig.settings.get().thrill).toBeCloseTo(0.9, 5);

    // The left stick works too, with a repeat while held.
    rig.pads.value = [padState([], [0, 0.9, 0, 0])];
    rig.ui.tick(STEP);
    expect(document.activeElement).toBe(q(rig.root, '[role="slider"][data-key="shake"]'));
    rig.ui.tick(0.2);
    expect(document.activeElement).toBe(q(rig.root, '[role="slider"][data-key="shake"]'));
    rig.ui.tick(0.3);
    expect(document.activeElement).toBe(q(rig.root, '[role="slider"][data-key="sound"]'));
    rig.pads.value = [padState()];
    rig.ui.tick(STEP);

    padTap(rig, 9);
    expect(rig.ui.screen).toBe('playing');
    expect(rig.calls.slice(-2)).toEqual(['unlock', 'resume']);
  });

  it('B resumes from pause and closes title settings', () => {
    const rig = setup();
    q(rig.root, '.bb-gear').click();
    padTap(rig, 1);
    expect(rig.ui.screen).toBe('title');
    q(rig.root, '.bb-play').click();
    rig.game.pause('blur');
    padTap(rig, 1);
    expect(rig.ui.screen).toBe('playing');
  });

  it('a held button does nothing while playing', () => {
    const rig = setup();
    q(rig.root, '.bb-play').click();
    padTap(rig, 0);
    padTap(rig, 9);
    expect(rig.ui.screen).toBe('playing');
  });
});

describe('hints', () => {
  const run = (tracker: HintTracker, player: PlayerState, seconds: number, events: SimEvent[] = [], push = 0): HintKind | null => {
    let kind: HintKind | null = null;
    for (let t = 0; t < seconds; t += STEP) kind = tracker.update(player, t === 0 ? events : [], STEP, push);
    return kind;
  };

  it('teaches movement, riding and fire in turn, each once', () => {
    const tracker = new HintTracker(null);
    const player = makePlayer();
    expect(run(tracker, player, 0.5)).toBeNull();
    expect(run(tracker, player, 1)).toBe('whack');
    run(tracker, player, 0.1, [hit()]);
    expect(tracker.done.has('whack')).toBe(true);

    player.speed = 11;
    expect(run(tracker, player, 3)).toBeNull();
    expect(run(tracker, player, 3.2)).toBe('jump');
    run(tracker, player, 0.1, [{ type: 'jump', pos: ORIGIN }]);
    player.mode = 'air';
    player.modeTime = 0.5;
    expect(run(tracker, player, 0.1)).toBeNull();
    player.modeTime = 1.2;
    expect(run(tracker, player, 0.1)).toBe('glide');

    player.mode = 'glide';
    player.modeTime = 0.8;
    expect(run(tracker, player, 0.1, [{ type: 'glideOpen', pos: ORIGIN }])).toBe('dive');
    // Falling steeply without pushing is not the lesson.
    player.pitch = -0.9;
    run(tracker, player, 1);
    expect(tracker.done.has('dive')).toBe(false);
    run(tracker, player, 0.4, [], 1);
    expect(tracker.done.has('dive')).toBe(true);
    expect(run(tracker, player, 0.1, [], 1)).toBe('swoop');
    // Nose up while still pushing does not count; letting go does.
    player.pitch = 0.2;
    run(tracker, player, 0.5, [], 1);
    expect(tracker.done.has('swoop')).toBe(false);
    run(tracker, player, 0.3, [], 0);
    expect(tracker.done.has('swoop')).toBe(true);
    expect(tracker.finished).toBe(false);

    player.mode = 'ground';
    player.pitch = 0;
    (player as PlayerState & { nearUnriddenDragon: boolean }).nearUnriddenDragon = true;
    expect(run(tracker, player, 0.1)).toBe('ride');
    player.riding = 8;
    player.mode = 'glide';
    run(tracker, player, 0.1, [{ type: 'friend', action: 'mount', pos: ORIGIN, id: 8, kind: 'dragon' }]);
    expect(tracker.done.has('ride')).toBe(true);
    expect(run(tracker, player, 2.1)).toBe('fire');
    run(tracker, player, 0.1, [{ type: 'fire', pos: ORIGIN, dir: { x: 0, y: 0, z: 1 }, range: 26, id: 8 }]);
    expect(tracker.done.has('fire')).toBe(true);
    // Every first-island lesson is learnt; the branch, tree, roll and ribbon ones are their own test.
    expect(['whack', 'jump', 'glide', 'dive', 'swoop', 'ride', 'fire'].every(kind => tracker.done.has(kind as HintKind))).toBe(true);

    player.riding = -1;
    player.mode = 'ground';
    (player as PlayerState & { nearUnriddenDragon: boolean }).nearUnriddenDragon = false;
    expect(run(tracker, player, 10)).toBeNull();
  });

  it('teaches letting go of the branch at once, then climbing, rolling and the ribbon', () => {
    const tracker = new HintTracker(null);
    const player = makePlayer() as PlayerState & PlaceHint;
    player.mode = 'hang';
    // Straight away, ahead of everything else, and it stays until he lets go.
    expect(run(tracker, player, STEP)).toBe('hang');
    expect(run(tracker, player, 20)).toBe('hang');
    player.mode = 'air';
    expect(run(tracker, player, STEP)).not.toBe('hang');
    expect(tracker.done.has('hang')).toBe(true);

    player.mode = 'ground';
    run(tracker, player, 0.1, [hit()]);
    player.nearTree = true;
    expect(run(tracker, player, 0.1)).toBe('climb');
    run(tracker, player, 0.1, [{ type: 'perch', action: 'grab', pos: ORIGIN, id: 3 }]);
    expect(tracker.done.has('climb')).toBe(true);
    expect(run(tracker, player, 3)).toBeNull();

    // The roll waits for some seconds of flying.
    player.nearTree = false;
    player.mode = 'glide';
    player.modeTime = 0.3;
    run(tracker, player, 0.1, [{ type: 'glideOpen', pos: ORIGIN }, { type: 'jump', pos: ORIGIN }]);
    for (const kind of ['dive', 'swoop'] as const) tracker.done.add(kind);
    expect(run(tracker, player, 3)).toBeNull();
    expect(run(tracker, player, 3.2)).toBe('roll');
    run(tracker, player, 0.1, [{ type: 'trick', trick: 'roll', side: 1, pos: ORIGIN }]);
    expect(tracker.done.has('roll')).toBe(true);

    // Near the ribbon, the way on; once aboard it is done for good.
    player.nearRibbon = true;
    expect(run(tracker, player, 0.1)).toBe('coaster');
    run(tracker, player, 0.1, [{ type: 'coaster', action: 'board', pos: ORIGIN }]);
    expect(tracker.done.has('coaster')).toBe(true);
    expect(run(tracker, player, 3)).toBeNull();
  });

  it('draws every new lesson for every device', () => {
    for (const kind of ['hang', 'climb', 'roll', 'coaster'] as const) {
      for (const device of ['keyboard', 'gamepad', 'touch'] as const) {
        const html = hintPicture(kind, device);
        expect(html).toContain('<svg');
        expect(html).not.toMatch(/undefined|NaN/);
      }
    }
  });

  it('shows how to climb back on whenever a dragon is waiting, even once learnt', () => {
    const tracker = new HintTracker(null);
    const player = makePlayer() as PlayerState & DragonHint;
    run(tracker, player, 0.1, [hit(), { type: 'jump', pos: ORIGIN }, { type: 'friend', action: 'mount', pos: ORIGIN, id: 8, kind: 'dragon' }]);
    player.nearUnriddenDragon = true;
    expect(run(tracker, player, 3)).toBeNull();
    player.dragonWaiting = true;
    expect(run(tracker, player, 0.1)).toBe('ride');
    run(tracker, player, 0.1, [{ type: 'friend', action: 'mount', pos: ORIGIN, id: 8, kind: 'dragon' }]);
    player.nearUnriddenDragon = false;
    player.dragonWaiting = false;
    player.riding = 8;
    player.mode = 'glide';
    expect(run(tracker, player, 0.1)).toBeNull();
  });

  it('jumping before the hint appears means it never appears', () => {
    const tracker = new HintTracker(null);
    const player = makePlayer();
    player.speed = 11;
    run(tracker, player, 2, [hit(), { type: 'jump', pos: ORIGIN }]);
    expect(run(tracker, player, 10)).toBeNull();
  });

  it('clears the current lesson immediately when rescue begins', () => {
    const tracker = new HintTracker(null);
    const player = makePlayer();
    expect(run(tracker, player, 1.3)).toBe('whack');
    player.mode = 'rescue';
    expect(tracker.update(player, [], STEP)).toBeNull();
  });

  it('remembers finished hints on the device and survives junk storage', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const first = new HintTracker(storage);
    first.update(makePlayer(), [hit()], STEP);
    expect(JSON.parse(store.get(HINT_KEY)!)).toEqual(['whack']);
    expect(new HintTracker(storage).done.has('whack')).toBe(true);
    store.set(HINT_KEY, '{bad');
    expect(new HintTracker(storage).done.size).toBe(0);
    const throwing = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
    expect(() => new HintTracker(throwing).update(makePlayer(), [hit()], STEP)).not.toThrow();
  });

  it('draws pictures for the last device used and fades the hint out for good once done', () => {
    const rig = setup();
    q(rig.root, '.bb-play').click();
    for (let i = 0; i < 90; i += 1) rig.frame();
    expect(rig.ui.hint).toBe('whack');
    const node = q(rig.root, '.bb-hint-whack');
    expect(node.classList.contains('is-shown')).toBe(true);
    expect(node.querySelector('.bb-key')).not.toBeNull();

    rig.pads.value = [padState([], [0, 0, 0.9, 0])];
    rig.ui.tick(STEP);
    rig.frame();
    expect(rig.ui.device).toBe('gamepad');
    expect(node.querySelector('.bb-pad')).not.toBeNull();

    rig.frame([hit()]);
    expect(rig.ui.hint).toBeNull();
    expect(node.classList.contains('is-shown')).toBe(false);
    expect(node.classList.contains('is-done')).toBe(true);
  });

  it('draws the dragon ride and flame pictures without text', () => {
    const rig = setup();
    q(rig.root, '.bb-play').click();
    (rig.player as PlayerState & { nearUnriddenDragon: boolean }).nearUnriddenDragon = true;
    rig.frame();
    expect(rig.ui.hint).toBe('ride');
    const ride = q(rig.root, '.bb-hint-ride');
    expect(ride.querySelector('.is-ride svg')).not.toBeNull();
    expect(ride.textContent?.trim()).toBe('');

    rig.player.riding = 8;
    rig.player.mode = 'glide';
    rig.frame([{ type: 'friend', action: 'mount', pos: ORIGIN, id: 8, kind: 'dragon' }]);
    for (let i = 0; i < 125; i += 1) rig.frame();
    expect(rig.ui.hint).toBe('fire');
    const fire = q(rig.root, '.bb-hint-fire');
    expect(fire.querySelector('.is-flame svg')).not.toBeNull();
    expect(fire.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);

    // Back on the ground with the dragon waiting: the first picture returns, and is visible.
    const player = rig.player as PlayerState & DragonHint;
    player.riding = -1;
    player.mode = 'ground';
    player.nearUnriddenDragon = true;
    player.dragonWaiting = true;
    for (let i = 0; i < 130; i += 1) rig.frame();
    expect(rig.ui.hint).toBe('ride');
    expect(ride.classList.contains('is-shown')).toBe(true);
    expect(ride.classList.contains('is-done')).toBe(false);
  });

  it('on touch the whack button itself pulses', () => {
    const rig = setup({ isTouch: true });
    q(rig.root, '.bb-play').click();
    for (let i = 0; i < 90; i += 1) rig.frame();
    const whack = q(rig.surface, '.bb-touch-whack');
    expect(whack.classList.contains('is-hinting')).toBe(true);
    expect(q(rig.root, '.bb-hint-whack').classList.contains('is-bare')).toBe(true);
    rig.frame([hit()]);
    expect(whack.classList.contains('is-hinting')).toBe(false);
  });
});

describe('HUD', () => {
  it('lights gongs and threads chain beads, with the number only from 5', () => {
    const rig = setup();
    q(rig.root, '.bb-play').click();
    rig.gongs[2]!.lit = true;
    rig.frame();
    const gongs = rig.root.querySelectorAll('.bb-gong');
    expect([...gongs].map(g => g.classList.contains('is-lit'))).toEqual([false, false, true, false, false]);
    const count = q(rig.root, '.bb-chain-count');
    for (let chain = 1; chain <= 12; chain += 1) {
      rig.player.chain = chain;
      rig.frame();
      expect(rig.root.querySelectorAll('.bb-bead.is-on').length).toBe(Math.min(10, chain));
      expect(count.classList.contains('is-on')).toBe(chain >= 5);
    }
    expect(count.textContent).toBe('12');
    rig.player.chain = 0;
    rig.frame();
    expect(q(rig.root, '.bb-chain').classList.contains('is-live')).toBe(false);
  });
});

describe('touch controls', () => {
  it('are bound through the input layer, press at once and release on cancel', () => {
    const rig = setup({ isTouch: true });
    q(rig.root, '.bb-play').click();
    const touch = q(rig.surface, '.bb-touch');
    expect(touch.classList.contains('is-shown')).toBe(true);
    const whack = q(touch, '.bb-touch-whack');
    pointer('pointerdown', whack, 'touch', 7);
    expect(whack.classList.contains('is-down')).toBe(true);
    expect(rig.input.touchState.whack).toBe(true);
    pointer('pointercancel', whack, 'touch', 7);
    expect(rig.input.touchState.whack).toBe(false);
    rig.ui.tick(STEP);
    expect(whack.classList.contains('is-down')).toBe(false);
  });

  it('the jump button turns into a leaf in the air, and hides while paused', () => {
    const rig = setup({ isTouch: true });
    q(rig.root, '.bb-play').click();
    const jump = q(rig.surface, '.bb-touch-jump');
    rig.player.mode = 'glide';
    rig.frame();
    expect(jump.classList.contains('is-air')).toBe(true);
    rig.game.pause('user');
    expect(q(rig.surface, '.bb-touch').classList.contains('is-shown')).toBe(false);
  });
});

it('teaches a phone player to let go of the branch with a hand on the jump button itself', () => {
  expect(isButtonHint('hang', 'touch')).toBe(true);
  expect(isButtonHint('hang', 'keyboard')).toBe(false);
  expect(isButtonHint('climb', 'touch')).toBe(false);
});
