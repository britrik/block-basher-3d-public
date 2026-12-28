export type Direction = 'up' | 'down' | 'left' | 'right';

/**
 * Moves focus around a menu laid out as rows. Works without layout information, so it behaves
 * the same in every orientation and in tests: up and down keep the relative column.
 */
export function nextInGrid(rows: readonly (readonly HTMLElement[])[], current: Element | null, dir: Direction): HTMLElement | null {
  const grid = rows.filter(row => row.length > 0);
  if (grid.length === 0) return null;
  let r = -1;
  let c = -1;
  for (let i = 0; i < grid.length && r < 0; i += 1) {
    const index = grid[i]!.indexOf(current as HTMLElement);
    if (index >= 0) { r = i; c = index; }
  }
  if (r < 0) return grid[0]![0]!;
  const row = grid[r]!;
  if (dir === 'left') return row[Math.max(0, c - 1)]!;
  if (dir === 'right') return row[Math.min(row.length - 1, c + 1)]!;
  const nr = dir === 'up' ? Math.max(0, r - 1) : Math.min(grid.length - 1, r + 1);
  if (nr === r) return row[c]!;
  const target = grid[nr]!;
  const relative = row.length > 1 ? c / (row.length - 1) : 0.5;
  return target[Math.round(relative * (target.length - 1))]!;
}

export interface PadEdges {
  connected: boolean;
  /** Buttons that went down this poll. */
  pressed: Set<number>;
  /** Buttons that came up this poll after going down while the menu was listening. */
  released: Set<number>;
  /** Left stick or d-pad direction that should move focus now (with key-style repeat). */
  move: Direction | null;
  /** Any button or stick activity this poll. */
  active: boolean;
}

const REPEAT_FIRST = 0.38;
const REPEAT_NEXT = 0.14;
const D_PAD: ReadonlyArray<[number, Direction]> = [[12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']];

/**
 * Reads the first gamepad for menus. The game loop stops while paused, so menus poll the pad
 * themselves. Activation happens on release, and only for presses that began while listening,
 * so the press that paused never resumes, and a held button never leaks into play.
 */
export class PadReader {
  private readonly held = new Set<number>();
  private readonly armed = new Set<number>();
  private lastDir: Direction | null = null;
  private repeatIn = 0;
  private polled = false;
  private wasListening = false;
  private readonly out: PadEdges = { connected: false, pressed: new Set(), released: new Set(), move: null, active: false };

  poll(nav: Pick<Navigator, 'getGamepads'> | null | undefined, dt: number, listening: boolean): PadEdges {
    const out = this.out;
    out.pressed.clear();
    out.released.clear();
    out.move = null;
    out.active = false;
    const beganListening = this.polled && listening && !this.wasListening;
    this.polled = true;
    this.wasListening = listening;
    let pad: Gamepad | null = null;
    try {
      const pads = nav?.getGamepads?.();
      if (pads) for (const candidate of pads) if (candidate?.connected) { pad = candidate; break; }
    } catch {
      pad = null;
    }
    out.connected = pad !== null;
    if (!pad) {
      this.held.clear();
      this.armed.clear();
      this.lastDir = null;
      return out;
    }
    if (!listening || beganListening) this.armed.clear();
    for (let i = 0; i < pad.buttons.length; i += 1) {
      const button = pad.buttons[i];
      const down = button?.pressed === true || (button?.value ?? 0) > 0.5;
      if (beganListening) {
        if (down) this.held.add(i);
        else this.held.delete(i);
        if (down) out.active = true;
      } else if (down && !this.held.has(i)) {
        this.held.add(i);
        out.pressed.add(i);
        out.active = true;
        if (listening) this.armed.add(i);
      } else if (!down && this.held.has(i)) {
        this.held.delete(i);
        if (this.armed.delete(i) && listening) out.released.add(i);
      }
    }

    let dir: Direction | null = null;
    for (const [index, name] of D_PAD) if (this.held.has(index)) dir = name;
    if (!dir) {
      const x = pad.axes[0] ?? 0;
      const y = pad.axes[1] ?? 0;
      if (Math.max(Math.abs(x), Math.abs(y)) > 0.55) {
        dir = Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up');
      }
    }
    if (dir) out.active = true;
    for (const axis of pad.axes) if (Math.abs(axis) > 0.3) out.active = true;
    if (!dir) {
      this.lastDir = null;
    } else if (dir !== this.lastDir) {
      this.lastDir = dir;
      this.repeatIn = REPEAT_FIRST;
      out.move = dir;
    } else {
      this.repeatIn -= dt;
      if (this.repeatIn <= 0) {
        this.repeatIn = REPEAT_NEXT;
        out.move = dir;
      }
    }
    if (!listening) out.move = null;
    return out;
  }
}
