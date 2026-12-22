import { expandPresentation } from './desktopPresentation.fixture';
import { AppearanceChoices } from '../src/components/zeroos/presentation/Appearance';
import { TopBarFrame, IdentityChip, SidebarFrame, SidebarIdentity } from '../src/components/zeroos/presentation/Shell';
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {loadCss} from "./themeTokenTestUtils";
import postcss from "postcss";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Mark } from "../src/components/zeroos/Mark";
import { Panel, StatusDot } from "../src/components/zeroos/primitives";
import { Button } from "../src/components/ui/button";
import { Input } from "../src/components/ui/input";
import { Switch } from "../src/components/ui/switch";
import { BootScreen } from "../src/components/zeroos/BootScreen";
import { ShutdownScreen } from "../src/components/zeroos/ShutdownScreen";
import { LockoutScreen } from "../src/components/zeroos/LockoutScreen";
import { RoleSwitcher } from "../src/components/zeroos/RoleSwitcher";
import { TopBar } from "../src/components/zeroos/TopBar";
import { SettingsView } from "../src/components/zeroos/workspace";
import { useZeroOS } from "../src/lib/zeroos/store";

const css = loadCss(new URL('../src/styles.css',import.meta.url).pathname).toString();
const source = (name: string) => fs.readFileSync(new URL(`../src/components/zeroos/${name}.tsx`, import.meta.url), "utf8");
function nodes(tree: React.ReactNode): React.ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  const node = expandPresentation(tree);
  if (node.type === TopBarFrame || node.type === IdentityChip || node.type === SidebarFrame || node.type === SidebarIdentity || node.type === AppearanceChoices) {
    const render = node.type as (props: Record<string, unknown>) => React.ReactNode;
    return [node, ...nodes(render(node.props))];
  }
  return [node, ...nodes(node.props.children as React.ReactNode)];
}
// Evaluate real component JSX with actual store selectors; do not run lifecycle I/O.
function view<T>(render: () => T, tab?: string, states?: readonly unknown[]): T {
  let stateIndex = 0;
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = {
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    useDebugValue: () => {}, useEffect: () => {}, useLayoutEffect: () => {}, useEffectEvent: (fn: unknown) => fn, useCallback: (fn: unknown) => fn,
    useState: (initial: unknown) => [states ? states[stateIndex++] : tab ?? (typeof initial === "function" ? (initial as () => unknown)() : initial), () => {}],
    useMemo: (fn: () => unknown) => fn(), useRef: (initial: unknown) => ({ current: initial }),
  };
  try { return render(); } finally { internals.H = previous; }
}

test("dark/light materials keep factual status separate from decoration", () => {


  assert.match(css, /--color-bg: #e7ebf1/);
  assert.match(css, /--color-elevated: #ffffff/);
  for (const color of ["#3dba8a", "#d4a054", "#d46a62", "#7b82d4"]) assert.ok(css.includes(color));
  assert.doesNotMatch(css, /@import\s+url|https?:/);
});
test("decorative rail is border masked, inert at rest and reduced-motion safe", () => {
  assert.match(css, /\.zero-rail::after\s*\{[^}]*pointer-events: none/s);
  assert.match(css, /mask-composite: exclude/);
  assert.match(css, /\.zero-rail::after\s*\{[^}]*inset: -1px/s, "rail overlays the physical border");
  assert.match(css, /\.zero-rail::after\s*\{[^}]*opacity: 0/s);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.zero-rail::after[\s\S]*animation: none/);
});
test("narrow fields and navigation retain readable text and practical touch targets", () => {
  assert.match(css, /\n}\n\n(?:\/\*[^*]*\*\/\n)?@media \(max-width: 639px\)\s*\{\s*\.zero-field\s*\{ font-size: 16px; \}/, "narrow text guard must be outside layers so text-sm utilities cannot override it");
  assert.match(css, /\.zero-nav-row[\s\S]*min-height: 44px/);
});
test("Mark is a decorative geometric zero, shared across lifecycle screens", () => {
  const markup = renderToStaticMarkup(React.createElement(Mark, { className: "size-8" }));
  assert.match(markup, /aria-hidden="true"/);
  assert.match(markup, /zero-mark/);
  assert.match(markup, /<ellipse/);
  assert.doesNotMatch(markup, /button|role="status"/);
  assert.match(source("ShutdownScreen"), /<Mark/);
});
test("Panel remains static and content-sized", () => {
  const markup = renderToStaticMarkup(React.createElement(Panel, { children: "Inventory" }));
  assert.match(markup, /^<div/);
  assert.match(markup, /zero-panel/);
  assert.doesNotMatch(markup, /role="button"|tabindex|min-h-/i);
});
test("shared controls preserve disabled, input and asChild semantics", () => {
  const disabled = renderToStaticMarkup(React.createElement(Button, { disabled: true, children: "Pending" }));
  assert.match(disabled, /disabled=""/);
  const link = renderToStaticMarkup(React.createElement(Button, { asChild: true, children: React.createElement("a", { href: "#review" }, "Review") }));
  assert.match(link, /^<a/); assert.match(link, /href="#review"/);
  const input = renderToStaticMarkup(React.createElement(Input, { "aria-label": "Name", value: "Owner", readOnly: true }));
  assert.match(input, /aria-label="Name"/); assert.match(input, /value="Owner"/); assert.match(input, /readonly=""/i);
});
test("status dots retain lifecycle-specific semantic colors", () => {
  for (const [life, color] of [["ready", "ready"], ["starting", "warn"], ["stopping", "warn"], ["startup_failed", "fail"], ["recovery", "recovery"]] as const) {
    assert.match(renderToStaticMarkup(React.createElement(StatusDot, { life })), new RegExp(`bg-${color}`));
  }
});
test("TopBar preserves Admin-only shutdown eligibility and delegates its held action exactly once", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const old = useZeroOS.getState();
  const beginStop = () => { calls++; }; const onMenu = () => {};
  try {
    for (const access of ["user", "advanced", "admin"] as const) for (const lifecycle of ["ready", "active", "starting", "off"] as const) {
      useZeroOS.setState({ access, localSeat: access === 'admin', lifecycle, nav: "chat", beginStop });
      const tree = nodes(view(() => TopBar({ onMenu })));
      const controls = tree.filter(n => n.props["aria-label"] === "Hold to shut down");
      assert.equal(controls.length, access === "admin" && (lifecycle === "ready" || lifecycle === "active") ? 2 : 0);
      if (controls.length) {
        const previous = calls;
        (controls[0].props.onPointerDown as (e: unknown) => void)({ pointerId: 1, button: 0, isPrimary: true });
        t.mock.timers.tick(719); assert.equal(calls, previous);
        t.mock.timers.tick(1); assert.equal(calls, previous + 1);
        (controls[0].props.onClick as (e: unknown) => void)({ preventDefault() {} });
        assert.equal(calls, previous + 1);
      }
      assert.ok(tree.some(n => n.props.onClick === onMenu));
    }
    useZeroOS.setState({ access: "admin", lifecycle: "ready", nav: "power" });
    assert.equal(nodes(view(() => TopBar({ onMenu }))).filter(n => n.props["aria-label"] === "Hold to shut down").length, 0);
  } finally { useZeroOS.setState(old); }
});
test("TopBar destination toggle forwards the existing theme action", () => {
  const old = useZeroOS.getState(); const calls: string[] = [];
  try { for (const theme of ["dark", "light"] as const) {
    useZeroOS.setState({ theme, setTheme: value => { calls.push(value); } });
    const toggle = nodes(view(() => TopBar({ onMenu: () => {} }))).find(n => n.props["aria-label"] === `Switch to ${theme === "dark" ? "light" : "dark"}`)!;
    (toggle.props.onClick as () => void)();
  } assert.deepEqual(calls, ["light", "dark"]); } finally { useZeroOS.setState(old); }
});
test("Settings retains authorized tabs and the General display name handler", () => {
  const old = useZeroOS.getState(); const calls: unknown[] = [];
  try { for (const access of ["user", "advanced", "admin"] as const) {
    useZeroOS.setState({ access, updateSettings: value => { calls.push(value); } });
    const tree = nodes(view(SettingsView));
    const buttons = tree.filter(n => n.type === "button").map(n => n.props.children);
    assert.ok(buttons.includes("General")); assert.ok(buttons.includes("Appearance")); assert.ok(buttons.includes("Data & Storage"));
    assert.equal(buttons.includes("Access"), access !== "admin");
    assert.equal(buttons.includes("Models"), access === "admin");
    assert.equal(buttons.includes("Runtime"), access === "admin");
    for (const removed of ["Privacy", "Security", "Developer"]) assert.ok(!buttons.includes(removed));
    const input = tree.find(n => n.type === Input && n.props.value === old.settings.displayName)!;
    (input.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "Synthetic owner" } });
  } assert.deepEqual(calls, Array(3).fill({ displayName: "Synthetic owner" })); } finally { useZeroOS.setState(old); }
});
test("Appearance uses real Dark/Light handlers without presenting or mutating legacy density", () => {
  const old = useZeroOS.getState(); const calls: unknown[] = [];
  try {
    useZeroOS.setState({ setTheme: value => { calls.push(value); }, updateSettings: value => { calls.push(value); } });
    const tree = nodes(view(SettingsView, "appearance"));
    const choices = tree.filter(n => n.type === "button" && ["Dark", "Light"].includes(String(n.props.children)));
    assert.equal(choices.length, 2); choices.forEach(n => (n.props.onClick as () => void)());
    assert.equal(tree.some(n => n.type === "select"), false);
    assert.equal(useZeroOS.getState().settings.density, old.settings.density);
    assert.deepEqual(calls, ["dark", "light"]);
  } finally { useZeroOS.setState(old); }
});
test("lifecycle presentation has no entry motion and keeps failure and launcher text", () => {
  assert.doesNotMatch(source("BootScreen"), /boot-rise|animationDelay/);
  assert.match(source("BootScreen"), /Retry startup/);
  assert.match(source("ShutdownScreen"), /Shutdown completion unconfirmed/);
  assert.match(source("ShutdownScreen"), /To use zeroOS again, launch zeroOS normally/);
  assert.doesNotMatch(source("AppShell"), /boot-rise|animationDelay/);
});


test("Switch keeps native checked/disabled semantics with a 44px control around its track", () => {
  const markup = renderToStaticMarkup(React.createElement(Switch, { defaultChecked: true, disabled: true, "aria-label": "Autosave" }));
  assert.match(markup, /role="switch"/); assert.match(markup, /aria-checked="true"/); assert.match(markup, /disabled=""/);
  assert.match(markup, /zero-switch/); assert.match(markup, /h-11/);
});
test("Sidebar identity is read-only; the seat signal is published, narrow-seat Admin falls back and listeners clean up", async () => {
  // PRODUCT-05A: the User/Advanced/Admin menu was a mock control; the chip shows identity only.
  const { useLocalMacSeat } = await import("../src/components/zeroos/RoleSwitcher");
  const old = useZeroOS.getState();
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  const calls: string[] = []; let localSeat = true; let effect: (() => (() => void)) | undefined;
  let listener: (() => void) | undefined; let removed = false;
  const mq = { matches: false, addEventListener: (_event: string, fn: () => void) => { listener = fn; }, removeEventListener: (_event: string, fn: () => void) => { removed = listener === fn; } };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: (query: string) => { assert.equal(query, "(min-width: 1024px)"); return mq; } } });
  internals.H = { useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue: () => {}, useCallback: (fn: unknown) => fn,
    useState: () => [localSeat, (next: boolean) => { localSeat = next; }], useEffect: (fn: () => () => void) => { effect = fn; } };
  try {
    useZeroOS.setState({ access: "admin", localSeat: null, setAccess: value => { calls.push(value); useZeroOS.setState({ access: value }); } });
    useLocalMacSeat(); const cleanup = effect!();
    assert.deepEqual(calls, ["user"]); assert.equal(useZeroOS.getState().access, "user"); assert.equal(useZeroOS.getState().localSeat, false);
    const chip = nodes(RoleSwitcher({ compact: true }));
    assert.equal(chip.some(n => n.props.role === "menuitemradio" || n.type === "select" || typeof n.props.onClick === "function"), false, "identity chip has no switch");
    assert.ok(chip.some(n => n.props["data-identity-chip"] !== undefined));
    mq.matches = true; listener!();
    assert.equal(useZeroOS.getState().localSeat, true); assert.equal(useZeroOS.getState().access, "user", "the seat never switches the persisted partition");
    assert.deepEqual(calls, ["user"]);
    cleanup(); assert.equal(removed, true);
  } finally {
    internals.H = previous; useZeroOS.setState(old);
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
  }
});


// The server renderer reads the store's initial state. Select the actual live OFF action first.
function renderStartButton() {
  const action = nodes(view(BootScreen)).find(n => n.type === Button && n.props.children === "Start zeroOS");
  assert.ok(action);
  return renderToStaticMarkup(action);
}
test("OFF Start action keeps readable foreground on its dark material", () => {
  const old = useZeroOS.getState();
  let markup: string;
  try {
    useZeroOS.setState({ access: "admin", localSeat: true, lifecycle: "off", lifecycleRequest: null });
    markup = renderStartButton();
  } finally { useZeroOS.setState(old); }
  const button = markup.match(/<button[^>]*class="([^"]*zero-start[^"]*)"[^>]*>/);
  assert.ok(button, "actual OFF Start control is rendered");
  assert.ok(button[1].split(" ").includes("text-fg"), "explicit foreground must override the default Metallic fill foreground");
});
test("running shell has no Prototype dock or its layout reserve", () => {
  assert.doesNotMatch(source("AppShell"), /DesignBar|pb-\[5\.25rem\]|md:pb-(?:16|20)/);
  assert.doesNotMatch(source("RoleSwitcher"), /Prototype|Lifecycle · Supervisor controlled|fixed inset-x-0/);
});

test("eleven exact reference skins are defined once with a valid Metallic default", async () => {
  const { APPEARANCES, DEFAULT_APPEARANCE, normalizeAppearance } = await import("../src/lib/zeroos/appearance.ts");
  const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/grokSlice1Appearance.json", import.meta.url), "utf8")) as { appearances: { id: string; name: string; dark: Record<string, string>; light: Record<string, string> }[] };
  assert.deepEqual(APPEARANCES.map(a => a.name), ["Metallic", "Graphite", "Fog", "Blue", "Cobalt", "Teal", "Boreal", "Green", "Deep green", "Verdant", "Ember"]);
  assert.equal(new Set(APPEARANCES.map(a => a.id)).size, 11);
  for (const expected of fixture.appearances) {
    const actual = APPEARANCES.find(a => a.id === expected.id)!;
    assert.deepEqual(actual.dark, expected.dark); assert.deepEqual(actual.light, expected.light);
  }
  assert.equal(DEFAULT_APPEARANCE, "steel"); assert.equal(normalizeAppearance("teal"), "teal"); assert.equal(normalizeAppearance("invalid"), "steel");
});
test("shared selector's eleven real actions update only the existing Appearance preference", async () => {
  const { AppearanceSelector } = await import("../src/components/zeroos/AppearanceSelector.tsx");
  const old = useZeroOS.getState(); const calls: unknown[] = [];
  try {
    useZeroOS.setState({ settings: { ...old.settings, appearance: "boreal" }, updateSettings: patch => { calls.push(patch); } });
    for (const initial of [true, false]) {
      const tree = nodes(view(() => AppearanceSelector({ initial })));
      const choices = tree.filter(n => n.type === "button"); assert.equal(choices.length, 11);
      assert.equal(choices.filter(n => n.props["aria-pressed"] === true).length, 1);
      assert.ok(choices.find(n => n.props.children === "Boreal")?.props["aria-pressed"]);
      choices.forEach(n => (n.props.onClick as () => void)());
    }
    assert.equal(calls.length, 22); assert.deepEqual(calls[0], { appearance: "steel" }); assert.deepEqual(calls[10], { appearance: "ember" });
    assert.equal(useZeroOS.getState().theme, old.theme); assert.equal(useZeroOS.getState().lifecycle, old.lifecycle);
  } finally { useZeroOS.setState(old); }
});
test("normal OFF exposes the shared selector with real Start while failed startup retains Retry", async () => {
  const { AppearanceSelector } = await import("../src/components/zeroos/AppearanceSelector.tsx");
  const old = useZeroOS.getState(); const start = () => {};
  try {
    useZeroOS.setState({ access: "admin", localSeat: true, lifecycle: "off", lifecycleRequest: null, start });
    const tree = nodes(view(BootScreen)); assert.ok(tree.some(n => n.type === AppearanceSelector && n.props.initial === true));
    assert.ok(tree.some(n => n.type === Button && n.props.onClick === start && n.props.children === "Start zeroOS"));
    useZeroOS.setState({ lifecycle: "startup_failed", access: "admin" });
    const failed = nodes(view(BootScreen)); assert.ok(failed.some(n => n.type === Button && n.props.onClick === start && n.props.children === "Retry startup"));
    assert.ok(failed.some(n => n.props.children === "The Supervisor stopped startup and unloaded the AI runtime."));
  } finally { useZeroOS.setState(old); }
});
test("each capability's Settings Appearance preserves palette and hides dormant density", async () => {
  const old = useZeroOS.getState();
  try { for (const access of ["user", "advanced", "admin"] as const) {
    useZeroOS.setState({ access, theme: "dark" }); const tree = nodes(view(SettingsView, "appearance"));
    assert.equal(tree.filter(n => n.type === AppearanceChoices).length, 1);
    assert.equal(tree.some(n => n.type === "select"), false);
    assert.equal(useZeroOS.getState().settings.density, old.settings.density);
    useZeroOS.setState({ theme: "light" }); assert.equal(nodes(view(SettingsView, "appearance")).filter(n => n.type === AppearanceChoices).length, 0);
  } } finally { useZeroOS.setState(old); }
});
test("Sidebar identity owns the read-only identity chip and TopBar has no Appearance picker", async () => {
  const { Sidebar } = await import("../src/components/zeroos/Sidebar.tsx");
  const tree = nodes(view(() => Sidebar({})));
  const profile = tree.find(n => String(n.props.className).includes("zero-profile"))!;
  assert.ok(profile); assert.ok(nodes(profile).some(n => n.type === RoleSwitcher));
  assert.doesNotMatch(source("TopBar"), /AppearanceSelector|APPEARANCES|appearance/);
});
test("applied skin variables contain decoration only and include purpose-designed light overrides", async () => {
  const { applyAppearance } = await import("../src/lib/zeroos/appearance.ts");
  const vars = new Map<string, string>(); const root = { style: { setProperty: (name: string, value: string) => { vars.set(name, value ?? ""); } } };
  applyAppearance(root, "grok");
  assert.equal(vars.get("--appearance-accent"), "#2f62ff"); assert.equal(vars.get("--appearance-light-accent"), "#2454e6");
  assert.ok([...vars.keys()].every(k => k.startsWith("--appearance-")));
  for (const key of ["--color-ready", "--color-warn", "--color-fail", "--color-recovery", "--color-active"]) assert.equal(vars.has(key), false);
  assert.match(css, /var\(--appearance-skin-a/); assert.match(css, /var\(--appearance-skin-b/); assert.match(css, /var\(--appearance-skin-c/);
});

test("every skin applies exact dark and inherited light material variables without theme mutation", async () => {
  const { APPEARANCES, applyAppearance } = await import("../src/lib/zeroos/appearance.ts");
  for (const choice of APPEARANCES) {
    const vars = new Map<string, string>();
    applyAppearance({ style: { setProperty: (name, value) => { vars.set(name, value ?? ""); } } }, choice.id);
    for (const [name, value] of Object.entries(choice.dark)) assert.equal(vars.get(`--appearance-${name}`), value);
    for (const [name, value] of Object.entries({ ...choice.dark, ...choice.light })) assert.equal(vars.get(`--appearance-light-${name}`), value);
    assert.equal(vars.has("--color-bg"), false);
  }
  assert.match(source("AppShell"), /applyAppearance\(document\.documentElement, appearance\);\s*}, \[appearance\]/);
});
test("OFF retains dark reference tokens in Light and keeps its selector in normal flow", () => {
  const off = css.match(/\.zero-off\s*\{([^}]+)}/s)?.[1] ?? "";
  assert.match(off, /display: grid; grid-template-rows: 1fr auto/);
  assert.match(off, /--color-bg: #070910/); assert.match(off, /--color-fg: #eef2f8/);
  assert.match(off, /--color-accent: var\(--appearance-accent/);
  assert.match(off, /--zero-skin-active: var\(--appearance-skin-active-bg/);
  assert.doesNotMatch(off, /--color-(ready|warn|fail|recovery|active):|position: (absolute|fixed)/);
});

// R2: catch an unscoped dark Mark, a ceremony inheriting Light, and unreadable filled accents.
function cssRule(selector: string): string {
  const matches: string[] = [];
  const parsed = postcss.parse(css);
  if(selector === '@theme') parsed.walkAtRules('theme',rule=>{matches.push(rule.nodes?.map(node=>node.toString()).join(';')??'');});
  else parsed.walkRules(rule=>{if(rule.selector===selector)matches.push(rule.nodes.map(node=>node.toString()).join(';'));});
  // Shared mode/color-scheme declarations precede the app's explicit Light aliases.
  const body = selector === 'html[data-theme="light"]' ? matches.find(rule=>rule.includes('--color-accent:')) : matches[0];
  assert.ok(body, `Missing scoped presentation rule: ${selector}`);
  return body;
}
function luminance(hex: string): number {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const channels = [1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(first: string, second: string): number {
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}
test("running Light Mark has the final reference white face and dark zero while retaining its Appearance rim", () => {
  const face = cssRule('html[data-theme="light"] .zero-sidebar .zero-mark');
  assert.match(face, /linear-gradient\(150deg, #ffffff, #e8edf3 72%, #f7f8fb\)/);
  assert.match(face, /var\(--color-accent\) 18%/);
  assert.match(cssRule('html[data-theme="light"] .zero-sidebar .zero-mark .zero-glyph'), /color: #1a202a/);
  assert.doesNotMatch(face, /--zero-skin-[abc]:|content: none|display: none/);
  const rim = cssRule(".zero-mark::before");
  for (const channel of ["a", "b", "c"]) assert.ok(rim.includes(`var(--zero-skin-${channel})`));
});
test("Boot and every Shutdown presentation branch own a dark ceremony without changing stored Light or Appearance", () => {
  const old = useZeroOS.getState();
  try {
    for (const lifecycle of ["off", "starting", "startup_failed"] as const) {
      useZeroOS.setState({ theme: "light", access: "admin", localSeat: true, lifecycle, lifecycleRequest: null, settings: { ...old.settings, appearance: "ember" } });
      const root = view(BootScreen);
      assert.ok(React.isValidElement<{ className: string }>(root));
      assert.ok(nodes(root).some(n=>String(n.props.className).split(" ").includes("zero-ceremony")), `Boot ${lifecycle}`);
      assert.equal(useZeroOS.getState().theme, "light"); assert.equal(useZeroOS.getState().settings.appearance, "ember");
    }
    for (const [lifecycle, detail] of [["off", ""], ["stopping", ""], ["stopping", "Synthetic unconfirmed shutdown"]] as const) {
      useZeroOS.setState({ lifecycle, lifecycleRequest: null });
      const root = view(ShutdownScreen, undefined, [null, detail]);
      assert.ok(React.isValidElement<{ className: string }>(root));
      assert.ok(nodes(root).some(n=>String(n.props.className).split(" ").includes("zero-ceremony")), `Shutdown ${lifecycle} ${detail}`);
      assert.equal(useZeroOS.getState().theme, "light"); assert.equal(useZeroOS.getState().settings.appearance, "ember");
    }
    useZeroOS.setState({ access: "user", localSeat: false, lifecycle: "recovery" });
    const lockout = view(LockoutScreen);
    assert.ok(React.isValidElement<{ className: string }>(lockout));
    assert.equal(lockout.props.className.split(" ").includes("zero-ceremony"), false);
  } finally { useZeroOS.setState(old); }
});
test("ceremony locally restores dark materials and dark semantic palette under a Light document", () => {
  const ceremony = cssRule(".zero-ceremony");
  assert.match(ceremony, /(?:^|;)\s*color: var\(--color-fg\)/, "Ceremony must establish text color, not merely reset an inherited token");
  for (const token of ["--color-bg: #070910", "--color-panel: #1a1f2c", "--color-fg: #eef2f8", "--color-ready: #3dba8a", "--color-warn: #d4a054", "--color-fail: #d46a62", "--color-recovery: #7b82d4"]) assert.ok(ceremony.includes(token), token);
  assert.match(ceremony, /--color-accent: var\(--appearance-accent/);
  assert.match(ceremony, /--color-accent-fg: var\(--appearance-foreground/);
  assert.match(ceremony, /--zero-skin-glow: var\(--appearance-skin-glow/);
  assert.match(css, /html\[data-theme="light"\] \.zero-panel:not\(\.zero-ceremony \*\)/);
  assert.doesNotMatch(ceremony, /--appearance-(?:light-)?accent:/);
});
test("all eleven Dark and Light accent-filled controls meet 4.5:1 with unchanged Grok accent values", async () => {
  const { APPEARANCES, appearanceVariables } = await import("../src/lib/zeroos/appearance.ts");
  // Sanity check the independent sRGB calculator against black/white and the reviewed Blue failure.
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.ok(Math.abs(contrast("#12161c", "#2f62ff") - 3.726) < 0.001);
  const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/grokSlice1Appearance.json", import.meta.url), "utf8")) as { appearances: { id: string; dark: { accent: string }; light: { accent: string } }[] };
  const failures: string[] = [];
  for (const appearance of APPEARANCES) {
    const vars = appearanceVariables(appearance.id);
    const reference = fixture.appearances.find(item => item.id === appearance.id)!;
    for (const theme of ["dark", "light"] as const) {
      const prefix = theme === "dark" ? "--appearance-" : "--appearance-light-";
      const background = vars[`${prefix}accent`];
      const fillRule = cssRule(theme === "dark" ? "@theme" : 'html[data-theme="light"]');
      const foregroundToken = fillRule.match(/--color-accent-fg:\s*([^;]+);/)![1];
      const variable = foregroundToken.match(/var\((--[\w-]+),\s*(#[\w]+)\)/);
      const foreground = variable ? vars[variable[1]] ?? variable[2] : foregroundToken;
      assert.equal(background, reference[theme].accent, `${appearance.name} ${theme} accent`);
      assert.ok(foreground, `${appearance.name} ${theme} foreground exists`);
      if (contrast(background, foreground) < 4.5) failures.push(`${appearance.name} ${theme}: ${background}/${foreground} contrast ${contrast(background, foreground).toFixed(3)}`);
    }
  }
  assert.deepEqual(failures, [], "Accent-filled controls below 4.5:1");
  assert.match(cssRule('@theme'), /--color-accent-fg: var\(--appearance-foreground/);
  assert.match(cssRule('html[data-theme="light"]'), /--color-accent-fg: var\(--appearance-light-foreground/);
});

test("running Light Sidebar Mark treatment follows the Sidebar into the existing mobile Sheet portal", async () => {
  const { Sidebar } = await import("../src/components/zeroos/Sidebar.tsx");
  const root = view(() => Sidebar({}));
  assert.ok(React.isValidElement<{ className: string }>(root));
  assert.ok(nodes(root).some(n=>String(n.props.className).split(" ").includes("zero-sidebar")));
  assert.ok(nodes(root).some(node => node.type === Mark));
  // Scope to the real Sidebar root: Radix's Sheet portal is outside AppShell's zero-shell DOM node.
  assert.match(cssRule('html[data-theme="light"] .zero-sidebar .zero-mark'), /linear-gradient\(150deg, #ffffff/);
  assert.match(cssRule('html[data-theme="light"] .zero-sidebar .zero-mark .zero-glyph'), /color: #1a202a/);
});

test("enabled accent-filled hover preserves the tested solid pair and excludes the separate Start material", () => {
  const hover = cssRule(".zero-control.bg-accent.text-accent-fg:not(:disabled):hover");
  assert.match(hover, /opacity: 1/); assert.match(hover, /background-image: none/);
  const filled = renderToStaticMarkup(React.createElement(Button, { children: "Synthetic filled action" }));
  const classes = filled.match(/class="([^"]+)"/)![1].split(" ");
  for (const name of ["zero-control", "bg-accent", "text-accent-fg"]) assert.ok(classes.includes(name));
  const old = useZeroOS.getState();
  try {
    useZeroOS.setState({ access: "admin", localSeat: true, lifecycle: "off", lifecycleRequest: null });
    const start = renderStartButton();
    const startClasses = start.match(/<button[^>]*class="([^"]*zero-start[^"]*)"/)![1].split(" ");
    assert.ok(startClasses.includes("text-fg")); assert.equal(startClasses.includes("text-accent-fg"), false);
  } finally { useZeroOS.setState(old); }
});
