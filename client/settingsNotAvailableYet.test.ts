// Owner 7 November: hide Workspace name; its stored field stays for compatibility.
// Build 69192 removes the unavailable switches and static tabs. Display name still saves.
// Real SettingsView, shallow-rendered (pattern: uiRedesignSlice1). Coding's /coding/managed-autosave is not touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { Input } from "../src/components/ui/input";
import { Switch } from "../src/components/ui/switch";
import { SettingsView } from "../src/components/zeroos/workspace";
import { useZeroOS } from "../src/lib/zeroos/store";

type El = React.ReactElement<Record<string, unknown>>;
const nodes = (tree: React.ReactNode): El[] => Array.isArray(tree) ? tree.flatMap(nodes) : React.isValidElement<Record<string, unknown>>(tree) ? [tree, ...nodes(tree.props.children as React.ReactNode)] : [];
const text = (n: React.ReactNode): string => Array.isArray(n) ? n.map(text).join(" ") : typeof n === "string" ? n : React.isValidElement<Record<string, unknown>>(n) ? text(n.props.children as React.ReactNode) : "";
function view<T>(render: () => T): T {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = { useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue: () => {}, useEffect: () => {}, useLayoutEffect: () => {},
    useEffectEvent: (fn: unknown) => fn, useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (initial: unknown) => ({ current: initial }),
    useState: (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}] };
  try { return render(); } finally { internals.H = previous; }
}

test("General exposes only Display name and Settings omits the static tabs for every access level", () => {
  const old = useZeroOS.getState(); const calls: unknown[] = [];
  try {
    for (const access of ["user", "advanced", "admin"] as const) {
      useZeroOS.setState({ access, updateSettings: (value) => { calls.push(value); } });
      const tree = nodes(view(SettingsView));
      const words = text(tree[0]);
      assert.doesNotMatch(words, /Workspace name|Autosave|Launch on startup|Not available yet/i, access);
      assert.ok(!tree.some((n) => n.type === Switch), access);
      const tabs = tree.filter((n) => n.type === "button").map((n) => text(n.props.children as React.ReactNode));
      for (const tab of ["Privacy", "Security", "Developer"]) assert.ok(!tabs.includes(tab), `${access}: ${tab}`);
      for (const tab of ["General", "Appearance", "Data & Storage"]) assert.ok(tabs.includes(tab), `${access}: ${tab}`);
      const inputs = tree.filter((n) => n.type === Input);
      assert.equal(inputs.length, 1, 'only the working Display name field remains');
      const display = inputs.find((n) => n.props.disabled !== true)!;
      (display.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Synthetic name" } });
    }
    assert.deepEqual(calls, Array(3).fill({ displayName: "Synthetic name" }));
  } finally { useZeroOS.setState(old); }
});

test("guard: no Settings UI writes the three keys, and Coding's managed autosave route stays removed (zer0a-gates, Owner 17 Nov)", () => {
  const src = fs.readFileSync(new URL("../src/components/zeroos/workspace.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /updateSettings\(\{ (workspaceName|autosave|launchOnStartup):/);
  const server = fs.readdirSync(new URL("../server/routes/", import.meta.url)).map((f) => fs.readFileSync(new URL(`../server/routes/${f}`, import.meta.url), "utf8")).join("\n");
  assert.ok(!server.includes("managed-autosave"), "per-area automatic saving was removed; Approve for me is client-only");
});

// The stored connection profile belongs to Network. Neither Security nor Overview
// observes the private listener. A fixed “disabled” badge is wrong on a serving Mac.
test('System Overview and Security describe approved Personal access without guessing live network state',async()=>{
 const {SecurityView}=await import('../src/components/zeroos/system/Security');
 const {OverviewView}=await import('../src/components/zeroos/system/Overview');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const security=renderToStaticMarkup(React.createElement(SecurityView));
 assert.doesNotMatch(security,/Not enabled · local-only|Tailscale<\/span><span[^>]*>Not enabled|Remote \/ multi-user authorization/);
 assert.match(security,/Users &amp; Access/);
 const overview=renderToStaticMarkup(React.createElement(OverviewView));
 assert.doesNotMatch(overview,/Local-only · no service configured/);
 assert.match(overview,/Network →/);
});
