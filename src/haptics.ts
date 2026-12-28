export type HapticKind = 'hit' | 'break' | 'slam' | 'gong' | 'clonk' | 'bop' | 'bounce' | 'fire' | 'mount' | 'bonk' | 'toy' | 'pop' | 'trick' | 'coaster';

export interface Haptics {
  /** heat is the chain heat, 0..1. Ordinary contacts closer together than one swing are dropped; movement and patter have shorter limits. */
  pulse(kind: HapticKind, heat: number): void;
  readonly supported: boolean;
}

interface RumbleActuator {
  playEffect?: (type: string, params: Record<string, number>) => Promise<unknown> | unknown;
}

interface PadLike { vibrationActuator?: RumbleActuator | null }

export interface HapticsNavigator {
  vibrate?: (pattern: number | number[]) => boolean;
  getGamepads?: () => ArrayLike<PadLike | null>;
}

/** Shorter than the quickest repeat swing (0.34 s), so each swing gets at most one pulse. */
const MIN_GAP_MS = 300;

const SHAPES: Readonly<Record<HapticKind, { ms: number; heatMs: number; weak: number; strong: number }>> = {
  hit: { ms: 14, heatMs: 10, weak: 0.45, strong: 0.15 },
  break: { ms: 24, heatMs: 16, weak: 0.6, strong: 0.35 },
  gong: { ms: 40, heatMs: 10, weak: 0.5, strong: 0.45 },
  slam: { ms: 70, heatMs: 20, weak: 0.7, strong: 1 },
  clonk: { ms: 12, heatMs: 0, weak: 0.22, strong: 0.05 },
  bop: { ms: 10, heatMs: 0, weak: 0.3, strong: 0.08 },
  bounce: { ms: 25, heatMs: 0, weak: 0.48, strong: 0.18 },
  fire: { ms: 45, heatMs: 0, weak: 0.32, strong: 0.12 },
  bonk: { ms: 35, heatMs: 0, weak: 0.55, strong: 0.5 },
  mount: { ms: 30, heatMs: 0, weak: 0.5, strong: 0.2 },
  toy: { ms: 9, heatMs: 0, weak: 0.24, strong: 0.05 },
  pop: { ms: 7, heatMs: 0, weak: 0.16, strong: 0.02 },
  trick: { ms: 8, heatMs: 0, weak: 0.2, strong: 0.03 },
  coaster: { ms: 85, heatMs: 0, weak: 0.7, strong: 0.28 },
};

function pads(nav: HapticsNavigator): ArrayLike<PadLike | null> {
  try {
    return nav.getGamepads?.() ?? [];
  } catch {
    return [];
  }
}

export function createHaptics(
  nav: HapticsNavigator | null | undefined,
  now: () => number = () => (typeof performance === 'undefined' ? Date.now() : performance.now()),
): Haptics {
  let last = -Infinity;
  let lastPatter = -Infinity;
  let lastMoment = -Infinity;

  const hasPadRumble = (): boolean => {
    if (!nav) return false;
    const list = pads(nav);
    for (let i = 0; i < list.length; i += 1) {
      if (typeof list[i]?.vibrationActuator?.playEffect === 'function') return true;
    }
    return false;
  };

  return {
    pulse(kind: HapticKind, heat: number): void {
      if (!nav) return;
      const time = now();
      if (kind === 'pop') {
        if (time - lastPatter < 90) return;
        lastPatter = time;
      } else if (kind === 'trick' || kind === 'coaster') {
        if (time - lastMoment < 120) return;
        lastMoment = time;
      } else {
        if (kind !== 'slam' && time - last < MIN_GAP_MS) return;
        last = time;
      }
      const shape = SHAPES[kind];
      const h = Number.isFinite(heat) ? Math.min(1, Math.max(0, heat)) : 0;
      const duration = Math.round(shape.ms + shape.heatMs * h);
      if (typeof nav.vibrate === 'function') {
        try {
          nav.vibrate(duration);
        } catch {
          // Some embedded browsers throw instead of refusing.
        }
      }
      const list = pads(nav);
      for (let i = 0; i < list.length; i += 1) {
        const actuator = list[i]?.vibrationActuator;
        if (typeof actuator?.playEffect !== 'function') continue;
        try {
          const result = actuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration,
            weakMagnitude: Math.min(1, shape.weak + 0.3 * h),
            strongMagnitude: Math.min(1, shape.strong + 0.3 * h),
          });
          if (result instanceof Promise) result.catch(() => undefined);
        } catch {
          // Rumble is a nicety; never let it break a hit.
        }
      }
    },
    get supported(): boolean {
      return Boolean(nav) && (typeof nav?.vibrate === 'function' || hasPadRumble());
    },
  };
}
