// PRODUCT-05 candidate r01 (A wiring of Kitty's 05-DESKTOP-CLASS-CHANGES.md): scoped stylesheet hook,
// roster name titles, invite focus return (DA10), static and dynamic notice semantics (DA8). Synthetic, no I/O.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UsersAccessWorkspace } from "../src/components/zeroos/users-access/UsersAccessWorkspace";
import { SessionList } from "../src/components/zeroos/users-access/PersonalAccessView";
import { Notice } from "../src/components/zeroos/users-access/shared";

type El = React.ReactElement<Record<string, unknown>>;
const src = (path: string) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("05C-r01 Users & Access stylesheet is scoped to Users & Access and the shared OFF screen switch", () => {
  assert.match(src("styles.css"), /@import "\.\/components\/zeroos\/users-access\/usersAccess\.css";/);
  const css = src("components/zeroos/users-access/usersAccess.css");
  for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((r) => r.split("{")[0].trim()).filter((s) => s && !s.startsWith("@")))
    for (const selector of rule.split(",")) assert.match(selector.trim(), /^(?:\[data-users-access\]|\.zero-on-off \.ua-switch(?::disabled|:focus-visible|(?:\[aria-checked=true\])?(?::after)?)$)/, `unscoped selector: ${selector}`);
  assert.doesNotMatch(src("components/zeroos/users-access/UsersAccessWorkspace.tsx"), /import\s+["'][^"']+\.css["']/, "no CSS import in a node-tested component");
  const page = renderToStaticMarkup(React.createElement(() => UsersAccessWorkspace({ localSession: "unavailable" })));
  assert.match(page, /^(?:<div data-users-access=""><\/div>)?<div class="ua-board" data-ua-board="" data-users-access="">/, "RB3: the board root carries the scope attribute");
});

test("05 closeout DA8: ordinary notices are static; dynamic status and errors keep announcement semantics", () => {
  assert.equal((Notice({ title: "Per-person feature grants are unavailable" }) as El).props.role, undefined);
  assert.equal((Notice({ title: "Updated result", live: true }) as El).props.role, "status");
  assert.equal((Notice({ title: "Failed", alert: true, tone: "fail" }) as El).props.role, "alert");
  const changed = SessionList({ result: { status: "unavailable", reason: "Synthetic new refusal" } }) as El;
  assert.equal(changed.type, Notice);
  assert.equal(changed.props.live, true, "an asynchronous refusal explicitly remains announced");
  const rendered = renderToStaticMarkup(changed);
  assert.match(rendered, /role="status"/);
  assert.match(rendered, /Synthetic new refusal/);
});


test("05 closeout: notice wrapping is independent of live roles and operation results retain their live region", () => {
  const notice = Notice({ title: "Static explanation" }) as El;
  assert.equal(notice.props["data-access-notice"], "");
  const css = src("components/zeroos/users-access/usersAccess.css");
  assert.match(css, /\[data-users-access\] \[data-access-notice\]/);
  assert.match(src("components/zeroos/users-access/AccessOperationDialog.tsx"), /<div className="mt-4 space-y-3" aria-live="polite">/);
});
