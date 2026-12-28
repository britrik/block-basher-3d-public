import { clamp } from './math';

export interface Settings {
  thrill: number;
  shake: number;
  sound: number;
  music: number;
  hitStop: boolean;
  buzz: boolean;
  tilt: boolean;
  preset: 'calm' | 'fun' | 'bonkers' | 'custom';
}

export const SETTINGS_KEY = 'sloth-basher-settings';

export const PRESETS: Readonly<Record<'calm' | 'fun' | 'bonkers', Pick<Settings, 'thrill' | 'shake' | 'hitStop'>>> = {
  calm: { thrill: 0, shake: 0, hitStop: false },
  fun: { thrill: 0.6, shake: 0.7, hitStop: true },
  bonkers: { thrill: 1, shake: 1, hitStop: true },
};

const DEFAULTS: Readonly<Settings> = {
  ...PRESETS.fun,
  sound: 0.7,
  music: 0.5,
  buzz: true,
  tilt: false,
  preset: 'fun',
};

export type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;
type StoredValue = Record<string, unknown>;

function isRecord(value: unknown): value is StoredValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPreset(value: unknown): value is Settings['preset'] {
  return value === 'calm' || value === 'fun' || value === 'bonkers' || value === 'custom';
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function hasSavedChoice(value: StoredValue): boolean {
  return isPreset(value.preset)
    || (typeof value.thrill === 'number' && Number.isFinite(value.thrill))
    || (typeof value.shake === 'number' && Number.isFinite(value.shake))
    || typeof value.hitStop === 'boolean'
    || (typeof value.sound === 'number' && Number.isFinite(value.sound))
    || (typeof value.music === 'number' && Number.isFinite(value.music))
    || typeof value.buzz === 'boolean'
    || typeof value.tilt === 'boolean';
}

function decode(value: StoredValue, baseline: Settings): Settings {
  const preset = isPreset(value.preset) ? value.preset : baseline.preset;
  return {
    thrill: numberValue(value.thrill, baseline.thrill),
    shake: numberValue(value.shake, baseline.shake),
    sound: numberValue(value.sound, baseline.sound),
    music: numberValue(value.music, baseline.music),
    hitStop: booleanValue(value.hitStop, baseline.hitStop),
    buzz: booleanValue(value.buzz, baseline.buzz),
    tilt: booleanValue(value.tilt, baseline.tilt),
    preset,
  };
}

export function loadSettings(storage: SettingsStorage | null, prefersReducedMotion: boolean): Settings {
  let stored: StoredValue | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(SETTINGS_KEY);
      const parsed: unknown = raw === null ? null : JSON.parse(raw);
      if (isRecord(parsed)) stored = parsed;
    } catch {
      stored = null;
    }
  }
  const baseline = prefersReducedMotion && !(stored && hasSavedChoice(stored))
    ? { ...DEFAULTS, ...PRESETS.calm, preset: 'calm' as const }
    : { ...DEFAULTS };
  return stored ? decode(stored, baseline) : baseline;
}

export class SettingsStore {
  private settings: Settings;
  private readonly subscribers = new Set<(settings: Readonly<Settings>) => void>();

  constructor(
    private readonly storage: SettingsStorage | null = null,
    prefersReducedMotion = false,
  ) {
    this.settings = loadSettings(storage, prefersReducedMotion);
  }

  get(): Settings {
    return { ...this.settings };
  }

  set(patch: Partial<Settings>): void {
    const next: Settings = {
      thrill: numberValue(patch.thrill, this.settings.thrill),
      shake: numberValue(patch.shake, this.settings.shake),
      sound: numberValue(patch.sound, this.settings.sound),
      music: numberValue(patch.music, this.settings.music),
      hitStop: booleanValue(patch.hitStop, this.settings.hitStop),
      buzz: booleanValue(patch.buzz, this.settings.buzz),
      tilt: booleanValue(patch.tilt, this.settings.tilt),
      preset: isPreset(patch.preset) ? patch.preset : this.settings.preset,
    };
    if ('thrill' in patch || 'shake' in patch) next.preset = 'custom';
    this.commit(next);
  }

  applyPreset(name: 'calm' | 'fun' | 'bonkers'): void {
    this.commit({ ...this.settings, ...PRESETS[name], preset: name });
  }

  subscribe(listener: (settings: Readonly<Settings>) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  private commit(settings: Settings): void {
    this.settings = settings;
    try {
      this.storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Storage can be unavailable in privacy modes.
    }
    for (const subscriber of this.subscribers) subscriber(this.settings);
  }
}
