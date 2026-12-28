import type { Settings, SettingsStore } from '../core/settings';
import {
  backIcon, buzzIcon, musicHighIcon, musicLowIcon, playIcon, shakeHighIcon, shakeLowIcon, slothFace,
  soundHighIcon, soundLowIcon, thrillHighIcon, thrillLowIcon, tiltIcon, type FaceKind,
} from './icons';

export type PresetName = 'calm' | 'fun' | 'bonkers';
export type SliderKey = 'thrill' | 'shake' | 'sound' | 'music';
type SwitchKey = 'buzz' | 'tilt';

const PRESET_FACES: ReadonlyArray<[PresetName, FaceKind, string]> = [
  ['calm', 'sleepy', 'Calm'],
  ['fun', 'smiling', 'Fun'],
  ['bonkers', 'wild', 'Bonkers'],
];

const SLIDERS: ReadonlyArray<[SliderKey, string, () => string, () => string]> = [
  ['thrill', 'Thrill', thrillLowIcon, thrillHighIcon],
  ['shake', 'Shake', shakeLowIcon, shakeHighIcon],
  ['sound', 'Sound', soundLowIcon, soundHighIcon],
  ['music', 'Music', musicLowIcon, musicHighIcon],
];

export const SLIDER_STEP = 0.1;

function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document, tag: K, className: string, attrs: Record<string, string> = {}, html = '',
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (html) node.innerHTML = html;
  return node;
}

/** Restart a one-shot CSS animation class. */
export function replay(node: Element, className: string): void {
  node.classList.remove(className);
  void (node as HTMLElement).offsetWidth;
  node.classList.add(className);
}

export class Slider {
  readonly element: HTMLElement;
  readonly row: HTMLElement;
  private readonly track: HTMLElement;
  private value = 0;
  private dragging: number | null = null;

  constructor(doc: Document, readonly key: SliderKey, label: string, low: string, high: string, private readonly onInput: (key: SliderKey, value: number) => void) {
    const row = make(doc, 'div', 'bb-slider-row');
    this.element = make(doc, 'div', 'bb-slider bb-focusable', {
      role: 'slider', tabindex: '0', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100',
      'aria-orientation': 'horizontal', 'data-key': key,
    });
    this.element.innerHTML = `<span class="bb-slider-end">${low}</span>`
      + '<span class="bb-track"><span class="bb-track-fill"></span><span class="bb-thumb"></span></span>'
      + `<span class="bb-slider-end">${high}</span>`;
    this.track = this.element.querySelector('.bb-track')!;
    row.append(this.element, make(doc, 'span', 'bb-label', { 'aria-hidden': 'true' }, label));
    this.row = row;
    this.element.addEventListener('pointerdown', this.down);
    this.element.addEventListener('pointermove', this.move);
    this.element.addEventListener('pointerup', this.up);
    this.element.addEventListener('pointercancel', this.up);
    this.element.addEventListener('lostpointercapture', this.up);
  }

  get current(): number { return this.value; }

  set(value: number): void {
    const v = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
    this.value = v;
    this.element.style.setProperty('--v', v.toFixed(3));
    this.element.setAttribute('aria-valuenow', String(Math.round(v * 100)));
  }

  /** Keyboard and pad: one step left or right, snapped to the step grid. */
  nudge(direction: -1 | 1): void {
    const next = Math.round((this.value + direction * SLIDER_STEP) / SLIDER_STEP) * SLIDER_STEP;
    this.commit(next);
    replay(this.element, 'is-nudged');
  }

  commit(value: number): void {
    const v = Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
    this.set(v);
    this.onInput(this.key, v);
  }

  private fromPointer(event: PointerEvent): void {
    const rect = this.track.getBoundingClientRect();
    if (rect.width <= 0) return;
    this.commit((event.clientX - rect.left) / rect.width);
  }

  private down = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    this.dragging = event.pointerId;
    this.element.classList.add('is-dragging');
    try { this.element.setPointerCapture?.(event.pointerId); } catch { /* Optional. */ }
    this.element.focus({ preventScroll: true });
    this.fromPointer(event);
  };

  private move = (event: PointerEvent): void => {
    if (this.dragging === event.pointerId) this.fromPointer(event);
  };

  private up = (event: PointerEvent): void => {
    if (this.dragging !== event.pointerId) return;
    this.dragging = null;
    this.element.classList.remove('is-dragging');
  };
}

export interface SettingsPanelDeps {
  settings: SettingsStore;
  onPlay(): void;
  onBack(): void;
  /** Called synchronously inside the tap, so a permission prompt is allowed. */
  onSwitch(key: SwitchKey, on: boolean): void;
  onPreset?(name: PresetName): void;
}

/** Pause and settings: one big play button, three sloth faces, four picture sliders, two switches. */
export class SettingsPanel {
  readonly element: HTMLElement;
  readonly play: HTMLButtonElement;
  readonly back: HTMLButtonElement;
  readonly cards = new Map<PresetName, HTMLButtonElement>();
  readonly sliders: Slider[] = [];
  readonly switches = new Map<SwitchKey, HTMLButtonElement>();
  private readonly switchCells = new Map<SwitchKey, HTMLElement>();
  private readonly toggles: HTMLElement;

  constructor(doc: Document, private readonly deps: SettingsPanelDeps) {
    this.element = make(doc, 'div', 'bb-layer bb-pause', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Paused' });
    const sheet = make(doc, 'div', 'bb-sheet');
    this.back = make(doc, 'button', 'bb-btn bb-round bb-back bb-focusable', { type: 'button', 'aria-label': 'Back' }, backIcon());
    this.play = make(doc, 'button', 'bb-btn bb-play bb-play-pause bb-focusable', { type: 'button', 'aria-label': 'Play' }, playIcon());
    this.back.addEventListener('click', () => this.deps.onBack());
    this.play.addEventListener('click', () => this.deps.onPlay());

    const main = make(doc, 'div', 'bb-sheet-main');
    const playWrap = make(doc, 'div', 'bb-play-wrap');
    playWrap.append(this.play);
    const presets = make(doc, 'div', 'bb-presets', { role: 'group', 'aria-label': 'How wild' });
    for (const [name, face, label] of PRESET_FACES) {
      const cell = make(doc, 'div', 'bb-card-cell');
      const card = make(doc, 'button', `bb-btn bb-card bb-focusable bb-card-${name}`, { type: 'button', 'aria-label': label, 'aria-pressed': 'false', 'data-preset': name }, slothFace(face));
      card.addEventListener('click', () => {
        this.deps.settings.applyPreset(name);
        replay(card, 'is-boing');
        this.deps.onPreset?.(name);
      });
      this.cards.set(name, card);
      cell.append(card, make(doc, 'span', 'bb-label', { 'aria-hidden': 'true' }, label));
      presets.append(cell);
    }
    main.append(playWrap, presets);

    const board = make(doc, 'div', 'bb-board');
    for (const [key, label, low, high] of SLIDERS) {
      const slider = new Slider(doc, key, label, low(), high(), (k, v) => this.deps.settings.set({ [k]: v } as Partial<Settings>));
      this.sliders.push(slider);
      board.append(slider.row);
    }
    this.toggles = make(doc, 'div', 'bb-toggles');
    for (const [key, label, icon] of [['buzz', 'Buzz', buzzIcon], ['tilt', 'Tilt', tiltIcon]] as const) {
      const cell = make(doc, 'div', 'bb-toggle-cell');
      const button = make(doc, 'button', 'bb-btn bb-toggle bb-focusable', { type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': label, 'data-key': key },
        `<span class="bb-toggle-icon">${icon()}</span><span class="bb-switch"><span class="bb-knob"></span></span>`);
      button.addEventListener('click', () => {
        const on = button.getAttribute('aria-checked') !== 'true';
        button.setAttribute('aria-checked', String(on));
        this.deps.onSwitch(key, on);
      });
      this.switches.set(key, button);
      this.switchCells.set(key, cell);
      cell.append(button, make(doc, 'span', 'bb-label', { 'aria-hidden': 'true' }, label));
      this.toggles.append(cell);
    }
    board.append(this.toggles);
    sheet.append(main, board);
    this.element.append(this.back, sheet);
    this.refresh(deps.settings.get());
  }

  setMode(mode: 'pause' | 'title'): void {
    this.element.dataset.mode = mode;
    this.element.setAttribute('aria-label', mode === 'pause' ? 'Paused' : 'Settings');
    this.back.hidden = mode !== 'title';
  }

  setAvailable(key: SwitchKey, available: boolean): void {
    this.switchCells.get(key)!.hidden = !available;
    this.toggles.hidden = [...this.switchCells.values()].every(cell => cell.hidden);
  }

  setWaiting(waiting: boolean): void {
    this.play.classList.toggle('is-waiting', waiting);
  }

  /** Mark a switch as refused, then show its real state. */
  refuse(key: SwitchKey): void {
    const button = this.switches.get(key)!;
    button.setAttribute('aria-checked', 'false');
    replay(button, 'is-refused');
  }

  refresh(settings: Readonly<Settings>): void {
    for (const [name, card] of this.cards) {
      const on = settings.preset === name;
      card.setAttribute('aria-pressed', String(on));
      card.classList.toggle('is-picked', on);
    }
    for (const slider of this.sliders) slider.set(settings[slider.key]);
    this.switches.get('buzz')!.setAttribute('aria-checked', String(settings.buzz));
    this.switches.get('tilt')!.setAttribute('aria-checked', String(settings.tilt));
  }

  /** Focus rows for keyboard and pad navigation, visible elements only. */
  rows(): HTMLElement[][] {
    const top = this.back.hidden ? [this.play] : [this.back, this.play];
    const rows: HTMLElement[][] = [top, [...this.cards.values()]];
    for (const slider of this.sliders) rows.push([slider.element]);
    rows.push([...this.switches.entries()].filter(([key]) => !this.switchCells.get(key)!.hidden).map(([, b]) => b));
    return rows;
  }

  sliderFor(node: Element | null): Slider | null {
    for (const slider of this.sliders) if (slider.element === node) return slider;
    return null;
  }
}
