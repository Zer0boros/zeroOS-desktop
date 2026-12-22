import { normalizeAppearance, DEFAULT_APPEARANCE, type AppearanceName } from '../../src/lib/zeroos/appearance';
export type AppearancePreferences = { theme: 'light' | 'dark'; appearance: AppearanceName };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
const key = (principal: string) => 'zeroos-personal-appearance-v1:' + principal;
export function readAppearancePreferences(storage: Storage | undefined, principal: string, light = false): AppearancePreferences {
  const defaults: AppearancePreferences = { theme: light ? 'light' : 'dark', appearance: DEFAULT_APPEARANCE };
  try { const value = JSON.parse(storage?.getItem(key(principal)) ?? 'null');
    return value?.version === 1 ? { theme: value.theme === 'light' ? 'light' : value.theme === 'dark' ? 'dark' : defaults.theme, appearance: normalizeAppearance(value.appearance) } : defaults;
  } catch { return defaults; }
}
export function saveAppearancePreferences(storage: Storage | undefined, principal: string, value: AppearancePreferences): boolean {
  try { if (!storage) return false; storage.setItem(key(principal), JSON.stringify({ version: 1, theme: value.theme, appearance: normalizeAppearance(value.appearance) })); return true; } catch { return false; }
}
