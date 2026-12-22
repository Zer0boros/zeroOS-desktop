import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import postcss, { type Root } from "postcss";
import { loadCss, computedProperties } from "./themeTokenTestUtils.ts";
import { APPEARANCES, applyAppearance } from "../src/lib/zeroos/appearance.ts";

// Frozen pre-extraction root/scoped declarations from checkpoint 32bf5a1.
// Catches changed interpolation endpoints, fallback inputs, cascade priority,
// timing and inherited material accidentally used by ceremony.
const baseline = postcss.parse(String.raw`@theme {
  --color-bg: #090b12;
  --color-surface: #0c0f18;
  --color-elevated: #141821;
  --color-panel: #1a1f2c;
  --color-fg: #eef1f8;
  --color-muted: #8b93a8;
  --color-subtle: #6a7388;
  --color-accent: var(--appearance-accent, #d7dee8);
  --color-accent-fg: var(--appearance-foreground, #12161c);
  --color-border: color-mix(in oklab, #eef1f8 10%, transparent);
  --color-border-strong: color-mix(in oklab, #eef1f8 18%, transparent);
  --color-ready: #3dba8a;
  --color-warn: #d4a054;
  --color-fail: #d46a62;
  --color-recovery: #7b82d4;
  --color-active: #4d7cff;
  --color-ring: var(--color-accent);
  --color-danger: var(--color-fail);
  --color-destructive-fg: #090b12;
}
html[data-theme="light"] {
  --color-destructive-fg: #ffffff;
  --color-bg: #e7ebf1;
  --color-surface: #ffffff;
  --color-elevated: #ffffff;
  --color-panel: #f3f5f8;
  --color-fg: #12161d;
  --color-muted: #3c4654;
  --color-subtle: #5c6674;
  --color-accent: var(--appearance-light-accent, #55657c);
  --color-accent-fg: var(--appearance-light-foreground, #ffffff);
  --color-border: color-mix(in oklab, #12161d 12%, transparent);
  --color-border-strong: color-mix(in oklab, #12161d 18%, transparent);
  --color-ready: #2f6b4f;
  --color-warn: #9a7420;
  --color-fail: #b54b45;
  --color-recovery: #5c6499;
  --color-active: #1f3a2e;
  --color-ring: var(--color-accent)
}
@layer base {
  html {
    color-scheme: dark
  }
}
@layer base {
  html[data-theme="light"] {
    color-scheme: light
  }
}
:root {
  --zero-skin-a: var(--appearance-skin-a, #a8b4c6);
  --zero-skin-b: var(--appearance-skin-b, #ffffff);
  --zero-skin-c: var(--appearance-skin-c, #e7edf5);
  --zero-skin-dim: var(--appearance-skin-dim, rgba(226,232,240,.24));
  --zero-skin-glow: var(--appearance-skin-glow, rgba(236,241,248,.46));
  --zero-skin-glow-strong: var(--appearance-skin-glow-strong, rgba(255,255,255,.62));
  --zero-skin-hover-1: var(--appearance-skin-hover-bg1, rgba(214,222,234,.16));
  --zero-skin-hover-2: var(--appearance-skin-hover-bg2, rgba(168,180,198,.06));
  --zero-skin-active: var(--appearance-skin-active-bg, rgba(206,214,226,.14))
}
html[data-theme="light"] {
  --zero-skin-dim: var(--appearance-light-skin-dim, rgba(85,101,124,.12));
  --zero-skin-hover-1: var(--appearance-light-skin-hover-bg1, rgba(85,101,124,.10));
  --zero-skin-hover-2: transparent;
  --zero-skin-glow: transparent;
  --zero-skin-glow-strong: transparent;
  --zero-skin-active: var(--appearance-light-skin-active-bg, rgba(85,101,124,.12))
}
.zero-ceremony {
  color-scheme: dark;
  --color-bg: #070910; --color-surface: #0c0f18; --color-elevated: #141821; --color-panel: #1a1f2c;
  --color-fg: #eef2f8; --color-muted: #8b93a8; --color-subtle: #6a7388;
  --color-border: rgba(255, 255, 255, .1); --color-border-strong: rgba(255, 255, 255, .18);
  --color-accent: var(--appearance-accent, #d7dee8);
  --color-accent-fg: var(--appearance-foreground, #12161c);
  --color-ready: #3dba8a; --color-warn: #d4a054; --color-fail: #d46a62;
  --color-recovery: #7b82d4; --color-active: #4d7cff;
  --color-danger: var(--color-fail); --color-destructive-fg: #090b12; --color-ring: var(--color-accent);
  --zero-skin-dim: var(--appearance-skin-dim, rgba(226,232,240,.24));
  --zero-skin-glow: var(--appearance-skin-glow, rgba(236,241,248,.46));
  --zero-skin-glow-strong: var(--appearance-skin-glow-strong, rgba(255,255,255,.62));
  --zero-skin-hover-1: var(--appearance-skin-hover-bg1, rgba(214,222,234,.16));
  --zero-skin-hover-2: var(--appearance-skin-hover-bg2, rgba(168,180,198,.06));
  --zero-skin-active: var(--appearance-skin-active-bg, rgba(206,214,226,.14))
}
.zero-off {
  color-scheme: dark;
  --color-bg: #070910; --color-surface: #0c0f18; --color-elevated: #141821; --color-panel: #1a1f2c;
  --color-fg: #eef2f8; --color-muted: #8b93a8; --color-subtle: #6a7388;
  --color-border: rgba(255, 255, 255, .1); --color-border-strong: rgba(255, 255, 255, .18);
  --color-accent: var(--appearance-accent, #d7dee8);
  --zero-skin-dim: var(--appearance-skin-dim, rgba(226,232,240,.24));
  --zero-skin-glow: var(--appearance-skin-glow, rgba(236,241,248,.46));
  --zero-skin-glow-strong: var(--appearance-skin-glow-strong, rgba(255,255,255,.62));
  --zero-skin-hover-1: var(--appearance-skin-hover-bg1, rgba(214,222,234,.16));
  --zero-skin-hover-2: var(--appearance-skin-hover-bg2, rgba(168,180,198,.06));
  --zero-skin-active: var(--appearance-skin-active-bg, rgba(206,214,226,.14))
}
:root {
  --zero-theme-ease: cubic-bezier(.22,.8,.2,1);
  --zero-day: 0
}
html[data-theme="light"] { --zero-day: 1
}
html {
  transition: --zero-day var(--zero-theme-duration) var(--zero-theme-ease)
}
.zero-ceremony { --zero-day: 0
}
:root {
  --zero-theme-duration: 900ms
}
:root, html[data-theme="light"] {
  --color-bg: color-mix(in srgb, #090b12 calc((1 - var(--zero-day)) * 100%), #e7ebf1);
  --color-surface: color-mix(in srgb, #0c0f18 calc((1 - var(--zero-day)) * 100%), #fff);
  --color-elevated: color-mix(in srgb, #141821 calc((1 - var(--zero-day)) * 100%), #fff);
  --color-panel: color-mix(in srgb, #1a1f2c calc((1 - var(--zero-day)) * 100%), #f3f5f8);
  --color-fg: color-mix(in srgb, #eef1f8 calc((1 - var(--zero-day)) * 100%), #12161d);
  --color-muted: color-mix(in srgb, #8b93a8 calc((1 - var(--zero-day)) * 100%), #3c4654);
  --color-subtle: color-mix(in srgb, #6a7388 calc((1 - var(--zero-day)) * 100%), #5c6674);
  --color-accent: color-mix(in srgb, var(--appearance-accent, #d7dee8) calc((1 - var(--zero-day)) * 100%), var(--appearance-light-accent, #55657c));
  --color-accent-fg: color-mix(in srgb, var(--appearance-foreground, #12161c) calc((1 - var(--zero-day)) * 100%), var(--appearance-light-foreground, #fff));
  --color-destructive-fg: color-mix(in srgb, #090b12 calc((1 - var(--zero-day)) * 100%), #fff);
  --color-border: color-mix(in srgb, rgba(238,241,248,.10) calc((1 - var(--zero-day)) * 100%), rgba(18,22,29,.12));
  --color-border-strong: color-mix(in srgb, rgba(238,241,248,.18) calc((1 - var(--zero-day)) * 100%), rgba(18,22,29,.18));
  --color-ready: color-mix(in srgb, #3dba8a calc((1 - var(--zero-day)) * 100%), #2f6b4f);
  --color-warn: color-mix(in srgb, #d4a054 calc((1 - var(--zero-day)) * 100%), #9a7420);
  --color-fail: color-mix(in srgb, #d46a62 calc((1 - var(--zero-day)) * 100%), #b54b45);
  --color-recovery: color-mix(in srgb, #7b82d4 calc((1 - var(--zero-day)) * 100%), #5c6499);
  --color-active: color-mix(in srgb, #4d7cff calc((1 - var(--zero-day)) * 100%), #1f3a2e);
  --zero-skin-dim: color-mix(in srgb, var(--appearance-skin-dim, rgba(226,232,240,.24)) calc((1 - var(--zero-day)) * 100%), var(--appearance-light-skin-dim, rgba(85,101,124,.12)));
  --zero-skin-active: color-mix(in srgb, var(--appearance-skin-active-bg, rgba(206,214,226,.14)) calc((1 - var(--zero-day)) * 100%), var(--appearance-light-skin-active-bg, rgba(85,101,124,.12)));
  --zero-skin-hover-1: color-mix(in srgb, var(--appearance-skin-hover-bg1, rgba(214,222,234,.16)) calc((1 - var(--zero-day)) * 100%), var(--appearance-light-skin-hover-bg1, rgba(85,101,124,.10)));
  --zero-skin-hover-2: color-mix(in srgb, var(--appearance-skin-hover-bg2, rgba(168,180,198,.06)) calc((1 - var(--zero-day)) * 100%), transparent);
  --zero-skin-glow: color-mix(in srgb, var(--appearance-skin-glow, rgba(236,241,248,.46)) calc((1 - var(--zero-day)) * 100%), transparent);
  --zero-skin-glow-strong: color-mix(in srgb, var(--appearance-skin-glow-strong, rgba(255,255,255,.62)) calc((1 - var(--zero-day)) * 100%), transparent)
}
:root, .zero-ceremony {
  --zero-material-body: linear-gradient(color-mix(in srgb, rgba(24,29,41,.84) calc((1 - var(--zero-day)) * 100%), #fff), color-mix(in srgb, rgba(18,22,31,.92) calc((1 - var(--zero-day)) * 100%), #f7f8fb));
  --zero-material-shadow: color-mix(in srgb, rgba(0,0,0,.22) calc((1 - var(--zero-day)) * 100%), rgba(40,55,80,.07));
  --zero-material-highlight: color-mix(in srgb, rgba(255,255,255,.08) calc((1 - var(--zero-day)) * 100%), #fff);
  --zero-material-blur: 10px
}
html { transition: --zero-day var(--zero-theme-duration) var(--zero-theme-ease)
}`);
const publicNames = ["--color-bg","--color-surface","--color-elevated","--color-panel","--color-fg","--color-muted","--color-subtle","--color-accent","--color-accent-fg","--color-destructive-fg","--color-border","--color-border-strong","--color-ready","--color-warn","--color-fail","--color-recovery","--color-active","--zero-skin-a","--zero-skin-b","--zero-skin-c","--zero-skin-dim","--zero-skin-active","--zero-skin-hover-1","--zero-skin-hover-2","--zero-skin-glow","--zero-skin-glow-strong","--zero-material-body","--zero-material-shadow","--zero-material-highlight","--zero-material-blur","--color-ring","--color-danger","--zero-day","--zero-theme-duration","--zero-theme-ease"];
const sharedName = (name: string) => name.startsWith("--color-") ? name.replace("--color-", "--zero-theme-") :
  name.startsWith("--zero-skin-") ? name.replace("--zero-skin-", "--zero-theme-skin-") :
  name.startsWith("--zero-material-") ? name.replace("--zero-material-", "--zero-theme-material-") : name;
const sharedNames = publicNames.filter(n => n !== "--color-ring" && n !== "--color-danger").map(sharedName);
const sharedPath = new URL("../src/theme/room-tokens.css", import.meta.url);
const shared = postcss.parse(fs.existsSync(sharedPath) ? fs.readFileSync(sharedPath, "utf8") : "");

const current = loadCss(new URL("../src/styles.css", import.meta.url).pathname);
const computed = (css: Root, light: boolean, inputs: Record<string, string>, day?: number, scope?: string) =>
  computedProperties(css, light, inputs, day, scope, [...publicNames, ...sharedNames, "color-scheme", "transition"]);

const inputs = [{ id: "CSS fallbacks", vars: {} as Record<string, string> }, ...APPEARANCES.map(appearance => {
  const vars: Record<string, string> = {};
  applyAppearance({ style: { setProperty(name, value) { assert.ok(value !== null); vars[name] = value; } } }, appearance.id);
  return { id: appearance.id, vars };
})];
for (const appearance of inputs) for (const light of [false, true]) {
  for (const day of [undefined, 0.25, 0.5, 0.75]) {
    for (const scope of [undefined, ".zero-ceremony", ".zero-off", ".zero-ceremony+.zero-off"]) {
      test(`zeroOS resolved paint remains identical: ${appearance.id}, ${light ? "light" : "dark"}, day=${day ?? "mode"}, ${scope ?? "room"}`, () => {
        const original = computed(baseline, light, appearance.vars, day, scope);
        const extracted = computed(current, light, appearance.vars, day, scope);
        for (const name of [...publicNames, "color-scheme", ...(scope ? [] : ["transition"])]) {
          assert.notEqual(original[name], undefined, "baseline defines " + name);
          assert.equal(extracted[name], original[name], name);
        }
      });
    }
    test(`shared module resolves original room paint without zeroOS CSS: ${appearance.id}, ${light ? "light" : "dark"}, day=${day ?? "mode"}`, () => {
      const original = computed(baseline, light, appearance.vars, day);
      const standalone = computed(shared, light, appearance.vars, day);
      for (const name of publicNames.filter(n => n !== "--color-ring" && n !== "--color-danger")) {
        assert.equal(standalone[sharedName(name)], original[name], sharedName(name));
      }
      assert.equal(standalone["color-scheme"], original["color-scheme"]);
    });
  }
}

test("shared mode registration preserves inherited numeric animation contract", () => {
  const registration = shared.nodes.find(node => node.type === "atrule" && node.name === "property" && node.params === "--zero-day");
  assert.ok(registration && registration.type === "atrule", "shared --zero-day registration exists");
  const settings: Record<string, string> = {};
  registration.each(node => { if (node.type === "decl") settings[node.prop] = node.value; });
  assert.deepEqual(settings, { syntax: '"<number>"', "initial-value": "0", inherits: "true" });
});

test("shared CSS contains room paint only, with no zeroOS layout or component recipes", () => {
  assert.ok(shared.nodes.length > 0, "shared module exists");
  shared.walkRules(rule => {
    for (const selector of rule.selectors) assert.ok([":root", "html", 'html[data-theme="light"]', ".zero-ceremony"].includes(selector), selector);
    rule.each(node => { if (node.type === "decl") assert.ok(node.prop.startsWith("--zero-theme-") || node.prop === "--zero-day" || node.prop === "color-scheme", node.prop); });
  });
  shared.walkAtRules(rule => assert.ok(["property", "layer"].includes(rule.name), rule.name));
});
