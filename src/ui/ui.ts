import type { GameAudio } from '../audio';
import type { SettingsStore } from '../core/settings';
import type { FrameListener, GameState, Observable, PauseReason, ScreenPoint } from '../game';
import type { Haptics } from '../haptics';
import type { Input } from '../input/input';
import type { InputFrame, PlayerState, TargetState, Vec3 } from '../sim/types';
import { HintTracker, hintPicture, isButtonHint, type Device, type HintKind } from './hints';
import { soundHighIcon } from './icons';
import { Hud } from './hud';
import { nextInGrid, PadReader, type Direction } from './nav';
import { SettingsPanel } from './settingsPanel';
import { injectStyle } from './style';
import { TitleScreen } from './title';
import { TouchControls } from './touchControls';

export type Screen = 'title' | 'settings' | 'playing' | 'paused';

/** The parts of the game the interface reads or drives. */
export interface UiGame {
  readonly state: Observable<GameState>;
  readonly settings: SettingsStore;
  readonly input: Pick<Input, 'lastDevice' | 'touchState' | 'bindButton' | 'setTilt' | 'recalibrateTilt'>;
  readonly audio: Pick<GameAudio, 'unlock' | 'state'>;
  readonly haptics: Pick<Haptics, 'supported' | 'pulse'>;
  readonly sim: { readonly player: Readonly<PlayerState>; readonly targets: readonly TargetState[] };
  readonly isTouch: boolean;
  readonly controls: Readonly<Pick<InputFrame, 'moveY'>>;
  start(): void;
  pause(reason?: PauseReason): void;
  resume(): void;
  onFrame(listener: FrameListener): () => void;
  projectToScreen(pos: Vec3, out: ScreenPoint): ScreenPoint;
}

export interface UiOptions {
  /** Where finished hints are remembered. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  reducedMotion?: boolean;
  /** Poll the pad and draw the touch stick on requestAnimationFrame. Tests call tick() instead. */
  loop?: boolean;
  navigator?: Pick<Navigator, 'getGamepads'> | null;
}

export interface UiHandle {
  readonly screen: Screen;
  readonly device: Device;
  readonly hints: HintTracker;
  readonly hint: HintKind | null;
  /** One menu frame: gamepad navigation and the floating stick. */
  tick(dt: number): void;
  dispose(): void;
}

const PAD_A = 0;
const PAD_B = 1;
const PAD_START = 9;
const PAD_STARTS_GAME = new Set([0, 1, 2, 3, PAD_START]);
const KEY_DIRS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right',
};
const IGNORED_ON_TITLE = new Set(['Tab', 'Escape', 'KeyP', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'ContextMenu']);
/** Keys that only start the game, rather than also acting in it. */
const CONSUMED_ON_TITLE = new Set(['Space', 'Enter', 'NumpadEnter', 'KeyJ']);

function show(node: HTMLElement, on: boolean): void {
  node.classList.toggle('is-shown', on);
  if (on) {
    node.removeAttribute('inert');
    node.removeAttribute('aria-hidden');
  } else {
    node.setAttribute('inert', '');
    node.setAttribute('aria-hidden', 'true');
  }
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

function hasPadRumble(nav: Pick<Navigator, 'getGamepads'> | null | undefined): boolean {
  try {
    const pads = nav?.getGamepads?.();
    if (!pads) return false;
    for (const pad of pads) {
      const actuator = (pad as (Gamepad & { vibrationActuator?: { playEffect?: unknown } }) | null)?.vibrationActuator;
      if (pad?.connected && typeof actuator?.playEffect === 'function') return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * root holds menus and the HUD and sits beside the input surface; touch buttons go inside surface.
 * Starting and resuming happen inside a click or key press, so sound unlocks in the same gesture.
 */
export function createUi(root: HTMLElement, surface: HTMLElement, game: UiGame, options: UiOptions = {}): UiHandle {
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? window;
  const nav = options.navigator !== undefined ? options.navigator : (typeof navigator === 'undefined' ? null : navigator);
  const reduced = (): boolean => options.reducedMotion ?? prefersReducedMotion();
  injectStyle(doc);
  root.classList.add('bb-ui');
  root.dataset.nav = 'pointer';

  const hints = new HintTracker(options.storage ?? null);
  const pad = new PadReader();
  const gongs = game.sim.targets.filter(t => t.def.kind === 'gong').sort((a, b) => a.def.gongIndex - b.def.gongIndex);

  let settingsOpen = false;
  let screen: Screen | null = null;
  let device: Device = game.isTouch ? 'touch' : 'keyboard';
  let seenInputDevice = game.input.lastDevice;
  let tiltLive = false;
  let hint: HintKind | null = null;
  let disposed = false;
  let soundHelp: HTMLButtonElement | null = null;
  let soundTimer: number | null = null;

  const removeSoundHelp = (): void => {
    if (soundTimer !== null) win.clearTimeout(soundTimer);
    soundTimer = null;
    soundHelp?.remove();
    soundHelp = null;
  };

  const unlockFromSoundHelp = (): void => {
    if (!soundHelp) return;
    game.audio.unlock();
    removeSoundHelp();
  };

  const scheduleSoundHelp = (): void => {
    removeSoundHelp();
    soundTimer = win.setTimeout(() => {
      soundTimer = null;
      if (disposed || screen !== 'playing') return;
      const state = game.audio.state;
      if (!state.available || (state.unlocked && !state.blocked && !state.suspended)) return;
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'bb-btn bb-round bb-sound-help';
      button.setAttribute('aria-label', 'Turn sound on');
      button.innerHTML = soundHighIcon();
      button.addEventListener('click', unlockFromSoundHelp);
      soundHelp = button;
      root.append(button);
    }, 1000);
  };

  // ---- Actions. Each runs synchronously inside the press that caused it. -------------------

  const enableSavedTilt = (): void => {
    if (!game.isTouch || !game.settings.get().tilt) return;
    if (tiltLive) {
      game.input.recalibrateTilt();
      return;
    }
    tiltLive = true;
    game.input.setTilt(true).then(ok => {
      if (ok) return;
      tiltLive = false;
      game.settings.set({ tilt: false });
    }, () => { tiltLive = false; });
  };

  const startGame = (): void => {
    if (game.state.get().mode !== 'attract') return;
    settingsOpen = false;
    enableSavedTilt();
    game.start();
    if (game.state.get().paused) game.resume();
    render();
  };

  const resumeGame = (): void => {
    game.audio.unlock();
    enableSavedTilt();
    game.resume();
  };

  const openSettings = (): void => {
    if (game.state.get().mode !== 'attract') return;
    settingsOpen = true;
    render();
  };

  const closeSettings = (): void => {
    settingsOpen = false;
    render();
  };

  const back = (): void => {
    if (screen === 'paused') resumeGame();
    else if (screen === 'settings') closeSettings();
  };

  const onSwitch = (key: 'buzz' | 'tilt', on: boolean): void => {
    if (key === 'buzz') {
      game.settings.set({ buzz: on });
      if (on) game.haptics.pulse('break', 0.5);
      return;
    }
    if (!on) {
      tiltLive = false;
      void game.input.setTilt(false).catch(() => undefined);
      game.settings.set({ tilt: false });
      return;
    }
    // The permission request must start inside this tap, before anything is awaited.
    tiltLive = true;
    const request = game.input.setTilt(true);
    game.settings.set({ tilt: true });
    request.then(ok => {
      if (ok) return;
      tiltLive = false;
      game.settings.set({ tilt: false });
      panel.refuse('tilt');
    }, () => {
      tiltLive = false;
      game.settings.set({ tilt: false });
      panel.refuse('tilt');
    });
  };

  // ---- Building ------------------------------------------------------------------------------

  const title = new TitleScreen(doc, reduced);
  const panel = new SettingsPanel(doc, {
    settings: game.settings,
    onPlay: () => { if (screen === 'settings') startGame(); else resumeGame(); },
    onBack: closeSettings,
    onSwitch,
  });
  const hud = new Hud(doc, () => game.pause('user'));
  const hintLayer = doc.createElement('div');
  hintLayer.className = 'bb-layer bb-hints';
  hintLayer.setAttribute('aria-hidden', 'true');
  const touch = new TouchControls(doc, surface, game.input);
  root.append(hud.element, hintLayer, title.element, panel.element);

  title.element.addEventListener('click', event => {
    if (title.gear.contains(event.target as Node)) return;
    startGame();
  });
  title.gear.addEventListener('click', event => {
    event.stopPropagation();
    openSettings();
  });

  const unsubscribeSettings = game.settings.subscribe(next => panel.refresh(next));

  // ---- Screens -------------------------------------------------------------------------------

  const menuRows = (): HTMLElement[][] => (screen === 'title' ? title.rows() : panel.rows());
  const menuElement = (): HTMLElement | null => (screen === 'title' ? title.element : screen === 'playing' ? null : panel.element);
  const touchWanted = (): boolean => game.isTouch || device === 'touch';

  function render(): void {
    if (disposed) return;
    const state = game.state.get();
    if (state.mode !== 'attract') settingsOpen = false;
    const next: Screen = state.mode === 'attract' ? (settingsOpen ? 'settings' : 'title') : state.paused ? 'paused' : 'playing';
    show(title.element, next === 'title');
    show(panel.element, next === 'settings' || next === 'paused');
    show(hud.element, next === 'playing');
    show(hintLayer, next === 'playing');
    touch.setVisible(next === 'playing' && touchWanted());
    title.setRunning(next === 'title');
    panel.setWaiting(state.contextLost);
    root.dataset.screen = next;
    if (next === screen) return;
    const previous = screen;
    screen = next;
    if (next === 'playing') scheduleSoundHelp();
    else removeSoundHelp();
    if (next === 'settings' || next === 'paused') {
      panel.setMode(next === 'paused' ? 'pause' : 'title');
      panel.setAvailable('buzz', game.haptics.supported && (game.isTouch || hasPadRumble(nav)));
      panel.setAvailable('tilt', game.isTouch);
      panel.refresh(game.settings.get());
      focus(panel.play);
    } else if (next === 'title') {
      focus(previous === 'settings' ? title.gear : title.play);
    } else {
      // Nothing in a hidden menu may keep focus: a stray Space would press it.
      const active = doc.activeElement as HTMLElement | null;
      if (active && root.contains(active)) active.blur();
    }
  }

  function focus(node: HTMLElement): void {
    try { node.focus({ preventScroll: true }); } catch { node.focus(); }
  }

  const unsubscribeState = game.state.subscribe(state => {
    // The attract world has nothing to pause for the player: a pad Start there means play.
    if (state.mode === 'attract' && state.paused && state.reason === 'user') {
      game.resume();
      return;
    }
    render();
  });

  // ---- Keyboard and pad navigation ----------------------------------------------------------

  const navigate = (dir: Direction): void => {
    const active = doc.activeElement;
    const slider = panel.sliderFor(active);
    if (slider && (dir === 'left' || dir === 'right')) {
      slider.nudge(dir === 'left' ? -1 : 1);
      return;
    }
    const target = nextInGrid(menuRows(), active, dir);
    if (target) focus(target);
  };

  const activate = (): void => {
    const active = doc.activeElement as HTMLElement | null;
    const menu = menuElement();
    if (!active || !menu || !menu.contains(active)) {
      if (screen === 'title') startGame();
      else focus(panel.play);
      return;
    }
    if (panel.sliderFor(active)) return;
    active.click();
  };

  const trapTab = (event: KeyboardEvent): void => {
    event.preventDefault();
    const list = menuRows().flat();
    if (list.length === 0) return;
    const index = list.indexOf(doc.activeElement as HTMLElement);
    const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + list.length) % list.length;
    focus(list[next]!);
  };

  const setNav = (mode: 'key' | 'pointer'): void => {
    if (root.dataset.nav !== mode) root.dataset.nav = mode;
  };

  const setDevice = (next: Device): void => {
    if (next === device) return;
    device = next;
    touch.setVisible(screen === 'playing' && touchWanted());
  };

  // Capture on window runs before the game's own key handling, so menus own their keys.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    setNav('key');
    setDevice('keyboard');
    const code = event.code;
    if (screen === 'playing' || screen === null) return;
    if (screen === 'title') {
      if (code === 'Tab') {
        event.stopPropagation();
        trapTab(event);
        return;
      }
      if (IGNORED_ON_TITLE.has(code) || /^F\d+$/.test(code)) {
        event.stopPropagation();
        return;
      }
      if ((code === 'Enter' || code === 'Space') && doc.activeElement === title.gear) {
        event.stopPropagation();
        return;
      }
      if (CONSUMED_ON_TITLE.has(code) || event.repeat) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (!event.repeat) startGame();
      return;
    }

    event.stopPropagation();
    if (code === 'Tab') {
      trapTab(event);
      return;
    }
    if (code === 'Escape' || code === 'KeyP') {
      event.preventDefault();
      if (!event.repeat) back();
      return;
    }
    const dir = KEY_DIRS[code];
    if (dir) {
      event.preventDefault();
      navigate(dir);
      return;
    }
    const active = doc.activeElement;
    const slider = panel.sliderFor(active);
    if (slider && (code === 'Home' || code === 'End' || code === 'PageUp' || code === 'PageDown')) {
      event.preventDefault();
      if (code === 'Home') slider.commit(0);
      else if (code === 'End') slider.commit(1);
      else slider.nudge(code === 'PageUp' ? 1 : -1);
      return;
    }
    if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space') {
      const menu = menuElement();
      if (!active || active === doc.body || !menu?.contains(active)) {
        event.preventDefault();
        if (!event.repeat) activate();
      } else if (slider) {
        event.preventDefault();
      }
      // Otherwise the focused button presses itself, which is a trusted gesture for sound.
    }
  };

  const onPointerDown = (event: PointerEvent): void => {
    setNav('pointer');
    setDevice(event.pointerType === 'mouse' ? 'keyboard' : 'touch');
    const button = (event.target as Element | null)?.closest?.('.bb-btn');
    if (button) button.classList.add('is-down');
  };
  const onPointerUp = (): void => {
    for (const node of root.querySelectorAll('.bb-btn.is-down')) node.classList.remove('is-down');
  };
  const onSoundGesture = (event: Event): void => {
    if (event.isTrusted) unlockFromSoundHelp();
  };
  // iOS only applies :active styles once a touch listener exists.
  const noop = (): void => undefined;

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keydown', onSoundGesture, true);
  win.addEventListener('pointerdown', onSoundGesture, true);
  win.addEventListener('touchend', onSoundGesture, true);
  root.addEventListener('pointerdown', onPointerDown, true);
  surface.addEventListener('pointerdown', onPointerDown, true);
  win.addEventListener('pointerup', onPointerUp, true);
  win.addEventListener('pointercancel', onPointerUp, true);
  win.addEventListener('blur', onPointerUp);
  doc.addEventListener('touchstart', noop, { passive: true });

  // ---- Per-frame: HUD, hints, touch ---------------------------------------------------------

  const hintNodes = new Map<HintKind, { node: HTMLElement; inner: HTMLElement; device: Device | null }>();
  const slothPoint: ScreenPoint = { x: 0, y: 0, visible: false };
  const slothHead: Vec3 = { x: 0, y: 0, z: 0 };
  const slothEdge: ScreenPoint = { x: 0, y: 0, visible: false };
  /** How far from his head, in pixels, a card must sit to stay clear of his face and body. */
  const faceClearance = (): number => {
    let reach = 0;
    for (let axis = 0; axis < 2; axis += 1) {
      const dx = axis === 0 ? 0.85 : 0;
      const dz = axis === 1 ? 0.85 : 0;
      slothHead.x += dx;
      slothHead.z += dz;
      game.projectToScreen(slothHead, slothEdge);
      slothHead.x -= dx;
      slothHead.z -= dz;
      if (slothEdge.visible) reach = Math.max(reach, Math.hypot(slothEdge.x - slothPoint.x, slothEdge.y - slothPoint.y));
    }
    return Math.max(56, reach + 20);
  };

  const hintNode = (kind: HintKind): { node: HTMLElement; inner: HTMLElement; device: Device | null } => {
    let entry = hintNodes.get(kind);
    if (!entry) {
      const node = doc.createElement('div');
      node.className = `bb-hint bb-hint-${kind}`;
      const inner = doc.createElement('div');
      inner.className = 'bb-hint-inner';
      node.append(inner);
      hintLayer.append(node);
      entry = { node, inner, device: null };
      hintNodes.set(kind, entry);
    }
    return entry;
  };

  const placeHint = (node: HTMLElement, kind: HintKind): void => {
    const bounds = root.getBoundingClientRect();
    const width = bounds.width || win.innerWidth;
    const height = bounds.height || win.innerHeight;
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    let x: number;
    let y: number;
    const touchHint = device === 'touch' && touchWanted();
    if (touchHint) {
      const anchor = kind === 'whack' ? touch.whack : kind === 'dive' || kind === 'swoop' || kind === 'roll' || kind === 'coaster' ? null : touch.jump;
      if (anchor) {
        // The hand sits over the lower left of the button, fingertip on it.
        const r = anchor.getBoundingClientRect();
        if (!isButtonHint(kind, device)) {
          // A card of pictures goes above the button, never over it: he needs to press it.
          x = Math.min(Math.max(16, r.right - bounds.left - w), Math.max(16, width - 16 - w));
          y = Math.max(76, r.top - bounds.top - h - 14);
          node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
          return;
        }
        x = r.left - bounds.left + r.width * 0.42 - w * 0.5;
        y = r.top - bounds.top + r.height * 0.5;
        node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        return;
      } else {
        x = 24;
        y = height - 200 - h;
      }
    } else {
      const player = game.sim.player;
      slothHead.x = player.pos.x;
      slothHead.y = player.pos.y + 1.1;
      slothHead.z = player.pos.z;
      game.projectToScreen(slothHead, slothPoint);
      const sx = slothPoint.visible ? slothPoint.x : width / 2;
      const sy = slothPoint.visible ? slothPoint.y : height * 0.6;
      // Up close (hanging, say) he is big on screen: stand off by his size, not a fixed step.
      const clear = slothPoint.visible ? faceClearance() : 56;
      x = sx + clear;
      if (x + w > width - 16) x = sx - clear - w;
      y = sy - h / 2;
    }
    x = Math.min(Math.max(16, x), Math.max(16, width - 16 - w));
    y = Math.min(Math.max(110, y), Math.max(110, height - 16 - h));
    node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  };

  const showHint = (kind: HintKind | null): void => {
    const previous = hint;
    hint = kind;
    for (const [name, entry] of hintNodes) {
      const on = name === kind;
      entry.node.classList.toggle('is-shown', on);
      // A lesson can come round again (a waiting dragon), so its goodbye must not hide it.
      if (on) entry.node.classList.remove('is-done');
      if (!on && name === previous && hints.done.has(name)) entry.node.classList.add('is-done');
    }
    const touchTarget = device === 'touch' && touchWanted() && kind
      ? (kind === 'whack' ? 'whack' : kind === 'jump' || kind === 'glide' || kind === 'hang' || kind === 'climb' ? 'jump' : null)
      : null;
    touch.setHint(touchTarget);
    if (!kind) return;
    const entry = hintNode(kind);
    if (entry.device !== device) {
      entry.device = device;
      entry.inner.innerHTML = hintPicture(kind, device);
      entry.node.classList.toggle('is-bare', isButtonHint(kind, device));
    }
    entry.node.classList.add('is-shown');
    placeHint(entry.node, kind);
  };

  const unsubscribeFrame = game.onFrame((events, dt) => {
    if (disposed || screen !== 'playing') return;
    if (game.input.lastDevice !== seenInputDevice) {
      seenInputDevice = game.input.lastDevice;
      setDevice(seenInputDevice);
    }
    const player = game.sim.player;
    hud.update(player, gongs);
    touch.setAirborne(player.mode === 'air' || player.mode === 'glide');
    showHint(hints.update(player, events, dt, game.controls.moveY));
  });

  // ---- Menu loop ----------------------------------------------------------------------------

  const tick = (dt: number): void => {
    if (disposed) return;
    touch.update();
    const listening = screen !== 'playing' && screen !== null;
    const edges = pad.poll(nav, dt, listening);
    if (edges.active) {
      setNav('key');
      setDevice('gamepad');
    }
    if (!listening) return;
    if (edges.move) navigate(edges.move);
    for (const button of edges.released) {
      if (screen === 'title') {
        if (button === PAD_A && doc.activeElement === title.gear) openSettings();
        else if (PAD_STARTS_GAME.has(button)) startGame();
        return;
      }
      if (button === PAD_A) activate();
      else if (button === PAD_B) back();
      else if (button === PAD_START) {
        if (screen === 'settings') startGame();
        else resumeGame();
      }
      return;
    }
  };

  let raf = 0;
  let last = -1;
  const loop = (now: number): void => {
    if (disposed) return;
    raf = win.requestAnimationFrame(loop);
    const dt = last < 0 ? 0 : Math.min(0.1, (now - last) / 1000);
    last = now;
    tick(dt);
  };
  if (options.loop ?? typeof win.requestAnimationFrame === 'function') raf = win.requestAnimationFrame(loop);

  render();

  return {
    get screen(): Screen { return screen ?? 'title'; },
    get device(): Device { return device; },
    get hint(): HintKind | null { return hint; },
    hints,
    tick,
    dispose(): void {
      disposed = true;
      if (raf) win.cancelAnimationFrame(raf);
      unsubscribeSettings();
      unsubscribeState();
      unsubscribeFrame();
      title.dispose();
      touch.dispose();
      removeSoundHelp();
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('keydown', onSoundGesture, true);
      win.removeEventListener('pointerdown', onSoundGesture, true);
      win.removeEventListener('touchend', onSoundGesture, true);
      root.removeEventListener('pointerdown', onPointerDown, true);
      surface.removeEventListener('pointerdown', onPointerDown, true);
      win.removeEventListener('pointerup', onPointerUp, true);
      win.removeEventListener('pointercancel', onPointerUp, true);
      win.removeEventListener('blur', onPointerUp);
      doc.removeEventListener('touchstart', noop);
      for (const node of [hud.element, hintLayer, title.element, panel.element]) node.remove();
      root.classList.remove('bb-ui');
    },
  };
}
