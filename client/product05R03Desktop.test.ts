// PRODUCT-05 candidate r03 (A): desktop fixes for Kitty's DA3 (no Video mention),
// DA14 (no Super in the invite dialog; Invite disabled while the server refuses
// invites) and the DA15 reading for reply stops (the 'Stopped' label only on a
// server-confirmed stop). Synthetic, no I/O.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UNAVAILABLE_FEATURES } from "../src/lib/zeroos/usersAccess";
import { UsersAccessWorkspace } from "../src/components/zeroos/users-access/UsersAccessWorkspace";
import { CAPABILITY_NAV } from "../src/lib/zeroos/nav";
import { executionState } from "../src/zer0/stage/ConversationStream";
import type { ExecutionDetail } from "../src/zer0/api/productTypes";

const src = (path: string) => fs.readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("05-r03 DA3 Users & Access and System never mention Video; it stays unavailable", () => {
  const page = renderToStaticMarkup(createElement(() => UsersAccessWorkspace({ localSession: "unavailable" })));
  assert.doesNotMatch(page, /data-unavailable-features/, "rb1: no unavailable-features list on Users & Access");
  assert.doesNotMatch(page, /video/i, "Users & Access page");
  assert.equal(UNAVAILABLE_FEATURES.some((f) => /video/i.test(`${f.id} ${f.label} ${f.reason}`)), false);
  // RB3 A5 (Ruling 11): video is no longer a feature id at all (rb3CleanNoVideo.test.ts).
  const overview = src("components/zeroos/system/Overview.tsx");
  assert.doesNotMatch(overview, /Video|runtimeResidency\.video/, "System overview lists no Video row");
  assert.match(overview, /name: "Image"/, "the other capability rows remain");
  assert.equal(CAPABILITY_NAV.some((item) => (item.capability as string | undefined) === "video" || /video/i.test(item.label)), false);
  for (const file of ["lib/zeroos/usersAccess.ts", "components/zeroos/users-access/UsersAccessWorkspace.tsx", "components/zeroos/users-access/UsersAccessPanel.tsx", "lib/zeroos/nav.ts"]) {
    assert.doesNotMatch(src(file).replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ""), /["'`][^"'`\n]*\bVideo\b/, `${file} has no Video string`);
  }
});

const detail = (patch: Partial<ExecutionDetail>): ExecutionDetail => ({ executionId: "ce_1", threadId: "wt_1", turnId: "wu_1", threadRevision: 1, requestText: "r", phase: "running", outcome: null, publicationAcknowledged: false, previousExecutionId: null, selection: { provider: "fixture", model: "scripted", runtime: "fixture", mode: "coding", maxTokens: 1, temperature: 0 }, budget: { generations: 1, tools: 0, checks: 0, pendingAccess: 0, dispatchDeadline: 1 }, answer: null, pause: null, live: true, stopTarget: null, historyInert: false, workspaceIsolated: false, scopeBlocked: false, recovery: { callerSettled: false, workspaceAction: null, checkBlocked: false, requiresOwnerReview: false }, pendingAccess: null, ...patch } as ExecutionDetail);

test("05-r03 DA15 reply stop: 'Stopped' only for a server-confirmed, acknowledged terminal stop", () => {
  for (const patch of [{ phase: "running" }, { phase: "settling", outcome: "stopped" }, { phase: "terminal", outcome: "stopped", publicationAcknowledged: false }, { phase: "running", outcome: "stopped" }] as Partial<ExecutionDetail>[]) {
    assert.doesNotMatch(executionState(detail(patch)), /Stopped/, JSON.stringify(patch));
  }
  assert.equal(executionState(detail({ phase: "terminal", outcome: "stopped", publicationAcknowledged: true })), "Stopped");
});
