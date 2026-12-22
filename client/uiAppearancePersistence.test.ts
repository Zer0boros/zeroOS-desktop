import assert from "node:assert/strict";
import test from "node:test";

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage, addEventListener: () => {}, removeEventListener: () => {} } });
const { useZeroOS } = await import("../src/lib/zeroos/store/index.ts");
const { persistOptions } = await import("../src/lib/zeroos/store/persistence.ts");

function seed(settings: Record<string, unknown>, theme = "dark") {
  values.set("zeroos-local-v5", JSON.stringify({ version: 6, state: { settings, theme, access: "user", nav: "settings" } }));
}
test("legacy UI settings acquire Metallic without losing existing preferences", async () => {
  seed({ displayName: "Fixture", density: "compact", autosave: false });
  await useZeroOS.persist.rehydrate();
  const s = useZeroOS.getState();
  assert.equal(Reflect.get(s.settings, "appearance"), "steel");
  assert.equal(s.settings.displayName, "Fixture"); assert.equal(s.settings.density, "compact"); assert.equal(s.settings.autosave, false);
  assert.equal(s.settings.workspaceName, "zeroOS");
});
test("invalid or missing Appearance normalizes to Metallic in both lifecycle merge paths", async () => {
  for (const lifecycle of ["off", "starting", "stopping"] as const) for (const value of [undefined, null, "unknown-skin", 7]) {
    useZeroOS.setState({ lifecycle }); seed({ appearance: value, displayName: "Retained" }, "light");
    await useZeroOS.persist.rehydrate();
    const s = useZeroOS.getState(); assert.equal(Reflect.get(s.settings, "appearance"), "steel");
    assert.equal(s.settings.displayName, "Retained"); assert.equal(s.theme, "light"); assert.equal(s.lifecycle, lifecycle);
  }
});
test("real settings action persists Appearance; Light to Dark and refresh preserve it", async () => {
  seed({ appearance: "boreal", displayName: "Fixture" }); await useZeroOS.persist.rehydrate();
  useZeroOS.getState().updateSettings({ appearance: "ember" } as Parameters<ReturnType<typeof useZeroOS.getState>["updateSettings"]>[0]);
  assert.equal(useZeroOS.getState().theme, "dark");
  useZeroOS.getState().setTheme("light"); assert.equal(Reflect.get(useZeroOS.getState().settings, "appearance"), "ember");
  useZeroOS.getState().setTheme("dark"); assert.equal(Reflect.get(useZeroOS.getState().settings, "appearance"), "ember");
  const saved = JSON.parse(values.get("zeroos-local-v5")!) as { version: number; state: { settings: { appearance: string } } };
  assert.equal(saved.state.settings.appearance, "ember"); assert.equal(saved.version, 6);
  useZeroOS.setState({ settings: { ...useZeroOS.getState().settings, appearance: "steel" } as ReturnType<typeof useZeroOS.getState>["settings"] });
  values.set("zeroos-local-v5", JSON.stringify(saved)); await useZeroOS.persist.rehydrate();
  assert.equal(Reflect.get(useZeroOS.getState().settings, "appearance"), "ember"); assert.equal(useZeroOS.getState().theme, "dark");
});
test("Appearance remains in existing UI projection; canonical conversation/project/Memory/lifecycle are excluded", () => {
  const projected = persistOptions.partialize!(useZeroOS.getState());
  assert.equal(Reflect.get(projected.settings as object, "appearance"), "ember");
  for (const key of ["conversations", "projects", "memories", "lifecycle", "lifecycleRequest", "residency"]) assert.equal(key in projected, false);
  assert.equal(persistOptions.name, "zeroos-local-v5"); assert.equal(persistOptions.version, 6);
});
