// PRODUCT-05A desktop: mock/simulation controls removed, honest copy, composer-adjacent
// request feedback and Users & Access unavailable states. Synthetic, no I/O.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useZeroOS } from "../src/lib/zeroos/store";
import { presentationAccess } from "../src/lib/zeroos/nav";
import { IdentityChip } from "../src/components/zeroos/presentation/Shell";
import { RoleSwitcher } from "../src/components/zeroos/RoleSwitcher";
import { LockoutScreen } from "../src/components/zeroos/LockoutScreen";
import { BootScreen } from "../src/components/zeroos/BootScreen";
import { UNAVAILABLE_FEATURES, featureBackendAvailable } from "../src/lib/zeroos/usersAccess";
import { UsersAccessWorkspace } from "../src/components/zeroos/users-access/UsersAccessWorkspace";

type El = React.ReactElement<Record<string, unknown>>;
const src = (path: string) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
function nodes(tree: React.ReactNode): El[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  return [tree, ...nodes(tree.props.children as React.ReactNode)];
}
function text(tree: React.ReactNode): string {
  if (Array.isArray(tree)) return tree.map(text).join(" ");
  if (React.isValidElement<{ children?: React.ReactNode }>(tree)) return text(tree.props.children);
  return typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
}
function view<T>(render: () => T): T {
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H;
  internals.H = {
    useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue: () => {}, useEffect: () => {}, useLayoutEffect: () => {},
    useCallback: (fn: unknown) => fn, useEffectEvent: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (v: unknown) => ({ current: v }),
    useState: (initial: unknown) => [typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}],
  };
  try { return render(); } finally { internals.H = previous; }
}
function withState(patch: Partial<ReturnType<typeof useZeroOS.getState>>, run: () => void) {
  const old = useZeroOS.getState();
  try { useZeroOS.setState(patch); run(); } finally { useZeroOS.setState(old); }
}

test("05A-1 identity chip has no role menu, Preview select or simulation action", () => {
  for (const localSeat of [true, false, null]) withState({ localSeat }, () => {
    const chip = view(() => RoleSwitcher({ compact: false }));
    assert.equal(chip.type, IdentityChip);
    const tree = nodes(IdentityChip(chip.props));
    assert.ok(tree.some((n) => n.props["data-identity-chip"] !== undefined));
    assert.equal(tree.some((n) => n.props.role === "menuitemradio" || n.type === "select" || typeof n.props.onClick === "function"), false);
    // Owner t960u: the Mac name is now just "Admin" (the display name), so "Admin" is allowed once as the name;
    // no role label or role switch text may appear beside it.
    assert.doesNotMatch(text(tree[0]), /Preview state|Advanced|User ·|Admin ·|· Admin/);
  });
  assert.equal("preview" in useZeroOS.getState(), false, "store exposes no lifecycle simulation action");
  const role = src("components/zeroos/RoleSwitcher.tsx");
  assert.doesNotMatch(role, /DropdownMenu|menuitemradio|PREVIEWS|Preview state|\.preview\(/);
  assert.doesNotMatch(src("lib/zeroos/store/systemSlice.ts"), /\bpreview\s*:/);
});

test("05A-1 lockout offers Try again and no Switch to Admin", () => {
  for (const lifecycle of ["recovery", "startup_failed"] as const) withState({ lifecycle, access: "user", localSeat: false }, () => {
    const tree = nodes(view(LockoutScreen));
    const labels = tree.filter((n) => typeof n.props.onClick === "function").map((n) => text(n.props.children as React.ReactNode));
    assert.deepEqual(labels, ["Try again"]);
    assert.doesNotMatch(text(tree[0]), /Switch to Admin/);
  });
});

test("05A-1 presentationAccess opens administration on the local seat only, partition unchanged", () => {
  for (const access of ["user", "advanced", "admin"] as const) {
    assert.equal(presentationAccess(access, true), "admin");
    assert.equal(presentationAccess(access, false), access);
    assert.equal(presentationAccess(access, null), access);
  }
});

test("05A-1 Sidebar shows administration on the seat without switching the persisted partition", async () => {
  const { Sidebar } = await import("../src/components/zeroos/Sidebar");
  const shown = (localSeat: boolean | null) => {
    let found: { system: boolean; users: boolean } = { system: false, users: false };
    withState({ access: "user", localSeat }, () => {
      const shell = nodes(view(() => Sidebar({})));
      const list = shell.find(node => node.props.navigation !== undefined);
      assert.ok(list, "Sidebar renders the navigation slot");
      const tree = nodes(list.props.navigation as React.ReactNode);
      found = { system: tree.some((n) => n.props.label === "System" && typeof n.props.onToggle === "function"), users: tree.some((n) => n.key === "users") };
      assert.equal(useZeroOS.getState().access, "user");
    });
    return found;
  };
  assert.equal(shown(true).system, true, "seat opens administration");
  assert.deepEqual(shown(false), { system: false, users: false }, "off seat stays in the persisted partition's presentation");
});

test("05A-1 failed startup on the seat shows Retry directly; off the seat it defers to the lockout", () => {
  withState({ lifecycle: "startup_failed", lifecycleRequest: null, access: "user", localSeat: true }, () => {
    assert.match(text(view(BootScreen) as React.ReactNode), /Retry startup/);
  });
  withState({ lifecycle: "startup_failed", lifecycleRequest: null, access: "user", localSeat: false }, () => {
    assert.equal(view(BootScreen), null);
  });
});

test("05A-2 shell paused heading and Supervisor hint use product copy", () => {
  const shell = src("components/zeroos/AppShell.tsx");
  assert.match(shell, /Refreshing your content/);
  assert.match(shell, /Content paused/);
  // b04: the Supervisor card moved to SupervisorStatusScreen.tsx (AppShell renders it).
  assert.match(src("components/zeroos/SupervisorStatusScreen.tsx"), /Open zeroOS on this Mac, then refresh this page\./);
  assert.match(shell, /return <SupervisorStatusScreen view=\{supervisorView\} \/>;/);
  assert.doesNotMatch(shell, /npm run api/);
  assert.match(shell, /level !== "admin"\) \{\s*return <LockoutScreen \/>/);
});

test("05A-3 request feedback (composerStatus) sits beside the composer, not in the transcript scroll area", () => {
  const pane = src("components/zeroos/ChatPane.tsx");
  // PRODUCT-05C: the copy comes from the shared selector, never from a local literal.
  assert.doesNotMatch(pane, /Working…|Stopping…|Sending…/);
  assert.equal((pane.match(/data-chat-request-feedback/g) ?? []).length, 1);
  const slot = pane.indexOf("<ComposerSlot "), feedback = pane.indexOf("data-chat-request-feedback"), composer = pane.indexOf("<Composer ", slot);
  assert.ok(slot > pane.indexOf("</ScrollArea>") && slot < feedback && feedback < composer && composer < pane.indexOf("</ComposerSlot>"), "feedback is in the composer slot immediately before the Composer");
  const scroll = pane.slice(pane.indexOf("<ScrollArea"), pane.indexOf("</ScrollArea>"));
  assert.doesNotMatch(scroll, /status05|composerStatus|data-chat-request-feedback|thinking-shimmer/);
  assert.match(pane, /const status05 = composerStatus\(chat05, scope05\);/);
  assert.match(pane.slice(feedback - 80, composer), /\{status05 \? <p role="status" aria-live="polite" data-chat-request-feedback=\{status05\.kind\}/);
  assert.match(pane.slice(feedback, composer), /\{status05\.text\}/);
});


test("05A-4 Users & Access lists every backend-less capability as unavailable", () => {
  // rb1: Super (own devices) and invitations exist now (host Users & Access board).
  assert.deepEqual(UNAVAILABLE_FEATURES.map((f) => f.id), ["grants", "power-helper", "delegation"]);
  // RB3 A5 (Ruling 11): video is no longer a feature id at all (rb3CleanNoVideo.test.ts).
  for (const f of UNAVAILABLE_FEATURES) assert.equal(featureBackendAvailable(f.id), false);
  const page = renderToStaticMarkup(React.createElement(() => UsersAccessWorkspace({ localSession: "unavailable" })));
  // rb1: the workspace no longer prints an unavailable-features list (contradictory with People); grants stay disabled in place.
  assert.doesNotMatch(page, /data-unavailable-feature/);
  assert.doesNotMatch(page, /Video/);
});

test("05A-4 production Users & Access source carries no sample people or local role selector", () => {
  for (const file of ["components/zeroos/users-access/UsersAccessPanel.tsx", "components/zeroos/users-access/UsersAccessWorkspace.tsx", "components/zeroos/users.tsx", "lib/zeroos/usersAccess.ts", "lib/zeroos/usersAccessApi.ts"]) {
    const s = src(file);
    assert.doesNotMatch(s, /Pat Example|Alex|Jamie|Sample user|sampleUsers|demoPeople|MOCK_|mockPeople/i, file);
    assert.doesNotMatch(s, /setAccess\(/, `${file} has no local role selector`);
  }
});
