/** E and F sit beside WASD, so he can be whacked along on the run with one hand. */
const WHACK_KEYS = ['KeyE', 'KeyF', 'KeyJ', 'Enter'] as const;
const isWhackKey = (code: string): boolean => (WHACK_KEYS as readonly string[]).includes(code);

export class KeyboardInput {
  private readonly held = new Set<string>();
  private readonly order = new Map<string, number>();
  private presses = 0;
  /** Pressed since the last frame, and let go and pressed again since it. */
  private readonly tapped = new Set<string>();
  private readonly retapped = new Set<string>();
  private readonly released = new Set<string>();
  private jumpPulse = false;
  private whackPulse = false;
  private readonly onActivity: () => void;

  constructor(private readonly target: EventTarget, onActivity: () => void, private readonly onPause: () => void, private readonly onGesture: (event: KeyboardEvent) => void) {
    this.onActivity = onActivity;
    target.addEventListener('keydown', this.keyDown as EventListener);
    target.addEventListener('keyup', this.keyUp as EventListener);
  }

  get moveX(): number { return this.axis('KeyD', 'ArrowRight', 'KeyA', 'ArrowLeft'); }
  get moveY(): number { return this.axis('KeyW', 'ArrowUp', 'KeyS', 'ArrowDown'); }
  get jump(): boolean { return this.down('Space') || this.jumpPulse; }
  get whack(): boolean { return WHACK_KEYS.some(code => this.down(code)) || this.whackPulse; }

  consumePulses(): void {
    this.jumpPulse = false;
    this.whackPulse = false;
    // A tap already over has yet to show its letting go, and a second one its press.
    this.released.clear();
    for (const code of this.tapped) if (!this.held.has(code) && !this.retapped.has(code)) this.released.add(code);
    this.tapped.clear();
    for (const code of this.retapped) this.tapped.add(code);
    this.retapped.clear();
  }
  clear(): void {
    this.held.clear();
    this.jumpPulse = false;
    this.whackPulse = false;
    this.tapped.clear();
    this.retapped.clear();
    this.released.clear();
  }
  dispose(): void {
    this.target.removeEventListener('keydown', this.keyDown as EventListener);
    this.target.removeEventListener('keyup', this.keyUp as EventListener);
  }

  /**
   * Of two opposite keys the one pressed last wins, so tapping back works with forward held down. A
   * tap too quick for the frame rate still shows for one frame, and so does letting go between two.
   */
  private axis(plus: string, plusToo: string, minus: string, minusToo: string): number {
    const of = (a: string, b: string): number => Math.max(this.pressedAt(a), this.pressedAt(b));
    const forth = of(plus, plusToo);
    const back = of(minus, minusToo);
    if (forth === 0 && back === 0) return 0;
    const again = forth > back ? [plus, plusToo] : [minus, minusToo];
    if (again.some(code => this.retapped.has(code))) return 0;
    return forth > back ? 1 : -1;
  }

  /** The order in which a key now down, or tapped since the last frame, was pressed; 0 if neither. */
  private pressedAt(code: string): number {
    return this.held.has(code) || this.tapped.has(code) ? this.order.get(code) ?? 0 : 0;
  }

  private down(code: string): boolean { return this.held.has(code); }
  private keyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
    this.onGesture(event);
    if (event.repeat) return;
    this.onActivity();
    this.held.add(event.code);
    this.order.set(event.code, ++this.presses);
    this.tapped.add(event.code);
    if (this.released.has(event.code)) this.retapped.add(event.code);
    if (event.code === 'Space') this.jumpPulse = true;
    if (isWhackKey(event.code)) this.whackPulse = true;
    if (event.code === 'Escape' || event.code === 'KeyP') this.onPause();
  };
  private keyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
    if (this.held.delete(event.code)) this.released.add(event.code);
  };
}
