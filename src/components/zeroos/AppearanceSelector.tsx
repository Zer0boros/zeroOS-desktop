"use client";
import { useZeroOS } from '@/lib/zeroos/store';
import { AppearanceChoices } from './presentation/Appearance';
export function AppearanceSelector({ initial = false }: { initial?: boolean }) {
  const appearance = useZeroOS(s => s.settings.appearance);
  const updateSettings = useZeroOS(s => s.updateSettings);
  return <AppearanceChoices appearance={appearance} onChange={appearance => updateSettings({ appearance })} initial={initial}/>;
}
