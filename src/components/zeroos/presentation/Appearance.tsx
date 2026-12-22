import { APPEARANCES, type AppearanceName } from '@/lib/zeroos/appearance';
import { cn } from '@/lib/utils';
export function AppearanceChoices({ appearance, onChange, initial = false }: { appearance: AppearanceName; onChange: (value: AppearanceName) => void; initial?: boolean }) {
  return (
    <fieldset className={cn("zero-appearance min-w-0", initial && "zero-initial-appearance")}>
      <legend className="zero-appearance-title">Appearance</legend>
      <div className={cn("zero-appearance-choices", initial && "zero-appearance-tray")}>
        {APPEARANCES.map((choice) => (
          <button
            key={choice.id}
            type="button"
            aria-pressed={appearance === choice.id}
            onClick={() => onChange(choice.id)}
            className={cn("zero-appearance-chip", appearance === choice.id && "zero-appearance-selected")}
          >
            {choice.name}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function AppearanceControls({ theme, setTheme, appearance, setAppearance }: { theme: 'light' | 'dark'; setTheme: (value: 'light' | 'dark') => void; appearance: AppearanceName; setAppearance: (value: AppearanceName) => void }) { return (
            <div className="space-y-5">
              <div>
                <p className="text-sm">Theme</p>
                <div className="mt-3 flex gap-2" role="group" aria-label="Theme">
                  <button
                    type="button"
                    onClick={() => setTheme("dark")}
                    aria-pressed={theme === "dark"}
                    data-selected={theme === "dark"}
                    className={cn(
                      "zero-action-row min-h-11 rounded-md border border-border px-4 py-2 text-sm font-medium",
                      theme === "dark" && "bg-panel ring-1 ring-accent",
                    )}
                  >Dark</button>
                  <button
                    type="button"
                    onClick={() => setTheme("light")}
                    aria-pressed={theme === "light"}
                    data-selected={theme === "light"}
                    className={cn(
                      "zero-action-row min-h-11 rounded-md border border-border px-4 py-2 text-sm font-medium",
                      theme === "light" && "bg-panel ring-1 ring-accent",
                    )}
                  >Light</button>
                </div>
              </div>
              {theme === "dark" ? <AppearanceChoices appearance={appearance} onChange={setAppearance} /> : null}
            </div>
); }
