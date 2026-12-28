import { describe, expect, it } from 'vitest';
import { loadSettings, SETTINGS_KEY, SettingsStore, type SettingsStorage } from '../src/core/settings';

function storage(value: string | null): SettingsStorage {
  return { getItem: () => value, setItem: () => undefined };
}

describe('settings', () => {
  it('uses defaults when storage throws or contains invalid JSON', () => {
    const throwing: SettingsStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    };
    expect(loadSettings(throwing, false).preset).toBe('fun');
    expect(loadSettings(storage('{bad'), false).preset).toBe('fun');
  });

  it('clamps numeric values and falls back for junk fields independently', () => {
    const settings = loadSettings(storage('{"thrill":9,"shake":"x"}'), false);
    expect(settings.thrill).toBe(1);
    expect(settings.shake).toBe(0.7);
  });

  it('starts calm for reduced motion unless a saved choice exists', () => {
    expect(loadSettings(null, true).preset).toBe('calm');
    expect(loadSettings(storage('{"preset":"bonkers"}'), true).preset).toBe('bonkers');
  });

  it('saves only after a player change and makes intensity changes custom', () => {
    const writes: Array<[string, string]> = [];
    const store = new SettingsStore({
      getItem: () => null,
      setItem: (key, value) => writes.push([key, value]),
    }, false);
    expect(writes).toHaveLength(0);
    store.set({ thrill: 0.2 });
    expect(store.get().preset).toBe('custom');
    expect(writes[0]?.[0]).toBe(SETTINGS_KEY);
    store.applyPreset('calm');
    expect(store.get()).toMatchObject({ preset: 'calm', thrill: 0, shake: 0, hitStop: false });
  });
});
