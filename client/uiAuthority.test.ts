import assert from "node:assert/strict";
import test from "node:test";

const browserStorage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => browserStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void browserStorage.set(key, value),
    removeItem: (key: string) => void browserStorage.delete(key),
  },
});

const { useZeroOS } = await import("../src/lib/zeroos/store/index.ts");
const { conversationDurability } = await import("../src/lib/zeroos/conversationApi.ts");
const { persistOptions } = await import("../src/lib/zeroos/store/persistence.ts");
const { diagnosticsCapabilityStatus, diagnosticsSharedRuntimeStatus, resolveSystemAuthorityPoll, runtimeAuthority } = await import("../src/lib/zeroos/uiAuthority.ts");

const coldResidency = {
  main: "off" as const,
  reasoning: "off" as const,
  coding: "off" as const,
  image: "off" as const,
  vision: "off" as const,
  video: "off" as const,
};

function resetAuthorityState() {
  useZeroOS.setState({
    lifecycle: "ready",
    lifecycleRequest: null,
    residency: coldResidency,
    memoryUsedGb: 0,
    memoryPressure: 0,
    capability: "auto",
    reasoningChats: {},
    reasoningLastActivityAt: 0,
    nav: "chat",
    currentId: "chat-1",
  });
}

test("capability and shared Reasoning selection do not assert model residency", () => {
  resetAuthorityState();

  for (const capability of ["coding", "vision", "image", "reasoning"] as const) {
    useZeroOS.getState().setCapability(capability);
    assert.deepEqual(useZeroOS.getState().residency, coldResidency);
  }

  assert.equal(useZeroOS.getState().reasoningChats["chat-1"], true);
});

test("browser navigation does not alter lifecycle, residency or RAM authority", () => {
  resetAuthorityState();
  useZeroOS.setState({ memoryUsedGb: 17.25, memoryPressure: 63 });

  useZeroOS.getState().setNav("models");

  const state = useZeroOS.getState();
  assert.equal(state.lifecycle, "ready");
  assert.deepEqual(state.residency, coldResidency);
  assert.equal(state.memoryUsedGb, 17.25);
  assert.equal(state.memoryPressure, 63);
});

test("chat writes and completion do not manufacture lifecycle, residency or RAM values", async () => {
  resetAuthorityState();
  const conversation = { id: "chat-1", title: "", createdAt: 1, updatedAt: 1, messages: [] };
  useZeroOS.setState({ conversations: [conversation], workspaces: { ...useZeroOS.getState().workspaces, user: { conversations: [conversation], currentId: "chat-1" } } });
  const accepted = conversationDurability.accept("user", {
    schemaVersion: 1, access: "user", revision: 0, currentId: "chat-1", conversations: [conversation], savedAt: 1,
  }, conversationDurability.ticket("user"));
  assert.equal(accepted, true);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { conversations: typeof conversation[]; currentId: string; expectedRevision: number };
    return new Response(JSON.stringify({ ok: true, data: { path: "/tmp/conversations.json", workspace: {
      schemaVersion: 1, access: "user", revision: body.expectedRevision + 1, currentId: body.currentId, conversations: body.conversations, savedAt: 2,
    } } }));
  };
  try {
    const before = { lifecycle: useZeroOS.getState().lifecycle, residency: useZeroOS.getState().residency, memoryUsedGb: 17.25, memoryPressure: 63 };
    useZeroOS.setState({ memoryUsedGb: before.memoryUsedGb, memoryPressure: before.memoryPressure });
    assert.ok(useZeroOS.getState().pushUser("question", []));
    useZeroOS.getState().pushAssistant("answer");
    assert.equal(useZeroOS.getState().lifecycle, before.lifecycle);
    assert.deepEqual(useZeroOS.getState().residency, before.residency);
    assert.equal(useZeroOS.getState().memoryUsedGb, before.memoryUsedGb);
    assert.equal(useZeroOS.getState().memoryPressure, before.memoryPressure);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("lifecycle controls expose pending presentation without asserting a Supervisor state", async (t) => {
  resetAuthorityState();
  let resolveObservation!: (response: Response) => void;
  const observation = new Promise<Response>(resolve => { resolveObservation = resolve; });
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL) => {
    assert.equal(input, "http://127.0.0.1:8787/ai-runtime/requests");
    return observation;
  });
  useZeroOS.getState().beginStop();
  assert.equal(useZeroOS.getState().lifecycleRequest, null);
  resolveObservation(Response.json({ ok: true, sessionId: "synthetic-session", requests: [] }));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(useZeroOS.getState().lifecycle, "ready");
  assert.equal(useZeroOS.getState().lifecycleRequest, "stop");

  useZeroOS.setState({ lifecycle: "off", lifecycleRequest: null });
  useZeroOS.getState().start();
  assert.equal(useZeroOS.getState().lifecycle, "off");
  assert.equal(useZeroOS.getState().lifecycleRequest, "start");
});

test("legacy browser authority cannot override a newer Supervisor snapshot", () => {
  resetAuthorityState();
  const current = useZeroOS.getState();
  const merged = persistOptions.merge?.({
    lifecycle: "active",
    lifecycleRequest: "stop",
    residency: { main: "hot", reasoning: "hot", coding: "hot", image: "hot", vision: "hot", video: "hot" },
    memoryUsedGb: 64,
    memoryPressure: 99,
    nav: "models",
  }, current) as typeof current;
  assert.equal(merged.lifecycle, "ready");
  assert.equal(merged.lifecycleRequest, null);
  assert.deepEqual(merged.residency, coldResidency);
  assert.equal(merged.memoryUsedGb, 0);
  assert.equal(merged.memoryPressure, 0);
  assert.equal(merged.nav, "models");
});

test("failed telemetry is unknown while an independent Supervisor inventory survives", () => {
  const supervisor = {
    lifecycle: "ready" as const,
    message: "Ready",
    bootIndex: 8,
    stopIndex: -1,
    bootStages: [],
    stopStages: [],
    runtime: { state: "ready" as const, runtime: "mlx-lm" as const, model: "synthetic", loaded: true, reasoningAvailable: true, visionAvailable: true, visionLoaded: false, imageAvailable: true, imageLoaded: false },
    acceptingAIRequests: true,
    recovery: { state: "idle" as const, reason: "", progress: 0, checks: [], events: [] },
    sessionMarkerPath: "/tmp/session",
    recoveryLogPath: "/tmp/recovery",
    lifecycleAuditPath: "/tmp/audit",
  };
  const resolved = resolveSystemAuthorityPoll(
    { status: "rejected", reason: new Error("telemetry unavailable") },
    { status: "fulfilled", value: supervisor },
  );
  assert.equal(resolved.ram, null);
  assert.equal(resolved.supervisor, supervisor);
  assert.deepEqual(resolved.errors, ["telemetry unavailable"]);
  const view = runtimeAuthority(resolved.supervisor);
  assert.equal(view.residency.main, "hot");
  assert.equal(view.residency.reasoning, "warm");
  assert.equal(view.residency.vision, "off");

  const unknown = runtimeAuthority(null);
  assert.equal(unknown.lifecycle, null);
  assert.deepEqual(new Set(Object.values(unknown.residency)), new Set(["unknown"]));

  const olderRuntime = runtimeAuthority({
    ...supervisor,
    runtime: { state: "ready", runtime: "mlx-lm", model: "synthetic", loaded: true },
  });
  assert.equal(olderRuntime.imageAvailable, null);
  assert.equal(olderRuntime.visionAvailable, null);
});

test("Diagnostics keeps optional capability availability unknown in a partial Supervisor response", () => {
  const partialRuntime = { state: "ready" as const, runtime: "mlx-lm" as const, model: "synthetic", loaded: true };
  for (const capability of ["reasoning", "vision", "image"] as const) {
    assert.deepEqual(diagnosticsCapabilityStatus(partialRuntime, capability), {
      state: "unknown",
      hint: "Waiting for Supervisor · Unknown",
      ok: false,
      warn: true,
    });
  }

  assert.deepEqual(diagnosticsCapabilityStatus({ ...partialRuntime, visionAvailable: false }, "vision"), {
    state: "unavailable", hint: "Unavailable", ok: false, warn: false,
  });
  assert.deepEqual(diagnosticsCapabilityStatus({ ...partialRuntime, visionAvailable: true }, "vision"), {
    state: "available", hint: "Available on demand", ok: true, warn: false,
  });
  assert.deepEqual(diagnosticsCapabilityStatus({ ...partialRuntime, visionAvailable: true, visionLoaded: true }, "vision"), {
    state: "loaded", hint: "Loaded", ok: true, warn: false,
  });
});

test("Diagnostics keeps Main Assistant and Coding unknown while runtime is absent", () => {
  for (const capability of ["main", "coding"] as const) {
    assert.deepEqual(diagnosticsSharedRuntimeStatus(null, capability), {
      state: "unknown",
      hint: "Waiting for Supervisor · Unknown",
      ok: false,
      warn: true,
    });
  }

  const stopped = { state: "stopped" as const, runtime: "mlx-lm" as const, model: "synthetic", loaded: false };
  assert.deepEqual(diagnosticsSharedRuntimeStatus(stopped, "main"), {
    state: "unavailable", hint: "Not resident", ok: false, warn: false,
  });
  assert.deepEqual(diagnosticsSharedRuntimeStatus(stopped, "coding"), {
    state: "unavailable", hint: "Unavailable", ok: false, warn: false,
  });

  const loaded = { ...stopped, state: "ready" as const, loaded: true };
  assert.deepEqual(diagnosticsSharedRuntimeStatus(loaded, "main"), {
    state: "resident", hint: "Resident · synthetic", ok: true, warn: false,
  });
  assert.deepEqual(diagnosticsSharedRuntimeStatus(loaded, "coding"), {
    state: "resident", hint: "Shares Main Assistant runtime", ok: true, warn: false,
  });
});

test('retired browser Coding Agent navigation returns to Chat without changing content or backend state',()=>{
 resetAuthorityState();
 const before=useZeroOS.getState();
 useZeroOS.getState().setNav('agents');
 assert.equal(useZeroOS.getState().nav,'chat');
 assert.equal(useZeroOS.getState().conversations,before.conversations);
 useZeroOS.setState({nav:'agents'});
 useZeroOS.getState().setHydrated();
 assert.equal(useZeroOS.getState().nav,'chat');
 assert.equal(useZeroOS.getState().conversations,before.conversations);
});
