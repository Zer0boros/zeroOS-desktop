import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";

type StateSetter<T> = (next: T | ((current: T) => T)) => void;
type ElementNode = { type: unknown; props: Record<string, unknown> };

const hookState: unknown[] = [];
const effects: Array<() => unknown> = [];
const intervals: Array<() => void> = [];
let hookCursor = 0;
let collectEffects = true;

function useState<T>(initial: T | (() => T)): [T, StateSetter<T>] {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  return [hookState[index] as T, (next) => {
    hookState[index] = typeof next === "function"
      ? (next as (current: T) => T)(hookState[index] as T)
      : next;
  }];
}

function useRef<T>(initial: T): { current: T } {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = { current: initial };
  return hookState[index] as { current: T };
}

function useEffect(effect: () => unknown) {
  if (collectEffects) effects.push(effect);
}

function useMemo<T>(factory: () => T): T {
  return factory();
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
const fixtureHooks = { useState, useEffect, useMemo, useRef,
  useCallback: (fn: unknown) => fn,
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useDebugValue: () => undefined,
};
mock.module("react", {
  exports: { ...reactNamed, default: { ...(reactDefault as Record<string, unknown>), ...fixtureHooks }, ...fixtureHooks },
} as unknown as Parameters<typeof mock.module>[1]);

const session = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    sessionStorage: {
      getItem: (key: string) => session.get(key) ?? null,
      removeItem: (key: string) => session.delete(key),
    },
    setInterval: (callback: () => void) => { intervals.push(callback); return 1; },
    clearInterval: () => undefined,
    confirm: () => true,
  },
});

const project = (id: string) => ({
  id,
  name: id,
  path: `/private/tmp/${id}`,
  realPath: `/private/tmp/${id}`,
  allowedRoots: ["src"],
  registeredAt: 1,
  baseBranch: "main",
  approvalScope: `scope-${id}` as string | null,
});

const projectA = project("project-a");
const projectB = project("project-b");
const projectC = project("project-c");
const status = (projects: ReturnType<typeof project>[]) => ({
  projects,
  tasks: [],
  activeTaskId: null,
  limits: {
    networkAccess: false,
    arbitraryShell: false,
    automaticMerge: false,
    automaticDeployment: false,
    maxTargetFiles: 8,
  },
});

const submissions: Array<{ projectId: string; prompt: string; targetPaths: string[] }> = [];
const statusReplies: Array<() => Promise<Response>> = [];
const treeRequests: URL[] = [];
let treeFiles = ["one.ts", "two.ts"];
const treeGates: Array<Promise<void>> = [];
const treeFailures: Error[] = [];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => { resolve = next; });
  return { promise, resolve };
}

function codingStatus(projects: ReturnType<typeof project>[]) {
  return Response.json({ ok: true, data: status(projects) });
}

function enqueueStatus(reply: () => Promise<Response>) {
  statusReplies.push(reply);
}

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes("/coding/projects/tree?")) {
    const request = new URL(url);
    treeRequests.push(request);
    const gate = treeGates.shift();
    if (gate) await gate;
    const failure = treeFailures.shift();
    if (failure) throw failure;
    const directory = request.searchParams.get("directory");
    return Response.json({ ok: true, data: {
      projectId: request.searchParams.get("projectId"),
      directory,
      scope: `scope-${request.searchParams.get("projectId")}`,
      entries: directory === null
        ? [{ path: "src", name: "src", kind: "directory" }]
        : treeFiles.map((name) => ({ path: `src/${name}`, name, kind: "file" })),
    } });
  }
  if (url.endsWith("/coding/tasks/create")) {
    const body = JSON.parse(String(init?.body)) as { projectId: string; prompt: string; targetPaths: string[] };
    submissions.push(body);
    return Response.json({ ok: true, data: {
      id: "task-1",
      ...body,
      status: "queued",
      createdAt: 1,
      updatedAt: 1,
      evidence: [],
    } });
  }
  if (url.endsWith("/coding/projects/register")) {
    return Response.json({ ok: true, data: projectC }, { status: 201 });
  }
  assert.ok(url.endsWith("/coding/status"));
  const reply = statusReplies.shift();
  assert.ok(reply, "the test schedules every status response explicitly");
  return reply();
};

const { CodingAgentView } = await import("../src/components/zeroos/CodingAgentView.tsx");
let tree: ElementNode;

function render() {
  hookCursor = 0;
  tree = CodingAgentView() as ElementNode;
  collectEffects = false;
}

function elements(node: unknown, found: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found);
    return found;
  }
  if (!node || typeof node !== "object" || !("type" in node) || !("props" in node)) return found;
  const element = node as ElementNode;
  found.push(element);
  for (const value of Object.values(element.props)) {
    if (typeof value !== "function") elements(value, found);
  }
  return found;
}

function content(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(content).join("");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return content((node as ElementNode).props.children);
}

function handler(node: ElementNode, name: string): (...args: unknown[]) => unknown {
  const value = node.props[name];
  assert.equal(typeof value, "function", `${name} handler is available`);
  return value as (...args: unknown[]) => unknown;
}

function action(label: string): ElementNode {
  const match = elements(tree).find((node) => typeof node.props.onClick === "function" && content(node.props.children).includes(label));
  assert.ok(match, `action ${label} is rendered`);
  return match;
}

function select(): ElementNode {
  const match = elements(tree).find((node) => node.type === "select");
  assert.ok(match, "repository selector is rendered");
  return match;
}

function options(): Array<{ value: string; disabled: boolean; label: string }> {
  return elements(select().props.children)
    .filter((node) => node.type === "option")
    .map((node) => ({
      value: String(node.props.value),
      disabled: Boolean(node.props.disabled),
      label: content(node.props.children),
    }));
}

function optionValues(): string[] {
  return options().map((option) => option.value);
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test("task creation requires the intended repository to remain explicitly available", async () => {
  enqueueStatus(async () => codingStatus([projectA]));
  render();
  for (const effect of effects) effect();
  await flush();
  render();

  const firstRead = deferred();
  const laterResponse = deferred();
  enqueueStatus(async () => {
    await firstRead.promise;
    return codingStatus([projectB, projectA]);
  });
  enqueueStatus(async () => {
    const earlierSnapshot = codingStatus([projectA]);
    await laterResponse.promise;
    return earlierSnapshot;
  });
  intervals[0]();
  intervals[0]();
  await flush();
  firstRead.resolve();
  await flush();
  render();

  handler(action("New task"), "onClick")();
  render();
  handler(select(), "onChange")({ target: { value: projectB.id } });
  const prompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  const targetPaths = elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.ok(prompt);
  assert.ok(targetPaths);
  handler(prompt, "onChange")({ target: { value: "Change the selected repository" } });
  handler(targetPaths, "onChange")({ target: { value: "src/selected.ts" } });
  render();
  assert.equal(select().props.value, projectB.id);
  assert.match(options().find((option) => option.value === projectB.id)!.label, /\/private\/tmp\/project-b/, "the visible selector identifies the approved directory");

  laterResponse.resolve();
  await flush();
  render();
  assert.deepEqual(options(), [
    { value: "", disabled: false, label: "Select repository" },
    { value: projectB.id, disabled: true, label: "Selected repository unavailable" },
    { value: projectA.id, disabled: false, label: `${projectA.name} · ${projectA.baseBranch} · ${projectA.path}` },
  ]);
  assert.equal(select().props.value, projectB.id, "the owner's intended repository ID remains explicit");
  assert.equal(action("Start candidate task").props.disabled, true);
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(submissions, [], "the handler also rejects an unavailable selected repository");
  render();
  assert.equal(select().props.value, projectB.id);
  assert.equal((elements(tree).find((node) => node.props.id === "coding-task-prompt")?.props.value), "Change the selected repository");
  assert.equal((elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts")?.props.value), "src/selected.ts");

  enqueueStatus(async () => codingStatus([projectA, projectB]));
  intervals[0]();
  await flush();
  render();
  assert.deepEqual(optionValues(), ["", projectA.id, projectB.id]);
  assert.equal(action("Start candidate task").props.disabled, false, "a fresh valid list restores the intended choice");

  const olderStatus = deferred();
  enqueueStatus(async () => {
    await olderStatus.promise;
    return codingStatus([projectA]);
  });
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  intervals[0]();
  intervals[0]();
  await flush();
  render();
  assert.deepEqual(optionValues(), ["", projectA.id, projectB.id]);

  olderStatus.resolve();
  await flush();
  render();
  assert.deepEqual(
    { displayedOptions: optionValues(), selectedId: select().props.value },
    { displayedOptions: ["", projectA.id, projectB.id], selectedId: projectB.id },
    "an older response cannot remove the selected option after a newer response was applied",
  );

  const openTaskDialog = elements(tree).find((node) => node.props.open === true && content(node.props.children).includes("New Coding Agent task"));
  assert.ok(openTaskDialog);
  handler(openTaskDialog, "onOpenChange")(false);
  render();
  handler(action("New task"), "onClick")();
  render();
  assert.equal(select().props.value, projectB.id, "reopening preserves the intentional choice");

  enqueueStatus(async () => codingStatus([projectA, projectB]));
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(submissions, [{ projectId: projectB.id, prompt: "Change the selected repository", targetPaths: ["src/selected.ts"] }]);

  render();
  handler(action("New task"), "onClick")();
  render();
  const oldTarget = elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.ok(oldTarget);
  handler(oldTarget, "onChange")({ target: { value: "src/old-project.ts" } });
  render();
  const taskDialogBeforeApproval = elements(tree).find((node) => node.props.open === true && content(node.props.children).includes("New Coding Agent task"));
  assert.ok(taskDialogBeforeApproval);
  handler(taskDialogBeforeApproval, "onOpenChange")(false);
  render();
  handler(action("Manage repositories"), "onClick")();
  render();
  assert.match(content(tree), /Git repository or subdirectory path/);
  const byPlaceholder = (placeholder: string) => {
    const input = elements(tree).find((node) => node.props.placeholder === placeholder);
    assert.ok(input);
    return input;
  };
  handler(byPlaceholder("zeroOS"), "onChange")({ target: { value: projectC.name } });
  handler(byPlaceholder("/Users/you/Documents/MyProject"), "onChange")({ target: { value: projectC.path } });
  handler(byPlaceholder("src, server, tests"), "onChange")({ target: { value: "src" } });
  render();
  enqueueStatus(async () => Response.json({ ok: false, error: "test status unavailable" }, { status: 500 }));
  handler(action("Approve repository"), "onClick")();
  await flush();
  render();
  handler(action("New task"), "onClick")();
  render();
  const registeredPrompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  const registeredTargets = elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.ok(registeredPrompt);
  assert.ok(registeredTargets);
  assert.equal(registeredTargets.props.value, "", "approving another repository clears targets from the previous project");
  handler(registeredPrompt, "onChange")({ target: { value: "Change the registered repository" } });
  handler(registeredTargets, "onChange")({ target: { value: "src/registered.ts" } });
  render();
  assert.deepEqual(
    options(),
    [
      { value: "", disabled: false, label: "Select repository" },
      { value: projectC.id, disabled: true, label: "Selected repository unavailable" },
      { value: projectA.id, disabled: false, label: `${projectA.name} · ${projectA.baseBranch} · ${projectA.path}` },
      { value: projectB.id, disabled: false, label: `${projectB.name} · ${projectB.baseBranch} · ${projectB.path}` },
    ],
    "a registered repository remains explicit when its follow-up refresh fails",
  );
  assert.equal(action("Start candidate task").props.disabled, true);
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.equal(submissions.length, 1, "the unavailable registered repository is not submitted");

  enqueueStatus(async () => codingStatus([projectA, projectB, projectC]));
  intervals[0]();
  await flush();
  render();
  assert.deepEqual(optionValues(), ["", projectA.id, projectB.id, projectC.id]);
  assert.equal(select().props.value, projectC.id);
  assert.equal(action("Start candidate task").props.disabled, false);
  enqueueStatus(async () => codingStatus([projectA, projectB, projectC]));
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(submissions, [
    { projectId: projectB.id, prompt: "Change the selected repository", targetPaths: ["src/selected.ts"] },
    { projectId: projectC.id, prompt: "Change the registered repository", targetPaths: ["src/registered.ts"] },
  ]);
});

test("S25 browser selects exact files, keeps manual entry, preserves polling and clears stale authority", async () => {
  hookState.length = 0;
  effects.length = 0;
  intervals.length = 0;
  statusReplies.length = 0;
  submissions.length = 0;
  treeRequests.length = 0;
  treeGates.length = 0;
  treeFailures.length = 0;
  treeFiles = ["one.ts", "two.ts"];
  collectEffects = true;
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  render();
  for (const effect of effects) effect();
  await flush();
  render();
  handler(action("New task"), "onClick")();
  render();
  handler(select(), "onChange")({ target: { value: projectB.id } });
  render();
  const prompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  assert.ok(prompt);
  handler(prompt, "onChange")({ target: { value: "Change selected source files" } });
  handler(action("Browse files"), "onClick")();
  await flush();
  render();
  assert.deepEqual(treeRequests.map((item) => item.searchParams.get("directory")), [null], "opening fetches only approved roots");
  assert.equal(elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts")?.props.value, "", "opening does not guess targets");
  const expand = elements(tree).find((node) => node.props["aria-label"] === "Expand src");
  assert.ok(expand);
  handler(expand, "onClick")();
  await flush();
  render();
  assert.equal(treeRequests[1]?.searchParams.get("expectedScope"), "scope-project-b");
  assert.equal(treeRequests[1]?.searchParams.get("directory"), "src");
  for (const file of ["src/one.ts", "src/two.ts"]) {
    const checkbox = elements(tree).find((node) => node.props["aria-label"] === `Select ${file}`);
    assert.ok(checkbox);
    handler(checkbox, "onChange")({ target: { checked: true } });
    render();
  }
  const input = () => elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.equal(input()?.props.value, "src/one.ts, src/two.ts");
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  intervals[0]();
  await flush();
  render();
  assert.equal(select().props.value, projectB.id);
  assert.equal(input()?.props.value, "src/one.ts, src/two.ts");
  assert.equal(treeRequests.length, 2, "polling does not refetch the tree");
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(submissions, [{ projectId: projectB.id, prompt: "Change selected source files", targetPaths: ["src/one.ts", "src/two.ts"], expectedScope: "scope-project-b" }]);
  render();
  handler(action("New task"), "onClick")();
  render();
  const manualPrompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  assert.ok(manualPrompt);
  handler(manualPrompt, "onChange")({ target: { value: "Change manually selected source" } });
  handler(input()!, "onChange")({ target: { value: "src/manual.ts" } });
  render();
  assert.equal(input()?.props.value, "src/manual.ts", "manual fallback remains editable");
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(submissions[1], { projectId: projectB.id, prompt: "Change manually selected source", targetPaths: ["src/manual.ts"] });
  render();
  handler(action("New task"), "onClick")();
  render();
  handler(action("Browse files"), "onClick")();
  await flush();
  render();
  enqueueStatus(async () => codingStatus([projectA, { ...projectB, approvalScope: "changed-scope" }]));
  intervals[0]();
  await flush();
  render();
  assert.match(content(tree), /scope changed|approval changed/i);
  assert.equal(action("Start candidate task").props.disabled, true);
  handler(select(), "onChange")({ target: { value: projectA.id } });
  render();
  assert.equal(input()?.props.value, "", "switching projects clears old targets");
});

test("S25 selection limit and late tree reply cannot retarget a changed repository", async () => {
  hookState.length = 0;
  effects.length = 0;
  intervals.length = 0;
  statusReplies.length = 0;
  submissions.length = 0;
  treeRequests.length = 0;
  treeGates.length = 0;
  treeFailures.length = 0;
  treeFiles = Array.from({ length: 9 }, (_, index) => `file-${index}.ts`);
  collectEffects = true;
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  render();
  for (const effect of effects) effect();
  await flush();
  render();
  handler(action("New task"), "onClick")();
  render();
  handler(select(), "onChange")({ target: { value: projectB.id } });
  render();
  const prompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  assert.ok(prompt);
  handler(prompt, "onChange")({ target: { value: "Change eight synthetic files" } });
  handler(action("Browse files"), "onClick")();
  await flush();
  render();
  const expand = elements(tree).find((node) => node.props["aria-label"] === "Expand src");
  assert.ok(expand);
  handler(expand, "onClick")();
  await flush();
  render();
  for (let index = 0; index < 8; index++) {
    const checkbox = elements(tree).find((node) => node.props["aria-label"] === `Select src/file-${index}.ts`);
    assert.ok(checkbox);
    handler(checkbox, "onChange")({ target: { checked: true } });
    render();
  }
  const ninth = elements(tree).find((node) => node.props["aria-label"] === "Select src/file-8.ts");
  assert.equal(ninth?.props.disabled, true);
  const input = elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.ok(input);
  handler(input, "onChange")({ target: { value: treeFiles.map((name) => `src/${name}`).join(", ") } });
  render();
  assert.equal(action("Start candidate task").props.disabled, true, "manual entry cannot bypass the displayed limit");
  handler(select(), "onChange")({ target: { value: projectA.id } });
  render();
  assert.equal(elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts")?.props.value, "");

  const pending = deferred();
  treeGates.push(pending.promise);
  handler(action("Browse files"), "onClick")();
  render();
  handler(select(), "onChange")({ target: { value: projectB.id } });
  pending.resolve();
  await flush();
  render();
  assert.equal(select().props.value, projectB.id);
  assert.ok(!content(tree).includes("file-0.ts"), "a late response for the old project is discarded");
  assert.deepEqual(submissions, []);
});

test("S25 temporary tree transport failure preserves manual target entry", async () => {
  hookState.length = 0;
  effects.length = 0;
  intervals.length = 0;
  statusReplies.length = 0;
  submissions.length = 0;
  treeRequests.length = 0;
  treeGates.length = 0;
  treeFailures.length = 0;
  treeFiles = ["one.ts"];
  collectEffects = true;
  enqueueStatus(async () => codingStatus([projectA]));
  render();
  for (const effect of effects) effect();
  await flush();
  render();
  handler(action("New task"), "onClick")();
  render();
  const prompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  const input = elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.ok(prompt && input);
  handler(prompt, "onChange")({ target: { value: "Change manual synthetic source" } });
  handler(input, "onChange")({ target: { value: "src/manual.ts" } });
  render();
  handler(action("Browse files"), "onClick")();
  await flush();
  render();
  treeFailures.push(new Error("Synthetic tree transport unavailable"));
  const expand = elements(tree).find((node) => node.props["aria-label"] === "Expand src");
  assert.ok(expand);
  handler(expand, "onClick")();
  await flush();
  render();
  assert.equal(elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts")?.props.value, "src/manual.ts");
  assert.equal(action("Start candidate task").props.disabled, false);
  assert.match(content(tree), /Synthetic tree transport unavailable/);
});

test("S25 approval mismatch disables Browse and Start without losing the manual draft", async () => {
  hookState.length = 0;
  effects.length = 0;
  intervals.length = 0;
  statusReplies.length = 0;
  submissions.length = 0;
  treeRequests.length = 0;
  treeGates.length = 0;
  treeFailures.length = 0;
  collectEffects = true;
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  render();
  for (const effect of effects) effect();
  await flush();
  render();
  handler(action("New task"), "onClick")();
  render();
  handler(select(), "onChange")({ target: { value: projectB.id } });
  render();
  const prompt = elements(tree).find((node) => node.props.id === "coding-task-prompt");
  const targets = elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts");
  assert.ok(prompt && targets);
  handler(prompt, "onChange")({ target: { value: "Change manually selected source" } });
  handler(targets, "onChange")({ target: { value: "src/one.ts" } });
  render();

  enqueueStatus(async () => codingStatus([projectA, { ...projectB, approvalScope: null }]));
  intervals[0]();
  await flush();
  render();
  assert.equal(select().props.value, projectB.id);
  assert.equal(elements(tree).find((node) => node.props.id === "coding-task-prompt")?.props.value, "Change manually selected source");
  assert.equal(elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts")?.props.value, "src/one.ts");
  assert.equal(action("Browse files").props.disabled, true);
  assert.equal(action("Start candidate task").props.disabled, true);
  assert.match(content(tree), /approval.*scope.*unavailable|scope.*approval.*unavailable/i);
  handler(action("Browse files"), "onClick")();
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(treeRequests, []);
  assert.deepEqual(submissions, []);

  enqueueStatus(async () => codingStatus([projectA, projectB]));
  intervals[0]();
  await flush();
  render();
  assert.equal(select().props.value, projectB.id);
  assert.equal(elements(tree).find((node) => node.props.id === "coding-task-prompt")?.props.value, "Change manually selected source");
  assert.equal(elements(tree).find((node) => node.props.placeholder === "src/example.ts, tests/example.test.ts")?.props.value, "src/one.ts");
  assert.equal(action("Browse files").props.disabled, false);
  assert.equal(action("Start candidate task").props.disabled, false);
  enqueueStatus(async () => codingStatus([projectA, projectB]));
  handler(action("Start candidate task"), "onClick")();
  await flush();
  assert.deepEqual(submissions, [{ projectId: projectB.id, prompt: "Change manually selected source", targetPaths: ["src/one.ts"] }]);
});
