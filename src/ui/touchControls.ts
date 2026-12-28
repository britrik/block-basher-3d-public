import type { Input } from '../input/input';
import { jumpIcon, leafIcon, stickStarIcon } from './icons';

type TouchInput = Pick<Input, 'bindButton' | 'touchState'>;

const STICK_RADIUS = 56;
const DEAD_ZONE = 0.18;

/**
 * On-screen controls. They live inside the input surface and are bound through Input.bindButton,
 * so the input layer owns every pointer. This class only draws: pressed looks, the floating stick
 * and the jump button turning into a leaf in the air.
 */
export class TouchControls {
  readonly element: HTMLElement;
  readonly whack: HTMLButtonElement;
  readonly jump: HTMLButtonElement;
  private readonly stick: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly rest: HTMLElement;
  private readonly unbind: Array<() => void> = [];
  private readonly pressed = new Map<HTMLElement, Set<number>>();
  private stickShown = false;
  private visible = false;
  private airborne = false;

  constructor(doc: Document, private readonly surface: HTMLElement, private readonly input: TouchInput) {
    this.element = doc.createElement('div');
    this.element.className = 'bb-touch';
    this.element.setAttribute('aria-hidden', 'true');

    this.rest = doc.createElement('div');
    this.rest.className = 'bb-stick-rest';
    this.stick = doc.createElement('div');
    this.stick.className = 'bb-stick';
    this.knob = doc.createElement('div');
    this.knob.className = 'bb-stick-knob';
    this.stick.append(this.knob);

    this.whack = this.makeButton(doc, 'bb-touch-whack', 'Whack', `<span class="bb-face-icon">${stickStarIcon()}</span>`);
    this.jump = this.makeButton(doc, 'bb-touch-jump', 'Jump',
      `<span class="bb-face-icon bb-jump-up">${jumpIcon()}</span><span class="bb-face-icon bb-jump-leaf">${leafIcon()}</span>`);
    this.element.append(this.rest, this.stick, this.jump, this.whack);
    surface.append(this.element);

    this.unbind.push(input.bindButton(this.whack, 'whack'), input.bindButton(this.jump, 'jump'));
    for (const button of [this.whack, this.jump]) this.watchPress(button);
    window.addEventListener('blur', this.releaseAll);
  }

  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    this.element.classList.toggle('is-shown', on);
    if (!on) this.releaseAll();
  }

  setAirborne(on: boolean): void {
    if (on === this.airborne) return;
    this.airborne = on;
    this.jump.classList.toggle('is-air', on);
  }

  setHint(target: 'whack' | 'jump' | null): void {
    this.whack.classList.toggle('is-hinting', target === 'whack');
    this.jump.classList.toggle('is-hinting', target === 'jump');
  }

  /** Once per frame: follow the thumb, and drop pressed looks the input layer has released. */
  update(): void {
    const state = this.input.touchState;
    // The input layer is the source of truth: blur, page hide and cancel all release there.
    if (!state.whack) this.release(this.whack);
    if (!state.jump) this.release(this.jump);

    const stick = state.stick;
    const active = this.visible && stick.active;
    if (active !== this.stickShown) {
      this.stickShown = active;
      this.stick.classList.toggle('is-active', active);
      this.rest.classList.toggle('is-hidden', active);
    }
    if (!active) return;
    const rect = this.surface.getBoundingClientRect();
    const x = stick.ox - rect.left;
    const y = stick.oy - rect.top;
    this.stick.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    const magnitude = Math.hypot(stick.x, stick.y);
    const reach = magnitude > 0 ? (DEAD_ZONE + (1 - DEAD_ZONE) * Math.min(1, magnitude)) * STICK_RADIUS / magnitude : 0;
    this.knob.style.transform = `translate3d(${(stick.x * reach).toFixed(1)}px, ${(-stick.y * reach).toFixed(1)}px, 0)`;
  }

  dispose(): void {
    for (const off of this.unbind) off();
    window.removeEventListener('blur', this.releaseAll);
    this.element.remove();
  }

  private makeButton(doc: Document, className: string, label: string, html: string): HTMLButtonElement {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = `bb-touch-btn ${className}`;
    button.tabIndex = -1;
    button.setAttribute('aria-label', label);
    button.innerHTML = html;
    return button;
  }

  /** The pressed look goes on in the same event as the press: no waiting for a frame. */
  private watchPress(button: HTMLElement): void {
    const ids = new Set<number>();
    this.pressed.set(button, ids);
    const down = (event: PointerEvent): void => {
      ids.add(event.pointerId);
      button.classList.add('is-down');
      // A ring that plays out even when the tap is shorter than a frame.
      button.classList.remove('is-pop');
      void button.offsetWidth;
      button.classList.add('is-pop');
    };
    const up = (event: PointerEvent): void => {
      ids.delete(event.pointerId);
      if (ids.size === 0) button.classList.remove('is-down');
    };
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('lostpointercapture', up);
    this.unbind.push(() => {
      button.removeEventListener('pointerdown', down);
      button.removeEventListener('pointerup', up);
      button.removeEventListener('pointercancel', up);
      button.removeEventListener('lostpointercapture', up);
    });
  }

  private release(button: HTMLElement): void {
    this.pressed.get(button)?.clear();
    button.classList.remove('is-down');
  }

  private releaseAll = (): void => {
    for (const button of this.pressed.keys()) this.release(button);
  };
}
